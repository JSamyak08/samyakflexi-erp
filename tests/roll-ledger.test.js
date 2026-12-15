import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyLedgerHoldToRecord,
  buildMaterialUsageLedgerLine,
  extractConversionId,
  mapRollLedgerRow,
  materialCoveredByRollLedger,
  openRollConsumptionWarnings,
  resolveInputRollConsumption,
  rollLedgerJobLink,
  rollLedgerTransactions,
  summarizeParentRollLedger
} from '../src/utils/rollLedger.js';
import { describeSubstrateAnalysis } from '../src/utils/productionRecordQuality.js';
import { buildYieldReconciliation } from '../src/utils/yieldReconciliation.js';
import { buildJobFlowReport } from '../src/utils/jobFlowReport.js';
import { evaluateServerValidationRules } from '../src/utils/serverValidationRules.js';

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

test('BK: after an AG stock hold, wastage/costing/reports count booked 40 kg, show "60 kg held, used by ORD-B", and parent total is 100 kg', () => {
  const entries = [
    mapRollLedgerRow({
      id: 'issue-A',
      entry_kind: 'issue',
      barcode: 'RM-R1',
      balance_barcode: 'RM-R1-BAL',
      qty_kg: 100,
      initial_kg: 100,
      consumed_kg: 40,
      applied_stock_kg: 40,
      balance_kg: 60,
      stock_held: true,
      held_kg: 60,
      held_requested_kg: 100,
      held_by_order: 'ORD-B',
      order_id: 'ORD-A',
      production_record_id: 'PR-ORD-A',
      job_name: 'Job A',
      stage: 'Printing',
      occurred_at: '2026-12-09T06:00:00.000Z'
    }),
    mapRollLedgerRow({
      id: 'ret-A',
      entry_kind: 'balance_receipt',
      barcode: 'RM-R1-BAL',
      parent_barcode: 'RM-R1',
      qty_kg: 60,
      balance_kg: 60,
      order_id: 'ORD-A',
      production_record_id: 'PR-ORD-A',
      job_name: 'Job A',
      stage: 'Printing',
      occurred_at: '2026-12-09T06:00:01.000Z'
    }),
    mapRollLedgerRow({
      id: 'issue-B',
      entry_kind: 'issue',
      barcode: 'RM-R1-BAL',
      qty_kg: 60,
      initial_kg: 60,
      consumed_kg: 60,
      applied_stock_kg: 60,
      order_id: 'ORD-B',
      production_record_id: 'PR-ORD-B',
      job_name: 'Job B',
      stage: 'Printing',
      occurred_at: '2026-12-09T07:00:00.000Z'
    })
  ];
  const rolls = [
    { barcodeId: 'RM-R1', netWeightKg: 100, availableWeightKg: 0, status: 'Issued to Printing' },
    { barcodeId: 'RM-R1-BAL', netWeightKg: 60, availableWeightKg: 0, status: 'Issued to Printing', orderId: 'ORD-B' }
  ];

  // Roll ledger lines & per-parent total
  const txLines = rollLedgerTransactions(entries, rolls);
  const issueALine = txLines.find((l) => l.txId === 'issue-A');
  assert.equal(issueALine.consumedKg, 40);
  assert.equal(issueALine.holdNote, '60 kg held, used by ORD-B');
  assert.ok(issueALine.notes.includes('60 kg held, used by ORD-B'));

  const parentSummary = summarizeParentRollLedger(entries, rolls);
  assert.equal(parentSummary.length, 1);
  assert.equal(parentSummary[0].parentBarcode, 'RM-R1');
  assert.equal(parentSummary[0].totalConsumedKg, 100);
  assert.equal(parentSummary[0].remainingKg, 0);

  // Record-level wastage, substrate analysis, yield reconciliation, job flow report, and film costing count 40 kg
  const rawRecord = {
    id: 'PR-ORD-A',
    orderId: 'ORD-A',
    jobName: 'Job A',
    printedOutputKg: 38,
    qtyPrinting: 38,
    printingPlainSettingWastageKg: 2,
    printingWastageKg: 2,
    totalMaterialCostRs: 20000,
    finalProductionCostRs: 21000,
    inputRollsList: [
      { barcodeId: 'RM-R1', filmType: 'PET', micron: 12, widthMm: 800, initialWeightKg: 100, consumedWeightKg: 100 }
    ],
    materialsList: [
      { barcode: 'RM-R1', filmType: 'PET Film', netConsumedQtyKg: 100, unitPricePerKg: 200, totalMaterialCost: 20000 }
    ]
  };

  const adjusted = applyLedgerHoldToRecord(rawRecord, { ledgerEntries: entries, inventoryRolls: rolls });
  assert.equal(adjusted.inputRollsList[0].consumedWeightKg, 40);
  assert.equal(adjusted.inputRollsList[0].holdNote, '60 kg held, used by ORD-B');
  assert.equal(adjusted.materialsList[0].netConsumedQtyKg, 40);
  assert.equal(adjusted.materialsList[0].totalMaterialCost, 8000);
  assert.equal(adjusted.materialsList[0].holdNote, '60 kg held, used by ORD-B');
  assert.equal(adjusted.totalMaterialCostRs, undefined);

  const substrate = describeSubstrateAnalysis({ record: rawRecord, ledgerEntries: entries, inventoryRolls: rolls });
  assert.equal(substrate.inputKg, 40);

  const yieldModel = buildYieldReconciliation({ targetRecord: rawRecord, ledgerEntries: entries, inventoryRolls: rolls });
  assert.equal(yieldModel.totalInputConsumedKg, 40);

  const flow = buildJobFlowReport({ record: rawRecord, ledgerEntries: entries, inventoryRolls: rolls });
  assert.equal(flow.stages[0].inputKg, 40);
  assert.equal(flow.stages[0].inputRolls[0].consKg, 40);
  assert.equal(flow.stages[0].inputRolls[0].holdNote, '60 kg held, used by ORD-B');

  // Wastage rule R01 evaluates 4 kg waste / 40 kg booked input = 10% (not 4 / 100 = 4%)
  const serverRules = evaluateServerValidationRules({
    record: rawRecord,
    ledgerEntries: entries,
    inventoryRolls: rolls,
    wastageAllowances: { printing: 6 }
  });
  const r01 = serverRules.flags.find((r) => r.code === 'R01');
  assert.equal(r01.actual, '10%');
  assert.equal(r01.status, 'fail');
});

