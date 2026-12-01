import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCorrectionPatch,
  buildInitialCorrectionDraft,
  canAdminCorrectEntry,
  isEntryLocked,
  validateCorrectionDraft
} from '../src/utils/productionCorrections.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('isEntryLocked and canAdminCorrectEntry enforce PR-4 lock & Admin-only gates', () => {
  assert.equal(isEntryLocked(null), false);
  assert.equal(isEntryLocked({ id: 'PR-1', status: 'Draft' }), false);
  assert.equal(isEntryLocked({ id: 'PR-1', status: 'Filled by Plant Manager' }), true);
  assert.equal(isEntryLocked({ id: 'PR-1', status: 'Approved by Admin' }), true);
  assert.equal(isEntryLocked({ id: 'PR-1', qtyFirstPassL1: 95 }), true);
  assert.equal(isEntryLocked({ id: 'PR-1', sfgConsumptions: [{ id: 'LOG-1' }] }), true);

  assert.equal(canAdminCorrectEntry({ role: 'Admin' }), true);
  assert.equal(canAdminCorrectEntry({ role: 'Plant Manager', assigned_roles: ['Plant Manager', 'Admin'] }), true);
  assert.equal(canAdminCorrectEntry({ role: 'Plant Manager' }), false);
  assert.equal(canAdminCorrectEntry({ role: 'Production Manager' }), false);
  assert.equal(canAdminCorrectEntry({ role: 'Printing Operator' }), false);
});

test('buildCorrectionPatch emits only changed fields & validates bounds and reason', () => {
  const record = {
    id: 'PR-ORD-10',
    qtyFirstPassL1: 100,
    actualMetersPrinted: 5000,
    printingWasteMeters: 120,
    printingWastageKg: 8,
    notes: 'Original note',
    inputRollsList: [
      {
        barcodeId: 'RM-1',
        initialWeightKg: 200,
        consumedWeightKg: 60,
        lengthMetersBefore: 10000,
        metersRun: 3000
      }
    ],
    outputRolls: [
      { barcodeId: 'SFG-ORD-10-1', netWeightKg: 100, lengthMeters: 5000 }
    ]
  };

  const draft = buildInitialCorrectionDraft(record);
  assert.deepEqual(buildCorrectionPatch(record, draft), { patch: {}, changeCount: 0 });

  // Modify printing waste, input roll consumed kg & metersRun, and output roll weight
  draft.scalars.printingWastageKg = '5.5';
  draft.inputRolls[0].consumedWeightKg = '55';
  draft.inputRolls[0].metersRun = '2500';
  draft.outputRolls[0].netWeightKg = '102.5';

  const errorsNoReason = validateCorrectionDraft(record, draft, '');
  assert.ok(errorsNoReason.some((e) => /reason/i.test(e)));

  const okErrors = validateCorrectionDraft(record, draft, 'Scale recalibrated');
  assert.deepEqual(okErrors, []);

  const built = buildCorrectionPatch(record, draft);
  assert.equal(built.changeCount, 4);
  assert.deepEqual(built.patch, {
    printingWastageKg: 5.5,
    inputRollChanges: [{ barcodeId: 'RM-1', consumedWeightKg: 55, metersRun: 2500 }],
    outputRollChanges: [{ barcodeId: 'SFG-ORD-10-1', netWeightKg: 102.5 }]
  });

  // Bounds checks: negative waste, over-consumed roll, over-length metersRun
  draft.scalars.printingWastageKg = '-1';
  draft.inputRolls[0].consumedWeightKg = '250';
  draft.inputRolls[0].metersRun = '12000';
  const boundErrors = validateCorrectionDraft(record, draft, 'Bad edit');
  assert.ok(boundErrors.some((e) => /cannot be negative/i.test(e)));
  assert.ok(boundErrors.some((e) => /exceeds roll RM-1 initial weight/i.test(e)));
  assert.ok(boundErrors.some((e) => /exceeds roll RM-1 starting length/i.test(e)));
});

test('ProductionRecordManagement UI locks saved entries and exposes Admin-only Correct Entry modal', () => {
  const ui = fs.readFileSync(path.join(root, 'src/components/ProductionRecordManagement.jsx'), 'utf8');
  const modal = fs.readFileSync(path.join(root, 'src/components/ProductionRecordCorrectionModal.jsx'), 'utf8');

  assert.match(ui, /isEntryLocked\(selectedRecord\)/);
  assert.match(ui, /canAdminCorrectEntry\(currentUser\)/);
  assert.match(ui, /data-testid="pr-entry-locked-badge"/);
  assert.match(ui, /data-testid="pr-correct-entry-btn"/);
  assert.match(ui, /disabled=\{selectedRecordLocked\}/);
  assert.match(ui, /readOnly=\{selectedRecordLocked\}/);
  assert.match(ui, /data-testid="pr-correction-history"/);
  assert.match(ui, /ProductionRecordCorrectionModal/);

  assert.match(modal, /data-modal-root=""/);
  assert.match(modal, /data-testid="pr-correct-preview-btn"/);
  assert.match(modal, /data-testid="pr-correct-apply-btn"/);
  assert.match(modal, /previewProductionRecordCorrection/);
  assert.match(modal, /applyProductionRecordCorrection/);
});
