/**
 * PR-3: 20-rule server-side post-save validation rules and role visibility helpers.
 *
 * The PostgreSQL trigger in supabase/migrations/20261203100000_production_server_checks.sql
 * evaluates the exact same 20 rules (R01-R20) after every production record save
 * into public.production_record_flags without ever blocking a save.
 *
 * Visibility: Admin, Plant Manager, and Production Manager see flags and the Flagged filter.
 * Operators (Printing Operator, Shop Floor Operator) and other roles cannot read
 * production_record_flags (enforced both by Postgres RLS and UI helpers).
 */

import { userHasAnyRole } from '../assignedRoles.js';
import { resolveJobMasterPrinting, resolveStageAllowance } from './wastageAllowances.js';
import { FILM_DENSITY_BY_TYPE } from './jobMasterGuardrails.js';
import { DEFAULT_METERS_VARIANCE_TOLERANCE_PCT } from './filmMeters.js';

export const SERVER_FLAG_VIEWER_ROLES = ['Admin', 'Plant Manager', 'Production Manager'];

export const SERVER_CHECK_RULES = [
  { code: 'R01', stage: 'Printing', category: 'Wastage Allowance', title: 'Printing waste % within allowance' },
  { code: 'R02', stage: 'Lamination L1', category: 'Wastage Allowance', title: 'Lamination Pass 1 waste % within allowance' },
  { code: 'R03', stage: 'Lamination L2', category: 'Wastage Allowance', title: 'Lamination Pass 2 waste % within allowance' },
  { code: 'R04', stage: 'Slitting', category: 'Wastage Allowance', title: 'Slitting waste % within allowance' },
  { code: 'R05', stage: 'Pouching', category: 'Wastage Allowance', title: 'Pouching waste % within allowance' },
  { code: 'R06', stage: 'Overall', category: 'Wastage Allowance', title: 'Overall job waste % within allowance' },
  { code: 'R07', stage: 'Printing', category: 'Stage Meters', title: 'Printing run meters & waste meters recorded' },
  { code: 'R08', stage: 'Lamination L1', category: 'Stage Meters', title: 'Lamination Pass 1 meters & waste meters recorded' },
  { code: 'R09', stage: 'Lamination L2', category: 'Stage Meters', title: 'Lamination Pass 2 meters & waste meters recorded' },
  { code: 'R10', stage: 'Slitting', category: 'Stage Meters', title: 'Slitting meters & waste meters recorded' },
  { code: 'R11', stage: 'Pouching', category: 'Stage Meters', title: 'Pouching meters, waste meters & pouch count recorded' },
  { code: 'R12', stage: 'Printing', category: 'Meters vs Kg', title: 'Printing meters match consumed plain film weight' },
  { code: 'R13', stage: 'Process Flow', category: 'Meters vs Kg', title: 'Downstream stage meters within upstream stage meters' },
  { code: 'R14', stage: 'Printing', category: 'Material Chemistry', title: 'Printing dry ink GSM within valid bounds (0.2-12.0)' },
  { code: 'R15', stage: 'Lamination', category: 'Material Chemistry', title: 'Lamination adhesive GSM within valid bounds (0.3-15.0)' },
  { code: 'R16', stage: 'Overall', category: 'Mass Balance', title: 'Total input kg reconciles with output + waste kg' },
  { code: 'R17', stage: 'Job Master', category: 'Specification', title: 'Job Master linked & Reverse/Surface Printing classified' },
  { code: 'R18', stage: 'Printing', category: 'Specification', title: 'Consumed printing film matches Job Master spec' },
  { code: 'R19', stage: 'Overrides', category: 'Governance', title: 'No manual guardrail warning or film override active' },
  { code: 'R20', stage: 'Rolls & Dispatch', category: 'Traceability', title: 'No balance-roll meter gaps or dispatch overruns' }
];

