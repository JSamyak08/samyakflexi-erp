import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const migrationsDir = new URL('../supabase/migrations/', import.meta.url);
const migrationFiles = fs.readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();

const stopRehomePath = new URL('../supabase/migrations/20261209090000_stop_bal_roll_rehome.sql', import.meta.url);
const crossOrderReusePath = new URL('../supabase/migrations/20261209100000_allow_bal_cross_order_reuse.sql', import.meta.url);
const ownerGuardEditPath = new URL('../supabase/migrations/20261209120000_bal_roll_owner_guard_on_consumption_edit.sql', import.meta.url);

const ADMIN_UID = '00000000-0000-0000-0000-000000000001';
const PM_UID = '00000000-0000-0000-0000-000000000002';

async function createDbWith20261209({ with120000 = true } = {}) {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE SCHEMA IF NOT EXISTS storage;
    CREATE ROLE anon NOINHERIT;
    CREATE ROLE authenticated NOINHERIT;
    CREATE ROLE service_role NOINHERIT;

    CREATE TABLE IF NOT EXISTS auth.users (
      id uuid PRIMARY KEY,
      email text,
      email_confirmed_at timestamptz,
      raw_user_meta_data jsonb DEFAULT '{}'::jsonb
    );

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    CREATE TABLE IF NOT EXISTS storage.buckets (
      id text PRIMARY KEY,
      name text,
      public boolean DEFAULT false,
      file_size_limit bigint,
      allowed_mime_types text[]
    );
    CREATE TABLE IF NOT EXISTS storage.objects (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      bucket_id text,
      name text
    );
    CREATE OR REPLACE FUNCTION storage.foldername(name text)
    RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
      SELECT string_to_array(coalesce(name, ''), '/');
    $$;
  `);

  for (const name of migrationFiles) {
    const stamp = name.slice(0, 14);
    if (stamp > '20261208120000') continue;
    const sql = fs.readFileSync(new URL(name, migrationsDir), 'utf8');
    await db.exec(sql);
  }

  await db.exec(fs.readFileSync(stopRehomePath, 'utf8'));
  await db.exec(fs.readFileSync(crossOrderReusePath, 'utf8'));

  await db.exec(`
    INSERT INTO public.users (id, auth_user_id, username, full_name, role, status) VALUES
      ('u-admin', '${ADMIN_UID}', 'admin', 'Admin User', 'Admin', 'Active'),
      ('u-pm', '${PM_UID}', 'pm', 'Plant Manager', 'Plant Manager', 'Active');
  `);

  if (with120000) {
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
        version text PRIMARY KEY,
        name text
      );
      INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES
        ('20261204100000', 'pr4_entry_locking_and_cascade_corrections'),
        ('20261209090000', 'stop_bal_roll_rehome'),
        ('20261209100000', 'allow_bal_cross_order_reuse');
    `);
    await db.exec(fs.readFileSync(ownerGuardEditPath, 'utf8'));
  }

  return db;
}

test('20261209090000 and 20261209100000 verbatim migration files match md5s, and 20261209120000 enforces schema_migrations guard', async () => {
  assert.equal(fs.existsSync(new URL('../supabase/migrations/20261208150000_realize_roll_issue_preserve_balance_owner.sql', import.meta.url)), false);
  const stopSql = fs.readFileSync(stopRehomePath);
  const crossSql = fs.readFileSync(crossOrderReusePath);
  assert.equal(crypto.createHash('md5').update(stopSql).digest('hex'), 'a45a5aca7f80dcaf6e5b5d7a0bf8a467');
  assert.equal(crypto.createHash('md5').update(crossSql).digest('hex'), '106173132b867d4d282a4d617b8dc8d7');

  const guardSql = fs.readFileSync(ownerGuardEditPath, 'utf8');
  assert.doesNotMatch(guardSql, /^\s*(BEGIN|COMMIT);/im);
  assert.doesNotMatch(guardSql, /DISABLE\s+TRIGGER/i);
  assert.doesNotMatch(guardSql, /ENABLE\s+TRIGGER/i);
  assert.match(guardSql, /supabase_migrations\.schema_migrations/);
  assert.match(guardSql, /20261204100000/);
  assert.match(guardSql, /20261209090000/);
  assert.match(guardSql, /20261209100000/);

  const db = await createDbWith20261209({ with120000: false });
  await assert.rejects(
    () => db.exec(guardSql),
    (err) => /20261204100000|20261209090000|schema_migrations/.test(String(err?.message))
  );
  await db.close();
});

