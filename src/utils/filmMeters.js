import { getFilmSubstrateDensity } from '../factoryStore.js';

export const DEFAULT_METERS_VARIANCE_TOLERANCE_PCT = 5;

function finitePositiveNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Calculates running meters for unprinted, plain film ONLY.
 *
 * Formula: meters = (kg * 1,000,000) / (widthMm * micron * density)
 *
 * DO NOT pass printed, laminated, or finished kilograms to this function!
 * Returns null if any parameter is missing or non-positive.
 */
export function filmOnlyMeters({ kg, widthMm, micron, density, filmType } = {}) {
  const exact = exactFilmOnlyMeters({ kg, widthMm, micron, density, filmType });
  return exact !== null ? Math.round(exact) : null;
}

/**
 * Exact (unrounded) running meters for plain unprinted film.
 */
export function exactFilmOnlyMeters({ kg, widthMm, micron, density, filmType } = {}) {
  const weight = finitePositiveNumber(kg);
  const width = finitePositiveNumber(widthMm);
  const thick = finitePositiveNumber(micron);
  let dens = finitePositiveNumber(density);

  if (!dens && filmType) {
    const lookedUp = getFilmSubstrateDensity(filmType);
    dens = finitePositiveNumber(lookedUp);
  }

  if (!weight || !width || !thick || !dens) {
    return null;
  }

  return (weight * 1000000) / (width * thick * dens);
}

/**
 * Inverse calculation: calculates plain film mass (kg) from meters.
 *
 * Formula: kg = (meters * widthMm * micron * density) / 1,000,000
 *
 * Returns null if any parameter is missing or non-positive.
 */
export function filmOnlyKg({ meters, widthMm, micron, density, filmType } = {}) {
  const m = finitePositiveNumber(meters);
  const width = finitePositiveNumber(widthMm);
  const thick = finitePositiveNumber(micron);
  let dens = finitePositiveNumber(density);

  if (!dens && filmType) {
    const lookedUp = getFilmSubstrateDensity(filmType);
    dens = finitePositiveNumber(lookedUp);
  }

  if (!m || !width || !thick || !dens) {
    return null;
  }

  return (m * width * thick * dens) / 1000000;
}

/**
 * Scales parent roll length by remaining plain film weight ratio.
 *
 * Used for plain film substrate balance rolls (-BAL).
 * Returns null if parent has no length or weights are invalid.
 */
export function metersFromParentLength({ lengthMeters, consumedKg, availableKg } = {}) {
  const parentLen = finitePositiveNumber(lengthMeters);
  const avail = finitePositiveNumber(availableKg);
  const consumed = finitePositiveNumber(consumedKg);

  if (!parentLen || !avail || !consumed) {
    return null;
  }

  return Math.round((parentLen * consumed) / avail);
}

/**
 * Cross-checks operator entered meters against expected meters.
 *
 * Tolerance is configurable (default 5%).
 * Out-of-tolerance is non-blocking: flags for Admin & Plant Manager.
 */
export function checkMetersVariance({ enteredMeters, expectedMeters, tolerancePct = DEFAULT_METERS_VARIANCE_TOLERANCE_PCT } = {}) {
  const entered = finitePositiveNumber(enteredMeters);
  const expected = finitePositiveNumber(expectedMeters);
  const tol = finitePositiveNumber(tolerancePct) ?? DEFAULT_METERS_VARIANCE_TOLERANCE_PCT;

  if (!entered || !expected) {
    return null;
  }

  const gap = Math.abs(entered - expected);
  const pct = (gap / expected) * 100;
  const isOutsideTolerance = pct > tol;

  return {
    isOutsideTolerance,
    entered,
    expected,
    tolerancePct: tol,
    variancePct: Number(pct.toFixed(1)),
    varianceMeters: Math.round(gap)
  };
}
