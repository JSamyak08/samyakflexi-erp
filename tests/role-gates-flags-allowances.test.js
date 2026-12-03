import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { canSeeWastageAllowances, WASTAGE_ALLOWANCES_SETTING } from '../src/utils/wastageAllowances.js';
import { canSeeServerCheckFlags } from '../src/utils/serverValidationRules.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('App.jsx imports fetchAuditLogsFromSupabase for handleProductionRecordCorrected and modal uses LockIcon alias', () => {
  const appSrc = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8');
  const modalSrc = fs.readFileSync(path.join(root, 'src/components/ProductionRecordCorrectionModal.jsx'), 'utf8');

  assert.match(
    appSrc,
    /import\s*\{[^}]*\bfetchAuditLogsFromSupabase\b[^}]*\}\s*from\s*['"]\.\/services\/auditLogger['"]/
  );
  assert.match(appSrc, /handleProductionRecordCorrected[\s\S]*?fetchAuditLogsFromSupabase\(/);

  assert.match(modalSrc, /import\s*\{[^}]*\bLock as LockIcon\b[^}]*\}\s*from\s*['"]lucide-react['"]/);
  assert.match(modalSrc, /<LockIcon\b/);
  assert.equal(/<Lock[\s/>]/.test(modalSrc), false);
});

test('Admin, Plant Manager, and Production Manager see wastage allowances and server check flags; operators and Store do not', () => {
  assert.equal(canSeeWastageAllowances({ role: 'Admin' }), true);
  assert.equal(canSeeWastageAllowances({ role: 'Plant Manager' }), true);
  assert.equal(canSeeWastageAllowances({ role: 'Production Manager' }), true);
  assert.equal(canSeeWastageAllowances({ role: 'Printing Operator' }), false);
  assert.equal(canSeeWastageAllowances({ role: 'Shop Floor Operator' }), false);
  assert.equal(canSeeWastageAllowances({ role: 'Lamination Operator' }), false);
  assert.equal(canSeeWastageAllowances({ role: 'Store Manager' }), false);
  assert.equal(canSeeWastageAllowances(null), false);

  assert.equal(canSeeServerCheckFlags({ role: 'Admin' }), true);
  assert.equal(canSeeServerCheckFlags({ role: 'Plant Manager' }), true);
  assert.equal(canSeeServerCheckFlags({ role: 'Production Manager' }), true);
  assert.equal(canSeeServerCheckFlags({ role: 'Printing Operator' }), false);
  assert.equal(canSeeServerCheckFlags({ role: 'Shop Floor Operator' }), false);
  assert.equal(canSeeServerCheckFlags({ role: 'Store Manager' }), false);
  assert.equal(canSeeServerCheckFlags(null), false);
});

