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

async function seedReusedConsumedPair(db, tag) {
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-${tag}', 'METPET-12-900', 'METPET 12 900', 'Raw Material (RM)', 500),
      ('INK-${tag}', 'INK-BLUE', 'Blue Ink', 'Inks', 200);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-${tag}-A', 'Creator ${tag} A', 'Client ${tag}A', 500, 'In Production'),
      ('ORD-${tag}-B', 'Consumer ${tag} B', 'Client ${tag}B', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, length_meters, status
    ) VALUES
      ('RM-${tag}-R1', 'RM-${tag}-R1', 'RAW_MATERIAL', 'ITEM-${tag}', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 100, 100, 100, 1000, 'In Stock (RM)'),
      ('RM-${tag}-R2', 'RM-${tag}-R2', 'RAW_MATERIAL', 'ITEM-${tag}', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 80, 80, 80, 800, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES
      ('PR-ORD-${tag}-A', 'ORD-${tag}-A', 'Creator ${tag} A', 'Filled by Plant Manager', '[{"barcodeId":"RM-${tag}-R1","itemId":"ITEM-${tag}","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":400,"balanceLengthMeters":600}]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-ORD-${tag}-B', 'ORD-${tag}-B', 'Consumer ${tag} B', 'Filled by Plant Manager', '[{"barcodeId":"RM-${tag}-R1-BAL","itemId":"ITEM-${tag}","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb, '{"outputRolls":[]}'::jsonb);
  `);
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

test('20261209090000: PR-ORD-2026-232 re-save preserves RM-BC-SIL/GRN/26-27/166-L2-R1-BAL on ORD-2026-255', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-166', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-2026-232', 'Job 232', 'Client A', 1000, 'In Production'),
      ('ORD-2026-255', 'Job 255', 'Client B', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-BC-SIL/GRN/26-27/166-L2-R1', 'RM-BC-SIL/GRN/26-27/166-L2-R1', 'RAW_MATERIAL', 'ITEM-166', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-2026-232', 'ORD-2026-232', 'Job 232', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-BC-SIL/GRN/26-27/166-L2-R1","itemId":"ITEM-166","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    ), (
      'PR-ORD-2026-255', 'ORD-2026-255', 'Job 255', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-BC-SIL/GRN/26-27/166-L2-R1-BAL","itemId":"ITEM-166","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    UPDATE public.production_records SET machine_name = 'Press 2' WHERE id = 'PR-ORD-2026-232';
  `);
  const bal = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-BC-SIL/GRN/26-27/166-L2-R1-BAL'`);
  assert.equal(bal.rows[0].order_id, 'ORD-2026-255');
  assert.equal(bal.rows[0].status, 'Issued to Printing');
  assert.equal(Number(bal.rows[0].available_weight_kg), 0);
  await db.close();
});

test('20261209090000: same order edits partial to full to partial restoring In Stock (RM) 54.23 kg and balance_receipt', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-TGL', 'BOPP-20-700', 'BOPP 20 700', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-TGL', 'Toggle Job', 'Client T', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-TGL-R1', 'RM-TGL-R1', 'RAW_MATERIAL', 'ITEM-TGL', 'BOPP 20 700', 'Raw Material (RM)', 'BOPP', 20, 700, 254.23, 254.23, 254.23, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-TGL', 'ORD-TGL', 'Toggle Job', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-TGL-R1","itemId":"ITEM-TGL","consumedWeightKg":200,"initialWeightKg":254.23}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);
  let bal = await db.query(`SELECT status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-TGL-R1-BAL'`);
  assert.equal(bal.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(bal.rows[0].available_weight_kg), 54.23);

  await db.exec(`UPDATE public.production_records SET input_rolls_list = '[{"barcodeId":"RM-TGL-R1","itemId":"ITEM-TGL","consumedWeightKg":254.23,"initialWeightKg":254.23}]'::jsonb WHERE id = 'PR-ORD-TGL';`);
  bal = await db.query(`SELECT status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-TGL-R1-BAL'`);
  assert.equal(bal.rows[0].status, 'Consumed');
  assert.equal(Number(bal.rows[0].available_weight_kg), 0);

  await db.exec(`UPDATE public.production_records SET input_rolls_list = '[{"barcodeId":"RM-TGL-R1","itemId":"ITEM-TGL","consumedWeightKg":200,"initialWeightKg":254.23}]'::jsonb WHERE id = 'PR-ORD-TGL';`);
  bal = await db.query(`SELECT status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-TGL-R1-BAL'`);
  assert.equal(bal.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(bal.rows[0].available_weight_kg), 54.23);
  const receipt = await db.query(`SELECT qty_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-TGL' AND entry_kind = 'balance_receipt'`);
  assert.equal(Number(receipt.rows[0].qty_kg), 54.23);
  await db.close();
});

