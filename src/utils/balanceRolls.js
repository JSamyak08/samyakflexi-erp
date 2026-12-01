/**
 * Film Balance Rolls (-BAL) registry & Item Ledger synchronization helpers.
 * Pairs every film -BAL roll in inventory_rolls with its actual receipt row
 * in inventory_ledger_entries (`balance_receipt` or `conversion_balance`)
 * and verifies that both stay in sync.
 */

import { displayItemName } from '../services/inventoryIdentity.js';
import { ledgerRowLink } from '../services/inventoryLedgerMatch.js';
import { findRetiredBarcode } from './barcodeRegistry.js';
import {
  barcodeOf,
  immediateParentCode,
  inheritBalanceDetails,
  isBalanceSticker,
  rootRoll
} from './balanceRollDetails.js';
import { rollLedgerTransactions } from './rollLedger.js';

function text(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw === '-' || raw.toLowerCase() === 'null' || raw.toLowerCase() === 'undefined') return '';
  return raw;
}

function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function parseTimestampMs(value) {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function istDateKey(value) {
  const ms = parseTimestampMs(value);
  if (!ms) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date(ms));
}

function isNonFilmRoll(roll) {
  if (!roll || typeof roll !== 'object') return false;
  const rollType = String(roll.rollType || roll.roll_type || '').toUpperCase().trim();
  const cat = String(roll.category || '').toLowerCase().trim();
  const code = barcodeOf(roll).toUpperCase();
  if (
    rollType === 'SEMI_FINISHED_GOODS' ||
    rollType === 'FINISHED_GOODS' ||
    rollType === 'SFG' ||
    rollType === 'FG' ||
    rollType === 'SFG_PRINTED' ||
    rollType === 'SFG_LAMINATED' ||
    rollType === 'FG_DISPATCH' ||
    rollType === 'QC_HOLD'
  ) {
    return true;
  }
  if (/^(SFG-|FG-|QCHOLD-)/i.test(code)) return true;
  if (cat.includes('semi-finished') || cat.includes('finished goods')) return true;
  return false;
}

export function isFilmBalanceRoll(roll) {
  if (!roll || typeof roll !== 'object') return false;
  if (!isBalanceSticker(roll)) return false;
  if (isNonFilmRoll(roll)) return false;
  const status = String(roll.status || '').trim().toLowerCase();
  if (status === 'deleted' || status === 'void') return false;
  return true;
}

export function classifyBalanceOriginStage(stageText = '', entryKind = '', roll = null) {
  const blob = `${stageText || ''} ${entryKind || ''} ${roll?.remarks || ''}`.toLowerCase();
  if (blob.includes('slit') || entryKind === 'conversion_balance') return 'SLITTING';
  if (blob.includes('lam')) return 'LAMINATION';
  if (blob.includes('print') || entryKind === 'balance_receipt') return 'PRINTING';
  return 'OTHER';
}

export function balanceOriginLabel(stageText = '', entryKind = '', roll = null) {
  const raw = text(stageText);
  if (raw) return raw;
  const stage = classifyBalanceOriginStage('', entryKind, roll);
  if (stage === 'SLITTING') return 'Direct Slitting';
  if (stage === 'LAMINATION') return 'Lamination';
  if (stage === 'PRINTING') return 'Printing';
  return 'Shop Floor Split';
}

function findMatchingInventoryItem(roll, ledgerEntry, inventoryList = []) {
  const candidates = [];
  if (ledgerEntry?.stockItemId) candidates.push({ stockItemId: ledgerEntry.stockItemId, itemName: ledgerEntry.itemName });
  if (roll?.itemId || roll?.itemCode || roll?.itemName) {
    candidates.push({
      itemId: roll.itemId,
      itemCode: roll.itemCode,
      itemName: roll.itemName
    });
  }
  for (const cand of candidates) {
    const match = (inventoryList || []).find((item) => ledgerRowLink(cand, item).include);
    if (match) return match;
  }
  return null;
}

function sameInventoryTarget(roll, ledgerEntry, inventoryList = []) {
  const rollPtr = text(roll?.itemId || roll?.stockItemId);
  const ledgerPtr = text(ledgerEntry?.stockItemId);
  if (!rollPtr || !ledgerPtr) return true;
  if (rollPtr === ledgerPtr) return true;
  const item = (inventoryList || []).find((entry) => ledgerRowLink({ itemId: rollPtr }, entry).include);
  if (item && ledgerRowLink({ stockItemId: ledgerPtr }, item).include) return true;
  return false;
}

