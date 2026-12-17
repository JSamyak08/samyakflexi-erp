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
const serverChecksBookedPath = new URL('../supabase/migrations/20261209130000_server_checks_held_roll_booked_kg.sql', import.meta.url);

const ADMIN_UID = '00000000-0000-0000-0000-000000000001';
const PM_UID = '00000000-0000-0000-0000-000000000002';

async function createDbWith20261209({ with120000 = true, with130000 = true } = {}) {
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
        ('20261203100000', 'production_server_checks'),
        ('20261204100000', 'pr4_entry_locking_and_cascade_corrections'),
        ('20261209090000', 'stop_bal_roll_rehome'),
        ('20261209100000', 'allow_bal_cross_order_reuse');
    `);
    await db.exec(fs.readFileSync(ownerGuardEditPath, 'utf8'));
    if (with130000) {
      await db.exec(`
        INSERT INTO supabase_migrations.schema_migrations (version, name)
        VALUES ('20261209120000', 'bal_roll_owner_guard_on_consumption_edit')
        ON CONFLICT (version) DO NOTHING;
      `);
      await db.exec(fs.readFileSync(serverChecksBookedPath, 'utf8'));
    }
  }

  return db;
}

async function seedReusedConsumedPair(db, tag) {
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-${tag}', 'METPET-12-900-${tag}', 'METPET 12 900 ${tag}', 'Raw Material (RM)', 500),
      ('INK-${tag}', 'INK-BLUE-${tag}', 'Blue Ink ${tag}', 'Inks', 200);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-${tag}-A', 'Creator ${tag} A', 'Client ${tag}A', 500, 'In Production'),
      ('ORD-${tag}-B', 'Consumer ${tag} B', 'Client ${tag}B', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, length_meters, status
    ) VALUES
      ('RM-${tag}-R1', 'RM-${tag}-R1', 'RAW_MATERIAL', 'ITEM-${tag}', 'METPET 12 900 ${tag}', 'Raw Material (RM)', 'METPET', 12, 900, 100, 100, 100, 1000, 'In Stock (RM)'),
      ('RM-${tag}-R2', 'RM-${tag}-R2', 'RAW_MATERIAL', 'ITEM-${tag}', 'METPET 12 900 ${tag}', 'Raw Material (RM)', 'METPET', 12, 900, 80, 80, 80, 800, 'In Stock (RM)');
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
    );
    ALTER TABLE public.inventory_rolls DISABLE TRIGGER inventory_rolls_reject_cross_order_reassign;
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-2026-255', 'ORD-2026-255', 'Job 255', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-BC-SIL/GRN/26-27/166-L2-R1-BAL","itemId":"ITEM-166","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    ALTER TABLE public.inventory_rolls ENABLE TRIGGER inventory_rolls_reject_cross_order_reassign;
    -- AS: Fire sync trigger via materials_list / process_logs sfgConsumptions / input_rolls_list re-save (not just machine_name)
    UPDATE public.production_records
    SET machine_name = 'Press 2',
        materials_list = '[{"itemId":"INK-232","itemName":"Black Ink","category":"Inks","netConsumedQtyKg":2}]'::jsonb,
        process_logs = '{"sfgConsumptions":[],"outputRolls":[]}'::jsonb
    WHERE id = 'PR-ORD-2026-232';
  `);
  const bal = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-BC-SIL/GRN/26-27/166-L2-R1-BAL'`);
  assert.equal(bal.rows[0].order_id, 'ORD-2026-255');
  assert.equal(bal.rows[0].status, 'Issued to Printing');
  assert.equal(Number(bal.rows[0].available_weight_kg), 0);
  // AT: creator ledger row remains intact after re-save
  const issue232 = await db.query(`SELECT consumed_kg, applied_stock_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-2026-232' AND entry_kind = 'issue'`);
  assert.equal(Number(issue232.rows[0].consumed_kg), 40);
  assert.equal(Number(issue232.rows[0].applied_stock_kg), 40);
  assert.equal(issue232.rows[0].balance_barcode, 'RM-BC-SIL/GRN/26-27/166-L2-R1-BAL');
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

  // BV(3): creator A re-saves -> -BAL stays with B
  await db.exec(`
    UPDATE public.production_records
    SET materials_list = '[{"itemId":"ITEM-XFER","itemName":"METPET 12 900","netConsumedQtyKg":100}]'::jsonb
    WHERE id = 'PR-ORD-X-A';
  `);
  const balAfterCreatorResave = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-XFER-A1-BAL'`);
  assert.equal(balAfterCreatorResave.rows[0].order_id, 'ORD-X-B');
  assert.equal(balAfterCreatorResave.rows[0].status, 'Issued to Printing');
  assert.equal(Number(balAfterCreatorResave.rows[0].available_weight_kg), 0);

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

test('20261209120000: partial-to-full edit while B owns -BAL in In Stock (RM) holds item stock at 9770, keeps B roll & receipt unchanged, and writes 1 audit row', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-A', 'METPET-12-900', 'METPET 12 900', 'Raw Material (RM)', 9810);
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
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-A'`)).rows[0].stock_qty_kg), 9770);
  const rollBBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-FULL-R1-BAL'`);
  // BV(2): precondition asserts on B's -BAL before A edits
  assert.equal(rollBBefore.rows[0].order_id, 'ORD-FULL-B');
  assert.equal(rollBBefore.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(rollBBefore.rows[0].available_weight_kg), 60);
  assert.equal(Number(rollBBefore.rows[0].net_weight_kg), 60);
  const receiptBefore = await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-FULL-A' AND entry_kind = 'balance_receipt'`);
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-FULL-R1","itemId":"ITEM-A","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-FULL-A';
  `);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-A'`)).rows[0].stock_qty_kg), 9770);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-FULL-R1-BAL'`)).rows, rollBBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-FULL-A' AND entry_kind = 'balance_receipt'`)).rows, receiptBefore.rows);
  const ledgerA = await db.query(`SELECT consumed_kg, balance_kg, applied_stock_kg, stock_held, held_kg, held_requested_kg, held_by_order FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-FULL-A' AND entry_kind = 'issue' AND barcode = 'RM-FULL-R1'`);
  // BK: booked kg (40) stays in consumed_kg while held_kg (60) and held_by_order ('ORD-FULL-B') are stored separately
  assert.equal(Number(ledgerA.rows[0].consumed_kg), 40);
  assert.equal(Number(ledgerA.rows[0].balance_kg), 60);
  assert.equal(Number(ledgerA.rows[0].applied_stock_kg), 40);
  assert.equal(ledgerA.rows[0].stock_held, true);
  assert.equal(Number(ledgerA.rows[0].held_kg), 60);
  assert.equal(Number(ledgerA.rows[0].held_requested_kg), 100);
  assert.equal(ledgerA.rows[0].held_by_order, 'ORD-FULL-B');
  const holdAudit = await db.query(`SELECT details FROM public.audit_logs WHERE target_id = 'PR-ORD-FULL-A' AND module = 'Inventory'`);
  assert.equal(holdAudit.rows.length, 1);
  assert.match(holdAudit.rows[0].details, /PR-ORD-FULL-A/);
  assert.match(holdAudit.rows[0].details, /RM-FULL-R1/);
  assert.match(holdAudit.rows[0].details, /RM-FULL-R1-BAL/);
  assert.match(holdAudit.rows[0].details, /ORD-FULL-B/);
  await db.close();
});

test('20261209120000: full-consumption edit after B already consumed -BAL saves kg, holds stock, keeps B roll & receipt unchanged, and logs audit', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'FCON');
  const bRollBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-FCON-R1-BAL'`);
  // AT: explicit precondition checks on B roll before A edits
  assert.equal(bRollBefore.rows[0].order_id, 'ORD-FCON-B');
  assert.equal(bRollBefore.rows[0].status, 'Issued to Printing');
  assert.equal(Number(bRollBefore.rows[0].available_weight_kg), 0);
  assert.equal(Number(bRollBefore.rows[0].net_weight_kg), 60);
  assert.equal(Number(bRollBefore.rows[0].length_meters), 600);
  const receiptBefore = await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-FCON-A' AND entry_kind = 'balance_receipt'`);
  const stockBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-FCON'`)).rows[0].stock_qty_kg);
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-FCON-R1","itemId":"ITEM-FCON","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-FCON-A';
  `);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-FCON-R1-BAL'`)).rows, bRollBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-FCON-A' AND entry_kind = 'balance_receipt'`)).rows, receiptBefore.rows);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-FCON'`)).rows[0].stock_qty_kg), stockBefore);
  const issueA = await db.query(`SELECT consumed_kg, balance_kg, applied_stock_kg, stock_held, held_kg, held_requested_kg, held_by_order FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-FCON-A' AND entry_kind = 'issue'`);
  // BK: booked kg (40) stays in consumed_kg and parent total across A (40) + B (60) is 100 kg, not 160 kg
  assert.equal(Number(issueA.rows[0].consumed_kg), 40);
  assert.equal(Number(issueA.rows[0].balance_kg), 60);
  assert.equal(Number(issueA.rows[0].applied_stock_kg), 40);
  assert.equal(issueA.rows[0].stock_held, true);
  assert.equal(Number(issueA.rows[0].held_kg), 60);
  assert.equal(Number(issueA.rows[0].held_requested_kg), 100);
  assert.equal(issueA.rows[0].held_by_order, 'ORD-FCON-B');
  const parentConsumedTotal = await db.query(`
    SELECT sum(consumed_kg)::numeric AS total
    FROM public.inventory_ledger_entries
    WHERE entry_kind = 'issue' AND barcode IN ('RM-FCON-R1', 'RM-FCON-R1-BAL')
  `);
  assert.equal(Number(parentConsumedTotal.rows[0].total), 100);
  const auditA = await db.query(`SELECT details FROM public.audit_logs WHERE target_id = 'PR-ORD-FCON-A' AND module = 'Inventory'`);
  assert.equal(auditA.rows.length, 1);
  assert.match(auditA.rows[0].details, /ORD-FCON-B/);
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

test('20261209120000 AE/AH: Admin Correct Entry skips 11b raise, keeps B roll/length/receipt(60kg)/balance_barcode, and writes both correction & audit rows', async () => {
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
  // AH: original balance_receipt row is untouched (still 60 kg), and issue row keeps balance_kg=60 and balance_barcode='RM-ADM-R1-BAL'
  const receipts = await db.query(`SELECT qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-ADM-A' AND entry_kind = 'balance_receipt'`);
  assert.equal(receipts.rows.length, 1);
  assert.equal(Number(receipts.rows[0].qty_kg), 60);
  assert.equal(Number(receipts.rows[0].balance_kg), 60);
  const issueRow = await db.query(`SELECT consumed_kg, balance_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-ADM-A' AND entry_kind = 'issue' AND barcode = 'RM-ADM-R1'`);
  assert.equal(Number(issueRow.rows[0].consumed_kg), 50);
  assert.equal(Number(issueRow.rows[0].balance_kg), 60);
  assert.equal(issueRow.rows[0].balance_barcode, 'RM-ADM-R1-BAL');
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-ADM'`)).rows[0].stock_qty_kg), stockBefore - 10);

  // AE: BOTH audit_logs AND production_record_corrections have 1 row each naming record, parent roll, -BAL, order B, old/new kg, and exact skipped text
  const auditRows = await db.query(`SELECT details FROM public.audit_logs WHERE target_id = 'PR-ORD-ADM-A' AND module = 'Production Records'`);
  assert.equal(auditRows.rows.length, 1);
  assert.match(auditRows.rows[0].details, /PR-ORD-ADM-A/);
  assert.match(auditRows.rows[0].details, /RM-ADM-R1/);
  assert.match(auditRows.rows[0].details, /RM-ADM-R1-BAL/);
  assert.match(auditRows.rows[0].details, /40 -> 50/);
  assert.match(auditRows.rows[0].details, /BAL roll already used by ORD-ADM-B; balance receipt skipped/);

  const corrRows = await db.query(`SELECT production_record_id, changes, downstream_changes FROM public.production_record_corrections WHERE production_record_id = 'PR-ORD-ADM-A'`);
  assert.equal(corrRows.rows.length, 1);
  const corrText = JSON.stringify(corrRows.rows[0]);
  assert.match(corrText, /PR-ORD-ADM-A/);
  assert.match(corrText, /RM-ADM-R1/);
  assert.match(corrText, /RM-ADM-R1-BAL/);
  assert.match(corrText, /40/);
  assert.match(corrText, /50/);
  assert.match(corrText, /BAL roll already used by ORD-ADM-B; balance receipt skipped/);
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

test('20261209120000 O & AY: order-less record A editing partial consumption saves once B returned P-BAL (leaving B roll + length untouched), and raises while B still holds live issue', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-O', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-O-B', 'Reuser B', 'Client O', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, length_meters, status
    ) VALUES
      ('RM-O-P', 'RM-O-P', 'RAW_MATERIAL', 'ITEM-O', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 1000, 'In Stock (RM)'),
      ('RM-O2-P', 'RM-O2-P', 'RAW_MATERIAL', 'ITEM-O', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 1000, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-LESS-A', NULL, 'Orderless A', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-O-P","itemId":"ITEM-O","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":400,"balanceLengthMeters":600}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    ), (
      'PR-ORD-LESS-A2', NULL, 'Orderless A Live', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-O2-P","itemId":"ITEM-O","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-O-B', 'ORD-O-B', 'Reuser B', 'Filled by Plant Manager',
      '[
        {"barcodeId":"RM-O-P-BAL","itemId":"ITEM-O","consumedWeightKg":60,"initialWeightKg":60},
        {"barcodeId":"RM-O2-P-BAL","itemId":"ITEM-O","consumedWeightKg":60,"initialWeightKg":60}
      ]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    -- B returns P-BAL (keeps RM-O2-P-BAL as live issue)
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-O2-P-BAL","itemId":"ITEM-O","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb
    WHERE id = 'PR-ORD-O-B';
  `);

  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-O-P-BAL'`);
  assert.equal(bBefore.rows[0].order_id, 'ORD-O-B');
  assert.equal(bBefore.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(bBefore.rows[0].available_weight_kg), 60);
  assert.equal(Number(bBefore.rows[0].length_meters), 600);

  // AY: once B returned P-BAL, order-less A saves and leaves B roll (owner, status, kg, length) unchanged
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-O-P","itemId":"ITEM-O","consumedWeightKg":45,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":450,"balanceLengthMeters":550}]'::jsonb
    WHERE id = 'PR-ORD-LESS-A';
  `);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-O-P-BAL'`)).rows, bBefore.rows);

  // AY: when B STILL holds RM-O2-P-BAL as a live issue, order-less A edit still raises 42501
  const b2Before = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-O2-P-BAL'`);
  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-O2-P","itemId":"ITEM-O","consumedWeightKg":45,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-LESS-A2'
    `),
    (err) => err?.code === '42501' && /used by order ORD-O-B/.test(String(err?.message))
  );
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-O2-P-BAL'`)).rows, b2Before.rows);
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