export const LAMINATION_CHECK_RULES = [
  { code: 'LAM_MIX_L1', checkCode: 'adhesive_mix_ratio_l1', stage: 'Lamination (Pass 1)', category: 'Lamination Quality', title: 'L1 NCO:OH Mix Ratio Check' },
  { code: 'LAM_MIX_L2', checkCode: 'adhesive_mix_ratio_l2', stage: 'Lamination (Pass 2)', category: 'Lamination Quality', title: 'L2 NCO:OH Mix Ratio Check' },
  { code: 'LAM_MIX_TOTAL', checkCode: 'adhesive_mix_ratio_total', stage: 'Lamination (Job Total)', category: 'Lamination Quality', title: 'Job Total NCO:OH Mix Ratio Check' },
  { code: 'LAM_GSM_L1', checkCode: 'adhesive_gsm_variance_l1', stage: 'Lamination (Pass 1)', category: 'Lamination Quality', title: 'L1 Entered vs Computed Adhesive GSM' },
  { code: 'LAM_GSM_L2', checkCode: 'adhesive_gsm_variance_l2', stage: 'Lamination (Pass 2)', category: 'Lamination Quality', title: 'L2 Entered vs Computed Adhesive GSM' },
  { code: 'LAM_GSM_TOTAL', checkCode: 'adhesive_gsm_variance_total', stage: 'Lamination (Job Total)', category: 'Lamination Quality', title: 'Job Total Entered vs Computed Adhesive GSM' }
];

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const pos = (v) => {
  const n = num(v);
  return n !== null && n > 0 ? n : 0;
};

const round2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

function normalizeFilmKey(value = '') {
  return String(value || '')
    .toUpperCase()
    .replace(/\bFILM\b/g, '')
    .replace(/[^A-Z0-9]/g, '');
}

function densityForFilm(filmType) {
  const key = normalizeFilmKey(filmType);
  if (!key) return null;
  if (FILM_DENSITY_BY_TYPE[key]) return FILM_DENSITY_BY_TYPE[key];
  if (key.includes('METPET')) return FILM_DENSITY_BY_TYPE.METPET;
  if (key.includes('CCPET')) return FILM_DENSITY_BY_TYPE.CCPET;
  if (key.includes('PET')) return FILM_DENSITY_BY_TYPE.PET;
  if (key.includes('PEARLBOPP')) return FILM_DENSITY_BY_TYPE.PEARLBOPP;
  if (key.includes('MATTEBOPP')) return FILM_DENSITY_BY_TYPE.MATTEBOPP;
  if (key.includes('METBOPP')) return FILM_DENSITY_BY_TYPE.METBOPP;
  if (key.includes('BOPP')) return FILM_DENSITY_BY_TYPE.BOPP;
  if (key.includes('METCPP')) return FILM_DENSITY_BY_TYPE.METCPP;
  if (key.includes('CPP')) return FILM_DENSITY_BY_TYPE.CPP;
  if (key.includes('LLDPE')) return FILM_DENSITY_BY_TYPE.LLDPE;
  if (key.includes('LDPE') || key === 'PE') return FILM_DENSITY_BY_TYPE.LDPE;
  if (key.includes('NYLON')) return FILM_DENSITY_BY_TYPE.NYLON;
  if (key.includes('FOIL')) return FILM_DENSITY_BY_TYPE.FOIL;
  return null;
}

/**
 * Admin, Plant Manager, and Production Manager may view server check flags and use the Flagged filter.
 */
export function canSeeServerCheckFlags(user) {
  if (!user) return false;
  return userHasAnyRole(user, SERVER_FLAG_VIEWER_ROLES);
}

function makeResult(ruleDef, status, message, { actual = null, expected = null } = {}) {
  return {
    code: ruleDef.code,
    stage: ruleDef.stage,
    category: ruleDef.category,
    title: ruleDef.title,
    status,
    actual,
    expected,
    message
  };
}

/**
 * Pure JS evaluator mirroring all 20 PostgreSQL rules (R01..R20) for unit tests
 * and offline/local consistency.
 */
