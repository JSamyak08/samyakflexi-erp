/**
 * Shared material indent numbering, consolidated PO-indent builder,
 * transactional coordinator, and PO PDF indent display helpers.
 */

import { loggedInActor, loggedInActorLabel } from './recordedPerson.js';

export const INDENT_FLOOR_SERIAL = 100;

export function indiaYear(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return String(new Date().getFullYear());
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
    }).format(date);
  } catch {
    return String(date.getFullYear());
  }
}

export function indiaTodayIso(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return new Date().toISOString().split('T')[0];
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const byType = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    if (byType.year && byType.month && byType.day) {
      return `${byType.year}-${byType.month}-${byType.day}`;
    }
  } catch {
    // Fallback to ISO slice below
  }
  return date.toISOString().split('T')[0];
}

export function parseIndentSerial(indentNo, year) {
  const targetYear = String(year || indiaYear()).trim();
  if (!/^[0-9]{4}$/.test(targetYear)) return null;
  const text = String(indentNo || '').trim().toLowerCase();
  const match = text.match(new RegExp(`^ind-${targetYear}-([0-9]+)$`));
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Shared sequential generator:
 * Format: IND-<YEAR>-<NUMBER> (e.g. IND-2026-101).
 * Continues after max(existing max for year, 100), so existing IND-2026-001..003
 * remain untouched and the first new indent is IND-2026-101.
 */
export function nextIndentNumber(existingIndents = [], now = new Date()) {
  const year = indiaYear(now);
  let highest = INDENT_FLOOR_SERIAL;
  for (const ind of existingIndents || []) {
    if (!ind) continue;
    for (const candidate of [ind.indentNo, ind.id, ind.payload?.indentNo, ind.payload?.id]) {
      const serial = parseIndentSerial(candidate, year);
      if (serial !== null && serial > highest) {
        highest = serial;
      }
    }
  }
  return `IND-${year}-${highest + 1}`;
}

export function normalizeIndentNumber(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.toLowerCase() === 'direct po') return null;
  return raw;
}

export function resolvePoIndentDisplay(poData = {}) {
  const rawNumber = normalizeIndentNumber(poData?.indentNumber ?? poData?.indent_number);
  const hasIndent = Boolean(rawNumber);
  const rawDate = String(poData?.indentDate ?? poData?.indent_date ?? '').trim();
  return {
    hasIndent,
    indentNumber: hasIndent ? rawNumber : 'Direct PO',
    indentDate: hasIndent ? rawDate : '',
  };
}

export function buildConsolidatedIndent({
  indentNo = null,
  date = indiaTodayIso(),
  poNumber = '',
  poDate = indiaTodayIso(),
  vendorName = '',
  selectedRequirements = [],
  editablePoItems = [],
  selectedReqKeys = [],
  currentUser = null,
  department = 'Order Planning & Procurement',
  remarks = '',
} = {}) {
  const reqByKey = new Map();
  for (const req of selectedRequirements || []) {
    if (!req) continue;
    const key = req.lineKey || (req.orderId && req.id ? `${req.orderId}::${req.id}` : req.id);
    if (key) reqByKey.set(String(key), req);
  }

  const lineSource = Array.isArray(editablePoItems) && editablePoItems.length > 0
    ? editablePoItems
    : (selectedRequirements || []);

  const items = lineSource.map((item, idx) => {
    const lineKey = String(item.lineKey || (item.orderId && item.id ? `${item.orderId}::${item.id}` : item.id || `line-${idx + 1}`));
    const meta = reqByKey.get(lineKey) || item;
    const filmDesc = `${meta.filmType || item.itemDesc || 'Raw Material'}${meta.micron && meta.micron !== '-' ? ` ${meta.micron}µ` : ''}`.trim();
    const widthNote = meta.widthMm && meta.widthMm !== '-' ? `${meta.widthMm}mm` : '';
    const spec = [filmDesc, widthNote ? `Width: ${widthNote}` : '', meta.orderId ? `Order: ${meta.orderId}` : '']
      .filter(Boolean)
      .join(' | ');
    return {
      id: item.id || meta.id || `item-${idx + 1}`,
      requirementId: item.requirementId || item.id || meta.id || null,
      requirementKey: lineKey,
      orderId: item.orderId || meta.orderId || null,
      jobName: meta.jobName || item.jobName || '',
      itemName: filmDesc,
      category: meta.category || 'Film Substrates',
      unit: meta.unit || 'Kg',
      reqQty: Number(item.qtyKg ?? meta.qtyKg ?? item.reqQty ?? 0) || 0,
      targetMachine: meta.orderId ? `Order ${meta.orderId}` : 'Order Procurement',
      spec,
    };
  });

  const orderIds = Array.from(new Set(items.map((it) => it.orderId).filter(Boolean).map(String)));
  const linkedOrderNames = Array.from(new Set((selectedRequirements || []).map((r) => r?.jobName).filter(Boolean).map(String)));
  const requirementKeys = Array.from(new Set([
    ...(selectedReqKeys || []).map(String),
    ...items.map((it) => it.requirementKey).filter(Boolean).map(String),
  ]));

  const actor = loggedInActor(currentUser);
  const raisedBy = actor.label || loggedInActorLabel(currentUser);
  const cleanIndentNo = normalizeIndentNumber(indentNo);

  return {
    ...(cleanIndentNo ? { id: cleanIndentNo, indentNo: cleanIndentNo } : { autoNumber: true }),
    date: date || indiaTodayIso(),
    priority: 'Normal',
    department,
    raisedBy,
    raisedByUserId: actor.userId || null,
    raisedByEmail: actor.email || null,
    userRole: actor.role || null,
    status: 'PO Issued',
    poNumber: String(poNumber || '').trim() || null,
    poDate: poDate || indiaTodayIso(),
    vendorName: String(vendorName || '').trim() || null,
    linkedOrderId: orderIds.length === 1 ? orderIds[0] : (orderIds.join(', ') || null),
    linkedOrderIds: orderIds,
    linkedOrderName: linkedOrderNames.join(', ') || null,
    linkedRequirements: requirementKeys,
    remarks: remarks || `Auto-generated from Order Management consolidated PO ${poNumber || ''}`.trim(),
    items,
  };
}

