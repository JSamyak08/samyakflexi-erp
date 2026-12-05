/**
 * Sale of Goods delivery challans, and packing-list edits that update the
 * challan already linked to that list.
 *
 * A job order gets one Sale of Goods challan. While it is still Balance
 * Dispatch Pending (dispatched kg at or below the close threshold), one more
 * Sale of Goods challan may be issued from a new packing list of the leftover rolls.
 * After that second challan the same rule runs again. A dispatch that already
 * exceeds the close threshold (strictly above > 95% default) does not get
 * another challan. A packing list that already has a challan is edited, never re-issued.
 * Returnable and job-work challans are not part of this rule.
 *
 * Scale #4 records net weight. Core/package tare is typed. Gross is net plus
 * tare. Editing tare keeps the net and recalculates gross.
 */

import { round2 } from './dispatchPacking.js';
import { buildAmbiguousJobNames, cleanOrderIdToken } from './jobRouting.js';
import {
  cleanJobName,
  dispatchedKgForOrder,
  isBalanceDispatchStatus,
  normalizeAutoCloseSettings,
} from './orderAutoClose.js';

export const SALE_OF_GOODS = 'Sale of Goods';

export function isCancelledChallan(doc) {
  const status = String(doc?.status || doc?.payload?.status || '').toLowerCase();
  return status === 'cancelled' || status === 'canceled' || doc?.cancelled === true || doc?.isCancelled === true;
}

export function challanNature(doc) {
  return String(doc?.challanNature || doc?.movementType || doc?.natureOfMovement || SALE_OF_GOODS);
}

export function isSaleOfGoodsChallan(doc) {
  return challanNature(doc) === SALE_OF_GOODS && !isCancelledChallan(doc);
}

function usableId(value) {
  const text = String(value || '').trim();
  if (!text || text.toLowerCase() === 'n/a') return '';
  return text;
}

export function packingListIdsOf(challan) {
  const ids = [];
  if (Array.isArray(challan?.linkedPackingListIds)) ids.push(...challan.linkedPackingListIds);
  if (challan?.linkedPackingListId) ids.push(challan.linkedPackingListId);
  (challan?.items || []).forEach((item) => {
    if (item?.packingListId) ids.push(item.packingListId);
  });
  return [...new Set(ids.map((id) => String(id)).filter(Boolean))];
}

export function shipmentKeys(shipment) {
  return [...new Set([shipment?.dispatchId, shipment?.id].map((value) => String(value || '').trim()).filter(Boolean))];
}

export function challanLinksShipment(challan, shipment) {
  const keys = new Set(shipmentKeys(shipment));
  return packingListIdsOf(challan).some((id) => keys.has(String(id)));
}

function recordIdentity(ids, names, orderIdValue, jobNameValue, fallbackOrderId = '', fallbackJobName = '') {
  const id = cleanOrderIdToken(orderIdValue);
  if (id) {
    ids.add(id);
    return;
  }
  const cleanName = cleanJobName(jobNameValue);
  const hdrId = cleanOrderIdToken(fallbackOrderId);
  const hdrName = cleanJobName(fallbackJobName);
  if (hdrId && (!cleanName || cleanName === hdrName)) {
    ids.add(hdrId);
    return;
  }
  if (cleanName) names.add(cleanName);
}

function filterOrdersByIdentity(orders, { ids, names }, options = {}) {
  const universe = options.allOrders || options.orders || orders || [];
  const ambiguous = options.ambiguousNames instanceof Set
    ? options.ambiguousNames
    : buildAmbiguousJobNames(universe);
  return (orders || []).filter((order) => {
    const id = cleanOrderIdToken(order?.id);
    if (id && ids.has(id)) return true;
    const name = cleanJobName(order?.jobName);
    return Boolean(name && names.has(name) && !ambiguous.has(name));
  });
}

