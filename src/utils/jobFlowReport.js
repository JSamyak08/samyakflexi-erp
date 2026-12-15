/**
 * PR-5: Roll-to-Roll and Roll-to-Pouch job flow report builder.
 *
 * Produces a unified, stage-by-stage trace for each production record covering:
 *  - Stage progression: Printing -> Lamination L1 -> Lamination L2 -> Slitting -> Pouching -> Dispatch
 *  - Meters and kg in and out per stage (plus pcs for Pouching)
 *  - Balance rolls (-BAL substrate leftovers & unconsumed SFG WIP rolls) per stage
 *  - Stage & overall waste vs configured wastage allowance (Reverse vs Surface aware)
 *  - Role-gated visibility: Printing Operator and Shop Floor Operator never receive
 *    wastage allowances or server-check flags in report objects or CSV exports.
 */

import { derivedBalanceMeters, enteredMetersRun } from './printRunMeters.js';
import {
  canSeeWastageAllowances,
  resolveJobMasterPrinting,
  resolveStageAllowance
} from './wastageAllowances.js';
import {
  canSeeServerCheckFlags,
  getServerChecksForRecord
} from './serverValidationRules.js';
import { applyLedgerHoldToRecord } from './rollLedger.js';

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
const round0 = (v) => Math.round(Number(v) + Number.EPSILON);

function isBalanceBarcode(code = '') {
  return /-BAL\b/i.test(String(code || '').trim());
}

function makeBalanceBarcode(parentCode = '') {
  const clean = String(parentCode || '').trim();
  if (!clean) return 'BAL-ROLL';
  return isBalanceBarcode(clean) ? clean : `${clean}-BAL`;
}

function normalizeFilmDesc(obj = {}) {
  const film = obj.filmType || obj.itemName || obj.name || 'Film';
  const mic = pos(obj.micron);
  const wid = pos(obj.widthMm ?? obj.width);
  const parts = [film];
  if (mic > 0) parts.push(`${mic}µ`);
  if (wid > 0) parts.push(`${wid}mm`);
  return parts.join(' • ');
}

function findMatchingBalanceInventoryRoll(inventoryRolls = [], parentCode = '', orderId = null) {
  if (!Array.isArray(inventoryRolls) || inventoryRolls.length === 0) return null;
  const upperParent = String(parentCode || '').trim().toUpperCase();
  const upperBal = upperParent ? makeBalanceBarcode(upperParent).toUpperCase() : '';
  return inventoryRolls.find((inv) => {
    if (!inv) return false;
    const invCode = String(inv.barcodeId || inv.barcode || '').trim().toUpperCase();
    const invParent = String(inv.parentBarcodeId || inv.parentBarcode || '').trim().toUpperCase();
    if (upperBal && invCode === upperBal) return true;
    if (upperParent && invParent === upperParent && (inv.balanceRoll || isBalanceBarcode(invCode))) return true;
    if (orderId && String(inv.orderId || '') === String(orderId) && isBalanceBarcode(invCode) && !upperParent) return true;
    return false;
  }) || null;
}

function dedupeBalanceRolls(rolls = []) {
  const seen = new Map();
  for (const r of rolls) {
    if (!r) continue;
    const key = String(r.barcodeId || r.parentBarcodeId || r.label || Math.random()).trim().toUpperCase();
    if (!seen.has(key)) {
      seen.set(key, r);
    } else {
      const prev = seen.get(key);
      if ((pos(r.balanceKg) > pos(prev.balanceKg)) || (pos(r.balanceMeters) > pos(prev.balanceMeters))) {
        seen.set(key, { ...prev, ...r });
      }
    }
  }
  return Array.from(seen.values());
}

function extractSubstrateBalanceRoll(subRoll, { stageLabel, inventoryRolls, orderId }) {
  if (!subRoll || typeof subRoll !== 'object') return null;
  const rawBarcode = subRoll.barcode || subRoll.barcodeId || '';
  const invMatch = findMatchingBalanceInventoryRoll(inventoryRolls, rawBarcode, orderId);
  const initKg = pos(subRoll.initialWeightKg ?? subRoll.initialKg);
  const consKg = pos(subRoll.consumedWeightKg ?? subRoll.consumedKg);
  const computedBalKg = initKg > consKg ? round2(initKg - consKg) : 0;
  const balKg = round2(
    pos(invMatch?.availableWeightKg ?? invMatch?.netWeightKg) ||
    pos(subRoll.balanceKg ?? subRoll.availableWeightKg) ||
    computedBalKg
  );
  const derivedM = derivedBalanceMeters(subRoll);
  const balMeters = round0(
    pos(invMatch?.lengthMeters ?? invMatch?.balanceMeters) ||
    pos(subRoll.balanceLengthMeters ?? subRoll.balanceMeters) ||
    pos(derivedM)
  );
  if (balKg <= 0.01 && balMeters <= 0) return null;

  return {
    barcodeId: invMatch?.barcodeId || makeBalanceBarcode(rawBarcode),
    parentBarcodeId: rawBarcode || invMatch?.parentBarcodeId || null,
    kind: 'Substrate Balance Roll',
    stage: stageLabel,
    description: normalizeFilmDesc({
      filmType: subRoll.filmType || invMatch?.itemName,
      micron: subRoll.micron ?? invMatch?.micron,
      widthMm: subRoll.widthMm ?? invMatch?.widthMm
    }),
    balanceKg: balKg,
    balanceMeters: balMeters,
    locationBay: invMatch?.locationBay || invMatch?.storageBay || 'RM Store'
  };
}

