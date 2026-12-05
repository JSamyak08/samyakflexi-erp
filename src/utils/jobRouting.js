/**
 * Canonical job routing derivation and strict order-to-record matching.
 * Shared by JobMasterDirectory, getOrderStageInfo, orderCsvReport, and orderDeadlineReminder.
 */

import { parseStructureToLayers } from './cylinderJobCardDraft.js';
import { resolveJobMaster } from './jobMasterGuardrails.js';

export const STANDARD_PIPELINE_STEPS = [
  { id: 'planning', label: 'Planning', stepNum: 0 },
  { id: 'printing', label: 'Printing', stepNum: 1 },
  { id: 'lamination', label: 'Lamination', stepNum: 2 },
  { id: 'slitting', label: 'Slitting', stepNum: 3 },
  { id: 'pouching_fg', label: 'Pouching / FG', stepNum: 4 },
  { id: 'dispatch', label: 'Dispatch', stepNum: 5 },
];

export function cleanOrderIdToken(id) {
  const token = String(id || '')
    .trim()
    .replace(/^(?:PR-|REC-)+/i, '')
    .trim()
    .toLowerCase();
  return token === 'n/a' ? '' : token;
}

export function cleanJobText(value) {
  return String(value || '').split('|||')[0].trim().toLowerCase();
}

