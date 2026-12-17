/** Saved meters on a balance roll. A parent length or a job total is not used. */
export function ledgerRollMeters(roll, barcode) {
  if (!/-BAL$/i.test(String(barcode || '').trim())) return null;
  const meters = Number(roll?.lengthMeters ?? roll?.length_meters);
  return Number.isFinite(meters) && meters > 0 ? meters : null;
}

export function formatLedgerKg(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return String(Number(num.toFixed(2)));
}

function roundLedgerKg(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Number(num.toFixed(2));
}

function normCode(value) {
  return String(value || '').trim().toLowerCase();
}

export function formatHoldNote(heldKg, heldByOrder = '') {
  const kg = roundLedgerKg(heldKg);
  if (!(kg > 0)) return '';
  const order = String(heldByOrder || '').trim() || 'another order';
  return `${formatLedgerKg(kg)} kg held, used by ${order}`;
}

export function formatBalanceGapNote(receiptKg, rollKg) {
  const rec = roundLedgerKg(receiptKg);
  const roll = Number(rollKg);
  if (!(rec > 0) || !Number.isFinite(roll)) return '';
  const roundedRoll = roundLedgerKg(roll);
  const gap = roundLedgerKg(Math.abs(roundedRoll - rec));
  if (gap < 0.01) return '';
  return `Balance receipt ${formatLedgerKg(rec)} kg vs balance roll ${formatLedgerKg(roundedRoll)} kg (${formatLedgerKg(gap)} kg gap)`;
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
    appliedStockKg: (row.applied_stock_kg !== undefined && row.applied_stock_kg !== null)
      ? (Number(row.applied_stock_kg) || 0)
      : ((row.appliedStockKg !== undefined && row.appliedStockKg !== null) ? (Number(row.appliedStockKg) || 0) : null),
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
    stockHeld: Boolean(row.stock_held ?? row.stockHeld),
    heldKg: row.held_kg !== undefined && row.held_kg !== null ? (Number(row.held_kg) || 0) : (row.heldKg !== undefined && row.heldKg !== null ? (Number(row.heldKg) || 0) : 0),
    heldRequestedKg: row.held_requested_kg ?? row.heldRequestedKg ?? null,
    resolvedHoldRequestedKg: row.resolved_hold_requested_kg ?? row.resolvedHoldRequestedKg ?? null,
    heldByOrder: String(row.held_by_order || row.heldByOrder || '').trim(),
    recordPayload: row.record_payload || row.recordPayload || null
  };
}

function hasHoldHistory(entry) {
  if (!entry) return false;
  if (entry.stockHeld ?? entry.stock_held) return true;
  const resolvedReq = entry.resolvedHoldRequestedKg ?? entry.resolved_hold_requested_kg;
  return resolvedReq !== null && resolvedReq !== undefined;
}

function findMatchingLedgerEntry(entries, kind, { barcode = '', parentBarcode = '', recordId = '', orderId = '' } = {}) {
  const targetCode = normCode(barcode);
  const targetParent = normCode(parentBarcode);
  const recKey = String(recordId || '').trim();
  const ordKey = normCode(orderId);
  const candidates = (entries || []).filter((entry) => {
    if (!entry || (entry.entryKind || entry.entry_kind) !== kind) return false;
    if (targetCode && normCode(entry.barcode) === targetCode) return true;
    if (targetParent && normCode(entry.parentBarcode || entry.parent_barcode) === targetParent) return true;
    return false;
  });
  if (candidates.length === 0) return null;
  if (recKey) {
    const byRec = candidates.find((c) => String(c.productionRecordId || c.production_record_id || '').trim() === recKey);
    if (byRec) return byRec;
  }
  if (ordKey) {
    const byOrd = candidates.find((c) => normCode(c.orderId || c.order_id) === ordKey);
    if (byOrd) return byOrd;
  }
  return candidates[0];
}

function findStockRollByCode(rolls, barcode) {
  const target = normCode(barcode);
  if (!target) return null;
  return (rolls || []).find((roll) => (
    normCode(roll?.barcodeId || roll?.barcode_id || roll?.barcode || roll?.id) === target
  )) || null;
}

function hasLiveBalanceRollIssue(entries, balCode) {
  const target = normCode(balCode);
  if (!target) return false;
  return (entries || []).some((entry) => {
    if (!entry || (entry.entryKind || entry.entry_kind) !== 'issue') return false;
    if (normCode(entry.barcode) !== target) return false;
    const kg = Number(entry.consumedKg ?? entry.consumed_kg ?? entry.record_consumed ?? entry.print_consumed);
    return !Number.isFinite(kg) || kg > 0;
  });
}

