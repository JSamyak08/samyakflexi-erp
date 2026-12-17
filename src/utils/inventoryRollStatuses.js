/**
 * Canonical inventory_rolls status classification for live boot loading vs
 * on-demand historical lookups and Barcode Stock Reconciliation.
 *
 * Statuses observed across src/ and supabase/migrations/:
 * Live (loaded by default into `inventoryRolls`):
 *   - 'In Stock', 'In Stock (RM)', 'In Stock (SFG)', 'In Stock (WIP)', 'In Stock (-BAL)'
 *   - 'Partial Roll (In Store)', 'Partially Consumed'
 *   - 'Issued', 'Issued to Printing', 'Issued to Lamination',
 *     'Issued to Direct Slitting', 'Issued to Production', 'Issued to job' (all `Issued to *`)
 *   - 'Pending QC', 'Pending QC Approval'
 *   - 'QC Hold', 'QC_HOLD', 'QC Hold Store'
 *   - 'Ready for Dispatch', 'In Stock (Ready for Dispatch)'
 *   - 'Partially Dispatched'
 *   - null / blank (treated as 'In Stock')
 *
 * Terminal / Historical (excluded from default load, fetched on demand):
 *   - 'Consumed', 'Fully Consumed', 'Consumed in Production'
 *   - 'Void', 'Deleted', 'Written Off', 'Archived', 'Reversed', 'Dispatched'
 */

export const LIVE_INVENTORY_ROLL_STATUSES = Object.freeze([
  'In Stock',
  'In Stock (RM)',
  'In Stock (SFG)',
  'In Stock (WIP)',
  'In Stock (-BAL)',
  'Partial Roll (In Store)',
  'Partially Consumed',
  'Issued',
  'Issued to Printing',
  'Issued to Lamination',
  'Issued to Direct Slitting',
  'Issued to Production',
  'Issued to job',
  'Pending QC',
  'Pending QC Approval',
  'QC Hold',
  'QC_HOLD',
  'QC Hold Store',
  'Ready for Dispatch',
  'In Stock (Ready for Dispatch)',
  'Partially Dispatched'
]);

export const HISTORICAL_INVENTORY_ROLL_STATUSES = Object.freeze([
  'Consumed',
  'Fully Consumed',
  'Consumed in Production',
  'Void',
  'Deleted',
  'Written Off',
  'Archived',
  'Reversed',
  'Dispatched'
]);

export const HISTORICAL_STATUS_FILTER_IN_LIST = HISTORICAL_INVENTORY_ROLL_STATUSES
  .map((s) => `"${s}"`)
  .join(',');

/**
 * PostgREST `.or(...)` filter keeping NULL statuses and all live statuses while
 * excluding terminal historical statuses on the server.
 */
export const LIVE_ROLLS_POSTGREST_OR_FILTER = `status.is.null,status.not.in.(${HISTORICAL_STATUS_FILTER_IN_LIST})`;

export const REAL_STOCK_IN_STOCK_STATUSES = Object.freeze([
  'in stock',
  'in stock (rm)',
  'in stock (-bal)',
  'partial roll (in store)'
]);

const cleanStatus = (status) => String(status ?? '').trim().toLowerCase();

export function isHistoricalRollStatus(status) {
  const s = cleanStatus(status);
  if (!s) return false;
  return HISTORICAL_INVENTORY_ROLL_STATUSES.some((h) => h.toLowerCase() === s);
}

export function isLiveInventoryRoll(roll) {
  if (!roll || typeof roll !== 'object') return false;
  return !isHistoricalRollStatus(roll.status);
}

export function isIssuedRollStatus(status) {
  const s = cleanStatus(status);
  return s === 'issued' || s.startsWith('issued to ');
}

export function isConsumedRollStatus(status) {
  const s = cleanStatus(status);
  if (!s) return false;
  return HISTORICAL_INVENTORY_ROLL_STATUSES.some(
    (entry) => entry.toLowerCase().includes('consumed') && entry.toLowerCase() === s
  );
}

export function isInStockStatus(status, { allowBlank = true } = {}) {
  const s = cleanStatus(status);
  if (!s) return allowBlank;
  return REAL_STOCK_IN_STOCK_STATUSES.includes(s);
}

/**
 * Real stock eligibility for Barcode Stock Reconciliation header KPIs:
 * availableWeightKg > 0, status In Stock / In Stock (RM) / In Stock (-BAL),
 * and not on QC Hold / Pending QC / Rejected.
 */
export function isRealStockReconciliationRoll(roll, onHandKg) {
  if (!roll || typeof roll !== 'object') return false;
  const qty = Number(onHandKg ?? roll.availableWeightKg ?? roll.netWeightKg ?? 0);
  if (!Number.isFinite(qty) || qty <= 0.0001) return false;

  const s = cleanStatus(roll.status);
  const qc = cleanStatus(roll.qcStatus ?? roll.qc_status);
  if (qc.includes('pending') || qc.includes('hold') || qc.includes('reject')) return false;
  if (s.includes('pending') || s.includes('hold') || s.includes('reject')) return false;

  return isInStockStatus(s, { allowBlank: true });
}

/**
 * Data-check anomaly helper: film rolls whose status is explicitly `In Stock`
 * (or `In Stock (RM)` / `In Stock (-BAL)`) while availableWeightKg <= 0.
 */
