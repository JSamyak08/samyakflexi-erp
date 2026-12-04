/**
 * Roll lineage from raw film through printing, lamination, slitting and pouching.
 * Missing weights stay "Not recorded". A parent input is not split across child rolls.
 */

import { CONSUME_MASS_SLACK_KG } from './consumeRollEntries.js';
import { NOT_RECORDED, computeDryInkSolids, finiteNumber } from './productionRecordQuality.js';
import { isRevertedConsumption } from './revertConsumption.js';
import { collectRecordBarcodeRefs } from './inventoryRollStatuses.js';

export { CONSUME_MASS_SLACK_KG };

const STAGE_ORDER = {
  printing: 10,
  lamination1: 20,
  lamination2: 30,
  slitting: 40,
  pouching: 50,
  dispatch: 60,
  process: 70
};

export function stageKeyFromName(name = '') {
  const text = String(name || '').toLowerCase();
  if (text.includes('dispatch') || text.includes('pack')) return 'dispatch';
  if (text.includes('pouch')) return 'pouching';
  if (text.includes('slit')) return 'slitting';
  if (text.includes('pass 2') || text.includes('second')) return 'lamination2';
  if (text.includes('lam')) return 'lamination1';
  if (text.includes('print')) return 'printing';
  return 'process';
}

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function kgOrNull(value) {
  const number = finiteNumber(value);
  return number === null ? null : number;
}

function substrateEntries(log) {
  const rows = [];
  if (Array.isArray(log?.substrate2Rolls) && log.substrate2Rolls.length > 0) rows.push(...log.substrate2Rolls);
  else if (log?.substrate2) rows.push(log.substrate2);
  if (Array.isArray(log?.substrate3Rolls) && log.substrate3Rolls.length > 0) rows.push(...log.substrate3Rolls);
  else if (log?.substrate3) rows.push(log.substrate3);
  return rows.filter((row) => row && (row.barcode || row.barcodeId || kgOrNull(row.consumedKg) > 0));
}

function outputEntries(log) {
  if (Array.isArray(log?.outputRolls) && log.outputRolls.length > 0) return log.outputRolls;
  if (log?.outputRoll && (log.outputRoll.barcode || log.outputRoll.netWeightKg)) return [log.outputRoll];
  return [];
}

function isFgOutput(roll, stage) {
  // Intermediate manufacturing stages NEVER produce Finished Goods
  if (stage === 'printing' || stage === 'lamination1' || stage === 'lamination2' || stage === 'dispatch') {
    return false;
  }
  const type = String(roll?.outputType || roll?.rollType || '').toUpperCase();
  const code = String(roll?.barcode || roll?.barcodeId || '');
  return stage === 'slitting' || stage === 'pouching' || type === 'FG' || code.startsWith('FG-');
}

function laminationAdhesiveFromLog(log, stage) {
  if (stage !== 'lamination1' && stage !== 'lamination2') return { kg: 0, hasField: false };
  const sb = log?.scrapBreakdown && typeof log.scrapBreakdown === 'object' ? log.scrapBreakdown : {};
  const candidates = stage === 'lamination2'
    ? [log?.adhesiveConsumedL2Kg, sb.adhesiveConsumedL2Kg, log?.adhesiveKg, sb.adhesiveKg]
    : [log?.adhesiveConsumedL1Kg, sb.adhesiveConsumedL1Kg, log?.adhesiveKg, sb.adhesiveKg];
  const hasField = candidates.some((val) => val !== undefined && val !== null && !(typeof val === 'string' && val.trim() === ''));
  for (const val of candidates) {
    const parsed = kgOrNull(val);
    if (parsed !== null) {
      return { kg: round2(Math.max(0, parsed)), hasField };
    }
  }
  return { kg: 0, hasField };
}

function positiveKg(val) {
  const number = kgOrNull(val);
  return number !== null && number > 0 ? round2(number) : null;
}

function consumptionLogKey(log, stage, consumedKg) {
  const explicitId = String(log?.id || log?.laminationRunId || '').trim();
  if (explicitId) return `id:${explicitId}`;
  const ts = String(log?.timestamp || log?.consumedAt || log?.createdAt || log?.date || '').trim();
  if (ts) return `${stage}::${ts}::${consumedKg ?? ''}`;
  return null;
}

