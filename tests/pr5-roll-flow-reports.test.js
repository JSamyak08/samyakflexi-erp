import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer as createViteServer } from 'vite';
import {
  buildJobFlowReport,
  buildJobFlowReportCsv
} from '../src/utils/jobFlowReport.js';
import { DEFAULT_WASTAGE_ALLOWANCES } from '../src/utils/wastageAllowances.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const sampleRollToRollRecord = {
  id: 'PR-R2R-001',
  orderId: 'ORD-501',
  jobCode: 'JM-501',
  jobName: 'Masala Wrapper 2-Ply',
  clientName: 'SpiceCo Foods',
  machineId: 'Press-8C',
  inputRollsList: [
    {
      barcodeId: 'RM-PET-101',
      filmType: 'PET',
      micron: 12,
      widthMm: 800,
      initialWeightKg: 150,
      consumedWeightKg: 100,
      balanceKg: 50,
      lengthMetersBefore: 11160,
      metersRun: 7440
    }
  ],
  outputRolls: [
    { barcodeId: 'SFG-PRT-501', filmType: 'Printed PET', micron: 12, widthMm: 800, netWeightKg: 96, lengthMeters: 7200, process: 'Printing' }
  ],
  qtyFirstPassL1: 96,
  actualMetersPrinted: 7200,
  printingWasteMeters: 240,
  printingPlainSettingWastageKg: 2.5,
  printingWastageKg: 1.5,
  inkConsumedKg: 9.2,
  qtyLaminationL1: 162,
  laminationMetersL1: 7050,
  laminationWasteMetersL1: 150,
  laminationPlainSubstrateWastageKg: 2.0,
  printedWastageKg: 1.0,
  adhesiveConsumedL1Kg: 5.0,
  qtySlitting: 154,
  slittingMeters: 6950,
  slittingWasteMeters: 100,
  trimWastageKg: 5.5,
  slittingSettingWastageKg: 2.5,
  qtyDispatch: 154,
  totalWastageKg: 15.0,
  wastagePercentage: 8.88,
  serverChecks: {
    failedCount: 1,
    isFlagged: true,
    flags: [
      { code: 'R01', stage: 'Printing', title: 'Printing waste % within allowance', status: 'fail', message: 'Printing waste 3.33% exceeds 2.5% allowance' }
    ]
  },
  sfgConsumptions: [
    {
      id: 'LOG-L1',
      targetProcess: 'Lamination Pass 1',
      sfgBatchCode: 'SFG-PRT-501',
      parentTotalNetKg: 96,
      consumedKg: 90,
      parentLengthMeters: 7200,
      substrate2Rolls: [
        {
          barcode: 'RM-PE-202',
          filmType: 'LDPE',
          micron: 40,
          widthMm: 800,
          initialKg: 100,
          consumedKg: 70,
          balanceKg: 30,
          lengthMetersBefore: 3400,
          metersRun: 2380
        }
      ],
      outputRolls: [
        { barcode: 'SFG-LAM1-501', netWeightKg: 162, lengthMeters: 7050 }
      ]
    },
    {
      id: 'LOG-SLIT',
      targetProcess: 'Slitting',
      sfgBatchCode: 'SFG-LAM1-501',
      parentTotalNetKg: 162,
      consumedKg: 162,
      parentLengthMeters: 7050,
      outputRolls: [
        { barcode: 'FG-SLIT-501A', netWeightKg: 77, lengthMeters: 6950 },
        { barcode: 'FG-SLIT-501B', netWeightKg: 77, lengthMeters: 6950 }
      ]
    }
  ]
};