test('20261209090000: output-roll-only save posts zero ledger or inventory changes', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-OUT', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-OUT', 'Output Only', 'Client O', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-OUT-R1', 'RM-OUT-R1', 'RAW_MATERIAL', 'ITEM-OUT', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-OUT', 'ORD-OUT', 'Output Only', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-OUT-R1","itemId":"ITEM-OUT","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"sfgConsumptions":[{"id":"c1"}],"outputRolls":[]}'::jsonb
    );
  `);
  const invBefore = await db.query(`SELECT id, stock_qty_kg FROM public.inventory ORDER BY id`);
  const ledgerBefore = await db.query(`SELECT count(*)::int AS n, sum(qty_kg)::numeric AS total FROM public.inventory_ledger_entries`);
  await db.exec(`
    UPDATE public.production_records
    SET process_logs = jsonb_set(process_logs, '{outputRolls}', '[{"rollNo":1,"barcodeId":"SFG-PRN-OUT-ONLY","netWeightKg":10}]'::jsonb, true)
    WHERE id = 'PR-ORD-OUT';
  `);
  assert.deepEqual((await db.query(`SELECT id, stock_qty_kg FROM public.inventory ORDER BY id`)).rows, invBefore.rows);
  assert.deepEqual((await db.query(`SELECT count(*)::int AS n, sum(qty_kg)::numeric AS total FROM public.inventory_ledger_entries`)).rows, ledgerBefore.rows);
  await db.close();
});

test('20261209100000: cross-order -BAL reuse logs 1 roll_transfer and 1 audit row, blocks invalid moves, and un-consume stays with B', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-XFER', 'METPET-12-900', 'METPET 12 900', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-X-A', 'Creator Transfer A', 'Client F', 500, 'In Production'),
      ('ORD-X-B', 'Consumer Transfer B', 'Client G', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-XFER-A1', 'RM-XFER-A1', 'RAW_MATERIAL', 'ITEM-XFER', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 150, 150, 150, 'In Stock (RM)'),
      ('RM-NONBAL-OWNED', 'RM-NONBAL-OWNED', 'RAW_MATERIAL', 'ITEM-XFER', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 80, 80, 80, 'In Stock (RM)'),
      ('RM-ZERO-BAL', 'RM-ZERO-BAL', 'RAW_MATERIAL', 'ITEM-XFER', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 50, 0, 50, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-X-A', 'ORD-X-A', 'Creator Transfer A', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-XFER-A1","itemId":"ITEM-XFER","consumedWeightKg":100,"initialWeightKg":150}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);
  const auditBeforeTransfer = await db.query(`SELECT count(*)::int AS n FROM public.audit_logs`);
  await db.exec(`
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-X-B', 'ORD-X-B', 'Consumer Transfer B', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-XFER-A1-BAL","itemId":"ITEM-XFER","consumedWeightKg":50,"initialWeightKg":50}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);
  const transfers = await db.query(`SELECT entry_kind, applied_stock_kg, qty_kg, order_id FROM public.inventory_ledger_entries WHERE entry_kind = 'roll_transfer' AND barcode = 'RM-XFER-A1-BAL'`);
  assert.equal(transfers.rows.length, 1);
  assert.equal(Number(transfers.rows[0].applied_stock_kg), 0);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs`)).rows[0].n, auditBeforeTransfer.rows[0].n + 1);

  await db.exec(`UPDATE public.inventory_rolls SET order_id = 'ORD-X-A' WHERE barcode_id = 'RM-NONBAL-OWNED';`);
  await assert.rejects(() => db.query(`UPDATE public.inventory_rolls SET order_id = 'ORD-X-B' WHERE barcode_id = 'RM-NONBAL-OWNED'`), (err) => err?.code === '42501');
  await assert.rejects(() => db.query(`UPDATE public.inventory_rolls SET order_id = 'ORD-X-A' WHERE barcode_id = 'RM-XFER-A1-BAL'`), (err) => err?.code === '42501');
  await db.exec(`UPDATE public.inventory_rolls SET order_id = 'ORD-X-A' WHERE barcode_id = 'RM-ZERO-BAL';`);
  await assert.rejects(() => db.query(`UPDATE public.inventory_rolls SET order_id = 'ORD-X-B' WHERE barcode_id = 'RM-ZERO-BAL'`), (err) => err?.code === '42501');

  await db.exec(`UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-X-B';`);
  const rollAfterBUnconsume = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-XFER-A1-BAL'`);
  assert.equal(rollAfterBUnconsume.rows[0].order_id, 'ORD-X-B');
  assert.equal(rollAfterBUnconsume.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(rollAfterBUnconsume.rows[0].available_weight_kg), 50);
  await db.close();
});

