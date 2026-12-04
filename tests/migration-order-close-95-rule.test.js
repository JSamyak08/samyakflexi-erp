import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import {
  NON_PENDING_STOCK_STATUSES,
  evaluateOrderAutoClose,
  remainingStockForOrder,
  reopenWarningMessage
} from '../src/utils/orderAutoClose.js';

const dcOnceSql = fs.readFileSync(
  new URL('../supabase/migrations/20261114020000_delivery_challan_once.sql', import.meta.url),
  'utf8'
);
const closeTriggerSql = fs.readFileSync(
  new URL('../supabase/migrations/20261031173000_print_run_keeps_order_close.sql', import.meta.url),
  'utf8'
);
const close95Sql = fs.readFileSync(
  new URL('../supabase/migrations/20261207100000_order_close_95_rule.sql', import.meta.url),
  'utf8'
);
const manualReportSql = fs.readFileSync(
  new URL('../supabase/manual/20261207_report_orders_not_meeting_new_close_rule.sql', import.meta.url),
  'utf8'
);

async function createDb({ seedPreMigration = null } = {}) {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE authenticated NOINHERIT;
    CREATE ROLE anon NOINHERIT;
    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    CREATE TABLE public.users (
      id text PRIMARY KEY,
      auth_user_id uuid,
      role text,
      assigned_roles text[] DEFAULT ARRAY[]::text[],
      active boolean DEFAULT true,
      status text DEFAULT 'Active'
    );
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
      status text DEFAULT 'In Stock (WIP)',
      available_kg numeric,
      total_net_kg numeric,
      consumed_kg numeric
    );
    CREATE TABLE public.system_settings (
      setting_key text PRIMARY KEY,
      setting_value text
    );

    CREATE OR REPLACE FUNCTION private.app_roles()
    RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT COALESCE((
        SELECT ARRAY(
          SELECT DISTINCT candidate
          FROM (
            SELECT u.role AS candidate
            UNION ALL
            SELECT unnest(coalesce(u.assigned_roles, ARRAY[]::text[]))
          ) AS raw(candidate)
        )
        FROM public.users u
        WHERE u.auth_user_id = auth.uid()
        LIMIT 1
      ), ARRAY[]::text[]);
    $$;

    CREATE OR REPLACE FUNCTION private.has_role(allowed text[])
    RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT EXISTS (
        SELECT 1 FROM unnest(private.app_roles()) AS r(name)
        WHERE r.name = ANY(allowed)
      );
    $$;

    INSERT INTO public.users (id, auth_user_id, role, assigned_roles) VALUES
      ('U-ADMIN',      '10000000-0000-0000-0000-000000000001', 'Admin', ARRAY['Admin']),
      ('U-PLANT',      '10000000-0000-0000-0000-000000000002', 'Plant Manager', ARRAY[]::text[]),
      ('U-STORE-ADM',  '10000000-0000-0000-0000-000000000003', 'Store Manager', ARRAY['Admin']);
  `);
  await db.exec(dcOnceSql);
  await db.exec(closeTriggerSql);
  if (seedPreMigration) await seedPreMigration(db);
  await db.exec(close95Sql);
  await db.exec(`
    GRANT USAGE ON SCHEMA auth, public, private TO authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
    GRANT EXECUTE ON FUNCTION private.app_roles() TO authenticated;
    GRANT EXECUTE ON FUNCTION private.has_role(text[]) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.guard_manual_order_close() TO authenticated;
    GRANT EXECUTE ON FUNCTION public.order_is_manually_closed(text, jsonb) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.guard_order_close_dispatch_pct() TO authenticated;
  `);
  return db;
}

test('95.0% stays open while 95.01% closes; pending SFG blocks close; SFG-LOT- and terminal statuses ignored', async () => {
  const db = await createDb();
  await db.exec(`
    INSERT INTO public.system_settings (setting_key, setting_value)
    VALUES ('order_close_tolerance_pct', '10');
    INSERT INTO public.orders (id, job_name, order_qty_kg, status) VALUES
      ('ORD-950', 'Edge 950', 1000, 'In Production'),
      ('ORD-951', 'Edge 950.1', 1000, 'In Production'),
      ('ORD-PEND', 'Pending Stock Job', 1000, 'In Production'),
      ('ORD-REUSE', 'Reusable Lot Job', 1000, 'In Production');
  `);

  // Legacy tolerance row stays in DB for rollback, while dispatch_pct defaults to 95 and clamps 50..100
  const settingRows = await db.query(`SELECT setting_key, setting_value FROM public.system_settings ORDER BY setting_key`);
  assert.equal(settingRows.rows.find((r) => r.setting_key === 'order_close_tolerance_pct')?.setting_value, '10');
  assert.equal(settingRows.rows.find((r) => r.setting_key === 'order_close_dispatch_pct')?.setting_value, '95');

  // Exact 95.0% (950/1000) stays open
  await db.query(`
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-950', 'SIL/DC/26-27/901', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-950","items":[{"orderId":"ORD-950","quantity":950,"unit":"Kg"}]}')
  `);
  const r950 = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-950'`);
  assert.equal(r950.rows[0].status, 'Balance Dispatch Pending');
  assert.equal(r950.rows[0].close_mode, null);

  // Strictly above 95% (95.01% = 950.1/1000) closes
  await db.query(`
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-951', 'SIL/DC/26-27/902', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-951","items":[{"orderId":"ORD-951","quantity":950.1,"unit":"Kg"}]}')
  `);
  const r951 = await db.query(`SELECT status, close_mode, close_dispatched_kg FROM public.orders WHERE id = 'ORD-951'`);
  assert.equal(r951.rows[0].status, 'Completed');
  assert.equal(r951.rows[0].close_mode, 'auto');
  assert.equal(Number(r951.rows[0].close_dispatched_kg), 950.1);

  // Pending SFG blocks close even at 100% dispatch
  await db.query(`
    INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg)
    VALUES ('sfg-pend-1', 'ORD-PEND', 'SFG-BC-ORD-PEND-1', 'In Stock (WIP)', 2.5)
  `);
  await db.query(`
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-PEND', 'SIL/DC/26-27/903', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-PEND","items":[{"orderId":"ORD-PEND","quantity":1000,"unit":"Kg"}]}')
  `);
  const rPend = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-PEND'`);
  assert.equal(rPend.rows[0].status, 'Balance Dispatch Pending');
  assert.equal(rPend.rows[0].close_mode, null);

  // SFG-LOT- reusable lot + terminal status rows + NULL order_id + <=0.05 dust do NOT block close
  await db.exec(`
    INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg) VALUES
      ('sfg-lot-1', 'ORD-REUSE', 'SFG-LOT-ORD-REUSE', 'In Stock (WIP)', 65.2),
      ('sfg-dust',  'ORD-REUSE', 'FG-BC-ORD-REUSE-DUST', 'Ready for Dispatch', 0.05),
      ('sfg-disp',  'ORD-REUSE', 'FG-BC-ORD-REUSE-D1', 'Dispatched', 100),
      ('sfg-fc',    'ORD-REUSE', 'SFG-BC-ORD-REUSE-FC', 'Fully Consumed', 100),
      ('sfg-cons',  'ORD-REUSE', 'SFG-BC-ORD-REUSE-C', 'Consumed', 100),
      ('sfg-rev1',  'ORD-REUSE', 'SFG-BC-ORD-REUSE-RV1', 'Reversed', 100),
      ('sfg-rev2',  'ORD-REUSE', 'SFG-BC-ORD-REUSE-RV2', 'Reverted', 100),
      ('sfg-scr',   'ORD-REUSE', 'SFG-BC-ORD-REUSE-SCR', 'Scrapped', 100),
      ('sfg-null',  NULL,        'FG-BC-ORDREUSE-99',   'Ready for Dispatch', 45);
  `);
  await db.query(`
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-REUSE', 'SIL/DC/26-27/904', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-REUSE","items":[{"orderId":"ORD-REUSE","quantity":960,"unit":"Kg"}]}')
  `);
  const rReuse = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-REUSE'`);
  assert.equal(rReuse.rows[0].status, 'Completed');
  assert.equal(rReuse.rows[0].close_mode, 'auto');

  await db.close();
});