const sampleRollToPouchRecord = {
  id: 'PR-R2P-002',
  orderId: 'ORD-602',
  jobCode: 'JM-602',
  jobName: 'Standup Zipper Pouch 250g',
  clientName: 'NutriSnacks',
  inputRollsList: [
    {
      barcodeId: 'RM-BOPP-301',
      filmType: 'BOPP',
      micron: 20,
      widthMm: 600,
      initialWeightKg: 120,
      consumedWeightKg: 80,
      balanceKg: 40,
      lengthMetersBefore: 11000,
      metersRun: 7333
    }
  ],
  qtyFirstPassL1: 77,
  actualMetersPrinted: 7100,
  printingWasteMeters: 200,
  printingPlainSettingWastageKg: 2.0,
  printingWastageKg: 1.0,
  qtyLaminationL1: 148,
  laminationMetersL1: 6950,
  laminationWasteMetersL1: 150,
  laminationPlainSubstrateWastageKg: 2.0,
  printedWastageKg: 1.0,
  qtyPouching: 138,
  qtyPouchingPcs: 28500,
  pouchingMeters: 6600,
  pouchingWasteMeters: 350,
  pouchingScrapKg: 10.0,
  zipperConsumedKg: 4.0,
  zipperConsumedM: 6600,
  totalWastageKg: 16.0,
  serverChecks: {
    failedCount: 1,
    isFlagged: true,
    flags: [
      { code: 'R05', stage: 'Pouching', title: 'Pouching waste % within allowance', status: 'fail', message: 'Pouching waste 5.3% exceeds 3% allowance' }
    ]
  },
  sfgConsumptions: [
    {
      id: 'LOG-PCH-L1',
      targetProcess: 'Lamination Pass 1',
      sfgBatchCode: 'SFG-PRT-602',
      parentTotalNetKg: 77,
      consumedKg: 77,
      parentLengthMeters: 7100,
      substrate2: {
        barcode: 'RM-CPP-401',
        filmType: 'CPP',
        micron: 30,
        widthMm: 600,
        initialKg: 90,
        consumedKg: 74,
        balanceKg: 16,
        balanceLengthMeters: 1080
      },
      outputRolls: [{ barcode: 'SFG-LAM1-602', netWeightKg: 148, lengthMeters: 6950 }]
    },
    {
      id: 'LOG-PCH-1',
      targetProcess: 'Pouching',
      sfgBatchCode: 'SFG-LAM1-602',
      parentTotalNetKg: 148,
      consumedKg: 140,
      parentLengthMeters: 6950,
      outputRolls: [{ barcode: 'FG-PCH-BOX1', netWeightKg: 138, lengthMeters: 6600, pcs: 28500 }]
    }
  ]
};

