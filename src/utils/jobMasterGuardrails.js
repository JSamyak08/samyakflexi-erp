/**
 * Job Master guardrails for Job Production Records.
 *
 * Printing layer: job_masters.layers[0]. The owner still needs to confirm that
 * layer 1 is always the printed substrate. Change only printingLayer() if a
 * job is printed on a different layer.
 *
 * Meters versus kg uses the roll, then its stock item, then the job's print
 * layer, then the film density table. Film Substrates in System Settings
 * override the built-in densities. If density, micron, or width is still
 * unknown, the meters check is skipped. That skip does not stop the save.
 * A calculated mismatch still warns above 8% and blocks above 25%.
 */

import { rawRoleNames } from '../assignedRoles.js';

export const JM_UNRESOLVED_LABEL = 'Job Master not found / ambiguous';
export const UNKNOWN = 'unknown';

export const FILM_OVERRIDE_ROLES = ['Admin', 'Plant Manager', 'Production Manager'];

export const GUARDRAIL_SETTING_KEY = 'job_master_guardrails';

/**
 * Temporary switch for the press speed check.
 * true: speed above the rated speed warns and needs a reason; speed above
 * twice the rated speed blocks the save.
 * false: the same messages stay as notes and never stop the save.
 * Set this back to true to turn the check on again.
 */
export const ENFORCE_PRESS_SPEED_CHECK = false;

/**
 * Densities in g/cm³. Same values as the film substrate master, plus coated
 * PET (CCPET, 1.40) and nylon (1.14). System Settings → Film Substrates
 * overrides any of these. CPP stays 0.91 and LDPE/PE stay 0.93, matching the
 * film master; change them there if the plant uses a different number.
 */
export const FILM_DENSITY_BY_TYPE = {
  PET: 1.40,
  CCPET: 1.40,
  METPET: 1.40,
  BOPP: 0.91,
  METBOPP: 0.91,
  MATTEBOPP: 0.91,
  PEARLBOPP: 0.70,
  CPP: 0.91,
  METCPP: 0.91,
  LDPE: 0.93,
  PE: 0.93,
  LLDPE: 0.94,
  MGP: 0.93,
  NGP: 0.93,
  MATTA: 0.94,
  NMET: 0.935,
  MMET: 0.935,
  NYLON: 1.14,
  PVC: 1.38,
  FOIL: 2.70,
  PAPER: 0.80
};

const SIZED_FILM_CODES = [
  'CCPET',
  'METPET',
  'PEARLBOPP',
  'MATTEBOPP',
  'METBOPP',
  'METCPP',
  'LLDPE',
  'LDPE',
  'NYLON',
  'BOPP',
  'CPP',
  'PET',
  'PE'
];

export const DEFAULT_GUARDRAIL_LIMITS = {
  micronWarn: 0.5,
  micronBlock: 2,
  widthWiderWarnMm: 25,
  metersKgWarnPct: 8,
  metersKgBlockPct: 25,
  defaultRatedSpeedMpm: 250,
  inkGainWarnGsm: 4,
  inkGainBlockGsm: 8,
  laminationWarnPct: 3,
  laminationBlockPct: 10,
  quantityWarnPct: 10,
  quantityBlockFactor: 1.5,
  wastageBlockPct: 30,
  defaultWastagePct: 5
};

const SCRAP_KEYS = [
  'printingPlainSettingWastageKg',
  'printingWastageKg',
  'laminationPlainSubstrateWastageKg',
  'laminationPlainSubstrateWastageL2Kg',
  'printedWastageKg',
  'laminateWastageKg',
  'trimWastageKg',
  'slittingSettingWastageKg',
  'pouchingScrapKg',
  'excessFilmWastageKg'
];

export function finiteNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const number = Number(trimmed);
    return Number.isFinite(number) ? number : null;
  }
  const number = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(number) ? number : null;
}

const MEASURE_COLUMN_FIELDS = [
  ['qty_pouching_pcs', 'qtyPouchingPcs'],
  ['zipper_consumed_m', 'zipperConsumedM'],
  ['actual_meters_printed', 'actualMetersPrinted'],
  ['qty_first_pass_l1', 'qtyFirstPassL1'],
  ['qty_inspection', 'qtyInspection'],
  ['qty_lamination_l1', 'qtyLaminationL1'],
  ['qty_second_pass_l2', 'qtySecondPassL2'],
  ['qty_slitting', 'qtySlitting'],
  ['qty_pouching', 'qtyPouching'],
  ['qty_dispatch', 'qtyDispatch']
];

/**
 * Qty and metre columns for a production-record write.
 * A blank field stays null. An entered number, including 0, is sent as that
 * number. qty_printing uses qtyPrinting, and falls back to qtyFirstPassL1
 * only when qtyPrinting was left blank.
 */
export function measureColumnsForSave(record = {}) {
  const columns = {};
  MEASURE_COLUMN_FIELDS.forEach(([column, field]) => {
    columns[column] = finiteNumber(record[field]);
  });
  if (columns.qty_pouching_pcs === null) {
    columns.qty_pouching_pcs = finiteNumber(record.pouchCount);
  }
  const printing = finiteNumber(record.qtyPrinting);
  columns.qty_printing = printing !== null ? printing : finiteNumber(record.qtyFirstPassL1);
  return columns;
}

export function round2(value) {
  const number = finiteNumber(value);
  if (number === null) return null;
  return Math.round((number + Number.EPSILON) * 100) / 100;
}