test('20261209090000 + 20261209100000 preserve PR-ORD-2026-232, output-only skip, and cross-order reuse', async () => {
  const db = await createDbWith20261209();

  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-166', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500),
      ('ITEM-XFER', 'METPET-12-900', 'METPET 12 900', 'Raw Material (RM)', 500);

    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-2026-232', 'Job 232', 'Client A', 1000, 'In Production'),
      ('ORD-2026-255', 'Job 255', 'Client B', 500, 'In Production'),
      ('ORD-A', 'Creator Transfer A', 'Client F', 500, 'In Production'),
      ('ORD-B', 'Consumer Transfer B', 'Client G', 500, 'In Production');

    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg,
      status
    ) VALUES
      ('RM-BC-SIL/GRN/26-27/166-L2-R1', 'RM-BC-SIL/GRN/26-27/166-L2-R1', 'RAW_MATERIAL', 'ITEM-166', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)'),
      ('RM-XFER-A1', 'RM-XFER-A1', 'RAW_MATERIAL', 'ITEM-XFER', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 150, 150, 150, 'In Stock (RM)'),
      ('RM-NONBAL-OWNED', 'RM-NONBAL-OWNED', 'RAW_MATERIAL', 'ITEM-XFER', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 80, 80, 80, 'In Stock (RM)'),
      ('RM-ZERO-BAL', 'RM-ZERO-BAL', 'RAW_MATERIAL', 'ITEM-XFER', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 50, 0, 50, 'In Stock (RM)');

    ALTER TABLE public.inventory_rolls DISABLE TRIGGER inventory_rolls_reject_cross_order_reassign;
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-2026-232', 'ORD-2026-232', 'Job 232', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-BC-SIL/GRN/26-27/166-L2-R1","itemId":"ITEM-166","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"sfgConsumptions":[{"id":"keep-c"}],"outputRolls":[]}'::jsonb
    ), (
      'PR-ORD-2026-255', 'ORD-2026-255', 'Job 255', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-BC-SIL/GRN/26-27/166-L2-R1-BAL","itemId":"ITEM-166","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    ALTER TABLE public.inventory_rolls ENABLE TRIGGER inventory_rolls_reject_cross_order_reassign;
  `);

  // Output-roll-only save posts no ledger / inventory change
  const invBeforeOutOnly = await db.query(`SELECT id, stock_qty_kg FROM public.inventory ORDER BY id`);
  const ledgerBeforeOutOnly = await db.query(`SELECT count(*)::int AS n, sum(qty_kg)::numeric AS total FROM public.inventory_ledger_entries`);
  await db.query(`
    UPDATE public.production_records
    SET process_logs = jsonb_set(process_logs, '{outputRolls}', '[{"rollNo":1,"barcodeId":"SFG-PRN-OUT-ONLY","netWeightKg":10}]'::jsonb, true)
    WHERE id = 'PR-ORD-2026-232'
  `);
  assert.deepEqual((await db.query(`SELECT id, stock_qty_kg FROM public.inventory ORDER BY id`)).rows, invBeforeOutOnly.rows);
  assert.deepEqual((await db.query(`SELECT count(*)::int AS n, sum(qty_kg)::numeric AS total FROM public.inventory_ledger_entries`)).rows, ledgerBeforeOutOnly.rows);

  const bal232 = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-BC-SIL/GRN/26-27/166-L2-R1-BAL'`);
  assert.equal(bal232.rows[0].order_id, 'ORD-2026-255');
  assert.equal(bal232.rows[0].status, 'Issued to Printing');
  assert.equal(Number(bal232.rows[0].available_weight_kg), 0);

  // Cross-order -BAL transfer logs 1 roll_transfer + 1 audit row; blocked cases return 42501; un-consume stays with B
  await db.exec(`
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-A', 'ORD-A', 'Creator Transfer A', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-XFER-A1","itemId":"ITEM-XFER","consumedWeightKg":100,"initialWeightKg":150}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);
  const auditBeforeTransfer = await db.query(`SELECT count(*)::int AS n FROM public.audit_logs`);
  await db.exec(`
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-B', 'ORD-B', 'Consumer Transfer B', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-XFER-A1-BAL","itemId":"ITEM-XFER","consumedWeightKg":50,"initialWeightKg":50}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);
  const transfers = await db.query(`
    SELECT entry_kind, applied_stock_kg, qty_kg, order_id
    FROM public.inventory_ledger_entries
    WHERE entry_kind = 'roll_transfer' AND barcode = 'RM-XFER-A1-BAL'
  `);
  assert.equal(transfers.rows.length, 1);
  assert.equal(Number(transfers.rows[0].applied_stock_kg), 0);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs`)).rows[0].n, auditBeforeTransfer.rows[0].n + 1);

  await db.exec(`UPDATE public.inventory_rolls SET order_id = 'ORD-A' WHERE barcode_id = 'RM-NONBAL-OWNED';`);
  await assert.rejects(() => db.query(`UPDATE public.inventory_rolls SET order_id = 'ORD-B' WHERE barcode_id = 'RM-NONBAL-OWNED'`), (err) => err?.code === '42501');
  await assert.rejects(() => db.query(`UPDATE public.inventory_rolls SET order_id = 'ORD-A' WHERE barcode_id = 'RM-XFER-A1-BAL'`), (err) => err?.code === '42501');
  await db.exec(`UPDATE public.inventory_rolls SET order_id = 'ORD-A' WHERE barcode_id = 'RM-ZERO-BAL';`);
  await assert.rejects(() => db.query(`UPDATE public.inventory_rolls SET order_id = 'ORD-B' WHERE barcode_id = 'RM-ZERO-BAL'`), (err) => err?.code === '42501');

  await db.exec(`UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-B';`);
  const rollAfterBUnconsume = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-XFER-A1-BAL'`);
  assert.equal(rollAfterBUnconsume.rows[0].order_id, 'ORD-B');
  assert.equal(rollAfterBUnconsume.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(rollAfterBUnconsume.rows[0].available_weight_kg), 50);

  await db.close();
});

