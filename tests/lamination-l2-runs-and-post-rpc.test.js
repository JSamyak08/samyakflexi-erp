import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { PGlite } from '@electric-sql/pglite';

await register(new URL('../scripts/resolve-js-hook.mjs', import.meta.url));

const {
  DEFAULT_LAMINATION_ADHESIVE_SETTINGS,
  buildPostLaminationFromConsumeLog,
  canSeeStoreAdhesiveNotices,
  computeAdhesiveGsmVarianceWarning,
  computeLaminationEnteredAndComputedGsm,
  normalizeLaminationAdhesiveSettings,
  resolveAdhesiveInventoryItems,
} = await import('../src/services/postLaminationConsumption.js');

const root = path.resolve(import.meta.dirname, '..');
const lamL2Sql = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261206100000_lamination_runs_and_post_rpc.sql'),
  'utf8'
);
const lamL2FollowupSql = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261206110000_lamination_l2_followups.sql'),
  'utf8'
);
const lamL2LeftoversSql = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261206120000_lamination_l2_leftovers.sql'),
  'utf8'
);
const lamL2MassCeilingSql = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261206121000_lamination_mass_ceiling.sql'),
  'utf8'
);

test('computeLaminationEnteredAndComputedGsm and shared SFG consume builder follow PRD §7.4–7.5', () => {
  const runs = [
    {
      id: 'run-1',
      pass: 1,
      status: 'posted',
      outputMeters: 5000,
      widthMm: 800,
      outputNetKg: 250,
      adhesiveGsmEntered: 2.0,
      ncoKg: 5.0,
      ohKg: 3.55, // total 8.55 kg -> 8.55 * 1e6 / (5000 * 800) = 2.138 GSM
    },
    {
      id: 'run-2',
      pass: 1,
      status: 'posted',
      outputMeters: null, // excluded from computed GSM, fallback net kg for entered
      widthMm: 800,
      outputNetKg: 100,
      adhesiveGsmEntered: 2.5,
      ncoKg: 2.0,
      ohKg: 1.42, // total 3.42 kg
    },
    {
      id: 'run-3',
      pass: 2,
      status: 'posted',
      outputMeters: 4000,
      widthMm: 800,
      outputNetKg: 220,
      adhesiveGsmEntered: 1.8,
      ncoKg: 4.0,
      ohKg: 2.84, // total 6.84 kg -> 6.84 * 1e6 / (4000 * 800) = 2.138 GSM
    },
    {
      id: 'run-voided',
      pass: 1,
      status: 'voided',
      outputMeters: 1000,
      widthMm: 800,
      adhesiveGsmEntered: 99,
      ncoKg: 50,
      ohKg: 50,
    },
  ];

  const gsm = computeLaminationEnteredAndComputedGsm({ runs });
  assert.equal(gsm.adhesiveConsumedL1Kg, 11.97);
  assert.equal(gsm.adhesiveConsumedL2Kg, 6.84);
  assert.equal(gsm.adhesiveConsumedNcoKg, 11);
  assert.equal(gsm.adhesiveConsumedOhKg, 7.81);
  assert.equal(gsm.adhesiveConsumedTotalKg, 18.81);
  // Entered L1 weighted: (2.0 * 5000 + 2.5 * 100) / 5100 = 2.01
  assert.equal(gsm.actualAdhesiveGsm, 2.01);
  assert.equal(gsm.actualAdhesiveGsmL2, 1.8);
  assert.equal(gsm.enteredAdhesiveGsmTotal, 3.81);
  // Computed L1: only run-1 has meters+width -> 8.55e6 / 4000000 = 2.138
  assert.equal(gsm.computedAdhesiveGsm, 2.138);
  // Computed L2: 6.84e6 / 3200000 = 2.138
  assert.equal(gsm.computedAdhesiveGsmL2, 2.138);
  assert.equal(gsm.computedAdhesiveGsmTotal, 4.276);

  const items = resolveAdhesiveInventoryItems([
    { id: 'INVT-1', itemName: '[NCO] Bostik', category: 'Adhesives & Hardener', isActive: true },
    { id: 'INVT-2', itemName: '[OH] Hardener', category: 'Adhesives & Hardener', isActive: true },
  ]);
  assert.equal(items.ncoItem?.id, 'INVT-1');
  assert.equal(items.ohItem?.id, 'INVT-2');
  assert.deepEqual(normalizeLaminationAdhesiveSettings(null), DEFAULT_LAMINATION_ADHESIVE_SETTINGS);

  const fromStore = buildPostLaminationFromConsumeLog({
    updatedSfgItem: { sfgBatchCode: 'SFG-PRT-1', orderId: 'ORD-1', jobName: 'Test', widthMm: 800 },
    logEntry: {
      id: 'LOG-1',
      targetProcess: 'Lamination (Pass 1)',
      consumedKg: 50,
      stageMeters: 1000,
      wasteMeters: 10,
      scrapBreakdown: { adhesiveConsumedL1Kg: 17.1, laminationPlainSubstrateWastageKg: 1.2, laminateWastageKg: 0.5 },
      substrate2: { barcode: 'RM-SUB-1', consumedKg: 45 },
      outputRoll: { barcode: 'SFG-OUT-1', grossWeightKg: 90, tareWeightKg: 2, netWeightKg: 88, lengthMeters: 1000 },
    },
  });
  assert.equal(fromStore.clientRequestId, 'LOG-1');
  assert.equal(fromStore.pass, 1);
  assert.equal(fromStore.ncoKg, 10);
  assert.equal(fromStore.ohKg, 7.1);
  assert.equal(fromStore.outputRolls[0].lengthMeters, 1000);
});

test('StoreAdhesiveNotices visibility excludes Lamination Operator and allows Store & Managers', () => {
  assert.equal(canSeeStoreAdhesiveNotices({ role: 'Lamination Operator' }), false);
  assert.equal(canSeeStoreAdhesiveNotices({ role: 'Printing Operator' }), false);
  assert.equal(canSeeStoreAdhesiveNotices({ role: 'Store Manager' }), true);
  assert.equal(canSeeStoreAdhesiveNotices({ role: 'Production Manager' }), true);
  assert.equal(canSeeStoreAdhesiveNotices({ role: 'Plant Manager' }), true);
  assert.equal(canSeeStoreAdhesiveNotices({ role: 'Admin' }), true);
});

