/**
 * Specs and labels for production output rolls.
 *
 * Consume and batch saves write filmType, micron, and widthMm onto each new
 * roll. Older rows omit them. The production record table fills those gaps
 * from stock already loaded in the client, then from the job, before it
 * shows "Not recorded". A stored roll number is a number. Older saves stored
 * the words "Roll #3", which the table then prefixed again.
 */

import { finiteNumber, printLayerSpec } from './jobMasterGuardrails.js';

const ROLL_PREFIX = /^roll\s*#\s*/i;
const BLANK_TEXT = new Set(['', '-', 'not recorded', 'null', 'undefined']);

export function isPrintingOutputStage(stage = '') {
  return /(print|rotogravure)/i.test(text(stage));
}

function text(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function usefulText(value) {
  const next = text(value);
  if (BLANK_TEXT.has(next.toLowerCase())) return '';
  return next;
}

function usefulMeasure(value) {
  const number = finiteNumber(value);
  return number !== null && number > 0 ? number : null;
}

function firstText(values) {
  for (const value of values) {
    const next = usefulText(value);
    if (next) return next;
  }
  return '';
}

function firstMeasure(values) {
  for (const value of values) {
    const next = usefulMeasure(value);
    if (next !== null) return next;
  }
  return null;
}

function firstTime(values) {
  for (const value of values) {
    const next = usefulText(value);
    if (next) return next;
  }
  return '';
}

/** Drop a leading "Roll #" as many times as it was saved. "Roll #Roll #3" becomes "3". */
export function stripRollNumberLabel(value) {
  let next = text(value);
  let guard = 0;
  while (ROLL_PREFIX.test(next) && guard < 6) {
    next = next.replace(ROLL_PREFIX, '').trim();
    guard += 1;
  }
  return next;
}

/** Number shown after the table's own "Roll #" prefix. */
export function displayRollNumber(roll, index = 0) {
  const stripped = stripRollNumberLabel(roll?.rollNo ?? roll?.unitNo);
  if (stripped) return stripped;
  const fallback = Number(index) + 1;
  return Number.isFinite(fallback) && fallback > 0 ? String(fallback) : '1';
}

export function outputRollBarcode(roll) {
  return usefulText(
    roll?.barcodeId
    || roll?.barcode
    || roll?.rollId
    || roll?.sfgBatchCode
    || roll?.id
  );
}

function codeKey(value) {
  return usefulText(value).toLowerCase();
}

function sameBarcode(row, barcode) {
  const key = codeKey(barcode);
  if (!key || !row) return false;
  return [
    row.barcodeId,
    row.barcode_id,
    row.barcode,
    row.sfgBatchCode,
    row.sfg_batch_code,
    row.rollId,
    row.id
  ].some((value) => codeKey(value) === key);
}

export function maxNumericRollNo(rolls = []) {
  return (Array.isArray(rolls) ? rolls : []).reduce((max, roll) => {
    const stripped = stripRollNumberLabel(roll?.rollNo ?? roll?.unitNo);
    if (!/^\d+$/.test(stripped)) return max;
    const num = Number(stripped);
    return Number.isSafeInteger(num) && num > max ? num : max;
  }, 0);
}

export function jobMasterOutputSpec(jobMaster, stage = 'Printing') {
  if (!isPrintingOutputStage(stage)) {
    return { filmType: '', micron: null, widthMm: null };
  }
  const layer = printLayerSpec(jobMaster);
  return {
    filmType: usefulText(layer?.filmType || jobMaster?.filmType || jobMaster?.printFilmType),
    micron: usefulMeasure(layer?.micron ?? jobMaster?.micron ?? jobMaster?.printMicron),
    widthMm: usefulMeasure(layer?.printWidthMm ?? jobMaster?.widthMm ?? jobMaster?.printWidthMm)
  };
}

/**
 * Printing stage outputs inherit from the parent lot or job's print layer.
 * Non-printing stages (Lamination, Slitting, Pouching) must not copy print film specs.
 */
export function specsFromParentOrJob(parent, jobMaster, stage = '') {
  if (!isPrintingOutputStage(stage)) {
    return { filmType: '', micron: null, widthMm: null };
  }
  const job = jobMasterOutputSpec(jobMaster, stage);
  return {
    filmType: firstText([parent?.filmType, job.filmType]),
    micron: firstMeasure([parent?.micron, job.micron]),
    widthMm: firstMeasure([parent?.widthMm, job.widthMm])
  };
}

function stockForBarcode(barcode, { inventoryRolls = [], sfgGoods = [] } = {}) {
  const sfg = (sfgGoods || []).find((row) => sameBarcode(row, barcode)) || null;
  const inventory = (inventoryRolls || []).find((row) => sameBarcode(row, barcode)) || null;
  return { sfg, inventory };
}

export function isPrintingOutputRoll(roll, { sfg = null, inventory = null } = {}) {
  const stage = usefulText(roll?.stage);
  if (stage) return isPrintingOutputStage(stage);
  const rollType = codeKey(roll?.rollType);
  const category = codeKey(roll?.category);
  const barcode = outputRollBarcode(roll);
  if (rollType === 'fg' || category.startsWith('finished') || /^fg-/i.test(barcode)) {
    return false;
  }
  const stockStage = usefulText(sfg?.sfgType || sfg?.sfg_type || inventory?.sfgType || inventory?.sfg_type);
  if (stockStage) return isPrintingOutputStage(stockStage);
  return true;
}

/**
 * Saved values win. Missing film or size comes from stock or the job for
 * Printing rolls only; non-printing rolls never fall back to print film.
 * Missing inward times come from matching stock rows for all stages.
 */
export function resolveOutputRollView(roll, {
  inventoryRolls = [],
  sfgGoods = [],
  jobMaster = null,
  recordPrint = null,
  index = 0
} = {}) {
  const source = roll && typeof roll === 'object' ? roll : {};
  const { sfg, inventory } = stockForBarcode(outputRollBarcode(source), { inventoryRolls, sfgGoods });
  const allowPrintSpecFallback = isPrintingOutputRoll(source, { sfg, inventory });
  const job = allowPrintSpecFallback
    ? jobMasterOutputSpec(jobMaster, usefulText(source.stage) || 'Printing')
    : { filmType: '', micron: null, widthMm: null };
  const printFilm = allowPrintSpecFallback && recordPrint && typeof recordPrint === 'object' ? recordPrint : {};
  const filmType = allowPrintSpecFallback
    ? firstText([
      source.filmType,
      sfg?.filmType,
      inventory?.filmType,
      job.filmType,
      printFilm.filmType
    ])
    : firstText([source.filmType]);
  const micron = allowPrintSpecFallback
    ? firstMeasure([
      source.micron,
      sfg?.micron,
      inventory?.micron,
      job.micron,
      printFilm.micron
    ])
    : firstMeasure([source.micron]);
  const widthMm = allowPrintSpecFallback
    ? firstMeasure([
      source.widthMm,
      sfg?.widthMm,
      inventory?.widthMm,
      job.widthMm,
      printFilm.widthMm
    ])
    : firstMeasure([source.widthMm]);
  const inwardDatetime = firstTime([
    source.inwardDatetime,
    source.inward_datetime,
    source.createdAt,
    source.created_at,
    inventory?.inwardDatetime,
    inventory?.inward_datetime,
    sfg?.inwardDatetime,
    sfg?.createdAt,
    sfg?.created_at
  ]);
  const savedStatus = usefulText(source.status);
  const status = savedStatus || firstText([inventory?.status, sfg?.status]);
  return {
    rollNoLabel: displayRollNumber(source, index),
    filmType,
    micron,
    widthMm,
    inwardDatetime,
    status,
    savedStatus
  };
}

/**
 * One output row appended to a production record when SFG stock is consumed
 * (lamination, slitting, pouching). rollNo is the number only.
 */
export function buildConsumeProductionOutputRoll({
  barcode,
  roll = {},
  index = 0,
  existingRolls = null,
  existingCount = 0,
  stage = '',
  parentItem = null,
  jobMaster = null,
  operatorName = '',
  createdAt,
  isFg = false,
  lengthMeters = 0,
  pouchCount = 0,
  grossWeightKg,
  tareWeightKg,
  netWeightKg,
  parentSfgBatchCode = ''
} = {}) {
  const spec = specsFromParentOrJob(parentItem, jobMaster, stage);
  const stamp = usefulText(createdAt) || new Date().toISOString();
  const baseRollNo = Array.isArray(existingRolls)
    ? maxNumericRollNo(existingRolls)
    : (Number(existingCount) || 0);
  const net = Number(netWeightKg) || 0;
  const entry = {
    rollNo: baseRollNo + (Number(index) || 0) + 1,
    rollId: barcode,
    barcodeId: barcode,
    grossWeightKg,
    tareWeightKg,
    netWeightKg: net,
    availableKg: net,
    dispatchedKg: 0,
    lengthMeters: Number(lengthMeters) || 0,
    rollType: isFg ? 'FG' : (roll?.outputType || 'SFG'),
    status: isFg ? 'Ready for Dispatch' : 'In Stock (SFG)',
    stage: stage || '',
    pouchCount: Number(pouchCount) || 0,
    operator: operatorName || '',
    createdAt: stamp,
    inwardDatetime: stamp
  };
  if (spec.filmType) entry.filmType = spec.filmType;
  if (spec.micron !== null) entry.micron = spec.micron;
  if (spec.widthMm !== null) entry.widthMm = spec.widthMm;
  const parent = usefulText(parentSfgBatchCode);
  if (parent) entry.parentSfgBatchCode = parent;
  return entry;
}
