import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NOT_RECORDED } from '../src/utils/productionRecordQuality.js';
import {
  CONSUME_MASS_SLACK_KG,
  assessConsumeStep,
  buildRollLineage,
  lineageProblems
} from '../src/utils/rollLineage.js';

const root = path.resolve(import.meta.dirname, '..');

const chain = {
  orderId: 'ORD-1',
  printWidthMm: 710,
  actualMetersPrinted: 10000,
  printedOutputKg: 105,
  inputRollsList: [
    { barcodeId: 'RM-1', filmType: 'MATTEBOPP', micron: 18, widthMm: 710, consumedWeightKg: 100 }
  ],
  sfgConsumptions: [
    {
      orderId: 'ORD-1',
      targetProcess: 'Lamination Pass 1',
      sfgBatchCode: 'SFG-PRINT-1',
      consumedKg: 105,
      substrate2Rolls: [
        { barcode: 'SUB-A', filmType: 'LD', consumedKg: 30 },
        { barcode: 'SUB-B', filmType: 'CPP', consumedKg: 20 }
      ],
      outputRoll: { barcode: 'LAM-1', netWeightKg: 150, outputType: 'SFG' }
    },
    {
      orderId: 'ORD-1',
      targetProcess: 'Slitting',
      sfgBatchCode: 'LAM-1',
      consumedKg: 150,
      outputRolls: [
        { barcode: 'FG-1', netWeightKg: 70, outputType: 'FG' },
        { barcode: 'FG-2', netWeightKg: 70, outputType: 'FG' }
      ]
    }
  ]
};

test('lineage sums the whole chain once, including multi-child and multi-substrate', () => {
  const lineage = buildRollLineage(chain);
  const print = lineage.steps.find((step) => step.stage === 'printing');
  const lam = lineage.steps.find((step) => step.stage === 'lamination1');
  const slit = lineage.steps.find((step) => step.stage === 'slitting');
  assert.equal(print.dryInkSolidsKg, 5);
  assert.equal(print.gainKg, 5);
  assert.equal(lam.addedSubstrateKg, 50);
  assert.equal(lam.lossKg, 5);
  assert.equal(slit.outputKg, 140);
  assert.equal(slit.lossKg, 10);
  assert.equal(slit.children.length, 2);
  assert.equal(slit.children[0].inputStatus, NOT_RECORDED);
  assert.equal(slit.children[1].inputKg, null);
  assert.equal(lineage.summary.rawInputKg, 100);
  assert.equal(lineage.summary.addedSubstrateKg, 50);
  assert.equal(lineage.summary.fgOutputKg, 140);
  assert.equal(lineage.summary.totalGainKg, 5);
  assert.equal(lineage.summary.totalLossKg, 15);
  assert.equal(lineage.summary.netYieldPct, 93.33);
});

test('a missing print weight stays not recorded instead of becoming the downstream output', () => {
  const lineage = buildRollLineage({
    outputRolls: [{ netWeightKg: 975.6, outputType: 'FG' }],
    inputRollsList: [],
    printedOutputKg: 0
  });
  const print = lineage.steps.find((step) => step.stage === 'printing');
  assert.equal(print.dryInkSolidsKg, undefined);
  assert.ok(print.findings.some((finding) => finding.message.includes(NOT_RECORDED)));
  assert.equal(lineage.summary.fgOutputKg, null);
});

test('the same roll cannot be consumed twice and an output cannot appear from nowhere', () => {
  const lineage = buildRollLineage({
    orderId: 'ORD-2',
    sfgConsumptions: [
      {
        id: 'dup-log-1',
        orderId: 'ORD-2',
        targetProcess: 'Lamination Pass 1',
        sfgBatchCode: 'PARENT',
        consumedKg: 10,
        outputRoll: { barcode: 'OUT', netWeightKg: 80, outputType: 'SFG' }
      },
      {
        id: 'dup-log-1',
        orderId: 'ORD-2',
        targetProcess: 'Lamination Pass 2',
        sfgBatchCode: 'PARENT',
        consumedKg: 10,
        outputRoll: { barcode: 'OUT-2', netWeightKg: 10, outputType: 'SFG' }
      }
    ]
  });
  assert.ok(lineage.findings.some((finding) => finding.level === 'block' && /the same consumption is recorded twice/.test(finding.message)));
  assert.ok(lineage.findings.some((finding) => finding.level === 'block' && /exceeds parent/.test(finding.message)));
});

