import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { MAX_VARIANT_NO, MIN_VARIANT_NO, variantCode } from '../src/utils/variantCode.js';
import {
  escapeIlikePattern,
  invoiceNoDuplicateMessage,
  isInvoiceNoConflict,
  lookupInvoiceConflictingPackingListWithClient,
  packingListDuplicateMessage,
  resolveDispatchShipmentError
} from '../src/utils/dispatchShipmentErrors.js';

const laminationRoleSql = fs.readFileSync(
  new URL('../supabase/migrations/20261204130000_lamination_role_and_module.sql', import.meta.url),
  'utf8'
);
const tightenLaminationSql = fs.readFileSync(
  new URL('../supabase/migrations/20261204140000_tighten_lamination_write_policies.sql', import.meta.url),
  'utf8'
);
const variantV0Sql = fs.readFileSync(
  new URL('../supabase/migrations/20261207110000_variants_v0_data_model.sql', import.meta.url),
  'utf8'
);
const manualCleanupSql = fs.readFileSync(
  new URL('../supabase/manual/20261207_variants_v0_preview_and_test_invoice_cleanup.sql', import.meta.url),
  'utf8'
);

function extractManualPartCSql() {
  const marker = '-- Part C';
  const start = manualCleanupSql.indexOf(marker);
  assert.ok(start >= 0, 'Part C marker must exist in manual cleanup script');
  return manualCleanupSql
    .slice(start)
    .split('\n')
    .slice(1)
    .map((line) => (line.startsWith('-- ') ? line.slice(3) : line === '--' ? '' : line))
    .join('\n');
}

