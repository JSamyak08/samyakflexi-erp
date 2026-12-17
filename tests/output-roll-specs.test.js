import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSfgFgBatchPlan } from '../src/utils/sfgFgBatchEntry.js';
import { collectRecordBarcodeRefs, isConsumedRollStatus } from '../src/utils/inventoryRollStatuses.js';
import {
  buildConsumeProductionOutputRoll,
  displayRollNumber,
  formatOutputRollSpecLabel,
  isPrintingOutputRoll,
  isPrintingOutputStage,
  jobStructureSpec,
  outputRollStatusBadge,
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

test('printing stage & unknown barcode rules reject Reprint/Inspection and unknown non-SFG-PRN barcodes', () => {
  assert.equal(isPrintingOutputStage('Printing'), true);
  assert.equal(isPrintingOutputStage('PRINTING '), true);
  assert.equal(isPrintingOutputStage('Printed Rolls'), true);
  assert.equal(isPrintingOutputStage('Print Run'), true);
  assert.equal(isPrintingOutputStage('Rotogravure Reverse'), true);
  assert.equal(isPrintingOutputStage('Reprint'), false);
  assert.equal(isPrintingOutputStage('Inspection'), false);
  assert.equal(isPrintingOutputStage('Lamination (Pass 1)'), false);
  assert.equal(isPrintingOutputStage('Slitting & Rewinding'), false);
  assert.equal(isPrintingOutputStage(''), false);

  assert.equal(isPrintingOutputRoll({ barcodeId: 'SFG-PRN-100' }), true);
  assert.equal(isPrintingOutputRoll({ barcodeId: 'SFG-X', stage: 'PRINTING ' }), true);
  assert.equal(isPrintingOutputRoll({ barcodeId: 'SFG-X', stage: 'Print Run' }), true);
  assert.equal(isPrintingOutputRoll({ barcodeId: 'SFG-LAM-100' }), false);
  assert.equal(isPrintingOutputRoll({ barcodeId: 'SFG-BC-UNKNOWN' }), false);
  assert.equal(isPrintingOutputRoll({ barcodeId: 'SFG-BC-UNKNOWN', stage: 'Reprint' }), false);
  assert.equal(isPrintingOutputRoll({ barcodeId: 'SFG-BC-UNKNOWN', stage: 'Inspection' }), false);

  assert.equal(isConsumedRollStatus('Consumed'), true);
  assert.equal(isConsumedRollStatus('Fully Consumed'), true);
  assert.equal(isConsumedRollStatus('Consumed in Production'), true);
  assert.equal(isConsumedRollStatus('In Stock'), false);
});

test('Decision A & B: non-printing rolls show job structure + roll width only, printing keeps print film, and live stock status wins', () => {
  const jm209 = {
    id: 'JM-209',
    skuCode: 'JOB-209',
    printWidthMm: 955,
    pouchWidthMm: 140,
    layers: [
      { filmType: 'PET', micron: 12, role: 'print' },
      { filmType: 'METPET', micron: 12 },
      { filmType: 'NGP', micron: 30 }
    ]
  };
  const jm216 = {
    id: 'JM-216',
    skuCode: 'JOB-216',
    printWidthMm: 750,
    layers: [
      { filmType: 'PET', micron: 12 },
      { film_type: 'NGP', micron: 55 }
    ]
  };

  // ORD-2026-209 laminated with roll widthMm 955 -> PET 12 / METPET 12 / NGP 30 — 54µ (955 mm)
  const laminated = resolveOutputRollView({
    rollNo: 'Roll #Roll #3',
    barcodeId: 'SFG-BC-ORD2026290-1111',
    status: 'In Stock (SFG)',
    stage: 'Lamination (Pass 1)',
    widthMm: 955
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
      status: 'In Stock'
    }],
    jobMaster: jm209,
    recordPrint: { filmType: 'NYLON', micron: 15, widthMm: 800 }
  });
  assert.equal(laminated.rollNoLabel, '3');
  assert.equal(laminated.specKind, 'structure');
  assert.equal(laminated.filmType, null);
  assert.equal(laminated.micron, null);
  assert.equal(laminated.structure, 'PET 12 / METPET 12 / NGP 30');
  assert.equal(laminated.totalMicron, 54);
  assert.equal(laminated.widthMm, 955);
  assert.equal(formatOutputRollSpecLabel(laminated), 'PET 12 / METPET 12 / NGP 30 — 54µ (955 mm)');
  assert.equal(laminated.inwardDatetime, '2026-12-01T09:00:00.000Z');
  // Decision B: saved "In Stock (SFG)" + live "Fully Consumed" (sfg_goods beats inventory_rolls) -> "Fully Consumed"
  assert.equal(laminated.status, 'Fully Consumed');
  assert.equal(laminated.savedStatus, 'In Stock (SFG)');
  assert.equal(laminated.statusSource, 'live');

  // Laminated roll with NO recorded roll width -> never falls back to printWidthMm/pouchWidthMm -> "Not recorded"
  const laminatedNoWidth = resolveOutputRollView({
    barcodeId: 'SFG-LAM-NOWIDTH',
    stage: 'Lamination (Pass 1)'
  }, { jobMaster: jm209 });
  assert.equal(laminatedNoWidth.widthMm, null);
  assert.equal(formatOutputRollSpecLabel(laminatedNoWidth), 'PET 12 / METPET 12 / NGP 30 — 54µ (Not recorded)');

  // BN: batch with no saved width and no inventory_rolls row shows 'Not recorded' even if sfg_goods has a width
  const laminatedSfgWidthIgnored = resolveOutputRollView({
    barcodeId: 'SFG-LAM-SFGONLY',
    stage: 'Lamination (Pass 1)'
  }, {
    sfgGoods: [{ sfgBatchCode: 'SFG-LAM-SFGONLY', widthMm: 955, status: 'In Stock (SFG)' }],
    inventoryRolls: [],
    jobMaster: jm209
  });
  assert.equal(laminatedSfgWidthIgnored.widthMm, null);
  assert.equal(laminatedSfgWidthIgnored.status, 'In Stock (SFG)');
  assert.equal(formatOutputRollSpecLabel(laminatedSfgWidthIgnored), 'PET 12 / METPET 12 / NGP 30 — 54µ (Not recorded)');

  // AD: Slit roll with no saved width falls back to its inventory_rolls stock width (375 mm), never printWidthMm
  const slitFromStock = resolveOutputRollView({
    barcodeId: 'FG-SLT-STOCK-WIDTH',
    stage: 'Slitting & Rewinding'
  }, {
    inventoryRolls: [{ barcodeId: 'FG-SLT-STOCK-WIDTH', widthMm: 375, status: 'Ready for Dispatch' }],
    jobMaster: jm216
  });
  assert.equal(slitFromStock.specKind, 'structure');
  assert.equal(slitFromStock.widthMm, 375);
  assert.equal(formatOutputRollSpecLabel(slitFromStock), 'PET 12 / NGP 55 — 67µ (375 mm)');

  // AD: ORD-2026-216 slit roll with saved widthMm 375 -> PET 12 / NGP 55 — 67µ (375 mm)
  const slit216 = resolveOutputRollView({
    barcodeId: 'FG-SLT-216',
    stage: 'Slitting & Rewinding',
    widthMm: 375
  }, { jobMaster: jm216 });
  assert.equal(slit216.specKind, 'structure');
  assert.equal(formatOutputRollSpecLabel(slit216), 'PET 12 / NGP 55 — 67µ (375 mm)');

  // Layer without micron -> structure/micron blank, width shown; missing both never prints "Not recorded (Not recorded)"
  const incompleteLayers = jobStructureSpec({
    layers: [{ filmType: 'PET', micron: 12 }, { filmType: 'PE', micron: 0 }]
  }, { widthMm: 375 });
  assert.equal(incompleteLayers.structure, null);
  assert.equal(incompleteLayers.totalMicron, null);
  assert.equal(incompleteLayers.widthMm, 375);
  assert.equal(
    formatOutputRollSpecLabel({ specKind: 'structure', ...incompleteLayers }),
    'Not recorded (375 mm)'
  );
  assert.equal(
    formatOutputRollSpecLabel({ specKind: 'structure', structure: null, totalMicron: null, widthMm: null }),
    'Not recorded'
  );

  // Printing roll unchanged (specKind = 'print'), and live inventory status wins over saved status
  const printed = resolveOutputRollView({
    rollNo: 1,
    barcodeId: 'SFG-PRN-1',
    filmType: 'PET',
    micron: 12,
    widthMm: 610,
    status: 'In Stock'
  }, {
    inventoryRolls: [{
      barcodeId: 'SFG-PRN-1',
      filmType: 'LDPE',
      inwardDatetime: '2026-11-20T04:15:00.000Z',
      status: 'Fully Consumed'
    }],
    jobMaster
  });
  assert.equal(printed.specKind, 'print');
  assert.equal(printed.filmType, 'PET');
  assert.equal(printed.structure, null);
  assert.equal(printed.totalMicron, null);
  assert.equal(printed.inwardDatetime, '2026-11-20T04:15:00.000Z');
  assert.equal(printed.status, 'Fully Consumed');
  assert.equal(printed.savedStatus, 'In Stock');
  assert.equal(printed.statusSource, 'live');

  // BH: printing roll with saved text width '800 mm' (kept by T in backfill) shows 800 mm, never 'Not recorded'
  const printedTextWidth = resolveOutputRollView({
    rollNo: 2,
    barcodeId: 'SFG-PRN-TEXTWIDTH',
    filmType: 'PET',
    micron: 12,
    widthMm: '800 mm'
  }, { jobMaster });
  assert.equal(printedTextWidth.widthMm, 800);
  assert.equal(formatOutputRollSpecLabel(printedTextWidth), 'PET 12µ (800 mm)');

  // FG saved "Ready for Dispatch" + live "Dispatched" -> "Dispatched", non-printing stock width 400 used
  const laminatedFg = resolveOutputRollView({
    barcodeId: 'FG-BC-1',
    rollNo: 'Roll #9',
    status: 'Ready for Dispatch'
  }, {
    inventoryRolls: [{
      barcodeId: 'FG-BC-1',
      filmType: 'CPP',
      micron: 25,
      widthMm: 400,
      inwardDatetime: '2026-10-02T01:00:00.000Z',
      status: 'Dispatched'
    }],
    jobMaster
  });
  assert.equal(laminatedFg.specKind, 'structure');
  assert.equal(laminatedFg.filmType, null);
  assert.equal(laminatedFg.micron, null);
  assert.equal(laminatedFg.widthMm, 400);
  assert.equal(laminatedFg.inwardDatetime, '2026-10-02T01:00:00.000Z');
  assert.equal(laminatedFg.status, 'Dispatched');
  assert.equal(laminatedFg.savedStatus, 'Ready for Dispatch');
  assert.equal(laminatedFg.statusSource, 'live');

  // No live row -> "<saved> (saved)" with statusSource='saved'
  const noLiveRow = resolveOutputRollView({
    barcodeId: 'SFG-MISSING-LIVE',
    stage: 'Lamination (Pass 1)',
    status: 'In Stock (SFG)'
  }, { jobMaster });
  assert.equal(noLiveRow.status, 'In Stock (SFG) (saved)');
  assert.equal(noLiveRow.savedStatus, 'In Stock (SFG)');
  assert.equal(noLiveRow.statusSource, 'saved');

  // Live row exists with status null -> shows "Unknown (live)", NEVER falls back to saved status
  const liveNullSfg = resolveOutputRollView({
    barcodeId: 'SFG-LIVE-NULL',
    stage: 'Lamination (Pass 1)',
    status: 'In Stock (SFG)'
  }, {
    sfgGoods: [{ sfgBatchCode: 'SFG-LIVE-NULL', status: null }],
    jobMaster
  });
  assert.equal(liveNullSfg.status, 'Unknown (live)');
  assert.equal(liveNullSfg.savedStatus, 'In Stock (SFG)');
  assert.equal(liveNullSfg.statusSource, 'live');

  const liveNullInv = resolveOutputRollView({
    barcodeId: 'FG-LIVE-NULL',
    rollType: 'FG',
    status: 'Ready for Dispatch'
  }, {
    inventoryRolls: [{ barcodeId: 'FG-LIVE-NULL', status: null }],
    jobMaster
  });
  assert.equal(liveNullInv.status, 'Unknown (live)');
  assert.equal(liveNullInv.savedStatus, 'Ready for Dispatch');
  assert.equal(liveNullInv.statusSource, 'live');

  // (saved) suffix keeps Dispatched / Ready for Dispatch / Consumed badges; blank falls back to "Not recorded"
  assert.deepEqual(outputRollStatusBadge('Dispatched (saved)'), {
    variant: 'dispatched',
    label: '🚚 Dispatched (saved)',
    baseStatus: 'Dispatched'
  });
  assert.deepEqual(outputRollStatusBadge('Ready for Dispatch (saved)'), {
    variant: 'ready',
    label: '📦 Ready for Dispatch (saved)',
    baseStatus: 'Ready for Dispatch'
  });
  assert.deepEqual(outputRollStatusBadge('Consumed (saved)'), {
    variant: 'consumed',
    label: 'Consumed (saved)',
    baseStatus: 'Consumed'
  });
  assert.deepEqual(outputRollStatusBadge('Fully Consumed (saved)'), {
    variant: 'consumed',
    label: 'Fully Consumed (saved)',
    baseStatus: 'Fully Consumed'
  });
  assert.deepEqual(outputRollStatusBadge(''), {
    variant: 'default',
    label: 'Not recorded',
    baseStatus: ''
  });

  // collectRecordBarcodeRefs includes outputRolls and rollsBreakdown output barcodes for live hydration
  const collected = collectRecordBarcodeRefs({
    outputRolls: [{ barcodeId: 'SFG-OUT-1' }],
    rollsBreakdown: [{ sfgBatchCode: 'FG-OUT-2' }]
  });
  assert.ok(collected.includes('SFG-OUT-1'));
  assert.ok(collected.includes('FG-OUT-2'));

  // AC: Printing roll with no saved width shows Not recorded (never falls back to job/record/stock width)
  const fromJob = resolveOutputRollView({ barcodeId: 'SFG-PRN-UNKNOWN', rollNo: 2 }, {
    jobMaster,
    recordPrint: { filmType: 'NYLON', micron: 15, widthMm: 800 }
  });
  assert.equal(fromJob.specKind, 'print');
  assert.equal(fromJob.filmType, 'PET');
  assert.equal(fromJob.micron, 12);
  assert.equal(fromJob.widthMm, null);
  assert.equal(formatOutputRollSpecLabel(fromJob), 'PET 12µ (Not recorded)');
  assert.equal(fromJob.inwardDatetime, '');

  const fromRecord = resolveOutputRollView({ barcode: 'SFG-PRN-NO-JOB' }, {
    recordPrint: { filmType: 'NYLON', micron: 15, widthMm: 800 }
  });
  assert.equal(fromRecord.filmType, 'NYLON');
  assert.equal(fromRecord.micron, 15);
  assert.equal(fromRecord.widthMm, null);
  assert.equal(formatOutputRollSpecLabel(fromRecord), 'NYLON 15µ (Not recorded)');

  const zeroIsMissing = resolveOutputRollView({
    barcodeId: 'SFG-PRN-ZERO',
    filmType: '',
    micron: 0,
    widthMm: 0
  }, {
    inventoryRolls: [{ barcodeId: 'SFG-PRN-ZERO', filmType: 'PET', micron: 12, widthMm: 610 }]
  });
  assert.equal(zeroIsMissing.filmType, 'PET');
  assert.equal(zeroIsMissing.micron, 12);
  assert.equal(zeroIsMissing.widthMm, null);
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

  // Incoming outputRolls[].rollNo on new batches is intentionally stripped by outputRollsOf and assigned sequentially (max + 1)
  const incomingExplicitRollNo = buildSfgFgBatchPlan({
    mode: 'SFG',
    stageType: 'Laminated Rolls (First Pass) for Roll Form',
    batchCode: 'SFG-LAM-C',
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
    now: 1794833999000,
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
      { rollNo: 99, barcodeId: 'SFG-LAM-C-R1', grossWeightKg: 25, tareWeightKg: 0, netWeightKg: 25, lengthMeters: 1200 }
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
  assert.equal(incomingExplicitRollNo.ok, true, (incomingExplicitRollNo.errors || []).join('\n'));
  const newCRoll = incomingExplicitRollNo.productionRecord.outputRolls.find((r) => r.barcodeId === 'SFG-LAM-C-R1');
  assert.equal(newCRoll.rollNo, 3);
});
