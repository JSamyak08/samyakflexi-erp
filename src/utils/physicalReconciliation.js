import {
  generateBarcodeId,
  generateInventoryId,
  calculateFilmRollLength
} from '../factoryStore.js';

function defaultFilmItemName(filmType, widthMm, micron) {
  const ft = String(filmType || 'Film').trim();
  const w = String(widthMm ?? '').trim();
  const m = String(micron ?? '').trim();
  if (w && m) return `${ft}-${w}-${m}`;
  return ft;
}
import {
  rollBarcode,
  rollOnHandKg
} from '../services/stockCountCorrection.js';
import { rollBelongsOnItemLedger } from '../services/inventoryLedgerMatch.js';
import { findRetiredBarcode } from './barcodeRegistry.js';
import {
  isRealStockReconciliationRoll,
  isZeroKgInStockRoll,
  mergeInventoryRollsByBarcode
} from './inventoryRollStatuses.js';

export const RECONCILIATION_DEDUCTED_LABEL = 'Deducted in Physical Reconciliation';
export const RECONCILIATION_ADDED_LABEL = 'Added in Physical Reconciliation';
export const RECONCILIATION_SESSION_TYPE = 'reconciliation_session';

const round2 = (value) => {
  const num = Number(value);
  return Number.isFinite(num) ? Math.round((num + Number.EPSILON) * 100) / 100 : 0;
};

const toNum = (value, fallback = 0) => {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
};

const cleanText = (value) => String(value ?? '').trim();

export function isReconciliationSessionRecord(row) {
  return cleanText(row?.recordType).toLowerCase() === RECONCILIATION_SESSION_TYPE;
}

export function isReconciliationAddedAdjustment(row) {
  const type = cleanText(row?.type);
  const action = cleanText(row?.action).toLowerCase();
  if (/added in physical reconciliation/i.test(type)) return true;
  if (action === 'reconciliation_added' || action === 'reconciliation_new_roll') return true;
  return false;
}

export function isReconciliationDeductedAdjustment(row) {
  const type = cleanText(row?.type);
  const action = cleanText(row?.action).toLowerCase();
  if (/deducted in physical reconciliation/i.test(type)) return true;
  if (action === 'reconciliation_deducted' || action === 'reconciliation_removed') return true;
  return false;
}

export function isBalanceFilmRoll(roll) {
  const code = rollBarcode(roll);
  const rollType = cleanText(roll?.rollType).toUpperCase();
  const status = cleanText(roll?.status).toLowerCase();
  return (
    /-BAL$/i.test(code) ||
    rollType === 'BALANCE_ROLL' ||
    status.includes('balance')
  );
}

export function isFilmBarcodeRoll(roll) {
  if (!roll || typeof roll !== 'object') return false;
  const code = rollBarcode(roll);
  if (!code) return false;
  const rollType = cleanText(roll.rollType).toUpperCase();
  if (rollType === 'SEMI_FINISHED_GOODS' || rollType === 'FINISHED_GOODS' || rollType === 'CONSUMABLE_ITEM') {
    return false;
  }
  if (/^(SFG|FG|CON-BC)-/i.test(code)) return false;
  const cat = cleanText(roll.category).toLowerCase();
  if (cat.includes('semi-finished') || cat.includes('finished goods') || cat === 'sfg' || cat === 'fg') {
    return false;
  }
  if (
    rollType === 'RAW_MATERIAL' ||
    rollType === 'BALANCE_ROLL' ||
    /^RM-BC/i.test(code) ||
    /-BAL$/i.test(code) ||
    cat.includes('film') ||
    cat === 'raw material (rm)'
  ) {
    return true;
  }
  const hasMicron = toNum(roll.micron, 0) > 0;
  const hasWidth = toNum(roll.widthMm, 0) > 0;
  return hasMicron && hasWidth && Boolean(cleanText(roll.filmType || roll.itemName));
}

export function originalBarcodeForRoll(roll) {
  const parent = cleanText(roll?.parentBarcodeId || roll?.parentBarcode || roll?.sourceBarcode);
  if (parent) return parent;
  const code = rollBarcode(roll);
  if (/-BAL$/i.test(code)) return code.replace(/-BAL$/i, '');
  return '';
}

function isZeroOrHoldRoll(roll) {
  return !isRealStockReconciliationRoll(roll, rollOnHandKg(roll));
}

export function findMatchingInventoryItem(roll, inventory = []) {
  const directId = cleanText(roll?.itemId || roll?.item_id);
  if (directId) {
    const exact = (inventory || []).find((item) => cleanText(item?.id) === directId);
    if (exact) return exact;
  }
  for (const item of inventory || []) {
    if (rollBelongsOnItemLedger(roll, item).include) {
      return item;
    }
  }
  return null;
}

/**
 * Build one normalized reconciliation row per individual film roll barcode.
 * Defaults to active in-stock rolls (> 0 kg), or includes 0-kg & QC hold rolls when toggled.
 */
