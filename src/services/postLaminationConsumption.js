/**
 * Shared solventless lamination write service and adhesive GSM / flag math (PR-6 Slice L-2).
 *
 * Used identically by:
 * 1) LaminationWorkspace (/lamination/jobs/:orderId)
 * 2) SFGStoreManagement consume path when targetProcess is 'Lamination (Pass 1|2)'
 *
 * All database mutations run atomically through public.post_lamination_run and
 * public.close_lamination_stage RPCs with stable client_request_id idempotency.
 */

import { supabase, isSupabaseConfigured } from './supabaseClient.js';
import { paginateQuery } from '../utils/supabasePagination.js';
import { userHasAnyRole } from '../assignedRoles.js';
import { outputEntryNet } from '../utils/consumeRollEntries.js';
import { NCO_OH_RATIO } from '../utils/laminationQueue.js';
import { DEFAULT_METERS_VARIANCE_TOLERANCE_PCT } from '../utils/filmMeters.js';

export const STORE_ADHESIVE_NOTICE_TYPES = [
  'lamination_adhesive_negative_stock',
  'lamination_adhesive_below_reorder',
];

export const STORE_ADHESIVE_NOTICE_ROLES = [
  'Admin',
  'Plant Manager',
  'Production Manager',
  'Store Manager',
];

export function canSeeStoreAdhesiveNotices(user) {
  return userHasAnyRole(user, STORE_ADHESIVE_NOTICE_ROLES);
}

export const DEFAULT_LAMINATION_ADHESIVE_SETTINGS = {
  ncoParts: 100,
  ohParts: 71,
  ncoOhRatioTolerancePct: 10,
  gsmVarianceTolerancePct: 5,
  ncoItemId: null,
  ohItemId: null,
};

export const LAMINATION_ADHESIVE_SETTING_KEY = 'lamination_adhesive_settings';
export const METERS_VARIANCE_TOLERANCE_SETTING_KEY = 'meters_variance_tolerance_pct';
export { DEFAULT_METERS_VARIANCE_TOLERANCE_PCT };

export function normalizeMetersVarianceTolerance(raw) {
  const n = finitePositive(raw);
  return n !== null ? round2(n) : DEFAULT_METERS_VARIANCE_TOLERANCE_PCT;
}

/**
 * Evaluates entered vs computed adhesive GSM against configured tolerancePct (non-blocking).
 */
export function computeAdhesiveGsmVarianceWarning({
  enteredGsm,
  computedGsm,
  tolerancePct = DEFAULT_LAMINATION_ADHESIVE_SETTINGS.gsmVarianceTolerancePct,
  stageLabel = 'Job',
} = {}) {
  const ent = finiteNumber(enteredGsm);
  const cmp = finiteNumber(computedGsm);
  const tol = finiteNumber(tolerancePct);
  const activeTol = tol !== null && tol >= 0 ? round2(tol) : DEFAULT_LAMINATION_ADHESIVE_SETTINGS.gsmVarianceTolerancePct;
  if (ent === null || cmp === null) return null;

  let gapPct = 0;
  if (ent === 0) {
    gapPct = cmp > 0 ? 100 : 0;
  } else {
    gapPct = round2((Math.abs(cmp - ent) / ent) * 100);
  }
  const hasWarning = gapPct > activeTol;
  return {
    hasWarning,
    gapPct,
    tolerancePct: activeTol,
    message: hasWarning
      ? `${stageLabel}: computed GSM (${round2(cmp)}) differs from entered GSM (${round2(ent)}) by ${gapPct}% (> ±${activeTol}% tolerance — non-blocking).`
      : `${stageLabel}: computed GSM (${round2(cmp)}) matches entered GSM (${round2(ent)}) within ±${activeTol}% tolerance.`,
  };
}

function round3(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 1000) / 1000;
}

