import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractConversionId,
  mapRollLedgerRow,
  materialCoveredByRollLedger,
  openRollConsumptionWarnings,
  rollLedgerJobLink,
  rollLedgerTransactions
} from '../src/utils/rollLedger.js';

test('open roll warnings are the rows a user still has to resolve', () => {
  const open = openRollConsumptionWarnings([
    { status: 'open', reason: 'Barcode RM-9 did not match exactly one inventory item.', barcode: 'RM-9' },
    { status: 'resolved', reason: 'Already linked.', barcode: 'RM-1' },
    { status: 'open', reason: '   ', barcode: 'RM-2' }
  ]);
  assert.equal(open.length, 1);
  assert.equal(open[0].barcode, 'RM-9');
});

test('a roll issue links to the order and names the stage', () => {
  const link = rollLedgerJobLink({
    orderId: 'ORD-2026-14',
    jobName: 'Peas Pouch',
    stage: 'Printing'
  });
  assert.equal(link.href, '/orders/ORD-2026-14');
  assert.equal(link.label, 'ORD-2026-14 · Printing');
});

test('a record without an order links to the production record', () => {
  const link = rollLedgerJobLink({
    productionRecordId: 'REC-9',
    jobName: 'Rice Pouch',
    stage: 'Lamination (Pass 1)'
  });
  assert.equal(link.href, '/production/records/REC-9');
  assert.equal(link.label, 'Rice Pouch · Lamination (Pass 1)');
});

test('issue plus balance receipt net to the consumed weight and hide the duplicate material line', () => {
  const lines = rollLedgerTransactions([
    {
      id: 'issue-1',
      entryKind: 'issue',
      barcode: 'RM-100',
      qtyKg: 80,
      consumedKg: 47.5,
      orderId: 'ORD-1',
      jobName: 'Peas Pouch',
      stage: 'Printing',
      occurredAt: '2026-11-02T06:00:00.000Z'
    },
    {
      id: 'return-1',
      entryKind: 'balance_receipt',
      barcode: 'RM-100-BAL',
      qtyKg: 32.5,
      orderId: 'ORD-1',
      jobName: 'Peas Pouch',
      stage: 'Printing',
      occurredAt: '2026-11-02T06:00:01.000Z'
    }
  ]);
  const issue = lines.find((line) => line.category === 'usage');
  const receipt = lines.find((line) => line.category === 'inward');
  assert.equal(issue.outwardQtyKg, 80);
  assert.equal(receipt.inwardQtyKg, 32.5);
  assert.equal(issue.outwardQtyKg - receipt.inwardQtyKg, 47.5);
  assert.equal(issue.jobLink.href, '/orders/ORD-1');
  assert.equal(materialCoveredByRollLedger(
    { barcode: 'RM-100', netConsumedQtyKg: 47.5 },
    { id: 'REC-1', orderId: 'ORD-1' },
    [{ entryKind: 'issue', barcode: 'RM-100', orderId: 'ORD-1' }]
  ), true);
  assert.equal(materialCoveredByRollLedger(
    { barcode: 'RM-200', netConsumedQtyKg: 10 },
    { id: 'REC-1', orderId: 'ORD-1' },
    [{ entryKind: 'issue', barcode: 'RM-100', orderId: 'ORD-1' }]
  ), false);
});

test('a print-run usage line is hidden once the ledger issue exists, and the balance receipt keeps the job and order', () => {
  const entries = [
    {
      entryKind: 'issue',
      barcode: 'RM-QA95-A1',
      qtyKg: 20,
      consumedKg: 8.4,
      orderId: 'ORD-QA95-PRINT',
      productionRecordId: 'PR-QA95-PRINT',
      jobName: 'QA95 Meter Print Job',
      stage: 'Printing'
    },
    {
      entryKind: 'balance_receipt',
      barcode: 'RM-QA95-A1-BAL',
      qtyKg: 11.6,
      orderId: 'ORD-QA95-PRINT',
      jobName: 'QA95 Meter Print Job',
      stage: 'Printing'
    }
  ];
  assert.equal(materialCoveredByRollLedger(
    { barcode: 'RM-QA95-A1', orderId: 'ORD-QA95-PRINT', netConsumedQtyKg: 8.4, ledgerSource: 'printing-input-roll' },
    { id: 'PR-QA95-PRINT' },
    entries
  ), true);
  const lines = rollLedgerTransactions(entries);
  const issue = lines.find((line) => line.category === 'usage');
  const receipt = lines.find((line) => line.category === 'inward');
  assert.equal(lines.length, 2);
  assert.equal(issue.outwardQtyKg, 20);
  assert.equal(receipt.inwardQtyKg, 11.6);
  assert.equal(issue.refNo, 'QA95 Meter Print Job');
  assert.equal(receipt.jobLink.label, 'ORD-QA95-PRINT · Printing');
  assert.equal(receipt.jobLink.href, '/orders/ORD-QA95-PRINT');
});