function emptyStep(stage, label) {
  return {
    stage,
    label,
    inputKg: null,
    outputKg: null,
    addedSubstrateKg: null,
    addedAdhesiveKg: null,
    gainKg: null,
    lossKg: null,
    gainPct: null,
    lossPct: null,
    inputStatus: NOT_RECORDED,
    outputStatus: NOT_RECORDED,
    children: [],
    findings: []
  };
}

function applyDelta(step, { deferLaminationBlock = false } = {}) {
  if (step.inputKg === null || step.outputKg === null) {
    step.findings.push({ level: 'warn', message: `${step.label}: weight is ${NOT_RECORDED}.` });
    return;
  }
  const isLam = step.stage.startsWith('lamination');
  const reference = round2(step.inputKg + (step.addedSubstrateKg || 0) + (isLam ? (step.addedAdhesiveKg || 0) : 0));
  const base = isLam ? reference : step.inputKg;
  const delta = round2(step.outputKg - base);
  const pct = base > 0 ? (Math.abs(delta) / base) * 100 : null;
  if (delta > 0) {
    step.gainKg = delta;
    step.gainPct = pct === null ? null : round2(pct);
  } else if (delta < 0) {
    step.lossKg = round2(Math.abs(delta));
    step.lossPct = pct === null ? null : round2(pct);
  } else {
    step.gainKg = 0;
    step.lossKg = 0;
  }
  if (isLam && !deferLaminationBlock) {
    const over = round2(step.outputKg - reference);
    if (over > CONSUME_MASS_SLACK_KG) {
      step.findings.push({
        level: 'block',
        message: `${step.label}: output (${step.outputKg.toFixed(2)} kg) exceeds parent + substrate + adhesive (${reference.toFixed(2)} kg) by ${over.toFixed(2)} kg (limit ${CONSUME_MASS_SLACK_KG.toFixed(2)} kg slack).`
      });
    }
  }
  // Entry-time process-loss and wastage threshold blocks/warnings were removed in PR-2.
}

