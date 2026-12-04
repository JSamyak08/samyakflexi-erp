export const MIN_VARIANT_NO = 1;
export const MAX_VARIANT_NO = 99;

/**
 * Formats an integer variant slot (1..99) into its canonical two-digit barcode
 * segment (`V01`..`V99`). Mirrors `private.variant_code(integer)` in SQL.
 */
export function variantCode(n) {
  if (!Number.isInteger(n) || n < MIN_VARIANT_NO || n > MAX_VARIANT_NO) {
    throw new RangeError(`variant_no must be an integer between ${MIN_VARIANT_NO} and ${MAX_VARIANT_NO} (got ${n})`);
  }
  return `V${String(n).padStart(2, '0')}`;
}