function round2(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function finitePositive(value) {
  const n = finiteNumber(value);
  return n !== null && n > 0 ? n : null;
}

export function generateLaminationClientRequestId() {
  if (typeof globalThis?.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const ts = Date.now().toString(16).padStart(12, '0');
  const rand = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  return `${ts.slice(0, 8)}-${ts.slice(8, 12)}-4000-8000-${rand.padEnd(12, '0').slice(0, 12)}`;
}

/**
 * Normalizes lamination_adhesive_settings JSON with safe defaults (100:71 mix,
 * 10% mix-ratio tolerance, 5% GSM variance tolerance).
 */
export function normalizeLaminationAdhesiveSettings(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ...DEFAULT_LAMINATION_ADHESIVE_SETTINGS };
  }
  const ncoParts = finitePositive(obj.ncoParts) ?? DEFAULT_LAMINATION_ADHESIVE_SETTINGS.ncoParts;
  const ohParts = finiteNumber(obj.ohParts);
  const ratioTol = finiteNumber(obj.ncoOhRatioTolerancePct);
  const gsmTol = finiteNumber(obj.gsmVarianceTolerancePct);

  return {
    ncoParts,
    ohParts: ohParts !== null && ohParts >= 0 ? ohParts : DEFAULT_LAMINATION_ADHESIVE_SETTINGS.ohParts,
    ncoOhRatioTolerancePct: ratioTol !== null && ratioTol >= 0 ? ratioTol : DEFAULT_LAMINATION_ADHESIVE_SETTINGS.ncoOhRatioTolerancePct,
    gsmVarianceTolerancePct: gsmTol !== null && gsmTol >= 0 ? gsmTol : DEFAULT_LAMINATION_ADHESIVE_SETTINGS.gsmVarianceTolerancePct,
    ncoItemId: obj.ncoItemId ? String(obj.ncoItemId).trim() : null,
    ohItemId: obj.ohItemId ? String(obj.ohItemId).trim() : null,
  };
}

/**
 * Resolves the [NCO] and [OH] adhesive inventory items by override ID or prefix + category.
 */
export function resolveAdhesiveInventoryItems(inventory = [], settings = {}) {
  const normSettings = normalizeLaminationAdhesiveSettings(settings);
  const list = (Array.isArray(inventory) ? inventory : []).filter((i) => i && i.isActive !== false && !i.archivedAt);
  const isAdhCat = (item) => /adhesive/i.test(String(item.category || ''));

  const findByIdOrPrefix = (overrideId, prefix) => {
    if (overrideId) {
      const explicit = list.find((item) => item.id === overrideId || item.itemCode === overrideId);
      if (explicit) return explicit;
    }
    const regex = new RegExp(`^\\[${prefix}\\]`, 'i');
    return list.find((item) => isAdhCat(item) && (regex.test(String(item.itemName || '').trim()) || regex.test(String(item.itemCode || '').trim()))) || null;
  };

  return {
    ncoItem: findByIdOrPrefix(normSettings.ncoItemId, 'NCO'),
    ohItem: findByIdOrPrefix(normSettings.ohItemId, 'OH'),
  };
}

/**
 * Resolves width_mm for a run using PRD §7.5 priority (never uses legacy pouch_width_mm):
 * 1) Output rolls widthMm
 * 2) Input rolls / run widthMm
 * 3) Job Master printWidthMm
 * 4) Order / jobDetails printWidthMm
 */
export function resolveRunWidthMm(run = {}, { jobMaster = null, order = null } = {}) {
  const outRolls = Array.isArray(run.outputRolls || run.output_rolls) ? (run.outputRolls || run.output_rolls) : [];
  for (const r of outRolls) {
    const w = finitePositive(r?.widthMm ?? r?.width_mm);
    if (w !== null) return w;
  }
  const inRolls = Array.isArray(run.inputRolls || run.input_rolls) ? (run.inputRolls || run.input_rolls) : [];
  for (const r of inRolls) {
    const w = finitePositive(r?.widthMm ?? r?.width_mm);
    if (w !== null) return w;
  }
  return (
    finitePositive(run.widthMm ?? run.width_mm)
    ?? finitePositive(jobMaster?.printWidthMm ?? jobMaster?.print_width_mm)
    ?? finitePositive(order?.printWidthMm ?? order?.jobDetails?.printWidthMm ?? order?.widthMm)
    ?? null
  );
}

