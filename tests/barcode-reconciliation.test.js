import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RECONCILIATION_ADDED_LABEL,
  RECONCILIATION_DEDUCTED_LABEL,
  RECONCILIATION_SESSION_TYPE,
  isReconciliationSessionRecord,
  isReconciliationAddedAdjustment,
  isReconciliationDeductedAdjustment,
  buildReconciliationRollRows,
  filterReconciliationRows,
  summarizeReconciliationRows,
  recalculateItemAfterReconciliation,
  planBarcodeReconciliationCommit,
  applyReconciliationPurchaseDetailsUpdate,
  buildBarcodeReconciliationCsv,
  parseBarcodeReconciliationCsv
} from '../src/utils/physicalReconciliation.js';
import { filterStockCorrections, reconciliationLedgerFields } from '../src/services/stockCountCorrection.js';
import { roleHasModule } from '../src/bootAccess.js';

const sampleInventory = [
  {
    id: 'INVT-PET-12',
    itemCode: 'RM-PET-12-1000',
    itemName: 'PET 12 Micron 1000mm',
    category: 'Film Substrates',
    filmType: 'PET',
    micron: 12,
    widthMm: 1000,
    availableQtyKg: 350,
    unitPrice: 120,
    purchaseRatePerKg: 120,
    purchaseValuation: 42000,
    lastVendor: 'SRF Limited',
    location: 'Bay A'
  },
  {
    id: 'INVT-BOPP-20',
    itemCode: 'RM-BOPP-20-800',
    itemName: 'BOPP 20 Micron 800mm',
    category: 'Film Substrates',
    filmType: 'BOPP',
    micron: 20,
    widthMm: 800,
    availableQtyKg: 100,
    unitPrice: 150,
    purchaseRatePerKg: 150,
    purchaseValuation: 15000,
    lastVendor: 'Cosmo Films',
    location: 'Bay B'
  }
];

const sampleRolls = [
  {
    id: 'RM-BC-101',
    barcodeId: 'RM-BC-101',
    rollType: 'RAW_MATERIAL',
    itemId: 'INVT-PET-12',
    itemName: 'PET 12 Micron 1000mm',
    category: 'Film Substrates',
    filmType: 'PET',
    micron: 12,
    widthMm: 1000,
    netWeightKg: 250,
    availableWeightKg: 250,
    purchaseRatePerKg: 120,
    vendorName: 'SRF Limited',
    invoiceNo: 'INV-001',
    batchNo: 'B-101',
    locationBay: 'Bay A',
    status: 'In Stock (RM)',
    qcStatus: 'Approved'
  },
  {
    id: 'RM-BC-101-BAL',
    barcodeId: 'RM-BC-101-BAL',
    rollType: 'BALANCE_ROLL',
    parentBarcodeId: 'RM-BC-101',
    balanceRoll: true,
    itemId: 'INVT-PET-12',
    itemName: 'PET 12 Micron 1000mm',
    category: 'Film Substrates',
    filmType: 'PET',
    micron: 12,
    widthMm: 1000,
    netWeightKg: 100,
    availableWeightKg: 100,
    purchaseRatePerKg: 120,
    vendorName: 'SRF Limited',
    locationBay: 'Bay A',
    status: 'In Stock (-BAL)',
    qcStatus: 'Approved'
  },
  {
    id: 'RM-BC-201',
    barcodeId: 'RM-BC-201',
    rollType: 'RAW_MATERIAL',
    itemId: 'INVT-BOPP-20',
    itemName: 'BOPP 20 Micron 800mm',
    category: 'Film Substrates',
    filmType: 'BOPP',
    micron: 20,
    widthMm: 800,
    netWeightKg: 100,
    availableWeightKg: 100,
    purchaseRatePerKg: 150,
    vendorName: 'Cosmo Films',
    status: 'In Stock (RM)',
    qcStatus: 'Approved'
  },
  {
    id: 'RM-BC-ZERO',
    barcodeId: 'RM-BC-ZERO',
    rollType: 'RAW_MATERIAL',
    itemId: 'INVT-PET-12',
    filmType: 'PET',
    micron: 12,
    widthMm: 1000,
    netWeightKg: 80,
    availableWeightKg: 0,
    status: 'Consumed',
    qcStatus: 'Approved'
  },
  {
    id: 'SFG-999',
    barcodeId: 'SFG-999',
    rollType: 'SEMI_FINISHED_GOODS',
    itemId: 'INVT-PET-12',
    availableWeightKg: 50,
    status: 'Printed Roll'
  },
  {
    id: 'CON-BC-777',
    barcodeId: 'CON-BC-777',
    rollType: 'CONSUMABLE_ITEM',
    availableWeightKg: 25,
    status: 'In Stock'
  }
];

