/**
 * Factory wastage allowances (Settings -> Wastage allowances) and Job Master
 * Reverse vs Surface printing helpers.
 *
 * Stored in system_settings under key `wastage_allowances`:
 * - Only Admin can edit wastage allowances (enforced in UI and by DB trigger).
 * - Operators (Printing Operator, Shop Floor Operator) cannot read allowances
 *   (enforced in UI and by RLS via private.can_read_setting).
 * - Each production stage has a required defaultPct and optional separate
 *   reversePct / surfacePct overrides.
 * - Reverse vs Surface uses the existing `printing` field on Job Master.
 */

import { assignedRolesOf, userHasAnyRole } from '../assignedRoles.js';
import { isAdminRole } from './orderAutoClose.js';

export const WASTAGE_ALLOWANCES_SETTING = 'wastage_allowances';
export const WASTAGE_ALLOWANCE_MAX_PCT = 100;

export const ALLOWANCE_VIEWER_ROLES = ['Admin', 'Plant Manager', 'Production Manager'];
export const ALLOWANCE_HIDDEN_ROLES = ['Printing Operator', 'Shop Floor Operator', 'Lamination Operator', 'Store Manager'];

export const WASTAGE_ALLOWANCE_STAGES = [
  {
    key: 'printing',
    label: 'Printing',
    wasteMeterColumn: 'printing_waste_meters',
    defaultPct: 3,
    description: 'Plain setting, printing, and trim waste during rotogravure printing.'
  },
  {
    key: 'laminationL1',
    label: 'Lamination (Pass 1)',
    wasteMeterColumn: 'lamination_waste_meters_l1',
    defaultPct: 2,
    description: 'Plain substrate and laminate waste on Pass 1 lamination.'
  },
  {
    key: 'laminationL2',
    label: 'Lamination (Pass 2)',
    wasteMeterColumn: 'lamination_waste_meters_l2',
    defaultPct: 2,
    description: 'Plain substrate and laminate waste on Pass 2 lamination.'
  },
  {
    key: 'slitting',
    label: 'Slitting & Rewinding',
    wasteMeterColumn: 'slitting_waste_meters',
    defaultPct: 2,
    description: 'Edge trim and slitter setting waste during slitting & rewinding.'
  },
  {
    key: 'pouching',
    label: 'Pouching / Bag Making',
    wasteMeterColumn: 'pouching_waste_meters',
    defaultPct: 3,
    description: 'Pouching setup, sealing, and running scrap.'
  },
  {
    key: 'overall',
    label: 'Overall Job Total',
    wasteMeterColumn: null,
    defaultPct: 5,
    description: 'Total job wastage allowance across all stages.'
  }
];

export const JOB_PRINTING_OPTIONS = ['Reverse', 'Surface'];

export const DEFAULT_WASTAGE_ALLOWANCES = WASTAGE_ALLOWANCE_STAGES.reduce((acc, stage) => {
  acc[stage.key] = {
    defaultPct: stage.defaultPct,
    reversePct: null,
    surfacePct: null
  };
  return acc;
}, {});

function cloneDefaults() {
  return WASTAGE_ALLOWANCE_STAGES.reduce((acc, stage) => {
    acc[stage.key] = {
      defaultPct: stage.defaultPct,
      reversePct: null,
      surfacePct: null
    };
    return acc;
  }, {});
}

function parseAllowancePct(value) {
  if (value === null || value === undefined) return { blank: true, value: null, valid: true };
  if (typeof value === 'string' && value.trim() === '') return { blank: true, value: null, valid: true };
  if (typeof value === 'boolean') return { blank: false, value: null, valid: false };
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > WASTAGE_ALLOWANCE_MAX_PCT) {
    return { blank: false, value: null, valid: false };
  }
  return { blank: false, value: Math.round(num * 100) / 100, valid: true };
}

/**
 * Admin, Plant Manager, and Production Manager may view wastage allowances.
 * Operators and Store cannot read or view allowances
 * (enforced in UI, reports, and DB RLS via private.can_read_setting).
 */
export function canSeeWastageAllowances(user) {
  if (!user) return false;
  return userHasAnyRole(user, ALLOWANCE_VIEWER_ROLES);
}

export function canEditWastageAllowances(user) {
  return isAdminRole(user);
}

/**
 * Normalizes a Job Master printing value to 'reverse', 'surface', or null.
 */
export function normalizePrintingMode(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return null;
  if (raw.includes('surface')) return 'surface';
  if (raw.includes('reverse')) return 'reverse';
  return null;
}

/**
 * Canonical stored label on Job Master ('Reverse', 'Surface', or '' if missing).
 */
