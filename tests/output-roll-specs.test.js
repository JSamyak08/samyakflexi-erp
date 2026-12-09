import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSfgFgBatchPlan } from '../src/utils/sfgFgBatchEntry.js';
import {
  buildConsumeProductionOutputRoll,
  displayRollNumber,
  resolveOutputRollView,
  specsFromParentOrJob,
  stripRollNumberLabel
} from '../src/utils/outputRollSpecs.js';

const jobMaster = {
  id: 'JM-290',
  skuCode: 'JOB-290',
  layers: [{ filmType: 'PET', micron: 12, role: 'print' }],
  printWidthMm: 610
};

test('a stored Roll # prefix is stripped, including a doubled label', () => {
  assert.equal(stripRollNumberLabel('Roll #3'), '3');
  assert.equal(stripRollNumberLabel('Roll #Roll #3'), '3');
  assert.equal(stripRollNumberLabel('  roll# 12 '), '12');
  assert.equal(stripRollNumberLabel(4), '4');
  assert.equal(stripRollNumberLabel(''), '');
  assert.equal(displayRollNumber({ rollNo: 'Roll #Roll #3' }, 0), '3');
  assert.equal(displayRollNumber({ unitNo: 'Roll #8' }, 1), '8');
  assert.equal(displayRollNumber({}, 2), '3');
});

