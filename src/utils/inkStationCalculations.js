/**
 * Station-wise Inks & Roll Metering Calculations for Rotogravure Printing & Packaging.
 */

import { finiteNumber } from './productionRecordQuality.js';

/**
 * Automatically detects color family and generates badge styling from ink shade name.
 */
export function autoGenerateColorTag(shadeName = '') {
  const name = String(shadeName || '').toLowerCase().trim();

  let tagObj;
  if (!name || /^(station|color)\s*\d+$/i.test(name) || /unassigned/i.test(name) || /^--/i.test(name)) {
    tagObj = { colorName: shadeName || 'Unassigned', hex: '#94a3b8', bg: '#f1f5f9', text: '#475569', border: '#cbd5e1' };
  } else if (/white|opaque|milky|blanc/i.test(name)) {
    tagObj = { colorName: 'White', hex: '#f8fafc', bg: '#f8fafc', text: '#0f172a', border: '#94a3b8' };
  } else if (/cyan|blue|azure|navy|process cyan/i.test(name)) {
    tagObj = { colorName: 'Cyan', hex: '#0284c7', bg: '#0284c7', text: '#ffffff', border: '#0369a1' };
  } else if (/magenta|pink|rubine|rhodamine|process mag/i.test(name)) {
    tagObj = { colorName: 'Magenta', hex: '#db2777', bg: '#db2777', text: '#ffffff', border: '#be185d' };
  } else if (/yellow|lemon|amber|process yel/i.test(name)) {
    tagObj = { colorName: 'Yellow', hex: '#eab308', bg: '#fef08a', text: '#854d0e', border: '#eab308' };
  } else if (/black|process black|carbon|jet/i.test(name)) {
    tagObj = { colorName: 'Black', hex: '#0f172a', bg: '#0f172a', text: '#ffffff', border: '#334155' };
  } else if (/red|warm red|scarlet|crimson/i.test(name)) {
    tagObj = { colorName: 'Red', hex: '#dc2626', bg: '#dc2626', text: '#ffffff', border: '#b91c1c' };
  } else if (/green|emerald|teal/i.test(name)) {
    tagObj = { colorName: 'Green', hex: '#16a34a', bg: '#16a34a', text: '#ffffff', border: '#15803d' };
  } else if (/orange|tangerine/i.test(name)) {
    tagObj = { colorName: 'Orange', hex: '#ea580c', bg: '#ea580c', text: '#ffffff', border: '#c2410c' };
  } else if (/violet|purple/i.test(name)) {
    tagObj = { colorName: 'Violet', hex: '#7c3aed', bg: '#7c3aed', text: '#ffffff', border: '#6d28d9' };
  } else if (/gold|bronze/i.test(name)) {
    tagObj = { colorName: 'Gold', hex: '#d97706', bg: '#fef3c7', text: '#92400e', border: '#d97706' };
  } else if (/silver|metallic|grey|gray/i.test(name)) {
    tagObj = { colorName: 'Silver', hex: '#64748b', bg: '#e2e8f0', text: '#334155', border: '#94a3b8' };
  } else {
    tagObj = { colorName: shadeName || 'Custom Color', hex: '#6366f1', bg: '#e0e7ff', text: '#3730a3', border: '#6366f1' };
  }

  return {
    ...tagObj,
    colorFamily: tagObj.colorName,
    colorTag: tagObj.hex,
    textColor: tagObj.text
  };
}

/**
 * Determines whether an ink station row has an actively assigned ink shade.
 * Unassigned placeholders (e.g. "-- Select from Ink Master --", empty shade, or generic "Station 6")
 * without an actual item code or manufacturer are not considered active.
 */
export function isStationActive(station) {
  if (!station || typeof station !== 'object') return false;
  const shade = String(station.shade || station.shadeName || station.name || '').trim();
  if (!shade) return false;
  if (/^--\s*select/i.test(shade) || /^unassigned$/i.test(shade)) {
    return false;
  }
  if (/^(station|color)\s*\d+$/i.test(shade)) {
    const hasItemCode = Boolean(String(station.itemCode || station.productCode || '').trim());
    const hasCompany = Boolean(String(station.company || station.manufacturer || station.supplierName || '').trim());
    return hasItemCode || hasCompany;
  }
  return true;
}

/**
 * Calculates 100% dry solid equivalent cost for a liquid ink:
 * Solid Equivalent Rate = Liquid Price / (Solid% / 100)
 */
export function calculateSolidEquivalentRate(liquidPricePerKg, solidContentPct) {
  const price = finiteNumber(liquidPricePerKg);
  const solids = finiteNumber(solidContentPct);
  if (!price || price <= 0 || !solids || solids <= 0) return 0;
  return Math.round(((price / (solids / 100)) + Number.EPSILON) * 100) / 100;
}