test('20261209120000: partial-to-full edit while B owns -BAL in In Stock (RM) leaves B roll unchanged and saves A', async () => {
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
    UPDATE public.inventory_rolls SET order_id = 'ORD-FULL-B', job_name = 'Full Edit Holder B' WHERE barcode_id = 'RM-FULL-R1-BAL';
  `);
  const rollBBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-FULL-R1-BAL'`);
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

test('20261209120000: full-consumption edit after B already consumed -BAL saves cleanly and leaves B roll unchanged', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'FCON');
  const bRollBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-FCON-R1-BAL'`);
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-FCON-R1","itemId":"ITEM-FCON","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-FCON-A';
  `);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-FCON-R1-BAL'`)).rows, bRollBefore.rows);
  const issueA = await db.query(`SELECT consumed_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-FCON-A' AND entry_kind = 'issue'`);
  assert.equal(Number(issueA.rows[0].consumed_kg), 100);
  assert.equal(Number(issueA.rows[0].balance_kg), 0);
  await db.close();
});

test('20261209120000: partial consumption edit after B consumed -BAL raises 42501 with zero new ledger rows and inventory_rolls unchanged', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'PART');
  const ledgerBefore = await db.query(`SELECT id, entry_kind, barcode, order_id, consumed_kg, balance_kg, qty_kg FROM public.inventory_ledger_entries ORDER BY id`);
  const rollsBefore = await db.query(`SELECT barcode_id, order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls ORDER BY barcode_id`);

  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-PART-R1","itemId":"ITEM-PART","consumedWeightKg":50,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-PART-A'
    `),
    (err) => err?.message === 'Balance roll RM-PART-R1-BAL was already used by order ORD-PART-B; use Admin Correct Entry to change this consumption.'
  );

  assert.deepEqual((await db.query(`SELECT id, entry_kind, barcode, order_id, consumed_kg, balance_kg, qty_kg FROM public.inventory_ledger_entries ORDER BY id`)).rows, ledgerBefore.rows);
  assert.deepEqual((await db.query(`SELECT barcode_id, order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls ORDER BY barcode_id`)).rows, rollsBefore.rows);
  await db.close();
});

test('20261209120000: creator order still owning its own -BAL edits partial consumption as before', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-OWN', 'BOPP-20-700', 'BOPP 20 700', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-OWN', 'Own Job', 'Client C', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-OWN-R1', 'RM-OWN-R1', 'RAW_MATERIAL', 'ITEM-OWN', 'BOPP 20 700', 'Raw Material (RM)', 'BOPP', 20, 700, 254.23, 254.23, 254.23, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-OWN', 'ORD-OWN', 'Own Job', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-OWN-R1","itemId":"ITEM-OWN","consumedWeightKg":200,"initialWeightKg":254.23}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-OWN-R1","itemId":"ITEM-OWN","consumedWeightKg":180,"initialWeightKg":254.23}]'::jsonb
    WHERE id = 'PR-ORD-OWN';
  `);
  const ownBal = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-OWN-R1-BAL'`);
  assert.equal(ownBal.rows[0].order_id, 'ORD-OWN');
  assert.equal(ownBal.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(ownBal.rows[0].available_weight_kg), 74.23);
  const receipt = await db.query(`SELECT qty_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-OWN' AND entry_kind = 'balance_receipt'`);
  assert.equal(Number(receipt.rows[0].qty_kg), 74.23);
  await db.close();
});