function collectLeftoverSfgForStage(consumptions = [], sfgGoods = [], orderId = null, stageRegex = null, stageLabel = '') {
  const balances = [];
  const logBatchBalances = new Map();

  for (const log of consumptions) {
    if (!log) continue;
    const code = String(log.sfgBatchCode || '').trim();
    const totalParent = pos(log.parentTotalNetKg);
    const consumed = pos(log.consumedKg);
    if (!code || totalParent <= 0) continue;
    const prev = logBatchBalances.get(code) || { totalParent, consumed: 0, parentLengthMeters: pos(log.parentLengthMeters) };
    prev.totalParent = Math.max(prev.totalParent, totalParent);
    prev.consumed = round2(prev.consumed + consumed);
    if (!prev.parentLengthMeters && pos(log.parentLengthMeters) > 0) {
      prev.parentLengthMeters = pos(log.parentLengthMeters);
    }
    logBatchBalances.set(code, prev);
  }

  for (const [code, info] of logBatchBalances.entries()) {
    const sfgRow = Array.isArray(sfgGoods)
      ? sfgGoods.find((g) => g && String(g.barcodeId || g.id || '').trim().toUpperCase() === code.toUpperCase())
      : null;
    const leftoverKg = round2(
      sfgRow ? pos(sfgRow.availableKg ?? sfgRow.netWeightKg) : Math.max(0, info.totalParent - info.consumed)
    );
    if (leftoverKg <= 0.05) continue;
    const parentMeters = pos(sfgRow?.totalMeters ?? sfgRow?.lengthMeters ?? info.parentLengthMeters);
    const proportionalM = parentMeters > 0 && info.totalParent > 0
      ? round0((parentMeters * leftoverKg) / info.totalParent)
      : pos(sfgRow?.remainingMeters);
    balances.push({
      barcodeId: code,
      parentBarcodeId: code,
      kind: 'Unconsumed SFG Roll',
      stage: stageLabel,
      description: sfgRow
        ? normalizeFilmDesc(sfgRow)
        : `SFG Parent Leftover`,
      balanceKg: leftoverKg,
      balanceMeters: proportionalM,
      locationBay: sfgRow?.locationBay || sfgRow?.storageBay || 'SFG Store'
    });
  }

  if (Array.isArray(sfgGoods) && orderId && stageRegex) {
    for (const g of sfgGoods) {
      if (!g) continue;
      if (String(g.orderId || '') !== String(orderId)) continue;
      const gStage = String(g.process || g.stage || g.nextProcess || '');
      if (!stageRegex.test(gStage)) continue;
      const availKg = round2(pos(g.availableKg ?? g.netWeightKg));
      if (availKg <= 0.05) continue;
      const code = String(g.barcodeId || g.id || '').trim();
      const totalKg = pos(g.netWeightKg ?? g.grossWeightKg ?? availKg);
      const totalM = pos(g.totalMeters ?? g.lengthMeters);
      const balM = totalM > 0 && totalKg > 0 ? round0((totalM * availKg) / totalKg) : totalM;
      balances.push({
        barcodeId: code || `SFG-${stageLabel}`,
        parentBarcodeId: code || null,
        kind: 'Unconsumed SFG Roll',
        stage: stageLabel,
        description: normalizeFilmDesc(g),
        balanceKg: availKg,
        balanceMeters: balM,
        locationBay: g.locationBay || g.storageBay || 'SFG Store'
      });
    }
  }

  return dedupeBalanceRolls(balances);
}

function classifyConsumptionTarget(log) {
  const target = String(log?.targetProcess || log?.process || '').toLowerCase();
  if (/dispatch|pack|fg\s*pack/i.test(target)) return 'dispatch';
  if (/pouch|bag/i.test(target)) return 'pouching';
  if (/slit|rewin/i.test(target)) return 'slitting';
  if (/pass\s*2|\bl2\b|second/i.test(target)) return 'laminationL2';
  if (/lam|pass\s*1|\bl1\b/i.test(target)) return 'laminationL1';
  return 'other';
}

function collectSecondaryRollsFromLogs(logs = []) {
  const list = [];
  for (const log of logs) {
    if (!log) continue;
    if (Array.isArray(log.substrate2Rolls)) {
      for (const s of log.substrate2Rolls) {
        if (s) list.push(s);
      }
    }
    if (log.substrate2 && typeof log.substrate2 === 'object' && (log.substrate2.barcode || pos(log.substrate2.consumedKg) > 0 || pos(log.substrate2.initialKg) > 0)) {
      list.push(log.substrate2);
    }
    if (log.substrate3 && typeof log.substrate3 === 'object' && (log.substrate3.barcode || pos(log.substrate3.consumedKg) > 0 || pos(log.substrate3.initialKg) > 0)) {
      list.push(log.substrate3);
    }
  }
  return list;
}

function computeStageWasteMetrics({
  stageKey,
  wasteKg,
  wasteMeters,
  outputMeters,
  baseKg,
  wastageAllowances,
  jobPrintingMode,
  allowancesVisible
}) {
  let wastePct = null;
  let wastePctBasis = null;

  if (outputMeters > 0 && wasteMeters !== null && wasteMeters >= 0) {
    wastePct = round2((wasteMeters / outputMeters) * 100);
    wastePctBasis = 'meters';
  } else if (baseKg > 0 && wasteKg >= 0 && (wasteKg > 0 || baseKg > 0)) {
    wastePct = round2((wasteKg / baseKg) * 100);
    wastePctBasis = 'kg';
  }

  const wastePctByKg = baseKg > 0 ? round2((wasteKg / baseKg) * 100) : null;

  if (!allowancesVisible || !stageKey) {
    return {
      wastePct,
      wastePctBasis,
      wastePctByKg,
      allowance: null
    };
  }

  const resolved = resolveStageAllowance(wastageAllowances, stageKey, jobPrintingMode);
  const pct = resolved?.pct ?? 5;
  const allowedKg = baseKg > 0 ? round2((baseKg * pct) / 100) : null;
  const varianceKg = allowedKg !== null ? round2(wasteKg - allowedKg) : null;
  const variancePct = wastePct !== null ? round2(wastePct - pct) : null;
  const status = wastePct === null
    ? 'unknown'
    : (wastePct <= pct + 0.01 ? 'within' : 'over');

  return {
    wastePct,
    wastePctBasis,
    wastePctByKg,
    allowance: {
      pct,
      source: resolved?.source || 'default',
      mode: resolved?.mode || 'default',
      allowedKg,
      varianceKg,
      variancePct,
      status
    }
  };
}

/**
 * Build a complete Roll-to-Roll / Roll-to-Pouch report for one ProductionRecord.
 */