export function buildRollLineage(record = {}, { inventoryRolls = [], sfgGoods = [] } = {}) {
  const findings = [];
  const rawSteps = [];
  const knownOutputs = new Set();

  const rollByCode = new Map();
  const rollCapacityByCode = new Map();
  for (const invRoll of inventoryRolls || []) {
    const code = String(invRoll?.barcodeId || invRoll?.barcode || invRoll?.id || '').trim().toLowerCase();
    if (!code) continue;
    if (!rollByCode.has(code)) rollByCode.set(code, invRoll);
    const cap = positiveKg(invRoll?.netWeightKg ?? invRoll?.net_weight_kg ?? invRoll?.initialKg ?? invRoll?.initial_kg);
    if (cap !== null && !rollCapacityByCode.has(code)) rollCapacityByCode.set(code, cap);
  }
  const sfgCapacityByCode = new Map();
  for (const lot of sfgGoods || []) {
    const code = String(lot?.sfgBatchCode || lot?.sfg_batch_code || lot?.barcodeId || lot?.barcode || '').trim().toLowerCase();
    if (!code) continue;
    const cap = positiveKg(lot?.totalNetKg ?? lot?.total_net_kg ?? lot?.netWeightKg ?? lot?.net_weight_kg ?? lot?.initialKg ?? lot?.initial_kg);
    if (cap !== null && !sfgCapacityByCode.has(code)) sfgCapacityByCode.set(code, cap);
  }
  const capacityFor = (codeKey, kind) => (
    kind === 'parent'
      ? (sfgCapacityByCode.get(codeKey) ?? rollCapacityByCode.get(codeKey) ?? null)
      : (rollCapacityByCode.get(codeKey) ?? sfgCapacityByCode.get(codeKey) ?? null)
  );

  const inputs = Array.isArray(record.inputRollsList) ? record.inputRollsList : [];
  let printInput = inputs.reduce((sum, roll) => sum + (kgOrNull(roll?.consumedWeightKg) || 0), 0);
  let printInputKnown = inputs.some((roll) => kgOrNull(roll?.consumedWeightKg) > 0);
  inputs.forEach((roll) => {
    const code = String(roll?.barcodeId || roll?.barcode || '').trim();
    if (code) knownOutputs.add(code.toLowerCase());
  });

  // Pre-index raw materials list barcodes
  (record.materialsList || []).forEach((m) => {
    const code = String(m?.barcode || m?.barcodeId || '').trim();
    if (code) knownOutputs.add(code.toLowerCase());
  });

  // Register SFG printing lot codes for this order
  if (record.orderId) {
    const oId = String(record.orderId).trim().toLowerCase();
    knownOutputs.add(`sfg-lot-${oId}`);
    knownOutputs.add(`sfg-lot-${oId.replace(/[^a-z0-9]/g, '')}`);
    knownOutputs.add(oId);
  }
  if (record.jobCode) {
    const jCode = String(record.jobCode).trim().toLowerCase();
    knownOutputs.add(`sfg-lot-${jCode}`);
    knownOutputs.add(jCode);
  }
  if (record.jobMasterId) {
    knownOutputs.add(`sfg-lot-${String(record.jobMasterId).trim().toLowerCase()}`);
  }

  // Pre-index all output roll barcodes across ALL SFG consumptions
  (record.sfgConsumptions || []).forEach((log) => {
    if (isRevertedConsumption(log)) return;
    outputEntries(log).forEach((roll) => {
      const code = String(roll.barcode || roll.barcodeId || '').trim().toLowerCase();
      if (code) knownOutputs.add(code);
    });
  });

  // If raw input rolls were not individually scanned at press, fallback to primary film issue
  if (!printInputKnown && Array.isArray(record.materialsList) && record.materialsList.length > 0) {
    const primaryFilm = record.materialsList.find((m) => {
      const text = `${m.filmType || ''} ${m.category || ''} ${m.itemName || ''}`.toLowerCase();
      const isInkOrSolvent = text.includes('ink') || text.includes('solvent') || text.includes('reducer') || text.includes('retarder') || text.includes('ethyl');
      const isAdh = text.includes('adhesive') || text.includes('hardener') || text.includes('polyurethane');
      const isCore = text.includes('core');
      return !isInkOrSolvent && !isAdh && !isCore && (text.includes('film') || /pet|bopp|cpp|ld|pe|poly|foil|met/i.test(text));
    });
    const matNetKg = kgOrNull(primaryFilm?.netConsumedQtyKg ?? primaryFilm?.consumedKg ?? primaryFilm?.issueQtyKg);
    if (matNetKg !== null && matNetKg > 0) {
      printInput = matNetKg;
      printInputKnown = true;
    }
  }

  const widths = inputs.map((roll) => kgOrNull(roll?.widthMm)).filter((value) => value !== null);
  const dry = computeDryInkSolids({
    inputKg: printInputKnown ? printInput : null,
    outputKg: record.printedOutputKg,
    inputWidthMm: widths.length ? Math.max(...widths) : null,
    printWidthMm: record.printWidthMm,
    meters: record.actualMetersPrinted,
    plainSettingKg: record.printingPlainSettingWastageKg,
    printingWastageKg: record.printingWastageKg
  });

  const printing = emptyStep('printing', 'Printing');
  if (printInputKnown) {
    printing.inputKg = round2(printInput);
    printing.inputStatus = 'recorded';
  }
  if (dry.status !== NOT_RECORDED) {
    printing.outputKg = round2(finiteNumber(record.printedOutputKg));
    printing.outputStatus = 'recorded';
    if (dry.dryInkSolidsKg > 0) printing.gainKg = dry.dryInkSolidsKg;
    else if (dry.dryInkSolidsKg < 0) printing.lossKg = round2(Math.abs(dry.dryInkSolidsKg));
    else {
      printing.gainKg = 0;
      printing.lossKg = 0;
    }
    printing.dryInkSolidsKg = dry.dryInkSolidsKg;
    printing.dryInkGsm = dry.gsm;
    const base = dry.effectiveInputKg || printing.inputKg;
    if (printing.gainKg && base) printing.gainPct = round2((printing.gainKg / base) * 100);
    if (printing.lossKg && base) printing.lossPct = round2((printing.lossKg / base) * 100);
  } else if (printInputKnown || finiteNumber(record.printedOutputKg) !== null) {
    printing.findings.push({ level: 'warn', message: `Printing: weight is ${NOT_RECORDED}.` });
  }
  if (printing.inputKg !== null || printing.outputKg !== null || printing.findings.length) rawSteps.push(printing);

  // Sort SFG consumptions in physical manufacturing sequence
  const sortedConsumptions = (record.sfgConsumptions || []).map((log, originalIdx) => ({ log, originalIdx })).sort((a, b) => {
    const stageA = stageKeyFromName(a.log?.targetProcess);
    const stageB = stageKeyFromName(b.log?.targetProcess);
    const orderA = STAGE_ORDER[stageA] || 99;
    const orderB = STAGE_ORDER[stageB] || 99;
    if (orderA !== orderB) return orderA - orderB;
    return a.originalIdx - b.originalIdx;
  });

  const activeLogs = sortedConsumptions.filter(({ log }) => !isRevertedConsumption(log));
  const recordLamAdhesive = {
    lamination1: Math.max(0, kgOrNull(record?.adhesiveConsumedL1Kg) || 0),
    lamination2: Math.max(0, kgOrNull(record?.adhesiveConsumedL2Kg) || 0),
  };
  const lamStageMeta = { lamination1: { count: 0, anyLogAdhesive: false }, lamination2: { count: 0, anyLogAdhesive: false } };
  activeLogs.forEach(({ log }) => {
    const st = stageKeyFromName(log?.targetProcess);
    if (lamStageMeta[st]) {
      lamStageMeta[st].count += 1;
      if (laminationAdhesiveFromLog(log, st).hasField) lamStageMeta[st].anyLogAdhesive = true;
    }
  });

  const codeUsage = new Map();
  const trackCodeUsage = (step, rawCode, kind, kg, logKey, seenInLog) => {
    const cleanCode = String(rawCode || '').trim();
    if (!cleanCode) return;
    const key = cleanCode.toLowerCase();
    let entry = codeUsage.get(key);
    if (!entry) {
      entry = { displayCode: cleanCode, kind, totalKg: 0, count: 0, logKeys: new Set(), duplicateLogged: false, lastStep: step };
      codeUsage.set(key, entry);
    }
    if (seenInLog.has(key) || (logKey && entry.logKeys.has(logKey))) {
      if (!entry.duplicateLogged) {
        step.findings.push({ level: 'block', message: `Roll ${entry.displayCode}: the same consumption is recorded twice.` });
        entry.duplicateLogged = true;
      }
    }
    seenInLog.add(key);
    if (logKey) entry.logKeys.add(logKey);
    entry.totalKg = round2(entry.totalKg + (kg || 0));
    entry.count += 1;
    entry.lastStep = step;
  };
  activeLogs.forEach(({ log, originalIdx: index }) => {
    const stage = stageKeyFromName(log?.targetProcess);
    const label = log?.targetProcess || stage;
    const step = emptyStep(stage, label);
    const seenInLog = new Set();
    const parent = kgOrNull(log?.consumedKg);
    const substrates = substrateEntries(log);
    const substrateKg = substrates.reduce((sum, row) => sum + (kgOrNull(row.consumedKg) || 0), 0);
    const substrateKnown = substrates.some((row) => kgOrNull(row.consumedKg) !== null);
    const logAdhesive = laminationAdhesiveFromLog(log, stage);
    const meta = lamStageMeta[stage];
    const singleLogRecordAdhesive = meta && meta.count === 1 && !meta.anyLogAdhesive ? (recordLamAdhesive[stage] || 0) : 0;
    const deferLamToGroup = Boolean(meta && meta.count > 1 && !meta.anyLogAdhesive && (recordLamAdhesive[stage] || 0) > 0);
    const stepAdhesiveKg = round2(logAdhesive.hasField ? logAdhesive.kg : singleLogRecordAdhesive);
    if (parent !== null || substrateKnown) {
      step.inputKg = round2((parent || 0));
      step.addedSubstrateKg = substrateKnown ? round2(substrateKg) : 0;
      step.addedAdhesiveKg = stage.startsWith('lamination') ? stepAdhesiveKg : 0;
      step.inputStatus = 'recorded';
    }
    const outputs = outputEntries(log);
    const outputKnown = outputs.some((roll) => kgOrNull(roll.netWeightKg ?? roll.weightKg) !== null);
    if (outputKnown) {
      step.outputKg = round2(outputs.reduce((sum, roll) => sum + (kgOrNull(roll.netWeightKg ?? roll.weightKg) || 0), 0));
      step.outputStatus = 'recorded';
    }
    step.children = outputs.map((roll) => ({
      barcode: roll.barcode || roll.barcodeId || NOT_RECORDED,
      outputKg: kgOrNull(roll.netWeightKg ?? roll.weightKg),
      inputKg: null,
      inputStatus: NOT_RECORDED,
      outputType: roll.outputType || (isFgOutput(roll, stage) ? 'FG' : 'SFG')
    }));
    step.substrates = substrates.map((row) => ({
      barcode: row.barcode || row.barcodeId || NOT_RECORDED,
      filmType: row.filmType || NOT_RECORDED,
      consumedKg: kgOrNull(row.consumedKg)
    }));

    const parentCode = String(log?.sfgBatchCode || '').trim().toLowerCase();
    if (parentCode) {
      trackCodeUsage(step, log.sfgBatchCode, 'parent', parent || 0, consumptionLogKey(log, stage, parent), seenInLog);
      if (!knownOutputs.has(parentCode) && rawSteps.length > 0) {
        step.findings.push({ level: 'warn', message: `${label}: input ${log.sfgBatchCode} does not trace to a prior output.` });
      }
    }
    substrates.forEach((row) => {
      const rawSubCode = String(row.barcode || row.barcodeId || '').trim();
      if (!rawSubCode) return;
      const consumed = kgOrNull(row.consumedKg);
      trackCodeUsage(step, rawSubCode, 'substrate', consumed || 0, consumptionLogKey(log, stage, consumed), seenInLog);
      const initial = kgOrNull(row.initialKg);
      if (initial !== null && consumed !== null && consumed > initial + CONSUME_MASS_SLACK_KG) {
        step.findings.push({ level: 'block', message: `Roll ${rawSubCode.toLowerCase()} consumes more than its available weight.` });
      }
    });
    if (parent !== null) {
      const available = kgOrNull(log?.availableKg ?? log?.initialKg);
      if (available !== null && parent > available + CONSUME_MASS_SLACK_KG) {
        step.findings.push({ level: 'block', message: `${label}: consumed ${parent} kg is above the available ${available} kg.` });
      }
    }

    if (stage === 'dispatch') {
      // Dispatch packing packs already-finished goods; output matches packed input weight
      if (!outputKnown && step.inputKg !== null) {
        step.outputKg = step.inputKg;
        step.outputStatus = 'recorded';
        step.gainKg = 0;
        step.lossKg = 0;
      } else {
        applyDelta(step);
      }
    } else {
      applyDelta(step, { deferLaminationBlock: deferLamToGroup });
    }

    outputs.forEach((roll) => {
      const code = String(roll.barcode || roll.barcodeId || '').trim().toLowerCase();
      if (code) knownOutputs.add(code);
      if (isFgOutput(roll, stage) && !log?.orderId && !record?.orderId) {
        step.findings.push({ level: 'warn', message: `FG roll ${roll.barcode || roll.barcodeId || index + 1} has no order.` });
      }
    });
    rawSteps.push(step);
  });

  for (const [key, usage] of codeUsage.entries()) {
    const cap = capacityFor(key, usage.kind);
    if (cap !== null) {
      if (usage.totalKg > cap + CONSUME_MASS_SLACK_KG) {
        const countLabel = `${usage.count} ${usage.count === 1 ? 'entry' : 'entries'}`;
        usage.lastStep.findings.push({
          level: 'block',
          message: `Roll ${usage.displayCode}: ${usage.totalKg} kg consumed in ${countLabel}, more than its ${cap} kg.`
        });
      }
    } else if (usage.count > 1 && !usage.duplicateLogged) {
      usage.lastStep.findings.push({
        level: 'warn',
        message: `Roll ${usage.displayCode} is used in ${usage.count} entries; check these are partial consumptions.`
      });
    }
  }

  // Group rawSteps into summarized steps per manufacturing stage
  const stageGroups = new Map();
  rawSteps.forEach((step) => {
    const key = step.stage;
    if (!stageGroups.has(key)) {
      stageGroups.set(key, {
        stage: step.stage,
        label: step.label,
        inputKg: 0,
        hasInput: false,
        addedSubstrateKg: 0,
        hasSubstrate: false,
        addedAdhesiveKg: 0,
        hasAdhesive: false,
        outputKg: 0,
        hasOutput: false,
        gainKg: 0,
        hasGain: false,
        lossKg: 0,
        hasLoss: false,
        dryInkSolidsKg: step.dryInkSolidsKg,
        dryInkGsm: step.dryInkGsm,
        children: [],
        substrates: [],
        findings: []
      });
    }
    const grp = stageGroups.get(key);
    if (step.inputKg !== null) {
      grp.inputKg = round2(grp.inputKg + step.inputKg);
      grp.hasInput = true;
    }
    if (step.addedSubstrateKg !== null && step.addedSubstrateKg > 0) {
      grp.addedSubstrateKg = round2(grp.addedSubstrateKg + step.addedSubstrateKg);
      grp.hasSubstrate = true;
    }
    if (step.addedAdhesiveKg !== null && step.addedAdhesiveKg > 0) {
      grp.addedAdhesiveKg = round2(grp.addedAdhesiveKg + step.addedAdhesiveKg);
      grp.hasAdhesive = true;
    }
    if (step.outputKg !== null) {
      grp.outputKg = round2(grp.outputKg + step.outputKg);
      grp.hasOutput = true;
    }
    if (step.gainKg !== null) {
      grp.gainKg = round2(grp.gainKg + step.gainKg);
      grp.hasGain = true;
    }
    if (step.lossKg !== null) {
      grp.lossKg = round2(grp.lossKg + step.lossKg);
      grp.hasLoss = true;
    }
    if (Array.isArray(step.children)) grp.children.push(...step.children);
    if (Array.isArray(step.substrates)) grp.substrates.push(...step.substrates);
    if (Array.isArray(step.findings)) grp.findings.push(...step.findings);
  });

  const stageLabels = {
    printing: 'Printing',
    lamination1: 'Lamination (Pass 1)',
    lamination2: 'Lamination (Pass 2)',
    slitting: 'Slitting & Rewinding',
    pouching: 'Pouching / Conversion',
    dispatch: 'Dispatch Packing'
  };

  // Apply record-level lamination adhesive when multi-lot logs omitted per-log adhesive
  for (const grp of stageGroups.values()) {
    const meta = lamStageMeta[grp.stage];
    if (meta && meta.count > 1 && !meta.anyLogAdhesive && (recordLamAdhesive[grp.stage] || 0) > 0 && grp.hasInput && grp.hasOutput) {
      grp.addedAdhesiveKg = round2(recordLamAdhesive[grp.stage]);
      grp.hasAdhesive = true;
      const deltaCheck = { ...grp, findings: [] };
      applyDelta(deltaCheck);
      grp.gainKg = deltaCheck.gainKg ?? 0;
      grp.hasGain = deltaCheck.gainKg !== null;
      grp.lossKg = deltaCheck.lossKg ?? 0;
      grp.hasLoss = deltaCheck.lossKg !== null;
      grp.findings.push(...deltaCheck.findings);
    }
  }

  const summarizedSteps = Array.from(stageGroups.values())
    .sort((a, b) => (STAGE_ORDER[a.stage] || 99) - (STAGE_ORDER[b.stage] || 99))
    .map((grp) => ({
      stage: grp.stage,
      label: stageLabels[grp.stage] || grp.label,
      inputKg: grp.hasInput ? grp.inputKg : null,
      inputStatus: grp.hasInput ? 'recorded' : NOT_RECORDED,
      addedSubstrateKg: grp.hasSubstrate ? grp.addedSubstrateKg : 0,
      addedAdhesiveKg: grp.hasAdhesive ? grp.addedAdhesiveKg : 0,
      outputKg: grp.hasOutput ? grp.outputKg : null,
      outputStatus: grp.hasOutput ? 'recorded' : NOT_RECORDED,
      gainKg: grp.hasGain && grp.gainKg > 0 ? grp.gainKg : (grp.hasGain ? 0 : null),
      lossKg: grp.hasLoss && grp.lossKg > 0 ? grp.lossKg : (grp.hasLoss ? 0 : null),
      dryInkSolidsKg: grp.dryInkSolidsKg,
      dryInkGsm: grp.dryInkGsm,
      children: grp.children,
      substrates: grp.substrates,
      findings: Array.from(new Map(grp.findings.map(f => [`${f.level}:${f.message}`, f])).values())
    }));

  const steps = summarizedSteps;

  const rawInputKg = printing.inputKg;
  const addedSubstrateKg = round2(steps.reduce((sum, step) => sum + (step.addedSubstrateKg || 0), 0));
  const fgRolls = rawSteps.flatMap((step) => step.children.filter((child) => child.outputType === 'FG' && child.outputKg !== null));
  const fgOutputKg = fgRolls.length ? round2(fgRolls.reduce((sum, roll) => sum + roll.outputKg, 0)) : null;
  const totalGainKg = round2(steps.reduce((sum, step) => sum + (step.gainKg || 0), 0));
  const totalLossKg = round2(steps.reduce((sum, step) => sum + (step.lossKg || 0), 0));
  const denominator = (rawInputKg || 0) + addedSubstrateKg;
  const netYieldPct = fgOutputKg !== null && denominator > 0 ? round2((fgOutputKg / denominator) * 100) : null;

  steps.forEach((step) => step.findings.forEach((finding) => findings.push(finding)));
  const uniqueFindings = Array.from(
    new Map(findings.map((f) => [`${f.level}:${f.message}`, f])).values()
  );

  const perStage = {};
  steps.forEach((step) => {
    if (!perStage[step.stage]) {
      perStage[step.stage] = { stage: step.stage, inputKg: 0, outputKg: 0, gainKg: 0, lossKg: 0, inputKnown: false, outputKnown: false };
    }
    const bucket = perStage[step.stage];
    if (step.inputKg !== null) {
      bucket.inputKg = round2(bucket.inputKg + step.inputKg + (step.addedSubstrateKg || 0) + (step.addedAdhesiveKg || 0));
      bucket.inputKnown = true;
    }
    if (step.outputKg !== null) {
      bucket.outputKg = round2(bucket.outputKg + step.outputKg);
      bucket.outputKnown = true;
    }
    bucket.gainKg = round2(bucket.gainKg + (step.gainKg || 0));
    bucket.lossKg = round2(bucket.lossKg + (step.lossKg || 0));
  });

  const resolvedRolls = [];
  const seenResolved = new Set();
  const visitBarcode = (rawCode, depth = 0) => {
    if (depth > 5) return;
    const clean = String(rawCode || '').trim();
    const key = clean.toLowerCase();
    if (!key || seenResolved.has(key)) return;
    const hit = rollByCode.get(key);
    if (!hit) return;
    seenResolved.add(key);
    resolvedRolls.push(hit);
    for (const parentCode of hit.inputBarcodeIds || []) visitBarcode(parentCode, depth + 1);
    if (hit.parentBarcodeId) visitBarcode(hit.parentBarcodeId, depth + 1);
  };
  for (const code of collectRecordBarcodeRefs(record)) visitBarcode(code, 0);

  return {
    steps,
    rawSteps,
    summarizedSteps,
    resolvedRolls,
    findings: uniqueFindings,
    summary: {
      rawInputKg,
      addedSubstrateKg: steps.some((step) => step.addedSubstrateKg) ? addedSubstrateKg : (steps.length ? 0 : null),
      fgOutputKg,
      totalGainKg: steps.some((step) => step.gainKg !== null || step.lossKg !== null) ? totalGainKg : null,
      totalLossKg: steps.some((step) => step.gainKg !== null || step.lossKg !== null) ? totalLossKg : null,
      netYieldPct,
      perStage: Object.values(perStage)
    }
  };
}