async function setupL2PgliteDb(options = {}) {
  const { installRollLedgerTrigger = false } = options;
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE anon NOINHERIT;
    CREATE ROLE authenticated NOINHERIT;
    GRANT USAGE ON SCHEMA public TO anon, authenticated;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    GRANT USAGE ON SCHEMA private TO authenticated;

    CREATE TABLE auth.users (
      id uuid PRIMARY KEY,
      email text,
      email_confirmed_at timestamptz DEFAULT now()
    );
    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid
    LANGUAGE sql
    STABLE
    AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;

    CREATE TABLE public.users (
      id text PRIMARY KEY,
      auth_user_id uuid UNIQUE,
      full_name text,
      role text NOT NULL,
      assigned_roles text[] DEFAULT ARRAY[]::text[],
      active boolean DEFAULT true
    );
    CREATE TABLE public.role_permissions (
      role text PRIMARY KEY,
      permissions jsonb NOT NULL DEFAULT '{}'::jsonb
    );
    CREATE TABLE public.system_settings (
      setting_key text PRIMARY KEY,
      setting_value text,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.erp_notifications (
      id text PRIMARY KEY,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.audit_logs (
      id text PRIMARY KEY,
      action_type text,
      module text,
      details text,
      target_id text,
      user_name text,
      user_role text,
      created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.orders (
      id text PRIMARY KEY,
      job_name text,
      client_name text,
      order_qty_kg numeric,
      adhesive_gsm numeric DEFAULT 2.0,
      printing_status text,
      printing_start_time timestamptz,
      printing_end_time timestamptz,
      job_details jsonb DEFAULT '{}'::jsonb
    );
    CREATE TABLE public.job_masters (
      id text PRIMARY KEY,
      job_name text,
      sku_code text,
      printing text,
      printing_process text,
      print_width_mm numeric,
      layers jsonb DEFAULT '[]'::jsonb,
      process_routing jsonb DEFAULT '[]'::jsonb
    );
    CREATE TABLE public.inventory (
      id text PRIMARY KEY,
      item_code text,
      item_name text,
      category text,
      film_type text,
      micron numeric,
      width_mm numeric,
      stock_qty_kg numeric DEFAULT 0,
      allocated_qty_kg numeric DEFAULT 0,
      reorder_level_kg numeric DEFAULT 0,
      unit text DEFAULT 'Kg',
      is_active boolean NOT NULL DEFAULT true,
      last_updated timestamptz DEFAULT now()
    );
    CREATE TABLE public.inventory_rolls (
      barcode_id text PRIMARY KEY,
      roll_type text NOT NULL DEFAULT 'RAW_MATERIAL',
      item_id text,
      item_name text NOT NULL DEFAULT 'Item',
      category text,
      job_name text,
      order_id text,
      film_type text,
      micron numeric,
      width_mm numeric,
      inward_datetime timestamptz DEFAULT now(),
      production_date date DEFAULT CURRENT_DATE,
      vendor_name text,
      invoice_no text,
      batch_no text,
      gross_weight_kg numeric DEFAULT 0,
      tare_weight_kg numeric DEFAULT 0,
      net_weight_kg numeric DEFAULT 0,
      available_weight_kg numeric DEFAULT 0,
      length_meters numeric,
      joint_count integer DEFAULT 0,
      qc_status text DEFAULT 'Approved',
      machine_name text,
      operator_name text,
      shift text,
      remarks text,
      core_dia text,
      input_barcode_ids jsonb DEFAULT '[]'::jsonb,
      station_id text,
      location_bay text,
      status text,
      sfg_type text,
      job_code text,
      client_name text,
      structure text,
      metadata jsonb DEFAULT '{}'::jsonb
    );
    CREATE TABLE public.sfg_goods (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      sfg_batch_code text UNIQUE,
      sfg_type text,
      job_id text,
      order_id text,
      job_name text,
      job_code text,
      client_name text,
      structure text,
      film_type text,
      micron numeric,
      width_mm numeric,
      total_gross_kg numeric,
      gross_weight_kg numeric,
      tare_weight_kg numeric,
      total_net_kg numeric,
      consumed_kg numeric DEFAULT 0,
      available_kg numeric,
      total_meters numeric,
      rolls_count integer DEFAULT 1,
      machine_name text,
      operator_name text,
      shift text,
      storage_bay text,
      production_date date DEFAULT CURRENT_DATE,
      status text,
      notes text,
      consumption_history jsonb DEFAULT '[]'::jsonb,
      is_opening_balance boolean DEFAULT false,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.production_records (
      id text PRIMARY KEY,
      order_id text,
      job_name text,
      job_code text,
      job_master_id text,
      client_name text,
      operator_name text,
      shift text,
      date_filled date,
      machine_name text,
      qty_printing numeric DEFAULT 0,
      qty_first_pass_l1 numeric DEFAULT 0,
      qty_inspection numeric DEFAULT 0,
      qty_lamination_l1 numeric DEFAULT 0,
      qty_second_pass_l2 numeric DEFAULT 0,
      qty_slitting numeric DEFAULT 0,
      qty_pouching numeric DEFAULT 0,
      qty_pouching_pcs numeric DEFAULT 0,
      qty_dispatch numeric DEFAULT 0,
      actual_meters_printed numeric DEFAULT 0,
      lamination_meters_l1 numeric DEFAULT 0,
      lamination_meters_l2 numeric DEFAULT 0,
      lamination_waste_meters_l1 numeric DEFAULT 0,
      lamination_waste_meters_l2 numeric DEFAULT 0,
      lamination_plain_substrate_wastage_kg numeric DEFAULT 0,
      lamination_plain_substrate_wastage_l2_kg numeric DEFAULT 0,
      laminate_wastage_kg numeric DEFAULT 0,
      adhesive_consumed_l1_kg numeric DEFAULT 0,
      adhesive_consumed_l2_kg numeric DEFAULT 0,
      actual_adhesive_gsm numeric,
      actual_adhesive_gsm_l2 numeric,
      target_adhesive_gsm numeric DEFAULT 2.0,
      gross_production_kg numeric DEFAULT 0,
      net_usable_kg numeric DEFAULT 0,
      total_wastage_kg numeric DEFAULT 0,
      wastage_percentage numeric DEFAULT 0,
      sfg_consumptions jsonb DEFAULT '[]'::jsonb,
      materials_list jsonb DEFAULT '[]'::jsonb,
      output_rolls jsonb DEFAULT '[]'::jsonb,
      input_rolls_list jsonb DEFAULT '[]'::jsonb,
      status text,
      recorded_at timestamptz DEFAULT now(),
      process_logs jsonb DEFAULT '{}'::jsonb
    );
    CREATE TABLE public.production_record_flags (
      record_id text PRIMARY KEY REFERENCES public.production_records(id) ON DELETE CASCADE,
      order_id text,
      job_code text,
      job_name text,
      total_rules integer NOT NULL DEFAULT 0,
      evaluated_count integer NOT NULL DEFAULT 0,
      passed_count integer NOT NULL DEFAULT 0,
      failed_count integer NOT NULL DEFAULT 0,
      na_count integer NOT NULL DEFAULT 0,
      is_flagged boolean NOT NULL DEFAULT false,
      flags jsonb NOT NULL DEFAULT '[]'::jsonb,
      evaluated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.inventory_ledger_entries (
      id text PRIMARY KEY,
      entry_kind text NOT NULL CHECK (entry_kind IN ('issue', 'balance_receipt')),
      scope_key text NOT NULL,
      stage text NOT NULL DEFAULT 'Printing',
      barcode text NOT NULL,
      parent_barcode text,
      balance_barcode text,
      stock_item_id text,
      order_id text,
      production_record_id text,
      job_name text,
      job_code text,
      qty_kg numeric NOT NULL DEFAULT 0,
      consumed_kg numeric,
      initial_kg numeric,
      balance_kg numeric,
      applied_stock_kg numeric NOT NULL DEFAULT 0,
      print_consumed numeric,
      print_initial numeric,
      record_consumed numeric,
      record_initial numeric,
      qty_source text,
      film_type text,
      micron numeric,
      width_mm numeric,
      item_name text,
      parent_available_before numeric,
      parent_status_before text,
      print_payload jsonb,
      record_payload jsonb,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);

  // Helper functions from existing repo migrations
  await db.exec(`
    CREATE OR REPLACE FUNCTION private.app_roles()
    RETURNS text[]
    LANGUAGE sql
    STABLE
    AS $$
      SELECT COALESCE(
        (
          SELECT CASE
            WHEN array_length(u.assigned_roles, 1) > 0 THEN u.assigned_roles
            ELSE ARRAY[u.role]
          END
          FROM public.users u
          WHERE u.auth_user_id = auth.uid()
          LIMIT 1
        ),
        ARRAY[]::text[]
      );
    $$;
    CREATE OR REPLACE FUNCTION private.app_role()
    RETURNS text
    LANGUAGE sql
    STABLE
    AS $$ SELECT (private.app_roles())[1]; $$;
    CREATE OR REPLACE FUNCTION private.has_role(p_roles text[])
    RETURNS boolean
    LANGUAGE sql
    STABLE
    AS $$ SELECT private.app_roles() && p_roles; $$;
    CREATE OR REPLACE FUNCTION private.can_any(p_modules text[])
    RETURNS boolean
    LANGUAGE sql
    STABLE
    AS $$
      SELECT EXISTS (
        SELECT 1
        FROM unnest(private.app_roles()) AS g(role_name)
        WHERE g.role_name = 'Admin'
           OR EXISTS (
             SELECT 1 FROM public.role_permissions rp
             WHERE rp.role = g.role_name
               AND EXISTS (SELECT 1 FROM unnest(p_modules) AS m(k) WHERE rp.permissions -> m.k = 'true'::jsonb)
           )
      );
    $$;
    CREATE OR REPLACE FUNCTION private.can_read_lamination()
    RETURNS boolean
    LANGUAGE sql
    STABLE
    AS $$
      SELECT EXISTS (
        SELECT 1 FROM unnest(private.app_roles()) AS g(role_name)
        WHERE g.role_name = 'Admin' OR EXISTS (
          SELECT 1 FROM public.role_permissions rp
          WHERE rp.role = g.role_name AND (rp.permissions -> 'lamination' = 'true'::jsonb OR rp.permissions ->> 'lamination' = 'view')
        )
      );
    $$;
    CREATE OR REPLACE FUNCTION private.can_edit_lamination()
    RETURNS boolean
    LANGUAGE sql
    STABLE
    AS $$
      SELECT EXISTS (
        SELECT 1 FROM unnest(private.app_roles()) AS g(role_name)
        WHERE g.role_name = 'Admin' OR EXISTS (
          SELECT 1 FROM public.role_permissions rp
          WHERE rp.role = g.role_name AND rp.permissions -> 'lamination' = 'true'::jsonb
        )
      );
    $$;
    CREATE OR REPLACE FUNCTION public.record_audit_log(p_action text, p_module text, p_details text, p_target text)
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    AS $$
    BEGIN
      INSERT INTO public.audit_logs (id, action_type, module, details, target_id)
      VALUES ('AUD-' || gen_random_uuid()::text, p_action, p_module, p_details, p_target);
      RETURN '{}'::jsonb;
    END;
    $$;

    -- Enable production_record_flags RLS matching migration 20261204120000
    ALTER TABLE public.production_record_flags ENABLE ROW LEVEL SECURITY;
    GRANT SELECT ON public.production_record_flags TO authenticated;
    CREATE POLICY production_record_flags_select_authorized
      ON public.production_record_flags FOR SELECT TO authenticated
      USING (private.has_role(ARRAY['Admin', 'Plant Manager', 'Production Manager']));

    ALTER TABLE public.erp_notifications ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, UPDATE ON public.erp_notifications TO authenticated;
  `);

  // Install private.json_finite_number & save_consume_child_rolls helpers from PR-2
  const mMeters = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261202150000_enforce_mandatory_meters_server.sql'),
    'utf8'
  );
  // Extract private.json_finite_number..assert_consume_log_meters and public.save_consume_child_rolls
  const fnBlock1 = mMeters.slice(0, mMeters.indexOf('-- 1. End Job'));
  const fnBlock2 = mMeters.slice(
    mMeters.indexOf('CREATE OR REPLACE FUNCTION public.save_consume_child_rolls'),
    mMeters.indexOf('-- 3. Trigger on public.sfg_goods')
  );
  await db.exec(fnBlock1);
  await db.exec(fnBlock2);

  if (installRollLedgerTrigger) {
    const mLedger = fs.readFileSync(
      path.join(root, 'supabase/migrations/20261102120000_roll_consumption_ledger.sql'),
      'utf8'
    );
    const ledgerUpToPrintRun = mLedger.slice(0, mLedger.indexOf('CREATE OR REPLACE FUNCTION public.record_print_run'));
    await db.exec(ledgerUpToPrintRun);

    const mExactPost = fs.readFileSync(
      path.join(root, 'supabase/migrations/20261102153000_roll_consumption_exact_post.sql'),
      'utf8'
    );
    await db.exec(mExactPost);
  }

  await db.exec(`
    GRANT USAGE ON SCHEMA public, private TO authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
  `);

  // Execute L-2 migrations
  await db.exec(lamL2Sql);
  await db.exec(lamL2FollowupSql);
  await db.exec(lamL2LeftoversSql);
  await db.exec(lamL2MassCeilingSql);
  // Re-run cleanly to assert idempotency
  await db.exec(lamL2Sql);
  await db.exec(lamL2FollowupSql);
  await db.exec(lamL2LeftoversSql);
  await db.exec(lamL2MassCeilingSql);

  // Seed users & permissions
  await db.exec(`
    INSERT INTO public.role_permissions (role, permissions) VALUES
      ('Admin', '{"lamination":true,"production_records":true,"inventory":true,"sfg_store":true}'::jsonb),
      ('Plant Manager', '{"lamination":true,"production_records":true,"inventory":true,"sfg_store":true}'::jsonb),
      ('Production Manager', '{"lamination":true,"production_records":true,"inventory":true,"sfg_store":true}'::jsonb),
      ('Store Manager', '{"lamination":"view","production_records":false,"inventory":true,"sfg_store":true}'::jsonb),
      ('Lamination Operator', '{"lamination":true,"production_records":false,"inventory":false,"sfg_store":"view"}'::jsonb),
      ('Printing Operator', '{"lamination":false,"production_records":false,"inventory":true,"sfg_store":"view"}'::jsonb);

    INSERT INTO auth.users (id, email) VALUES
      ('11111111-1111-1111-1111-111111111111', 'lamop@test.local'),
      ('22222222-2222-2222-2222-222222222222', 'store@test.local'),
      ('33333333-3333-3333-3333-333333333333', 'prodmgr@test.local'),
      ('44444444-4444-4444-4444-444444444444', 'printop@test.local'),
      ('55555555-5555-5555-5555-555555555555', 'admin@test.local'),
      ('66666666-6666-6666-6666-666666666666', 'plant@test.local');

    INSERT INTO public.users (id, auth_user_id, full_name, role, assigned_roles) VALUES
      ('U-LAM', '11111111-1111-1111-1111-111111111111', 'Lam Operator', 'Lamination Operator', ARRAY['Lamination Operator']),
      ('U-STR', '22222222-2222-2222-2222-222222222222', 'Store Mgr', 'Store Manager', ARRAY['Store Manager']),
      ('U-PRD', '33333333-3333-3333-3333-333333333333', 'Prod Mgr', 'Production Manager', ARRAY['Production Manager']),
      ('U-PRT', '44444444-4444-4444-4444-444444444444', 'Print Op', 'Printing Operator', ARRAY['Printing Operator']),
      ('U-ADM', '55555555-5555-5555-5555-555555555555', 'Admin User', 'Admin', ARRAY['Admin']),
      ('U-PLT', '66666666-6666-6666-6666-666666666666', 'Plant Mgr', 'Plant Manager', ARRAY['Plant Manager']);

    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg, reorder_level_kg, is_active) VALUES
      ('INVT-TEST-NCO', 'INVT-TEST-NCO', '[NCO] Test Adhesive', 'Adhesives & Hardener', 15, 20, true),
      ('INVT-TEST-OH', 'INVT-TEST-OH', '[OH] Test Hardener', 'Adhesives & Hardener', 10, 20, true),
      ('INVT-FILM-SUB', 'FILM-METPET-12', 'METPET 12µ (800 mm)', 'Film Substrates', 120, 30, true);

    INSERT INTO public.inventory_rolls (barcode_id, roll_type, item_id, item_name, film_type, micron, width_mm, gross_weight_kg, net_weight_kg, available_weight_kg, length_meters, status) VALUES
      ('RM-SUB-100', 'RAW_MATERIAL', 'INVT-FILM-SUB', 'METPET 12µ', 'METPET', 12, 800, 120, 120, 120, 10000, 'In Stock (RM)');

    INSERT INTO public.job_masters (id, job_name, sku_code, printing, print_width_mm, layers) VALUES
      ('JM-2L', 'Duplex Biscuit', 'SKU-2L', 'Reverse', 800, '[{"id":1,"filmType":"PET","micron":12},{"id":2,"filmType":"LDPE","micron":40}]'::jsonb),
      ('JM-3L', 'Triplex Chips', 'SKU-3L', 'Reverse', 800, '[{"id":1,"filmType":"PET","micron":12},{"id":2,"filmType":"METPET","micron":12},{"id":3,"filmType":"LDPE","micron":40}]'::jsonb);

    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, job_details) VALUES
      ('ORD-2L', 'Duplex Biscuit', 'Acme', 100, '{"jobMasterId":"JM-2L","jobCode":"SKU-2L","printWidthMm":800}'::jsonb),
      ('ORD-3L', 'Triplex Chips', 'Acme', 200, '{"jobMasterId":"JM-3L","jobCode":"SKU-3L","printWidthMm":800}'::jsonb);

    INSERT INTO public.sfg_goods (sfg_batch_code, sfg_type, order_id, job_name, job_code, film_type, micron, width_mm, total_gross_kg, total_net_kg, consumed_kg, available_kg, total_meters, status) VALUES
      ('SFG-PRT-2L', 'Printed Rolls', 'ORD-2L', 'Duplex Biscuit', 'SKU-2L', 'PET', 12, 800, 60, 60, 0, 60, 6000, 'In Stock (SFG)'),
      ('SFG-PRT-3L', 'Printed Rolls', 'ORD-3L', 'Triplex Chips', 'SKU-3L', 'PET', 12, 800, 80, 80, 0, 80, 7000, 'In Stock (SFG)');

    ALTER TABLE public.sfg_goods ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.inventory ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.inventory_rolls ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.system_settings TO authenticated;
    DROP POLICY IF EXISTS settings_select_authenticated ON public.system_settings;
    CREATE POLICY settings_select_authenticated
      ON public.system_settings FOR SELECT TO authenticated
      USING (private.can_read_setting(setting_key));
    DROP POLICY IF EXISTS settings_insert_authenticated ON public.system_settings;
    CREATE POLICY settings_insert_authenticated
      ON public.system_settings FOR INSERT TO authenticated WITH CHECK (true);
    DROP POLICY IF EXISTS settings_update_authenticated ON public.system_settings;
    CREATE POLICY settings_update_authenticated
      ON public.system_settings FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
    DROP POLICY IF EXISTS settings_delete_authenticated ON public.system_settings;
    CREATE POLICY settings_delete_authenticated
      ON public.system_settings FOR DELETE TO authenticated USING (true);
  `);

  return db;
}

async function asUser(db, subUuid, fn) {
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${subUuid}', true);`);
  try {
    return await fn();
  } finally {
    await db.exec('ROLLBACK;');
  }
}

test('PGlite post_lamination_run + close_lamination_stage enforce roles, idempotency, negative stock, Store alerts, GSM, and flags RLS', async () => {
  const db = await setupL2PgliteDb();

  const validPayload = {
    clientRequestId: 'req-l2-001',
    orderId: 'ORD-2L',
    pass: 1,
    machineName: 'Nordmeccanica Duplex',
    shift: 'Day',
    operatorName: 'Lam Operator',
    inputRolls: [{ barcode: 'SFG-PRT-2L', consumedKg: 50, metersRun: 5000 }],
    substrateRolls: [{ barcode: 'RM-SUB-100', consumedKg: 50 }],
    outputRolls: [{ barcode: 'SFG-L1-OUT-1', grossWeightKg: 95, tareWeightKg: 5, netWeightKg: 90, lengthMeters: 5000, widthMm: 800 }],
    stageMeters: 5000,
    wasteMeters: 0,
    adhesiveGsmEntered: 2.0,
    ncoKg: 5.0,
    ohKg: 3.55,
  };

  // 1. Wrong roles denied (Printing Operator, Store Manager)
  await assert.rejects(
    asUser(db, '44444444-4444-4444-4444-444444444444', () => db.query('SELECT public.post_lamination_run($1::jsonb)', [JSON.stringify(validPayload)])),
    /cannot post lamination/i
  );
  await assert.rejects(
    asUser(db, '22222222-2222-2222-2222-222222222222', () => db.query('SELECT public.post_lamination_run($1::jsonb)', [JSON.stringify(validPayload)])),
    /cannot post lamination/i
  );

  // 2. Pass 2 rejected on 2-layer job
  await assert.rejects(
    asUser(db, '11111111-1111-1111-1111-111111111111', () => db.query('SELECT public.post_lamination_run($1::jsonb)', [JSON.stringify({ ...validPayload, clientRequestId: 'req-bad-l2', pass: 2 })])),
    /Pass 2 \(L2\) is not allowed/i
  );

  // 3. Settings read boundary: Lamination Operator & Store Manager denied; Production Manager & Admin allowed
  const opSetting = await asUser(db, '11111111-1111-1111-1111-111111111111', () => db.query(`SELECT private.can_read_setting('lamination_adhesive_settings') AS ok`));
  assert.equal(opSetting.rows[0].ok, false);
  const storeSetting = await asUser(db, '22222222-2222-2222-2222-222222222222', () => db.query(`SELECT private.can_read_setting('lamination_adhesive_settings') AS ok`));
  assert.equal(storeSetting.rows[0].ok, false);
  const prodSetting = await asUser(db, '33333333-3333-3333-3333-333333333333', () => db.query(`SELECT private.can_read_setting('lamination_adhesive_settings') AS ok`));
  assert.equal(prodSetting.rows[0].ok, true);

  // 4. Lamination Operator posts valid run (committed outside helper ROLLBACK wrapper)
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);`);
  const postRes = await db.query('SELECT public.post_lamination_run($1::jsonb) AS res', [JSON.stringify(validPayload)]);
  await db.exec('COMMIT;');

  const body = postRes.rows[0].res;
  assert.equal(body.idempotent, false);
  assert.equal(Number(body.productionRecord.adhesive_consumed_nco_kg), 5);
  assert.equal(Number(body.productionRecord.adhesive_consumed_oh_kg), 3.55);
  assert.equal(Number(body.productionRecord.adhesive_consumed_total_kg), 8.55);
  // Computed GSM: 8.55 * 1e6 / (5000 * 800) = 2.138; gap vs entered 2.0 is 6.9% (> 5% limit -> LAM_GSM_L1 fails)
  assert.equal(Number(body.productionRecord.computed_adhesive_gsm), 2.138);
  assert.equal(Number(body.productionRecord.actual_adhesive_gsm), 2);
  assert.equal(body.createdBalanceRolls.length, 1);
  assert.equal(Number(body.createdBalanceRolls[0].balanceWeightKg), 70);

  // Verify stock & -BAL roll & SFG child created
  const invCheck = await db.query(`SELECT id, stock_qty_kg FROM public.inventory ORDER BY id`);
  const byId = Object.fromEntries(invCheck.rows.map((r) => [r.id, Number(r.stock_qty_kg)]));
  assert.equal(byId['INVT-TEST-NCO'], 10);
  assert.equal(byId['INVT-TEST-OH'], 6.45);
  assert.equal(byId['INVT-FILM-SUB'], 70);

  // Verify Store below-reorder notification created & visible to Store Manager, invisible to Lamination Operator
  const storeNotifRes = await asUser(db, '22222222-2222-2222-2222-222222222222', () => db.query(`SELECT id, payload FROM public.erp_notifications`));
  assert.equal(storeNotifRes.rows.length, 2); // both NCO (10 <= 20) and OH (6.45 <= 20) below reorder
  const opNotifRes = await asUser(db, '11111111-1111-1111-1111-111111111111', () => db.query(`SELECT id FROM public.erp_notifications`));
  assert.equal(opNotifRes.rows.length, 0);

  // 5. Idempotent double-post with SAME clientRequestId does not deduct stock twice
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);`);
  const retryRes = await db.query('SELECT public.post_lamination_run($1::jsonb) AS res', [JSON.stringify(validPayload)]);
  await db.exec('COMMIT;');
  assert.equal(retryRes.rows[0].res.idempotent, true);
  const invAfterRetry = await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'INVT-TEST-NCO'`);
  assert.equal(Number(invAfterRetry.rows[0].stock_qty_kg), 10);

  // 6. Negative NCO/OH stock & bad mix ratio DO NOT block post; raise negative notification + fail flags
  const negPayload = {
    clientRequestId: 'req-l2-neg-002',
    orderId: 'ORD-3L',
    pass: 1,
    inputRolls: [{ barcode: 'SFG-PRT-3L', consumedKg: 40, metersRun: 2000 }],
    substrateRolls: [{ barcode: 'RM-SUB-100-BAL', consumedKg: 40 }],
    outputRolls: [{ barcode: 'SFG-3L-L1-OUT', grossWeightKg: 80, tareWeightKg: 4, netWeightKg: 76, lengthMeters: 2000, widthMm: 800 }],
    stageMeters: 2000,
    wasteMeters: 5,
    adhesiveGsmEntered: 1.5,
    ncoKg: 25, // NCO stock is 10 -> goes to -15! Mix ratio 25:2 way off 100:71!
    ohKg: 2,
  };
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);`);
  await db.query('SELECT public.post_lamination_run($1::jsonb)', [JSON.stringify(negPayload)]);
  await db.exec('COMMIT;');

  const ncoNeg = await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'INVT-TEST-NCO'`);
  assert.equal(Number(ncoNeg.rows[0].stock_qty_kg), -15);
  const negAlert = await asUser(db, '22222222-2222-2222-2222-222222222222', () =>
    db.query(`SELECT payload FROM public.erp_notifications WHERE payload->>'type' = 'lamination_adhesive_negative_stock'`)
  );
  assert.equal(negAlert.rows.length, 1);
  assert.equal(negAlert.rows[0].payload.negative, true);
  assert.equal(Number(negAlert.rows[0].payload.stockAfterKg), -15);

  // Seed PR-3 R01/R02 Wastage Allowance flags alongside R07 + LAM_* flags + wastage_allowances setting
  await db.exec(`
    INSERT INTO public.system_settings (setting_key, setting_value)
    VALUES ('wastage_allowances', '{"overall":{"defaultPct":5}}')
    ON CONFLICT (setting_key) DO NOTHING;

    UPDATE public.production_record_flags
    SET flags = jsonb_build_array(
      jsonb_build_object('code', 'R01', 'stage', 'Printing', 'category', 'Wastage Allowance', 'title', 'Printing waste % within allowance', 'status', 'fail', 'message', 'Printing waste 4.5% (meters) exceeds 3% allowance (default).'),
      jsonb_build_object('code', 'R02', 'stage', 'Lamination L1', 'category', 'Wastage Allowance', 'title', 'Lamination Pass 1 waste % within allowance', 'status', 'pass', 'message', 'Lamination L1 waste 1.2% (meters) is within 2% allowance (default).'),
      jsonb_build_object('code', 'R07', 'stage', 'Printing', 'category', 'Stage Meters', 'title', 'Printing run meters & waste meters recorded', 'status', 'pass', 'message', 'Printing meters (2000 m) recorded.')
    ) || flags
    WHERE order_id = 'ORD-3L';
  `);

  // Admin, Plant Manager, and Production Manager ALL read full flags (including R01/R02 Wastage Allowance) + wastage_allowances + adhesive settings
  for (const uid of [
    '55555555-5555-5555-5555-555555555555',
    '66666666-6666-6666-6666-666666666666',
    '33333333-3333-3333-3333-333333333333',
  ]) {
    const rawMgr = await asUser(db, uid, () => db.query(`SELECT flags FROM public.production_record_flags WHERE order_id = 'ORD-3L'`));
    assert.equal(rawMgr.rows.length, 1);
    assert.equal(rawMgr.rows[0].flags.some((f) => f.code === 'R01' && /allowance/i.test(f.message)), true);
    assert.equal(rawMgr.rows[0].flags.some((f) => f.code === 'R02' && /allowance/i.test(f.message)), true);
    const codes = Object.fromEntries(rawMgr.rows[0].flags.map((f) => [f.checkCode || f.code, f.status]));
    assert.equal(codes.adhesive_mix_ratio_l1, 'fail');
    assert.equal(codes.adhesive_gsm_variance_l1, 'fail');
    assert.equal(codes.R07, 'pass');

    const allowRead = await asUser(db, uid, () =>
      db.query(`SELECT setting_key FROM public.system_settings WHERE setting_key IN ('wastage_allowances', 'lamination_adhesive_settings') ORDER BY setting_key`)
    );
    assert.deepEqual(allowRead.rows.map((r) => r.setting_key), ['lamination_adhesive_settings', 'wastage_allowances']);
  }

  // Lamination Operator, Store Manager, and Printing Operator STILL get 0 rows for flags, wastage_allowances, and adhesive settings
  for (const uid of [
    '11111111-1111-1111-1111-111111111111',
    '22222222-2222-2222-2222-222222222222',
    '44444444-4444-4444-4444-444444444444',
  ]) {
    const blockedFlags = await asUser(db, uid, () => db.query(`SELECT * FROM public.production_record_flags`));
    assert.equal(blockedFlags.rows.length, 0);
    const blockedSettings = await asUser(db, uid, () =>
      db.query(`SELECT setting_key FROM public.system_settings WHERE setting_key IN ('wastage_allowances', 'lamination_adhesive_settings')`)
    );
    assert.equal(blockedSettings.rows.length, 0);
  }

  // 7. Double-consume of exhausted input roll rejected
  await assert.rejects(
    asUser(db, '11111111-1111-1111-1111-111111111111', () => db.query('SELECT public.post_lamination_run($1::jsonb)', [JSON.stringify({
      ...validPayload,
      clientRequestId: 'req-overconsume-999',
      outputRolls: [{ barcode: 'SFG-DUP-2', grossWeightKg: 50, tareWeightKg: 0, netWeightKg: 50, lengthMeters: 2000 }],
    })])),
    /already consumed or insufficient available kg/i
  );

  // 8. Close rule RPC: server derives pass count from order/job-master & ignores client laminationPasses
  // Even if client claims laminationPasses=2 on a 2-layer job (ORD-2L), server closes on Pass 1 with last_required_pass=1.
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);`);
  const close2l = await db.query(`SELECT public.close_lamination_stage('{"orderId":"ORD-2L","laminationPasses":2}'::jsonb) AS c`);
  await db.exec('COMMIT;');
  assert.equal(close2l.rows[0].c.status, 'closed');
  assert.equal(close2l.rows[0].c.last_required_pass, 1);
  assert.equal(close2l.rows[0].c.is_short_close, false);

  // Even if client claims laminationPasses=1 on a 3-layer job (ORD-3L), server requires Pass 2 (L2) and rejects closing.
  await assert.rejects(
    asUser(db, '33333333-3333-3333-3333-333333333333', () =>
      db.query(`SELECT public.close_lamination_stage('{"orderId":"ORD-3L","laminationPasses":1,"shortCloseReason":"Attempt close with forged pass=1"}'::jsonb)`)
    ),
    /Complete Pass 2 \(L2\)/i
  );

  await assert.rejects(
    asUser(db, '33333333-3333-3333-3333-333333333333', () =>
      db.query(`SELECT public.close_lamination_stage('{"orderId":"ORD-3L","laminationPasses":2,"shortCloseReason":"No L2 yet"}'::jsonb)`)
    ),
    /Complete Pass 2 \(L2\)/i
  );

  // Post a partial L2 run (100 kg out of 200 = 50% < 90%) -> Operator blocked from closing, Production Manager succeeds with reason
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);`);
  await db.query('SELECT public.post_lamination_run($1::jsonb)', [JSON.stringify({
    clientRequestId: 'req-3l-l2-partial',
    orderId: 'ORD-3L',
    pass: 2,
    inputRolls: [{ barcode: 'SFG-3L-L1-OUT', consumedKg: 76, metersRun: 2000 }],
    substrateRolls: [{ barcode: 'RM-SUB-100-BAL-BAL', consumedKg: 25 }],
    outputRolls: [{ barcode: 'SFG-3L-L2-OUT', grossWeightKg: 105, tareWeightKg: 5, netWeightKg: 100, lengthMeters: 2000, widthMm: 800 }],
    stageMeters: 2000,
    wasteMeters: 0,
    adhesiveGsmEntered: 1.5,
    ncoKg: 2,
    ohKg: 1.42,
  })]);
  await db.exec('COMMIT;');

  await assert.rejects(
    asUser(db, '11111111-1111-1111-1111-111111111111', () =>
      db.query(`SELECT public.close_lamination_stage('{"orderId":"ORD-3L","laminationPasses":1}'::jsonb)`)
    ),
    /requires Admin, Plant Manager, or Production Manager/i
  );

  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);`);
  const shortClose = await db.query(`SELECT public.close_lamination_stage('{"orderId":"ORD-3L","laminationPasses":1,"shortCloseReason":"Client approved short run"}'::jsonb) AS c`);
  await db.exec('COMMIT;');
  assert.equal(shortClose.rows[0].c.is_short_close, true);
  assert.equal(shortClose.rows[0].c.last_required_pass, 2);
  assert.equal(shortClose.rows[0].c.short_close_reason, 'Client approved short run');
});