test('Migration 20261204120000 widens production_record_flags to Production Manager and restricts wastage_allowances to Admin & Plant Manager', async () => {
  const mAllowances = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261202100000_wastage_allowances_and_job_printing.sql'),
    'utf8'
  );
  const mFlags = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261203100000_production_server_checks.sql'),
    'utf8'
  );
  const mRevoke = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261203110000_revoke_flags_table_writes.sql'),
    'utf8'
  );
  const mRoleGates = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261204120000_role_gates_flags_and_allowances.sql'),
    'utf8'
  );

  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE anon NOINHERIT;
    CREATE ROLE authenticated NOINHERIT;
    GRANT USAGE ON SCHEMA public TO anon, authenticated;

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

    INSERT INTO public.users (id, auth_user_id, role, assigned_roles) VALUES
      ('USR-ADMIN', '00000000-0000-0000-0000-000000000001', 'Admin', ARRAY['Admin']),
      ('USR-PLANT', '00000000-0000-0000-0000-000000000002', 'Plant Manager', ARRAY['Plant Manager']),
      ('USR-PROD',  '00000000-0000-0000-0000-000000000003', 'Production Manager', ARRAY['Production Manager']),
      ('USR-OP',    '00000000-0000-0000-0000-000000000004', 'Printing Operator', ARRAY['Printing Operator']);

    CREATE OR REPLACE FUNCTION private.app_role()
    RETURNS text
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $$
      SELECT u.role FROM public.users u WHERE u.auth_user_id = auth.uid() LIMIT 1;
    $$;

    CREATE OR REPLACE FUNCTION private.app_roles()
    RETURNS text[]
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $$
      SELECT COALESCE((SELECT u.assigned_roles FROM public.users u WHERE u.auth_user_id = auth.uid() LIMIT 1), ARRAY[]::text[]);
    $$;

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
          AND (u.role = 'Admin' OR u.role = ANY(allowed) OR u.assigned_roles && allowed)
      );
    $$;

    CREATE OR REPLACE FUNCTION private.can_any(mods text[])
    RETURNS boolean
    LANGUAGE sql
    STABLE
    AS $$ SELECT true; $$;

    CREATE TABLE IF NOT EXISTS public.system_settings (
      setting_key text PRIMARY KEY,
      setting_value text,
      updated_at timestamptz DEFAULT now()
    );
    ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.system_settings TO authenticated;

    CREATE TABLE IF NOT EXISTS public.job_masters (
      id text PRIMARY KEY,
      job_code text,
      sku_code text,
      job_name text NOT NULL,
      client_name text NOT NULL,
      printing_process text DEFAULT 'Rotogravure Reverse',
      printing text DEFAULT 'Reverse',
      print_width_mm numeric,
      width_mm numeric,
      film_type text,
      layers jsonb DEFAULT '[]'::jsonb
    );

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
      total_production_qty_kg numeric DEFAULT 0,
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
      ink_consumed_kg numeric DEFAULT 0,
      actual_ink_gsm numeric,
      actual_dry_ink_gsm numeric,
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
      guardrail_warnings jsonb DEFAULT '[]'::jsonb,
      film_override boolean DEFAULT false,
      materials_list jsonb DEFAULT '[]'::jsonb,
      input_rolls_list jsonb DEFAULT '[]'::jsonb,
      created_balance_rolls jsonb DEFAULT '[]'::jsonb,
      meters_variance jsonb,
      process_logs jsonb DEFAULT '{}'::jsonb
    );
  `);

  await db.exec(mAllowances);
  await db.exec(`
    DROP POLICY IF EXISTS settings_select_authenticated ON public.system_settings;
    CREATE POLICY settings_select_authenticated
      ON public.system_settings
      FOR SELECT
      TO authenticated
      USING (private.can_read_setting(setting_key));
  `);
  await db.exec(mFlags);
  await db.exec(mRevoke);
  // Apply new migration twice to confirm idempotency
  await db.exec(mRoleGates);
  await db.exec(mRoleGates);

  await db.exec(`
    GRANT USAGE ON SCHEMA public, private, auth TO authenticated;
    GRANT SELECT ON public.job_masters, public.system_settings TO authenticated;
  `);

  await db.query(`
    INSERT INTO public.production_records (id, order_id, job_name, qty_printing, actual_meters_printed, printing_waste_meters)
    VALUES ('PR-GATE-1', 'ORD-G1', 'Gate Check Job', 100, 0, 50)
  `);
  await db.query(`SELECT private.evaluate_production_record_flags('PR-GATE-1')`);

  const readAs = async (uid) => {
    await db.query('BEGIN');
    await db.query('SET LOCAL ROLE authenticated');
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [uid]);
    const flags = await db.query(`SELECT record_id FROM public.production_record_flags WHERE record_id = 'PR-GATE-1'`);
    const allow = await db.query(`SELECT setting_key FROM public.system_settings WHERE setting_key = $1`, [WASTAGE_ALLOWANCES_SETTING]);
    await db.query('ROLLBACK');
    return { flags: flags.rows.length, allow: allow.rows.length };
  };

  assert.deepEqual(await readAs('00000000-0000-0000-0000-000000000001'), { flags: 1, allow: 1 }, 'Admin sees both');
  assert.deepEqual(await readAs('00000000-0000-0000-0000-000000000002'), { flags: 1, allow: 1 }, 'Plant Manager sees both');
  assert.deepEqual(await readAs('00000000-0000-0000-0000-000000000003'), { flags: 1, allow: 0 }, 'Historical 20261204120000 restricted allowances');
  assert.deepEqual(await readAs('00000000-0000-0000-0000-000000000004'), { flags: 0, allow: 0 }, 'Operator sees neither');

  // Applying the L-2 can_read_setting update restores wastage_allowances to Production Manager while keeping operators blocked
  const mL2Followup = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261206110000_lamination_l2_followups.sql'),
    'utf8'
  );
  const sec3Start = mL2Followup.indexOf('-- 3. Restore Production Manager');
  const sec3End = mL2Followup.indexOf('-- 4. Admin-only write guard');
  assert.ok(sec3Start !== -1 && sec3End !== -1);
  await db.exec(mL2Followup.slice(sec3Start, sec3End));

  assert.deepEqual(await readAs('00000000-0000-0000-0000-000000000003'), { flags: 1, allow: 1 }, 'Production Manager sees flags and allowances after L-2');
  assert.deepEqual(await readAs('00000000-0000-0000-0000-000000000004'), { flags: 0, allow: 0 }, 'Operator still sees neither');
});

test('WastageAllowancesSettings hidden panel does not label non-viewer roles as operator accounts', () => {
  const settingsSrc = fs.readFileSync(path.join(root, 'src/components/WastageAllowancesSettings.jsx'), 'utf8');
  assert.equal(/operator accounts/i.test(settingsSrc), false);
  assert.match(settingsSrc, /restricted to Admin, Plant Manager, and Production Manager/i);
});
