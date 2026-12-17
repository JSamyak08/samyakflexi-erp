import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UNKNOWN,
  JM_UNRESOLVED_LABEL,
  DEFAULT_GUARDRAIL_LIMITS,
  normalizeFilmType,
  densityForFilm,
  printingLayer,
  resolveJobMaster,
  expectedFilmKg,
  trimKgForWiderRoll,
  ENFORCE_PRESS_SPEED_CHECK,
  classifyPressSpeed,
  visibleEndJobChecks,
  validateProductionEntry,
  decideGuardrailSave,
  applyGuardrailFields,
  dispatchReadyKg,
  measureColumnsForSave,
  netUsableForSave,
  rollSfgScrapIntoRecord,
  canOverrideFilmType,
  substrateMatchSummary,
  mergeGuardrailLimits,
  resolveFilmFacts,
  mergeDensityTable,
  finiteNumber
} from '../src/utils/jobMasterGuardrails.js';

const petJob = {
  id: 'JM-PET',
  skuCode: 'SKU-PET',
  jobName: 'Sugar 1kg',
  printWidthMm: 660,
  printWidthRecorded: true,
  wastagePct: 5,
  layers: [{ filmType: 'PET', micron: 12 }, { filmType: 'LDPE', micron: 40 }]
};

function baseEntry(overrides = {}) {
  return {
    orderId: 'ORD-1',
    jobMasterId: 'JM-PET',
    machineName: 'Press 1',
    operatorName: 'Asha',
    shift: 'Day',
    meters: 1000,
    durationMinutes: 10,
    ratedSpeedMpm: 250,
    ratedSpeedConfigured: true,
    printInputKg: 11.09,
    printedOutputKg: 11.5,
    printingScrapKg: 0.1,
    inputRolls: [{ filmType: 'PET Film', micron: 12, widthMm: 660, consumedKg: 11.09 }],
    orderQtyKg: 100,
    quantityKg: 11.5,
    goodKg: 11.5,
    scrapKg: 0.2,
    targetMeters: 900,
    ...overrides
  };
}

function run(entry, extra = {}) {
  return validateProductionEntry({
    context: extra.context || 'end-press',
    order: extra.order || { id: 'ORD-1', jobName: 'Sugar 1kg', orderQtyKg: 100 },
    jobMasters: extra.jobMasters || [petJob],
    entry,
    role: extra.role || 'Printing Operator',
    inventory: extra.inventory,
    inventoryRolls: extra.inventoryRolls,
    densities: extra.densities
  });
}

function rules(result, level) {
  const list = level === 'warn' ? result.warnings : level === 'film' ? result.filmTypeBlocks : result.blocks;
  return list.map((item) => item.rule);
}

test('film type normalisation treats PET Film as PET and leaves an unknown film without a density', () => {
  assert.equal(normalizeFilmType('PET Film'), 'PET');
  assert.equal(normalizeFilmType('PETFILM'), 'PETFILM');
  assert.equal(normalizeFilmType('Polyester'), 'PET');
  assert.equal(normalizeFilmType('OPP'), 'BOPP');
  assert.equal(normalizeFilmType('Matte BOPP'), 'MATTEBOPP');
  assert.equal(normalizeFilmType('MATTEBOPP'), 'MATTEBOPP');
  assert.equal(densityForFilm('PET'), 1.40);
  assert.equal(densityForFilm('BOPP'), 0.91);
  assert.equal(densityForFilm('LDPE'), 0.93);
  assert.equal(densityForFilm('PE'), 0.93);
  assert.equal(densityForFilm('CCPET'), 1.40);
  assert.equal(normalizeFilmType('CCPET-680-12'), 'CCPET');
  assert.equal(normalizeFilmType('CCPET-680-12 ||| {"density":1.4}'), 'CCPET');
  assert.equal(densityForFilm('Nylon'), 1.14);
  assert.equal(densityForFilm('Mystery Film'), null);
  assert.equal(densityForFilm(''), null);
});

test('expected kg uses meters, millimetre width, micron and density', () => {
  const result = expectedFilmKg({ meters: 1000, widthMm: 1000, micron: 12, filmType: 'PET' });
  assert.equal(result.density, 1.40);
  assert.equal(result.kg, 16.8);
  assert.equal(expectedFilmKg({ meters: 1000, widthMm: 660, micron: 12, filmType: 'not-a-film' }).kg, null);
});

test('printing layer is layers[0] until a print role is set', () => {
  assert.equal(printingLayer(petJob).filmType, 'PET');
  assert.equal(printingLayer({ layers: [{ filmType: 'LDPE', micron: 40 }, { filmType: 'PET', micron: 12, role: 'print' }] }).filmType, 'PET');
});