test('PGlite production_record_roll_ledger + sync_job_roll_issues allows Lamination Operator (lamination only) and rejects Printing Operator & Store Manager', async () => {
  const db = await setupL2PgliteDb({ installRollLedgerTrigger: true });

  // Restrict Lamination Operator strictly to {"lamination": true} only (no printing_scheduler, production_records, inventory)
  await db.exec(`
    UPDATE public.role_permissions
    SET permissions = '{"lamination":true}'::jsonb
    WHERE role = 'Lamination Operator';
  `);

  const pass1Payload = {
    clientRequestId: 'req-trigger-3l-l1',
    orderId: 'ORD-3L',
    pass: 1,
    machineName: 'Solventless-1',
    operatorName: 'Lam Operator',
    shift: 'Day',
    inputRolls: [{ barcode: 'SFG-PRT-3L', consumedKg: 50, metersRun: 2000 }],
    substrateRolls: [{ barcode: 'RM-SUB-100', consumedKg: 40, itemId: 'INVT-FILM-SUB' }],
    outputRolls: [{ barcode: 'SFG-3L-TRIG-OUT', grossWeightKg: 94, tareWeightKg: 4, netWeightKg: 90, lengthMeters: 2000, widthMm: 800 }],
    stageMeters: 2000,
    wasteMeters: 20,
    wastePlainSubstrateKg: 1,
    wasteLaminateKg: 1,
    adhesiveGsmEntered: 1.5,
    ncoKg: 5,
    ohKg: 3.55,
  };

  // Printing Operator and Store Manager must still be rejected
  await assert.rejects(
    asUser(db, '44444444-4444-4444-4444-444444444444', () =>
      db.query('SELECT public.post_lamination_run($1::jsonb)', [JSON.stringify(pass1Payload)])
    ),
    /cannot post lamination runs/i
  );
  await assert.rejects(
    asUser(db, '22222222-2222-2222-2222-222222222222', () =>
      db.query('SELECT public.post_lamination_run($1::jsonb)', [JSON.stringify(pass1Payload)])
    ),
    /cannot post lamination runs/i
  );

  // Printing Operator and Store Manager keep sync_job_roll_issues access through can_any (inventory=true)
  const printSyncRes = await asUser(db, '44444444-4444-4444-4444-444444444444', () =>
    db.query(`SELECT private.sync_job_roll_issues('ORD-3L', NULL, 'print_run') AS res`)
  );
  assert.deepEqual(printSyncRes.rows[0].res, []);
  const storeSyncRes = await asUser(db, '22222222-2222-2222-2222-222222222222', () =>
    db.query(`SELECT private.sync_job_roll_issues('ORD-3L', NULL, 'print_run') AS res`)
  );
  assert.deepEqual(storeSyncRes.rows[0].res, []);

  // Lamination-only operator must be rejected by sync_job_roll_issues for print_run and non-lamination production_records
  await assert.rejects(
    asUser(db, '11111111-1111-1111-1111-111111111111', () =>
      db.query(`SELECT private.sync_job_roll_issues('ORD-3L', NULL, 'print_run')`)
    ),
    /Not allowed to post roll consumption/i
  );
  await db.exec(`
    INSERT INTO public.production_records (id, order_id, job_name, status)
    VALUES ('PR-NONLAM-1', 'ORD-3L', 'Triplex Chips', 'Printed');
  `);
  await assert.rejects(
    asUser(db, '11111111-1111-1111-1111-111111111111', () =>
      db.query(`SELECT private.sync_job_roll_issues('ORD-3L', 'PR-NONLAM-1', 'production_record')`)
    ),
    /Not allowed to post roll consumption/i
  );

  // A Printing Operator or Store Manager without inventory/printing_scheduler/production_records must still be rejected by sync_job_roll_issues
  await db.exec(`
    UPDATE public.role_permissions
    SET permissions = '{"lamination":false,"inventory":false}'::jsonb
    WHERE role = 'Printing Operator';
    UPDATE public.role_permissions
    SET permissions = '{"lamination":"view","inventory":false}'::jsonb
    WHERE role = 'Store Manager';
  `);
  await assert.rejects(
    asUser(db, '44444444-4444-4444-4444-444444444444', () =>
      db.query(`SELECT private.sync_job_roll_issues('ORD-3L', 'PR-NONEXIST', 'production_record')`)
    ),
    /Not allowed to post roll consumption/i
  );
  await assert.rejects(
    asUser(db, '22222222-2222-2222-2222-222222222222', () =>
      db.query(`SELECT private.sync_job_roll_issues('ORD-3L', 'PR-NONEXIST', 'production_record')`)
    ),
    /Not allowed to post roll consumption/i
  );

  // Lamination Operator (lamination module ONLY) posts a valid 3-layer Pass 1 run cleanly with production_record_roll_ledger active
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);`);
  const res = await db.query('SELECT public.post_lamination_run($1::jsonb) AS payload', [JSON.stringify(pass1Payload)]);
  await db.exec('COMMIT;');

  const out = res.rows[0].payload;
  assert.equal(out.idempotent, false);
  assert.equal(out.run.pass, 1);
  assert.equal(Number(out.run.output_net_kg), 90);
  assert.ok(out.productionRecord?.id, 'Expected production_records row to be written with trigger active');

  // Calling the 3-arg wrapper with p_origin='production_record_delete' must also be rejected for Lamination Operator
  await assert.rejects(
    asUser(db, '11111111-1111-1111-1111-111111111111', () =>
      db.query(`SELECT private.sync_job_roll_issues('ORD-3L', $1, 'production_record_delete')`, [out.productionRecord.id])
    ),
    /Not allowed to post roll consumption/i
  );
});

test('GSM variance tolerance and Meters Run warning tolerance default to 5% and are Admin-only editable settings shown in warning text', async () => {
  const db = await setupL2PgliteDb();

  // Default seeds for both GSM and Meters Run warning tolerances are 5%
  const seededSettings = await db.query(
    `SELECT setting_key, setting_value FROM public.system_settings WHERE setting_key IN ('meters_variance_tolerance_pct', 'lamination_adhesive_settings') ORDER BY setting_key`
  );
  const byKey = Object.fromEntries(seededSettings.rows.map((r) => [r.setting_key, r.setting_value]));
  assert.equal(byKey.meters_variance_tolerance_pct, '5');
  assert.equal(JSON.parse(byKey.lamination_adhesive_settings).gsmVarianceTolerancePct, 5);

  // Helper warns with exact tolerance value & never blocks
  const warn = computeAdhesiveGsmVarianceWarning({
    enteredGsm: 2.0,
    computedGsm: 2.1, // 5% diff -> ok at 5%, warns at 3%
    tolerancePct: 3,
    stageLabel: 'L1',
  });
  assert.equal(warn.hasWarning, true);
  assert.equal(warn.tolerancePct, 3);
  assert.match(warn.message, /±3% tolerance/);

  // Non-Admin roles cannot modify meters_variance_tolerance_pct or lamination_adhesive_settings
  for (const uid of [
    '66666666-6666-6666-6666-666666666666',
    '33333333-3333-3333-3333-333333333333',
    '11111111-1111-1111-1111-111111111111',
  ]) {
    await assert.rejects(
      asUser(db, uid, () =>
        db.query(`UPDATE public.system_settings SET setting_value = '12' WHERE setting_key = 'meters_variance_tolerance_pct'`)
      ),
      /Only an Admin can edit meters variance tolerance settings/i
    );
  }
  for (const uid of [
    '66666666-6666-6666-6666-666666666666',
    '33333333-3333-3333-3333-333333333333',
  ]) {
    await assert.rejects(
      asUser(db, uid, () =>
        db.query(`UPDATE public.system_settings SET setting_value = '{"gsmVarianceTolerancePct":12}' WHERE setting_key = 'lamination_adhesive_settings'`)
      ),
      /Only an Admin can edit lamination adhesive settings/i
    );
  }
  // Lamination Operator cannot see lamination_adhesive_settings (0 rows updated) and INSERT is rejected by Admin trigger
  const lamOpAdhUpd = await asUser(db, '11111111-1111-1111-1111-111111111111', () =>
    db.query(`UPDATE public.system_settings SET setting_value = '{"gsmVarianceTolerancePct":12}' WHERE setting_key = 'lamination_adhesive_settings'`)
  );
  assert.equal(lamOpAdhUpd.affectedRows ?? lamOpAdhUpd.rows.length, 0);
  await assert.rejects(
    asUser(db, '11111111-1111-1111-1111-111111111111', () =>
      db.query(`INSERT INTO public.system_settings (setting_key, setting_value) VALUES ('lamination_adhesive_settings', '{"gsmVarianceTolerancePct":12}') ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`)
    ),
    /Only an Admin can edit lamination adhesive settings/i
  );

  // Admin updates both tolerances and server LAM_GSM_L1 flag uses configured tolerance cleanly without blocking
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', true);`);
  await db.query(`UPDATE public.system_settings SET setting_value = '4' WHERE setting_key = 'meters_variance_tolerance_pct'`);
  await db.query(`
    UPDATE public.system_settings
    SET setting_value = '{"ncoParts":100,"ohParts":71,"ncoOhRatioTolerancePct":10,"gsmVarianceTolerancePct":2}'
    WHERE setting_key = 'lamination_adhesive_settings'
  `);
  await db.exec('COMMIT;');

  // Post a run with 2.138 computed vs 2.04 entered (~4.8% gap -> would pass default 5% but fails configured 2%, while still succeeding)
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);`);
  const res = await db.query('SELECT public.post_lamination_run($1::jsonb) AS payload', [JSON.stringify({
    clientRequestId: 'req-custom-gsm-tol-2pct',
    orderId: 'ORD-2L',
    pass: 1,
    inputRolls: [{ barcode: 'SFG-PRT-2L', consumedKg: 50, metersRun: 5000 }],
    substrateRolls: [],
    outputRolls: [{ barcode: 'SFG-2L-TOL-OUT', grossWeightKg: 52, tareWeightKg: 2, netWeightKg: 50, lengthMeters: 5000, widthMm: 800 }],
    stageMeters: 5000,
    wasteMeters: 0,
    adhesiveGsmEntered: 2.04,
    ncoKg: 5,
    ohKg: 3.55,
  })]);
  await db.exec('COMMIT;');
  assert.ok(res.rows[0].payload.run.id);

  const flagsRow = await asUser(db, '55555555-5555-5555-5555-555555555555', () =>
    db.query(`SELECT flags FROM public.production_record_flags WHERE order_id = 'ORD-2L'`)
  );
  const gsmL1 = flagsRow.rows[0].flags.find((f) => f.code === 'LAM_GSM_L1');
  assert.equal(gsmL1.status, 'fail');
  assert.match(gsmL1.message, /limit 2%/);

  // Verify numeric-8 variants ('8', '8.0', ' 8') upgrade to '5', while custom Admin values stay untouched
  const seedUpgradeStart = lamL2FollowupSql.indexOf("INSERT INTO public.system_settings (setting_key, setting_value)\nVALUES ('meters_variance_tolerance_pct'");
  const seedUpgradeEnd = lamL2FollowupSql.indexOf('CREATE OR REPLACE FUNCTION public.guard_meters_variance_tolerance()');
  assert.ok(seedUpgradeStart !== -1 && seedUpgradeEnd !== -1);
  const seedUpgradeSql = lamL2FollowupSql.slice(seedUpgradeStart, seedUpgradeEnd);

  for (const legacyEight of ['8', '8.0', ' 8 ', ' 8.00 ']) {
    await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', true);`);
    await db.query(`UPDATE public.system_settings SET setting_value = $1 WHERE setting_key = 'meters_variance_tolerance_pct'`, [legacyEight]);
    await db.exec('COMMIT;');
    await db.exec(seedUpgradeSql);
    const afterUpgrade = await db.query(`SELECT setting_value FROM public.system_settings WHERE setting_key = 'meters_variance_tolerance_pct'`);
    assert.equal(afterUpgrade.rows[0].setting_value, '5', `Expected '${legacyEight}' to upgrade to '5'`);
  }

  for (const customVal of ['6', '8.5', '10']) {
    await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', true);`);
    await db.query(`UPDATE public.system_settings SET setting_value = $1 WHERE setting_key = 'meters_variance_tolerance_pct'`, [customVal]);
    await db.exec('COMMIT;');
    await db.exec(seedUpgradeSql);
    const afterCustom = await db.query(`SELECT setting_value FROM public.system_settings WHERE setting_key = 'meters_variance_tolerance_pct'`);
    assert.equal(afterCustom.rows[0].setting_value, customVal, `Expected Admin value '${customVal}' not to be overwritten`);
  }

  // Verify DocumentSettings and ProductionRecordManagement wire the configured tolerance values without hard-coding
  const docSettingsSrc = fs.readFileSync(path.join(root, 'src/components/DocumentSettings.jsx'), 'utf8');
  assert.match(docSettingsSrc, /data-testid="production-warning-tolerances-setting"/);
  assert.match(docSettingsSrc, /isAdminRole\(currentUser\)[\s\S]*?meters-variance-tolerance-input[\s\S]*?gsm-variance-tolerance-input/);
  const prodMgmtSrc = fs.readFileSync(path.join(root, 'src/components/ProductionRecordManagement.jsx'), 'utf8');
  assert.match(prodMgmtSrc, /computeAdhesiveGsmVarianceWarning/);
  assert.match(prodMgmtSrc, /production-record-adhesive-gsm-warning/);
});

