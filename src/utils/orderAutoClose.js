/**
 * Order close rules.
 * Completed means dispatched kg is at or above the lower bound of the
 * auto-close band (default 10% below the order quantity). That includes a
 * dispatch above the upper bound. Balance Dispatch Pending means a challan
 * or finalised packing list exists and the dispatched kg is still below
 * that lower bound.
 * Leftover SFG or FG does not keep the order open and does not move a
 * dispatched order back. Production records filled after dispatch stay
 * off this status.
 * A reusable printed lot (SFG-LOT-) is stock for the next order of the same
 * product. It is not written off.
 * There is no cap on SFG or FG quantity that may be produced.
 * A manual Admin close is sticky: auto-close must not reopen it or replace it.
 */

import { isReusablePrintedLot } from './printingSfgLot.js';
import { isFinishedGoodsStock } from './finishedGoods.js';
import { rawRoleNames } from '../assignedRoles.js';
import { buildAmbiguousJobNames, cleanOrderIdToken } from './jobRouting.js';

export const ORDER_CLOSE_TOLERANCE_PCT = 10;
export const BALANCE_DISPATCH_PENDING = 'Balance Dispatch Pending';

export function isBalanceDispatchStatus(status) {
  return status === BALANCE_DISPATCH_PENDING || status === 'Partially Dispatched';
}
export const ORDER_AUTO_CLOSE_SETTING = 'order_auto_close_enabled';
export const ORDER_CLOSE_TOLERANCE_SETTING = 'order_close_tolerance_pct';
export const STOCK_DUST_KG = 0.05;
export const ORDER_CLOSED_STOCK_FLAG = 'Order closed';

export function isAdminRole(roleOrUser) {
  return rawRoleNames(roleOrUser).includes('Admin');
}

export function cleanJobName(name) {
  return String(name || '').split(' ||| ')[0].trim().toLowerCase();
}

export function normalizeAutoCloseSettings(raw) {
  const source = raw || {};
  const enabledRaw = source.enabled !== undefined ? source.enabled : source[ORDER_AUTO_CLOSE_SETTING];
  const toleranceRaw = source.tolerancePct !== undefined ? source.tolerancePct : source[ORDER_CLOSE_TOLERANCE_SETTING];
  const enabled = enabledRaw === undefined || enabledRaw === null || enabledRaw === ''
    ? true
    : !(enabledRaw === false || enabledRaw === 'false' || enabledRaw === 0 || enabledRaw === '0');
  const toleranceNumber = Number(toleranceRaw);
  return {
    enabled,
    tolerancePct: Number.isFinite(toleranceNumber) && toleranceNumber > 0 ? toleranceNumber : ORDER_CLOSE_TOLERANCE_PCT
  };
}

export function isCylinderOrder(order) {
  return Boolean(
    order?.isCylinderOrder
    || order?.orderType === 'Rotogravure Cylinder'
    || order?.materialFormat === 'Rotogravure Cylinder'
  );
}

function isCancelled(doc) {
  const status = String(doc?.status || doc?.payload?.status || '').toLowerCase();
  return status === 'cancelled' || status === 'canceled' || doc?.cancelled === true || doc?.isCancelled === true;
}

function countsAsDispatchDocument(doc) {
  if (!doc || isCancelled(doc)) return false;
  const status = doc.packingStatus || doc.payload?.packingStatus || doc.packing_status;
  if (status === 'Open') return false;
  return true;
}

function itemKg(item) {
  if (!item) return 0;
  const unit = String(item.unit || 'Kg').trim().toLowerCase();
  const quantity = Number(item.quantity ?? item.qtyKg);
  const net = Number(item.netWeightKg);
  const kgUnit = unit === 'kg' || unit === 'kgs' || unit === 'kilogram' || unit === 'kilograms' || unit === '';
  if (kgUnit && Number.isFinite(quantity)) return quantity;
  if (Number.isFinite(net)) return net;
  return 0;
}

function resolveAmbiguousNames(options = {}) {
  if (options?.ambiguousNames instanceof Set) return options.ambiguousNames;
  const ordersList = options?.orders || options?.allOrders;
  if (!Array.isArray(ordersList) || ordersList.length === 0) return null;
  return buildAmbiguousJobNames(ordersList);
}

function isUniqueOrderJobName(order, options = {}) {
  const orderName = cleanJobName(order?.jobName);
  if (!orderName) return false;
  const ambiguous = resolveAmbiguousNames(options);
  if (!ambiguous) return false;
  return !ambiguous.has(orderName);
}

