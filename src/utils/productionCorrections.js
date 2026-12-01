import { userHasRole } from '../assignedRoles.js';
import { finiteNumber } from './jobMasterGuardrails.js';

export const CORRECTION_FIELD_GROUPS = [
  {
    id: 'printing',
    title: 'Printing Stage',
    fields: [
      { key: 'qtyFirstPassL1', label: 'Printing Output', unit: 'kg', step: '0.01' },
      { key: 'actualMetersPrinted', label: 'Actual Meters Printed', unit: 'm', step: '1', positiveOnly: true },
      { key: 'printingWasteMeters', label: 'Printing Waste Meters', unit: 'm', step: '1' },
      { key: 'printingPlainSettingWastageKg', label: 'Plain Setting Wastage', unit: 'kg', step: '0.01' },
      { key: 'printingWastageKg', label: 'Printing Wastage', unit: 'kg', step: '0.01' },
      { key: 'printedWastageKg', label: 'Printed Wastage', unit: 'kg', step: '0.01' },
      { key: 'actualInkGsm', label: 'Actual Ink GSM', unit: 'g/m²', step: '0.05' }
    ]
  },
  {
    id: 'lamination_l1',
    title: 'Lamination Pass 1',
    fields: [
      { key: 'qtyLaminationL1', label: 'Lamination L1 Output', unit: 'kg', step: '0.01' },
      { key: 'laminationMetersL1', label: 'Lamination L1 Meters', unit: 'm', step: '1', positiveOnly: true },
      { key: 'laminationWasteMetersL1', label: 'Lamination L1 Waste Meters', unit: 'm', step: '1' },
      { key: 'laminationPlainSubstrateWastageKg', label: 'L1 Plain Substrate Wastage', unit: 'kg', step: '0.01' },
      { key: 'adhesiveConsumedL1Kg', label: 'L1 Adhesive Consumed', unit: 'kg', step: '0.01' },
      { key: 'actualAdhesiveGsm', label: 'L1 Adhesive GSM', unit: 'g/m²', step: '0.05' }
    ]
  },
  {
    id: 'lamination_l2',
    title: 'Lamination Pass 2 & Laminate Scrap',
    fields: [
      { key: 'qtySecondPassL2', label: 'Lamination L2 Output', unit: 'kg', step: '0.01' },
      { key: 'laminationMetersL2', label: 'Lamination L2 Meters', unit: 'm', step: '1', positiveOnly: true },
      { key: 'laminationWasteMetersL2', label: 'Lamination L2 Waste Meters', unit: 'm', step: '1' },
      { key: 'laminationPlainSubstrateWastageL2Kg', label: 'L2 Plain Substrate Wastage', unit: 'kg', step: '0.01' },
      { key: 'adhesiveConsumedL2Kg', label: 'L2 Adhesive Consumed', unit: 'kg', step: '0.01' },
      { key: 'actualAdhesiveGsmL2', label: 'L2 Adhesive GSM', unit: 'g/m²', step: '0.05' },
      { key: 'laminateWastageKg', label: 'Laminate Wastage', unit: 'kg', step: '0.01' }
    ]
  },
  {
    id: 'slitting_pouching',
    title: 'Slitting, Pouching & Dispatch',
    fields: [
      { key: 'qtySlitting', label: 'Slitting Output', unit: 'kg', step: '0.01' },
      { key: 'slittingMeters', label: 'Slitting Meters', unit: 'm', step: '1', positiveOnly: true },
      { key: 'slittingWasteMeters', label: 'Slitting Waste Meters', unit: 'm', step: '1' },
      { key: 'trimWastageKg', label: 'Trim Wastage', unit: 'kg', step: '0.01' },
      { key: 'paperCoreConsumedKg', label: 'Paper Core Consumed', unit: 'kg', step: '0.01' },
      { key: 'qtyPouching', label: 'Pouching Output', unit: 'kg', step: '0.01' },
      { key: 'qtyPouchingPcs', label: 'Pouching Count', unit: 'pcs', step: '1' },
      { key: 'pouchingMeters', label: 'Pouching Meters', unit: 'm', step: '1', positiveOnly: true },
      { key: 'pouchingWasteMeters', label: 'Pouching Waste Meters', unit: 'm', step: '1' },
      { key: 'pouchingScrapKg', label: 'Pouching Scrap', unit: 'kg', step: '0.01' },
      { key: 'zipperConsumedKg', label: 'Zipper Consumed (kg)', unit: 'kg', step: '0.01' },
      { key: 'zipperConsumedM', label: 'Zipper Consumed (m)', unit: 'm', step: '1' },
      { key: 'qtyDispatch', label: 'Dispatch Qty', unit: 'kg', step: '0.01' }
    ]
  }
];