export function buildJobFlowReport({
  record = null,
  jobMaster = null,
  sfgGoods = [],
  inventoryRolls = [],
  ledgerEntries = [],
  wastageAllowances = null,
  currentUser = null,
  flagsByRecordId = {}
} = {}) {
  if (!record || typeof record !== 'object') return null;
  record = applyLedgerHoldToRecord(record, { ledgerEntries, inventoryRolls });

  const allowancesVisible = canSeeWastageAllowances(currentUser);
  const flagsVisible = canSeeServerCheckFlags(currentUser);
  const jobPrintingMode = resolveJobMasterPrinting(jobMaster) || resolveJobMasterPrinting(record);
  const orderId = record.orderId || null;

  const allConsumptions = Array.isArray(record.sfgConsumptions) ? record.sfgConsumptions : [];
  const lam1Logs = allConsumptions.filter((l) => classifyConsumptionTarget(l) === 'laminationL1');
  const lam2Logs = allConsumptions.filter((l) => classifyConsumptionTarget(l) === 'laminationL2');
  const slitLogs = allConsumptions.filter((l) => classifyConsumptionTarget(l) === 'slitting');
  const pouchLogs = allConsumptions.filter((l) => classifyConsumptionTarget(l) === 'pouching');
  const dispatchLogs = allConsumptions.filter((l) => classifyConsumptionTarget(l) === 'dispatch');

  const rollByBarcode = new Map();
  for (const invRoll of inventoryRolls || []) {
    const code = String(invRoll?.barcodeId || invRoll?.barcode || invRoll?.id || '').trim().toLowerCase();
    if (code) rollByBarcode.set(code, invRoll);
  }
  const inputRollsAll = (Array.isArray(record.inputRollsList) ? record.inputRollsList : []).map((r) => {
    const rawCode = String(r?.barcodeId || r?.barcode || '').trim();
    const resolved = rawCode ? rollByBarcode.get(rawCode.toLowerCase()) : null;
    if (!resolved) return r;
    return {
      ...r,
      filmType: r.filmType || resolved.filmType || resolved.itemName,
      micron: r.micron ?? resolved.micron,
      widthMm: r.widthMm ?? resolved.widthMm,
      lengthMeters: r.lengthMeters ?? resolved.lengthMeters,
      status: r.status || resolved.status
    };
  });
  const printingInputRolls = inputRollsAll.filter((r) => !r?.stage || /print/i.test(String(r.stage)));
  const materialsList = Array.isArray(record.materialsList) ? record.materialsList : [];

  const stages = [];

  // =========================================================================
  // STAGE 1: ROTOGRAVURE PRINTING
  // =========================================================================
  {
    const outputKg = round2(pos(record.qtyFirstPassL1 ?? record.printedOutputKg ?? record.qtyPrinting));
    const outputMeters = round0(pos(record.actualMetersPrinted ?? record.actual_meters_printed));
    const wasteMeters = num(record.printingWasteMeters ?? record.printing_waste_meters);
    const plainSettingWastage = pos(record.printingPlainSettingWastageKg);
    const inkSettingWastage = pos(record.printingWastageKg);
    const excessFilmWastage = pos(record.excessFilmWastageKg);
    const wasteKg = round2(plainSettingWastage + inkSettingWastage + excessFilmWastage);

    const rollConsumedKg = round2(
      printingInputRolls.reduce((s, r) => s + pos(r?.consumedWeightKg ?? r?.consumedKg), 0)
    );
    const matConsumedKg = round2(
      materialsList
        .filter((m) => !m?.stage || /print/i.test(String(m.stage)))
        .reduce((s, m) => s + pos(m?.netConsumedQtyKg ?? m?.consumedKg ?? m?.issueQtyKg), 0)
    );
    const inputKg = round2(rollConsumedKg || matConsumedKg || (outputKg > 0 || wasteKg > 0 ? outputKg + wasteKg : 0));

    const rollRunMeters = round0(
      printingInputRolls.reduce((s, r) => {
        const er = enteredMetersRun(r);
        return s + (er !== null && er > 0 ? er : pos(r?.metersRun ?? r?.lengthMeters));
      }, 0)
    );
    const inputMeters = rollRunMeters > 0
      ? rollRunMeters
      : (outputMeters > 0 ? round0(outputMeters + pos(wasteMeters)) : 0);

    const inkConsumedKg = round2(pos(record.inkConsumedKg ?? record.totalInkKg));

    const rawOutputs = Array.isArray(record.outputRolls)
      ? record.outputRolls.filter((r) => !r?.process || /print/i.test(String(r.process || r.stage || '')))
      : [];
    const matchedSfgOutputs = Array.isArray(sfgGoods)
      ? sfgGoods.filter((g) => g && orderId && String(g.orderId || '') === String(orderId) && /print/i.test(String(g.process || g.stage || '')))
      : [];

    const outputRolls = rawOutputs.length > 0
      ? rawOutputs.map((r, i) => ({
          barcode: r.barcodeId || r.barcode || `SFG-PRT-${i + 1}`,
          desc: normalizeFilmDesc(r),
          weightKg: round2(pos(r.netWeightKg ?? r.weightKg ?? r.qtyKg)),
          meters: round0(pos(r.lengthMeters ?? r.totalMeters ?? outputMeters))
        }))
      : matchedSfgOutputs.length > 0
        ? matchedSfgOutputs.map((g) => ({
            barcode: g.barcodeId || g.id,
            desc: normalizeFilmDesc(g),
            weightKg: round2(pos(g.netWeightKg ?? g.availableKg)),
            meters: round0(pos(g.totalMeters ?? g.lengthMeters ?? outputMeters))
          }))
        : (outputKg > 0
            ? [{
                barcode: `SFG-LOT-${String(record.orderId || record.id || 'PRN').slice(-5).toUpperCase()}`,
                desc: 'Printed SFG Output Lot',
                weightKg: outputKg,
                meters: outputMeters
              }]
            : []);

    const subBalances = printingInputRolls
      .map((r) => extractSubstrateBalanceRoll({
        barcode: r.barcodeId || r.barcode,
        filmType: r.filmType || r.itemName,
        micron: r.micron,
        widthMm: r.widthMm,
        initialWeightKg: r.initialWeightKg ?? r.initialKg,
        consumedWeightKg: r.consumedWeightKg ?? r.consumedKg,
        balanceKg: r.balanceKg ?? r.availableWeightKg,
        lengthMetersBefore: r.lengthMetersBefore,
        metersRun: r.metersRun,
        balanceLengthMeters: r.balanceLengthMeters
      }, { stageLabel: 'Printing', inventoryRolls, orderId }))
      .filter(Boolean);

    const sfgBalances = collectLeftoverSfgForStage([], sfgGoods, orderId, /print|pre-lam/i, 'Printing');
    const balanceRolls = dedupeBalanceRolls([...subBalances, ...sfgBalances]);

    const wasteMetrics = computeStageWasteMetrics({
      stageKey: 'printing',
      wasteKg,
      wasteMeters,
      outputMeters,
      baseKg: inputKg || round2(outputKg + wasteKg),
      wastageAllowances,
      jobPrintingMode,
      allowancesVisible
    });

    const active = inputKg > 0 || outputKg > 0 || outputMeters > 0 || printingInputRolls.length > 0 || wasteKg > 0;
    if (active) {
      stages.push({
        id: 'printing',
        stageKey: 'printing',
        stageNumber: stages.length + 1,
        title: 'Rotogravure Printing',
        icon: '🖨️',
        themeColor: '#0284c7',
        themeBg: '#e0f2fe',
        borderColor: '#7dd3fc',
        machineName: record.machineId || 'Rotogravure Press',
        inputRolls: printingInputRolls.map((r) => ({
          barcode: r.barcodeId || r.barcode || 'RM-ROLL',
          desc: normalizeFilmDesc(r),
          initKg: round2(pos(r.initialWeightKg ?? r.initialKg)),
          consKg: round2(pos(r.consumedWeightKg ?? r.consumedKg)),
          balKg: round2(pos(r.balanceKg ?? (pos(r.initialWeightKg) > pos(r.consumedWeightKg) ? pos(r.initialWeightKg) - pos(r.consumedWeightKg) : 0))),
          meters: round0(pos(enteredMetersRun(r) ?? r.metersRun ?? r.lengthMeters)),
          holdNote: r.holdNote || '',
          gapNote: r.gapNote || ''
        })),
        outputRolls,
        balanceRolls,
        inputKg,
        inputMeters,
        outputKg,
        outputPcs: 0,
        outputMeters,
        wasteKg,
        wasteMeters,
        wasteBreakdown: [
          plainSettingWastage > 0 ? `Plain Setting: ${plainSettingWastage} kg` : null,
          inkSettingWastage > 0 ? `Ink Setup: ${inkSettingWastage} kg` : null,
          excessFilmWastage > 0 ? `Excess Film: ${excessFilmWastage} kg` : null
        ].filter(Boolean),
        consumablesSummary: inkConsumedKg > 0 ? `Inks & Solvents: ${inkConsumedKg} kg` : null,
        ...wasteMetrics
      });
    }
  }

  // =========================================================================
  // STAGE 2: SOLVENTLESS LAMINATION (PASS 1)
  // =========================================================================
  {
    const outputKg = round2(
      pos(record.qtyLaminationL1) ||
      lam1Logs.reduce((s, l) => s + (Array.isArray(l.outputRolls) ? l.outputRolls.reduce((os, o) => os + pos(o.netWeightKg), 0) : 0), 0)
    );
    const outputMeters = round0(pos(record.laminationMetersL1 ?? record.lamination_meters_l1));
    const wasteMeters = num(record.laminationWasteMetersL1 ?? record.lamination_waste_meters_l1);
    const plainWastage = pos(record.laminationPlainSubstrateWastageKg);
    const printedWastage = pos(record.printedWastageKg);
    const wasteKg = round2(plainWastage + printedWastage);

    const parentConsumedKg = round2(lam1Logs.reduce((s, l) => s + pos(l.consumedKg), 0));
    const sub2Rolls = collectSecondaryRollsFromLogs(lam1Logs);
    const sub2ConsumedKg = round2(sub2Rolls.reduce((s, r) => s + pos(r.consumedKg ?? r.consumedWeightKg), 0));
    const adhesiveKg = round2(pos(record.adhesiveConsumedL1Kg));
    const inputKg = round2(
      (parentConsumedKg + sub2ConsumedKg) ||
      (outputKg > 0 || wasteKg > 0 ? outputKg + wasteKg : 0)
    );

    const parentMeters = round0(
      lam1Logs.reduce((s, l) => s + pos(l.parentLengthMeters), 0)
    );
    const inputMeters = parentMeters > 0
      ? parentMeters
      : (outputMeters > 0 ? round0(outputMeters + pos(wasteMeters)) : 0);

    const inputRolls = [
      ...lam1Logs.map((l) => ({
        barcode: l.sfgBatchCode || 'SFG-PRINT',
        desc: 'Printed SFG Parent Roll',
        initKg: round2(pos(l.parentTotalNetKg)),
        consKg: round2(pos(l.consumedKg)),
        balKg: round2(Math.max(0, pos(l.parentTotalNetKg) - pos(l.consumedKg))),
        meters: round0(pos(l.parentLengthMeters))
      })),
      ...sub2Rolls.map((s) => ({
        barcode: s.barcode || 'SUB-2',
        desc: `Secondary: ${normalizeFilmDesc(s)}`,
        initKg: round2(pos(s.initialKg ?? s.initialWeightKg)),
        consKg: round2(pos(s.consumedKg ?? s.consumedWeightKg)),
        balKg: round2(pos(s.balanceKg)),
        meters: round0(pos(s.metersRun ?? s.lengthMeters))
      }))
    ];

    const outputRolls = [];
    for (const l of lam1Logs) {
      if (Array.isArray(l.outputRolls)) {
        for (const o of l.outputRolls) {
          outputRolls.push({
            barcode: o.barcode || o.barcodeId || 'SFG-LAM1',
            desc: 'Laminated Pass 1 SFG',
            weightKg: round2(pos(o.netWeightKg ?? o.weightKg)),
            meters: round0(pos(o.lengthMeters ?? outputMeters))
          });
        }
      } else if (l.outputRoll?.barcode) {
        outputRolls.push({
          barcode: l.outputRoll.barcode,
          desc: 'Laminated Pass 1 SFG',
          weightKg: round2(pos(l.outputRoll.netWeightKg)),
          meters: round0(pos(l.outputRoll.lengthMeters ?? outputMeters))
        });
      }
    }
    if (outputRolls.length === 0 && outputKg > 0) {
      outputRolls.push({
        barcode: `SFG-LAM1-${String(record.orderId || record.id || 'L1').slice(-4).toUpperCase()}`,
        desc: 'Laminated Pass 1 Output',
        weightKg: outputKg,
        meters: outputMeters
      });
    }

    const sub2Balances = sub2Rolls
      .map((r) => extractSubstrateBalanceRoll(r, { stageLabel: 'Lamination Pass 1', inventoryRolls, orderId }))
      .filter(Boolean);
    const parentLeftovers = collectLeftoverSfgForStage(lam1Logs, sfgGoods, null, null, 'Lamination Pass 1');
    const balanceRolls = dedupeBalanceRolls([...sub2Balances, ...parentLeftovers]);

    const wasteMetrics = computeStageWasteMetrics({
      stageKey: 'laminationL1',
      wasteKg,
      wasteMeters,
      outputMeters,
      baseKg: round2(outputKg + wasteKg) || inputKg,
      wastageAllowances,
      jobPrintingMode,
      allowancesVisible
    });

    const active = lam1Logs.length > 0 || outputKg > 0 || outputMeters > 0 || (wasteMeters !== null && wasteMeters > 0) || wasteKg > 0;
    if (active) {
      stages.push({
        id: 'lamination-l1',
        stageKey: 'laminationL1',
        stageNumber: stages.length + 1,
        title: 'Lamination Pass 1 (2-Ply)',
        icon: '🔗',
        themeColor: '#7c3aed',
        themeBg: '#f3e8ff',
        borderColor: '#c084fc',
        machineName: 'Solventless Laminator (L1)',
        inputRolls,
        outputRolls,
        balanceRolls,
        inputKg,
        inputMeters,
        outputKg,
        outputPcs: 0,
        outputMeters,
        wasteKg,
        wasteMeters,
        wasteBreakdown: [
          plainWastage > 0 ? `Plain Substrate: ${plainWastage} kg` : null,
          printedWastage > 0 ? `Printed Waste: ${printedWastage} kg` : null
        ].filter(Boolean),
        consumablesSummary: adhesiveKg > 0 ? `L1 Adhesive: ${adhesiveKg} kg` : null,
        ...wasteMetrics
      });
    }
  }

  // =========================================================================
  // STAGE 3: SOLVENTLESS LAMINATION (PASS 2)
  // =========================================================================
  {
    const outputKg = round2(
      pos(record.qtySecondPassL2) ||
      lam2Logs.reduce((s, l) => s + (Array.isArray(l.outputRolls) ? l.outputRolls.reduce((os, o) => os + pos(o.netWeightKg), 0) : 0), 0)
    );
    const outputMeters = round0(pos(record.laminationMetersL2 ?? record.lamination_meters_l2));
    const wasteMeters = num(record.laminationWasteMetersL2 ?? record.lamination_waste_meters_l2);
    const plainL2Wastage = pos(record.laminationPlainSubstrateWastageL2Kg);
    const lamWastage = pos(record.laminateWastageKg);
    const wasteKg = round2(plainL2Wastage + lamWastage);

    const parentConsumedKg = round2(lam2Logs.reduce((s, l) => s + pos(l.consumedKg), 0));
    const subRolls = collectSecondaryRollsFromLogs(lam2Logs);
    const subConsumedKg = round2(subRolls.reduce((s, r) => s + pos(r.consumedKg ?? r.consumedWeightKg), 0));
    const adhesiveKg = round2(pos(record.adhesiveConsumedL2Kg));
    const inputKg = round2(
      (parentConsumedKg + subConsumedKg) ||
      (outputKg > 0 || wasteKg > 0 ? outputKg + wasteKg : 0)
    );

    const parentMeters = round0(lam2Logs.reduce((s, l) => s + pos(l.parentLengthMeters), 0));
    const inputMeters = parentMeters > 0
      ? parentMeters
      : (outputMeters > 0 ? round0(outputMeters + pos(wasteMeters)) : 0);

    const inputRolls = [
      ...lam2Logs.map((l) => ({
        barcode: l.sfgBatchCode || 'SFG-LAM1',
        desc: '2-Ply Laminated Parent',
        initKg: round2(pos(l.parentTotalNetKg)),
        consKg: round2(pos(l.consumedKg)),
        balKg: round2(Math.max(0, pos(l.parentTotalNetKg) - pos(l.consumedKg))),
        meters: round0(pos(l.parentLengthMeters))
      })),
      ...subRolls.map((s) => ({
        barcode: s.barcode || 'SUB-3',
        desc: `3rd Layer: ${normalizeFilmDesc(s)}`,
        initKg: round2(pos(s.initialKg ?? s.initialWeightKg)),
        consKg: round2(pos(s.consumedKg ?? s.consumedWeightKg)),
        balKg: round2(pos(s.balanceKg)),
        meters: round0(pos(s.metersRun ?? s.lengthMeters))
      }))
    ];

    const outputRolls = [];
    for (const l of lam2Logs) {
      if (Array.isArray(l.outputRolls)) {
        for (const o of l.outputRolls) {
          outputRolls.push({
            barcode: o.barcode || o.barcodeId || 'SFG-LAM2',
            desc: '3-Ply Laminated SFG',
            weightKg: round2(pos(o.netWeightKg ?? o.weightKg)),
            meters: round0(pos(o.lengthMeters ?? outputMeters))
          });
        }
      }
    }
    if (outputRolls.length === 0 && outputKg > 0) {
      outputRolls.push({
        barcode: `SFG-LAM2-${String(record.orderId || record.id || 'L2').slice(-4).toUpperCase()}`,
        desc: '3-Ply / Pass 2 Output',
        weightKg: outputKg,
        meters: outputMeters
      });
    }

    const subBalances = subRolls
      .map((r) => extractSubstrateBalanceRoll(r, { stageLabel: 'Lamination Pass 2', inventoryRolls, orderId }))
      .filter(Boolean);
    const parentLeftovers = collectLeftoverSfgForStage(lam2Logs, sfgGoods, null, null, 'Lamination Pass 2');
    const balanceRolls = dedupeBalanceRolls([...subBalances, ...parentLeftovers]);

    const wasteMetrics = computeStageWasteMetrics({
      stageKey: 'laminationL2',
      wasteKg,
      wasteMeters,
      outputMeters,
      baseKg: round2(outputKg + wasteKg) || inputKg,
      wastageAllowances,
      jobPrintingMode,
      allowancesVisible
    });

    const active = lam2Logs.length > 0 || outputKg > 0 || outputMeters > 0 || (wasteMeters !== null && wasteMeters > 0) || wasteKg > 0;
    if (active) {
      stages.push({
        id: 'lamination-l2',
        stageKey: 'laminationL2',
        stageNumber: stages.length + 1,
        title: 'Lamination Pass 2 (3-Ply)',
        icon: '🛡️',
        themeColor: '#be185d',
        themeBg: '#fce7f3',
        borderColor: '#f472b6',
        machineName: 'Solventless Laminator (L2)',
        inputRolls,
        outputRolls,
        balanceRolls,
        inputKg,
        inputMeters,
        outputKg,
        outputPcs: 0,
        outputMeters,
        wasteKg,
        wasteMeters,
        wasteBreakdown: [
          plainL2Wastage > 0 ? `3rd Ply Substrate: ${plainL2Wastage} kg` : null,
          lamWastage > 0 ? `Laminate Waste: ${lamWastage} kg` : null
        ].filter(Boolean),
        consumablesSummary: adhesiveKg > 0 ? `L2 Adhesive: ${adhesiveKg} kg` : null,
        ...wasteMetrics
      });
    }
  }

  // =========================================================================
  // STAGE 4: SLITTING & REWINDING
  // =========================================================================
  {
    const childSumKg = round2(
      slitLogs.reduce((s, l) => s + (Array.isArray(l.outputRolls) ? l.outputRolls.reduce((os, o) => os + pos(o.netWeightKg), 0) : 0), 0)
    );
    const outputKg = round2(pos(record.qtySlitting) || childSumKg);
    const outputMeters = round0(pos(record.slittingMeters ?? record.slitting_meters));
    const wasteMeters = num(record.slittingWasteMeters ?? record.slitting_waste_meters);
    const trimWastage = pos(record.trimWastageKg);
    const slitSettingWastage = pos(record.slittingSettingWastageKg);
    const wasteKg = round2(trimWastage + slitSettingWastage);

    const parentConsumedKg = round2(slitLogs.reduce((s, l) => s + pos(l.consumedKg), 0));
    const inputKg = round2(parentConsumedKg || (outputKg > 0 || wasteKg > 0 ? outputKg + wasteKg : 0));
    const parentMeters = round0(slitLogs.reduce((s, l) => s + pos(l.parentLengthMeters), 0));
    const inputMeters = parentMeters > 0
      ? parentMeters
      : (outputMeters > 0 ? round0(outputMeters + pos(wasteMeters)) : 0);

    const inputRolls = slitLogs.map((l) => ({
      barcode: l.sfgBatchCode || 'SFG-PARENT',
      desc: 'Mother Roll for Slitting',
      initKg: round2(pos(l.parentTotalNetKg)),
      consKg: round2(pos(l.consumedKg)),
      balKg: round2(Math.max(0, pos(l.parentTotalNetKg) - pos(l.consumedKg))),
      meters: round0(pos(l.parentLengthMeters))
    }));

    const outputRolls = [];
    for (const l of slitLogs) {
      if (Array.isArray(l.outputRolls)) {
        for (const o of l.outputRolls) {
          outputRolls.push({
            barcode: o.barcode || o.barcodeId || 'FG-SLIT',
            desc: 'Slit FG Lane Roll',
            weightKg: round2(pos(o.netWeightKg ?? o.weightKg)),
            meters: round0(pos(o.lengthMeters ?? l.parentLengthMeters ?? outputMeters))
          });
        }
      }
    }
    if (outputRolls.length === 0 && outputKg > 0) {
      outputRolls.push({
        barcode: `FG-SLIT-${String(record.orderId || record.id || 'SLT').slice(-4).toUpperCase()}`,
        desc: 'Slit Finished Rolls',
        weightKg: outputKg,
        meters: outputMeters
      });
    }

    const balanceRolls = collectLeftoverSfgForStage(slitLogs, sfgGoods, null, null, 'Slitting');

    const wasteMetrics = computeStageWasteMetrics({
      stageKey: 'slitting',
      wasteKg,
      wasteMeters,
      outputMeters,
      baseKg: round2(outputKg + wasteKg) || inputKg,
      wastageAllowances,
      jobPrintingMode,
      allowancesVisible
    });

    const active = slitLogs.length > 0 || outputKg > 0 || outputMeters > 0 || (wasteMeters !== null && wasteMeters > 0) || wasteKg > 0;
    if (active) {
      stages.push({
        id: 'slitting',
        stageKey: 'slitting',
        stageNumber: stages.length + 1,
        title: 'Slitting & Rewinding',
        icon: '✂️',
        themeColor: '#059669',
        themeBg: '#d1fae5',
        borderColor: '#34d399',
        machineName: 'High-Speed Slitter Rewinder',
        inputRolls,
        outputRolls,
        balanceRolls,
        inputKg,
        inputMeters,
        outputKg,
        outputPcs: 0,
        outputMeters,
        wasteKg,
        wasteMeters,
        wasteBreakdown: [
          trimWastage > 0 ? `Edge Trim Waste: ${trimWastage} kg` : null,
          slitSettingWastage > 0 ? `Setting Waste: ${slitSettingWastage} kg` : null
        ].filter(Boolean),
        consumablesSummary: null,
        ...wasteMetrics
      });
    }
  }

  // =========================================================================
  // STAGE 5: POUCHING / BAG MAKING (Roll-to-Pouch reports)
  // =========================================================================
  {
    const childSumKg = round2(
      pouchLogs.reduce((s, l) => s + (Array.isArray(l.outputRolls) ? l.outputRolls.reduce((os, o) => os + pos(o.netWeightKg), 0) : 0), 0)
    );
    const outputKg = round2(pos(record.qtyPouching) || childSumKg);
    const outputPcs = round0(pos(record.qtyPouchingPcs ?? record.pouchCount));
    const outputMeters = round0(pos(record.pouchingMeters ?? record.pouching_meters));
    const wasteMeters = num(record.pouchingWasteMeters ?? record.pouching_waste_meters);
    const wasteKg = round2(pos(record.pouchingScrapKg));
    const zipperKg = round2(pos(record.zipperConsumedKg));
    const zipperM = round0(pos(record.zipperConsumedM ?? record.zipperConsumedMeters));

    const parentConsumedKg = round2(pouchLogs.reduce((s, l) => s + pos(l.consumedKg), 0));
    const inputKg = round2(
      (parentConsumedKg + zipperKg) ||
      (outputKg > 0 || wasteKg > 0 ? outputKg + wasteKg : 0)
    );
    const parentMeters = round0(pouchLogs.reduce((s, l) => s + pos(l.parentLengthMeters), 0));
    const inputMeters = parentMeters > 0
      ? parentMeters
      : (outputMeters > 0 ? round0(outputMeters + pos(wasteMeters)) : 0);

    const inputRolls = pouchLogs.map((l) => ({
      barcode: l.sfgBatchCode || 'SFG-POUCH-IN',
      desc: 'Mother Roll for Pouching',
      initKg: round2(pos(l.parentTotalNetKg)),
      consKg: round2(pos(l.consumedKg)),
      balKg: round2(Math.max(0, pos(l.parentTotalNetKg) - pos(l.consumedKg))),
      meters: round0(pos(l.parentLengthMeters))
    }));

    const outputRolls = [];
    for (const l of pouchLogs) {
      if (Array.isArray(l.outputRolls)) {
        for (const o of l.outputRolls) {
          outputRolls.push({
            barcode: o.barcode || o.barcodeId || 'FG-POUCH',
            desc: 'Pouch Box / Bundle',
            weightKg: round2(pos(o.netWeightKg ?? o.weightKg)),
            meters: round0(pos(o.lengthMeters ?? outputMeters)),
            pcs: round0(pos(o.pcs ?? o.pouchCount))
          });
        }
      }
    }
    if (outputRolls.length === 0 && (outputKg > 0 || outputPcs > 0)) {
      outputRolls.push({
        barcode: `FG-PCH-${String(record.orderId || record.id || 'PCH').slice(-4).toUpperCase()}`,
        desc: 'Finished Pouches',
        weightKg: outputKg,
        meters: outputMeters,
        pcs: outputPcs
      });
    }

    const balanceRolls = collectLeftoverSfgForStage(pouchLogs, sfgGoods, null, null, 'Pouching');

    const wasteMetrics = computeStageWasteMetrics({
      stageKey: 'pouching',
      wasteKg,
      wasteMeters,
      outputMeters,
      baseKg: round2(outputKg + wasteKg) || inputKg,
      wastageAllowances,
      jobPrintingMode,
      allowancesVisible
    });

    const active = pouchLogs.length > 0 || outputKg > 0 || outputPcs > 0 || outputMeters > 0 || (wasteMeters !== null && wasteMeters > 0) || wasteKg > 0;
    if (active) {
      stages.push({
        id: 'pouching',
        stageKey: 'pouching',
        stageNumber: stages.length + 1,
        title: 'Pouching / Bag Making',
        icon: '🛍️',
        themeColor: '#ea580c',
        themeBg: '#ffedd5',
        borderColor: '#fdba74',
        machineName: 'Center-Seal / Standup Pouch Maker',
        inputRolls,
        outputRolls,
        balanceRolls,
        inputKg,
        inputMeters,
        outputKg,
        outputPcs,
        outputMeters,
        wasteKg,
        wasteMeters,
        wasteBreakdown: wasteKg > 0 ? [`Pouching Scrap & Setup: ${wasteKg} kg`] : [],
        consumablesSummary: (zipperKg > 0 || zipperM > 0)
          ? `Zipper: ${zipperKg > 0 ? `${zipperKg} kg` : ''}${zipperKg > 0 && zipperM > 0 ? ' • ' : ''}${zipperM > 0 ? `${zipperM} m` : ''}`
          : null,
        ...wasteMetrics
      });
    }
  }

  // =========================================================================
  // STAGE 6: DISPATCH PACKING
  // =========================================================================
  {
    const history = Array.isArray(record.dispatchHistory) ? record.dispatchHistory : [];
    const historyKg = round2(history.reduce((s, d) => s + pos(d?.qtyKg ?? d?.dispatchKg ?? d?.weightKg), 0));
    const logConsumedKg = round2(dispatchLogs.reduce((s, l) => s + pos(l.consumedKg), 0));
    const outputKg = round2(pos(record.qtyDispatch) || historyKg || logConsumedKg);
    const dispatchMeters = round0(dispatchLogs.reduce((s, l) => s + pos(l.parentLengthMeters), 0));
    const wasteKg = round2(pos(record.dispatchWastageKg));
    const inputKg = round2(logConsumedKg || (outputKg > 0 ? outputKg + wasteKg : 0));

    const prevStage = stages[stages.length - 1] || null;
    const outputMeters = dispatchMeters > 0 ? dispatchMeters : (prevStage ? prevStage.outputMeters : 0);
    const inputMeters = dispatchMeters > 0 ? dispatchMeters : (prevStage ? prevStage.outputMeters : 0);
    const pouchStage = stages.find((s) => s.id === 'pouching');
    const outputPcs = pouchStage ? pouchStage.outputPcs : 0;

    if (dispatchLogs.length > 0 || outputKg > 0 || history.length > 0) {
      stages.push({
        id: 'dispatch',
        stageKey: null,
        stageNumber: stages.length + 1,
        title: 'Dispatch Packing & Clearance',
        icon: '🚚',
        themeColor: '#d97706',
        themeBg: '#fef3c7',
        borderColor: '#fcd34d',
        machineName: 'FG Warehouse & Dispatch',
        inputRolls: dispatchLogs.map((l) => ({
          barcode: l.sfgBatchCode || 'FG-ITEM',
          desc: 'Ready FG Batch',
          initKg: round2(pos(l.parentTotalNetKg)),
          consKg: round2(pos(l.consumedKg)),
          balKg: round2(Math.max(0, pos(l.parentTotalNetKg) - pos(l.consumedKg))),
          meters: round0(pos(l.parentLengthMeters))
        })),
        outputRolls: outputKg > 0
          ? [{
              barcode: record.invoiceNumber || record.challanNumber || 'FG-DISPATCH',
              desc: history.length > 0 ? `${history.length} Shipment(s)` : 'Packed & Dispatched',
              weightKg: outputKg,
              meters: outputMeters,
              pcs: outputPcs
            }]
          : [],
        balanceRolls: collectLeftoverSfgForStage(dispatchLogs, sfgGoods, null, null, 'Dispatch Packing'),
        inputKg,
        inputMeters,
        outputKg,
        outputPcs,
        outputMeters,
        wasteKg,
        wasteMeters: null,
        wasteBreakdown: wasteKg > 0 ? [`Dispatch Damage / Sample: ${wasteKg} kg`] : [],
        consumablesSummary: null,
        wastePct: inputKg > 0 && wasteKg > 0 ? round2((wasteKg / inputKg) * 100) : null,
        wastePctBasis: wasteKg > 0 ? 'kg' : null,
        wastePctByKg: inputKg > 0 && wasteKg > 0 ? round2((wasteKg / inputKg) * 100) : null,
        allowance: null
      });
    }
  }

  // =========================================================================
  // OVERALL JOB TOTALS & REPORT MODE
  // =========================================================================
  const hasPouching = stages.some((s) => s.id === 'pouching');
  const reportMode = hasPouching ? 'roll_to_pouch' : 'roll_to_roll';
  const reportTitle = hasPouching ? 'Roll-to-Pouch Process Report' : 'Roll-to-Roll Process Report';

  const stageWasteKgSum = round2(stages.reduce((s, st) => s + pos(st.wasteKg), 0));
  const totalWasteKg = round2(Math.max(pos(record.totalWastageKg), stageWasteKgSum));
  const totalWasteMeters = round0(stages.reduce((s, st) => s + pos(st.wasteMeters), 0));

  const allBalanceRolls = dedupeBalanceRolls(stages.flatMap((st) => st.balanceRolls || []));
  const totalBalanceKg = round2(allBalanceRolls.reduce((s, b) => s + pos(b.balanceKg), 0));
  const totalBalanceMeters = round0(allBalanceRolls.reduce((s, b) => s + pos(b.balanceMeters), 0));

  const printingStage = stages.find((s) => s.id === 'printing');
  const pouchStage = stages.find((s) => s.id === 'pouching');
  const slitStage = stages.find((s) => s.id === 'slitting');
  const dispatchStage = stages.find((s) => s.id === 'dispatch');
  const lastStage = stages[stages.length - 1] || null;

  const primaryInputKg = round2(
    printingStage?.inputKg ||
    stages[0]?.inputKg ||
    pos(record.totalInputKg)
  );
  const primaryInputMeters = round0(
    printingStage?.inputMeters ||
    stages[0]?.inputMeters ||
    0
  );

  const finalOutputKg = round2(
    dispatchStage?.outputKg ||
    pouchStage?.outputKg ||
    slitStage?.outputKg ||
    pos(record.grossProductionKg || record.totalProductionQtyKg) ||
    lastStage?.outputKg ||
    0
  );
  const finalOutputPcs = round0(pouchStage?.outputPcs || pos(record.qtyPouchingPcs ?? record.pouchCount));
  const finalOutputMeters = round0(
    (dispatchStage && dispatchStage.outputMeters > 0 ? dispatchStage.outputMeters : 0) ||
    pouchStage?.outputMeters ||
    slitStage?.outputMeters ||
    lastStage?.outputMeters ||
    0
  );

  const overallDenomKg = primaryInputKg > 0 ? primaryInputKg : round2(finalOutputKg + totalWasteKg);
  const recordedOverallPct = num(record.wastagePercentage);
  const overallWastePct = (recordedOverallPct !== null && recordedOverallPct > 0)
    ? round2(recordedOverallPct)
    : (overallDenomKg > 0 && (totalWasteKg > 0 || finalOutputKg > 0)
        ? round2((totalWasteKg / overallDenomKg) * 100)
        : null);

  let overallAllowance = null;
  if (allowancesVisible) {
    const resolvedOverall = resolveStageAllowance(wastageAllowances, 'overall', jobPrintingMode);
    const pct = resolvedOverall?.pct ?? 5;
    const allowedKg = overallDenomKg > 0 ? round2((overallDenomKg * pct) / 100) : null;
    const varianceKg = allowedKg !== null ? round2(totalWasteKg - allowedKg) : null;
    const variancePct = overallWastePct !== null ? round2(overallWastePct - pct) : null;
    const status = overallWastePct === null
      ? 'unknown'
      : (overallWastePct <= pct + 0.01 ? 'within' : 'over');
    overallAllowance = {
      pct,
      source: resolvedOverall?.source || 'default',
      mode: resolvedOverall?.mode || 'default',
      allowedKg,
      varianceKg,
      variancePct,
      status
    };
  }

  let serverFlags = null;
  if (flagsVisible) {
    const checks = getServerChecksForRecord(record, flagsByRecordId, { allowancesVisible });
    if (checks && Array.isArray(checks.flags)) {
      const failedRules = checks.flags.filter((f) => f.status === 'fail');
      serverFlags = {
        failedCount: failedRules.length,
        isFlagged: failedRules.length > 0,
        failedRules: failedRules.map((f) => ({
          code: f.code,
          stage: f.stage,
          title: f.title,
          message: f.message
        }))
      };
    } else {
      serverFlags = { failedCount: 0, isFlagged: false, failedRules: [] };
    }
  }

  return {
    recordId: record.id || null,
    orderId: record.orderId || null,
    jobCode: record.jobCode || jobMaster?.jobCode || null,
    jobName: record.jobName || jobMaster?.jobName || record.itemName || 'Production Job',
    clientName: record.clientName || '',
    printingMode: jobPrintingMode || null,
    reportMode,
    reportTitle,
    allowancesVisible,
    flagsVisible,
    stages,
    allBalanceRolls,
    totals: {
      primaryInputKg,
      primaryInputMeters,
      finalOutputKg,
      finalOutputPcs,
      finalOutputMeters,
      totalWasteKg,
      totalWasteMeters,
      overallWastePct,
      totalBalanceKg,
      totalBalanceMeters,
      totalBalanceRollCount: allBalanceRolls.length
    },
    overallAllowance,
    serverFlags
  };
}