test('20261209120000 R & BC/AP: first post of parent whose -BAL belongs to another order skips 11b raise, skips fake balance_receipt, keeps balance_barcode on -BAL, and deducts parent kg', async () => {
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
  // BC (AP): A's issue keeps balance_barcode='RM-R-R1-BAL', no balance_receipt is created, and ITEM-R stock drops only 40 kg (500 -> 460)
  const receipts = await db.query(`SELECT count(*)::int AS n FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-R-A' AND entry_kind = 'balance_receipt'`);
  assert.equal(receipts.rows[0].n, 0);
  const issueA = await db.query(`SELECT consumed_kg, applied_stock_kg, balance_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-R-A' AND entry_kind = 'issue'`);
  assert.equal(issueA.rows.length, 1);
  assert.equal(Number(issueA.rows[0].consumed_kg), 40);
  assert.equal(Number(issueA.rows[0].applied_stock_kg), 40);
  assert.equal(Number(issueA.rows[0].balance_kg), 60);
  assert.equal(issueA.rows[0].balance_barcode, 'RM-R-R1-BAL');
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-R'`)).rows[0].stock_qty_kg), 460);
  await db.close();
});

test('20261209120000 S1 & S1b: A re-saving outputRolls vs process_logs->sfgConsumptions after B used -BAL preserves B roll, A ledger & stock', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'S1');
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-S1-R1-BAL'`);
  const issueBefore = await db.query(`SELECT id, consumed_kg, applied_stock_kg, balance_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-S1-A' ORDER BY id`);
  const stockBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-S1'`)).rows[0].stock_qty_kg);
  // S1: machine_name/notes + outputRolls only
  await db.exec(`UPDATE public.production_records SET notes = 'Updated note', machine_name = 'Press 3' WHERE id = 'PR-ORD-S1-A';`);
  // S1b: update process_logs->'sfgConsumptions' so production_record_roll_ledger ACTUALLY invokes sync_job_roll_issues -> realize_roll_issue
  await db.exec(`
    UPDATE public.production_records
    SET process_logs = '{"sfgConsumptions":[{"id":"noop-s1b"}],"outputRolls":[]}'::jsonb
    WHERE id = 'PR-ORD-S1-A';
  `);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-S1-R1-BAL'`)).rows, bBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, consumed_kg, applied_stock_kg, balance_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-S1-A' ORDER BY id`)).rows, issueBefore.rows);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-S1'`)).rows[0].stock_qty_kg), stockBefore);
  await db.close();
});

test('20261209120000 S2: A editing a materials_list ink line after B used -BAL does not raise and keeps B roll, A ledger & stock unchanged', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'S2');
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S2-R1-BAL'`);
  const issueBefore = await db.query(`SELECT id, consumed_kg, applied_stock_kg, balance_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-S2-A' ORDER BY id`);
  const stockBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-S2'`)).rows[0].stock_qty_kg);
  await db.exec(`
    UPDATE public.production_records
    SET materials_list = '[{"itemId":"INK-S2","itemName":"Blue Ink","category":"Inks","netConsumedQtyKg":5}]'::jsonb
    WHERE id = 'PR-ORD-S2-A';
  `);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S2-R1-BAL'`)).rows, bBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, consumed_kg, applied_stock_kg, balance_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-S2-A' ORDER BY id`)).rows, issueBefore.rows);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-S2'`)).rows[0].stock_qty_kg), stockBefore);
  await db.close();
});

test('20261209120000 S3: A keeping same kg while changing metersRun after B used -BAL does not raise and keeps B roll, A ledger & stock unchanged', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'S3');
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S3-R1-BAL'`);
  const issueBefore = await db.query(`SELECT id, consumed_kg, applied_stock_kg, balance_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-S3-A' ORDER BY id`);
  const stockBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-S3'`)).rows[0].stock_qty_kg);
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-S3-R1","itemId":"ITEM-S3","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":420,"balanceLengthMeters":580}]'::jsonb
    WHERE id = 'PR-ORD-S3-A';
  `);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S3-R1-BAL'`)).rows, bBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, consumed_kg, applied_stock_kg, balance_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-S3-A' ORDER BY id`)).rows, issueBefore.rows);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-S3'`)).rows[0].stock_qty_kg), stockBefore);
  await db.close();
});

test('20261209120000 S4: A adding a second input roll after B used -BAL does not raise and keeps B roll & RM-R1 ledger unchanged', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'S4');
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S4-R1-BAL'`);
  const r1Before = await db.query(`SELECT id, consumed_kg, applied_stock_kg, balance_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-S4-A' AND barcode = 'RM-S4-R1' ORDER BY id`);
  const stockBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-S4'`)).rows[0].stock_qty_kg);
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[
      {"barcodeId":"RM-S4-R1","itemId":"ITEM-S4","consumedWeightKg":40,"initialWeightKg":100},
      {"barcodeId":"RM-S4-R2","itemId":"ITEM-S4","consumedWeightKg":30,"initialWeightKg":80}
    ]'::jsonb
    WHERE id = 'PR-ORD-S4-A';
  `);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S4-R1-BAL'`)).rows, bBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, consumed_kg, applied_stock_kg, balance_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-S4-A' AND barcode = 'RM-S4-R1' ORDER BY id`)).rows, r1Before.rows);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-S4'`)).rows[0].stock_qty_kg), stockBefore - 30);
  await db.close();
});

test('20261209120000 S5: A changing job_name on the production record after B used -BAL does not raise and keeps B roll, A ledger & stock unchanged', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'S5');
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S5-R1-BAL'`);
  const issueBefore = await db.query(`SELECT id, consumed_kg, applied_stock_kg, balance_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-S5-A' ORDER BY id`);
  const stockBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-S5'`)).rows[0].stock_qty_kg);
  await db.exec(`UPDATE public.production_records SET job_name = 'Renamed Creator S5' WHERE id = 'PR-ORD-S5-A';`);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-S5-R1-BAL'`)).rows, bBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, consumed_kg, applied_stock_kg, balance_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-S5-A' ORDER BY id`)).rows, issueBefore.rows);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-S5'`)).rows[0].stock_qty_kg), stockBefore);
  await db.close();
});

test('20261209120000 Q addendum, BA & BM: B takes and returns -BAL -> A edits 40->45 leaving B roll & length_meters (600) unchanged while receipt is 55 (5 kg gap)', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-QA', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-QA-A', 'Creator QA', 'Client QA', 500, 'In Production'),
      ('ORD-QA-B', 'Returner QB', 'Client QB', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, length_meters, status
    ) VALUES
      ('RM-QA-R1', 'RM-QA-R1', 'RAW_MATERIAL', 'ITEM-QA', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 1000, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-QA-A', 'ORD-QA-A', 'Creator QA', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-QA-R1","itemId":"ITEM-QA","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":400,"balanceLengthMeters":600}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-QA-B', 'ORD-QA-B', 'Returner QB', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-QA-R1-BAL","itemId":"ITEM-QA","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-QA-B';
  `);
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-QA-R1-BAL'`);
  assert.equal(bBefore.rows[0].order_id, 'ORD-QA-B');
  assert.equal(bBefore.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(bBefore.rows[0].available_weight_kg), 60);
  assert.equal(Number(bBefore.rows[0].length_meters), 600);

  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-QA-R1","itemId":"ITEM-QA","consumedWeightKg":45,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":450,"balanceLengthMeters":550}]'::jsonb
    WHERE id = 'PR-ORD-QA-A';
  `);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-QA-R1-BAL'`)).rows, bBefore.rows);
  // BM: A's balance receipt becomes 55 kg and stock drops 5 kg while B's roll remains 60 kg (5 kg gap)
  const qaReceipt = await db.query(`SELECT qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-QA-A' AND entry_kind = 'balance_receipt'`);
  assert.equal(Number(qaReceipt.rows[0].qty_kg), 55);
  assert.equal(Number(qaReceipt.rows[0].balance_kg), 55);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-QA'`)).rows[0].stock_qty_kg), 455);
  await db.close();
});

test('20261209120000 AB: same-order later stage vs different order raise distinct exact 11b messages', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-AB', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-AB-A', 'Same Order Later', 'Client AB', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-AB-R1', 'RM-AB-R1', 'RAW_MATERIAL', 'ITEM-AB', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-AB-1', 'ORD-AB-A', 'Same Order Later', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-AB-R1","itemId":"ITEM-AB","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    ), (
      'PR-ORD-AB-2', 'ORD-AB-A', 'Same Order Later', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-AB-R1-BAL","stage":"Lamination (Pass 1)","itemId":"ITEM-AB","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);

  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-AB-R1","itemId":"ITEM-AB","consumedWeightKg":50,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-AB-1'
    `),
    (err) => err?.message === 'Balance roll RM-AB-R1-BAL was already used by a later stage of this order; use Admin Correct Entry to change this consumption.'
  );

  // Other-order wording tested on ORD-AB2
  await seedReusedConsumedPair(db, 'AB2');
  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-AB2-R1","itemId":"ITEM-AB2","consumedWeightKg":50,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-AB2-A'
    `),
    (err) => err?.message === 'Balance roll RM-AB2-R1-BAL was already used by order ORD-AB2-B; use Admin Correct Entry to change this consumption.'
  );
  await db.close();
});