export const ALL_CORRECTION_FIELDS = CORRECTION_FIELD_GROUPS.flatMap((group) => group.fields);

/**
 * A production entry is locked once persisted with a saved status or recorded
 * stage/consumption quantities. Floor appends still work, but rewrites require
 * Admin Cascade Correction.
 */
export function isEntryLocked(record) {
  if (!record || !record.id) return false;
  const status = String(record.status || '').trim();
  if (status === 'Filled by Plant Manager' || status === 'Approved by Admin') {
    return true;
  }
  if (Array.isArray(record.sfgConsumptions) && record.sfgConsumptions.length > 0) {
    return true;
  }
  return (
    Number(record.qtyFirstPassL1 || 0) > 0 ||
    Number(record.actualMetersPrinted || 0) > 0 ||
    Number(record.qtyLaminationL1 || 0) > 0 ||
    Number(record.qtySecondPassL2 || 0) > 0 ||
    Number(record.qtySlitting || 0) > 0 ||
    Number(record.qtyPouching || 0) > 0 ||
    Number(record.qtyDispatch || 0) > 0
  );
}

export function canAdminCorrectEntry(user) {
  return userHasRole(user, 'Admin');
}

function readOriginalField(record, key) {
  if (!record) return null;
  if (key === 'qtyFirstPassL1') {
    return finiteNumber(record.qtyFirstPassL1 ?? record.qtyPrinting);
  }
  if (key === 'qtyPouchingPcs') {
    return finiteNumber(record.qtyPouchingPcs ?? record.pouchCount);
  }
  return finiteNumber(record[key]);
}

export function buildInitialCorrectionDraft(record = {}) {
  const scalars = {};
  ALL_CORRECTION_FIELDS.forEach((field) => {
    const val = readOriginalField(record, field.key);
    scalars[field.key] = val === null ? '' : String(val);
  });
  scalars.notes = String(record.notes || '');

  const inputRolls = (Array.isArray(record.inputRollsList) ? record.inputRollsList : []).map((roll) => {
    const barcodeId = String(roll.barcodeId || roll.barcode || '').trim();
    const initialWeightKg = finiteNumber(roll.initialWeightKg ?? roll.initialKg ?? roll.netWeightKg) ?? 0;
    const consumedWeightKg = finiteNumber(roll.consumedWeightKg ?? roll.consumedKg) ?? 0;
    const lengthMetersBefore = finiteNumber(roll.lengthMetersBefore ?? roll.lengthMeters);
    const metersRun = finiteNumber(roll.metersRun);
    return {
      barcodeId,
      filmType: String(roll.filmType || ''),
      initialWeightKg,
      lengthMetersBefore,
      consumedWeightKg: String(consumedWeightKg),
      metersRun: metersRun === null ? '' : String(metersRun)
    };
  }).filter((r) => r.barcodeId);

  const rawOutputs = Array.isArray(record.outputRolls) && record.outputRolls.length > 0
    ? record.outputRolls
    : (Array.isArray(record.rollsBreakdown) ? record.rollsBreakdown : []);

  const outputRolls = rawOutputs.map((roll) => {
    const barcodeId = String(roll.barcodeId || roll.id || '').trim();
    const netWeightKg = finiteNumber(roll.netWeightKg ?? roll.weightKg);
    const lengthMeters = finiteNumber(roll.lengthMeters);
    return {
      barcodeId,
      stage: String(roll.stage || roll.sfgType || ''),
      netWeightKg: netWeightKg === null ? '' : String(netWeightKg),
      lengthMeters: lengthMeters === null ? '' : String(lengthMeters)
    };
  }).filter((r) => r.barcodeId);

  return { scalars, inputRolls, outputRolls };
}

