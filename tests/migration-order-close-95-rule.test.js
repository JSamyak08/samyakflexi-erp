import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import {
  NON_PENDING_STOCK_STATUSES,
  ORDER_CLOSE_DISPATCH_PCT,
  evaluateOrderAutoClose,
  normalizeAutoCloseSettings,
  remainingStockForOrder,
  reopenWarningMessage
} from '../src/utils/orderAutoClose.js';
import { REQUIRED_TABLES } from '../scripts/check-prod-schema.mjs';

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
const strictSql = fs.readFileSync(
  new URL('../supabase/migrations/20261205120000_strict_order_matching.sql', import.meta.url),
  'utf8'
);
const manualReportSql = fs.readFileSync(
  new URL('../supabase/manual/20261207_report_orders_not_meeting_new_close_rule.sql', import.meta.url),
  'utf8'
);

function manualReportStatements() {
  return manualReportSql
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s && !s.split(/\r?\n/).every((line) => !line.trim() || line.trim().startsWith('--')));
}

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
  await db.exec(strictSql);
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

  // C4: Deleting the last pending sfg_goods row triggers refresh_order_status_on_sfg_delete and closes order (>95% dispatched)
  await db.exec(`
    INSERT INTO public.orders (id, job_name, order_qty_kg, status) VALUES ('ORD-DEL', 'Delete Stock Close', 1000, 'In Production');
    INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg)
    VALUES ('sfg-del-1', 'ORD-DEL', 'FG-BC-ORDDEL-1', 'Ready for Dispatch', 20);
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-DEL', 'SIL/DC/26-27/999', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-DEL","items":[{"orderId":"ORD-DEL","quantity":960,"unit":"Kg"}]}');
  `);
  const beforeDelete = await db.query(`SELECT status FROM public.orders WHERE id = 'ORD-DEL'`);
  assert.equal(beforeDelete.rows[0].status, 'Balance Dispatch Pending');
  await db.query(`DELETE FROM public.sfg_goods WHERE id = 'sfg-del-1'`);
  const afterDelete = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-DEL'`);
  assert.equal(afterDelete.rows[0].status, 'Completed');
  assert.equal(afterDelete.rows[0].close_mode, 'auto');

  // Manual sticky: never reopened by shipment updates
  await db.query(`SELECT 1`);
  await db.exec(`SELECT private.refresh_order_dispatch_status('ORD-MAN')`);
  const manRow = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-MAN'`);
  assert.equal(manRow.rows[0].status, 'Completed');
  assert.equal(manRow.rows[0].close_mode, 'manual');

  await db.close();
});

