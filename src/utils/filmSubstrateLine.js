/**
 * Whether a purchase-order line is a film substrate.
 * Film lines omit the "Make:" row on the purchase order PDF.
 * Inks, adhesives, consumables, and every other category keep it.
 *
 * A line category wins when it is present. Saved lines that never stored a
 * category are resolved from the inventory item (by item id or product code),
 * then from a known film type, a positive micron, or HSN 3920.
 */

import { readHsnCode } from './inkHsn.js';
import { getFilmSubstrates } from '../services/filmSubstratesService.js';

const FILM_CATEGORIES = new Set(['film substrates', 'film', 'lamination films']);

// Codes with a known density. Short codes match a whole token only, so "pet"
// does not match inside an unrelated word such as "competitor".
const FILM_CODES = new Set([
  'pet', 'metpet', 'ccpet', 'bopp', 'metbopp', 'cpp', 'matta', 'nmet', 'mmet',
  'mgp', 'ngp', 'ldpe', 'lldpe', 'ld', 'pvc', 'nylon', 'paper', 'foil',
  'pearl', 'metallocene', 'atta'
]);

function text(value) {
  return String(value ?? '').trim();
}

function categoryOf(record) {
  return text(record?.category || record?.materialType);
}

function isFilmCategoryName(category) {
  return FILM_CATEGORIES.has(text(category).toLowerCase());
}

function isNonFilmLabel(filmType) {
  return /\b(ink|adhesive|hardener|solvent)s?\b/i.test(text(filmType));
}

export function filmTypeHasKnownDensity(filmType) {
  const name = text(filmType);
  if (!name || isNonFilmLabel(name)) return false;
  const lower = name.toLowerCase();
  const substrates = getFilmSubstrates();
  if (Array.isArray(substrates) && substrates.some((row) => text(row?.name).toLowerCase() === lower)) {
    return true;
  }
  const tokens = lower.split(/[^a-z0-9]+/).filter(Boolean);
  return tokens.some((token) => FILM_CODES.has(token) || token.includes('metbopp') || token.includes('metpet') || token.includes('ccpet'));
}

function positiveMicron(value) {
  if (value === undefined || value === null || value === '' || value === '-') return false;
  const n = Number(value);
  return Number.isFinite(n) && n > 0;
}

function hsnDigits(record) {
  return readHsnCode(record || {}).replace(/\s+/g, '');
}

function hsnIsFilm(record) {
  const hsn = hsnDigits(record);
  return hsn.startsWith('3920');
}

function lookupInventoryItem(line, inventory) {
  if (!line || !Array.isArray(inventory) || inventory.length === 0) return null;
  const ids = [line.itemId, line.itemCode, line.code]
    .map((value) => text(value).toLowerCase())
    .filter(Boolean);
  if (!ids.length) return null;
  return inventory.find((item) => {
    const keys = [item?.id, item?.itemId, item?.itemCode, item?.item_code]
      .map((value) => text(value).toLowerCase())
      .filter(Boolean);
    return keys.some((key) => ids.includes(key));
  }) || null;
}

function lineHasFilmSpec(line) {
  return filmTypeHasKnownDensity(line?.filmType) || positiveMicron(line?.micron);
}

/**
 * @param {object} line Purchase-order line
 * @param {object[]} [inventory] Stock items used when the line has no category
 */
export function isFilmSubstrateLine(line, inventory) {
  if (!line || typeof line !== 'object') return false;

  const category = categoryOf(line);
  if (category && !isFilmCategoryName(category)) return false;

  if (isFilmCategoryName(category)) {
    if (isNonFilmLabel(line.filmType)) return false;
    if (lineHasFilmSpec(line) || hsnIsFilm(line)) return true;
    // A non-film HSN with no film spec is not a film line. Older saves stamped
    // a missing category as "Film Substrates", which would otherwise hide Make
    // on ink and consumable lines.
    const hsn = hsnDigits(line);
    if (hsn && !hsn.startsWith('3920')) return false;
    return true;
  }

  const stock = lookupInventoryItem(line, inventory);
  const stockCategory = categoryOf(stock);
  if (stockCategory) return isFilmCategoryName(stockCategory);

  const filmType = line.filmType || stock?.filmType;
  if (isNonFilmLabel(filmType)) return false;
  if (filmTypeHasKnownDensity(filmType)) return true;

  const micron = (line.micron !== undefined && line.micron !== null && line.micron !== '')
    ? line.micron
    : stock?.micron;
  if (positiveMicron(micron)) return true;
  if (hsnIsFilm(line) || hsnIsFilm(stock)) return true;
  return false;
}