test('Lamination Operator reads lamination_order_progress without direct SELECT on production_records and with no wastage fields', async () => {
  const db = await setupL2PgliteDb();

  // Post a lamination run as Lamination Operator so posted_runs is populated on ORD-3L
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);`);
  const postedRun = await db.query('SELECT public.post_lamination_run($1::jsonb) AS payload', [JSON.stringify({
    clientRequestId: 'req-op-progress-3l',
    orderId: 'ORD-3L',
    pass: 1,
    inputRolls: [{ barcode: 'SFG-PRT-3L', consumedKg: 50, metersRun: 2500 }],
    substrateRolls: [{ barcode: 'RM-SUB-100', consumedKg: 40 }],
    outputRolls: [{ barcode: 'SFG-3L-OP-L1', grossWeightKg: 52, tareWeightKg: 2, netWeightKg: 50, lengthMeters: 2500, widthMm: 800 }],
    stageMeters: 2500,
    wasteMeters: 4,
    wastePlainSubstrateKg: 1.5,
    wasteLaminateKg: 0.9,
    adhesiveGsmEntered: 1.8,
    ncoKg: 3,
    ohKg: 2.13,
  })]);
  await db.exec('COMMIT;');
  const expectedRunId = postedRun.rows[0].payload.run.id;

  // Also seed higher legacy production record progress with wastage columns populated,
  // plus a 1-layer order that happens to have kg in SFG/production_records (must stay excluded when resolved_passes = 0)
  await db.exec(`
    INSERT INTO public.production_records (
      id, order_id, job_name, job_code, status,
      qty_lamination_l1, qty_second_pass_l2,
      lamination_plain_substrate_wastage_kg, laminate_wastage_kg,
      total_wastage_kg, wastage_percentage
    ) VALUES (
      'REC-HIST-3L', 'ORD-3L', 'Triplex Chips', 'SKU-3L', 'Lamination Completed',
      72.5, 118.25, 4.1, 2.3, 6.4, 5.4
    );

    INSERT INTO public.job_masters (id, job_name, sku_code, printing, layers)
    VALUES ('JM-1L-KG', 'Mono PET Roll', 'SKU-1L-KG', 'Reverse', '[{"id":1,"filmType":"PET","micron":12}]'::jsonb);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, job_details)
    VALUES ('ORD-1L-KG', 'Mono PET Roll', 'Acme', 100, '{"jobMasterId":"JM-1L-KG","jobCode":"SKU-1L-KG"}'::jsonb);
    INSERT INTO public.sfg_goods (sfg_batch_code, sfg_type, order_id, job_name, total_net_kg, available_kg, status)
    VALUES ('SFG-1L-ACCIDENT', 'Laminated (Pass 1)', 'ORD-1L-KG', 'Mono PET Roll', 45, 45, 'In Stock (SFG)');
    INSERT INTO public.production_records (id, order_id, job_name, status, qty_lamination_l1)
    VALUES ('REC-1L-KG', 'ORD-1L-KG', 'Mono PET Roll', 'Lamination Completed', 45);

    -- Simulate strict privilege + RLS lock on production_records for operators
    REVOKE ALL ON public.production_records FROM authenticated;
    ALTER TABLE public.production_records ENABLE ROW LEVEL SECURITY;
    CREATE POLICY pr_prod_only ON public.production_records
      FOR SELECT TO authenticated
      USING (private.can_any(ARRAY['production_records']));
  `);

  // 1) Migration must NOT grant direct SELECT on production_records or set security_invoker on lamination_order_progress, and must document the 8 columns via COMMENT ON VIEW
  assert.doesNotMatch(lamL2FollowupSql, /GRANT\s+SELECT\s+ON\s+(TABLE\s+)?(public\.)?production_records\b/i);
  assert.doesNotMatch(lamL2FollowupSql, /CREATE\s+(OR\s+REPLACE\s+)?VIEW\s+public\.lamination_order_progress\s+WITH\s*\(/i);
  const viewOpts = await db.query(`SELECT reloptions FROM pg_class WHERE oid = 'public.lamination_order_progress'::regclass`);
  assert.equal(viewOpts.rows[0].reloptions, null);
  assert.match(lamL2FollowupSql, /COMMENT\s+ON\s+VIEW\s+public\.lamination_order_progress\s+IS/i);
  const viewComment = await db.query(`SELECT pg_catalog.obj_description('public.lamination_order_progress'::regclass, 'pg_class') AS comment`);
  assert.match(viewComment.rows[0].comment || '', /8 operator-safe columns/i);

  // 2) Lamination Operator is denied direct SELECT on public.production_records
  await assert.rejects(
    asUser(db, '11111111-1111-1111-1111-111111111111', () =>
      db.query('SELECT id, qty_lamination_l1 FROM public.production_records')
    ),
    /permission denied/i
  );

  // 3) Lamination Operator reads public.lamination_order_progress cleanly with zero wastage, adhesive, or flag columns
  const lamOpProgress = await asUser(db, '11111111-1111-1111-1111-111111111111', () =>
    db.query(`SELECT * FROM public.lamination_order_progress ORDER BY order_id`)
  );
  const colNames = lamOpProgress.fields.map((f) => f.name);
  assert.deepEqual(colNames, [
    'order_id',
    'lamination_passes',
    'l1_output_kg',
    'l2_output_kg',
    'last_pass_output_kg',
    'target_kg',
    'progress_pct',
    'posted_runs',
  ]);
  for (const col of colNames) {
    assert.doesNotMatch(col, /wastage|waste|adhesive|gsm|nco|oh|flag|allowance/i);
  }

  const ord3l = lamOpProgress.rows.find((r) => r.order_id === 'ORD-3L');
  assert.ok(ord3l);
  // 1-layer order must NEVER appear even when SFG / production_records kg exist
  assert.equal(lamOpProgress.rows.some((r) => r.order_id === 'ORD-1L-KG'), false);
  assert.equal(Number(ord3l.lamination_passes), 2);
  assert.equal(Number(ord3l.l1_output_kg), 122.5);
  assert.equal(Number(ord3l.l2_output_kg), 118.25);
  assert.equal(Number(ord3l.last_pass_output_kg), 118.25);
  assert.equal(Number(ord3l.target_kg), 200);
  assert.equal(Number(ord3l.progress_pct), 59.13);
  assert.equal(Array.isArray(ord3l.posted_runs), true);
  assert.equal(ord3l.posted_runs.length, 1);
  assert.deepEqual(Object.keys(ord3l.posted_runs[0]).sort(), ['id', 'outputKg', 'pass', 'postedAt']);
  assert.equal(ord3l.posted_runs[0].id, expectedRunId);
  assert.equal(ord3l.posted_runs[0].pass, 1);
  assert.equal(ord3l.posted_runs[0].outputKg, 50);
  assert.ok(ord3l.posted_runs[0].postedAt);

  // 4) Printing Operator cannot read lamination_order_progress (0 rows)
  const printOpProgress = await asUser(db, '44444444-4444-4444-4444-444444444444', () =>
    db.query(`SELECT * FROM public.lamination_order_progress`)
  );
  assert.equal(printOpProgress.rows.length, 0);
});

test('20261206120000 leftovers: upgrades 8/8./8.0/+08 to 5 keeping 7, grants SELECT-only on view, and treats layer_cnt=0 Surface as unknown', async () => {
  const db = await setupL2PgliteDb();

  // 1) Migration upgrades '8', '8.', '8.0', '+08' -> '5' while leaving '7' untouched
  const tolUpdateStart = lamL2LeftoversSql.indexOf('UPDATE public.system_settings');
  const tolUpdateEnd = lamL2LeftoversSql.indexOf('-- 2. Treat layer_cnt = 0');
  assert.ok(tolUpdateStart !== -1 && tolUpdateEnd !== -1);
  const tolUpdateSql = lamL2LeftoversSql.slice(tolUpdateStart, tolUpdateEnd);

  for (const legacyEight of ['8', '8.', '8.0', '+08']) {
    await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', true);`);
    await db.query(`UPDATE public.system_settings SET setting_value = $1 WHERE setting_key = 'meters_variance_tolerance_pct'`, [legacyEight]);
    await db.exec('COMMIT;');
    await db.exec(tolUpdateSql);
    const upgraded = await db.query(`SELECT setting_value FROM public.system_settings WHERE setting_key = 'meters_variance_tolerance_pct'`);
    assert.equal(upgraded.rows[0].setting_value, '5', `Expected '${legacyEight}' to upgrade to '5'`);
  }

  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', true);`);
  await db.query(`UPDATE public.system_settings SET setting_value = '7' WHERE setting_key = 'meters_variance_tolerance_pct'`);
  await db.exec('COMMIT;');
  await db.exec(tolUpdateSql);
  const untouched = await db.query(`SELECT setting_value FROM public.system_settings WHERE setting_key = 'meters_variance_tolerance_pct'`);
  assert.equal(untouched.rows[0].setting_value, '7');

  // 2) authenticated has ONLY SELECT on public.lamination_order_progress
  const privRes = await db.query(`
    SELECT
      has_table_privilege('authenticated', 'public.lamination_order_progress', 'SELECT') AS can_select,
      has_table_privilege('authenticated', 'public.lamination_order_progress', 'INSERT') AS can_insert,
      has_table_privilege('authenticated', 'public.lamination_order_progress', 'UPDATE') AS can_update,
      has_table_privilege('authenticated', 'public.lamination_order_progress', 'DELETE') AS can_delete,
      has_table_privilege('anon', 'public.lamination_order_progress', 'SELECT') AS anon_select
  `);
  assert.equal(privRes.rows[0].can_select, true);
  assert.equal(privRes.rows[0].can_insert, false);
  assert.equal(privRes.rows[0].can_update, false);
  assert.equal(privRes.rows[0].can_delete, false);
  assert.equal(privRes.rows[0].anon_select, false);

  // 3) layer_cnt = 0 Surface job WITH routing -> passes = routing count, appears in progress view, post allowed
  //    layer_cnt = 0 Surface job WITHOUT routing -> unknown (null), post allowed
  //    layer_cnt = 1 Surface job WITH routing -> passes = 0, post rejected
  await db.exec(`
    INSERT INTO public.job_masters (id, job_name, sku_code, printing, layers, process_routing) VALUES
      ('JM-0S-ROUTE', 'Surface Zero Layer Routed', 'SKU-0S-R', 'Surface', '[]'::jsonb, '[{"operation":"Printing"},{"operation":"Solventless Lamination"}]'::jsonb),
      ('JM-0S-PLAIN', 'Surface Zero Layer Plain', 'SKU-0S-P', 'Surface', '[]'::jsonb, '[]'::jsonb),
      ('JM-1S-ROUTE', 'Surface One Layer Routed', 'SKU-1S-R', 'Surface', '[{"id":1,"filmType":"BOPP","micron":25}]'::jsonb, '[{"operation":"Solventless Lamination"}]'::jsonb);

    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, job_details) VALUES
      ('ORD-0S-ROUTE', 'Surface Zero Layer Routed', 'Acme', 100, '{"jobMasterId":"JM-0S-ROUTE","jobCode":"SKU-0S-R"}'::jsonb),
      ('ORD-0S-PLAIN', 'Surface Zero Layer Plain', 'Acme', 100, '{"jobMasterId":"JM-0S-PLAIN","jobCode":"SKU-0S-P"}'::jsonb),
      ('ORD-1S-ROUTE', 'Surface One Layer Routed', 'Acme', 100, '{"jobMasterId":"JM-1S-ROUTE","jobCode":"SKU-1S-R"}'::jsonb);

    INSERT INTO public.sfg_goods (sfg_batch_code, sfg_type, order_id, job_name, film_type, micron, width_mm, total_gross_kg, total_net_kg, consumed_kg, available_kg, total_meters, status) VALUES
      ('SFG-0S-R', 'Printed Rolls', 'ORD-0S-ROUTE', 'Surface Zero Layer Routed', 'PET', 12, 800, 60, 60, 0, 60, 4000, 'In Stock (SFG)'),
      ('SFG-0S-P', 'Printed Rolls', 'ORD-0S-PLAIN', 'Surface Zero Layer Plain', 'PET', 12, 800, 60, 60, 0, 60, 4000, 'In Stock (SFG)'),
      ('SFG-1S-R', 'Printed Rolls', 'ORD-1S-ROUTE', 'Surface One Layer Routed', 'BOPP', 25, 800, 60, 60, 0, 60, 4000, 'In Stock (SFG)');
  `);

  const routedSpec = await db.query(`SELECT private.resolve_lamination_job_spec(o.*, NULL, '') AS spec FROM public.orders o WHERE o.id = 'ORD-0S-ROUTE'`);
  assert.equal(routedSpec.rows[0].spec.layerCount, 0);
  assert.equal(routedSpec.rows[0].spec.laminationPasses, 1);

  const plainSpec = await db.query(`SELECT private.resolve_lamination_job_spec(o.*, NULL, '') AS spec FROM public.orders o WHERE o.id = 'ORD-0S-PLAIN'`);
  assert.equal(plainSpec.rows[0].spec.layerCount, 0);
  assert.equal(plainSpec.rows[0].spec.laminationPasses, null);

  const oneLayerSpec = await db.query(`SELECT private.resolve_lamination_job_spec(o.*, NULL, '') AS spec FROM public.orders o WHERE o.id = 'ORD-1S-ROUTE'`);
  assert.equal(oneLayerSpec.rows[0].spec.layerCount, 1);
  assert.equal(oneLayerSpec.rows[0].spec.laminationPasses, 0);

  // Post allowed on 0-layer Surface with routing AND 0-layer Surface without routing; rejected on 1-layer Surface
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);`);
  const postRouted = await db.query('SELECT public.post_lamination_run($1::jsonb) AS res', [JSON.stringify({
    clientRequestId: 'req-0s-routed',
    orderId: 'ORD-0S-ROUTE',
    pass: 1,
    inputRolls: [{ barcode: 'SFG-0S-R', consumedKg: 40, metersRun: 2000 }],
    substrateRolls: [{ barcode: 'RM-SUB-100', consumedKg: 40 }],
    outputRolls: [{ barcode: 'SFG-0S-R-OUT', grossWeightKg: 84, tareWeightKg: 4, netWeightKg: 80, lengthMeters: 2000, widthMm: 800 }],
    stageMeters: 2000,
    wasteMeters: 0,
    adhesiveGsmEntered: 1.5,
    ncoKg: 2,
    ohKg: 1.42,
  })]);
  await db.exec('COMMIT;');
  assert.ok(postRouted.rows[0].res.run.id);

  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);`);
  const postPlain = await db.query('SELECT public.post_lamination_run($1::jsonb) AS res', [JSON.stringify({
    clientRequestId: 'req-0s-plain',
    orderId: 'ORD-0S-PLAIN',
    pass: 1,
    inputRolls: [{ barcode: 'SFG-0S-P', consumedKg: 40, metersRun: 2000 }],
    substrateRolls: [],
    outputRolls: [{ barcode: 'SFG-0S-P-OUT', grossWeightKg: 42, tareWeightKg: 2, netWeightKg: 40, lengthMeters: 2000, widthMm: 800 }],
    stageMeters: 2000,
    wasteMeters: 0,
    adhesiveGsmEntered: 1.5,
    ncoKg: 2,
    ohKg: 1.42,
  })]);
  await db.exec('COMMIT;');
  assert.ok(postPlain.rows[0].res.run.id);

  await assert.rejects(
    asUser(db, '11111111-1111-1111-1111-111111111111', () => db.query('SELECT public.post_lamination_run($1::jsonb)', [JSON.stringify({
      clientRequestId: 'req-1s-reject',
      orderId: 'ORD-1S-ROUTE',
      pass: 1,
      inputRolls: [{ barcode: 'SFG-1S-R', consumedKg: 40, metersRun: 2000 }],
      substrateRolls: [],
      outputRolls: [{ barcode: 'SFG-1S-R-OUT', grossWeightKg: 42, tareWeightKg: 2, netWeightKg: 40, lengthMeters: 2000, widthMm: 800 }],
      stageMeters: 2000,
      wasteMeters: 0,
      adhesiveGsmEntered: 1.5,
      ncoKg: 2,
      ohKg: 1.42,
    })])),
    /Single-layer Reverse and Surface jobs do not enter lamination/i
  );

  // Progress view includes ORD-0S-ROUTE with lamination_passes = 1
  const prog0s = await asUser(db, '11111111-1111-1111-1111-111111111111', () =>
    db.query(`SELECT order_id, lamination_passes FROM public.lamination_order_progress WHERE order_id IN ('ORD-0S-ROUTE', 'ORD-1S-ROUTE') ORDER BY order_id`)
  );
  assert.deepEqual(prog0s.rows, [{ order_id: 'ORD-0S-ROUTE', lamination_passes: 1 }]);
});