test('20261209120000 AF: print run (40 kg) vs production record (50 kg) mismatch keeps raising on print_run re-sync naming roll and both kg values', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-AF', 'PET-12-800-AF', 'PET 12 800 AF', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status, printing_status, printing_end_time, job_details) VALUES
      ('ORD-AF-A', 'Print Run A', 'Client AF', 500, 'In Production', 'Completed', '2026-12-10T10:00:00Z',
       '{"inputRollsList":[{"barcodeId":"RM-AF-R1","itemId":"ITEM-AF","consumedWeightKg":40,"initialWeightKg":100}]}'::jsonb),
      ('ORD-AF-B', 'Reuser B', 'Client AF', 500, 'In Production', 'Completed', '2026-12-10T11:00:00Z', '{}'::jsonb);
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-AF-R1', 'RM-AF-R1', 'RAW_MATERIAL', 'ITEM-AF', 'PET 12 800 AF', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    SELECT private.sync_job_roll_issues('ORD-AF-A', NULL, 'print_run');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-AF-B', 'ORD-AF-B', 'Reuser B', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-AF-R1-BAL","itemId":"ITEM-AF","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    UPDATE public.inventory_ledger_entries
    SET record_consumed = 50, consumed_kg = 50
    WHERE order_id = 'ORD-AF-A' AND entry_kind = 'issue' AND barcode = 'RM-AF-R1';
  `);

  await assert.rejects(
    () => db.query(`SELECT private.sync_job_roll_issues('ORD-AF-A', NULL, 'print_run')`),
    (err) => err?.code === '42501'
      && err?.message === 'Print run (40.00 kg) and production record (50.00 kg) disagree on roll RM-AF-R1; align both before saving or use Admin Correct Entry.'
  );
  await db.close();
});

test('20261209120000 AG S2 & S2b: non-admin partial->full when B used all or part (-BAL-BAL on rack) holds stock at 9770, preserves all rolls & receipt, and logs audit', async () => {
  const db = await createDbWith20261209();
  // S2: B used all 60 kg
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-AG2', 'PET-12-800-AG2', 'PET 12 800 AG2', 'Raw Material (RM)', 9870);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-AG2-A', 'Creator AG2 A', 'Client AG', 500, 'In Production'),
      ('ORD-AG2-B', 'User AG2 B', 'Client AG', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-AG2-R1', 'RM-AG2-R1', 'RAW_MATERIAL', 'ITEM-AG2', 'PET 12 800 AG2', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES
      ('PR-ORD-AG2-A', 'ORD-AG2-A', 'Creator AG2 A', 'Filled by Plant Manager', '[{"barcodeId":"RM-AG2-R1","itemId":"ITEM-AG2","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-ORD-AG2-B', 'ORD-AG2-B', 'User AG2 B', 'Filled by Plant Manager', '[{"barcodeId":"RM-AG2-R1-BAL","itemId":"ITEM-AG2","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb, '{"outputRolls":[]}'::jsonb);
  `);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-AG2'`)).rows[0].stock_qty_kg), 9770);
  const b2Before = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AG2-R1-BAL'`);
  const p2Before = await db.query(`SELECT status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AG2-R1'`);
  const r2Before = await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-AG2-A' AND entry_kind = 'balance_receipt'`);

  await db.exec(`UPDATE public.production_records SET input_rolls_list = '[{"barcodeId":"RM-AG2-R1","itemId":"ITEM-AG2","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb WHERE id = 'PR-ORD-AG2-A';`);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-AG2'`)).rows[0].stock_qty_kg), 9770);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AG2-R1-BAL'`)).rows, b2Before.rows);
  assert.deepEqual((await db.query(`SELECT status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AG2-R1'`)).rows, p2Before.rows);
  assert.deepEqual((await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-AG2-A' AND entry_kind = 'balance_receipt'`)).rows, r2Before.rows);
  const a2Audit = await db.query(`SELECT details FROM public.audit_logs WHERE target_id = 'PR-ORD-AG2-A' AND module = 'Inventory'`);
  assert.equal(a2Audit.rows.length, 1);
  assert.match(a2Audit.rows[0].details, /ORD-AG2-B/);
  assert.match(a2Audit.rows[0].details, /40(?:\.00)? -> 100(?:\.00)?/);

  // S2b: B used part (30 of 60 -> 30 kg -BAL-BAL left on rack)
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-AG2B', 'PET-12-800-AG2B', 'PET 12 800 AG2B', 'Raw Material (RM)', 9870);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-AG2B-A', 'Creator AG2B A', 'Client AG', 500, 'In Production'),
      ('ORD-AG2B-B', 'User AG2B B', 'Client AG', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-AG2B-R1', 'RM-AG2B-R1', 'RAW_MATERIAL', 'ITEM-AG2B', 'PET 12 800 AG2B', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES
      ('PR-ORD-AG2B-A', 'ORD-AG2B-A', 'Creator AG2B A', 'Filled by Plant Manager', '[{"barcodeId":"RM-AG2B-R1","itemId":"ITEM-AG2B","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-ORD-AG2B-B', 'ORD-AG2B-B', 'User AG2B B', 'Filled by Plant Manager', '[{"barcodeId":"RM-AG2B-R1-BAL","itemId":"ITEM-AG2B","consumedWeightKg":30,"initialWeightKg":60}]'::jsonb, '{"outputRolls":[]}'::jsonb);
  `);
  const stock2bBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-AG2B'`)).rows[0].stock_qty_kg);
  const balBalBefore = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AG2B-R1-BAL-BAL'`);
  assert.equal(Number(balBalBefore.rows[0].available_weight_kg), 30);

  await db.exec(`UPDATE public.production_records SET input_rolls_list = '[{"barcodeId":"RM-AG2B-R1","itemId":"ITEM-AG2B","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb WHERE id = 'PR-ORD-AG2B-A';`);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-AG2B'`)).rows[0].stock_qty_kg), stock2bBefore);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AG2B-R1-BAL-BAL'`)).rows, balBalBefore.rows);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-AG2B-A' AND module = 'Inventory'`)).rows[0].n, 1);
  await db.close();
});

test('20261209120000 AG S3 & S3b: removing parent roll or setting kg to 0 when B used -BAL holds stock, preserves parent, B roll & receipt, and logs audit', async () => {
  const db = await createDbWith20261209();
  // S3: remove parent roll completely
  await seedReusedConsumedPair(db, 'AGR');
  const stockRBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-AGR'`)).rows[0].stock_qty_kg);
  const pRBefore = await db.query(`SELECT status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AGR-R1'`);
  const bRBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AGR-R1-BAL'`);
  const recRBefore = await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-AGR-A' AND entry_kind = 'balance_receipt'`);

  await db.exec(`UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-AGR-A';`);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-AGR'`)).rows[0].stock_qty_kg), stockRBefore);
  assert.deepEqual((await db.query(`SELECT status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AGR-R1'`)).rows, pRBefore.rows);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AGR-R1-BAL'`)).rows, bRBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-AGR-A' AND entry_kind = 'balance_receipt'`)).rows, recRBefore.rows);
  const auditR = await db.query(`SELECT details FROM public.audit_logs WHERE target_id = 'PR-ORD-AGR-A' AND module = 'Inventory'`);
  assert.equal(auditR.rows.length, 1);
  assert.match(auditR.rows[0].details, /ORD-AGR-B/);

  // S3b: set kg to 0
  await seedReusedConsumedPair(db, 'AGZ');
  const stockZBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-AGZ'`)).rows[0].stock_qty_kg);
  const pZBefore = await db.query(`SELECT status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AGZ-R1'`);
  const bZBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AGZ-R1-BAL'`);
  const recZBefore = await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-AGZ-A' AND entry_kind = 'balance_receipt'`);

  await db.exec(`UPDATE public.production_records SET input_rolls_list = '[{"barcodeId":"RM-AGZ-R1","itemId":"ITEM-AGZ","consumedWeightKg":0,"initialWeightKg":100}]'::jsonb WHERE id = 'PR-ORD-AGZ-A';`);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-AGZ'`)).rows[0].stock_qty_kg), stockZBefore);
  assert.deepEqual((await db.query(`SELECT status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AGZ-R1'`)).rows, pZBefore.rows);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AGZ-R1-BAL'`)).rows, bZBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-AGZ-A' AND entry_kind = 'balance_receipt'`)).rows, recZBefore.rows);
  const auditZ = await db.query(`SELECT details FROM public.audit_logs WHERE target_id = 'PR-ORD-AGZ-A' AND module = 'Inventory'`);
  assert.equal(auditZ.rows.length, 1);
  assert.match(auditZ.rows[0].details, /ORD-AGZ-B/);
  await db.close();
});

test('20261209120000 AI: admin correction where own later stage or blank-order B holds -BAL never marks -BAL Consumed', async () => {
  const db = await createDbWith20261209();
  // Same-order later stage holds -BAL (even on partial -> full 40 -> 100 correction!)
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-AIS', 'PET-12-800-AIS', 'PET 12 800 AIS', 'Raw Material (RM)', 500),
      ('ITEM-AIB', 'PET-12-800-AIB', 'PET 12 800 AIB', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-AIS', 'Same Later AI', 'Client AI', 500, 'In Production'),
      ('ORD-AIB-B', 'Blank Creator Consumer B', 'Client AI', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, length_meters, status
    ) VALUES
      ('RM-AIS-R1', 'RM-AIS-R1', 'RAW_MATERIAL', 'ITEM-AIS', 'PET 12 800 AIS', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 1000, 'In Stock (RM)'),
      ('RM-AIB-R1', 'RM-AIB-R1', 'RAW_MATERIAL', 'ITEM-AIB', 'PET 12 800 AIB', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 1000, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-AIS-1', 'ORD-AIS', 'Same Later AI', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-AIS-R1","itemId":"ITEM-AIS","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":400,"balanceLengthMeters":600}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    ), (
      'PR-ORD-AIS-2', 'ORD-AIS', 'Same Later AI', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-AIS-R1-BAL","stage":"Lamination (Pass 1)","itemId":"ITEM-AIS","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    ), (
      'PR-AIB-BLANK', NULL, 'Blank Creator', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-AIB-R1","itemId":"ITEM-AIB","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    ), (
      'PR-ORD-AIB-B', 'ORD-AIB-B', 'Blank Creator Consumer B', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-AIB-R1-BAL","itemId":"ITEM-AIB","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    UPDATE public.inventory_rolls SET length_meters = 600 WHERE barcode_id = 'RM-AIS-R1-BAL';
  `);
  const aisBefore = await db.query(`SELECT status, net_weight_kg, available_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-AIS-R1-BAL'`);
  const aibBefore = await db.query(`SELECT order_id, status, net_weight_kg, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AIB-R1-BAL'`);

  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  await db.query(`SELECT public.apply_production_record_correction('PR-ORD-AIS-1', '{"inputRollChanges":[{"barcodeId":"RM-AIS-R1","consumedWeightKg":50,"metersRun":500}]}'::jsonb, 'Partial correction while later stage holds BAL')`);
  await db.query(`SELECT public.apply_production_record_correction('PR-ORD-AIS-1', '{"inputRollChanges":[{"barcodeId":"RM-AIS-R1","consumedWeightKg":100,"metersRun":1000}]}'::jsonb, 'Full correction while later stage holds BAL')`);
  await db.query(`SELECT public.apply_production_record_correction('PR-AIB-BLANK', '{"inputRollChanges":[{"barcodeId":"RM-AIB-R1","consumedWeightKg":100}]}'::jsonb, 'Full correction on blank-order record')`);
  await db.query('COMMIT');

  assert.deepEqual((await db.query(`SELECT status, net_weight_kg, available_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-AIS-R1-BAL'`)).rows, aisBefore.rows);
  assert.deepEqual((await db.query(`SELECT order_id, status, net_weight_kg, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-AIB-R1-BAL'`)).rows, aibBefore.rows);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.production_record_corrections WHERE production_record_id = 'PR-ORD-AIS-1'`)).rows[0].n, 2);
  await db.close();
});

test('20261209120000 AJ & AK: manual GUC by Admin raises, pr4 nested failure clears GUC, and admin correction after B returned roll succeeds', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'AJK');

  // AJ: Admin setting samyakflexi.admin_correction = 'on' by hand + direct UPDATE (no pr4_active_corrections row) still raises 42501
  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SELECT set_config('samyakflexi.admin_correction', 'on', true)`);
  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-AJK-R1","itemId":"ITEM-AJK","consumedWeightKg":50,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-AJK-A'
    `),
    (err) => err?.code === '42501' && /use Admin Correct Entry/.test(String(err?.message))
  );
  await db.query('ROLLBACK');

  // AK: pr4 failure caught inside nested block leaves GUC cleared (not 'on')
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-AKN', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-AKN', 'Nested Fail', 'Client AK', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES
      ('RM-AKN-R1', 'RM-AKN-R1', 'RAW_MATERIAL', 'ITEM-AKN', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-AKN', 'ORD-AKN', 'Nested Fail', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-AKN-R1","itemId":"ITEM-AKN","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    CREATE OR REPLACE FUNCTION pg_temp.force_pr_fail() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'Simulated failure inside UPDATE production_records';
    END $$;
    CREATE TRIGGER zzz_force_fail BEFORE UPDATE ON public.production_records FOR EACH ROW WHEN (NEW.id = 'PR-ORD-AKN') EXECUTE FUNCTION pg_temp.force_pr_fail();
  `);
  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  await db.query(`
    DO $$
    BEGIN
      PERFORM public.apply_production_record_correction('PR-ORD-AKN', '{"notes":"Trigger failure"}'::jsonb, 'Test nested catch');
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END $$;
  `);
  assert.notEqual((await db.query(`SELECT current_setting('samyakflexi.admin_correction', true) AS g`)).rows[0].g, 'on');
  await db.query('ROLLBACK');
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM private.pr4_active_corrections`)).rows[0].n, 0);

  // AK & BA: Admin correction after B returned the roll keeps B's roll (including length_meters = 600) untouched
  await db.exec(`UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-AJK-B';`);
  const returnedBefore = await db.query(`SELECT order_id, status, available_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-AJK-R1-BAL'`);
  assert.equal(Number(returnedBefore.rows[0].length_meters), 600);
  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  const retRes = await db.query(`SELECT public.apply_production_record_correction('PR-ORD-AJK-A', '{"inputRollChanges":[{"barcodeId":"RM-AJK-R1","consumedWeightKg":45,"metersRun":450}]}'::jsonb, 'Admin edit after B returned roll') AS res`);
  await db.query('COMMIT');
  assert.equal(retRes.rows[0].res.ok, true);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-AJK-R1-BAL'`)).rows, returnedBefore.rows);
  await db.close();
});