test('(a) A full-edit while B owns the -BAL in In Stock (RM) leaves B roll unchanged and saves A consumption', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-A', 'METPET-12-900', 'METPET 12 900', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-FULL-A', 'Full Edit Creator A', 'Client A', 500, 'In Production'),
      ('ORD-FULL-B', 'Full Edit Holder B', 'Client B', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-FULL-R1', 'RM-FULL-R1', 'RAW_MATERIAL', 'ITEM-A', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-FULL-A', 'ORD-FULL-A', 'Full Edit Creator A', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-FULL-R1","itemId":"ITEM-A","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    UPDATE public.inventory_rolls
    SET order_id = 'ORD-FULL-B', job_name = 'Full Edit Holder B'
    WHERE barcode_id = 'RM-FULL-R1-BAL';
  `);

  const rollBBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-FULL-R1-BAL'`);
  assert.equal(rollBBefore.rows[0].order_id, 'ORD-FULL-B');
  assert.equal(rollBBefore.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(rollBBefore.rows[0].available_weight_kg), 60);

  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-FULL-R1","itemId":"ITEM-A","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-FULL-A';
  `);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-FULL-R1-BAL'`)).rows, rollBBefore.rows);
  const ledgerA = await db.query(`SELECT consumed_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-FULL-A' AND entry_kind = 'issue' AND barcode = 'RM-FULL-R1'`);
  assert.equal(Number(ledgerA.rows[0].consumed_kg), 100);
  assert.equal(Number(ledgerA.rows[0].balance_kg), 0);

  await db.close();
});