function summarizePassGsm(runs = [], context = {}) {
  let adhKgAll = 0;
  let ncoKgAll = 0;
  let ohKgAll = 0;
  let enteredWeightedSum = 0;
  let enteredWeightSum = 0;
  let areaMmM = 0;
  let computedAdhNumeratorKg = 0;

  for (const run of runs) {
    const nco = finiteNumber(run.ncoKg ?? run.nco_kg) ?? 0;
    const oh = finiteNumber(run.ohKg ?? run.oh_kg) ?? 0;
    const adh = nco + oh;
    ncoKgAll += nco;
    ohKgAll += oh;
    adhKgAll += adh;

    const meters = finitePositive(run.outputMeters ?? run.output_meters ?? run.stageMeters);
    const outNet = finitePositive(run.outputNetKg ?? run.output_net_kg);
    const weight = meters ?? outNet ?? 0;
    const entered = finiteNumber(run.adhesiveGsmEntered ?? run.adhesive_gsm_entered);
    if (entered !== null && weight > 0) {
      enteredWeightedSum += entered * weight;
      enteredWeightSum += weight;
    }

    const width = resolveRunWidthMm(run, context);
    if (meters !== null && width !== null) {
      areaMmM += meters * width;
      computedAdhNumeratorKg += adh;
    }
  }

  const enteredGsm = enteredWeightSum > 0 ? round3(enteredWeightedSum / enteredWeightSum) : null;
  const computedGsm = areaMmM > 0 ? round3((computedAdhNumeratorKg * 1000000) / areaMmM) : null;

  return {
    adhesiveKg: round3(adhKgAll),
    ncoKg: round3(ncoKgAll),
    ohKg: round3(ohKgAll),
    enteredGsm,
    computedGsm,
  };
}

/**
 * Pure mirror of PRD §7.4–7.5 Entered & Computed Adhesive GSM and pass/job totals
 * across non-voided lamination runs.
 */
export function computeLaminationEnteredAndComputedGsm({
  runs = [],
  jobMaster = null,
  order = null,
} = {}) {
  const active = (runs || []).filter((r) => r && r.status !== 'voided');
  const l1Runs = active.filter((r) => Number(r.pass) === 1);
  const l2Runs = active.filter((r) => Number(r.pass) === 2);

  const l1 = summarizePassGsm(l1Runs, { jobMaster, order });
  const l2 = summarizePassGsm(l2Runs, { jobMaster, order });

  const enteredTotal = l1.enteredGsm !== null || l2.enteredGsm !== null
    ? round3((l1.enteredGsm ?? 0) + (l2.enteredGsm ?? 0))
    : null;
  const computedTotal = l1.computedGsm !== null || l2.computedGsm !== null
    ? round3((l1.computedGsm ?? 0) + (l2.computedGsm ?? 0))
    : null;

  return {
    adhesiveConsumedL1Kg: l1.adhesiveKg,
    adhesiveConsumedL2Kg: l2.adhesiveKg,
    adhesiveConsumedNcoKg: round3(l1.ncoKg + l2.ncoKg),
    adhesiveConsumedOhKg: round3(l1.ohKg + l2.ohKg),
    adhesiveConsumedTotalKg: round3(l1.adhesiveKg + l2.adhesiveKg),
    actualAdhesiveGsm: l1.enteredGsm,
    actualAdhesiveGsmL2: l2.enteredGsm,
    enteredAdhesiveGsmTotal: enteredTotal,
    computedAdhesiveGsm: l1.computedGsm,
    computedAdhesiveGsmL2: l2.computedGsm,
    computedAdhesiveGsmTotal: computedTotal,
  };
}

/**
 * Builds canonical RPC payload for public.post_lamination_run(p_payload jsonb)
 * from LaminationWorkspace draft inputs.
 */
