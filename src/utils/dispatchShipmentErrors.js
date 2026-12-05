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
