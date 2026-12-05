import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import {
  dispatchedKgForOrder,
  documentDispatchKg,
  evaluateOrderAutoClose,
  planAutoCloseUpdates,
  remainingStockForOrder,
} from '../src/utils/orderAutoClose.js';
import { itemsForShipment } from '../src/utils/deliveryChallanGuard.js';
import {
  activeSaleChallansForOrder,
  dispatchMeetsLowerBound,
  ordersCoveredByChallan,
  ordersOnShipment,
  packingListDcAction,
  saleChallanConflicts,
} from '../src/utils/deliveryChallanGuard.js';
import { dispatchQuantityKg, planJobWastage } from '../src/utils/jobWastage.js';
import { getOrderStageInfo } from '../src/factoryStore.js';
import { findOrderByRecordStrict, recordBelongsToOrder, resolveDispatchOrderChoice } from '../src/utils/jobRouting.js';
import { buildOrderReportRows } from '../src/utils/orderCsvReport.js';
import { matchPackingOrder } from '../src/utils/packingListPrint.js';
import { planDispatchRollDeductions, planDispatchSfgDeductions } from '../src/services/guardedWrite.js';
import { buildYieldReconciliation } from '../src/utils/yieldReconciliation.js';
import { resolveBarcodeMaterials } from '../src/utils/barcodeMaterialTrace.js';
import { translatePurchaseOrderSchemaError } from '../src/utils/materialIndents.js';
import {
  REQUIRED_RPCS,
  REQUIRED_TABLES,
  checkOpenApiSpec,
  checkProdSchema,
  parseExtraRpcs,
} from '../scripts/check-prod-schema.mjs';

const dcOnceSql = fs.readFileSync(
  new URL('../supabase/migrations/20261114020000_delivery_challan_once.sql', import.meta.url),
  'utf8'
);
const strictSql = fs.readFileSync(
  new URL('../supabase/migrations/20261205120000_strict_order_matching.sql', import.meta.url),
  'utf8'
);

