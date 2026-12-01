import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const resolveSql = fs.readFileSync(
  new URL('../supabase/migrations/20261130160000_correct_balance_roll_meters.sql', import.meta.url),
  'utf8'
);

const varianceSql = fs.readFileSync(
  new URL('../supabase/migrations/20261201100000_meters_mandatory_and_variance_flag.sql', import.meta.url),
  'utf8'
);

const manualScriptSql = fs.readFileSync(
  new URL('../supabase/manual/20261130_correct_balance_roll_rm_bc_213_l1_r2_bal.sql', import.meta.url),
  'utf8'
);

test('20261130160000 contains only private.resolve_print_balance_meters and zero hardcoded prod mutations', () => {
  assert.doesNotMatch(resolveSql, /printing_details/i);
  assert.doesNotMatch(resolveSql, /UPDATE\s+public\.inventory_rolls/i);
  assert.doesNotMatch(resolveSql, /rm-bc-sil/i);
  assert.match(resolveSql, /CREATE OR REPLACE FUNCTION private\.resolve_print_balance_meters/i);
});

test('20261130160000 resolve_print_balance_meters scales proportionally by weight and preserves manual overrides', async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE authenticated;
    CREATE ROLE anon;
    CREATE OR REPLACE FUNCTION private.print_patch_number(payload jsonb, key text)
    RETURNS numeric
    LANGUAGE plpgsql
    IMMUTABLE
    AS $$
    DECLARE
      raw text;
    BEGIN
      IF payload IS NULL OR jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN
        RETURN NULL;
      END IF;
      raw := btrim(coalesce(payload ->> key, ''));
      IF raw = '' THEN RETURN NULL; END IF;
      RETURN raw::numeric;
    EXCEPTION WHEN others THEN
      RETURN NULL;
    END;
    $$;
  `);
  await db.exec(resolveSql);

  const proportional = await db.query(
    `SELECT private.resolve_print_balance_meters($1::jsonb) AS balance`,
    [JSON.stringify({
      initialWeightKg: 191.40,
      consumedWeightKg: 54.00,
      lengthMetersBefore: 13073,
      metersRun: 6433
    })]
  );
  assert.equal(Number(proportional.rows[0].balance), 9385);

  const manual = await db.query(
    `SELECT private.resolve_print_balance_meters($1::jsonb) AS balance`,
    [JSON.stringify({
      initialWeightKg: 100,
      consumedWeightKg: 50,
      lengthMetersBefore: 1000,
      balanceLengthMeters: 525,
      isManualBalance: true
    })]
  );
  assert.equal(Number(manual.rows[0].balance), 525);

  const legacy = await db.query(
    `SELECT private.resolve_print_balance_meters($1::jsonb) AS balance`,
    [JSON.stringify({ balanceLengthMeters: 640 })]
  );
  assert.equal(Number(legacy.rows[0].balance), 640);

  const fallback = await db.query(
    `SELECT private.resolve_print_balance_meters($1::jsonb) AS balance`,
    [JSON.stringify({ lengthMetersBefore: 1000, metersRun: 350 })]
  );
  assert.equal(Number(fallback.rows[0].balance), 650);
  await db.close();
});

test('20261201100000 is idempotent and creates nullable variance & waste-meter columns', async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE TABLE public.production_records (id text PRIMARY KEY);
    CREATE TABLE public.system_settings (
      setting_key text PRIMARY KEY,
      setting_value text,
      updated_at timestamptz DEFAULT now()
    );
    CREATE OR REPLACE FUNCTION private.direct_slit_metres(p_kg numeric, p_width numeric, p_micron numeric, p_density numeric)
    RETURNS numeric LANGUAGE sql IMMUTABLE AS $$ SELECT 0::numeric $$;
  `);

  // Run twice to verify full idempotency
  await db.exec(varianceSql);
  await db.exec(varianceSql);

  const cols = await db.query(`
    SELECT column_name, data_type, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'production_records'
      AND column_name IN (
        'meters_variance',
        'printing_waste_meters',
        'lamination_waste_meters_l1',
        'lamination_waste_meters_l2',
        'slitting_waste_meters',
        'pouching_waste_meters'
      )
    ORDER BY column_name
  `);
  assert.equal(cols.rows.length, 6);
  for (const row of cols.rows) {
    assert.equal(row.is_nullable, 'YES');
    assert.equal(row.column_default, null);
  }

  const setting = await db.query(
    `SELECT setting_value FROM public.system_settings WHERE setting_key = 'meters_variance_tolerance_pct'`
  );
  assert.equal(setting.rows[0]?.setting_value, '8');
  await db.close();
});