function resolveJobInfo({ roll, ledgerEntry, orders = [], productionRecords = [], originalBarcode = '', balanceBarcode = '' }) {
  const orderId = text(roll?.orderId || roll?.creatingOrderId || ledgerEntry?.orderId);
  const order = orderId
    ? (orders || []).find((o) => String(o?.id || '').trim().toLowerCase() === orderId.toLowerCase()) || null
    : null;
  const rec = orderId
    ? (productionRecords || []).find((r) => String(r?.orderId || '').trim().toLowerCase() === orderId.toLowerCase()) || null
    : null;

  let jobFromRec = null;
  if (!order && !rec && (originalBarcode || balanceBarcode)) {
    const origKey = originalBarcode.toLowerCase();
    const balKey = balanceBarcode.toLowerCase();
    jobFromRec = (productionRecords || []).find((r) => {
      const inputs = Array.isArray(r?.inputRollsList) ? r.inputRollsList : [];
      const mats = Array.isArray(r?.materialsList) ? r.materialsList : [];
      return inputs.some((x) => {
        const code = text(x?.barcodeId || x?.barcode).toLowerCase();
        return code && (code === origKey || code === balKey);
      }) || mats.some((m) => {
        const code = text(m?.barcode || m?.barcodeId).toLowerCase();
        return code && (code === origKey || code === balKey);
      });
    }) || null;
  }

  const rawRollJob = text(roll?.jobName);
  const cleanRollJob = rawRollJob && !/^(general|n\/a|-)$/i.test(rawRollJob) ? rawRollJob : '';
  const ledgerJob = text(ledgerEntry?.jobName);
  const resolvedOrderId = orderId || text(jobFromRec?.orderId);
  const resolvedJobName =
    cleanRollJob ||
    ledgerJob ||
    text(order?.jobName || order?.job_name) ||
    text(rec?.jobName || jobFromRec?.jobName) ||
    (classifyBalanceOriginStage(ledgerEntry?.stage, ledgerEntry?.entryKind, roll) === 'SLITTING'
      ? 'Direct Roll Slitting'
      : '—');

  return {
    jobName: resolvedJobName,
    orderId: resolvedOrderId
  };
}

/**
 * Build unified Balance Roll records combining physical `inventory_rolls` (-BAL)
 * with actual `inventory_ledger_entries` rows (`balance_receipt` / `conversion_balance`).
 */