test('buildReconciliationRollRows includes active RM + -BAL film rolls and respects zero/hold toggle', () => {
  const defaultRows = buildReconciliationRollRows({
    inventoryRolls: sampleRolls,
    inventory: sampleInventory,
    includeZeroAndHold: false
  });
  assert.deepEqual(
    defaultRows.map((r) => r.barcode).sort(),
    ['RM-BC-101', 'RM-BC-101-BAL', 'RM-BC-201']
  );

  const balRow = defaultRows.find((r) => r.barcode === 'RM-BC-101-BAL');
  assert.equal(balRow.isBalanceRoll, true);
  assert.equal(balRow.originalBarcode, 'RM-BC-101');

  const withZeroRows = buildReconciliationRollRows({
    inventoryRolls: sampleRolls,
    inventory: sampleInventory,
    includeZeroAndHold: true
  });
  assert.deepEqual(
    withZeroRows.map((r) => r.barcode).sort(),
    ['RM-BC-101', 'RM-BC-101-BAL', 'RM-BC-201', 'RM-BC-ZERO']
  );
});

test('filterReconciliationRows searches by barcode, original barcode, specs and filters BAL vs RM', () => {
  const rows = buildReconciliationRollRows({
    inventoryRolls: sampleRolls,
    inventory: sampleInventory,
    includeZeroAndHold: false
  });
  const counts = { 'RM-BC-101': 230, 'RM-BC-201': 0 };

  const balOnly = filterReconciliationRows(rows, { physicalCounts: counts, rollKindFilter: 'BAL' });
  assert.deepEqual(balOnly.map((r) => r.barcode), ['RM-BC-101-BAL']);

  const removedOnly = filterReconciliationRows(rows, { physicalCounts: counts, statusFilter: 'REMOVED' });
  assert.deepEqual(removedOnly.map((r) => r.barcode), ['RM-BC-201']);

  const searchBal = filterReconciliationRows(rows, { physicalCounts: counts, searchTerm: '101-BAL' });
  assert.deepEqual(searchBal.map((r) => r.barcode), ['RM-BC-101-BAL']);
});