test('mapRollLedgerRow maps direct slitting scope, balance, and initial fields', () => {
  const row = mapRollLedgerRow({
    id: 'conv-issue:CONV-20261130-0001:rm-10',
    entry_kind: 'conversion_issue',
    scope_key: 'conv:CONV-20261130-0001',
    barcode: 'RM-10',
    parent_barcode: 'RM-10',
    balance_barcode: 'RM-10-BAL',
    qty_kg: '357.88',
    consumed_kg: '357.88',
    balance_kg: '142.12',
    initial_kg: '500',
    applied_stock_kg: '357.88',
    qty_source: 'direct_slitting',
    purchase_rate: '220.5',
    item_name: 'PET 890 mm'
  });
  assert.equal(row.id, 'conv-issue:CONV-20261130-0001:rm-10');
  assert.equal(row.entryKind, 'conversion_issue');
  assert.equal(row.scopeKey, 'conv:CONV-20261130-0001');
  assert.equal(row.barcode, 'RM-10');
  assert.equal(row.balanceBarcode, 'RM-10-BAL');
  assert.equal(row.qtyKg, 357.88);
  assert.equal(row.consumedKg, 357.88);
  assert.equal(row.balanceKg, 142.12);
  assert.equal(row.initialKg, 500);
  assert.equal(row.purchaseRate, 220.5);
  assert.equal(extractConversionId(row), 'CONV-20261130-0001');
});

test('direct slitting resultant roll appears as inward on resultant item ledger with CONV refNo', () => {
  const lines = rollLedgerTransactions([
    {
      id: 'conv-receipt:CONV-20261130-0001:rm-bc-slit-1',
      entryKind: 'conversion_receipt',
      scopeKey: 'conv:CONV-20261130-0001',
      barcode: 'RM-BC-SLIT-1',
      parentBarcode: 'RM-PARENT-890',
      qtyKg: 340,
      stockItemId: 'INVT-0017',
      itemName: 'PET-770-12',
      purchaseRate: 215,
      vendorName: 'Aster Polyfilms',
      occurredAt: '2026-11-30T10:00:00.000Z'
    }
  ], [
    { barcodeId: 'RM-BC-SLIT-1', lengthMeters: 4500 }
  ]);
  assert.equal(lines.length, 1);
  const out = lines[0];
  assert.equal(out.category, 'inward');
  assert.equal(out.type, '📥 Direct Slitting Output');
  assert.equal(out.refNo, 'CONV-20261130-0001');
  assert.equal(out.inwardQtyKg, 340);
  assert.equal(out.outwardQtyKg, 0);
  assert.equal(out.barcode, 'RM-BC-SLIT-1');
  assert.equal(out.status, 'In Stock (RM)');
  assert.equal(out.ratePerKg, 215);
  assert.match(out.notes, /340 kg/);
  assert.match(out.notes, /RM-PARENT-890/);
  assert.match(out.notes, /Length 4500 m/);
  assert.match(out.notes, /CONV-20261130-0001/);
});