/**
 * Calculates average solid %, average 100% solid rate, solvent addition, and effective cost.
 * Effective Rate = Average Solid Rate + Solvent Rate per kg
 */
export function calculateStationInksMetrics(stationWiseInks = [], solventPricePerKg = 150, fallbackRate = 1500) {
  const solventRate = Math.max(0, finiteNumber(solventPricePerKg) ?? 150);
  const fallbackNum = finiteNumber(fallbackRate);
  const defaultRate = fallbackNum !== null ? fallbackNum : 1500;
  const stations = Array.isArray(stationWiseInks) ? stationWiseInks : [];
  const activeStations = stations.filter(isStationActive);

  if (activeStations.length === 0) {
    return {
      activeStationsCount: 0,
      totalStationsCount: stations.length,
      avgSolidsPct: 0,
      averageSolidPercentage: 0,
      avgSolidEquivalentRate: defaultRate,
      averageSolidEquivalentRate: defaultRate,
      solventPricePerKg: solventRate,
      effectiveDryInkRate: defaultRate,
      fallbackRateUsed: true,
      fallbackInkRate: defaultRate,
      avgLiquidPricePerKg: 0,
      averageLiquidPricePerKg: 0,
      stations: []
    };
  }

  let totalSolids = 0;
  let totalSolidEquivRate = 0;
  let totalLiquidRate = 0;

  const enrichedStations = activeStations.map((station, index) => {
    const solidsPct = finiteNumber(station.solidContentPct ?? station.solidPercentage ?? station.solids) ?? 25;
    const liquidRate = finiteNumber(station.pricePerKg ?? station.ratePerKg ?? station.rate) ?? 280;
    const solidEquivRate = calculateSolidEquivalentRate(liquidRate, solidsPct);
    const shadeName = station.shade || station.shadeName || station.name || `Color ${index + 1}`;
    const colorTagObj = typeof station.colorTag === 'object' ? station.colorTag : autoGenerateColorTag(shadeName);
    const colorTagHex = typeof station.colorTag === 'string' && station.colorTag ? station.colorTag : colorTagObj.hex;

    totalSolids += solidsPct;
    totalSolidEquivRate += solidEquivRate;
    totalLiquidRate += liquidRate;

    return {
      ...station,
      stationNo: station.stationNo || station.stationNumber || index + 1,
      stationNumber: station.stationNumber || station.stationNo || index + 1,
      shade: shadeName,
      shadeName: shadeName,
      solidContentPct: solidsPct,
      solidPercentage: solidsPct,
      pricePerKg: liquidRate,
      solidEquivalentRate: solidEquivRate,
      colorTag: colorTagHex,
      colorTagDetails: colorTagObj
    };
  });

  const count = enrichedStations.length;
  const avgSolidsPct = Math.round(((totalSolids / count) + Number.EPSILON) * 10) / 10;
  const avgSolidEquivalentRate = Math.round(((totalSolidEquivRate / count) + Number.EPSILON) * 100) / 100;
  const avgLiquidPricePerKg = Math.round(((totalLiquidRate / count) + Number.EPSILON) * 100) / 100;
  const effectiveDryInkRate = Math.round((avgSolidEquivalentRate + solventRate) * 100) / 100;

  return {
    activeStationsCount: count,
    totalStationsCount: stations.length,
    avgSolidsPct,
    averageSolidPercentage: avgSolidsPct,
    avgSolidEquivalentRate,
    averageSolidEquivalentRate: avgSolidEquivalentRate,
    solventPricePerKg: solventRate,
    effectiveDryInkRate,
    fallbackRateUsed: false,
    fallbackInkRate: defaultRate,
    avgLiquidPricePerKg,
    averageLiquidPricePerKg: avgLiquidPricePerKg,
    stations: enrichedStations
  };
}

/**
 * Calculates length in meters from weight (kg), width (mm), and GSM (or micron & density).
 * Meters = (Weight kg * 1000) / (GSM * (Width mm / 1000))
 */
export function calculateRollMeters({
  weightKg,
  widthMm,
  gsm,
  micron,
  density,
  existingMeters
} = {}) {
  const manualMeters = finiteNumber(existingMeters);
  if (manualMeters !== null && manualMeters > 0) {
    return Math.round(manualMeters);
  }

  const kg = finiteNumber(weightKg);
  const width = finiteNumber(widthMm);
  if (!kg || kg <= 0 || !width || width <= 0) return null;

  const widthMeters = width / 1000;

  let effectiveGsm = finiteNumber(gsm);
  if (!effectiveGsm || effectiveGsm <= 0) {
    const mic = finiteNumber(micron);
    const dens = finiteNumber(density);
    if (mic && mic > 0 && dens && dens > 0) {
      effectiveGsm = mic * dens;
    }
  }
  if (!effectiveGsm || effectiveGsm <= 0) return null;

  const meters = (kg * 1000) / (effectiveGsm * widthMeters);
  return Math.round(meters);
}