test('20261209120000 AZ & BL: G3 saves once B returned -BAL, G5 raises while B still holds -BAL, and hold re-save stays idempotent', async () => {
  const db = await createDbWith20261209();

  // G3: A 40/100, B takes -BAL, A sets 100 (hold), unrelated re-save writes no second audit row, B returns -BAL, A sets 40 again
  await seedReusedConsumedPair(db, 'G3');
  const g3StockBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-G3'`)).rows[0].stock_qty_kg); // 400
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-G3-R1","itemId":"ITEM-G3","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-G3-A';
  `);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-G3-A' AND module = 'Inventory'`)).rows[0].n, 1);

  // BK: booked kg remains 40 while held_kg = 60, held_requested_kg = 100, held_by_order = 'ORD-G3-B'
  const g3HoldRow = await db.query(`SELECT consumed_kg, applied_stock_kg, stock_held, held_kg, held_requested_kg, held_by_order FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-G3-A' AND entry_kind = 'issue'`);
  assert.equal(Number(g3HoldRow.rows[0].consumed_kg), 40);
  assert.equal(Number(g3HoldRow.rows[0].applied_stock_kg), 40);
  assert.equal(g3HoldRow.rows[0].stock_held, true);
  assert.equal(Number(g3HoldRow.rows[0].held_kg), 60);
  assert.equal(Number(g3HoldRow.rows[0].held_requested_kg), 100);
  assert.equal(g3HoldRow.rows[0].held_by_order, 'ORD-G3-B');

  // Unrelated re-save after 100-hold writes no second audit row and keeps receipt + stock intact
  await db.exec(`
    UPDATE public.production_records
    SET process_logs = '{"sfgConsumptions":[{"id":"resave-g3"}],"outputRolls":[]}'::jsonb
    WHERE id = 'PR-ORD-G3-A';
  `);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-G3-A' AND module = 'Inventory'`)).rows[0].n, 1);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-G3'`)).rows[0].stock_qty_kg), g3StockBefore);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-G3-A' AND entry_kind = 'balance_receipt'`)).rows[0].n, 1);

  // BL: While in 100-hold and B still holds -BAL, changing A back to 40 or to 0 MUST raise 42501
  for (const nextKg of [40, 0]) {
    await assert.rejects(
      () => db.query(
        `UPDATE public.production_records SET input_rolls_list = $1::jsonb WHERE id = 'PR-ORD-G3-A'`,
        [JSON.stringify([{ barcodeId: 'RM-G3-R1', itemId: 'ITEM-G3', consumedWeightKg: nextKg, initialWeightKg: 100 }])]
      ),
      (err) => err?.code === '42501'
        && err?.message === 'Balance roll RM-G3-R1-BAL was already used by order ORD-G3-B; use Admin Correct Entry to change this consumption.'
    );
  }
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-G3'`)).rows[0].stock_qty_kg), g3StockBefore);

  // G3: B returns -BAL first -> A sets back to 40 -> saves, stock becomes 460 (exact plain 40-kg post), applied_stock_kg = 40, B roll untouched
  await db.exec(`UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-G3-B';`);
  const bG3Before = await db.query(`SELECT order_id, status, available_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-G3-R1-BAL'`);
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-G3-R1","itemId":"ITEM-G3","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":400,"balanceLengthMeters":600}]'::jsonb
    WHERE id = 'PR-ORD-G3-A';
  `);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-G3'`)).rows[0].stock_qty_kg), 460);
  const g3Issue = await db.query(`SELECT consumed_kg, applied_stock_kg, stock_held, held_kg, held_by_order FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-G3-A' AND entry_kind = 'issue'`);
  assert.equal(Number(g3Issue.rows[0].consumed_kg), 40);
  assert.equal(Number(g3Issue.rows[0].applied_stock_kg), 40);
  assert.equal(g3Issue.rows[0].stock_held, false);
  assert.equal(g3Issue.rows[0].held_kg, null);
  assert.equal(g3Issue.rows[0].held_by_order, null);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-G3-R1-BAL'`)).rows, bG3Before.rows);

  // G5 (BL): A 40/100, B takes -BAL, A sets 0 (hold), unrelated re-save writes no second audit row, A sets 40 again while B still holds -BAL -> MUST RAISE 42501 with stock unchanged
  await seedReusedConsumedPair(db, 'G5');
  const g5StockBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-G5'`)).rows[0].stock_qty_kg); // 400
  const bG5Before = await db.query(`SELECT order_id, status, available_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-G5-R1-BAL'`);
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-G5-R1","itemId":"ITEM-G5","consumedWeightKg":0,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-G5-A';
  `);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-G5-A' AND module = 'Inventory'`)).rows[0].n, 1);
  const g5HeldRow = await db.query(`SELECT consumed_kg, applied_stock_kg, stock_held, held_kg, held_requested_kg, held_by_order FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-G5-A' AND entry_kind = 'issue'`);
  assert.equal(Number(g5HeldRow.rows[0].consumed_kg), 40);
  assert.equal(Number(g5HeldRow.rows[0].applied_stock_kg), 40);
  assert.equal(g5HeldRow.rows[0].stock_held, true);
  assert.equal(Number(g5HeldRow.rows[0].held_kg), 40);
  assert.equal(Number(g5HeldRow.rows[0].held_requested_kg), 0);
  assert.equal(g5HeldRow.rows[0].held_by_order, 'ORD-G5-B');

  // Unrelated re-save after 0-hold writes no second audit row and keeps stock/parent/receipt
  await db.exec(`
    UPDATE public.production_records
    SET process_logs = '{"sfgConsumptions":[{"id":"resave-g5"}],"outputRolls":[]}'::jsonb
    WHERE id = 'PR-ORD-G5-A';
  `);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-G5-A' AND module = 'Inventory'`)).rows[0].n, 1);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-G5'`)).rows[0].stock_qty_kg), g5StockBefore);

  // BL: A sets 40 again (or 50) while B STILL holds -BAL -> MUST RAISE exact 42501 message, stock & B roll unchanged
  for (const nextKg of [40, 50]) {
    await assert.rejects(
      () => db.query(
        `UPDATE public.production_records SET input_rolls_list = $1::jsonb WHERE id = 'PR-ORD-G5-A'`,
        [JSON.stringify([{ barcodeId: 'RM-G5-R1', itemId: 'ITEM-G5', consumedWeightKg: nextKg, initialWeightKg: 100 }])]
      ),
      (err) => err?.code === '42501'
        && err?.message === 'Balance roll RM-G5-R1-BAL was already used by order ORD-G5-B; use Admin Correct Entry to change this consumption.'
    );
  }
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-G5'`)).rows[0].stock_qty_kg), g5StockBefore);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-G5-R1-BAL'`)).rows, bG5Before.rows);

  // BL: Only Admin Correct Entry can change A's held kg while B still holds -BAL
  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  const g5Admin = await db.query(`SELECT public.apply_production_record_correction('PR-ORD-G5-A', '{"inputRollChanges":[{"barcodeId":"RM-G5-R1","consumedWeightKg":40}]}'::jsonb, 'Admin restores held row while B holds BAL') AS res`);
  await db.query('COMMIT');
  assert.equal(g5Admin.rows[0].res.ok, true);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-G5'`)).rows[0].stock_qty_kg), g5StockBefore);
  const g5AfterAdmin = await db.query(`SELECT consumed_kg, applied_stock_kg, stock_held FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-G5-A' AND entry_kind = 'issue'`);
  assert.equal(Number(g5AfterAdmin.rows[0].consumed_kg), 40);
  assert.equal(Number(g5AfterAdmin.rows[0].applied_stock_kg), 40);
  assert.equal(g5AfterAdmin.rows[0].stock_held, false);
  await db.close();
});

test('20261209120000 BB: same-order later stage blocks non-admin partial->full/remove/0, and Admin Correct Entry skips double-booked stock & preserves receipt and -BAL', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-BB', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-BB6', 'Same Later Full', 'Client BB', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, length_meters, status
    ) VALUES
      ('RM-BB6-R1', 'RM-BB6-R1', 'RAW_MATERIAL', 'ITEM-BB', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 1000, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-BB6-1', 'ORD-BB6', 'Same Later Full', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-BB6-R1","itemId":"ITEM-BB","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":400,"balanceLengthMeters":600}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    ), (
      'PR-ORD-BB6-2', 'ORD-BB6', 'Same Later Full', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-BB6-R1-BAL","stage":"Lamination (Pass 1)","itemId":"ITEM-BB","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);
  const stockBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-BB'`)).rows[0].stock_qty_kg); // 400
  const balBefore = await db.query(`SELECT status, net_weight_kg, available_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-BB6-R1-BAL'`);
  const receiptBefore = await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-BB6-1' AND entry_kind = 'balance_receipt'`);

  // Non-admin partial->full, remove, and set-0 must all raise 42501 with later-stage wording
  for (const listJson of [
    '[{"barcodeId":"RM-BB6-R1","itemId":"ITEM-BB","consumedWeightKg":100,"initialWeightKg":100}]',
    '[{"barcodeId":"RM-BB6-R1","itemId":"ITEM-BB","consumedWeightKg":0,"initialWeightKg":100}]',
    '[]'
  ]) {
    await assert.rejects(
      () => db.query(`UPDATE public.production_records SET input_rolls_list = $1::jsonb WHERE id = 'PR-ORD-BB6-1'`, [listJson]),
      (err) => err?.code === '42501'
        && err?.message === 'Balance roll RM-BB6-R1-BAL was already used by a later stage of this order; use Admin Correct Entry to change this consumption.'
    );
  }
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-BB'`)).rows[0].stock_qty_kg), stockBefore);

  // Admin Correct Entry 40 -> 100 preserves receipt, preserves -BAL status/net/length, and does NOT double-book 60 kg from stock
  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  const res = await db.query(`SELECT public.apply_production_record_correction('PR-ORD-BB6-1', '{"inputRollChanges":[{"barcodeId":"RM-BB6-R1","consumedWeightKg":100,"metersRun":1000}]}'::jsonb, 'Admin full edit when later stage used BAL') AS res`);
  await db.query('COMMIT');
  assert.equal(res.rows[0].res.ok, true);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-BB'`)).rows[0].stock_qty_kg), stockBefore);
  assert.deepEqual((await db.query(`SELECT status, net_weight_kg, available_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-BB6-R1-BAL'`)).rows, balBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-BB6-1' AND entry_kind = 'balance_receipt'`)).rows, receiptBefore.rows);
  await db.close();
});

