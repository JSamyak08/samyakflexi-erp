/**
 * Direct slitting maths shared by the future screen and the unit tests.
 * The database function posts the document. These checks mirror it:
 * 0.50 kg mass tolerance, child metres from weight, warn above 8%, block above 25%.
 */

import { getFilmTypeCode, isMetalloceneEligibleFilm } from '../factoryStore.js';

export const DIRECT_SLIT_TOLERANCE_KG = 0.5;
export const DIRECT_SLIT_METRES_WARN_PCT = 8;
export const DIRECT_SLIT_METRES_BLOCK_PCT = 25;

export function roundKg(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round((number + Number.EPSILON) * 100) / 100;
}

/** Plain film meters only. kg must be unprinted raw film. Do not pass printed or laminated output kg. */
export function filmMetresFromKg({ kg, widthMm, micron, density } = {}) {
  const weight = Number(kg);
  const width = Number(widthMm);
  const thick = Number(micron);
  const dens = Number(density);
  if (!(weight > 0) || !(width > 0) || !(thick > 0) || !(dens > 0)) return 0;
  return Math.round((weight * 1000000) / (width * thick * dens));
}

/** Plain film meters only (unrounded). kg must be unprinted raw film. */
export function exactFilmMetres({ kg, widthMm, micron, density } = {}) {
  const weight = Number(kg);
  const width = Number(widthMm);
  const thick = Number(micron);
  const dens = Number(density);
  if (!(weight > 0) || !(width > 0) || !(thick > 0) || !(dens > 0)) return 0;
  return (weight * 1000000) / (width * thick * dens);
}

/** Same CODE-width-micron pattern as formatFilmItemName, without loading the data client. */
export function directSlitItemName({ filmType, widthMm, micron, metallocenePct } = {}) {
  const code = getFilmTypeCode(filmType);
  const width = String(widthMm ?? '').replace(/[^0-9.]/g, '') || '0';
  const mic = String(micron ?? '').replace(/[^0-9.]/g, '') || '0';
  const pct = String(metallocenePct || '').trim();
  if (isMetalloceneEligibleFilm(filmType || code) && pct) {
    return `${code}-${width}-${mic}-${pct.endsWith('%') ? pct : `${pct}%`}`;
  }
  return `${code}-${width}-${mic}`;
}