test('Job Master resolution prefers id, then SKU, then one exact name', () => {
  const other = { ...petJob, id: 'JM-OTHER', skuCode: 'SKU-OTHER', jobName: 'Other' };
  const duplicateA = { id: 'JM-A', skuCode: 'SKU-A', jobName: 'Shared Name', printWidthMm: 500, layers: [{ filmType: 'BOPP', micron: 18 }] };
  const duplicateB = { id: 'JM-B', skuCode: 'SKU-B', jobName: 'Shared Name', printWidthMm: 700, layers: [{ filmType: 'PET', micron: 12 }] };
  const jobs = [other, petJob, duplicateA, duplicateB];

  assert.equal(resolveJobMaster({ order: { jobMasterId: 'JM-PET', jobName: 'Shared Name' }, jobMasters: jobs }).via, 'id');
  assert.equal(resolveJobMaster({ order: { skuCode: 'SKU-PET', jobName: 'Shared Name' }, jobMasters: jobs }).jobMaster.id, 'JM-PET');
  assert.equal(resolveJobMaster({ order: { jobCode: 'SKU-OTHER' }, jobMasters: jobs }).via, 'sku');
  assert.equal(resolveJobMaster({ order: { jobName: 'Sugar 1kg' }, jobMasters: jobs }).via, 'name');

  const ambiguous = resolveJobMaster({ order: { jobName: 'Shared Name' }, jobMasters: jobs });
  assert.equal(ambiguous.status, 'ambiguous');
  assert.equal(ambiguous.jobMaster, null);
  assert.equal(ambiguous.message, JM_UNRESOLVED_LABEL);

  const missing = resolveJobMaster({ order: { jobName: 'No Such Job' }, jobMasters: jobs });
  assert.equal(missing.status, 'missing');
  assert.equal(missing.message, JM_UNRESOLVED_LABEL);

  const undefinedCode = resolveJobMaster({
    record: { jobCode: undefined, jobName: '' },
    jobMasters: jobs
  });
  assert.notEqual(undefinedCode.jobMaster, jobs[0]);
  assert.equal(undefinedCode.status, 'missing');
});

test('a matching end-press entry has no blocks or warnings', () => {
  const result = run(baseEntry());
  assert.deepEqual(rules(result, 'block'), []);
  assert.deepEqual(rules(result, 'film'), []);
  assert.deepEqual(rules(result, 'warn'), []);
  const decision = decideGuardrailSave(result, { role: 'Printing Operator' });
  assert.equal(decision.ok, true);
  assert.equal(decision.fields.jobMasterId, 'JM-PET');
  assert.equal(decision.fields.jobCode, 'SKU-PET');
  assert.equal(decision.fields.printFilmType, 'PET');
  assert.equal(decision.fields.printMicron, 12);
  assert.equal(decision.fields.printWidthMm, 660);
});

test('micron warn and block sit on either side of 0.5 and 2', () => {
  const warn = run(baseEntry({
    inputRolls: [{ filmType: 'PET', micron: 12.6, widthMm: 660, consumedKg: 16.8 }]
  }));
  assert.ok(rules(warn, 'warn').includes('micron'));
  assert.equal(rules(warn, 'block').includes('micron'), false);

  const atWarn = run(baseEntry({
    inputRolls: [{ filmType: 'PET', micron: 12.5, widthMm: 660, consumedKg: 16.8 }]
  }));
  assert.equal(rules(atWarn, 'warn').includes('micron'), false);

  const atBlock = run(baseEntry({
    inputRolls: [{ filmType: 'PET', micron: 14, widthMm: 660, consumedKg: 16.8 }]
  }));
  assert.equal(rules(atBlock, 'block').includes('micron'), false);
  assert.ok(rules(atBlock, 'warn').includes('micron'));

  const blocked = run(baseEntry({
    inputRolls: [{ filmType: 'PET', micron: 18, widthMm: 660, consumedKg: 16.8 }]
  }));
  assert.ok(rules(blocked, 'block').includes('micron'));

  const blank = run(baseEntry({
    inputRolls: [{ filmType: 'PET', micron: '', widthMm: 660, consumedKg: 16.8 }]
  }));
  assert.ok(rules(blank, 'block').includes('blank-roll'));
});

test('width blocks a narrower roll and warns when wider by more than 25 mm', () => {
  const narrow = run(baseEntry({
    inputRolls: [{ filmType: 'PET', micron: 12, widthMm: 510, consumedKg: 16.8 }]
  }));
  assert.ok(rules(narrow, 'block').includes('width'));

  const justWide = run(baseEntry({
    inputRolls: [{ filmType: 'PET', micron: 12, widthMm: 685, consumedKg: 16.8 }]
  }));
  assert.equal(rules(justWide, 'warn').includes('width'), false);

  const wide = run(baseEntry({
    inputRolls: [{ filmType: 'PET', micron: 12, widthMm: 700, consumedKg: 100 }]
  }));
  assert.ok(rules(wide, 'warn').includes('width'));
  const widthWarn = wide.warnings.find((item) => item.rule === 'width');
  assert.equal(widthWarn.trimKg, trimKgForWiderRoll({ inputKg: 100, inputWidthMm: 700, printWidthMm: 660 }));
  assert.ok(widthWarn.message.includes('kg'));

  const blank = run(baseEntry({
    inputRolls: [{ filmType: 'PET', micron: 12, widthMm: '', consumedKg: 16.8 }]
  }));
  assert.ok(rules(blank, 'block').includes('blank-roll'));
});

