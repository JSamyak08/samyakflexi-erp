import test from 'node:test';
import assert from 'node:assert/strict';
import {
  derivedBalanceMeters,
  enteredMetersRun,
  inputRollMeterErrors,
  legacyBalanceMeters,
  stampInputRollMeters
} from '../src/utils/printRunMeters.js';
import { withEnteredBalanceMeters } from '../src/utils/printRunCompletion.js';

test('weight proportion derives the balance and a saved balance stays a balance', () => {
  const stamped = stampInputRollMeters({
    barcodeId: 'RM-1',
    metersRun: '400',
    initialWeightKg: 100,
    consumedWeightKg: 60
  }, { lengthMeters: 1000 });
  assert.equal(stamped.lengthMetersBefore, 1000);
  // 40 kg balance out of 100 kg initial = 40% of 1,000 m = 400 m
  assert.equal(stamped.balanceLengthMeters, 400);
  assert.equal(derivedBalanceMeters(stamped), 400);
  assert.equal(legacyBalanceMeters(stamped), null);

  const old = { barcodeId: 'RM-9', balanceLengthMeters: '640', initialWeightKg: 80, consumedWeightKg: 20 };
  assert.equal(enteredMetersRun(old), null);
  assert.equal(derivedBalanceMeters(old), 640);
  assert.equal(legacyBalanceMeters(old), 640);
  const tagged = withEnteredBalanceMeters(
    [{ barcodeId: 'RM-9-BAL', parentBarcodeId: 'RM-9', netWeightKg: 15 }],
    [old]
  );
  assert.equal(tagged[0].lengthMeters, 640);

  const fromRun = withEnteredBalanceMeters(
    [{ barcodeId: 'RM-1-BAL', parentBarcodeId: 'RM-1', netWeightKg: 40 }],
    [stamped]
  );
  assert.equal(fromRun[0].lengthMeters, 400);
});

test('mother roll length scales proportionally to remaining weight (e.g. 191.4 kg -> 54 kg consumed -> 9,385 m)', () => {
  // Real shop floor case: 191.40 kg initial with 13,073 m. 54.00 kg consumed in run, leaving 137.40 kg balance.
  // 13,073 m * (137.40 / 191.40) = 9,385.12 m -> 9,385 m
  const roll = stampInputRollMeters({
    barcodeId: 'RM-BC-SIL/GRN/26-27/213-L1-R2',
    initialWeightKg: 191.40,
    consumedWeightKg: 54.00,
    metersRun: 6433
  }, { lengthMeters: 13073 });

  assert.equal(roll.lengthMetersBefore, 13073);
  assert.equal(roll.balanceLengthMeters, 9385);
  assert.equal(derivedBalanceMeters(roll), 9385);

  const balanceSticker = withEnteredBalanceMeters(
    [{ barcodeId: 'RM-BC-SIL/GRN/26-27/213-L1-R2-BAL', parentBarcodeId: 'RM-BC-SIL/GRN/26-27/213-L1-R2', netWeightKg: 137.40 }],
    [roll]
  );
  assert.equal(balanceSticker[0].lengthMeters, 9385);
});

test('film specifications derive balance meters when roll has no initial length recorded', () => {
  // 137.4 kg of 890mm 12µ PET (density 1.40) = round((137.4 * 1,000,000) / (890 * 12 * 1.40)) = 9,189 m
  const roll = {
    barcodeId: 'RM-SPEC-1',
    initialWeightKg: 200,
    consumedWeightKg: 62.6,
    filmType: 'PET',
    widthMm: 890,
    micron: 12,
    density: 1.40
  };
  assert.equal(derivedBalanceMeters(roll), 9189);
});

test('manual balance override is honored', () => {
  const roll = {
    barcodeId: 'RM-OVERRIDE',
    initialWeightKg: 100,
    consumedWeightKg: 50,
    lengthMetersBefore: 1000,
    balanceLengthMeters: 550,
    isManualBalance: true
  };
  assert.equal(derivedBalanceMeters(roll), 550);
});

test('meters run above the recorded roll length is rejected and an unknown length is not invented', () => {
  const over = inputRollMeterErrors([{
    barcodeId: 'RM-2',
    initialWeightKg: 50,
    consumedWeightKg: 10,
    lengthMetersBefore: 800,
    metersRun: 900
  }]);
  assert.equal(over.length, 1);
  assert.match(over[0], /more than the 800 m/);
  assert.equal(derivedBalanceMeters({
    lengthMetersBefore: 800,
    metersRun: 900,
    balanceLengthMeters: 50
  }), null);

  const unknown = inputRollMeterErrors([{
    barcodeId: 'RM-3',
    initialWeightKg: 50,
    consumedWeightKg: 10,
    metersRun: 320
  }]);
  assert.deepEqual(unknown, []);
  assert.equal(derivedBalanceMeters({ metersRun: 320 }), null);
});
