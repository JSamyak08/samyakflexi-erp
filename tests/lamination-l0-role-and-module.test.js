import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { PGlite } from '@electric-sql/pglite';

await register(new URL('../scripts/resolve-js-hook.mjs', import.meta.url));

const { SYSTEM_ROLES } = await import('../src/roles.js');
const { PLANT_ROLE_OPTIONS, assignedRolesOf, normalizeAssignedRoles } = await import('../src/assignedRoles.js');
const { SFG_VIEW_ONLY_ROLES } = await import('../src/sfgStoreAccess.js');
const { ALLOWANCE_HIDDEN_ROLES, canSeeWastageAllowances } = await import('../src/utils/wastageAllowances.js');
const { INK_COST_HIDDEN_ROLES, canSeeInkCosting } = await import('../src/utils/inkCostVisibility.js');
const { canSeeServerCheckFlags } = await import('../src/utils/serverValidationRules.js');
const {
  ALL_MODULES,
  LAMINATION_EDIT_ROLES,
  applyLaminationDefaults,
  generateFullRolePermissions,
} = await import('../src/factoryStore.js');
const {
  BOOT_NEEDS,
  firstAllowedModule,
  nextModuleForDeniedTab,
  roleCanEditLamination,
  roleCanEditSfgStore,
  roleHasModule,
  roleNeedsAny,
} = await import('../src/bootAccess.js');
const { buildCanonical, parseLocation } = await import('../src/utils/slugRouter.js');

const root = path.resolve(import.meta.dirname, '..');
const migrationSql = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261204130000_lamination_role_and_module.sql'),
  'utf8',
);
const writeTightenSql = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261204140000_tighten_lamination_write_policies.sql'),
  'utf8',
);

test('Lamination Operator role, module key, view-only boundaries, and defaults are registered cleanly', () => {
  assert.equal(SYSTEM_ROLES.includes('Lamination Operator'), true);
  assert.equal(ALL_MODULES.some((mod) => mod.key === 'lamination'), true);
  const option = PLANT_ROLE_OPTIONS.find((item) => item.role === 'Lamination Operator');
  assert.equal(option?.dept, 'Solventless Lamination');
  assert.deepEqual(normalizeAssignedRoles(['Lamination Operator']), ['Lamination Operator']);

  assert.equal(SFG_VIEW_ONLY_ROLES.includes('Lamination Operator'), true);
  assert.equal(ALLOWANCE_HIDDEN_ROLES.includes('Lamination Operator'), true);
  assert.equal(INK_COST_HIDDEN_ROLES.includes('Lamination Operator'), true);

  const defaults = generateFullRolePermissions(false);
  assert.equal(defaults['Lamination Operator'].lamination, true);
  assert.equal(defaults['Lamination Operator'].sfg_store, 'view');
  assert.equal(defaults['Lamination Operator'].production_records, false);
  assert.equal(defaults['Lamination Operator'].inventory, false);
  assert.equal(defaults['Lamination Operator'].printing_scheduler, false);
  assert.equal(defaults['Lamination Operator'].pellet_fuel, false);
  assert.equal(defaults['Lamination Operator'].barcodes, false);
  assert.equal(defaults['Lamination Operator'].audit_logs, false);

  assert.equal(defaults.Admin.lamination, true);
  assert.equal(defaults['Plant Manager'].lamination, true);
  assert.equal(defaults['Production Manager'].lamination, true);
  assert.equal(defaults['Store Manager'].lamination, 'view');
  assert.equal(defaults['Printing Operator'].lamination, false);
  assert.equal(defaults['Shop Floor Operator'].lamination, false);
  assert.equal(defaults['Sales Manager'].lamination, false);

  assert.equal(roleHasModule(defaults, 'Lamination Operator', 'lamination'), true);
  assert.equal(roleHasModule(defaults, 'Lamination Operator', 'sfg_store'), true);
  assert.equal(roleHasModule(defaults, 'Lamination Operator', 'production_records'), false);
  assert.equal(roleCanEditLamination(defaults, 'Lamination Operator'), true);
  assert.equal(roleCanEditSfgStore(defaults, 'Lamination Operator'), false);

  assert.equal(roleHasModule(defaults, 'Store Manager', 'lamination'), true);
  assert.equal(roleCanEditLamination(defaults, 'Store Manager'), false);

  assert.equal(firstAllowedModule(defaults, 'Lamination Operator'), 'lamination');
  assert.equal(nextModuleForDeniedTab(defaults, 'Lamination Operator', 'production_records'), 'lamination');

  assert.equal(canSeeWastageAllowances({ role: 'Lamination Operator' }), false);
  assert.equal(canSeeServerCheckFlags({ role: 'Lamination Operator' }), false);
  assert.equal(canSeeInkCosting({ role: 'Lamination Operator' }), false);

  assert.equal(roleNeedsAny(defaults, 'Lamination Operator', BOOT_NEEDS.orders), true);
  assert.equal(roleNeedsAny(defaults, 'Lamination Operator', BOOT_NEEDS.jobMasters), true);
  assert.equal(roleNeedsAny(defaults, 'Lamination Operator', BOOT_NEEDS.sfg), true);
  assert.equal(roleNeedsAny(defaults, 'Lamination Operator', BOOT_NEEDS.rolls), true);
  assert.equal(roleNeedsAny(defaults, 'Lamination Operator', BOOT_NEEDS.productionRecords), false);

  const filled = applyLaminationDefaults({
    'Store Manager': { inventory: true },
    'Production Manager': { production_records: true, lamination: false },
    'Lamination Operator': {},
  });
  assert.equal(filled['Store Manager'].lamination, 'view');
  assert.equal(filled['Production Manager'].lamination, false);
  assert.equal(filled['Lamination Operator'].lamination, true);
  assert.deepEqual(LAMINATION_EDIT_ROLES, ['Admin', 'Plant Manager', 'Production Manager', 'Lamination Operator']);
});

