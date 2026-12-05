/**
 * Order close rules.
 * An order closes automatically only when dispatched kg is strictly above
 * dispatchPct% (default 95%) of order quantity AND no SFG/FG balance above
 * 0.05 kg is pending in non-final statuses. Balance Dispatch Pending means a
 * challan or finalised packing list exists and either dispatched kg is still at
 * or below dispatchPct% or pending SFG/FG stock remains.
 * Reusable printed lots (SFG-LOT-*) are stock for a next order and do not hold
 * an order open.
 * An auto-closed order is NOT reopened if new pending stock appears later; it
 * reopens only if dispatched kg drops below what was dispatched at close.
 * A manual Admin close is sticky: auto-close must not reopen it or replace it.
 */

import { isFinishedGoodsStock } from './finishedGoods.js';
import { rawRoleNames } from '../assignedRoles.js';
import { buildAmbiguousJobNames, cleanOrderIdToken } from './jobRouting.js';

export const ORDER_CLOSE_DISPATCH_PCT = 95;
export const ORDER_CLOSE_DISPATCH_MIN_PCT = 50;
export const ORDER_CLOSE_DISPATCH_MAX_PCT = 100;
export const BALANCE_DISPATCH_PENDING = 'Balance Dispatch Pending';

export function isBalanceDispatchStatus(status) {
  return status === BALANCE_DISPATCH_PENDING || status === 'Partially Dispatched';
}
export const ORDER_AUTO_CLOSE_SETTING = 'order_auto_close_enabled';
export const ORDER_CLOSE_DISPATCH_SETTING = 'order_close_dispatch_pct';
export const STOCK_DUST_KG = 0.05;
export const ORDER_CLOSED_STOCK_FLAG = 'Order closed';
export const NON_PENDING_STOCK_STATUSES = [
  'dispatched',
  'fully consumed',
  'consumed',
  'reversed',
  'reverted',
  'scrapped'
];

const NON_PENDING_STOCK_STATUS_SET = new Set(NON_PENDING_STOCK_STATUSES);

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export function isAdminRole(roleOrUser) {
  return rawRoleNames(roleOrUser).includes('Admin');
}

export function cleanJobName(name) {
  return String(name || '').split(' ||| ')[0].trim().toLowerCase();
}

