import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

await register(new URL('../scripts/resolve-js-hook.mjs', import.meta.url));

const {
  applyNcoOhEdit,
  resolveOrderLaminationSpec,
  classifySfgLotForLamination,
  buildLaminationQueue,
  filterLaminationQueue,
  evaluateLaminationCloseRule,
  inputRollMetersWarning,
  displayBalanceMetersForInput,
  NCO_OH_RATIO,
  pairedNcoOhKg,
  resetNcoOhToRatio,
  validateLaminationWorkspaceDraft,
} = await import('../src/utils/laminationQueue.js');

const root = path.resolve(import.meta.dirname, '..');

test('resolveOrderLaminationSpec enforces 2-pass, 1-pass, and excludes single-layer Reverse and Surface jobs', () => {
  const triplex = resolveOrderLaminationSpec({
    id: 'ORD-3L',
    jobName: 'Triplex Chips',
    printing: 'Reverse',
    layers: [
      { id: 1, filmType: 'PET', micron: 12 },
      { id: 2, filmType: 'METPET', micron: 12 },
      { id: 3, filmType: 'LDPE', micron: 40 },
    ],
  });
  assert.equal(triplex.laminationPasses, 2);
  assert.equal(triplex.lastRequiredPass, 2);

  const duplex = resolveOrderLaminationSpec({
    id: 'ORD-2L',
    jobName: 'Duplex Biscuit',
    printing: 'Reverse',
    structure: '12µ PET / 40µ LDPE',
  });
  assert.equal(duplex.laminationPasses, 1);

  const singleSurface = resolveOrderLaminationSpec({
    id: 'ORD-1S',
    jobName: 'Surface Mono',
    printing: 'Surface',
    layers: [{ id: 1, filmType: 'BOPP', micron: 25 }],
  });
  assert.equal(singleSurface.laminationPasses, 0);

  const singleReverse = resolveOrderLaminationSpec({
    id: 'ORD-1R',
    jobName: 'Reverse Mono',
    printing: 'Reverse',
    layers: [{ id: 1, filmType: 'PET', micron: 12 }],
  });
  assert.equal(singleReverse.laminationPasses, 0);

  const cylinder = resolveOrderLaminationSpec({
    id: 'CYL-1',
    orderType: 'Rotogravure Cylinder',
    layers: [{ id: 1, filmType: 'PET', micron: 12 }, { id: 2, filmType: 'LDPE', micron: 40 }],
  });
  assert.equal(cylinder.excluded, true);
  assert.equal(cylinder.laminationPasses, 0);
});