test('manual roll fix script runs only preview by default, updates inventory_rolls + orders + sfg_goods when uncommented, and supports rollback', async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE public.inventory_rolls (
      barcode_id text PRIMARY KEY,
      net_weight_kg numeric,
      available_weight_kg numeric,
      length_meters numeric,
      order_id text,
      status text,
      inward_datetime timestamptz
    );
    CREATE TABLE public.orders (
      id text PRIMARY KEY,
      job_name text,
      job_details jsonb
    );
    CREATE TABLE public.sfg_goods (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      sfg_batch_code text,
      order_id text,
      notes text
    );
    INSERT INTO public.inventory_rolls (barcode_id, net_weight_kg, available_weight_kg, length_meters, order_id, status, inward_datetime)
    VALUES ('RM-BC-SIL/GRN/26-27/213-L1-R2-BAL', 137.40, 137.40, 6640, 'ORD-2026-228', 'In Stock (RM)', now());
    INSERT INTO public.orders (id, job_name, job_details)
    VALUES (
      'ORD-2026-228',
      'Prime Corn On The Cob 1kg',
      '{"inputRollsList":[{"barcodeId":"RM-BC-SIL/GRN/26-27/213-L1-R2","balanceLengthMeters":6640}]}'::jsonb
    );
    INSERT INTO public.sfg_goods (sfg_batch_code, order_id, notes)
    VALUES (
      'SFG-LOT-ORD-2026-228',
      'ORD-2026-228',
      '{"runBalanceRolls":[{"barcodeId":"RM-BC-SIL/GRN/26-27/213-L1-R2-BAL","lengthMeters":6640}]}'
    );
  `);

  // Running the file as-is must be read-only (PREVIEW only)
  await db.exec(manualScriptSql);
  const previewRoll = await db.query(
    `SELECT length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-BC-SIL/GRN/26-27/213-L1-R2-BAL'`
  );
  assert.equal(Number(previewRoll.rows[0].length_meters), 6640);

  // Uncomment Section 2 (APPLY)
  const applyMatch = manualScriptSql.match(/-- 2\. APPLY[\s\S]*?-- (=+\n)([\s\S]*?)-- =+\n-- 3\. ROLLBACK/);
  assert.ok(applyMatch, 'APPLY section missing');
  const applySql = applyMatch[2].replace(/^-- ?/gm, '');
  await db.exec(applySql);

  const rollAfter = await db.query(
    `SELECT length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-BC-SIL/GRN/26-27/213-L1-R2-BAL'`
  );
  assert.equal(Number(rollAfter.rows[0].length_meters), 9385);

  const orderAfter = await db.query(
    `SELECT job_details -> 'inputRollsList' -> 0 ->> 'balanceLengthMeters' AS bal FROM public.orders WHERE id = 'ORD-2026-228'`
  );
  assert.equal(Number(orderAfter.rows[0].bal), 9385);

  const sfgAfter = await db.query(
    `SELECT (notes::jsonb -> 'runBalanceRolls' -> 0 ->> 'lengthMeters') AS len FROM public.sfg_goods WHERE order_id = 'ORD-2026-228'`
  );
  assert.equal(Number(sfgAfter.rows[0].len), 9385);

  // Uncomment Section 3 (ROLLBACK)
  const rollbackMatch = manualScriptSql.match(/-- 3\. ROLLBACK[\s\S]*?-- =+\n([\s\S]*)$/);
  assert.ok(rollbackMatch, 'ROLLBACK section missing');
  const rollbackSql = rollbackMatch[1].replace(/^-- ?/gm, '');
  await db.exec(rollbackSql);

  const rollRollback = await db.query(
    `SELECT length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-BC-SIL/GRN/26-27/213-L1-R2-BAL'`
  );
  assert.equal(Number(rollRollback.rows[0].length_meters), 6640);
  const sfgRollback = await db.query(
    `SELECT (notes::jsonb -> 'runBalanceRolls' -> 0 ->> 'lengthMeters') AS len FROM public.sfg_goods WHERE order_id = 'ORD-2026-228'`
  );
  assert.equal(Number(sfgRollback.rows[0].len), 6640);

  await db.close();
});