test('summarizes steps per manufacturing stage, fixes reverse logging order, and prevents lamination FG double count', () => {
  // Simulates the exact user production record from the screenshot (ORD-2026-230)
  const lineage = buildRollLineage({
    orderId: 'ORD-2026-230',
    printedOutputKg: 401,
    materialsList: [
      { filmType: 'PET 12µ', netConsumedQtyKg: 401, barcode: 'RM-PET-01' }
    ],
    sfgConsumptions: [
      // Logged in reverse order: Dispatch -> Slitting -> Lamination
      {
        orderId: 'ORD-2026-230',
        targetProcess: 'Dispatch Packing',
        sfgBatchCode: 'FG-BC-ORD2026230-0641',
        consumedKg: 287.43
      },
      {
        orderId: 'ORD-2026-230',
        targetProcess: 'Dispatch Packing',
        sfgBatchCode: 'FG-BC-ORD2026230-39557',
        consumedKg: 395.57
      },
      {
        orderId: 'ORD-2026-230',
        targetProcess: 'Dispatch Packing',
        sfgBatchCode: 'FG-BC-ORD2026230-41700',
        consumedKg: 417.00
      },
      {
        orderId: 'ORD-2026-230',
        targetProcess: 'Slitting & Rewinding',
        sfgBatchCode: 'FG-BC-ORD2026230-2601-R02',
        consumedKg: 295.00,
        outputRoll: { barcode: 'FG-BC-ORD2026230-0641', netWeightKg: 287.43, outputType: 'FG' }
      },
      {
        orderId: 'ORD-2026-230',
        targetProcess: 'Slitting & Rewinding',
        sfgBatchCode: 'FG-BC-ORD2026230-1465',
        consumedKg: 406.00,
        outputRoll: { barcode: 'FG-BC-ORD2026230-39557', netWeightKg: 395.57, outputType: 'FG' }
      },
      {
        orderId: 'ORD-2026-230',
        targetProcess: 'Slitting & Rewinding',
        sfgBatchCode: 'FG-BC-ORD2026230-4145-R02',
        consumedKg: 427.00,
        outputRoll: { barcode: 'FG-BC-ORD2026230-41700', netWeightKg: 417.00, outputType: 'FG' }
      },
      {
        orderId: 'ORD-2026-230',
        targetProcess: 'Lamination (Pass 1)',
        sfgBatchCode: 'SFG-LOT-ORD-2026-230',
        consumedKg: 401.00,
        substrate2Rolls: [
          { barcode: 'SUB-METPET', filmType: 'METPET', consumedKg: 708.60 }
        ],
        outputRolls: [
          { barcode: 'FG-BC-ORD2026230-2601-R02', netWeightKg: 295.00 },
          { barcode: 'FG-BC-ORD2026230-1465', netWeightKg: 406.00 },
          { barcode: 'FG-BC-ORD2026230-4145-R02', netWeightKg: 427.00 }
        ]
      }
    ]
  });

  // Verify summarized steps count (1 Printing, 1 Lamination, 1 Slitting, 1 Dispatch)
  assert.equal(lineage.steps.length, 4);

  const printStep = lineage.steps.find(s => s.stage === 'printing');
  const lamStep = lineage.steps.find(s => s.stage === 'lamination1');
  const slitStep = lineage.steps.find(s => s.stage === 'slitting');
  const dispatchStep = lineage.steps.find(s => s.stage === 'dispatch');

  // Printing
  assert.equal(printStep.inputKg, 401.00);
  assert.equal(printStep.outputKg, 401.00);

  // Lamination
  assert.equal(lamStep.inputKg, 401.00);
  assert.equal(lamStep.addedSubstrateKg, 708.60);
  assert.equal(lamStep.outputKg, 1128.00); // 295 + 406 + 427
  assert.equal(lamStep.gainKg, 18.40); // 1128 - (401 + 708.6) = 18.40 kg adhesive gain

  // Slitting: 3 rolls summarized into 1 row
  assert.equal(slitStep.inputKg, 1128.00); // 295 + 406 + 427
  assert.equal(slitStep.outputKg, 1100.00); // 287.43 + 395.57 + 417.00
  assert.equal(slitStep.lossKg, 28.00); // 1128 - 1100 = 28 kg trim loss

  // Dispatch Packing: 3 rolls summarized into 1 row
  assert.equal(dispatchStep.inputKg, 1100.00);
  assert.equal(dispatchStep.outputKg, 1100.00);

  // Summary Metrics
  assert.equal(lineage.summary.rawInputKg, 401.00);
  assert.equal(lineage.summary.addedSubstrateKg, 708.60);
  assert.equal(lineage.summary.fgOutputKg, 1100.00); // NOT 2228.00!
  assert.equal(lineage.summary.totalGainKg, 18.40);
  assert.equal(lineage.summary.totalLossKg, 28.00);
  assert.equal(lineage.summary.netYieldPct, 99.13); // 1100 / (401 + 708.60) = 99.13%

  // Tracing warnings should be 0 because all parent rolls and lots are known
  const tracingWarnings = lineage.findings.filter(f => f.message.includes('does not trace'));
  assert.equal(tracingWarnings.length, 0);

  // No dispatch missing weight warnings
  const dispatchWeightWarnings = lineage.findings.filter(f => f.message.includes('Dispatch Packing: weight is Not recorded'));
  assert.equal(dispatchWeightWarnings.length, 0);
});