export function buildPostLaminationPayload({
  order = null,
  jobMaster = null,
  pass = 1,
  machineName = '',
  shift = 'Day',
  operatorName = '',
  inputRolls = [],
  substrateRoll = null,
  substrateRolls = [],
  adhesiveGsmEntered = 0,
  ncoKg = 0,
  ohKg = 0,
  wastePlainSubstrateKg = 0,
  wasteLaminateKg = 0,
  wasteMeters = 0,
  outputRolls = [],
  notes = '',
  clientRequestId = '',
  ncoItemId = null,
  ohItemId = null,
} = {}) {
  const passNum = Number(pass) === 2 ? 2 : 1;
  const reqId = String(clientRequestId || '').trim() || generateLaminationClientRequestId();

  const normSubs = (Array.isArray(substrateRolls) && substrateRolls.length > 0
    ? substrateRolls
    : (substrateRoll?.barcode ? [substrateRoll] : [])
  )
    .filter((s) => String(s?.barcode || '').trim() && Number(s?.consumedKg) > 0)
    .map((s) => ({
      barcode: String(s.barcode).trim(),
      consumedKg: round2(Number(s.consumedKg)),
      initialKg: finitePositive(s.initialKg) ?? undefined,
      balanceBarcode: s.balanceBarcode || undefined,
    }));

  const normOutputs = (outputRolls || []).map((out) => {
    const grossKg = round2(Number(out.grossKg ?? out.grossWeightKg ?? out.netKg ?? out.netWeightKg) || 0);
    const tareKg = round2(Number(out.tareKg ?? out.tareWeightKg) || 0);
    const netKg = round2(finitePositive(out.netKg ?? out.netWeightKg) ?? outputEntryNet(grossKg, tareKg));
    return {
      barcode: String(out.barcode || '').trim(),
      grossWeightKg: grossKg,
      tareWeightKg: tareKg,
      netWeightKg: netKg,
      lengthMeters: finiteNumber(out.lengthMeters) ?? 0,
      widthMm: finitePositive(out.widthMm) ?? undefined,
      storageBay: String(out.storageBay || '').trim() || (passNum === 1 ? 'SFG Store (Pre-L2)' : 'SFG Store (Bay C - Pre-Slitting)'),
    };
  });

  const stageMeters = normOutputs.reduce((s, r) => s + (Number(r.lengthMeters) || 0), 0);

  return {
    clientRequestId: reqId,
    orderId: order?.id || '',
    jobMasterId: order?.jobMasterId || order?.jobDetails?.jobMasterId || jobMaster?.id || '',
    jobCode: order?.jobCode || order?.jobDetails?.jobCode || jobMaster?.skuCode || '',
    pass: passNum,
    machineName: String(machineName || '').trim() || 'Solventless Laminator',
    shift: String(shift || '').trim() || 'Day',
    operatorName: String(operatorName || '').trim() || 'Operator',
    inputRolls: (inputRolls || [])
      .filter((r) => String(r?.barcode || '').trim())
      .map((r) => ({
        barcode: String(r.barcode).trim(),
        consumedKg: round2(Number(r.consumedKg) || 0),
        metersRun: finiteNumber(r.metersRun) ?? stageMeters,
        lengthMetersBefore: finitePositive(r.lengthMetersBefore) ?? undefined,
        widthMm: finitePositive(r.widthMm) ?? undefined,
      })),
    substrateRolls: normSubs,
    outputRolls: normOutputs,
    outputMeters: stageMeters,
    stageMeters,
    wasteMeters: finiteNumber(wasteMeters) ?? 0,
    wastePlainSubstrateKg: round2(Number(wastePlainSubstrateKg) || 0),
    wasteLaminateKg: round2(Number(wasteLaminateKg) || 0),
    adhesiveGsmEntered: round3(Number(adhesiveGsmEntered) || 0),
    ncoKg: round3(Number(ncoKg) || 0),
    ohKg: round3(Number(ohKg) || 0),
    ncoItemId: ncoItemId || undefined,
    ohItemId: ohItemId || undefined,
    notes: String(notes || '').trim(),
  };
}

/**
 * Converts a legacy SFGStoreManagement consume modal logEntry + updatedSfgItem
 * for 'Lamination (Pass 1)' / 'Lamination (Pass 2)' into the unified
 * post_lamination_run payload so both screens share the exact server write path.
 */
