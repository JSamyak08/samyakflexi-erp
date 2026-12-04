import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_METERS_VARIANCE_TOLERANCE_PCT,
  filmOnlyMeters,
  exactFilmOnlyMeters,
  filmOnlyKg,
  metersFromParentLength,
  checkMetersVariance
} from '../src/utils/filmMeters.js';

import {
  calculateFilmRollLength,
  calculateJobRawMaterials,
  calculatePrintingScheduleMetrics
} from '../src/factoryStore.js';

import {
  validateSfgFgEntry,
  buildSfgFgBatchPlan,
  rollMetreWarnings
} from '../src/utils/sfgFgBatchEntry.js';

test('12 µm PET, 980 mm, density 1.40: 16.464 kg ↔ 1000 m in both directions', () => {
  const meters = filmOnlyMeters({ kg: 16.464, widthMm: 980, micron: 12, density: 1.40 });
  assert.equal(meters, 1000);

  const kg = filmOnlyKg({ meters: 1000, widthMm: 980, micron: 12, density: 1.40 });
  assert.equal(Math.round(kg * 1000) / 1000, 16.464);
});

test('17.934 kg printed (film + 1.5 GSM dry ink) evaluates to 1089 m (the wrong answer never to use for printed film)', () => {
  // If someone wrongly runs printed output kg through the plain film formula, it inflates by +8.9%
  const inflated = filmOnlyMeters({ kg: 17.934, widthMm: 980, micron: 12, density: 1.40 });
  assert.equal(inflated, 1089);
  // Film only meters on actual plain film weight is 1000 m
  const actualPlain = filmOnlyMeters({ kg: 16.464, widthMm: 980, micron: 12, density: 1.40 });
  assert.equal(actualPlain, 1000);
});

test('filmOnlyMeters returns null for missing or non-positive parameters (never invents defaults)', () => {
  assert.equal(filmOnlyMeters({ kg: 0, widthMm: 1000, micron: 12 }), null);
  assert.equal(filmOnlyMeters({ kg: 100, widthMm: null, micron: 12 }), null);
  assert.equal(filmOnlyMeters({ kg: 100, widthMm: 1000, micron: 0 }), null);
  assert.equal(filmOnlyMeters({ kg: 100, widthMm: 1000, micron: 12, density: 0 }), null);
});

test('metersFromParentLength scales parent length by plain film consumption ratio', () => {
  // Parent 1000m, available 100kg, consumed 25kg balance => 250m
  const balance = metersFromParentLength({ lengthMeters: 1000, consumedKg: 25, availableKg: 100 });
  assert.equal(balance, 250);

  // Parent length missing => null (never converts from kg)
  assert.equal(metersFromParentLength({ lengthMeters: null, consumedKg: 25, availableKg: 100 }), null);
});

test('checkMetersVariance identifies drift outside tolerance (default 5%) without blocking', () => {
  assert.equal(DEFAULT_METERS_VARIANCE_TOLERANCE_PCT, 5);

  // Default tolerancePct (omitted -> 5%): 1060 vs 1000 is 6% -> outside; 1040 vs 1000 is 4% -> inside
  const defaultOut = checkMetersVariance({ enteredMeters: 1060, expectedMeters: 1000 });
  assert.equal(defaultOut.isOutsideTolerance, true);
  assert.equal(defaultOut.tolerancePct, 5);
  assert.equal(defaultOut.variancePct, 6);

  const defaultIn = checkMetersVariance({ enteredMeters: 1040, expectedMeters: 1000 });
  assert.equal(defaultIn.isOutsideTolerance, false);
  assert.equal(defaultIn.tolerancePct, 5);
  assert.equal(defaultIn.variancePct, 4);

  // 400m entered vs 520m expected is ~23.1% drift => flagged
  const flag = checkMetersVariance({ enteredMeters: 400, expectedMeters: 520, tolerancePct: 8 });
  assert.equal(flag.isOutsideTolerance, true);
  assert.equal(flag.entered, 400);
  assert.equal(flag.expected, 520);
  assert.equal(flag.variancePct, 23.1);

  // 980m entered vs 1000m expected is 2.0% drift => inside tolerance
  const ok = checkMetersVariance({ enteredMeters: 980, expectedMeters: 1000, tolerancePct: 8 });
  assert.equal(ok.isOutsideTolerance, false);
  assert.equal(ok.variancePct, 2.0);
});

