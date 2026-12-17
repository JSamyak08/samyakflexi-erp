import { finiteNumber } from './jobMasterGuardrails.js';

export const PROCESS_METER_COLUMNS = [
  ['lamination_meters_l1', 'laminationMetersL1'],
  ['lamination_meters_l2', 'laminationMetersL2'],
  ['slitting_meters', 'slittingMeters'],
  ['pouching_meters', 'pouchingMeters'],
  ['printing_waste_meters', 'printingWasteMeters'],
  ['lamination_waste_meters_l1', 'laminationWasteMetersL1'],
  ['lamination_waste_meters_l2', 'laminationWasteMetersL2'],
  ['slitting_waste_meters', 'slittingWasteMeters'],
  ['pouching_waste_meters', 'pouchingWasteMeters'],
  ['actual_adhesive_gsm_l2', 'actualAdhesiveGsmL2']
];

export const VARIANCE_RECORD_COLUMNS = ['meters_variance'];

export function normalizeMetersVariance(value) {
  if (Array.isArray(value)) return value.filter((item) => item && typeof item === 'object');
  if (value && typeof value === 'object' && Object.keys(value).length > 0) return [value];
  return null;
}

export function storedMeasure(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === '') continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return null;
}

export function readProcessLogsJson(raw) {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

export function mapMeterAndVarianceFields(row = {}, extra = {}) {
  const pouchCount = storedMeasure(row.qty_pouching_pcs, extra.qtyPouchingPcs, extra.pouchCount);
  const metersVariance = normalizeMetersVariance(
    row.meters_variance ?? extra.meters_variance ?? extra.metersVariance
  );
  return {
    qtyPouchingPcs: pouchCount,
    pouchCount,
    actualAdhesiveGsmL2: storedMeasure(row.actual_adhesive_gsm_l2, extra.actualAdhesiveGsmL2),
    laminationMetersL1: storedMeasure(row.lamination_meters_l1, extra.laminationMetersL1),
    laminationMetersL2: storedMeasure(row.lamination_meters_l2, extra.laminationMetersL2),
    slittingMeters: storedMeasure(row.slitting_meters, extra.slittingMeters),
    pouchingMeters: storedMeasure(row.pouching_meters, extra.pouchingMeters),
    printingWasteMeters: storedMeasure(row.printing_waste_meters, extra.printingWasteMeters),
    laminationWasteMetersL1: storedMeasure(row.lamination_waste_meters_l1, extra.laminationWasteMetersL1),
    laminationWasteMetersL2: storedMeasure(row.lamination_waste_meters_l2, extra.laminationWasteMetersL2),
    slittingWasteMeters: storedMeasure(row.slitting_waste_meters, extra.slittingWasteMeters),
    pouchingWasteMeters: storedMeasure(row.pouching_waste_meters, extra.pouchingWasteMeters),
    meters_variance: metersVariance || []
  };
}

export function applyProcessMeterAndVarianceColumns(record = {}, extra = {}, fullPayload = {}, measures = {}) {
  const nextExtra = {
    ...extra,
    qtyPouchingPcs: measures.qty_pouching_pcs ?? null,
    pouchCount: measures.qty_pouching_pcs ?? null
  };
  const nextPayload = { ...fullPayload };

  PROCESS_METER_COLUMNS.forEach(([column, field]) => {
    const raw = record?.[field];
    const val = finiteNumber(raw);
    const present = Object.prototype.hasOwnProperty.call(record || {}, field)
      && raw !== undefined && raw !== null
      && !(typeof raw === 'string' && raw.trim() === '');
    if (present) {
      nextExtra[field] = val;
      nextPayload[column] = val;
    }
  });

  const hasVarianceProp = Object.prototype.hasOwnProperty.call(record || {}, 'meters_variance')
    || Object.prototype.hasOwnProperty.call(record || {}, 'metersVariance');
  const variance = normalizeMetersVariance(record?.meters_variance ?? record?.metersVariance);
  if (hasVarianceProp) {
    nextExtra.meters_variance = variance || [];
    nextPayload.meters_variance = variance && variance.length > 0 ? variance : null;
  } else if (variance) {
    nextExtra.meters_variance = variance;
    nextPayload.meters_variance = variance;
  }

  return { extra: nextExtra, fullPayload: nextPayload };
}

export function stripMissingOptionalColumns(payload, errorMessage, optionalColumns) {
  const msg = String(errorMessage || '');
  const matched = (optionalColumns || []).filter((column) => msg.includes(column));
  const next = { ...payload };
  if (matched.length > 0) {
    matched.forEach((column) => { delete next[column]; });
    return { stripped: matched, payload: next };
  }
  const stripped = (optionalColumns || []).filter((column) => Object.prototype.hasOwnProperty.call(next, column));
  stripped.forEach((column) => { delete next[column]; });
  return { stripped, payload: next };
}