test('migration backfills close_dispatched_kg and never reopens existing Completed auto orders, and C6 manual report works pre- and post-migration across all 3 sections', async () => {
  const preReportResults = {};
  const db = await createDb({
    seedPreMigration: async (preDb) => {
      await preDb.exec(`
        INSERT INTO public.orders (id, job_name, order_qty_kg, status, close_mode, closed_by, closed_at)
        VALUES
          ('ORD-2026-237', 'Existing Legacy Auto Close', 1000, 'Completed', 'auto', 'auto-close', now()),
          ('ORD-ZERO-QTY', 'Zero Qty Order', 0, 'Completed', 'auto', 'auto-close', now());
        INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
        VALUES ('DC-237', 'SIL/DC/26-27/237', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-2026-237","items":[{"orderId":"ORD-2026-237","quantity":920,"unit":"Kg"}]}');
        INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg)
        VALUES
          ('sfg-237', 'ORD-2026-237', 'FG-BC-ORD2026237-1', 'Ready for Dispatch', 25),
          ('sfg-null-ob', NULL, 'FG-BC-NULL-OPEN', 'Ready for Dispatch', 18),
          ('sfg-orphan-1', 'ORD-2026-221', 'FG-BC-ORPHAN-1', 'Ready for Dispatch', 120);
      `);
      const [s1, s2, s3] = manualReportStatements();
      preReportResults.s1 = (await preDb.query(s1)).rows;
      preReportResults.s2 = (await preDb.query(s2)).rows;
      preReportResults.s3 = (await preDb.query(s3)).rows;
    }
  });

  // Pre-migration C6 report ran with zero errors and flagged all 3 sections
  assert.equal(preReportResults.s1.length, 2);
  assert.equal(preReportResults.s1[0].order_id, 'ORD-2026-237');
  assert.equal(preReportResults.s2.length, 1);
  assert.equal(preReportResults.s2[0].sfg_batch_code, 'FG-BC-NULL-OPEN');
  assert.equal(preReportResults.s3.length, 1);
  assert.equal(preReportResults.s3[0].order_id, 'ORD-2026-221');

  // Legacy Completed order stayed Completed with backfilled close_dispatched_kg = 920
  const afterMig = await db.query(`SELECT status, close_mode, close_dispatched_kg FROM public.orders WHERE id = 'ORD-2026-237'`);
  assert.equal(afterMig.rows[0].status, 'Completed');
  assert.equal(afterMig.rows[0].close_mode, 'auto');
  assert.equal(Number(afterMig.rows[0].close_dispatched_kg), 920);

  // Even calling refresh explicitly does not reopen it (dispatched 920 has not dropped)
  await db.exec(`SELECT private.refresh_order_dispatch_status('ORD-2026-237')`);
  const afterRefresh = await db.query(`SELECT status FROM public.orders WHERE id = 'ORD-2026-237'`);
  assert.equal(afterRefresh.rows[0].status, 'Completed');

  // Post-migration C6 report: ORD-2026-237 stays Completed (dispatched 920 > 0) and is flagged;
  // ORD-ZERO-QTY had 0 strict dispatch, so Item 1 reopens it cleanly to In Production (close_dispatched_kg NULL).
  const reopenedZero = await db.query(`SELECT status, close_mode, close_dispatched_kg FROM public.orders WHERE id = 'ORD-ZERO-QTY'`);
  assert.equal(reopenedZero.rows[0].status, 'In Production');
  assert.equal(reopenedZero.rows[0].close_mode, null);
  assert.equal(reopenedZero.rows[0].close_dispatched_kg, null);

  const [stmt1, stmt2, stmt3] = manualReportStatements();
  assert.ok(stmt1 && stmt2 && stmt3);
  const reportOrders = await db.query(stmt1);
  assert.equal(reportOrders.rows.length, 1);
  const r237 = reportOrders.rows.find((r) => r.order_id === 'ORD-2026-237');
  assert.match(r237.reason, /dispatched <= 95%/);
  assert.match(r237.reason, /pending stock 25\.00 kg/);

  const reportNull = await db.query(stmt2);
  assert.equal(reportNull.rows.length, 1);
  assert.equal(reportNull.rows[0].sfg_batch_code, 'FG-BC-NULL-OPEN');

  const reportOrphan = await db.query(stmt3);
  assert.equal(reportOrphan.rows.length, 1);
  assert.equal(reportOrphan.rows[0].order_id, 'ORD-2026-221');
  assert.equal(Number(reportOrphan.rows[0].pending_kg), 120);

  await db.close();
});