export function buildBalanceRollRows({
  inventoryRolls = [],
  ledgerEntries = [],
  inventory = [],
  groupedInventory = [],
  orders = [],
  productionRecords = [],
  deletedBarcodes = []
} = {}) {
  const safeRolls = Array.isArray(inventoryRolls) ? inventoryRolls : [];
  const safeLedger = Array.isArray(ledgerEntries) ? ledgerEntries.filter(Boolean) : [];
  const itemPool = Array.isArray(groupedInventory) && groupedInventory.length > 0
    ? groupedInventory
    : (Array.isArray(inventory) ? inventory : []);

  // Index balance receipt / conversion_balance ledger entries by lowercase barcode
  const receiptByBarcode = new Map();
  const issueByBalanceBarcode = new Map();
  safeLedger.forEach((entry) => {
    const kind = String(entry.entryKind || entry.entry_kind || '').trim();
    const code = text(entry.barcode).toLowerCase();
    if (kind === 'balance_receipt' || kind === 'conversion_balance') {
      if (!code) return;
      const existing = receiptByBarcode.get(code);
      if (!existing || parseTimestampMs(entry.occurredAt) >= parseTimestampMs(existing.occurredAt)) {
        receiptByBarcode.set(code, entry);
      }
    } else if (kind === 'issue' || kind === 'conversion_issue') {
      const balCode = text(entry.balanceBarcode || (entry.barcode ? `${entry.barcode}-BAL` : '')).toLowerCase();
      if (balCode && !issueByBalanceBarcode.has(balCode)) {
        issueByBalanceBarcode.set(balCode, entry);
      }
    }
  });

  const rollsByKey = new Map();
  safeRolls.forEach((roll) => {
    const code = barcodeOf(roll).toLowerCase();
    if (code && !rollsByKey.has(code)) rollsByKey.set(code, roll);
  });

  const rows = [];
  const seenBarcodes = new Set();

  // 1. All physical Film -BAL rolls from inventory_rolls
  safeRolls.forEach((rawRoll) => {
    if (!isFilmBalanceRoll(rawRoll)) return;
    const balanceBarcode = barcodeOf(rawRoll);
    if (!balanceBarcode) return;
    if (findRetiredBarcode(deletedBarcodes, balanceBarcode)) return;

    const key = balanceBarcode.toLowerCase();
    if (seenBarcodes.has(key)) return;
    seenBarcodes.add(key);

    const roll = inheritBalanceDetails(rawRoll, { rolls: safeRolls, inventory });
    const ledgerEntry = receiptByBarcode.get(key) || null;
    const relatedIssue = issueByBalanceBarcode.get(key) || null;
    const txLines = ledgerEntry ? rollLedgerTransactions([ledgerEntry], safeRolls) : [];
    const ledgerTransaction = txLines[0] || null;

    const originalBarcode = immediateParentCode(roll) || text(ledgerEntry?.parentBarcode) || (balanceBarcode.replace(/-BAL$/i, ''));
    const parentRoll = originalBarcode ? rollsByKey.get(originalBarcode.toLowerCase()) || null : null;
    const walkedRoot = rootRoll(roll, safeRolls);
    const rootBarcode = walkedRoot ? barcodeOf(walkedRoot) : '';

    const createdQtyKg = round2(
      Number(roll.netWeightKg) > 0
        ? Number(roll.netWeightKg)
        : (Number(ledgerEntry?.qtyKg) > 0 ? Number(ledgerEntry.qtyKg) : Number(roll.availableWeightKg) || 0)
    );
    const availableQtyKg = round2(Math.max(0, Number(roll.availableWeightKg) || 0));
    const consumedQtyKg = round2(Math.max(0, createdQtyKg - availableQtyKg));
    const parentNetKg = round2(
      Number(roll.parentNetWeightKg ?? roll.originalNetWeightKg) > 0
        ? Number(roll.parentNetWeightKg ?? roll.originalNetWeightKg)
        : (Number(ledgerEntry?.parentNetKg) > 0
          ? Number(ledgerEntry.parentNetKg)
          : (Number(parentRoll?.netWeightKg) || 0))
    );
    const lengthMeters = Number(roll.lengthMeters) > 0 ? Number(roll.lengthMeters) : null;

    const createdAt = ledgerEntry?.occurredAt || roll.inwardDatetime || roll.createdAt || roll.productionDate || '';
    const sourceStage = balanceOriginLabel(ledgerEntry?.stage || relatedIssue?.stage || roll.stage, ledgerEntry?.entryKind, roll);
    const stageCategory = classifyBalanceOriginStage(sourceStage, ledgerEntry?.entryKind, roll);

    const matchedItem = findMatchingInventoryItem(roll, ledgerEntry, itemPool);
    const resolvedItemId = text(roll.itemId) || text(ledgerEntry?.stockItemId) || text(matchedItem?.primaryId || matchedItem?.id);
    const resolvedItemName = displayItemName(roll.itemName || ledgerEntry?.itemName || matchedItem?.itemName || '');
    const filmType = text(roll.filmType || ledgerEntry?.filmType || matchedItem?.filmType).toUpperCase();
    const micron = Number(roll.micron || ledgerEntry?.micron || matchedItem?.micron) || null;
    const widthMm = Number(roll.widthMm || ledgerEntry?.widthMm || matchedItem?.widthMm) || null;

    const { jobName, orderId } = resolveJobInfo({
      roll,
      ledgerEntry,
      orders,
      productionRecords,
      originalBarcode,
      balanceBarcode
    });

    // Determine sync state between inventory_rolls and inventory_ledger_entries
    const ledgerQtyKg = ledgerEntry ? round2(ledgerEntry.qtyKg) : null;
    let syncStatus = 'in_sync';
    let syncLabel = 'In Sync';
    let syncDetail = 'Balance roll and item ledger receipt match.';

    if (!ledgerEntry) {
      syncStatus = 'missing_ledger';
      syncLabel = 'No Item Ledger Row';
      syncDetail = 'Stored in inventory_rolls without a matching inventory_ledger_entries receipt.';
    } else if (Math.abs(ledgerQtyKg - createdQtyKg) > 0.05) {
      syncStatus = 'qty_mismatch';
      syncLabel = 'Qty Mismatch';
      syncDetail = `Roll qty ${createdQtyKg.toFixed(2)} kg differs from ledger receipt ${ledgerQtyKg.toFixed(2)} kg.`;
    } else if (!sameInventoryTarget(roll, ledgerEntry, itemPool)) {
      syncStatus = 'item_mismatch';
      syncLabel = 'Item Mismatch';
      syncDetail = `Roll links to ${roll.itemId} while ledger entry links to ${ledgerEntry.stockItemId}.`;
    }

    const rollStatusLower = String(roll.status || '').toLowerCase();
    const isWrittenOff = /written\s*off/.test(rollStatusLower);
    const stockState = isWrittenOff
      ? 'WRITTEN_OFF'
      : (availableQtyKg > 0.001 ? 'IN_STOCK' : 'CONSUMED');

    rows.push({
      id: balanceBarcode,
      balanceBarcode,
      originalBarcode,
      rootBarcode: rootBarcode && rootBarcode.toLowerCase() !== originalBarcode.toLowerCase() ? rootBarcode : '',
      createdQtyKg,
      availableQtyKg,
      consumedQtyKg,
      parentNetKg,
      lengthMeters,
      createdAt,
      createdAtMs: parseTimestampMs(createdAt),
      createdDateKey: istDateKey(createdAt),
      jobName,
      orderId,
      sourceStage,
      stageCategory,
      itemId: resolvedItemId,
      itemName: resolvedItemName,
      matchedItem,
      filmType,
      micron,
      widthMm,
      vendorName: text(roll.vendorName || ledgerEntry?.vendorName),
      batchNo: text(roll.batchNo || ledgerEntry?.batchNo),
      grnNo: text(roll.grnNo || ledgerEntry?.grnNo),
      locationBay: text(roll.locationBay || matchedItem?.location || 'RM Store'),
      status: text(roll.status) || (stockState === 'IN_STOCK' ? 'In Stock (RM)' : 'Consumed'),
      stockState,
      roll,
      ledgerEntry,
      ledgerTransaction,
      ledgerQtyKg,
      ledgerDate: ledgerEntry?.occurredAt || '',
      syncStatus,
      syncLabel,
      syncDetail
    });
  });

  // 2. Also surface any orphan -BAL ledger entry missing from inventory_rolls
  receiptByBarcode.forEach((ledgerEntry, key) => {
    if (seenBarcodes.has(key)) return;
    const balanceBarcode = text(ledgerEntry.barcode);
    if (!balanceBarcode || !/-BAL$/i.test(balanceBarcode)) return;
    if (findRetiredBarcode(deletedBarcodes, balanceBarcode)) return;
    if (/^(SFG-|FG-|QCHOLD-)/i.test(balanceBarcode)) return;

    seenBarcodes.add(key);
    const originalBarcode = text(ledgerEntry.parentBarcode) || balanceBarcode.replace(/-BAL$/i, '');
    const txLines = rollLedgerTransactions([ledgerEntry], safeRolls);
    const ledgerTransaction = txLines[0] || null;
    const matchedItem = findMatchingInventoryItem(null, ledgerEntry, itemPool);
    const { jobName, orderId } = resolveJobInfo({
      roll: null,
      ledgerEntry,
      orders,
      productionRecords,
      originalBarcode,
      balanceBarcode
    });
    const sourceStage = balanceOriginLabel(ledgerEntry.stage, ledgerEntry.entryKind, null);

    rows.push({
      id: balanceBarcode,
      balanceBarcode,
      originalBarcode,
      rootBarcode: '',
      createdQtyKg: round2(ledgerEntry.qtyKg),
      availableQtyKg: 0,
      consumedQtyKg: 0,
      parentNetKg: round2(ledgerEntry.parentNetKg),
      lengthMeters: null,
      createdAt: ledgerEntry.occurredAt || '',
      createdAtMs: parseTimestampMs(ledgerEntry.occurredAt),
      createdDateKey: istDateKey(ledgerEntry.occurredAt),
      jobName,
      orderId,
      sourceStage,
      stageCategory: classifyBalanceOriginStage(sourceStage, ledgerEntry.entryKind, null),
      itemId: text(ledgerEntry.stockItemId || matchedItem?.primaryId || matchedItem?.id),
      itemName: displayItemName(ledgerEntry.itemName || matchedItem?.itemName || ''),
      matchedItem,
      filmType: text(ledgerEntry.filmType || matchedItem?.filmType).toUpperCase(),
      micron: Number(ledgerEntry.micron || matchedItem?.micron) || null,
      widthMm: Number(ledgerEntry.widthMm || matchedItem?.widthMm) || null,
      vendorName: text(ledgerEntry.vendorName),
      batchNo: text(ledgerEntry.batchNo),
      grnNo: text(ledgerEntry.grnNo),
      locationBay: text(matchedItem?.location || '—'),
      status: 'Missing from Inventory Rolls',
      stockState: 'MISSING_ROLL',
      roll: null,
      ledgerEntry,
      ledgerTransaction,
      ledgerQtyKg: round2(ledgerEntry.qtyKg),
      ledgerDate: ledgerEntry.occurredAt || '',
      syncStatus: 'missing_roll',
      syncLabel: 'Roll Missing in Store',
      syncDetail: 'Item ledger receipt exists without a matching row in inventory_rolls.'
    });
  });

  rows.sort((a, b) => (b.createdAtMs - a.createdAtMs) || a.balanceBarcode.localeCompare(b.balanceBarcode));
  return rows;
}