export function evaluateServerValidationRules({
  record = {},
  jobMaster = null,
  wastageAllowances = null,
  metersTolerancePct = DEFAULT_METERS_VARIANCE_TOLERANCE_PCT
} = {}) {
  const rec = record || {};
  const tolPct = pos(metersTolerancePct) || DEFAULT_METERS_VARIANCE_TOLERANCE_PCT;
  const results = [];
  const rulesByCode = Object.fromEntries(SERVER_CHECK_RULES.map((r) => [r.code, r]));

  const materials = Array.isArray(rec.materialsList) ? rec.materialsList : [];
  const inputRolls = Array.isArray(rec.inputRollsList) ? rec.inputRollsList : [];
  const printingRolls = inputRolls.filter((r) => !r?.stage || /print/i.test(String(r.stage)));

  const qtyPrint = pos(rec.qtyPrinting) || pos(rec.qtyFirstPassL1);
  const qtyLam1 = pos(rec.qtyLaminationL1);
  const qtyLam2 = pos(rec.qtySecondPassL2);
  const qtySlit = pos(rec.qtySlitting);
  const qtyPouch = pos(rec.qtyPouching);
  const qtyPouchPcs = pos(rec.qtyPouchingPcs ?? rec.pouchCount);
  const qtyDisp = pos(rec.qtyDispatch);

  const printM = pos(rec.actualMetersPrinted ?? rec.actual_meters_printed);
  const lam1M = pos(rec.laminationMetersL1 ?? rec.lamination_meters_l1);
  const lam2M = pos(rec.laminationMetersL2 ?? rec.lamination_meters_l2);
  const slitM = pos(rec.slittingMeters ?? rec.slitting_meters);
  const pouchM = pos(rec.pouchingMeters ?? rec.pouching_meters);

  const printWasteM = num(rec.printingWasteMeters ?? rec.printing_waste_meters);
  const lam1WasteM = num(rec.laminationWasteMetersL1 ?? rec.lamination_waste_meters_l1);
  const lam2WasteM = num(rec.laminationWasteMetersL2 ?? rec.lamination_waste_meters_l2);
  const slitWasteM = num(rec.slittingWasteMeters ?? rec.slitting_waste_meters);
  const pouchWasteM = num(rec.pouchingWasteMeters ?? rec.pouching_waste_meters);

  const printWasteKg = pos(rec.printingPlainSettingWastageKg) + pos(rec.printingWastageKg);
  const lam1WasteKg = pos(rec.laminationPlainSubstrateWastageKg) + pos(rec.printedWastageKg);
  const lam2WasteKg = pos(rec.laminationPlainSubstrateWastageL2Kg);
  const slitWasteKg = pos(rec.trimWastageKg);
  const pouchWasteKg = pos(rec.pouchingScrapKg);

  const materialsInputKg = materials.reduce(
    (s, m) => s + pos(m?.netConsumedQtyKg ?? m?.consumedKg ?? m?.issueQtyKg),
    0
  );
  const rollsInputKg = inputRolls.reduce((s, r) => s + pos(r?.consumedWeightKg ?? r?.consumedKg), 0);
  const totalInputKg = round2(materialsInputKg > 0 ? materialsInputKg : rollsInputKg);
  const printInputKg = round2(
    printingRolls.reduce((s, r) => s + pos(r?.consumedWeightKg ?? r?.consumedKg), 0) || totalInputKg
  );

  const jobPrinting = jobMaster ? resolveJobMasterPrinting(jobMaster) : '';

  const checkWasteRule = (code, stageKey, active, wasteM, runM, wasteKg, baseKg) => {
    const def = rulesByCode[code];
    if (!active) {
      results.push(makeResult(def, 'na', `${def.stage} not recorded yet.`));
      return;
    }
    const allow = resolveStageAllowance(wastageAllowances, stageKey, jobPrinting);
    const limitPct = allow?.pct ?? 5;
    let actualPct = null;
    let basis = 'meters';
    if (runM > 0 && wasteM !== null && wasteM >= 0) {
      actualPct = round2((wasteM / runM) * 100);
    } else if (baseKg > 0 && wasteKg >= 0) {
      actualPct = round2((wasteKg / baseKg) * 100);
      basis = 'kg';
    }
    if (actualPct === null) {
      results.push(makeResult(def, 'na', `${def.stage} waste rate cannot be calculated yet.`));
      return;
    }
    const passed = actualPct <= limitPct + 0.01;
    results.push(
      makeResult(
        def,
        passed ? 'pass' : 'fail',
        passed
          ? `${def.stage} waste ${actualPct}% (${basis}) is within ${limitPct}% allowance (${allow?.source || 'default'}).`
          : `${def.stage} waste ${actualPct}% (${basis}) exceeds ${limitPct}% allowance (${allow?.source || 'default'}).`,
        { actual: `${actualPct}%`, expected: `<= ${limitPct}%` }
      )
    );
  };

  // R01-R05 Stage waste rules
  checkWasteRule(
    'R01',
    'printing',
    qtyPrint > 0 || printM > 0 || (printWasteM !== null && printWasteM > 0) || printWasteKg > 0,
    printWasteM,
    printM,
    printWasteKg,
    printInputKg
  );
  checkWasteRule(
    'R02',
    'laminationL1',
    qtyLam1 > 0 || lam1M > 0 || (lam1WasteM !== null && lam1WasteM > 0) || lam1WasteKg > 0,
    lam1WasteM,
    lam1M,
    lam1WasteKg,
    qtyLam1 + lam1WasteKg
  );
  checkWasteRule(
    'R03',
    'laminationL2',
    qtyLam2 > 0 || lam2M > 0 || (lam2WasteM !== null && lam2WasteM > 0) || lam2WasteKg > 0,
    lam2WasteM,
    lam2M,
    lam2WasteKg,
    qtyLam2 + lam2WasteKg
  );
  checkWasteRule(
    'R04',
    'slitting',
    qtySlit > 0 || slitM > 0 || (slitWasteM !== null && slitWasteM > 0) || slitWasteKg > 0,
    slitWasteM,
    slitM,
    slitWasteKg,
    qtySlit + slitWasteKg
  );
  checkWasteRule(
    'R05',
    'pouching',
    qtyPouch > 0 || pouchM > 0 || (pouchWasteM !== null && pouchWasteM > 0) || pouchWasteKg > 0,
    pouchWasteM,
    pouchM,
    pouchWasteKg,
    qtyPouch + pouchWasteKg
  );

  // R06 Overall Job Waste Allowance
  {
    const def = rulesByCode.R06;
    const overallWasteKg = pos(rec.totalWastageKg);
    const grossKg = pos(rec.grossProductionKg || rec.totalProductionQtyKg);
    const allow = resolveStageAllowance(wastageAllowances, 'overall', jobPrinting);
    const limitPct = allow?.pct ?? 5;
    let overallPct = num(rec.wastagePercentage);
    if ((overallPct === null || overallPct <= 0) && overallWasteKg > 0) {
      const denom = totalInputKg > 0 ? totalInputKg : grossKg + overallWasteKg;
      if (denom > 0) overallPct = round2((overallWasteKg / denom) * 100);
    }
    if (overallPct === null && grossKg <= 0 && overallWasteKg <= 0) {
      results.push(makeResult(def, 'na', 'Overall job production & waste not recorded yet.'));
    } else {
      const actual = round2(overallPct ?? 0);
      const passed = actual <= limitPct + 0.01;
      results.push(
        makeResult(
          def,
          passed ? 'pass' : 'fail',
          passed
            ? `Overall waste ${actual}% is within ${limitPct}% allowance (${allow?.source || 'default'}).`
            : `Overall waste ${actual}% exceeds ${limitPct}% allowance (${allow?.source || 'default'}).`,
          { actual: `${actual}%`, expected: `<= ${limitPct}%` }
        )
      );
    }
  }

  // R07-R11 Stage Meters Completeness
  const checkStageMeters = (code, active, meters, wasteM, extraCheck = true, extraMsg = '') => {
    const def = rulesByCode[code];
    if (!active) {
      results.push(makeResult(def, 'na', `${def.stage} output not recorded.`));
      return;
    }
    const ok = meters > 0 && wasteM !== null && wasteM >= 0 && extraCheck;
    results.push(
      makeResult(
        def,
        ok ? 'pass' : 'fail',
        ok
          ? `${def.stage} meters (${meters} m) & waste meters (${wasteM} m) recorded.`
          : `Missing required ${def.stage} meters or waste meters${extraMsg ? ` (${extraMsg})` : ''}.`,
        { actual: `${meters || 0} m / waste ${wasteM ?? 'blank'}`, expected: '> 0 m & non-null waste m' }
      )
    );
  };

  checkStageMeters('R07', qtyPrint > 0, printM, printWasteM);
  checkStageMeters('R08', qtyLam1 > 0, lam1M, lam1WasteM);
  checkStageMeters('R09', qtyLam2 > 0, lam2M, lam2WasteM);
  checkStageMeters('R10', qtySlit > 0, slitM, slitWasteM);
  checkStageMeters('R11', qtyPouch > 0, pouchM, pouchWasteM, qtyPouchPcs > 0, 'or pouch count pcs');

  // R12 Printing Meters vs Film Weight
  {
    const def = rulesByCode.R12;
    let expectedMeters = 0;
    let weightedCount = 0;
    for (const roll of printingRolls) {
      const kg = pos(roll?.consumedWeightKg ?? roll?.consumedKg);
      const mic = pos(roll?.micron ?? rec.printMicron);
      const w = pos(roll?.widthMm ?? rec.printWidthMm);
      const dens = densityForFilm(
        roll?.filmType || rec.printFilmType || jobMaster?.layers?.[0]?.filmType || jobMaster?.layers?.[0]?.material
      );
      if (kg > 0 && mic > 0 && w > 0 && dens > 0) {
        expectedMeters += (kg * 1e6) / (dens * w * mic);
        weightedCount += 1;
      }
    }
    if (weightedCount === 0 || printM <= 0) {
      results.push(makeResult(def, 'na', 'Insufficient roll dimensions/meters for film-weight cross-check.'));
    } else {
      expectedMeters = Math.round(expectedMeters);
      const gapPct = round2((Math.abs(printM - expectedMeters) / expectedMeters) * 100);
      const passed = gapPct <= tolPct;
      results.push(
        makeResult(
          def,
          passed ? 'pass' : 'fail',
          passed
            ? `Printed ${printM} m matches plain film theory (${expectedMeters} m, ${gapPct}% gap <= ${tolPct}%).`
            : `Printed ${printM} m diverges from film theory (${expectedMeters} m, ${gapPct}% > ${tolPct}%).`,
          { actual: `${printM} m (${gapPct}% gap)`, expected: `${expectedMeters} m ± ${tolPct}%` }
        )
      );
    }
  }

  // R13 Cross-Stage Meters Flow Conservation
  {
    const def = rulesByCode.R13;
    const violations = [];
    const tolFactor = 1 + tolPct / 100;
    if (printM > 0 && lam1M > 0 && lam1M > printM * tolFactor) {
      violations.push(`Lamination L1 (${lam1M} m) exceeds Printing (${printM} m)`);
    }
    if (lam1M > 0 && lam2M > 0 && lam2M > lam1M * tolFactor) {
      violations.push(`Lamination L2 (${lam2M} m) exceeds Lamination L1 (${lam1M} m)`);
    }
    const maxUpstream = Math.max(lam2M, lam1M, printM);
    if (maxUpstream > 0 && slitM > 0 && slitM > maxUpstream * tolFactor) {
      violations.push(`Slitting (${slitM} m) exceeds upstream (${maxUpstream} m)`);
    }
    if (maxUpstream > 0 && pouchM > 0 && pouchM > maxUpstream * tolFactor) {
      violations.push(`Pouching (${pouchM} m) exceeds upstream (${maxUpstream} m)`);
    }
    const activePairs =
      (printM > 0 && lam1M > 0) ||
      (lam1M > 0 && lam2M > 0) ||
      (maxUpstream > 0 && (slitM > 0 || pouchM > 0));
    if (!activePairs) {
      results.push(makeResult(def, 'na', 'At least two stages with meters required to check flow.'));
    } else {
      const passed = violations.length === 0;
      results.push(
        makeResult(
          def,
          passed ? 'pass' : 'fail',
          passed
            ? `Downstream stage meters remain within +${tolPct}% of upstream meters.`
            : violations.join('; '),
          { actual: violations.length ? `${violations.length} stage excess` : 'In limits', expected: `<= +${tolPct}%` }
        )
      );
    }
  }

  // R14 Printing Dry Ink GSM bounds (0.2 - 12.0 g/m2)
  {
    const def = rulesByCode.R14;
    const gsm = num(rec.actualInkGsm);
    if (gsm === null || gsm <= 0) {
      results.push(makeResult(def, 'na', 'Actual dry ink GSM not recorded.'));
    } else {
      const passed = gsm >= 0.2 && gsm <= 12.0;
      results.push(
        makeResult(
          def,
          passed ? 'pass' : 'fail',
          passed
            ? `Actual ink GSM (${gsm} g/m²) within 0.2–12.0 g/m².`
            : `Actual ink GSM (${gsm} g/m²) outside realistic range (0.2–12.0 g/m²).`,
          { actual: `${gsm} g/m²`, expected: '0.2–12.0 g/m²' }
        )
      );
    }
  }

  // R15 Lamination Adhesive GSM bounds (0.3 - 15.0 g/m2)
  {
    const def = rulesByCode.R15;
    const g1 = num(rec.actualAdhesiveGsm);
    const g2 = num(rec.actualAdhesiveGsmL2);
    const vals = [g1, g2].filter((x) => x !== null && x > 0);
    if (vals.length === 0) {
      results.push(makeResult(def, 'na', 'Adhesive coat GSM not recorded.'));
    } else {
      const bad = vals.filter((g) => g < 0.3 || g > 15.0);
      const passed = bad.length === 0;
      results.push(
        makeResult(
          def,
          passed ? 'pass' : 'fail',
          passed
            ? `Adhesive GSM (${vals.join(', ')} g/m²) within 0.3–15.0 g/m².`
            : `Adhesive GSM (${bad.join(', ')} g/m²) outside realistic range (0.3–15.0 g/m²).`,
          { actual: `${vals.join(', ')} g/m²`, expected: '0.3–15.0 g/m²' }
        )
      );
    }
  }

  // R16 Overall Mass Balance (total input kg vs net output + wastage)
  {
    const def = rulesByCode.R16;
    const netOut = pos(rec.netUsableKg) || pos(rec.grossProductionKg || rec.totalProductionQtyKg);
    const wasteOut = pos(rec.totalWastageKg);
    if (totalInputKg <= 0 || (netOut + wasteOut) <= 0) {
      results.push(makeResult(def, 'na', 'Input and output/waste kg required for mass balance check.'));
    } else {
      const accountOut = round2(netOut + wasteOut);
      const gapPct = round2((Math.abs(accountOut - totalInputKg) / totalInputKg) * 100);
      const limit = Math.max(tolPct, 10);
      const passed = gapPct <= limit;
      results.push(
        makeResult(
          def,
          passed ? 'pass' : 'fail',
          passed
            ? `Accounted output+waste (${accountOut} kg) matches total input (${totalInputKg} kg, ${gapPct}% gap <= ${limit}%).`
            : `Mass balance mismatch: output+waste ${accountOut} kg vs input ${totalInputKg} kg (${gapPct}% gap > ${limit}%).`,
          { actual: `${accountOut} kg vs ${totalInputKg} kg`, expected: `Within ${limit}%` }
        )
      );
    }
  }

  // R17 Job Master Linked & Printing Mode Classified
  {
    const def = rulesByCode.R17;
    const hasLink = Boolean(jobMaster?.id || rec.jobMasterId);
    const mode = jobMaster ? resolveJobMasterPrinting(jobMaster) : '';
    const passed = hasLink && (mode === 'Reverse' || mode === 'Surface');
    results.push(
      makeResult(
        def,
        passed ? 'pass' : 'fail',
        passed
          ? `Linked to Job Master (${mode} printing).`
          : !hasLink
            ? 'Production record is not linked to a valid Job Master.'
            : 'Linked Job Master is missing Reverse/Surface Printing classification.',
        { actual: hasLink ? (mode || 'Missing Printing') : 'Unlinked', expected: 'Linked Reverse or Surface' }
      )
    );
  }

  // R18 Print Film Spec Match vs Job Master
  {
    const def = rulesByCode.R18;
    const printLayer = Array.isArray(jobMaster?.layers) ? jobMaster.layers[0] : null;
    const specFilm = normalizeFilmKey(printLayer?.filmType || printLayer?.material || rec.printFilmType);
    const specMic = pos(printLayer?.micron ?? rec.printMicron);
    const specWidth = pos(jobMaster?.printWidthMm ?? jobMaster?.print_width_mm ?? rec.printWidthMm);
    if (!specFilm || printingRolls.length === 0) {
      results.push(makeResult(def, 'na', 'No linked print layer spec or consumed print rolls to compare.'));
    } else {
      const mismatches = [];
      for (const roll of printingRolls) {
        const rFilm = normalizeFilmKey(roll?.filmType);
        const rMic = pos(roll?.micron);
        const rWidth = pos(roll?.widthMm);
        if (rFilm && rFilm !== specFilm) mismatches.push(`Film ${roll.filmType} != ${printLayer?.filmType || rec.printFilmType}`);
        if (specMic > 0 && rMic > 0 && Math.abs(rMic - specMic) > 0.5) {
          mismatches.push(`Micron ${rMic}µ != ${specMic}µ`);
        }
        if (specWidth > 0 && rWidth > 0 && rWidth < specWidth - 0.5) {
          mismatches.push(`Width ${rWidth}mm < ${specWidth}mm`);
        }
      }
      const passed = mismatches.length === 0;
      results.push(
        makeResult(
          def,
          passed ? 'pass' : 'fail',
          passed
            ? 'All consumed print rolls match Job Master substrate spec.'
            : mismatches.slice(0, 3).join('; '),
          { actual: passed ? 'Matched' : `${mismatches.length} mismatch(es)`, expected: `${specFilm} ${specMic || ''}µ` }
        )
      );
    }
  }

  // R19 Guardrail Warning / Film Override Reason Active
  {
    const def = rulesByCode.R19;
    const hasWarnReason = Boolean(String(rec.guardrailWarningReason || '').trim());
    const hasOverrideReason = Boolean(String(rec.filmTypeOverrideReason || '').trim());
    const savedWarnings = Array.isArray(rec.guardrailWarnings) ? rec.guardrailWarnings : [];
    const flagged = hasWarnReason || hasOverrideReason || savedWarnings.length > 0;
    results.push(
      makeResult(
        def,
        flagged ? 'fail' : 'pass',
        flagged
          ? `Entry override/warning logged (${[
              hasOverrideReason && `Override: ${rec.filmTypeOverrideReason}`,
              hasWarnReason && `Warning reason: ${rec.guardrailWarningReason}`,
              savedWarnings.length > 0 && `${savedWarnings.length} guardrail warning(s)`
            ]
              .filter(Boolean)
              .join(' | ')}).`
          : 'No guardrail overrides or entry warnings logged.'
      )
    );
  }

  // R20 Balance Rolls & Stored Meters Variance Integrity
  {
    const def = rulesByCode.R20;
    const issues = [];
    const metersVariance = Array.isArray(rec.meters_variance) ? rec.meters_variance : [];
    if (metersVariance.length > 0) {
      issues.push(`${metersVariance.length} meters variance flag(s)`);
    }
    const balRolls = Array.isArray(rec.createdBalanceRolls) ? rec.createdBalanceRolls : [];
    const zeroMeterBals = balRolls.filter((b) => pos(b?.balanceWeightKg ?? b?.availableWeightKg) > 0 && pos(b?.balanceMeters ?? b?.lengthMeters) <= 0);
    if (zeroMeterBals.length > 0) {
      issues.push(`${zeroMeterBals.length} balance roll(s) with weight > 0 and missing meters`);
    }
    const finishedCap = Math.max(qtySlit, qtyPouch, pos(rec.grossProductionKg));
    if (finishedCap > 0 && qtyDisp > finishedCap * 1.05) {
      issues.push(`Dispatched (${qtyDisp} kg) exceeds produced (${finishedCap} kg)`);
    }
    const passed = issues.length === 0;
    results.push(
      makeResult(
        def,
        passed ? 'pass' : 'fail',
        passed ? 'Balance roll meters and dispatch quantities are consistent.' : issues.join('; ')
      )
    );
  }

  const failedFlags = results.filter((r) => r.status === 'fail');
  const passedCount = results.filter((r) => r.status === 'pass').length;
  const naCount = results.filter((r) => r.status === 'na').length;

  return {
    totalRules: SERVER_CHECK_RULES.length,
    evaluatedCount: results.length - naCount,
    passedCount,
    failedCount: failedFlags.length,
    naCount,
    isFlagged: failedFlags.length > 0,
    evaluatedAt: new Date().toISOString(),
    flags: results
  };
}