test('buildLaminationQueue groups by order, excludes single-layer jobs, tracks last-pass progress, and avoids job-name bleed', () => {
  const orders = [
    {
      id: 'ORD-2026-101',
      jobName: 'Mango Juice 3L',
      clientName: 'Alpha Foods',
      orderQtyKg: 500,
      layers: [
        { id: 1, filmType: 'PET', micron: 12 },
        { id: 2, filmType: 'METPET', micron: 12 },
        { id: 3, filmType: 'LDPE', micron: 50 },
      ],
    },
    {
      id: 'ORD-2026-102',
      jobName: 'Mango Juice 3L', // Same job name as ORD-2026-101, freshly punched with no SFG
      clientName: 'Alpha Foods',
      orderQtyKg: 400,
      layers: [
        { id: 1, filmType: 'PET', micron: 12 },
        { id: 2, filmType: 'METPET', micron: 12 },
        { id: 3, filmType: 'LDPE', micron: 50 },
      ],
    },
    {
      id: 'ORD-2026-103',
      jobName: 'Single Reverse Roll',
      clientName: 'Beta Packs',
      orderQtyKg: 300,
      printing: 'Reverse',
      layers: [{ id: 1, filmType: 'PET', micron: 12 }],
    },
    {
      id: 'ORD-2026-104',
      jobName: 'Surface Mono Roll',
      clientName: 'Beta Packs',
      orderQtyKg: 300,
      printing: 'Surface',
      layers: [{ id: 1, filmType: 'BOPP', micron: 30 }],
    },
    {
      id: 'ORD-2026-105',
      jobName: 'Duplex Tea Pack',
      clientName: 'Gamma Tea',
      orderQtyKg: 200,
      layers: [
        { id: 1, filmType: 'PET', micron: 12 },
        { id: 2, filmType: 'LDPE', micron: 40 },
      ],
    },
  ];

  const sfgGoods = [
    // ORD-101 has printed L1 input (210 kg), produced L1 (300 kg available for L2), and partial L2 output (150 kg)
    {
      id: 'SFG-PRT-101',
      sfgBatchCode: 'SFG-PRT-101',
      orderId: 'ORD-2026-101',
      jobName: 'Mango Juice 3L',
      sfgType: 'Printed Rolls',
      storageBay: 'SFG Store (Pre-Lamination)',
      totalNetKg: 210,
      availableKg: 210,
    },
    {
      id: 'SFG-L1-101',
      sfgBatchCode: 'SFG-L1-101',
      orderId: 'ORD-2026-101',
      jobName: 'Mango Juice 3L',
      sfgType: 'Laminated (Pass 1)',
      stage: 'Lamination (Pass 1)',
      totalNetKg: 300,
      availableKg: 300,
    },
    {
      id: 'SFG-L2-101',
      sfgBatchCode: 'SFG-L2-101',
      orderId: 'ORD-2026-101',
      jobName: 'Mango Juice 3L',
      sfgType: 'Laminated (Pass 2)',
      stage: 'Lamination (Pass 2)',
      totalNetKg: 150,
      availableKg: 150,
    },
    // Printed stock on single-layer jobs must NEVER place them in the lamination queue
    {
      id: 'SFG-PRT-103',
      sfgBatchCode: 'SFG-PRT-103',
      orderId: 'ORD-2026-103',
      jobName: 'Single Reverse Roll',
      sfgType: 'Printed Rolls',
      totalNetKg: 280,
      availableKg: 280,
    },
    {
      id: 'SFG-PRT-104',
      sfgBatchCode: 'SFG-PRT-104',
      orderId: 'ORD-2026-104',
      jobName: 'Surface Mono Roll',
      sfgType: 'Printed Rolls',
      totalNetKg: 290,
      availableKg: 290,
    },
    // ORD-105 completed (200 kg L1 output on 200 kg order, no ready stock remaining)
    {
      id: 'SFG-L1-105',
      sfgBatchCode: 'SFG-L1-105',
      orderId: 'ORD-2026-105',
      jobName: 'Duplex Tea Pack',
      sfgType: 'Laminated (Pass 1)',
      totalNetKg: 200,
      availableKg: 0,
    },
  ];

  const queue = buildLaminationQueue({ orders, sfgGoods });
  const ids = queue.map((q) => q.orderId);
  assert.equal(ids.includes('ORD-2026-101'), true);
  assert.equal(ids.includes('ORD-2026-105'), true);
  // Single-layer Reverse and Surface excluded; ORD-102 with no SFG does not steal ORD-101's rolls
  assert.equal(ids.includes('ORD-2026-102'), false);
  assert.equal(ids.includes('ORD-2026-103'), false);
  assert.equal(ids.includes('ORD-2026-104'), false);

  const ord101 = queue.find((q) => q.orderId === 'ORD-2026-101');
  assert.equal(ord101.laminationPasses, 2);
  assert.equal(ord101.readyL1Kg, 210);
  assert.equal(ord101.readyL2Kg, 300);
  assert.equal(ord101.l1OutputKg, 300);
  assert.equal(ord101.l2OutputKg, 150);
  // Last required pass is L2: 150 / 500 = 30% (NOT L1's 60%)
  assert.equal(ord101.lastPassOutputKg, 150);
  assert.equal(ord101.progressPct, 30);

  // When productionRecords is empty (Lamination Operator cannot SELECT production_records)
  // and SFG lots have already been consumed, laminationOrderProgress drives progress & completion
  const operatorQueue = buildLaminationQueue({
    orders: [
      {
        id: 'ORD-2026-106',
        jobName: 'Operator Read Progress Duplex',
        clientName: 'Alpha',
        orderQtyKg: 200,
        layers: [{ id: 1, filmType: 'PET', micron: 12 }, { id: 2, filmType: 'LDPE', micron: 40 }],
      },
    ],
    sfgGoods: [],
    productionRecords: [],
    laminationOrderProgress: [
      { orderId: 'ORD-2026-106', l1OutputKg: 210, l2OutputKg: 0, lastPassOutputKg: 210 },
    ],
  });
  assert.equal(operatorQueue.length, 1);
  assert.equal(operatorQueue[0].lastPassOutputKg, 210);
  assert.equal(operatorQueue[0].progressPct, 105);
  assert.equal(operatorQueue[0].isCompleted, true);

  const readyL2 = filterLaminationQueue(queue, { tab: 'queue', statusFilter: 'ready_l2' });
  assert.deepEqual(readyL2.map((q) => q.orderId), ['ORD-2026-101']);

  const byBarcode = filterLaminationQueue(queue, { tab: 'queue', search: 'SFG-L1-101' });
  assert.deepEqual(byBarcode.map((q) => q.orderId), ['ORD-2026-101']);

  const completed = filterLaminationQueue(queue, { tab: 'completed' });
  assert.deepEqual(completed.map((q) => q.orderId), ['ORD-2026-105']);

  assert.equal(classifySfgLotForLamination({ sfgType: 'Slitting & Rewinding' }), 'slitting');
  assert.equal(classifySfgLotForLamination({ rollType: 'FG' }), 'fg');
});

