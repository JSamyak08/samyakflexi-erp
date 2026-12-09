import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const migrationsDir = new URL('../supabase/migrations/', import.meta.url);
const migrationFiles = fs.readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();

const fixSql = fs.readFileSync(
  new URL('../supabase/migrations/20261208150000_realize_roll_issue_preserve_balance_owner.sql', import.meta.url),
  'utf8'
);

async function createDbBefore167() {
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
    if (name >= '20261208120000') continue;
    const sql = fs.readFileSync(new URL(name, migrationsDir), 'utf8');
    await db.exec(sql);
  }
  return db;
}

const pr167Sql = fs.readFileSync(
  new URL('../supabase/migrations/20261208120000_unique_print_barcodes_and_sfg_batch_gate.sql', import.meta.url),
  'utf8'
);

test('realize_roll_issue skips balance upsert when owned by another order or issued onward, allowing PR-ORD-2026-232 re-save while preserving RM-BC-SIL/GRN/26-27/166-L2-R1-BAL on ORD-2026-255', async () => {
  const db = await createDbBefore167();

  await db.exec(`
    INSERT INTO public.inventory (id, item_code, item_name, category, stock_qty_kg)
    VALUES
      ('ITEM-166', 'PET-12-800', 'PET 12 800', 'Raw Material (RM)', 500),
      ('ITEM-OWN', 'BOPP-20-700', 'BOPP 20 700', 'Raw Material (RM)', 500);

    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status)
    VALUES
      ('ORD-2026-232', 'Job 232', 'Client A', 1000, 'In Production'),
      ('ORD-2026-255', 'Job 255', 'Client B', 500, 'In Production'),
      ('ORD-OWN', 'Own Job', 'Client C', 500, 'In Production');

    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_id, item_name, category,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg,
      status
    ) VALUES
      ('RM-BC-SIL/GRN/26-27/166-L2-R1', 'RM-BC-SIL/GRN/26-27/166-L2-R1', 'RAW_MATERIAL', 'ITEM-166', 'PET 12 800', 'Raw Material (RM)', 'PET', 12, 800, 100, 100, 100, 'In Stock (RM)'),
      ('RM-OWN-R1', 'RM-OWN-R1', 'RAW_MATERIAL', 'ITEM-OWN', 'BOPP 20 700', 'Raw Material (RM)', 'BOPP', 20, 700, 100, 100, 100, 'In Stock (RM)');

    -- 1. First save PR-ORD-2026-232 with partial consumption (40/100) -> creates RM-BC-SIL/GRN/26-27/166-L2-R1-BAL (60 kg, ORD-2026-232, In Stock (RM))
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-2026-232',
      'ORD-2026-232',
      'Job 232',
      'Filled by Plant Manager',
      '[{"barcodeId":"RM-BC-SIL/GRN/26-27/166-L2-R1","itemId":"ITEM-166","consumedWeightKg":40,"initialWeightKg":100}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);

  const balCreated = await db.query(`
    SELECT order_id, status, available_weight_kg
    FROM public.inventory_rolls
    WHERE barcode_id = 'RM-BC-SIL/GRN/26-27/166-L2-R1-BAL'
  `);
  assert.equal(balCreated.rows[0].order_id, 'ORD-2026-232');
  assert.equal(balCreated.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(balCreated.rows[0].available_weight_kg), 60);

  // 2. Later order ORD-2026-255 consumes RM-BC-SIL/GRN/26-27/166-L2-R1-BAL -> moves to ORD-2026-255, Issued to Printing, 0 kg
  await db.exec(`
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list, process_logs
    ) VALUES (
      'PR-ORD-2026-255',
      'ORD-2026-255',
      'Job 255',
      'Filled by Plant Manager',
      '[{"barcodeId":"RM-BC-SIL/GRN/26-27/166-L2-R1-BAL","itemId":"ITEM-166","consumedWeightKg":60,"initialWeightKg":60}]'::jsonb,
      '{"outputRolls":[]}'::jsonb
    );
  `);

  const balMoved = await db.query(`
    SELECT order_id, status, available_weight_kg
    FROM public.inventory_rolls
    WHERE barcode_id = 'RM-BC-SIL/GRN/26-27/166-L2-R1-BAL'
  `);
  assert.equal(balMoved.rows[0].order_id, 'ORD-2026-255');
  assert.equal(balMoved.rows[0].status, 'Issued to Printing');
  assert.equal(Number(balMoved.rows[0].available_weight_kg), 0);

  // Apply #167 (20261208120000 inventory_rolls_reject_cross_order_reassign):
  // Before the urgent fix, re-saving PR-ORD-2026-232 fails 42501
  await db.exec(pr167Sql);
  await assert.rejects(
    () => db.query(`
      UPDATE public.production_records
      SET process_logs = jsonb_set(process_logs, '{note}', '"resave before fix"'::jsonb, true)
      WHERE id = 'PR-ORD-2026-232'
    `),
    (err) => err?.code === '42501' && /belongs to order ORD-2026-255/.test(err.message)
  );

  // 3. Apply the urgent migration
  await db.exec(fixSql);

  // 4. Re-saving PR-ORD-2026-232 now succeeds and leaves RM-BC-SIL/GRN/26-27/166-L2-R1-BAL on ORD-2026-255, Issued to Printing, 0 kg
  await db.query(`
    UPDATE public.production_records
    SET process_logs = jsonb_set(process_logs, '{note}', '"resave after fix"'::jsonb, true)
    WHERE id = 'PR-ORD-2026-232'
  `);

  const balAfter = await db.query(`
    SELECT order_id, status, available_weight_kg
    FROM public.inventory_rolls
    WHERE barcode_id = 'RM-BC-SIL/GRN/26-27/166-L2-R1-BAL'
  `);
  assert.equal(balAfter.rows[0].order_id, 'ORD-2026-255');
  assert.equal(balAfter.rows[0].status, 'Issued to Printing');
  assert.equal(Number(balAfter.rows[0].available_weight_kg), 0);

  // 5. Same-order unissued balance roll ('In Stock (RM)') STILL updates balance weight cleanly
  await db.exec(`
    INSERT INTO public.production_records (
      id, order_id, job_name, status, input_rolls_list
    ) VALUES (
      'PR-ORD-OWN',
      'ORD-OWN',
      'Own Job',
      'Filled by Plant Manager',
      '[{"barcodeId":"RM-OWN-R1","itemId":"ITEM-OWN","consumedWeightKg":30,"initialWeightKg":100}]'::jsonb
    );
    UPDATE public.production_records
    SET input_rolls_list = '[{"barcodeId":"RM-OWN-R1","itemId":"ITEM-OWN","consumedWeightKg":45,"initialWeightKg":100}]'::jsonb
    WHERE id = 'PR-ORD-OWN';
  `);
  const ownBal = await db.query(`
    SELECT order_id, status, available_weight_kg
    FROM public.inventory_rolls
    WHERE barcode_id = 'RM-OWN-R1-BAL'
  `);
  assert.equal(ownBal.rows[0].order_id, 'ORD-OWN');
  assert.equal(ownBal.rows[0].status, 'In Stock (RM)');
  assert.equal(Number(ownBal.rows[0].available_weight_kg), 55);

  await db.close();
});