test('buildJobFlowReport produces Roll-to-Roll report with meters/kg in/out, balance rolls, and Reverse vs Surface allowances', () => {
  const manager = { name: 'Plant Lead', role: 'Plant Manager', assigned_roles: ['Plant Manager'] };
  const sfgGoods = [
    { id: 'SFG-PRT-501', barcodeId: 'SFG-PRT-501', orderId: 'ORD-501', process: 'Printing', netWeightKg: 96, availableKg: 6, totalMeters: 7200, filmType: 'Printed PET', micron: 12, widthMm: 800 }
  ];
  const inventoryRolls = [
    { barcodeId: 'RM-PET-101-BAL', parentBarcodeId: 'RM-PET-101', availableWeightKg: 50, lengthMeters: 3720, balanceRoll: true, itemName: 'PET 12u' }
  ];

  const report = buildJobFlowReport({
    record: sampleRollToRollRecord,
    jobMaster: { jobCode: 'JM-501', printing: 'Reverse' },
    sfgGoods,
    inventoryRolls,
    wastageAllowances: DEFAULT_WASTAGE_ALLOWANCES,
    currentUser: manager
  });

  assert.equal(report.reportMode, 'roll_to_roll');
  assert.equal(report.reportTitle, 'Roll-to-Roll Process Report');
  assert.equal(report.allowancesVisible, true);
  assert.equal(report.flagsVisible, true);
  assert.deepEqual(report.stages.map((s) => s.id), ['printing', 'lamination-l1', 'slitting', 'dispatch']);

  const printing = report.stages[0];
  assert.equal(printing.inputKg, 100);
  assert.equal(printing.inputMeters, 7440);
  assert.equal(printing.outputKg, 96);
  assert.equal(printing.outputMeters, 7200);
  assert.equal(printing.wasteKg, 4);
  assert.equal(printing.wasteMeters, 240);
  assert.equal(printing.wastePct, 3.33);
  assert.equal(printing.allowance.pct, DEFAULT_WASTAGE_ALLOWANCES.printing.defaultPct);
  assert.equal(printing.allowance.status, 'over'); // 3.33% exceeds default printing 3%

  // Balance rolls on Printing (-BAL from inventory + unconsumed SFG 6 kg)
  const balCodes = printing.balanceRolls.map((b) => b.barcodeId);
  assert.ok(balCodes.includes('RM-PET-101-BAL'));
  assert.ok(balCodes.includes('SFG-PRT-501'));
  const rmBal = printing.balanceRolls.find((b) => b.barcodeId === 'RM-PET-101-BAL');
  assert.equal(rmBal.balanceKg, 50);
  assert.equal(rmBal.balanceMeters, 3720);

  // Lamination Pass 1 secondary substrate -BAL + unconsumed SFG parent leftover (6 kg)
  const lam1 = report.stages[1];
  assert.equal(lam1.inputKg, 160);
  assert.equal(lam1.outputKg, 162);
  assert.equal(lam1.outputMeters, 7050);
  assert.ok(lam1.balanceRolls.some((b) => b.barcodeId === 'RM-PE-202-BAL' && b.balanceKg === 30));
  assert.ok(lam1.balanceRolls.some((b) => b.barcodeId === 'SFG-PRT-501' && b.balanceKg === 6));

  // Reverse vs Surface check on Printing when custom per-mode allowances are configured
  const customAllowances = {
    ...DEFAULT_WASTAGE_ALLOWANCES,
    printing: { defaultPct: 3, reversePct: 2.5, surfacePct: 4.5 }
  };
  const reverseTight = buildJobFlowReport({
    record: sampleRollToRollRecord,
    jobMaster: { printing: 'Reverse' },
    wastageAllowances: customAllowances,
    currentUser: manager
  });
  const surfaceReport = buildJobFlowReport({
    record: sampleRollToRollRecord,
    jobMaster: { printing: 'Surface' },
    wastageAllowances: customAllowances,
    currentUser: manager
  });
  assert.equal(reverseTight.stages[0].allowance.pct, 2.5);
  assert.equal(reverseTight.stages[0].allowance.status, 'over');
  assert.equal(surfaceReport.stages[0].allowance.pct, 4.5);
  assert.equal(surfaceReport.stages[0].allowance.status, 'within');
});

test('buildJobFlowReport produces Roll-to-Pouch report with Pouching meters, kg, pcs, waste, zipper & balance rolls', () => {
  const admin = { name: 'Sys Admin', role: 'Admin', assigned_roles: ['Admin'] };
  const report = buildJobFlowReport({
    record: sampleRollToPouchRecord,
    jobMaster: { jobCode: 'JM-602', printing: 'Surface' },
    wastageAllowances: DEFAULT_WASTAGE_ALLOWANCES,
    currentUser: admin
  });

  assert.equal(report.reportMode, 'roll_to_pouch');
  assert.equal(report.reportTitle, 'Roll-to-Pouch Process Report');
  const pouching = report.stages.find((s) => s.id === 'pouching');
  assert.ok(pouching, 'Pouching stage must be present');
  assert.equal(pouching.inputKg, 144); // 140 consumed SFG + 4 zipper
  assert.equal(pouching.inputMeters, 6950);
  assert.equal(pouching.outputKg, 138);
  assert.equal(pouching.outputPcs, 28500);
  assert.equal(pouching.outputMeters, 6600);
  assert.equal(pouching.wasteKg, 10);
  assert.equal(pouching.wasteMeters, 350);
  assert.equal(pouching.wastePct, 5.3);
  assert.match(pouching.consumablesSummary, /Zipper: 4 kg • 6600 m/);
  assert.ok(pouching.balanceRolls.some((b) => b.barcodeId === 'SFG-LAM1-602' && b.balanceKg === 8));
  assert.equal(report.totals.finalOutputPcs, 28500);

  const csv = buildJobFlowReportCsv(report);
  assert.match(csv, /Roll-to-Pouch Process Report/);
  assert.match(csv, /Pouching \/ Bag Making/);
  assert.match(csv, /28500/);
  assert.match(csv, /Allowance %/);
});