test('(b) A edits partial consumption after B consumed -BAL raises exact message with zero new ledger rows and inventory_rolls unchanged', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-B', 'METPET-12-900', 'METPET 12 900', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-PART-A', 'Consumed Edit Creator A', 'Client A', 500, 'In Production'),
      ('ORD-PART-B', 'Consumed Edit User B', 'Client B', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-CONS-R1', 'RM-CONS-R1', 'RAW_MATERIAL', 'ITEM-B', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES
      ('PR-ORD-PART-A', 'ORD-PART-A', 'Consumed Edit Creator A', 'Filled by Plant Manager', '[{"barcodeId":"RM-CONS-R1","itemId":"ITEM-B","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-ORD-PART-B', 'ORD-PART-B', 'Consumed Edit User B', 'Filled by Plant Manager', '[{"barcodeId":"RM-CONS-R1-BAL","itemId":"ITEM-B","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb, '{"outputRolls":[]}'::jsonb);
  `);

  const ledgerBefore = await db.query(`SELECT id, entry_kind, barcode, order_id, consumed_kg, balance_kg, qty_kg FROM public.inventory_ledger_entries ORDER BY id`);
  const rollsBefore = await db.query(`SELECT barcode_id, order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls ORDER BY barcode_id`);

  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-CONS-R1","itemId":"ITEM-B","consumedWeightKg":50,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-PART-A'
    `),
    (err) => err?.message === 'Balance roll RM-CONS-R1-BAL was already used by order ORD-PART-B; use Admin Correct Entry to change this consumption.'
  );

  assert.deepEqual((await db.query(`SELECT id, entry_kind, barcode, order_id, consumed_kg, balance_kg, qty_kg FROM public.inventory_ledger_entries ORDER BY id`)).rows, ledgerBefore.rows);
  assert.deepEqual((await db.query(`SELECT barcode_id, order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls ORDER BY barcode_id`)).rows, rollsBefore.rows);

  await db.close();
});

test('(c) A edits while it still owns its own -BAL works as before (regression)', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-C', 'BOPP-20-700', 'BOPP 20 700', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-OWN', 'Own Job', 'Client C', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-OWN-R1', 'RM-OWN-R1', 'RAW_MATERIAL', 'ITEM-C', 'BOPP 20 700', 'Raw Material (RM)', 'BOPP', 20, 700, 254.23, 254.23, 254.23, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-OWN', 'ORD-OWN', 'Own Job', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-OWN-R1","itemId":"ITEM-C","consumedWeightKg":200,"initialWeightKg":254.23}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-OWN-R1","itemId":"ITEM-C","consumedWeightKg":180,"initialWeightKg":254.23}]'::jsonb
    WHERE id = 'PR-ORD-OWN';
  `);

  const ownBal = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-OWN-R1-BAL'`);
  assert.equal(ownBal.rows[0].order_id, 'ORD-OWN');
  assert.equal(ownBal.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(ownBal.rows[0].available_weight_kg), 74.23);

  const receipt = await db.query(`SELECT qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-OWN' AND entry_kind = 'balance_receipt'`);
  assert.equal(Number(receipt.rows[0].qty_kg), 74.23);

  await db.close();
});

test('(d) A edits partial to full on its own roll marks it Consumed as before', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-D', 'BOPP-20-700', 'BOPP 20 700', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-D', 'Full Own Job', 'Client D', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-D-R1', 'RM-D-R1', 'RAW_MATERIAL', 'ITEM-D', 'BOPP 20 700', 'Raw Material (RM)', 'BOPP', 20, 700, 254.23, 254.23, 254.23, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-D', 'ORD-D', 'Full Own Job', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-D-R1","itemId":"ITEM-D","consumedWeightKg":200,"initialWeightKg":254.23}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-D-R1","itemId":"ITEM-D","consumedWeightKg":254.23,"initialWeightKg":254.23}]'::jsonb
    WHERE id = 'PR-ORD-D';
  `);

  const ownBal = await db.query(`SELECT status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-D-R1-BAL'`);
  assert.equal(ownBal.rows[0].status, 'Consumed');
  assert.equal(Number(ownBal.rows[0].available_weight_kg), 0);
  const receipt = await db.query(`SELECT count(*)::int AS n FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-D' AND entry_kind = 'balance_receipt'`);
  assert.equal(receipt.rows[0].n, 0);

  await db.close();
});