test('BM: Q addendum 5 kg gap shows exact note in roll ledger and production record roll line while keeping B roll at 60 kg', () => {
  const entries = [
    mapRollLedgerRow({
      id: 'issue-qa',
      entry_kind: 'issue',
      barcode: 'RM-QA-R1',
      balance_barcode: 'RM-QA-R1-BAL',
      qty_kg: 100,
      initial_kg: 100,
      consumed_kg: 45,
      applied_stock_kg: 45,
      balance_kg: 55,
      stock_held: false,
      order_id: 'ORD-QA-A',
      production_record_id: 'PR-ORD-QA-A',
      job_name: 'Creator QA',
      stage: 'Printing',
      occurred_at: '2026-12-09T08:00:00.000Z'
    }),
    mapRollLedgerRow({
      id: 'ret-qa',
      entry_kind: 'balance_receipt',
      barcode: 'RM-QA-R1-BAL',
      parent_barcode: 'RM-QA-R1',
      qty_kg: 55,
      balance_kg: 55,
      order_id: 'ORD-QA-A',
      production_record_id: 'PR-ORD-QA-A',
      job_name: 'Creator QA',
      stage: 'Printing',
      occurred_at: '2026-12-09T08:00:01.000Z'
    })
  ];
  const rolls = [
    { barcodeId: 'RM-QA-R1-BAL', orderId: 'ORD-QA-B', status: 'In Stock (RM)', availableWeightKg: 60, netWeightKg: 60, lengthMeters: 600 }
  ];

  const txLines = rollLedgerTransactions(entries, rolls);
  const receiptLine = txLines.find((l) => l.txId === 'ret-qa');
  const issueLine = txLines.find((l) => l.txId === 'issue-qa');
  assert.equal(receiptLine.gapNote, 'Balance receipt 55 kg vs balance roll 60 kg (5 kg gap)');
  assert.ok(receiptLine.notes.includes('Balance receipt 55 kg vs balance roll 60 kg (5 kg gap)'));
  assert.equal(issueLine.gapNote, 'Balance receipt 55 kg vs balance roll 60 kg (5 kg gap)');
  assert.ok(issueLine.notes.includes('Balance receipt 55 kg vs balance roll 60 kg (5 kg gap)'));

  const adjusted = applyLedgerHoldToRecord({
    id: 'PR-ORD-QA-A',
    orderId: 'ORD-QA-A',
    inputRollsList: [{ barcodeId: 'RM-QA-R1', initialWeightKg: 100, consumedWeightKg: 45 }]
  }, { ledgerEntries: entries, inventoryRolls: rolls });
  assert.equal(adjusted.inputRollsList[0].consumedWeightKg, 45);
  assert.equal(adjusted.inputRollsList[0].gapNote, 'Balance receipt 55 kg vs balance roll 60 kg (5 kg gap)');
  assert.equal(rolls[0].availableWeightKg, 60);
});