/**
 * Calculates stage wastage in both kilograms and meters.
 */
export function calculateStageWastage({
  inputKg,
  outputKg,
  widthMm = 1000,
  gsm = 30,
  existingInputMeters,
  existingOutputMeters
} = {}) {
  const inKg = finiteNumber(inputKg) || 0;
  const outKg = finiteNumber(outputKg) || 0;
  const wasteKg = Math.max(0, Math.round((inKg - outKg + Number.EPSILON) * 100) / 100);

  const inMeters = calculateRollMeters({
    weightKg: inKg,
    widthMm,
    gsm,
    existingMeters: existingInputMeters
  });

  const outMeters = calculateRollMeters({
    weightKg: outKg,
    widthMm,
    gsm,
    existingMeters: existingOutputMeters
  });

  const wasteMeters = Math.max(0, inMeters - outMeters);
  const wastePct = inKg > 0 ? Math.round(((wasteKg / inKg) * 100 + Number.EPSILON) * 10) / 10 : 0;

  return {
    wasteKg,
    inMeters,
    outMeters,
    wasteMeters,
    wastePct
  };
}

/**
 * Reorders station-wise ink rows after dragging/moving `fromIndex` to `toIndex`,
 * sequentially renumbering `stationNo` and `stationNumber` from 1..N while
 * keeping every station's ink shade, code, company, color tag, and costing fields intact.
 */
export function reorderStationInks(stations = [], fromIndex, toIndex) {
  if (!Array.isArray(stations)) return [];
  const list = stations.slice();
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length ||
    fromIndex === toIndex
  ) {
    return list.map((s, idx) => ({
      ...s,
      stationNo: idx + 1,
      stationNumber: idx + 1
    }));
  }

  const [moved] = list.splice(fromIndex, 1);
  list.splice(toIndex, 0, moved);
  return list.map((s, idx) => ({
    ...s,
    stationNo: idx + 1,
    stationNumber: idx + 1
  }));
}

/**
 * Extracts active shade/color names in station order, filtering out unassigned placeholders.
 */
export function extractStationColorNames(stations = []) {
  if (!Array.isArray(stations)) return [];
  return stations
    .map((s) => String(s?.shade || s?.shadeName || s?.colorName || '').trim())
    .filter((name) => Boolean(name) && !name.startsWith('--') && !/^station\s*\d+$/i.test(name) && !/^color\s*\d+$/i.test(name));
}

/**
 * Resolves the matching Ink Master ID for a configured station row.
 */
export function resolveStationInkId(station, inks = []) {
  if (!station || !Array.isArray(inks) || inks.length === 0) return '';
  if (station.inkId !== undefined && station.inkId !== null && String(station.inkId).trim() !== '') {
    const byId = inks.find((ink) => String(ink?.id) === String(station.inkId));
    if (byId) return String(byId.id);
  }
  const code = String(station.itemCode || station.productCode || '').trim();
  const shade = String(station.shade || station.shadeName || '').trim();
  if (!code && !shade) return '';

  const exactMatch = inks.find((ink) => (
    (code && String(ink?.productCode || '').trim() === code) ||
    (shade && String(ink?.shade || '').trim() === shade)
  ));
  if (exactMatch) return String(exactMatch.id);

  const codeLower = code.toLowerCase();
  const shadeLower = shade.toLowerCase();
  const ciMatch = inks.find((ink) => (
    (codeLower && String(ink?.productCode || '').trim().toLowerCase() === codeLower) ||
    (shadeLower && String(ink?.shade || '').trim().toLowerCase() === shadeLower)
  ));
  return ciMatch ? String(ciMatch.id) : '';
}

/**
 * Merges stationWiseInks and cylinderColors cleanly during bidirectional Job Master <-> Cylinder sync.
 */
export function syncStationInksFields(source = {}, target = {}) {
  const srcStations = Array.isArray(source?.stationWiseInks) ? source.stationWiseInks : [];
  const tgtStations = Array.isArray(target?.stationWiseInks) ? target.stationWiseInks : [];
  const stationWiseInks = srcStations.length > 0 ? srcStations : tgtStations;
  const derivedColors = extractStationColorNames(stationWiseInks);
  const fallbackColors = Array.isArray(source?.cylinderColors) && source.cylinderColors.length > 0
    ? source.cylinderColors
    : (Array.isArray(target?.cylinderColors) ? target.cylinderColors : []);
  const cylinderColors = derivedColors.length > 0 ? derivedColors : fallbackColors;
  return { stationWiseInks, cylinderColors };
}
