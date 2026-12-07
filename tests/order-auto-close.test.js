import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateOrderAutoClose,
  buildManualClose,
  buildManualReopen,
  manualCloseGuard,
  planAutoCloseUpdates,
  isAdminRole,
  ORDER_CLOSE_DISPATCH_PCT,
  ORDER_CLOSE_DISPATCH_SETTING,
  NON_PENDING_STOCK_STATUSES,
  normalizeAutoCloseSettings,
  promptAdminCloseOrder,
  promptAdminReopenOrder,
  reopenWarningMessage,
  canShowAdminClose,
  remainingStockForOrder
} from '../src/utils/orderAutoClose.js';

function order(qty = 1000) {
  return { id: 'ORD-1', jobName: 'Tea Pouch', orderQtyKg: qty, status: 'In Production' };
}

function challan(kg, extra = {}) {
  return { id: 'DC-1', orderId: 'ORD-1', status: 'Issued', items: [{ quantity: String(kg), unit: 'Kg' }], ...extra };
}

test('auto-close requires strictly above 95% dispatched and no pending stock', () => {
  assert.equal(ORDER_CLOSE_DISPATCH_PCT, 95);
  assert.equal(ORDER_CLOSE_DISPATCH_SETTING, 'order_close_dispatch_pct');
  const settings = { enabled: true, dispatchPct: 95 };

  // Old 90% and exact 95.0% stay open
  const at900 = evaluateOrderAutoClose({ order: order(), challans: [challan(900)], settings });
  assert.equal(at900.order.status, 'Balance Dispatch Pending');
  assert.notEqual(at900.order.closeMode, 'auto');

  const at950 = evaluateOrderAutoClose({ order: order(), challans: [challan(950)], settings });
  assert.equal(at950.order.status, 'Balance Dispatch Pending');
  assert.notEqual(at950.order.closeMode, 'auto');

  // Strictly > 95% (95.01%) with no pending stock closes
  const at9501 = evaluateOrderAutoClose({ order: order(), challans: [challan(950.1)], settings });
  assert.equal(at9501.action, 'close');
  assert.equal(at9501.order.status, 'Completed');
  assert.equal(at9501.order.closeMode, 'auto');
  assert.equal(at9501.order.closedBy, 'auto-close');
  assert.equal(at9501.order.closeDispatchedKg, 950.1);

  const overDispatch = evaluateOrderAutoClose({
    order: { id: 'ORD-2026-230', jobName: 'Kasa Creamy Donuts', orderQtyKg: 1000, status: 'In Production', overDispatchWarning: 'stays open' },
    challans: [{ id: 'DC-K', orderId: 'ORD-2026-230', jobName: 'Kasa Creamy Donuts', status: 'Issued', items: [{ quantity: '1137.1', unit: 'Kg' }] }],
    settings
  });
  assert.equal(overDispatch.order.status, 'Completed');
  assert.equal(overDispatch.order.overDispatchWarning, null);

  // Settings clamp 50..100 and ignore legacy order_close_tolerance_pct
  assert.equal(normalizeAutoCloseSettings({ order_close_tolerance_pct: 10 }).dispatchPct, 95);
  assert.equal(normalizeAutoCloseSettings({ order_close_dispatch_pct: 40 }).dispatchPct, 50);
  assert.equal(normalizeAutoCloseSettings({ order_close_dispatch_pct: 120 }).dispatchPct, 100);
});