test('non-Admin cannot manually close while Admin via assigned_roles can close and reopen, and guard_delivery_challan_write uses 95% strict', async () => {
  const db = await createDb();
  await db.exec(`
    INSERT INTO public.orders (id, job_name, order_qty_kg, status) VALUES
      ('ORD-ROLE', 'Role Guard Order', 1000, 'In Production'),
      ('ORD-CH95', 'Challan 95 Boundary', 1000, 'In Production'),
      ('ORD-CH96', 'Challan 96 Over', 1000, 'In Production'),
      ('ORD-ZQTY', 'Zero Qty Challan', 0, 'In Production');
    INSERT INTO public.system_settings (setting_key, setting_value) VALUES
      ('order_auto_close_enabled', 'true'),
      ('order_close_tolerance_pct', '10')
    ON CONFLICT (setting_key) DO NOTHING;
  `);

  const resetRole = async () => {
    await db.exec('RESET ROLE');
    await db.query(`SELECT set_config('request.jwt.claim.sub', '', false)`);
    await db.query(`SELECT set_config('request.jwt.claim.role', '', false)`);
  };
  const switchRole = async (uid) => {
    await resetRole();
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    await db.query(`SELECT set_config('request.jwt.claim.role', 'authenticated', false)`);
    await db.exec('SET ROLE authenticated');
  };

  // Plant Manager (no Admin) blocked from manual close, settings writes (C5), and internal RPCs (C14)
  await switchRole('10000000-0000-0000-0000-000000000002');
  await assert.rejects(
    () => db.query(`UPDATE public.orders SET status = 'Completed', close_mode = 'manual', close_reason = 'skip' WHERE id = 'ORD-ROLE'`),
    /Only an Admin can manually close or reopen an order/
  );
  // C5: Plant Manager blocked on INSERT, UPDATE, DELETE for all 3 order close settings keys
  for (const key of ['order_close_dispatch_pct', 'order_auto_close_enabled', 'order_close_tolerance_pct']) {
    await assert.rejects(
      () => db.query(`UPDATE public.system_settings SET setting_value = '80' WHERE setting_key = $1`, [key]),
      /Only an Admin can edit order close settings/
    );
    await assert.rejects(
      () => db.query(`DELETE FROM public.system_settings WHERE setting_key = $1`, [key]),
      /Only an Admin can edit order close settings/
    );
    await resetRole();
    await db.query(`DELETE FROM public.system_settings WHERE setting_key = $1`, [key]);
    await switchRole('10000000-0000-0000-0000-000000000002');
    await assert.rejects(
      () => db.query(`INSERT INTO public.system_settings (setting_key, setting_value) VALUES ($1, '95')`, [key]),
      /Only an Admin can edit order close settings/
    );
    await resetRole();
    await db.query(`INSERT INTO public.system_settings (setting_key, setting_value) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [
      key,
      key === 'order_auto_close_enabled' ? 'true' : (key === 'order_close_dispatch_pct' ? '95' : '10')
    ]);
    await switchRole('10000000-0000-0000-0000-000000000002');
  }
  // C14: authenticated cannot call private.order_pending_stock_kg or private.order_close_dispatch_pct directly
  await assert.rejects(
    () => db.query(`SELECT private.order_pending_stock_kg('ORD-ROLE')`),
    /permission denied/
  );
  await assert.rejects(
    () => db.query(`SELECT private.order_close_dispatch_pct()`),
    /permission denied/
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

  // C16: order_qty_kg <= 0 gets its own distinct error message
  await db.query(`
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-ZQ1', 'SIL/DC/26-27/970', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-ZQTY","items":[{"orderId":"ORD-ZQTY","quantity":10,"unit":"Kg"}]}')
  `);
  await assert.rejects(
    () => db.query(`
      INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
      VALUES ('DC-ZQ2', 'SIL/DC/26-27/971', 'Sale of Goods', '{"challanNature":"Sale of Goods","orderId":"ORD-ZQTY","items":[{"orderId":"ORD-ZQTY","quantity":5,"unit":"Kg"}]}')
    `),
    /Order quantity is missing, so a second Sale of Goods challan is not issued\./
  );

  await db.close();
});

test('client/server parity table for C7 clamp, C8 stock rules, C10/C11/C12/C17 UI guards, and C19 237/276 strict match', async () => {
  const db = await createDb();

  // C7 SQL vs JS setting clamp parity
  for (const [raw, expected] of [['0', 95], ['120', 100], ['40', 50], ['abc', 95], ['1e2', 100]]) {
    await db.query(
      `INSERT INTO public.system_settings (setting_key, setting_value) VALUES ('order_close_dispatch_pct', $1)
       ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
      [raw]
    );
    const sqlPct = await db.query(`SELECT private.order_close_dispatch_pct()::numeric AS pct`);
    const jsPct = normalizeAutoCloseSettings({ order_close_dispatch_pct: raw }).dispatchPct;
    assert.equal(Number(sqlPct.rows[0].pct), expected, `SQL pct mismatch for '${raw}'`);
    assert.equal(jsPct, expected, `JS pct mismatch for '${raw}'`);
  }
  await db.query(`UPDATE public.system_settings SET setting_value = '95' WHERE setting_key = 'order_close_dispatch_pct'`);

  // C8 Parity on status exclusion array + NULL available_kg + case-insensitive status + padded order_id
  const sqlStatusesRes = await db.query(`SELECT private.sfg_non_pending_statuses() AS list`);
  assert.deepEqual(sqlStatusesRes.rows[0].list, NON_PENDING_STOCK_STATUSES);

  const sfgFixture = [
    { id: 's1', orderId: 'ORD-M', sfgBatchCode: 'SFG-BC-1', status: 'In Stock (WIP)', availableKg: 10 },
    { id: 's2', orderId: 'ORD-M', sfgBatchCode: 'SFG-LOT-ORD-M', status: 'In Stock (WIP)', availableKg: 80 },
    { id: 's3', orderId: 'ORD-M', sfgBatchCode: 'FG-BC-1', status: 'DISPATCHED', availableKg: 50 },
    { id: 's4', orderId: 'ORD-M', sfgBatchCode: 'FG-BC-2', status: '  fully consumed  ', availableKg: 50 },
    { id: 's5', orderId: 'ORD-M', sfgBatchCode: 'FG-BC-3', status: 'Scrapped', availableKg: 50 },
    { id: 's6', orderId: ' ORD-M ', sfgBatchCode: 'FG-BC-4', status: 'Ready for Dispatch', availableKg: null, totalNetKg: 10, consumedKg: 4.5 },
    { id: 's7', orderId: null, sfgBatchCode: 'FG-BC-ORD-M-NULL', status: 'Ready for Dispatch', availableKg: 25 },
    { id: 's8', orderId: 'ORD-M', sfgBatchCode: 'FG-DUST', status: 'Ready for Dispatch', availableKg: 0.05 }
  ];
  for (const row of sfgFixture) {
    await db.query(
      `INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg, total_net_kg, consumed_kg) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [row.id, row.orderId, row.sfgBatchCode, row.status, row.availableKg, row.totalNetKg ?? null, row.consumedKg ?? null]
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

  // C19: With close95Sql + strictSql layered, 237/276 same job_name does NOT auto-close 276 from 237 shipments
  await db.exec(`
    INSERT INTO public.orders (id, job_name, order_qty_kg, status) VALUES
      ('ORD-2026-237', 'Chocovalley Double Dairy Inner', 2500, 'In Production'),
      ('ORD-2026-276', 'Chocovalley Double Dairy Inner', 1000, 'In Production');
    INSERT INTO public.dispatch_shipments (id, dispatch_id, order_id, job_name, packing_status, total_net_weight_kg, items)
    VALUES ('PL-237-C19', 'PL-237-C19', 'ORD-2026-237', 'Chocovalley Double Dairy Inner', 'Finalised', 2785.55,
      '[{"barcodeId":"FG-237-1","jobName":"Chocovalley Double Dairy Inner","netWeightKg":2785.55}]'::jsonb);
  `);
  await db.exec(`SELECT private.refresh_order_dispatch_status('ORD-2026-276')`);
  const d276 = await db.query(`SELECT private.order_dispatched_kg('ORD-2026-276', 'Chocovalley Double Dairy Inner') AS kg`);
  const r276 = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-2026-276'`);
  assert.equal(Number(d276.rows[0].kg), 0);
  assert.equal(r276.rows[0].status, 'In Production');
  assert.equal(r276.rows[0].close_mode, null);

  // UI checks (C10, C11, C12, C17)
  const orderMgmtSrc = fs.readFileSync(new URL('../src/components/OrderManagement.jsx', import.meta.url), 'utf8');
  const prodMgmtSrc = fs.readFileSync(new URL('../src/components/ProductionRecordManagement.jsx', import.meta.url), 'utf8');
  const dispatchMgmtSrc = fs.readFileSync(new URL('../src/components/DispatchManagement.jsx', import.meta.url), 'utf8');
  const appSrc = fs.readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(orderMgmtSrc, /handleMarkJobCompleted/);
  assert.match(orderMgmtSrc, /canShowAdminClose\(order, currentUser\)/);
  assert.match(orderMgmtSrc, /promptAdminCloseOrder/);
  assert.match(orderMgmtSrc, /promptAdminReopenOrder/);
  assert.match(orderMgmtSrc, /The current job summary will be marked superseded\./);
  assert.match(prodMgmtSrc, /data-testid="production-record-admin-close"/);
  assert.match(prodMgmtSrc, /canShowAdminClose\(ord, currentUser\)/);
  assert.match(prodMgmtSrc, /promptAdminCloseOrder/);
  assert.match(dispatchMgmtSrc, new RegExp(`dispatchPct:\\s*ORDER_CLOSE_DISPATCH_PCT`));
  assert.equal(ORDER_CLOSE_DISPATCH_PCT, 95);
  assert.match(appSrc, /onManualCloseOrder=\{handleManualCloseOrder\}/);
  assert.equal(reopenWarningMessage('ORD-1').includes('superseded'), true);

  // Item 6: onUpdateJobMaster must not be passed twice to ProductionRecordManagement
  const prmBlock = appSrc.slice(
    appSrc.indexOf('<ProductionRecordManagement'),
    appSrc.indexOf('/>', appSrc.indexOf('<ProductionRecordManagement'))
  );
  assert.equal(prmBlock.match(/onUpdateJobMaster=\{handleUpdateJobMaster\}/g)?.length, 1);

  // Item 7: check-prod-schema verifies orders.close_dispatched_kg with 20261207100000 migrationHint
  assert.ok(REQUIRED_TABLES.orders.columns.includes('close_dispatched_kg'));
  assert.equal(REQUIRED_TABLES.orders.migrationHint.close_dispatched_kg, '20261207100000_order_close_95_rule.sql');

  await db.close();
});

