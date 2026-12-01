import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildBalanceRollRows,
  filterBalanceRollRows,
  isFilmBalanceRoll,
  summarizeBalanceRollRows
} from '../src/utils/balanceRolls.js';

const inventory = [
  {
    id: 'INVT-001',
    itemCode: 'INVT-001',
    itemName: 'PET-890-12',
    category: 'Film Substrates',
    filmType: 'PET',
    micron: 12,
    widthMm: 890,
    availableQtyKg: 350,
    unitPrice: 155,
    location: 'Bay A'
  },
  {
    id: 'INVT-002',
    itemCode: 'INVT-002',
    itemName: 'METPET-600-12',
    category: 'Film Substrates',
    filmType: 'METPET',
    micron: 12,
    widthMm: 600,
    availableQtyKg: 180,
    unitPrice: 172,
    location: 'Bay B'
  }
];

const orders = [
  { id: 'ORD-2026-228', jobName: 'Green Tea 500g' },
  { id: 'ORD-2026-305', jobName: 'Masala Chai 250g' }
];

const inventoryRolls = [
  {
    id: 'RM-BC-213-L1-R2',
    barcodeId: 'RM-BC-213-L1-R2',
    rollType: 'RAW_MATERIAL',
    category: 'Film Substrates',
    itemId: 'INVT-001',
    itemName: 'PET-890-12',
    filmType: 'PET',
    micron: 12,
    widthMm: 890,
    netWeightKg: 191.4,
    availableWeightKg: 0,
    lengthMeters: 24240,
    inwardDatetime: '2026-11-20T06:00:00.000Z',
    status: 'Consumed'
  },
  {
    id: 'RM-BC-213-L1-R2-BAL',
    barcodeId: 'RM-BC-213-L1-R2-BAL',
    parentBarcodeId: 'RM-BC-213-L1-R2',
    balanceRoll: true,
    rollType: 'RAW_MATERIAL',
    category: 'Raw Material (RM)',
    itemId: 'INVT-001',
    itemName: 'PET-890-12',
    filmType: 'PET',
    micron: 12,
    widthMm: 890,
    netWeightKg: 137.4,
    availableWeightKg: 137.4,
    lengthMeters: 17401,
    orderId: 'ORD-2026-228',
    jobName: 'Green Tea 500g',
    inwardDatetime: '2026-11-29T10:15:00.000Z',
    locationBay: 'Bay A',
    status: 'In Stock (RM)'
  },
  {
    id: 'RM-SLIT-10-BAL',
    barcodeId: 'RM-SLIT-10-BAL',
    parentBarcodeId: 'RM-SLIT-10',
    balanceRoll: true,
    rollType: 'RAW_MATERIAL',
    category: 'Raw Material (RM)',
    itemId: 'INVT-002',
    itemName: 'METPET-600-12',
    filmType: 'METPET',
    micron: 12,
    widthMm: 600,
    netWeightKg: 42.5,
    availableWeightKg: 0,
    lengthMeters: 4200,
    orderId: 'ORD-2026-305',
    jobName: '',
    inwardDatetime: '2026-11-30T11:30:00.000Z',
    status: 'Consumed'
  },
  {
    id: 'RM-LAM-50-BAL',
    barcodeId: 'RM-LAM-50-BAL',
    parentBarcodeId: 'RM-LAM-50',
    balanceRoll: true,
    rollType: 'RAW_MATERIAL',
    category: 'Raw Material (RM)',
    itemId: 'INVT-001',
    itemName: 'PET-890-12',
    filmType: 'PET',
    micron: 12,
    widthMm: 890,
    netWeightKg: 25,
    availableWeightKg: 25,
    orderId: 'ORD-2026-228',
    jobName: 'Green Tea 500g',
    stage: 'Lamination (Pass 1)',
    inwardDatetime: '2026-12-01T04:00:00.000Z',
    status: 'In Stock (RM)'
  },
  // Non-film SFG roll ending in -BAL (defensive exclusion)
  {
    id: 'SFG-LOT-99-BAL',
    barcodeId: 'SFG-LOT-99-BAL',
    balanceRoll: true,
    rollType: 'SEMI_FINISHED_GOODS',
    category: 'Semi-Finished Goods (SFG)',
    netWeightKg: 10,
    availableWeightKg: 10
  }
];

const ledgerEntries = [
  {
    id: 'bal:1',
    entryKind: 'balance_receipt',
    barcode: 'RM-BC-213-L1-R2-BAL',
    parentBarcode: 'RM-BC-213-L1-R2',
    qtyKg: 137.4,
    stockItemId: 'INVT-001',
    itemName: 'PET-890-12',
    orderId: 'ORD-2026-228',
    jobName: 'Green Tea 500g',
    stage: 'Printing',
    occurredAt: '2026-11-29T10:15:00.000Z',
    parentNetKg: 191.4
  },
  {
    id: 'conv-balance:CONV-9',
    entryKind: 'conversion_balance',
    barcode: 'RM-SLIT-10-BAL',
    parentBarcode: 'RM-SLIT-10',
    qtyKg: 42.5,
    stockItemId: 'INVT-002',
    itemName: 'METPET-600-12',
    orderId: 'ORD-2026-305',
    stage: 'Direct Slitting',
    occurredAt: '2026-11-30T11:30:00.000Z'
  }
];

test('isFilmBalanceRoll includes raw film -BAL rolls and excludes SFG/FG or deleted rolls', () => {
  assert.equal(isFilmBalanceRoll(inventoryRolls[1]), true);
  assert.equal(isFilmBalanceRoll(inventoryRolls[0]), false);
  assert.equal(isFilmBalanceRoll(inventoryRolls[4]), false);
  assert.equal(isFilmBalanceRoll({ ...inventoryRolls[1], status: 'Deleted' }), false);
});