test('pending SFG or FG blocks close while SFG-LOT- and non-pending statuses are ignored, and new stock does not reopen auto-closed', () => {
  const settings = { enabled: true, dispatchPct: 95 };
  const sfgLeft = evaluateOrderAutoClose({
    order: order(),
    challans: [challan(1000)],
    sfgGoods: [{ orderId: 'ORD-1', availableKg: 12, status: 'In Stock (WIP)', sfgType: 'Printed Rolls', sfgBatchCode: 'SFG-1' }],
    settings
  });
  assert.equal(sfgLeft.order.status, 'Balance Dispatch Pending');
  assert.notEqual(sfgLeft.order.closeMode, 'auto');

  const fgLeft = evaluateOrderAutoClose({
    order: order(),
    challans: [challan(1000)],
    sfgGoods: [{ orderId: 'ORD-1', availableKg: 8, status: 'Ready for Dispatch', sfgType: 'Finished Goods', sfgBatchCode: 'FG-1' }],
    settings
  });
  assert.equal(fgLeft.order.status, 'Balance Dispatch Pending');

  // planAutoCloseUpdates also forwards sfgGoods
  const planned = planAutoCloseUpdates([order()], {
    challans: [challan(1000)],
    sfgGoods: [{ orderId: 'ORD-1', availableKg: 8, status: 'Ready for Dispatch', sfgBatchCode: 'FG-1' }],
    settings
  });
  assert.equal(planned[0].order.status, 'Balance Dispatch Pending');

  // Reusable SFG-LOT-% and dust (<= 0.05) and terminal statuses do NOT block
  for (const status of NON_PENDING_STOCK_STATUSES) {
    const allowed = evaluateOrderAutoClose({
      order: order(),
      challans: [challan(960)],
      sfgGoods: [
        { orderId: 'ORD-1', availableKg: 40, sfgBatchCode: 'SFG-LOT-ORD-1', status: 'In Stock (WIP)' },
        { orderId: 'ORD-1', availableKg: 0.05, sfgBatchCode: 'FG-DUST', status: 'Ready for Dispatch' },
        { orderId: 'ORD-1', availableKg: 25, sfgBatchCode: 'FG-DONE', status }
      ],
      settings
    });
    assert.equal(allowed.action, 'close', `status ${status} should not block auto-close`);
    assert.equal(allowed.order.status, 'Completed');
  }

  // Null order_id or mismatched orderId is ignored (strict orderId match)
  const nullOrderStock = evaluateOrderAutoClose({
    order: order(),
    challans: [challan(960)],
    sfgGoods: [{ orderId: null, availableKg: 25, sfgBatchCode: 'FG-BC-ORD-1-99', status: 'Ready for Dispatch' }],
    settings
  });
  assert.equal(nullOrderStock.order.status, 'Completed');

  // Already auto-closed order does NOT reopen if new pending stock appears later
  const filledAfter = evaluateOrderAutoClose({
    order: { ...order(), status: 'Completed', closeMode: 'auto', closedBy: 'auto-close', closeDispatchedKg: 960 },
    challans: [challan(960)],
    sfgGoods: [{ orderId: 'ORD-1', availableKg: 40, status: 'In Stock (WIP)', sfgBatchCode: 'SFG-AFTER' }],
    settings
  });
  assert.equal(filledAfter.order.status, 'Completed');
  assert.equal(filledAfter.changed, false);
});

test('an open packing list is not dispatched weight until it is finalised', () => {
  const settings = { enabled: true, tolerancePct: 10 };
  const openList = {
    id: 'PL-OPEN',
    dispatchId: 'PL-OPEN',
    orderId: 'ORD-1',
    packingStatus: 'Open',
    totalNetWeightKg: 1000,
    items: [{ netWeightKg: 1000, unit: 'Kg', quantity: 1000 }]
  };
  const open = evaluateOrderAutoClose({ order: order(), shipments: [openList], settings });
  assert.equal(open.changed, false);
  assert.notEqual(open.order.status, 'Completed');

  const finalised = evaluateOrderAutoClose({
    order: order(),
    shipments: [{ ...openList, packingStatus: 'Finalised' }],
    settings
  });
  assert.equal(finalised.action, 'close');
  assert.equal(finalised.order.status, 'Completed');
});

test('a challan is required and job names are not fuzzy matched', () => {
  const settings = { enabled: true };
  const noDoc = evaluateOrderAutoClose({
    order: order(),
    sfgGoods: [],
    settings
  });
  assert.equal(noDoc.changed, false);

  const fuzzy = evaluateOrderAutoClose({
    order: { ...order(), jobName: 'Mee Max Noodles 85gm' },
    challans: [{ id: 'DC-2', jobName: 'Meemax Instant Noodles', items: [{ quantity: '1000', unit: 'Kg' }] }],
    settings
  });
  assert.equal(fuzzy.changed, false);
});