export function isZeroKgInStockRoll(roll, onHandKg) {
  if (!roll || typeof roll !== 'object') return false;
  const qty = Number(onHandKg ?? roll.availableWeightKg ?? 0);
  if (!Number.isFinite(qty) || qty > 0.0001) return false;
  return isInStockStatus(roll.status, { allowBlank: false });
}

/**
 * Deduplicate and merge live rolls with on-demand historical rolls fetched from
 * the server, preferring newer entries when a barcode appears in both arrays.
 */
export function mergeInventoryRollsByBarcode(primaryRolls = [], extraRolls = []) {
  const byKey = new Map();
  for (const roll of primaryRolls || []) {
    if (!roll) continue;
    const code = String(roll.barcodeId || roll.barcode || roll.id || '').trim().toLowerCase();
    if (!code) continue;
    byKey.set(code, roll);
  }
  for (const roll of extraRolls || []) {
    if (!roll) continue;
    const code = String(roll.barcodeId || roll.barcode || roll.id || '').trim().toLowerCase();
    if (!code) continue;
    if (!byKey.has(code)) {
      byKey.set(code, roll);
    }
  }
  return Array.from(byKey.values());
}

/**
 * Collect all roll/batch barcodes referenced directly by a ProductionRecord
 * (inputs, outputs, SFG consumptions, balance rolls, inputBarcodeIds).
 */
export function collectRecordBarcodeRefs(record) {
  if (!record || typeof record !== 'object') return [];
  const codes = new Set();
  const add = (val) => {
    const clean = String(val || '').trim();
    if (clean) codes.add(clean);
  };

  for (const code of record.inputBarcodeIds || record.input_barcode_ids || []) add(code);
  for (const r of record.inputRollsList || []) {
    add(r?.barcodeId || r?.barcode);
    add(r?.parentBarcodeId);
  }
  for (const r of [...(record.outputRolls || []), ...(record.rollsBreakdown || [])]) {
    add(r?.barcodeId || r?.barcode || r?.rollId || r?.sfgBatchCode || r?.id);
    for (const parentCode of r?.inputBarcodeIds || []) add(parentCode);
  }
  for (const b of record.createdBalanceRolls || []) {
    add(b?.barcodeId || b?.barcode);
    add(b?.parentBarcodeId);
  }
  for (const log of record.sfgConsumptions || []) {
    add(log?.sfgBatchCode);
    for (const s2 of log?.substrate2Rolls || []) add(s2?.barcode || s2?.barcodeId);
    if (log?.substrate2) add(log.substrate2.barcode || log.substrate2.barcodeId);
    if (log?.substrate3) add(log.substrate3.barcode || log.substrate3.barcodeId);
    for (const o of log?.outputRolls || []) {
      add(o?.barcode || o?.barcodeId);
      for (const p of o?.inputBarcodeIds || []) add(p);
    }
    if (log?.outputRoll) add(log.outputRoll.barcode || log.outputRoll.barcodeId);
  }
  return Array.from(codes);
}

/**
 * Resolves any missing historical inventory rolls referenced by a job/record,
 * following multi-hop `inputBarcodeIds` (`input_barcode_ids`) up to `maxHops`
 * levels so lineage, scanner, flow reports, and corrections always see old
 * consumed/void/deleted/reversed/dispatched rolls without loading them at boot.
 */
export async function hydrateMissingRollsForRecord({
  record = null,
  inventoryRolls = [],
  extraBarcodes = [],
  orderId = null,
  resolveMissingFn = null,
  fetchOrderHistoryFn = null,
  maxHops = 4
} = {}) {
  let merged = mergeInventoryRollsByBarcode(inventoryRolls, []);
  const historical = [];
  const addHistorical = (rolls) => {
    for (const r of rolls || []) {
      if (!r) continue;
      historical.push(r);
    }
    merged = mergeInventoryRollsByBarcode(merged, rolls || []);
  };

  const targetOrderId = String(record?.orderId || orderId || '').trim();
  if (targetOrderId && typeof fetchOrderHistoryFn === 'function') {
    const orderHistory = await fetchOrderHistoryFn({ orderId: targetOrderId }).catch(() => []);
    if (Array.isArray(orderHistory) && orderHistory.length > 0) {
      addHistorical(orderHistory);
    }
  }

  let pendingCodes = [
    ...collectRecordBarcodeRefs(record),
    ...(Array.isArray(extraBarcodes) ? extraBarcodes : [])
  ].filter(Boolean);

  if (typeof resolveMissingFn === 'function') {
    for (let hop = 0; hop < maxHops && pendingCodes.length > 0; hop += 1) {
      const fetched = await resolveMissingFn(pendingCodes, merged);
      if (!Array.isArray(fetched) || fetched.length === 0) break;
      addHistorical(fetched);
      const nextHopCodes = [];
      for (const roll of fetched) {
        for (const parentCode of roll?.inputBarcodeIds || []) {
          if (parentCode) nextHopCodes.push(parentCode);
        }
        if (roll?.parentBarcodeId) nextHopCodes.push(roll.parentBarcodeId);
      }
      pendingCodes = nextHopCodes;
    }
  }

  return {
    historicalRolls: mergeInventoryRollsByBarcode(historical, []),
    mergedRolls: merged
  };
}