test('ORD-2026-237 lamination Pass 1 and Pass 2 include adhesive in mass ceiling and slack checks', () => {
  assert.equal(CONSUME_MASS_SLACK_KG, 0.05);

  // Exact screenshot mass balance: printed 869.40 + substrate 785.22 + adhesive 75.88 = 1730.50; output 1714.00 (+ 16.50 scrap)
  const pass1Step = assessConsumeStep({
    stage: 'Lamination (Pass 1)',
    inputKg: 869.40,
    substrateKg: 785.22,
    adhesiveKg: 75.88,
    outputKg: 1714.00,
    barcode: 'SFG-PRT-237',
    availableKg: 869.40
  });
  assert.deepEqual(pass1Step.blocks, []);

  // Pass 2 with adhesiveConsumedL2Kg gives zero blocks
  const pass2Step = assessConsumeStep({
    stage: 'Lamination (Pass 2)',
    inputKg: 869.40,
    substrateKg: 785.22,
    adhesiveKg: 75.88,
    outputKg: 1714.00,
    barcode: 'SFG-LAM1-237',
    availableKg: 869.40
  });
  assert.deepEqual(pass2Step.blocks, []);

  // Ceiling boundary: 1730.50 + 0.06 blocks; 1730.50 - 0.01 does not block; exact 0.05 slack does not block
  const overSlack = assessConsumeStep({
    stage: 'Lamination (Pass 1)',
    inputKg: 869.40,
    substrateKg: 785.22,
    adhesiveKg: 75.88,
    outputKg: 1730.56,
    barcode: 'SFG-PRT-237',
    availableKg: 869.40
  });
  assert.equal(overSlack.blocks.length, 1);

  const underCeiling = assessConsumeStep({
    stage: 'Lamination (Pass 1)',
    inputKg: 869.40,
    substrateKg: 785.22,
    adhesiveKg: 75.88,
    outputKg: 1730.49,
    barcode: 'SFG-PRT-237',
    availableKg: 869.40
  });
  assert.deepEqual(underCeiling.blocks, []);

  const atSlack = assessConsumeStep({
    stage: 'Lamination (Pass 1)',
    inputKg: 869.40,
    substrateKg: 785.22,
    adhesiveKg: 75.88,
    outputKg: 1730.55,
    barcode: 'SFG-PRT-237',
    availableKg: 869.40
  });
  assert.deepEqual(atSlack.blocks, []);

  // Log carrying ONLY scrapBreakdown.adhesiveConsumedL1Kg does not block 1714 / 75.88 and does not report adhesive as gain
  const scrapOnlyRecord = {
    orderId: 'ORD-2026-237',
    sfgConsumptions: [{
      orderId: 'ORD-2026-237',
      targetProcess: 'Lamination (Pass 1)',
      sfgBatchCode: 'SFG-PRT-237',
      consumedKg: 869.40,
      availableKg: 869.40,
      substrate2: { barcode: 'RM-SUB-237', consumedKg: 785.22 },
      scrapBreakdown: { adhesiveConsumedL1Kg: 75.88, laminateWastageKg: 16.50 },
      outputRoll: { barcode: 'SFG-LAM1-237', netWeightKg: 1714.00, outputType: 'SFG' }
    }]
  };
  assert.deepEqual(lineageProblems(scrapOnlyRecord).blocks, []);
  const scrapOnlyLineage = buildRollLineage(scrapOnlyRecord);
  const lam1 = scrapOnlyLineage.steps.find((s) => s.stage === 'lamination1');
  assert.equal(lam1.addedAdhesiveKg, 75.88);
  assert.equal(lam1.gainKg, null);
  assert.equal(lam1.lossKg, 16.5);

  // Pass 2 log with top-level adhesiveConsumedL2Kg only
  const pass2LineageCheck = lineageProblems({
    orderId: 'ORD-2026-237-L2',
    sfgConsumptions: [{
      orderId: 'ORD-2026-237-L2',
      targetProcess: 'Lamination (Pass 2)',
      sfgBatchCode: 'SFG-LAM1-237',
      consumedKg: 869.40,
      availableKg: 869.40,
      substrate3: { barcode: 'RM-SUB3-237', consumedKg: 785.22 },
      adhesiveConsumedL2Kg: 75.88,
      outputRoll: { barcode: 'SFG-LAM2-237', netWeightKg: 1714.00, outputType: 'SFG' }
    }]
  });
  assert.deepEqual(pass2LineageCheck.blocks, []);

  // Verify SFGStoreManagement, ConsumeExtraRolls, and ProductionRecordManagement wire adhesive and single-roll warnings
  const sfgSrc = fs.readFileSync(path.join(root, 'src/components/SFGStoreManagement.jsx'), 'utf8');
  assert.match(sfgSrc, /assessConsumeStep\(\{[\s\S]*?adhesiveKg,/);
  assert.match(sfgSrc, /outputOverReferenceWarning\(\{[\s\S]*?adhesiveConsumedKg:/);
  assert.doesNotMatch(sfgSrc, /extraOutputs\.length > 0 \? outputOverReferenceWarning/);
  const extraRollsSrc = fs.readFileSync(path.join(root, 'src/components/ConsumeExtraRolls.jsx'), 'utf8');
  assert.match(extraRollsSrc, /\{warning && \(/);
  assert.doesNotMatch(extraRollsSrc, /rows\.length > 0 && warning &&/);
  const prodSrc = fs.readFileSync(path.join(root, 'src/components/ProductionRecordManagement.jsx'), 'utf8');
  assert.match(prodSrc, /lineageProblems\(\{[\s\S]*?adhesiveConsumedL1Kg:/);
  assert.match(prodSrc, /lineageProblems\(\{[\s\S]*?adhesiveConsumedL2Kg:/);
});

test('substrate3Rolls, deferred multi-lot findings preservation, explicit 0/blank adhesive, and fixed priority order', () => {
  // 1a) Parent 567 + 3 substrate3Rolls [239.7, 201.7, 13] = 454.40 + adhesive 20.84 = 1042.24 -> output 1026 (scrap 16.24) must NOT block
  const lam2ThreeRollsA = {
    orderId: 'ORD-PASS2-3ROLLS-A',
    sfgConsumptions: [{
      orderId: 'ORD-PASS2-3ROLLS-A',
      targetProcess: 'Lamination (Pass 2)',
      sfgBatchCode: 'SFG-LAM1-A',
      consumedKg: 567,
      availableKg: 567,
      substrate3Rolls: [
        { barcode: 'RM-3A-1', consumedKg: 239.7 },
        { barcode: 'RM-3A-2', consumedKg: 201.7 },
        { barcode: 'RM-3A-3', consumedKg: 13 }
      ],
      adhesiveConsumedL2Kg: 20.84,
      outputRoll: { barcode: 'SFG-LAM2-A', netWeightKg: 1026, outputType: 'SFG' }
    }]
  };
  assert.deepEqual(lineageProblems(lam2ThreeRollsA).blocks, []);
  const lam2StepA = buildRollLineage(lam2ThreeRollsA).steps.find((s) => s.stage === 'lamination2');
  assert.equal(lam2StepA.addedAdhesiveKg, 20.84);
  assert.equal(lam2StepA.lossKg, 16.24);
  assert.equal(lam2StepA.gainKg, null);

  // 1b) Parent 297 + substrate3Rolls totaling 251.60 + adhesive 11.81 = 560.41 -> output 558 (scrap 2.41) must NOT block
  const lam2ThreeRollsB = {
    orderId: 'ORD-PASS2-3ROLLS-B',
    sfgConsumptions: [{
      orderId: 'ORD-PASS2-3ROLLS-B',
      targetProcess: 'Lamination (Pass 2)',
      sfgBatchCode: 'SFG-LAM1-B',
      consumedKg: 297,
      availableKg: 297,
      substrate3Rolls: [
        { barcode: 'RM-3B-1', consumedKg: 100.5 },
        { barcode: 'RM-3B-2', consumedKg: 90.1 },
        { barcode: 'RM-3B-3', consumedKg: 61 }
      ],
      adhesiveConsumedL2Kg: 11.81,
      outputRoll: { barcode: 'SFG-LAM2-B', netWeightKg: 558, outputType: 'SFG' }
    }]
  };
  assert.deepEqual(lineageProblems(lam2ThreeRollsB).blocks, []);
  const lam2StepB = buildRollLineage(lam2ThreeRollsB).steps.find((s) => s.stage === 'lamination2');
  assert.equal(lam2StepB.lossKg, 2.41);

  // 1c) Real over-output (> ceiling + 0.05 slack) with substrate3Rolls still blocks
  const lam2Over = {
    ...lam2ThreeRollsA,
    sfgConsumptions: [{
      ...lam2ThreeRollsA.sfgConsumptions[0],
      outputRoll: { barcode: 'SFG-LAM2-A-OVER', netWeightKg: 1042.30, outputType: 'SFG' }
    }]
  };
  assert.ok(lineageProblems(lam2Over).blocks.some((b) => b.includes('exceeds parent + substrate + adhesive')));

  // 1d) Single substrate3 without substrate3Rolls array still counts
  const lam2SingleSub3 = {
    orderId: 'ORD-PASS2-SINGLE-SUB3',
    sfgConsumptions: [{
      orderId: 'ORD-PASS2-SINGLE-SUB3',
      targetProcess: 'Lamination (Pass 2)',
      sfgBatchCode: 'SFG-LAM1-S',
      consumedKg: 500,
      availableKg: 500,
      substrate3: { barcode: 'RM-3S-1', consumedKg: 400 },
      adhesiveConsumedL2Kg: 25,
      outputRoll: { barcode: 'SFG-LAM2-S', netWeightKg: 920, outputType: 'SFG' }
    }]
  };
  assert.deepEqual(lineageProblems(lam2SingleSub3).blocks, []);
  const lam2StepS = buildRollLineage(lam2SingleSub3).steps.find((s) => s.stage === 'lamination2');
  assert.equal(lam2StepS.addedSubstrateKg, 400);
  assert.equal(lam2StepS.lossKg, 5);

  // 2) deferLamToGroup preserves existing findings (e.g. duplicate log id block)
  const dupMultiLotOk = {
    orderId: 'ORD-DUP-DEFER',
    adhesiveConsumedL1Kg: 20,
    sfgConsumptions: [
      {
        id: 'dup-defer-log',
        orderId: 'ORD-DUP-DEFER',
        targetProcess: 'Lamination (Pass 1)',
        sfgBatchCode: 'SFG-DUP-1',
        consumedKg: 60,
        availableKg: 100,
        substrate2: { barcode: 'RM-DUP-SUB', consumedKg: 40 },
        outputRoll: { barcode: 'SFG-OUT-1', netWeightKg: 65, outputType: 'SFG' }
      },
      {
        id: 'dup-defer-log',
        orderId: 'ORD-DUP-DEFER',
        targetProcess: 'Lamination (Pass 1)',
        sfgBatchCode: 'SFG-DUP-1',
        consumedKg: 50,
        availableKg: 100,
        substrate2: { barcode: 'RM-DUP-SUB', consumedKg: 30 },
        outputRoll: { barcode: 'SFG-OUT-2', netWeightKg: 135, outputType: 'SFG' }
      }
    ]
  };
  const dupProblemsOk = lineageProblems(dupMultiLotOk);
  assert.ok(dupProblemsOk.blocks.some((b) => b.includes('the same consumption is recorded twice')));
  assert.ok(!dupProblemsOk.blocks.some((b) => b.includes('exceeds parent + substrate + adhesive')));

  const dupMultiLotOver = {
    ...dupMultiLotOk,
    sfgConsumptions: [
      dupMultiLotOk.sfgConsumptions[0],
      { ...dupMultiLotOk.sfgConsumptions[1], outputRoll: { barcode: 'SFG-OUT-2', netWeightKg: 135.10, outputType: 'SFG' } }
    ]
  };
  const dupProblemsOver = lineageProblems(dupMultiLotOver);
  assert.ok(dupProblemsOver.blocks.some((b) => b.includes('the same consumption is recorded twice')));
  assert.ok(dupProblemsOver.blocks.some((b) => b.includes('exceeds parent + substrate + adhesive')));

  // 3) Explicit 0 on a log suppresses record-level fallback; blank '' / whitespace '   ' counts as no field and allows fallback
  const explicitZeroRecord = {
    orderId: 'ORD-EXPLICIT-ZERO',
    adhesiveConsumedL1Kg: 75.88,
    sfgConsumptions: [{
      orderId: 'ORD-EXPLICIT-ZERO',
      targetProcess: 'Lamination (Pass 1)',
      sfgBatchCode: 'SFG-EZ-1',
      consumedKg: 50,
      availableKg: 50,
      substrate2: { barcode: 'RM-EZ-SUB', consumedKg: 30 },
      adhesiveConsumedL1Kg: 0,
      outputRoll: { barcode: 'SFG-EZ-OUT', netWeightKg: 100, outputType: 'SFG' }
    }]
  };
  assert.ok(lineageProblems(explicitZeroRecord).blocks.some((b) => b.includes('exceeds parent + substrate + adhesive')));

  for (const emptyText of ['', '   ']) {
    const fallbackAllowedRecord = {
      orderId: 'ORD-ALLOW-FALLBACK',
      adhesiveConsumedL1Kg: 75.88,
      sfgConsumptions: [{
        orderId: 'ORD-ALLOW-FALLBACK',
        targetProcess: 'Lamination (Pass 1)',
        sfgBatchCode: 'SFG-AF-1',
        consumedKg: 50,
        availableKg: 50,
        substrate2: { barcode: 'RM-AF-SUB', consumedKg: 30 },
        adhesiveConsumedL1Kg: emptyText,
        outputRoll: { barcode: 'SFG-AF-OUT', netWeightKg: 100, outputType: 'SFG' }
      }]
    };
    assert.deepEqual(lineageProblems(fallbackAllowedRecord).blocks, []);
    const fallbackLineage = buildRollLineage(fallbackAllowedRecord);
    assert.equal(fallbackLineage.steps[0].addedAdhesiveKg, 75.88);
  }

  // 4) Fixed adhesive field priority: log adhesiveConsumedL1Kg > scrapBreakdown > log.adhesiveKg > sb.adhesiveKg (NOT max)
  const priorityRecord = {
    orderId: 'ORD-ADH-PRIO',
    sfgConsumptions: [{
      orderId: 'ORD-ADH-PRIO',
      targetProcess: 'Lamination (Pass 1)',
      sfgBatchCode: 'SFG-PRIO-1',
      consumedKg: 100,
      availableKg: 100,
      substrate2: { barcode: 'RM-PRIO-SUB', consumedKg: 80 },
      adhesiveConsumedL1Kg: 20,
      scrapBreakdown: { adhesiveConsumedL1Kg: 90, adhesiveKg: 180 },
      adhesiveKg: 150,
      outputRoll: { barcode: 'SFG-PRIO-OUT', netWeightKg: 210, outputType: 'SFG' }
    }]
  };
  const prioLineage = buildRollLineage(priorityRecord);
  assert.equal(prioLineage.steps[0].addedAdhesiveKg, 20);
  // Output 210 > 100 + 80 + 20 = 200 -> must block instead of taking 150 or 180
  assert.ok(lineageProblems(priorityRecord).blocks.some((b) => b.includes('exceeds parent + substrate + adhesive')));

  // 4b) Only scrapBreakdown.adhesiveKg present -> used cleanly (also when higher-priority field is '   ')
  for (const higherField of [undefined, '   ']) {
    const sbAdhesiveOnlyRecord = {
      orderId: 'ORD-SB-ADHESIVE',
      sfgConsumptions: [{
        orderId: 'ORD-SB-ADHESIVE',
        targetProcess: 'Lamination (Pass 2)',
        sfgBatchCode: 'SFG-SBA-1',
        consumedKg: 100,
        availableKg: 100,
        substrate3: { barcode: 'RM-SBA-SUB', consumedKg: 80 },
        adhesiveConsumedL2Kg: higherField,
        scrapBreakdown: { adhesiveKg: 25 },
        outputRoll: { barcode: 'SFG-SBA-OUT', netWeightKg: 205, outputType: 'SFG' }
      }]
    };
    assert.deepEqual(lineageProblems(sbAdhesiveOnlyRecord).blocks, []);
    const sbLineage = buildRollLineage(sbAdhesiveOnlyRecord);
    assert.equal(sbLineage.steps[0].addedAdhesiveKg, 25);
  }

  // 4c) Explicit 0 still wins over sb.adhesiveKg (first numeric value wins, not max)
  const zeroBeatsSbRecord = {
    orderId: 'ORD-ZERO-VS-SB',
    sfgConsumptions: [{
      orderId: 'ORD-ZERO-VS-SB',
      targetProcess: 'Lamination (Pass 1)',
      sfgBatchCode: 'SFG-ZSB-1',
      consumedKg: 100,
      availableKg: 100,
      substrate2: { barcode: 'RM-ZSB-SUB', consumedKg: 80 },
      adhesiveConsumedL1Kg: 0,
      scrapBreakdown: { adhesiveKg: 25 },
      outputRoll: { barcode: 'SFG-ZSB-OUT', netWeightKg: 200, outputType: 'SFG' }
    }]
  };
  assert.equal(buildRollLineage(zeroBeatsSbRecord).steps[0].addedAdhesiveKg, 0);
  assert.ok(lineageProblems(zeroBeatsSbRecord).blocks.some((b) => b.includes('exceeds parent + substrate + adhesive')));
});

test('partial lot consumptions are allowed within lot/roll capacity and blocked on over-consume or duplicate entry', () => {
  // Real production numbers: partial consumptions summing <= lot net weight must NOT block or warn
  const productionCases = [
    { orderId: 'ORD-2026-182', code: 'SFG-LOT-ORD-2026-182', cap: 186.1, parts: [38.1, 148] },
    { orderId: 'ORD-2026-203', code: 'SFG-LOT-ORD-2026-203', cap: 708, parts: [340.6, 367.4] },
    { orderId: 'ORD-2026-215', code: 'SFG-LOT-ORD-2026-215', cap: 491.3, parts: [186.6, 304.7] },
    { orderId: 'ORD-2026-237', code: 'SFG-LOT-ORD-2026-237', cap: 1493.5, parts: [403, 178.6] }
  ];

  for (const c of productionCases) {
    const rec = {
      orderId: c.orderId,
      sfgConsumptions: c.parts.map((kg, idx) => ({
        id: `${c.orderId}-log-${idx + 1}`,
        orderId: c.orderId,
        targetProcess: 'Slitting',
        sfgBatchCode: c.code,
        consumedKg: kg,
        outputRoll: { barcode: `FG-${c.orderId}-${idx + 1}`, netWeightKg: kg - 1, outputType: 'FG' }
      }))
    };
    const res = lineageProblems(rec, {
      sfgGoods: [{ sfgBatchCode: c.code, totalNetKg: c.cap }]
    });
    assert.deepEqual(res.blocks, [], `${c.orderId} partial consumptions should not block`);
    assert.deepEqual(res.warnings.filter((w) => w.includes('partial consumptions')), [], `${c.orderId} known capacity should not warn`);
  }

  // Over-capacity across partial entries must block (100 + 100 = 200 > 186.1)
  const overCapRec = {
    orderId: 'ORD-2026-182',
    sfgConsumptions: [
      {
        id: 'log-182-a',
        orderId: 'ORD-2026-182',
        targetProcess: 'Slitting',
        sfgBatchCode: 'SFG-LOT-ORD-2026-182',
        consumedKg: 100,
        outputRoll: { barcode: 'FG-182-1', netWeightKg: 98, outputType: 'FG' }
      },
      {
        id: 'log-182-b',
        orderId: 'ORD-2026-182',
        targetProcess: 'Slitting',
        sfgBatchCode: 'SFG-LOT-ORD-2026-182',
        consumedKg: 100,
        outputRoll: { barcode: 'FG-182-2', netWeightKg: 98, outputType: 'FG' }
      }
    ]
  };
  const overRes = lineageProblems(overCapRec, {
    sfgGoods: [{ sfgBatchCode: 'SFG-LOT-ORD-2026-182', totalNetKg: 186.1 }]
  });
  assert.ok(
    overRes.blocks.some((b) => b.includes('Roll SFG-LOT-ORD-2026-182: 200 kg consumed in 2 entries, more than its 186.1 kg.')),
    `expected over-capacity block, got: ${JSON.stringify(overRes.blocks)}`
  );

  // Substrate partial consumptions via inventoryRolls capacity: within 500 kg allowed, 510 kg blocked
  const subPartialRec = (secondKg) => ({
    orderId: 'ORD-SUB-PARTIAL',
    sfgConsumptions: [
      {
        id: 'sub-log-1',
        orderId: 'ORD-SUB-PARTIAL',
        targetProcess: 'Lamination (Pass 1)',
        sfgBatchCode: 'SFG-SUB-P1',
        consumedKg: 200,
        substrate2: { barcode: 'RM-SUB-500', consumedKg: 220 },
        outputRoll: { barcode: 'LAM-P1-1', netWeightKg: 410, outputType: 'SFG' }
      },
      {
        id: 'sub-log-2',
        orderId: 'ORD-SUB-PARTIAL',
        targetProcess: 'Lamination (Pass 1)',
        sfgBatchCode: 'SFG-SUB-P2',
        consumedKg: 250,
        substrate2: { barcode: 'RM-SUB-500', consumedKg: secondKg },
        outputRoll: { barcode: 'LAM-P1-2', netWeightKg: 520, outputType: 'SFG' }
      }
    ]
  });
  const subOk = lineageProblems(subPartialRec(280), {
    inventoryRolls: [{ barcodeId: 'RM-SUB-500', netWeightKg: 500 }]
  });
  assert.deepEqual(subOk.blocks, []);
  const subOver = lineageProblems(subPartialRec(290), {
    inventoryRolls: [{ barcodeId: 'RM-SUB-500', netWeightKg: 500 }]
  });
  assert.ok(subOver.blocks.some((b) => b.includes('Roll RM-SUB-500: 510 kg consumed in 2 entries, more than its 500 kg.')));

  // Duplicate log id must block even when cumulative <= capacity
  const dupIdRec = {
    orderId: 'ORD-2026-182',
    sfgConsumptions: [
      {
        id: 'same-id-1',
        orderId: 'ORD-2026-182',
        targetProcess: 'Slitting',
        sfgBatchCode: 'SFG-LOT-ORD-2026-182',
        consumedKg: 38.1,
        outputRoll: { barcode: 'FG-A', netWeightKg: 37, outputType: 'FG' }
      },
      {
        id: 'same-id-1',
        orderId: 'ORD-2026-182',
        targetProcess: 'Slitting',
        sfgBatchCode: 'SFG-LOT-ORD-2026-182',
        consumedKg: 38.1,
        outputRoll: { barcode: 'FG-B', netWeightKg: 37, outputType: 'FG' }
      }
    ]
  };
  const dupIdRes = lineageProblems(dupIdRec, {
    sfgGoods: [{ sfgBatchCode: 'SFG-LOT-ORD-2026-182', totalNetKg: 186.1 }]
  });
  assert.ok(dupIdRes.blocks.some((b) => b.includes('Roll SFG-LOT-ORD-2026-182: the same consumption is recorded twice.')));

  // Duplicate fallback signature (same stage + timestamp + consumedKg with no id) must block
  const dupFallbackRec = {
    orderId: 'ORD-DUP-FALLBACK',
    sfgConsumptions: [
      {
        orderId: 'ORD-DUP-FALLBACK',
        targetProcess: 'Slitting',
        timestamp: '2026-12-01T10:00:00Z',
        sfgBatchCode: 'SFG-LOT-FB',
        consumedKg: 50,
        outputRoll: { barcode: 'FG-FB-1', netWeightKg: 49, outputType: 'FG' }
      },
      {
        orderId: 'ORD-DUP-FALLBACK',
        targetProcess: 'Slitting',
        timestamp: '2026-12-01T10:00:00Z',
        sfgBatchCode: 'SFG-LOT-FB',
        consumedKg: 50,
        outputRoll: { barcode: 'FG-FB-2', netWeightKg: 49, outputType: 'FG' }
      }
    ]
  };
  assert.ok(
    lineageProblems(dupFallbackRec).blocks.some((b) => b.includes('Roll SFG-LOT-FB: the same consumption is recorded twice.'))
  );

  // Unknown capacity + 2 distinct entries -> warn only, no block
  const unknownCapRes = lineageProblems({
    orderId: 'ORD-2026-182',
    sfgConsumptions: [
      {
        id: 'log-u1',
        orderId: 'ORD-2026-182',
        targetProcess: 'Slitting',
        sfgBatchCode: 'SFG-LOT-ORD-2026-182',
        consumedKg: 38.1,
        outputRoll: { barcode: 'FG-U1', netWeightKg: 37, outputType: 'FG' }
      },
      {
        id: 'log-u2',
        orderId: 'ORD-2026-182',
        targetProcess: 'Slitting',
        sfgBatchCode: 'SFG-LOT-ORD-2026-182',
        consumedKg: 148,
        outputRoll: { barcode: 'FG-U2', netWeightKg: 145, outputType: 'FG' }
      }
    ]
  });
  assert.deepEqual(unknownCapRes.blocks, []);
  assert.ok(
    unknownCapRes.warnings.some((w) => w.includes('Roll SFG-LOT-ORD-2026-182 is used in 2 entries; check these are partial consumptions.'))
  );

  // Reverted log must still be skipped (1 active + 1 reverted = no warning, no duplicate, no over-cap)
  const revertedRes = lineageProblems({
    orderId: 'ORD-2026-182',
    sfgConsumptions: [
      {
        id: 'log-active',
        orderId: 'ORD-2026-182',
        targetProcess: 'Slitting',
        sfgBatchCode: 'SFG-LOT-ORD-2026-182',
        consumedKg: 150,
        outputRoll: { barcode: 'FG-ACT', netWeightKg: 148, outputType: 'FG' }
      },
      {
        id: 'log-active',
        reverted: true,
        orderId: 'ORD-2026-182',
        targetProcess: 'Slitting',
        sfgBatchCode: 'SFG-LOT-ORD-2026-182',
        consumedKg: 150,
        outputRoll: { barcode: 'FG-REV', netWeightKg: 148, outputType: 'FG' }
      }
    ]
  }, {
    sfgGoods: [{ sfgBatchCode: 'SFG-LOT-ORD-2026-182', totalNetKg: 186.1 }]
  });
  assert.deepEqual(revertedRes.blocks, []);
  assert.deepEqual(revertedRes.warnings.filter((w) => w.includes('partial consumptions')), []);

  // ProductionRecordManagement and RollLineageSummary forward inventoryRolls + sfgGoods
  const prodSrc = fs.readFileSync(path.join(root, 'src/components/ProductionRecordManagement.jsx'), 'utf8');
  const summarySrc = fs.readFileSync(path.join(root, 'src/components/RollLineageSummary.jsx'), 'utf8');
  assert.match(prodSrc, /lineageProblems\(\{[\s\S]*?\},\s*\{\s*inventoryRolls:\s*selectedRecordCombinedRolls,\s*sfgGoods\s*\}\)/);
  assert.match(prodSrc, /<RollLineageSummary record=\{selectedRecord\} inventoryRolls=\{selectedRecordCombinedRolls\} sfgGoods=\{sfgGoods\} \/>/);
  assert.match(summarySrc, /buildRollLineage\(record \|\| \{\},\s*\{\s*inventoryRolls,\s*sfgGoods\s*\}\)/);
});