export function buildPostLaminationFromConsumeLog({
  updatedSfgItem = {},
  logEntry = {},
  order = null,
  jobMaster = null,
} = {}) {
  const pass = logEntry?.targetProcess === 'Lamination (Pass 2)' ? 2 : 1;
  const scrap = logEntry?.scrapBreakdown || {};
  const totalAdh = pass === 2
    ? (Number(scrap.adhesiveConsumedL2Kg) || 0)
    : (Number(scrap.adhesiveConsumedL1Kg) || 0);

  let ncoKg = finiteNumber(logEntry?.ncoKg ?? scrap?.ncoKg);
  let ohKg = finiteNumber(logEntry?.ohKg ?? scrap?.ohKg);
  if (ncoKg === null || ohKg === null) {
    const ratioTotal = NCO_OH_RATIO.nco + NCO_OH_RATIO.oh;
    ncoKg = totalAdh > 0 ? round3((totalAdh * NCO_OH_RATIO.nco) / ratioTotal) : 0;
    ohKg = totalAdh > 0 ? round3(totalAdh - ncoKg) : 0;
  }

  const rawSubs = pass === 2
    ? (logEntry?.substrate3Rolls || (logEntry?.substrate3 ? [logEntry.substrate3] : []))
    : (logEntry?.substrate2Rolls || (logEntry?.substrate2 ? [logEntry.substrate2] : []));

  const rawOutputs = Array.isArray(logEntry?.outputRolls) && logEntry.outputRolls.length > 0
    ? logEntry.outputRolls
    : (logEntry?.outputRoll ? [logEntry.outputRoll] : []);

  const stageMeters = finiteNumber(logEntry?.stageMeters) ?? 0;
  const outputs = rawOutputs.map((roll) => ({
    barcode: roll.barcode || roll.barcodeId,
    grossWeightKg: Number(roll.grossWeightKg ?? roll.grossKg ?? roll.netWeightKg) || 0,
    tareWeightKg: Number(roll.tareWeightKg ?? roll.tareKg) || 0,
    netWeightKg: Number(roll.netWeightKg) || 0,
    lengthMeters: finitePositive(roll.lengthMeters) ?? (rawOutputs.length === 1 ? stageMeters : 0),
    storageBay: roll.storageBay || '',
  }));

  return buildPostLaminationPayload({
    order: order || {
      id: updatedSfgItem.orderId || logEntry.orderId || '',
      jobCode: updatedSfgItem.jobCode || logEntry.jobCode || '',
      jobName: updatedSfgItem.jobName || logEntry.jobName || '',
    },
    jobMaster,
    pass,
    machineName: logEntry?.targetMachine || '',
    shift: logEntry?.shift || 'Day',
    operatorName: logEntry?.operatorName || '',
    inputRolls: [
      {
        barcode: updatedSfgItem.sfgBatchCode || logEntry.sfgBatchCode,
        consumedKg: Number(logEntry.consumedKg) || 0,
        metersRun: stageMeters,
        widthMm: finitePositive(updatedSfgItem.widthMm) ?? undefined,
      },
    ],
    substrateRolls: rawSubs,
    outputRolls: outputs,
    wastePlainSubstrateKg: pass === 2
      ? (Number(scrap.laminationPlainSubstrateWastageL2Kg) || 0)
      : (Number(scrap.laminationPlainSubstrateWastageKg) || 0),
    wasteLaminateKg: Number(scrap.laminateWastageKg) || 0,
    wasteMeters: finiteNumber(logEntry?.wasteMeters) ?? 0,
    adhesiveGsmEntered: finiteNumber(logEntry?.adhesiveGsmEntered) ?? 0,
    ncoKg,
    ohKg,
    notes: logEntry?.notes || '',
    clientRequestId: logEntry?.clientRequestId || logEntry?.id || generateLaminationClientRequestId(),
  });
}

function mapLaminationRunRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    clientRequestId: row.client_request_id,
    orderId: row.order_id,
    productionRecordId: row.production_record_id || null,
    jobMasterId: row.job_master_id || null,
    pass: Number(row.pass) || 1,
    stage: row.stage || (Number(row.pass) === 2 ? 'Lamination (Pass 2)' : 'Lamination (Pass 1)'),
    machineName: row.machine_name || '',
    operatorName: row.operator_name || '',
    shift: row.shift || '',
    status: row.status || 'posted',
    inputRolls: Array.isArray(row.input_rolls) ? row.input_rolls : [],
    substrateRolls: Array.isArray(row.substrate_rolls) ? row.substrate_rolls : [],
    outputRolls: Array.isArray(row.output_rolls) ? row.output_rolls : [],
    consumedInputKg: Number(row.consumed_input_kg) || 0,
    outputNetKg: Number(row.output_net_kg) || 0,
    outputMeters: row.output_meters !== null && row.output_meters !== undefined ? Number(row.output_meters) : null,
    widthMm: row.width_mm !== null && row.width_mm !== undefined ? Number(row.width_mm) : null,
    adhesiveGsmEntered: Number(row.adhesive_gsm_entered) || 0,
    ncoKg: Number(row.nco_kg) || 0,
    ohKg: Number(row.oh_kg) || 0,
    adhesiveKg: Number(row.adhesive_kg ?? ((Number(row.nco_kg) || 0) + (Number(row.oh_kg) || 0))) || 0,
    wastePlainSubstrateKg: Number(row.waste_plain_substrate_kg) || 0,
    wasteLaminateKg: Number(row.waste_laminate_kg) || 0,
    wasteMeters: Number(row.waste_meters) || 0,
    notes: row.notes || '',
    postedAt: row.posted_at || row.created_at || null,
    lockedAt: row.locked_at || null,
  };
}