async function createStrictDb() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE authenticated NOINHERIT;
    CREATE ROLE anon NOINHERIT;
    CREATE TABLE public.orders (
      id text PRIMARY KEY,
      job_name text,
      client_name text,
      order_type text,
      order_qty_kg numeric,
      status text,
      close_mode text,
      closed_by text,
      closed_at timestamptz,
      close_reason text,
      over_dispatch_warning text,
      job_details jsonb
    );
    CREATE TABLE public.delivery_challans (
      id text PRIMARY KEY,
      challan_no text,
      client_name text,
      payload jsonb,
      challan_nature text,
      party_type text
    );
    CREATE TABLE public.dispatch_shipments (
      id text PRIMARY KEY,
      dispatch_id text,
      order_id text,
      job_name text,
      packing_status text,
      total_net_weight_kg numeric,
      items jsonb,
      payload jsonb
    );
    CREATE TABLE public.sfg_goods (
      id text PRIMARY KEY,
      order_id text,
      job_name text,
      sfg_batch_code text,
      sfg_type text,
      available_kg numeric,
      total_net_kg numeric,
      consumed_kg numeric
    );
    CREATE TABLE public.system_settings (
      setting_key text PRIMARY KEY,
      setting_value text
    );
  `);
  await db.exec(dcOnceSql);
  await db.exec(strictSql);
  return db;
}

const JOB_NAME = 'Chocovalley Double Dairy Inner';
const ord237 = {
  id: 'ORD-2026-237',
  jobCode: 'SKU-CHOCO',
  jobName: JOB_NAME,
  orderQtyKg: 2500,
  status: 'Completed',
  closeMode: 'auto',
  closedBy: 'auto-close',
};
const ord276 = {
  id: 'ORD-2026-276',
  jobCode: 'SKU-CHOCO',
  jobName: JOB_NAME,
  orderQtyKg: 1000,
  status: 'In Production',
};

test('1(a) 237/276 scenario: new order sharing jobName ignores completed order shipments and auto-close stays none', () => {
  const ship237 = {
    id: 'DISP-PL-237',
    dispatchId: 'PL-237',
    orderId: 'ORD-2026-237',
    jobName: JOB_NAME,
    packingStatus: 'Finalised',
    totalNetWeightKg: 2785.55,
    items: [
      { barcodeId: 'FG-237-1', jobName: JOB_NAME, netWeightKg: 2785.55, unit: 'Kg' },
    ],
  };
  const dc237 = {
    id: 'DC-237',
    challanNo: 'SIL/DC/26-27/237',
    challanNature: 'Sale of Goods',
    orderId: 'ORD-2026-237',
    jobName: JOB_NAME,
    linkedPackingListIds: ['PL-237'],
    items: [
      { orderId: 'ORD-2026-237', jobName: JOB_NAME, quantity: 2785.55, unit: 'Kg', packingListId: 'PL-237' },
    ],
  };
  const orders = [ord237, ord276];
  const ctx = { orders, challans: [dc237], shipments: [ship237], settings: { enabled: true, tolerancePct: 10 } };

  const disp276 = dispatchedKgForOrder(ord276, [dc237], [ship237], { orders });
  assert.equal(disp276.kg, 0);
  assert.equal(disp276.hasDocument, false);

  const eval276 = evaluateOrderAutoClose({ order: ord276, ...ctx });
  assert.equal(eval276.action, 'none');
  assert.equal(eval276.changed, false);
  assert.equal(eval276.order.status, 'In Production');

  const planned = planAutoCloseUpdates(orders, ctx);
  assert.equal(planned.some((d) => d.order.id === 'ORD-2026-276'), false);

  const stage276 = getOrderStageInfo(ord276, [], [], ctx);
  assert.equal(stage276.totalDispatchedKg, 0);
  assert.equal(stage276.stage, 'Pre-Production');

  assert.equal(dispatchQuantityKg(ord276, [dc237], [ship237], { orders }), 0);
  const wastagePlan = planJobWastage({
    record: { orderId: 'ORD-2026-276', jobName: JOB_NAME, printingWastageKg: 50 },
    order: ord276,
    orders,
    challans: [dc237],
    shipments: [ship237],
  });
  assert.equal(wastagePlan.registry.upsert, null);
});

test('1(b)-(d) multi-order item ids, blank-id unique name vs blank-id ambiguous name, and remainingStockForOrder', () => {
  const uniqueOrder = { id: 'ORD-UNIQ', jobCode: 'SKU-U', jobName: 'Unique Coffee Pouch', orderQtyKg: 500, status: 'In Production' };
  const orders = [ord237, ord276, uniqueOrder];

  const multiList = {
    id: 'PL-MULTI',
    dispatchId: 'PL-MULTI',
    orderId: 'ORD-2026-237',
    jobName: JOB_NAME,
    packingStatus: 'Finalised',
    items: [
      { orderId: 'ORD-2026-237', jobName: JOB_NAME, netWeightKg: 400, unit: 'Kg' },
      { orderId: '  pr-ORD-2026-276 ', jobName: JOB_NAME, netWeightKg: 150, unit: 'Kg' },
    ],
  };
  assert.equal(documentDispatchKg(multiList, ord276, { orders }), 150);
  assert.equal(documentDispatchKg(multiList, ord237, { orders }), 400);
  assert.equal(dispatchedKgForOrder(ord276, [], [multiList], { orders }).kg, 150);

  // Blank-id unique name matches
  const legacyUniqueShip = {
    id: 'PL-LEGACY-U',
    dispatchId: 'PL-LEGACY-U',
    jobName: '  unique coffee pouch ||| {"note":"old"} ',
    packingStatus: 'Finalised',
    totalNetWeightKg: 480,
    items: [{ jobName: 'Unique Coffee Pouch', netWeightKg: 480, unit: 'Kg' }],
  };
  assert.equal(dispatchedKgForOrder(uniqueOrder, [], [legacyUniqueShip], { orders }).kg, 480);

  // Blank-id ambiguous name matches NEITHER 237 nor 276
  const legacyAmbigShip = {
    id: 'PL-LEGACY-A',
    dispatchId: 'PL-LEGACY-A',
    orderId: 'N/A',
    jobName: JOB_NAME,
    packingStatus: 'Finalised',
    totalNetWeightKg: 900,
    items: [{ jobName: JOB_NAME, netWeightKg: 900, unit: 'Kg' }],
  };
  assert.equal(dispatchedKgForOrder(ord237, [], [legacyAmbigShip], { orders }).kg, 0);
  assert.equal(dispatchedKgForOrder(ord276, [], [legacyAmbigShip], { orders }).kg, 0);
  assert.equal(evaluateOrderAutoClose({ order: ord276, shipments: [legacyAmbigShip], orders, settings: { enabled: true } }).action, 'none');

  // Stock matching ignores old orderId and blank-id (including ambiguous or unique blank-id on 95% branch), accepts PR-/REC- own id
  const sfgGoods = [
    { id: 's1', orderId: 'ORD-2026-237', jobCode: 'SKU-CHOCO', jobName: JOB_NAME, sfgType: 'Finished Goods', availableKg: 80 },
    { id: 's2', orderId: null, jobCode: 'SKU-CHOCO', jobName: JOB_NAME, sfgType: 'Finished Goods', availableKg: 45 },
    { id: 's3', orderId: 'REC-ORD-2026-276', jobName: 'Other Label', sfgType: 'Finished Goods', availableKg: 12 },
    { id: 's4', orderId: '', jobName: 'Unique Coffee Pouch', sfgType: 'Finished Goods', availableKg: 9 },
  ];
  assert.equal(remainingStockForOrder(ord276, sfgGoods, { orders }).fgKg, 12);
  assert.equal(remainingStockForOrder(uniqueOrder, sfgGoods, { orders }).fgKg, 0);
});

test('1(e) challan guard: old order two Sale of Goods challans never block new order of same name', () => {
  const orders = [ord237, ord276];
  const ship237 = {
    id: 'PL-237A',
    dispatchId: 'PL-237A',
    orderId: 'ORD-2026-237',
    jobName: JOB_NAME,
    packingStatus: 'Finalised',
    items: [{ orderId: 'ORD-2026-237', jobName: JOB_NAME, netWeightKg: 2600, unit: 'Kg' }],
  };
  const dc1 = {
    id: 'DC-1',
    challanNo: 'SIL/DC/26-27/1',
    challanNature: 'Sale of Goods',
    orderId: 'ORD-2026-237',
    jobName: JOB_NAME,
    linkedPackingListIds: ['PL-237A'],
    items: [{ orderId: 'ORD-2026-237', jobName: JOB_NAME, quantity: 1300, unit: 'Kg', packingListId: 'PL-237A' }],
  };
  const dc2 = {
    id: 'DC-2',
    challanNo: 'SIL/DC/26-27/2',
    challanNature: 'Sale of Goods',
    orderId: 'ORD-2026-237',
    jobName: JOB_NAME,
    items: [{ orderId: 'ORD-2026-237', jobName: JOB_NAME, quantity: 1300, unit: 'Kg' }],
  };
  const newShip276 = {
    id: 'PL-276',
    dispatchId: 'PL-276',
    orderId: 'ORD-2026-276',
    jobName: JOB_NAME,
    packingStatus: 'Finalised',
    items: [{ orderId: 'ORD-2026-276', jobName: JOB_NAME, netWeightKg: 300, unit: 'Kg' }],
  };

  assert.deepEqual(ordersOnShipment(ship237, orders).map((o) => o.id), ['ORD-2026-237']);
  assert.deepEqual(ordersCoveredByChallan(dc1, orders, [ship237]).map((o) => o.id), ['ORD-2026-237']);
  assert.equal(activeSaleChallansForOrder(ord276, [dc1, dc2], [ship237], { orders }).length, 0);
  assert.equal(dispatchMeetsLowerBound(ord276, [dc1, dc2], [ship237], { orders }), false);
  assert.equal(saleChallanConflicts([ord276], [dc1, dc2], [ship237], { allOrders: orders }).length, 0);
  assert.equal(packingListDcAction(newShip276, { orders, challans: [dc1, dc2], shipments: [ship237] }).action, 'issue');

  // Blank-id ambiguous packing list links neither order
  const ambigShip = { id: 'PL-AMB', dispatchId: 'PL-AMB', jobName: JOB_NAME, packingStatus: 'Finalised', items: [{ jobName: JOB_NAME, netWeightKg: 100 }] };
  assert.deepEqual(ordersOnShipment(ambigShip, orders), []);
});

test('3 & 4 writers, screens, yield, trace, and packing lookup obey strict order matching', () => {
  const orders = [ord237, ord276, { id: 'ORD-UNIQ', jobName: 'Unique Coffee Pouch' }];
  assert.equal(matchPackingOrder(orders, { orderId: 'ORD-2026-276', jobName: JOB_NAME })?.id, 'ORD-2026-276');
  assert.equal(matchPackingOrder(orders, { orderId: 'ORD-MISSING', jobName: 'Unique Coffee Pouch' }), null);
  assert.equal(matchPackingOrder(orders, { jobName: JOB_NAME }), null);
  assert.equal(matchPackingOrder(orders, { jobName: 'Unique Coffee Pouch' })?.id, 'ORD-UNIQ');

  assert.equal(findOrderByRecordStrict(orders, { orderId: 'PR-ORD-2026-276', jobName: JOB_NAME })?.id, 'ORD-2026-276');
  assert.equal(findOrderByRecordStrict(orders, { jobName: JOB_NAME }), null);
  assert.equal(recordBelongsToOrder({ orderId: 'ORD-2026-237', jobName: JOB_NAME }, ord276, { matchJobName: false }), false);

  // guardedWrite must only deduct SFG/rolls for shipment.orderId, never 237 by jobName
  const ship276 = { orderId: 'ORD-2026-276', jobName: JOB_NAME, totalNetWeightKg: 50, items: [] };
  const sfgPlan = planDispatchSfgDeductions([
    { id: 'fg-237', orderId: 'ORD-2026-237', jobName: JOB_NAME, sfgType: 'Finished Goods', availableKg: 100 },
    { id: 'fg-ambig', orderId: '', jobName: JOB_NAME, sfgType: 'Finished Goods', availableKg: 100 },
  ], ship276, { orders });
  assert.equal(sfgPlan.updates.length, 0);

  const rollPlan = planDispatchRollDeductions([
    { id: 'r-237', barcodeId: 'FG-237', orderId: 'ORD-2026-237', jobName: JOB_NAME, rollType: 'FINISHED_GOODS', availableWeightKg: 100, netWeightKg: 100 },
  ], ship276, { orders });
  assert.equal(rollPlan.updates.length, 0);

  // yieldReconciliation removes substring includes and mismatched orderIds
  const yr = buildYieldReconciliation({
    targetOrder: { ...ord276, inputRollsList: [{ barcodeId: 'RM-1', consumedWeightKg: 10 }] },
    orders,
    inventoryRolls: [
      { barcodeId: 'SFG-ORD-2026-276-FAKE', orderId: 'ORD-2026-237', jobName: JOB_NAME, netWeightKg: 99, sfgType: 'Printed Rolls' },
      { barcodeId: 'SFG-SUB', jobName: `${JOB_NAME} Extra`, netWeightKg: 88, sfgType: 'Printed Rolls' },
    ],
  });
  assert.equal(yr.totalOutputKg, 0);

  // barcodeMaterialTrace does not pull ORD-2026-237 issues for ORD-2026-276
  const trace = resolveBarcodeMaterials({
    barcode: 'FG-276-1',
    orders,
    inventoryRolls: [{ barcodeId: 'FG-276-1', rollType: 'FINISHED_GOODS', jobName: JOB_NAME, orderId: 'ORD-2026-276' }],
    storeIssues: [{ id: 'ISS-237', barcode: 'RM-237', orderId: 'ORD-2026-237', jobName: JOB_NAME, itemName: 'PET 12' }],
    productionRecords: [],
  });
  assert.equal(trace.materialsUsed.length, 0);

  // UI source guards
  const dispSrc = fs.readFileSync(new URL('../src/components/DispatchManagement.jsx', import.meta.url), 'utf8');
  assert.match(dispSrc, /<option key=\{o\.id\} value=\{o\.id\}>/);
  const prodSrc = fs.readFileSync(new URL('../src/components/ProductionRecordManagement.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(prodSrc, /o\.jobName\.toLowerCase\(\)\.includes\(String\(targetOrderId\)/);
  const jmSrc = fs.readFileSync(new URL('../src/components/JobMasterDirectory.jsx', import.meta.url), 'utf8');
  assert.match(jmSrc, /all runs of this job/i);
});

test('2 server SQL: 237/276 stays In Production with 0 dispatched; legacy unique name works; ambiguous blank-id matches none', async () => {
  const db = await createStrictDb();
  await db.exec(`
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-2026-237', 'Chocovalley Double Dairy Inner', 'Choco', 2500, 'In Production'),
      ('ORD-2026-276', 'Chocovalley Double Dairy Inner', 'Choco', 1000, 'In Production'),
      ('ORD-LEGACY-U', 'Single Unique Job ||| {"jobDetails":{}}', 'Solo', 500, 'In Production');
  `);

  // Shipments & 2 Sale challans belong ONLY to ORD-2026-237 (first PL/DC is short at 1400/2500, allowing 2nd balance challan)
  await db.exec(`
    INSERT INTO public.dispatch_shipments (id, dispatch_id, order_id, job_name, packing_status, total_net_weight_kg, items)
    VALUES ('PL-237', 'PL-237', 'ORD-2026-237', 'Chocovalley Double Dairy Inner', 'Finalised', 1400,
      '[{"barcodeId":"FG-1","jobName":"Chocovalley Double Dairy Inner","netWeightKg":1400}]'::jsonb);
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload) VALUES
      ('DC-237-1', 'SIL/DC/26-27/1', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-2026-237","jobName":"Chocovalley Double Dairy Inner","linkedPackingListIds":["PL-237"],"items":[{"orderId":"ORD-2026-237","quantity":1400,"unit":"Kg"}]}'::jsonb),
      ('DC-237-2', 'SIL/DC/26-27/2', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-2026-237","jobName":"Chocovalley Double Dairy Inner","items":[{"orderId":"ORD-2026-237","quantity":1385.55,"unit":"Kg"}]}'::jsonb);
  `);

  const d237 = await db.query(`SELECT private.order_dispatched_kg('ORD-2026-237', 'Chocovalley Double Dairy Inner') AS kg`);
  const d276 = await db.query(`SELECT private.order_dispatched_kg('ORD-2026-276', 'Chocovalley Double Dairy Inner') AS kg`);
  assert.equal(Number(d237.rows[0].kg), 2785.55);
  assert.equal(Number(d276.rows[0].kg), 0);

  await db.exec(`SELECT private.refresh_order_dispatch_status('ORD-2026-276')`);
  const o237 = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-2026-237'`);
  const o276 = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-2026-276'`);
  assert.equal(o237.rows[0].status, 'Completed');
  assert.equal(o276.rows[0].status, 'In Production');
  assert.equal(o276.rows[0].close_mode, null);

  // 276 can issue its own Sale of Goods challan even though 237 already has two
  await db.query(`
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-276-1', 'SIL/DC/26-27/10', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-2026-276","jobName":"Chocovalley Double Dairy Inner","items":[{"orderId":"ORD-2026-276","quantity":200,"unit":"Kg"}]}'::jsonb)
  `);
  const o276After = await db.query(`SELECT status FROM public.orders WHERE id = 'ORD-2026-276'`);
  assert.equal(o276After.rows[0].status, 'Balance Dispatch Pending');

  // Legacy blank-id shipment with unique name matches ORD-LEGACY-U
  await db.exec(`
    INSERT INTO public.dispatch_shipments (id, dispatch_id, order_id, job_name, packing_status, total_net_weight_kg, items)
    VALUES ('PL-LU', 'PL-LU', NULL, 'Single Unique Job', 'Finalised', 480, '[{"jobName":"Single Unique Job","netWeightKg":480}]'::jsonb);
  `);
  const dUnique = await db.query(`SELECT private.order_dispatched_kg('ORD-LEGACY-U', 'Single Unique Job') AS kg`);
  assert.equal(Number(dUnique.rows[0].kg), 480);

  // Legacy blank-id shipment with ambiguous name matches neither
  await db.exec(`
    INSERT INTO public.dispatch_shipments (id, dispatch_id, order_id, job_name, packing_status, total_net_weight_kg, items)
    VALUES ('PL-AMB', 'PL-AMB', '', 'Chocovalley Double Dairy Inner', 'Finalised', 500, '[{"jobName":"Chocovalley Double Dairy Inner","netWeightKg":500}]'::jsonb);
  `);
  const d276After = await db.query(`SELECT private.order_dispatched_kg('ORD-2026-276', 'Chocovalley Double Dairy Inner') AS kg`);
  assert.equal(Number(d276After.rows[0].kg), 200);

  await db.close();
});

