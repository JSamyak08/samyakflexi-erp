import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getOrderStageInfo } from '../src/factoryStore.js';
import {
  recordBelongsToOrder,
  resolveOrderPipelineSteps,
  STANDARD_PIPELINE_STEPS,
} from '../src/utils/jobRouting.js';
import { buildOrderReportRows } from '../src/utils/orderCsvReport.js';
import { orderNeedsPrintingDeadlineReminder } from '../src/utils/orderDeadlineReminder.js';

function baseOrder(overrides = {}) {
  return {
    id: 'ORD-2026-265',
    jobCode: 'JOB-NEW-265',
    jobName: 'Masala Sev Standy',
    qty: '1000',
    status: 'Pending',
    ...overrides,
  };
}

test('Part 1: fresh ORD-2026-265 with same jobName as completed PR-ORD-2026-203 stays at Planning with zero dispatch noise', () => {
  const newOrder = baseOrder({
    id: 'ORD-2026-265',
    jobCode: 'JOB-265',
    jobName: 'Masala Sev Standy',
    deliveryDate: '2026-12-03',
  });

  const olderRecord = {
    id: 'PR-ORD-2026-203',
    order_id: 'ORD-2026-203',
    jobCode: 'JOB-265',
    jobName: 'Masala Sev Standy',
    qtyFirstPassL1: '2400',
    qtyLaminationL1: '2380',
    qtySlitting: '2340',
  };

  const olderSfg = [
    {
      id: 'SFG-ORD-2026-203-01',
      orderId: 'ORD-2026-203',
      jobCode: 'JOB-265',
      jobName: 'Masala Sev Standy',
      stage: 'Slitting & Rewinding',
      sfgType: 'Slit Rolls',
      rollType: 'FG',
      totalKg: 2340,
      availableKg: 0,
      dispatchedKg: 2340,
      status: 'Dispatched',
    },
  ];

  const info = getOrderStageInfo(newOrder, olderSfg, [olderRecord]);
  assert.equal(info.stage, 'Pre-Production');
  assert.equal(info.stageIndex, 0);
  assert.equal(info.stageLabel, '📋 Pre-Production');
  assert.equal(info.totalDispatchedKg, 0);
  assert.equal(info.fgAvailableKg, 0);
  assert.equal(info.sfgAvailableKg, 0);
  assert.deepEqual(info.activeLots, []);
  assert.deepEqual(
    info.pipeline.filter((s) => s.isCompleted),
    [],
    'no pipeline stage should be ticked completed'
  );
  assert.equal(info.pipeline[0].id, 'planning');
  assert.equal(info.pipeline[0].isCurrent, true);

  // CSV report and deadline reminder must agree with getOrderStageInfo
  const rows = buildOrderReportRows({
    orders: [newOrder],
    sfgGoods: olderSfg,
    productionRecords: [olderRecord],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['Current Stage'], 'Pre-Production');
  assert.equal(rows[0]['Stage Qty Produced (kg)'], '');
  assert.equal(rows[0]['Next Stage'], 'Printing');
  assert.equal(
    orderNeedsPrintingDeadlineReminder(newOrder, info, {
      today: '2026-12-02',
      productionRecords: [olderRecord],
    }),
    true
  );
});

test('Part 1: jobName variant such as "… (009)" never matches records from another order or legacy records', () => {
  const orderVariant = baseOrder({
    id: 'ORD-2026-265',
    jobCode: 'JOB-265',
    jobName: 'Masala Sev Standy (009)',
  });

  const olderOwnedRecord = {
    id: 'PR-ORD-2026-203',
    orderId: 'ORD-2026-203',
    jobName: 'Masala Sev Standy',
    qtySlitting: '2340',
  };

  const legacyBaseRecord = {
    id: 'PR-LEGACY-1',
    jobName: 'Masala Sev Standy',
    qtySlitting: '500',
  };

  const info = getOrderStageInfo(orderVariant, [], [olderOwnedRecord, legacyBaseRecord]);
  assert.equal(info.stage, 'Pre-Production');
  assert.equal(info.stageIndex, 0);
  assert.deepEqual(info.pipeline.filter((s) => s.isCompleted), []);

  // Even a barcode containing the order id must NOT attach if row belongs to another orderId
  assert.equal(
    recordBelongsToOrder(
      { id: 'LOT-ORD-2026-265-CLASH', order_id: 'ORD-2026-203', jobName: 'Masala Sev Standy (009)' },
      orderVariant
    ),
    false
  );
});

test('Part 1: own order_id advances stage cleanly and legacy row without order_id still matches exact cleaned name or batch', () => {
  const order = baseOrder({
    id: 'ORD-2026-265',
    jobCode: 'SKU-265',
    jobName: 'Masala Sev Standy',
  });

  // Own order_id with PR- prefix
  const ownInfo = getOrderStageInfo(order, [], [
    { id: 'PR-ORD-2026-265', order_id: 'PR-ORD-2026-265', jobName: 'Renamed Variant', qtyFirstPassL1: '310' },
  ]);
  assert.equal(ownInfo.stage, 'Printing (Pass 1)');
  assert.equal(ownInfo.stageIndex, 1);

  // Legacy record with NO order_id and '|||' metadata suffix on exact jobName
  const legacyNameInfo = getOrderStageInfo(order, [], [
    { id: 'REC-OLD-1', jobName: '  masala sev standy ||| {"notes":"legacy"} ', qtyLaminationL1: '250' },
  ]);
  assert.equal(legacyNameInfo.stage, 'Lamination (Pass 1)');
  assert.equal(legacyNameInfo.stageIndex, 2);

  // Legacy SFG lot with batch code containing order.id and NO order_id
  const legacyBatchInfo = getOrderStageInfo(order, [
    { id: 'LOT-1', sfgBatchCode: 'SFG-ORD-2026-265-R1', stage: 'Slitting & Rewinding', availableKg: 120 },
  ], []);
  assert.equal(legacyBatchInfo.stage, 'Slitting & Rewinding');
  assert.equal(legacyBatchInfo.stageIndex, 3);
});

test('Part 2: reel job routed Printing -> Lamination -> Slitting -> Dispatch hides Pouching / FG and ticks each step accurately', () => {
  const reelOrder = baseOrder({
    id: 'ORD-2026-300',
    jobName: 'Namkeen 2-Ply Reel',
    jobCode: 'SKU-300',
  });

  const jobMasters = [
    {
      id: 'JM-300',
      skuCode: 'SKU-300',
      jobName: 'Namkeen 2-Ply Reel',
      materialForm: 'Reels',
      processRouting: [
        { stepNumber: 1, operation: 'Rotogravure Printing' },
        { stepNumber: 2, operation: 'Solventless Lamination' },
        { stepNumber: 3, operation: 'Slitting & Rewinding' },
        { stepNumber: 4, operation: 'Final Inspection & Dispatch' },
      ],
    },
  ];

  const expectedIds = ['planning', 'printing', 'lamination', 'slitting', 'dispatch'];
  const ctx = { jobMasters };

  const atPlanning = getOrderStageInfo(reelOrder, [], [], ctx);
  assert.deepEqual(atPlanning.pipeline.map((s) => s.id), expectedIds);
  assert.equal(atPlanning.pipeline.find((s) => s.id === 'planning').isCurrent, true);
  assert.deepEqual(atPlanning.pipeline.filter((s) => s.isCompleted), []);

  const atPrinting = getOrderStageInfo(reelOrder, [], [
    { id: 'R1', orderId: 'ORD-2026-300', qtyFirstPassL1: '200' },
  ], ctx);
  assert.deepEqual(atPrinting.pipeline.map((s) => s.id), expectedIds);
  assert.deepEqual(atPrinting.pipeline.filter((s) => s.isCompleted).map((s) => s.id), ['planning']);
  assert.equal(atPrinting.pipeline.find((s) => s.id === 'printing').isCurrent, true);

  const atLamination = getOrderStageInfo(reelOrder, [], [
    { id: 'R2', orderId: 'ORD-2026-300', qtyLaminationL1: '195' },
  ], ctx);
  assert.deepEqual(atLamination.pipeline.filter((s) => s.isCompleted).map((s) => s.id), ['planning', 'printing']);
  assert.equal(atLamination.pipeline.find((s) => s.id === 'lamination').isCurrent, true);

  const atSlitting = getOrderStageInfo(reelOrder, [], [
    { id: 'R3', orderId: 'ORD-2026-300', qtySlitting: '190' },
  ], ctx);
  assert.deepEqual(atSlitting.pipeline.filter((s) => s.isCompleted).map((s) => s.id), ['planning', 'printing', 'lamination']);
  assert.equal(atSlitting.pipeline.find((s) => s.id === 'slitting').isCurrent, true);

  const atDispatched = getOrderStageInfo(
    baseOrder({ ...reelOrder, status: 'Completed' }),
    [],
    [{ id: 'R3', orderId: 'ORD-2026-300', qtySlitting: '190' }],
    ctx
  );
  assert.deepEqual(atDispatched.pipeline.map((s) => s.id), expectedIds);
  assert.equal(atDispatched.pipeline.every((s) => s.isCompleted), true);
  assert.equal(atDispatched.pipeline.some((s) => s.id === 'pouching_fg'), false);
});

test('Part 2: job omitting Printing or omitting Lamination hides those steps and never ticks them', () => {
  // Case A: explicit routing with no Lamination and no Pouching (Surface print & slit)
  const surfaceOrder = baseOrder({
    id: 'ORD-2026-301',
    jobName: 'Surface Printed BOPP',
    jobCode: 'SKU-301',
    nextProcess: 'Lamination Machine', // stale hint should not show awaiting-lamination if routing has no lamination
  });
  const surfaceMasters = [
    {
      skuCode: 'SKU-301',
      processRouting: [
        { operation: 'Rotogravure Printing' },
        { operation: 'Slitting & Rewinding' },
        { operation: 'Final Inspection & Dispatch' },
      ],
    },
  ];
  const printedLots = [
    { id: 'SFG-301', orderId: 'ORD-2026-301', stage: 'Printing (Pass 1)', availableKg: 150, rollType: 'SFG' },
  ];
  const atPrint = getOrderStageInfo(surfaceOrder, printedLots, [], { jobMasters: surfaceMasters });
  assert.deepEqual(atPrint.pipeline.map((s) => s.id), ['planning', 'printing', 'slitting', 'dispatch']);
  assert.equal(atPrint.stageLabel, '🖨️ Printing (Pass 1)');

  const atSlit = getOrderStageInfo(surfaceOrder, [], [
    { id: 'R1', orderId: 'ORD-2026-301', qtySlitting: '140' },
  ], { jobMasters: surfaceMasters });
  assert.deepEqual(atSlit.pipeline.map((s) => s.id), ['planning', 'printing', 'slitting', 'dispatch']);
  assert.deepEqual(atSlit.pipeline.filter((s) => s.isCompleted).map((s) => s.id), ['planning', 'printing']);
  assert.equal(atSlit.pipeline.find((s) => s.id === 'slitting').isCurrent, true);
  assert.equal(atSlit.pipeline.some((s) => s.id === 'lamination'), false);

  // Case B: explicit routing omitting Printing (Plain Lamination + Slitting job)
  const unprintedOrder = baseOrder({
    id: 'ORD-2026-302',
    jobName: 'Plain Foil Laminate',
    jobCode: 'SKU-302',
  });
  const unprintedMasters = [
    {
      skuCode: 'SKU-302',
      processRouting: [
        { operation: 'Solventless Lamination' },
        { operation: 'Slitting & Rewinding' },
        { operation: 'Final Inspection & Dispatch' },
      ],
    },
  ];
  const lamInfo = getOrderStageInfo(unprintedOrder, [], [
    { id: 'R2', orderId: 'ORD-2026-302', qtyLaminationL1: '300' },
  ], { jobMasters: unprintedMasters });
  assert.deepEqual(lamInfo.pipeline.map((s) => s.id), ['planning', 'lamination', 'slitting', 'dispatch']);
  assert.deepEqual(lamInfo.pipeline.filter((s) => s.isCompleted).map((s) => s.id), ['planning']);
  assert.equal(lamInfo.pipeline.some((s) => s.id === 'printing'), false);

  // Case C: no explicit processRouting, derived from 1-layer structure + form type
  const derivedSingleLayer = baseOrder({
    id: 'ORD-2026-303',
    jobName: 'Single Layer LD Film',
    structure: 'LDPE 50µ',
    orderType: 'Reels',
  });
  const derivedInfo = getOrderStageInfo(derivedSingleLayer, [], []);
  assert.deepEqual(derivedInfo.pipeline.map((s) => s.id), ['planning', 'printing', 'slitting', 'dispatch']);
});

test('Part 2: job with no usable routing falls back to all six standard steps', () => {
  const plainOrder = baseOrder({
    id: 'ORD-2026-304',
    jobName: 'Legacy Order Without Routing',
    structure: '—',
  });

  const info = getOrderStageInfo(plainOrder, [], []);
  assert.deepEqual(
    info.pipeline.map((s) => s.id),
    STANDARD_PIPELINE_STEPS.map((s) => s.id)
  );
  assert.equal(resolveOrderPipelineSteps(plainOrder).length, 6);
});

test('Part 2: stage with real posted work for the order_id is shown even if omitted by routing', () => {
  const reelOrder = baseOrder({
    id: 'ORD-2026-305',
    jobName: 'Ad-hoc Pouch Conversion',
    jobCode: 'SKU-305',
  });
  const masters = [
    {
      skuCode: 'SKU-305',
      processRouting: [
        { operation: 'Rotogravure Printing' },
        { operation: 'Slitting & Rewinding' },
        { operation: 'Final Inspection & Dispatch' },
      ],
    },
  ];

  const info = getOrderStageInfo(reelOrder, [], [
    { id: 'R5', orderId: 'ORD-2026-305', qtyPouching: '420' },
  ], { jobMasters: masters });

  assert.equal(info.stage, 'Pouching / Bag Making');
  assert.equal(info.stageLabel, '🛍️ Pouching / Bag Making');
  assert.deepEqual(info.pipeline.map((s) => s.id), ['planning', 'printing', 'slitting', 'pouching_fg', 'dispatch']);
  assert.equal(info.pipeline.find((s) => s.id === 'pouching_fg').isCurrent, true);
  assert.deepEqual(info.pipeline.filter((s) => s.isCompleted).map((s) => s.id), ['planning', 'printing', 'slitting']);
});

test('Part 1 keep dispatch-document matching as-is', () => {
  const order = baseOrder({
    id: 'ORD-2026-306',
    jobName: 'Dispatched Via Challan',
    qty: '100',
    orderQtyKg: 100,
  });
  const challans = [
    {
      id: 'DC-306',
      items: [{ orderId: 'ORD-2026-306', qtyKg: 98 }],
    },
  ];

  const info = getOrderStageInfo(order, [], [], { challans, settings: { enabled: true, tolerancePct: 10 } });
  assert.equal(info.stage, 'Completed');
  assert.equal(info.stageIndex, 5);
  assert.equal(info.totalDispatchedKg, 98);
});

test('Ready for Dispatch highlights last actual stage when pouching is omitted (roll orders)', () => {
  // 1) Printing + Lamination + Slitting -> Dispatch (pouching omitted, Slitted Rolls FG ready for dispatch)
  const reelOrder = baseOrder({
    id: 'ORD-2026-209',
    jobName: '3-Ply Roll Form Ready',
    jobCode: 'SKU-209',
    orderType: 'Roll',
    layers: [
      { id: 1, filmType: 'PET', micron: 12 },
      { id: 2, filmType: 'METPET', micron: 12 },
      { id: 3, filmType: 'LDPE', micron: 40 },
    ],
  });
  const reelSfg = [
    { id: 'FG-SLIT-209', orderId: 'ORD-2026-209', sfgType: 'Slitted Rolls (FG)', stage: 'Slitting', availableKg: 120, totalNetKg: 120 },
  ];
  const reelInfo = getOrderStageInfo(reelOrder, reelSfg, []);
  assert.equal(reelInfo.stage, 'Ready for Dispatch');
  assert.equal(reelInfo.stageIndex, 3);
  assert.deepEqual(reelInfo.pipeline.map((s) => s.id), ['planning', 'printing', 'lamination', 'slitting', 'dispatch']);
  assert.equal(reelInfo.pipeline.find((s) => s.id === 'slitting').isCurrent, true);
  assert.equal(reelInfo.pipeline.find((s) => s.id === 'lamination').isCompleted, true);
  assert.equal(reelInfo.pipeline.find((s) => s.id === 'dispatch').isUpcoming, true);

  // 2) Single-layer Roll Form (Planning -> Printing -> Dispatch only) Ready for Dispatch
  const monoRollOrder = baseOrder({
    id: 'ORD-2026-262',
    jobName: 'Mono Roll Ready',
    jobCode: 'SKU-262',
    orderType: 'Roll',
    layers: [{ id: 1, filmType: 'BOPP', micron: 25 }],
    processRouting: [
      { operation: 'Rotogravure Printing' },
      { operation: 'Final Inspection & Dispatch' },
    ],
  });
  const monoFg = [
    { id: 'FG-PRT-262', orderId: 'ORD-2026-262', sfgType: 'Finished Goods (FG)', rollType: 'FG', availableKg: 80, totalNetKg: 80 },
  ];
  const monoInfo = getOrderStageInfo(monoRollOrder, monoFg, []);
  assert.equal(monoInfo.stage, 'Ready for Dispatch');
  assert.equal(monoInfo.stageIndex, 1);
  assert.deepEqual(monoInfo.pipeline.map((s) => s.id), ['planning', 'printing', 'dispatch']);
  assert.equal(monoInfo.pipeline.find((s) => s.id === 'printing').isCurrent, true);

  // 3) Pouch order with Pouching step included still keeps stageIndex = 4 (Pouching / FG current)
  const pouchOrder = baseOrder({
    id: 'ORD-2026-263',
    jobName: '3-Ply Pouch Ready',
    orderType: 'Pouch',
    layers: [
      { id: 1, filmType: 'PET', micron: 12 },
      { id: 2, filmType: 'METPET', micron: 12 },
      { id: 3, filmType: 'LDPE', micron: 40 },
    ],
  });
  const pouchFg = [
    { id: 'FG-PCH-263', orderId: 'ORD-2026-263', sfgType: 'Pouching (FG)', stage: 'Pouching', availableKg: 100, totalNetKg: 100 },
  ];
  const pouchInfo = getOrderStageInfo(pouchOrder, pouchFg, []);
  assert.equal(pouchInfo.stage, 'Ready for Dispatch');
  assert.equal(pouchInfo.stageIndex, 4);
  assert.equal(pouchInfo.pipeline.find((s) => s.id === 'pouching_fg').isCurrent, true);
});