export function identityOnShipment(shipment) {
  const ids = new Set();
  const names = new Set();
  recordIdentity(ids, names, shipment?.orderId, shipment?.jobName);
  (shipment?.items || []).forEach((item) => {
    recordIdentity(ids, names, item?.orderId, item?.jobName, shipment?.orderId, shipment?.jobName);
  });
  return { ids, names };
}

export function ordersOnShipment(shipment, orders = [], options = {}) {
  return filterOrdersByIdentity(orders, identityOnShipment(shipment), options);
}

function shipmentMatchesKeys(shipment, keys) {
  return shipmentKeys(shipment).some((key) => keys.has(key));
}

export function ordersCoveredByChallan(challan, orders = [], shipments = [], options = {}) {
  if (!challan) return [];
  const ids = new Set();
  const names = new Set();
  recordIdentity(ids, names, challan.orderId, challan.jobName);
  (challan.items || []).forEach((item) => {
    recordIdentity(ids, names, item?.orderId, item?.jobName, challan.orderId, challan.jobName);
  });
  const linked = new Set(packingListIdsOf(challan));
  (shipments || []).forEach((shipment) => {
    if (!shipmentMatchesKeys(shipment, linked)) return;
    const found = identityOnShipment(shipment);
    found.ids.forEach((id) => ids.add(id));
    found.names.forEach((name) => names.add(name));
  });
  return filterOrdersByIdentity(orders, { ids, names }, options);
}

export function activeSaleChallansForOrder(
  order,
  challans = [],
  shipments = [],
  { exceptChallanId = '', orders = null, allOrders = null, ambiguousNames = null } = {}
) {
  const skip = String(exceptChallanId || '');
  return (challans || []).filter((challan) => {
    if (!isSaleOfGoodsChallan(challan)) return false;
    if (skip && String(challan.id) === skip) return false;
    return ordersCoveredByChallan(challan, [order], shipments, {
      allOrders: allOrders || orders || [order],
      ambiguousNames
    }).length > 0;
  });
}

export function dispatchMeetsLowerBound(order, challans = [], shipments = [], settings) {
  const qty = Number(order?.orderQtyKg) || 0;
  if (!(qty > 0)) return false;
  const dispatched = dispatchedKgForOrder(order, challans, shipments, {
    exceptShipmentIds: settings?.exceptShipmentIds || [],
    orders: settings?.allOrders || settings?.orders || [],
    ambiguousNames: settings?.ambiguousNames || null
  });
  if (!dispatched.hasDocument || !(dispatched.kg > 0)) return false;
  const config = normalizeAutoCloseSettings(settings);
  const threshold = config.dispatchPct / 100;
  return dispatched.kg / qty > threshold;
}

/**
 * A new Sale of Goods challan is blocked when the order already has two,
 * or when its one challan already exceeds the close threshold.
 * One challan while the order is still at or below that threshold (Balance Dispatch
 * Pending) does not block a second challan from a different packing list.
 * Pass exceptChallanId while editing that challan so it does not count itself.
 */
export function saleChallanConflicts(orders, challans = [], shipments = [], options = {}) {
  const conflicts = [];
  const allOrders = options.allOrders || options.orders || orders || [];
  const ambiguousNames = options.ambiguousNames instanceof Set
    ? options.ambiguousNames
    : buildAmbiguousJobNames(allOrders);
  (orders || []).forEach((order) => {
    const existing = activeSaleChallansForOrder(order, challans, shipments, {
      ...options,
      allOrders,
      ambiguousNames
    });
    if (!existing.length) return;
    const qty = Number(order?.orderQtyKg) || 0;
    const belowBand = qty > 0
      ? !dispatchMeetsLowerBound(order, challans, shipments, {
        ...options.settings,
        exceptShipmentIds: options.exceptShipmentIds || [],
        allOrders,
        ambiguousNames
      })
      : isBalanceDispatchStatus(order?.status);
    if (existing.length === 1 && belowBand) return;
    conflicts.push({
      orderId: order.id,
      jobName: cleanJobName(order.jobName) || order.jobName || order.id,
      challanNo: existing.map((challan) => challan.challanNo || challan.id).join(', '),
      challanId: existing[0].id,
      reason: existing.length >= 2 ? 'balance-used' : 'dispatch-complete',
    });
  });
  return conflicts;
}