const ALLOWANCE_RULE_CODES = new Set(['R01', 'R02', 'R03', 'R04', 'R05', 'R06']);

/**
 * Strips wastage allowance percentages and labels from R01-R06 flags for roles
 * that may view server-check flags (e.g. Production Manager) without seeing allowances.
 */
export function sanitizeServerFlagForViewer(flag, allowancesVisible = true) {
  if (!flag || allowancesVisible) return flag;
  const code = String(flag.code || '').toUpperCase();
  const hasAllowanceText = /allowance/i.test(`${flag.title || ''} ${flag.message || ''} ${flag.category || ''}`);
  if (!ALLOWANCE_RULE_CODES.has(code) && !hasAllowanceText) return flag;

  const sanitizeText = (text) => {
    if (!text) return text;
    return String(text)
      .replace(/\bis\s+within\s+\d+(?:\.\d+)?%\s+allowance(?:\s*\([^)]*\))?\.?/gi, 'is within configured waste target.')
      .replace(/\bexceeds?\s+\d+(?:\.\d+)?%\s+allowance(?:\s*\([^)]*\))?\.?/gi, 'exceeds configured waste target.')
      .replace(/\bwithin\s+allowance\b/gi, 'within waste target')
      .replace(/\b(?:wastage\s+)?allowance\b/gi, 'waste target');
  };

  return {
    ...flag,
    category: /allowance/i.test(String(flag.category || '')) ? 'Waste Target' : flag.category,
    title: sanitizeText(flag.title),
    expected: null,
    message: sanitizeText(flag.message)
  };
}

