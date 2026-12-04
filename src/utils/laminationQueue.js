/**
 * Pure domain logic for the Solventless Lamination Queue, Workspace drafts,
 * and Stage Close Rules (PR-6 Slice L-1).
 *
 * Uses existing ERP helpers cleanly so queue eligibility, order matching,
 * availability, and deadline status match the rest of the plant ERP.
 */

import { assignedRolesOf } from '../assignedRoles.js';
import { getOrderStatusInfo, LAMINATION_EDIT_ROLES } from '../factoryStore.js';
import { parseStructureToLayers } from './cylinderJobCardDraft.js';
import { DISPATCH_READY_DUST_KG, isFinishedGoodsStock, stockAvailableKg } from './finishedGoods.js';
import { resolveJobMaster } from './jobMasterGuardrails.js';
import { cleanOrderIdToken, recordBelongsToOrder } from './jobRouting.js';
import { derivedBalanceMeters, metersBeforeRun } from './printRunMeters.js';
import { normalizePrintingMode, resolveJobMasterPrinting } from './wastageAllowances.js';
import { DEFAULT_METERS_VARIANCE_TOLERANCE_PCT } from './filmMeters.js';

export const LAMINATION_CLOSE_THRESHOLD_PCT = 90;
export const LAMINATION_SHORT_CLOSE_ROLES = ['Admin', 'Plant Manager', 'Production Manager'];
export const NCO_OH_RATIO = { nco: 100, oh: 71 };
// Switch to CONSUME_MASS_SLACK_KG from consumeRollEntries.js once fix/sfg-consume-adhesive-mass-balance is merged.
export const LAMINATION_MASS_SLACK_KG = 0.05;
export const DEFAULT_METERS_WARNING_TOLERANCE_PCT = DEFAULT_METERS_VARIANCE_TOLERANCE_PCT;
export { DEFAULT_METERS_VARIANCE_TOLERANCE_PCT };