test('5 & 6 PO schema error translation and read-only pre-deploy schema checker', async () => {
  const err = translatePurchaseOrderSchemaError({
    code: 'PGRST204',
    message: "Could not find the 'indent_date' column of 'purchase_orders' in the schema cache",
  }, 'purchase_orders');
  assert.match(err.message, /purchase_orders\.indent_date/);
  assert.match(err.message, /20261205100000_purchase_order_indents_and_numbering\.sql/);

  const definitions = Object.fromEntries(
    Object.entries(REQUIRED_TABLES).map(([t, meta]) => [
      t,
      { properties: Object.fromEntries((meta.columns || []).map((c) => [c, { type: 'text' }])) },
    ])
  );
  const paths = Object.fromEntries(Object.keys(REQUIRED_RPCS).map((rpc) => [`/rpc/${rpc}`, {}]));

  assert.equal(checkOpenApiSpec({ definitions, paths }).ok, true);

  // Missing indent_date and allocate_indent_number must fail
  delete definitions.purchase_orders.properties.indent_date;
  delete paths['/rpc/allocate_indent_number'];
  const broken = checkOpenApiSpec({ definitions, paths });
  assert.equal(broken.ok, false);
  assert.deepEqual(broken.missingColumns.map((m) => `${m.table}.${m.column}`), ['purchase_orders.indent_date']);
  assert.deepEqual(broken.missingRpcs.map((m) => m.rpc), ['allocate_indent_number']);

  // Read-only fetch Check (OpenAPI missing table/RPC falls back to read-only GET/OPTIONS; never writes)
  const methods = [];
  const res = await checkProdSchema({
    supabaseUrl: 'https://example.supabase.co',
    supabaseKey: 'anon-key',
    fetchFn: async (targetUrl, init) => {
      methods.push(init.method);
      if (init.method === 'OPTIONS') {
        return { ok: false, status: targetUrl.includes('allocate_indent_number') ? 404 : 200, json: async () => ({}) };
      }
      return { ok: true, json: async () => ({ definitions, paths }) };
    },
  });
  assert.equal(res.ok, false);
  assert.equal(methods[0], 'GET');
  assert.deepEqual(res.missingRpcs.map((m) => m.rpc), ['allocate_indent_number']);
});