function isBalanceRollReturnedInStockRm(balRoll, balCode, entries) {
  if (!balRoll) return false;
  const status = String(balRoll.status || '').trim();
  if (!/^in stock \(rm\)$/i.test(status)) return false;
  if (hasLiveBalanceRollIssue(entries, balRoll.barcodeId || balRoll.barcode_id || balCode)) return false;
  const net = balRoll.netWeightKg ?? balRoll.net_weight_kg;
  const avail = balRoll.availableWeightKg ?? balRoll.available_weight_kg;
  if (avail !== null && avail !== undefined && net !== null && net !== undefined) {
    const netNum = Number(net);
    const availNum = Number(avail);
    if (Number.isFinite(netNum) && Number.isFinite(availNum) && Math.abs(roundLedgerKg(availNum) - roundLedgerKg(netNum)) >= 0.01) {
      return false;
    }
  }
  return true;
}

export function resolveInputRollConsumption(roll, { recordId = '', orderId = '', ledgerEntries = [], inventoryRolls = [] } = {}) {
  const barcode = String(roll?.barcodeId || roll?.barcode || '').trim();
  const fallbackConsumed = roundLedgerKg(roll?.consumedWeightKg ?? roll?.consumedKg ?? roll?.netConsumedQtyKg);
  if (!barcode) {
    return {
      bookedKg: fallbackConsumed,
      isHeld: false,
      heldKg: 0,
      heldByOrder: '',
      holdNote: '',
      receiptKg: null,
      rollKg: null,
      gapKg: 0,
      gapNote: ''
    };
  }
  const issue = findMatchingLedgerEntry(ledgerEntries, 'issue', { barcode, recordId, orderId });
  const balCode = String(issue?.balanceBarcode || issue?.balance_barcode || `${barcode}-BAL`).trim();
  const receipt = findMatchingLedgerEntry(ledgerEntries, 'balance_receipt', {
    barcode: balCode,
    parentBarcode: barcode,
    recordId: recordId || issue?.productionRecordId || issue?.production_record_id || '',
    orderId: orderId || issue?.orderId || issue?.order_id || ''
  });
  const balRoll = findStockRollByCode(inventoryRolls, receipt?.barcode || balCode);
  const balReturnedInStock = isBalanceRollReturnedInStockRm(balRoll, receipt?.barcode || balCode, ledgerEntries);

  const hasLedgerIssue = Boolean(issue);
  const isHeld = Boolean(issue && (issue.stockHeld ?? issue.stock_held));
  const hasHold = hasHoldHistory(issue);
  const rawApplied = issue ? (issue.appliedStockKg ?? issue.applied_stock_kg) : null;
  const rawConsumed = issue ? (issue.consumedKg ?? issue.consumed_kg) : null;
  const bookedRaw = hasHold
    ? (isHeld
      ? ((rawApplied !== null && rawApplied !== undefined) ? Number(rawApplied) : Number(rawConsumed ?? fallbackConsumed))
      : Number(rawConsumed ?? fallbackConsumed))
    : fallbackConsumed;
  const bookedKg = hasHold ? roundLedgerKg(bookedRaw) : fallbackConsumed;
  const showHold = isHeld && !balReturnedInStock;
  const heldKg = showHold ? roundLedgerKg(issue.heldKg ?? issue.held_kg) : 0;
  const heldByOrder = showHold ? String(issue.heldByOrder || issue.held_by_order || 'another order').trim() : '';
  const holdNote = showHold ? formatHoldNote(heldKg, heldByOrder) : '';

  const receiptKg = receipt ? roundLedgerKg(receipt.qtyKg ?? receipt.qty_kg ?? receipt.balanceKg ?? receipt.balance_kg) : null;
  const rawRollWeight = balRoll ? (balRoll.netWeightKg ?? balRoll.net_weight_kg) : null;
  const rollKg = rawRollWeight !== null && rawRollWeight !== undefined ? roundLedgerKg(rawRollWeight) : null;
  const issueOrder = normCode(orderId || issue?.orderId || issue?.order_id || receipt?.orderId || receipt?.order_id);
  const balOwner = normCode(balRoll?.orderId ?? balRoll?.order_id);
  const balNormCode = normCode(receipt?.barcode || balCode);
  let ownedByOtherAfterReturn = false;
  if (balOwner) {
    ownedByOtherAfterReturn = Boolean(!issueOrder || balOwner !== issueOrder);
  } else {
    const transfersForBal = (ledgerEntries || []).filter((e) => (
      e && (e.entryKind || e.entry_kind) === 'roll_transfer' && normCode(e.barcode) === balNormCode
    ));
    if (transfersForBal.length > 0) {
      let latest = transfersForBal[transfersForBal.length - 1];
      let latestTime = latest?.occurredAt ? Date.parse(latest.occurredAt) : NaN;
      for (const tr of transfersForBal) {
        const t = tr?.occurredAt ? Date.parse(tr.occurredAt) : NaN;
        if (Number.isFinite(t) && (!Number.isFinite(latestTime) || t >= latestTime)) {
          latest = tr;
          latestTime = t;
        }
      }
      const payload = latest?.recordPayload || latest?.record_payload || {};
      const latestTarget = normCode(payload.toOrderId || payload.to_order_id || latest?.orderId || latest?.order_id);
      ownedByOtherAfterReturn = Boolean(latestTarget && (!issueOrder || latestTarget !== issueOrder));
    }
  }
  const gapNote = (!isHeld && receiptKg > 0 && rollKg !== null && balReturnedInStock && ownedByOtherAfterReturn)
    ? formatBalanceGapNote(receiptKg, rollKg)
    : '';
  const gapKg = gapNote ? roundLedgerKg(Math.abs(rollKg - receiptKg)) : 0;

  return {
    hasLedgerIssue,
    hasHoldHistory: hasHold,
    bookedKg,
    isHeld,
    heldKg,
    heldByOrder,
    holdNote,
    receiptKg,
    rollKg,
    gapKg,
    gapNote
  };
}