test('evaluateLaminationCloseRule enforces 90% threshold, Pass 2 requirement, and manager short-close roles', () => {
  // 2-pass job missing Pass 2 output cannot close
  const missingPass2 = evaluateLaminationCloseRule({
    progress: { targetKg: 500, l1OutputKg: 480, l2OutputKg: 0, lastPassOutputKg: 0 },
    laminationPasses: 2,
    currentUser: { role: 'Admin' },
    canEdit: true,
    shortCloseReason: 'Reason provided',
  });
  assert.equal(missingPass2.requiresPass2First, true);
  assert.equal(missingPass2.canClose, false);

  // Operator >= 90% can close without reason
  const opOver90 = evaluateLaminationCloseRule({
    progress: { targetKg: 500, l1OutputKg: 455, l2OutputKg: 0, lastPassOutputKg: 455 },
    laminationPasses: 1,
    currentUser: { role: 'Lamination Operator' },
    canEdit: true,
  });
  assert.equal(opOver90.isShortClose, false);
  assert.equal(opOver90.canClose, true);
  assert.equal(opOver90.blockedForOperator, false);

  // Operator < 90% is blocked
  const opUnder90 = evaluateLaminationCloseRule({
    progress: { targetKg: 500, l1OutputKg: 440, l2OutputKg: 0, lastPassOutputKg: 440 },
    laminationPasses: 1,
    currentUser: { role: 'Lamination Operator' },
    canEdit: true,
  });
  assert.equal(opUnder90.isShortClose, true);
  assert.equal(opUnder90.blockedForOperator, true);
  assert.equal(opUnder90.canClose, false);

  // Store Manager read-only cannot close even >= 90%
  const storeReadOnly = evaluateLaminationCloseRule({
    progress: { targetKg: 500, l1OutputKg: 500, l2OutputKg: 0, lastPassOutputKg: 500 },
    laminationPasses: 1,
    currentUser: { role: 'Store Manager' },
    canEdit: false,
  });
  assert.equal(storeReadOnly.canClose, false);

  // Production / Plant / Admin < 90% requires written reason
  for (const role of ['Production Manager', 'Plant Manager', 'Admin']) {
    const noReason = evaluateLaminationCloseRule({
      progress: { targetKg: 500, l1OutputKg: 400, l2OutputKg: 0, lastPassOutputKg: 400 },
      laminationPasses: 1,
      currentUser: { role },
      canEdit: true,
      shortCloseReason: '   ',
    });
    assert.equal(noReason.isShortClose, true);
    assert.equal(noReason.blockedForOperator, false);
    assert.equal(noReason.canClose, false);

    const withReason = evaluateLaminationCloseRule({
      progress: { targetKg: 500, l1OutputKg: 400, l2OutputKg: 0, lastPassOutputKg: 400 },
      laminationPasses: 1,
      currentUser: { role },
      canEdit: true,
      shortCloseReason: 'Client approved 400 kg short batch',
    });
    assert.equal(withReason.canClose, true);
  }
});