test('20261209120000: creator order still owning its own -BAL edits partial to full marking it Consumed', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-OWNF', 'BOPP-20-700', 'BOPP 20 700', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-OWNF', 'Full Own Job', 'Client D', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-OWNF-R1', 'RM-OWNF-R1', 'RAW_MATERIAL', 'ITEM-OWNF', 'BOPP 20 700', 'Raw Material (RM)', 'BOPP', 20, 700, 254.23, 254.23, 254.23, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-OWNF', 'ORD-OWNF', 'Full Own Job', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-OWNF-R1","itemId":"ITEM-OWNF","consumedWeightKg":200,"initialWeightKg":254.23}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-OWNF-R1","itemId":"ITEM-OWNF","consumedWeightKg":254.23,"initialWeightKg":254.23}]'::jsonb
    WHERE id = 'PR-ORD-OWNF';
  `);
  const ownBal = await db.query(`SELECT status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-OWNF-R1-BAL'`);
  assert.equal(ownBal.rows[0].status, 'Consumed');
  assert.equal(Number(ownBal.rows[0].available_weight_kg), 0);
  const receipt = await db.query(`SELECT count(*)::int AS n FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-OWNF' AND entry_kind = 'balance_receipt'`);
  assert.equal(receipt.rows[0].n, 0);
  await db.close();
});

test('20261209120000: Admin Correct Entry skips 11b raise, keeps B roll and length_meters untouched, writes no balance_receipt, and writes 1 PR4 audit row', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'ADM');
  await db.exec(`UPDATE public.inventory_rolls SET length_meters = 600 WHERE barcode_id = 'RM-ADM-R1-BAL';`);
  const bRollBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-ADM-R1-BAL'`);
  const stockBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-ADM'`)).rows[0].stock_qty_kg);

  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  const corrRes = await db.query(`
    SELECT public.apply_production_record_correction(
      'PR-ORD-ADM-A',
      '{"inputRollChanges":[{"barcodeId":"RM-ADM-R1","consumedWeightKg":50,"metersRun":500}]}'::jsonb,
      'Audit adjustment after B consumed BAL'
    ) AS res
  `);
  await db.query('COMMIT');

  assert.equal(corrRes.rows[0].res.ok, true);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-ADM-R1-BAL'`)).rows, bRollBefore.rows);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-ADM-A' AND entry_kind = 'balance_receipt'`)).rows[0].n, 0);
  assert.equal(Number((await db.query(`SELECT consumed_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-ADM-A' AND entry_kind = 'issue' AND barcode = 'RM-ADM-R1'`)).rows[0].consumed_kg), 50);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-ADM'`)).rows[0].stock_qty_kg), stockBefore - 10);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-ADM-A' AND module = 'Production Records'`)).rows[0].n, 1);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.production_record_corrections WHERE production_record_id = 'PR-ORD-ADM-A'`)).rows[0].n, 1);
  await db.close();
});

test('20261209120000: forging samyakflexi.admin_correction = on as non-Admin still raises 11b 42501', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'FRG');
  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${PM_UID}', true)`);
  await db.query(`SELECT set_config('samyakflexi.admin_correction', 'on', true)`);
  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-FRG-R1","itemId":"ITEM-FRG","consumedWeightKg":50,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-FRG-A'
    `),
    (err) => err?.code === '42501' && /use Admin Correct Entry/.test(String(err?.message))
  );
  await db.query('ROLLBACK');
  await db.close();
});

test('20261209120000: Admin directly updating production_records without pr4 GUC still raises 11b 42501', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'DIR');
  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-DIR-R1","itemId":"ITEM-DIR","consumedWeightKg":50,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-DIR-A'
    `),
    (err) => err?.code === '42501' && /use Admin Correct Entry/.test(String(err?.message))
  );
  await db.query('ROLLBACK');
  await db.close();
});

