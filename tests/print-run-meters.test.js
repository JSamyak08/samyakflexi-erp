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

test('meters run derives the balance and a saved balance stays a balance', () => {
  const stamped = stampInputRollMeters({
    barcodeId: 'RM-1',
    metersRun: '400',
    initialWeightKg: 100,
    consumedWeightKg: 60
  }, { lengthMeters: 1000 });
  assert.equal(stamped.lengthMetersBefore, 1000);
  assert.equal(stamped.balanceLengthMeters, 600);
  assert.equal(derivedBalanceMeters(stamped), 600);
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
  assert.equal(fromRun[0].lengthMeters, 600);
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