test('sfg_goods statement triggers close the order when last FG is dispatched after shipment write, and do not reopen on new stock unless dispatch drops', async () => {
  const db = await createDb();
  await db.exec(`
    INSERT INTO public.orders (id, job_name, order_qty_kg, status) VALUES
      ('ORD-LATE', 'Last FG Dispatch Order', 1000, 'In Production'),
      ('ORD-MAN',  'Manual Sticky Order', 1000, 'Completed');
    UPDATE public.orders SET close_mode = 'manual', closed_by = 'Admin', close_reason = 'Agreed' WHERE id = 'ORD-MAN';
  `);

  // Step 1: FG roll sits in Ready for Dispatch, then shipment + challan are written BEFORE FG is marked Dispatched
  await db.query(`
    INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg)
    VALUES ('fg-late-1', 'ORD-LATE', 'FG-BC-ORDLATE-1', 'Ready for Dispatch', 980)
  `);
  await db.query(`
    INSERT INTO public.dispatch_shipments (id, dispatch_id, order_id, job_name, packing_status, total_net_weight_kg, items)
    VALUES ('PL-LATE', 'PL-LATE', 'ORD-LATE', 'Last FG Dispatch Order', 'Finalised', 980, '[{"orderId":"ORD-LATE","netWeightKg":980}]')
  `);
  const beforeFgUpdate = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-LATE'`);
  assert.equal(beforeFgUpdate.rows[0].status, 'Balance Dispatch Pending');
  assert.equal(beforeFgUpdate.rows[0].close_mode, null);

  // Step 2: Last FG is marked Dispatched AFTER shipment write -> sfg_goods AFTER UPDATE statement trigger closes order automatically!
  await db.query(`
    UPDATE public.sfg_goods
    SET available_kg = 0, status = 'Dispatched'
    WHERE id = 'fg-late-1'
  `);
  const afterFgUpdate = await db.query(`SELECT status, close_mode, close_dispatched_kg FROM public.orders WHERE id = 'ORD-LATE'`);
  assert.equal(afterFgUpdate.rows[0].status, 'Completed');
  assert.equal(afterFgUpdate.rows[0].close_mode, 'auto');
  assert.equal(Number(afterFgUpdate.rows[0].close_dispatched_kg), 980);

  // Step 3: New pending stock appearing after close must NOT reopen auto-closed order
  await db.query(`
    INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg)
    VALUES ('sfg-new-after', 'ORD-LATE', 'SFG-BC-ORDLATE-NEW', 'In Stock (WIP)', 35)
  `);
  const afterNewStock = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-LATE'`);
  assert.equal(afterNewStock.rows[0].status, 'Completed');
  assert.equal(afterNewStock.rows[0].close_mode, 'auto');

  // Step 4: Cancelling packing list drops dispatched_kg below close_dispatched_kg -> order DOES reopen
  await db.query(`
    UPDATE public.dispatch_shipments
    SET payload = '{"status":"Cancelled"}'::jsonb, total_net_weight_kg = 0, items = '[]'::jsonb
    WHERE id = 'PL-LATE'
  `);
  const afterCancel = await db.query(`SELECT status, close_mode, close_dispatched_kg FROM public.orders WHERE id = 'ORD-LATE'`);
  assert.equal(afterCancel.rows[0].status, 'In Production');
  assert.equal(afterCancel.rows[0].close_mode, null);
  assert.equal(afterCancel.rows[0].close_dispatched_kg, null);

  // Manual sticky: never reopened by shipment updates
  await db.query(`SELECT 1`);
  await db.exec(`SELECT private.refresh_order_dispatch_status('ORD-MAN')`);
  const manRow = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-MAN'`);
  assert.equal(manRow.rows[0].status, 'Completed');
  assert.equal(manRow.rows[0].close_mode, 'manual');

  await db.close();
});