export function buildReconciliationRollRows({
  inventoryRolls = [],
  inventory = [],
  deletedBarcodes = [],
  includeZeroAndHold = false
} = {}) {
  const seen = new Set();
  const rows = [];

  for (const roll of inventoryRolls || []) {
    if (!isFilmBarcodeRoll(roll)) continue;
    const barcode = rollBarcode(roll);
    if (!barcode) continue;
    const barcodeKey = barcode.toLowerCase();
    if (seen.has(barcodeKey)) continue;
    if (findRetiredBarcode(deletedBarcodes, barcode)) continue;

    if (!includeZeroAndHold && isZeroOrHoldRoll(roll)) continue;

    seen.add(barcodeKey);
    const matchedItem = findMatchingInventoryItem(roll, inventory);
    const systemQtyKg = round2(Math.max(0, rollOnHandKg(roll)));
    const filmType = cleanText(roll.filmType || matchedItem?.filmType || '');
    const micron = roll.micron ?? matchedItem?.micron ?? '';
    const widthMm = roll.widthMm ?? matchedItem?.widthMm ?? '';
    const itemName =
      cleanText(roll.itemName) ||
      cleanText(matchedItem?.itemName) ||
      defaultFilmItemName(filmType || 'Film', widthMm, micron) ||
      barcode;

    const rate = round2(
      toNum(
        roll.purchaseRatePerKg ?? roll.unitPrice ?? matchedItem?.unitPrice ?? matchedItem?.purchaseRatePerKg,
        0
      )
    );

    rows.push({
      rowKey: barcode,
      barcode,
      originalBarcode: originalBarcodeForRoll(roll),
      isBalanceRoll: isBalanceFilmRoll(roll),
      roll,
      item: matchedItem,
      itemId: cleanText(matchedItem?.id || roll.itemId || roll.item_id),
      itemCode: cleanText(matchedItem?.itemCode || matchedItem?.id || roll.itemId),
      itemName,
      category: cleanText(roll.category || matchedItem?.category || 'Film Substrates') || 'Film Substrates',
      filmType,
      micron: micron === '' || micron == null ? '' : toNum(micron, micron),
      widthMm: widthMm === '' || widthMm == null ? '' : toNum(widthMm, widthMm),
      lengthMeters: roll.lengthMeters ?? null,
      status: cleanText(roll.status) || (systemQtyKg > 0 ? 'In Stock (RM)' : 'Zero Stock'),
      qcStatus: cleanText(roll.qcStatus) || 'Approved',
      locationBay: cleanText(roll.locationBay || roll.location || matchedItem?.location || 'Store Bay'),
      batchNo: cleanText(roll.batchNo || matchedItem?.lastBatch),
      vendorName: cleanText(roll.vendorName || matchedItem?.lastVendor),
      invoiceNo: cleanText(roll.invoiceNo || roll.grnNo),
      purchaseRatePerKg: rate,
      systemQtyKg,
      unit: cleanText(roll.unit || matchedItem?.unit || 'Kg') || 'Kg',
      isHoldOrZero: isZeroOrHoldRoll(roll)
    });
  }

  return rows.sort((a, b) => {
    // Active > 0 first, then by filmType, then barcode ascending
    if ((a.systemQtyKg > 0) !== (b.systemQtyKg > 0)) return a.systemQtyKg > 0 ? -1 : 1;
    const filmCmp = a.filmType.localeCompare(b.filmType);
    if (filmCmp !== 0) return filmCmp;
    return a.barcode.localeCompare(b.barcode, undefined, { numeric: true, sensitivity: 'base' });
  });
}

/**
 * Partitions film rolls for Barcode Stock Reconciliation:
 *  - `realStockRows`: real in-stock RM + -BAL stock (availableWeightKg > 0,
 *    status In Stock / In Stock (RM) / In Stock (-BAL), not QC Hold). Used exclusively
 *    for header totals and valuation.
 *  - `notInStockRows`: 0-kg, QC Hold, Pending QC, Issued, Consumed, Dispatched, or
 *    other non-stock rolls shown only inside a separate "Not in stock" review group.
 *  - `zeroKgInStockRolls`: read-only data check list of rolls with an `In Stock` status
 *    but 0 kg available weight (do not auto-fix).
 */
export function partitionReconciliationRolls({
  inventoryRolls = [],
  extraReviewRolls = [],
  inventory = [],
  deletedBarcodes = []
} = {}) {
  const combined = mergeInventoryRollsByBarcode(inventoryRolls, extraReviewRolls);
  const allRows = buildReconciliationRollRows({
    inventoryRolls: combined,
    inventory,
    deletedBarcodes,
    includeZeroAndHold: true
  });

  const realStockRows = [];
  const notInStockRows = [];
  const zeroKgInStockRolls = [];

  for (const row of allRows) {
    if (!row.isHoldOrZero) {
      realStockRows.push(row);
    } else {
      notInStockRows.push(row);
    }
    if (isZeroKgInStockRoll(row.roll, row.systemQtyKg)) {
      zeroKgInStockRolls.push(row);
    }
  }

  return {
    realStockRows,
    notInStockRows,
    zeroKgInStockRolls
  };
}

export function getRowPhysicalCount(row, physicalCounts = {}) {
  const raw = physicalCounts?.[row.barcode];
  if (raw === undefined || raw === null || raw === '') return row.systemQtyKg;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? round2(parsed) : row.systemQtyKg;
}

export function classifyRowVariance(systemQtyKg, physicalQtyKg) {
  const variance = round2(physicalQtyKg - systemQtyKg);
  if (Math.abs(variance) < 0.005) return 'MATCHED';
  if (systemQtyKg > 0 && physicalQtyKg === 0) return 'REMOVED';
  if (variance < 0) return 'SHORTAGE';
  return 'SURPLUS';
}