export function filterBalanceRollRows(rows = [], {
  search = '',
  statusFilter = 'ALL',
  filmTypeFilter = 'ALL',
  stageFilter = 'ALL',
  syncFilter = 'ALL',
  dateFrom = '',
  dateTo = '',
  sortBy = 'newest'
} = {}) {
  const q = String(search || '').trim().toLowerCase();
  const filtered = (rows || []).filter((row) => {
    if (statusFilter === 'IN_STOCK' && row.stockState !== 'IN_STOCK') return false;
    if (statusFilter === 'CONSUMED' && row.stockState !== 'CONSUMED') return false;
    if (statusFilter === 'WRITTEN_OFF' && row.stockState !== 'WRITTEN_OFF') return false;

    if (filmTypeFilter !== 'ALL' && (row.filmType || '') !== filmTypeFilter) return false;
    if (stageFilter !== 'ALL' && row.stageCategory !== stageFilter) return false;

    if (syncFilter === 'IN_SYNC' && row.syncStatus !== 'in_sync') return false;
    if (syncFilter === 'UNSYNCED' && row.syncStatus === 'in_sync') return false;

    if (dateFrom && (!row.createdDateKey || row.createdDateKey < dateFrom)) return false;
    if (dateTo && (!row.createdDateKey || row.createdDateKey > dateTo)) return false;

    if (q) {
      const hay = [
        row.balanceBarcode,
        row.originalBarcode,
        row.rootBarcode,
        row.jobName,
        row.orderId,
        row.itemName,
        row.itemId,
        row.filmType,
        row.vendorName,
        row.batchNo,
        row.grnNo,
        row.sourceStage,
        row.ledgerEntry?.id,
        row.ledgerTransaction?.type
      ].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  if (sortBy === 'oldest') {
    sorted.sort((a, b) => (a.createdAtMs - b.createdAtMs) || a.balanceBarcode.localeCompare(b.balanceBarcode));
  } else if (sortBy === 'qty_desc') {
    sorted.sort((a, b) => (b.availableQtyKg - a.availableQtyKg) || (b.createdQtyKg - a.createdQtyKg) || (b.createdAtMs - a.createdAtMs));
  } else if (sortBy === 'qty_asc') {
    sorted.sort((a, b) => (a.availableQtyKg - b.availableQtyKg) || (a.createdQtyKg - b.createdQtyKg) || (b.createdAtMs - a.createdAtMs));
  } else {
    sorted.sort((a, b) => (b.createdAtMs - a.createdAtMs) || a.balanceBarcode.localeCompare(b.balanceBarcode));
  }
  return sorted;
}

export function summarizeBalanceRollRows(rows = []) {
  const list = Array.isArray(rows) ? rows : [];
  let inStockCount = 0;
  let consumedCount = 0;
  let inSyncCount = 0;
  let unsyncedCount = 0;
  let totalCreatedKg = 0;
  let totalAvailableKg = 0;
  let totalAvailableMeters = 0;

  list.forEach((row) => {
    if (row.stockState === 'IN_STOCK') {
      inStockCount += 1;
      totalAvailableMeters += Number(row.lengthMeters) || 0;
    } else if (row.stockState === 'CONSUMED') {
      consumedCount += 1;
    }
    if (row.syncStatus === 'in_sync') inSyncCount += 1;
    else unsyncedCount += 1;
    totalCreatedKg += Number(row.createdQtyKg) || 0;
    totalAvailableKg += Number(row.availableQtyKg) || 0;
  });

  return {
    totalCount: list.length,
    inStockCount,
    consumedCount,
    inSyncCount,
    unsyncedCount,
    totalCreatedKg: round2(totalCreatedKg),
    totalAvailableKg: round2(totalAvailableKg),
    totalAvailableMeters: Math.round(totalAvailableMeters)
  };
}