export function canonicalJobPrinting(value) {
  const mode = normalizePrintingMode(value);
  if (mode === 'surface') return 'Surface';
  if (mode === 'reverse') return 'Reverse';
  return '';
}

/**
 * Resolves the Job Master printing value without letting legacy printing_process
 * column default ('Rotogravure Reverse') overwrite an explicit `printing` value.
 */
export function resolveJobMasterPrinting(row = {}, pressMarks = {}) {
  const explicit = String(row?.printing || pressMarks?.printing || '').trim();
  if (explicit) return canonicalJobPrinting(explicit) || explicit;
  const legacy = String(row?.printing_process || row?.printingProcess || '').trim();
  if (legacy) return canonicalJobPrinting(legacy) || legacy;
  return '';
}

/**
 * Coerces a persisted or draft wastage_allowances value into the canonical shape.
 */
export function normalizeWastageAllowances(raw) {
  const defaults = cloneDefaults();
  if (!raw) return defaults;
  let parsed = raw;
  if (typeof parsed === 'string') {
    const trimmed = parsed.trim();
    if (!trimmed) return defaults;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return defaults;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return defaults;
  }

  for (const stage of WASTAGE_ALLOWANCE_STAGES) {
    const entry = parsed[stage.key];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;

    const defRaw = entry.defaultPct ?? entry.default ?? entry.pct;
    const defParsed = parseAllowancePct(defRaw);
    const revParsed = parseAllowancePct(entry.reversePct ?? entry.reverse);
    const surfParsed = parseAllowancePct(entry.surfacePct ?? entry.surface);

    defaults[stage.key] = {
      defaultPct: (!defParsed.blank && defParsed.valid) ? defParsed.value : stage.defaultPct,
      reversePct: (!revParsed.blank && revParsed.valid) ? revParsed.value : null,
      surfacePct: (!surfParsed.blank && surfParsed.valid) ? surfParsed.value : null
    };
  }
  return defaults;
}

/**
 * Validates Admin form inputs before saving wastage allowances.
 */
export function validateWastageAllowances(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const errors = [];
  const normalized = {};

  for (const stage of WASTAGE_ALLOWANCE_STAGES) {
    const entry = source[stage.key] || {};
    const defParsed = parseAllowancePct(entry.defaultPct ?? entry.default);
    const revParsed = parseAllowancePct(entry.reversePct ?? entry.reverse);
    const surfParsed = parseAllowancePct(entry.surfacePct ?? entry.surface);

    if (defParsed.blank || !defParsed.valid) {
      errors.push(`${stage.label}: Default allowance (%) must be between 0 and ${WASTAGE_ALLOWANCE_MAX_PCT}.`);
    }
    if (!revParsed.blank && !revParsed.valid) {
      errors.push(`${stage.label}: Reverse override (%) must be blank or between 0 and ${WASTAGE_ALLOWANCE_MAX_PCT}.`);
    }
    if (!surfParsed.blank && !surfParsed.valid) {
      errors.push(`${stage.label}: Surface override (%) must be blank or between 0 and ${WASTAGE_ALLOWANCE_MAX_PCT}.`);
    }

    normalized[stage.key] = {
      defaultPct: (!defParsed.blank && defParsed.valid) ? defParsed.value : stage.defaultPct,
      reversePct: (!revParsed.blank && revParsed.valid) ? revParsed.value : null,
      surfacePct: (!surfParsed.blank && surfParsed.valid) ? surfParsed.value : null
    };
  }

  return {
    valid: errors.length === 0,
    errors,
    normalized
  };
}

/**
 * Resolves the effective allowance % for a stage and job/printing type.
 */
export function resolveStageAllowance(allowances, stageKey, jobOrPrinting = null) {
  const normalized = normalizeWastageAllowances(allowances);
  const stage = normalized[stageKey];
  if (!stage) return null;

  const rawPrinting = (jobOrPrinting && typeof jobOrPrinting === 'object')
    ? (jobOrPrinting.printing ?? jobOrPrinting.printingProcess ?? jobOrPrinting.printing_process ?? jobOrPrinting.printType ?? '')
    : jobOrPrinting;
  const mode = normalizePrintingMode(rawPrinting);

  if (mode === 'reverse' && stage.reversePct !== null) {
    return { pct: stage.reversePct, source: 'reverse', mode: 'reverse', stage: stageKey };
  }
  if (mode === 'surface' && stage.surfacePct !== null) {
    return { pct: stage.surfacePct, source: 'surface', mode: 'surface', stage: stageKey };
  }
  return { pct: stage.defaultPct, source: 'default', mode: mode || 'default', stage: stageKey };
}