test('migration backfills close_dispatched_kg and never reopens existing Completed auto orders, and manual report lists them', async () => {
  const db = await createDb({
    seedPreMigration: async (preDb) => {
      await preDb.exec(`
        INSERT INTO public.orders (id, job_name, order_qty_kg, status, close_mode, closed_by, closed_at)
        VALUES ('ORD-2026-237', 'Existing Legacy Auto Close', 1000, 'Completed', 'auto', 'auto-close', now());
        INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
        VALUES ('DC-237', 'SIL/DC/26-27/237', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-2026-237","items":[{"orderId":"ORD-2026-237","quantity":920,"unit":"Kg"}]}');
        INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg)
        VALUES
          ('sfg-237', 'ORD-2026-237', 'FG-BC-ORD2026237-1', 'Ready for Dispatch', 25),
          ('sfg-null-ob', NULL, 'FG-BC-NULL-OPEN', 'Ready for Dispatch', 18);
      `);
    }
  });

  // Legacy Completed order stayed Completed with backfilled close_dispatched_kg = 920
  const afterMig = await db.query(`SELECT status, close_mode, close_dispatched_kg FROM public.orders WHERE id = 'ORD-2026-237'`);
  assert.equal(afterMig.rows[0].status, 'Completed');
  assert.equal(afterMig.rows[0].close_mode, 'auto');
  assert.equal(Number(afterMig.rows[0].close_dispatched_kg), 920);

  // Even calling refresh explicitly does not reopen it (dispatched 920 has not dropped)
  await db.exec(`SELECT private.refresh_order_dispatch_status('ORD-2026-237')`);
  const afterRefresh = await db.query(`SELECT status FROM public.orders WHERE id = 'ORD-2026-237'`);
  assert.equal(afterRefresh.rows[0].status, 'Completed');

  // SELECT-only manual report flags ORD-2026-237 and NULL-order open stock
  const [stmt1, stmt2] = manualReportSql.split(/;\r?\n/).map((s) => s.trim()).filter(Boolean);
  const reportOrders = await db.query(stmt1);
  assert.equal(reportOrders.rows.length, 1);
  assert.equal(reportOrders.rows[0].order_id, 'ORD-2026-237');
  assert.match(reportOrders.rows[0].reason, /dispatched <= 95%/);
  assert.match(reportOrders.rows[0].reason, /pending stock 25\.00 kg/);

  const reportNull = await db.query(stmt2);
  assert.equal(reportNull.rows.length, 1);
  assert.equal(reportNull.rows[0].sfg_batch_code, 'FG-BC-NULL-OPEN');

  await db.close();
});