test('BX: no false gap note while B holds -BAL, after B consumed it, or after B partly used and returned it', () => {
  const baseEntries = [
    mapRollLedgerRow({
      id: 'issue-bx',
      entry_kind: 'issue',
      barcode: 'RM-BX-R1',
      balance_barcode: 'RM-BX-R1-BAL',
      qty_kg: 100,
      initial_kg: 100,
      consumed_kg: 40,
      applied_stock_kg: 40,
      balance_kg: 60,
      stock_held: false,
      order_id: 'ORD-BX-A',
      production_record_id: 'PR-ORD-BX-A',
      occurred_at: '2026-12-09T08:00:00.000Z'
    }),
    mapRollLedgerRow({
      id: 'ret-bx',
      entry_kind: 'balance_receipt',
      barcode: 'RM-BX-R1-BAL',
      parent_barcode: 'RM-BX-R1',
      qty_kg: 60,
      balance_kg: 60,
      order_id: 'ORD-BX-A',
      production_record_id: 'PR-ORD-BX-A',
      occurred_at: '2026-12-09T08:00:01.000Z'
    })
  ];

  // 1) While B holds -BAL (available 0, status Issued to Printing, live issue by B)
  const heldEntries = [
    ...baseEntries,
    mapRollLedgerRow({ id: 'issue-b-hold', entry_kind: 'issue', barcode: 'RM-BX-R1-BAL', consumed_kg: 60, order_id: 'ORD-BX-B', production_record_id: 'PR-ORD-BX-B' })
  ];
  const heldRolls = [{ barcodeId: 'RM-BX-R1-BAL', orderId: 'ORD-BX-B', status: 'Issued to Printing', availableWeightKg: 0, netWeightKg: 60 }];
  assert.equal(resolveInputRollConsumption({ barcodeId: 'RM-BX-R1', consumedWeightKg: 40 }, { recordId: 'PR-ORD-BX-A', orderId: 'ORD-BX-A', ledgerEntries: heldEntries, inventoryRolls: heldRolls }).gapNote, '');
  assert.equal(rollLedgerTransactions(heldEntries, heldRolls).find((l) => l.txId === 'ret-bx').gapNote, '');

  // 2) After B consumed it completely
  const consumedRolls = [{ barcodeId: 'RM-BX-R1-BAL', orderId: 'ORD-BX-B', status: 'Consumed', availableWeightKg: 0, netWeightKg: 60 }];
  assert.equal(resolveInputRollConsumption({ barcodeId: 'RM-BX-R1', consumedWeightKg: 40 }, { recordId: 'PR-ORD-BX-A', orderId: 'ORD-BX-A', ledgerEntries: heldEntries, inventoryRolls: consumedRolls }).gapNote, '');
  assert.equal(rollLedgerTransactions(heldEntries, consumedRolls).find((l) => l.txId === 'ret-bx').gapNote, '');

  // 3) After B partly used -BAL (e.g. 20 kg -> created -BAL-BAL 40 kg)
  const partialEntries = [
    ...baseEntries,
    mapRollLedgerRow({ id: 'issue-b-part', entry_kind: 'issue', barcode: 'RM-BX-R1-BAL', balance_barcode: 'RM-BX-R1-BAL-BAL', consumed_kg: 20, initial_kg: 60, balance_kg: 40, order_id: 'ORD-BX-B', production_record_id: 'PR-ORD-BX-B' })
  ];
  const partialRolls = [
    { barcodeId: 'RM-BX-R1-BAL', orderId: 'ORD-BX-B', status: 'Consumed', availableWeightKg: 0, netWeightKg: 60 },
    { barcodeId: 'RM-BX-R1-BAL-BAL', orderId: 'ORD-BX-B', status: 'In Stock (RM)', availableWeightKg: 40, netWeightKg: 40 }
  ];
  assert.equal(resolveInputRollConsumption({ barcodeId: 'RM-BX-R1', consumedWeightKg: 40 }, { recordId: 'PR-ORD-BX-A', orderId: 'ORD-BX-A', ledgerEntries: partialEntries, inventoryRolls: partialRolls }).gapNote, '');
  assert.equal(rollLedgerTransactions(partialEntries, partialRolls).find((l) => l.txId === 'ret-bx').gapNote, '');
});

