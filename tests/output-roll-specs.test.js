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

test('consume output rolls take specs from the parent lot, then the job master, and store a numeric roll number', () => {
  const fromParent = buildConsumeProductionOutputRoll({
    barcode: 'SFG-BC-ORD2026290-1111',
    index: 2,
    existingCount: 2,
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
  assert.equal(fromParent.rollNo, 5);
  assert.equal(typeof fromParent.rollNo, 'number');
  assert.equal(fromParent.filmType, 'METPET');
  assert.equal(fromParent.micron, 12);
  assert.equal(fromParent.widthMm, 520);
  assert.equal(fromParent.inwardDatetime, '2026-12-08T10:00:00.000Z');
  assert.equal(fromParent.status, 'In Stock (SFG)');
  assert.doesNotMatch(JSON.stringify(fromParent), /Roll #/);

  const fromJob = buildConsumeProductionOutputRoll({
    barcode: 'FG-BC-ORD2026290-2222',
    index: 0,
    existingCount: 7,
    stage: 'Slitting & Rewinding',
    parentItem: { filmType: '', micron: 0, widthMm: null },
    jobMaster,
    createdAt: '2026-12-08T11:00:00.000Z',
    isFg: true,
    netWeightKg: 8,
    grossWeightKg: 8,
    tareWeightKg: 0
  });
  assert.equal(fromJob.rollNo, 8);
  assert.equal(fromJob.filmType, 'PET');
  assert.equal(fromJob.micron, 12);
  assert.equal(fromJob.widthMm, 610);
  assert.equal(fromJob.status, 'Ready for Dispatch');
  assert.equal(fromJob.rollType, 'FG');
  assert.equal(specsFromParentOrJob({ filmType: 'BOPP', micron: 20, widthMm: 700 }, jobMaster).filmType, 'BOPP');
});

test('the table falls back to sfg stock, then inventory, then the job, and keeps a saved status', () => {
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
    jobMaster
  });
  assert.equal(laminated.rollNoLabel, '3');
  assert.equal(laminated.filmType, 'PET');
  assert.equal(laminated.micron, 12);
  assert.equal(laminated.widthMm, 610);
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

  const fromInventory = resolveOutputRollView({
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
  assert.equal(fromInventory.filmType, 'CPP');
  assert.equal(fromInventory.micron, 25);
  assert.equal(fromInventory.widthMm, 400);
  assert.equal(fromInventory.inwardDatetime, '2026-10-02T01:00:00.000Z');
  assert.equal(fromInventory.status, 'Ready for Dispatch');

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

test('an SFG or FG batch output roll stores the job film, a numeric roll number, and an inward time', () => {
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
  assert.equal(saved.inwardDatetime, '2026-11-18');
  assert.equal(plan.productionRecord.rollsBreakdown, plan.productionRecord.outputRolls);
  assert.equal(plan.childInventoryRolls[0].inwardDatetime, '2026-11-18');
  assert.equal(plan.childInventoryRolls[0].filmType, 'PET');
});