test('Meters Run warning, auto display balance, and non-blocking adhesive validation follow owner rules', () => {
  const warn = inputRollMetersWarning({
    metersRun: 4500,
    initialMeters: 6000,
    consumedKg: 50,
    initialKg: 100, // expected 3000m -> 50% gap
  });
  assert.equal(warn?.hasWarning, true);
  assert.equal(warn?.expectedMeters, 3000);
  assert.match(warn?.messageEn || '', /±5% limit/);

  // 5.5% gap over 3000m warns at default 5% limit
  const over5Pct = inputRollMetersWarning({
    metersRun: 3165, // 5.5% gap
    initialMeters: 6000,
    consumedKg: 50,
    initialKg: 100,
  });
  assert.equal(over5Pct?.hasWarning, true);
  assert.equal(over5Pct?.tolerancePct, 5);
  assert.match(over5Pct?.messageEn || '', /±5% limit/);

  // Custom Admin tolerance (e.g. 3%) appears verbatim in warning text and overrides default 5%
  const customWarn = inputRollMetersWarning({
    metersRun: 3120, // 4% gap over 3000m -> ok under 5%, warns under 3%
    initialMeters: 6000,
    consumedKg: 50,
    initialKg: 100,
    tolerancePct: 3,
  });
  assert.equal(customWarn?.hasWarning, true);
  assert.equal(customWarn?.tolerancePct, 3);
  assert.match(customWarn?.messageEn || '', /±3% limit/);

  const okMeters = inputRollMetersWarning({
    metersRun: 3050,
    initialMeters: 6000,
    consumedKg: 50,
    initialKg: 100,
  });
  assert.equal(okMeters, null);

  assert.equal(displayBalanceMetersForInput({ lengthMetersBefore: 6000, metersRun: 2500 }), 3500);

  // Extreme mix ratio (10:90) and 0 waste must NOT be blocked by draft validation
  const validDraft = validateLaminationWorkspaceDraft({
    pass: 1,
    laminationPasses: 1,
    inputRolls: [{ barcode: 'SFG-1', availableKg: 100, consumedKg: 90, lengthMetersBefore: 6000, metersRun: 5400 }],
    substrateRoll: { barcode: 'RM-2', initialKg: 100, consumedKg: 80 },
    adhesiveGsmEntered: 1.8,
    ncoKg: 1,
    ohKg: 9,
    wasteMeters: 0,
    outputRolls: [{ barcode: 'SFG-OUT-1', grossKg: 175, tareKg: 5, lengthMeters: 5400 }],
  });
  assert.equal(validDraft.ok, true);

  // Reject Pass 2 on 1-pass job
  const invalidPass2 = validateLaminationWorkspaceDraft({
    pass: 2,
    laminationPasses: 1,
    inputRolls: [{ barcode: 'SFG-1', availableKg: 100, consumedKg: 90, metersRun: 5400 }],
    substrateRoll: { barcode: 'RM-2', initialKg: 100, consumedKg: 80 },
    adhesiveGsmEntered: 2,
    ncoKg: 2,
    ohKg: 1.4,
    wasteMeters: 0,
    outputRolls: [{ barcode: 'SFG-OUT-1', grossKg: 175, tareKg: 5, lengthMeters: 5400 }],
  });
  assert.equal(invalidPass2.ok, false);
});