function recordMatchesLedgerIssue(entry, { recordId = '', orderId = '' } = {}) {
  const entryRec = String(entry?.productionRecordId || entry?.production_record_id || '').trim();
  const entryOrd = normCode(entry?.orderId || entry?.order_id);
  if (recordId && entryRec) return entryRec === recordId;
  if (orderId && entryOrd) return entryOrd === normCode(orderId);
  return false;
}

export function applyLedgerHoldToRecord(record, { ledgerEntries = [], inventoryRolls = [] } = {}) {
  if (!record || typeof record !== 'object') return record;
  const entries = Array.isArray(ledgerEntries) ? ledgerEntries : [];
  const rolls = Array.isArray(inventoryRolls) ? inventoryRolls : [];
  if (entries.length === 0 && rolls.length === 0) return record;

  const recordId = String(record.id || '').trim();
  const orderId = String(record.orderId || record.order_id || '').trim();
  let anyHeld = false;

  const inputRolls = Array.isArray(record.inputRollsList) ? record.inputRollsList : [];
  const seenInputBarcodes = new Set();
  const nextInputRolls = inputRolls.map((roll) => {
    const code = normCode(roll?.barcodeId || roll?.barcode);
    if (code) seenInputBarcodes.add(code);
    const resolved = resolveInputRollConsumption(roll, { recordId, orderId, ledgerEntries: entries, inventoryRolls: rolls });
    const rollSavedKg = roundLedgerKg(roll?.consumedWeightKg ?? roll?.consumedKg);
    const bookedChanged = resolved.hasHoldHistory && Math.abs(resolved.bookedKg - rollSavedKg) >= 0.005;
    if (resolved.isHeld || bookedChanged) anyHeld = true;
    if (!resolved.hasHoldHistory && !resolved.gapNote && !roll?.holdNote) return roll;
    if (!resolved.isHeld && !bookedChanged && !resolved.gapNote && !roll?.holdNote) return roll;
    return {
      ...roll,
      consumedWeightKg: resolved.hasHoldHistory ? resolved.bookedKg : roll.consumedWeightKg,
      consumedKg: resolved.hasHoldHistory ? resolved.bookedKg : roll.consumedKg,
      heldKg: resolved.heldKg || undefined,
      heldByOrder: resolved.heldByOrder || undefined,
      holdNote: resolved.holdNote || undefined,
      gapNote: resolved.gapNote || undefined
    };
  });

  const materials = Array.isArray(record.materialsList) ? record.materialsList : [];
  const seenMaterialBarcodes = new Set();
  let costDeltaRemoved = false;
  const nextMaterials = materials.map((mat) => {
    const barcode = String(mat?.barcode || mat?.barcodeId || '').trim();
    const rate = Number(mat.unitPricePerKg ?? mat.ratePerKg ?? mat.rate) || 0;
    const matSavedKg = roundLedgerKg(mat?.netConsumedQtyKg ?? mat?.consumedKg ?? mat?.issueQtyKg);
    if (barcode) {
      seenMaterialBarcodes.add(normCode(barcode));
      const resolved = resolveInputRollConsumption(
        { barcodeId: barcode, netConsumedQtyKg: matSavedKg },
        { recordId, orderId, ledgerEntries: entries, inventoryRolls: rolls }
      );
      const bookedChanged = resolved.hasHoldHistory && Math.abs(resolved.bookedKg - matSavedKg) >= 0.005;
      if (!resolved.isHeld && !bookedChanged && !mat?.holdNote) return mat;
      anyHeld = true;
      costDeltaRemoved = true;
      return {
        ...mat,
        netConsumedQtyKg: resolved.bookedKg,
        totalMaterialCost: rate > 0 ? Math.round(resolved.bookedKg * rate) : mat.totalMaterialCost,
        heldKg: resolved.heldKg || undefined,
        heldByOrder: resolved.heldByOrder || undefined,
        holdNote: resolved.holdNote || undefined
      };
    }
    const matItemId = String(mat?.stockItemId || mat?.itemId || '').trim();
    const recInputBarcodes = new Set(
      inputRolls.map((r) => normCode(r?.barcodeId || r?.barcode)).filter(Boolean)
    );
    const matchingIssues = entries.filter((entry) => {
      if (!entry || (entry.entryKind || entry.entry_kind) !== 'issue') return false;
      if (!recordMatchesLedgerIssue(entry, { recordId, orderId })) return false;
      const entryItemId = String(entry.stockItemId || entry.stock_item_id || '').trim();
      if (matItemId && entryItemId) return matItemId === entryItemId;
      return recInputBarcodes.has(normCode(entry.barcode));
    });
    if (matchingIssues.length === 0 || !matchingIssues.some(hasHoldHistory)) return mat;
    let totalBooked = 0;
    let anyUnbarcodedHeld = false;
    let firstHeldKg = 0;
    let firstHeldByOrder = '';
    const notes = [];
    for (const entry of matchingIssues) {
      const res = resolveInputRollConsumption(
        { barcodeId: entry.barcode, consumedWeightKg: entry.appliedStockKg ?? entry.consumedKg },
        { recordId, orderId, ledgerEntries: entries, inventoryRolls: rolls }
      );
      totalBooked = roundLedgerKg(totalBooked + res.bookedKg);
      if (res.isHeld) anyUnbarcodedHeld = true;
      if (res.holdNote && !notes.includes(res.holdNote)) notes.push(res.holdNote);
      if (!firstHeldKg && res.heldKg > 0) firstHeldKg = res.heldKg;
      if (!firstHeldByOrder && res.heldByOrder) firstHeldByOrder = res.heldByOrder;
    }
    const bookedChanged = Math.abs(totalBooked - matSavedKg) >= 0.005;
    if (!anyUnbarcodedHeld && !bookedChanged && !mat?.holdNote) return mat;
    anyHeld = true;
    costDeltaRemoved = true;
    return {
      ...mat,
      netConsumedQtyKg: totalBooked,
      totalMaterialCost: rate > 0 ? Math.round(totalBooked * rate) : mat.totalMaterialCost,
      heldKg: firstHeldKg || undefined,
      heldByOrder: firstHeldByOrder || undefined,
      holdNote: notes.join('; ') || undefined
    };
  });

  // CP, CC & CX: Add ledger-only input/materials lines when the issue is or was a hold
  // (stock_held = true or resolved_hold_requested_kg IS NOT NULL).
  // Skip input push when the roll is already in inputRollsList, and skip materials push
  // only when the record already has a materials line for that roll (same barcode or same unbarcoded stock item).
  for (const entry of entries) {
    if (!entry || (entry.entryKind || entry.entry_kind) !== 'issue') continue;
    if (!hasHoldHistory(entry)) continue;
    if (!recordMatchesLedgerIssue(entry, { recordId, orderId })) continue;
    const code = String(entry.barcode || '').trim();
    const codeNorm = normCode(code);
    if (!codeNorm) continue;
    const alreadyInInput = seenInputBarcodes.has(codeNorm);
    const itemId = String(entry.stockItemId || entry.stock_item_id || '').trim();
    const hasUnbarcodedSameItem = Boolean(itemId) && materials.some((m) => (
      !String(m?.barcode || m?.barcodeId || '').trim()
      && String(m?.stockItemId || m?.itemId || '').trim() === itemId
    ));
    const alreadyInMaterials = seenMaterialBarcodes.has(codeNorm) || hasUnbarcodedSameItem;
    if (alreadyInInput && alreadyInMaterials) continue;
    const resolved = resolveInputRollConsumption(
      { barcodeId: code, consumedWeightKg: entry.appliedStockKg ?? entry.consumedKg },
      { recordId, orderId, ledgerEntries: entries, inventoryRolls: rolls }
    );
    if (!(resolved.bookedKg > 0)) continue;
    anyHeld = true;
    if (!alreadyInInput) {
      seenInputBarcodes.add(codeNorm);
      nextInputRolls.push({
        barcodeId: code,
        barcode: code,
        initialWeightKg: (Number(entry.initialKg ?? entry.initial_kg ?? entry.parentNetKg ?? entry.parent_net_kg) || 0) || undefined,
        consumedWeightKg: resolved.bookedKg,
        consumedKg: resolved.bookedKg,
        filmType: entry.filmType || entry.film_type || undefined,
        micron: entry.micron ?? undefined,
        widthMm: entry.widthMm ?? entry.width_mm ?? undefined,
        stage: entry.stage || record.stage || 'Printing',
        heldKg: resolved.heldKg || undefined,
        heldByOrder: resolved.heldByOrder || undefined,
        holdNote: resolved.holdNote || undefined,
        heldFromRemovedInput: true
      });
    }
    if (!alreadyInMaterials) {
      seenMaterialBarcodes.add(codeNorm);
      costDeltaRemoved = true;
      const rate = Number(entry.purchaseRate ?? entry.purchase_rate) || 0;
      nextMaterials.push({
        id: `held-mat-${entry.id || code}`,
        stockItemId: itemId || undefined,
        itemId: itemId || undefined,
        materialName: entry.itemName || entry.item_name || entry.filmType || entry.film_type || code,
        category: 'Film Substrates',
        filmType: entry.filmType || entry.film_type || entry.itemName || entry.item_name || undefined,
        micron: entry.micron ?? undefined,
        widthMm: entry.widthMm ?? entry.width_mm ?? undefined,
        barcode: code,
        issueQtyKg: resolved.bookedKg,
        returnQtyKg: 0,
        netConsumedQtyKg: resolved.bookedKg,
        consumedKg: resolved.bookedKg,
        unitPricePerKg: rate || undefined,
        totalMaterialCost: rate > 0 ? Math.round(resolved.bookedKg * rate) : undefined,
        heldKg: resolved.heldKg || undefined,
        heldByOrder: resolved.heldByOrder || undefined,
        holdNote: resolved.holdNote || undefined,
        ...(!alreadyInInput ? { heldFromRemovedInput: true } : {})
      });
    }
  }

  if (!anyHeld && nextInputRolls.every((r, idx) => r === inputRolls[idx]) && nextInputRolls.length === inputRolls.length) {
    return record;
  }

  return {
    ...record,
    inputRollsList: nextInputRolls,
    materialsList: nextMaterials,
    // Recompute totals dynamically instead of trusting stale pre-hold snapshots
    ...(costDeltaRemoved ? { totalMaterialCostRs: undefined, finalProductionCostRs: undefined } : {})
  };
}