function text(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function sameText(left, right) {
  const a = text(left).toLowerCase();
  const b = text(right).toLowerCase();
  return Boolean(a) && a === b;
}

function sizedFilmCode(token) {
  for (const code of SIZED_FILM_CODES) {
    if (token === code) return code;
    const rest = token.slice(code.length);
    if (token.startsWith(code) && /^\d+$/.test(rest)) return code;
  }
  return token;
}

export function normalizeFilmType(value) {
  const raw = text(value);
  const cut = raw.includes('|||') ? raw.slice(0, raw.indexOf('|||')).trim() : raw;
  if (!cut || cut === '—' || cut === '-' || cut.toLowerCase() === UNKNOWN) return '';
  let token = cut.toUpperCase().replace(/\bFILM\b/g, '').replace(/[^A-Z0-9]/g, '');
  if (!token) return '';
  if (token.includes('PEARL') && token.includes('BOPP')) return 'PEARLBOPP';
  if (token.includes('MATTE') && token.includes('BOPP')) return 'MATTEBOPP';
  if (token.includes('MET') && token.includes('BOPP')) return 'METBOPP';
  if (token.includes('BOPP') || token.includes('OPP')) return 'BOPP';
  if (token.includes('MET') && token.includes('CPP')) return 'METCPP';
  if (token.includes('CPP')) return 'CPP';
  if (token.includes('METPET') || (token.includes('MET') && token.includes('PET'))) return 'METPET';
  if (token === 'PET' || token.includes('POLYESTER')) return 'PET';
  if (token.includes('LLDPE')) return 'LLDPE';
  if (token.includes('LDPE') || token === 'LD' || token.includes('NATURALLD')) return 'LDPE';
  if (token === 'PE' || token.includes('POLYETHYLENE')) return 'PE';
  if (token.includes('MGP')) return 'MGP';
  if (token.includes('NGP')) return 'NGP';
  if (token.includes('MATTA') || token === 'ATTA') return 'MATTA';
  if (token.includes('NMET')) return 'NMET';
  if (token.includes('MMET')) return 'MMET';
  if (token.includes('PVC')) return 'PVC';
  if (token.includes('FOIL') || token.includes('ALU')) return 'FOIL';
  if (token.includes('PAPER')) return 'PAPER';
  if (token.includes('NYLON') || token.includes('POLYAMIDE')) return 'NYLON';
  if (token.includes('CCPET') || (token.includes('COATED') && token.includes('PET'))) return 'CCPET';
  return sizedFilmCode(token);
}

export function densityForFilm(filmType, densities = FILM_DENSITY_BY_TYPE) {
  const token = normalizeFilmType(filmType);
  if (!token) return null;
  const table = densities && typeof densities === 'object' ? densities : FILM_DENSITY_BY_TYPE;
  if (Object.prototype.hasOwnProperty.call(table, token)) return table[token];
  return null;
}

/** Built-in densities, then System Settings names such as "Metalised BOPP" or "CCPET". */
export function mergeDensityTable(source) {
  const table = { ...FILM_DENSITY_BY_TYPE };
  if (!source || typeof source !== 'object' || Array.isArray(source)) return table;
  Object.entries(source).forEach(([key, value]) => {
    const token = normalizeFilmType(key);
    const number = finiteNumber(value);
    if (token && number !== null && number > 0) table[token] = number;
  });
  return table;
}

function positiveMeasure(value) {
  const number = finiteNumber(value);
  if (number === null || number <= 0) return null;
  return number;
}

function firstPositive(values) {
  for (const value of values) {
    const number = positiveMeasure(value);
    if (number !== null) return number;
  }
  return null;
}

function filmLabel(value) {
  const raw = text(value);
  if (!raw) return '';
  const cut = raw.includes('|||') ? raw.slice(0, raw.indexOf('|||')).trim() : raw;
  if (!cut || cut === '-' || cut === '—' || cut.toLowerCase() === UNKNOWN) return '';
  return cut;
}

function firstFilm(values) {
  for (const value of values) {
    const label = filmLabel(value);
    if (label) return label;
  }
  return '';
}

function matchInventoryRoll(roll, inventoryRolls) {
  const barcode = text(roll?.barcodeId || roll?.barcode).toLowerCase();
  if (!barcode) return null;
  return (inventoryRolls || []).find((row) => {
    const id = text(row?.barcodeId || row?.barcode || row?.id).toLowerCase();
    return Boolean(id) && id === barcode;
  }) || null;
}

function matchStockItem(roll, sourceRoll, inventory) {
  const id = text(
    roll?.itemId ||
    roll?.stockItemId ||
    roll?.item_id ||
    sourceRoll?.itemId ||
    sourceRoll?.stockItemId ||
    sourceRoll?.item_id
  );
  if (!id) return null;
  return (inventory || []).find((item) => (
    text(item?.id) === id || text(item?.itemCode || item?.item_code) === id
  )) || null;
}

/**
 * Density, micron and width for the meters-versus-kg check.
 * Order: the press roll, the inventory roll with the same barcode, the stock
 * item (by item id, never by the name blob), the job print layer, then the
 * density table for density only.
 */
export function resolveFilmFacts({ roll, sourceRoll, stockItem, jobSpec, densities } = {}) {
  const filmType = firstFilm([
    roll?.filmType,
    sourceRoll?.filmType,
    stockItem?.filmType,
    stockItem?.substrateOrGrade,
    jobSpec?.filmType
  ]);
  const micron = firstPositive([
    roll?.micron,
    sourceRoll?.micron,
    stockItem?.micron,
    jobSpec?.micron
  ]);
  const widthMm = firstPositive([
    roll?.widthMm,
    roll?.width_mm,
    sourceRoll?.widthMm,
    sourceRoll?.width_mm,
    stockItem?.widthMm,
    stockItem?.width_mm,
    jobSpec?.printWidthMm
  ]);
  const recordedDensity = firstPositive([
    roll?.density,
    sourceRoll?.density,
    stockItem?.density,
    jobSpec?.recordedDensity
  ]);
  const tableDensity = densityForFilm(filmType, densities);
  const density = recordedDensity !== null ? recordedDensity : tableDensity;
  const missing = [];
  if (density === null) missing.push('density');
  if (micron === null) missing.push('micron');
  if (widthMm === null) missing.push('width');
  return {
    filmType,
    micron,
    widthMm,
    density,
    missing,
    densitySource: recordedDensity !== null ? 'recorded' : (tableDensity !== null ? 'film-type' : 'unknown')
  };
}

/**
 * Layer used as the printing substrate. Today that is layers[0].
 * A future role: 'print' flag wins when one layer carries it.
 */
export function printingLayer(jobMaster) {
  const layers = Array.isArray(jobMaster?.layers) ? jobMaster.layers.filter(Boolean) : [];
  const flagged = layers.find((layer) => layer.role === 'print' || layer.isPrintLayer === true);
  return flagged || layers[0] || null;
}

export function recordedPrintWidthMm(jobMaster) {
  if (!jobMaster) return null;
  if (jobMaster.printWidthRecorded === false) return null;
  if (jobMaster.print_width_mm !== undefined && jobMaster.print_width_mm !== null && jobMaster.print_width_mm !== '') {
    return finiteNumber(jobMaster.print_width_mm);
  }
  if (jobMaster.printWidthRecorded === true || jobMaster.printWidthMm !== undefined) {
    return finiteNumber(jobMaster.printWidthMm);
  }
  return null;
}

export function printLayerSpec(jobMaster) {
  if (!jobMaster) return null;
  const layer = printingLayer(jobMaster);
  const filmType = text(layer?.filmType || layer?.film_type) || null;
  const micron = finiteNumber(layer?.micron);
  const printWidthMm = recordedPrintWidthMm(jobMaster);
  const wastagePct = finiteNumber(
    jobMaster.wastagePercentage ?? jobMaster.wastagePct ?? jobMaster.wastage_percentage
  );
  return {
    jobMasterId: jobMaster.id || null,
    jobCode: text(jobMaster.skuCode || jobMaster.sku_code || jobMaster.jobCode) || null,
    filmType,
    micron,
    printWidthMm,
    wastagePct,
    density: finiteNumber(layer?.density) ?? densityForFilm(filmType),
    recordedDensity: finiteNumber(layer?.density),
    laminateLayers: (Array.isArray(jobMaster.layers) ? jobMaster.layers : []).slice(1)
  };
}

function skuOf(row) {
  return text(row?.skuCode || row?.sku_code || row?.sku || row?.jobCode || row?.job_code);
}

export function resolveJobMaster({ order = null, record = null, jobMasters = [] } = {}) {
  const list = (Array.isArray(jobMasters) ? jobMasters : []).filter(Boolean);
  const storedId = text(
    record?.jobMasterId ||
    order?.jobMasterId ||
    order?.jobDetails?.jobMasterId ||
    record?.job_master_id
  );
  if (storedId) {
    const byId = list.filter((job) => text(job.id) === storedId);
    if (byId.length === 1) {
      return { status: 'linked', via: 'id', jobMaster: byId[0], message: '' };
    }
  }

  const sku = text(
    order?.skuCode ||
    order?.jobDetails?.skuCode ||
    record?.skuCode ||
    order?.jobCode ||
    order?.jobDetails?.jobCode ||
    record?.jobCode
  );
  if (sku) {
    const bySku = list.filter((job) => sameText(skuOf(job), sku));
    if (bySku.length === 1) {
      return { status: 'linked', via: 'sku', jobMaster: bySku[0], message: '' };
    }
    if (bySku.length > 1) {
      return { status: 'ambiguous', via: 'sku', jobMaster: null, message: JM_UNRESOLVED_LABEL };
    }
  }

  const name = text(order?.jobName || record?.jobName);
  if (name) {
    const byName = list.filter((job) => sameText(job.jobName || job.job_name, name));
    if (byName.length === 1) {
      return { status: 'linked', via: 'name', jobMaster: byName[0], message: '' };
    }
    if (byName.length > 1) {
      return { status: 'ambiguous', via: 'name', jobMaster: null, message: JM_UNRESOLVED_LABEL };
    }
  }

  return { status: 'missing', via: null, jobMaster: null, message: JM_UNRESOLVED_LABEL };
}

function recordedRole(roleOrUser) {
  const names = rawRoleNames(roleOrUser);
  return names.find((role) => FILM_OVERRIDE_ROLES.includes(role)) || names[0] || '';
}

export function canOverrideFilmType(roleOrUser) {
  return rawRoleNames(roleOrUser).some((role) => FILM_OVERRIDE_ROLES.includes(role));
}

export function mergeGuardrailLimits(overrides) {
  const next = { ...DEFAULT_GUARDRAIL_LIMITS };
  if (!overrides || typeof overrides !== 'object') return next;
  Object.keys(DEFAULT_GUARDRAIL_LIMITS).forEach((key) => {
    const number = finiteNumber(overrides[key]);
    if (number !== null) next[key] = number;
  });
  return next;
}

/**
 * kg = meters × width(m) × micron × density / 1000.
 * Width is millimetres. Density is g/cm³. Micron × density is g/m².
 */
export function expectedFilmKg({ meters, widthMm, micron, filmType, density, densities } = {}) {
  const meterValue = finiteNumber(meters);
  const width = finiteNumber(widthMm);
  const gauge = finiteNumber(micron);
  const recorded = finiteNumber(density);
  const resolved = recorded !== null && recorded > 0 ? recorded : densityForFilm(filmType, densities);
  if (meterValue === null || width === null || gauge === null || resolved === null) {
    return { kg: null, density: resolved, areaM2: null };
  }
  if (meterValue < 0 || width < 0 || gauge < 0 || resolved < 0) {
    return { kg: null, density: resolved, areaM2: null };
  }
  const areaM2 = meterValue * (width / 1000);
  const kg = (areaM2 * gauge * resolved) / 1000;
  return { kg: round2(kg), density: resolved, areaM2: round2(areaM2) };
}

export function trimKgForWiderRoll({ inputKg, inputWidthMm, printWidthMm } = {}) {
  const input = finiteNumber(inputKg);
  const inputWidth = finiteNumber(inputWidthMm);
  const printWidth = finiteNumber(printWidthMm);
  if (input === null || inputWidth === null || printWidth === null) return null;
  if (inputWidth <= printWidth || inputWidth <= 0 || input < 0) return 0;
  return round2(input * ((inputWidth - printWidth) / inputWidth));
}

function finding(rule, level, message, extra = {}) {
  return {
    rule,
    level,
    message,
    actual: extra.actual ?? null,
    expected: extra.expected ?? null,
    overrideAllowed: Boolean(extra.overrideAllowed),
    trimKg: extra.trimKg ?? null,
    nonBlocking: Boolean(extra.nonBlocking)
  };
}

function push(list, item) {
  if (item) list.push(item);
}

/**
 * Press speed versus the machine's rated speed. `enforce` follows
 * ENFORCE_PRESS_SPEED_CHECK. While it is false, every speed finding is a
 * non-blocking note.
 */
/**
 * Findings shown on the end-job confirmation screen.
 * A press-speed note is hidden while the speed check is off, and the heading
 * is omitted when this list is empty.
 */
export function visibleEndJobChecks(guardrail, enforceSpeed = ENFORCE_PRESS_SPEED_CHECK) {
  if (!guardrail) return [];
  const warnings = Array.isArray(guardrail.warnings) ? guardrail.warnings : [];
  return [
    ...(Array.isArray(guardrail.blocks) ? guardrail.blocks : []),
    ...(Array.isArray(guardrail.filmTypeBlocks) ? guardrail.filmTypeBlocks : []),
    ...warnings.filter((item) => enforceSpeed === true || item?.rule !== 'speed')
  ];
}

export function classifyPressSpeed({
  speed,
  rated,
  ratedKnown,
  defaultRatedSpeedMpm,
  enforce = ENFORCE_PRESS_SPEED_CHECK
} = {}) {
  const blocks = [];
  const warnings = [];
  const note = enforce !== true;
  if (!ratedKnown) {
    warnings.push(finding('speed', 'warn', `Machine rated speed is not set. The check uses the default ${defaultRatedSpeedMpm} m/min.`, {
      actual: round2(speed),
      expected: defaultRatedSpeedMpm,
      nonBlocking: note
    }));
  }
  if (speed > rated * 2) {
    const message = `Press speed ${round2(speed)} m/min is above twice the rated ${rated} m/min.`;
    if (enforce === true) {
      blocks.push(finding('speed', 'block', message, {
        actual: round2(speed),
        expected: rated
      }));
    } else {
      warnings.push(finding('speed', 'warn', message, {
        actual: round2(speed),
        expected: rated,
        nonBlocking: true
      }));
    }
  } else if (speed > rated) {
    warnings.push(finding('speed', 'warn', `Press speed ${round2(speed)} m/min is above the rated ${rated} m/min.`, {
      actual: round2(speed),
      expected: rated,
      nonBlocking: note
    }));
  }
  return { blocks, warnings };
}

function compareFilm(actualFilm, expectedFilm) {
  const actual = normalizeFilmType(actualFilm);
  const expected = normalizeFilmType(expectedFilm);
  if (!expected || !actual) return null;
  return actual === expected;
}

export function compareRollToSpec(roll, spec, limits = DEFAULT_GUARDRAIL_LIMITS) {
  const filmType = text(roll?.filmType);
  const micron = finiteNumber(roll?.micron);
  const width = finiteNumber(roll?.widthMm);
  const expectedFilm = spec?.filmType || null;
  const expectedMicron = finiteNumber(spec?.micron);
  const expectedWidth = finiteNumber(spec?.printWidthMm);
  const blocks = [];
  const warnings = [];
  const label = roll?.label || 'Input roll';

  if (!filmType || micron === null || width === null) {
    blocks.push(finding('blank-roll', 'block', `${label} is missing film type, micron, or width. Blank roll specs cannot be saved.`, {
      actual: [filmType || UNKNOWN, micron === null ? UNKNOWN : micron, width === null ? UNKNOWN : width].join(' / '),
      expected: 'film type, micron and width'
    }));
  }
  [micron, width, finiteNumber(roll?.consumedKg), finiteNumber(roll?.consumedWeightKg)].forEach((number) => {
    if (number !== null && number < 0) {
      blocks.push(finding('negative', 'block', `${label} has a negative value (${number}).`, { actual: number, expected: '>= 0' }));
    }
  });

  const filmMatch = compareFilm(filmType, expectedFilm);
  if (expectedFilm && filmType && filmMatch === false) {
    blocks.push(finding('film-type', 'block', `${label} film ${filmType} differs from the Job Master printing layer ${expectedFilm}.`, {
      actual: filmType,
      expected: expectedFilm,
      overrideAllowed: true
    }));
  } else if (!expectedFilm && filmType) {
    blocks.push(finding('film-type', 'block', `${label} cannot be checked because the Job Master film type is unknown.`, {
      actual: filmType,
      expected: UNKNOWN
    }));
  }

  if (micron !== null && expectedMicron !== null) {
    const delta = Math.abs(micron - expectedMicron);
    if (delta > limits.micronBlock) {
      blocks.push(finding('micron', 'block', `${label} micron ${micron} µ is more than ±${limits.micronBlock} µ from the Job Master ${expectedMicron} µ.`, {
        actual: micron,
        expected: expectedMicron
      }));
    } else if (delta > limits.micronWarn) {
      warnings.push(finding('micron', 'warn', `${label} micron ${micron} µ is more than ±${limits.micronWarn} µ from the Job Master ${expectedMicron} µ.`, {
        actual: micron,
        expected: expectedMicron
      }));
    }
  } else if (micron !== null && expectedMicron === null) {
    blocks.push(finding('micron', 'block', `${label} micron cannot be checked because the Job Master micron is unknown.`, {
      actual: micron,
      expected: UNKNOWN
    }));
  }

  let widthLevel = 'ok';
  const consumed = finiteNumber(roll?.consumedKg ?? roll?.consumedWeightKg);
  const trimKg = trimKgForWiderRoll({ inputKg: consumed, inputWidthMm: width, printWidthMm: expectedWidth });
  if (width !== null && expectedWidth === null) {
    widthLevel = 'block';
    blocks.push(finding('width', 'block', `${label} width cannot be checked because the Job Master print width is unknown.`, {
      actual: width,
      expected: UNKNOWN
    }));
  } else if (width !== null && expectedWidth !== null) {
    const widerBy = width - expectedWidth;
    if (widerBy < 0) {
      widthLevel = 'block';
      blocks.push(finding('width', 'block', `${label} width ${width} mm is narrower than the Job Master print width ${expectedWidth} mm.`, {
        actual: width,
        expected: expectedWidth
      }));
    } else if (widerBy > limits.widthWiderWarnMm) {
      widthLevel = 'warn';
      warnings.push(finding('width', 'warn', `${label} width ${width} mm is more than ${limits.widthWiderWarnMm} mm wider than ${expectedWidth} mm. Trim is ${trimKg === null ? UNKNOWN : `${trimKg} kg`}.`, {
        actual: width,
        expected: expectedWidth,
        trimKg
      }));
    }
  }

  return {
    filmMatch,
    micron,
    width,
    expectedFilm,
    expectedMicron,
    expectedWidth,
    widthLevel,
    trimKg,
    blocks,
    warnings
  };
}

function percentGap(actual, expected) {
  if (expected === null || expected === 0 || actual === null) return null;
  return Math.abs(actual - expected) / Math.abs(expected) * 100;
}

function negativeFindings(entry) {
  const fields = [
    ['Meters', entry.meters],
    ['Printed output kg', entry.printedOutputKg],
    ['Print input kg', entry.printInputKg],
    ['Duration minutes', entry.durationMinutes],
    ['Printing scrap kg', entry.printingScrapKg],
    ['Order quantity kg', entry.orderQtyKg],
    ['Quantity kg', entry.quantityKg],
    ['Good output kg', entry.goodKg],
    ['Total scrap kg', entry.scrapKg],
    ['Lamination output kg', entry.lamination?.outputKg],
    ['Lamination substrate kg', entry.lamination?.substrateKg],
    ['Lamination adhesive kg', entry.lamination?.adhesiveKg],
    ['Lamination scrap kg', entry.lamination?.scrapKg],
    ['Pouching kg', entry.pouchingKg],
    ['Pouching pcs', entry.pouchingPcs],
    ['Zipper kg', entry.zipperKg],
    ['Zipper m', entry.zipperM]
  ];
  return fields
    .map(([label, value]) => {
      const number = finiteNumber(value);
      if (number !== null && number < 0) {
        return finding('negative', 'block', `${label} is negative (${number}).`, { actual: number, expected: '>= 0' });
      }
      return null;
    })
    .filter(Boolean);
}

function rollList(entry, context) {
  const rolls = Array.isArray(entry.inputRolls) ? entry.inputRolls : [];
  return rolls.filter((roll) => {
    if (!roll) return false;
    if (context === 'end-press') return true;
    const consumed = finiteNumber(roll.consumedKg ?? roll.consumedWeightKg);
    const hasSpec = text(roll.filmType) || finiteNumber(roll.micron) !== null || finiteNumber(roll.widthMm) !== null;
    const hasId = text(roll.barcodeId || roll.barcode);
    return (consumed !== null && consumed > 0) || hasSpec || hasId;
  });
}

export function dispatchReadyKg(record = {}) {
  const dispatch = finiteNumber(record.qtyDispatch ?? record.qty_dispatch);
  if (dispatch !== null && dispatch > 0) return round2(dispatch);
  const pouchKg = finiteNumber(record.qtyPouching ?? record.qty_pouching);
  if (pouchKg !== null && pouchKg > 0) return round2(pouchKg);
  const slit = finiteNumber(record.qtySlitting ?? record.qty_slitting);
  if (slit !== null && slit > 0) return round2(slit);
  return 0;
}

/**
 * Dispatch, pouching kg, then slitting, when one of those was entered (> 0).
 * If none of them is present, keep the stored net usable value, including a
 * stored 0. A new record with no stored net stays null. Printing output is
 * never copied in, and a missing later stage is never written as 0.
 * deriveNetFromStages does not change this.
 */
export function netUsableForSave(record = {}) {
  const dispatch = finiteNumber(record.qtyDispatch ?? record.qty_dispatch);
  if (dispatch !== null && dispatch > 0) return round2(dispatch);
  const pouchKg = finiteNumber(record.qtyPouching ?? record.qty_pouching);
  if (pouchKg !== null && pouchKg > 0) return round2(pouchKg);
  const slit = finiteNumber(record.qtySlitting ?? record.qty_slitting);
  if (slit !== null && slit > 0) return round2(slit);
  const stored = finiteNumber(record.netUsableKg ?? record.net_usable_kg);
  if (stored !== null && stored >= 0) return round2(stored);
  return null;
}

export function sumSfgScrapKg(logs) {
  const totals = Object.fromEntries(SCRAP_KEYS.map((key) => [key, 0]));
  (Array.isArray(logs) ? logs : []).forEach((log) => {
    if (String(log?.status || '').trim().toLowerCase() === 'reverted' || log?.revertedAt) return;
    const breakdown = log?.scrapBreakdown || {};
    SCRAP_KEYS.forEach((key) => {
      const number = finiteNumber(breakdown[key]);
      if (number !== null && number > 0) totals[key] += number;
    });
  });
  SCRAP_KEYS.forEach((key) => {
    totals[key] = round2(totals[key]);
  });
  totals.total = round2(SCRAP_KEYS.reduce((sum, key) => sum + totals[key], 0));
  return totals;
}

/** Copy SFG-log scrap into empty stage fields. Does not add scrap that is already on the record. */
export function rollSfgScrapIntoRecord(record = {}) {
  const fromLogs = sumSfgScrapKg(record.sfgConsumptions);
  const next = { ...record };
  SCRAP_KEYS.forEach((key) => {
    const current = finiteNumber(record[key]);
    if ((current === null || current === 0) && fromLogs[key] > 0) next[key] = fromLogs[key];
  });
  const total = round2(SCRAP_KEYS.reduce((sum, key) => sum + (finiteNumber(next[key]) || 0), 0));
  next.totalScrapQtyKg = total;
  next.totalWastageKg = total;
  return next;
}

function layerSpecForRoll(roll, spec) {
  const index = finiteNumber(roll?.layerIndex);
  if (index !== null && index > 0 && spec?.laminateLayers?.[index - 1]) {
    const layer = spec.laminateLayers[index - 1];
    return {
      ...spec,
      filmType: text(layer.filmType || layer.film_type) || null,
      micron: finiteNumber(layer.micron),
      density: densityForFilm(layer.filmType || layer.film_type)
    };
  }
  return spec;
}

export function validateProductionEntry({
  context = 'record-form',
  order = null,
  jobMasters = [],
  entry = {},
  limits: limitOverrides = null,
  role = '',
  inventory = [],
  inventoryRolls = [],
  densities = null
} = {}) {
  const limits = mergeGuardrailLimits(limitOverrides);
  const densityTable = mergeDensityTable(densities);
  const resolution = resolveJobMaster({ order, record: entry, jobMasters });
  const spec = printLayerSpec(resolution.jobMaster);
  const blocks = [];
  const warnings = [];

  if (!text(entry.orderId || order?.id)) {
    blocks.push(finding('order', 'block', 'A production record needs an order. Saving without an order is blocked.', {
      actual: null,
      expected: 'order id'
    }));
  }
  if (resolution.status !== 'linked') {
    blocks.push(finding('job-master', 'block', `${JM_UNRESOLVED_LABEL}. Saving is blocked until this order matches one Job Master by id, SKU, or a unique job name.`, {
      actual: resolution.status,
      expected: 'one Job Master'
    }));
  }

  ['machineName', 'operatorName', 'shift'].forEach((key) => {
    if (!text(entry[key])) {
      const label = key === 'machineName' ? 'Machine' : key === 'operatorName' ? 'Operator' : 'Shift';
      blocks.push(finding('identity', 'block', `${label} is required.`, { actual: null, expected: label }));
    }
  });

  negativeFindings(entry).forEach((item) => blocks.push(item));

  const rolls = rollList(entry, context);
  if ((context === 'end-press' || context === 'record-form') && rolls.length === 0 && finiteNumber(entry.printInputKg) > 0) {
    blocks.push(finding('blank-roll', 'block', 'Print input has no roll specs.', { actual: UNKNOWN, expected: 'film type, micron and width' }));
  }
  rolls.forEach((roll, index) => {
    const compared = compareRollToSpec({ ...roll, label: roll.label || `Roll ${index + 1}` }, layerSpecForRoll(roll, spec), limits);
    compared.blocks.forEach((item) => blocks.push(item));
    compared.warnings.forEach((item) => warnings.push(item));
  });

  if (context === 'end-press' && (entry.requireBarcode || (Array.isArray(inventoryRolls) && inventoryRolls.length > 0))) {
    rolls.forEach((roll, index) => {
      const barcode = String(roll?.barcodeId || roll?.barcode || '').trim();
      const num = index + 1;
      if (!barcode) {
        blocks.push(finding('barcode-required', 'block', `Input Roll #${num}: Barcode ID is mandatory. Please scan the roll barcode.`, { actual: null, expected: 'Barcode ID' }));
      } else if (Array.isArray(inventoryRolls) && inventoryRolls.length > 0) {
        const cleanLower = barcode.toLowerCase();
        const matched = inventoryRolls.find((r) =>
          (r.barcodeId && String(r.barcodeId).trim().toLowerCase() === cleanLower) ||
          (r.id && String(r.id).trim().toLowerCase() === cleanLower)
        );
        if (!matched) {
          blocks.push(finding('barcode-not-found', 'block', `Input Roll #${num}: Barcode "${barcode}" was not found in inventory stock.`, { actual: barcode, expected: 'Valid inventory barcode' }));
        } else {
          const availW = finiteNumber(matched.availableWeightKg ?? matched.netWeightKg);
          const consW = finiteNumber(roll.consumedKg ?? roll.consumedWeightKg);
          if (availW !== null && availW > 0 && consW !== null && consW > availW + 0.05) {
            blocks.push(finding('consumed-exceeds-stock', 'block', `Input Roll #${num} (${barcode}): Consumed weight (${consW} kg) exceeds available stock weight (${availW} kg).`, { actual: consW, expected: `<= ${availW} kg` }));
          }
        }
      }
      const consW = finiteNumber(roll?.consumedKg ?? roll?.consumedWeightKg);
      const initW = finiteNumber(roll?.initialKg ?? roll?.initialWeightKg);
      if (consW === null || consW <= 0) {
        blocks.push(finding('consumed-weight', 'block', `Input Roll #${num}: Consumed weight must be greater than 0 kg.`, { actual: consW, expected: '> 0 kg' }));
      } else if (initW !== null && initW > 0 && consW > initW + 0.05) {
        blocks.push(finding('consumed-exceeds-initial', 'block', `Input Roll #${num}: Consumed weight (${consW} kg) cannot exceed initial roll weight (${initW} kg).`, { actual: consW, expected: `<= ${initW} kg` }));
      }
    });
  }

  if (context === 'sfg-fg') {
    const outputRolls = Array.isArray(entry.outputRolls) ? entry.outputRolls : [];
    outputRolls.forEach((roll, index) => {
      const compared = compareRollToSpec({ ...roll, label: roll.label || `Output roll ${index + 1}` }, spec, limits);
      compared.blocks.forEach((item) => blocks.push(item));
      compared.warnings.forEach((item) => warnings.push(item));
      const net = finiteNumber(roll?.netWeightKg);
      const rollMeters = finiteNumber(roll?.lengthMeters);
      if (!(net > 0) || !(rollMeters > 0)) return;
      const expected = expectedFilmKg({
        meters: rollMeters,
        widthMm: finiteNumber(roll.widthMm) ?? finiteNumber(entry.widthMm),
        micron: finiteNumber(roll.micron) ?? finiteNumber(entry.micron),
        filmType: roll.filmType || entry.filmType,
        density: finiteNumber(entry.filmDensity),
        densities: densityTable
      });
      if (expected.kg === null) return;
      const gap = percentGap(net, expected.kg);
      const label = roll.barcodeId || `Output roll ${index + 1}`;
      if (gap > limits.metersKgBlockPct) {
        blocks.push(finding('meters-kg', 'block', `${label}: ${net} kg at ${rollMeters} m differs from the film estimate ${expected.kg} kg by ${round2(gap)}% (block above ${limits.metersKgBlockPct}%).`, {
          actual: net,
          expected: expected.kg
        }));
      } else if (gap > limits.metersKgWarnPct) {
        warnings.push(finding('meters-kg', 'warn', `${label}: ${net} kg at ${rollMeters} m differs from the film estimate ${expected.kg} kg by ${round2(gap)}% (warn above ${limits.metersKgWarnPct}%).`, {
          actual: net,
          expected: expected.kg
        }));
      }
    });
    if (outputRolls.length === 0) {
      const loose = compareRollToSpec({
        label: 'Output',
        filmType: entry.filmType,
        micron: entry.micron,
        widthMm: entry.widthMm
      }, spec, limits);
      loose.blocks.forEach((item) => blocks.push(item));
      loose.warnings.forEach((item) => warnings.push(item));
    }
  }

  const meters = finiteNumber(entry.meters);
  const consumed = finiteNumber(entry.printInputKg);
  const primaryRoll = rolls.reduce((heaviest, roll) => {
    const kg = finiteNumber(roll?.consumedKg ?? roll?.consumedWeightKg) || 0;
    const best = finiteNumber(heaviest?.consumedKg ?? heaviest?.consumedWeightKg) || 0;
    return kg >= best ? roll : heaviest;
  }, rolls[0] || null);
  if (meters !== null && meters > 0 && consumed !== null && consumed > 0 && primaryRoll) {
    const sourceRoll = matchInventoryRoll(primaryRoll, inventoryRolls);
    const stockItem = matchStockItem(primaryRoll, sourceRoll, inventory);
    const facts = resolveFilmFacts({
      roll: primaryRoll,
      sourceRoll,
      stockItem,
      jobSpec: spec,
      densities: densityTable
    });
    const expected = expectedFilmKg({
      meters,
      widthMm: facts.widthMm,
      micron: facts.micron,
      filmType: facts.filmType,
      density: facts.density,
      densities: densityTable
    });
    if (expected.kg === null) {
      const missing = facts.missing.length ? facts.missing.join(', ') : 'density, micron, or width';
      warnings.push(finding('meters-kg', 'warn', `Meters were not checked against kg because ${missing} is unknown. The press run can still be saved.`, {
        actual: consumed,
        expected: UNKNOWN,
        nonBlocking: true
      }));
    } else {
      const gap = percentGap(consumed, expected.kg);
      if (gap > limits.metersKgBlockPct) {
        blocks.push(finding('meters-kg', 'block', `Consumed ${consumed} kg differs from the meters estimate ${expected.kg} kg by ${round2(gap)}% (block above ${limits.metersKgBlockPct}%).`, {
          actual: consumed,
          expected: expected.kg
        }));
      } else if (gap > limits.metersKgWarnPct) {
        warnings.push(finding('meters-kg', 'warn', `Consumed ${consumed} kg differs from the meters estimate ${expected.kg} kg by ${round2(gap)}% (warn above ${limits.metersKgWarnPct}%).`, {
          actual: consumed,
          expected: expected.kg
        }));
      }
    }
  }

  const duration = finiteNumber(entry.durationMinutes);
  if (meters !== null && meters > 0 && duration !== null && duration > 0) {
    const speed = meters / duration;
    const configured = finiteNumber(entry.ratedSpeedMpm);
    const ratedKnown = entry.ratedSpeedConfigured === true && configured !== null && configured > 0;
    const rated = ratedKnown ? configured : limits.defaultRatedSpeedMpm;
    const speedCheck = classifyPressSpeed({
      speed,
      rated,
      ratedKnown,
      defaultRatedSpeedMpm: limits.defaultRatedSpeedMpm
    });
    speedCheck.blocks.forEach((item) => blocks.push(item));
    speedCheck.warnings.forEach((item) => warnings.push(item));
  }

  const outputKg = finiteNumber(entry.printedOutputKg);
  const scrapKg = finiteNumber(entry.printingScrapKg) || 0;
  if (outputKg !== null && consumed !== null && consumed > 0) {
    const widthForArea = finiteNumber(spec?.printWidthMm ?? primaryRoll?.widthMm);
    const trim = trimKgForWiderRoll({
      inputKg: consumed,
      inputWidthMm: primaryRoll?.widthMm,
      printWidthMm: widthForArea
    }) || 0;
    const effectiveInput = consumed - trim;
    const inkKg = outputKg + scrapKg - effectiveInput;
    const area = meters !== null && meters > 0 && widthForArea
      ? meters * (widthForArea / 1000)
      : null;
    const gsm = area ? (inkKg * 1000) / area : null;
    if (outputKg + scrapKg < effectiveInput && scrapKg === 0) {
      blocks.push(finding('ink-gain', 'block', `Print output ${outputKg} kg is below the substrate ${round2(effectiveInput)} kg and scrap is zero.`, {
        actual: round2(inkKg),
        expected: 'ink gain with scrap, or output at least the substrate'
      }));
    }
    if (gsm !== null && gsm > limits.inkGainBlockGsm) {
      blocks.push(finding('ink-gain', 'block', `Printing ink gain ${round2(gsm)} g/m² is above ${limits.inkGainBlockGsm} g/m².`, {
        actual: round2(gsm),
        expected: `<= ${limits.inkGainBlockGsm}`
      }));
    } else if (gsm !== null && (gsm < 0 || gsm > limits.inkGainWarnGsm)) {
      warnings.push(finding('ink-gain', 'warn', `Printing ink gain ${round2(gsm)} g/m² is outside 0 to ${limits.inkGainWarnGsm} g/m².`, {
        actual: round2(gsm),
        expected: `0–${limits.inkGainWarnGsm}`
      }));
    }
  }

  const lam = entry.lamination;
  if (lam && (finiteNumber(lam.outputKg) !== null || finiteNumber(lam.substrateKg) !== null)) {
    const printed = finiteNumber(lam.printedKg) || 0;
    const substrate = finiteNumber(lam.substrateKg) || 0;
    const adhesive = finiteNumber(lam.adhesiveKg) || 0;
    const lamOut = finiteNumber(lam.outputKg);
    const lamScrap = finiteNumber(lam.scrapKg) || 0;
    const lamIn = printed + substrate + adhesive;
    if (lamOut === null || lamIn <= 0) {
      blocks.push(finding('lamination', 'block', 'Lamination mass balance needs an output and the printed, substrate, and adhesive inputs.', {
        actual: lamOut,
        expected: 'inputs and output'
      }));
    } else {
      const balance = lamOut + lamScrap;
      const gap = percentGap(balance, lamIn);
      if (gap > limits.laminationBlockPct) {
        blocks.push(finding('lamination', 'block', `Lamination output plus scrap ${round2(balance)} kg differs from inputs ${round2(lamIn)} kg by ${round2(gap)}% (block above ${limits.laminationBlockPct}%).`, {
          actual: round2(balance),
          expected: round2(lamIn)
        }));
      } else if (gap > limits.laminationWarnPct) {
        warnings.push(finding('lamination', 'warn', `Lamination output plus scrap ${round2(balance)} kg differs from inputs ${round2(lamIn)} kg by ${round2(gap)}% (warn above ${limits.laminationWarnPct}%).`, {
          actual: round2(balance),
          expected: round2(lamIn)
        }));
      }
    }
  }

  const orderQty = finiteNumber(entry.orderQtyKg ?? order?.orderQtyKg);
  const quantity = finiteNumber(entry.quantityKg);
  if (orderQty !== null && orderQty > 0 && quantity !== null && quantity > 0) {
    const warnAt = orderQty * (1 + limits.quantityWarnPct / 100);
    const blockAt = orderQty * limits.quantityBlockFactor;
    if (quantity > blockAt) {
      blocks.push(finding('quantity', 'block', `Quantity ${quantity} kg is above ${limits.quantityBlockFactor}× the order ${orderQty} kg.`, {
        actual: quantity,
        expected: orderQty
      }));
    } else if (quantity > warnAt) {
      warnings.push(finding('quantity', 'warn', `Quantity ${quantity} kg is above the order ${orderQty} kg by more than ${limits.quantityWarnPct}%.`, {
        actual: quantity,
        expected: orderQty
      }));
    }
  }

  // Entry-time wastage blocks and warnings were removed in PR-2; stage wastage allowances are evaluated post-save.

  const targetMeters = finiteNumber(entry.targetMeters);
  if (context === 'end-press' && targetMeters !== null && targetMeters > 0 && meters !== null && meters < targetMeters) {
    warnings.push(finding('meters-target', 'warn', `Actual meters ${meters} are below the target ${targetMeters}. This is a warning and needs a reason. The operator does not have to type the target.`, {
      actual: meters,
      expected: targetMeters
    }));
  }

  const filmBlocks = blocks.filter((item) => item.rule === 'film-type' && item.overrideAllowed);
  const hardBlocks = blocks.filter((item) => !(item.rule === 'film-type' && item.overrideAllowed));

  return {
    context,
    limits,
    resolution,
    spec,
    blocks: hardBlocks,
    filmTypeBlocks: filmBlocks,
    warnings,
    findings: [...hardBlocks, ...filmBlocks, ...warnings]
  };
}

export function decideGuardrailSave(result, { role = '', warningReason = '', filmTypeOverrideReason = '', overrideBy = '' } = {}) {
  const hard = result?.blocks || [];
  const film = result?.filmTypeBlocks || [];
  const warnings = result?.warnings || [];
  const reason = text(warningReason);
  const filmReason = text(filmTypeOverrideReason);
  const messages = [];

  if (hard.length) {
    messages.push(...hard.map((item) => item.message));
  }
  let filmOverride = null;
  if (film.length) {
    if (!canOverrideFilmType(role) || !filmReason) {
      messages.push(...film.map((item) => item.message));
      if (!canOverrideFilmType(role)) {
        messages.push('Film type can be overridden only by an Admin, Plant Manager, or Production Manager, with a reason.');
      } else {
        messages.push('Film type differs from the Job Master. A supervisor reason is required.');
      }
    } else {
      filmOverride = {
        reason: filmReason,
        by: text(overrideBy) || recordedRole(role),
        role: recordedRole(role),
        findings: film
      };
    }
  }
  const gatingWarnings = warnings.filter((item) => !item.nonBlocking);
  if (gatingWarnings.length && !reason) {
    messages.push('A warning needs a typed reason before this record can be saved.');
    gatingWarnings.forEach((item) => messages.push(item.message));
  }

  const spec = result?.spec;
  const resolution = result?.resolution;
  return {
    ok: messages.length === 0,
    messages,
    fields: {
      jobMasterId: resolution?.status === 'linked' ? (spec?.jobMasterId || resolution.jobMaster?.id || null) : null,
      jobCode: spec?.jobCode || null,
      printFilmType: spec?.filmType || null,
      printMicron: spec?.micron ?? null,
      printWidthMm: spec?.printWidthMm ?? null,
      guardrailWarningReason: warnings.length ? reason : '',
      guardrailWarnings: warnings,
      filmTypeOverrideReason: filmOverride ? filmOverride.reason : '',
      filmTypeOverrideBy: filmOverride ? filmOverride.by : '',
      filmTypeOverrideRole: filmOverride ? filmOverride.role : ''
    }
  };
}

export function applyGuardrailFields(record, decision) {
  const fields = decision?.fields || {};
  return {
    ...record,
    jobMasterId: fields.jobMasterId || record.jobMasterId || null,
    jobCode: fields.jobCode || record.jobCode || '',
    printFilmType: fields.printFilmType ?? null,
    printMicron: fields.printMicron ?? null,
    printWidthMm: fields.printWidthMm ?? null,
    micron: fields.printMicron ?? record.micron ?? null,
    guardrailWarningReason: fields.guardrailWarningReason || '',
    guardrailWarnings: fields.guardrailWarnings || [],
    filmTypeOverrideReason: fields.filmTypeOverrideReason || '',
    filmTypeOverrideBy: fields.filmTypeOverrideBy || '',
    filmTypeOverrideRole: fields.filmTypeOverrideRole || '',
    netUsableKg: netUsableForSave(record)
  };
}

export function substrateMatchSummary({ order = null, record = null, jobMasters = [], limits } = {}) {
  const resolution = resolveJobMaster({ order, record, jobMasters });
  const liveSpec = printLayerSpec(resolution.jobMaster);
  const savedSpec = (record?.printFilmType || record?.printMicron || record?.printWidthMm)
    ? {
      jobMasterId: record.jobMasterId || null,
      jobCode: record.jobCode || null,
      filmType: text(record.printFilmType) || null,
      micron: finiteNumber(record.printMicron),
      printWidthMm: finiteNumber(record.printWidthMm),
      wastagePct: null,
      density: densityForFilm(record.printFilmType),
      laminateLayers: liveSpec?.laminateLayers || []
    }
    : null;
  const spec = liveSpec || savedSpec;
  const rolls = Array.isArray(record?.inputRollsList) ? record.inputRollsList : [];
  const mergedLimits = mergeGuardrailLimits(limits);
  const rows = rolls.map((roll, index) => {
    const compared = compareRollToSpec({
      ...roll,
      consumedKg: roll.consumedWeightKg,
      label: `Roll ${index + 1}`
    }, spec, mergedLimits);
    const failed = compared.blocks.length > 0;
    const warned = compared.warnings.length > 0;
    return {
      index,
      filmType: text(roll.filmType) || UNKNOWN,
      micron: finiteNumber(roll.micron),
      widthMm: finiteNumber(roll.widthMm),
      filmPass: compared.filmMatch,
      micronLevel: compared.blocks.some((item) => item.rule === 'micron' || item.rule === 'blank-roll')
        ? 'fail'
        : compared.warnings.some((item) => item.rule === 'micron') ? 'warn' : (compared.micron === null ? 'fail' : 'pass'),
      widthLevel: compared.widthLevel === 'block' ? 'fail' : compared.widthLevel === 'warn' ? 'warn' : (compared.width === null ? 'fail' : 'pass'),
      trimKg: compared.trimKg,
      status: failed ? 'fail' : warned ? 'warn' : 'pass',
      messages: [...compared.blocks, ...compared.warnings].map((item) => item.message)
    };
  });
  const specLabel = !spec
    ? JM_UNRESOLVED_LABEL
    : [
      spec.filmType || UNKNOWN,
      spec.micron === null ? `${UNKNOWN} µ` : `${spec.micron} µ`,
      spec.printWidthMm === null ? `${UNKNOWN} mm` : `${spec.printWidthMm} mm`
    ].join(' / ');
  return { resolution, spec, specLabel, rows };
}