test('a packing list of two orders counts each order only its own rolls', () => {
  const settings = { enabled: true, tolerancePct: 10 };
  const shipment = {
    id: 'PL-1',
    orderId: 'ORD-QA-DC-SHORT',
    jobName: 'QA DC Short Roll',
    packingStatus: 'Finalised',
    totalNetWeightKg: 190,
    items: [
      { orderId: 'ORD-QA-DC-FULL', jobName: 'QA DC Full Roll', netWeightKg: 100, unit: 'Kg' },
      { orderId: 'ORD-QA-DC-SHORT', jobName: 'QA DC Short Roll', netWeightKg: 90, unit: 'Kg' }
    ]
  };
  const short = evaluateOrderAutoClose({
    order: { id: 'ORD-QA-DC-SHORT', jobName: 'QA DC Short Roll', orderQtyKg: 200, status: 'In Production' },
    shipments: [shipment],
    settings
  });
  assert.equal(short.order.status, 'Balance Dispatch Pending');
  const full = evaluateOrderAutoClose({
    order: { id: 'ORD-QA-DC-FULL', jobName: 'QA DC Full Roll', orderQtyKg: 100, status: 'In Production' },
    shipments: [shipment],
    settings
  });
  assert.equal(full.action, 'close');
  assert.equal(full.order.status, 'Completed');
});

test('a short challan that is cancelled clears Balance Dispatch Pending', () => {
  const settings = { enabled: true };
  const cleared = evaluateOrderAutoClose({
    order: { ...order(), status: 'Balance Dispatch Pending' },
    challans: [{ ...challan(400), status: 'Cancelled' }],
    settings
  });
  assert.equal(cleared.order.status, 'In Production');
  assert.equal(cleared.order.closeMode || null, null);
});

test('cancelled challan reopens only an auto-closed order when closeDispatchedKg is recorded', () => {
  const settings = { enabled: true };
  const reopened = evaluateOrderAutoClose({
    order: { ...order(), status: 'Completed', closeMode: 'auto', closedBy: 'auto-close', closeDispatchedKg: 1000 },
    challans: [{ ...challan(1000), status: 'Cancelled' }],
    settings
  });
  assert.equal(reopened.action, 'reopen');
  assert.equal(reopened.order.closeMode, null);
  assert.equal(reopened.order.closeDispatchedKg, null);
  assert.notEqual(reopened.order.status, 'Completed');
});

test('non-admin cannot manually close and a manual close is not overridden', () => {
  assert.equal(isAdminRole('Plant Manager'), false);
  assert.equal(isAdminRole('Admin'), true);
  const blocked = buildManualClose(order(), { user: { role: 'Plant Manager', name: 'Op' }, reason: 'ship it' });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /Only Admin/);

  const closed = buildManualClose(order(), { user: { role: 'Admin', name: 'Samyak' }, reason: 'Customer took the balance' });
  assert.equal(closed.ok, true);
  assert.equal(closed.order.closeMode, 'manual');
  assert.equal(closed.order.closedBy, 'Samyak');
  assert.equal(closed.order.closeReason, 'Customer took the balance');

  const recompute = evaluateOrderAutoClose({
    order: closed.order,
    challans: [challan(500)],
    sfgGoods: [{ orderId: 'ORD-1', availableKg: 400, sfgType: 'Printed Rolls', sfgBatchCode: 'SFG-9' }],
    settings: { enabled: true }
  });
  assert.equal(recompute.changed, false);
  assert.equal(recompute.reason, 'manual-close');
  assert.equal(recompute.order.status, 'Completed');
  assert.equal(recompute.order.closeMode, 'manual');

  const planned = planAutoCloseUpdates([closed.order], {
    challans: [],
    sfgGoods: [{ orderId: 'ORD-1', availableKg: 50, sfgType: 'Finished Goods', sfgBatchCode: 'FG-9' }],
    settings: { enabled: true }
  });
  assert.equal(planned.length, 0);

  assert.match(manualCloseGuard(order(), closed.order, { role: 'Supervisor' }), /Only Admin/);
  const reopenBlocked = buildManualReopen(closed.order, { user: { role: 'Plant Manager' }, reason: 'mistake' });
  assert.equal(reopenBlocked.ok, false);
});

test('producing above 110 percent of the order quantity is not capped', () => {
  const decision = evaluateOrderAutoClose({
    order: order(100),
    challans: [],
    sfgGoods: [{ orderId: 'ORD-1', availableKg: 500, sfgType: 'Printed Rolls', sfgBatchCode: 'SFG-BIG' }],
    settings: { enabled: true }
  });
  assert.equal(decision.changed, false);
  assert.equal(decision.order.status, 'In Production');
  assert.equal(decision.order.overDispatchWarning || null, null);
});