/**
 * All-or-nothing coordinator for Order Management consolidated PO + automatic indent.
 * Prefers single-transaction DB RPC (`saveConsolidatedRpc`) so either both rows
 * commit or Postgres rolls back both. Also supports client fallback hooks (used in
 * isolated unit tests) where the indent is deleted if the PO save fails.
 */
export async function createConsolidatedPoWithIndentTransactional({
  poData,
  indentDraft,
  saveConsolidatedRpc = null,
  saveIndentFallback = null,
  savePoFallback = null,
  deleteIndentFallback = null,
} = {}) {
  if (!poData || !String(poData.poNumber || '').trim()) {
    throw new Error('Purchase order number is required.');
  }
  if (!Array.isArray(poData.items) || poData.items.length === 0) {
    throw new Error('At least one material item is required to raise a consolidated PO.');
  }
  if (!indentDraft || !Array.isArray(indentDraft.items) || indentDraft.items.length === 0) {
    throw new Error('At least one material indent item is required.');
  }

  if (typeof saveConsolidatedRpc === 'function') {
    const result = await saveConsolidatedRpc(poData, indentDraft);
    if (!result || !result.po || !result.indent) {
      throw new Error('The consolidated PO and material indent save did not return saved records.');
    }
    return result;
  }

  if (typeof saveIndentFallback !== 'function' || typeof savePoFallback !== 'function') {
    throw new Error('Database connection is required to save both the material indent and purchase order atomically.');
  }

  const savedIndent = await saveIndentFallback(indentDraft);
  if (!savedIndent?.indentNo) {
    throw new Error('Failed to create material indent before saving the purchase order.');
  }

  const linkedPo = {
    ...poData,
    indentNumber: savedIndent.indentNo,
    indentDate: savedIndent.date || indentDraft.date || indiaTodayIso(),
  };

  try {
    const savedPo = await savePoFallback(linkedPo);
    return { po: savedPo || linkedPo, indent: savedIndent };
  } catch (poError) {
    if (typeof deleteIndentFallback === 'function') {
      try {
        await deleteIndentFallback(savedIndent.id || savedIndent.indentNo);
      } catch (cleanupErr) {
        throw new Error(
          `The purchase order failed (${poError.message || poError}) and rolling back indent ${savedIndent.indentNo} also failed (${cleanupErr.message || cleanupErr}).`
        );
      }
    }
    throw new Error(`The consolidated PO and material indent were not saved: ${poError.message || poError}`);
  }
}

export function translatePurchaseOrderSchemaError(error, contextName = 'purchase_orders') {
  if (!error) return error;
  const code = String(error.code || '');
  const message = String(error.message || '');
  const details = String(error.details || '');
  const combined = `${message} ${details}`.toLowerCase();
  const isSchemaCache = code === 'PGRST204' || combined.includes('schema cache') || combined.includes('could not find the');
  if (isSchemaCache && (combined.includes('indent_date') || combined.includes('indent_number'))) {
    const col = combined.includes('indent_date') ? 'indent_date' : 'indent_number';
    const wrapped = new Error(
      `Purchase order could not be saved because the database is missing column purchase_orders.${col} (PostgREST ${code || 'PGRST204'} / schema cache). Apply migration 20261205100000_purchase_order_indents_and_numbering.sql (and 20261205110000_tighten_indent_rpc_role_gates.sql) so the indent link is not lost.`
    );
    wrapped.code = error.code || 'PGRST204';
    wrapped.details = error.details;
    wrapped.hint = error.hint;
    return wrapped;
  }
  const rpcContexts = new Set([
    'allocate_indent_number',
    'release_indent_number',
    'save_material_indent',
    'create_consolidated_order_po_with_indent',
  ]);
  const isRpcContext = rpcContexts.has(String(contextName || '').trim())
    || combined.includes('allocate_indent_number')
    || combined.includes('create_consolidated_order_po_with_indent');
  const isMissingRpc = isRpcContext && (
    code === 'PGRST202'
    || code === '42883'
    || combined.includes('could not find the function')
  );
  if (isMissingRpc) {
    const wrapped = new Error(
      `Purchase order indent operation failed because database RPC ${contextName} is missing. Apply migrations 20261205100000_purchase_order_indents_and_numbering.sql and 20261205110000_tighten_indent_rpc_role_gates.sql before saving.`
    );
    wrapped.code = error.code;
    wrapped.details = error.details;
    wrapped.hint = error.hint;
    return wrapped;
  }
  return error;
}