test('20261209120000 BE/AR & BG/AX: bare Issued status wording and took-and-returned AG partial->full variant', async () => {
  const db = await createDbWith20261209();
  // BE (AR): order-less A with bare 'Issued' -BAL without order raises status-only wording
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-AR', 'PET-12-800-AR', 'PET 12 800 AR', 'Raw Material (RM)', 500),
      ('ITEM-AX', 'PET-12-800-AX', 'PET 12 800 AX', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-AX-A', 'Creator AX A', 'Client AX', 500, 'In Production'),
      ('ORD-AX-B', 'Returner AX B', 'Client AX', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, length_meters, status
    ) VALUES
      ('W1', 'W1', 'RAW_MATERIAL', 'ITEM-AR', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 1000, 'In Stock (RM)'),
      ('RM-AX-R1', 'RM-AX-R1', 'RAW_MATERIAL', 'ITEM-AX', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 1000, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-W1', NULL, 'Orderless Status', 'Filled by Plant Manager',
      '[{"barcodeId":"W1","itemId":"ITEM-AR","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    ), (
      'PR-ORD-AX-A', 'ORD-AX-A', 'Creator AX A', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-AX-R1","itemId":"ITEM-AX","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":400,"balanceLengthMeters":600}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    ), (
      'PR-ORD-AX-B', 'ORD-AX-B', 'Returner AX B', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-AX-R1-BAL","itemId":"ITEM-AX","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    UPDATE public.inventory_rolls SET order_id = NULL, status = 'Issued' WHERE barcode_id = 'W1-BAL';
    UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-AX-B';
  `);

  await assert.rejects(
    () => db.query(`UPDATE public.production_records SET input_rolls_list = '[{"barcodeId":"W1","itemId":"ITEM-AR","consumedWeightKg":50,"initialWeightKg":100}]'::jsonb WHERE id = 'PR-W1'`),
    (err) => err?.code === '42501'
      && err?.message === 'Balance roll W1-BAL is marked Issued; use Admin Correct Entry to change this consumption.'
  );

  // BG (AX): B took & returned RM-AX-R1-BAL (still owned by B In Stock (RM) 60 kg, length 600), A goes partial->full -> stock held, receipt & B roll preserved, 1 audit row
  const axStockBefore = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-AX'`)).rows[0].stock_qty_kg); // 460
  const axBalBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-AX-R1-BAL'`);
  const axRecBefore = await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-AX-A' AND entry_kind = 'balance_receipt'`);
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-AX-R1","itemId":"ITEM-AX","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-AX-A';
  `);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-AX'`)).rows[0].stock_qty_kg), axStockBefore);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-AX-R1-BAL'`)).rows, axBalBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-AX-A' AND entry_kind = 'balance_receipt'`)).rows, axRecBefore.rows);
  const axAudit = await db.query(`SELECT details FROM public.audit_logs WHERE target_id = 'PR-ORD-AX-A' AND module = 'Inventory'`);
  assert.equal(axAudit.rows.length, 1);
  assert.match(axAudit.rows[0].details, /ORD-AX-B/);
  await db.close();
});

test('20261209120000 & 20261209130000 BY(3) & CC: SQL R01 evaluates booked kg on held records including remove-hold (input_rolls_list = [])', async () => {
  const checksSql = fs.readFileSync(serverChecksBookedPath, 'utf8');
  assert.match(checksSql, /20261203100000/);
  assert.match(checksSql, /20261209120000/);
  assert.match(checksSql, /to_regprocedure\('private\.evaluate_production_record_flags\(text\)'\)/);
  assert.match(checksSql, /attname = 'stock_held'/);
  assert.doesNotMatch(checksSql, /^\s*(BEGIN|COMMIT);/im);

  // CJ(1): Running 120000 and 130000 back to back without inserting 20261209120000 into schema_migrations succeeds
  const backToBackDb = await createDbWith20261209({ with120000: false, with130000: false });
  await backToBackDb.exec(`
    CREATE SCHEMA IF NOT EXISTS supabase_migrations;
    CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);
    INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES
      ('20261204100000', 'pr4_entry_locking_and_cascade_corrections'),
      ('20261209090000', 'stop_bal_roll_rehome'),
      ('20261209100000', 'allow_bal_cross_order_reuse');
  `);
  // Before 120000 creates stock_held, 130000 raises on missing stock_held column
  await assert.rejects(() => backToBackDb.exec(checksSql), (err) => /stock_held/.test(String(err?.message)));
  // Apply 120000 then immediately 130000 with NO 20261209120000 schema_migrations row -> succeeds
  await backToBackDb.exec(fs.readFileSync(ownerGuardEditPath, 'utf8'));
  await backToBackDb.exec(checksSql);
  await backToBackDb.close();

  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'SC1');
  // Partial->full hold (requested 100, booked 40) + 4 kg print waste -> R01 must see 10% (> 6% allowance -> fail), NOT 4%
  await db.exec(`
    INSERT INTO public.system_settings (setting_key, setting_value) VALUES
      ('wastage_allowances', '{"printing":{"default":6,"reverse":6,"surface":6}}')
    ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;
    UPDATE public.production_records
    SET qty_printing = 36,
        printing_plain_setting_wastage_kg = 2,
        printing_wastage_kg = 2,
        gross_production_kg = 36,
        total_wastage_kg = 4,
        input_rolls_list = '[{"barcodeId":"RM-SC1-R1","itemId":"ITEM-SC1","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-SC1-A';
  `);
  const flagsPartialHold = await db.query(`SELECT flags FROM public.production_record_flags WHERE record_id = 'PR-ORD-SC1-A'`);
  const r01Partial = flagsPartialHold.rows[0].flags.find((f) => f.code === 'R01');
  assert.equal(r01Partial.status, 'fail');
  assert.match(r01Partial.message, /10(\.00)?%/);

  // CC: Remove-hold (input_rolls_list = []) keeps booked 40 kg on ledger -> R01 still sees 10% (fail)
  await seedReusedConsumedPair(db, 'SCC');
  await db.exec(`
    UPDATE public.production_records
    SET qty_printing = 36,
        printing_plain_setting_wastage_kg = 2,
        printing_wastage_kg = 2,
        gross_production_kg = 36,
        total_wastage_kg = 4,
        input_rolls_list = '[]'::jsonb,
        materials_list = '[]'::jsonb
    WHERE id = 'PR-ORD-SCC-A';
  `);
  const flagsRemoveHold = await db.query(`SELECT flags FROM public.production_record_flags WHERE record_id = 'PR-ORD-SCC-A'`);
  const r01Remove = flagsRemoveHold.rows[0].flags.find((f) => f.code === 'R01');
  assert.equal(r01Remove.status, 'fail');
  assert.match(r01Remove.message, /10(\.00)?%/);
  await db.close();
});

test('20261209120000 CA & CH(2)-(4): after B returns -BAL, 100-hold/set-0/remove-hold re-saves via record trigger clear stale hold without re-holding on next save', async () => {
  const db = await createDbWith20261209();
  // Case 1 (100-hold): re-save #1 clears hold; CH(2) re-save #2 with unchanged 100 must NOT re-hold or write a 2nd audit row
  await seedReusedConsumedPair(db, 'CA1');
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-CA1-R1","itemId":"ITEM-CA1","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-CA1-A';
    UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-CA1-B';
  `);
  const stockBeforeCa1 = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CA1'`)).rows[0].stock_qty_kg);
  const auditsBeforeResave2 = (await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-CA1-A'`)).rows[0].n;
  await db.exec(`
    UPDATE public.production_records
    SET process_logs = '{"sfgConsumptions":[],"outputRolls":[{"rollNo":1,"barcodeId":"SFG-CA1","netWeightKg":38}]}'::jsonb,
        materials_list = '[{"itemId":"INK-CA1","itemName":"Blue Ink CA1","category":"Inks","netConsumedQtyKg":1}]'::jsonb
    WHERE id = 'PR-ORD-CA1-A';
  `);
  const ledgerCa1 = await db.query(`SELECT consumed_kg, applied_stock_kg, stock_held, held_kg, held_requested_kg, held_by_order, resolved_hold_requested_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CA1-A' AND entry_kind = 'issue' AND barcode = 'RM-CA1-R1'`);
  assert.equal(ledgerCa1.rows[0].stock_held, false);
  assert.equal(ledgerCa1.rows[0].held_kg, null);
  assert.equal(ledgerCa1.rows[0].held_requested_kg, null);
  assert.equal(ledgerCa1.rows[0].held_by_order, null);
  assert.equal(Number(ledgerCa1.rows[0].resolved_hold_requested_kg), 100);
  assert.equal(Number(ledgerCa1.rows[0].consumed_kg), 40);
  assert.equal(Number(ledgerCa1.rows[0].applied_stock_kg), 40);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CA1'`)).rows[0].stock_qty_kg), stockBeforeCa1);

  // CH(2): Second re-save of A with unchanged 100 while B's -BAL is still In Stock (RM) -> stays unheld, 0 new audits, booked 40 kg
  await db.exec(`
    UPDATE public.production_records
    SET materials_list = '[{"itemId":"INK-CA1","itemName":"Blue Ink CA1","category":"Inks","netConsumedQtyKg":2}]'::jsonb
    WHERE id = 'PR-ORD-CA1-A';
  `);
  const ledgerCa1After2 = await db.query(`SELECT consumed_kg, applied_stock_kg, stock_held, held_kg, held_by_order FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CA1-A' AND entry_kind = 'issue' AND barcode = 'RM-CA1-R1'`);
  assert.equal(ledgerCa1After2.rows[0].stock_held, false);
  assert.equal(ledgerCa1After2.rows[0].held_kg, null);
  assert.equal(ledgerCa1After2.rows[0].held_by_order, null);
  assert.equal(Number(ledgerCa1After2.rows[0].consumed_kg), 40);
  assert.equal(Number(ledgerCa1After2.rows[0].applied_stock_kg), 40);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CA1'`)).rows[0].stock_qty_kg), stockBeforeCa1);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-CA1-A'`)).rows[0].n, auditsBeforeResave2);

  // Case 2 (CH(3)): Set-0 hold re-save through record trigger BEFORE B returns stays held; AFTER B returns clears hold with booked 40 kg
  await seedReusedConsumedPair(db, 'CA2');
  await db.exec(`
    UPDATE public.production_records SET input_rolls_list = '[{"barcodeId":"RM-CA2-R1","itemId":"ITEM-CA2","consumedWeightKg":0,"initialWeightKg":100}]'::jsonb WHERE id = 'PR-ORD-CA2-A';
    -- While B still holds -BAL, trigger re-save keeps hold active with 0 duplicate audits
    UPDATE public.production_records SET materials_list = '[{"itemId":"INK-CA2","itemName":"Blue Ink CA2","category":"Inks","netConsumedQtyKg":1}]'::jsonb WHERE id = 'PR-ORD-CA2-A';
  `);
  const heldWhileBBusy = await db.query(`SELECT stock_held, consumed_kg, held_by_order FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CA2-A' AND entry_kind = 'issue'`);
  assert.equal(heldWhileBBusy.rows[0].stock_held, true);
  assert.equal(Number(heldWhileBBusy.rows[0].consumed_kg), 40);

  await db.exec(`UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-CA2-B';`);
  const stockBeforeCa2 = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CA2'`)).rows[0].stock_qty_kg);
  const auditsCa2Before = (await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-CA2-A'`)).rows[0].n;
  await db.exec(`
    UPDATE public.production_records
    SET materials_list = '[{"itemId":"INK-CA2","itemName":"Blue Ink CA2","category":"Inks","netConsumedQtyKg":2}]'::jsonb
    WHERE id = 'PR-ORD-CA2-A';
  `);
  const ledgerCa2 = await db.query(`SELECT consumed_kg, applied_stock_kg, stock_held, held_kg, held_by_order FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CA2-A' AND entry_kind = 'issue' AND barcode = 'RM-CA2-R1'`);
  assert.equal(ledgerCa2.rows[0].stock_held, false);
  assert.equal(ledgerCa2.rows[0].held_kg, null);
  assert.equal(ledgerCa2.rows[0].held_by_order, null);
  assert.equal(Number(ledgerCa2.rows[0].consumed_kg), 40);
  assert.equal(Number(ledgerCa2.rows[0].applied_stock_kg), 40);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CA2'`)).rows[0].stock_qty_kg), stockBeforeCa2);

  // Case 3 (CH(3)): Remove-hold re-save through record trigger (never calling realize_roll_issue directly) clears hold once B returns
  await seedReusedConsumedPair(db, 'CA3');
  await db.exec(`
    UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-CA3-A';
    UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id = 'PR-ORD-CA3-B';
  `);
  const stockBeforeCa3 = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CA3'`)).rows[0].stock_qty_kg);
  await db.exec(`
    UPDATE public.production_records
    SET materials_list = '[{"itemId":"INK-CA3","itemName":"Blue Ink CA3","category":"Inks","netConsumedQtyKg":1}]'::jsonb
    WHERE id = 'PR-ORD-CA3-A';
    UPDATE public.production_records
    SET materials_list = '[{"itemId":"INK-CA3","itemName":"Blue Ink CA3","category":"Inks","netConsumedQtyKg":2}]'::jsonb
    WHERE id = 'PR-ORD-CA3-A';
  `);
  const ledgerCa3 = await db.query(`SELECT consumed_kg, applied_stock_kg, stock_held, held_kg, held_by_order FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CA3-A' AND entry_kind = 'issue'`);
  assert.equal(ledgerCa3.rows[0].stock_held, false);
  assert.equal(ledgerCa3.rows[0].held_kg, null);
  assert.equal(Number(ledgerCa3.rows[0].consumed_kg), 40);
  assert.equal(Number(ledgerCa3.rows[0].applied_stock_kg), 40);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CA3'`)).rows[0].stock_qty_kg), stockBeforeCa3);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-CA2-A'`)).rows[0].n, auditsCa2Before);
  await db.close();
});

test('20261209130000 CJ(2)-(4): applied_stock_kg=0, NULL production_record_id single-record match/refresh, and unbarcoded set-0 materials_list adjustment', async () => {
  const db = await createDbWith20261209();
  const checksSql = fs.readFileSync(serverChecksBookedPath, 'utf8');
  await db.exec(`
    INSERT INTO public.system_settings (setting_key, setting_value) VALUES
      ('wastage_allowances', '{"printing":{"default":6,"reverse":6,"surface":6}}')
    ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;
  `);

  // CJ(4): set-0 hold with unbarcoded materials_list line (netConsumedQtyKg: 0) adjusts to booked 40 kg (4 / 40 = 10% -> fail)
  await seedReusedConsumedPair(db, 'CJ4');
  await db.exec(`
    UPDATE public.production_records
    SET qty_printing = 36,
        printing_plain_setting_wastage_kg = 2,
        printing_wastage_kg = 2,
        gross_production_kg = 36,
        total_wastage_kg = 4,
        input_rolls_list = '[{"barcodeId":"RM-CJ4-R1","itemId":"ITEM-CJ4","consumedWeightKg":0,"initialWeightKg":100}]'::jsonb,
        materials_list = '[{"stockItemId":"ITEM-CJ4","itemName":"METPET 12 900","netConsumedQtyKg":0}]'::jsonb
    WHERE id = 'PR-ORD-CJ4-A';
  `);
  const flagsCj4 = (await db.query(`SELECT flags FROM public.production_record_flags WHERE record_id = 'PR-ORD-CJ4-A'`)).rows[0].flags.find((f) => f.code === 'R01');
  assert.equal(flagsCj4.status, 'fail');
  assert.match(flagsCj4.message, /10(\.00)?%/);

  // CJ(2) & CJ(3): NULL production_record_id held issue matches ONLY the single posting record (not sibling record) and refreshes on migration run
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-CJ3', 'PET-12-800-CJ3', 'PET 12 800 CJ3', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-CJ3', 'Null Rec Job', 'Client CJ3', 500, 'In Production');
    INSERT INTO public.production_records (
      id, order_id, job_name, stages, status, qty_printing, printing_wastage_kg, input_rolls_list, process_logs
    ) VALUES
      ('PR-ORD-CJ3-LAM', 'ORD-CJ3', 'Null Rec Job', '["Lamination"]'::jsonb, 'Filled by Plant Manager', 0, 4, '[]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-ORD-CJ3-PRN', 'ORD-CJ3', 'Null Rec Job', '["Printing"]'::jsonb, 'Filled by Plant Manager', 36, 4, '[{"barcodeId":"RM-CJ3-R1","itemId":"ITEM-CJ3","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb, '{"outputRolls":[]}'::jsonb);
    -- Replace issue row with NULL production_record_id & held applied_stock_kg = 40 (and verify sibling LAM is NOT matched)
    DELETE FROM public.inventory_ledger_entries WHERE order_id = 'ORD-CJ3' AND entry_kind = 'issue';
    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, stage, barcode, stock_item_id, order_id, production_record_id,
      qty_kg, consumed_kg, applied_stock_kg, stock_held, held_kg, held_requested_kg, held_by_order
    ) VALUES (
      'roll-issue:ord:ORD-CJ3:rm-cj3-r1', 'issue', 'ord:ORD-CJ3', 'Printing', 'RM-CJ3-R1', 'ITEM-CJ3', 'ORD-CJ3', NULL,
      100, 40, 40, true, 60, 100, 'ORD-OTHER'
    );
    -- Also test CJ(2): applied_stock_kg = 0 with consumed_kg = 40 -> booked = 0 (cannot calculate weight wastage)
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-CJ2', 'Zero Booked Job', 'Client CJ2', 500, 'In Production');
    INSERT INTO public.production_records (
      id, order_id, job_name, stages, status, qty_printing, printing_wastage_kg, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-CJ2', 'ORD-CJ2', 'Zero Booked Job', '["Printing"]'::jsonb, 'Filled by Plant Manager', 36, 4,
      '[{"barcodeId":"RM-CJ2-R1","itemId":"ITEM-CJ3","consumedWeightKg":100}]'::jsonb, '{"outputRolls":[]}'::jsonb
    );
    DELETE FROM public.inventory_ledger_entries WHERE order_id = 'ORD-CJ2' AND entry_kind = 'issue';
    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, stage, barcode, stock_item_id, order_id, production_record_id,
      qty_kg, consumed_kg, applied_stock_kg, stock_held, held_kg, held_requested_kg, held_by_order
    ) VALUES (
      'roll-issue:ord:ORD-CJ2:rm-cj2-r1', 'issue', 'ord:ORD-CJ2', 'Printing', 'RM-CJ2-R1', 'ITEM-CJ3', 'ORD-CJ2', 'PR-ORD-CJ2',
      40, 40, 0, true, 40, 0, 'ORD-OTHER'
    );
  `);
  // Re-run 130000 migration so its refresh loop updates NULL-production_record_id held rows automatically
  await db.exec(checksSql);
  const cj3PrnR01 = (await db.query(`SELECT flags FROM public.production_record_flags WHERE record_id = 'PR-ORD-CJ3-PRN'`)).rows[0].flags.find((f) => f.code === 'R01');
  const cj3LamR01 = (await db.query(`SELECT flags FROM public.production_record_flags WHERE record_id = 'PR-ORD-CJ3-LAM'`)).rows[0].flags.find((f) => f.code === 'R01');
  assert.equal(cj3PrnR01.status, 'fail');
  assert.match(cj3PrnR01.message, /10(\.00)?%/);
  assert.equal(cj3LamR01.status, 'na');
  assert.match(cj3LamR01.message, /cannot be calculated/);

  const cj2R01 = (await db.query(`SELECT flags FROM public.production_record_flags WHERE record_id = 'PR-ORD-CJ2'`)).rows[0].flags.find((f) => f.code === 'R01');
  assert.equal(cj2R01.status, 'na');
  assert.match(cj2R01.message, /cannot be calculated/);

  // CS & CY: Sole record on an order that does not list the barcode still resolves to that record;
  // two sibling records neither listing it return NULL & match neither
  await db.exec(`
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-CY', 'Single Unlisted Print Job', 'Client CY', 500, 'In Production'),
      ('ORD-CS', 'Unmatched Print Job', 'Client CS', 500, 'In Production');
    INSERT INTO public.production_records (
      id, order_id, job_name, stages, status, qty_printing, printing_wastage_kg, input_rolls_list, materials_list, process_logs
    ) VALUES
      ('PR-ORD-CY-1', 'ORD-CY', 'Single Unlisted Print Job', '["Printing"]'::jsonb, 'Filled by Plant Manager', 36, 4, '[]'::jsonb, '[]'::jsonb, '{"stage":"Printing"}'::jsonb),
      ('PR-ORD-CS-1', 'ORD-CS', 'Unmatched Print Job', '["Printing"]'::jsonb, 'Filled by Plant Manager', 36, 4, '[]'::jsonb, '[]'::jsonb, '{"stage":"Printing"}'::jsonb),
      ('PR-ORD-CS-2', 'ORD-CS', 'Unmatched Print Job', '["Printing"]'::jsonb, 'Filled by Plant Manager', 36, 4, '[]'::jsonb, '[]'::jsonb, '{"stage":"Printing"}'::jsonb);
    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, stage, barcode, stock_item_id, order_id, production_record_id,
      qty_source, qty_kg, consumed_kg, applied_stock_kg, stock_held, held_kg, held_requested_kg, held_by_order
    ) VALUES
      ('roll-issue:ord:ORD-CY:rm-cy-unlisted', 'issue', 'ord:ORD-CY', 'Printing', 'RM-CY-UNLISTED', 'ITEM-CJ3', 'ORD-CY', NULL,
       'print_run', 100, 40, 40, true, 60, 100, 'ORD-OTHER'),
      ('roll-issue:ord:ORD-CS:rm-cs-unlisted', 'issue', 'ord:ORD-CS', 'Printing', 'RM-CS-UNLISTED', 'ITEM-CJ3', 'ORD-CS', NULL,
       'print_run', 100, 40, 40, true, 60, 100, 'ORD-OTHER');
  `);
  assert.equal((await db.query(`SELECT private.held_issue_target_record_id('ORD-CY', 'RM-CY-UNLISTED', 'Printing') AS id`)).rows[0].id, 'PR-ORD-CY-1');
  assert.equal((await db.query(`SELECT private.held_issue_target_record_id('ORD-CS', 'RM-CS-UNLISTED', 'Printing') AS id`)).rows[0].id, null);
  await db.exec(checksSql);
  const cyR01 = (await db.query(`SELECT flags FROM public.production_record_flags WHERE record_id = 'PR-ORD-CY-1'`)).rows[0].flags.find((f) => f.code === 'R01');
  assert.equal(cyR01.status, 'fail');
  assert.match(cyR01.message, /10(\.00)?%/);
  for (const rid of ['PR-ORD-CS-1', 'PR-ORD-CS-2']) {
    const r01 = (await db.query(`SELECT flags FROM public.production_record_flags WHERE record_id = $1`, [rid])).rows[0].flags.find((f) => f.code === 'R01');
    assert.equal(r01.status, 'na');
  }

  // CT: held_issue_target_record_id explicitly revokes execute from authenticated and service_role
  const aclCheck = await db.query(`
    SELECT has_function_privilege('authenticated', 'private.held_issue_target_record_id(text, text, text)', 'EXECUTE') AS auth_exec,
           has_function_privilege('service_role', 'private.held_issue_target_record_id(text, text, text)', 'EXECUTE') AS svc_exec;
  `);
  assert.equal(aclCheck.rows[0].auth_exec, false);
  assert.equal(aclCheck.rows[0].svc_exec, false);
  await db.close();
});