test('planBarcodeReconciliationCommit sets removed rolls to 0, adds new rolls with weighted avg valuation & ledger rows', () => {
  const rows = buildReconciliationRollRows({
    inventoryRolls: sampleRolls,
    inventory: sampleInventory,
    includeZeroAndHold: false
  });

  const plan = planBarcodeReconciliationCommit({
    rollRows: rows,
    physicalCounts: {
      'RM-BC-101': 200, // Deduct 50 kg from INVT-PET-12
      'RM-BC-201': 0    // Remove INVT-BOPP-20 roll -> qty 0 (barcode preserved)
    },
    pendingAddedRolls: [
      {
        itemId: 'INVT-PET-12',
        filmType: 'PET',
        micron: 12,
        widthMm: 1000,
        netWeightKg: 100,
        vendorName: 'Jindal Poly Films',
        purchaseRatePerKg: 160,
        invoiceNo: 'INV-JPF-900',
        batchNo: 'B-NEW-01',
        locationBay: 'Bay A'
      }
    ],
    inventory: sampleInventory,
    inventoryRolls: sampleRolls,
    notes: 'Month-end physical audit',
    actor: 'Samyak Jain',
    actorRole: 'Admin',
    now: new Date('2026-12-01T10:30:00.000Z'),
    generateBarcodeFn: () => 'RM-BC-20261201-5555'
  });

  assert.equal(plan.ok, true);
  assert.equal(plan.changedCount, 3);

  // Removed roll keeps barcode and sets availableWeightKg = 0
  const removedPatch = plan.rollPatches.find((p) => p.barcode === 'RM-BC-201');
  assert.equal(removedPatch.roll.availableWeightKg, 0);
  assert.equal(removedPatch.roll.barcodeId, 'RM-BC-201');

  // New roll created with unique generated barcode and purchase details
  assert.equal(plan.newRolls.length, 1);
  assert.equal(plan.newRolls[0].barcodeId, 'RM-BC-20261201-5555');
  assert.equal(plan.newRolls[0].vendorName, 'Jindal Poly Films');
  assert.equal(plan.newRolls[0].purchaseRatePerKg, 160);
  assert.equal(plan.newRolls[0].invoiceNo, 'INV-JPF-900');

  // INVT-PET-12: 350 - 50 = 300 @ 120 (36,000) + 100 @ 160 (16,000) = 400 kg, ₹52,000 -> rate ₹130/kg
  const petItem = plan.nextInventoryList.find((i) => i.id === 'INVT-PET-12');
  assert.equal(petItem.availableQtyKg, 400);
  assert.equal(petItem.unitPrice, 130);
  assert.equal(petItem.purchaseValuation, 52000);

  // INVT-BOPP-20: 100 - 100 = 0 kg, rate stays 150, valuation = 0
  const boppItem = plan.nextInventoryList.find((i) => i.id === 'INVT-BOPP-20');
  assert.equal(boppItem.availableQtyKg, 0);
  assert.equal(boppItem.unitPrice, 150);
  assert.equal(boppItem.purchaseValuation, 0);

  // Item ledger entries use exact required strings
  const deductedAdj = plan.newAdjustments.filter((a) => a.type === RECONCILIATION_DEDUCTED_LABEL);
  const addedAdj = plan.newAdjustments.filter((a) => a.type === RECONCILIATION_ADDED_LABEL);
  assert.equal(deductedAdj.length, 2);
  assert.equal(addedAdj.length, 1);
  assert.equal(addedAdj[0].vendorName, 'Jindal Poly Films');
  assert.equal(addedAdj[0].invoiceNo, 'INV-JPF-900');

  // Reconciliation session summary record
  const session = plan.sessionRecord;
  assert.equal(session.recordType, RECONCILIATION_SESSION_TYPE);
  assert.equal(isReconciliationSessionRecord(session), true);
  assert.equal(session.committedBy, 'Samyak Jain');
  assert.equal(session.summary.removedCount, 1);
  assert.equal(session.summary.newBarcodesCount, 1);
  assert.equal(session.summary.totalDeductedKg, 150);
  assert.equal(session.summary.totalAddedKg, 100);
  assert.equal(session.summary.totalBeforeValuation, 57000);
  assert.equal(session.summary.totalAfterValuation, 52000);
  assert.equal(session.summary.netValuationDelta, -5000);

  // filterStockCorrections ignores session records, reconciliationLedgerFields preserves added/deducted types
  assert.equal(filterStockCorrections([session, ...plan.newAdjustments]).length, 3);
  assert.equal(reconciliationLedgerFields(deductedAdj[0]).type, RECONCILIATION_DEDUCTED_LABEL);
  assert.equal(reconciliationLedgerFields(addedAdj[0]).type, RECONCILIATION_ADDED_LABEL);
  assert.equal(isReconciliationAddedAdjustment(addedAdj[0]), true);
  assert.equal(isReconciliationDeductedAdjustment(deductedAdj[0]), true);
});