export function validateCorrectionDraft(record, draft, reason = '', { requireReason = true } = {}) {
  const errors = [];
  const scalars = draft?.scalars || {};

  ALL_CORRECTION_FIELDS.forEach((field) => {
    const raw = scalars[field.key];
    const orig = readOriginalField(record, field.key);
    const trimmed = String(raw ?? '').trim();
    if (trimmed === '') {
      if (orig !== null) {
        errors.push(`${field.label} cannot be cleared once recorded.`);
      }
      return;
    }
    const parsed = finiteNumber(trimmed);
    if (parsed === null) {
      errors.push(`${field.label} must be a valid number.`);
      return;
    }
    if (field.positiveOnly && parsed <= 0 && (orig !== parsed)) {
      errors.push(`${field.label} must be greater than 0.`);
    } else if (!field.positiveOnly && parsed < 0) {
      errors.push(`${field.label} cannot be negative.`);
    }
  });

  const origInputs = Array.isArray(record?.inputRollsList) ? record.inputRollsList : [];
  (draft?.inputRolls || []).forEach((rollDraft) => {
    const orig = origInputs.find(
      (r) => String(r.barcodeId || r.barcode || '').trim().toLowerCase() === rollDraft.barcodeId.toLowerCase()
    );
    const cons = finiteNumber(rollDraft.consumedWeightKg);
    if (cons === null || cons < 0) {
      errors.push(`Consumed weight for roll ${rollDraft.barcodeId} must be 0 or greater.`);
    } else if (rollDraft.initialWeightKg > 0 && cons > rollDraft.initialWeightKg) {
      errors.push(`Consumed weight (${cons} kg) exceeds roll ${rollDraft.barcodeId} initial weight (${rollDraft.initialWeightKg} kg).`);
    }
    const rawRun = String(rollDraft.metersRun ?? '').trim();
    const origRun = finiteNumber(orig?.metersRun);
    if (rawRun !== '') {
      const mRun = finiteNumber(rawRun);
      if (mRun === null || mRun < 0) {
        errors.push(`Meters Run for roll ${rollDraft.barcodeId} must be 0 or greater.`);
      } else if (rollDraft.lengthMetersBefore > 0 && mRun > rollDraft.lengthMetersBefore) {
        errors.push(`Meters Run (${mRun} m) exceeds roll ${rollDraft.barcodeId} starting length (${rollDraft.lengthMetersBefore} m).`);
      }
    } else if (origRun !== null) {
      errors.push(`Meters Run for roll ${rollDraft.barcodeId} cannot be cleared once recorded.`);
    }
  });

  const rawOutputs = Array.isArray(record?.outputRolls) && record.outputRolls.length > 0
    ? record.outputRolls
    : (Array.isArray(record?.rollsBreakdown) ? record.rollsBreakdown : []);
  (draft?.outputRolls || []).forEach((rollDraft) => {
    const orig = rawOutputs.find(
      (r) => String(r.barcodeId || r.id || '').trim().toLowerCase() === rollDraft.barcodeId.toLowerCase()
    );
    const wt = finiteNumber(rollDraft.netWeightKg);
    if (wt === null || wt <= 0) {
      errors.push(`Net weight for output roll ${rollDraft.barcodeId} must be greater than 0.`);
    }
    const rawLen = String(rollDraft.lengthMeters ?? '').trim();
    const origLen = finiteNumber(orig?.lengthMeters);
    if (rawLen !== '') {
      const len = finiteNumber(rawLen);
      if (len === null || len <= 0) {
        errors.push(`Length (m) for output roll ${rollDraft.barcodeId} must be greater than 0.`);
      }
    } else if (origLen !== null && origLen > 0) {
      errors.push(`Length (m) for output roll ${rollDraft.barcodeId} cannot be cleared once recorded.`);
    }
  });

  if (requireReason && !String(reason || '').trim()) {
    errors.push('Please enter a correction reason for the audit log.');
  }

  return errors;
}