function round2(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function round3(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 1000) / 1000;
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Computes the paired NCO or OH adhesive kg from the default 100:71 weight ratio.
 * When `edited` is `'nco'`, OH = round3(ncoKg * 71 / 100).
 * When `edited` is `'oh'`, NCO = round3(ohKg * 100 / 71).
 * Leaves the other field untouched when the edited value is blank, negative, or non-numeric.
 */
export function pairedNcoOhKg({ ncoKg = '', ohKg = '', edited = 'nco' } = {}) {
  const rawNco = ncoKg === null || ncoKg === undefined ? '' : String(ncoKg);
  const rawOh = ohKg === null || ohKg === undefined ? '' : String(ohKg);

  if (edited === 'nco') {
    const parsed = finiteNumber(ncoKg);
    if (parsed === null || parsed < 0) {
      return { ncoKg: rawNco, ohKg: rawOh };
    }
    const computedOh = round3((parsed * NCO_OH_RATIO.oh) / NCO_OH_RATIO.nco);
    return { ncoKg: rawNco, ohKg: String(computedOh) };
  }

  if (edited === 'oh') {
    const parsed = finiteNumber(ohKg);
    if (parsed === null || parsed < 0) {
      return { ncoKg: rawNco, ohKg: rawOh };
    }
    const computedNco = round3((parsed * NCO_OH_RATIO.nco) / NCO_OH_RATIO.oh);
    return { ncoKg: String(computedNco), ohKg: rawOh };
  }

  return { ncoKg: rawNco, ohKg: rawOh };
}

/**
 * Tracks which adhesive field(s) have been manually entered so auto-fill only
 * updates the opposite side when the user has not typed in it yet.
 */
export function applyNcoOhEdit({
  ncoKg = '',
  ohKg = '',
  edited = 'nco',
  ncoManual = false,
  ohManual = false,
  lastManual = null,
} = {}) {
  const rawNco = ncoKg === null || ncoKg === undefined ? '' : String(ncoKg);
  const rawOh = ohKg === null || ohKg === undefined ? '' : String(ohKg);

  if (edited === 'nco') {
    if (rawNco.trim() === '') {
      return {
        ncoKg: rawNco,
        ohKg: ohManual ? rawOh : '',
        ncoManual: false,
        ohManual: Boolean(ohManual),
        lastManual: ohManual ? 'oh' : null,
      };
    }
    const parsed = finiteNumber(rawNco);
    if (parsed === null || parsed < 0) {
      return {
        ncoKg: rawNco,
        ohKg: rawOh,
        ncoManual: Boolean(ncoManual),
        ohManual: Boolean(ohManual),
        lastManual,
      };
    }
    if (ohManual) {
      return {
        ncoKg: rawNco,
        ohKg: rawOh,
        ncoManual: true,
        ohManual: true,
        lastManual: 'nco',
      };
    }
    const paired = pairedNcoOhKg({ ncoKg: rawNco, ohKg: rawOh, edited: 'nco' });
    return {
      ncoKg: paired.ncoKg,
      ohKg: paired.ohKg,
      ncoManual: true,
      ohManual: false,
      lastManual: 'nco',
    };
  }

  if (edited === 'oh') {
    if (rawOh.trim() === '') {
      return {
        ncoKg: ncoManual ? rawNco : '',
        ohKg: rawOh,
        ncoManual: Boolean(ncoManual),
        ohManual: false,
        lastManual: ncoManual ? 'nco' : null,
      };
    }
    const parsed = finiteNumber(rawOh);
    if (parsed === null || parsed < 0) {
      return {
        ncoKg: rawNco,
        ohKg: rawOh,
        ncoManual: Boolean(ncoManual),
        ohManual: Boolean(ohManual),
        lastManual,
      };
    }
    if (ncoManual) {
      return {
        ncoKg: rawNco,
        ohKg: rawOh,
        ncoManual: true,
        ohManual: true,
        lastManual: 'oh',
      };
    }
    const paired = pairedNcoOhKg({ ncoKg: rawNco, ohKg: rawOh, edited: 'oh' });
    return {
      ncoKg: paired.ncoKg,
      ohKg: paired.ohKg,
      ncoManual: false,
      ohManual: true,
      lastManual: 'oh',
    };
  }

  return {
    ncoKg: rawNco,
    ohKg: rawOh,
    ncoManual: Boolean(ncoManual),
    ohManual: Boolean(ohManual),
    lastManual,
  };
}

/**
 * Re-applies the 100:71 NCO:OH ratio anchored on the last manually edited side
 * and releases any manual lock on the computed side.
 */
export function resetNcoOhToRatio({ ncoKg = '', ohKg = '', lastManual = null } = {}) {
  const ncoNum = finiteNumber(ncoKg);
  const ohNum = finiteNumber(ohKg);

  if (lastManual === 'oh' && ohNum !== null && ohNum >= 0) {
    const paired = pairedNcoOhKg({ ncoKg: '', ohKg, edited: 'oh' });
    return {
      ncoKg: paired.ncoKg,
      ohKg: paired.ohKg,
      ncoManual: false,
      ohManual: true,
      lastManual: 'oh',
    };
  }
  if (ncoNum !== null && ncoNum >= 0) {
    const paired = pairedNcoOhKg({ ncoKg, ohKg: '', edited: 'nco' });
    return {
      ncoKg: paired.ncoKg,
      ohKg: paired.ohKg,
      ncoManual: true,
      ohManual: false,
      lastManual: 'nco',
    };
  }
  if (ohNum !== null && ohNum >= 0) {
    const paired = pairedNcoOhKg({ ncoKg: '', ohKg, edited: 'oh' });
    return {
      ncoKg: paired.ncoKg,
      ohKg: paired.ohKg,
      ncoManual: false,
      ohManual: true,
      lastManual: 'oh',
    };
  }
  return {
    ncoKg: '',
    ohKg: '',
    ncoManual: false,
    ohManual: false,
    lastManual: null,
  };
}

function finitePositive(value) {
  const n = finiteNumber(value);
  return n !== null && n > 0 ? n : null;
}

function usableStructureText(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (['—', '-', 'n/a', 'na', 'not recorded', 'none'].includes(text.toLowerCase())) return '';
  return text;
}

function resolveLayers(order, jobMaster) {
  const candidates = [
    jobMaster?.layers,
    order?.layers,
    order?.jobDetails?.layers,
  ];
  const arrayLayers = candidates.find((arr) => Array.isArray(arr) && arr.length > 0);
  if (arrayLayers) return arrayLayers;

  const structText = usableStructureText(
    jobMaster?.structure
    || jobMaster?.filmStructure
    || jobMaster?.film_structure
    || order?.structure
    || order?.jobDetails?.structure
  );
  if (!structText) return [];
  return parseStructureToLayers(structText);
}

function isLaminationRoutingStep(step) {
  if (!step || typeof step !== 'object') return false;
  const text = `${step.operation || ''} ${step.machineType || ''} ${step.stageDescription || ''} ${step.pass || ''}`.toLowerCase();
  if (!text.trim()) return false;
  return /laminat/.test(text) && !/pre-?laminat/.test(text);
}

/**
 * Classifies an SFG lot strictly for lamination pass readiness & output accounting.
 */
export function classifySfgLotForLamination(lot) {
  if (!lot || typeof lot !== 'object') return 'other';
  if (isFinishedGoodsStock(lot)) return 'fg';

  const statusText = String(lot.status || '').toLowerCase();
  if (/hold|quarantine|scrap/.test(statusText)) return 'hold';

  const stageText = `${lot.stage || ''} ${lot.sfgType || lot.sfg_type || ''} ${lot.processStage || ''}`.toLowerCase();
  if (/slit/.test(stageText)) return 'slitting';
  if (/pouch|bag|sachet/.test(stageText)) return 'pouching';
  if (/hold|quarantine/.test(stageText)) return 'hold';

  if (/laminat/.test(stageText)) {
    if (/pass\s*2|\bl2\b|triplex/.test(stageText)) return 'lam_l2';
    return 'lam_l1';
  }

  const bayText = String(lot.storageBay || lot.locationBay || lot.location || '').toLowerCase();
  if (/print/.test(stageText) || /pre-?laminat/.test(bayText)) {
    return 'printed';
  }

  return 'other';
}

/**
 * Derives how many lamination passes (0, 1, or 2) an order requires from:
 * 1) Explicit processRouting on order / jobMaster (when present & non-empty)
 * 2) Job Master / order layer structure (3+ layers -> 2, 2 layers -> 1, 1 layer -> 0)
 * 3) Printing mode rule: Surface jobs and single-layer Reverse jobs never require lamination (0)
 */
export function resolveOrderLaminationSpec(order, jobMasters = []) {
  if (!order || typeof order !== 'object') {
    return {
      excluded: true,
      laminationPasses: 0,
      lastRequiredPass: 0,
      layers: [],
      printingMode: '',
      jobMaster: null,
      structureSummary: '',
      printWidthMm: null,
      laminationMachines: [],
    };
  }

  const isCylinder = Boolean(
    order.isCylinderOrder
    || order.orderType === 'Rotogravure Cylinder'
    || order.materialFormat === 'Rotogravure Cylinder'
  );
  if (isCylinder) {
    return {
      excluded: true,
      laminationPasses: 0,
      lastRequiredPass: 0,
      layers: [],
      printingMode: '',
      jobMaster: null,
      structureSummary: '',
      printWidthMm: null,
      laminationMachines: [],
    };
  }

  const jobMaster = Array.isArray(jobMasters) && jobMasters.length > 0
    ? resolveJobMaster({ order, jobMasters }).jobMaster
    : null;

  const layers = resolveLayers(order, jobMaster);
  const printingRaw = (
    resolveJobMasterPrinting(jobMaster || {})
    || resolveJobMasterPrinting(order)
    || resolveJobMasterPrinting(order.jobDetails || {})
  );
  const printingMode = normalizePrintingMode(printingRaw) || '';

  const routingCandidates = [
    order?.processRouting,
    order?.jobDetails?.processRouting,
    jobMaster?.processRouting,
    jobMaster?.routingSteps,
    order?.routingSteps,
  ];
  const explicitRouting = routingCandidates.find((arr) => Array.isArray(arr) && arr.length > 0) || null;
  const routingLamSteps = explicitRouting ? explicitRouting.filter(isLaminationRoutingStep) : [];
  const laminationMachines = [...new Set(
    routingLamSteps.map((s) => String(s.machineName || '').trim()).filter(Boolean)
  )];

  let laminationPasses = 0;
  if (layers.length === 1) {
    // Single-layer jobs (Reverse or Surface) never enter lamination, even if routing listed lam steps.
    laminationPasses = 0;
  } else if (explicitRouting) {
    // Even if explicit routing missed a step, UI caps at L1/L2 (<=2).
    laminationPasses = Math.min(2, routingLamSteps.length);
  } else if (layers.length >= 3) {
    laminationPasses = 2;
  } else if (layers.length === 2) {
    laminationPasses = 1;
  } else {
    // 1-layer Reverse or unknown 1-layer or Surface without layers -> 0.
    laminationPasses = 0;
  }

  const structureSummary = usableStructureText(
    jobMaster?.structure
    || jobMaster?.filmStructure
    || order?.structure
    || order?.jobDetails?.structure
  ) || layers
    .map((layer) => `${layer.filmType || 'Film'}${layer.micron ? ` ${layer.micron}µ` : ''}`)
    .filter(Boolean)
    .join(' / ');

  const printWidthMm = (
    finitePositive(jobMaster?.printWidthMm)
    ?? finitePositive(jobMaster?.print_width_mm)
    ?? finitePositive(order?.printWidthMm)
    ?? finitePositive(order?.jobDetails?.printWidthMm)
    ?? finitePositive(order?.widthMm)
    ?? null
  );

  return {
    excluded: false,
    laminationPasses,
    lastRequiredPass: laminationPasses,
    layers,
    printingMode,
    jobMaster,
    structureSummary,
    printWidthMm,
    laminationMachines,
  };
}

function lotNetKg(lot) {
  return Number(lot?.totalNetKg ?? lot?.netWeightKg ?? lot?.availableKg ?? lot?.availableWeightKg ?? 0) || 0;
}

/**
 * Computes L1, L2, and last-required-pass lamination output kg vs target order qty kg.
 * Uses non-voided `laminationRuns` when available (L-2+), otherwise SFG + production records.
 */
export function computeOrderLaminationProgress({
  order,
  laminationPasses = 1,
  matchedSfg = [],
  matchedRecords = [],
  laminationRuns = [],
  orderProgress = null,
} = {}) {
  const targetKg = Number(order?.orderQtyKg ?? order?.quantityKg ?? 0) || 0;
  const requiredPass = laminationPasses >= 2 ? 2 : (laminationPasses === 1 ? 1 : 0);

  const nonVoidedRuns = (laminationRuns || []).filter((r) => (
    r && r.status !== 'voided' && recordBelongsToOrder(r, order)
  ));

  let l1OutputKg = 0;
  let l2OutputKg = 0;

  if (nonVoidedRuns.length > 0) {
    for (const run of nonVoidedRuns) {
      const kg = Number(run.outputNetKg ?? run.output_net_kg ?? 0) || 0;
      if (Number(run.pass) === 2) l2OutputKg += kg;
      else l1OutputKg += kg;
    }
    l1OutputKg = Math.max(l1OutputKg, Number(orderProgress?.l1OutputKg) || 0);
    l2OutputKg = Math.max(l2OutputKg, Number(orderProgress?.l2OutputKg) || 0);
  } else {
    const sfgL1 = matchedSfg
      .filter((lot) => classifySfgLotForLamination(lot) === 'lam_l1')
      .reduce((sum, lot) => sum + lotNetKg(lot), 0);
    const sfgL2 = matchedSfg
      .filter((lot) => classifySfgLotForLamination(lot) === 'lam_l2')
      .reduce((sum, lot) => sum + lotNetKg(lot), 0);

    const recL1 = (matchedRecords || []).reduce((sum, r) => sum + (Number(r.qtyLaminationL1) || 0), 0);
    const recL2 = (matchedRecords || []).reduce((sum, r) => sum + (Number(r.qtySecondPassL2) || 0), 0);

    l1OutputKg = Math.max(sfgL1, recL1, Number(orderProgress?.l1OutputKg) || 0);
    l2OutputKg = Math.max(sfgL2, recL2, Number(orderProgress?.l2OutputKg) || 0);
  }

  l1OutputKg = round2(l1OutputKg);
  l2OutputKg = round2(l2OutputKg);

  const passFromTotals = requiredPass === 2 ? l2OutputKg : (requiredPass === 1 ? l1OutputKg : 0);
  const lastPassOutputKg = round2(Math.max(passFromTotals, Number(orderProgress?.lastPassOutputKg) || 0));
  const remainingKg = targetKg > 0 ? round2(Math.max(0, targetKg - lastPassOutputKg)) : 0;
  const progressPct = targetKg > 0
    ? round2((lastPassOutputKg / targetKg) * 100)
    : (lastPassOutputKg > 0 ? 100 : 0);

  return {
    targetKg: round2(targetKg),
    requiredPass,
    l1OutputKg,
    l2OutputKg,
    lastPassOutputKg,
    remainingKg,
    progressPct,
    runCount: nonVoidedRuns.length,
  };
}

/**
 * Builds the sorted Solventless Lamination Queue across active orders.
 * Excludes single-layer Reverse, single-layer Surface, cylinder orders, and cancelled orders.
 */
export function buildLaminationQueue({
  orders = [],
  sfgGoods = [],
  jobMasters = [],
  productionRecords = [],
  laminationRuns = [],
  laminationOrderProgress = [],
  laminationStageCloses = [],
} = {}) {
  const progressByOrderId = new Map();
  for (const row of laminationOrderProgress || []) {
    if (row?.orderId) {
      progressByOrderId.set(cleanOrderIdToken(row.orderId), row);
    }
  }
  const closedByOrderId = new Map();
  for (const c of laminationStageCloses || []) {
    if (c?.orderId && c.status === 'closed') {
      closedByOrderId.set(cleanOrderIdToken(c.orderId), c);
    }
  }
  const items = [];

  for (const order of orders || []) {
    if (!order || order.status === 'Cancelled') continue;
    const spec = resolveOrderLaminationSpec(order, jobMasters);
    if (spec.excluded) continue;

    // Surface and single-layer Reverse jobs must NEVER enter the lamination queue.
    if (spec.laminationPasses <= 0) continue;

    const isMatch = (row) => recordBelongsToOrder(row, order);
    const matchedSfg = (sfgGoods || []).filter(isMatch);
    const matchedRecords = (productionRecords || []).filter(isMatch);

    const readyL1Lots = [];
    const readyL2Lots = [];

    for (const lot of matchedSfg) {
      const avail = stockAvailableKg(lot);
      if (!(avail > DISPATCH_READY_DUST_KG)) continue;
      const cls = classifySfgLotForLamination(lot);
      if (cls === 'printed') {
        readyL1Lots.push({ ...lot, availableKg: round2(avail) });
      } else if (cls === 'lam_l1' && spec.laminationPasses >= 2) {
        readyL2Lots.push({ ...lot, availableKg: round2(avail) });
      }
    }

    const readyL1Kg = round2(readyL1Lots.reduce((sum, lot) => sum + lot.availableKg, 0));
    const readyL2Kg = round2(readyL2Lots.reduce((sum, lot) => sum + lot.availableKg, 0));

    const orderProgress = progressByOrderId.get(cleanOrderIdToken(order.id)) || null;
    const progress = computeOrderLaminationProgress({
      order,
      laminationPasses: spec.laminationPasses,
      matchedSfg,
      matchedRecords,
      laminationRuns,
      orderProgress,
    });

    const closeRecord = closedByOrderId.get(cleanOrderIdToken(order.id)) || null;
    const isExplicitClosed = Boolean(
      closeRecord
      || order.laminationStageClosed
      || order.jobDetails?.laminationClose?.closed
      || order.status === 'Completed'
    );
    const hasReadyL1 = readyL1Kg > DISPATCH_READY_DUST_KG;
    const hasReadyL2 = spec.laminationPasses >= 2 && readyL2Kg > DISPATCH_READY_DUST_KG;
    const hasAnyProgress = progress.l1OutputKg > 0 || progress.l2OutputKg > 0 || progress.runCount > 0;
    const isLaminationComplete = !isExplicitClosed
      && progress.targetKg > 0
      && progress.progressPct >= 100
      && !hasReadyL1
      && !hasReadyL2;
    const isCompleted = isExplicitClosed || isLaminationComplete;

    // Show jobs that have laminate-ready stock, active lamination progress, or completed lamination.
    if (!hasReadyL1 && !hasReadyL2 && !hasAnyProgress && !isCompleted) {
      continue;
    }

    let queueStatus = 'in_progress';
    if (isCompleted) {
      queueStatus = 'completed';
    } else if (hasReadyL2 && !hasReadyL1) {
      queueStatus = 'ready_l2';
    } else if (hasReadyL1) {
      queueStatus = 'ready_l1';
    } else if (hasReadyL2) {
      queueStatus = 'ready_l2';
    } else {
      queueStatus = 'in_progress';
    }

    const waitingForL2 = (
      spec.laminationPasses >= 2
      && progress.l1OutputKg > 0
      && !hasReadyL2
      && progress.l2OutputKg <= 0
    );

    const statusInfo = getOrderStatusInfo(order);
    const orderOperators = [...new Set([
      ...matchedSfg.map((l) => String(l.operatorName || '').trim()).filter(Boolean),
      ...matchedRecords.map((r) => String(r.operatorName || '').trim()).filter(Boolean),
    ])];
    const orderMachines = [...new Set([
      ...spec.laminationMachines,
      ...matchedSfg.map((l) => String(l.machineName || '').trim()).filter((m) => /lam/i.test(m)),
    ])];

    items.push({
      order,
      orderId: order.id,
      jobCode: order.jobCode || '',
      jobName: order.jobName || '',
      clientName: order.clientName || order.customerName || '',
      jobMaster: spec.jobMaster,
      layers: spec.layers,
      printingMode: spec.printingMode,
      structureSummary: spec.structureSummary,
      printWidthMm: spec.printWidthMm,
      laminationPasses: spec.laminationPasses,
      passLabel: spec.laminationPasses >= 2 ? '2 Passes (L1 + L2)' : '1 Pass (L1)',
      readyL1Lots,
      readyL2Lots,
      readyL1Kg,
      readyL2Kg,
      waitingForL2,
      queueStatus,
      isCompleted,
      hasReadyL1,
      hasReadyL2,
      assignedMachine: orderMachines[0] || '',
      machines: orderMachines,
      operators: orderOperators,
      barcodes: matchedSfg.map((l) => l.sfgBatchCode || l.barcodeId || l.id).filter(Boolean),
      ageing: statusInfo,
      ...progress,
    });
  }

  // Sort: ready jobs first by deadline urgency, then in-progress, then completed.
  return items.sort((a, b) => {
    const rank = (item) => {
      if (item.isCompleted) return 3;
      if (item.hasReadyL2) return 0;
      if (item.hasReadyL1) return 1;
      return 2;
    };
    const rDiff = rank(a) - rank(b);
    if (rDiff !== 0) return rDiff;
    const da = a.ageing?.daysRemaining ?? 9999;
    const db = b.ageing?.daysRemaining ?? 9999;
    if (da !== db) return da - db;
    return String(a.orderId).localeCompare(String(b.orderId));
  });
}

/**
 * Applies tab + status + search + dropdown filters cleanly to the built queue.
 */
export function filterLaminationQueue(items = [], {
  tab = 'queue',
  statusFilter = 'all',
  search = '',
  client = '',
  machine = '',
  operator = '',
} = {}) {
  const q = String(search || '').trim().toLowerCase();
  const cFilter = String(client || '').trim().toLowerCase();
  const mFilter = String(machine || '').trim().toLowerCase();
  const oFilter = String(operator || '').trim().toLowerCase();

  return (items || []).filter((item) => {
    if (tab === 'completed' && !item.isCompleted) return false;
    if (tab === 'queue' && item.isCompleted && statusFilter !== 'completed') return false;

    if (statusFilter === 'ready_l1' && !item.hasReadyL1) return false;
    if (statusFilter === 'ready_l2' && !item.hasReadyL2) return false;
    if (statusFilter === 'in_progress' && (item.isCompleted || (!item.l1OutputKg && !item.l2OutputKg && !item.hasReadyL1 && !item.hasReadyL2))) {
      return false;
    }
    if (statusFilter === 'completed' && !item.isCompleted) return false;

    if (cFilter && String(item.clientName || '').toLowerCase() !== cFilter) return false;
    if (mFilter && !(item.machines || []).some((m) => m.toLowerCase() === mFilter)) return false;
    if (oFilter && !(item.operators || []).some((o) => o.toLowerCase() === oFilter)) return false;

    if (q) {
      const hay = [
        item.orderId,
        item.jobCode,
        item.jobName,
        item.clientName,
        item.structureSummary,
        ...(item.barcodes || []),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    return true;
  });
}

/**
 * Evaluates PRD §6 Completion & Short-Close Rules:
 * - Pass 2 output is required for 2-pass jobs before close.
 * - >= 90% of orderQtyKg -> any edit role can close directly.
 * - < 90% of orderQtyKg -> blocked for Lamination Operator; requires Admin,
 *   Plant Manager, or Production Manager confirmation + non-empty reason.
 */
export function evaluateLaminationCloseRule({
  progress = {},
  laminationPasses = 1,
  currentUser = null,
  canEdit = false,
  shortCloseReason = '',
} = {}) {
  const targetKg = Number(progress?.targetKg) || 0;
  const lastPassOutputKg = Number(progress?.lastPassOutputKg) || 0;
  const l2OutputKg = Number(progress?.l2OutputKg) || 0;
  const completionPct = targetKg > 0 ? round2((lastPassOutputKg / targetKg) * 100) : 0;
  const shortfallKg = targetKg > 0 ? round2(Math.max(0, targetKg - lastPassOutputKg)) : 0;
  const shortfallPct = targetKg > 0 ? round2(Math.max(0, 100 - completionPct)) : 0;

  const roles = assignedRolesOf(currentUser);
  const canEditRole = Boolean(canEdit || roles.some((r) => LAMINATION_EDIT_ROLES.includes(r)));
  const isManagerShortCloser = roles.some((r) => LAMINATION_SHORT_CLOSE_ROLES.includes(r));

  if (!canEditRole) {
    return {
      canEditRole: false,
      isManagerShortCloser,
      requiresPass2First: false,
      isShortClose: completionPct < LAMINATION_CLOSE_THRESHOLD_PCT,
      blockedForOperator: true,
      requiresReason: false,
      reasonValid: false,
      canClose: false,
      completionPct,
      shortfallKg,
      shortfallPct,
      messageEn: 'Read-only access. Store view cannot finish lamination jobs.',
      messageHi: 'केवल देखने की अनुमति। स्टोर व्यू से जॉब बंद नहीं किया जा सकता।',
    };
  }

  if (laminationPasses >= 2 && l2OutputKg <= 0) {
    return {
      canEditRole: true,
      isManagerShortCloser,
      requiresPass2First: true,
      isShortClose: true,
      blockedForOperator: !isManagerShortCloser,
      requiresReason: isManagerShortCloser,
      reasonValid: String(shortCloseReason || '').trim().length >= 5,
      canClose: false,
      completionPct,
      shortfallKg,
      shortfallPct,
      messageEn: 'Complete Pass 2 (L2) output before closing this 3-layer lamination job.',
      messageHi: 'इस 3-लेयर जॉब को बंद करने से पहले पास 2 (L2) पूरा करें।',
    };
  }

  const isShortClose = targetKg > 0 ? completionPct < LAMINATION_CLOSE_THRESHOLD_PCT : lastPassOutputKg <= 0;
  if (!isShortClose) {
    return {
      canEditRole: true,
      isManagerShortCloser,
      requiresPass2First: false,
      isShortClose: false,
      blockedForOperator: false,
      requiresReason: false,
      reasonValid: true,
      canClose: true,
      completionPct,
      shortfallKg,
      shortfallPct,
      messageEn: 'Output is at or above 90% of order qty. Ready to finish lamination stage.',
      messageHi: 'उत्पादन ऑर्डर के 90% या उससे अधिक है। लैमिनेशन चरण पूरा करने के लिए तैयार।',
    };
  }

  const trimmedReason = String(shortCloseReason || '').trim();
  const reasonValid = trimmedReason.length >= 5;

  if (!isManagerShortCloser) {
    return {
      canEditRole: true,
      isManagerShortCloser: false,
      requiresPass2First: false,
      isShortClose: true,
      blockedForOperator: true,
      requiresReason: true,
      reasonValid: false,
      canClose: false,
      completionPct,
      shortfallKg,
      shortfallPct,
      messageEn: `Output is ${completionPct}% (below 90%). A manager (Production, Plant Manager, or Admin) must confirm short-close.`,
      messageHi: `उत्पादन ${completionPct}% है (90% से कम)। शॉर्ट-क्लोज के लिए प्रोडक्शन/प्लांट मैनेजर या एडमिन की पुष्टि आवश्यक है।`,
    };
  }

  return {
    canEditRole: true,
    isManagerShortCloser: true,
    requiresPass2First: false,
    isShortClose: true,
    blockedForOperator: false,
    requiresReason: true,
    reasonValid,
    canClose: reasonValid,
    completionPct,
    shortfallKg,
    shortfallPct,
    messageEn: 'Output is below 90% of order qty. Enter a short-close reason to confirm.',
    messageHi: 'उत्पादन ऑर्डर मात्रा के 90% से कम है। पुष्टि के लिए शॉर्ट-क्लोज कारण लिखें।',
  };
}

/**
 * Checks input roll Meters Run against consumed kg using the owner's rule:
 * expected = initialMeters * (consumedKg / initialKg).
 * Returns a plain-language non-blocking amber warning note if gap exceeds configured tolerancePct.
 */
export function inputRollMetersWarning({
  metersRun,
  initialMeters,
  consumedKg,
  initialKg,
  tolerancePct = DEFAULT_METERS_WARNING_TOLERANCE_PCT,
} = {}) {
  const mRun = finitePositive(metersRun);
  const initM = finitePositive(initialMeters);
  const consKg = finitePositive(consumedKg);
  const initKg = finitePositive(initialKg);
  const tol = finitePositive(tolerancePct ?? DEFAULT_METERS_WARNING_TOLERANCE_PCT);
  if (!mRun || !initM || !consKg || !initKg || !tol) return null;

  const expectedMeters = Math.round((initM * consKg) / initKg);
  if (!(expectedMeters > 0)) return null;

  const pctGap = round2((Math.abs(mRun - expectedMeters) / expectedMeters) * 100);
  if (pctGap <= tol) return null;

  return {
    hasWarning: true,
    expectedMeters,
    pctGap,
    tolerancePct: tol,
    messageEn: `Check Meters Run: entered ${Math.round(mRun)} m vs ~${expectedMeters} m expected for ${round2(consKg)} kg (${pctGap}% diff > ±${tol}% limit — entry allowed).`,
    messageHi: `मीटर जांचें: ${round2(consKg)} kg के लिए अनुमानित ~${expectedMeters} m के मुकाबले ${Math.round(mRun)} m दर्ज किया (${pctGap}% अंतर > ±${tol}% सीमा — एंट्री जारी रहेगी)।`,
  };
}

/**
 * Computes auto display-only balance meters for an input roll (initial - meters run),
 * reusing printRunMeters helpers.
 */
export function displayBalanceMetersForInput(roll) {
  const before = metersBeforeRun(roll);
  const run = finiteNumber(roll?.metersRun);
  if (before !== null && run !== null && run >= 0) {
    return Math.max(0, Math.round(before - run));
  }
  return derivedBalanceMeters(roll);
}

/**
 * Plain-language draft validation for Lamination Workspace steps (never blocks
 * for adhesive mix ratio, GSM variance, wastage %, or low stock).
 */
export function validateLaminationWorkspaceDraft({
  pass = 1,
  laminationPasses = 1,
  inputRolls = [],
  substrateRoll = {},
  adhesiveGsmEntered = '',
  ncoKg = '',
  ohKg = '',
  wasteMeters = '',
  outputRolls = [],
} = {}) {
  const errors = [];
  if (pass > laminationPasses) {
    errors.push('Pass 2 (L2) is not configured on this job.');
  }

  const validInputs = (inputRolls || []).filter((r) => String(r.barcode || '').trim());
  if (validInputs.length === 0) {
    errors.push('Scan or select at least one input SFG roll.');
  }
  validInputs.forEach((roll, idx) => {
    const label = `Input roll #${idx + 1} (${roll.barcode})`;
    const cons = finiteNumber(roll.consumedKg);
    const avail = finiteNumber(roll.availableKg);
    if (!(cons > 0)) errors.push(`${label}: enter consumed kg greater than 0.`);
    if (avail !== null && cons !== null && cons > avail + 0.01) {
      errors.push(`${label}: consumed kg (${cons}) cannot exceed available (${avail} kg).`);
    }
    const mRun = finiteNumber(roll.metersRun);
    if (mRun === null || !(mRun > 0)) {
      errors.push(`${label}: enter Meters Run (not kg), greater than 0.`);
    }
    const before = finiteNumber(roll.lengthMetersBefore);
    if (before !== null && mRun !== null && mRun > before) {
      errors.push(`${label}: Meters Run (${mRun} m) cannot exceed roll length (${before} m).`);
    }
  });

  if (String(substrateRoll?.barcode || '').trim()) {
    const subCons = finiteNumber(substrateRoll.consumedKg);
    const subInit = finiteNumber(substrateRoll.initialKg);
    if (!(subCons > 0)) errors.push('Substrate film: enter consumed kg greater than 0.');
    if (subInit !== null && subCons !== null && subCons > subInit + 0.01) {
      errors.push(`Substrate film: consumed kg (${subCons}) exceeds available (${subInit} kg).`);
    }
  } else {
    errors.push('Select or scan the lamination substrate film roll.');
  }

  const gsm = finiteNumber(adhesiveGsmEntered);
  const nco = finiteNumber(ncoKg);
  const oh = finiteNumber(ohKg);
  const wMeters = finiteNumber(wasteMeters);
  if (gsm === null || gsm < 0) errors.push('Enter adhesive GSM (0 or greater).');
  if (nco === null || nco < 0) errors.push('Enter NCO kg (0 or greater).');
  if (oh === null || oh < 0) errors.push('Enter OH kg (0 or greater).');
  if (wMeters === null || wMeters < 0) errors.push('Enter waste meters (0 allowed).');

  if (!Array.isArray(outputRolls) || outputRolls.length === 0) {
    errors.push('Add at least one laminated output roll.');
  } else {
    outputRolls.forEach((out, idx) => {
      const label = `Output roll #${idx + 1}`;
      const gross = finiteNumber(out.grossKg);
      const tare = finiteNumber(out.tareKg) ?? 0;
      const len = finiteNumber(out.lengthMeters);
      if (gross === null || gross <= 0) errors.push(`${label}: enter gross kg.`);
      else if (gross <= tare) errors.push(`${label}: net kg must be greater than 0.`);
      if (len === null || !(len > 0)) errors.push(`${label}: enter laminated length (meters > 0).`);
    });
  }

  const inputTotalKg = validInputs.reduce((sum, roll) => sum + (finiteNumber(roll.consumedKg) || 0), 0);
  const substrateTotalKg = String(substrateRoll?.barcode || '').trim()
    ? (finiteNumber(substrateRoll.consumedKg) || 0)
    : 0;
  const adhesiveTotalKg = (nco !== null && nco > 0 ? nco : 0) + (oh !== null && oh > 0 ? oh : 0);
  const outputTotalNetKg = Array.isArray(outputRolls)
    ? outputRolls.reduce((sum, out) => {
        const explicitNet = finiteNumber(out.netKg);
        if (explicitNet !== null) return sum + Math.max(0, explicitNet);
        const gross = finiteNumber(out.grossKg);
        const tare = finiteNumber(out.tareKg) ?? 0;
        return sum + (gross !== null ? Math.max(0, gross - tare) : 0);
      }, 0)
    : 0;
  const massRefKg = round2(inputTotalKg + substrateTotalKg + adhesiveTotalKg);
  const massOutKg = round2(outputTotalNetKg);
  const massOverKg = round2(massOutKg - massRefKg);
  if (validInputs.length > 0 && Array.isArray(outputRolls) && outputRolls.length > 0 && massRefKg > 0 && massOverKg > LAMINATION_MASS_SLACK_KG) {
    const stageLabel = pass === 2 ? 'Lamination (Pass 2)' : 'Lamination (Pass 1)';
    errors.push(
      `${stageLabel}: output (${massOutKg.toFixed(2)} kg) exceeds parent + substrate + adhesive (${massRefKg.toFixed(2)} kg) by ${massOverKg.toFixed(2)} kg (limit ${LAMINATION_MASS_SLACK_KG.toFixed(2)} kg slack).`
    );
  }

  return {
    ok: errors.length === 0,
    errors,
  };
}

export function laminationOrderDraftKey(orderId) {
  return `lamination_draft_${cleanOrderIdToken(orderId) || String(orderId || '').trim()}`;
}
