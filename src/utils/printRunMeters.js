/**
 * Meters the operator reads off the press counter for one input roll.
 *
 * New runs store metersRun (meters consumed from that roll in this run) and
 * lengthMetersBefore (the roll's starting length when it was scanned, including
 * the stored length on a -BAL balance roll).
 * Balance meters are strictly derived and display-only:
 *   balanceMeters = round(lengthMetersBefore - metersRun)
 * When metersRun equals lengthMetersBefore, balanceMeters is 0 and no balance
 * roll is created. Typed balance overrides and weight/film-spec fallbacks are
 * never used here.
 *
 * Older runs stored the leftover length in balanceLengthMeters before metersRun
 * existed; those saved numbers stay readable on historical records.
 */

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
 * Balance meters already saved on an older run that predates metersRun and
 * lengthMetersBefore. Ignored whenever metersRun, lengthMetersBefore, or a
 * typed override flag is present.
 */
export function legacyBalanceMeters(roll) {
  if (!roll || typeof roll !== 'object') return null;
  if (roll.isManualBalance) return null;
  if (enteredMetersRun(roll) !== null) return null;
  if (metersBeforeRun(roll) !== null) return null;
  const typed = finite(roll?.balanceLengthMeters);
  return typed !== null && typed > 0 ? roundMeters(typed) : null;
}

/**
 * Derived balance length for an input roll:
 *   balanceMeters = round(lengthMetersBefore - metersRun)
 * Returns 0 when metersRun equals lengthMetersBefore (meaning fully run with no
 * balance roll). Returns null when starting length or metersRun is missing,
 * negative, or exceeds starting length (with legacy fallback only for pre-PR-2 runs).
 */
export function derivedBalanceMeters(roll) {
  if (!roll || typeof roll !== 'object') return null;

  const before = metersBeforeRun(roll);
  const run = enteredMetersRun(roll);

  if (run !== null) {
    if (before === null || run < 0 || run > before) {
      return null;
    }
    return roundMeters(before - run);
  }

  return legacyBalanceMeters(roll);
}

/**
 * Copy the inventory roll's stored starting length onto lengthMetersBefore
 * (when not already stamped) and compute balanceLengthMeters as
 * lengthMetersBefore - metersRun. Always clears any typed isManualBalance flag.
 */
export function stampInputRollMeters(roll, inventoryRoll) {
  const next = { ...(roll || {}) };
  delete next.isManualBalance;

  const fromRoll = metersBeforeRun(next);
  const fromStock = finite(
    inventoryRoll?.lengthMeters ?? inventoryRoll?.totalMeters ?? inventoryRoll?.meters
  );
  if (fromRoll === null && fromStock !== null && fromStock > 0) {
    next.lengthMetersBefore = fromStock;
  }

  const run = enteredMetersRun(next);
  const balance = derivedBalanceMeters(next);
  if (run !== null) {
    if (balance !== null && balance >= 0) {
      next.balanceLengthMeters = balance;
    } else {
      delete next.balanceLengthMeters;
    }
  } else if (balance !== null && balance > 0) {
    next.balanceLengthMeters = balance;
  } else {
    delete next.balanceLengthMeters;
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
 * Validate meters run and starting length on one printing input roll:
 * - Meters run cannot be negative or greater than the roll's starting length.
 * - If leftover weight exceeds 0.05 kg, both the roll's starting length (> 0)
 *   and Meters Run (>= 0) are required.
 */
export function inputRollMeterError(roll, index = 0) {
  const who = rollLabel(roll, index);
  const run = enteredMetersRun(roll);
  const before = metersBeforeRun(roll);

  if (run !== null) {
    if (run < 0) {
      return `${who}: meters run cannot be negative.`;
    }
    if (before !== null && run > before) {
      return `${who}: meters run (${run} m) is more than the ${before} m starting length recorded on this roll.`;
    }
  }

  if (!leftoverFilm(roll)) return null;

  if (before === null) {
    return `${who} has leftover film, but its starting length (meters) is missing. Record the starting roll length before End Job or Hold.`;
  }

  if (run === null) {
    return `${who} has leftover film. Enter the meters run (0 or more) from the machine counter.`;
  }

  return null;
}

export function inputRollMeterErrors(rolls) {
  const errors = [];
  (Array.isArray(rolls) ? rolls : []).forEach((roll, index) => {
    const error = inputRollMeterError(roll, index);
    if (error) errors.push(error);
  });
  return errors;
}