test('meters versus kg warns above 8 percent and blocks above 25 percent', () => {
  const expected = expectedFilmKg({ meters: 1000, widthMm: 660, micron: 12, filmType: 'PET' }).kg;
  const warnKg = roundAway(expected, DEFAULT_GUARDRAIL_LIMITS.metersKgWarnPct);
  const warn = run(baseEntry({
    printInputKg: warnKg,
    inputRolls: [{ filmType: 'PET', micron: 12, widthMm: 660, consumedKg: warnKg }]
  }));
  assert.ok(rules(warn, 'warn').includes('meters-kg'));
  assert.equal(rules(warn, 'block').includes('meters-kg'), false);

  const blockKg = roundAway(expected, DEFAULT_GUARDRAIL_LIMITS.metersKgBlockPct);
  const blocked = run(baseEntry({
    printInputKg: blockKg,
    inputRolls: [{ filmType: 'PET', micron: 12, widthMm: 660, consumedKg: blockKg }]
  }));
  assert.ok(rules(blocked, 'block').includes('meters-kg'));
});

test('press speed warns above rated speed, blocks above twice rated, and warns when rated speed is unset', () => {
  const above = classifyPressSpeed({ speed: 260, rated: 250, ratedKnown: true, defaultRatedSpeedMpm: 250, enforce: true });
  assert.ok(above.warnings.some((item) => item.rule === 'speed'));
  assert.equal(above.blocks.some((item) => item.rule === 'speed'), false);

  const atTwice = classifyPressSpeed({ speed: 500, rated: 250, ratedKnown: true, defaultRatedSpeedMpm: 250, enforce: true });
  assert.equal(atTwice.blocks.some((item) => item.rule === 'speed'), false);

  const overTwice = classifyPressSpeed({ speed: 500.1, rated: 250, ratedKnown: true, defaultRatedSpeedMpm: 250, enforce: true });
  assert.ok(overTwice.blocks.some((item) => item.rule === 'speed' && item.message.includes('above twice the rated')));

  const unset = classifyPressSpeed({ speed: 100, rated: 250, ratedKnown: false, defaultRatedSpeedMpm: 250, enforce: true });
  assert.ok(unset.warnings.some((item) => item.rule === 'speed' && item.message.includes('not set') && item.nonBlocking !== true));
});

test('opening-balance FG blocks metres that do not match the roll weight', () => {
  const blocked = run(baseEntry({
    meters: '',
    printInputKg: '',
    durationMinutes: '',
    filmType: 'PET',
    widthMm: 500,
    micron: 12,
    outputRolls: [{
      barcodeId: 'FG-SLT-1',
      filmType: 'PET',
      micron: 12,
      widthMm: 500,
      netWeightKg: 5,
      lengthMeters: 3000
    }]
  }), { context: 'sfg-fg' });
  assert.ok(blocked.blocks.some((item) => item.rule === 'meters-kg' && /3000/.test(item.message)));
});