async function createVariantDb({ seedBeforeMigration = null, withLamination = false } = {}) {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE authenticated NOINHERIT;
    CREATE ROLE anon NOINHERIT;
    CREATE ROLE service_role NOINHERIT;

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
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.orders (
      id text PRIMARY KEY,
      job_name text NOT NULL DEFAULT '',
      client_name text NOT NULL DEFAULT '',
      order_qty_kg numeric DEFAULT 0,
      status text DEFAULT 'In Production',
      job_details jsonb DEFAULT '{}'::jsonb
    );
    CREATE TABLE public.production_records (
      id text PRIMARY KEY,
      order_id text,
      job_name text
    );
    CREATE TABLE public.sfg_goods (
      id text PRIMARY KEY,
      sfg_batch_code text NOT NULL,
      order_id text,
      job_name text
    );
    CREATE TABLE public.dispatch_shipments (
      dispatch_id text PRIMARY KEY,
      id text,
      order_id text,
      job_name text,
      invoice_no text,
      created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.packing_list_consumptions (
      id text PRIMARY KEY,
      packing_list_id text NOT NULL,
      order_id text
    );
    CREATE TABLE public.print_runs (
      id text PRIMARY KEY,
      order_id text NOT NULL
    );
    CREATE TABLE public.job_masters (id text PRIMARY KEY);
    CREATE TABLE public.inventory (id text PRIMARY KEY);
    CREATE TABLE public.inventory_rolls (id text PRIMARY KEY);
    CREATE TABLE public.printing_machines (id text PRIMARY KEY);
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

    ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS orders_access ON public.orders;
    CREATE POLICY orders_access
      ON public.orders
      FOR ALL
      TO authenticated
      USING (private.can_any(ARRAY['orders', 'job_punching', 'sales', 'production_records', 'printing_scheduler']::text[]))
      WITH CHECK (private.can_any(ARRAY['orders', 'job_punching', 'sales', 'production_records', 'printing_scheduler']::text[]));

    ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS role_permissions_read ON public.role_permissions;
    CREATE POLICY role_permissions_read
      ON public.role_permissions
      FOR SELECT
      TO authenticated
      USING (COALESCE(array_length(private.app_roles(), 1), 0) > 0);

    INSERT INTO public.role_permissions (role, permissions) VALUES
      ('Admin',              '{"orders":true,"sales":true,"job_punching":true,"production_records":true,"printing_scheduler":true,"lamination":true}'::jsonb),
      ('Plant Manager',      '{"orders":true,"sales":true,"job_punching":true,"production_records":true,"printing_scheduler":true,"lamination":true}'::jsonb),
      ('Production Manager', '{"orders":true,"sales":true,"job_punching":true,"production_records":true,"printing_scheduler":true,"lamination":true}'::jsonb),
      ('Sales Manager',      '{"orders":true,"sales":true,"job_punching":true,"production_records":false,"printing_scheduler":false,"lamination":false}'::jsonb),
      ('Store Manager',      '{"orders":false,"sales":false,"job_punching":false,"production_records":false,"printing_scheduler":false,"lamination":"view"}'::jsonb),
      ('Printing Operator',  '{"orders":false,"sales":false,"job_punching":false,"production_records":false,"printing_scheduler":true,"lamination":false}'::jsonb),
      ('Shop Floor Operator','{"orders":false,"sales":false,"job_punching":false,"production_records":false,"printing_scheduler":true,"lamination":false}'::jsonb),
      ('Purchase Manager',   '{"orders":false,"sales":false,"job_punching":false,"production_records":false,"printing_scheduler":false,"lamination":false}'::jsonb);

    INSERT INTO public.users (id, auth_user_id, role, assigned_roles) VALUES
      ('U-ADMIN',  '20000000-0000-0000-0000-000000000001', 'Admin',              ARRAY['Admin']),
      ('U-PLANT',  '20000000-0000-0000-0000-000000000002', 'Plant Manager',      ARRAY['Plant Manager']),
      ('U-PROD',   '20000000-0000-0000-0000-000000000003', 'Production Manager', ARRAY['Production Manager']),
      ('U-SALES',  '20000000-0000-0000-0000-000000000004', 'Sales Manager',      ARRAY['Sales Manager']),
      ('U-STORE',  '20000000-0000-0000-0000-000000000005', 'Store Manager',      ARRAY['Store Manager']),
      ('U-PRINT',  '20000000-0000-0000-0000-000000000006', 'Printing Operator',  ARRAY['Printing Operator']),
      ('U-SHOP',   '20000000-0000-0000-0000-000000000007', 'Shop Floor Operator',ARRAY['Shop Floor Operator']),
      ('U-PURCH',  '20000000-0000-0000-0000-000000000008', 'Purchase Manager',   ARRAY['Purchase Manager']);
  `);

  if (withLamination) {
    await db.exec(laminationRoleSql);
    await db.exec(tightenLaminationSql);
  }
  if (seedBeforeMigration) await seedBeforeMigration(db);
  await db.exec(variantV0Sql);
  await db.exec(`
    GRANT USAGE ON SCHEMA auth, public, private TO authenticated;
    GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
    GRANT EXECUTE ON FUNCTION private.app_roles() TO authenticated;
    GRANT EXECUTE ON FUNCTION private.has_role(text[]) TO authenticated;
    GRANT EXECUTE ON FUNCTION private.can_any(text[]) TO authenticated;
    GRANT SELECT ON public.orders TO authenticated;
    GRANT SELECT ON public.role_permissions TO authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.system_settings TO authenticated;
  `);
  return db;
}

test('variantCode JS and SQL helper format 1, 9, 10, 99 identically and reject 0 and 100', async () => {
  assert.equal(MIN_VARIANT_NO, 1);
  assert.equal(MAX_VARIANT_NO, 99);
  const cases = [
    [1, 'V01'],
    [9, 'V09'],
    [10, 'V10'],
    [99, 'V99']
  ];
  const db = await createVariantDb();
  for (const [n, expected] of cases) {
    assert.equal(variantCode(n), expected);
    const res = await db.query(`SELECT private.variant_code($1) AS code`, [n]);
    assert.equal(res.rows[0].code, expected);
  }
  for (const invalid of [0, -1, 100]) {
    assert.throws(() => variantCode(invalid), RangeError);
    await assert.rejects(() => db.query(`SELECT private.variant_code($1)`, [invalid]), /between 1 and 99/);
  }
  for (const nonInt of [1.5, NaN, null, '1', undefined]) {
    assert.throws(() => variantCode(nonInt), RangeError);
  }
  await assert.rejects(() => db.query(`SELECT private.variant_code(NULL)`), /between 1 and 99/);
  await db.close();
});

test('backfill creates order_variants idempotently, preserves legacy null rows, adds nullable columns, and seeds V-0 settings', async () => {
  const db = await createVariantDb({
    seedBeforeMigration: async (pre) => {
      await pre.exec(`
        INSERT INTO public.orders (id, job_name, order_qty_kg, job_details) VALUES
          ('ORD-2026-128', 'Choco 128', 400, '{"variants":[
            {"id":"var-128-1","variantName":"MILK","allocatedQtyKg":200,"notes":""},
            {"id":"var-128-2","variantName":"HAZELNUT","allocatedQtyKg":200,"notes":""}
          ]}'::jsonb),
          ('ORD-2026-196', 'Lova 196', 800, '{"variants":[
            {"id":"var-196-1","variantName":"LOVA STRAWBERRY INNER","allocatedQtyKg":200},
            {"id":"var-196-2","variantName":"LOVA MILK INNER","allocatedQtyKg":200}
          ]}'::jsonb),
          ('ORD-2026-FB', 'Missing and Dup JSON Ids', 300, '{"variants":[
            {"variantName":"Alpha","allocatedQtyKg":100},
            {"id":"DUP-ID","variantName":"Beta","allocatedQtyKg":100},
            {"id":"DUP-ID","variantName":"Gamma","allocatedQtyKg":100}
          ]}'::jsonb),
          ('ORD-2026-219', 'Two Prod Records Order', 500, '{}'::jsonb);

        INSERT INTO public.production_records (id, order_id, job_name) VALUES
          ('PR-ORD-2026-128', 'ORD-2026-128', 'Choco 128'),
          ('PR-ORD-2026-196', 'ORD-2026-196', 'Lova 196'),
          ('PR-ORD-2026-219-A', 'ORD-2026-219', 'Two Prod Records Order'),
          ('PR-ORD-2026-219-B', 'ORD-2026-219', 'Two Prod Records Order');

        INSERT INTO public.sfg_goods (id, sfg_batch_code, order_id, job_name)
        VALUES ('sfg-196', 'SFG-LOT-ORD-2026-196', 'ORD-2026-196', 'Lova 196');
      `);
    }
  });

  const beforeSecondRun = await db.query(`
    SELECT id, order_id, variant_no, label, allocated_kg::float8 AS allocated_kg
    FROM public.order_variants
    ORDER BY order_id, variant_no
  `);
  assert.deepEqual(beforeSecondRun.rows, [
    { id: 'var-128-1', order_id: 'ORD-2026-128', variant_no: 1, label: 'MILK', allocated_kg: 200 },
    { id: 'var-128-2', order_id: 'ORD-2026-128', variant_no: 2, label: 'HAZELNUT', allocated_kg: 200 },
    { id: 'var-196-1', order_id: 'ORD-2026-196', variant_no: 1, label: 'LOVA STRAWBERRY INNER', allocated_kg: 200 },
    { id: 'var-196-2', order_id: 'ORD-2026-196', variant_no: 2, label: 'LOVA MILK INNER', allocated_kg: 200 },
    { id: 'ORD-2026-FB-V01', order_id: 'ORD-2026-FB', variant_no: 1, label: 'Alpha', allocated_kg: 100 },
    { id: 'ORD-2026-FB-V02', order_id: 'ORD-2026-FB', variant_no: 2, label: 'Beta', allocated_kg: 100 },
    { id: 'ORD-2026-FB-V03', order_id: 'ORD-2026-FB', variant_no: 3, label: 'Gamma', allocated_kg: 100 }
  ]);

  // Run migration a second time -> identical result
  await db.exec(variantV0Sql);
  const afterSecondRun = await db.query(`
    SELECT id, order_id, variant_no, label, allocated_kg::float8 AS allocated_kg
    FROM public.order_variants
    ORDER BY order_id, variant_no
  `);
  assert.deepEqual(afterSecondRun.rows, beforeSecondRun.rows);

  // Legacy rows stay untouched with NULL variant_id / variant_label; ORD-2026-219 keeps 2 records
  const legacyPr = await db.query(`
    SELECT id, variant_id, variant_label
    FROM public.production_records
    WHERE id IN ('PR-ORD-2026-128', 'PR-ORD-2026-196', 'PR-ORD-2026-219-A', 'PR-ORD-2026-219-B')
    ORDER BY id
  `);
  assert.equal(legacyPr.rows.length, 4);
  for (const row of legacyPr.rows) {
    assert.equal(row.variant_id, null);
    assert.equal(row.variant_label, null);
  }
  const legacySfg = await db.query(`SELECT variant_id, variant_label FROM public.sfg_goods WHERE sfg_batch_code = 'SFG-LOT-ORD-2026-196'`);
  assert.equal(legacySfg.rows[0].variant_id, null);
  assert.equal(legacySfg.rows[0].variant_label, null);

  // Check nullable variant_id / variant_label exist on all 5 tables with NO unique indexes added on them
  const colCheck = await db.query(`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_name IN ('variant_id', 'variant_label')
      AND table_name IN ('production_records', 'sfg_goods', 'dispatch_shipments', 'packing_list_consumptions', 'print_runs')
    ORDER BY table_name, column_name
  `);
  assert.equal(colCheck.rows.length, 10);

  // Settings seeds + validation
  const settings = await db.query(`
    SELECT setting_key, setting_value
    FROM public.system_settings
    WHERE setting_key IN ('over_production_warn_pct', 'order_close_scope')
    ORDER BY setting_key
  `);
  assert.deepEqual(settings.rows, [
    { setting_key: 'order_close_scope', setting_value: 'order' },
    { setting_key: 'over_production_warn_pct', setting_value: '7' }
  ]);
  await assert.rejects(
    () => db.query(`UPDATE public.system_settings SET setting_value = 'item' WHERE setting_key = 'order_close_scope'`),
    /order or variant/
  );
  await db.query(`UPDATE public.system_settings SET setting_value = 'variant' WHERE setting_key = 'order_close_scope'`);

  await db.close();
});

test('dispatch_shipments.invoice_no pre-check lists duplicates clearly and partial unique index allows blank/null while blocking duplicates', async () => {
  // Duplicate check fails with clear list of offending keys before creating index
  await assert.rejects(
    () => createVariantDb({
      seedBeforeMigration: async (pre) => {
        await pre.exec(`
          INSERT INTO public.dispatch_shipments (dispatch_id, invoice_no) VALUES
            ('PL-1', 'inv-admin'),
            ('PL-2', ' INV-ADMIN '),
            ('PL-3', 'inv-plant'),
            ('PL-4', 'inv-plant');
        `);
      }
    }),
    /'inv-admin' \(2x\), 'inv-plant' \(2x\)/
  );

  // Without duplicates: blanks/NULLs allowed multiple times, duplicate non-blank blocked
  const db = await createVariantDb();
  await db.exec(`
    INSERT INTO public.dispatch_shipments (dispatch_id, invoice_no) VALUES
      ('PL-NULL-1', NULL),
      ('PL-NULL-2', NULL),
      ('PL-EMPTY-1', ''),
      ('PL-SPACE-1', '   '),
      ('PL-INV-1', 'INV-2026-001');
  `);
  await assert.rejects(
    () => db.query(`INSERT INTO public.dispatch_shipments (dispatch_id, invoice_no) VALUES ('PL-INV-2', ' inv-2026-001 ')`),
    /duplicate key value|already exists|unique/i
  );
  await db.close();
});

test('variants migration applies without lamination migrations (production shape)', async () => {
  const db = await createVariantDb();
  const regProc = await db.query(`SELECT to_regprocedure('private.can_read_lamination()') AS fn`);
  assert.equal(regProc.rows[0].fn, null);

  const pol = await db.query(`
    SELECT pol.polname, pg_get_expr(pol.polqual, pol.polrelid) AS qual
    FROM pg_policy pol
    JOIN pg_class cls ON cls.oid = pol.polrelid
    JOIN pg_namespace nsp ON nsp.oid = cls.relnamespace
    WHERE nsp.nspname = 'public'
      AND cls.relname = 'order_variants'
      AND pol.polname = 'order_variants_select'
  `);
  assert.equal(pol.rows.length, 1);
  assert.equal(/can_read_lamination/i.test(pol.rows[0].qual || ''), false);
  await db.close();
});

test('static check: variants migration avoids objects from unapplied 20261130160000-20261204140000 migrations', () => {
  const forbiddenObjects = [
    'can_read_lamination',
    'can_edit_lamination',
    'can_edit_sfg_store',
    'production_record_flags',
    'production_record_corrections',
    'pr4_',
    'resolve_print_balance_meters',
    'guard_wastage_allowances',
    'evaluate_production_record_flags',
    'preview_production_record_correction',
    'apply_production_record_correction',
    'server_check_',
    'enforce_sfg_consume_log_meters',
    'enforce_production_record_meters',
    'assert_consume_log_meters',
    'is_consume_meter_stage',
    'can_read_setting'
  ];
  for (const name of forbiddenObjects) {
    assert.equal(
      variantV0Sql.includes(name),
      false,
      `20261207110000_variants_v0_data_model.sql must not reference unapplied object: ${name}`
    );
  }
});

test('per-role RLS probes match orders read access and restrict writes to order-entry SECURITY DEFINER RPC only', async () => {
  for (const withLamination of [false, true]) {
    const db = await createVariantDb({
      withLamination,
      seedBeforeMigration: async (pre) => {
        await pre.exec(`
          INSERT INTO public.orders (id, job_name, order_qty_kg, job_details)
          VALUES ('ORD-PROBE', 'Probe Order', 500, '{"variants":[{"id":"var-p1","variantName":"Mint","allocatedQtyKg":250}]}'::jsonb);
        `);
      }
    });

    const resetRole = async () => {
      await db.exec('RESET ROLE');
      await db.query(`SELECT set_config('request.jwt.claim.sub', '', false)`);
      await db.query(`SELECT set_config('request.jwt.claim.role', '', false)`);
    };

    const switchUser = async (uid, jwtRole = 'authenticated') => {
      await resetRole();
      await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [uid]);
      await db.query(`SELECT set_config('request.jwt.claim.role', $1, false)`, [jwtRole]);
      await db.exec('SET ROLE authenticated');
    };

    const roles = [
      { role: 'Admin',               uid: '20000000-0000-0000-0000-000000000001', canRead: true,  canRpcWrite: true },
      { role: 'Plant Manager',       uid: '20000000-0000-0000-0000-000000000002', canRead: true,  canRpcWrite: true },
      { role: 'Production Manager',  uid: '20000000-0000-0000-0000-000000000003', canRead: true,  canRpcWrite: true },
      { role: 'Sales Manager',       uid: '20000000-0000-0000-0000-000000000004', canRead: true,  canRpcWrite: true },
      { role: 'Store Manager',       uid: '20000000-0000-0000-0000-000000000005', canRead: true,  canRpcWrite: false },
      { role: 'Printing Operator',   uid: '20000000-0000-0000-0000-000000000006', canRead: true,  canRpcWrite: false },
      { role: 'Shop Floor Operator', uid: '20000000-0000-0000-0000-000000000007', canRead: true,  canRpcWrite: false },
      { role: 'Purchase Manager',    uid: '20000000-0000-0000-0000-000000000008', canRead: false, canRpcWrite: false }
    ];

    let expectedVariants = 1;
    for (const r of roles) {
      await switchUser(r.uid);

      // orders pre-lamination excludes Store Manager (lamination = 'view'); order_variants allows it in both modes
      const orderRows = await db.query(`SELECT id FROM public.orders WHERE id = 'ORD-PROBE'`);
      const variantRows = await db.query(`SELECT id FROM public.order_variants WHERE order_id = 'ORD-PROBE'`);
      const expectOrderRead = r.canRead && (withLamination || r.role !== 'Store Manager');
      assert.equal(orderRows.rows.length, expectOrderRead ? 1 : 0, `${r.role} orders read (withLamination=${withLamination})`);
      assert.equal(variantRows.rows.length, r.canRead ? expectedVariants : 0, `${r.role} order_variants read (withLamination=${withLamination})`);

      // Direct INSERT/UPDATE/DELETE rejected for ALL authenticated roles
      await assert.rejects(
        () => db.query(`INSERT INTO public.order_variants (id, order_id, variant_no, label) VALUES ('direct-x', 'ORD-PROBE', 9, 'Direct')`),
        /permission denied/i,
        `${r.role} direct insert must fail`
      );
      await assert.rejects(
        () => db.query(`UPDATE public.order_variants SET label = 'Tampered' WHERE id = 'var-p1'`),
        /permission denied/i,
        `${r.role} direct update must fail`
      );
      await assert.rejects(
        () => db.query(`DELETE FROM public.order_variants WHERE id = 'var-p1'`),
        /permission denied/i,
        `${r.role} direct delete must fail`
      );

      if (r.canRpcWrite) {
        const updated = await db.query(
          `SELECT * FROM public.sync_order_variants('ORD-PROBE', $1::jsonb)`,
          [JSON.stringify([
            { id: 'var-p1', variantName: 'Mint', allocatedQtyKg: 300 },
            { variantName: 'Chocolate', allocatedQtyKg: 200 }
          ])]
        );
        expectedVariants = 2;
        assert.equal(updated.rows.length, 2);
        assert.equal(updated.rows[0].variant_no, 1);
        assert.equal(updated.rows[1].variant_no, 2);
        assert.equal(updated.rows[1].id, 'ORD-PROBE-V02');
      } else {
        await assert.rejects(
          () => db.query(
            `SELECT * FROM public.sync_order_variants('ORD-PROBE', '[{"variantName":"Denied"}]'::jsonb)`
          ),
          /Only order-entry roles/,
          `${r.role} RPC write must fail`
        );
      }
    }

    if (!withLamination) {
      await db.close();
      continue;
    }

    // V5: omitting an existing variant raises 22023 and rolls back without changing rows
  await switchUser('20000000-0000-0000-0000-000000000001');
  await assert.rejects(
    () => db.query(
      `SELECT * FROM public.sync_order_variants('ORD-PROBE', $1::jsonb)`,
      [JSON.stringify([{ id: 'var-p1', variantName: 'Mint', allocatedQtyKg: 300 }])]
    ),
    (err) => err?.code === '22023' && /Removing a variant is not supported yet \(variant Chocolate\)/.test(err.message)
  );

  // V3: duplicate labels in one payload (case-insensitive, trimmed) raise 23505
  await assert.rejects(
    () => db.query(
      `SELECT * FROM public.sync_order_variants('ORD-PROBE', $1::jsonb)`,
      [JSON.stringify([
        { id: 'var-p1', variantName: 'Mint', allocatedQtyKg: 300 },
        { id: 'ORD-PROBE-V02', variantName: 'Chocolate', allocatedQtyKg: 200 },
        { variantName: 'Berry', allocatedQtyKg: 50 },
        { variantName: ' berry ', allocatedQtyKg: 75 }
      ])]
    ),
    (err) => err?.code === '23505' && /Variant name berry appears twice/i.test(err.message)
  );

  // V4: omitting allocatedQtyKg/allocated_kg keeps existing allocated_kg instead of setting NULL
  const keepAlloc = await db.query(
    `SELECT * FROM public.sync_order_variants('ORD-PROBE', $1::jsonb)`,
    [JSON.stringify([
      { id: 'var-p1', variantName: 'Mint' },
      { id: 'ORD-PROBE-V02', variantName: 'Chocolate', allocatedQtyKg: 200 }
    ])]
  );
  assert.equal(Number(keepAlloc.rows[0].allocated_kg), 300);

  // V6: rename collision against another existing variant id on the same order raises 23505 cleanly
  await assert.rejects(
    () => db.query(
      `SELECT * FROM public.sync_order_variants('ORD-PROBE', $1::jsonb)`,
      [JSON.stringify([
        { id: 'var-p1', variantName: 'Chocolate', allocatedQtyKg: 300 },
        { id: 'ORD-PROBE-V02', variantName: 'Caramel', allocatedQtyKg: 200 }
      ])]
    ),
    (err) => err?.code === '23505' && /Variant name Chocolate already exists on order ORD-PROBE/.test(err.message)
  );

  // Adding Strawberry assigns V03 (1 -> 2 -> 3), and deleting V02 never reuses slot 2 (next is V04)
  const third = await db.query(
    `SELECT * FROM public.sync_order_variants('ORD-PROBE', $1::jsonb)`,
    [JSON.stringify([
      { id: 'var-p1', variantName: 'Mint', allocatedQtyKg: 300 },
      { id: 'ORD-PROBE-V02', variantName: 'Chocolate', allocatedQtyKg: 200 },
      { variantName: 'Strawberry', allocatedQtyKg: 150 }
    ])]
  );
  assert.equal(third.rows[2].variant_no, 3);
  assert.equal(third.rows[2].id, 'ORD-PROBE-V03');

  await resetRole();
  await db.query(`DELETE FROM public.order_variants WHERE id = 'ORD-PROBE-V02'`);
  await switchUser('20000000-0000-0000-0000-000000000001');
  const fourth = await db.query(
    `SELECT * FROM public.sync_order_variants('ORD-PROBE', $1::jsonb)`,
    [JSON.stringify([
      { id: 'var-p1', variantName: 'Mint', allocatedQtyKg: 300 },
      { id: 'ORD-PROBE-V03', variantName: 'Strawberry', allocatedQtyKg: 150 },
      { variantName: 'Orange', allocatedQtyKg: 100 }
    ])]
  );
  assert.deepEqual(fourth.rows.map((r) => r.variant_no), [1, 3, 4]);
  assert.equal(fourth.rows[2].id, 'ORD-PROBE-V04');

  // V12: authenticated session with blank request.jwt.claim.sub and blank claim.role MUST still raise 42501 inside SECURITY DEFINER sync_order_variants
  await resetRole();
  await db.exec('SET ROLE authenticated');
  await assert.rejects(
    () => db.query(`SELECT * FROM public.sync_order_variants('ORD-PROBE', '[{"variantName":"NoSubBlocked"}]'::jsonb)`),
    (err) => err?.code === '42501' && /Only order-entry roles/.test(err.message)
  );

  // V12: current_setting('role', true) IN ('authenticated', 'anon') still enforces end-user checks even when request.jwt.claim.role is blank
  await switchUser('20000000-0000-0000-0000-000000000005', '');
  await assert.rejects(
    () => db.query(`SELECT * FROM public.sync_order_variants('ORD-PROBE', '[{"variantName":"Blocked"}]'::jsonb)`),
    (err) => err?.code === '42501' && /Only order-entry roles/.test(err.message)
  );

  await db.close();
  }
});

test('V2 guard_variant_v0_settings enforces Admin-only INSERT/UPDATE/DELETE and validates/normalizes values', async () => {
  const db = await createVariantDb();

  const resetRole = async () => {
    await db.exec('RESET ROLE');
    await db.query(`SELECT set_config('request.jwt.claim.sub', '', false)`);
    await db.query(`SELECT set_config('request.jwt.claim.role', '', false)`);
  };

  const switchUser = async (uid, jwtRole = 'authenticated') => {
    await resetRole();
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    await db.query(`SELECT set_config('request.jwt.claim.role', $1, false)`, [jwtRole]);
    await db.exec('SET ROLE authenticated');
  };

  // Service/postgres role bypasses Admin check, normalizes order_close_scope, and validates over_production_warn_pct (0..100)
  await db.query(`UPDATE public.system_settings SET setting_value = '  VARIANT  ' WHERE setting_key = 'order_close_scope'`);
  const scopeRow = await db.query(`SELECT setting_value FROM public.system_settings WHERE setting_key = 'order_close_scope'`);
  assert.equal(scopeRow.rows[0].setting_value, 'variant');

  await db.query(`UPDATE public.system_settings SET setting_value = ' 12.5 ' WHERE setting_key = 'over_production_warn_pct'`);
  const pctRow = await db.query(`SELECT setting_value FROM public.system_settings WHERE setting_key = 'over_production_warn_pct'`);
  assert.equal(pctRow.rows[0].setting_value, '12.5');

  for (const bad of ['-1', '101', 'abc', '1e2', '']) {
    await assert.rejects(
      () => db.query(`UPDATE public.system_settings SET setting_value = $1 WHERE setting_key = 'over_production_warn_pct'`, [bad]),
      /over_production_warn_pct must be numeric between 0 and 100/
    );
  }

  // Sales Manager (non-Admin, even with blank jwt role claim via V12) is rejected with 42501 on UPDATE, DELETE, and INSERT
  for (const jwtRole of ['authenticated', '']) {
    await switchUser('20000000-0000-0000-0000-000000000004', jwtRole);
    for (const key of ['order_close_scope', 'over_production_warn_pct']) {
      await assert.rejects(
        () => db.query(`UPDATE public.system_settings SET setting_value = 'order' WHERE setting_key = $1`, [key]),
        (err) => err?.code === '42501'
      );
      await assert.rejects(
        () => db.query(`DELETE FROM public.system_settings WHERE setting_key = $1`, [key]),
        (err) => err?.code === '42501'
      );
    }
    await assert.rejects(
      () => db.query(`INSERT INTO public.system_settings (setting_key, setting_value) VALUES ('ORDER_CLOSE_SCOPE', 'order')`),
      (err) => err?.code === '42501'
    );
  }

  // Admin succeeds on UPDATE, DELETE, and INSERT
  await switchUser('20000000-0000-0000-0000-000000000001');
  await db.query(`UPDATE public.system_settings SET setting_value = '0' WHERE setting_key = 'over_production_warn_pct'`);
  await db.query(`UPDATE public.system_settings SET setting_value = '100' WHERE setting_key = 'over_production_warn_pct'`);
  await db.query(`DELETE FROM public.system_settings WHERE setting_key = 'order_close_scope'`);
  await db.query(`INSERT INTO public.system_settings (setting_key, setting_value) VALUES ('order_close_scope', ' ORDER ')`);
  const restored = await db.query(`SELECT setting_value FROM public.system_settings WHERE setting_key = 'order_close_scope'`);
  assert.equal(restored.rows[0].setting_value, 'order');

  await db.close();
});

test('V7 manual TEST invoice cleanup aborts unless exact 6 rows exist and cleans duplicates safely when present', async () => {
  const partCSql = extractManualPartCSql();

  // Negative 1: missing one expected row aborts with 0 updates
  const missingDb = await createVariantDb({
    seedBeforeMigration: async (pre) => {
      await pre.exec(`
        INSERT INTO public.dispatch_shipments (dispatch_id, id, invoice_no) VALUES
          ('PL-1', 'DISP-PL-1794627481423', 'INV-admin'),
          ('PL-2', 'DISP-PL-1794627535609', 'INV-admin'),
          ('PL-3', 'DISP-PL-1794627601198', 'INV-admin'),
          ('PL-5', 'DISP-PL-1794627632354', 'INV-plant'),
          ('PL-6', 'DISP-PL-1794627715864', 'INV-plant');
      `);
      await assert.rejects(() => pre.exec(partCSql), /TEST-only invoice cleanup aborted/);
      // Clean manually so createVariantDb migration passes after negative assertion
      await pre.exec(`DELETE FROM public.dispatch_shipments`);
    }
  });
  await missingDb.close();

  // Negative 2: an unexpected 7th duplicate row (even different casing 'inv-admin') aborts cleanly
  const extraDb = await createVariantDb({
    seedBeforeMigration: async (pre) => {
      await pre.exec(`
        INSERT INTO public.dispatch_shipments (dispatch_id, id, invoice_no) VALUES
          ('PL-1', 'DISP-PL-1794627481423', 'INV-admin'),
          ('PL-2', 'DISP-PL-1794627535609', 'INV-admin'),
          ('PL-3', 'DISP-PL-1794627601198', 'INV-admin'),
          ('PL-4', 'DISP-PL-1794627702128', 'INV-admin'),
          ('PL-5', 'DISP-PL-1794627632354', 'INV-plant'),
          ('PL-6', 'DISP-PL-1794627715864', 'INV-plant'),
          ('PL-EXTRA', 'DISP-PL-9999999999999', 'inv-admin');
      `);
      await assert.rejects(() => pre.exec(partCSql), /TEST-only invoice cleanup aborted/);
      await pre.exec(`DELETE FROM public.dispatch_shipments`);
    }
  });
  await extraDb.close();

  // Positive: exact 6 TEST fixture rows are cleaned so V-0 migration unique index creation succeeds
  const cleanDb = await createVariantDb({
    seedBeforeMigration: async (pre) => {
      await pre.exec(`
        INSERT INTO public.dispatch_shipments (dispatch_id, id, invoice_no) VALUES
          ('PL-2026-101', 'DISP-PL-1794627481423', 'INV-admin'),
          ('PL-2026-102', 'DISP-PL-1794627535609', 'INV-admin'),
          ('PL-2026-103', 'DISP-PL-1794627601198', 'INV-admin'),
          ('PL-2026-104', 'DISP-PL-1794627702128', 'INV-admin'),
          ('PL-2026-105', 'DISP-PL-1794627632354', 'INV-plant'),
          ('PL-2026-106', 'DISP-PL-1794627715864', 'INV-plant');
      `);
      await pre.exec(partCSql);
    }
  });
  const after = await cleanDb.query(`SELECT id, invoice_no FROM public.dispatch_shipments ORDER BY id`);
  assert.deepEqual(
    after.rows,
    [
      { id: 'DISP-PL-1794627481423', invoice_no: 'INV-admin' },
      { id: 'DISP-PL-1794627535609', invoice_no: 'INV-admin-test-2' },
      { id: 'DISP-PL-1794627601198', invoice_no: 'INV-admin-test-3' },
      { id: 'DISP-PL-1794627632354', invoice_no: 'INV-plant' },
      { id: 'DISP-PL-1794627702128', invoice_no: 'INV-admin-test-4' },
      { id: 'DISP-PL-1794627715864', invoice_no: 'INV-plant-test-2' }
    ]
  );
  await cleanDb.close();
});

test('V9 backfill ON CONFLICT DO NOTHING skip counter handles conflicting fallback id cleanly and V13 maps invoice_no 23505 errors', async () => {
  assert.match(variantV0Sql, /RAISE NOTICE 'order_variants backfill skipped % conflicting row\(s\)/);

  // Trigger ON CONFLICT DO NOTHING path cleanly when computed fallback id already exists on another order
  const db = await createVariantDb({
    seedBeforeMigration: async (pre) => {
      await pre.exec(`
        INSERT INTO public.orders (id, job_name, order_qty_kg, job_details) VALUES
          ('ORD-01-HOLDER', 'Holder', 100, '{"variants":[{"id":"ORD-CONFLICT-V01","variantName":"Occupied"}]}'::jsonb),
          ('ORD-CONFLICT', 'Conflict Order', 100, '{"variants":[{"variantName":"SkippedDueToIdConflict"}]}'::jsonb);
      `);
    }
  });
  const rows = await db.query(`SELECT order_id, id, label FROM public.order_variants ORDER BY order_id`);
  assert.deepEqual(rows.rows, [
    { order_id: 'ORD-01-HOLDER', id: 'ORD-CONFLICT-V01', label: 'Occupied' }
  ]);
  await db.close();

  // V13: dispatch_shipments_invoice_no_uniq 23505 maps to a clear invoice error citing the conflicting packing list
  const invoiceErr = {
    code: '23505',
    message: 'duplicate key value violates unique constraint "dispatch_shipments_invoice_no_uniq"',
    details: 'Key (lower(btrim(invoice_no)))=(inv-2026-099) already exists.'
  };
  assert.equal(isInvoiceNoConflict(invoiceErr), true);
  assert.equal(
    invoiceNoDuplicateMessage('INV-2026-099', 'PL-2026-001'),
    'Invoice number INV-2026-099 is already used on packing list PL-2026-001.'
  );
  const mappedInvoiceErr = await resolveDispatchShipmentError(
    invoiceErr,
    { dispatch_id: 'PL-2026-002', invoice_no: 'INV-2026-099' },
    { findConflict: async () => 'PL-2026-001' }
  );
  assert.equal(
    mappedInvoiceErr?.message,
    'Invoice number INV-2026-099 is already used on packing list PL-2026-001.'
  );

  // V13 candidate lookup escapes % _ \ and queries ilike + neq + limit(5) only (never full table download)
  assert.equal(escapeIlikePattern(' INV_2026%01\\A '), 'INV\\_2026\\%01\\\\A');
  const calls = [];
  const fakeClient = {
    from(table) {
      calls.push(['from', table]);
      return this;
    },
    select(cols) {
      calls.push(['select', cols]);
      return this;
    },
    ilike(col, pattern) {
      calls.push(['ilike', col, pattern]);
      return this;
    },
    neq(col, val) {
      calls.push(['neq', col, val]);
      return this;
    },
    limit(n) {
      calls.push(['limit', n]);
      return Promise.resolve({
        data: [
          { dispatch_id: 'PL-2026-002', invoice_no: 'INV_2026%01\\A' },
          { dispatch_id: 'PL-2026-009', invoice_no: '  inv_2026%01\\a ' }
        ]
      });
    }
  };
  const foundId = await lookupInvoiceConflictingPackingListWithClient(fakeClient, ' INV_2026%01\\A ', 'PL-2026-002');
  assert.equal(foundId, 'PL-2026-009');
  assert.deepEqual(calls, [
    ['from', 'dispatch_shipments'],
    ['select', 'dispatch_id, invoice_no'],
    ['ilike', 'invoice_no', 'INV\\_2026\\%01\\\\A'],
    ['neq', 'dispatch_id', 'PL-2026-002'],
    ['limit', 5]
  ]);

  // Primary-key 23505 still maps to packingListDuplicateMessage
  const pkErr = {
    code: '23505',
    message: 'duplicate key value violates unique constraint "dispatch_shipments_pkey"'
  };
  assert.equal(isInvoiceNoConflict(pkErr), false);
  const mappedPkErr = await resolveDispatchShipmentError(
    pkErr,
    { dispatch_id: 'PL-2026-002', invoice_no: 'INV-2026-099' }
  );
  assert.equal(mappedPkErr?.message, packingListDuplicateMessage('PL-2026-002'));
});
