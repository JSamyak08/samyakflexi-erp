/**
 * Specs, labels, and status badges for production output rolls.
 *
 * Consume and batch saves record filmType, micron, and widthMm only for
 * Printing rolls; on screen, printing width comes only from the output roll
 * itself before "Not recorded". Non-printing stages (Lamination, Slitting,
 * Pouching, FG) show job structure (layers) + total micron + recorded roll
 * width (falling back to the inventory_rolls stock width, else "Not recorded").
 * Live stock status prefers sfg_goods then inventory_rolls, else "<saved> (saved)".
 * Legacy "Roll #" prefixes on stored roll numbers are stripped before rendering.
 */

import { finiteNumber, printLayerSpec } from './jobMasterGuardrails.js';
import { isConsumedRollStatus } from './inventoryRollStatuses.js';

const ROLL_PREFIX = /^roll\s*#\s*/i;
const BLANK_TEXT = new Set(['', '-', 'not recorded', 'null', 'undefined']);

export function isPrintingOutputStage(stage = '') {
  return /^(printing|printed|print run|rotogravure)/i.test(text(stage));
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

function resolvePrintingWidthMm(value) {
  if (finiteNumber(value) !== null) {
    return usefulMeasure(value);
  }
  const raw = usefulText(value);
  if (!raw) return null;
  const match = raw.match(/^([+-]?\d+(?:\.\d+)?)\s*(?:mm|millimet(?:er|re)s?)?$/i);
  if (match) {
    const parsed = finiteNumber(match[1]);
    return parsed !== null && parsed > 0 ? parsed : null;
  }
  return raw;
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

export function jobStructureSpec(jobMaster, roll = null, inventory = null) {
  const widthMm = firstMeasure([
    roll?.widthMm,
    roll?.width_mm,
    inventory?.widthMm,
    inventory?.width_mm
  ]);
  const layers = Array.isArray(jobMaster?.layers) ? jobMaster.layers : [];
  if (layers.length === 0) {
    return { structure: null, totalMicron: null, widthMm };
  }
  const parts = [];
  let sumMicron = 0;
  for (const layer of layers) {
    const filmType = usefulText(layer?.filmType || layer?.film_type);
    const micron = usefulMeasure(layer?.micron);
    if (!filmType || micron === null) {
      return { structure: null, totalMicron: null, widthMm };
    }
    parts.push(`${filmType} ${micron}`);
    sumMicron += micron;
  }
  return {
    structure: parts.join(' / '),
    totalMicron: Number(sumMicron.toFixed(4)),
    widthMm
  };
}

export function stripSavedStatusSuffix(status = '') {
  return text(status).replace(/\s*\(saved\)$/i, '').trim();
}

export function outputRollStatusBadge(status = '', fallback = 'Not recorded') {
  const full = text(status);
  const base = stripSavedStatusSuffix(full);
  if (base === 'Dispatched') {
    return { variant: 'dispatched', label: `🚚 ${full}`, baseStatus: base };
  }
  if (base === 'Ready for Dispatch') {
    return { variant: 'ready', label: `📦 ${full}`, baseStatus: base };
  }
  if (isConsumedRollStatus(base)) {
    return { variant: 'consumed', label: full, baseStatus: base };
  }
  return { variant: 'default', label: full || fallback, baseStatus: base };
}

export function formatOutputRollSpecLabel(view) {
  if (!view || typeof view !== 'object') return 'Not recorded';
  if (view.specKind === 'structure') {
    const hasStructure = Boolean(view.structure) && view.totalMicron !== null && view.totalMicron !== undefined;
    const hasWidth = view.widthMm !== null && view.widthMm !== undefined;
    if (!hasStructure && !hasWidth) return 'Not recorded';
    const structurePart = hasStructure ? `${view.structure} — ${view.totalMicron}µ` : 'Not recorded';
    const widthPart = hasWidth ? `(${view.widthMm} mm)` : '(Not recorded)';
    return `${structurePart} ${widthPart}`;
  }
  const film = usefulText(view.filmType) || 'Not recorded';
  const micron = view.micron === null || view.micron === undefined ? 'Not recorded' : `${view.micron}µ`;
  const width = typeof view.widthMm === 'number'
    ? `${view.widthMm} mm`
    : (usefulText(view.widthMm) || 'Not recorded');
  return `${film} ${micron} (${width})`;
}

function stockForBarcode(barcode, { inventoryRolls = [], sfgGoods = [] } = {}) {
  const key = codeKey(barcode);
  const sfg = (sfgGoods || []).find((row) => codeKey(row?.sfgBatchCode || row?.sfg_batch_code) === key)
    || (sfgGoods || []).find((row) => sameBarcode(row, barcode))
    || null;
  const inventory = (inventoryRolls || []).find((row) => codeKey(row?.barcodeId || row?.barcode_id || row?.barcode) === key)
    || (inventoryRolls || []).find((row) => sameBarcode(row, barcode))
    || null;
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
  return /^SFG-PRN-/i.test(barcode);
}

/**
 * Printing rolls fall back through saved -> stock -> job -> record print film.
 * Non-printing rolls (Lamination, Slitting, Pouching, FG) never use print film
 * and compute display-time job structure + total micron + roll widthMm only.
 * Status always prefers live stock (sfg_goods -> inventory_rolls), else saved.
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
  const stage = usefulText(source.stage);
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
  const hasLiveRow = Boolean(sfg || inventory);
  const liveStatus = firstText([sfg?.status, inventory?.status]);
  let statusSource = 'none';
  let status = '';
  if (hasLiveRow) {
    statusSource = 'live';
    status = liveStatus || 'Unknown (live)';
  } else if (savedStatus) {
    statusSource = 'saved';
    status = /\(saved\)$/i.test(savedStatus) ? savedStatus : `${savedStatus} (saved)`;
  }

  if (!allowPrintSpecFallback) {
    const structSpec = jobStructureSpec(jobMaster, source, inventory);
    return {
      rollNoLabel: displayRollNumber(source, index),
      specKind: 'structure',
      filmType: null,
      micron: null,
      widthMm: structSpec.widthMm,
      structure: structSpec.structure,
      totalMicron: structSpec.totalMicron,
      inwardDatetime,
      status,
      savedStatus,
      statusSource
    };
  }

  const job = jobMasterOutputSpec(jobMaster, stage || 'Printing');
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
  const widthMm = resolvePrintingWidthMm(source.widthMm ?? source.width_mm);
  return {
    rollNoLabel: displayRollNumber(source, index),
    specKind: 'print',
    filmType,
    micron,
    widthMm,
    structure: null,
    totalMicron: null,
    inwardDatetime,
    status,
    savedStatus,
    statusSource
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
  const baseRollNo = maxNumericRollNo(existingRolls);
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