test('20261209120000: non-Admin calling apply_production_record_correction raises 42501 and pr4 resets GUC afterward', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'NAD');

  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${PM_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  await assert.rejects(
    () => db.query(`
      SELECT public.apply_production_record_correction(
        'PR-ORD-NAD-A',
        '{"inputRollChanges":[{"barcodeId":"RM-NAD-R1","consumedWeightKg":50}]}'::jsonb,
        'PM unauthorized attempt'
      )
    `),
    (err) => err?.code === '42501'
  );
  await db.query('ROLLBACK');

  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  await db.query(`
    SELECT public.apply_production_record_correction(
      'PR-ORD-NAD-A',
      '{"inputRollChanges":[{"barcodeId":"RM-NAD-R1","consumedWeightKg":50}]}'::jsonb,
      'Admin correction resets GUC'
    )
  `);
  assert.equal((await db.query(`SELECT current_setting('samyakflexi.admin_correction', true) AS g`)).rows[0].g, 'off');
  await db.query('COMMIT');

  assert.notEqual((await db.query(`SELECT current_setting('samyakflexi.admin_correction', true) AS g`)).rows[0].g, 'on');
  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-NAD-R1","itemId":"ITEM-NAD","consumedWeightKg":55,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-NAD-A'
    `),
    (err) => err?.code === '42501' && /use Admin Correct Entry/.test(String(err?.message))
  );
  await db.query('ROLLBACK');
  await db.close();
});

test('20261209120000 O: order-less record A editing partial consumption after B took and returned P-BAL raises 42501 and keeps B roll at 60 kg', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-O', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-O-B', 'Reuser B', 'Client O', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-O-P', 'RM-O-P', 'RAW_MATERIAL', 'ITEM-O', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-LESS-A', NULL, 'Orderless A', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-O-P","itemId":"ITEM-O","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-O-B', 'ORD-O-B', 'Reuser B', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-O-P-BAL","itemId":"ITEM-O","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    -- B returns P-BAL (now order_id='ORD-O-B', status='In Stock (RM)', 60 kg)
    UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-O-B';
  `);

  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-O-P-BAL'`);
  assert.equal(bBefore.rows[0].order_id, 'ORD-O-B');
  assert.equal(bBefore.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(bBefore.rows[0].available_weight_kg), 60);

  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-O-P","itemId":"ITEM-O","consumedWeightKg":45,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-LESS-A'
    `),
    (err) => err?.code === '42501' && /used by order ORD-O-B/.test(String(err?.message))
  );
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-O-P-BAL'`)).rows, bBefore.rows);
  await db.close();
});

test('20261209120000 P: -BAL with bare Issued status blocks A edit with 42501 and is never re-homed to In Stock (RM) under ON CONFLICT', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-P', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-P-A', 'Creator P', 'Client P', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-P-R1', 'RM-P-R1', 'RAW_MATERIAL', 'ITEM-P', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-P-A', 'ORD-P-A', 'Creator P', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-P-R1","itemId":"ITEM-P","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    UPDATE public.inventory_rolls SET status = 'Issued' WHERE barcode_id = 'RM-P-R1-BAL';
  `);

  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-P-R1","itemId":"ITEM-P","consumedWeightKg":45,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-P-A'
    `),
    (err) => err?.code === '42501' && /use Admin Correct Entry/.test(String(err?.message))
  );
  let bal = await db.query(`SELECT status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-P-R1-BAL'`);
  assert.equal(bal.rows[0].status, 'Issued');
  assert.equal(Number(bal.rows[0].available_weight_kg), 60);

  // Even direct Admin Correct Entry or ON CONFLICT path keeps bare 'Issued' untouched (never moves to 'In Stock (RM)' / 55 kg)
  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  await db.query(`
    SELECT public.apply_production_record_correction(
      'PR-ORD-P-A',
      '{"inputRollChanges":[{"barcodeId":"RM-P-R1","consumedWeightKg":45}]}'::jsonb,
      'Verify bare Issued roll not re-homed'
    )
  `);
  await db.query('COMMIT');

  bal = await db.query(`SELECT status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-P-R1-BAL'`);
  assert.equal(bal.rows[0].status, 'Issued');
  assert.equal(Number(bal.rows[0].available_weight_kg), 60);
  await db.close();
});