export function buildMaterialUsageLedgerLine(
  mat,
  rec,
  {
    ledgerEntries = [],
    inventoryRolls = [],
    unitStr = 'kg',
    rate = 0,
    customBarcode = '',
    itemLastBatch = ''
  } = {}
) {
  const recId = String(rec?.id || '').trim();
  const recOrderId = String(rec?.orderId || rec?.order_id || '').trim();
  const entries = Array.isArray(ledgerEntries) ? ledgerEntries : [];
  const rolls = Array.isArray(inventoryRolls) ? inventoryRolls : [];
  const matBarcode = String(mat?.barcode || mat?.barcodeId || '').trim();
  const rawQty = roundLedgerKg(mat?.netConsumedQtyKg ?? mat?.consumedKg ?? mat?.issueQtyKg);

  let bookedQty = rawQty;
  let heldKg = Number(mat?.heldKg) || 0;
  let heldByOrder = String(mat?.heldByOrder || '').trim();
  let holdNote = String(mat?.holdNote || '').trim();
  let gapNote = String(mat?.gapNote || '').trim();

  if (matBarcode) {
    const resolved = resolveInputRollConsumption(
      { barcodeId: matBarcode, consumedWeightKg: rawQty },
      { recordId: recId, orderId: recOrderId, ledgerEntries: entries, inventoryRolls: rolls }
    );
    if (resolved.hasHoldHistory) {
      bookedQty = resolved.bookedKg;
    }
    if (resolved.isHeld) {
      heldKg = resolved.heldKg;
      heldByOrder = resolved.heldByOrder;
      holdNote = resolved.holdNote;
    }
    if (resolved.gapNote) gapNote = resolved.gapNote;
  } else if (entries.length > 0 && (recId || recOrderId)) {
    const matItemId = String(mat?.stockItemId || mat?.itemId || '').trim();
    const recInputBarcodes = new Set(
      (rec?.inputRollsList || []).map((r) => normCode(r?.barcodeId || r?.barcode)).filter(Boolean)
    );
    const matchingIssues = entries.filter((entry) => {
      if (!entry || (entry.entryKind || entry.entry_kind) !== 'issue') return false;
      if (!recordMatchesLedgerIssue(entry, { recordId: recId, orderId: recOrderId })) return false;
      const entryItemId = String(entry.stockItemId || entry.stock_item_id || '').trim();
      if (matItemId && entryItemId) return matItemId === entryItemId;
      return recInputBarcodes.has(normCode(entry.barcode));
    });
    if (matchingIssues.some(hasHoldHistory)) {
      const notes = [];
      let totalBooked = 0;
      let firstHeldKg = 0;
      let firstHeldByOrder = '';
      for (const entry of matchingIssues) {
        const res = resolveInputRollConsumption(
          { barcodeId: entry.barcode, consumedWeightKg: entry.appliedStockKg ?? entry.consumedKg },
          { recordId: recId, orderId: recOrderId, ledgerEntries: entries, inventoryRolls: rolls }
        );
        totalBooked = roundLedgerKg(totalBooked + res.bookedKg);
        if (res.holdNote && !notes.includes(res.holdNote)) notes.push(res.holdNote);
        if (!firstHeldKg && res.heldKg > 0) firstHeldKg = res.heldKg;
        if (!firstHeldByOrder && res.heldByOrder) firstHeldByOrder = res.heldByOrder;
      }
      bookedQty = totalBooked;
      heldKg = firstHeldKg;
      heldByOrder = firstHeldByOrder;
      holdNote = notes.join('; ');
    }
  }

  const txId = `JOB_${rec?.id}_${mat?.id ?? 0}`;
  const cleanRate = Number(rate) || 0;
  return {
    txId,
    category: 'usage',
    type: '📤 Job Production Usage',
    date: rec?.dateFilled || rec?.approvalDate || rec?.created_at || new Date().toISOString().split('T')[0],
    refNo: rec?.jobName || 'Job Production',
    subRef: `Order: ${recOrderId || 'ORD'}`,
    partyName: rec?.clientName || 'Customer Job',
    subParty: `Plant Mgr: ${rec?.filledBy ? rec.filledBy.split(' ')[0] : 'Production'}`,
    inwardQtyKg: 0,
    outwardQtyKg: bookedQty,
    adjQtyKg: 0,
    ratePerKg: cleanRate,
    unitPrice: cleanRate,
    totalValue: roundLedgerKg(bookedQty * cleanRate),
    barcode: customBarcode || matBarcode || `BAR-JOB-${(recOrderId || '89').replace('ORD-2026-', '')}`,
    batchNo: mat?.batchNo || matBarcode || itemLastBatch || '',
    status: rec?.status || 'Consumed in Production',
    stockHeld: Boolean(holdNote || heldKg > 0),
    heldKg,
    heldByOrder,
    holdNote,
    gapNote,
    notes: [
      `Gross Issued: ${mat?.issueQtyKg || 0} ${unitStr} | Returned: ${mat?.returnQtyKg || 0} ${unitStr} | Net: ${formatLedgerKg(bookedQty)} ${unitStr}`,
      holdNote,
      gapNote
    ].filter(Boolean).join(' · ')
  };
}