function csvEscape(val) {
  const str = val === null || val === undefined ? '' : String(val);
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Serialize a job flow report into CSV. Automatically omits allowance and flag
 * columns when built for operator users (`allowancesVisible === false`).
 */
export function buildJobFlowReportCsv(report) {
  if (!report || !Array.isArray(report.stages)) return '';
  const showAllow = Boolean(report.allowancesVisible);

  const headers = [
    'Order ID',
    'Job Name',
    'Report Type',
    'Stage',
    'Input Kg',
    'Input Meters',
    'Output Kg',
    'Output Meters',
    'Output Pcs',
    'Balance Rolls Count',
    'Balance Kg',
    'Balance Meters',
    'Balance Barcodes',
    'Waste Kg',
    'Waste Meters',
    'Actual Waste %'
  ];
  if (showAllow) {
    headers.push('Allowance %', 'Allowed Kg', 'Variance Kg', 'Allowance Status');
  }

  const rows = [headers.map(csvEscape).join(',')];

  for (const st of report.stages) {
    const balKg = round2((st.balanceRolls || []).reduce((s, b) => s + pos(b.balanceKg), 0));
    const balM = round0((st.balanceRolls || []).reduce((s, b) => s + pos(b.balanceMeters), 0));
    const balCodes = (st.balanceRolls || []).map((b) => b.barcodeId).filter(Boolean).join('; ');
    const cols = [
      report.orderId || '',
      report.jobName || '',
      report.reportTitle,
      st.title,
      st.inputKg ?? '',
      st.inputMeters ?? '',
      st.outputKg ?? '',
      st.outputMeters ?? '',
      st.outputPcs || '',
      (st.balanceRolls || []).length,
      balKg || 0,
      balM || 0,
      balCodes,
      st.wasteKg ?? 0,
      st.wasteMeters ?? '',
      st.wastePct !== null && st.wastePct !== undefined ? `${st.wastePct}%` : ''
    ];
    if (showAllow) {
      cols.push(
        st.allowance?.pct !== null && st.allowance?.pct !== undefined ? `${st.allowance.pct}%` : '',
        st.allowance?.allowedKg ?? '',
        st.allowance?.varianceKg ?? '',
        st.allowance?.status || ''
      );
    }
    rows.push(cols.map(csvEscape).join(','));
  }

  const overallCols = [
    report.orderId || '',
    report.jobName || '',
    report.reportTitle,
    'OVERALL JOB TOTAL',
    report.totals.primaryInputKg,
    report.totals.primaryInputMeters,
    report.totals.finalOutputKg,
    report.totals.finalOutputMeters,
    report.totals.finalOutputPcs || '',
    report.totals.totalBalanceRollCount,
    report.totals.totalBalanceKg,
    report.totals.totalBalanceMeters,
    report.allBalanceRolls.map((b) => b.barcodeId).join('; '),
    report.totals.totalWasteKg,
    report.totals.totalWasteMeters,
    report.totals.overallWastePct !== null ? `${report.totals.overallWastePct}%` : ''
  ];
  if (showAllow) {
    overallCols.push(
      report.overallAllowance?.pct !== null && report.overallAllowance?.pct !== undefined ? `${report.overallAllowance.pct}%` : '',
      report.overallAllowance?.allowedKg ?? '',
      report.overallAllowance?.varianceKg ?? '',
      report.overallAllowance?.status || ''
    );
  }
  rows.push(overallCols.map(csvEscape).join(','));

  return rows.join('\n');
}