test('slugRouter resolves /lamination queue, jobs/:orderId, and completed sections cleanly', () => {
  const queueRoute = parseLocation({ pathname: '/lamination', search: '', hash: '' });
  assert.equal(queueRoute.unknown, false);
  assert.equal(queueRoute.tab, 'lamination');
  assert.equal(queueRoute.section, 'queue');

  const jobRoute = parseLocation({ pathname: '/lamination/jobs/ORD-123', search: '', hash: '' });
  assert.equal(jobRoute.unknown, false);
  assert.equal(jobRoute.tab, 'lamination');
  assert.equal(jobRoute.section, 'job');
  assert.equal(jobRoute.params.orderId, 'ORD-123');
  assert.equal(buildCanonical('lamination', { section: 'job', orderId: 'ORD-123' }), '/lamination/jobs/ORD-123');

  const completedRoute = parseLocation({ pathname: '/lamination/completed', search: '', hash: '' });
  assert.equal(completedRoute.unknown, false);
  assert.equal(completedRoute.tab, 'lamination');
  assert.equal(completedRoute.section, 'completed');
});

test('LaminationQueue shell, App navigation, MobileBottomNav, and UserManagement wire L-0 safely', () => {
  const queueSrc = fs.readFileSync(path.join(root, 'src/components/LaminationQueue.jsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8');
  const mobileSrc = fs.readFileSync(path.join(root, 'src/components/MobileBottomNav.jsx'), 'utf8');
  const userMgmtSrc = fs.readFileSync(path.join(root, 'src/components/UserManagement.jsx'), 'utf8');

  assert.match(queueSrc, /data-testid="lamination-queue-shell"/);
  assert.match(queueSrc, /EN \/ हिं/);
  assert.match(queueSrc, /data-testid="lamination-view-only-banner"/);
  assert.doesNotMatch(queueSrc, /wastageAllowances|meters_variance|serverCheckFlags/i);

  assert.match(appSrc, /import LaminationQueue from '\.\/components\/LaminationQueue'/);
  assert.match(appSrc, /applyLaminationDefaults/);
  assert.match(appSrc, /isTabAllowed\('lamination'\)/);
  assert.match(appSrc, /activeTab === 'lamination' && \(\s*<LaminationQueue/);

  assert.match(mobileSrc, /isLaminationAllowed/);
  assert.match(mobileSrc, /isSfgStoreAllowed/);
  assert.match(userMgmtSrc, /mod\.key === 'sfg_store' \|\| mod\.key === 'lamination'/);
  assert.deepEqual(assignedRolesOf({ role: 'Lamination Operator' }), ['Lamination Operator']);
});

test('Migration 20261204130000 enforces Lamination Operator and role-by-role RLS rules idempotently', async () => {
  assert.ok('20261204130000' > '20261204120000');
  const mAllowances = fs.readFileSync(path.join(root, 'supabase/migrations/20261202100000_wastage_allowances_and_job_printing.sql'), 'utf8');
  const mChecks = fs.readFileSync(path.join(root, 'supabase/migrations/20261203100000_production_server_checks.sql'), 'utf8');
  const mRoleGates = fs.readFileSync(path.join(root, 'supabase/migrations/20261204120000_role_gates_flags_and_allowances.sql'), 'utf8');

  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE anon NOINHERIT;
    CREATE ROLE authenticated NOINHERIT;
    GRANT USAGE ON SCHEMA public TO anon, authenticated;
    GRANT USAGE ON SCHEMA private TO authenticated;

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

    CREATE TABLE public.role_permissions (
      role text PRIMARY KEY,
      permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT '2026-01-01T00:00:00Z'
    );

    CREATE TABLE public.system_settings (
      setting_key text PRIMARY KEY,
      setting_value jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.sfg_goods (
      id text PRIMARY KEY,
      sfg_batch_code text
    );
    CREATE TABLE public.inventory_rolls (
      id text PRIMARY KEY,
      barcode_id text
    );
    CREATE TABLE public.orders (id text PRIMARY KEY);
    CREATE TABLE public.job_masters (id text PRIMARY KEY, printing text, printing_process text);
    CREATE TABLE public.inventory (id text PRIMARY KEY);
    CREATE TABLE public.printing_machines (id text PRIMARY KEY);
    CREATE TABLE public.production_records (
      id text PRIMARY KEY,
      order_id text,
      printing_input_meters numeric,
      printing_waste_meters numeric,
      lamination_meters_l1 numeric,
      lamination_waste_meters_l1 numeric,
      lamination_meters_l2 numeric,
      lamination_waste_meters_l2 numeric,
      slitting_meters numeric,
      slitting_waste_meters numeric,
      pouching_meters numeric,
      pouching_waste_meters numeric,
      qty_pouching_pcs numeric
    );

    INSERT INTO public.role_permissions (role, permissions) VALUES
      ('Admin', '{"dashboard":true}'::jsonb),
      ('Plant Manager', '{"dashboard":true,"sfg_store":true,"production_records":true}'::jsonb),
      ('Production Manager', '{"dashboard":true,"sfg_store":true,"production_records":true}'::jsonb),
      ('Store Manager', '{"inventory":true,"sfg_store":true}'::jsonb),
      ('Printing Operator', '{"inventory":true,"printing_scheduler":true,"sfg_store":"view"}'::jsonb),
      ('Sales Manager', '{"sales":true}'::jsonb);

    INSERT INTO public.system_settings (setting_key, setting_value) VALUES
      ('wastage_allowances', '{"printing":{"defaultPct":3}}'::jsonb),
      ('lamination_adhesive_settings', '{"ncoParts":100,"ohParts":71}'::jsonb);

    INSERT INTO public.sfg_goods (id, sfg_batch_code) VALUES ('SFG-1', 'SFG-BC-1');
    INSERT INTO public.inventory_rolls (id, barcode_id) VALUES ('ROLL-1', 'RM-BC-1');
    INSERT INTO public.orders (id) VALUES ('ORD-1');
    INSERT INTO public.job_masters (id, printing) VALUES ('JM-1', 'Reverse');
    INSERT INTO public.inventory (id) VALUES ('INV-1');
    INSERT INTO public.printing_machines (id) VALUES ('PM-1');
    INSERT INTO public.production_records (id, order_id) VALUES ('PR-1', 'ORD-1');

    CREATE OR REPLACE FUNCTION private.app_roles()
    RETURNS text[] LANGUAGE sql STABLE AS $$
      SELECT ARRAY[]::text[];
    $$;

    CREATE OR REPLACE FUNCTION private.can_edit_sfg_store(modules text[])
    RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT false;
    $$;

    CREATE OR REPLACE FUNCTION private.has_role(allowed text[])
    RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT EXISTS (
        SELECT 1 FROM unnest(private.app_roles()) AS r(name)
        WHERE r.name = ANY(allowed)
      );
    $$;

    CREATE OR REPLACE FUNCTION private.can_any(modules text[])
    RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT EXISTS (
        SELECT 1
        FROM unnest(private.app_roles()) AS granted(role_name)
        WHERE granted.role_name = 'Admin'
           OR EXISTS (
             SELECT 1
             FROM public.role_permissions rp, unnest(modules) m(module_key)
             WHERE rp.role = granted.role_name
               AND rp.permissions -> m.module_key = 'true'::jsonb
           )
      );
    $$;

    CREATE OR REPLACE FUNCTION private.can_read_sfg_store(modules text[])
    RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT private.can_edit_sfg_store(modules)
          OR private.can_any(modules || ARRAY['sfg_store']::text[])
          OR EXISTS (
            SELECT 1 FROM unnest(private.app_roles()) AS g(role_name)
            JOIN public.role_permissions rp ON rp.role = g.role_name
            WHERE rp.permissions ->> 'sfg_store' = 'view'
          );
    $$;

    -- Baseline table policies prior to 20261204130000 (install_module_access was already dropped)
    ALTER TABLE public.inventory_rolls ENABLE ROW LEVEL SECURITY;
    CREATE POLICY inventory_rolls_access ON public.inventory_rolls FOR ALL TO authenticated
      USING (private.can_any(ARRAY['inventory','material_indents','production_records','printing_scheduler']))
      WITH CHECK (private.can_any(ARRAY['inventory','material_indents','production_records','printing_scheduler']));

    ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
    CREATE POLICY orders_access ON public.orders FOR ALL TO authenticated
      USING (private.can_any(ARRAY['orders','job_punching','sales','production_records','printing_scheduler']))
      WITH CHECK (private.can_any(ARRAY['orders','job_punching','sales','production_records','printing_scheduler']));

    ALTER TABLE public.job_masters ENABLE ROW LEVEL SECURITY;
    CREATE POLICY job_masters_access ON public.job_masters FOR ALL TO authenticated
      USING (private.can_any(ARRAY['job_masters','job_punching','orders','cylinders','printing_scheduler']))
      WITH CHECK (private.can_any(ARRAY['job_masters','job_punching','orders','cylinders','printing_scheduler']));

    ALTER TABLE public.inventory ENABLE ROW LEVEL SECURITY;
    CREATE POLICY inventory_access ON public.inventory FOR ALL TO authenticated
      USING (private.can_any(ARRAY['inventory','material_indents','purchase_orders','production_records','printing_scheduler']))
      WITH CHECK (private.can_any(ARRAY['inventory','material_indents','purchase_orders','production_records','printing_scheduler']));

    ALTER TABLE public.printing_machines ENABLE ROW LEVEL SECURITY;
    CREATE POLICY printing_machines_access ON public.printing_machines FOR ALL TO authenticated
      USING (private.can_any(ARRAY['printing_scheduler','production_records']))
      WITH CHECK (private.can_any(ARRAY['printing_scheduler','production_records']));
  `);

  await db.exec(mAllowances);
  await db.exec(mChecks);
  await db.exec(mRoleGates);
  await db.exec(migrationSql);
  await db.exec(writeTightenSql);

  const stampBeforeSecondRun = await db.query(
    `SELECT role, permissions, updated_at FROM public.role_permissions ORDER BY role`,
  );
  await db.exec(migrationSql);
  await db.exec(writeTightenSql);
  const stampAfterSecondRun = await db.query(
    `SELECT role, permissions, updated_at FROM public.role_permissions ORDER BY role`,
  );
  assert.deepEqual(stampAfterSecondRun.rows, stampBeforeSecondRun.rows);

  await db.exec(`
    ALTER TABLE public.sfg_goods ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS sfg_goods_select ON public.sfg_goods;
    CREATE POLICY sfg_goods_select ON public.sfg_goods FOR SELECT TO authenticated
      USING (private.can_read_sfg_store(ARRAY['production_records','inventory','printing_scheduler','sfg_store']));
    DROP POLICY IF EXISTS sfg_goods_insert ON public.sfg_goods;
    CREATE POLICY sfg_goods_insert ON public.sfg_goods FOR INSERT TO authenticated
      WITH CHECK (private.can_edit_sfg_store(ARRAY['production_records','inventory','printing_scheduler']));

    ALTER TABLE public.production_records ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS production_records_access ON public.production_records;
    CREATE POLICY production_records_access ON public.production_records FOR ALL TO authenticated
      USING (private.can_any(ARRAY['production_records','scrap_analytics','printing_scheduler']))
      WITH CHECK (private.can_any(ARRAY['production_records','scrap_analytics','printing_scheduler']));

    ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS system_settings_select ON public.system_settings;
    CREATE POLICY system_settings_select ON public.system_settings FOR SELECT TO authenticated
      USING (private.can_read_setting(setting_key));

    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
  `);

  // Verify section 7 does not reference install_module_access and updated all 5 live policies directly
  assert.doesNotMatch(migrationSql, /install_module_access/);
  const policyCheck = await db.query(`
    SELECT tablename, policyname, cmd, coalesce(qual, '') AS qual, coalesce(with_check, '') AS with_check
    FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('inventory_rolls', 'orders', 'job_masters', 'inventory', 'printing_machines', 'production_records', 'production_record_flags')
    ORDER BY tablename, cmd, policyname
  `);

  const byTable = new Map();
  for (const row of policyCheck.rows) {
    if (!byTable.has(row.tablename)) byTable.set(row.tablename, []);
    byTable.get(row.tablename).push(row);
  }
  for (const [tbl, expectedMod, allowLamWrite] of [
    ['inventory_rolls', 'material_indents', true],
    ['orders', 'job_punching', false],
    ['job_masters', 'cylinders', false],
    ['inventory', 'purchase_orders', false],
    ['printing_machines', 'printing_scheduler', false],
  ]) {
    const pols = byTable.get(tbl) || [];
    const sel = pols.find((p) => p.cmd === 'SELECT');
    const ins = pols.find((p) => p.cmd === 'INSERT');
    const upd = pols.find((p) => p.cmd === 'UPDATE');
    const del = pols.find((p) => p.cmd === 'DELETE');
    assert.ok(sel && sel.qual.includes('can_read_lamination') && sel.qual.includes(expectedMod), `${tbl} SELECT policy includes lamination read + existing modules`);
    if (allowLamWrite) {
      assert.ok(ins && ins.with_check.includes('can_edit_lamination') && ins.with_check.includes(expectedMod), `${tbl} INSERT includes lamination edit + existing modules`);
      assert.ok(upd && upd.qual.includes('can_edit_lamination') && upd.with_check.includes('can_edit_lamination'), `${tbl} UPDATE includes lamination edit`);
      assert.ok(del && del.qual.includes('can_edit_lamination'), `${tbl} DELETE includes lamination edit`);
    } else {
      assert.ok(ins && !ins.with_check.includes('can_edit_lamination') && ins.with_check.includes(expectedMod), `${tbl} INSERT uses existing modules only (no can_edit_lamination)`);
      assert.ok(upd && !upd.qual.includes('can_edit_lamination') && !upd.with_check.includes('can_edit_lamination'), `${tbl} UPDATE uses existing modules only`);
      assert.ok(del && !del.qual.includes('can_edit_lamination'), `${tbl} DELETE uses existing modules only`);
    }
  }
  for (const excluded of ['production_records', 'production_record_flags']) {
    const pols = byTable.get(excluded) || [];
    for (const pol of pols) {
      assert.doesNotMatch(`${pol.qual} ${pol.with_check}`, /lamination/i, `${excluded} policies must never include lamination`);
    }
  }

  await db.exec(`
    INSERT INTO public.users (id, auth_user_id, role, assigned_roles) VALUES
      ('USR-ADMIN', '00000000-0000-0000-0000-000000000001', 'Admin', ARRAY['Admin']),
      ('USR-PLANT', '00000000-0000-0000-0000-000000000002', 'Plant Manager', ARRAY['Plant Manager']),
      ('USR-PROD',  '00000000-0000-0000-0000-000000000003', 'Production Manager', ARRAY['Production Manager']),
      ('USR-STORE', '00000000-0000-0000-0000-000000000004', 'Store Manager', ARRAY['Store Manager']),
      ('USR-LAM',   '00000000-0000-0000-0000-000000000005', 'Lamination Operator', ARRAY['Lamination Operator']),
      ('USR-PRINT', '00000000-0000-0000-0000-000000000006', 'Printing Operator', ARRAY['Printing Operator']),
      ('USR-SALES', '00000000-0000-0000-0000-000000000007', 'Sales Manager', ARRAY['Sales Manager']);
    INSERT INTO public.production_record_flags (record_id, order_id, failed_count, is_flagged, flags)
      VALUES ('PR-1', 'ORD-1', 1, true, '[{"code":"R01"}]'::jsonb);
  `);

  const switchRole = async (uid) => {
    await db.exec('RESET ROLE');
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    await db.exec('SET ROLE authenticated');
  };

  // Lamination Operator checks
  await switchRole('00000000-0000-0000-0000-000000000005');
  const lamAccess = await db.query(`
    SELECT
      private.app_role() AS role,
      private.can_read_lamination() AS read_lam,
      private.can_edit_lamination() AS edit_lam,
      private.can_edit_sfg_store(ARRAY['lamination','sfg_store']) AS edit_sfg,
      private.can_read_setting('wastage_allowances') AS read_allowances,
      private.can_read_setting('lamination_adhesive_settings') AS read_adh_settings
  `);
  assert.equal(lamAccess.rows[0].role, 'Lamination Operator');
  assert.equal(lamAccess.rows[0].read_lam, true);
  assert.equal(lamAccess.rows[0].edit_lam, true);
  assert.equal(lamAccess.rows[0].edit_sfg, false);
  assert.equal(lamAccess.rows[0].read_allowances, false);
  assert.equal(lamAccess.rows[0].read_adh_settings, false);

  assert.equal((await db.query(`SELECT id FROM public.sfg_goods`)).rows.length, 1);
  assert.equal((await db.query(`SELECT id FROM public.orders`)).rows.length, 1);
  assert.equal((await db.query(`SELECT id FROM public.job_masters`)).rows.length, 1);
  assert.equal((await db.query(`SELECT id FROM public.inventory`)).rows.length, 1);
  assert.equal((await db.query(`SELECT id FROM public.printing_machines`)).rows.length, 1);
  assert.equal((await db.query(`SELECT id FROM public.inventory_rolls`)).rows.length, 1);
  assert.equal((await db.query(`SELECT id FROM public.production_records`)).rows.length, 0);
  assert.equal((await db.query(`SELECT record_id FROM public.production_record_flags`)).rows.length, 0);
  assert.equal((await db.query(`SELECT setting_key FROM public.system_settings WHERE setting_key = 'wastage_allowances'`)).rows.length, 0);
  assert.equal((await db.query(`SELECT setting_key FROM public.system_settings WHERE setting_key = 'lamination_adhesive_settings'`)).rows.length, 0);

  await assert.rejects(
    db.query(`INSERT INTO public.sfg_goods (id, sfg_batch_code) VALUES ('SFG-2', 'SFG-BC-2')`),
    /row-level security/i,
  );
  await assert.rejects(
    db.query(`INSERT INTO public.orders (id) VALUES ('ORD-LAM-DENY')`),
    /row-level security/i,
  );
  await assert.rejects(
    db.query(`INSERT INTO public.job_masters (id) VALUES ('JM-LAM-DENY')`),
    /row-level security/i,
  );
  await assert.rejects(
    db.query(`INSERT INTO public.inventory (id) VALUES ('INV-LAM-DENY')`),
    /row-level security/i,
  );
  await assert.rejects(
    db.query(`INSERT INTO public.printing_machines (id) VALUES ('PM-LAM-DENY')`),
    /row-level security/i,
  );
  await db.query(`INSERT INTO public.inventory_rolls (id, barcode_id) VALUES ('ROLL-2', 'LAM-BC-2')`);

  // Store Manager: lamination view-only -> can SELECT orders/job_masters/printing_machines, cannot INSERT
  await switchRole('00000000-0000-0000-0000-000000000004');
  const storeAccess = await db.query(`SELECT private.can_read_lamination() AS read_lam, private.can_edit_lamination() AS edit_lam`);
  assert.equal(storeAccess.rows[0].read_lam, true);
  assert.equal(storeAccess.rows[0].edit_lam, false);

  assert.equal((await db.query(`SELECT id FROM public.orders`)).rows.length, 1);
  assert.equal((await db.query(`SELECT id FROM public.job_masters`)).rows.length, 1);
  assert.equal((await db.query(`SELECT id FROM public.printing_machines`)).rows.length, 1);
  await assert.rejects(
    db.query(`INSERT INTO public.orders (id) VALUES ('ORD-STORE-DENY')`),
    /row-level security/i,
  );
  await assert.rejects(
    db.query(`INSERT INTO public.job_masters (id) VALUES ('JM-STORE-DENY')`),
    /row-level security/i,
  );
  await assert.rejects(
    db.query(`INSERT INTO public.printing_machines (id) VALUES ('PM-STORE-DENY')`),
    /row-level security/i,
  );

  // Production Manager: edits lamination, sees flags, cannot read wastage_allowances
  await switchRole('00000000-0000-0000-0000-000000000003');
  const prodAccess = await db.query(`
    SELECT
      private.can_read_lamination() AS read_lam,
      private.can_edit_lamination() AS edit_lam,
      private.can_read_setting('wastage_allowances') AS read_allowances,
      private.can_read_setting('lamination_adhesive_settings') AS read_adh_settings
  `);
  assert.equal(prodAccess.rows[0].read_lam, true);
  assert.equal(prodAccess.rows[0].edit_lam, true);
  assert.equal(prodAccess.rows[0].read_allowances, false);
  assert.equal(prodAccess.rows[0].read_adh_settings, true);
  assert.equal((await db.query(`SELECT record_id FROM public.production_record_flags`)).rows.length, 1);

  // Printing Operator & Sales Manager: no lamination access, no allowances, no flags
  for (const uid of ['00000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-000000000007']) {
    await switchRole(uid);
    const res = await db.query(`
      SELECT
        private.can_read_lamination() AS read_lam,
        private.can_edit_lamination() AS edit_lam,
        private.can_read_setting('wastage_allowances') AS read_allowances,
        (SELECT count(*) FROM public.production_record_flags)::int AS flags_cnt
    `);
    assert.equal(res.rows[0].read_lam, false);
    assert.equal(res.rows[0].edit_lam, false);
    assert.equal(res.rows[0].read_allowances, false);
    assert.equal(res.rows[0].flags_cnt, 0);
  }

  // Admin & Plant Manager: full lamination + wastage_allowances + flags
  for (const uid of ['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002']) {
    await switchRole(uid);
    const res = await db.query(`
      SELECT
        private.can_read_lamination() AS read_lam,
        private.can_edit_lamination() AS edit_lam,
        private.can_read_setting('wastage_allowances') AS read_allowances
    `);
    assert.equal(res.rows[0].read_lam, true);
    assert.equal(res.rows[0].edit_lam, true);
    assert.equal(res.rows[0].read_allowances, true);
  }

  await db.exec('RESET ROLE');
  await db.close();
});