test('Reverse vs Surface planning: Reverse splits by total laminate GSM; Surface splits by print film + ink', () => {
  const layers = [
    { filmType: 'PET', micron: 12, widthMm: 980, density: 1.40 }, // GSM = 16.8
    { filmType: 'LDPE', micron: 40, widthMm: 980, density: 0.93 }  // GSM = 37.2
  ];

  // Reverse printing: 1000 kg order quantity is finished laminate
  const reverseCalc = calculateJobRawMaterials({
    orderQtyKg: 1000,
    printWidthMm: 980,
    printType: 'Reverse Printing',
    inkGsm: 1.5,
    adhesiveGsm: 2.0,
    layers
  });
  // Total laminate GSM = 16.8 + 37.2 + 1.5 + 2.0 = 57.5
  assert.equal(reverseCalc.totalLaminateGsm, 57.5);
  // Total Area = 1000 * 1000 / 57.5 = 17391.3 m²
  assert.equal(reverseCalc.totalAreaSqm, Math.round((1000 * 1000) / 57.5));
  assert.equal(reverseCalc.isSurfacePrinting, false);

  // Surface printing: 1000 kg order quantity is finished printed weight (only print layer + ink)
  const surfaceCalc = calculateJobRawMaterials({
    orderQtyKg: 1000,
    printWidthMm: 980,
    printType: 'Surface Printing',
    inkGsm: 1.5,
    adhesiveGsm: 2.0,
    layers
  });
  // Surface GSM = 16.8 + 1.5 = 18.3
  assert.equal(surfaceCalc.effectiveGsm, 18.3);
  // Total Area = 1000 * 1000 / 18.3 = 54645 m²
  assert.equal(surfaceCalc.totalAreaSqm, Math.round((1000 * 1000) / 18.3));
  assert.equal(surfaceCalc.isSurfacePrinting, true);
});

test('calculatePrintingScheduleMetrics derives target meters from print film kg, not order kg', () => {
  // With plain printFilmQtyKg passed:
  const metrics = calculatePrintingScheduleMetrics({
    orderQtyKg: 1000,
    printFilmQtyKg: 292.17, // ~16.8/57.5 * 1000
    widthMm: 980,
    micron: 12,
    filmType: 'PET'
  });
  // Plain film meters = 292.17 * 1e6 / (980 * 12 * 1.4) = ~17746 m
  assert.ok(metrics.totalLengthMeters > 17000 && metrics.totalLengthMeters < 18500);

  // Without printFilmQtyKg passed: totalLengthMeters must be null (never divide orderQtyKg by single layer GSM)
  const nullMetrics = calculatePrintingScheduleMetrics({
    orderQtyKg: 1000,
    printFilmQtyKg: null,
    widthMm: 980,
    micron: 12,
    filmType: 'PET'
  });
  assert.equal(nullMetrics.totalLengthMeters, null);
});