function lineMatchesOrder(order, item, options = {}) {
  const orderId = cleanOrderIdToken(order?.id);
  const itemOrder = cleanOrderIdToken(item?.orderId ?? item?.order_id);
  if (itemOrder) {
    return Boolean(orderId && itemOrder === orderId);
  }
  const itemName = cleanJobName(item?.jobName || item?.job_name || '');
  const docOrderId = cleanOrderIdToken(options.docOrderId);
  const docJobName = cleanJobName(options.docJobName || '');
  if (docOrderId && (!itemName || itemName === docJobName)) {
    return Boolean(orderId && docOrderId === orderId);
  }
  const orderName = cleanJobName(order?.jobName);
  return Boolean(orderName && itemName && orderName === itemName && isUniqueOrderJobName(order, options));
}

function linesIdentifyOrders(items) {
  return (items || []).some((item) => (
    Boolean(cleanOrderIdToken(item?.orderId ?? item?.order_id))
    || Boolean(cleanJobName(item?.jobName || item?.job_name || ''))
  ));
}

export function documentDispatchKg(doc, order = null, options = {}) {
  if (!countsAsDispatchDocument(doc)) return 0;
  const items = doc.items || doc.payload?.items || [];
  const docOrderId = cleanOrderIdToken(doc?.orderId || doc?.payload?.orderId);
  const docJobName = doc?.jobName || doc?.payload?.jobName || '';
  if (order && !matchesOrder(order, doc, options)) return 0;
  if (Array.isArray(items) && items.length > 0) {
    if (order && linesIdentifyOrders(items)) {
      const lines = items.filter((item) => lineMatchesOrder(order, item, { ...options, docOrderId, docJobName }));
      if (lines.length === 0) return 0;
      return lines.reduce((sum, item) => sum + itemKg(item), 0);
    }
    const fromItems = items.reduce((sum, item) => sum + itemKg(item), 0);
    if (fromItems > 0) return fromItems;
  }
  const total = Number(doc.totalNetWeightKg ?? doc.payload?.totalNetWeightKg);
  return Number.isFinite(total) ? total : 0;
}

function matchesOrder(order, doc, options = {}) {
  const orderId = cleanOrderIdToken(order?.id);
  const docOrder = cleanOrderIdToken(doc?.orderId || doc?.payload?.orderId);
  const docJobName = doc?.jobName || doc?.payload?.jobName || '';
  const items = doc?.items || doc?.payload?.items || [];
  const lineOpts = { ...options, docOrderId: docOrder, docJobName };

  const hasLineOrderIds = Array.isArray(items)
    && items.some((item) => Boolean(cleanOrderIdToken(item?.orderId ?? item?.order_id)));
  if (hasLineOrderIds) {
    return items.some((item) => lineMatchesOrder(order, item, lineOpts));
  }
  if (docOrder) {
    if (orderId && docOrder === orderId) return true;
    return Array.isArray(items)
      && linesIdentifyOrders(items)
      && items.some((item) => lineMatchesOrder(order, item, lineOpts));
  }
  if (Array.isArray(items) && linesIdentifyOrders(items)) {
    if (items.some((item) => lineMatchesOrder(order, item, lineOpts))) return true;
  }
  const orderName = cleanJobName(order?.jobName);
  const docName = cleanJobName(docJobName);
  return Boolean(orderName && docName && orderName === docName && isUniqueOrderJobName(order, options));
}

export function dispatchedKgForOrder(order, challans = [], shipments = [], options = {}) {
  const skip = new Set((options.exceptShipmentIds || []).map((id) => String(id || '').trim()).filter(Boolean));
  const ordersList = options.orders || options.allOrders;
  const matchOptions = {
    orders: Array.isArray(ordersList) && ordersList.length > 0 ? ordersList : null,
    ambiguousNames: resolveAmbiguousNames(options)
  };
  const eligibleChallans = (challans || []).filter(countsAsDispatchDocument);
  const eligibleShipments = (shipments || []).filter((doc) => {
    if (!countsAsDispatchDocument(doc)) return false;
    if (skip.has(String(doc?.dispatchId || '').trim()) || skip.has(String(doc?.id || '').trim())) return false;
    return true;
  });
  const challanKg = eligibleChallans
    .filter((doc) => matchesOrder(order, doc, matchOptions))
    .reduce((sum, doc) => sum + documentDispatchKg(doc, order, matchOptions), 0);
  const shipmentKg = eligibleShipments
    .filter((doc) => matchesOrder(order, doc, matchOptions))
    .reduce((sum, doc) => sum + documentDispatchKg(doc, order, matchOptions), 0);
  const hasChallan = eligibleChallans.some((doc) => matchesOrder(order, doc, matchOptions));
  const hasShipment = eligibleShipments.some((doc) => matchesOrder(order, doc, matchOptions));
  let kg = 0;
  if (challanKg > 0 && shipmentKg > 0) kg = Math.max(challanKg, shipmentKg);
  else kg = challanKg + shipmentKg;
  return { kg, hasDocument: hasChallan || hasShipment };
}