test('(e) Admin Correct Entry skips 11b raise, keeps B roll (and length_meters) untouched, writes NO balance_receipt, and writes ONE audit_logs row', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-E', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-E-A', 'Admin Correct A', 'Client E', 500, 'In Production'),
      ('ORD-E-B', 'Reuser B', 'Client F', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, length_meters, status
    ) VALUES
      ('RM-E-R1', 'RM-E-R1', 'RAW_MATERIAL', 'ITEM-E', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 1000, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES
      ('PR-ORD-E-A', 'ORD-E-A', 'Admin Correct A', 'Filled by Plant Manager', '[{"barcodeId":"RM-E-R1","itemId":"ITEM-E","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":400,"balanceLengthMeters":600}]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-ORD-E-B', 'ORD-E-B', 'Reuser B', 'Filled by Plant Manager', '[{"barcodeId":"RM-E-R1-BAL","itemId":"ITEM-E","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb, '{"outputRolls":[]}'::jsonb);
    UPDATE public.inventory_rolls SET length_meters = 600 WHERE barcode_id = 'RM-E-R1-BAL';
  `);

  const bRollBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-E-R1-BAL'`);
  const stockBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-E'`)).rows[0].stock_qty_kg);

  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  const corrRes = await db.query(`
    SELECT public.apply_production_record_correction(
      'PR-ORD-E-A',
      '{"inputRollChanges":[{"barcodeId":"RM-E-R1","consumedWeightKg":50,"metersRun":500}]}'::jsonb,
      'Audit adjustment after B consumed BAL'
    ) AS res
  `);
  await db.query('COMMIT');

  assert.equal(corrRes.rows[0].res.ok, true);
  // B's -BAL roll (including length_meters guarded at pr4 L1514-1525) is untouched
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-E-R1-BAL'`)).rows, bRollBefore.rows);
  // NO balance_receipt row booked for PR-ORD-E-A
  const receipts = await db.query(`SELECT count(*)::int AS n FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-E-A' AND entry_kind = 'balance_receipt'`);
  assert.equal(receipts.rows[0].n, 0);
  // A's issue entry and stock updated (+10 kg consumed -> -10 stock)
  const issueRow = await db.query(`SELECT consumed_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-E-A' AND entry_kind = 'issue' AND barcode = 'RM-E-R1'`);
  assert.equal(Number(issueRow.rows[0].consumed_kg), 50);
  const stockAfter = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-E'`)).rows[0].stock_qty_kg);
  assert.equal(stockAfter, stockBefore - 10);
  // ONE pr4 audit row added for PR-ORD-E-A in public.audit_logs (plus 1 row in production_record_corrections)
  // (public.inventory UPDATE also fires audit_data_change with target_id = 'ITEM-E' because auth.uid() is set)
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-E-A' AND module = 'Production Records'`)).rows[0].n, 1);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.production_record_corrections WHERE production_record_id = 'PR-ORD-E-A'`)).rows[0].n, 1);

  await db.close();
});