test('BY(4): buildMaterialUsageLedgerLine adjusts held materialsList lines (barcoded & unbarcoded) to booked kg with holdNote', () => {
  const entries = [
    mapRollLedgerRow({
      id: 'issue-by4',
      entry_kind: 'issue',
      barcode: 'RM-BY4-R1',
      balance_barcode: 'RM-BY4-R1-BAL',
      stock_item_id: 'ITEM-BY4',
      qty_kg: 100,
      initial_kg: 100,
      consumed_kg: 40,
      applied_stock_kg: 40,
      stock_held: true,
      held_kg: 60,
      held_requested_kg: 100,
      held_by_order: 'ORD-B',
      order_id: 'ORD-A',
      production_record_id: 'PR-ORD-BY4',
      occurred_at: '2026-12-09T09:00:00.000Z'
    })
  ];
  const rolls = [{ barcodeId: 'RM-BY4-R1-BAL', status: 'Issued to Printing', orderId: 'ORD-B', availableWeightKg: 0, netWeightKg: 60 }];
  const rec = { id: 'PR-ORD-BY4', orderId: 'ORD-A', jobName: 'Job BY4', clientName: 'Client', inputRollsList: [{ barcodeId: 'RM-BY4-R1', consumedWeightKg: 100 }] };

  const barcodedLine = buildMaterialUsageLedgerLine(
    { id: 'm1', barcode: 'RM-BY4-R1', netConsumedQtyKg: 100, issueQtyKg: 100, returnQtyKg: 0 },
    rec,
    { ledgerEntries: entries, inventoryRolls: rolls, unitStr: 'kg', rate: 200 }
  );
  assert.equal(barcodedLine.outwardQtyKg, 40);
  assert.equal(barcodedLine.totalValue, 8000);
  assert.equal(barcodedLine.holdNote, '60 kg held, used by ORD-B');
  assert.ok(barcodedLine.notes.includes('Net: 40 kg'));
  assert.ok(barcodedLine.notes.includes('60 kg held, used by ORD-B'));

  const unbarcodedLine = buildMaterialUsageLedgerLine(
    { id: 'm2', stockItemId: 'ITEM-BY4', netConsumedQtyKg: 100, issueQtyKg: 100, returnQtyKg: 0 },
    rec,
    { ledgerEntries: entries, inventoryRolls: rolls, unitStr: 'kg', rate: 200 }
  );
  assert.equal(unbarcodedLine.outwardQtyKg, 40);
  assert.equal(unbarcodedLine.totalValue, 8000);
  assert.equal(unbarcodedLine.holdNote, '60 kg held, used by ORD-B');
});