/**
 * Extracts normalized server checks summary for a Production Record row given an optional
 * map loaded from `public.production_record_flags`.
 */
export function getServerChecksForRecord(record, flagsByRecordId = {}, options = {}) {
  if (!record) return null;
  const allowancesVisible = options?.allowancesVisible !== false;
  const fromMap = flagsByRecordId?.[String(record.id || '')] || record.serverChecks || null;
  if (fromMap && Array.isArray(fromMap.flags)) {
    const flags = allowancesVisible
      ? fromMap.flags
      : fromMap.flags.map((f) => sanitizeServerFlagForViewer(f, false));
    const failedCount = Number(fromMap.failedCount ?? flags.filter((f) => f.status === 'fail').length) || 0;
    return {
      ...fromMap,
      flags,
      failedCount,
      isFlagged: failedCount > 0
    };
  }
  const legacyMv = Array.isArray(record.meters_variance)
    ? record.meters_variance
    : (record.meters_variance && typeof record.meters_variance === 'object' ? [record.meters_variance] : []);
  if (legacyMv.length > 0) {
    return {
      totalRules: SERVER_CHECK_RULES.length,
      evaluatedCount: legacyMv.length,
      passedCount: 0,
      failedCount: legacyMv.length,
      naCount: SERVER_CHECK_RULES.length - legacyMv.length,
      isFlagged: true,
      flags: legacyMv.map((mv, idx) => ({
        code: `MV-${idx + 1}`,
        stage: mv.stage || 'Meters',
        category: 'Meters Variance',
        title: `${mv.stage || 'Stage'} meters variance`,
        status: 'fail',
        actual: mv.entered !== undefined ? `${mv.entered} m` : null,
        expected: mv.expected !== undefined ? `${mv.expected} m` : null,
        message: `${mv.stage || 'stage'}: entered ${mv.entered}m vs expected ${mv.expected}m (${mv.variancePct || mv.pct}% gap)`
      }))
    };
  }
  return null;
}

export function isRecordFlagged(record, flagsByRecordId = {}) {
  const checks = getServerChecksForRecord(record, flagsByRecordId);
  return Boolean(checks && checks.failedCount > 0);
}