test('Item 1: auto-closed order with 0 strict dispatch (recorded NULL or 0) reopens after migration + refresh while manual stays Completed', async () => {
  const db = await createDb({
    seedPreMigration: async (preDb) => {
      await preDb.exec(`
        INSERT INTO public.orders (id, job_name, order_qty_kg, status, close_mode, closed_by, closed_at) VALUES
          ('ORD-2026-237', 'Chocovalley Double Dairy Inner', 2500, 'Completed', 'auto', 'auto-close', now()),
          ('ORD-2026-276', 'Chocovalley Double Dairy Inner', 1000, 'Completed', 'auto', 'auto-close', now()),
          ('ORD-MANUAL-0', 'Manual Zero Dispatch', 1000, 'Completed', 'manual', 'admin', now());
        INSERT INTO public.dispatch_shipments (id, dispatch_id, order_id, job_name, packing_status, total_net_weight_kg, items)
        VALUES ('PL-237', 'PL-237', 'ORD-2026-237', 'Chocovalley Double Dairy Inner', 'Finalised', 2785.55,
          '[{"orderId":"ORD-2026-237","netWeightKg":2785.55}]'::jsonb);
        INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
        VALUES ('DC-237', 'SIL/DC/26-27/237', 'Sale of Goods',
          '{"challanNature":"Sale of Goods","orderId":"ORD-2026-237","jobName":"Chocovalley Double Dairy Inner","linkedPackingListIds":["PL-237"],"items":[{"orderId":"ORD-2026-237","quantity":2785.55,"unit":"Kg"}]}'::jsonb);
      `);
    }
  });

  // Backfill + refresh reopened ORD-2026-276 (0 strict dispatch, recorded NULL) and kept manual close & 237 untouched
  await db.exec(`SELECT private.refresh_order_dispatch_status('ORD-2026-276')`);
  const res276 = await db.query(`SELECT status, close_mode, close_dispatched_kg FROM public.orders WHERE id = 'ORD-2026-276'`);
  assert.equal(res276.rows[0].status, 'In Production');
  assert.equal(res276.rows[0].close_mode, null);
  assert.equal(res276.rows[0].close_dispatched_kg, null);

  const res237 = await db.query(`SELECT status, close_mode, close_dispatched_kg FROM public.orders WHERE id = 'ORD-2026-237'`);
  assert.equal(res237.rows[0].status, 'Completed');
  assert.equal(res237.rows[0].close_mode, 'auto');
  assert.equal(Number(res237.rows[0].close_dispatched_kg), 2785.55);

  await db.exec(`SELECT private.refresh_order_dispatch_status('ORD-MANUAL-0')`);
  const resMan = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-MANUAL-0'`);
  assert.equal(resMan.rows[0].status, 'Completed');
  assert.equal(resMan.rows[0].close_mode, 'manual');

  // Also test auto-closed order with close_dispatched_kg = 0 and partial dispatch (50%) -> reopens to Balance Dispatch Pending with NULL close_dispatched_kg
  await db.exec(`
    INSERT INTO public.orders (id, job_name, order_qty_kg, status, close_mode, close_dispatched_kg)
    VALUES ('ORD-ZERO-REC', 'Zero Recorded Auto', 1000, 'Completed', 'auto', 0);
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-ZR', 'SIL/DC/26-27/888', 'Sale of Goods',
      '{"challanNature":"Sale of Goods","orderId":"ORD-ZERO-REC","items":[{"orderId":"ORD-ZERO-REC","quantity":500,"unit":"Kg"}]}'::jsonb);
  `);
  const resZr = await db.query(`SELECT status, close_mode, close_dispatched_kg FROM public.orders WHERE id = 'ORD-ZERO-REC'`);
  assert.equal(resZr.rows[0].status, 'Balance Dispatch Pending');
  assert.equal(resZr.rows[0].close_mode, null);
  assert.equal(resZr.rows[0].close_dispatched_kg, null);

  await db.close();
});