test('20261209120000 CB: M6 editing only parent initialWeightKg while held saves cleanly; M8 second record on same order+parent collides and raises BL', async () => {
  const db = await createDbWith20261209();
  // M6: A holds at 100, then edits initialWeightKg 100 -> 105 with consumedWeightKg still 100
  await seedReusedConsumedPair(db, 'M6');
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-M6-R1","itemId":"ITEM-M6","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-M6-A';
  `);
  const auditCountBeforeM6 = (await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-M6-A'`)).rows[0].n;
  const stockBeforeM6 = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-M6'`)).rows[0].stock_qty_kg);
  const bBeforeM6 = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-M6-R1-BAL'`);
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-M6-R1","itemId":"ITEM-M6","consumedWeightKg":100,"initialWeightKg":105}]'::jsonb
    WHERE id = 'PR-ORD-M6-A';
  `);
  const issueM6 = await db.query(`SELECT initial_kg, consumed_kg, applied_stock_kg, stock_held, held_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-M6-A' AND entry_kind = 'issue'`);
  assert.equal(Number(issueM6.rows[0].initial_kg), 105);
  assert.equal(Number(issueM6.rows[0].consumed_kg), 40);
  assert.equal(Number(issueM6.rows[0].applied_stock_kg), 40);
  assert.equal(issueM6.rows[0].stock_held, true);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-M6-A'`)).rows[0].n, auditCountBeforeM6);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-M6'`)).rows[0].stock_qty_kg), stockBeforeM6);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-M6-R1-BAL'`)).rows, bBeforeM6.rows);

  // M8: Second production_records row on same order ORD-M8-A & parent RM-M8-R1 hits order-scoped key and raises BL
  await seedReusedConsumedPair(db, 'M8');
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-M8-R1","itemId":"ITEM-M8","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-M8-A';
  `);
  await assert.rejects(
    () => db.query(`
      INSERT INTO public.production_records (
        id, order_id, job_name, status, input_rolls_list, process_logs
      ) VALUES (
        'PR-ORD-M8-A2', 'ORD-M8-A', 'Creator M8 A Pass 2', 'Filled by Plant Manager',
        '[{"barcodeId":"RM-M8-R1","itemId":"ITEM-M8","consumedWeightKg":50,"initialWeightKg":100}]'::jsonb,
        '{"outputRolls":[]}'::jsonb
      )
    `),
    (err) => err?.code === '42501'
      && err?.message === 'Balance roll RM-M8-R1-BAL was already used by order ORD-M8-B; use Admin Correct Entry to change this consumption.'
  );
  await db.close();
});

test('20261209120000 CE (R1b): when first post skipped balance_receipt because B owns -BAL, later 40->45 edit keeps receipt skipped and B roll/length unchanged', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-CE', 'PET-12-800-CE', 'PET 12 800 CE', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-CE-A', 'Creator CE A', 'Client CEA', 500, 'In Production'),
      ('ORD-CE-B', 'Owner CE B', 'Client CEB', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, length_meters, order_id, status
    ) VALUES
      ('RM-CE-R1', 'RM-CE-R1', 'RAW_MATERIAL', 'ITEM-CE', 'PET 12 800 CE', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 1000, NULL, 'In Stock (RM)'),
      ('RM-CE-R1-BAL', 'RM-CE-R1-BAL', 'RAW_MATERIAL', 'ITEM-CE', 'PET 12 800 CE', 'Raw Material (RM)', 'PET', 12, 800, 60, 60, 60, 600, 'ORD-CE-B', 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-CE-A', 'ORD-CE-A', 'Creator CE A', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-CE-R1","itemId":"ITEM-CE","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":400,"balanceLengthMeters":600}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CE-A' AND entry_kind = 'balance_receipt'`)).rows[0].n, 0);
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-CE-R1-BAL'`);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CE'`)).rows[0].stock_qty_kg), 460);

  // Edit 40 -> 45 while B still owns -BAL: must NOT insert a 55 kg balance_receipt; only 5 kg extra comes off stock and B's roll stays 60 kg / 600 m
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-CE-R1","itemId":"ITEM-CE","consumedWeightKg":45,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":450,"balanceLengthMeters":550}]'::jsonb
    WHERE id = 'PR-ORD-CE-A';
  `);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.inventory_ledger_entries WHERE entry_kind = 'balance_receipt' AND (production_record_id = 'PR-ORD-CE-A' OR order_id = 'ORD-CE-A')`)).rows[0].n, 0);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CE'`)).rows[0].stock_qty_kg), 455);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-CE-R1-BAL'`)).rows, bBefore.rows);
  const issueCe = await db.query(`SELECT consumed_kg, applied_stock_kg, balance_barcode FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CE-A' AND entry_kind = 'issue'`);
  assert.equal(Number(issueCe.rows[0].consumed_kg), 45);
  assert.equal(Number(issueCe.rows[0].applied_stock_kg), 45);
  assert.equal(issueCe.rows[0].balance_barcode, 'RM-CE-R1-BAL');
  await db.close();
});

