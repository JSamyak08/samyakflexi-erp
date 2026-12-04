import { derivedBalanceMeters } from './printRunMeters.js';
import { checkMetersVariance, filmOnlyMeters, DEFAULT_METERS_VARIANCE_TOLERANCE_PCT } from './filmMeters.js';
import { consumptionOutputPouchCount } from './consumeRollEntries.js';

function finiteNonNegative(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function addOptionalMeasure(existingVal, addedVal) {
  const added = finiteNonNegative(addedVal);
  if (added === null) return existingVal ?? null;
  const existing = finiteNonNegative(existingVal) ?? 0;
  return Math.round((existing + added) * 100) / 100;
}

const STAGE_METER_KEY = {
  'Lamination (Pass 1)': { meters: 'laminationMetersL1', waste: 'laminationWasteMetersL1', varianceStage: 'lamination-1' },
  'Lamination (Pass 2)': { meters: 'laminationMetersL2', waste: 'laminationWasteMetersL2', varianceStage: 'lamination-2' },
  'Printing (Pass 2)': { meters: 'actualMetersPrinted', waste: 'printingWasteMeters', varianceStage: 'printing' },
  'Slitting & Rewinding': { meters: 'slittingMeters', waste: 'slittingWasteMeters', varianceStage: 'slitting' },
  'Pouching / Bag Making': { meters: 'pouchingMeters', waste: 'pouchingWasteMeters', varianceStage: 'pouching' }
};

/**
 * Calculates balance roll meters for a lamination substrate leftover roll:
 * 1. Proportional to remaining weight from parent's stored lengthMeters
 * 2. Plain film formula fallback if parent had no stored lengthMeters
 */
export function substrateBalanceLengthMeters(balance = {}, parent = null) {
  const balKg = Number(balance?.balanceKg) || 0;
  if (!(balKg > 0)) return null;
  const initialKg = Number(balance?.initialKg)
    || Number(parent?.netWeightKg ?? parent?.availableWeightKg)
    || 0;
  const beforeMeters = Number(parent?.lengthMeters ?? parent?.totalMeters ?? parent?.meters) || 0;

  const derived = derivedBalanceMeters({
    ...(parent || {}),
    filmType: balance?.filmType || parent?.filmType || '',
    micron: balance?.micron ?? parent?.micron ?? null,
    widthMm: balance?.widthMm ?? parent?.widthMm ?? null,
    density: parent?.density ?? null,
    initialWeightKg: initialKg > 0 ? initialKg : null,
    balanceKg: balKg,
    lengthMetersBefore: beforeMeters > 0 ? beforeMeters : null
  });
  if (derived !== null && derived > 0) return derived;

  return filmOnlyMeters({
    kg: balKg,
    widthMm: balance?.widthMm ?? parent?.widthMm,
    micron: balance?.micron ?? parent?.micron,
    density: parent?.density,
    filmType: balance?.filmType || parent?.filmType
  });
}

/**
 * Builds stage field updates (meters, waste meters, pouch count, and non-blocking variance flags)
 * for syncing an SFG Store consume log entry into its job's production_record.
 */
export function buildConsumeStageUpdates({
  matchedRec = null,
  updatedSfgItem = null,
  logEntry = {},
  outNetKg = 0,
  tolerancePct = DEFAULT_METERS_VARIANCE_TOLERANCE_PCT
} = {}) {
  const round2 = (v) => parseFloat((Number(v) || 0).toFixed(2));
  const scrap = logEntry?.scrapBreakdown || {};
  const stage = logEntry?.targetProcess || '';
  const updates = {};

  if (stage === 'Lamination (Pass 1)') {
    updates.qtyLaminationL1 = round2((Number(matchedRec?.qtyLaminationL1) || 0) + outNetKg);
    updates.adhesiveConsumedL1Kg = round2((Number(matchedRec?.adhesiveConsumedL1Kg) || 0) + (Number(scrap.adhesiveConsumedL1Kg) || 0));
    updates.laminationPlainSubstrateWastageKg = round2((Number(matchedRec?.laminationPlainSubstrateWastageKg) || 0) + (Number(scrap.laminationPlainSubstrateWastageKg) || 0));
    updates.laminateWastageKg = round2((Number(matchedRec?.laminateWastageKg) || 0) + (Number(scrap.laminateWastageKg) || 0));
  } else if (stage === 'Lamination (Pass 2)') {
    updates.qtySecondPassL2 = round2((Number(matchedRec?.qtySecondPassL2) || 0) + outNetKg);
    updates.adhesiveConsumedL2Kg = round2((Number(matchedRec?.adhesiveConsumedL2Kg) || 0) + (Number(scrap.adhesiveConsumedL2Kg) || 0));
    updates.laminationPlainSubstrateWastageL2Kg = round2((Number(matchedRec?.laminationPlainSubstrateWastageL2Kg) || 0) + (Number(scrap.laminationPlainSubstrateWastageL2Kg) || 0));
    updates.laminateWastageKg = round2((Number(matchedRec?.laminateWastageKg) || 0) + (Number(scrap.laminateWastageKg) || 0));
  } else if (stage === 'Printing (Pass 2)') {
    updates.printingPlainSettingWastageKg = round2((Number(matchedRec?.printingPlainSettingWastageKg) || 0) + (Number(scrap.printingPlainSettingWastageKg) || 0));
    updates.printingWastageKg = round2((Number(matchedRec?.printingWastageKg) || 0) + (Number(scrap.printingWastageKg) || 0));
    if (outNetKg > 0) {
      updates.qtyFirstPassL1 = round2((Number(matchedRec?.qtyFirstPassL1) || 0) + outNetKg);
    }
  } else if (stage === 'Slitting & Rewinding') {
    updates.qtySlitting = round2((Number(matchedRec?.qtySlitting) || 0) + outNetKg);
    updates.trimWastageKg = round2((Number(matchedRec?.trimWastageKg) || 0) + (Number(scrap.slittingTrimScrapKg) || 0));
    updates.slittingSettingWastageKg = round2((Number(matchedRec?.slittingSettingWastageKg) || 0) + (Number(scrap.slittingSettingWastageKg) || 0));
    updates.slittingScrapKg = round2((Number(matchedRec?.slittingScrapKg) || 0) + (Number(scrap.slittingScrapKg) || 0));
  } else if (stage === 'Pouching / Bag Making') {
    const addedPouches = consumptionOutputPouchCount(logEntry);
    const totalPouches = Math.round((Number(matchedRec?.qtyPouchingPcs ?? matchedRec?.pouchCount) || 0) + addedPouches);
    updates.qtyPouching = round2((Number(matchedRec?.qtyPouching) || 0) + outNetKg);
    updates.zipperConsumedKg = round2((Number(matchedRec?.zipperConsumedKg) || 0) + (Number(scrap.zipperConsumedKg) || 0));
    updates.pouchingScrapKg = round2((Number(matchedRec?.pouchingScrapKg) || 0) + (Number(scrap.pouchingScrapKg) || 0));
    updates.qtyPouchingPcs = totalPouches;
    updates.pouchCount = totalPouches;
  }

  const keys = STAGE_METER_KEY[stage];
  if (keys) {
    const nextMeters = addOptionalMeasure(matchedRec?.[keys.meters], logEntry?.stageMeters);
    if (nextMeters !== null) updates[keys.meters] = nextMeters;

    const nextWaste = addOptionalMeasure(matchedRec?.[keys.waste], logEntry?.wasteMeters);
    if (nextWaste !== null) updates[keys.waste] = nextWaste;

    const enteredMeters = finiteNonNegative(logEntry?.stageMeters);
    const parentMeters = Number(updatedSfgItem?.totalMeters ?? updatedSfgItem?.lengthMeters) || 0;
    const parentNet = Number(updatedSfgItem?.totalNetKg ?? updatedSfgItem?.netWeightKg) || 0;
    const consumedKg = Number(logEntry?.consumedKg) || 0;
    if (enteredMeters > 0 && parentMeters > 0) {
      const expected = (parentNet > 0 && consumedKg > 0)
        ? Math.round((parentMeters * consumedKg) / parentNet)
        : parentMeters;
      const variance = checkMetersVariance({
        enteredMeters,
        expectedMeters: expected,
        tolerancePct
      });
      const existingVariances = Array.isArray(matchedRec?.meters_variance)
        ? matchedRec.meters_variance
        : (matchedRec?.meters_variance && typeof matchedRec.meters_variance === 'object' ? [matchedRec.meters_variance] : []);
      if (variance?.isOutsideTolerance) {
        updates.meters_variance = [
          ...existingVariances.filter((v) => v?.logId !== logEntry?.id),
          {
            stage: keys.varianceStage,
            logId: logEntry?.id || '',
            batchCode: updatedSfgItem?.sfgBatchCode || '',
            entered: variance.entered,
            expected: variance.expected,
            variancePct: variance.variancePct,
            tolerancePct: variance.tolerancePct,
            flaggedAt: new Date().toISOString()
          }
        ];
      } else if (existingVariances.length > 0) {
        updates.meters_variance = existingVariances;
      }
    }
  }

  return updates;
}