test('non-Admin cannot manually close while Admin via assigned_roles can close and reopen, and guard_delivery_challan_write uses 95% strict', async () => {
  const db = await createDb();
  await db.exec(`
    INSERT INTO public.orders (id, job_name, order_qty_kg, status) VALUES
      ('ORD-ROLE', 'Role Guard Order', 1000, 'In Production'),
      ('ORD-CH95', 'Challan 95 Boundary', 1000, 'In Production'),
      ('ORD-CH96', 'Challan 96 Over', 1000, 'In Production');
  `);

  const switchRole = async (uid) => {
    await db.exec('RESET ROLE');
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    await db.query(`SELECT set_config('request.jwt.claim.role', 'authenticated', false)`);
    await db.exec('SET ROLE authenticated');
  };

  // Plant Manager (no Admin) blocked from manual close
  await switchRole('10000000-0000-0000-0000-000000000002');
  await assert.rejects(
    () => db.query(`UPDATE public.orders SET status = 'Completed', close_mode = 'manual', close_reason = 'skip' WHERE id = 'ORD-ROLE'`),
    /Only an Admin can manually close or reopen an order/
  );
  // Plant Manager cannot edit order_close_dispatch_pct setting
  await assert.rejects(
    () => db.query(`UPDATE public.system_settings SET setting_value = '80' WHERE setting_key = 'order_close_dispatch_pct'`),
    /Only an Admin/
  );

  // Store Manager with Admin in assigned_roles CAN close and reopen
  await switchRole('10000000-0000-0000-0000-000000000003');
  await db.query(`UPDATE public.orders SET status = 'Completed', close_mode = 'manual', close_reason = 'Dual admin close' WHERE id = 'ORD-ROLE'`);
  const closed = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-ROLE'`);
  assert.equal(closed.rows[0].status, 'Completed');
  assert.equal(closed.rows[0].close_mode, 'manual');
  await db.query(`UPDATE public.orders SET status = 'In Production', close_mode = NULL WHERE id = 'ORD-ROLE'`);
  const reopened = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-ROLE'`);
  assert.equal(reopened.rows[0].status, 'In Production');
  await db.exec('RESET ROLE');

  // guard_delivery_challan_write: exact 95.0% (950/1000) allows 2nd Sale challan; 95.1% (951/1000) blocks 2nd Sale challan
  await db.query(`
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-95A', 'SIL/DC/26-27/950', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-CH95","items":[{"orderId":"ORD-CH95","quantity":950,"unit":"Kg"}]}')
  `);
  await db.query(`
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-95B', 'SIL/DC/26-27/951', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-CH95","items":[{"orderId":"ORD-CH95","quantity":40,"unit":"Kg"}]}')
  `);

  await db.query(`
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-96A', 'SIL/DC/26-27/960', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-CH96","items":[{"orderId":"ORD-CH96","quantity":951,"unit":"Kg"}]}')
  `);
  await assert.rejects(
    () => db.query(`
      INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
      VALUES ('DC-96B', 'SIL/DC/26-27/961', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-CH96","items":[{"orderId":"ORD-CH96","quantity":10,"unit":"Kg"}]}')
    `),
    /exceeds the close threshold/
  );

  await db.close();
});