test('admin reopen shows exact superseded-summary warning and close helper enforces Admin + reason', () => {
  assert.equal(
    reopenWarningMessage('ORD-2026-237'),
    'Reopening Job ORD-2026-237 will mark its current job summary as superseded. A revised summary will be emailed to the Admins when the job is closed again. Continue?'
  );

  let closedPayload = null;
  let alertMsg = '';
  assert.equal(
    promptAdminCloseOrder(order(), {
      currentUser: { role: 'Production Manager' },
      onManualCloseOrder: () => { closedPayload = 'should-not-run'; },
      alertFn: (m) => { alertMsg = m; }
    }),
    false
  );
  assert.match(alertMsg, /Only Admin/);
  assert.equal(closedPayload, null);

  assert.equal(
    promptAdminCloseOrder(order(), {
      currentUser: { role: 'Store Manager', assigned_roles: ['Admin'] },
      onManualCloseOrder: (ord, reason) => { closedPayload = { id: ord.id, reason }; },
      promptFn: () => 'Customer agreed short dispatch',
      confirmFn: () => true
    }),
    true
  );
  assert.deepEqual(closedPayload, { id: 'ORD-1', reason: 'Customer agreed short dispatch' });

  let confirmPrompt = '';
  let reopenedPayload = null;
  assert.equal(
    promptAdminReopenOrder({ id: 'ORD-2026-237', status: 'Completed' }, {
      currentUser: { role: 'Admin' },
      promptFn: () => 'Need correction',
      confirmFn: (msg) => { confirmPrompt = msg; return true; },
      onManualReopenOrder: (ord, reason) => { reopenedPayload = { id: ord.id, reason }; }
    }),
    true
  );
  assert.equal(confirmPrompt, reopenWarningMessage('ORD-2026-237'));
  assert.deepEqual(reopenedPayload, { id: 'ORD-2026-237', reason: 'Need correction' });
});

test('C1 float drift: 523.46 vs 260.23 + 263.23 stays none and closeReason uses 2 decimals', () => {
  const settings = { enabled: true, dispatchPct: 95 };
  // 260.23 + 263.23 = 523.4599999999999 in IEEE 754 floating point
  const driftDecision = evaluateOrderAutoClose({
    order: { id: 'ORD-2026-236', jobName: 'Drift Job', orderQtyKg: 600, status: 'Completed', closeMode: 'auto', closedBy: 'auto-close', closeDispatchedKg: 523.46 },
    challans: [{ id: 'DC-236', orderId: 'ORD-2026-236', status: 'Issued', items: [{ quantity: 260.23, unit: 'Kg' }, { quantity: 263.23, unit: 'Kg' }] }],
    settings
  });
  assert.equal(driftDecision.action, 'none');
  assert.equal(driftDecision.changed, false);
  assert.equal(driftDecision.order.status, 'Completed');
  assert.equal(driftDecision.reason, 'auto-closed-dispatch-not-dropped');

  // A real drop (> 0.01 below recorded 523.46) reopens
  const realDrop = evaluateOrderAutoClose({
    order: { id: 'ORD-2026-236', jobName: 'Drift Job', orderQtyKg: 600, status: 'Completed', closeMode: 'auto', closedBy: 'auto-close', closeDispatchedKg: 523.46 },
    challans: [{ id: 'DC-236', orderId: 'ORD-2026-236', status: 'Issued', items: [{ quantity: 523.44, unit: 'Kg' }] }],
    settings
  });
  assert.equal(realDrop.action, 'reopen');

  // closeReason uses .toFixed(2) matching server text, and sameClose treats <= 0.01 drift as unchanged
  const freshClose = evaluateOrderAutoClose({
    order: order(1000),
    challans: [challan(950.1)],
    settings
  });
  assert.equal(freshClose.order.closeDispatchedKg, 950.1);
  assert.equal(
    freshClose.order.closeReason,
    'Dispatched 950.10 kg is above 95% of order quantity 1000.00 kg with no pending SFG/FG stock.'
  );
  const idempotent = evaluateOrderAutoClose({
    order: { ...freshClose.order, closeDispatchedKg: 950.11 },
    challans: [challan(950.1)],
    settings
  });
  assert.equal(idempotent.action, 'none');
  assert.equal(idempotent.reason, 'already-auto-closed');
});

test('C2 null/undefined closeDispatchedKg never reopens an existing auto-closed order', () => {
  const settings = { enabled: true, dispatchPct: 95 };
  for (const closeDispatchedKg of [null, undefined, '']) {
    const res = evaluateOrderAutoClose({
      order: { id: 'ORD-2026-203', jobName: 'Legacy Close', orderQtyKg: 1000, status: 'Completed', closeMode: 'auto', closedBy: 'auto-close', closeDispatchedKg },
      challans: [],
      shipments: [],
      settings
    });
    assert.equal(res.action, 'none');
    assert.equal(res.changed, false);
    assert.equal(res.order.status, 'Completed');
    assert.equal(res.reason, 'auto-closed-no-recorded-kg');
  }
});

