import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SERVER_CHECK_RULES,
  canSeeServerCheckFlags,
  evaluateServerValidationRules,
  getServerChecksForRecord,
  isRecordFlagged
} from '../src/utils/serverValidationRules.js';
import { DEFAULT_WASTAGE_ALLOWANCES } from '../src/utils/wastageAllowances.js';

function cleanReverseJobMaster() {
  return {
    id: 'JM-CLEAN-1',
    skuCode: 'SKU-100',
    jobName: 'Clean Pouch Job',
    printing: 'Reverse',
    printingProcess: 'Rotogravure Reverse',
    printWidthMm: 800,
    layers: [
      { material: 'PET', micron: 12 },
      { material: 'MET PET', micron: 12 },
      { material: 'LDPE', micron: 50 }
    ]
  };
}

function cleanRecord() {
  // 12um PET at 800mm wide: gsm = 12 * 1.40 = 16.8, g/m = 16.8 * 0.8 = 13.44 g/m => 100kg ~ 7440m
  return {
    id: 'PR-CLEAN-1',
    orderId: 'ORD-1',
    jobMasterId: 'JM-CLEAN-1',
    jobName: 'Clean Pouch Job',
    printFilmType: 'PET',
    printMicron: 12,
    printWidthMm: 800,
    qtyPrinting: 98,
    actualMetersPrinted: 7350,
    printingWasteMeters: 100,
    printingWastageKg: 2.0,
    printingPlainSettingWastageKg: 0.5,
    actualInkGsm: 1.8,
    qtyLaminationL1: 195,
    laminationMetersL1: 7200,
    laminationWasteMetersL1: 80,
    laminationPlainSubstrateWastageKg: 3.0,
    actualAdhesiveGsm: 1.6,
    qtySecondPassL2: 288,
    laminationMetersL2: 7100,
    laminationWasteMetersL2: 70,
    laminationPlainSubstrateWastageL2Kg: 3.0,
    actualAdhesiveGsmL2: 1.7,
    qtySlitting: 280,
    slittingMeters: 7050,
    slittingWasteMeters: 60,
    trimWastageKg: 2.0,
    laminateWastageKg: 2.0,
    qtyPouching: 272,
    qtyPouchingPcs: 45000,
    pouchingMeters: 7000,
    pouchingWasteMeters: 50,
    pouchingScrapKg: 2.0,
    qtyDispatch: 270,
    grossProductionKg: 280,
    netUsableKg: 272,
    totalWastageKg: 12.5,
    adhesiveConsumedL1Kg: 5,
    adhesiveConsumedL2Kg: 5,
    zipperConsumedKg: 0,
    inputRollsList: [
      { stage: 'Printing', filmType: 'PET', micron: 12, widthMm: 800, consumedWeightKg: 100 }
    ],
    materialsList: [
      { category: 'Film', filmType: 'PET Film', netConsumedQtyKg: 100, gsm: 16.8, widthMm: 800 },
      { category: 'Film', filmType: 'MET PET Film', netConsumedQtyKg: 95 },
      { category: 'Film', filmType: 'LDPE Film', netConsumedQtyKg: 90 }
    ]
  };
}

test('PR-3 defines 20 unique rules R01..R20', () => {
  assert.equal(SERVER_CHECK_RULES.length, 20);
  const codes = SERVER_CHECK_RULES.map((r) => r.code);
  assert.deepEqual(codes, Array.from({ length: 20 }, (_, i) => `R${String(i + 1).padStart(2, '0')}`));
});

test('Admin, Plant Manager, and Production Manager can see server check flags', () => {
  assert.equal(canSeeServerCheckFlags({ role: 'Admin' }), true);
  assert.equal(canSeeServerCheckFlags({ role: 'Plant Manager' }), true);
  assert.equal(canSeeServerCheckFlags({ role: 'Production Manager' }), true);
  assert.equal(canSeeServerCheckFlags({ role: 'Printing Operator', assigned_roles: ['Plant Manager'] }), true);
  assert.equal(canSeeServerCheckFlags({ role: 'Printing Operator', assigned_roles: ['Production Manager'] }), true);

  assert.equal(canSeeServerCheckFlags({ role: 'Printing Operator' }), false);
  assert.equal(canSeeServerCheckFlags({ role: 'Shop Floor Operator' }), false);
  assert.equal(canSeeServerCheckFlags({ role: 'Store Manager' }), false);
  assert.equal(canSeeServerCheckFlags({ role: 'Sales' }), false);
  assert.equal(canSeeServerCheckFlags(null), false);
});

test('Clean Reverse production record passes all 20 server validation rules', () => {
  const result = evaluateServerValidationRules({
    record: cleanRecord(),
    jobMaster: cleanReverseJobMaster(),
    wastageAllowances: DEFAULT_WASTAGE_ALLOWANCES,
    metersTolerancePct: 8
  });
  assert.equal(result.totalRules, 20);
  assert.equal(result.failedCount, 0, JSON.stringify(result.flags.filter((f) => f.status === 'fail')));
  assert.equal(result.isFlagged, false);
});

