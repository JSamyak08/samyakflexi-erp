import test from 'node:test';
import assert from 'node:assert/strict';
import {
  derivedBalanceMeters,
  inputRollMeterError,
  inputRollMeterErrors,
  metersBeforeRun,
  stampInputRollMeters
} from '../src/utils/printRunMeters.js';
import { labelRoll, withEnteredBalanceMeters } from '../src/utils/printRunCompletion.js';
import { generateSingleStickerHtml, getStickerCategoryInfo } from '../src/utils/thermalBarcodePrinter.js';
import { ledgerRollMeters, rollLedgerTransactions } from '../src/utils/rollLedger.js';

const company = { name: 'SAMYAK INTERNATIONAL LTD.', gstin: '23AABCM3526F1ZY' };

test('10,000 m starting length, 2,000 m run, 50 of 200 kg left gives 8,000 m (not weight-proportional 2,500)', () => {
  const roll = {
    barcodeId: 'RM-SUB-1',
    initialWeightKg: 200,
    consumedWeightKg: 150,
    lengthMetersBefore: 10000,
    metersRun: 2000
  };
  assert.equal(derivedBalanceMeters(roll), 8000);

  const stamped = stampInputRollMeters({
    barcodeId: 'RM-SUB-1',
    initialWeightKg: 200,
    consumedWeightKg: 150,
    metersRun: '2000'
  }, { barcodeId: 'RM-SUB-1', lengthMeters: 10000 });
  assert.equal(stamped.lengthMetersBefore, 10000);
  assert.equal(stamped.balanceLengthMeters, 8000);
  assert.equal(stamped.isManualBalance, undefined);
});

test('a typed balance (even with isManualBalance: true) is ignored and dropped', () => {
  const roll = {
    barcodeId: 'RM-MAN-1',
    initialWeightKg: 200,
    consumedWeightKg: 150,
    lengthMetersBefore: 10000,
    metersRun: 2000,
    balanceLengthMeters: 5555,
    isManualBalance: true
  };
  assert.equal(derivedBalanceMeters(roll), 8000);

  // Even without metersRun, a typed manual balance does not resolve
  assert.equal(derivedBalanceMeters({
    barcodeId: 'RM-MAN-2',
    initialWeightKg: 200,
    consumedWeightKg: 150,
    balanceLengthMeters: 5555,
    isManualBalance: true
  }), null);

  const stamped = stampInputRollMeters({ ...roll });
  assert.equal(stamped.balanceLengthMeters, 8000);
  assert.equal('isManualBalance' in stamped, false);
});

test('metersRun === lengthMetersBefore yields 0 balance and creates no -BAL roll', () => {
  const roll = {
    barcodeId: 'RM-ZERO-1',
    initialWeightKg: 200,
    consumedWeightKg: 200,
    lengthMetersBefore: 10000,
    metersRun: 10000
  };
  assert.equal(derivedBalanceMeters(roll), 0);
  assert.equal(inputRollMeterError(roll, 0), null);

  const stamped = stampInputRollMeters(roll);
  assert.equal(stamped.balanceLengthMeters, 0);

  // If a stale -BAL placeholder appeared alongside a 0 m balance, withEnteredBalanceMeters excludes it
  const tagged = withEnteredBalanceMeters(
    [{ barcodeId: 'RM-ZERO-1-BAL', parentBarcodeId: 'RM-ZERO-1', netWeightKg: 0.1 }],
    [stamped]
  );
  assert.deepEqual(tagged, []);
});

test('metersRun = 0 on a leftover roll (> 0.05 kg) is accepted and keeps full starting length', () => {
  const roll = {
    barcodeId: 'RM-UNUSED-1',
    initialWeightKg: 200,
    consumedWeightKg: 100,
    lengthMetersBefore: 10000,
    metersRun: 0
  };
  assert.equal(derivedBalanceMeters(roll), 10000);
  assert.equal(inputRollMeterError(roll, 0), null);
});

