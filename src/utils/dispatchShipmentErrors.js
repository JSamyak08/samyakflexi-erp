/**
 * Pure error-mapping helpers for dispatch shipment (packing list) saves.
 */

export function isInvoiceNoConflict(error) {
  const code = String(error?.code || '');
  const text = `${error?.message || ''} ${error?.details || ''} ${error?.hint || ''}`.toLowerCase();
  return code === '23505' && text.includes('dispatch_shipments_invoice_no_uniq');
}

export function invoiceNoDuplicateMessage(invoiceNo, existingDispatchId) {
  const number = String(invoiceNo || '').trim() || 'This invoice number';
  const existing = String(existingDispatchId || '').trim();
  return existing
    ? `Invoice number ${number} is already used on packing list ${existing}.`
    : `Invoice number ${number} is already used on another packing list.`;
}

export function packingListDuplicateMessage(dispatchId) {
  const number = String(dispatchId || '').trim() || 'This number';
  return `Packing list number ${number} is already used. Existing lists keep their numbers.`;
}

export function isPackingListConflict(error) {
  if (isInvoiceNoConflict(error)) return false;
  const code = String(error?.code || '');
  const message = String(error?.message || error?.details || '').toLowerCase();
  return code === '23505'
    || message.includes('already used')
    || message.includes('cannot overwrite');
}

export function escapeIlikePattern(value) {
  return String(value || '').trim().replace(/[\\%_]/g, '\\$&');
}

export async function lookupInvoiceConflictingPackingListWithClient(client, invoiceNo, currentDispatchId) {
  const trimmed = String(invoiceNo || '').trim();
  if (!trimmed || !client) return '';
  const escaped = escapeIlikePattern(trimmed);
  const { data } = await client
    .from('dispatch_shipments')
    .select('dispatch_id, invoice_no')
    .ilike('invoice_no', escaped)
    .neq('dispatch_id', String(currentDispatchId || ''))
    .limit(5);
  const target = trimmed.toLowerCase();
  const match = (data || []).find((row) => (
    String(row?.invoice_no || '').trim().toLowerCase() === target
    && String(row?.dispatch_id || '') !== String(currentDispatchId || '')
  ));
  return String(match?.dispatch_id || '').trim();
}

export async function resolveDispatchShipmentError(error, payload, { findConflict } = {}) {
  if (isInvoiceNoConflict(error)) {
    let existingId = '';
    try {
      if (typeof findConflict === 'function') {
        existingId = await findConflict(payload?.invoice_no, payload?.dispatch_id);
      }
    } catch {
      existingId = '';
    }
    return new Error(invoiceNoDuplicateMessage(payload?.invoice_no, existingId));
  }
  if (isPackingListConflict(error)) {
    return new Error(packingListDuplicateMessage(payload?.dispatch_id));
  }
  return null;
}
