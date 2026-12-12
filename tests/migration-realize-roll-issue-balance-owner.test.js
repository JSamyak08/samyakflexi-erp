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

async function createDbBefore20261209() {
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
  return db;
}

test('20261209090000 and 20261209100000 verbatim migration files exist with exact md5s, and 20261209120000 obeys transaction/trigger rules', () => {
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
  assert.match(guardSql, /20261209090000/);
  assert.match(guardSql, /20261209100000/);
});

test('20261209090000 + 20261209100000 + 20261209120000: preserves foreign BAL, cross-order reuse, and 11a/11b consumption-edit owner guards', async () => {
  const stopRehomeSql = fs.readFileSync(stopRehomePath, 'utf8');
  const crossOrderReuseSql = fs.readFileSync(crossOrderReusePath, 'utf8');
  const ownerGuardEditSql = fs.readFileSync(ownerGuardEditPath, 'utf8');
  const db = await createDbBefore20261209();

  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg)
    VALUES
      ('ITEM-166', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500),
      ('ITEM-PART', 'BOPP-20-700', 'BOPP 20 700', 'Raw Material (RM)', 500),
      ('ITEM-XFER', 'METPET-12-900', 'METPET 12 900', 'Raw Material (RM)', 1000);

    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status)
    VALUES
      ('ORD-2026-232', 'Job 232', 'Client A', 1000, 'In Production'),
      ('ORD-2026-255', 'Job 255', 'Client B', 500, 'In Production'),
      ('ORD-PART', 'Partial Edit Job', 'Client C', 500, 'In Production'),
      ('ORD-ONW-CREATOR', 'Creator Job', 'Client D', 500, 'In Production'),
      ('ORD-ONW-USER', 'Other Job', 'Client E', 500, 'In Production'),
      ('ORD-A', 'Creator Transfer A', 'Client F', 500, 'In Production'),
      ('ORD-B', 'Consumer Transfer B', 'Client G', 500, 'In Production'),
      ('ORD-FULL-A', 'Full Edit Creator A', 'Client H', 500, 'In Production'),
      ('ORD-FULL-B', 'Full Edit Holder B', 'Client I', 500, 'In Production'),
      ('ORD-PART-A', 'Consumed Edit Creator A', 'Client J', 500, 'In Production'),
      ('ORD-PART-B', 'Consumed Edit User B', 'Client K', 500, 'In Production');

    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg,
      status
    ) VALUES
      ('RM-BC-SIL/GRN/26-27/166-L2-R1', 'RM-BC-SIL/GRN/26-27/166-L2-R1', 'RAW_MATERIAL', 'ITEM-166', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)'),
      ('RM-PART-R1', 'RM-PART-R1', 'RAW_MATERIAL', 'ITEM-PART', 'BOPP 20 700', 'Raw Material (RM)', 'BOPP', 20, 700, 254.23, 254.23, 254.23, 'In Stock (RM)'),
      ('RM-ONW-R1', 'RM-ONW-R1', 'RAW_MATERIAL', 'ITEM-166', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)'),
      ('RM-XFER-A1', 'RM-XFER-A1', 'RAW_MATERIAL', 'ITEM-XFER', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 150, 150, 150, 'In Stock (RM)'),
      ('RM-FULL-R1', 'RM-FULL-R1', 'RAW_MATERIAL', 'ITEM-XFER', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 100, 100, 100, 'In Stock (RM)'),
      ('RM-CONS-R1', 'RM-CONS-R1', 'RAW_MATERIAL', 'ITEM-XFER', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 100, 100, 100, 'In Stock (RM)'),
      ('RM-NONBAL-OWNED', 'RM-NONBAL-OWNED', 'RAW_MATERIAL', 'ITEM-XFER', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 80, 80, 80, 'In Stock (RM)'),
      ('RM-ZERO-BAL', 'RM-ZERO-BAL', 'RAW_MATERIAL', 'ITEM-XFER', 'METPET 12 900', 'Raw Material (RM)', 'METPET', 12, 900, 50, 0, 50, 'In Stock (RM)');

    -- Historical setup for PR-ORD-2026-232 -> ORD-2026-255 before cross-order protection existed
    ALTER TABLE public.inventory_rolls DISABLE TRIGGER inventory_rolls_reject_cross_order_reassign;
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-2026-232', 'ORD-2026-232', 'Job 232', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-BC-SIL/GRN/26-27/166-L2-R1","itemId":"ITEM-166","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"sfgConsumptions":[{"id":"keep-c"}],"outputRolls":[]}'::jsonb
    );
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-2026-255', 'ORD-2026-255', 'Job 255', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-BC-SIL/GRN/26-27/166-L2-R1-BAL","itemId":"ITEM-166","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    ALTER TABLE public.inventory_rolls ENABLE TRIGGER inventory_rolls_reject_cross_order_reassign;
  `);

  // Apply 20261209090000 and 20261209100000
  await db.exec(stopRehomeSql);
  await db.exec(crossOrderReuseSql);

  // Guard check: 20261209120000 must raise if schema_migrations is missing 20261209090000 / 20261209100000
  await assert.rejects(
    () => db.exec(ownerGuardEditSql),
    (err) => /20261209090000_stop_bal_roll_rehome|schema_migrations/.test(String(err?.message))
  );

  // Re-saving PR-ORD-2026-232 succeeds cleanly & preserves RM-BC-SIL/GRN/26-27/166-L2-R1-BAL on ORD-2026-255
  await db.query(`
    UPDATE public.production_records
    SET process_logs = jsonb_set(process_logs, '{note}', '"resave after 20261209090000"'::jsonb, true)
    WHERE id = 'PR-ORD-2026-232'
  `);
  const bal232 = await db.query(`
    SELECT order_id, status, available_weight_kg
    FROM public.inventory_rolls WHERE barcode_id = 'RM-BC-SIL/GRN/26-27/166-L2-R1-BAL'
  `);
  assert.equal(bal232.rows[0].order_id, 'ORD-2026-255');
  assert.equal(bal232.rows[0].status, 'Issued to Printing');
  assert.equal(Number(bal232.rows[0].available_weight_kg), 0);

  // 20261209090000 Scenario (a): same order 200 of 254.23 -> BAL In Stock 54.23; edit to 254.23 -> BAL Consumed 0; edit back to 200 -> BAL 'In Stock (RM)' 54.23 and balance_receipt 54.23
  await db.exec(`
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-PART', 'ORD-PART', 'Partial Edit Job', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-PART-R1","itemId":"ITEM-PART","consumedWeightKg":200,"initialWeightKg":254.23}]'::jsonb,
      '{"sfgConsumptions":[],"outputRolls":[]}'::jsonb
    );
  `);
  let partBal = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-PART-R1-BAL'`);
  assert.equal(partBal.rows[0].order_id, 'ORD-PART');
  assert.equal(partBal.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(partBal.rows[0].available_weight_kg), 54.23);

  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-PART-R1","itemId":"ITEM-PART","consumedWeightKg":254.23,"initialWeightKg":254.23}]'::jsonb
    WHERE id = 'PR-ORD-PART';
  `);
  partBal = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-PART-R1-BAL'`);
  assert.equal(partBal.rows[0].status, 'Consumed');
  assert.equal(Number(partBal.rows[0].available_weight_kg), 0);

  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-PART-R1","itemId":"ITEM-PART","consumedWeightKg":200,"initialWeightKg":254.23}]'::jsonb
    WHERE id = 'PR-ORD-PART';
  `);
  partBal = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-PART-R1-BAL'`);
  assert.equal(partBal.rows[0].order_id, 'ORD-PART');
  assert.equal(partBal.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(partBal.rows[0].available_weight_kg), 54.23);
  const partReceipt = await db.query(`
    SELECT qty_kg, balance_kg FROM public.inventory_ledger_entries
    WHERE production_record_id = 'PR-ORD-PART' AND entry_kind = 'balance_receipt' AND barcode = 'RM-PART-R1-BAL'
  `);
  assert.equal(Number(partReceipt.rows[0].qty_kg), 54.23);

  // 20261209090000 Scenario (b): -BAL roll on creator, 'In Stock (RM)', with an 'issue' ledger row by another order -> 090000 leaves it unchanged
  await db.exec(`
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-ONW-CREATOR', 'ORD-ONW-CREATOR', 'Creator Job', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-ONW-R1","itemId":"ITEM-166","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, stage, barcode, order_id, production_record_id, qty_kg, stock_item_id
    ) VALUES (
      'onward-issue-1', 'issue', 'ord:ORD-ONW-USER', 'Printing', 'RM-ONW-R1-BAL', 'ORD-ONW-USER', 'PR-ORD-ONW-USER', 20, 'ITEM-166'
    );
  `);
  const onwBefore = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-ONW-R1-BAL'`);
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-ONW-R1","itemId":"ITEM-166","consumedWeightKg":50,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-ONW-CREATOR';
  `);
  const onwAfter = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-ONW-R1-BAL'`);
  assert.deepEqual(onwAfter.rows, onwBefore.rows);

  // 20261209090000 Scenario (c): output-roll-only save posts no ledger / inventory change
  const invBeforeOutOnly = await db.query(`SELECT id, stock_qty_kg FROM public.inventory ORDER BY id`);
  const ledgerBeforeOutOnly = await db.query(`SELECT count(*)::int AS n, sum(qty_kg)::numeric AS total FROM public.inventory_ledger_entries`);
  await db.exec(`
    UPDATE public.production_records
    SET process_logs = jsonb_set(process_logs, '{outputRolls}', '[{"rollNo":1,"barcodeId":"SFG-PRN-OUT-ONLY","netWeightKg":10}]'::jsonb, true)
    WHERE id = 'PR-ORD-PART';
  `);
  const invAfterOutOnly = await db.query(`SELECT id, stock_qty_kg FROM public.inventory ORDER BY id`);
  const ledgerAfterOutOnly = await db.query(`SELECT count(*)::int AS n, sum(qty_kg)::numeric AS total FROM public.inventory_ledger_entries`);
  assert.deepEqual(invAfterOutOnly.rows, invBeforeOutOnly.rows);
  assert.deepEqual(ledgerAfterOutOnly.rows, ledgerBeforeOutOnly.rows);

  // 20261209100000 Scenario (d): cross-order -BAL transfer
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
    SELECT entry_kind, applied_stock_kg, qty_kg, order_id, record_payload
    FROM public.inventory_ledger_entries
    WHERE entry_kind = 'roll_transfer' AND barcode = 'RM-XFER-A1-BAL'
  `);
  assert.equal(transfers.rows.length, 1);
  assert.equal(Number(transfers.rows[0].applied_stock_kg), 0);
  const auditAfterTransfer = await db.query(`SELECT count(*)::int AS n FROM public.audit_logs`);
  assert.equal(auditAfterTransfer.rows[0].n, auditBeforeTransfer.rows[0].n + 1);

  const rollOnB = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-XFER-A1-BAL'`);
  assert.equal(rollOnB.rows[0].order_id, 'ORD-B');
  assert.equal(rollOnB.rows[0].status, 'Issued to Printing');

  // Creator A re-saves -> leaves BAL on B unchanged
  await db.exec(`
    UPDATE public.production_records
    SET process_logs = jsonb_set(process_logs, '{note}', '"A resave"'::jsonb, true)
    WHERE id = 'PR-ORD-A';
  `);
  const rollAfterAResave = await db.query(`SELECT order_id, status FROM public.inventory_rolls WHERE barcode_id = 'RM-XFER-A1-BAL'`);
  assert.equal(rollAfterAResave.rows[0].order_id, 'ORD-B');

  // Non-BAL, already issued, or 0 kg roll -> 42501
  await db.exec(`UPDATE public.inventory_rolls SET order_id = 'ORD-A' WHERE barcode_id = 'RM-NONBAL-OWNED';`);
  await assert.rejects(
    () => db.query(`UPDATE public.inventory_rolls SET order_id = 'ORD-B' WHERE barcode_id = 'RM-NONBAL-OWNED'`),
    (err) => err?.code === '42501'
  );
  await assert.rejects(
    () => db.query(`UPDATE public.inventory_rolls SET order_id = 'ORD-A' WHERE barcode_id = 'RM-XFER-A1-BAL'`),
    (err) => err?.code === '42501'
  );
  await db.exec(`UPDATE public.inventory_rolls SET order_id = 'ORD-A' WHERE barcode_id = 'RM-ZERO-BAL';`);
  await assert.rejects(
    () => db.query(`UPDATE public.inventory_rolls SET order_id = 'ORD-B' WHERE barcode_id = 'RM-ZERO-BAL'`),
    (err) => err?.code === '42501'
  );

  // Order B un-consumes -> roll returns to 'In Stock (RM)' under B (owner decision: stays with B)
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[]'::jsonb
    WHERE id = 'PR-ORD-B';
  `);
  const rollAfterBUnconsume = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-XFER-A1-BAL'`);
  assert.equal(rollAfterBUnconsume.rows[0].order_id, 'ORD-B');
  assert.equal(rollAfterBUnconsume.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(rollAfterBUnconsume.rows[0].available_weight_kg), 50);

  // =========================================================================
  // Apply 20261209120000_bal_roll_owner_guard_on_consumption_edit (11a + 11b)
  // =========================================================================
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS supabase_migrations;
    CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
      version text PRIMARY KEY,
      name text
    );
    INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES
      ('20261209090000', 'stop_bal_roll_rehome'),
      ('20261209100000', 'allow_bal_cross_order_reuse');
  `);
  await db.exec(ownerGuardEditSql);

  // 20261209120000 Test (a): A full-edit while B owns the -BAL in 'In Stock (RM)' -> B's roll is unchanged and A's consumption saves
  await db.exec(`
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-FULL-A', 'ORD-FULL-A', 'Full Edit Creator A', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-FULL-R1","itemId":"ITEM-XFER","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    -- Transfer RM-FULL-R1-BAL into B's ownership while staying 'In Stock (RM)'
    UPDATE public.inventory_rolls
    SET order_id = 'ORD-FULL-B', job_name = 'Full Edit Holder B'
    WHERE barcode_id = 'RM-FULL-R1-BAL';
  `);
  const fullBBefore = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-FULL-R1-BAL'`);
  assert.equal(fullBBefore.rows[0].order_id, 'ORD-FULL-B');
  assert.equal(fullBBefore.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(fullBBefore.rows[0].available_weight_kg), 60);

  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-FULL-R1","itemId":"ITEM-XFER","consumedWeightKg":100,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-FULL-A';
  `);
  const fullBAfter = await db.query(`SELECT order_id, status, available_weight_kg, net_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-FULL-R1-BAL'`);
  assert.deepEqual(fullBAfter.rows, fullBBefore.rows);
  const fullALedger = await db.query(`
    SELECT consumed_kg, balance_kg FROM public.inventory_ledger_entries
    WHERE production_record_id = 'PR-ORD-FULL-A' AND entry_kind = 'issue' AND barcode = 'RM-FULL-R1'
  `);
  assert.equal(Number(fullALedger.rows[0].consumed_kg), 100);
  assert.equal(Number(fullALedger.rows[0].balance_kg), 0);

  // 20261209120000 Test (b): A edits after B consumed the -BAL -> raises exact message, 0 new rows in inventory_ledger_entries, inventory_rolls unchanged
  await db.exec(`
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-PART-A', 'ORD-PART-A', 'Consumed Edit Creator A', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-CONS-R1","itemId":"ITEM-XFER","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-PART-B', 'ORD-PART-B', 'Consumed Edit User B', 'Filled by Plant Manager',
      '[{"barcodeId":"RM-CONS-R1-BAL","itemId":"ITEM-XFER","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);
  const ledgerSnapshotBefore = await db.query(`
    SELECT id, entry_kind, barcode, order_id, consumed_kg, balance_kg, qty_kg
    FROM public.inventory_ledger_entries ORDER BY id
  `);
  const rollsSnapshotBefore = await db.query(`
    SELECT barcode_id, order_id, status, available_weight_kg, net_weight_kg
    FROM public.inventory_rolls ORDER BY barcode_id
  `);
  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET input_rolls_list = '[{"barcodeId":"RM-CONS-R1","itemId":"ITEM-XFER","consumedWeightKg":50,"initialWeightKg":100}]'::jsonb
      WHERE id = 'PR-ORD-PART-A'
    `),
    (err) => err?.message === 'Balance roll RM-CONS-R1-BAL was already used by order ORD-PART-B; use Admin Correct Entry to change this consumption.'
  );
  const ledgerSnapshotAfter = await db.query(`
    SELECT id, entry_kind, barcode, order_id, consumed_kg, balance_kg, qty_kg
    FROM public.inventory_ledger_entries ORDER BY id
  `);
  const rollsSnapshotAfter = await db.query(`
    SELECT barcode_id, order_id, status, available_weight_kg, net_weight_kg
    FROM public.inventory_rolls ORDER BY barcode_id
  `);
  assert.deepEqual(ledgerSnapshotAfter.rows, ledgerSnapshotBefore.rows);
  assert.deepEqual(rollsSnapshotAfter.rows, rollsSnapshotBefore.rows);

  // 20261209120000 Test (c): A edits while A still owns its own -BAL -> works as before
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-PART-R1","itemId":"ITEM-PART","consumedWeightKg":180,"initialWeightKg":254.23}]'::jsonb
    WHERE id = 'PR-ORD-PART';
  `);
  partBal = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-PART-R1-BAL'`);
  assert.equal(partBal.rows[0].order_id, 'ORD-PART');
  assert.equal(partBal.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(partBal.rows[0].available_weight_kg), 74.23);

  // 20261209120000 Test (d): A partial to full on its own roll -> marks it Consumed as before
  await db.exec(`
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-PART-R1","itemId":"ITEM-PART","consumedWeightKg":254.23,"initialWeightKg":254.23}]'::jsonb
    WHERE id = 'PR-ORD-PART';
  `);
  partBal = await db.query(`SELECT order_id, status, available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-PART-R1-BAL'`);
  assert.equal(partBal.rows[0].status, 'Consumed');
  assert.equal(Number(partBal.rows[0].available_weight_kg), 0);

  await db.close();
});