test('20261209120000 CF (AI order-less): after B returned -BAL, Admin 40->45 updates receipt/balance_kg to 55 and Admin ->100 holds stock', async () => {
  const db = await createDbWith20261209();
  // 1) Order-less A 40/100 -> B takes & returns -BAL -> Admin 40->45 sets receipt & balance_kg to 55 while keeping B roll at 60 kg / 600 m
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-CF', 'PET-12-800-CF', 'PET 12 800 CF', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-CF-B', 'Returner CF B', 'Client CF', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, length_meters, status
    ) VALUES
      ('RM-CF1-R1', 'RM-CF1-R1', 'RAW_MATERIAL', 'ITEM-CF', 'PET 12 800 CF', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 1000, 'In Stock (RM)'),
      ('RM-CF2-R1', 'RM-CF2-R1', 'RAW_MATERIAL', 'ITEM-CF', 'PET 12 800 CF', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 1000, 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES
      ('PR-CF1-A', NULL, 'Orderless CF1', 'Filled by Plant Manager', '[{"barcodeId":"RM-CF1-R1","itemId":"ITEM-CF","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":400,"balanceLengthMeters":600}]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-CF1-B', 'ORD-CF-B', 'Returner CF B', 'Filled by Plant Manager', '[{"barcodeId":"RM-CF1-R1-BAL","itemId":"ITEM-CF","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-CF2-A', NULL, 'Orderless CF2', 'Filled by Plant Manager', '[{"barcodeId":"RM-CF2-R1","itemId":"ITEM-CF","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":400,"balanceLengthMeters":600}]'::jsonb, '{"outputRolls":[]}'::jsonb),
      ('PR-CF2-B', 'ORD-CF-B', 'Returner CF B', 'Filled by Plant Manager', '[{"barcodeId":"RM-CF2-R1-BAL","itemId":"ITEM-CF","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb, '{"outputRolls":[]}'::jsonb);
    UPDATE public.production_records SET input_rolls_list = '[]'::jsonb WHERE id IN ('PR-CF1-B', 'PR-CF2-B');
  `);
  const cf1BalBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-CF1-R1-BAL'`);
  const cf2BalBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-CF2-R1-BAL'`);
  const cf2ReceiptBefore = await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-CF2-A' AND entry_kind = 'balance_receipt'`);

  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  const resPartial = await db.query(`SELECT public.apply_production_record_correction('PR-CF1-A', '{"inputRollChanges":[{"barcodeId":"RM-CF1-R1","consumedWeightKg":45,"metersRun":450}]}'::jsonb, 'Admin orderless 40->45 after return') AS res`);
  await db.query('COMMIT');
  assert.equal(resPartial.rows[0].res.ok, true);
  const cf1Issue = await db.query(`SELECT consumed_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-CF1-A' AND entry_kind = 'issue'`);
  const cf1Receipt = await db.query(`SELECT qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-CF1-A' AND entry_kind = 'balance_receipt'`);
  assert.equal(Number(cf1Issue.rows[0].consumed_kg), 45);
  assert.equal(Number(cf1Issue.rows[0].balance_kg), 55);
  assert.equal(Number(cf1Receipt.rows[0].qty_kg), 55);
  assert.equal(Number(cf1Receipt.rows[0].balance_kg), 55);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-CF1-R1-BAL'`)).rows, cf1BalBefore.rows);

  // 2) Order-less A ->100 via Admin Correct Entry holds stock (consumed_kg stays 40, held_kg=60 stored separately, receipt & B roll untouched)
  const stockBeforeCf2 = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CF'`)).rows[0].stock_qty_kg);
  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  const resFull = await db.query(`SELECT public.apply_production_record_correction('PR-CF2-A', '{"inputRollChanges":[{"barcodeId":"RM-CF2-R1","consumedWeightKg":100,"metersRun":1000}]}'::jsonb, 'Admin orderless ->100 after return') AS res`);
  await db.query('COMMIT');
  assert.equal(resFull.rows[0].res.ok, true);
  const cf2Issue = await db.query(`SELECT consumed_kg, applied_stock_kg, stock_held, held_kg, held_requested_kg, held_by_order FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-CF2-A' AND entry_kind = 'issue'`);
  assert.equal(Number(cf2Issue.rows[0].consumed_kg), 40);
  assert.equal(Number(cf2Issue.rows[0].applied_stock_kg), 40);
  assert.equal(cf2Issue.rows[0].stock_held, true);
  assert.equal(Number(cf2Issue.rows[0].held_kg), 60);
  assert.equal(Number(cf2Issue.rows[0].held_requested_kg), 100);
  assert.equal(cf2Issue.rows[0].held_by_order, 'ORD-CF-B');
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CF'`)).rows[0].stock_qty_kg), stockBeforeCf2);
  assert.deepEqual((await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-CF2-A' AND entry_kind = 'balance_receipt'`)).rows, cf2ReceiptBefore.rows);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-CF2-R1-BAL'`)).rows, cf2BalBefore.rows);
  await db.close();
});

test('20261209120000 CG (K4): Admin Correct Entry removing/zeroing A roll while B holds -BAL deletes issue, restores parent & +40 stock, keeps A receipt & B roll, and writes both audits', async () => {
  const db = await createDbWith20261209();
  await seedReusedConsumedPair(db, 'CG');
  const stockAfterIssue = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CG'`)).rows[0].stock_qty_kg); // 400 (after A 40 + B 60)
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-CG-R1-BAL'`);
  const receiptBefore = await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CG-A' AND entry_kind = 'balance_receipt'`);

  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  const res = await db.query(`SELECT public.apply_production_record_correction('PR-ORD-CG-A', '{"inputRollChanges":[{"barcodeId":"RM-CG-R1","consumedWeightKg":0,"metersRun":0}]}'::jsonb, 'Admin K4 remove roll while B holds BAL') AS res`);
  await db.query('COMMIT');
  assert.equal(res.rows[0].res.ok, true);

  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CG-A' AND entry_kind = 'issue'`)).rows[0].n, 0);
  const parentAfter = await db.query(`SELECT status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-CG-R1'`);
  assert.equal(parentAfter.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(parentAfter.rows[0].available_weight_kg), 100);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CG'`)).rows[0].stock_qty_kg), stockAfterIssue + 40);
  assert.deepEqual((await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CG-A' AND entry_kind = 'balance_receipt'`)).rows, receiptBefore.rows);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-CG-R1-BAL'`)).rows, bBefore.rows);

  const corrRows = await db.query(`SELECT production_record_id, reason, changes, downstream_changes FROM public.production_record_corrections WHERE production_record_id = 'PR-ORD-CG-A'`);
  assert.equal(corrRows.rows.length, 1);
  assert.match(JSON.stringify(corrRows.rows[0]), /BAL roll already used by ORD-CG-B; balance receipt skipped/);
  const auditRows = await db.query(`SELECT details FROM public.audit_logs WHERE target_id = 'PR-ORD-CG-A' AND module = 'Production Records'`);
  assert.equal(auditRows.rows.length, 1);
  assert.match(auditRows.rows[0].details, /BAL roll already used by ORD-CG-B; balance receipt skipped/);
  await db.close();
});

test('20261209120000 CR: Admin Correct Entry 40->45 and 45->35 after R1b skipped receipt inserts 55 kg then updates 65 kg receipt with B roll/length unchanged, stock moving only by A kg, and both audits written', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-CR', 'PET-12-800-CR', 'PET 12 800 CR', 'Raw Material (RM)', 500);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-CR-A', 'Creator CR A', 'Client CRA', 500, 'In Production'),
      ('ORD-CR-B', 'Owner CR B', 'Client CRB', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, length_meters, order_id, status
    ) VALUES
      ('RM-CR-R1', 'RM-CR-R1', 'RAW_MATERIAL', 'ITEM-CR', 'PET 12 800 CR', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 1000, NULL, 'In Stock (RM)'),
      ('RM-CR-R1-BAL', 'RM-CR-R1-BAL', 'RAW_MATERIAL', 'ITEM-CR', 'PET 12 800 CR', 'Raw Material (RM)', 'PET', 12, 800, 60, 60, 60, 600, 'ORD-CR-B', 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-CR-A', 'ORD-CR-A', 'Creator CR A', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-CR-R1","itemId":"ITEM-CR","consumedWeightKg":40,"initialWeightKg":100,"lengthMetersBefore":1000,"metersRun":400,"balanceLengthMeters":600}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CR-A' AND entry_kind = 'balance_receipt'`)).rows[0].n, 0);
  const bBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-CR-R1-BAL'`);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CR'`)).rows[0].stock_qty_kg), 460);

  // Admin Correct Entry 40 -> 45: R1b skip is bypassed for Admin -> inserts 55 kg receipt, stock drops by 5 kg (460 -> 455), B roll/length unchanged
  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  const res1 = await db.query(`SELECT public.apply_production_record_correction('PR-ORD-CR-A', '{"inputRollChanges":[{"barcodeId":"RM-CR-R1","consumedWeightKg":45,"metersRun":450}]}'::jsonb, 'Admin CR 40->45 after skipped receipt') AS res`);
  await db.query('COMMIT');
  assert.equal(res1.rows[0].res.ok, true);

  const receipts1 = await db.query(`SELECT qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CR-A' AND entry_kind = 'balance_receipt'`);
  assert.equal(receipts1.rows.length, 1);
  assert.equal(Number(receipts1.rows[0].qty_kg), 55);
  assert.equal(Number(receipts1.rows[0].balance_kg), 55);
  const issue1 = await db.query(`SELECT consumed_kg, applied_stock_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CR-A' AND entry_kind = 'issue'`);
  assert.equal(Number(issue1.rows[0].consumed_kg), 45);
  assert.equal(Number(issue1.rows[0].applied_stock_kg), 45);
  assert.equal(Number(issue1.rows[0].balance_kg), 55);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CR'`)).rows[0].stock_qty_kg), 455);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-CR-R1-BAL'`)).rows, bBefore.rows);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.production_record_corrections WHERE production_record_id = 'PR-ORD-CR-A'`)).rows[0].n, 1);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-CR-A' AND module = 'Production Records'`)).rows[0].n, 1);

  // Admin Correct Entry 45 -> 35: updates receipt to 65 kg, stock rises by 10 kg (455 -> 465), B roll/length still unchanged, +1 row each in corrections & audit_logs
  await db.query('BEGIN');
  await db.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await db.query(`SET LOCAL ROLE authenticated`);
  const res2 = await db.query(`SELECT public.apply_production_record_correction('PR-ORD-CR-A', '{"inputRollChanges":[{"barcodeId":"RM-CR-R1","consumedWeightKg":35,"metersRun":350}]}'::jsonb, 'Admin CR 45->35 after skipped receipt') AS res`);
  await db.query('COMMIT');
  assert.equal(res2.rows[0].res.ok, true);

  const receipts2 = await db.query(`SELECT qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CR-A' AND entry_kind = 'balance_receipt'`);
  assert.equal(receipts2.rows.length, 1);
  assert.equal(Number(receipts2.rows[0].qty_kg), 65);
  assert.equal(Number(receipts2.rows[0].balance_kg), 65);
  const issue2 = await db.query(`SELECT consumed_kg, applied_stock_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-ORD-CR-A' AND entry_kind = 'issue'`);
  assert.equal(Number(issue2.rows[0].consumed_kg), 35);
  assert.equal(Number(issue2.rows[0].applied_stock_kg), 35);
  assert.equal(Number(issue2.rows[0].balance_kg), 65);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-CR'`)).rows[0].stock_qty_kg), 465);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-CR-R1-BAL'`)).rows, bBefore.rows);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.production_record_corrections WHERE production_record_id = 'PR-ORD-CR-A'`)).rows[0].n, 2);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE target_id = 'PR-ORD-CR-A' AND module = 'Production Records'`)).rows[0].n, 2);
  await db.close();
});

test('CZ: removing input roll while same barcode stays in materials_list at same kg does not create a 0 kg hold', async () => {
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-K7', 'PET-12-800-K7', 'PET 12 800 K7', 'Raw Material (RM)', 1000);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-K7A', 'Job K7 A', 'Client K7A', 500, 'In Production'),
      ('ORD-WB', 'Job K7 B', 'Client WB', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES (
      'K7', 'K7', 'RAW_MATERIAL', 'ITEM-K7', 'PET 12 800 K7', 'Raw Material (RM)',
      'PET', 12, 800, 100, 100, 100, 'In Stock (RM)'
    );
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, materials_list, process_logs
    ) VALUES (
      'PR-K7A', 'ORD-K7A', 'Job K7 A', 'Filled by Plant Manager',
      '[{"barcodeId":"K7","itemId":"ITEM-K7","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '[{"barcode":"K7","stockItemId":"ITEM-K7","netConsumedQtyKg":40}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    -- Move K7-BAL (60 kg) to ORD-WB
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-K7B', 'ORD-WB', 'Job K7 B', 'Filled by Plant Manager',
      '[{"barcodeId":"K7-BAL","itemId":"ITEM-K7","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);

  // Non-admin re-save removes K7 from input_rolls_list while keeping barcoded materials_list at 40 (no issueQtyKg)
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[]'::jsonb,
        materials_list = '[{"barcode":"K7","stockItemId":"ITEM-K7","netConsumedQtyKg":40}]'::jsonb
    WHERE id = 'PR-K7A';
  `);

  const issueAfterRemove = await db.query(`
    SELECT initial_kg, consumed_kg, applied_stock_kg, stock_held, held_kg, held_requested_kg, held_by_order
    FROM public.inventory_ledger_entries
    WHERE production_record_id = 'PR-K7A' AND entry_kind = 'issue'
  `);
  assert.equal(issueAfterRemove.rows.length, 1);
  assert.equal(Number(issueAfterRemove.rows[0].initial_kg), 100);
  assert.equal(Number(issueAfterRemove.rows[0].consumed_kg), 40);
  assert.equal(Number(issueAfterRemove.rows[0].applied_stock_kg), 40);
  assert.equal(issueAfterRemove.rows[0].stock_held, false);
  assert.equal(issueAfterRemove.rows[0].held_kg, null);
  assert.equal(issueAfterRemove.rows[0].held_requested_kg, null);
  assert.equal(issueAfterRemove.rows[0].held_by_order, null);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE details LIKE 'Stock held%PR-K7A%'`)).rows[0].n, 0);

  // Next non-admin materials edit 40 -> 45 must NOT raise the old_held 42501 error;
  // it takes the normal non-admin partial->full AG/BK path (holds extra 5 kg while ORD-WB holds K7-BAL)
  await db.exec(`
    UPDATE public.production_records
    SET materials_list = '[{"barcode":"K7","stockItemId":"ITEM-K7","netConsumedQtyKg":45}]'::jsonb
    WHERE id = 'PR-K7A';
  `);
  const issueAfter45 = await db.query(`
    SELECT consumed_kg, applied_stock_kg, stock_held, held_kg, held_requested_kg, held_by_order
    FROM public.inventory_ledger_entries
    WHERE production_record_id = 'PR-K7A' AND entry_kind = 'issue'
  `);
  assert.equal(Number(issueAfter45.rows[0].consumed_kg), 40);
  assert.equal(Number(issueAfter45.rows[0].applied_stock_kg), 40);
  assert.equal(issueAfter45.rows[0].stock_held, true);
  assert.equal(Number(issueAfter45.rows[0].held_kg), 5);
  assert.equal(Number(issueAfter45.rows[0].held_requested_kg), 45);
  assert.equal(issueAfter45.rows[0].held_by_order, 'ORD-WB');
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE details LIKE 'Stock held%PR-K7A%'`)).rows[0].n, 1);
  await db.close();
});