test('applyReconciliationPurchaseDetailsUpdate updates deferred rate/vendor/invoice from Item Ledger & recalculates valuation', () => {
  const item = {
    id: 'INVT-PET-12',
    availableQtyKg: 200, // 100 @ 100 + 100 newly added @ 0 pending
    unitPrice: 50,       // previously diluted or pending
    purchaseRatePerKg: 50,
    purchaseValuation: 10000
  };
  const adj = {
    id: 'ADJ-REC-NEW-1',
    type: RECONCILIATION_ADDED_LABEL,
    barcode: 'RM-BC-NEW-9',
    itemId: 'INVT-PET-12',
    qtyKg: 100,
    purchaseRatePerKg: 0,
    unitPrice: 0,
    ratePerKg: 0,
    ratePendingEntry: true
  };
  const rolls = [{ barcodeId: 'RM-BC-NEW-9', id: 'RM-BC-NEW-9', purchaseRatePerKg: 0 }];

  const updated = applyReconciliationPurchaseDetailsUpdate({
    adjustment: adj,
    item,
    inventoryRolls: rolls,
    vendorName: 'Polyplex Corp',
    purchaseRatePerKg: 150,
    invoiceNo: 'INV-PP-77',
    batchNo: 'PP-01',
    actor: 'Store Manager'
  });

  assert.equal(updated.updatedAdjustment.vendorName, 'Polyplex Corp');
  assert.equal(updated.updatedAdjustment.purchaseRatePerKg, 150);
  assert.equal(updated.updatedAdjustment.ratePendingEntry, false);
  assert.equal(updated.updatedRoll.vendorName, 'Polyplex Corp');
  assert.equal(updated.updatedRoll.purchaseRatePerKg, 150);
  // Existing val = 10000; + 100 * (150 - 0) = 25000 / 200 = 125
  assert.equal(updated.updatedItem.unitPrice, 125);
  assert.equal(updated.updatedItem.purchaseValuation, 25000);
});

test('CSV export & import round-trips individual barcode physical counts and optional rate/vendor/invoice', () => {
  const rows = buildReconciliationRollRows({
    inventoryRolls: sampleRolls,
    inventory: sampleInventory,
    includeZeroAndHold: false
  });
  const csv = buildBarcodeReconciliationCsv(
    rows,
    { 'RM-BC-101': 215, 'RM-BC-101-BAL': 125 },
    { 'RM-BC-101-BAL': { purchaseRatePerKg: 132, vendorName: 'SRF Spot', invoiceNo: 'INV-S-2' } }
  );
  const parsed = parseBarcodeReconciliationCsv(csv, rows);
  assert.equal(parsed.matchedCount, 3);
  assert.equal(parsed.counts['RM-BC-101'], 215);
  assert.equal(parsed.counts['RM-BC-101-BAL'], 125);
  assert.equal(parsed.rateEdits['RM-BC-101-BAL'].purchaseRatePerKg, 132);
  assert.equal(parsed.rateEdits['RM-BC-101-BAL'].vendorName, 'SRF Spot');
  assert.equal(parsed.rateEdits['RM-BC-101-BAL'].invoiceNo, 'INV-S-2');
});

test('summarizeReconciliationRows reflects pending added rolls and removals accurately', () => {
  const rows = buildReconciliationRollRows({
    inventoryRolls: sampleRolls,
    inventory: sampleInventory,
    includeZeroAndHold: false
  });
  const summary = summarizeReconciliationRows(
    rows,
    { 'RM-BC-201': 0 },
    {},
    [{ netWeightKg: 50, purchaseRatePerKg: 140 }]
  );
  assert.equal(summary.removedCount, 1);
  assert.equal(summary.newBarcodesCount, 1);
  assert.equal(summary.changedCount, 2);
  assert.equal(summary.totalShortageKg, 100);
  assert.equal(summary.totalSurplusKg, 50);
  // Removed 100 * 150 = -15000; Added 50 * 140 = +7000 -> -8000
  assert.equal(summary.netValuationDelta, -8000);
});