test('Lamination UI preserves L-0 test hooks, disables L-2 commits, and never exposes restricted flags to operators', () => {
  const queueSrc = fs.readFileSync(path.join(root, 'src/components/LaminationQueue.jsx'), 'utf8');
  const workspaceSrc = fs.readFileSync(path.join(root, 'src/components/LaminationWorkspace.jsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8');

  assert.match(queueSrc, /data-testid="lamination-queue-shell"/);
  assert.match(queueSrc, /EN \/ हिं/);
  assert.match(queueSrc, /data-testid="lamination-view-only-banner"/);
  assert.doesNotMatch(queueSrc, /wastageAllowances|meters_variance|serverCheckFlags/i);
  assert.doesNotMatch(workspaceSrc, /wastageAllowances|meters_variance|serverCheckFlags|ncoOhRatioTolerancePct|gsmVarianceTolerancePct/i);

  assert.match(workspaceSrc, /data-testid="lamination-no-lamination-notice"/);
  assert.match(workspaceSrc, /data-testid="lamination-pass-2-btn"/);
  assert.match(workspaceSrc, /data-testid="lamination-post-submit-btn"/);
  assert.match(workspaceSrc, /data-testid="lamination-close-commit-btn"/);
  assert.match(workspaceSrc, /Default NCO:OH = 100:71 by weight \(editable\)\./);
  assert.match(workspaceSrc, /applyNcoOhEdit\(/);
  assert.match(workspaceSrc, /resetNcoOhToRatio\(/);
  assert.match(appSrc, /orders=\{orders\}[\s\S]*sfgGoods=\{sfgGoods\}[\s\S]*jobMasters=\{jobMasters\}/);
});

test('pairedNcoOhKg applies default 100:71 ratio, rounds to 3 decimals, and keeps manual overrides & invalid inputs safe', () => {
  assert.deepEqual(NCO_OH_RATIO, { nco: 100, oh: 71 });

  // NCO 10 -> OH 7.1
  const fromNco = pairedNcoOhKg({ ncoKg: '10', ohKg: '', edited: 'nco' });
  assert.equal(fromNco.ncoKg, '10');
  assert.equal(fromNco.ohKg, '7.1');

  // OH 7.1 -> NCO 10
  const fromOh = pairedNcoOhKg({ ncoKg: '', ohKg: '7.1', edited: 'oh' });
  assert.equal(fromOh.ncoKg, '10');
  assert.equal(fromOh.ohKg, '7.1');

  // Rounding to 3 decimals (12.345 * 71 / 100 = 8.76495 -> 8.765)
  const rounded = pairedNcoOhKg({ ncoKg: '12.345', ohKg: '', edited: 'nco' });
  assert.equal(rounded.ohKg, '8.765');

  // Manual override of the other field is preserved
  const ohOverride = pairedNcoOhKg({ ncoKg: '10', ohKg: '8.5', edited: 'oh' });
  assert.equal(ohOverride.ohKg, '8.5');
  assert.equal(ohOverride.ncoKg, '11.972');
  const unknownEdited = pairedNcoOhKg({ ncoKg: '10', ohKg: '8.5', edited: 'none' });
  assert.deepEqual(unknownEdited, { ncoKg: '10', ohKg: '8.5' });

  // Invalid / negative / blank input leaves the other field untouched
  const invalidNco = pairedNcoOhKg({ ncoKg: 'abc', ohKg: '7.1', edited: 'nco' });
  assert.deepEqual(invalidNco, { ncoKg: 'abc', ohKg: '7.1' });

  const negativeOh = pairedNcoOhKg({ ncoKg: '10', ohKg: '-2', edited: 'oh' });
  assert.deepEqual(negativeOh, { ncoKg: '10', ohKg: '-2' });

  const blankNco = pairedNcoOhKg({ ncoKg: '  ', ohKg: '7.1', edited: 'nco' });
  assert.deepEqual(blankNco, { ncoKg: '  ', ohKg: '7.1' });

  // Item 5: typing NCO -> OH -> NCO preserves manual OH, and "reset to 100:71" re-syncs from lastManual
  let state = { ncoKg: '', ohKg: '', ncoManual: false, ohManual: false, lastManual: null };
  state = applyNcoOhEdit({ ...state, ncoKg: '10', edited: 'nco' });
  assert.equal(state.ohKg, '7.1');
  assert.equal(state.ncoManual, true);
  assert.equal(state.ohManual, false);

  state = applyNcoOhEdit({ ...state, ohKg: '8', edited: 'oh' });
  assert.equal(state.ncoKg, '10'); // NCO stayed untouched since ncoManual was already true
  assert.equal(state.ohKg, '8');
  assert.equal(state.ohManual, true);
  assert.equal(state.lastManual, 'oh');

  state = applyNcoOhEdit({ ...state, ncoKg: '12', edited: 'nco' });
  assert.equal(state.ncoKg, '12');
  assert.equal(state.ohKg, '8'); // manually entered OH is NOT overwritten
  assert.equal(state.lastManual, 'nco');

  const resetFromNco = resetNcoOhToRatio(state);
  assert.equal(resetFromNco.ncoKg, '12');
  assert.equal(resetFromNco.ohKg, '8.52');
  assert.equal(resetFromNco.ohManual, false);

  const resetFromOh = resetNcoOhToRatio({ ncoKg: '12', ohKg: '7.1', lastManual: 'oh' });
  assert.equal(resetFromOh.ncoKg, '10');
  assert.equal(resetFromOh.ohKg, '7.1');
  assert.equal(resetFromOh.ncoManual, false);

  const workspaceSrc = fs.readFileSync(path.join(root, 'src/components/LaminationWorkspace.jsx'), 'utf8');
  assert.match(workspaceSrc, /resetNcoOhRatio:\s*'reset to 100:71'/);
  assert.match(workspaceSrc, /resetNcoOhRatio:\s*'100:71 पर वापस'/);
  assert.match(workspaceSrc, /\{t\.resetNcoOhRatio\}/);
  const appSrc = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8');
  assert.match(appSrc, /useState\(DEFAULT_METERS_WARNING_TOLERANCE_PCT\)/);
});

test('1-layer Reverse job with explicit Solventless Lamination routing still resolves laminationPasses = 0 and stays out of queue', () => {
  const singleReverseExplicitLam = {
    id: 'ORD-2026-199',
    jobName: 'Single Layer Reverse Mistaken Routing',
    clientName: 'Delta Packs',
    orderQtyKg: 350,
    printing: 'Reverse',
    layers: [{ id: 1, filmType: 'PET', micron: 12 }],
    processRouting: [
      { id: 's1', operation: 'Rotogravure Printing', pass: 'Pass 1' },
      { id: 's2', operation: 'Solventless Lamination', pass: 'Pass 1 (Layer 1 + Layer 2)' },
      { id: 's3', operation: 'Slitting & Rewinding', pass: 'Single Pass' },
    ],
  };

  const spec = resolveOrderLaminationSpec(singleReverseExplicitLam);
  assert.equal(spec.laminationPasses, 0);

  const queue = buildLaminationQueue({
    orders: [singleReverseExplicitLam],
    sfgGoods: [
      {
        id: 'SFG-PRT-199',
        sfgBatchCode: 'SFG-PRT-199',
        orderId: 'ORD-2026-199',
        jobName: 'Single Layer Reverse Mistaken Routing',
        sfgType: 'Printed Rolls',
        totalNetKg: 300,
        availableKg: 300,
      },
    ],
  });
  assert.deepEqual(queue, []);
});

test('0-layer Surface job uses lamination routing count when present, while explicit 1-layer Surface stays 0', () => {
  const zeroLayerSurfaceWithRouting = resolveOrderLaminationSpec({
    id: 'ORD-0S-ROUTE',
    jobName: 'Surface Unlayered With Routing',
    printing: 'Surface',
    layers: [],
    processRouting: [
      { id: 's1', operation: 'Rotogravure Printing' },
      { id: 's2', operation: 'Solventless Lamination' },
    ],
  });
  assert.equal(zeroLayerSurfaceWithRouting.laminationPasses, 1);

  const zeroLayerSurfaceNoRouting = resolveOrderLaminationSpec({
    id: 'ORD-0S-NOROUTE',
    jobName: 'Surface Unlayered No Routing',
    printing: 'Surface',
    layers: [],
  });
  assert.equal(zeroLayerSurfaceNoRouting.laminationPasses, 0);

  const oneLayerSurfaceWithRouting = resolveOrderLaminationSpec({
    id: 'ORD-1S-ROUTE',
    jobName: 'Surface 1L With Routing',
    printing: 'Surface',
    layers: [{ id: 1, filmType: 'BOPP', micron: 25 }],
    processRouting: [{ id: 's1', operation: 'Solventless Lamination' }],
  });
  assert.equal(oneLayerSurfaceWithRouting.laminationPasses, 0);
});

test('validateLaminationWorkspaceDraft mirrors server mass-balance ceiling (ref + 0.05 allowed, ref + 0.06 blocked)', () => {
  const baseDraft = {
    pass: 1,
    laminationPasses: 2,
    inputRolls: [{ barcode: 'SFG-1', availableKg: 100, consumedKg: 90, metersRun: 5400 }],
    substrateRoll: { barcode: 'RM-2', initialKg: 100, consumedKg: 80 },
    adhesiveGsmEntered: 1.8,
    ncoKg: 2,
    ohKg: 1.42, // ref = 90 + 80 + 2 + 1.42 = 173.42
    wasteMeters: 0,
  };

  const atSlack = validateLaminationWorkspaceDraft({
    ...baseDraft,
    outputRolls: [{ barcode: 'SFG-OUT-1', grossKg: 178.47, tareKg: 5, lengthMeters: 5400 }], // net 173.47 = ref + 0.05
  });
  assert.equal(atSlack.ok, true);

  const overSlack = validateLaminationWorkspaceDraft({
    ...baseDraft,
    outputRolls: [{ barcode: 'SFG-OUT-2', grossKg: 178.48, tareKg: 5, lengthMeters: 5400 }], // net 173.48 = ref + 0.06
  });
  assert.equal(overSlack.ok, false);
  assert.equal(
    overSlack.errors.some((e) => e.includes('Lamination (Pass 1): output (173.48 kg) exceeds parent + substrate + adhesive (173.42 kg) by 0.06 kg (limit 0.05 kg slack).')),
    true
  );

  // Pass 2 checked independently
  const pass2Over = validateLaminationWorkspaceDraft({
    ...baseDraft,
    pass: 2,
    outputRolls: [{ barcode: 'SFG-OUT-L2', grossKg: 178.48, tareKg: 5, lengthMeters: 5400 }],
  });
  assert.equal(pass2Over.ok, false);
  assert.equal(
    pass2Over.errors.some((e) => e.includes('Lamination (Pass 2): output (173.48 kg) exceeds parent + substrate + adhesive (173.42 kg) by 0.06 kg (limit 0.05 kg slack).')),
    true
  );
});
