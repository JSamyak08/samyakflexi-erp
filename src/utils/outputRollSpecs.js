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

export function jobMasterOutputSpec(jobMaster) {
  const layer = printLayerSpec(jobMaster);
  return {
    filmType: usefulText(layer?.filmType || jobMaster?.filmType || jobMaster?.printFilmType),
    micron: usefulMeasure(layer?.micron ?? jobMaster?.micron ?? jobMaster?.printMicron),
    widthMm: usefulMeasure(layer?.printWidthMm ?? jobMaster?.widthMm ?? jobMaster?.printWidthMm)
  };
}

/**
 * Parent lot first. A blank or zero on the lot falls through to the job's
 * print layer. Unknown values stay empty so a later read can still fall back.
 */
export function specsFromParentOrJob(parent, jobMaster) {
  const job = jobMasterOutputSpec(jobMaster);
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

/**
 * Saved values win. Missing film, size, or time comes from the matching
 * sfg_goods row, then inventory_rolls, then the job (and the record's saved
 * print film fields). A saved status is kept. A blank status may use the
 * live stock status. That does not change finished-goods classification.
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
  const job = jobMasterOutputSpec(jobMaster);
  const printFilm = recordPrint && typeof recordPrint === 'object' ? recordPrint : {};
  const filmType = firstText([
    source.filmType,
    sfg?.filmType,
    inventory?.filmType,
    job.filmType,
    printFilm.filmType
  ]);
  const micron = firstMeasure([
    source.micron,
    sfg?.micron,
    inventory?.micron,
    job.micron,
    printFilm.micron
  ]);
  const widthMm = firstMeasure([
    source.widthMm,
    sfg?.widthMm,
    inventory?.widthMm,
    job.widthMm,
    printFilm.widthMm
  ]);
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
  const spec = specsFromParentOrJob(parentItem, jobMaster);
  const stamp = usefulText(createdAt) || new Date().toISOString();
  const net = Number(netWeightKg) || 0;
  const entry = {
    rollNo: (Number(existingCount) || 0) + (Number(index) || 0) + 1,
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
