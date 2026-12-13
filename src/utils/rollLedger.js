/** Saved meters on a balance roll. A parent length or a job total is not used. */
export function ledgerRollMeters(roll, barcode) {
  if (!/-BAL$/i.test(String(barcode || '').trim())) return null;
  const meters = Number(roll?.lengthMeters ?? roll?.length_meters);
  return Number.isFinite(meters) && meters > 0 ? meters : null;
}

export function openRollConsumptionWarnings(rows) {
  return (rows || []).filter((row) => String(row?.status || 'open') === 'open' && String(row?.reason || '').trim());
}

export function rollLedgerJobLink(entry) {
  const orderId = String(entry?.orderId || entry?.order_id || '').trim();
  const recordId = String(entry?.productionRecordId || entry?.production_record_id || '').trim();
  const stage = String(entry?.stage || '').trim();
  const jobName = String(entry?.jobName || entry?.job_name || '').trim();
  let href = '';
  if (orderId) href = `/orders/${encodeURIComponent(orderId)}`;
  else if (recordId) href = `/production/records/${encodeURIComponent(recordId)}`;
  const label = [orderId || jobName, stage].filter(Boolean).join(' · ');
  return { orderId, recordId, stage, jobName, href, label };
}

export function extractConversionId(entry) {
  if (!entry) return '';
  const scopeKey = String(entry.scopeKey || entry.scope_key || '').trim();
  if (scopeKey) {
    const stripped = scopeKey.replace(/^conv:/i, '').trim();
    if (stripped) return stripped;
  }
  const id = String(entry.id || '').trim();
  if (/^conv-(?:issue|receipt|balance):/i.test(id)) {
    const parts = id.split(':');
    if (parts[1]) return parts[1].trim();
  }
  return '';
}

export function mapRollLedgerRow(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    entryKind: row.entry_kind || row.entryKind || '',
    scopeKey: row.scope_key || row.scopeKey || '',
    barcode: row.barcode || '',
    parentBarcode: row.parent_barcode || row.parentBarcode || '',
    balanceBarcode: row.balance_barcode || row.balanceBarcode || '',
    qtyKg: Number(row.qty_kg ?? row.qtyKg) || 0,
    consumedKg: Number(row.consumed_kg ?? row.consumedKg) || 0,
    initialKg: Number(row.initial_kg ?? row.initialKg ?? row.parent_available_before ?? row.parentAvailableBefore) || 0,
    balanceKg: Number(row.balance_kg ?? row.balanceKg) || 0,
    appliedStockKg: Number(row.applied_stock_kg ?? row.appliedStockKg) || 0,
    qtySource: row.qty_source || row.qtySource || '',
    orderId: row.order_id || row.orderId || '',
    productionRecordId: row.production_record_id || row.productionRecordId || '',
    jobName: row.job_name || row.jobName || '',
    jobCode: row.job_code || row.jobCode || '',
    stage: row.stage || '',
    stockItemId: row.stock_item_id || row.stockItemId || '',
    occurredAt: row.occurred_at || row.occurredAt || null,
    itemName: row.item_name || row.itemName || '',
    filmType: row.film_type || row.filmType || '',
    vendorName: row.vendor_name || row.vendorName || '',
    batchNo: row.batch_no || row.batchNo || '',
    purchaseRate: Number(row.purchase_rate ?? row.purchaseRate ?? row.purchaseRatePerKg) || 0,
    grnNo: row.grn_no || row.grnNo || '',
    parentNetKg: Number(row.parent_net_kg ?? row.parentNetKg ?? row.originalNetWeightKg) || 0,
    parentInwardAt: row.parent_inward_at || row.parentInwardAt || row.parentInwardDatetime || null,
    micron: row.micron,
    widthMm: row.width_mm ?? row.widthMm,
    recordPayload: row.record_payload || row.recordPayload || null
  };
}

export function materialCoveredByRollLedger(material, record, entries) {
  const barcode = String(material?.barcode || material?.barcodeId || material?.barcode_id || '').trim().toLowerCase();
  if (!barcode) return false;
  const recordOrder = String(record?.orderId || record?.order_id || material?.orderId || material?.order_id || '').trim();
  const recordId = String(record?.id || '').trim();
  return (entries || []).some((entry) => {
    const kind = entry.entryKind || entry.entry_kind;
    if (kind !== 'issue') return false;
    if (String(entry.barcode || '').trim().toLowerCase() !== barcode) return false;
    const orderId = String(entry.orderId || entry.order_id || '').trim();
    const entryRecord = String(entry.productionRecordId || entry.production_record_id || '').trim();
    return (recordOrder && orderId && recordOrder === orderId)
      || (recordId && entryRecord && recordId === entryRecord);
  });
}