test('ENFORCE_PRESS_SPEED_CHECK is off, so a fast press run is a note and still saves', () => {
  assert.equal(ENFORCE_PRESS_SPEED_CHECK, false);

  const meters = 8230;
  const expected = expectedFilmKg({ meters, widthMm: 660, micron: 12, filmType: 'PET' }).kg;
  const overTwice = run(baseEntry({
    meters,
    durationMinutes: 3,
    ratedSpeedMpm: 200,
    targetMeters: meters,
    printInputKg: expected,
    printedOutputKg: expected,
    printingScrapKg: 0,
    quantityKg: expected,
    goodKg: expected,
    scrapKg: 0,
    orderQtyKg: 200,
    inputRolls: [{ filmType: 'PET Film', micron: 12, widthMm: 660, consumedKg: expected }]
  }), { order: { id: 'ORD-1', jobName: 'Sugar 1kg', orderQtyKg: 200 } });
  assert.equal(rules(overTwice, 'block').includes('speed'), false);
  const speedNote = overTwice.warnings.find((item) => item.rule === 'speed' && item.message.includes('above twice the rated'));
  assert.ok(speedNote);
  assert.equal(speedNote.nonBlocking, true);
  assert.match(speedNote.message, /2743\.33 m\/min/);
  assert.match(speedNote.message, /200 m\/min/);

  const saved = decideGuardrailSave(overTwice, { role: 'Printing Operator' });
  assert.equal(saved.ok, true);
  assert.equal(saved.messages.some((message) => message.includes('Press speed')), false);

  const above = classifyPressSpeed({ speed: 260, rated: 250, ratedKnown: true, defaultRatedSpeedMpm: 250, enforce: false });
  assert.equal(above.warnings.find((item) => item.rule === 'speed').nonBlocking, true);
  assert.equal(above.blocks.length, 0);

  const unset = run(baseEntry({ ratedSpeedMpm: null, ratedSpeedConfigured: false, meters: 1000, durationMinutes: 10 }));
  assert.ok(unset.warnings.some((item) => item.rule === 'speed' && item.message.includes('not set') && item.nonBlocking === true));
  assert.equal(rules(unset, 'block').includes('speed'), false);
  assert.equal(decideGuardrailSave(unset, { role: 'Admin' }).ok, true);
  assert.deepEqual(visibleEndJobChecks({
    blocks: [],
    filmTypeBlocks: [],
    warnings: [{ rule: 'speed', message: 'Press speed note' }]
  }, false), []);
  const filmWarning = { rule: 'film', message: 'Film differs' };
  assert.deepEqual(visibleEndJobChecks({
    blocks: [],
    filmTypeBlocks: [],
    warnings: [filmWarning, { rule: 'speed', message: 'Press speed note' }]
  }, false), [filmWarning]);
  assert.equal(visibleEndJobChecks({
    blocks: [],
    filmTypeBlocks: [],
    warnings: [{ rule: 'speed', message: 'Press speed note' }]
  }, true).length, 1);
});

test('ink gain warns outside 0 to 4 g/m², blocks above 8, and blocks input lost with zero scrap', () => {
  const area = 1000 * (660 / 1000);
  const warnGsm = 4.1;
  const warnKg = (warnGsm * area) / 1000;
  const warn = run(baseEntry({
    meters: 1000,
    printInputKg: 100,
    printedOutputKg: 100 + warnKg,
    printingScrapKg: 0,
    inputRolls: [{ filmType: 'PET', micron: 12, widthMm: 660, consumedKg: 100 }]
  }));
  assert.ok(rules(warn, 'warn').includes('ink-gain'));

  const blockGsm = 8.1;
  const blockKg = (blockGsm * area) / 1000;
  const blocked = run(baseEntry({
    meters: 1000,
    printInputKg: 100,
    printedOutputKg: 100 + blockKg,
    printingScrapKg: 0,
    inputRolls: [{ filmType: 'PET', micron: 12, widthMm: 660, consumedKg: 100 }]
  }));
  assert.ok(rules(blocked, 'block').includes('ink-gain'));

  const lost = run(baseEntry({
    meters: 1000,
    printInputKg: 100,
    printedOutputKg: 98,
    printingScrapKg: 0,
    inputRolls: [{ filmType: 'PET', micron: 12, widthMm: 660, consumedKg: 100 }]
  }));
  assert.ok(rules(lost, 'block').includes('ink-gain'));

  const lostWithScrap = run(baseEntry({
    meters: 1000,
    printInputKg: 100,
    printedOutputKg: 98,
    printingScrapKg: 1,
    inputRolls: [{ filmType: 'PET', micron: 12, widthMm: 660, consumedKg: 100 }]
  }));
  assert.equal(rules(lostWithScrap, 'block').includes('ink-gain'), false);
  assert.ok(rules(lostWithScrap, 'warn').includes('ink-gain'));
});

test('lamination balance, order quantity and stage wastage use the approved boundaries', () => {
  const lamWarn = run(baseEntry({
    lamination: { printedKg: 100, substrateKg: 0, adhesiveKg: 0, outputKg: 104, scrapKg: 0 }
  }));
  assert.ok(rules(lamWarn, 'warn').includes('lamination'));
  assert.equal(rules(lamWarn, 'block').includes('lamination'), false);

  const lamBlock = run(baseEntry({
    lamination: { printedKg: 100, substrateKg: 0, adhesiveKg: 0, outputKg: 111, scrapKg: 0 }
  }));
  assert.ok(rules(lamBlock, 'block').includes('lamination'));

  const qtyWarn = run(baseEntry({ orderQtyKg: 100, quantityKg: 111 }));
  assert.ok(rules(qtyWarn, 'warn').includes('quantity'));
  const qtyAtLimit = run(baseEntry({ orderQtyKg: 100, quantityKg: 110 }));
  assert.equal(rules(qtyAtLimit, 'warn').includes('quantity'), false);
  const qtyBlock = run(baseEntry({ orderQtyKg: 100, quantityKg: 151 }));
  assert.ok(rules(qtyBlock, 'block').includes('quantity'));
  const qtyAtFactor = run(baseEntry({ orderQtyKg: 100, quantityKg: 150 }));
  assert.equal(rules(qtyAtFactor, 'block').includes('quantity'), false);

  const highWaste = run(baseEntry({ goodKg: 69, scrapKg: 31 }));
  assert.equal(rules(highWaste, 'warn').includes('wastage'), false);
  assert.equal(rules(highWaste, 'block').includes('wastage'), false);
});