test('20261206121000 mass ceiling: ref + 0.05 posts; ref + 0.06 rejects atomically without modifying stock/ledger/runs; Pass 2 checked independently', async () => {
  const db = await setupL2PgliteDb();

  // Seed separate substrate roll for clean 0.05 / 0.06 / Pass 2 balance assertions
  await db.exec(`
    INSERT INTO public.inventory_rolls (barcode_id, roll_type, item_id, item_name, film_type, micron, width_mm, gross_weight_kg, net_weight_kg, available_weight_kg, length_meters, status) VALUES
      ('RM-MC-1', 'RAW_MATERIAL', 'INVT-FILM-SUB', 'METPET 12µ', 'METPET', 12, 800, 50, 50, 50, 4000, 'In Stock (RM)'),
      ('RM-MC-2', 'RAW_MATERIAL', 'INVT-FILM-SUB', 'METPET 12µ', 'METPET', 12, 800, 50, 50, 50, 4000, 'In Stock (RM)');
  `);

  const snapState = async () => {
    const sfg = await db.query(`SELECT sfg_batch_code, consumed_kg, available_kg, status FROM public.sfg_goods ORDER BY sfg_batch_code`);
    const inv = await db.query(`SELECT id, stock_qty_kg FROM public.inventory ORDER BY id`);
    const runs = await db.query(`SELECT id FROM public.lamination_runs ORDER BY id`);
    const ledger = await db.query(`SELECT id, qty_kg FROM public.inventory_ledger_entries ORDER BY id`);
    return { sfg: sfg.rows, inv: inv.rows, runs: runs.rows, ledger: ledger.rows };
  };

  // 1) Over ceiling on Pass 1 (ref = 40 + 40 + 5 + 3.55 = 88.55; output = 88.61 = ref + 0.06 -> REJECT)
  const beforeOverL1 = await snapState();
  await assert.rejects(
    asUser(db, '11111111-1111-1111-1111-111111111111', () => db.query('SELECT public.post_lamination_run($1::jsonb)', [JSON.stringify({
      clientRequestId: 'req-mc-over-l1',
      orderId: 'ORD-3L',
      pass: 1,
      inputRolls: [{ barcode: 'SFG-PRT-3L', consumedKg: 40, metersRun: 2000 }],
      substrateRolls: [{ barcode: 'RM-MC-1', consumedKg: 40 }],
      outputRolls: [{ barcode: 'SFG-MC-OVER-1', grossWeightKg: 88.61, tareWeightKg: 0, netWeightKg: 88.61, lengthMeters: 2000, widthMm: 800 }],
      stageMeters: 2000,
      wasteMeters: 0,
      adhesiveGsmEntered: 1.5,
      ncoKg: 5,
      ohKg: 3.55,
    })])),
    /Lamination \(Pass 1\): output \(88\.61 kg\) exceeds parent \+ substrate \+ adhesive \(88\.55 kg\) by 0\.06 kg \(limit 0\.05 kg slack\)\./
  );
  const afterOverL1 = await snapState();
  assert.deepEqual(afterOverL1, beforeOverL1);

  // 2) Exactly ref + 0.05 on Pass 1 (ref = 88.55, output = 88.60) -> SUCCEEDS
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);`);
  const postOkL1 = await db.query('SELECT public.post_lamination_run($1::jsonb) AS res', [JSON.stringify({
    clientRequestId: 'req-mc-ok-l1',
    orderId: 'ORD-3L',
    pass: 1,
    inputRolls: [{ barcode: 'SFG-PRT-3L', consumedKg: 40, metersRun: 2000 }],
    substrateRolls: [{ barcode: 'RM-MC-1', consumedKg: 40 }],
    outputRolls: [{ barcode: 'SFG-MC-L1-OUT', grossWeightKg: 88.60, tareWeightKg: 0, netWeightKg: 88.60, lengthMeters: 2000, widthMm: 800 }],
    stageMeters: 2000,
    wasteMeters: 0,
    adhesiveGsmEntered: 1.5,
    ncoKg: 5,
    ohKg: 3.55,
  })]);
  await db.exec('COMMIT;');
  assert.equal(postOkL1.rows[0].res.idempotent, false);

  // 3) Pass 2 checked independently: ref = 50 + 30 + 3 + 2.13 = 85.13; output 85.19 (+0.06) -> REJECTED without DB changes
  const beforeOverL2 = await snapState();
  await assert.rejects(
    asUser(db, '11111111-1111-1111-1111-111111111111', () => db.query('SELECT public.post_lamination_run($1::jsonb)', [JSON.stringify({
      clientRequestId: 'req-mc-over-l2',
      orderId: 'ORD-3L',
      pass: 2,
      inputRolls: [{ barcode: 'SFG-MC-L1-OUT', consumedKg: 50, metersRun: 1000 }],
      substrateRolls: [{ barcode: 'RM-MC-2', consumedKg: 30 }],
      outputRolls: [{ barcode: 'SFG-MC-OVER-2', grossWeightKg: 85.19, tareWeightKg: 0, netWeightKg: 85.19, lengthMeters: 1000, widthMm: 800 }],
      stageMeters: 1000,
      wasteMeters: 0,
      adhesiveGsmEntered: 1.5,
      ncoKg: 3,
      ohKg: 2.13,
    })])),
    /Lamination \(Pass 2\): output \(85\.19 kg\) exceeds parent \+ substrate \+ adhesive \(85\.13 kg\) by 0\.06 kg \(limit 0\.05 kg slack\)\./
  );
  const afterOverL2 = await snapState();
  assert.deepEqual(afterOverL2, beforeOverL2);

  // 4) Pass 2 at ref + 0.05 (85.18 kg) -> SUCCEEDS
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);`);
  const postOkL2 = await db.query('SELECT public.post_lamination_run($1::jsonb) AS res', [JSON.stringify({
    clientRequestId: 'req-mc-ok-l2',
    orderId: 'ORD-3L',
    pass: 2,
    inputRolls: [{ barcode: 'SFG-MC-L1-OUT', consumedKg: 50, metersRun: 1000 }],
    substrateRolls: [{ barcode: 'RM-MC-2', consumedKg: 30 }],
    outputRolls: [{ barcode: 'SFG-MC-L2-OUT', grossWeightKg: 85.18, tareWeightKg: 0, netWeightKg: 85.18, lengthMeters: 1000, widthMm: 800 }],
    stageMeters: 1000,
    wasteMeters: 0,
    adhesiveGsmEntered: 1.5,
    ncoKg: 3,
    ohKg: 2.13,
  })]);
  await db.exec('COMMIT;');
  assert.equal(postOkL2.rows[0].res.run.pass, 2);
});