test('C7/C8/C9/C11 settings clamp, stock case/trim, reopen closeDispatchedKg null, and canShowAdminClose visibility', () => {
  assert.equal(normalizeAutoCloseSettings({ order_close_dispatch_pct: '0' }).dispatchPct, 95);
  assert.equal(normalizeAutoCloseSettings({ order_close_dispatch_pct: '120' }).dispatchPct, 100);
  assert.equal(normalizeAutoCloseSettings({ order_close_dispatch_pct: '40' }).dispatchPct, 50);
  assert.equal(normalizeAutoCloseSettings({ order_close_dispatch_pct: 'abc' }).dispatchPct, 95);
  assert.equal(normalizeAutoCloseSettings({ order_close_dispatch_pct: '1e2' }).dispatchPct, 100);
  assert.equal(normalizeAutoCloseSettings({ order_close_dispatch_pct: true }).dispatchPct, 95);

  const stock = remainingStockForOrder({ id: ' ORD-1 ' }, [
    { orderId: '  ORD-1 ', sfgBatchCode: 'FG-1', status: '  DISPATCHED  ', availableKg: 50 },
    { orderId: 'PR-ORD-1', sfgBatchCode: 'FG-2', status: 'Fully Consumed', availableKg: 50 },
    { orderId: 'ord-1', sfgBatchCode: 'FG-3', status: 'Ready for Dispatch', totalNetKg: 10, consumedKg: 4 }
  ]);
  assert.equal(stock.fgKg, 6);

  const reopenRes = buildManualReopen(
    { id: 'ORD-1', status: 'Completed', closeMode: 'manual', closeDispatchedKg: 980 },
    { user: { role: 'Admin', name: 'Samyak' }, reason: 'Check balance' }
  );
  assert.equal(reopenRes.ok, true);
  assert.equal(reopenRes.order.closeDispatchedKg, null);

  assert.equal(canShowAdminClose({ id: 'O1', status: 'In Production' }, { role: 'Admin' }), true);
  assert.equal(canShowAdminClose({ id: 'O1', status: 'In Production' }, { role: 'Store Manager', assigned_roles: ['Admin'] }), true);
  assert.equal(canShowAdminClose({ id: 'O1', status: 'Cancelled' }, { role: 'Admin' }), false);
  assert.equal(canShowAdminClose({ id: 'O1', status: 'Completed' }, { role: 'Admin' }), false);
  assert.equal(canShowAdminClose({ id: 'O1', status: 'In Production', orderType: 'Rotogravure Cylinder' }, { role: 'Admin' }), false);
  assert.equal(canShowAdminClose({ id: 'O1', status: 'In Production', isCylinderOrder: true }, { role: 'Admin' }), false);
  assert.equal(canShowAdminClose({ id: 'O1', status: 'In Production' }, { role: 'Plant Manager' }), false);
});

test('C19 237/276 strict matching under 95% rule ignores completed order shipments of the same jobName', () => {
  const o237 = { id: 'ORD-2026-237', jobName: 'Chocovalley Double Dairy Inner', orderQtyKg: 2500, status: 'Completed', closeMode: 'auto', closeDispatchedKg: 2785.55 };
  const o276 = { id: 'ORD-2026-276', jobName: 'Chocovalley Double Dairy Inner', orderQtyKg: 1000, status: 'In Production' };
  const ship237 = {
    id: 'PL-237',
    dispatchId: 'PL-237',
    orderId: 'ORD-2026-237',
    jobName: 'Chocovalley Double Dairy Inner',
    packingStatus: 'Finalised',
    totalNetWeightKg: 2785.55,
    items: [{ barcodeId: 'FG-237', jobName: 'Chocovalley Double Dairy Inner', netWeightKg: 2785.55, unit: 'Kg' }]
  };
  const decision = evaluateOrderAutoClose({
    order: o276,
    orders: [o237, o276],
    shipments: [ship237],
    settings: { enabled: true, dispatchPct: 95 }
  });
  assert.equal(decision.action, 'none');
  assert.equal(decision.changed, false);
  assert.equal(decision.order.status, 'In Production');
});