function isFgLot(item) {
  return isFinishedGoodsStock(item);
}

function availableKg(item) {
  if (item?.availableKg !== undefined && item?.availableKg !== null && item?.availableKg !== '') {
    const value = Number(item.availableKg);
    return Number.isFinite(value) ? value : 0;
  }
  const net = Number(item?.totalNetKg ?? item?.netWeightKg ?? 0) || 0;
  const consumed = Number(item?.consumedKg ?? 0) || 0;
  return Math.max(0, net - consumed);
}

function stockMatches(order, item, options = {}) {
  const orderId = cleanOrderIdToken(order?.id);
  const itemOrder = cleanOrderIdToken(item?.orderId || item?.order_id);
  if (itemOrder) {
    return Boolean(orderId && itemOrder === orderId);
  }
  const orderName = cleanJobName(order?.jobName);
  const itemName = cleanJobName(item?.jobName || item?.job_name);
  return Boolean(orderName && itemName && orderName === itemName && isUniqueOrderJobName(order, options));
}

export function remainingStockForOrder(order, sfgGoods = [], options = {}) {
  let sfgKg = 0;
  let fgKg = 0;
  const matchOptions = {
    orders: options.orders || options.allOrders || [],
    ambiguousNames: resolveAmbiguousNames(options)
  };
  (sfgGoods || []).forEach((item) => {
    if (!stockMatches(order, item, matchOptions)) return;
    if (isReusablePrintedLot(item)) return;
    const kg = availableKg(item);
    if (isFgLot(item)) fgKg += kg;
    else sfgKg += kg;
  });
  return {
    sfgKg,
    fgKg,
    hasLeftover: sfgKg > STOCK_DUST_KG || fgKg > STOCK_DUST_KG
  };
}

export function readyForDispatchLots(stageInfo) {
  return (stageInfo?.activeLots || []).filter((lot) => lot.rollType === 'FG' && Number(lot.availableKg) > STOCK_DUST_KG);
}

function unchanged(order, reason) {
  return { action: 'none', changed: false, order, audit: null, reason };
}

function sameClose(order, next) {
  return order.status === next.status
    && (order.closeMode || null) === (next.closeMode || null)
    && (order.overDispatchWarning || null) === (next.overDispatchWarning || null)
    && (order.closedBy || null) === (next.closedBy || null);
}

export function evaluateOrderAutoClose({
  order,
  challans = [],
  shipments = [],
  sfgGoods = [],
  settings,
  now = new Date().toISOString(),
  orders = [],
  ambiguousNames = null
} = {}) {
  if (!order) return unchanged(null, 'missing');
  const config = normalizeAutoCloseSettings(settings);
  if (isCylinderOrder(order)) return unchanged(order, 'cylinder');
  if (!config.enabled) return unchanged(order, 'disabled');
  if (order.closeMode === 'manual' || order.close_mode === 'manual') {
    return unchanged(order, 'manual-close');
  }
  if (order.status === 'Cancelled') return unchanged(order, 'cancelled');
  if (order.status === 'Completed' && order.closeMode !== 'auto') {
    return unchanged(order, 'completed-not-auto');
  }

  // Production stock left in the store does not decide this status.
  void sfgGoods;
  const orderQty = Number(order.orderQtyKg) || 0;
  const dispatched = dispatchedKgForOrder(order, challans, shipments, { orders, ambiguousNames });
  const low = 1 - (config.tolerancePct / 100);
  const ratio = orderQty > 0 ? dispatched.kg / orderQty : null;
  // At or above the lower bound, including a dispatch above the upper bound.
  const atOrAbove = Boolean(
    dispatched.hasDocument && orderQty > 0 && ratio !== null && ratio + 1e-9 >= low
  );
  const short = Boolean(dispatched.kg > 0 && orderQty > 0 && ratio !== null && ratio + 1e-9 < low);
  const closeReason = `Dispatched ${dispatched.kg} kg is at or above the lower bound (${config.tolerancePct}% below order quantity ${orderQty} kg).`;

  if (atOrAbove) {
    const next = {
      ...order,
      status: 'Completed',
      closeMode: 'auto',
      closeWrite: true,
      closedBy: 'auto-close',
      closedAt: order.closeMode === 'auto' && order.closedAt ? order.closedAt : now,
      closeReason,
      overDispatchWarning: null
    };
    if (sameClose(order, next)) return unchanged(order, 'already-auto-closed');
    return {
      action: 'close',
      changed: true,
      order: next,
      audit: `Auto-closed order ${order.id}. ${next.closeReason}`,
      reason: 'at-or-above-lower-bound'
    };
  }

  if (order.status === 'Completed' && order.closeMode === 'auto') {
    const nextStatus = short ? BALANCE_DISPATCH_PENDING : 'In Production';
    const next = {
      ...order,
      status: nextStatus,
      closeMode: null,
      closeWrite: true,
      closedBy: null,
      closedAt: null,
      closeReason: null,
      overDispatchWarning: null
    };
    return {
      action: 'reopen',
      changed: true,
      order: next,
      audit: `Reopened auto-closed order ${order.id} because dispatched kg is no longer at or above the lower bound.`,
      reason: 'auto-no-longer-qualifies'
    };
  }

  if (short && order.status !== 'On Hold' && order.status !== BALANCE_DISPATCH_PENDING) {
    const next = { ...order, status: BALANCE_DISPATCH_PENDING, overDispatchWarning: null };
    return {
      action: 'partial',
      changed: true,
      order: next,
      audit: `Order ${order.id} stays open as Balance Dispatch Pending (${dispatched.kg} kg of ${orderQty} kg).`,
      reason: 'below-band'
    };
  }

  if (isBalanceDispatchStatus(order.status) && order.status !== 'On Hold' && !short) {
    const next = { ...order, status: 'In Production', overDispatchWarning: null };
    return {
      action: 'reopen',
      changed: true,
      order: next,
      audit: `Order ${order.id} is no longer Balance Dispatch Pending.`,
      reason: 'balance-cleared'
    };
  }

  if (order.overDispatchWarning) {
    return {
      action: 'clear-warning',
      changed: true,
      order: { ...order, overDispatchWarning: null },
      audit: null,
      reason: 'warning-cleared'
    };
  }

  return unchanged(order, 'outside-band-or-no-document');
}