export function lineageProblems(record, options = {}) {
  const lineage = buildRollLineage(record, options);
  return {
    blocks: lineage.findings.filter((finding) => finding.level === 'block').map((finding) => finding.message),
    warnings: lineage.findings.filter((finding) => finding.level === 'warn').map((finding) => finding.message)
  };
}

export function assessConsumeStep({ stage, inputKg, substrateKg = 0, adhesiveKg = 0, outputKg, barcode, availableKg } = {}) {
  const isLam2 = stageKeyFromName(stage) === 'lamination2';
  const cleanAdhesive = kgOrNull(adhesiveKg) || 0;
  const log = {
    targetProcess: stage,
    consumedKg: inputKg,
    availableKg,
    sfgBatchCode: barcode,
    substrate2: substrateKg ? { barcode: 'substrate', consumedKg: substrateKg } : null,
    ...(isLam2
      ? { adhesiveConsumedL2Kg: cleanAdhesive }
      : { adhesiveConsumedL1Kg: cleanAdhesive }),
    scrapBreakdown: isLam2
      ? { adhesiveConsumedL2Kg: cleanAdhesive }
      : { adhesiveConsumedL1Kg: cleanAdhesive },
    outputRoll: outputKg === null || outputKg === undefined || outputKg === ''
      ? null
      : { barcode: 'output', netWeightKg: outputKg, outputType: stageKeyFromName(stage) === 'slitting' || stageKeyFromName(stage) === 'pouching' ? 'FG' : 'SFG' }
  };
  return lineageProblems({ sfgConsumptions: [log], orderId: 'consume-check' });
}