/** Ledger lines for one posted roll consumption. Net quantity is the consumed weight. */
export function rollLedgerTransactions(entries, rolls = []) {
  const list = (entries || []).filter(Boolean);
  return list.flatMap((entry) => {
    const link = rollLedgerJobLink(entry);
    const convId = extractConversionId(entry);
    const isConversion = [
      'conversion_issue',
      'conversion_receipt',
      'conversion_balance'
    ].includes(entry.entryKind);

    const refNo = isConversion
      ? (convId || link.jobName || link.orderId || 'Direct Slitting')
      : (link.jobName || link.orderId || 'Job');

    const subRef = isConversion
      ? (convId ? `Direct Slitting · ${convId}` : (link.label || 'Direct Slitting'))
      : link.label;

    const common = {
      date: entry.occurredAt,
      refNo,
      subRef,
      jobLink: link,
      orderId: link.orderId,
      stage: entry.stage || link.stage,
      partyName: isConversion ? 'Direct Roll Slitting' : (link.jobName || 'Production job'),
      subParty: isConversion
        ? (link.orderId ? `Order: ${link.orderId}` : (entry.vendorName ? `Vendor: ${entry.vendorName}` : 'Roll Slitting'))
        : (link.stage || 'Roll consumption'),
      barcode: entry.barcode || '',
      batchNo: entry.batchNo || entry.barcode || '',
      vendorName: entry.vendorName || '',
      itemName: entry.itemName || '',
      grnNo: entry.grnNo || '',
      parentNetKg: entry.parentNetKg || 0,
      ratePerKg: entry.purchaseRate || 0,
      unitPrice: entry.purchaseRate || 0,
      totalValue: 0,
      adjQtyKg: 0,
      legacy: false
    };

    if (entry.entryKind === 'balance_receipt') {
      const meters = ledgerRollMeters(
        (rolls || []).find((roll) => String(roll?.barcodeId || roll?.id || '').trim().toLowerCase() === String(entry.barcode || '').trim().toLowerCase()),
        entry.barcode
      );
      return [{
        ...common,
        txId: entry.id,
        category: 'inward',
        type: '📥 Balance roll returned',
        isPendingQC: false,
        isRejected: false,
        inwardQtyKg: entry.qtyKg,
        outwardQtyKg: 0,
        status: 'In Stock (RM)',
        subParty: [entry.vendorName ? `Vendor: ${entry.vendorName}` : '', entry.batchNo ? `Batch: ${entry.batchNo}` : ''].filter(Boolean).join(' · ') || link.stage || 'Roll consumption',
        notes: [
          `Balance roll ${entry.barcode || ''} returned to stock.`,
          entry.parentBarcode ? `Split from ${entry.parentBarcode}.` : '',
          entry.itemName ? `Item ${entry.itemName}.` : '',
          entry.grnNo ? `GRN ${entry.grnNo}.` : '',
          entry.parentNetKg ? `Original net ${entry.parentNetKg} kg.` : '',
          meters ? `Length ${meters} m.` : '',
          link.label
        ].filter(Boolean).join(' ')
      }];
    }

    if (entry.entryKind === 'conversion_receipt') {
      const rollMatch = (rolls || []).find((roll) => (
        String(roll?.barcodeId || roll?.barcode || roll?.id || '').trim().toLowerCase() === String(entry.barcode || '').trim().toLowerCase()
      ));
      const rollMeters = Number(rollMatch?.lengthMeters ?? rollMatch?.length_meters);
      const metersStr = Number.isFinite(rollMeters) && rollMeters > 0 ? `Length ${rollMeters} m.` : '';
      return [{
        ...common,
        txId: entry.id,
        category: 'inward',
        type: '📥 Direct Slitting Output',
        isPendingQC: false,
        isRejected: false,
        inwardQtyKg: entry.qtyKg,
        outwardQtyKg: 0,
        status: 'In Stock (RM)',
        subParty: [
          entry.vendorName ? `Vendor: ${entry.vendorName}` : '',
          entry.batchNo ? `Batch: ${entry.batchNo}` : '',
          link.orderId ? `Order: ${link.orderId}` : ''
        ].filter(Boolean).join(' · ') || 'Direct Slitting Output',
        notes: [
          `Direct slitting output roll ${entry.barcode || ''} (${entry.qtyKg} kg).`,
          entry.parentBarcode ? `Slit from parent roll ${entry.parentBarcode}.` : '',
          entry.itemName ? `Item: ${entry.itemName}.` : '',
          entry.grnNo ? `GRN ${entry.grnNo}.` : '',
          metersStr,
          convId ? `Slitting Ref: ${convId}.` : ''
        ].filter(Boolean).join(' ')
      }];
    }

    if (entry.entryKind === 'conversion_balance') {
      const meters = ledgerRollMeters(
        (rolls || []).find((roll) => String(roll?.barcodeId || roll?.id || '').trim().toLowerCase() === String(entry.barcode || '').trim().toLowerCase()),
        entry.barcode
      );
      return [{
        ...common,
        txId: entry.id,
        category: 'inward',
        type: '📥 Slitting Balance Roll',
        isPendingQC: false,
        isRejected: false,
        inwardQtyKg: entry.qtyKg,
        outwardQtyKg: 0,
        status: 'In Stock (RM)',
        subParty: [
          entry.vendorName ? `Vendor: ${entry.vendorName}` : '',
          entry.batchNo ? `Batch: ${entry.batchNo}` : '',
          'Balance Roll'
        ].filter(Boolean).join(' · '),
        notes: [
          `Slitting balance roll ${entry.barcode || ''} returned to stock (${entry.qtyKg} kg).`,
          entry.parentBarcode ? `Leftover from parent roll ${entry.parentBarcode}.` : '',
          entry.itemName ? `Item: ${entry.itemName}.` : '',
          entry.grnNo ? `GRN ${entry.grnNo}.` : '',
          meters ? `Length ${meters} m.` : '',
          convId ? `Slitting Ref: ${convId}.` : ''
        ].filter(Boolean).join(' ')
      }];
    }

    if (entry.entryKind === 'conversion_issue') {
      const matchingBalance = list.find((b) => (
        b.entryKind === 'conversion_balance'
        && (
          (entry.scopeKey && b.scopeKey && b.scopeKey === entry.scopeKey)
          || (entry.barcode && b.parentBarcode && b.parentBarcode.toLowerCase() === entry.barcode.toLowerCase())
          || (entry.id && b.id && b.id.replace(/^conv-balance:/i, '') === entry.id.replace(/^conv-issue:/i, ''))
        )
      ));
      const balanceKg = matchingBalance ? (matchingBalance.qtyKg || matchingBalance.balanceKg || 0) : (entry.balanceKg || 0);
      const consumedKg = entry.consumedKg || entry.qtyKg || 0;
      const inputKg = entry.initialKg > 0
        ? entry.initialKg
        : (balanceKg > 0 ? Number((consumedKg + balanceKg).toFixed(4)) : consumedKg);

      return [{
        ...common,
        txId: entry.id,
        category: 'usage',
        type: '📤 Direct Slitting Issue',
        inwardQtyKg: 0,
        outwardQtyKg: inputKg,
        status: 'Issued to Direct Slitting',
        subParty: [
          entry.vendorName ? `Vendor: ${entry.vendorName}` : '',
          entry.batchNo ? `Batch: ${entry.batchNo}` : '',
          'Direct Slitting Issue'
        ].filter(Boolean).join(' · '),
        notes: [
          `Direct slitting source roll ${entry.barcode || ''}.`,
          `Input: ${inputKg} kg.`,
          `Net consumed: ${consumedKg} kg.`,
          balanceKg > 0
            ? `Leftover balance returned: ${balanceKg} kg (${matchingBalance?.barcode || entry.balanceBarcode || 'balance roll'}).`
            : 'Fully consumed in slitting.',
          convId ? `Slitting Ref: ${convId}.` : ''
        ].filter(Boolean).join(' ')
      }];
    }

    if (entry.entryKind === 'roll_transfer') {
      const payload = entry.recordPayload || entry.record_payload || {};
      const fromOrder = String(payload.fromOrderId || payload.from_order_id || '').trim();
      const toOrder = String(payload.toOrderId || payload.to_order_id || link.orderId || '').trim();
      const transferKg = Number(entry.qtyKg ?? entry.qty_kg ?? payload.qtyKg ?? payload.qty_kg) || 0;
      const transferRoute = [
        fromOrder ? `from ${fromOrder}` : '',
        toOrder ? `to ${toOrder}` : ''
      ].filter(Boolean).join(' ');
      return [{
        ...common,
        txId: entry.id,
        category: 'transfer',
        type: '🔁 Balance roll transfer',
        inwardQtyKg: 0,
        outwardQtyKg: 0,
        status: 'Transferred',
        subParty: transferRoute || link.label || 'Balance roll transfer',
        notes: [
          `Balance roll ${entry.barcode || ''} transferred${transferRoute ? ` (${transferRoute})` : ''}: ${transferKg} kg.`,
          'Item stock totals unchanged.'
        ].filter(Boolean).join(' ')
      }];
    }

    if (entry.entryKind !== 'issue') return [];
    return [{
      ...common,
      txId: entry.id,
      category: 'usage',
      type: '📤 Job roll issue',
      inwardQtyKg: 0,
      outwardQtyKg: entry.qtyKg,
      status: 'Issued to job',
      notes: `Net consumed ${entry.consumedKg || 0} kg. ${link.label}`
    }];
  });
}