export function planAutoCloseUpdates(orders, context = {}) {
  const allOrders = context?.orders || orders || [];
  const ambiguousNames = context?.ambiguousNames instanceof Set
    ? context.ambiguousNames
    : buildAmbiguousJobNames(allOrders);
  return (orders || [])
    .map((order) => evaluateOrderAutoClose({ order, ...context, orders: allOrders, ambiguousNames }))
    .filter((decision) => decision.changed);
}

export function buildManualClose(order, { user, reason, now = new Date().toISOString() } = {}) {
  if (!isAdminRole(user)) {
    return { ok: false, error: 'Only Admin can manually close an order.' };
  }
  const text = String(reason || '').trim();
  if (!text) return { ok: false, error: 'A reason is required to close an order.' };
  if (!order?.id) return { ok: false, error: 'Order is missing.' };
  const closedBy = user.name || user.fullName || user.email || 'Admin';
  const next = {
    ...order,
    status: 'Completed',
    closeMode: 'manual',
    closeWrite: true,
    closedBy,
    closedAt: now,
    closeReason: text,
    overDispatchWarning: null
  };
  return {
    ok: true,
    order: next,
    audit: `Admin ${closedBy} manually closed order ${order.id}. Reason: ${text}`
  };
}

export function buildManualReopen(order, { user, reason, now = new Date().toISOString() } = {}) {
  if (!isAdminRole(user)) {
    return { ok: false, error: 'Only Admin can reopen an order.' };
  }
  const text = String(reason || '').trim();
  if (!text) return { ok: false, error: 'A reason is required to reopen an order.' };
  if (!order?.id) return { ok: false, error: 'Order is missing.' };
  const actor = user.name || user.fullName || user.email || 'Admin';
  const next = {
    ...order,
    status: 'In Production',
    closeMode: null,
    closeWrite: true,
    closedBy: null,
    closedAt: null,
    closeReason: null,
    reopenedBy: actor,
    reopenedAt: now,
    reopenReason: text
  };
  return {
    ok: true,
    order: next,
    audit: `Admin ${actor} reopened order ${order.id}. Reason: ${text}`
  };
}

export function manualCloseGuard(previous, next, user) {
  if (!next) return 'Order is missing.';
  const admin = isAdminRole(user);
  const nextManual = next.closeMode === 'manual';
  const prevManual = previous?.closeMode === 'manual';
  if (nextManual && !prevManual && !admin) return 'Only Admin can manually close an order.';
  if (prevManual && !nextManual && !admin) return 'Only Admin can reopen a manually closed order.';
  if (previous?.closeMode === 'manual' && previous?.status === 'Completed' && next.status !== 'Completed' && !admin) {
    return 'Only Admin can reopen a manually closed order.';
  }
  return '';
}

export function orderClosedStockLabel(order) {
  return order?.status === 'Completed' ? ORDER_CLOSED_STOCK_FLAG : '';
}
