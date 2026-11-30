/**
 * Meters the operator reads off the press counter for one input roll.
 *
 * New runs store metersRun (meters consumed from that roll in this run) and
 * lengthMetersBefore (the roll's recorded length when it was scanned).
 * Balance meters are before minus meters run. They are never typed.
 *
 * Older runs stored the leftover length in balanceLengthMeters.
 * That saved number stays the balance. It is not reread as meters run.
 * A roll's own lengthMeters is not treated as a typed balance.
 */

import { filmOnlyMeters } from './filmMeters.js';

function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function roundMeters(value) {
  return Math.round(Number(value) + Number.EPSILON);
}

export function metersBeforeRun(roll) {
  const before = finite(roll?.lengthMetersBefore);
  return before !== null && before > 0 ? before : null;
}

/** Null when the operator has not entered meters run. Zero is entered. */
export function enteredMetersRun(roll) {
  if (!roll || typeof roll !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(roll, 'metersRun')) return null;
  return finite(roll.metersRun);
}

/**
 * Balance meters already saved on a run that predates meters run.
 * A new run that has metersRun does not fall through to this number.
 */
export function legacyBalanceMeters(roll) {
  if (enteredMetersRun(roll) !== null) return null;
  const typed = finite(roll?.balanceLengthMeters);
  return typed !== null && typed > 0 ? typed : null;
}

/**
 * Balance length for a leftover roll.
 *
 * 1. Physical weight-proportional calculation from the mother roll's recorded
 *    length before the run scaled by remaining plain film weight:
 *    balanceMeters = lengthMetersBefore * (balanceKg / initialKg)
 * 2. Physical calculation from film substrate specifications (width, micron, density).
 * 3. Fallback: length before minus meters run when weights are not recorded.
 * 4. Saved legacy balance length.
 */
export function derivedBalanceMeters(roll) {
  if (!roll || typeof roll !== 'object') return null;

  if (roll.isManualBalance && finite(roll.balanceLengthMeters) !== null && Number(roll.balanceLengthMeters) > 0) {
    return roundMeters(roll.balanceLengthMeters);
  }

  const initKg = finite(roll?.initialWeightKg ?? roll?.initialKg);
  const consKg = finite(roll?.consumedWeightKg ?? roll?.consumedKg);
  const balKg = finite(roll?.balanceKg ?? roll?.availableWeightKg)
    ?? (initKg !== null && consKg !== null && initKg > consKg ? initKg - consKg : null);
  const before = metersBeforeRun(roll);

  // 1. Proportional calculation from mother roll length by remaining plain film weight:
  if (before !== null && before > 0 && initKg !== null && initKg > 0 && balKg !== null && balKg > 0) {
    return roundMeters((before * balKg) / initKg);
  }

  // 2. Physical calculation from film substrate specifications:
  if (balKg !== null && balKg > 0) {
    const specMeters = filmOnlyMeters({
      kg: balKg,
      widthMm: roll?.widthMm,
      micron: roll?.micron,
      density: roll?.density,
      filmType: roll?.filmType
    });
    if (specMeters !== null && specMeters > 0) {
      return roundMeters(specMeters);
    }
  }

  // 3. Fallback: roll length before minus meters run (when weights are missing):
  const run = enteredMetersRun(roll);
  if (run !== null && before !== null && run >= 0 && run <= before) {
    const diff = before - run;
    return diff > 0 ? roundMeters(diff) : null;
  }

  // 4. Saved / legacy balance:
  return legacyBalanceMeters(roll);
}

/**
 * Copy the inventory length onto the roll and populate balanceLengthMeters
 * from the derived balance so ledger triggers, stickers, and completion
 * records store the physical leftover length.
 */
export function stampInputRollMeters(roll, inventoryRoll) {
  const next = { ...(roll || {}) };
  const fromRoll = metersBeforeRun(next);
  const fromStock = finite(
    inventoryRoll?.lengthMeters ?? inventoryRoll?.totalMeters ?? inventoryRoll?.meters
  );
  if (fromRoll === null && fromStock !== null && fromStock > 0) {
    next.lengthMetersBefore = fromStock;
  }
  const balance = derivedBalanceMeters(next);
  if (balance !== null && !next.isManualBalance) {
    next.balanceLengthMeters = balance;
  }
  return next;
}

function leftoverFilm(roll) {
  const initial = finite(roll?.initialWeightKg ?? roll?.initialKg);
  const consumed = finite(roll?.consumedWeightKg ?? roll?.consumedKg);
  if (initial === null || consumed === null || !(consumed > 0) || !(initial > consumed)) return false;
  // Same 0.05 kg dust allowance the film issue already used.
  return (initial - consumed) > 0.05;
}

function rollLabel(roll, index) {
  const barcode = String(roll?.barcodeId || roll?.barcode || '').trim();
  const base = `Input roll ${index + 1}`;
  return barcode ? `${base} (${barcode})` : base;
}

/**
 * Leftover weight needs a valid balance or meter entry.
 * If balance meters can be derived from weight proportion or film specs,
 * the balance roll length is satisfied.
 * Meters run above the recorded roll length is rejected.
 */
export function inputRollMeterError(roll, index = 0) {
  if (!leftoverFilm(roll)) return null;
  const who = rollLabel(roll, index);
  const run = enteredMetersRun(roll);
  const before = metersBeforeRun(roll);

  if (run !== null) {
    if (run < 0) {
      return `${who}: meters run cannot be negative.`;
    }
    if (before !== null && run > before) {
      return `${who}: meters run (${run} m) is more than the ${before} m recorded on this roll before the run.`;
    }
    return null;
  }

  const balance = derivedBalanceMeters(roll) ?? legacyBalanceMeters(roll);
  if (balance !== null && balance > 0) {
    return null;
  }

  return `${who} has leftover film. Enter the meters run from the machine counter. Balance meters are calculated from the roll length.`;
}

export function inputRollMeterErrors(rolls) {
  const errors = [];
  (Array.isArray(rolls) ? rolls : []).forEach((roll, index) => {
    const error = inputRollMeterError(roll, index);
    if (error) errors.push(error);
  });
  return errors;
}
