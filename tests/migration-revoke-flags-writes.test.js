import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const serverChecksSql = fs.readFileSync(
  new URL('../supabase/migrations/20261203100000_production_server_checks.sql', import.meta.url),
  'utf8'
);
const revokeSql = fs.readFileSync(
  new URL('../supabase/migrations/20261203110000_revoke_flags_table_writes.sql', import.meta.url),
  'utf8'
);

async function setupWithSupabaseDefaultGrants() {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE anon NOINHERIT;
    CREATE ROLE authenticated NOINHERIT;
    GRANT USAGE ON SCHEMA public TO anon, authenticated;

    -- Simulate Supabase's default privileges on newly created tables in public
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid
    LANGUAGE sql
    STABLE
    AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    CREATE TABLE IF NOT EXISTS public.users (
      id text PRIMARY KEY,
      auth_user_id uuid,
      role text,
      assigned_roles text[] DEFAULT ARRAY[]::text[]
    );
    INSERT INTO public.users (id, auth_user_id, role) VALUES
      ('USR-ADMIN', '00000000-0000-0000-0000-000000000001', 'Admin'),
      ('USR-OP', '00000000-0000-0000-0000-000000000003', 'Printing Operator');

    CREATE OR REPLACE FUNCTION private.has_role(allowed text[])
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $$
      SELECT EXISTS (
        SELECT 1 FROM public.users u
        WHERE u.auth_user_id = auth.uid()
          AND (u.role = 'Admin' OR u.role = ANY(allowed))
      );
    $$;

    CREATE TABLE IF NOT EXISTS public.system_settings (
      setting_key text PRIMARY KEY,
      setting_value text,
      updated_at timestamptz DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.job_masters (
      id text PRIMARY KEY,
      sku_code text,
      job_name text NOT NULL,
      client_name text NOT NULL,
      printing_process text DEFAULT 'Rotogravure Reverse',
      printing text NOT NULL DEFAULT 'Reverse',
      print_width_mm numeric,
      layers jsonb DEFAULT '[]'::jsonb
    );
    INSERT INTO public.job_masters (id, sku_code, job_name, client_name) VALUES
      ('JM-1', 'SKU-1', 'Test Pouch', 'Client A');

    CREATE TABLE IF NOT EXISTS public.production_records (
      id text PRIMARY KEY,
      order_id text,
      job_master_id text,
      job_code text,
      job_name text NOT NULL,
      client_name text,
      status text DEFAULT 'Filled by Plant Manager',
      gross_production_kg numeric DEFAULT 0,
      net_usable_kg numeric DEFAULT 0,
      total_wastage_kg numeric DEFAULT 0,
      wastage_percentage numeric DEFAULT 0,
      overall_scrap_pct_of_output numeric DEFAULT 0,
      overall_scrap_pct_of_dispatch numeric DEFAULT 0,
      qty_printing numeric DEFAULT 0,
      qty_lamination_l1 numeric DEFAULT 0,
      qty_first_pass_l1 numeric DEFAULT 0,
      qty_second_pass_l2 numeric DEFAULT 0,
      qty_slitting numeric DEFAULT 0,
      qty_pouching numeric DEFAULT 0,
      qty_pouching_pcs numeric DEFAULT 0,
      qty_dispatch numeric DEFAULT 0,
      actual_meters_printed numeric,
      lamination_meters_l1 numeric,
      lamination_meters_l2 numeric,
      slitting_meters numeric,
      pouching_meters numeric,
      printing_waste_meters numeric,
      lamination_waste_meters_l1 numeric,
      lamination_waste_meters_l2 numeric,
      slitting_waste_meters numeric,
      pouching_waste_meters numeric,
      printing_wastage_kg numeric DEFAULT 0,
      printing_plain_setting_wastage_kg numeric DEFAULT 0,
      lamination_plain_substrate_wastage_kg numeric DEFAULT 0,
      lamination_plain_substrate_wastage_l2_kg numeric DEFAULT 0,
      printed_wastage_kg numeric DEFAULT 0,
      laminate_wastage_kg numeric DEFAULT 0,
      trim_wastage_kg numeric DEFAULT 0,
      pouching_scrap_kg numeric DEFAULT 0,
      actual_ink_gsm numeric,
      actual_adhesive_gsm numeric,
      actual_adhesive_gsm_l2 numeric,
      adhesive_consumed_l1_kg numeric DEFAULT 0,
      adhesive_consumed_l2_kg numeric DEFAULT 0,
      zipper_consumed_kg numeric DEFAULT 0,
      print_film_type text,
      print_micron numeric,
      print_width_mm numeric,
      guardrail_warning_reason text,
      film_type_override_reason text,
      materials_list jsonb DEFAULT '[]'::jsonb,
      input_rolls_list jsonb DEFAULT '[]'::jsonb,
      meters_variance jsonb,
      process_logs jsonb DEFAULT '{}'::jsonb
    );

    CREATE TABLE IF NOT EXISTS public.inventory_rolls (
      barcode_id text PRIMARY KEY,
      order_id text,
      net_weight_kg numeric,
      available_weight_kg numeric,
      length_meters numeric,
      metadata jsonb DEFAULT '{}'::jsonb
    );
    CREATE TABLE IF NOT EXISTS public.inventory_ledger_entries (
      id text PRIMARY KEY,
      order_id text,
      production_record_id text,
      entry_kind text,
      barcode text,
      balance_barcode text,
      qty_kg numeric
    );
    CREATE TABLE IF NOT EXISTS public.orders (
      id text PRIMARY KEY,
      job_name text,
      order_qty_kg numeric,
      status text
    );
    CREATE TABLE IF NOT EXISTS public.dispatch_shipments (
      dispatch_id text PRIMARY KEY,
      order_id text,
      job_name text,
      total_net_weight_kg numeric,
      packing_status text
    );
    CREATE TABLE IF NOT EXISTS public.packing_list_consumptions (
      id text PRIMARY KEY,
      order_id text,
      job_name text,
      consumed_kg numeric
    );
  `);

  await db.exec(serverChecksSql);
  return db;
}

test('20261203110000 revokes default write grants on production_record_flags from authenticated while keeping trigger & Admin select working', async () => {
  const db = await setupWithSupabaseDefaultGrants();

  // Reproduce prior state: Supabase default privileges left INSERT granted to authenticated
  const before = await db.query(`
    SELECT
      has_table_privilege('authenticated', 'public.production_record_flags', 'SELECT') AS auth_select,
      has_table_privilege('authenticated', 'public.production_record_flags', 'INSERT') AS auth_insert,
      has_table_privilege('authenticated', 'public.production_record_flags', 'UPDATE') AS auth_update,
      has_table_privilege('authenticated', 'public.production_record_flags', 'DELETE') AS auth_delete
  `);
  assert.equal(before.rows[0].auth_select, true);
  assert.equal(before.rows[0].auth_insert, true);
  assert.equal(before.rows[0].auth_update, true);
  assert.equal(before.rows[0].auth_delete, true);

  // Apply follow-up migration
  await db.exec(revokeSql);

  const after = await db.query(`
    SELECT
      has_table_privilege('anon', 'public.production_record_flags', 'SELECT') AS anon_select,
      has_table_privilege('anon', 'public.production_record_flags', 'INSERT') AS anon_insert,
      has_table_privilege('authenticated', 'public.production_record_flags', 'SELECT') AS auth_select,
      has_table_privilege('authenticated', 'public.production_record_flags', 'INSERT') AS auth_insert,
      has_table_privilege('authenticated', 'public.production_record_flags', 'UPDATE') AS auth_update,
      has_table_privilege('authenticated', 'public.production_record_flags', 'DELETE') AS auth_delete,
      has_table_privilege('authenticated', 'public.production_record_flags', 'TRUNCATE') AS auth_truncate,
      has_table_privilege('authenticated', 'public.production_record_flags', 'REFERENCES') AS auth_refs,
      has_table_privilege('authenticated', 'public.production_record_flags', 'TRIGGER') AS auth_trigger
  `);
  assert.deepEqual(after.rows[0], {
    anon_select: false,
    anon_insert: false,
    auth_select: true,
    auth_insert: false,
    auth_update: false,
    auth_delete: false,
    auth_truncate: false,
    auth_refs: false,
    auth_trigger: false
  });

  // Even as authenticated Operator or Admin, direct table writes fail at the privilege layer before RLS
  await db.query(`BEGIN`);
  await db.query(`SET LOCAL ROLE authenticated`);
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000003', true)`);

  await db.query(`SAVEPOINT sp_op_insert`);
  await assert.rejects(
    db.query(`INSERT INTO public.production_record_flags (record_id) VALUES ('FAKE-1')`),
    /permission denied for table production_record_flags/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT sp_op_insert`);

  // Operator saving a production record still populates flags via the SECURITY DEFINER trigger
  await db.query(`
    INSERT INTO public.production_records (
      id, job_master_id, job_name, client_name, qty_printing,
      actual_meters_printed, net_usable_kg, total_wastage_kg
    ) VALUES (
      'PR-OP-1', 'JM-1', 'Test Pouch', 'Client A', 100,
      NULL, 100, 0
    )
  `);

  // Direct delete by Admin is also blocked by table privileges (trigger owns writes)
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true)`);
  await db.query(`SAVEPOINT sp_admin_delete`);
  await assert.rejects(
    db.query(`DELETE FROM public.production_record_flags WHERE record_id = 'PR-OP-1'`),
    /permission denied for table production_record_flags/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT sp_admin_delete`);

  // Admin can read the flag row written by the trigger
  const adminRead = await db.query(
    `SELECT record_id, is_flagged FROM public.production_record_flags WHERE record_id = 'PR-OP-1'`
  );
  assert.equal(adminRead.rows.length, 1);
  assert.equal(adminRead.rows[0].is_flagged, true);

  await db.query(`ROLLBACK`);
});