test('direct slitting source roll shows input issued and balance returned, netting to consumed quantity', () => {
  const entries = [
    {
      id: 'conv-issue:CONV-20261130-0001:rm-parent-890',
      entryKind: 'conversion_issue',
      scopeKey: 'conv:CONV-20261130-0001',
      barcode: 'RM-PARENT-890',
      parentBarcode: 'RM-PARENT-890',
      qtyKg: 357.88,
      consumedKg: 357.88,
      stockItemId: 'INVT-0016',
      itemName: 'PET 890 mm',
      purchaseRate: 215,
      vendorName: 'Aster Polyfilms',
      occurredAt: '2026-11-30T10:00:00.000Z'
    },
    {
      id: 'conv-balance:CONV-20261130-0001:rm-parent-890-bal',
      entryKind: 'conversion_balance',
      scopeKey: 'conv:CONV-20261130-0001',
      barcode: 'RM-PARENT-890-BAL',
      parentBarcode: 'RM-PARENT-890',
      balanceBarcode: 'RM-PARENT-890-BAL',
      qtyKg: 142.12,
      balanceKg: 142.12,
      stockItemId: 'INVT-0016',
      itemName: 'PET 890 mm',
      purchaseRate: 215,
      vendorName: 'Aster Polyfilms',
      occurredAt: '2026-11-30T10:00:01.000Z'
    }
  ];
  const rolls = [
    { barcodeId: 'RM-PARENT-890-BAL', lengthMeters: 1880 }
  ];
  const lines = rollLedgerTransactions(entries, rolls);
  assert.equal(lines.length, 2);

  const issue = lines.find((l) => l.category === 'usage');
  const balance = lines.find((l) => l.category === 'inward');

  assert.ok(issue, 'Should have an issue transaction');
  assert.ok(balance, 'Should have a balance transaction');

  assert.equal(issue.type, '📤 Direct Slitting Issue');
  assert.equal(issue.refNo, 'CONV-20261130-0001');
  assert.equal(issue.outwardQtyKg, 500); // 357.88 consumed + 142.12 balance
  assert.equal(issue.inwardQtyKg, 0);
  assert.equal(issue.barcode, 'RM-PARENT-890');
  assert.match(issue.notes, /Input: 500 kg/);
  assert.match(issue.notes, /Net consumed: 357.88 kg/);
  assert.match(issue.notes, /142.12 kg/);

  assert.equal(balance.type, '📥 Slitting Balance Roll');
  assert.equal(balance.refNo, 'CONV-20261130-0001');
  assert.equal(balance.inwardQtyKg, 142.12);
  assert.equal(balance.outwardQtyKg, 0);
  assert.equal(balance.barcode, 'RM-PARENT-890-BAL');
  assert.match(balance.notes, /142.12 kg/);
  assert.match(balance.notes, /Length 1880 m/);

  // Net effect on stock ledger:
  const netStockChange = -issue.outwardQtyKg + balance.inwardQtyKg;
  assert.equal(Number(netStockChange.toFixed(2)), -357.88);
});

test('direct slitting fully consumed parent roll (0 balance) outputs consumed weight', () => {
  const entries = [
    {
      id: 'conv-issue:CONV-20261130-0002:rm-parent-full',
      entryKind: 'conversion_issue',
      scopeKey: 'conv:CONV-20261130-0002',
      barcode: 'RM-PARENT-FULL',
      qtyKg: 357.88,
      consumedKg: 357.88,
      balanceKg: 0,
      stockItemId: 'INVT-0016',
      itemName: 'PET 890 mm',
      purchaseRate: 215,
      occurredAt: '2026-11-30T10:00:00.000Z'
    }
  ];
  const lines = rollLedgerTransactions(entries);
  assert.equal(lines.length, 1);
  const issue = lines[0];
  assert.equal(issue.category, 'usage');
  assert.equal(issue.type, '📤 Direct Slitting Issue');
  assert.equal(issue.refNo, 'CONV-20261130-0002');
  assert.equal(issue.outwardQtyKg, 357.88);
  assert.match(issue.notes, /Input: 357.88 kg/);
  assert.match(issue.notes, /Fully consumed/);
});

test('roll_transfer entries render as Balance roll transfer with 0 inward/outward and unchanged stock totals', () => {
  const mapped = mapRollLedgerRow({
    id: 'transfer:ORD-2026-255:rm-100-bal',
    entry_kind: 'roll_transfer',
    barcode: 'RM-100-BAL',
    qty_kg: '54.23',
    applied_stock_kg: '0',
    order_id: 'ORD-2026-255',
    job_name: 'Job 255',
    stage: 'Printing',
    record_payload: {
      fromOrderId: 'ORD-2026-232',
      toOrderId: 'ORD-2026-255'
    },
    occurred_at: '2026-12-09T05:00:00.000Z'
  });
  assert.equal(mapped.entryKind, 'roll_transfer');
  assert.deepEqual(mapped.recordPayload, {
    fromOrderId: 'ORD-2026-232',
    toOrderId: 'ORD-2026-255'
  });

  const lines = rollLedgerTransactions([mapped]);
  assert.equal(lines.length, 1);
  const transfer = lines[0];
  assert.equal(transfer.category, 'transfer');
  assert.equal(transfer.type, '🔁 Balance roll transfer');
  assert.equal(transfer.inwardQtyKg, 0);
  assert.equal(transfer.outwardQtyKg, 0);
  assert.equal(transfer.adjQtyKg, 0);
  assert.equal(transfer.totalValue, 0);
  assert.match(transfer.subParty, /ORD-2026-232/);
  assert.match(transfer.subParty, /ORD-2026-255/);
  assert.match(transfer.notes, /\(from ORD-2026-232 to ORD-2026-255\)/);
  assert.match(transfer.notes, /54\.23 kg/);
  assert.match(transfer.notes, /ORD-2026-232/);
  assert.match(transfer.notes, /ORD-2026-255/);
});