test('Item 3 & 8: SET ROLE authenticated with blank sub enforces guard_order_close_dispatch_pct, and order_pending_stock_kg / triggers / report match clean_order_id parity', async () => {
  const db = await createDb();
  await db.exec(`
    INSERT INTO public.orders (id, job_name, order_qty_kg, status)
    VALUES ('ORD-X', 'Parity Job', 1000, 'In Production');
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-X', 'SIL/DC/26-27/777', 'Sale of Goods',
      '{"challanNature":"Sale of Goods","orderId":"ORD-X","items":[{"orderId":"ORD-X","quantity":980,"unit":"Kg"}]}'::jsonb);
  `);

  // Completed at 98% initially (no stock)
  let rowX = await db.query(`SELECT status FROM public.orders WHERE id = 'ORD-X'`);
  assert.equal(rowX.rows[0].status, 'Completed');

  // Insert sfg_goods using padded lowercase + PR- prefixed order_id: SQL pending, trigger, report, and JS all match cleanly
  await db.exec(`
    INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg) VALUES
      ('sfg-x-1', ' ord-x ', 'FG-BC-ORDX-1', 'Ready for Dispatch', 20),
      ('sfg-x-2', 'PR-ORD-x', 'FG-BC-ORDX-2', 'In Stock', 15);
  `);
  const pendingSql = await db.query(`SELECT private.order_pending_stock_kg('ORD-X') AS kg, private.order_pending_stock_kg(' pr-ord-x ') AS kg_pref`);
  assert.equal(Number(pendingSql.rows[0].kg), 35);
  assert.equal(Number(pendingSql.rows[0].kg_pref), 35);

  const sfgFixtures = [
    { id: 'sfg-x-1', orderId: ' ord-x ', sfgBatchCode: 'FG-BC-ORDX-1', status: 'Ready for Dispatch', availableKg: 20 },
    { id: 'sfg-x-2', orderId: 'PR-ORD-x', sfgBatchCode: 'FG-BC-ORDX-2', status: 'In Stock', availableKg: 15 }
  ];
  assert.equal(remainingStockForOrder({ id: 'ORD-X' }, sfgFixtures).pendingKg, 35);

  // Clean one row and change status on second via statement trigger -> closes ORD-X cleanly once both clear
  await db.exec(`UPDATE public.sfg_goods SET status = 'Dispatched', available_kg = 0 WHERE id IN ('sfg-x-1', 'sfg-x-2')`);
  rowX = await db.query(`SELECT status FROM public.orders WHERE id = 'ORD-X'`);
  assert.equal(rowX.rows[0].status, 'Completed');

  // Re-insert open PR-ORD-x stock on an auto-closed order with 96% recorded dispatch to verify report Section 1
  // flags it cleanly as pending 15.00 kg (and NOT as a Section 3 orphan)
  await db.exec(`
    INSERT INTO public.orders (id, job_name, order_qty_kg, status)
    VALUES ('ORD-X-RPT', 'Parity Report Job', 1000, 'In Production');
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-X-RPT', 'SIL/DC/26-27/778', 'Sale of Goods',
      '{"challanNature":"Sale of Goods","orderId":"ORD-X-RPT","items":[{"orderId":"ORD-X-RPT","quantity":960,"unit":"Kg"}]}'::jsonb);
    INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg)
    VALUES ('sfg-xrpt', 'PR-ord-x-rpt', 'FG-BC-XRPT-1', 'Ready for Dispatch', 15);
  `);
  const [stmt1, , stmt3] = manualReportStatements();
  const s1 = await db.query(stmt1);
  assert.match(s1.rows.find((r) => r.order_id === 'ORD-X-RPT')?.reason || '', /pending stock 15\.00 kg/);
  const s3 = await db.query(stmt3);
  assert.equal(s3.rows.some((r) => r.id === 'sfg-xrpt'), false);

  // Item 3: SET ROLE authenticated with blank request.jwt.claim.sub still enforces 42501 on order_close_dispatch_pct
  await db.exec('RESET ROLE');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '', false)`);
  await db.query(`SELECT set_config('request.jwt.claim.role', '', false)`);
  await db.exec('SET ROLE authenticated');
  await assert.rejects(
    () => db.query(`UPDATE public.system_settings SET setting_value = '90' WHERE setting_key = 'order_close_dispatch_pct'`),
    (err) => err?.code === '42501'
  );

  // Observable statement-trigger mapping on sfg_goods (' ord-y ' -> 'ORD-Y'):
  // Insert open stock BEFORE 98% challan so ORD-Y starts not Completed, then clear it via UPDATE only.
  await db.exec('RESET ROLE');
  await db.exec(`
    INSERT INTO public.orders (id, job_name, order_qty_kg, status)
    VALUES ('ORD-Y', 'Trigger Observable Job', 1000, 'In Production');
    INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg)
    VALUES ('sfg-y-1', ' ord-y ', 'FG-BC-ORDY-1', 'Ready for Dispatch', 20);
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-Y', 'SIL/DC/26-27/779', 'Sale of Goods',
      '{"challanNature":"Sale of Goods","orderId":"ORD-Y","items":[{"orderId":"ORD-Y","quantity":980,"unit":"Kg"}]}'::jsonb);
  `);
  let rowY = await db.query(`SELECT status, close_mode FROM public.orders WHERE id = 'ORD-Y'`);
  assert.notEqual(rowY.rows[0].status, 'Completed');
  assert.equal(rowY.rows[0].status, 'Balance Dispatch Pending');

  await db.exec(`UPDATE public.sfg_goods SET status = 'Dispatched', available_kg = 0 WHERE id = 'sfg-y-1'`);
  rowY = await db.query(`SELECT status, close_mode, close_dispatched_kg FROM public.orders WHERE id = 'ORD-Y'`);
  assert.equal(rowY.rows[0].status, 'Completed');
  assert.equal(rowY.rows[0].close_mode, 'auto');
  assert.equal(Number(rowY.rows[0].close_dispatched_kg), 980);

  await db.close();
});

test('0.01 kg rounding tolerance prevents reopening an auto-closed order when strict dispatch is 999.996 vs close_dispatched_kg 1000.00', async () => {
  const db = await createDb();
  await db.exec(`
    INSERT INTO public.orders (id, job_name, order_qty_kg, status)
    VALUES ('ORD-ROUND', 'Rounding Tolerance Job', 1000, 'In Production');
    INSERT INTO public.delivery_challans (id, challan_no, challan_nature, payload)
    VALUES ('DC-ROUND', 'SIL/DC/26-27/899', 'Sale of Goods',
      '{"challanNature":"Sale of Goods","orderId":"ORD-ROUND","items":[{"orderId":"ORD-ROUND","quantity":999.996,"unit":"Kg"}]}'::jsonb);
    UPDATE public.orders
       SET status = 'Completed',
           close_mode = 'auto',
           close_dispatched_kg = 1000.00
     WHERE id = 'ORD-ROUND';
    INSERT INTO public.sfg_goods (id, order_id, sfg_batch_code, status, available_kg)
    VALUES ('sfg-round', 'ORD-ROUND', 'FG-BC-ROUND-1', 'Ready for Dispatch', 10);
  `);
  await db.exec(`SELECT private.refresh_order_dispatch_status('ORD-ROUND')`);
  const res = await db.query(`SELECT status, close_mode, close_dispatched_kg FROM public.orders WHERE id = 'ORD-ROUND'`);
  assert.equal(res.rows[0].status, 'Completed');
  assert.equal(res.rows[0].close_mode, 'auto');
  assert.equal(Number(res.rows[0].close_dispatched_kg), 1000);
  await db.close();
});