export function buildAmbiguousJobNames(orders = []) {
  const counts = new Map();
  (orders || []).forEach((order) => {
    const key = cleanJobText(order?.jobName || order?.job_name);
    if (!key) return;
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  const ambiguous = new Set();
  counts.forEach((count, key) => {
    if (count > 1) ambiguous.add(key);
  });
  return ambiguous;
}

export function findUniqueOrderByJobName(orders = [], jobName, options = {}) {
  const target = cleanJobText(jobName);
  if (!target) return null;
  const ambiguous = options?.ambiguousNames instanceof Set ? options.ambiguousNames : null;
  if (ambiguous && ambiguous.has(target)) return null;
  const matches = (orders || []).filter((order) => order && cleanJobText(order.jobName || order.job_name) === target);
  return matches.length === 1 ? matches[0] : null;
}

export function findOrderByRecordStrict(orders = [], record = {}, options = {}) {
  if (!record || !Array.isArray(orders) || orders.length === 0) return null;
  const recOrderId = cleanOrderIdToken(record.orderId || record.order_id);
  if (recOrderId) {
    return orders.find((order) => order && cleanOrderIdToken(order.id) === recOrderId) || null;
  }
  const recId = cleanOrderIdToken(record.id);
  if (recId) {
    const byId = orders.find((order) => order && cleanOrderIdToken(order.id) === recId);
    if (byId) return byId;
  }
  return findUniqueOrderByJobName(orders, record.jobName || record.job_name, options);
}

export function batchCodeMatchesOrderId(batchCode, orderId) {
  const batch = String(batchCode || '').trim().toLowerCase();
  const oId = cleanOrderIdToken(orderId);
  if (!batch || !oId) return false;
  const escaped = oId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[-_])${escaped}(?=$|[-_])(?![0-9])`).test(batch);
}

export function resolveDispatchOrderChoice(orders = [], { orderId = '', jobName = '' } = {}) {
  const cleanId = cleanOrderIdToken(orderId);
  if (cleanId) {
    const matched = (orders || []).find((order) => order && cleanOrderIdToken(order.id) === cleanId) || null;
    return { matchedOrder: matched, ambiguous: false, error: '' };
  }
  const cleanName = cleanJobText(jobName);
  if (cleanName) {
    const matches = (orders || []).filter((order) => order && cleanJobText(order.jobName || order.job_name) === cleanName);
    if (matches.length > 1) {
      const displayName = String(jobName || '').split('|||')[0].trim();
      return {
        matchedOrder: null,
        ambiguous: true,
        error: `More than one order has job name ${displayName}. Pick the order before saving.`
      };
    }
    if (matches.length === 1) {
      return { matchedOrder: matches[0], ambiguous: false, error: '' };
    }
  }
  return { matchedOrder: null, ambiguous: false, error: '' };
}

/**
 * Matches a production record, transaction, or SFG/FG lot strictly to an order:
 * 1. If the row carries a usable order_id / orderId, it belongs ONLY to that order.
 * 2. Otherwise (legacy rows without order_id), optional whole-token barcode/batch check,
 *    then optional exact jobCode or unique cleaned jobName match (requires orders or ambiguousNames; fails closed).
 */
export function recordBelongsToOrder(
  item,
  order,
  {
    includeBatchId = true,
    matchJobName = true,
    matchJobCode = true,
    orders = null,
    ambiguousNames = null
  } = {}
) {
  if (!item || !order) return false;
  const oId = cleanOrderIdToken(order.id);
  const itemOrderId = cleanOrderIdToken(item.orderId || item.order_id);

  if (itemOrderId) {
    return Boolean(oId && itemOrderId === oId);
  }

  if (includeBatchId) {
    const itemBatch = item.sfgBatchCode || item.barcodeId || item.barcode || item.id || '';
    if (batchCodeMatchesOrderId(itemBatch, oId)) {
      return true;
    }
  } else if (oId && cleanOrderIdToken(item.id) === oId) {
    return true;
  }

  if (matchJobCode) {
    const oJobCode = cleanJobText(order.jobCode || order.job_code);
    const itemJobCode = cleanJobText(item.jobCode || item.job_code);
    if (oJobCode && itemJobCode && oJobCode === itemJobCode) {
      return true;
    }
  }

  if (!matchJobName) return false;
  const oJobName = cleanJobText(order.jobName || order.job_name);
  const itemJobName = cleanJobText(item.jobName || item.job_name);
  if (!oJobName || !itemJobName || oJobName !== itemJobName) return false;
  const ambiguous = ambiguousNames instanceof Set
    ? ambiguousNames
    : (Array.isArray(orders) && orders.length > 0 ? buildAmbiguousJobNames(orders) : null);
  return ambiguous ? !ambiguous.has(oJobName) : false;
}

/**
 * Auto-generate default Process Routing steps from laminate layers and available machines.
 */
export function generateDefaultRouting(
  layersList = [],
  availableMachines = [],
  { includePouching = false, idSeed = Date.now() } = {}
) {
  const list = Array.isArray(layersList) && layersList.length > 0
    ? layersList
    : [
        { id: 1, filmType: 'PET', micron: 12 },
        { id: 2, filmType: 'METPET', micron: 12 },
        { id: 3, filmType: 'Natural GP LD', micron: 35 },
      ];

  const machines = Array.isArray(availableMachines) ? availableMachines : [];
  const rotoMachine = machines.find((m) => (m.type || '').toLowerCase().includes('roto') || (m.name || '').toLowerCase().includes('roto') || (m.type || '').toLowerCase().includes('print'))
    || machines[0]
    || { id: 'MAC-ROTO-1', name: 'Rotogravure Press 1', type: 'Rotogravure', maxSpeedMpm: 250 };
  const lamMachine = machines.find((m) => (m.type || '').toLowerCase().includes('lam') || (m.name || '').toLowerCase().includes('lam'))
    || machines[1]
    || { id: 'MAC-LAM-1', name: 'Solventless Laminator 1', type: 'Lamination', maxSpeedMpm: 300 };
  const slitMachine = machines.find((m) => (m.type || '').toLowerCase().includes('slit') || (m.name || '').toLowerCase().includes('slit'))
    || machines[2]
    || { id: 'MAC-SLIT-1', name: 'High Speed Slitter 1', type: 'Slitting', maxSpeedMpm: 400 };
  const pouchMachine = machines.find((m) => (m.type || '').toLowerCase().includes('pouch') || (m.name || '').toLowerCase().includes('pouch'))
    || { id: 'MAC-POUCH-1', name: 'Pouch Making Machine 1', type: 'Pouching', maxSpeedMpm: 150 };

  const routing = [];
  let stepNo = 1;

  routing.push({
    id: `step-${idSeed}-${stepNo}`,
    stepNumber: stepNo++,
    operation: 'Rotogravure Printing',
    machineId: rotoMachine.id || 'MAC-ROTO-1',
    machineName: rotoMachine.name || 'Rotogravure Press',
    machineType: rotoMachine.type || 'Rotogravure',
    pass: 'Pass 1 (Single Pass)',
    stageOutput: 'Semi-Finished Goods (SFG)',
    stageDescription: `SFG - Printed Web (${list[0]?.filmType || 'PET'} ${list[0]?.micron || 12}µ)`,
    targetSpeedMpm: rotoMachine.maxSpeedMpm || 250,
    notes: '',
  });

  if (list.length >= 2) {
    routing.push({
      id: `step-${idSeed}-${stepNo}`,
      stepNumber: stepNo++,
      operation: 'Solventless Lamination',
      machineId: lamMachine.id || 'MAC-LAM-1',
      machineName: lamMachine.name || 'Solventless Laminator',
      machineType: lamMachine.type || 'Lamination',
      pass: 'Pass 1 (Layer 1 + Layer 2)',
      stageOutput: 'Semi-Finished Goods (SFG)',
      stageDescription: `SFG - 2-Ply Laminate (${list[0]?.filmType || 'L1'} + ${list[1]?.filmType || 'L2'})`,
      targetSpeedMpm: lamMachine.maxSpeedMpm || 280,
      notes: '',
    });
  }

  if (list.length >= 3) {
    routing.push({
      id: `step-${idSeed}-${stepNo}`,
      stepNumber: stepNo++,
      operation: 'Solventless Lamination',
      machineId: lamMachine.id || 'MAC-LAM-1',
      machineName: lamMachine.name || 'Solventless Laminator',
      machineType: lamMachine.type || 'Lamination',
      pass: 'Pass 2 (2-Ply + Layer 3)',
      stageOutput: 'Semi-Finished Goods (SFG)',
      stageDescription: 'SFG - 3-Ply Triplex Laminate',
      targetSpeedMpm: lamMachine.maxSpeedMpm || 260,
      notes: '',
    });
  }

  if (list.length >= 4) {
    routing.push({
      id: `step-${idSeed}-${stepNo}`,
      stepNumber: stepNo++,
      operation: 'Solventless Lamination',
      machineId: lamMachine.id || 'MAC-LAM-1',
      machineName: lamMachine.name || 'Solventless Laminator',
      machineType: lamMachine.type || 'Lamination',
      pass: 'Pass 3 (3-Ply + Layer 4)',
      stageOutput: 'Semi-Finished Goods (SFG)',
      stageDescription: 'SFG - 4-Ply Quadplex Laminate',
      targetSpeedMpm: lamMachine.maxSpeedMpm || 240,
      notes: '',
    });
  }

  routing.push({
    id: `step-${idSeed}-${stepNo}`,
    stepNumber: stepNo++,
    operation: 'Slitting & Rewinding',
    machineId: slitMachine.id || 'MAC-SLIT-1',
    machineName: slitMachine.name || 'High Speed Slitter',
    machineType: slitMachine.type || 'Slitting',
    pass: 'Single Pass',
    stageOutput: 'Semi-Finished Goods (SFG)',
    stageDescription: 'SFG - Slit Rolls',
    targetSpeedMpm: slitMachine.maxSpeedMpm || 400,
    notes: '',
  });

  if (includePouching) {
    routing.push({
      id: `step-${idSeed}-${stepNo}`,
      stepNumber: stepNo++,
      operation: 'Pouch Making & Sealing',
      machineId: pouchMachine.id || 'MAC-POUCH-1',
      machineName: pouchMachine.name || 'Pouch Making Machine',
      machineType: pouchMachine.type || 'Pouching',
      pass: 'Single Pass',
      stageOutput: 'Semi-Finished Goods (SFG)',
      stageDescription: 'Finished Pouches',
      targetSpeedMpm: pouchMachine.maxSpeedMpm || 150,
      notes: '',
    });
  }

  routing.push({
    id: `step-${idSeed}-${stepNo}`,
    stepNumber: stepNo++,
    operation: 'Final Inspection & Dispatch',
    machineId: 'MANUAL-PACKING',
    machineName: 'Dispatch Bay',
    machineType: 'Packing / QC',
    pass: 'Final Stage',
    stageOutput: 'Finished Goods (FG)',
    stageDescription: 'Finished Goods (FG) - Ready for Dispatch',
    targetSpeedMpm: 0,
    notes: '',
  });

  return routing;
}

function usableStructureText(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (['—', '-', 'n/a', 'na', 'not recorded', 'none'].includes(text.toLowerCase())) return '';
  return text;
}

function classifyRoutingOperations(steps) {
  const flags = {
    printing: false,
    lamination: false,
    slitting: false,
    pouching_fg: false,
    hasRecognizedStep: false,
  };
  for (const step of steps || []) {
    if (!step || typeof step !== 'object') continue;
    const op = String(step.operation || step.machineType || step.stageDescription || '').toLowerCase();
    if (!op.trim()) continue;
    if (/print|roto/.test(op)) {
      flags.printing = true;
      flags.hasRecognizedStep = true;
    } else if (/lam/.test(op)) {
      flags.lamination = true;
      flags.hasRecognizedStep = true;
    } else if (/slit|rewinder|doctor/.test(op)) {
      flags.slitting = true;
      flags.hasRecognizedStep = true;
    } else if (/pouch|bag|sachet/.test(op)) {
      flags.pouching_fg = true;
      flags.hasRecognizedStep = true;
    } else if (/dispatch|packing|final/.test(op)) {
      flags.hasRecognizedStep = true;
    }
  }
  return flags;
}

function detectPouchForm(order, jobMaster) {
  const candidates = [
    jobMaster?.materialForm,
    jobMaster?.orderType,
    jobMaster?.materialFormat,
    jobMaster?.supplyFormat,
    order?.orderType,
    order?.materialFormat,
    order?.materialForm,
    order?.jobDetails?.orderType,
    order?.jobDetails?.materialFormat,
    order?.supplyFormat,
    order?.calculationDetails?.orderType,
  ];
  for (const raw of candidates) {
    const val = String(raw || '').trim().toLowerCase();
    if (!val) continue;
    if (/pouch|bag|sachet/.test(val)) return true;
    if (/reel|roll/.test(val)) return false;
  }
  const pouchType = String(jobMaster?.pouchType || '').trim().toLowerCase();
  if (pouchType && pouchType !== 'none' && pouchType !== 'n/a') return true;
  return false;
}

/**
 * Returns the ordered stage steps that apply to an order using:
 * 1) Job Master / order processRouting
 * 2) Derived routing from layer structure and form type via generateDefaultRouting
 * 3) Fallback to all 6 standard steps if no usable routing exists
 * Any stage with real posted work for this order is always kept visible.
 */
export function resolveOrderPipelineSteps(order, dispatchContext = null, worked = {}) {
  const jobMasters = Array.isArray(dispatchContext?.jobMasters) ? dispatchContext.jobMasters : [];
  const jobMaster = dispatchContext?.jobMaster || (jobMasters.length > 0 ? resolveJobMaster({ order, jobMasters }).jobMaster : null);

  const routingCandidates = [
    dispatchContext?.processRouting,
    jobMaster?.processRouting,
    jobMaster?.routingSteps,
    order?.processRouting,
    order?.jobDetails?.processRouting,
    order?.routingSteps,
  ];
  const explicitRouting = routingCandidates.find((arr) => Array.isArray(arr) && arr.length > 0) || null;

  let includeMap = null;
  if (explicitRouting) {
    const classified = classifyRoutingOperations(explicitRouting);
    if (classified.hasRecognizedStep) {
      includeMap = classified;
    }
  }

  if (!includeMap) {
    const layerCandidates = [
      jobMaster?.layers,
      order?.layers,
      order?.jobDetails?.layers,
    ];
    let layers = layerCandidates.find((arr) => Array.isArray(arr) && arr.length > 0) || null;
    if (!layers) {
      const struct = usableStructureText(
        jobMaster?.structure || jobMaster?.filmStructure || order?.structure || order?.jobDetails?.structure
      );
      if (struct) {
        const parsed = parseStructureToLayers(struct);
        if (parsed.length > 0) layers = parsed;
      }
    }

    if (layers && layers.length > 0) {
      const isPouch = detectPouchForm(order, jobMaster);
      const derived = generateDefaultRouting(layers, [], { includePouching: isPouch, idSeed: 'derived' });
      includeMap = classifyRoutingOperations(derived);
    }
  }

  if (!includeMap) {
    return STANDARD_PIPELINE_STEPS;
  }

  return STANDARD_PIPELINE_STEPS.filter((step) => {
    if (step.id === 'planning' || step.id === 'dispatch') return true;
    return Boolean(includeMap[step.id] || worked[step.id]);
  });
}