test('metersRun above starting length is rejected, and missing starting length on a leftover roll is rejected', () => {
  const overrun = {
    barcodeId: 'RM-OVR-1',
    initialWeightKg: 100,
    consumedWeightKg: 60,
    lengthMetersBefore: 1000,
    metersRun: 1001
  };
  assert.equal(derivedBalanceMeters(overrun), null);
  assert.match(inputRollMeterError(overrun, 0) || '', /more than the 1000 m starting length/i);

  const negativeRun = {
    barcodeId: 'RM-NEG-1',
    initialWeightKg: 100,
    consumedWeightKg: 60,
    lengthMetersBefore: 1000,
    metersRun: -10
  };
  assert.equal(derivedBalanceMeters(negativeRun), null);
  assert.match(inputRollMeterError(negativeRun, 0) || '', /cannot be negative/i);

  // Even when film specs or weights are present, missing starting length must block leftover rolls (no silent fallback)
  const missingStart = {
    barcodeId: 'RM-NO-LEN-1',
    filmType: 'PET',
    micron: 12,
    widthMm: 800,
    initialWeightKg: 200,
    consumedWeightKg: 100,
    metersRun: 300
  };
  assert.equal(derivedBalanceMeters(missingStart), null);
  assert.match(inputRollMeterError(missingStart, 0) || '', /starting length/i);

  // Missing metersRun on a leftover roll with valid starting length is also rejected
  const missingRun = {
    barcodeId: 'RM-NO-RUN-1',
    initialWeightKg: 200,
    consumedWeightKg: 100,
    lengthMetersBefore: 10000
  };
  assert.equal(inputRollMeterErrors([missingRun]).length, 1);
  assert.match(inputRollMeterErrors([missingRun])[0], /Enter the meters run/i);
});

test('-BAL input roll uses its own stored lengthMeters as lengthMetersBefore independently of job meters', () => {
  const parentBal = {
    barcodeId: 'RM-100-BAL',
    lengthMeters: 8000,
    availableWeightKg: 50
  };
  const stamped = stampInputRollMeters({
    barcodeId: 'RM-100-BAL',
    initialWeightKg: 50,
    consumedWeightKg: 30,
    metersRun: 1500
  }, parentBal);
  assert.equal(metersBeforeRun(stamped), 8000);
  assert.equal(derivedBalanceMeters(stamped), 6500);
  assert.equal(stamped.balanceLengthMeters, 6500);
});

test('sticker, balance roll, and roll ledger all show starting length minus Meters Run (8,000 m)', () => {
  const inputRoll = stampInputRollMeters({
    barcodeId: 'RM-10K',
    itemName: 'PET 12 Micron',
    filmType: 'PET',
    micron: 12,
    widthMm: 800,
    initialWeightKg: 200,
    consumedWeightKg: 150,
    lengthMetersBefore: 10000,
    metersRun: 2000
  });
  const [balanceRoll] = withEnteredBalanceMeters(
    [{
      barcodeId: 'RM-10K-BAL',
      parentBarcodeId: 'RM-10K',
      netWeightKg: 50,
      availableWeightKg: 50,
      itemName: 'PET 12 Micron',
      filmType: 'PET',
      micron: 12,
      widthMm: 800,
      rollType: 'RAW_MATERIAL',
      status: 'In Stock (RM)'
    }],
    [inputRoll]
  );

  assert.equal(balanceRoll.lengthMeters, 8000);

  const tag = labelRoll(balanceRoll, {
    jobName: 'Subtraction Sticker Test',
    orderId: 'ORD-SUB-1',
    inventoryRolls: [{ barcodeId: 'RM-10K', netWeightKg: 200, lengthMeters: 10000, filmType: 'PET', micron: 12, widthMm: 800 }],
    inventory: []
  });
  const info = getStickerCategoryInfo(tag);
  assert.equal(info.lengthLabel, '8000 m');
  const html = generateSingleStickerHtml(tag, company);
  assert.match(html, /8000 m/);

  assert.equal(ledgerRollMeters(balanceRoll, balanceRoll.barcodeId), 8000);
  const transactions = rollLedgerTransactions(
    [{
      id: 'bal-1',
      entryKind: 'balance_receipt',
      stage: 'Printing',
      barcode: 'RM-10K-BAL',
      parentBarcode: 'RM-10K',
      qtyKg: 50,
      balanceKg: 50,
      orderId: 'ORD-SUB-1',
      jobName: 'Subtraction Sticker Test',
      occurredAt: '2026-12-01T10:00:00Z'
    }],
    [balanceRoll]
  );
  const balEntry = transactions.find((e) => e.barcode === 'RM-10K-BAL');
  assert.ok(balEntry, 'balance_receipt ledger entry should be present');
  assert.match(balEntry.notes, /Length 8000 m/);
});