test('client/server parity table for NON_PENDING_STOCK_STATUSES, order_pending_stock_kg, and auto-close decisions', async () => {
  const db = await createDb();

  // Parity on status exclusion array
  const sqlStatusesRes = await db.query(`SELECT private.sfg_non_pending_statuses() AS list`);
  assert.deepEqual(sqlStatusesRes.rows[0].list, NON_PENDING_STOCK_STATUSES);

  // Matrix for pending stock + boundary close
  const sfgFixture = [
    { id: 's1', orderId: 'ORD-M', sfgBatchCode: 'SFG-BC-1', status: 'In Stock (WIP)', availableKg: 10 },
    { id: 's2', orderId: 'ORD-M', sfgBatchCode: 'SFG-LOT-ORD-M', status: 'In Stock (WIP)', availableKg: 80 },
    { id: 's3', orderId: 'ORD-M', sfgBatchCode: 'FG-BC-1', status: 'Dispatched', availableKg: 50 },
    { id: 's4', orderId: 'ORD-M', sfgBatchCode: 'FG-BC-2', status: 'Fully Consumed', availableKg: 50 },
    { id: 's5', orderId: 'ORD-M', sfgBatchCode: 'FG-BC-3', status: 'Scrapped', availableKg: 50 },
    { id: 's6', orderId: 'ORD-M', sfgBatchCode: 'FG-BC-4', status: 'Ready for Dispatch', availableKg: 5.5 },
    { id: 's7', orderId: null,    sfgBatchCode: 'FG-BC-ORD-M-NULL', status: 'Ready for Dispatch', availableKg: 25 },
    { id: 's8', orderId: 'ORD-M', sfgBatchCode: 'FG-DUST', status: 'Ready for Dispatch', availableKg: 0.05 }
  ];
  for (const row of sfgFixture) {
    await db.query(
      `INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg) VALUES ($1, $2, $3, $4, $5)`,
      [row.id, row.orderId, row.sfgBatchCode, row.status, row.availableKg]
    );
  }
  const sqlPending = await db.query(`SELECT private.order_pending_stock_kg('ORD-M') AS kg`);
  const jsPending = remainingStockForOrder({ id: 'ORD-M' }, sfgFixture);
  assert.equal(Number(sqlPending.rows[0].kg), 15.5);
  assert.equal(jsPending.pendingKg, 15.5);

  const cases = [
    { id: 'P-950',  qty: 1000, disp: 950,   pending: 0,    expectedStatus: 'Balance Dispatch Pending' },
    { id: 'P-9501', qty: 1000, disp: 950.1, pending: 0,    expectedStatus: 'Completed' },
    { id: 'P-PEND', qty: 1000, disp: 1000,  pending: 1.0,  expectedStatus: 'Balance Dispatch Pending' },
    { id: 'P-DUST', qty: 1000, disp: 960,   pending: 0.05, expectedStatus: 'Completed' }
  ];
  for (const c of cases) {
    await db.query(`INSERT INTO public.orders (id, job_name, order_qty_kg, status) VALUES ($1, $2, $3, 'In Production')`, [c.id, `Job ${c.id}`, c.qty]);
    if (c.pending > 0) {
      await db.query(
        `INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg) VALUES ($1, $2, $3, 'Ready for Dispatch', $4)`,
        [`fg-${c.id}`, c.id, `FG-${c.id}`, c.pending]
      );
    }
    await db.query(
      `INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload) VALUES ($1, $2, 'Sale of Goods', $3::jsonb)`,
      [`DC-${c.id}`, `SIL/DC/${c.id}`, JSON.stringify({ challanNature: 'Sale of Goods', orderId: c.id, items: [{ orderId: c.id, quantity: c.disp, unit: 'Kg' }] })]
    );
    const sqlRow = await db.query(`SELECT status FROM public.orders WHERE id = $1`, [c.id]);
    const jsRes = evaluateOrderAutoClose({
      order: { id: c.id, jobName: `Job ${c.id}`, orderQtyKg: c.qty, status: 'In Production' },
      challans: [{ id: `DC-${c.id}`, orderId: c.id, status: 'Issued', items: [{ quantity: c.disp, unit: 'Kg' }] }],
      sfgGoods: c.pending > 0 ? [{ orderId: c.id, sfgBatchCode: `FG-${c.id}`, status: 'Ready for Dispatch', availableKg: c.pending }] : [],
      settings: { enabled: true, dispatchPct: 95 }
    });
    assert.equal(sqlRow.rows[0].status, c.expectedStatus, `SQL status mismatch for ${c.id}`);
    assert.equal(jsRes.order.status, c.expectedStatus, `JS status mismatch for ${c.id}`);
  }

  // UI checks: OrderManagement removed Complete button and calls promptAdminCloseOrder/promptAdminReopenOrder;
  // ProductionRecordManagement exposes Admin close button wired from App.jsx
  const orderMgmtSrc = fs.readFileSync(new URL('../src/components/OrderManagement.jsx', import.meta.url), 'utf8');
  const prodMgmtSrc = fs.readFileSync(new URL('../src/components/ProductionRecordManagement.jsx', import.meta.url), 'utf8');
  const appSrc = fs.readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(orderMgmtSrc, /handleMarkJobCompleted/);
  assert.match(orderMgmtSrc, /promptAdminCloseOrder/);
  assert.match(orderMgmtSrc, /promptAdminReopenOrder/);
  assert.match(prodMgmtSrc, /data-testid="production-record-admin-close"/);
  assert.match(prodMgmtSrc, /promptAdminCloseOrder/);
  assert.match(appSrc, /onManualCloseOrder=\{handleManualCloseOrder\}/);
  assert.equal(reopenWarningMessage('ORD-1').includes('superseded'), true);

  await db.close();
});