export function filterReconciliationRows(
  rows = [],
  {
    physicalCounts = {},
    searchTerm = '',
    statusFilter = 'ALL',
    substrateFilter = 'ALL',
    rollKindFilter = 'ALL'
  } = {}
) {
  const q = cleanText(searchTerm).toLowerCase();
  return (rows || []).filter((row) => {
    const physicalVal = getRowPhysicalCount(row, physicalCounts);
    const kind = classifyRowVariance(row.systemQtyKg, physicalVal);

    if (q) {
      const hay = [
        row.barcode,
        row.originalBarcode,
        row.itemCode,
        row.itemId,
        row.itemName,
        row.filmType,
        `${row.micron} ${row.widthMm}`,
        row.locationBay,
        row.batchNo,
        row.vendorName,
        row.invoiceNo
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    if (statusFilter === 'DISCREPANCY' && kind === 'MATCHED') return false;
    if (statusFilter === 'SHORTAGE' && kind !== 'SHORTAGE' && kind !== 'REMOVED') return false;
    if (statusFilter === 'REMOVED' && kind !== 'REMOVED') return false;
    if (statusFilter === 'SURPLUS' && kind !== 'SURPLUS') return false;
    if (statusFilter === 'MATCHED' && kind !== 'MATCHED') return false;

    if (substrateFilter !== 'ALL') {
      if (row.filmType.toLowerCase() !== cleanText(substrateFilter).toLowerCase()) return false;
    }

    if (rollKindFilter === 'BAL' && !row.isBalanceRoll) return false;
    if (rollKindFilter === 'RM' && row.isBalanceRoll) return false;

    return true;
  });
}

export function summarizeReconciliationRows(
  rows = [],
  physicalCounts = {},
  rollRateEdits = {},
  pendingAddedRolls = []
) {
  let matchedCount = 0;
  let shortageCount = 0;
  let removedCount = 0;
  let surplusCount = 0;
  let totalSystemKg = 0;
  let totalPhysicalKg = 0;
  let totalShortageKg = 0;
  let totalSurplusKg = 0;
  let balanceRollCount = 0;
  let valuationBefore = 0;
  let valuationAfter = 0;

  for (const row of rows || []) {
    if (row.isBalanceRoll) balanceRollCount += 1;
    const sys = row.systemQtyKg;
    const phys = getRowPhysicalCount(row, physicalCounts);
    const variance = round2(phys - sys);
    const kind = classifyRowVariance(sys, phys);
    const edit = rollRateEdits?.[row.barcode] || {};
    const effectiveRate = toNum(edit.purchaseRatePerKg, row.purchaseRatePerKg);

    totalSystemKg += sys;
    totalPhysicalKg += phys;
    valuationBefore += sys * row.purchaseRatePerKg;
    valuationAfter += phys * (variance > 0 ? effectiveRate : row.purchaseRatePerKg);

    if (kind === 'MATCHED') matchedCount += 1;
    else if (kind === 'REMOVED') {
      removedCount += 1;
      shortageCount += 1;
      totalShortageKg += Math.abs(variance);
    } else if (kind === 'SHORTAGE') {
      shortageCount += 1;
      totalShortageKg += Math.abs(variance);
    } else if (kind === 'SURPLUS') {
      surplusCount += 1;
      totalSurplusKg += variance;
    }
  }

  let newBarcodesCount = 0;
  for (const added of pendingAddedRolls || []) {
    const kg = round2(toNum(added.netWeightKg ?? added.availableWeightKg, 0));
    if (kg <= 0) continue;
    newBarcodesCount += 1;
    const rate = toNum(added.purchaseRatePerKg, 0);
    totalPhysicalKg += kg;
    totalSurplusKg += kg;
    valuationAfter += kg * rate;
  }

  const changedCount = shortageCount + surplusCount + newBarcodesCount;
  const totalCount = (rows || []).length + newBarcodesCount;

  return {
    totalCount,
    existingRollCount: (rows || []).length,
    balanceRollCount,
    matchedCount,
    shortageCount,
    removedCount,
    surplusCount: surplusCount + newBarcodesCount,
    newBarcodesCount,
    changedCount,
    totalSystemKg: round2(totalSystemKg),
    totalPhysicalKg: round2(totalPhysicalKg),
    totalShortageKg: round2(totalShortageKg),
    totalSurplusKg: round2(totalSurplusKg),
    netVarianceKg: round2(totalPhysicalKg - totalSystemKg),
    valuationBefore: round2(valuationBefore),
    valuationAfter: round2(valuationAfter),
    netValuationDelta: round2(valuationAfter - valuationBefore)
  };
}

function extractEntryBarcode(entry) {
  if (!entry) return '';
  if (typeof entry === 'string') return cleanText(entry);
  return cleanText(entry.barcodeId || entry.barcode || entry.id);
}

/**
 * Validates a candidate new reconciliation barcode against in-memory rolls,
 * pending added rolls, resolved historical inventory_rolls rows, deleted_barcodes,
 * barcode_registry rows, and server conflict records.
 */
export function validateCandidateReconciliationBarcode(
  barcode,
  {
    existingRolls = [],
    pendingAddedRolls = [],
    historicalRolls = [],
    deletedBarcodes = [],
    barcodeRegistry = [],
    conflictingBarcodes = []
  } = {}
) {
  const clean = cleanText(barcode);
  if (!clean) {
    return { ok: false, barcode: '', reason: 'Barcode is required.' };
  }
  const key = clean.toLowerCase();

  for (const roll of existingRolls || []) {
    const code = rollBarcode(roll);
    if (code && code.toLowerCase() === key) {
      const status = cleanText(roll?.status || roll?.qcStatus) || 'Exists';
      return {
        ok: false,
        barcode: clean,
        reason: `Barcode "${clean}" already exists (${status}) and cannot be added or overwritten.`,
        conflict: { source: 'inventory_rolls', status, barcode: code }
      };
    }
  }

  for (const roll of historicalRolls || []) {
    const code = rollBarcode(roll);
    if (code && code.toLowerCase() === key) {
      const status = cleanText(roll?.status || roll?.qcStatus) || 'Historical';
      return {
        ok: false,
        barcode: clean,
        reason: `Barcode "${clean}" already exists as a historical roll (${status}) and cannot be reused or overwritten.`,
        conflict: { source: 'inventory_rolls', status, barcode: code }
      };
    }
  }

  for (const roll of pendingAddedRolls || []) {
    const code = rollBarcode(roll);
    if (code && code.toLowerCase() === key) {
      return {
        ok: false,
        barcode: clean,
        reason: `Barcode "${clean}" is already queued in this reconciliation batch.`,
        conflict: { source: 'pending', status: 'Pending', barcode: code }
      };
    }
  }

  const retiredHit = findRetiredBarcode(deletedBarcodes, clean);
  if (retiredHit) {
    return {
      ok: false,
      barcode: clean,
      reason: `Barcode "${clean}" is marked Deleted and cannot be reused or overwritten.`,
      conflict: { source: 'deleted_barcodes', status: 'Deleted', barcode: clean, deletedHit: retiredHit }
    };
  }

  for (const entry of [...(conflictingBarcodes || []), ...(barcodeRegistry || [])]) {
    const code = extractEntryBarcode(entry);
    if (code && code.toLowerCase() === key) {
      const status = typeof entry === 'object' ? cleanText(entry.status || entry.sourceModule) : '';
      const source = typeof entry === 'object' ? cleanText(entry.source || entry.sourceTable) : '';
      return {
        ok: false,
        barcode: clean,
        reason: status
          ? `Barcode "${clean}" already exists in ${source || 'registry'} (${status}) and cannot be reused or overwritten.`
          : `Barcode "${clean}" already exists in the barcode registry and cannot be reused or overwritten.`,
        conflict: { source: source || 'barcode_registry', status: status || 'Exists', barcode: code }
      };
    }
  }

  return { ok: true, barcode: clean };
}

export function generateUniqueReconciliationBarcode(
  existingRolls = [],
  pendingAddedRolls = [],
  deletedBarcodes = [],
  generator = generateBarcodeId,
  extraTakenBarcodes = []
) {
  const taken = new Set();
  for (const roll of [...(existingRolls || []), ...(pendingAddedRolls || [])]) {
    const code = rollBarcode(roll);
    if (code) taken.add(code.toLowerCase());
  }
  for (const entry of extraTakenBarcodes || []) {
    const code = extractEntryBarcode(entry);
    if (code) taken.add(code.toLowerCase());
  }

  let candidate = generator('RM-BC');
  let guard = 0;
  while (
    guard < 50 &&
    (!cleanText(candidate) || taken.has(cleanText(candidate).toLowerCase()) || Boolean(findRetiredBarcode(deletedBarcodes, candidate)))
  ) {
    candidate = generator('RM-BC');
    guard += 1;
  }
  return candidate;
}

/**
 * Recalculates an inventory item's availableQtyKg, unitPrice/purchaseRatePerKg, and purchaseValuation
 * using rule A2:
 * - Deductions reduce qty and drop valuation by (deductedKg * item existing rate), keeping unitPrice intact.
 * - Additions with a purchaseRatePerKg > 0 recalculate weighted-average unitPrice;
 *   additions without an explicit rate increase qty while keeping existing unitPrice (so valuation scales by qty).
 */
export function recalculateItemAfterReconciliation({ item, changes = [] } = {}) {
  let qty = round2(Math.max(0, toNum(item?.availableQtyKg, 0)));
  let rate = round2(Math.max(0, toNum(item?.unitPrice ?? item?.purchaseRatePerKg, 0)));

  // Process deductions first so remaining base stock before new additions is weighted accurately
  const deductions = (changes || []).filter((c) => c.deltaQtyKg < 0);
  const additions = (changes || []).filter((c) => c.deltaQtyKg > 0);

  for (const d of deductions) {
    qty = round2(Math.max(0, qty + d.deltaQtyKg));
  }

  for (const a of additions) {
    const addKg = round2(a.deltaQtyKg);
    if (addKg <= 0) continue;
    const addRate = round2(Math.max(0, toNum(a.ratePerKg, 0)));
    if (addRate > 0) {
      const currentValue = qty * rate;
      const addedValue = addKg * addRate;
      const nextQty = round2(qty + addKg);
      rate = nextQty > 0 ? round2((currentValue + addedValue) / nextQty) : addRate;
      qty = nextQty;
    } else {
      qty = round2(qty + addKg);
    }
  }

  const valuation = round2(qty * rate);
  return {
    availableQtyKg: qty,
    unitPrice: rate,
    purchaseRatePerKg: rate,
    purchaseValuation: valuation
  };
}

/**
 * Resolve matching owner item for a pending added roll, or synthesize a new inventory item payload
 * if no matching SKU exists yet.
 */
function resolveItemForAddedRoll(added, inventory = []) {
  const explicitId = cleanText(added.itemId);
  if (explicitId) {
    const found = (inventory || []).find((i) => cleanText(i.id) === explicitId);
    if (found) return found;
  }
  const fakeRoll = {
    filmType: added.filmType,
    micron: added.micron,
    widthMm: added.widthMm,
    itemName: added.itemName,
    category: added.category || 'Film Substrates'
  };
  return findMatchingInventoryItem(fakeRoll, inventory);
}

/**
 * Plan all mutations needed when committing a barcode-level Physical Stock Reconciliation:
 * - rollPatches: updates to existing inventory_rolls (including setting removed rolls to 0 kg)
 * - newRolls: newly created RM-BC rolls
 * - updatedInventoryItems / newInventoryItems: updated qty & weighted-avg rate & purchaseValuation
 * - newAdjustments: per-barcode stock_adjustments rows for Item Ledgers ('Deducted in Physical Reconciliation' / 'Added in Physical Reconciliation')
 * - sessionRecord: complete Reconciliation Record with before/after per barcode, timestamp, committedBy, valuation summary
 */
export function planBarcodeReconciliationCommit({
  rollRows = [],
  physicalCounts = {},
  rollRateEdits = {},
  pendingAddedRolls = [],
  inventory = [],
  inventoryRolls = [],
  historicalRolls = [],
  barcodeRegistry = [],
  conflictingBarcodes = [],
  notes = '',
  actor = '',
  actorRole = '',
  now = new Date(),
  deletedBarcodes = [],
  generateBarcodeFn = generateBarcodeId
} = {}) {
  const when = now instanceof Date ? now : new Date(now || Date.now());
  const isoNow = when.toISOString();
  const stamp = Number.isFinite(when.getTime()) ? when.getTime() : Date.now();
  const ymd = isoNow.slice(0, 10).replace(/-/g, '');
  const randSuffix = String(Math.floor(1000 + (stamp % 9000)));
  const reconciliationNo = `REC-${ymd}-${randSuffix}`;

  const errors = [];
  const rollPatches = [];
  const newRolls = [];
  const newAdjustments = [];
  const changeEntries = [];
  const changesByItemId = new Map();

  // Track used barcodes & working inventory to keep new IDs guaranteed unique
  const workingRolls = [...(inventoryRolls || [])];
  const workingInventory = [...(inventory || [])];
  const newInventoryItems = [];

  // 1. Validate & plan existing roll variances
  for (let i = 0; i < (rollRows || []).length; i += 1) {
    const row = rollRows[i];
    const beforeQty = round2(row.systemQtyKg);
    const afterQty = getRowPhysicalCount(row, physicalCounts);
    const delta = round2(afterQty - beforeQty);
    if (Math.abs(delta) < 0.005) continue;

    if (afterQty < 0) {
      errors.push(`Roll ${row.barcode}: physical quantity cannot be negative.`);
      continue;
    }

    const edit = rollRateEdits?.[row.barcode] || {};
    const isDeduction = delta < 0;
    const isRemoval = beforeQty > 0 && afterQty === 0;
    const baseRate = round2(toNum(row.purchaseRatePerKg, 0));
    const editedRate =
      edit.purchaseRatePerKg !== undefined && edit.purchaseRatePerKg !== ''
        ? round2(Math.max(0, toNum(edit.purchaseRatePerKg, baseRate)))
        : baseRate;
    const effectiveRate = isDeduction ? baseRate : editedRate;
    const effectiveVendor = cleanText(edit.vendorName) || row.vendorName || '';
    const effectiveInvoice = cleanText(edit.invoiceNo) || row.invoiceNo || '';
    const effectiveBatch = cleanText(edit.batchNo) || row.batchNo || '';

    const itemRate = toNum(row.item?.unitPrice ?? row.item?.purchaseRatePerKg, baseRate);

    const nextStatus =
      afterQty === 0
        ? row.isBalanceRoll
          ? 'Consumed (Reconciled 0)'
          : 'Zeroed in Reconciliation'
        : row.isBalanceRoll
          ? 'In Stock (-BAL)'
          : 'In Stock (RM)';

    rollPatches.push({
      barcode: row.barcode,
      roll: {
        ...row.roll,
        availableWeightKg: afterQty,
        status: nextStatus,
        ...(afterQty > 0 ? { qcStatus: 'Approved' } : {}),
        ...(!isDeduction && edit.purchaseRatePerKg !== undefined && edit.purchaseRatePerKg !== ''
          ? { purchaseRatePerKg: effectiveRate }
          : {}),
        ...(!isDeduction && cleanText(edit.vendorName) ? { vendorName: effectiveVendor } : {}),
        ...(!isDeduction && cleanText(edit.invoiceNo) ? { invoiceNo: effectiveInvoice } : {})
      },
      patch: {
        availableWeightKg: afterQty,
        status: nextStatus,
        ...(afterQty > 0 ? { qcStatus: 'Approved' } : {})
      }
    });

    const adjId = `ADJ-REC-${stamp}-${i}`;
    const adjType = isDeduction ? RECONCILIATION_DEDUCTED_LABEL : RECONCILIATION_ADDED_LABEL;
    const actionKind = isRemoval ? 'removed' : isDeduction ? 'deducted' : 'added_qty';

    newAdjustments.push({
      id: adjId,
      reconciliationId: reconciliationNo,
      action: isRemoval ? 'reconciliation_removed' : isDeduction ? 'reconciliation_deducted' : 'reconciliation_added',
      itemId: row.itemId,
      itemCode: row.itemCode,
      itemName: row.itemName,
      category: row.category,
      filmType: row.filmType,
      micron: row.micron,
      widthMm: row.widthMm,
      isBalanceRoll: row.isBalanceRoll,
      originalBarcode: row.originalBarcode || '',
      date: isoNow,
      type: adjType,
      qtyKg: delta,
      beforeQtyKg: beforeQty,
      afterQtyKg: afterQty,
      systemQtyKg: beforeQty,
      countedQtyKg: afterQty,
      rollKgBefore: beforeQty,
      rollKgAfter: afterQty,
      barcode: row.barcode,
      purchaseRatePerKg: effectiveRate,
      unitPrice: effectiveRate,
      ratePerKg: effectiveRate,
      vendorName: effectiveVendor,
      invoiceNo: effectiveInvoice,
      batchNo: effectiveBatch,
      reason:
        cleanText(edit.reason) ||
        cleanText(notes) ||
        (isRemoval
          ? `Roll ${row.barcode} made 0 in Physical Reconciliation`
          : `Physical Reconciliation (${beforeQty.toFixed(2)} -> ${afterQty.toFixed(2)} kg)`),
      adjustedBy: cleanText(actor) || 'System User'
    });

    const valBefore = round2(beforeQty * baseRate);
    const valAfter = round2(afterQty * effectiveRate);
    const entry = {
      barcode: row.barcode,
      originalBarcode: row.originalBarcode || '',
      isBalanceRoll: row.isBalanceRoll,
      action: actionKind,
      ledgerType: adjType,
      itemId: row.itemId,
      itemCode: row.itemCode,
      itemName: row.itemName,
      filmType: row.filmType,
      micron: row.micron,
      widthMm: row.widthMm,
      beforeQtyKg: beforeQty,
      afterQtyKg: afterQty,
      deltaQtyKg: delta,
      ratePerKg: effectiveRate,
      valuationBefore: valBefore,
      valuationAfter: valAfter,
      valuationDelta: round2(valAfter - valBefore),
      vendorName: effectiveVendor,
      invoiceNo: effectiveInvoice,
      batchNo: effectiveBatch,
      locationBay: row.locationBay,
      adjustmentId: adjId
    };
    changeEntries.push(entry);

    if (row.itemId) {
      if (!changesByItemId.has(row.itemId)) changesByItemId.set(row.itemId, []);
      changesByItemId.get(row.itemId).push({ deltaQtyKg: delta, ratePerKg: effectiveRate || itemRate });
    }
  }

  // 2. Validate & plan newly added roll barcodes
  for (let j = 0; j < (pendingAddedRolls || []).length; j += 1) {
    const added = pendingAddedRolls[j];
    const kg = round2(toNum(added.netWeightKg ?? added.availableWeightKg, 0));
    const filmType = cleanText(added.filmType);
    const mic = toNum(added.micron, 0);
    const width = toNum(added.widthMm, 0);
    if (kg <= 0) {
      errors.push(`New roll #${j + 1}: Weight (Kg) must be greater than 0.`);
      continue;
    }
    if (!filmType) {
      errors.push(`New roll #${j + 1}: Film substrate type is required.`);
      continue;
    }
    if (!(mic > 0) || !(width > 0)) {
      errors.push(`New roll #${j + 1} (${filmType}): Micron and Width (mm) must be positive numbers.`);
      continue;
    }

    let matchedItem = resolveItemForAddedRoll(added, workingInventory);
    const rate = round2(
      Math.max(
        0,
        toNum(
          added.purchaseRatePerKg !== '' && added.purchaseRatePerKg !== undefined
            ? added.purchaseRatePerKg
            : matchedItem?.unitPrice ?? matchedItem?.purchaseRatePerKg,
          0
        )
      )
    );
    const hasExplicitRate =
      added.purchaseRatePerKg !== '' &&
      added.purchaseRatePerKg !== undefined &&
      added.purchaseRatePerKg !== null &&
      toNum(added.purchaseRatePerKg, 0) > 0;

    const explicitBarcode = cleanText(added.barcode);
    let barcode = explicitBarcode;
    if (explicitBarcode) {
      const check = validateCandidateReconciliationBarcode(explicitBarcode, {
        existingRolls: workingRolls,
        historicalRolls,
        deletedBarcodes,
        barcodeRegistry,
        conflictingBarcodes
      });
      if (!check.ok) {
        errors.push(`New roll #${j + 1}: ${check.reason}`);
        continue;
      }
      barcode = check.barcode;
    } else {
      barcode = generateUniqueReconciliationBarcode(
        workingRolls,
        [],
        deletedBarcodes,
        generateBarcodeFn,
        [...(historicalRolls || []), ...(barcodeRegistry || []), ...(conflictingBarcodes || [])]
      );
      const generatedCheck = validateCandidateReconciliationBarcode(barcode, {
        existingRolls: workingRolls,
        historicalRolls,
        deletedBarcodes,
        barcodeRegistry,
        conflictingBarcodes
      });
      if (!generatedCheck.ok) {
        errors.push(`New roll #${j + 1}: ${generatedCheck.reason}`);
        continue;
      }
    }

    const itemName =
      cleanText(added.itemName) ||
      cleanText(matchedItem?.itemName) ||
      defaultFilmItemName(filmType, width, mic) ||
      `${filmType} ${mic}µ x ${width}mm`;

    const vendorName = cleanText(added.vendorName || matchedItem?.lastVendor);
    const invoiceNo = cleanText(added.invoiceNo);
    const batchNo = cleanText(added.batchNo || `REC-${ymd}`);
    const locationBay = cleanText(added.locationBay || matchedItem?.location || 'Store Bay');
    const lengthMeters =
      toNum(added.lengthMeters, 0) > 0
        ? Math.round(toNum(added.lengthMeters, 0))
        : calculateFilmRollLength(kg, width, mic, filmType);

    if (!matchedItem) {
      const freshItemId = generateInventoryId(workingInventory, workingRolls);
      const createdItem = {
        id: freshItemId,
        itemCode: freshItemId,
        itemName,
        category: 'Film Substrates',
        filmType,
        micron: mic,
        widthMm: width,
        unit: 'Kg',
        availableQtyKg: 0,
        allocatedQtyKg: 0,
        unitPrice: rate,
        purchaseRatePerKg: rate,
        purchaseValuation: 0,
        reorderLevelKg: 100,
        location: locationBay,
        lastVendor: vendorName || 'Physical Reconciliation',
        lastBatch: batchNo,
        status: 'In Stock'
      };
      workingInventory.push(createdItem);
      newInventoryItems.push(createdItem);
      matchedItem = createdItem;
    }

    const targetItemId = cleanText(matchedItem?.id || added.itemId);
    const newRollObj = {
      id: barcode,
      barcodeId: barcode,
      rollType: 'RAW_MATERIAL',
      itemId: targetItemId,
      itemName,
      category: 'Film Substrates',
      filmType,
      micron: mic,
      widthMm: width,
      unit: 'Kg',
      netWeightKg: kg,
      availableWeightKg: kg,
      grossWeightKg: kg,
      lengthMeters,
      status: 'In Stock (RM)',
      qcStatus: 'Approved',
      inwardDatetime: isoNow,
      locationBay,
      vendorName,
      invoiceNo,
      batchNo,
      purchaseRatePerKg: rate,
      remarks: cleanText(added.notes || notes) || `Added in Physical Reconciliation (${reconciliationNo})`,
      stationId: 'PHYSICAL_RECONCILIATION'
    };
    workingRolls.push(newRollObj);
    newRolls.push(newRollObj);

    const adjId = `ADJ-REC-NEW-${stamp}-${j}`;
    newAdjustments.push({
      id: adjId,
      reconciliationId: reconciliationNo,
      action: 'reconciliation_new_roll',
      itemId: targetItemId,
      itemCode: cleanText(matchedItem?.itemCode || targetItemId),
      itemName,
      category: 'Film Substrates',
      filmType,
      micron: mic,
      widthMm: width,
      isBalanceRoll: false,
      date: isoNow,
      type: RECONCILIATION_ADDED_LABEL,
      qtyKg: kg,
      beforeQtyKg: 0,
      afterQtyKg: kg,
      systemQtyKg: 0,
      countedQtyKg: kg,
      rollKgBefore: 0,
      rollKgAfter: kg,
      barcode,
      purchaseRatePerKg: rate,
      unitPrice: rate,
      ratePerKg: rate,
      ratePendingEntry: !hasExplicitRate,
      vendorName,
      invoiceNo,
      batchNo,
      reason:
        cleanText(added.notes) ||
        cleanText(notes) ||
        `New barcode ${barcode} added in Physical Reconciliation`,
      adjustedBy: cleanText(actor) || 'System User'
    });

    const valAfter = round2(kg * rate);
    changeEntries.push({
      barcode,
      originalBarcode: '',
      isBalanceRoll: false,
      action: 'new_barcode',
      ledgerType: RECONCILIATION_ADDED_LABEL,
      itemId: targetItemId,
      itemCode: cleanText(matchedItem?.itemCode || targetItemId),
      itemName,
      filmType,
      micron: mic,
      widthMm: width,
      beforeQtyKg: 0,
      afterQtyKg: kg,
      deltaQtyKg: kg,
      ratePerKg: rate,
      valuationBefore: 0,
      valuationAfter: valAfter,
      valuationDelta: valAfter,
      vendorName,
      invoiceNo,
      batchNo,
      locationBay,
      adjustmentId: adjId
    });

    if (targetItemId) {
      if (!changesByItemId.has(targetItemId)) changesByItemId.set(targetItemId, []);
      changesByItemId.get(targetItemId).push({
        deltaQtyKg: kg,
        ratePerKg: hasExplicitRate ? rate : 0
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, changedCount: 0, newRolls: [], newAdjustments: [] };
  }
  if (changeEntries.length === 0) {
    return {
      ok: false,
      errors: ['No barcode quantities changed and no new rolls were added. Adjust at least one roll count or add a new roll before committing.'],
      changedCount: 0,
      newRolls: [],
      newAdjustments: []
    };
  }

  // 3. Recompute inventory items (qty + weighted-average rate + purchaseValuation)
  let totalInventoryValuationBefore = 0;
  let totalInventoryValuationAfter = 0;
  let totalInventoryKgBefore = 0;
  let totalInventoryKgAfter = 0;

  const updatedInventoryItems = [];
  const nextInventoryList = workingInventory.map((item) => {
    const qtyBefore = round2(Math.max(0, toNum(item.availableQtyKg, 0)));
    const rateBefore = round2(Math.max(0, toNum(item.unitPrice ?? item.purchaseRatePerKg, 0)));
    const valBefore = round2(qtyBefore * rateBefore);
    totalInventoryKgBefore += qtyBefore;
    totalInventoryValuationBefore += valBefore;

    const itemChanges = changesByItemId.get(cleanText(item.id));
    if (!itemChanges || itemChanges.length === 0) {
      totalInventoryKgAfter += qtyBefore;
      totalInventoryValuationAfter += valBefore;
      return item;
    }

    const next = recalculateItemAfterReconciliation({ item, changes: itemChanges });
    totalInventoryKgAfter += next.availableQtyKg;
    totalInventoryValuationAfter += next.purchaseValuation;

    const updated = {
      ...item,
      availableQtyKg: next.availableQtyKg,
      unitPrice: next.unitPrice,
      purchaseRatePerKg: next.purchaseRatePerKg,
      purchaseValuation: next.purchaseValuation,
      lastReconciledAt: isoNow,
      lastReconciledBy: cleanText(actor) || 'System User'
    };
    updatedInventoryItems.push(updated);
    return updated;
  });

  // 4. Build Reconciliation Record summary
  const deductedEntries = changeEntries.filter((c) => c.deltaQtyKg < 0);
  const addedEntries = changeEntries.filter((c) => c.deltaQtyKg > 0);
  const removedEntries = changeEntries.filter((c) => c.action === 'removed');
  const newBarcodeEntries = changeEntries.filter((c) => c.action === 'new_barcode');

  const totalDeductedKg = round2(deductedEntries.reduce((s, c) => s + Math.abs(c.deltaQtyKg), 0));
  const totalAddedKg = round2(addedEntries.reduce((s, c) => s + c.deltaQtyKg, 0));
  const totalBeforeKg = round2(changeEntries.reduce((s, c) => s + c.beforeQtyKg, 0));
  const totalAfterKg = round2(changeEntries.reduce((s, c) => s + c.afterQtyKg, 0));

  const sessionRecord = {
    id: reconciliationNo,
    reconciliationNo,
    recordType: RECONCILIATION_SESSION_TYPE,
    date: isoNow,
    committedAt: isoNow,
    committedBy: cleanText(actor) || 'System User',
    committedByRole: cleanText(actorRole),
    notes: cleanText(notes) || 'Barcode Physical Stock Reconciliation',
    summary: {
      totalRollsAudited: (rollRows || []).length + newBarcodeEntries.length,
      changedCount: changeEntries.length,
      deductedCount: deductedEntries.length,
      removedCount: removedEntries.length,
      addedCount: addedEntries.length,
      newBarcodesCount: newBarcodeEntries.length,
      totalBeforeKg,
      totalAfterKg,
      totalDeductedKg,
      totalAddedKg,
      netVarianceKg: round2(totalAddedKg - totalDeductedKg),
      inventoryKgBefore: round2(totalInventoryKgBefore),
      inventoryKgAfter: round2(totalInventoryKgAfter),
      totalBeforeValuation: round2(totalInventoryValuationBefore),
      totalAfterValuation: round2(totalInventoryValuationAfter),
      netValuationDelta: round2(totalInventoryValuationAfter - totalInventoryValuationBefore)
    },
    changes: changeEntries
  };

  return {
    ok: true,
    errors: [],
    reconciliationNo,
    changedCount: changeEntries.length,
    rollPatches,
    newRolls,
    newInventoryItems,
    updatedInventoryItems,
    nextInventoryList,
    newAdjustments,
    sessionRecord
  };
}

/**
 * Updates purchase rate, vendor, and invoice details for an 'Added in Physical Reconciliation'
 * ledger adjustment and recalculates the affected item's weighted-average rate & purchase valuation.
 */
export function applyReconciliationPurchaseDetailsUpdate({
  adjustment,
  item,
  inventoryRolls = [],
  vendorName = '',
  purchaseRatePerKg = '',
  invoiceNo = '',
  batchNo = '',
  actor = '',
  now = new Date()
} = {}) {
  const when = now instanceof Date ? now : new Date(now || Date.now());
  const isoNow = when.toISOString();
  const addedKg = round2(Math.max(0, toNum(adjustment?.qtyKg, 0)));
  const oldRate = round2(Math.max(0, toNum(adjustment?.purchaseRatePerKg ?? adjustment?.unitPrice ?? adjustment?.ratePerKg, 0)));
  const parsedRate = purchaseRatePerKg === '' || purchaseRatePerKg === null || purchaseRatePerKg === undefined
    ? oldRate
    : round2(Math.max(0, toNum(purchaseRatePerKg, oldRate)));

  const nextVendor = cleanText(vendorName);
  const nextInvoice = cleanText(invoiceNo);
  const nextBatch = cleanText(batchNo);

  const updatedAdjustment = {
    ...adjustment,
    vendorName: nextVendor,
    invoiceNo: nextInvoice,
    batchNo: nextBatch,
    purchaseRatePerKg: parsedRate,
    unitPrice: parsedRate,
    ratePerKg: parsedRate,
    ratePendingEntry: parsedRate <= 0,
    purchaseDetailsUpdatedAt: isoNow,
    purchaseDetailsUpdatedBy: cleanText(actor) || 'System User'
  };

  // Match roll by barcode if it exists in inventoryRolls
  const code = cleanText(adjustment?.barcode).toLowerCase();
  const matchedRoll = code
    ? (inventoryRolls || []).find((r) => rollBarcode(r).toLowerCase() === code)
    : null;
  const updatedRoll = matchedRoll
    ? {
        ...matchedRoll,
        purchaseRatePerKg: parsedRate,
        vendorName: nextVendor || matchedRoll.vendorName || '',
        invoiceNo: nextInvoice || matchedRoll.invoiceNo || '',
        batchNo: nextBatch || matchedRoll.batchNo || ''
      }
    : null;

  // Update item valuation by shifting value contribution of addedKg from oldRate -> parsedRate
  let updatedItem = null;
  if (item) {
    const qty = round2(Math.max(0, toNum(item.availableQtyKg, 0)));
    const curRate = round2(Math.max(0, toNum(item.unitPrice ?? item.purchaseRatePerKg, 0)));
    const curVal = qty * curRate;
    const rateDelta = parsedRate - oldRate;
    const adjustedVal = Math.max(0, round2(curVal + addedKg * rateDelta));
    const nextUnitPrice = qty > 0 ? round2(adjustedVal / qty) : parsedRate;
    updatedItem = {
      ...item,
      unitPrice: nextUnitPrice,
      purchaseRatePerKg: nextUnitPrice,
      purchaseValuation: round2(qty * nextUnitPrice),
      ...(nextVendor ? { lastVendor: nextVendor } : {})
    };
  }

  return {
    updatedAdjustment,
    updatedRoll,
    updatedItem
  };
}

function csvCell(val) {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function parseCsvLine(line) {
  const cols = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

export function buildBarcodeReconciliationCsv(rows = [], physicalCounts = {}, rollRateEdits = {}) {
  const header = [
    'Barcode',
    'Roll Type',
    'Original Barcode',
    'Inventory ID',
    'Item Name',
    'Film Substrate',
    'Micron (um)',
    'Width (mm)',
    'Location',
    'System Stock (Kg)',
    'Physical Count (Kg)',
    'Variance (Kg)',
    'Purchase Rate (Rs/Kg)',
    'Vendor',
    'Invoice No',
    'Notes'
  ].join(',');

  const lines = (rows || []).map((row) => {
    const phys = getRowPhysicalCount(row, physicalCounts);
    const variance = round2(phys - row.systemQtyKg);
    const edit = rollRateEdits?.[row.barcode] || {};
    return [
      row.barcode,
      row.isBalanceRoll ? 'Balance Roll (-BAL)' : 'Master / RM Roll',
      row.originalBarcode || '',
      row.itemId || '',
      row.itemName || '',
      row.filmType || '',
      row.micron ?? '',
      row.widthMm ?? '',
      row.locationBay || '',
      row.systemQtyKg,
      phys,
      variance,
      edit.purchaseRatePerKg !== undefined && edit.purchaseRatePerKg !== '' ? edit.purchaseRatePerKg : row.purchaseRatePerKg,
      edit.vendorName || row.vendorName || '',
      edit.invoiceNo || row.invoiceNo || '',
      edit.reason || ''
    ]
      .map(csvCell)
      .join(',');
  });

  return `${header}\n${lines.join('\n')}`;
}

export function parseBarcodeReconciliationCsv(csvText = '', rows = []) {
  const lines = String(csvText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    return { counts: {}, rateEdits: {}, matchedCount: 0, unmatchedBarcodes: [] };
  }

  const headerCols = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const barcodeIdx = headerCols.findIndex((h) => h.includes('barcode') && !h.includes('original'));
  const physicalIdx = headerCols.findIndex((h) => h.includes('physical'));
  const rateIdx = headerCols.findIndex((h) => h.includes('purchase rate') || h.includes('rs/kg') || h === 'rate');
  const vendorIdx = headerCols.findIndex((h) => h.includes('vendor'));
  const invoiceIdx = headerCols.findIndex((h) => h.includes('invoice'));
  const notesIdx = headerCols.findIndex((h) => h.includes('note') || h.includes('reason'));

  const barcodeCol = barcodeIdx >= 0 ? barcodeIdx : 0;
  const physicalCol = physicalIdx >= 0 ? physicalIdx : 10;

  const knownByLower = new Map((rows || []).map((r) => [r.barcode.toLowerCase(), r.barcode]));
  const counts = {};
  const rateEdits = {};
  const unmatchedBarcodes = [];
  let matchedCount = 0;

  for (let i = 1; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i]);
    const rawBarcode = cleanText(cols[barcodeCol]);
    if (!rawBarcode) continue;
    const canonicalBarcode = knownByLower.get(rawBarcode.toLowerCase());
    if (!canonicalBarcode) {
      unmatchedBarcodes.push(rawBarcode);
      continue;
    }

    const rawQty = cols[physicalCol];
    const parsedQty = rawQty !== undefined && rawQty !== '' ? Number(rawQty) : NaN;
    if (Number.isFinite(parsedQty) && parsedQty >= 0) {
      counts[canonicalBarcode] = round2(parsedQty);
      matchedCount += 1;
    }

    const editPatch = {};
    if (rateIdx >= 0 && cols[rateIdx] !== undefined && cols[rateIdx] !== '') {
      const r = Number(cols[rateIdx]);
      if (Number.isFinite(r) && r >= 0) editPatch.purchaseRatePerKg = round2(r);
    }
    if (vendorIdx >= 0 && cleanText(cols[vendorIdx])) editPatch.vendorName = cleanText(cols[vendorIdx]);
    if (invoiceIdx >= 0 && cleanText(cols[invoiceIdx])) editPatch.invoiceNo = cleanText(cols[invoiceIdx]);
    if (notesIdx >= 0 && cleanText(cols[notesIdx])) editPatch.reason = cleanText(cols[notesIdx]);
    if (Object.keys(editPatch).length > 0) {
      rateEdits[canonicalBarcode] = editPatch;
    }
  }

  return { counts, rateEdits, matchedCount, unmatchedBarcodes };
}