test('Operators (Printing Operator & Shop Floor Operator) never see flags or allowances in data or CSV', () => {
  const operators = [
    { name: 'Op 1', role: 'Printing Operator', assigned_roles: ['Printing Operator'] },
    { name: 'Op 2', role: 'Shop Floor Operator', assigned_roles: ['Shop Floor Operator'] },
    { name: 'Op Dual', role: 'Printing Operator', assigned_roles: ['Printing Operator', 'Shop Floor Operator'] }
  ];

  for (const op of operators) {
    const report = buildJobFlowReport({
      record: sampleRollToPouchRecord,
      jobMaster: { printingType: 'Reverse Printing' },
      wastageAllowances: DEFAULT_WASTAGE_ALLOWANCES,
      currentUser: op
    });

    assert.equal(report.allowancesVisible, false);
    assert.equal(report.flagsVisible, false);
    assert.equal(report.overallAllowance, null);
    assert.equal(report.serverFlags, null);
    for (const st of report.stages) {
      assert.equal(st.allowance, null, `Stage ${st.id} must hide allowance from operator`);
    }

    // Balance rolls & meters in/out MUST remain visible to operators
    assert.ok(report.allBalanceRolls.length >= 2);
    const csv = buildJobFlowReportCsv(report);
    assert.equal(/allowance/i.test(csv), false, 'CSV for operator must omit allowance columns');
  }
});