test('DA: zero-delta save on an already-held row clears the hold (non-admin and Admin Correct Entry)', async () => {
  // (a) Non-admin: 1) A 40/100, B takes Y1-BAL (60) -> 2) A 100/100 (held 60, requested 100, ORD-YB)
  //     -> 3) B removes Y1-BAL (In Stock (RM), owned by ORD-YB) -> 4) A non-admin saves 40/40
  const db = await createDbWith20261209();
  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-Y', 'PET-12-800-Y', 'PET 12 800 Y', 'Raw Material (RM)', 1000);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-YA', 'Job Y A', 'Client YA', 500, 'In Production'),
      ('ORD-YB', 'Job Y B', 'Client YB', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, status
    ) VALUES (
      'Y1', 'Y1', 'RAW_MATERIAL', 'ITEM-Y', 'PET 12 800 Y', 'Raw Material (RM)',
      'PET', 12, 800, 100, 100, 100, 'In Stock (RM)'
    );
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-YA', 'ORD-YA', 'Job Y A', 'Filled by Plant Manager',
      '[{"barcodeId":"Y1","itemId":"ITEM-Y","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-YB', 'ORD-YB', 'Job Y B', 'Filled by Plant Manager',
      '[{"barcodeId":"Y1-BAL","itemId":"ITEM-Y","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    -- Step 2: A edits to 100/100 -> real hold
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"Y1","itemId":"ITEM-Y","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-YA';
    -- Step 3: B removes Y1-BAL -> In Stock (RM), owned by ORD-YB
    UPDATE public.production_records
    SET input_rolls_list = '[]'::jsonb
    WHERE id = 'PR-YB';
  `);
  const stockAfterStep3 = Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-Y'`)).rows[0].stock_qty_kg);
  const balBeforeStep4 = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'Y1-BAL'`);
  const receiptBeforeStep4 = await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-YA' AND entry_kind = 'balance_receipt'`);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE details LIKE 'Stock held%parent roll Y1 %'`)).rows[0].n, 1);

  // Step 4: Non-admin saves Y1 as 40/40
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"Y1","itemId":"ITEM-Y","consumedWeightKg":40,"initialWeightKg":40}]'::jsonb
    WHERE id = 'PR-YA';
  `);
  const issueAfterStep4 = await db.query(`
    SELECT stock_held, held_kg, held_requested_kg, held_by_order,
           resolved_hold_requested_kg, consumed_kg, applied_stock_kg, initial_kg
    FROM public.inventory_ledger_entries
    WHERE production_record_id = 'PR-YA' AND entry_kind = 'issue'
  `);
  assert.equal(issueAfterStep4.rows[0].stock_held, false);
  assert.equal(issueAfterStep4.rows[0].held_kg, null);
  assert.equal(issueAfterStep4.rows[0].held_requested_kg, null);
  assert.equal(issueAfterStep4.rows[0].held_by_order, null);
  assert.equal(Number(issueAfterStep4.rows[0].resolved_hold_requested_kg), 40);
  assert.equal(Number(issueAfterStep4.rows[0].consumed_kg), 40);
  assert.equal(Number(issueAfterStep4.rows[0].applied_stock_kg), 40);
  assert.equal(Number(issueAfterStep4.rows[0].initial_kg), 100);
  assert.equal(Number((await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-Y'`)).rows[0].stock_qty_kg), stockAfterStep3);
  assert.deepEqual((await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'Y1-BAL'`)).rows, balBeforeStep4.rows);
  assert.deepEqual((await db.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-YA' AND entry_kind = 'balance_receipt'`)).rows, receiptBeforeStep4.rows);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE details LIKE 'Stock held%parent roll Y1 %'`)).rows[0].n, 1);

  // DB: After clear (resolved = 40), B takes -BAL again and A saves 100/100 -> new hold clears resolved_hold_requested_kg to NULL
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"Y1-BAL","itemId":"ITEM-Y","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb
    WHERE id = 'PR-YB';
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"Y1","itemId":"ITEM-Y","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-YA';
  `);
  const issueAfterRehold = await db.query(`
    SELECT stock_held, held_kg, held_requested_kg, resolved_hold_requested_kg
    FROM public.inventory_ledger_entries
    WHERE production_record_id = 'PR-YA' AND entry_kind = 'issue'
  `);
  assert.equal(issueAfterRehold.rows[0].stock_held, true);
  assert.equal(Number(issueAfterRehold.rows[0].held_kg), 60);
  assert.equal(Number(issueAfterRehold.rows[0].held_requested_kg), 100);
  assert.equal(issueAfterRehold.rows[0].resolved_hold_requested_kg, null);
  await db.close();

  // (b) Admin: directly seeded held row with record roll 40/40 and B's -BAL In Stock (RM) owned by ORD-YB
  const dbAdmin = await createDbWith20261209();
  await dbAdmin.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg) VALUES
      ('ITEM-Y2', 'PET-12-800-Y2', 'PET 12 800 Y2', 'Raw Material (RM)', 1000);
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-YA', 'Job Y2 A', 'Client YA', 500, 'In Production'),
      ('ORD-YB', 'Job Y2 B', 'Client YB', 500, 'In Production');
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg, order_id, status
    ) VALUES
      ('Y1', 'Y1', 'RAW_MATERIAL', 'ITEM-Y2', 'PET 12 800 Y2', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, NULL, 'In Stock (RM)'),
      ('Y1-BAL', 'Y1-BAL', 'RAW_MATERIAL', 'ITEM-Y2', 'PET 12 800 Y2', 'Raw Material (RM)', 'PET', 12, 800, 60, 60, 60, 'ORD-YB', 'In Stock (RM)');
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-YA', 'ORD-YA', 'Job Y2 A', 'Filled by Plant Manager',
      '[{"barcodeId":"Y1","itemId":"ITEM-Y2","consumedWeightKg":40,"initialWeightKg":40,"metersRun":1000}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    UPDATE public.inventory_ledger_entries
    SET initial_kg = 100,
        stock_held = true,
        held_kg = 60,
        held_requested_kg = 100,
        held_by_order = 'ORD-YB'
    WHERE production_record_id = 'PR-YA' AND entry_kind = 'issue';
  `);
  const adminStockBefore = Number((await dbAdmin.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-Y2'`)).rows[0].stock_qty_kg);
  const adminBalBefore = await dbAdmin.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'Y1-BAL'`);
  const adminReceiptBefore = await dbAdmin.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-YA' AND entry_kind = 'balance_receipt'`);
  assert.equal((await dbAdmin.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE details LIKE 'Stock held%'`)).rows[0].n, 0);

  await dbAdmin.query('BEGIN');
  await dbAdmin.query(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true)`);
  await dbAdmin.query(`SET LOCAL ROLE authenticated`);
  const resAdmin = await dbAdmin.query(`
    SELECT public.apply_production_record_correction(
      'PR-YA',
      '{"inputRollChanges":[{"barcodeId":"Y1","consumedWeightKg":40,"metersRun":400}]}'::jsonb,
      'Admin DA clear hold at 40'
    ) AS res
  `);
  await dbAdmin.query('COMMIT');
  assert.equal(resAdmin.rows[0].res.ok, true);

  const issueAfterAdmin = await dbAdmin.query(`
    SELECT stock_held, held_kg, held_requested_kg, held_by_order,
           resolved_hold_requested_kg, consumed_kg, applied_stock_kg, initial_kg
    FROM public.inventory_ledger_entries
    WHERE production_record_id = 'PR-YA' AND entry_kind = 'issue'
  `);
  assert.equal(issueAfterAdmin.rows[0].stock_held, false);
  assert.equal(issueAfterAdmin.rows[0].held_kg, null);
  assert.equal(issueAfterAdmin.rows[0].held_requested_kg, null);
  assert.equal(issueAfterAdmin.rows[0].held_by_order, null);
  assert.equal(Number(issueAfterAdmin.rows[0].resolved_hold_requested_kg), 40);
  assert.equal(Number(issueAfterAdmin.rows[0].consumed_kg), 40);
  assert.equal(Number(issueAfterAdmin.rows[0].applied_stock_kg), 40);
  assert.equal(Number(issueAfterAdmin.rows[0].initial_kg), 100);
  assert.equal(Number((await dbAdmin.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'ITEM-Y2'`)).rows[0].stock_qty_kg), adminStockBefore);
  assert.deepEqual((await dbAdmin.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'Y1-BAL'`)).rows, adminBalBefore.rows);
  assert.deepEqual((await dbAdmin.query(`SELECT id, qty_kg, balance_kg FROM public.inventory_ledger_entries WHERE production_record_id = 'PR-YA' AND entry_kind = 'balance_receipt'`)).rows, adminReceiptBefore.rows);
  assert.equal((await dbAdmin.query(`SELECT count(*)::int AS n FROM public.audit_logs WHERE details LIKE 'Stock held%'`)).rows[0].n, 0);
  await dbAdmin.close();
});
