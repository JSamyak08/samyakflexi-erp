import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { validateSfgFgEntry } from '../src/utils/sfgFgBatchEntry.js';
import { buildPrintRunPatch } from '../src/utils/printRun.js';
import { validateProductionEntry } from '../src/utils/jobMasterGuardrails.js';
import { assessFormMeasures, classifyMeasure } from '../src/utils/productionRecordQuality.js';
import { assessConsumeStep, lineageProblems } from '../src/utils/rollLineage.js';
import {
  consumeStickersFromLog,
  parentMetersForConsume
} from '../src/utils/consumeRollEntries.js';
import { buildChildStockRecords } from '../src/services/consumeOutputFirst.js';
import {
  generateSingleStickerHtml,
  getStickerCategoryInfo,
  prepareStoreStickerRoll
} from '../src/utils/thermalBarcodePrinter.js';
import { labelRoll } from '../src/utils/printRunCompletion.js';

function baseBatch(overrides = {}) {
  return {
    mode: 'SFG',
    stageType: 'Printed Rolls',
    orderId: 'ORD-PR2-1',
    jobName: 'PR2 Mandatory Meters Test',
    jobCode: 'CYL-PR2-1',
    clientName: 'Client A',
    filmType: 'PET',
    micron: 12,
    widthMm: 800,
    machineName: 'Press 1',
    operatorName: 'Operator',
    shift: 'Day Shift',
    storageBay: 'Bay A',
    productionDate: '2026-12-01',
    outputRolls: [{ barcodeId: 'SFG-PR2-R01', grossWeightKg: 50.5, tareWeightKg: 0.5, netWeightKg: 50, lengthMeters: 4000 }],
    inputRolls: [{ barcode: 'RM-PR2-1', consumedKg: 49, initialKg: 200 }],
    actualMeters: 4000,
    inkGsm: 1.5,
    inkKg: 2,
    inkItemId: 'ITEM-INK',
    plainSettingKg: 0,
    printingWastageKg: 0,
    printingWasteMeters: 0,
    inventory: [
      { id: 'ITEM-INK', itemCode: 'INK-1', itemName: 'Ink', availableQtyKg: 50 },
      { id: 'ITEM-ADH', itemCode: 'ADH-1', itemName: 'Adhesive', availableQtyKg: 50 }
    ],
    inventoryRolls: [
      { barcodeId: 'RM-PR2-1', itemId: 'ITEM-FILM', availableWeightKg: 200, netWeightKg: 200 },
      { barcodeId: 'RM-SUB-1', itemId: 'ITEM-SUB', availableWeightKg: 200, netWeightKg: 200 }
    ],
    sfgGoods: [{ sfgBatchCode: 'SFG-LOT-ORD-PR2-1', totalNetKg: 200, consumedKg: 0, availableKg: 200 }],
    ...overrides
  };
}