export function summarizeParentRollLedger(entries = [], rolls = []) {
  const list = (entries || []).filter(Boolean);
  const parentByChild = new Map();
  for (const entry of list) {
    const kind = entry.entryKind || entry.entry_kind;
    if (kind === 'balance_receipt' || kind === 'conversion_balance') {
      const child = normCode(entry.barcode);
      const parent = normCode(entry.parentBarcode || entry.parent_barcode);
      if (child && parent) parentByChild.set(child, parent);
    }
    if (kind === 'issue' || kind === 'conversion_issue') {
      const bal = normCode(entry.balanceBarcode || entry.balance_barcode);
      const bar = normCode(entry.barcode);
      if (bal && bar && !parentByChild.has(bal)) parentByChild.set(bal, bar);
    }
  }
  const rootOf = (barcode) => {
    let cur = normCode(barcode);
    const seen = new Set();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      if (parentByChild.has(cur)) {
        cur = parentByChild.get(cur);
      } else if (/-bal$/i.test(cur)) {
        const stripped = cur.replace(/-bal$/i, '');
        if (list.some((e) => normCode(e.barcode) === stripped) || parentByChild.has(stripped)) {
          cur = stripped;
        } else {
          break;
        }
      } else {
        break;
      }
    }
    return cur;
  };

  const groups = new Map();
  for (const entry of list) {
    const kind = entry.entryKind || entry.entry_kind;
    if (kind !== 'issue' && kind !== 'conversion_issue') continue;
    const rootKey = rootOf(entry.barcode);
    if (!rootKey) continue;
    if (!groups.has(rootKey)) {
      const rootStockRoll = findStockRollByCode(rolls, rootKey);
      const initialCandidates = list
        .filter((e) => normCode(e.barcode) === rootKey && ((e.entryKind || e.entry_kind) === 'issue' || (e.entryKind || e.entry_kind) === 'conversion_issue'))
        .map((e) => Number(e.initialKg ?? e.initial_kg ?? e.parentNetKg ?? e.parent_net_kg ?? e.qtyKg ?? e.qty_kg) || 0)
        .filter((v) => v > 0);
      const rollWeight = Number(rootStockRoll?.netWeightKg ?? rootStockRoll?.net_weight_kg ?? rootStockRoll?.grossWeightKg ?? 0) || 0;
      groups.set(rootKey, {
        parentBarcode: String((rootStockRoll?.barcodeId || entry.parentBarcode || entry.barcode || rootKey)).replace(/(?:-bal)+$/i, ''),
        parentWeightKg: rollWeight || initialCandidates[0] || 0,
        rawConsumedKg: 0,
        holdNotes: [],
        issues: []
      });
    }
    const g = groups.get(rootKey);
    const isHeld = Boolean(entry.stockHeld ?? entry.stock_held);
    const resolvedApplied = entry.appliedStockKg ?? entry.applied_stock_kg;
    const booked = roundLedgerKg(
      isHeld
        ? (resolvedApplied !== null && resolvedApplied !== undefined ? resolvedApplied : (entry.consumedKg ?? entry.consumed_kg ?? 0))
        : (entry.consumedKg ?? entry.consumed_kg ?? 0)
    );
    g.rawConsumedKg = roundLedgerKg(g.rawConsumedKg + booked);
    const resolvedSummary = resolveInputRollConsumption(
      { barcodeId: entry.barcode, consumedWeightKg: booked },
      { recordId: entry.productionRecordId || entry.production_record_id || '', orderId: entry.orderId || entry.order_id || '', ledgerEntries: list, inventoryRolls: rolls }
    );
    const holdNote = resolvedSummary.holdNote;
    if (holdNote) g.holdNotes.push(holdNote);
    g.issues.push({
      id: entry.id,
      barcode: entry.barcode,
      orderId: entry.orderId || entry.order_id || '',
      bookedKg: booked,
      holdNote
    });
  }

  return Array.from(groups.values()).map((g) => {
    const totalConsumedKg = g.parentWeightKg > 0
      ? Math.min(g.rawConsumedKg, roundLedgerKg(g.parentWeightKg))
      : g.rawConsumedKg;
    return {
      ...g,
      totalConsumedKg,
      remainingKg: g.parentWeightKg > 0 ? roundLedgerKg(Math.max(0, g.parentWeightKg - totalConsumedKg)) : 0
    };
  });
}

