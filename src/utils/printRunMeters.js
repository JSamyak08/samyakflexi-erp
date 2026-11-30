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

function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function roundMeters(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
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
 * New runs: length before the run minus meters run, when both are known
 * and meters run does not exceed that length.
 * Old runs: the stored balance length.
 * Unknown when the roll has no recorded length to subtract from.
 */
export function derivedBalanceMeters(roll) {
  const run = enteredMetersRun(roll);
  const before = metersBeforeRun(roll);
  if (run !== null) {
    if (before === null || run < 0 || run > before) return null;
    const balance = before - run;
    return balance > 0 ? roundMeters(balance) : null;
  }
  return legacyBalanceMeters(roll);
}

/**
 * Copy the inventory length onto the roll and, once meters run is entered,
 * store the derived balance on balanceLengthMeters so existing ledger
 * triggers and old readers keep a positive leftover length.
 * A legacy balance is left untouched until meters run is entered.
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
  if (enteredMetersRun(next) === null) return next;
  const balance = derivedBalanceMeters(next);
  next.balanceLengthMeters = balance !== null ? balance : '';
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
 * Leftover weight still needs a meter entry. New runs need meters run.
 * A saved legacy balance still satisfies the check.
 * Meters run above the recorded roll length is rejected.
 * A roll with no recorded length is allowed: balance meters stay unknown.
 */
export function inputRollMeterError(roll, index = 0) {
  if (!leftoverFilm(roll)) return null;
  const who = rollLabel(roll, index);
  const run = enteredMetersRun(roll);
  if (run !== null) {
    if (run <= 0) {
      return `${who} needs the meters run from the machine counter.`;
    }
    const before = metersBeforeRun(roll);
    if (before !== null && run > before) {
      return `${who}: meters run (${run} m) is more than the ${before} m recorded on this roll before the run.`;
    }
    return null;
  }
  if (legacyBalanceMeters(roll)) return null;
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