test('R01 applies Reverse vs Surface allowance separately', () => {
  const allowances = {
    ...DEFAULT_WASTAGE_ALLOWANCES,
    printing: { defaultPct: 3, reversePct: 4.5, surfacePct: 2.0 }
  };
  const rec = {
    ...cleanRecord(),
    qtyPrinting: 96,
    printingWasteMeters: 260, // 260 / 7350 = 3.54% (between Surface 2.0% and Reverse 4.5%)
    printingWastageKg: 3.5,
    printingPlainSettingWastageKg: 0.0
  };

  const rev = evaluateServerValidationRules({
    record: rec,
    jobMaster: { ...cleanReverseJobMaster(), printing: 'Reverse' },
    wastageAllowances: allowances
  });
  assert.equal(rev.flags.find((f) => f.code === 'R01').status, 'pass');

  const surf = evaluateServerValidationRules({
    record: rec,
    jobMaster: { ...cleanReverseJobMaster(), printing: 'Surface', printingProcess: 'Rotogravure Surface' },
    wastageAllowances: allowances
  });
  assert.equal(surf.flags.find((f) => f.code === 'R01').status, 'fail');
});

test('Individual failure conditions flag R02..R20 accurately', () => {
  const rec = {
    ...cleanRecord(),
    id: 'PR-FAIL-ALL',
    jobMasterId: '', // R17 fails
    laminationPlainSubstrateWastageKg: 30, // R02 fails (> allowance)
    laminationPlainSubstrateWastageL2Kg: 30, // R03 fails (> allowance)
    laminationWasteMetersL1: null,
    laminationWasteMetersL2: null,
    trimWastageKg: 30, // R04 fails (> allowance)
    totalWastageKg: 95, // R06 fails
    pouchingScrapKg: 30, // R05 fails
    actualMetersPrinted: null, // R07 fails & R12 n/a
    printingWasteMeters: null,
    laminationMetersL1: 0, // R08 fails
    laminationMetersL2: 9000, // R09 fails (missing waste meters)
    slittingMeters: null, // R10 fails
    slittingWasteMeters: null,
    pouchingMeters: null, // R11 fails
    pouchingWasteMeters: null,
    qtyPouchingPcs: 0,
    actualInkGsm: 15.5, // R14 fails (>12)
    actualAdhesiveGsm: 0.1, // R15 fails (<0.3)
    qtyDispatch: 420, // R16 & R20 fail
    guardrailWarningReason: 'Overrode film width warning', // R19 fails
    inputRollsList: [
      { stage: 'Printing', filmType: 'BOPP Film', micron: 20, widthMm: 800, consumedWeightKg: 100 } // R18 fails (JM expects PET 12u)
    ],
    meters_variance: [{ stage: 'slitting', entered: 6000, expected: 7000, variancePct: 14.3 }], // R20 fails
    createdBalanceRolls: [{ balanceWeightKg: 5, balanceMeters: 0 }] // R20 fails
  };

  const res = evaluateServerValidationRules({
    record: rec,
    jobMaster: null,
    wastageAllowances: DEFAULT_WASTAGE_ALLOWANCES
  });

  const statusByCode = Object.fromEntries(res.flags.map((f) => [f.code, f.status]));
  for (const code of ['R02', 'R03', 'R04', 'R05', 'R06', 'R07', 'R08', 'R09', 'R10', 'R11', 'R14', 'R15', 'R16', 'R17', 'R18', 'R19', 'R20']) {
    assert.equal(statusByCode[code], 'fail', `${code} should fail`);
  }
  assert.equal(isRecordFlagged({ id: 'PR-FAIL-ALL', serverChecks: res }), true);
});

test('R12 detects printing meters vs consumed plain film kg mismatch and R13 detects downstream overrun', () => {
  const rec = {
    ...cleanRecord(),
    actualMetersPrinted: 3000, // expected ~7440m
    lamination_meters_l1: 5000 // > printing 3000 * 1.05
  };
  const res = evaluateServerValidationRules({
    record: rec,
    jobMaster: cleanReverseJobMaster(),
    wastageAllowances: DEFAULT_WASTAGE_ALLOWANCES,
    metersTolerancePct: 8
  });
  const byCode = Object.fromEntries(res.flags.map((f) => [f.code, f.status]));
  assert.equal(byCode.R12, 'fail');
  assert.equal(byCode.R13, 'fail');
});

test('getServerChecksForRecord reads hydrated serverChecks or falls back to legacy meters_variance', () => {
  const fromHydrated = getServerChecksForRecord({
    id: 'PR-1',
    serverChecks: {
      totalRules: 20,
      evaluatedCount: 10,
      passedCount: 9,
      failedCount: 1,
      naCount: 10,
      flags: [{ code: 'R01', status: 'fail', message: 'Over allowance' }]
    }
  });
  assert.equal(fromHydrated.isFlagged, true);
  assert.equal(fromHydrated.failedCount, 1);

  const fromLegacy = getServerChecksForRecord({
    id: 'PR-2',
    meters_variance: [{ stage: 'slitting', entered: 500, expected: 1000, variancePct: 50 }]
  });
  assert.equal(fromLegacy.isFlagged, true);
  assert.equal(fromLegacy.flags[0].code, 'MV-1');
  assert.equal(isRecordFlagged({ id: 'PR-2', meters_variance: [{ stage: 'slitting', entered: 500, expected: 1000, variancePct: 50 }] }), true);
  assert.equal(isRecordFlagged({ id: 'PR-3' }), false);
});