function num(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/**
 * Running length of the kilograms fed to the slitter.
 * A stored roll length is scaled by consumed / available. Otherwise metres come from weight.
 */
export function parentRunMetres(parent, density) {
  const consumed = num(parent?.consumedKg);
  const available = num(parent?.availableKg ?? parent?.availableWeightKg);
  const stored = num(parent?.lengthMeters ?? parent?.length_meters);
  const micron = num(parent?.micron);
  const width = num(parent?.widthMm);
  if (stored > 0 && available > 0 && consumed > 0) {
    return stored * (consumed / available);
  }
  return exactFilmMetres({ kg: consumed, widthMm: width, micron, density });
}

function laneOf(output, index) {
  const lane = Number(output?.lane ?? output?.laneNo);
  return Number.isFinite(lane) && lane > 0 ? lane : index + 1;
}

/**
 * Preview a document. Parents carry width, micron, available kilograms, and density.
 * Balance kilograms are the unslit remainder and are not part of the variance.
 */
export function assessDirectSlitting(doc = {}) {
  const errors = [];
  const parents = Array.isArray(doc.parents) ? doc.parents : [];
  const outputs = Array.isArray(doc.outputs) ? doc.outputs : [];
  const trim = roundKg(doc.trimScrapKg ?? doc.trimKg ?? 0);
  const setting = roundKg(doc.settingScrapKg ?? doc.settingKg ?? 0);
  if (trim < 0 || setting < 0) errors.push('Scrap kilograms cannot be negative.');
  if (parents.length === 0) errors.push('Scan at least one parent roll.');
  if (outputs.length === 0) errors.push('Enter at least one output roll.');

  const density = num(doc.density) || num(parents[0]?.density) || 0;
  const micron = num(doc.micron) || num(parents[0]?.micron) || 0;
  const parentWidth = num(doc.widthMm) || num(parents[0]?.widthMm) || 0;
  let consumed = 0;
  let balance = 0;
  parents.forEach((parent, index) => {
    const taken = roundKg(parent?.consumedKg);
    const available = num(parent?.availableKg ?? parent?.availableWeightKg);
    if (!(taken > 0)) errors.push(`Parent ${index + 1} needs kilograms consumed.`);
    if (available > 0 && taken > available + 0.001) {
      errors.push(`Parent ${index + 1} consumes more than the roll has in stock.`);
    }
    consumed = roundKg(consumed + taken);
    if (available > 0) balance = roundKg(balance + Math.max(0, available - taken));
  });

  let outputKg = 0;
  const lanes = new Map();
  const named = outputs.map((output, index) => {
    const net = roundKg(output?.netKg);
    const width = num(output?.widthMm);
    if (!(net > 0)) errors.push(`Output ${index + 1} needs a net weight.`);
    if (!(width > 0)) errors.push(`Output ${index + 1} needs a width.`);
    if (parentWidth > 0 && width > parentWidth + 0.01) {
      errors.push(`Output ${index + 1} is wider than the parent roll.`);
    }
    outputKg = roundKg(outputKg + net);
    const lane = laneOf(output, index);
    const metres = exactFilmMetres({ kg: net, widthMm: width, micron, density });
    lanes.set(lane, (lanes.get(lane) || 0) + metres);
    return {
      lane,
      netKg: net,
      widthMm: width,
      lengthMeters: filmMetresFromKg({ kg: net, widthMm: width, micron, density }),
      suggestedName: directSlitItemName({
        filmType: doc.filmType || parents[0]?.filmType,
        widthMm: width,
        micron,
        metallocenePct: doc.metallocenePct || parents[0]?.metallocenePct
      })
    };
  });

  const varianceKg = roundKg(consumed - outputKg - trim - setting);
  const massOut = Math.abs(varianceKg) > DIRECT_SLIT_TOLERANCE_KG;

  let parentArea = 0;
  let parentRun = 0;
  parents.forEach((parent) => {
    const run = parentRunMetres({
      ...parent,
      micron: parent?.micron ?? micron,
      widthMm: parent?.widthMm || parentWidth
    }, density);
    parentRun += run;
    parentArea += num(parent?.widthMm || parentWidth) * run;
  });
  let outputArea = 0;
  named.forEach((output) => {
    outputArea += exactFilmMetres({
      kg: output.netKg,
      widthMm: output.widthMm,
      micron,
      density
    }) * num(output.widthMm);
  });
  const scrapArea = micron > 0 && density > 0
    ? ((trim + setting) * 1000000) / (micron * density)
    : 0;
  const areaPct = parentArea > 0
    ? (Math.abs(outputArea + scrapArea - parentArea) / parentArea) * 100
    : 0;
  let lanePct = 0;
  if (parentRun > 0) {
    lanes.forEach((metres) => {
      const pct = (Math.abs(metres - parentRun) / parentRun) * 100;
      if (pct > lanePct) lanePct = pct;
    });
  }
  const metresPct = Math.max(areaPct, lanePct);
  let metresStatus = 'ok';
  if (metresPct > DIRECT_SLIT_METRES_BLOCK_PCT) metresStatus = 'block';
  else if (metresPct > DIRECT_SLIT_METRES_WARN_PCT) metresStatus = 'warn';

  return {
    ok: errors.length === 0,
    errors,
    consumedKg: consumed,
    outputKg,
    balanceKg: balance,
    trimScrapKg: trim,
    settingScrapKg: setting,
    varianceKg,
    metresPct: Math.round(metresPct * 100) / 100,
    metresStatus,
    overrideRequired: massOut || metresStatus === 'block',
    outputs: named
  };
}

/** A rupee rate the slit can record. Zero and blanks fall through. */
export function positiveDirectSlitRate(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return number;
}

function rollMetadata(roll) {
  const meta = roll?.metadata;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  return meta;
}

/**
 * Preview of one mother roll's rupees per kg.
 * The database uses the same order and does not trust a rate sent by the client.
 */
export function resolveDirectSlitRollRate(roll, { inventory = [], grns = [] } = {}) {
  const meta = rollMetadata(roll);
  const fromMeta = positiveDirectSlitRate(meta?.purchaseRatePerKg) ?? positiveDirectSlitRate(meta?.unitPrice);
  if (fromMeta !== null) return fromMeta;
  const flattened = positiveDirectSlitRate(roll?.purchaseRatePerKg) ?? positiveDirectSlitRate(roll?.unitPrice);
  if (flattened !== null) return flattened;

  const lineId = String(roll?.grnLineItemId || roll?.grn_line_item_id || meta?.grnLineItemId || '').trim();
  if (lineId) {
    for (const grn of grns || []) {
      const lines = Array.isArray(grn?.lineItems) ? grn.lineItems : [];
      for (const line of lines) {
        if (String(line?.id || '') !== lineId) continue;
        const grnRate = positiveDirectSlitRate(line?.purchaseRate ?? line?.purchase_rate ?? line?.purchaseRatePerKg);
        if (grnRate !== null) return grnRate;
      }
    }
  }

  const itemId = String(roll?.itemId || roll?.item_id || '').trim();
  const item = (inventory || []).find((row) => String(row?.id || '') === itemId);
  return positiveDirectSlitRate(item?.unitPrice ?? item?.unit_price ?? item?.purchaseRatePerKg) ?? 0;
}

/** round(sum(kg × rate) / sum(kg), 2). A missing rate counts as 0 and still counts in the kilograms. */
export function blendDirectSlitRate(parents = []) {
  let kilograms = 0;
  let amount = 0;
  for (const parent of parents || []) {
    const taken = Number(parent?.consumedKg);
    const kg = Number.isFinite(taken) && taken > 0 ? taken : 0;
    const priced = positiveDirectSlitRate(parent?.purchaseRatePerKg) ?? 0;
    kilograms += kg;
    amount += kg * priced;
  }
  if (!(kilograms > 0)) return 0;
  return Math.round((amount / kilograms) * 100) / 100;
}

export function formatDirectSlitRate(rate) {
  const number = Number(rate);
  if (!Number.isFinite(number) || number <= 0) return '₹—';
  const text = number.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `₹${text} / kg`;
}

export function directSlitRatesDiffer(parents = []) {
  if (!Array.isArray(parents) || parents.length < 2) return false;
  const seen = new Set(parents.map((parent) => (positiveDirectSlitRate(parent?.purchaseRatePerKg) ?? 0).toFixed(2)));
  return seen.size > 1;
}

/**
 * Sticker object for a slit child. Metadata rates are copied onto the fields
 * the thermal printer already reads.
 */
export function directSlitStickerFromRow(row, recordedRate) {
  const meta = rollMetadata(row) || {};
  const metaRate = positiveDirectSlitRate(meta.purchaseRatePerKg) ?? positiveDirectSlitRate(meta.unitPrice);
  const recorded = positiveDirectSlitRate(recordedRate);
  const rate = metaRate ?? recorded ?? positiveDirectSlitRate(row?.purchase_rate) ?? 0;
  const unitPrice = positiveDirectSlitRate(meta.unitPrice) ?? rate;
  const barcode = row?.barcode_id || row?.barcodeId || '';
  const directSlitting = meta.directSlitting === true || row?.directSlitting === true;
  return {
    id: barcode,
    barcodeId: barcode,
    itemId: row?.item_id || row?.itemId || '',
    itemName: row?.item_name || row?.itemName || '',
    filmType: row?.film_type || row?.filmType || '',
    micron: row?.micron,
    widthMm: row?.width_mm ?? row?.widthMm,
    netWeightKg: row?.net_weight_kg ?? row?.netWeightKg,
    availableWeightKg: row?.available_weight_kg ?? row?.availableWeightKg,
    grossWeightKg: row?.gross_weight_kg ?? row?.grossWeightKg,
    lengthMeters: row?.length_meters ?? row?.lengthMeters,
    vendorName: row?.vendor_name || row?.vendorName || '',
    batchNo: row?.batch_no || row?.batchNo || '',
    rollType: row?.roll_type || row?.rollType || '',
    category: row?.category || '',
    status: row?.status || '',
    orderId: row?.order_id || row?.orderId || '',
    jobName: row?.job_name || row?.jobName || '',
    parentBarcodeId: meta.parentBarcodeId || meta.parentBarcode || '',
    directSlitting,
    balanceRoll: meta.balanceRoll === true || /-BAL$/i.test(String(barcode)),
    purchaseRatePerKg: rate,
    unitPrice,
    purchaseRate: rate,
    metadata: {
      ...meta,
      directSlitting,
      purchaseRatePerKg: rate,
      unitPrice
    }
  };
}