export async function fetchLaminationRuns() {
  if (!isSupabaseConfigured()) return [];
  try {
    const rows = await paginateQuery(
      () => supabase
        .from('lamination_runs')
        .select('*')
        .order('posted_at', { ascending: false, nullsFirst: false })
        .order('id', { ascending: true }),
      { onError: () => [] }
    );
    return (rows || []).map(mapLaminationRunRow).filter(Boolean);
  } catch {
    return [];
  }
}

export async function fetchLaminationStageCloses() {
  if (!isSupabaseConfigured()) return [];
  try {
    const rows = await paginateQuery(
      () => supabase
        .from('lamination_stage_closes')
        .select('*')
        .order('closed_at', { ascending: false, nullsFirst: false })
        .order('order_id', { ascending: true }),
      { onError: () => [] }
    );
    return (rows || []).map((row) => ({
      orderId: row.order_id,
      status: row.status || 'closed',
      lastRequiredPass: Number(row.last_required_pass) || 1,
      lastPassOutputKg: Number(row.last_pass_output_kg) || 0,
      targetQtyKg: Number(row.target_qty_kg) || 0,
      completionPct: Number(row.completion_pct) || 0,
      isShortClose: Boolean(row.is_short_close),
      shortCloseReason: row.short_close_reason || '',
      closedByName: row.closed_by_name || '',
      closedByRole: row.closed_by_role || '',
      closedAt: row.closed_at || null,
    }));
  } catch {
    return [];
  }
}

export async function fetchLaminationOrderProgress() {
  if (!isSupabaseConfigured()) return [];
  try {
    const rows = await paginateQuery(
      () => supabase
        .from('lamination_order_progress')
        .select('order_id, lamination_passes, l1_output_kg, l2_output_kg, last_pass_output_kg, target_kg, progress_pct, posted_runs')
        .order('order_id', { ascending: true }),
      { onError: () => [] }
    );
    return (rows || []).map((row) => ({
      orderId: row.order_id,
      laminationPasses: Number(row.lamination_passes) || 0,
      l1OutputKg: Number(row.l1_output_kg) || 0,
      l2OutputKg: Number(row.l2_output_kg) || 0,
      lastPassOutputKg: Number(row.last_pass_output_kg) || 0,
      targetKg: Number(row.target_kg) || 0,
      progressPct: Number(row.progress_pct) || 0,
      postedRuns: Array.isArray(row.posted_runs) ? row.posted_runs : [],
    }));
  } catch {
    return [];
  }
}

/**
 * Posts one lamination run atomically via public.post_lamination_run RPC.
 */
export async function postLaminationRun(payload) {
  if (!isSupabaseConfigured()) {
    throw new Error('Database connection is required to post a lamination run.');
  }
  const { data, error } = await supabase.rpc('post_lamination_run', { p_payload: payload });
  if (error) {
    throw new Error(error.message || 'Could not post lamination run.');
  }
  return {
    idempotent: Boolean(data?.idempotent),
    run: data?.run ? mapLaminationRunRow(data.run) : null,
    rawRun: data?.run || null,
    productionRecord: data?.productionRecord || null,
    notifications: Array.isArray(data?.notifications) ? data.notifications : [],
    createdBalanceRolls: Array.isArray(data?.createdBalanceRolls) ? data.createdBalanceRolls : [],
  };
}

/**
 * Closes a lamination stage (standard >=90% or manager-confirmed short-close <90%).
 */
export async function closeLaminationStage(payload) {
  if (!isSupabaseConfigured()) {
    throw new Error('Database connection is required to close a lamination job.');
  }
  const { data, error } = await supabase.rpc('close_lamination_stage', { p_payload: payload });
  if (error) {
    throw new Error(error.message || 'Could not close lamination stage.');
  }
  return {
    orderId: data?.order_id || payload?.orderId,
    status: data?.status || 'closed',
    lastRequiredPass: Number(data?.last_required_pass) || 1,
    lastPassOutputKg: Number(data?.last_pass_output_kg) || 0,
    targetQtyKg: Number(data?.target_qty_kg) || 0,
    completionPct: Number(data?.completion_pct) || 0,
    isShortClose: Boolean(data?.is_short_close),
    shortCloseReason: data?.short_close_reason || '',
    closedByName: data?.closed_by_name || '',
    closedByRole: data?.closed_by_role || '',
    closedAt: data?.closed_at || null,
  };
}