test('recalculateItemAfterReconciliation keeps rate on deduction and weights rate on addition', () => {
  const res = recalculateItemAfterReconciliation({
    item: { availableQtyKg: 200, unitPrice: 100 },
    changes: [
      { deltaQtyKg: -50, ratePerKg: 100 }, // down to 150 @ 100 (15,000)
      { deltaQtyKg: 50, ratePerKg: 140 }   // + 50 @ 140 (7,000) => 200 @ 110 (22,000)
    ]
  });
  assert.equal(res.availableQtyKg, 200);
  assert.equal(res.unitPrice, 110);
  assert.equal(res.purchaseValuation, 22000);
});

test('planBarcodeReconciliationCommit blocks Operators and other unauthorized roles from committing', () => {
  const rows = buildReconciliationRollRows({
    inventoryRolls: sampleRolls,
    inventory: sampleInventory,
    includeZeroAndHold: false
  });
  for (const role of ['Printing Operator', 'Shop Floor Operator', 'Production Manager', 'Sales Manager', '']) {
    const plan = planBarcodeReconciliationCommit({
      rollRows: rows,
      physicalCounts: { 'RM-BC-101': 240 },
      inventory: sampleInventory,
      inventoryRolls: sampleRolls,
      actor: 'Test User',
      actorRole: role
    });
    assert.equal(plan.ok, false, `Role "${role}" must be rejected`);
    assert.match(plan.errors.join('\n'), /Admin, Store Manager, or Plant Manager/i);
  }
});

test('planBarcodeReconciliationCommit allows rate-less additions ONLY for Admin and stores 0 / Rate pending (not item unitPrice)', () => {
  const rows = buildReconciliationRollRows({
    inventoryRolls: sampleRolls,
    inventory: sampleInventory,
    includeZeroAndHold: false
  });

  const draftNoRate = {
    itemId: 'INVT-PET-12',
    filmType: 'PET',
    micron: 12,
    widthMm: 1000,
    netWeightKg: 50,
    purchaseRatePerKg: ''
  };

  // Store Manager cannot commit a rate-less new roll
  const smBlocked = planBarcodeReconciliationCommit({
    rollRows: rows,
    pendingAddedRolls: [draftNoRate],
    inventory: sampleInventory,
    inventoryRolls: sampleRolls,
    actor: 'Store User',
    actorRole: 'Store Manager',
    sessionId: 'REC-20261201-000001'
  });
  assert.equal(smBlocked.ok, false);
  assert.match(smBlocked.errors.join('\n'), /can only be committed by an Admin/i);

  // Store Manager cannot commit a rate-less existing-roll surplus either
  const zeroRateRoll = {
    ...sampleRolls[0],
    id: 'RM-BC-000',
    barcodeId: 'RM-BC-000',
    availableWeightKg: 20,
    netWeightKg: 20,
    purchaseRatePerKg: 0
  };
  const zeroRows = buildReconciliationRollRows({
    inventoryRolls: [zeroRateRoll],
    inventory: sampleInventory,
    includeZeroAndHold: false
  });
  const smSurplusBlocked = planBarcodeReconciliationCommit({
    rollRows: zeroRows,
    physicalCounts: { 'RM-BC-000': 35 },
    inventory: sampleInventory,
    inventoryRolls: [zeroRateRoll],
    actor: 'Store User',
    actorRole: 'Store Manager',
    sessionId: 'REC-20261201-000002'
  });
  assert.equal(smSurplusBlocked.ok, false);
  assert.match(smSurplusBlocked.errors.join('\n'), /can only be committed by an Admin/i);

  // Store Manager WITH explicit rate succeeds
  const smAllowed = planBarcodeReconciliationCommit({
    rollRows: rows,
    pendingAddedRolls: [{ ...draftNoRate, purchaseRatePerKg: 140 }],
    inventory: sampleInventory,
    inventoryRolls: sampleRolls,
    actor: 'Store User',
    actorRole: 'Store Manager',
    sessionId: 'REC-20261201-000003',
    generateBarcodeFn: () => 'RM-BC-20261201-8888'
  });
  assert.equal(smAllowed.ok, true);

  // Admin commits rate-less addition -> stores 0 / ratePendingEntry: true (NOT item's ₹120 unitPrice) and does not inflate valuation
  const adminOk = planBarcodeReconciliationCommit({
    rollRows: rows,
    pendingAddedRolls: [draftNoRate],
    inventory: sampleInventory,
    inventoryRolls: sampleRolls,
    actor: 'Samyak Admin',
    actorRole: 'Admin',
    sessionId: 'REC-20261201-000004',
    generateBarcodeFn: () => 'RM-BC-20261201-9999'
  });
  assert.equal(adminOk.ok, true);
  assert.equal(adminOk.reconciliationNo, 'REC-20261201-000004');
  assert.equal(adminOk.newRolls[0].purchaseRatePerKg, 0);
  assert.equal(adminOk.newRolls[0].unitPrice, 0);
  assert.equal(adminOk.newRolls[0].ratePendingEntry, true);

  const adj = adminOk.newAdjustments[0];
  assert.equal(adj.id, 'ADJ-REC-NEW-REC-20261201-000004-0');
  assert.equal(adj.purchaseRatePerKg, 0);
  assert.equal(adj.unitPrice, 0);
  assert.equal(adj.ratePerKg, 0);
  assert.equal(adj.ratePendingEntry, true);

  const chg = adminOk.sessionRecord.changes[0];
  assert.equal(chg.ratePerKg, 0);
  assert.equal(chg.ratePendingEntry, true);
  assert.equal(chg.valuationAfter, 0);
  assert.equal(chg.valuationDelta, 0);

  // INVT-PET-12 was 350 @ 120 = 42,000; adding 50 kg rate-less makes 400 kg with valuation STILL 42,000 (not 48,000)
  const petItem = adminOk.updatedInventoryItems.find((i) => i.id === 'INVT-PET-12');
  assert.equal(petItem.availableQtyKg, 400);
  assert.equal(petItem.purchaseValuation, 42000);
});