test('negative values, a missing order, and an ambiguous name block the save', () => {
  const negative = run(baseEntry({ printedOutputKg: -1 }));
  assert.ok(rules(negative, 'block').includes('negative'));

  const noOrder = run(baseEntry({ orderId: '' }), { order: { id: '', jobName: 'Sugar 1kg' } });
  assert.ok(rules(noOrder, 'block').includes('order'));

  const ambiguous = run(baseEntry({ jobMasterId: '' }), {
    order: { id: 'ORD-1', jobName: 'Shared Name' },
    jobMasters: [
      { id: 'JM-A', skuCode: 'A', jobName: 'Shared Name', printWidthMm: 660, layers: [{ filmType: 'PET', micron: 12 }] },
      { id: 'JM-B', skuCode: 'B', jobName: 'Shared Name', printWidthMm: 660, layers: [{ filmType: 'PET', micron: 12 }] }
    ]
  });
  assert.ok(rules(ambiguous, 'block').includes('job-master'));
  const decision = decideGuardrailSave(ambiguous, { role: 'Admin', warningReason: 'noted', filmTypeOverrideReason: 'noted' });
  assert.equal(decision.ok, false);
  assert.match(decision.messages.join(' '), /not found \/ ambiguous/);
});

test('film type mismatch blocks unless a supervisor stores a reason, and warnings require a reason', () => {
  const mismatch = run(baseEntry({
    printInputKg: 7.21,
    printedOutputKg: 7.5,
    printingScrapKg: 0.05,
    quantityKg: 7.5,
    goodKg: 7.5,
    scrapKg: 0.1,
    inputRolls: [{ filmType: 'MATTEBOPP', micron: 12, widthMm: 660, consumedKg: 7.21 }]
  }));
  assert.ok(rules(mismatch, 'film').includes('film-type'));
  assert.equal(decideGuardrailSave(mismatch, { role: 'Printing Operator', filmTypeOverrideReason: 'ran the other film' }).ok, false);
  assert.equal(canOverrideFilmType('Production Manager'), true);

  const allowed = decideGuardrailSave(mismatch, {
    role: 'Plant Manager',
    filmTypeOverrideReason: 'Customer approved MATTEBOPP',
    overrideBy: 'Meera'
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.fields.filmTypeOverrideReason, 'Customer approved MATTEBOPP');
  assert.equal(allowed.fields.filmTypeOverrideBy, 'Meera');
  assert.equal(allowed.fields.printFilmType, 'PET');

  const short = run(baseEntry({ targetMeters: 1200 }));
  assert.ok(rules(short, 'warn').includes('meters-target'));
  assert.equal(decideGuardrailSave(short, { role: 'Printing Operator' }).ok, false);
  const withReason = decideGuardrailSave(short, { role: 'Printing Operator', warningReason: 'Customer stopped the run' });
  assert.equal(withReason.ok, true);
  assert.equal(withReason.fields.guardrailWarningReason, 'Customer stopped the run');
});

test('missing identity fields block and an unknown spec is not filled with PET or 12', () => {
  const missingIdentity = run(baseEntry({ machineName: '', operatorName: ' ', shift: '' }));
  assert.equal(rules(missingIdentity, 'block').filter((rule) => rule === 'identity').length, 3);

  const noWidth = {
    id: 'JM-NOW',
    skuCode: 'SKU-NOW',
    jobName: 'Bare',
    printWidthRecorded: false,
    printWidthMm: 1000,
    layers: [{ filmType: '', micron: null }]
  };
  const result = run(baseEntry({ jobMasterId: 'JM-NOW' }), {
    order: { id: 'ORD-1', jobName: 'Bare' },
    jobMasters: [noWidth]
  });
  assert.equal(result.spec.printWidthMm, null);
  assert.equal(result.spec.filmType, null);
  assert.equal(result.spec.micron, null);
  const summary = substrateMatchSummary({
    order: { id: 'ORD-1', jobName: 'Bare', jobMasterId: 'JM-NOW' },
    record: { inputRollsList: [{ filmType: 'PET', micron: 12, widthMm: 510, consumedWeightKg: 10 }] },
    jobMasters: [noWidth]
  });
  assert.match(summary.specLabel, /unknown/);
  assert.equal(summary.rows[0].status, 'fail');
  assert.equal(summary.rows[0].filmType, 'PET');
});

test('dispatch-ready kg ignores printing output and pouching pieces, and SFG scrap fills empty totals', () => {
  assert.equal(dispatchReadyKg({ qtyFirstPassL1: 400, totalProductionQtyKg: 400, printedOutputKg: 400 }), 0);
  assert.equal(dispatchReadyKg({ qtySlitting: 80, qtyPouchingPcs: 5000, printedOutputKg: 400 }), 80);
  assert.equal(dispatchReadyKg({ qtyPouching: 70, qtyPouchingPcs: 9000 }), 70);
  assert.equal(dispatchReadyKg({ qtyDispatch: 65, qtyPouching: 70 }), 65);
  assert.equal(netUsableForSave({
    deriveNetFromStages: true,
    printedOutputKg: 400,
    totalProductionQtyKg: 400,
    netUsableKg: 400
  }), 400);
  assert.equal(netUsableForSave({
    deriveNetFromStages: true,
    printedOutputKg: 400,
    qtyFirstPassL1: 400
  }), null);
  assert.equal(netUsableForSave({
    printedOutputKg: 400,
    netUsableKg: 80,
    qtyDispatch: null,
    qtyPouching: '',
    qtySlitting: undefined
  }), 80);
  assert.equal(netUsableForSave({ netUsableKg: 0, printedOutputKg: 400 }), 0);
  assert.equal(netUsableForSave({ qtySlitting: 80, netUsableKg: 10, printedOutputKg: 400 }), 80);
  assert.equal(netUsableForSave({ qtyDispatch: 65, qtyPouching: 70, netUsableKg: 10 }), 65);
  const printingOnly = applyGuardrailFields({
    deriveNetFromStages: true,
    printedOutputKg: 400,
    qtyFirstPassL1: 400,
    qtyDispatch: null,
    netUsableKg: 80
  }, { fields: {} });
  assert.equal(printingOnly.netUsableKg, 80);
  assert.equal(printingOnly.qtyDispatch, null);

  const rolled = rollSfgScrapIntoRecord({
    printingWastageKg: 0,
    laminateWastageKg: 1,
    sfgConsumptions: [{ scrapBreakdown: { printingWastageKg: 8.6, laminateWastageKg: 4 } }]
  });
  assert.equal(rolled.printingWastageKg, 8.6);
  assert.equal(rolled.laminateWastageKg, 1);
  assert.equal(rolled.totalScrapQtyKg, 9.6);
});

test('blank qty and metre fields stay null, and an entered number is sent as that number', () => {
  const blank = measureColumnsForSave({
    qtyDispatch: '',
    qtyPouching: null,
    qtySlitting: undefined,
    qtyInspection: null,
    qtyLaminationL1: '',
    qtySecondPassL2: null,
    qtyFirstPassL1: '',
    qtyPrinting: '',
    actualMetersPrinted: '',
    qtyPouchingPcs: null,
    zipperConsumedM: undefined
  });
  assert.equal(blank.qty_dispatch, null);
  assert.equal(blank.qty_pouching, null);
  assert.equal(blank.qty_slitting, null);
  assert.equal(blank.qty_inspection, null);
  assert.equal(blank.qty_lamination_l1, null);
  assert.equal(blank.qty_second_pass_l2, null);
  assert.equal(blank.qty_first_pass_l1, null);
  assert.equal(blank.qty_printing, null);
  assert.equal(blank.actual_meters_printed, null);
  assert.equal(blank.qty_pouching_pcs, null);
  assert.equal(blank.zipper_consumed_m, null);

  const entered = measureColumnsForSave({
    qtyDispatch: 0,
    qtyPouching: '12.5',
    actualMetersPrinted: '1000',
    qtyPrinting: 0,
    qtyFirstPassL1: 40,
    qtyInspection: 0,
    zipperConsumedM: '8'
  });
  assert.equal(entered.qty_dispatch, 0);
  assert.equal(entered.qty_pouching, 12.5);
  assert.equal(entered.actual_meters_printed, 1000);
  assert.equal(entered.qty_printing, 0);
  assert.equal(entered.qty_first_pass_l1, 40);
  assert.equal(entered.qty_inspection, 0);
  assert.equal(entered.zipper_consumed_m, 8);
  assert.equal(entered.qty_slitting, null);

  const fallback = measureColumnsForSave({ qtyFirstPassL1: 40 });
  assert.equal(fallback.qty_printing, 40);
  assert.equal(fallback.qty_first_pass_l1, 40);
  assert.equal(fallback.qty_dispatch, null);
});

test('limit overrides replace defaults without dropping the rest', () => {
  const limits = mergeGuardrailLimits({ micronBlock: 3, defaultRatedSpeedMpm: 180 });
  assert.equal(limits.micronBlock, 3);
  assert.equal(limits.defaultRatedSpeedMpm, 180);
  assert.equal(limits.metersKgWarnPct, 8);
});

const attaJob = {
  id: 'JM-ATTA',
  skuCode: 'SKU-ATTA',
  jobName: 'Masti Atta 5 Kg',
  printWidthMm: 680,
  printWidthRecorded: true,
  layers: [{ filmType: 'CCPET', micron: 12 }]
};

const ccpetStock = {
  id: 'INVT-0027',
  itemCode: 'INVT-0027',
  category: 'Film Substrates',
  filmType: 'CCPET',
  micron: 12,
  widthMm: 680,
  density: 1.4,
  itemName: 'CCPET-680-12 ||| {"category":"Film Substrates","filmType":"CCPET","density":1.4}'
};

test('CCPET press run uses the stock item density and the roll width, not the job width', () => {
  const facts = resolveFilmFacts({
    roll: { filmType: 'CCPET', micron: '12', widthMm: '680', barcodeId: 'RM-BC-20261029-19450G7V' },
    stockItem: { ...ccpetStock, density: 1.25, widthMm: 680 },
    jobSpec: { filmType: 'CCPET', micron: 12, printWidthMm: 770, density: 1.40 }
  });
  assert.equal(facts.density, 1.25);
  assert.equal(facts.widthMm, 680);
  assert.equal(facts.micron, 12);
  assert.deepEqual(facts.missing, []);

  const fromBarcode = resolveFilmFacts({
    roll: { barcodeId: 'RM-BC-20261029-19450G7V', filmType: 'CCPET-680-12 ||| {"filmType":"CCPET"}', micron: '12', widthMm: '680' },
    sourceRoll: { barcodeId: 'RM-BC-20261029-19450G7V', itemId: 'INVT-0027', filmType: 'CCPET', micron: 12, widthMm: 680 },
    stockItem: ccpetStock,
    jobSpec: { filmType: 'CCPET', micron: 12, printWidthMm: 770, density: 1.40 }
  });
  assert.equal(fromBarcode.density, 1.4);
  assert.equal(fromBarcode.widthMm, 680);

  const jobWidthOnly = resolveFilmFacts({
    roll: { filmType: 'CCPET', micron: 12 },
    jobSpec: { filmType: 'CCPET', micron: 12, printWidthMm: 770, density: 1.40 }
  });
  assert.equal(jobWidthOnly.widthMm, 770);

  const result = run(baseEntry({
    orderId: 'ORD-2026-210',
    jobMasterId: 'JM-ATTA',
    machineName: 'Expert 1000 Rotogravure',
    operatorName: 'nafees',
    shift: 'Day Shift (8 AM - 8 PM)',
    meters: 23750,
    targetMeters: 21313,
    durationMinutes: 120,
    printInputKg: 279.08,
    printedOutputKg: 280,
    printingScrapKg: 0.2,
    quantityKg: 280,
    goodKg: 280,
    scrapKg: 0.2,
    orderQtyKg: 500,
    inputRolls: [{
      barcodeId: 'RM-BC-20261029-19450G7V',
      filmType: 'CCPET',
      micron: '12',
      widthMm: '680',
      consumedKg: 279.08
    }]
  }), {
    order: { id: 'ORD-2026-210', jobName: 'Masti Atta 5 Kg', jobMasterId: 'JM-ATTA', orderQtyKg: 500 },
    jobMasters: [attaJob],
    inventoryRolls: [{ barcodeId: 'RM-BC-20261029-19450G7V', itemId: 'INVT-0027', filmType: 'CCPET', micron: 12, widthMm: 680 }],
    inventory: [ccpetStock]
  });
  assert.equal(rules(result, 'block').includes('meters-kg'), false);
  assert.equal(rules(result, 'warn').includes('meters-kg'), false);
  assert.equal(rules(result, 'warn').includes('meters-target'), false);
  const decision = decideGuardrailSave(result, { role: 'Printing Operator' });
  assert.equal(decision.ok, true);
});

test('an 11 percent meter overrun is not a hard block', () => {
  const result = run(baseEntry({
    meters: 23750,
    targetMeters: 21313,
    durationMinutes: 120,
    printInputKg: 263.34,
    printedOutputKg: 264,
    printingScrapKg: 0.2,
    quantityKg: 264,
    goodKg: 264,
    scrapKg: 0.2,
    orderQtyKg: 1000,
    inputRolls: [{ filmType: 'PET', micron: 12, widthMm: 660, consumedKg: 263.34 }]
  }));
  assert.equal(rules(result, 'block').includes('meters-kg'), false);
  assert.equal(rules(result, 'block').includes('meters-target'), false);
  assert.equal(rules(result, 'warn').includes('meters-target'), false);
  assert.equal(decideGuardrailSave(result, { role: 'Printing Operator' }).ok, true);
});

test('unknown density skips the meters check and does not stop the save', () => {
  const bare = {
    id: 'JM-BARE',
    skuCode: 'SKU-BARE',
    jobName: 'Bare',
    printWidthRecorded: false,
    layers: [{ filmType: '', micron: null }]
  };
  const result = run(baseEntry({
    jobMasterId: 'JM-BARE',
    inputRolls: [{ filmType: 'Mystery Film', micron: 12, widthMm: 660, consumedKg: 11.09 }]
  }), {
    order: { id: 'ORD-1', jobName: 'Bare' },
    jobMasters: [bare]
  });
  assert.equal(rules(result, 'block').includes('meters-kg'), false);
  const notice = result.warnings.find((item) => item.rule === 'meters-kg');
  assert.equal(notice.nonBlocking, true);
  assert.match(notice.message, /density/);
  assert.doesNotMatch(notice.message, /micron|width/);
  const onlyNotice = {
    blocks: [],
    filmTypeBlocks: [],
    warnings: [notice],
    spec: result.spec,
    resolution: result.resolution
  };
  assert.equal(decideGuardrailSave(onlyNotice, { role: 'Printing Operator' }).ok, true);

  const blank = run(baseEntry({
    jobMasterId: 'JM-BARE',
    inputRolls: [{ filmType: '', micron: '', widthMm: '', consumedKg: 11.09 }]
  }), {
    order: { id: 'ORD-1', jobName: 'Bare' },
    jobMasters: [bare]
  });
  const skipped = blank.warnings.find((item) => item.rule === 'meters-kg');
  assert.equal(skipped.nonBlocking, true);
  assert.match(skipped.message, /density, micron, width/);
});

test('film substrate settings override the built-in CCPET density', () => {
  const table = mergeDensityTable({ CCPET: 1.5, 'Metalised BOPP': 0.91 });
  assert.equal(table.CCPET, 1.5);
  assert.equal(table.METBOPP, 0.91);
  assert.equal(table.PET, 1.40);
  const kg = expectedFilmKg({ meters: 1000, widthMm: 1000, micron: 12, filmType: 'CCPET', densities: table });
  assert.equal(kg.density, 1.5);
  assert.equal(kg.kg, 18);
});

test('end-press guardrail blocks missing barcodes, unlisted barcodes and invalid quantities when inventoryRolls are present', () => {
  const stock = [
    { barcodeId: 'RM-PET-REAL', filmType: 'PET', micron: 12, widthMm: 660, availableWeightKg: 50, netWeightKg: 50 }
  ];

  // 1. Missing barcode
  const missingBarcode = run(baseEntry({
    inputRolls: [{ barcodeId: '', filmType: 'PET', micron: 12, widthMm: 660, consumedKg: 40 }]
  }), { inventoryRolls: stock });
  assert.equal(rules(missingBarcode, 'block').includes('barcode-required'), true);

  // 2. Unlisted barcode
  const unlistedBarcode = run(baseEntry({
    inputRolls: [{ barcodeId: 'RM-PET-FAKE', filmType: 'PET', micron: 12, widthMm: 660, consumedKg: 40 }]
  }), { inventoryRolls: stock });
  assert.equal(rules(unlistedBarcode, 'block').includes('barcode-not-found'), true);

  // 3. Consumed exceeds available stock
  const excessStock = run(baseEntry({
    inputRolls: [{ barcodeId: 'RM-PET-REAL', filmType: 'PET', micron: 12, widthMm: 660, consumedKg: 65 }]
  }), { inventoryRolls: stock });
  assert.equal(rules(excessStock, 'block').includes('consumed-exceeds-stock'), true);

  // 4. Consumed weight <= 0
  const zeroCons = run(baseEntry({
    inputRolls: [{ barcodeId: 'RM-PET-REAL', filmType: 'PET', micron: 12, widthMm: 660, consumedKg: 0 }]
  }), { inventoryRolls: stock });
  assert.equal(rules(zeroCons, 'block').includes('consumed-weight'), true);

  // 5. Valid roll passes
  const valid = run(baseEntry({
    inputRolls: [{ barcodeId: 'RM-PET-REAL', filmType: 'PET', micron: 12, widthMm: 660, consumedKg: 45 }]
  }), { inventoryRolls: stock });
  assert.equal(rules(valid, 'block').includes('barcode-required'), false);
  assert.equal(rules(valid, 'block').includes('barcode-not-found'), false);
  assert.equal(rules(valid, 'block').includes('consumed-exceeds-stock'), false);
  assert.equal(rules(valid, 'block').includes('consumed-weight'), false);
});

function roundAway(expected, percent) {
  return Math.round((expected * (1 + (percent + 0.2) / 100)) * 100) / 100;
}

test('finiteNumber in guardrails returns null for whitespace-only strings and keeps trimmed 0 as 0', () => {
  assert.equal(finiteNumber(''), null);
  assert.equal(finiteNumber('   '), null);
  assert.equal(finiteNumber('\t\n '), null);
  assert.equal(finiteNumber('  0  '), 0);
  assert.equal(finiteNumber(0), 0);
  assert.equal(finiteNumber(' 42.25 '), 42.25);

  const saved = measureColumnsForSave({ actualMetersPrinted: '   ', qtySlitting: '  0  ' });
  assert.equal(saved.actual_meters_printed, null);
  assert.equal(saved.qty_slitting, 0);
});