function clampDispatchPct(value) {
  if (value === null || value === undefined || typeof value === 'boolean' || String(value).trim() === '') {
    return ORDER_CLOSE_DISPATCH_PCT;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return ORDER_CLOSE_DISPATCH_PCT;
  return Math.min(ORDER_CLOSE_DISPATCH_MAX_PCT, Math.max(ORDER_CLOSE_DISPATCH_MIN_PCT, num));
}

export function normalizeAutoCloseSettings(raw) {
  const source = raw || {};
  const enabledRaw = source.enabled !== undefined ? source.enabled : source[ORDER_AUTO_CLOSE_SETTING];
  const pctRaw = source.dispatchPct !== undefined ? source.dispatchPct : source[ORDER_CLOSE_DISPATCH_SETTING];
  const enabled = enabledRaw === undefined || enabledRaw === null || enabledRaw === ''
    ? true
    : !(enabledRaw === false || enabledRaw === 'false' || enabledRaw === 0 || enabledRaw === '0');
  return {
    enabled,
    dispatchPct: clampDispatchPct(pctRaw)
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

function stockMatchesStrict(order, item) {
  const orderId = cleanOrderIdToken(order?.id);
  const itemOrder = cleanOrderIdToken(item?.orderId ?? item?.order_id);
  return Boolean(orderId && itemOrder && orderId === itemOrder);
}

function isSfgLotBarcode(item) {
  const code = String(item?.sfgBatchCode ?? item?.sfg_batch_code ?? '').trim();
  return code.startsWith('SFG-LOT-');
}

export function remainingStockForOrder(order, sfgGoods = []) {
  let sfgKg = 0;
  let fgKg = 0;
  (sfgGoods || []).forEach((item) => {
    if (!stockMatchesStrict(order, item)) return;
    if (isSfgLotBarcode(item)) return;
    const status = String(item?.status || '').trim().toLowerCase();
    if (NON_PENDING_STOCK_STATUS_SET.has(status)) return;
    const kg = availableKg(item);
    if (!(kg > STOCK_DUST_KG)) return;
    if (isFgLot(item)) fgKg += kg;
    else sfgKg += kg;
  });
  const pendingKg = round2(sfgKg + fgKg);
  return {
    sfgKg: round2(sfgKg),
    fgKg: round2(fgKg),
    pendingKg,
    hasLeftover: pendingKg > STOCK_DUST_KG
  };
}

export function readyForDispatchLots(stageInfo) {
  return (stageInfo?.activeLots || []).filter((lot) => lot.rollType === 'FG' && Number(lot.availableKg) > STOCK_DUST_KG);
}

function unchanged(order, reason) {
  return { action: 'none', changed: false, order, audit: null, reason };
}

function sameCloseKg(a, b) {
  const aMissing = a === null || a === undefined || a === '';
  const bMissing = b === null || b === undefined || b === '';
  if (aMissing && bMissing) return true;
  if (aMissing || bMissing) return false;
  const numA = round2(a);
  const numB = round2(b);
  return Number.isFinite(numA) && Number.isFinite(numB) && Math.abs(numA - numB) <= 0.01;
}

function sameClose(order, next) {
  return order.status === next.status
    && (order.closeMode || null) === (next.closeMode || null)
    && (order.overDispatchWarning || null) === (next.overDispatchWarning || null)
    && (order.closedBy || null) === (next.closedBy || null)
    && sameCloseKg(order.closeDispatchedKg ?? order.close_dispatched_kg ?? order.jobDetails?.closeDispatchedKg ?? null, next.closeDispatchedKg ?? null);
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

  const orderQty = Number(order.orderQtyKg) || 0;
  const dispatched = dispatchedKgForOrder(order, challans, shipments, { orders, ambiguousNames });
  const dispatchedKg = round2(dispatched.kg);
  const remaining = remainingStockForOrder(order, sfgGoods);
  const threshold = config.dispatchPct / 100;
  const ratio = orderQty > 0 ? dispatchedKg / orderQty : null;
  const aboveThreshold = Boolean(
    dispatched.hasDocument && orderQty > 0 && ratio !== null && ratio > threshold
  );
  const qualifies = aboveThreshold && !remaining.hasLeftover;
  const closeReason = `Dispatched ${dispatchedKg.toFixed(2)} kg is above ${config.dispatchPct}% of order quantity ${orderQty.toFixed(2)} kg with no pending SFG/FG stock.`;

  if (qualifies) {
    const next = {
      ...order,
      status: 'Completed',
      closeMode: 'auto',
      closeWrite: true,
      closedBy: 'auto-close',
      closedAt: order.closeMode === 'auto' && order.closedAt ? order.closedAt : now,
      closeReason,
      closeDispatchedKg: dispatchedKg,
      overDispatchWarning: null
    };
    if (sameClose(order, next)) return unchanged(order, 'already-auto-closed');
    return {
      action: 'close',
      changed: true,
      order: next,
      audit: `Auto-closed order ${order.id}. ${next.closeReason}`,
      reason: 'above-dispatch-threshold'
    };
  }

  if (order.status === 'Completed' && order.closeMode === 'auto') {
    const recordedAtClose = order.closeDispatchedKg ?? order.close_dispatched_kg ?? order.jobDetails?.closeDispatchedKg;
    if (recordedAtClose === null || recordedAtClose === undefined || recordedAtClose === '') {
      return unchanged(order, 'auto-closed-no-recorded-kg');
    }
    const droppedSinceClose = round2(dispatched.kg) < round2(recordedAtClose) - 0.01;
    if (!droppedSinceClose) {
      return unchanged(order, 'auto-closed-dispatch-not-dropped');
    }
    const nextStatus = dispatchedKg > 0 ? BALANCE_DISPATCH_PENDING : 'In Production';
    const next = {
      ...order,
      status: nextStatus,
      closeMode: null,
      closeWrite: true,
      closedBy: null,
      closedAt: null,
      closeReason: null,
      closeDispatchedKg: null,
      overDispatchWarning: null
    };
    return {
      action: 'reopen',
      changed: true,
      order: next,
      audit: `Reopened auto-closed order ${order.id} because dispatched kg dropped below close amount.`,
      reason: 'auto-dispatched-dropped'
    };
  }

  const hasUnqualifiedDispatch = dispatchedKg > 0 && orderQty > 0;
  if (hasUnqualifiedDispatch && order.status !== 'On Hold' && order.status !== BALANCE_DISPATCH_PENDING) {
    const next = { ...order, status: BALANCE_DISPATCH_PENDING, overDispatchWarning: null };
    return {
      action: 'partial',
      changed: true,
      order: next,
      audit: `Order ${order.id} stays open as Balance Dispatch Pending (${dispatchedKg} kg of ${orderQty} kg).`,
      reason: 'pending-dispatch-or-stock'
    };
  }

  if (isBalanceDispatchStatus(order.status) && order.status !== 'On Hold' && !hasUnqualifiedDispatch) {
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
    closeDispatchedKg: null,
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

export function canShowAdminClose(order, user) {
  if (!order || !isAdminRole(user)) return false;
  if (isCylinderOrder(order)) return false;
  return order.status !== 'Completed' && order.status !== 'Cancelled';
}

export function reopenWarningMessage(orderId) {
  return `Reopening Job ${orderId} will mark its current job summary as superseded. A revised summary will be emailed to the Admins when the job is closed again. Continue?`;
}

export function promptAdminCloseOrder(
  order,
  {
    currentUser,
    dispatchPct = ORDER_CLOSE_DISPATCH_PCT,
    onManualCloseOrder,
    promptFn = typeof window !== 'undefined' ? (m) => window.prompt(m) : () => null,
    confirmFn = typeof window !== 'undefined' ? (m) => window.confirm(m) : () => false,
    alertFn = typeof window !== 'undefined' ? (m) => window.alert(m) : () => {}
  } = {}
) {
  if (!isAdminRole(currentUser)) {
    alertFn('Only Admin can manually close an order.');
    return false;
  }
  const reason = promptFn(
    `Close order ${order?.id} at your discretion.\nThis overrides the >${dispatchPct}% auto-close rule.\nEnter the reason.`
  );
  if (!reason || !reason.trim()) return false;
  if (!confirmFn(`Close ${order?.id} as Completed?\n\n${reason.trim()}`)) return false;
  if (onManualCloseOrder) onManualCloseOrder(order, reason.trim());
  return true;
}

export function promptAdminReopenOrder(
  order,
  {
    currentUser,
    onManualReopenOrder,
    promptFn = typeof window !== 'undefined' ? (m) => window.prompt(m) : () => null,
    confirmFn = typeof window !== 'undefined' ? (m) => window.confirm(m) : () => false,
    alertFn = typeof window !== 'undefined' ? (m) => window.alert(m) : () => {}
  } = {}
) {
  if (!isAdminRole(currentUser)) {
    alertFn('Only Admin can reopen an order.');
    return false;
  }
  const reason = promptFn(`Reopen order ${order?.id}?\nEnter the reason.`);
  if (!reason || !reason.trim()) return false;
  if (!confirmFn(reopenWarningMessage(order?.id))) return false;
  if (onManualReopenOrder) onManualReopenOrder(order, reason.trim());
  return true;
}

export function orderClosedStockLabel(order) {
  return order?.status === 'Completed' ? ORDER_CLOSED_STOCK_FLAG : '';
}