test('Rounding preserves exact total valuation (e.g. 450 kg with 58,000 valuation & unitPrice 128.89 does not become 58,000.50)', () => {
  // Case A: 350 @ 120 (42,000) + 100 @ 160 (16,000) = 450 kg, 58,000 valuation -> unitPrice = 128.89
  const res = recalculateItemAfterReconciliation({
    item: { availableQtyKg: 350, unitPrice: 120, purchaseValuation: 42000 },
    changes: [{ deltaQtyKg: 100, ratePerKg: 160 }]
  });
  assert.equal(res.availableQtyKg, 450);
  assert.equal(res.unitPrice, 128.89);
  assert.equal(res.purchaseValuation, 58000);

  // Case B: 200 @ 100 (20,000) + 250 pending -> later rate entered @ 152 (38,000) => 450 kg @ 128.89, total 58,000
  const deferredItem = {
    id: 'INVT-ROUND',
    availableQtyKg: 450,
    unitPrice: 44.44,
    purchaseRatePerKg: 44.44,
    purchaseValuation: 20000
  };
  const deferredUpdate = applyReconciliationPurchaseDetailsUpdate({
    adjustment: { id: 'ADJ-R1', qtyKg: 250, purchaseRatePerKg: 0, ratePendingEntry: true },
    item: deferredItem,
    inventoryRolls: [],
    vendorName: 'SRF',
    purchaseRatePerKg: 152,
    actor: 'Admin'
  });
  assert.equal(deferredUpdate.updatedItem.unitPrice, 128.89);
  assert.equal(deferredUpdate.updatedItem.purchaseValuation, 58000);
});

test('Stock Count Correction & Bulk Upload UI gate matches stock_adjustments write RLS', () => {
  for (const allowed of ['Admin', 'Plant Manager', 'Production Manager', 'Store Manager']) {
    assert.equal(roleHasModule({}, [allowed], 'stock_count_corrections'), true, `${allowed} should be allowed`);
  }
  for (const blocked of ['Printing Operator', 'Shop Floor Operator', 'QC Chemist', 'Sales Manager']) {
    assert.equal(roleHasModule({}, [blocked], 'stock_count_corrections'), false, `${blocked} must be blocked`);
  }
});