export function formatSaleChallanConflicts(conflicts) {
  if (!conflicts?.length) return '';
  return conflicts.map((row) => {
    if (row.reason === 'balance-used') {
      return `${row.orderId} (${row.jobName}) already has two Sale of Goods challans (${row.challanNo}). A third challan is not issued.`;
    }
    return `${row.orderId} (${row.jobName}) already has Sale of Goods delivery challan ${row.challanNo}. Dispatch exceeds the close threshold, so another challan is not issued.`;
  }).join(' ');
}

/**
 * A packing list that already has a Sale of Goods challan opens that challan
 * for editing. A new list shows Issue DC unless an order on it is no longer
 * eligible for another challan.
 */
export function packingListDcAction(shipment, { orders = [], challans = [], shipments = [], settings } = {}) {
  const linked = challansLinkedToShipment(shipment, challans);
  if (linked.length) return { action: 'edit', challan: linked[0] };
  const ambiguousNames = buildAmbiguousJobNames(orders);
  const shipmentOrders = ordersOnShipment(shipment, orders, { allOrders: orders, ambiguousNames });
  const blocks = saleChallanConflicts(
    shipmentOrders,
    challans,
    shipments,
    { settings, exceptShipmentIds: shipmentKeys(shipment), allOrders: orders, ambiguousNames }
  );
  if (blocks.length) {
    for (const order of shipmentOrders) {
      const existing = activeSaleChallansForOrder(order, challans, shipments, { allOrders: orders, ambiguousNames });
      if (existing.length > 0) {
        return { action: 'edit', challan: existing[0], isCombined: true };
      }
    }
    return { action: 'blocked', blocks };
  }
  return { action: 'issue' };
}

/**
 * Gross stays as weighed on the physical scale. Tare is the editable core/package weight.
 * Net is Gross minus Tare: Gross Weight - Core/Pkg Wt (entered manually) = Net Weight.
 */
export function rollWithTare(roll, tareInput) {
  const tare = Number(tareInput);
  const safeTare = Number.isFinite(tare) && tare >= 0 ? round2(tare) : 0;
  const gross = Number(roll?.grossWeightKg) > 0
    ? round2(Number(roll.grossWeightKg))
    : round2((Number(roll?.netWeightKg) || 0) + (Number(roll?.tareWeightKg ?? roll?.coreWeightKg) || 0));
  const net = round2(Math.max(0, gross - safeTare));
  return {
    ...roll,
    tareWeightKg: safeTare,
    coreWeightKg: safeTare,
    grossWeightKg: gross,
    netWeightKg: net,
  };
}

export function tareEditSummary(previous, next) {
  const lines = [];
  (next?.items || []).forEach((roll) => {
    const before = (previous?.items || []).find((row) => row?.barcodeId && row.barcodeId === roll?.barcodeId);
    if (!before) return;
    const oldTare = Number(before.tareWeightKg ?? before.coreWeightKg);
    const newTare = Number(roll.tareWeightKg ?? roll.coreWeightKg);
    if (!Number.isFinite(oldTare) || !Number.isFinite(newTare) || oldTare === newTare) return;
    lines.push(`${roll.barcodeId}: core/tare ${oldTare} kg → ${newTare} kg (net ${roll.netWeightKg} kg, gross ${roll.grossWeightKg} kg)`);
  });
  return lines;
}