export function summarizeDisplayedParentRollLedger(entries = [], rolls = [], displayLines = []) {
  const visible = Array.isArray(displayLines) ? displayLines : [];
  if (visible.length === 0) return [];
  const visibleCodes = new Set();
  for (const tx of visible) {
    const code = normCode(tx?.barcode);
    if (!code) continue;
    visibleCodes.add(code);
    visibleCodes.add(code.replace(/(?:-bal)+$/i, ''));
  }
  if (visibleCodes.size === 0) return [];
  return summarizeParentRollLedger(entries, rolls).filter((ps) => (
    visibleCodes.has(normCode(ps.parentBarcode))
    || (ps.issues || []).some((iss) => visibleCodes.has(normCode(iss.barcode)))
  ));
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
      const balRoll = findStockRollByCode(rolls, entry.barcode);
      const meters = ledgerRollMeters(balRoll, entry.barcode);
      const parentIssue = list.find((e) => (
        (e.entryKind || e.entry_kind) === 'issue'
        && (
          (entry.parentBarcode && normCode(e.barcode) === normCode(entry.parentBarcode))
          || (entry.barcode && normCode(e.balanceBarcode || e.balance_barcode) === normCode(entry.barcode))
        )
        && (!entry.productionRecordId || !e.productionRecordId || e.productionRecordId === entry.productionRecordId)
      ));
      const parentResolved = parentIssue
        ? resolveInputRollConsumption(
          { barcodeId: parentIssue.barcode, consumedWeightKg: parentIssue.consumedKg },
          { recordId: parentIssue.productionRecordId, orderId: parentIssue.orderId, ledgerEntries: list, inventoryRolls: rolls }
        )
        : resolveInputRollConsumption(
          { barcodeId: entry.parentBarcode || String(entry.barcode || '').replace(/-bal$/i, ''), consumedWeightKg: 0 },
          { recordId: entry.productionRecordId, orderId: entry.orderId, ledgerEntries: list, inventoryRolls: rolls }
        );
      const gapNote = parentResolved.gapNote || '';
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
        gapNote,
        subParty: [entry.vendorName ? `Vendor: ${entry.vendorName}` : '', entry.batchNo ? `Batch: ${entry.batchNo}` : ''].filter(Boolean).join(' · ') || link.stage || 'Roll consumption',
        notes: [
          `Balance roll ${entry.barcode || ''} returned to stock.`,
          entry.parentBarcode ? `Split from ${entry.parentBarcode}.` : '',
          entry.itemName ? `Item ${entry.itemName}.` : '',
          entry.grnNo ? `GRN ${entry.grnNo}.` : '',
          entry.parentNetKg ? `Original net ${entry.parentNetKg} kg.` : '',
          meters ? `Length ${meters} m.` : '',
          link.label,
          gapNote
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
    const resolved = resolveInputRollConsumption(
      { barcodeId: entry.barcode, consumedWeightKg: entry.consumedKg },
      { recordId: entry.productionRecordId, orderId: entry.orderId, ledgerEntries: list, inventoryRolls: rolls }
    );
    const isHeldIssue = Boolean(entry.stockHeld ?? entry.stock_held);
    const rawIssueApplied = entry.appliedStockKg ?? entry.applied_stock_kg;
    const bookedKg = roundLedgerKg(
      isHeldIssue
        ? (rawIssueApplied !== null && rawIssueApplied !== undefined ? rawIssueApplied : (entry.consumedKg ?? entry.consumed_kg ?? 0))
        : (entry.consumedKg ?? entry.consumed_kg ?? 0)
    );
    const holdNote = resolved.holdNote;
    const gapNote = !entry.stockHeld ? resolved.gapNote : '';
    return [{
      ...common,
      txId: entry.id,
      category: 'usage',
      type: '📤 Job roll issue',
      inwardQtyKg: 0,
      outwardQtyKg: entry.qtyKg,
      consumedKg: bookedKg,
      stockHeld: Boolean(entry.stockHeld),
      heldKg: resolved.heldKg || 0,
      heldByOrder: resolved.heldByOrder || '',
      holdNote,
      gapNote,
      status: 'Issued to job',
      notes: [
        `Net consumed ${formatLedgerKg(bookedKg)} kg.`,
        link.label,
        holdNote,
        gapNote
      ].filter(Boolean).join(' · ')
    }];
  });
}