test('consume output rolls skip print film specs for non-printing stages and keep max numeric rollNo + 1', () => {
  const fromLamination = buildConsumeProductionOutputRoll({
    barcode: 'SFG-BC-ORD2026290-1111',
    index: 2,
    existingRolls: [{ rollNo: 2, barcodeId: 'SFG-PREV-1' }],
    stage: 'Lamination (Pass 1)',
    parentItem: { filmType: 'METPET', micron: 12, widthMm: 520, sfgBatchCode: 'SFG-LOT-1' },
    jobMaster,
    operatorName: 'Store',
    createdAt: '2026-12-08T10:00:00.000Z',
    netWeightKg: 20,
    grossWeightKg: 20.4,
    tareWeightKg: 0.4,
    parentSfgBatchCode: 'SFG-LOT-1'
  });
  assert.equal(fromLamination.rollNo, 5);
  assert.equal(typeof fromLamination.rollNo, 'number');
  assert.equal(fromLamination.filmType, undefined);
  assert.equal(fromLamination.micron, undefined);
  assert.equal(fromLamination.widthMm, undefined);
  assert.equal(fromLamination.inwardDatetime, '2026-12-08T10:00:00.000Z');
  assert.equal(fromLamination.status, 'In Stock (SFG)');
  assert.doesNotMatch(JSON.stringify(fromLamination), /Roll #/);

  // Gaps in existing rollNo (e.g. roll 1 removed, roll 3 remains) must yield 4 instead of length+1 (2)
  const fromSlitting = buildConsumeProductionOutputRoll({
    barcode: 'FG-BC-ORD2026290-2222',
    index: 0,
    existingRolls: [{ rollNo: 'Roll #3', barcodeId: 'FG-PREV-3' }],
    stage: 'Slitting & Rewinding',
    parentItem: { filmType: 'PET', micron: 12, widthMm: 610 },
    jobMaster,
    createdAt: '2026-12-08T11:00:00.000Z',
    isFg: true,
    netWeightKg: 8,
    grossWeightKg: 8,
    tareWeightKg: 0
  });
  assert.equal(fromSlitting.rollNo, 4);
  assert.equal(fromSlitting.filmType, undefined);
  assert.equal(fromSlitting.micron, undefined);
  assert.equal(fromSlitting.widthMm, undefined);
  assert.equal(fromSlitting.status, 'Ready for Dispatch');
  assert.equal(fromSlitting.rollType, 'FG');

  // Non-printing stages never inherit specs via specsFromParentOrJob; Printing retains them
  assert.deepEqual(specsFromParentOrJob({ filmType: 'BOPP', micron: 20, widthMm: 700 }, jobMaster, 'Lamination (Pass 1)'), {
    filmType: '',
    micron: null,
    widthMm: null
  });
  assert.equal(specsFromParentOrJob({ filmType: 'BOPP', micron: 20, widthMm: 700 }, jobMaster, 'Printing').filmType, 'BOPP');
  assert.equal(specsFromParentOrJob({}, jobMaster, 'Printing').filmType, 'PET');
});

test('the table falls back only for Printing rolls, leaves non-printing specs blank, and keeps a saved status', () => {
  const laminated = resolveOutputRollView({
    rollNo: 'Roll #Roll #3',
    barcodeId: 'SFG-BC-ORD2026290-1111',
    status: 'In Stock (SFG)',
    stage: 'Lamination (Pass 1)'
  }, {
    index: 2,
    sfgGoods: [{
      sfgBatchCode: 'SFG-BC-ORD2026290-1111',
      filmType: 'PET',
      micron: 12,
      widthMm: 610,
      createdAt: '2026-12-01T08:00:00.000Z',
      status: 'Fully Consumed'
    }],
    inventoryRolls: [{
      barcodeId: 'SFG-BC-ORD2026290-1111',
      filmType: 'BOPP',
      micron: 15,
      widthMm: 700,
      inwardDatetime: '2026-12-01T09:00:00.000Z',
      status: 'Fully Consumed'
    }],
    jobMaster,
    recordPrint: { filmType: 'NYLON', micron: 15, widthMm: 800 }
  });
  assert.equal(laminated.rollNoLabel, '3');
  assert.equal(laminated.filmType, '');
  assert.equal(laminated.micron, null);
  assert.equal(laminated.widthMm, null);
  assert.equal(laminated.inwardDatetime, '2026-12-01T09:00:00.000Z');
  assert.equal(laminated.status, 'In Stock (SFG)');

  const printed = resolveOutputRollView({
    rollNo: 1,
    barcodeId: 'SFG-BC-PRINT-1',
    filmType: 'PET',
    micron: 12,
    widthMm: 610,
    status: 'In Stock'
  }, {
    inventoryRolls: [{
      barcodeId: 'SFG-BC-PRINT-1',
      filmType: 'LDPE',
      inwardDatetime: '2026-11-20T04:15:00.000Z',
      status: 'Fully Consumed'
    }],
    jobMaster
  });
  assert.equal(printed.filmType, 'PET');
  assert.equal(printed.inwardDatetime, '2026-11-20T04:15:00.000Z');
  assert.equal(printed.status, 'In Stock');

  const laminatedFg = resolveOutputRollView({
    barcodeId: 'FG-BC-1',
    rollNo: 'Roll #9'
  }, {
    inventoryRolls: [{
      barcodeId: 'FG-BC-1',
      filmType: 'CPP',
      micron: 25,
      widthMm: 400,
      inwardDatetime: '2026-10-02T01:00:00.000Z',
      status: 'Ready for Dispatch'
    }],
    jobMaster
  });
  assert.equal(laminatedFg.filmType, '');
  assert.equal(laminatedFg.micron, null);
  assert.equal(laminatedFg.widthMm, null);
  assert.equal(laminatedFg.inwardDatetime, '2026-10-02T01:00:00.000Z');
  assert.equal(laminatedFg.status, 'Ready for Dispatch');

  const fromJob = resolveOutputRollView({ barcodeId: 'SFG-BC-UNKNOWN', rollNo: 2 }, {
    jobMaster,
    recordPrint: { filmType: 'NYLON', micron: 15, widthMm: 800 }
  });
  assert.equal(fromJob.filmType, 'PET');
  assert.equal(fromJob.micron, 12);
  assert.equal(fromJob.widthMm, 610);
  assert.equal(fromJob.inwardDatetime, '');

  const fromRecord = resolveOutputRollView({ barcode: 'SFG-BC-NO-JOB' }, {
    recordPrint: { filmType: 'NYLON', micron: 15, widthMm: 800 }
  });
  assert.equal(fromRecord.filmType, 'NYLON');
  assert.equal(fromRecord.micron, 15);
  assert.equal(fromRecord.widthMm, 800);

  const zeroIsMissing = resolveOutputRollView({
    barcodeId: 'SFG-BC-ZERO',
    filmType: '',
    micron: 0,
    widthMm: 0
  }, {
    inventoryRolls: [{ barcodeId: 'SFG-BC-ZERO', filmType: 'PET', micron: 12, widthMm: 610 }]
  });
  assert.equal(zeroIsMissing.filmType, 'PET');
  assert.equal(zeroIsMissing.micron, 12);
  assert.equal(zeroIsMissing.widthMm, 610);
});

test('an SFG or FG batch output roll stores ISO inward time from now(), preserves re-saved batch rollNos, and skips print specs for non-printing', () => {
  const plan = buildSfgFgBatchPlan({
    mode: 'SFG',
    stageType: 'Printed Rolls',
    orderId: 'ORD-2026-153',
    jobName: 'Darshan Milk',
    jobCode: 'CYL-2026-232',
    clientName: 'Nyra',
    filmType: 'PET',
    micron: 10,
    widthMm: 910,
    machineName: 'Press 1',
    operatorName: 'Ravi',
    shift: 'Day Shift (8 AM - 8 PM)',
    storageBay: 'SFG Bay 1',
    productionDate: '2026-11-18',
    now: 1794832369356,
    outputRolls: [
      { barcodeId: 'SFG-PRN-CYL2026232-R01', grossWeightKg: 50.5, tareWeightKg: 0.5, netWeightKg: 50, lengthMeters: 4000 }
    ],
    inputRolls: [{ barcode: 'RM-BC-100', consumedKg: 48, initialKg: 400 }],
    actualMeters: 4000,
    inkGsm: 1.5,
    inkKg: 2,
    inkItemId: 'ITEM-INK',
    plainSettingKg: 0,
    printingWastageKg: 1.2,
    printingWasteMeters: 60,
    inventory: [{ id: 'ITEM-INK', itemCode: 'INK-RED', itemName: 'Red ink', category: 'Inks', availableQtyKg: 80 }],
    inventoryRolls: [{
      barcodeId: 'RM-BC-100',
      itemId: 'ITEM-FILM',
      filmType: 'PET',
      micron: 10,
      widthMm: 910,
      availableWeightKg: 400,
      netWeightKg: 400
    }],
    sfgGoods: [],
    existingLot: {
      sfgBatchCode: 'SFG-LOT-ORD-2026-153',
      isPrintedLot: true,
      orderId: 'ORD-2026-153',
      totalNetKg: 0,
      consumedKg: 0,
      availableKg: 0,
      childRolls: []
    }
  });
  assert.equal(plan.ok, true, (plan.errors || []).join('\n'));
  const saved = plan.productionRecord.outputRolls.find((roll) => roll.barcodeId === 'SFG-PRN-CYL2026232-R01');
  assert.ok(saved);
  assert.equal(saved.rollNo, 1);
  assert.equal(saved.filmType, 'PET');
  assert.equal(saved.micron, 10);
  assert.equal(saved.widthMm, 910);
  const expectedIsoNow = new Date(1794832369356).toISOString();
  assert.equal(saved.inwardDatetime, expectedIsoNow);
  assert.equal(plan.productionRecord.rollsBreakdown, plan.productionRecord.outputRolls);
  assert.equal(plan.childInventoryRolls[0].inwardDatetime, expectedIsoNow);
  assert.equal(plan.childInventoryRolls[0].filmType, 'PET');

  // Re-saving Batch A after Batch B preserves Batch A rollNos, assigns max + 1 to new rolls, and skips filmType/micron/widthMm for non-printing stages
  const lamResave = buildSfgFgBatchPlan({
    mode: 'SFG',
    stageType: 'Laminated Rolls (First Pass) for Roll Form',
    batchCode: 'SFG-LAM-A',
    orderId: 'ORD-2026-153',
    jobName: 'Darshan Milk',
    jobCode: 'CYL-2026-232',
    clientName: 'Nyra',
    filmType: 'PET',
    micron: 10,
    widthMm: 910,
    machineName: 'Lam 1',
    operatorName: 'Ravi',
    shift: 'Day Shift (8 AM - 8 PM)',
    storageBay: 'SFG Bay 2',
    productionDate: '2026-11-18',
    now: 1794832999000,
    parentBarcode: 'SFG-LOT-ORD-2026-153',
    parentConsumedKg: 40,
    stageMeters: 3000,
    laminationWasteMeters: 50,
    laminationPlainWastageKg: 0,
    laminateWastageKg: 0,
    adhesiveKg: 2,
    adhesiveGsm: 2,
    adhesiveItemId: 'ITEM-ADH',
    substrateRolls: [{ barcode: 'RM-BOPP-2', consumedKg: 20, initialKg: 100, balanceLeftKg: 80, balanceMeters: 4000 }],
    outputRolls: [
      { barcodeId: 'SFG-LAM-A-R1', grossWeightKg: 30, tareWeightKg: 0, netWeightKg: 30, lengthMeters: 1500 },
      { barcodeId: 'SFG-LAM-A-R2', grossWeightKg: 30, tareWeightKg: 0, netWeightKg: 30, lengthMeters: 1500 }
    ],
    inventory: [
      { id: 'ITEM-ADH', itemCode: 'ADH-1', itemName: 'PU Adhesive', category: 'Adhesives', availableQtyKg: 50 }
    ],
    inventoryRolls: [{
      barcodeId: 'RM-BOPP-2',
      itemId: 'ITEM-BOPP',
      filmType: 'BOPP',
      micron: 20,
      widthMm: 910,
      availableWeightKg: 100,
      netWeightKg: 100,
      lengthMeters: 5000
    }],
    sfgGoods: [{
      sfgBatchCode: 'SFG-LOT-ORD-2026-153',
      orderId: 'ORD-2026-153',
      availableKg: 100,
      totalNetKg: 100
    }],
    existingRecord: {
      id: 'PR-ORD-2026-153',
      orderId: 'ORD-2026-153',
      sfgFgBatches: [
        { batchCode: 'SFG-LAM-A', process: 'lamination-1', netKg: 30, meters: 1500 },
        { batchCode: 'SFG-LAM-B', process: 'lamination-1', netKg: 25, meters: 1200 }
      ],
      outputRolls: [
        { batchCode: 'SFG-LAM-A', rollNo: 1, barcodeId: 'SFG-LAM-A-R1', netWeightKg: 30 },
        { batchCode: 'SFG-LAM-B', rollNo: 2, barcodeId: 'SFG-LAM-B-R1', netWeightKg: 25 }
      ]
    }
  });
  assert.equal(lamResave.ok, true, (lamResave.errors || []).join('\n'));
  assert.deepEqual(
    lamResave.productionRecord.outputRolls.map((r) => [r.barcodeId, r.rollNo, r.filmType, r.micron, r.widthMm]),
    [
      ['SFG-LAM-B-R1', 2, undefined, undefined, undefined],
      ['SFG-LAM-A-R1', 1, undefined, undefined, undefined],
      ['SFG-LAM-A-R2', 3, undefined, undefined, undefined]
    ]
  );
});