function rateForGroup(group, plId, existingItems, rateFor) {
  const jobName = group?.jobName || '';
  const orderId = cleanOrderIdToken(group?.orderId);
  const found = (existingItems || []).find((item) => {
    if (String(item?.packingListId || '') !== String(plId)) return false;
    const itemOrder = cleanOrderIdToken(item?.orderId);
    if (orderId && itemOrder) return itemOrder === orderId;
    if (orderId || itemOrder) return false;
    return item.jobName === jobName
      || String(item.description || '').startsWith(`${jobName} `)
      || String(item.description || '').startsWith(jobName);
  });
  const kept = Number(found?.rate);
  if (Number.isFinite(kept) && kept > 0) return kept;
  if (typeof rateFor === 'function') {
    const next = Number(rateFor(jobName, group?.orderId || ''));
    if (Number.isFinite(next) && next > 0) return next;
  }
  return 185;
}

export function itemsForShipment(shipment, { existingItems = [], rateFor } = {}) {
  const plId = shipment?.dispatchId || shipment?.id;
  const rolls = Array.isArray(shipment?.items) ? shipment.items : [];
  const groups = new Map();
  const add = (jobName, orderId, net, gross) => {
    const name = jobName || shipment?.jobName || 'Printed Roll Job';
    const key = `${usableId(orderId).toLowerCase()}|||${name}`;
    const group = groups.get(key) || { jobName: name, orderId: usableId(orderId), net: 0, gross: 0, count: 0 };
    group.net += Number(net) || 0;
    group.gross += Number(gross) || 0;
    group.count += 1;
    groups.set(key, group);
  };
  if (rolls.length > 0) {
    rolls.forEach((roll) => add(roll.jobName, roll.orderId || shipment?.orderId, roll.netWeightKg, roll.grossWeightKg));
  } else {
    const net = Number(shipment?.totalNetWeightKg) || 0;
    const gross = Number(shipment?.totalGrossWeightKg) || net;
    add(shipment?.jobName, shipment?.orderId, net, gross);
  }
  return [...groups.values()].map((group, index) => {
    const netKg = round2(group.net);
    const grossKg = round2(group.gross);
    const rate = rateForGroup(group, plId, existingItems, rateFor);
    return {
      id: `dc-item-${plId}-${index + 1}`,
      hsnSac: '3923',
      description: `${group.jobName} - Printed Laminated Film Rolls (Packing List: ${plId} | ${group.count} Reels | Net: ${netKg} Kg | Gross: ${grossKg} Kg)`,
      itemDetails: `Linked Packing List: ${plId}`,
      jobName: group.jobName,
      orderId: group.orderId || undefined,
      quantity: netKg,
      unit: 'Kg',
      grossWeightKg: grossKg,
      rollCount: group.count,
      packingListId: plId,
      rate,
      amount: round2(netKg * rate),
    };
  });
}

export function replacePackingListOnChallan(challan, shipment, options = {}) {
  const plId = String(shipment?.dispatchId || shipment?.id || '');
  const kept = (challan?.items || []).filter((item) => String(item?.packingListId || '') !== plId);
  const built = itemsForShipment(shipment, { existingItems: challan?.items, rateFor: options.rateFor });
  const items = [...kept, ...built];
  const subtotal = round2(items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0));
  const freight = Number(challan?.freightCharges) || 0;
  const linked = new Set(packingListIdsOf(challan).filter((id) => id !== plId));
  if (plId) linked.add(plId);
  const jobNames = [...new Set(items.map((item) => item.jobName).filter(Boolean))];
  return {
    ...challan,
    items,
    subtotalAmount: subtotal,
    taxableSubtotal: round2(subtotal + freight),
    linkedPackingListIds: [...linked],
    jobName: jobNames.join(', ') || challan?.jobName || '',
  };
}

export function challansLinkedToShipment(shipment, challans = []) {
  return (challans || []).filter((challan) => challanLinksShipment(challan, shipment) && isSaleOfGoodsChallan(challan));
}

export function syncChallansForShipment(shipment, challans = [], options = {}) {
  return challansLinkedToShipment(shipment, challans).map((challan) => (
    replacePackingListOnChallan(challan, shipment, options)
  ));
}
