/** One printed SFG lot per job. Child roll barcodes stay inside the lot. */

import { roundFilmKg } from './printingFilmIssue.js';

export function printingSfgLotCode(orderId) {
  return `SFG-LOT-${String(orderId || '').trim()}`;
}

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * Stock is the lot total. Individual output barcodes are children, not extra stock.
 * A later End Job retry replaces the child list and the total. Kilograms already
 * consumed from the lot stay consumed, and the balance carries forward.
 */
export function planPrintingSfgLot({
  orderId,
  jobName,
  jobCode,
  jobMasterId,
  clientName,
  filmType,
  micron,
  widthMm,
  outputRolls,
  inputRolls,
  meters,
  existingLot
} = {}) {
  const children = [];
  (outputRolls || []).forEach((roll, index) => {
    const barcodeId = String(roll?.barcodeId || roll?.id || '').trim();
    const netWeightKg = roundFilmKg(finite(roll?.netWeightKg) || 0);
    if (!barcodeId || !(netWeightKg > 0)) return;
    children.push({
      barcodeId,
      rollNo: roll.rollNo || index + 1,
      netWeightKg,
      lengthMeters: finite(roll.lengthMeters)
    });
  });

  const totalNetKg = roundFilmKg(children.reduce((sum, roll) => sum + roll.netWeightKg, 0));
  const consumedKg = roundFilmKg(Math.max(0, finite(existingLot?.consumedKg) || 0));
  const availableKg = roundFilmKg(Math.max(0, totalNetKg - consumedKg));
  const meterValue = finite(meters);
  const childMeters = children.reduce((sum, roll) => sum + (roll.lengthMeters || 0), 0);
  const totalMeters = roundFilmKg(meterValue !== null && meterValue > 0 ? meterValue : childMeters);
  const inputBarcodeIds = [];
  (inputRolls || []).forEach((roll) => {
    const barcode = String(roll?.barcodeId || roll?.barcode || '').trim();
    if (barcode && !inputBarcodeIds.includes(barcode)) inputBarcodeIds.push(barcode);
  });

  let status = 'In Stock (WIP)';
  if (consumedKg > 0) status = availableKg <= 0 ? 'Fully Consumed' : 'Partially Consumed';

  return {
    sfgBatchCode: printingSfgLotCode(orderId),
    sfgType: 'Printed Rolls',
    isPrintedLot: true,
    orderId: orderId || '',
    jobName: jobName || '',
    jobCode: jobCode || orderId || '',
    clientName: clientName || '',
    filmType: filmType || '',
    micron: finite(micron) || 0,
    widthMm: finite(widthMm) || 0,
    totalNetKg,
    consumedKg,
    availableKg,
    totalMeters,
    rollsCount: children.length,
    inputBarcodeIds,
    childRolls: children,
    jobMasterId: jobMasterId || existingLot?.jobMasterId || '',
    jobId: jobMasterId || existingLot?.jobMasterId || existingLot?.jobId || '',
    printedAllocations: Array.isArray(existingLot?.printedAllocations) ? existingLot.printedAllocations : [],
    status
  };
}

/** A job-level printed lot. Closing the order does not remove it. */
export function isReusablePrintedLot(item) {
  if (!item) return false;
  if (item.isPrintedLot) return true;
  return String(item.sfgBatchCode || '').startsWith('SFG-LOT-');
}

/** Child barcodes and older per-roll stock rows that now belong to a lot. */
export function printedLotChildCodes(sfgGoods) {
  const codes = new Set();
  (sfgGoods || []).forEach((item) => {
    if (!item?.isPrintedLot && !String(item?.sfgBatchCode || '').startsWith('SFG-LOT-')) return;
    (item.childRolls || []).forEach((roll) => {
      const barcode = String(roll?.barcodeId || roll?.id || '').trim();
      if (barcode) codes.add(barcode);
    });
  });
  return codes;
}

function rollText(roll) {
  return `${roll?.sfgType || ''} ${roll?.category || ''} ${roll?.rollType || ''} ${roll?.outputType || ''}`.toLowerCase();
}

/**
 * A lamination or finished-goods roll names the printed lot as its parent so
 * the consume can be traced. That parent link is not the printed roll itself.
 * Hiding every such row removes the laminated output from the store.
 */
export function isDownstreamProcessOutput(roll) {
  const described = rollText(roll);
  if (/laminat|processed|finished goods|finished_goods/.test(described)) return true;
  const code = String(roll?.sfgBatchCode || roll?.barcodeId || roll?.barcode || roll?.id || '').trim();
  return /^FG-/i.test(code);
}

export function isPrintedLotChild(roll, sfgGoods) {
  const barcode = String(roll?.barcodeId || roll?.id || roll?.sfgBatchCode || '').trim();
  if (barcode && printedLotChildCodes(sfgGoods).has(barcode)) return true;
  if (isDownstreamProcessOutput(roll)) return false;
  const parent = String(roll?.parentSfgBatchCode || '').trim();
  const lots = (sfgGoods || []).filter((item) => isReusablePrintedLot(item));
  if (parent && lots.some((item) => item.sfgBatchCode === parent)) return true;
  return false;
}

/**
 * Printed child rolls keep their own net weight, but available weight follows the lot.
 * A slitting consume that uses up the lot must not leave each child at its full weight,
 * or SFG stock is counted twice.
 */
export function planPrintedChildRollAvailability(lot, rolls = []) {
  if (!isReusablePrintedLot(lot)) return [];
  const codes = new Set();
  (lot.childRolls || []).forEach((roll) => {
    const barcode = String(roll?.barcodeId || roll?.id || '').trim().toLowerCase();
    if (barcode) codes.add(barcode);
  });
  if (codes.size === 0) return [];
  const children = (rolls || []).filter((roll) => {
    const barcode = String(roll?.barcodeId || roll?.id || '').trim().toLowerCase();
    return barcode && codes.has(barcode);
  });
  if (children.length === 0) return [];
  const total = Math.max(0, Number(lot.totalNetKg ?? lot.netWeightKg) || 0);
  const available = lot.availableKg !== undefined && lot.availableKg !== null && lot.availableKg !== ''
    ? Math.max(0, Number(lot.availableKg) || 0)
    : Math.max(0, total - (Number(lot.consumedKg) || 0) - (Number(lot.dispatchedKg) || 0));
  const childNet = children.reduce((sum, roll) => sum + (Number(roll.netWeightKg) || 0), 0);
  let remaining = roundFilmKg(available);
  return children.map((roll, index) => {
    const net = Math.max(0, Number(roll.netWeightKg) || 0);
    let next;
    if (available <= 0 || childNet <= 0) next = 0;
    else if (index === children.length - 1) next = roundFilmKg(Math.min(net, Math.max(0, remaining)));
    else {
      next = roundFilmKg(Math.min(net, (net / childNet) * available));
      remaining = roundFilmKg(remaining - next);
    }
    let status = roll.status || 'In Stock (SFG)';
    if (next <= 0) status = 'Fully Consumed';
    else if (next + 0.009 < net) status = 'Partially Consumed';
    return { ...roll, availableWeightKg: next, status };
  });
}

/** Stock rows that would double-count a lot's child barcodes. The lot itself stays. */
export function omitPrintedLotChildren(items) {
  const childCodes = printedLotChildCodes(items);
  return (items || []).filter((item) => {
    const code = String(item?.sfgBatchCode || item?.barcodeId || '').trim();
    if (isReusablePrintedLot(item)) return true;
    if (isPrintedLotChild(item, items)) return false;
    if (code && childCodes.has(code)) return false;
    return true;
  });
}