test('CA display: once B returned -BAL to In Stock (RM) with no live issue, holdNote is suppressed even before re-save', () => {
  const entries = [
    mapRollLedgerRow({
      id: 'issue-ca',
      entry_kind: 'issue',
      barcode: 'RM-CA-R1',
      balance_barcode: 'RM-CA-R1-BAL',
      qty_kg: 100,
      initial_kg: 100,
      consumed_kg: 40,
      applied_stock_kg: 40,
      stock_held: true,
      held_kg: 60,
      held_requested_kg: 100,
      held_by_order: 'ORD-B',
      order_id: 'ORD-A',
      production_record_id: 'PR-ORD-CA'
    })
  ];
  const returnedRolls = [
    { barcodeId: 'RM-CA-R1-BAL', orderId: 'ORD-B', status: 'In Stock (RM)', availableWeightKg: 60, netWeightKg: 60 }
  ];

  const resolved = resolveInputRollConsumption(
    { barcodeId: 'RM-CA-R1', consumedWeightKg: 100 },
    { recordId: 'PR-ORD-CA', orderId: 'ORD-A', ledgerEntries: entries, inventoryRolls: returnedRolls }
  );
  assert.equal(resolved.bookedKg, 40);
  assert.equal(resolved.holdNote, '');

  const tx = rollLedgerTransactions(entries, returnedRolls).find((l) => l.txId === 'issue-ca');
  assert.equal(tx.consumedKg, 40);
  assert.equal(tx.holdNote, '');

  const summary = summarizeParentRollLedger(entries, returnedRolls);
  assert.deepEqual(summary[0].holdNotes, []);

  const rec = applyLedgerHoldToRecord(
    { id: 'PR-ORD-CA', orderId: 'ORD-A', inputRollsList: [{ barcodeId: 'RM-CA-R1', consumedWeightKg: 100 }] },
    { ledgerEntries: entries, inventoryRolls: returnedRolls }
  );
  assert.equal(rec.inputRollsList[0].consumedWeightKg, 40);
  assert.equal(rec.inputRollsList[0].holdNote, undefined);
});

test('CC: after remove-hold (inputRollsList = []), production record, wastage R01 and costing still show booked 40 kg & hold note', () => {
  const entries = [
    mapRollLedgerRow({
      id: 'issue-cc',
      entry_kind: 'issue',
      barcode: 'RM-CC-R1',
      balance_barcode: 'RM-CC-R1-BAL',
      stock_item_id: 'ITEM-CC',
      item_name: 'PET 12 800',
      film_type: 'PET',
      micron: 12,
      width_mm: 800,
      purchase_rate: 200,
      qty_kg: 100,
      initial_kg: 100,
      consumed_kg: 40,
      applied_stock_kg: 40,
      stock_held: true,
      held_kg: 40,
      held_requested_kg: 0,
      held_by_order: 'ORD-CC-B',
      order_id: 'ORD-CC-A',
      production_record_id: 'PR-ORD-CC-A',
      stage: 'Printing',
      occurred_at: '2026-12-09T10:00:00.000Z'
    })
  ];
  const rolls = [
    { barcodeId: 'RM-CC-R1-BAL', status: 'Issued to Printing', orderId: 'ORD-CC-B', availableWeightKg: 0, netWeightKg: 60 }
  ];
  const rawRecord = {
    id: 'PR-ORD-CC-A',
    orderId: 'ORD-CC-A',
    jobName: 'Job CC',
    printedOutputKg: 38,
    qtyPrinting: 38,
    printingPlainSettingWastageKg: 2,
    printingWastageKg: 2,
    totalMaterialCostRs: 0,
    finalProductionCostRs: 0,
    inputRollsList: [],
    materialsList: []
  };

  const adjusted = applyLedgerHoldToRecord(rawRecord, { ledgerEntries: entries, inventoryRolls: rolls });
  assert.equal(adjusted.inputRollsList.length, 1);
  assert.equal(adjusted.inputRollsList[0].barcodeId, 'RM-CC-R1');
  assert.equal(adjusted.inputRollsList[0].consumedWeightKg, 40);
  assert.equal(adjusted.inputRollsList[0].holdNote, '40 kg held, used by ORD-CC-B');
  assert.equal(adjusted.materialsList.length, 1);
  assert.equal(adjusted.materialsList[0].netConsumedQtyKg, 40);
  assert.equal(adjusted.materialsList[0].totalMaterialCost, 8000);
  assert.equal(adjusted.materialsList[0].holdNote, '40 kg held, used by ORD-CC-B');

  const substrate = describeSubstrateAnalysis({ record: rawRecord, ledgerEntries: entries, inventoryRolls: rolls });
  assert.equal(substrate.inputKg, 40);
  const yieldModel = buildYieldReconciliation({ targetRecord: rawRecord, ledgerEntries: entries, inventoryRolls: rolls });
  assert.equal(yieldModel.totalInputConsumedKg, 40);
  const flow = buildJobFlowReport({ record: rawRecord, ledgerEntries: entries, inventoryRolls: rolls });
  assert.equal(flow.stages[0].inputKg, 40);
  assert.equal(flow.stages[0].inputRolls[0].holdNote, '40 kg held, used by ORD-CC-B');

  const serverRules = evaluateServerValidationRules({
    record: rawRecord,
    ledgerEntries: entries,
    inventoryRolls: rolls,
    wastageAllowances: { printing: 6 }
  });
  const r01 = serverRules.flags.find((r) => r.code === 'R01');
  assert.equal(r01.actual, '10%');
  assert.equal(r01.status, 'fail');
});