test('buildBalanceRollRows pairs film -BAL rolls with item ledger receipts and detects sync state', () => {
  const rows = buildBalanceRollRows({
    inventoryRolls,
    ledgerEntries,
    inventory,
    orders
  });

  // Excludes SFG-LOT-99-BAL, includes the 3 film balance rolls (newest first)
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.balanceBarcode), [
    'RM-LAM-50-BAL',
    'RM-SLIT-10-BAL',
    'RM-BC-213-L1-R2-BAL'
  ]);

  const printBal = rows.find((r) => r.balanceBarcode === 'RM-BC-213-L1-R2-BAL');
  assert.equal(printBal.originalBarcode, 'RM-BC-213-L1-R2');
  assert.equal(printBal.createdQtyKg, 137.4);
  assert.equal(printBal.availableQtyKg, 137.4);
  assert.equal(printBal.parentNetKg, 191.4);
  assert.equal(printBal.lengthMeters, 17401);
  assert.equal(printBal.jobName, 'Green Tea 500g');
  assert.equal(printBal.createdAt, '2026-11-29T10:15:00.000Z');
  assert.equal(printBal.syncStatus, 'in_sync');
  assert.equal(printBal.ledgerTransaction?.type, '📥 Balance roll returned');
  assert.equal(printBal.matchedItem?.id, 'INVT-001');

  // Direct Slitting balance roll resolves jobName from orders when roll.jobName is blank
  const slitBal = rows.find((r) => r.balanceBarcode === 'RM-SLIT-10-BAL');
  assert.equal(slitBal.originalBarcode, 'RM-SLIT-10');
  assert.equal(slitBal.jobName, 'Masala Chai 250g');
  assert.equal(slitBal.stockState, 'CONSUMED');
  assert.equal(slitBal.syncStatus, 'in_sync');
  assert.equal(slitBal.stageCategory, 'SLITTING');
  assert.equal(slitBal.ledgerTransaction?.type, '📥 Slitting Balance Roll');

  // Lamination balance roll without an inventory_ledger_entries row flags missing_ledger
  const lamBal = rows.find((r) => r.balanceBarcode === 'RM-LAM-50-BAL');
  assert.equal(lamBal.syncStatus, 'missing_ledger');
  assert.equal(lamBal.stageCategory, 'LAMINATION');

  // Qty mismatch detection between roll & ledger
  const mismatchedRows = buildBalanceRollRows({
    inventoryRolls: [inventoryRolls[1]],
    ledgerEntries: [{ ...ledgerEntries[0], qtyKg: 130.0 }],
    inventory,
    orders
  });
  assert.equal(mismatchedRows[0].syncStatus, 'qty_mismatch');
});

test('filterBalanceRollRows and summarizeBalanceRollRows support search, status, film, stage, sync, date, and sort', () => {
  const rows = buildBalanceRollRows({
    inventoryRolls,
    ledgerEntries,
    inventory,
    orders
  });

  const summary = summarizeBalanceRollRows(rows);
  assert.equal(summary.totalCount, 3);
  assert.equal(summary.inStockCount, 2);
  assert.equal(summary.consumedCount, 1);
  assert.equal(summary.inSyncCount, 2);
  assert.equal(summary.unsyncedCount, 1);
  assert.equal(summary.totalCreatedKg, 204.9);
  assert.equal(summary.totalAvailableKg, 162.4);
  assert.equal(summary.totalAvailableMeters, 17401);

  assert.equal(filterBalanceRollRows(rows, { search: 'RM-BC-213-L1-R2' }).length, 1);
  assert.equal(filterBalanceRollRows(rows, { search: 'Masala Chai' }).length, 1);
  assert.equal(filterBalanceRollRows(rows, { statusFilter: 'CONSUMED' }).length, 1);
  assert.equal(filterBalanceRollRows(rows, { filmTypeFilter: 'METPET' }).length, 1);
  assert.equal(filterBalanceRollRows(rows, { stageFilter: 'SLITTING' }).length, 1);
  assert.equal(filterBalanceRollRows(rows, { syncFilter: 'IN_SYNC' }).length, 2);
  assert.equal(filterBalanceRollRows(rows, { syncFilter: 'UNSYNCED' }).length, 1);
  assert.equal(filterBalanceRollRows(rows, { dateFrom: '2026-11-30', dateTo: '2026-11-30' }).length, 1);

  const ascQty = filterBalanceRollRows(rows, { sortBy: 'qty_asc' });
  assert.equal(ascQty[0].balanceBarcode, 'RM-SLIT-10-BAL');
});

test('InventoryManagement wires the Balance Rolls tab, metrics cards, filters, search, and Item Ledger link', () => {
  const source = fs.readFileSync(new URL('../src/components/InventoryManagement.jsx', import.meta.url), 'utf8');
  assert.match(source, /data-testid="inventory-tab-balance-rolls"/);
  assert.match(source, /data-testid="balance-rolls-section"/);
  assert.match(source, /data-testid="balance-rolls-metrics"/);
  assert.match(source, /data-testid="balance-rolls-search"/);
  assert.match(source, /data-testid="balance-rolls-status-filter"/);
  assert.match(source, /data-testid="balance-rolls-sync-filter"/);
  assert.match(source, /data-testid="balance-rolls-table"/);
  assert.match(source, /pendingLedgerSearchRef\.current\s*=\s*row\.balanceBarcode/);
});