test('RollToRollVisualFlow SSR render shows meters/kg/balance rolls to all, but hides flags and allowances from operators', async () => {
  const vite = await createViteServer({
    root,
    logLevel: 'silent',
    server: { middlewareMode: true, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: 'custom'
  });

  try {
    const mod = await vite.ssrLoadModule('/src/components/RollToRollVisualFlow.jsx');
    const RollToRollVisualFlow = mod.default;

    // 1. Admin / Plant Manager view
    const managerHtml = renderToStaticMarkup(
      React.createElement(RollToRollVisualFlow, {
        record: sampleRollToPouchRecord,
        jobMaster: { jobCode: 'JM-602', printing: 'Reverse' },
        wastageAllowances: DEFAULT_WASTAGE_ALLOWANCES,
        currentUser: { name: 'Manager', role: 'Plant Manager', assigned_roles: ['Plant Manager'] }
      })
    );

    assert.match(managerHtml, /Roll-to-Pouch Process Report/);
    assert.match(managerHtml, /Pouching \/ Bag Making/);
    assert.match(managerHtml, /28,500 pcs/);
    assert.match(managerHtml, /6,600 m/);
    assert.match(managerHtml, /RM-BOPP-301-BAL/);
    assert.match(managerHtml, /RM-CPP-401-BAL/);
    assert.match(managerHtml, /SFG-LAM1-602/);
    assert.match(managerHtml, /Waste vs Allowance/);
    assert.match(managerHtml, /ALLOWANCE/);
    assert.match(managerHtml, /Server Flags: 1 \(R05\)/);

    // 2. Printing Operator view: meters/kg/balance rolls present, ZERO flags or allowances
    for (const role of ['Printing Operator', 'Shop Floor Operator']) {
      const opHtml = renderToStaticMarkup(
        React.createElement(RollToRollVisualFlow, {
          record: sampleRollToPouchRecord,
          jobMaster: { jobCode: 'JM-602', printing: 'Reverse' },
          wastageAllowances: DEFAULT_WASTAGE_ALLOWANCES,
          currentUser: { name: 'Floor Op', role, assigned_roles: [role] }
        })
      );

      assert.match(opHtml, /Roll-to-Pouch Process Report/);
      assert.match(opHtml, /Pouching \/ Bag Making/);
      assert.match(opHtml, /28,500 pcs/);
      assert.match(opHtml, /RM-BOPP-301-BAL/);
      assert.match(opHtml, /SFG-LAM1-602/);
      assert.equal(/allowance/i.test(opHtml), false, `${role} HTML must not contain allowance`);
      assert.equal(/server flags/i.test(opHtml), false, `${role} HTML must not contain server flags`);
      assert.equal(/R05/i.test(opHtml), false, `${role} HTML must not expose rule flag code`);
    }

    // 3. Production Manager view: sees server flags (R01-R20) and meters/kg/balance rolls, ZERO wastage allowances
    const prodManager = { name: 'Prod Mgr', role: 'Production Manager', assigned_roles: ['Production Manager'] };
    const prodMgrReport = buildJobFlowReport({
      record: sampleRollToPouchRecord,
      jobMaster: { jobCode: 'JM-602', printing: 'Reverse' },
      wastageAllowances: DEFAULT_WASTAGE_ALLOWANCES,
      currentUser: prodManager
    });
    assert.equal(prodMgrReport.allowancesVisible, false);
    assert.equal(prodMgrReport.flagsVisible, true);
    assert.equal(prodMgrReport.overallAllowance, null);
    assert.equal(prodMgrReport.serverFlags.failedCount, 1);
    assert.equal(
      prodMgrReport.serverFlags.failedRules[0].message,
      'Pouching waste 5.3% exceeds configured waste target.'
    );
    assert.equal(/allowance|exceeds\s+3%/i.test(prodMgrReport.serverFlags.failedRules[0].message), false);
    for (const st of prodMgrReport.stages) {
      assert.equal(st.allowance, null, `Stage ${st.id} must hide allowance from Production Manager`);
    }
    const prodMgrCsv = buildJobFlowReportCsv(prodMgrReport);
    assert.equal(/allowance/i.test(prodMgrCsv), false, 'CSV for Production Manager must omit allowance columns');

    const prodMgrHtml = renderToStaticMarkup(
      React.createElement(RollToRollVisualFlow, {
        record: sampleRollToPouchRecord,
        jobMaster: { jobCode: 'JM-602', printing: 'Reverse' },
        wastageAllowances: DEFAULT_WASTAGE_ALLOWANCES,
        currentUser: prodManager
      })
    );
    assert.match(prodMgrHtml, /Roll-to-Pouch Process Report/);
    assert.match(prodMgrHtml, /Server Flags: 1 \(R05\)/);
    assert.equal(/allowance/i.test(prodMgrHtml), false, 'Production Manager HTML must not contain allowance');
    assert.equal(/exceeds\s+3%/i.test(prodMgrHtml), false, 'Production Manager HTML must not leak allowance % figure');
  } finally {
    await vite.close();
  }
});

test('App.jsx and ProductionRecordManagement.jsx wire wastageAllowances, sfgGoods, inventoryRolls & currentUser to RollToRollVisualFlow', () => {
  const appSrc = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8');
  const prmSrc = fs.readFileSync(path.join(root, 'src/components/ProductionRecordManagement.jsx'), 'utf8');

  assert.match(appSrc, /wastageAllowances=\{wastageAllowances\}/);
  assert.match(prmSrc, /wastageAllowances\s*=\s*null/);
  assert.match(prmSrc, /<RollToRollVisualFlow[\s\S]*?sfgGoods=\{sfgGoods\}[\s\S]*?inventoryRolls=\{selectedRecordCombinedRolls\}[\s\S]*?wastageAllowances=\{wastageAllowances\}[\s\S]*?currentUser=\{currentUser\}/);
});