test('validateSfgFgEntry blocks save when mandatory meters are blank', () => {
  // Printing with blank actualMeters
  const invalidPrint = validateSfgFgEntry({
    orderId: 'ORD-101',
    stageType: 'Printed SFG',
    process: 'printing',
    machineName: 'Rotogravure 1',
    operatorName: 'Operator A',
    shift: 'Day',
    storageBay: 'Bay 1',
    widthMm: 980,
    micron: 12,
    actualMeters: '', // BLANK!
    inkGsm: 1.5,
    inkKg: 5,
    plainSettingKg: 2,
    printingWastageKg: 3,
    outputRolls: [{ barcodeId: 'SFG-01', grossWeightKg: 100, netWeightKg: 95, lengthMeters: 0 }]
  });
  assert.equal(invalidPrint.ok, false);
  assert.ok(invalidPrint.errors.some(e => e.includes('Actual meters printed')));

  // Printing with waste kg > 0 but blank waste meters
  const missingWasteMeters = validateSfgFgEntry({
    orderId: 'ORD-101',
    stageType: 'Printed SFG',
    process: 'printing',
    machineName: 'Rotogravure 1',
    operatorName: 'Operator A',
    shift: 'Day',
    storageBay: 'Bay 1',
    widthMm: 980,
    micron: 12,
    actualMeters: 1000,
    inkGsm: 1.5,
    inkKg: 5,
    plainSettingKg: 10,
    printingWastageKg: 5,
    printingWasteMeters: '', // BLANK!
    outputRolls: [{ barcodeId: 'SFG-01', grossWeightKg: 100, netWeightKg: 95, lengthMeters: 1000 }]
  });
  assert.equal(missingWasteMeters.ok, false);
  assert.ok(missingWasteMeters.errors.some(e => e.includes('Printing waste meters')));

  // Opening balance with missing roll length
  const missingOpeningMeters = validateSfgFgEntry({
    orderId: 'ORD-101',
    stageType: 'Printed SFG',
    isOpeningBalance: true,
    productionDate: '2026-11-30',
    machineName: 'Rotogravure 1',
    operatorName: 'Operator A',
    shift: 'Day',
    storageBay: 'Bay 1',
    widthMm: 980,
    micron: 12,
    outputRolls: [{ barcodeId: 'SFG-OB-01', grossWeightKg: 100, netWeightKg: 95, lengthMeters: 0 }]
  });
  assert.equal(missingOpeningMeters.ok, false);
  assert.ok(missingOpeningMeters.errors.some(e => e.includes('length in meters is required')));
});

test('rollMetreWarnings only checks raw film and ignores printed/laminated rolls', () => {
  // Printed roll with normal ink gain (7.00 kg vs 400 m stored, formula would expect 521m)
  const printedRoll = [{
    barcodeId: 'SFG-BC-01',
    rollType: 'SFG',
    netWeightKg: 7.00,
    lengthMeters: 400
  }];
  const warningsPrinted = rollMetreWarnings(printedRoll, { widthMm: 800, micron: 12, density: 1.40, stage: 'printing' });
  // Must NOT trigger warning for printed roll!
  assert.equal(warningsPrinted.length, 0);

  // Raw film roll with significant drift (>10%)
  const rawRoll = [{
    barcodeId: 'RM-PET-01',
    rollType: 'RAW_MATERIAL',
    netWeightKg: 7.00,
    lengthMeters: 400 // Expected is 521 m (30% drift)
  }];
  const warningsRaw = rollMetreWarnings(rawRoll, { widthMm: 800, micron: 12, density: 1.40, isRawFilm: true });
  assert.equal(warningsRaw.length, 1);
  assert.equal(warningsRaw[0].barcodeId, 'RM-PET-01');
});

test('calculateRollMeters is never called on printed or laminated output kilograms under src/', () => {
  // Grep assertion across all src/ files
  const srcDir = path.resolve(process.cwd(), 'src');
  function scanFiles(dir) {
    let files = [];
    fs.readdirSync(dir).forEach(file => {
      const full = path.join(dir, file);
      if (fs.statSync(full).isDirectory()) {
        files = files.concat(scanFiles(full));
      } else if (file.endsWith('.js') || file.endsWith('.jsx')) {
        files.push(full);
      }
    });
    return files;
  }

  const allFiles = scanFiles(srcDir);
  allFiles.forEach(f => {
    // Exclude inkStationCalculations.js itself where it is defined
    if (f.endsWith('inkStationCalculations.js')) return;
    const content = fs.readFileSync(f, 'utf8');
    assert.equal(
      content.includes('calculateRollMeters'),
      false,
      `calculateRollMeters should not be called in ${f}`
    );
  });
});
