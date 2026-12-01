import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const migrationSql = fs.readFileSync(
  new URL('../supabase/migrations/20261203100000_production_server_checks.sql', import.meta.url),
  'utf8'
);

async function setupDatabase() {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE anon NOINHERIT;
    CREATE ROLE authenticated NOINHERIT;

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
      assigned_roles text[] DEFAULT ARRAY[]::text[],
      active boolean DEFAULT true,
      status text DEFAULT 'Active'
    );

    INSERT INTO public.users (id, auth_user_id, role) VALUES
      ('USR-ADMIN', '00000000-0000-0000-0000-000000000001', 'Admin'),
      ('USR-PM', '00000000-0000-0000-0000-000000000002', 'Plant Manager'),
      ('USR-PRINT-OP', '00000000-0000-0000-0000-000000000003', 'Printing Operator'),
      ('USR-PROD-MGR', '00000000-0000-0000-0000-000000000004', 'Production Manager');

    CREATE OR REPLACE FUNCTION private.app_role()
    RETURNS text
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $$
      SELECT u.role FROM public.users u WHERE u.auth_user_id = auth.uid() LIMIT 1;
    $$;

    CREATE OR REPLACE FUNCTION private.has_role(allowed text[])
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $$
      SELECT private.app_role() = 'Admin' OR private.app_role() = ANY(allowed);
    $$;

    CREATE TABLE IF NOT EXISTS public.system_settings (
      setting_key text PRIMARY KEY,
      setting_value text,
      updated_at timestamptz DEFAULT now()
    );

    INSERT INTO public.system_settings (setting_key, setting_value) VALUES
      ('wastage_allowances', '{"overall": {"defaultPct": 6}, "printing": {"defaultPct": 3, "reversePct": 4.5, "surfacePct": 2.0}, "laminationL1": {"defaultPct": 3}, "laminationL2": {"defaultPct": 3}, "slitting": {"defaultPct": 2.5}, "pouching": {"defaultPct": 3.5}}'),
      ('meters_variance_tolerance_pct', '8');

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

    INSERT INTO public.job_masters (id, sku_code, job_name, client_name, printing_process, printing, print_width_mm, layers) VALUES
      ('JM-REV', 'SKU-REV', 'Reverse Pouch', 'Client A', 'Rotogravure Reverse', 'Reverse', 800, '[{"material":"PET","micron":12},{"material":"LDPE","micron":50}]'::jsonb),
      ('JM-SURF', 'SKU-SURF', 'Surface Wrap', 'Client B', 'Rotogravure Surface', 'Surface', 800, '[{"material":"BOPP","micron":20}]'::jsonb);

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

    -- Legacy pre-migration row to verify idempotent backfill
    INSERT INTO public.production_records (
      id, order_id, job_master_id, job_name, client_name,
      qty_printing, actual_meters_printed, printing_waste_meters,
      printing_wastage_kg, actual_ink_gsm,
      net_usable_kg, total_wastage_kg, print_film_type, print_micron, print_width_mm,
      materials_list
    ) VALUES (
      'PR-BACKFILL', 'ORD-0', 'JM-REV', 'Reverse Pouch', 'Client A',
      98, 7400, 120,
      2, 1.8,
      98, 2, 'PET', 12, 800,
      '[{"category":"Film","filmType":"PET Film","netConsumedQtyKg":100,"gsm":16.8,"widthMm":800}]'::jsonb
    );

    GRANT USAGE ON SCHEMA public, private, auth TO authenticated;
    GRANT SELECT, INSERT, UPDATE ON public.production_records TO authenticated;
    GRANT SELECT ON public.job_masters, public.system_settings TO authenticated;
  `);

  return db;
}

test('PR-3 migration evaluates 20 rules on save without blocking failures and enforces Admin/Plant Manager RLS', async () => {
  const db = await setupDatabase();

  assert.doesNotMatch(migrationSql, /eamstsaqkbeiywfaanhi/);
  assert.doesNotMatch(migrationSql, /DROP TABLE|DROP VIEW|DROP FUNCTION/i);

  // Run twice to verify idempotency and backfill
  await db.exec(migrationSql);
  await db.exec(migrationSql);

  // Direct call verifies evaluate_production_record_flags succeeds with zero PL/pgSQL errors
  await db.query(`SELECT private.evaluate_production_record_flags('PR-BACKFILL')`);

  const backfillRes = await db.query(
    `SELECT record_id, total_rules, failed_count, is_flagged FROM public.production_record_flags WHERE record_id = 'PR-BACKFILL'`
  );
  assert.equal(backfillRes.rows.length, 1);
  assert.equal(backfillRes.rows[0].total_rules, 20);
  assert.equal(backfillRes.rows[0].failed_count, 0);
  assert.equal(backfillRes.rows[0].is_flagged, false);

  // Failed checks NEVER abort/block save on INSERT (test Reverse vs Surface override too)
  await db.query(`
    INSERT INTO public.production_records (
      id, order_id, job_master_id, job_name, client_name,
      qty_printing, printing_wastage_kg, actual_meters_printed, printing_waste_meters,
      actual_ink_gsm, guardrail_warning_reason,
      print_film_type, print_micron, print_width_mm,
      net_usable_kg, total_wastage_kg,
      materials_list, input_rolls_list, meters_variance
    ) VALUES (
      'PR-SURF-FLAGGED', 'ORD-SURF', 'JM-SURF', 'Surface Wrap', 'Client B',
      96, 3.5, 4000, NULL,
      15.0, 'Overrode width guardrail',
      'BOPP', 20, 800,
      96, 3.5,
      '[{"category":"Film","filmType":"PET Film","netConsumedQtyKg":100}]'::jsonb,
      '[{"stage":"Printing","filmType":"PET Film","micron":12,"widthMm":800,"consumedWeightKg":100}]'::jsonb,
      '[{"stage":"printing","entered":4000,"expected":5495,"variancePct":27.2}]'::jsonb
    )
  `);

  const flaggedRow = await db.query(
    `SELECT is_flagged, failed_count, flags FROM public.production_record_flags WHERE record_id = 'PR-SURF-FLAGGED'`
  );
  assert.equal(flaggedRow.rows.length, 1);
  assert.equal(flaggedRow.rows[0].is_flagged, true);
  assert.ok(flaggedRow.rows[0].failed_count >= 5);

  const statusByCode = Object.fromEntries(flaggedRow.rows[0].flags.map((f) => [f.code, f.status]));
  assert.equal(statusByCode.R01, 'fail'); // 3.52% > Surface 2.0%
  assert.equal(statusByCode.R07, 'fail'); // missing printing_waste_meters
  assert.equal(statusByCode.R12, 'fail'); // 4000m diverges from PET 12u 100kg (~7440m)
  assert.equal(statusByCode.R14, 'fail'); // ink GSM 15.0 > 12.0
  assert.equal(statusByCode.R18, 'fail'); // PET consumed instead of BOPP
  assert.equal(statusByCode.R19, 'fail'); // guardrail override warning
  assert.equal(statusByCode.R20, 'fail'); // meters_variance present

  // Updating record clears flags when issues are resolved (trigger re-evaluates AFTER UPDATE)
  await db.query(`
    UPDATE public.production_records
    SET printing_wastage_kg = 1.0,
        printing_waste_meters = 80,
        actual_meters_printed = 6868,
        actual_ink_gsm = 1.5,
        guardrail_warning_reason = NULL,
        meters_variance = NULL,
        net_usable_kg = 98.5,
        total_wastage_kg = 1.0,
        input_rolls_list = '[{"stage":"Printing","filmType":"BOPP Film","micron":20,"widthMm":800,"consumedWeightKg":100}]'::jsonb,
        materials_list = '[{"category":"Film","filmType":"BOPP Film","netConsumedQtyKg":100,"gsm":18.2,"widthMm":800}]'::jsonb
    WHERE id = 'PR-SURF-FLAGGED'
  `);

  const clearedRow = await db.query(
    `SELECT is_flagged, failed_count FROM public.production_record_flags WHERE record_id = 'PR-SURF-FLAGGED'`
  );
  assert.equal(clearedRow.rows[0].failed_count, 0);
  assert.equal(clearedRow.rows[0].is_flagged, false);

  // RLS checks across Admin, Plant Manager, Printing Operator, Production Manager
  await db.query(`BEGIN`);
  await db.query(`SET LOCAL ROLE authenticated`);

  // Admin sees flags
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true)`);
  const adminRead = await db.query(`SELECT record_id FROM public.production_record_flags ORDER BY record_id`);
  assert.equal(adminRead.rows.length, 2);

  // Plant Manager sees flags
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', true)`);
  const pmRead = await db.query(`SELECT record_id FROM public.production_record_flags ORDER BY record_id`);
  assert.equal(pmRead.rows.length, 2);

  // Printing Operator sees ZERO flag rows, cannot directly tamper with flags, yet CAN still save production_records
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000003', true)`);
  const opRead = await db.query(`SELECT record_id FROM public.production_record_flags`);
  assert.equal(opRead.rows.length, 0);

  await db.query(`SAVEPOINT before_op_write_flags`);
  await assert.rejects(
    db.query(`DELETE FROM public.production_record_flags`),
    /permission denied/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT before_op_write_flags`);

  await db.query(`
    INSERT INTO public.production_records (
      id, job_master_id, job_name, client_name, qty_printing, printing_wastage_kg,
      actual_meters_printed, printing_waste_meters, net_usable_kg, total_wastage_kg
    ) VALUES (
      'PR-OP-SAVE', 'JM-REV', 'Reverse Pouch', 'Client A', 90, 10,
      3000, NULL, 90, 10
    )
  `);
  // Still 0 visible flags to Operator
  const opReadAfter = await db.query(`SELECT record_id FROM public.production_record_flags`);
  assert.equal(opReadAfter.rows.length, 0);

  // Production Manager (non-Admin / non-Plant Manager) also sees 0 flags
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000004', true)`);
  const prodMgrRead = await db.query(`SELECT record_id FROM public.production_record_flags`);
  assert.equal(prodMgrRead.rows.length, 0);

  // Admin can now see the flag produced by Operator's save!
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true)`);
  const adminOpCheck = await db.query(
    `SELECT is_flagged, failed_count FROM public.production_record_flags WHERE record_id = 'PR-OP-SAVE'`
  );
  assert.equal(adminOpCheck.rows.length, 1);
  assert.equal(adminOpCheck.rows[0].is_flagged, true);

  await db.query(`ROLLBACK`);
});