test('PR-2 requirement 1: meters and waste meters are required at every non-opening-balance stage and allow 0 for waste', () => {
  const zeroPrintWaste = validateSfgFgEntry(baseBatch({
    plainSettingKg: 0,
    printingWastageKg: 0,
    printingWasteMeters: 0
  }));
  assert.equal(zeroPrintWaste.ok, true, zeroPrintWaste.errors.join('\n'));

  const blankPrintWaste = validateSfgFgEntry(baseBatch({
    plainSettingKg: 0,
    printingWastageKg: 0,
    printingWasteMeters: ''
  }));
  assert.equal(blankPrintWaste.ok, false);
  assert.ok(blankPrintWaste.errors.some((e) => /Printing waste meters is required/i.test(e)));

  const lamBase = baseBatch({
    stageType: 'Laminated Rolls (First Pass) for Pouch Form',
    parentBarcode: 'SFG-LOT-ORD-PR2-1',
    parentConsumedKg: 50,
    substrateRolls: [{ barcode: 'RM-SUB-1', consumedKg: 40, initialKg: 200 }],
    adhesiveKg: 2,
    adhesiveGsm: 1.5,
    adhesiveItemId: 'ITEM-ADH',
    stageMeters: 3000,
    laminationPlainWastageKg: 0,
    laminateWastageKg: 0,
    laminationWasteMeters: 0
  });
  assert.equal(validateSfgFgEntry(lamBase).ok, true);

  const blankLamWaste = validateSfgFgEntry({ ...lamBase, laminationWasteMeters: '' });
  assert.equal(blankLamWaste.ok, false);
  assert.ok(blankLamWaste.errors.some((e) => /Lamination waste meters for pass 1 is required/i.test(e)));

  // Opening balance remains exempt from stage waste meter requirements
  const opening = validateSfgFgEntry(baseBatch({
    isOpeningBalance: true,
    stageMeters: '',
    printingWasteMeters: ''
  }));
  assert.equal(opening.ok, true, opening.errors.join('\n'));

  // Print run patch forwards printingWasteMeters including explicit 0
  assert.equal(buildPrintRunPatch({ printingWasteMeters: 0 }).printingWasteMeters, 0);
  assert.equal(buildPrintRunPatch({ printingWasteMeters: 42 }).printingWasteMeters, 42);

  // Verify scheduler & SFG consume enforce required meters and waste meters (>= 0)
  const schedulerSrc = fs.readFileSync(new URL('../src/components/ProductionScheduler.jsx', import.meta.url), 'utf8');
  assert.match(schedulerSrc, /data-testid="end-job-printing-waste-meters"/);
  assert.match(schedulerSrc, /Please enter Printing Waste Meters \(m\) \(enter 0 if none\)\./);

  const appSrc = fs.readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(appSrc, /printingWasteMeters:\s*finiteNumber\(endData\.printingWasteMeters\)/);

  const consumeSrc = fs.readFileSync(new URL('../src/components/SFGStoreManagement.jsx', import.meta.url), 'utf8');
  assert.match(consumeSrc, /requiredPositive\(stageMeters/);
  assert.match(consumeSrc, /requiredNonNegative\(stageWasteMeters/);
});

test('PR-2 requirement 2: laminated SFG roll length prints on single-roll and multi-roll stickers', () => {
  const parentItem = {
    sfgBatchCode: 'SFG-LOT-ORD-PR2-2',
    orderId: 'ORD-PR2-2',
    jobName: 'Mango Juice 1L',
    jobCode: 'JOB-MJ',
    clientName: 'Mango Co',
    filmType: 'PET/METPET',
    micron: 12,
    widthMm: 800
  };

  // Single laminated roll output (previously skipped because stickers required outputRolls.length > 1)
  const singleLamLog = {
    id: 'SFG-LOG-LAM-1',
    targetProcess: 'Lamination (Pass 1)',
    stageMeters: 5250,
    wasteMeters: 30,
    outputRoll: {
      barcode: 'SFG-BC-ORDPR22-1001',
      outputType: 'SFG',
      grossWeightKg: 145.8,
      tareWeightKg: 0.8,
      netWeightKg: 145,
      lengthMeters: 5250,
      storageBay: 'Bay A',
      timestamp: '2026-12-01T10:00:00.000Z'
    }
  };
  const singleStickers = consumeStickersFromLog({ logEntry: singleLamLog, parentItem });
  assert.equal(singleStickers.length, 1);
  assert.equal(singleStickers[0].lengthMeters, 5250);
  assert.equal(singleStickers[0].totalMeters, 5250);
  assert.equal(singleStickers[0].sfgType, 'Laminated (Pass 1)');

  const preparedSingle = prepareStoreStickerRoll(singleStickers[0]);
  assert.equal(getStickerCategoryInfo(preparedSingle).lengthLabel, '5250 m');
  assert.match(generateSingleStickerHtml(preparedSingle, {}), /Len:\s*5250 m/);

  // Fallback to stageMeters if outputRoll omitted lengthMeters
  const singleFallback = consumeStickersFromLog({
    logEntry: {
      ...singleLamLog,
      targetProcess: 'Lamination (Pass 2)',
      outputRoll: { ...singleLamLog.outputRoll, lengthMeters: undefined }
    },
    parentItem
  });
  assert.equal(singleFallback[0].lengthMeters, 5250);
  assert.equal(singleFallback[0].sfgType, 'Laminated (Pass 2)');

  // Store Print Tag label preserves laminated sfgType and length
  const labeled = labelRoll({ ...singleStickers[0], barcodeId: 'SFG-BC-ORDPR22-1001' }, parentItem);
  assert.equal(labeled.lengthMeters, 5250);
  assert.equal(labeled.sfgType, 'Laminated (Pass 1)');
});

test('PR-2 requirement 3: slit lanes inherit parent meters on consume and stock build', () => {
  const parentItem = {
    sfgBatchCode: 'SFG-LAM-5000',
    orderId: 'ORD-PR2-3',
    jobName: 'Slit Roll Job',
    totalNetKg: 200,
    availableKg: 200,
    totalMeters: 5000
  };

  assert.equal(parentMetersForConsume(parentItem, [], { consumedKg: 200 }), 5000);
  assert.equal(parentMetersForConsume(parentItem, [], { consumedKg: 100 }), 2500);
  assert.equal(
    parentMetersForConsume({ sfgBatchCode: 'SFG-NO-LEN', availableKg: 100 }, [{ barcodeId: 'SFG-NO-LEN', lengthMeters: 4200, netWeightKg: 100 }], { consumedKg: 100 }),
    4200
  );
  assert.equal(
    parentMetersForConsume({ sfgBatchCode: 'SFG-EMPTY' }, [], { consumedKg: 50, fallbackStageMeters: 3100 }),
    3100
  );

  // Multi-lane slitting output rows without explicit lengthMeters still inherit parent's meters on every lane
  const slitRecords = buildChildStockRecords({
    parentItem,
    logEntry: {
      id: 'SFG-LOG-SLIT-1',
      targetProcess: 'Slitting & Rewinding',
      consumedKg: 200,
      stageMeters: 5000,
      wasteMeters: 20,
      date: '2026-12-01'
    },
    outputRolls: [
      { barcode: 'FG-SLIT-R01', outputType: 'FG', grossWeightKg: 98.8, tareWeightKg: 0.8, netWeightKg: 98, storageBay: 'FG Warehouse' },
      { barcode: 'FG-SLIT-R02', outputType: 'FG', grossWeightKg: 98.8, tareWeightKg: 0.8, netWeightKg: 98, storageBay: 'FG Warehouse' }
    ]
  });
  assert.equal(slitRecords.length, 2);
  assert.equal(slitRecords[0].roll.lengthMeters, 5000);
  assert.equal(slitRecords[0].sfg.totalMeters, 5000);
  assert.equal(slitRecords[0].sfg.lengthMeters, 5000);
  assert.equal(slitRecords[1].roll.lengthMeters, 5000);
  assert.equal(slitRecords[1].sfg.totalMeters, 5000);
});

test('PR-2 requirement 4: no wastage blocks or warnings at entry time', () => {
  const guardrailResult = validateProductionEntry({
    context: 'end-press',
    order: { id: 'ORD-PR2-4', jobName: 'High Waste Job', jobMasterId: 'JM-1' },
    jobMasters: [{
      id: 'JM-1',
      skuCode: 'SKU-1',
      jobName: 'High Waste Job',
      printWidthMm: 800,
      wastagePct: 5,
      layers: [{ filmType: 'PET', micron: 12 }]
    }],
    entry: {
      orderId: 'ORD-PR2-4',
      jobMasterId: 'JM-1',
      meters: 5000,
      printInputKg: 100,
      printedOutputKg: 60,
      printingScrapKg: 42,
      goodKg: 50,
      scrapKg: 50,
      quantityKg: 60,
      orderQtyKg: 60,
      inputRolls: [{ barcodeId: 'RM-1', filmType: 'PET', micron: 12, widthMm: 800, consumedKg: 100 }]
    }
  });
  assert.equal(guardrailResult.blocks.some((f) => f.rule === 'wastage'), false);
  assert.equal(guardrailResult.warnings.some((f) => f.rule === 'wastage'), false);

  // Form measure assessment has zero warnings or blocks on high wastagePct or scrapKg
  assert.equal(classifyMeasure('wastagePct', 65, { mode: 'form' }).level, 'ok');
  assert.equal(classifyMeasure('scrapKg', 750, { mode: 'form' }).level, 'ok');
  const formCheck = assessFormMeasures({
    actualInkGsm: 1.5,
    wastagePercentage: 65,
    totalScrapQtyKg: 750
  });
  assert.deepEqual(formCheck.blocks, []);
  assert.deepEqual(formCheck.warnings, []);

  // Roll lineage / SFG consume emits zero blocks or warnings for 50% process loss
  for (const stage of ['Printing (Pass 2)', 'Lamination (Pass 1)', 'Slitting & Rewinding', 'Pouching / Bag Making']) {
    const step = assessConsumeStep({
      stage,
      inputKg: 100,
      substrateKg: stage.includes('Lamination') ? 50 : 0,
      outputKg: 50,
      barcode: 'SFG-LOT-1',
      availableKg: 100
    });
    assert.deepEqual(step.blocks, [], `Expected no blocks for ${stage}`);
    assert.deepEqual(step.warnings, [], `Expected no warnings for ${stage}`);
  }
  const lineage = lineageProblems({
    orderId: 'ORD-PR2-4',
    sfgConsumptions: [{
      orderId: 'ORD-PR2-4',
      targetProcess: 'Slitting & Rewinding',
      sfgBatchCode: 'SFG-LAM-1',
      consumedKg: 100,
      outputRoll: { barcode: 'FG-SLIT-1', netWeightKg: 40, outputType: 'FG' }
    }]
  });
  assert.deepEqual(lineage.blocks, []);
  assert.deepEqual(lineage.warnings, []);
});