test('BZ: remove or set-0 hold with 40 kg booked shows exact hold note "40 kg held, used by ORD-B"', () => {
  const entries = [
    mapRollLedgerRow({
      id: 'issue-bz',
      entry_kind: 'issue',
      barcode: 'RM-BZ-R1',
      balance_barcode: 'RM-BZ-R1-BAL',
      stock_item_id: 'ITEM-BZ',
      qty_kg: 100,
      initial_kg: 100,
      consumed_kg: 40,
      applied_stock_kg: 40,
      stock_held: true,
      held_kg: 40,
      held_requested_kg: 0,
      held_by_order: 'ORD-B',
      order_id: 'ORD-A',
      production_record_id: 'PR-ORD-BZ-A',
      stage: 'Printing',
      occurred_at: '2026-12-09T11:00:00.000Z'
    })
  ];
  const rolls = [
    { barcodeId: 'RM-BZ-R1-BAL', status: 'Issued to Printing', orderId: 'ORD-B', availableWeightKg: 0, netWeightKg: 60 }
  ];

  // Set-0 hold (consumedWeightKg: 0)
  const resolvedZero = resolveInputRollConsumption(
    { barcodeId: 'RM-BZ-R1', consumedWeightKg: 0 },
    { recordId: 'PR-ORD-BZ-A', orderId: 'ORD-A', ledgerEntries: entries, inventoryRolls: rolls }
  );
  assert.equal(resolvedZero.bookedKg, 40);
  assert.equal(resolvedZero.holdNote, '40 kg held, used by ORD-B');

  const txLine = rollLedgerTransactions(entries, rolls).find((l) => l.txId === 'issue-bz');
  assert.equal(txLine.consumedKg, 40);
  assert.equal(txLine.holdNote, '40 kg held, used by ORD-B');
  assert.ok(txLine.notes.includes('40 kg held, used by ORD-B'));

  const parentSum = summarizeParentRollLedger(entries, rolls);
  assert.deepEqual(parentSum[0].holdNotes, ['40 kg held, used by ORD-B']);

  // Remove-hold (inputRollsList: [])
  const removedRec = applyLedgerHoldToRecord(
    { id: 'PR-ORD-BZ-A', orderId: 'ORD-A', inputRollsList: [], materialsList: [] },
    { ledgerEntries: entries, inventoryRolls: rolls }
  );
  assert.equal(removedRec.inputRollsList[0].consumedWeightKg, 40);
  assert.equal(removedRec.inputRollsList[0].holdNote, '40 kg held, used by ORD-B');
  assert.equal(removedRec.materialsList[0].netConsumedQtyKg, 40);
  assert.equal(removedRec.materialsList[0].holdNote, '40 kg held, used by ORD-B');

  const matLine = buildMaterialUsageLedgerLine(
    { id: 'm-bz', barcode: 'RM-BZ-R1', netConsumedQtyKg: 0, issueQtyKg: 0, returnQtyKg: 0 },
    { id: 'PR-ORD-BZ-A', orderId: 'ORD-A' },
    { ledgerEntries: entries, inventoryRolls: rolls, unitStr: 'kg', rate: 100 }
  );
  assert.equal(matLine.outwardQtyKg, 40);
  assert.equal(matLine.holdNote, '40 kg held, used by ORD-B');
});