export function buildCorrectionPatch(record = {}, draft = {}) {
  const patch = {};
  let changeCount = 0;
  const scalars = draft?.scalars || {};

  ALL_CORRECTION_FIELDS.forEach((field) => {
    const raw = String(scalars[field.key] ?? '').trim();
    if (raw === '') return;
    const nextVal = finiteNumber(raw);
    if (nextVal === null) return;
    const origVal = readOriginalField(record, field.key);
    if (origVal !== nextVal) {
      patch[field.key] = nextVal;
      changeCount += 1;
    }
  });

  const nextNotes = String(scalars.notes ?? '');
  if (nextNotes !== String(record.notes || '')) {
    patch.notes = nextNotes;
    changeCount += 1;
  }

  const origInputs = Array.isArray(record?.inputRollsList) ? record.inputRollsList : [];
  const inputRollChanges = [];
  (draft?.inputRolls || []).forEach((rollDraft) => {
    const orig = origInputs.find(
      (r) => String(r.barcodeId || r.barcode || '').trim().toLowerCase() === rollDraft.barcodeId.toLowerCase()
    );
    if (!orig) return;
    const origCons = finiteNumber(orig.consumedWeightKg ?? orig.consumedKg) ?? 0;
    const nextCons = finiteNumber(rollDraft.consumedWeightKg);
    const origRun = finiteNumber(orig.metersRun);
    const nextRun = String(rollDraft.metersRun ?? '').trim() === '' ? origRun : finiteNumber(rollDraft.metersRun);

    const rollPatch = { barcodeId: rollDraft.barcodeId };
    let changed = false;
    if (nextCons !== null && nextCons !== origCons) {
      rollPatch.consumedWeightKg = nextCons;
      changeCount += 1;
      changed = true;
    }
    if (nextRun !== null && nextRun !== origRun) {
      rollPatch.metersRun = nextRun;
      changeCount += 1;
      changed = true;
    }
    if (changed) {
      inputRollChanges.push(rollPatch);
    }
  });
  if (inputRollChanges.length > 0) {
    patch.inputRollChanges = inputRollChanges;
  }

  const rawOutputs = Array.isArray(record?.outputRolls) && record.outputRolls.length > 0
    ? record.outputRolls
    : (Array.isArray(record?.rollsBreakdown) ? record.rollsBreakdown : []);
  const outputRollChanges = [];
  (draft?.outputRolls || []).forEach((rollDraft) => {
    const orig = rawOutputs.find(
      (r) => String(r.barcodeId || r.id || '').trim().toLowerCase() === rollDraft.barcodeId.toLowerCase()
    );
    if (!orig) return;
    const origWt = finiteNumber(orig.netWeightKg ?? orig.weightKg);
    const nextWt = finiteNumber(rollDraft.netWeightKg);
    const origLen = finiteNumber(orig.lengthMeters);
    const nextLen = String(rollDraft.lengthMeters ?? '').trim() === '' ? origLen : finiteNumber(rollDraft.lengthMeters);

    const rollPatch = { barcodeId: rollDraft.barcodeId };
    let changed = false;
    if (nextWt !== null && nextWt !== origWt) {
      rollPatch.netWeightKg = nextWt;
      changeCount += 1;
      changed = true;
    }
    if (nextLen !== null && nextLen !== origLen) {
      rollPatch.lengthMeters = nextLen;
      changeCount += 1;
      changed = true;
    }
    if (changed) {
      outputRollChanges.push(rollPatch);
    }
  });
  if (outputRollChanges.length > 0) {
    patch.outputRollChanges = outputRollChanges;
  }

  return { patch, changeCount };
}

export function formatCorrectionValue(val, unit = '') {
  if (val === null || val === undefined || val === '') return '—';
  return unit ? `${val} ${unit}` : String(val);
}