test('Q1 fail-closed name matching & orderCsvReport caller forwarding', () => {
  const recSameName = { id: 'PR-X', orderId: '', jobName: 'Unique Coffee Pouch', qtySlitting: '200' };
  const unique = { id: 'ORD-UNIQ', jobName: 'Unique Coffee Pouch', orderQtyKg: 300, status: 'In Production' };

  // With no orders list and no ambiguousNames, name match fails CLOSED
  assert.equal(recordBelongsToOrder(recSameName, unique, { matchJobCode: false }), false);
  assert.equal(recordBelongsToOrder(recSameName, unique, { matchJobCode: false, orders: [] }), false);
  assert.equal(recordBelongsToOrder(recSameName, unique, { matchJobCode: false, orders: [unique] }), true);

  // orderAutoClose fails CLOSED with no orders / empty orders list
  const unnamedDoc = { id: 'DC-UNIQ', challanNature: 'Sale of Goods', jobName: 'Unique Coffee Pouch', items: [{ quantity: 300, unit: 'Kg' }] };
  assert.equal(dispatchedKgForOrder(unique, [unnamedDoc], []).kg, 0);
  assert.equal(dispatchedKgForOrder(unique, [unnamedDoc], [], { orders: [] }).kg, 0);
  assert.equal(dispatchedKgForOrder(unique, [unnamedDoc], [], { orders: [unique] }).kg, 300);

  // orderCsvReport passes non-empty includeOrders/orders through even when options.orders is []
  const rows = buildOrderReportRows({
    orders: [],
    includeOrders: [unique],
    productionRecords: [recSameName],
    deliveryChallans: [],
    dispatchShipments: [],
    sfgGoods: [],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['Current Stage'], 'Slitting & Rewinding');
  assert.equal(rows[0]['Stage Qty Produced (kg)'], 200);
});

test('Q2 whole-token batch match prevents ORD-2026-27 from matching ORD-2026-276 batches', () => {
  const ord27 = { id: 'ORD-2026-27', jobName: 'Alpha Pack' };
  const matchOpts = { matchJobName: false, matchJobCode: false, includeBatchId: true };

  assert.equal(recordBelongsToOrder({ sfgBatchCode: 'SFG-ORD-2026-276-R1' }, ord27, matchOpts), false);
  assert.equal(recordBelongsToOrder({ sfgBatchCode: 'SFG-ORD-2026-276' }, ord27, matchOpts), false);
  assert.equal(recordBelongsToOrder({ sfgBatchCode: 'SFG-ORD-2026-270-1' }, ord27, matchOpts), false);
  assert.equal(recordBelongsToOrder({ sfgBatchCode: 'ORD-2026-27' }, ord27, matchOpts), true);
  assert.equal(recordBelongsToOrder({ sfgBatchCode: 'SFG-ORD-2026-27-R1' }, ord27, matchOpts), true);
  assert.equal(recordBelongsToOrder({ sfgBatchCode: 'SFG-ORD-2026-27_01' }, ord27, matchOpts), true);
  assert.equal(recordBelongsToOrder({ sfgBatchCode: 'SFG-ORD-2026-27-1' }, ord27, matchOpts), true);
});

test('Q3, Q4, Q11, Q12 challan rate by orderId, inventory ambiguous block, exact JMD history, and cylinder orderId lookup', () => {
  const orders = [
    { ...ord237, rate: 210, sellingPricePerKg: 210 },
    { ...ord276, rate: 340, sellingPricePerKg: 340 },
  ];

  // Q3: itemsForShipment forwards group.orderId to rateFor(jobName, orderId)
  const items = itemsForShipment(
    {
      dispatchId: 'PL-276-RATE',
      orderId: 'ORD-2026-276',
      jobName: JOB_NAME,
      items: [{ jobName: JOB_NAME, orderId: 'ORD-2026-276', netWeightKg: 100, grossWeightKg: 105 }],
    },
    {
      rateFor: (jobName, orderId) => {
        const matched = matchPackingOrder(orders, { orderId, jobName });
        return Number(matched?.rate || matched?.sellingPricePerKg || 0);
      },
    }
  );
  assert.equal(items[0].rate, 340);
  assert.equal(items[0].amount, 34000);

  // Q4: ambiguous jobName with no order picked blocks allocateOrderIdFromServer
  const ambigRes = resolveDispatchOrderChoice(orders, { orderId: '', jobName: JOB_NAME });
  assert.equal(ambigRes.ambiguous, true);
  assert.equal(ambigRes.error, `More than one order has job name ${JOB_NAME}. Pick the order before saving.`);
  assert.equal(ambigRes.matchedOrder, null);
  assert.equal(resolveDispatchOrderChoice(orders, { orderId: 'ORD-2026-276', jobName: JOB_NAME }).matchedOrder?.id, 'ORD-2026-276');

  const invSrc = fs.readFileSync(new URL('../src/components/InventoryManagement.jsx', import.meta.url), 'utf8');
  assert.match(invSrc, /resolveDispatchOrderChoice/);

  // Q11: JobMasterDirectory history uses cleanJobText exact match, not substring includes
  const jmdSrc = fs.readFileSync(new URL('../src/components/JobMasterDirectory.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(jmdSrc, /r\.jobName\.includes\(job\.jobName\)/);
  assert.match(jmdSrc, /cleanJobText\(r\.jobName\) === targetName/);

  // Q12: App.jsx syncCylinderToOrderManagement uses orderId/sku, not o.jobName === targetJob
  const appSrc = fs.readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(appSrc, /matchPackingOrder\(orders, \{ orderId: orderId \|\| shipmentToSave\.orderId, jobName \}\)/);
  const cylFn = appSrc.slice(
    appSrc.indexOf('const syncCylinderToOrderManagement'),
    appSrc.indexOf('const handleAddCylinder')
  );
  assert.doesNotMatch(cylFn, /targetJob/);
  assert.match(cylFn, /targetOrderId/);
});

test('Q7 guard_delivery_challan_write trigger allows 276 when 237 has 2 Sale challans, blocks 3rd on 237, and ignores ambiguous blank-orderId challan', async () => {
  const db = await createStrictDb();
  await db.exec(`
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-2026-237', 'Chocovalley Double Dairy Inner', 'Choco', 2500, 'In Production'),
      ('ORD-2026-276', 'Chocovalley Double Dairy Inner', 'Choco', 1000, 'In Production');
    INSERT INTO public.dispatch_shipments (id, dispatch_id, order_id, job_name, packing_status, total_net_weight_kg, items) VALUES
      ('PL-237-1', 'PL-237-1', 'ORD-2026-237', 'Chocovalley Double Dairy Inner', 'Finalised', 1200, '[{"orderId":"ORD-2026-237","netWeightKg":1200}]'::jsonb),
      ('PL-237-2', 'PL-237-2', 'ORD-2026-237', 'Chocovalley Double Dairy Inner', 'Finalised', 1100, '[{"orderId":"ORD-2026-237","netWeightKg":1100}]'::jsonb);
  `);

  // First two Sale challans on ORD-2026-237 total 2000 / 2500 (80%, below 90% close band so balance allowed)
  await db.exec(`
    UPDATE public.dispatch_shipments SET total_net_weight_kg = 800, items = '[{"orderId":"ORD-2026-237","netWeightKg":800}]'::jsonb WHERE id = 'PL-237-2';
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload) VALUES
      ('DC-237-1', 'SIL/DC/26-27/1', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-2026-237","jobName":"Chocovalley Double Dairy Inner","linkedPackingListIds":["PL-237-1"],"items":[{"orderId":"ORD-2026-237","quantity":1200,"unit":"Kg","packingListId":"PL-237-1"}]}'::jsonb),
      ('DC-237-2', 'SIL/DC/26-27/2', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-2026-237","jobName":"Chocovalley Double Dairy Inner","linkedPackingListIds":["PL-237-2"],"items":[{"orderId":"ORD-2026-237","quantity":800,"unit":"Kg","packingListId":"PL-237-2"}]}'::jsonb);
  `);

  // Third Sale challan for ORD-2026-237 is BLOCKED by guard_delivery_challan_write trigger
  await assert.rejects(
    () => db.exec(`
      INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload) VALUES
        ('DC-237-3', 'SIL/DC/26-27/3', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-2026-237","jobName":"Chocovalley Double Dairy Inner","items":[{"orderId":"ORD-2026-237","quantity":100,"unit":"Kg"}]}'::jsonb);
    `),
    /already has two Sale of Goods delivery challans/i
  );

  // Blank-orderId challan with ambiguous name covers NO orders
  const coveredAmb = await db.query(`
    SELECT * FROM private.orders_covered_by_document('{"challanNature":"Sale of Goods","jobName":"Chocovalley Double Dairy Inner","items":[{"jobName":"Chocovalley Double Dairy Inner","quantity":500,"unit":"Kg"}]}'::jsonb)
  `);
  assert.deepEqual(coveredAmb.rows, []);

  // Even inserting that blank-orderId ambiguous challan does not touch 276 or block 276's Sale challan
  await db.exec(`
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload) VALUES
      ('DC-AMB', 'SIL/DC/26-27/99', 'Sale of Goods', '{"challanNature":"Sale of Goods","jobName":"Chocovalley Double Dairy Inner","items":[{"jobName":"Chocovalley Double Dairy Inner","quantity":500,"unit":"Kg"}]}'::jsonb);
  `);

  // Sale challan for ORD-2026-276 is ALLOWED
  await db.exec(`
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload) VALUES
      ('DC-276-1', 'SIL/DC/26-27/100', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-2026-276","jobName":"Chocovalley Double Dairy Inner","items":[{"orderId":"ORD-2026-276","quantity":300,"unit":"Kg"}]}'::jsonb);
  `);

  const o276 = await db.query(`SELECT status FROM public.orders WHERE id = 'ORD-2026-276'`);
  assert.equal(o276.rows[0].status, 'Balance Dispatch Pending');
  await db.close();
});

test('Q8 & Q9(a)(b)(d) PO error 42883 non-RPC stays untouched, anon-only schema check handles 401/403/42501 & checks inventory_ledger_entries.category', () => {
  // Q8: 42883 from a table context (e.g. purchase_orders trigger) must NOT say "RPC purchase_orders is missing"
  const triggerErr = { code: '42883', message: 'function private.some_helper() does not exist' };
  const passthrough = translatePurchaseOrderSchemaError(triggerErr, 'purchase_orders');
  assert.equal(passthrough, triggerErr);
  assert.doesNotMatch(passthrough.message, /RPC purchase_orders is missing/);

  const rpcErr = translatePurchaseOrderSchemaError({ code: '42883', message: 'function public.allocate_indent_number() does not exist' }, 'allocate_indent_number');
  assert.match(rpcErr.message, /database RPC allocate_indent_number is missing/);

  // Q9(a)(d): no service-role references, no .env reading, env-only SUPABASE_URL/SUPABASE_ANON_KEY + EXTRA_RPCS
  const scriptSrc = fs.readFileSync(new URL('../scripts/check-prod-schema.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(scriptSrc, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.doesNotMatch(scriptSrc, /VITE_SUPABASE_URL|VITE_SUPABASE_ANON_KEY|loadEnvFiles/);
  assert.deepEqual(parseExtraRpcs(' made_up_one , /rpc/made_up_two ,, '), ['made_up_one', 'made_up_two']);
  const readmeSrc = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(readmeSrc, /SUPABASE_ANON_KEY/);
  assert.doesNotMatch(readmeSrc, /anon or service key/);
  assert.ok(REQUIRED_TABLES.inventory_ledger_entries.columns.includes('category'));
});

test('Q9(b) checkProdSchema treats 401/403/42501 as exists-no-access, supports EXTRA_RPCS, and returns per-check statuses', async () => {
  const definitions = Object.fromEntries(
    Object.entries(REQUIRED_TABLES).map(([t, meta]) => [
      t,
      { properties: Object.fromEntries((meta.columns || []).map((c) => [c, { type: 'text' }])) },
    ])
  );
  // Hide audit_logs and users from OpenAPI spec as PostgREST does for anon
  delete definitions.audit_logs;
  delete definitions.users;
  const paths = Object.fromEntries(Object.keys(REQUIRED_RPCS).map((rpc) => [`/rpc/${rpc}`, {}]));

  const res = await checkProdSchema({
    supabaseUrl: 'https://example.supabase.co',
    supabaseKey: 'anon-key',
    extraRpcs: 'made_up_rpc_xyz',
    fetchFn: async (targetUrl, init) => {
      if (targetUrl.endsWith('/rest/v1/') && init.method === 'GET') {
        return { ok: true, status: 200, json: async () => ({ definitions, paths }) };
      }
      if (targetUrl.includes('/rest/v1/audit_logs')) {
        return { ok: false, status: 401, json: async () => ({ code: '42501', message: 'permission denied for table audit_logs' }) };
      }
      if (targetUrl.includes('/rest/v1/users')) {
        return { ok: false, status: 403, json: async () => ({ message: 'permission denied' }) };
      }
      if (targetUrl.includes('/rest/v1/rpc/made_up_rpc_xyz') && init.method === 'OPTIONS') {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ([]) };
    },
  });
  assert.equal(res.ok, false);
  assert.deepEqual(res.missingTables, []);
  assert.deepEqual(res.restrictedTables.sort(), ['audit_logs', 'users']);
  assert.deepEqual(res.missingRpcs.map((r) => r.rpc), ['made_up_rpc_xyz']);
  assert.deepEqual(
    res.checks.find((c) => c.name === 'audit_logs'),
    { name: 'audit_logs', status: 'exists-no-access', httpStatus: 401 }
  );
  assert.deepEqual(
    res.checks.find((c) => c.name === 'users'),
    { name: 'users', status: 'exists-no-access', httpStatus: 403 }
  );
  assert.deepEqual(
    res.checks.find((c) => c.name === 'rpc/made_up_rpc_xyz'),
    { name: 'rpc/made_up_rpc_xyz', status: 'missing', httpStatus: 404 }
  );
  assert.deepEqual(
    res.checks.find((c) => c.name === 'purchase_orders'),
    { name: 'purchase_orders', status: 'exists', httpStatus: 200 }
  );
});