test('(f) Forging GUC samyakflexi.admin_correction = on as non-Admin still raises 11b 42501', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-F', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-F-A', 'Creator F', 'Client F', 500, 'In Production'),
      ('ORD-F-B', 'Reuser F', 'Client G', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-F-R1', 'RM-F-R1', 'RAW_MATERIAL', 'ITEM-F', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES
      ('PR-ORD-F-A', 'ORD-F-A', 'Creator F', 'Filled by Plant Manager', '[{"barcodeId":"RM-F-R1","itemId":"ITEM-F","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-ORD-F-B', 'ORD-F-B', 'Reuser F', 'Filled by Plant Manager', '[{"barcodeId":"RM-F-R1-BAL","itemId":"ITEM-F","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb, '{"outputRolls":[]}'::jsonb);
  `);

  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${PM_UID}', true)`);
  await db.query(`SELECT set_config('samyakflexi.admin_correction', 'on', true)`);
  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-F-R1","itemId":"ITEM-F","consumedWeightKg":50,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-F-A'
    `),
    (err) => err?.code === '42501' && /Balance roll RM-F-R1-BAL was already used by order ORD-F-B/.test(err.message)
  );
  await db.query('ROLLBACK');
  await db.close();
});

test('(g) Admin directly updating production_records without GUC = on still raises 11b 42501', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-G', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-G-A', 'Creator G', 'Client G', 500, 'In Production'),
      ('ORD-G-B', 'Reuser G', 'Client H', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-G-R1', 'RM-G-R1', 'RAW_MATERIAL', 'ITEM-G', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES
      ('PR-ORD-G-A', 'ORD-G-A', 'Creator G', 'Filled by Plant Manager', '[{"barcodeId":"RM-G-R1","itemId":"ITEM-G","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-ORD-G-B', 'ORD-G-B', 'Reuser G', 'Filled by Plant Manager', '[{"barcodeId":"RM-G-R1-BAL","itemId":"ITEM-G","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb, '{"outputRolls":[]}'::jsonb);
  `);

  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-G-R1","itemId":"ITEM-G","consumedWeightKg":50,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-G-A'
    `),
    (err) => err?.code === '42501' && /Balance roll RM-G-R1-BAL was already used by order ORD-G-B/.test(err.message)
  );
  await db.query('ROLLBACK');
  await db.close();
});

test('(h) Non-Admin calling apply_production_record_correction raises 42501, and pr4 clears GUC afterward so direct edit still raises', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-H', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-H-A', 'Creator H', 'Client H', 500, 'In Production'),
      ('ORD-H-B', 'Reuser H', 'Client I', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-H-R1', 'RM-H-R1', 'RAW_MATERIAL', 'ITEM-H', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES
      ('PR-ORD-H-A', 'ORD-H-A', 'Creator H', 'Filled by Plant Manager', '[{"barcodeId":"RM-H-R1","itemId":"ITEM-H","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-ORD-H-B', 'ORD-H-B', 'Reuser H', 'Filled by Plant Manager', '[{"barcodeId":"RM-H-R1-BAL","itemId":"ITEM-H","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb, '{"outputRolls":[]}'::jsonb);
  `);

  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${PM_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  await assert.rejects(
    () => db.query(`
      SELECT public.apply_production_record_correction(
        'PR-ORD-H-A',
        '{"inputRollChanges":[{"barcodeId":"RM-H-R1","consumedWeightKg":50}]}'::jsonb,
        'Non-admin attempt'
      )
    `),
    (err) => err?.code === '42501' && /Only Admin/.test(err.message)
  );
  await db.query('ROLLBACK');

  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`
    SELECT public.apply_production_record_correction(
      'PR-ORD-H-A',
      '{"inputRollChanges":[{"barcodeId":"RM-H-R1","consumedWeightKg":50}]}'::jsonb,
      'Admin correction then verify reset'
    )
  `);
  assert.equal((await db.query(`SELECT current_setting('samyakflexi.admin_correction', true) AS v`)).rows[0].v, 'off');
  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-H-R1","itemId":"ITEM-H","consumedWeightKg":55,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-H-A'
    `),
    (err) => err?.code === '42501' && /Balance roll RM-H-R1-BAL was already used by order ORD-H-B/.test(err.message)
  );
  await db.query('ROLLBACK');
  await db.close();
});

test('(i) A edits to FULL consumption after B took the -BAL saves cleanly and B roll is unchanged', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-I', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-I-A', 'Full Edit Creator I', 'Client I', 500, 'In Production'),
      ('ORD-I-B', 'Reuser I', 'Client J', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-I-R1', 'RM-I-R1', 'RAW_MATERIAL', 'ITEM-I', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES
      ('PR-ORD-I-A', 'ORD-I-A', 'Full Edit Creator I', 'Filled by Plant Manager', '[{"barcodeId":"RM-I-R1","itemId":"ITEM-I","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-ORD-I-B', 'ORD-I-B', 'Reuser I', 'Filled by Plant Manager', '[{"barcodeId":"RM-I-R1-BAL","itemId":"ITEM-I","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb, '{"outputRolls":[]}'::jsonb);
  `);

  const bRollBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-I-R1-BAL'`);
  assert.equal(bRollBefore.rows[0].order_id, 'ORD-I-B');
  assert.equal(bRollBefore.rows[0].status, 'Issued to Printing');

  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-I-R1","itemId":"ITEM-I","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-I-A';
  `);

  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-I-R1-BAL'`)).rows, bRollBefore.rows);
  const ledgerI = await db.query(`SELECT consumed_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-I-A' AND entry_kind = 'issue' AND barcode = 'RM-I-R1'`);
  assert.equal(Number(ledgerI.rows[0].consumed_kg), 100);
  assert.equal(Number(ledgerI.rows[0].balance_kg), 0);

  await db.close();
});