test('20261209120000 Q: old roll_transfer history does not block A once -BAL returns to A In Stock (RM) with no live foreign issue', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-Q', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-Q-A', 'Creator Q', 'Client Q', 500, 'In Production'),
      ('ORD-Q-B', 'Reuser Q', 'Client Q', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-Q-R1', 'RM-Q-R1', 'RAW_MATERIAL', 'ITEM-Q', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES
      ('PR-ORD-Q-A1', 'ORD-Q-A', 'Creator Q', 'Filled by Plant Manager', '[{"barcodeId":"RM-Q-R1","itemId":"ITEM-Q","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-ORD-Q-A2', 'ORD-Q-A', 'Creator Q', 'Filled by Plant Manager', '[]'::jsonb, '{"outputRolls":[]}'::jsonb);
    -- B takes and returns -BAL
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-Q-B', 'ORD-Q-B', 'Reuser Q', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-Q-R1-BAL","itemId":"ITEM-Q","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-Q-B';
    -- A second record takes -BAL and returns it
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-Q-R1-BAL","itemId":"ITEM-Q","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb
    WHERE id = 'PR-ORD-Q-A2';
    UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-Q-A2';
  `);

  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-Q-R1","itemId":"ITEM-Q","consumedWeightKg":45,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-Q-A1';
  `);
  const bal = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-Q-R1-BAL'`);
  assert.equal(bal.rows[0].order_id, 'ORD-Q-A');
  assert.equal(bal.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(bal.rows[0].available_weight_kg), 55);
  await db.close();
});

test('20261209120000 R: first post (consumed_kg = 0 from sync) of parent whose -BAL belongs to another order skips 11b raise and preserves B roll', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-R', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-R-A', 'First Post A', 'Client R', 500, 'In Production'),
      ('ORD-R-B', 'Preowner B', 'Client R', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, order_id, status
    ) VALUES
      ('RM-R-R1', 'RM-R-R1', 'RAW_MATERIAL', 'ITEM-R', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, NULL, 'In Stock (RM)'),
      ('RM-R-R1-BAL', 'RM-R-R1-BAL', 'RAW_MATERIAL', 'ITEM-R', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 60, 60, 60, 'ORD-R-B', 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-R-A', 'ORD-R-A', 'First Post A', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-R-R1","itemId":"ITEM-R","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);
  const bal = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-R-R1-BAL'`);
  assert.equal(bal.rows[0].order_id, 'ORD-R-B');
  assert.equal(bal.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(bal.rows[0].available_weight_kg), 60);
  await db.close();
});

test('20261209120000 S1: A editing unrelated fields (notes, machine_name) after B used -BAL does not raise and keeps B roll unchanged', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'S1');
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S1-R1-BAL'`);
  await db.exec(`UPDATE public.production_records SET notes = 'Updated note', machine_name = 'Press 3' WHERE id = 'PR-ORD-S1-A';`);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S1-R1-BAL'`)).rows, bBefore.rows);
  await db.close();
});

test('20261209120000 S2: A editing a materials_list ink line after B used -BAL does not raise and keeps B roll unchanged', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'S2');
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S2-R1-BAL'`);
  await db.exec(`
    UPDATE public.production_records
    SET materials_list = '[{"itemId":"INK-S2","itemName":"Blue Ink","category":"Inks","netConsumedQtyKg":5}]'::jsonb
    WHERE id = 'PR-ORD-S2-A';
  `);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S2-R1-BAL'`)).rows, bBefore.rows);
  await db.close();
});

test('20261209120000 S3: A keeping same kg while changing metersRun after B used -BAL does not raise and keeps B roll unchanged', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'S3');
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S3-R1-BAL'`);
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-S3-R1","itemId":"ITEM-S3","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":420,"balanceLengthMeters":580}]'::jsonb
    WHERE id = 'PR-ORD-S3-A';
  `);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S3-R1-BAL'`)).rows, bBefore.rows);
  await db.close();
});

test('20261209120000 S4: A adding a second input roll after B used -BAL does not raise and keeps B roll unchanged', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'S4');
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S4-R1-BAL'`);
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[
      {"barcodeId":"RM-S4-R1","itemId":"ITEM-S4","consumedWeightKg":40,"initialWeightKg":100},
      {"barcodeId":"RM-S4-R2","itemId":"ITEM-S4","consumedWeightKg":30,"initialWeightKg":80}
    ]'::jsonb
    WHERE id = 'PR-ORD-S4-A';
  `);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S4-R1-BAL'`)).rows, bBefore.rows);
  await db.close();
});

test('20261209120000 S5: A changing job_name on the production record after B used -BAL does not raise and keeps B roll unchanged', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'S5');
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S5-R1-BAL'`);
  await db.exec(`UPDATE public.production_records SET job_name = 'Renamed Creator S5' WHERE id = 'PR-ORD-S5-A';`);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S5-R1-BAL'`)).rows, bBefore.rows);
  await db.close();
});
