import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { derivedBalanceMeters } from '../src/utils/printRunMeters.js';

const holdBaseSql = fs.readFileSync(
  new URL('../supabase/migrations/20261111200000_hold_print_job.sql', import.meta.url),
  'utf8'
);

const migrationSql = fs.readFileSync(
  new URL('../supabase/migrations/20261202140000_print_run_subtraction_balance_meters.sql', import.meta.url),
  'utf8'
);

test('20261202140000 is pure function/trigger SQL with no hardcoded prod mutations', () => {
  assert.doesNotMatch(migrationSql, /rm-bc-sil/i);
  assert.doesNotMatch(migrationSql, /printing_details/i);
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION private\.resolve_print_balance_meters/i);
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION private\.stamp_balance_roll_length/i);
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.hold_print_run/i);
});

test('SQL resolve_print_balance_meters stays in 100% lockstep with JS derivedBalanceMeters', async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE authenticated;
    CREATE ROLE anon;
    CREATE TABLE public.orders (id text PRIMARY KEY);
    CREATE OR REPLACE FUNCTION private.print_patch_number(payload jsonb, key text)
    RETURNS numeric
    LANGUAGE plpgsql
    IMMUTABLE
    AS $$
    DECLARE raw text;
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
  await db.exec(migrationSql);

  const cases = [
    {
      label: '10,000 m start, 2,000 m run, 50 of 200 kg left -> 8,000 m (not 2,500)',
      roll: {
        initialWeightKg: 200,
        consumedWeightKg: 150,
        lengthMetersBefore: 10000,
        metersRun: 2000
      },
      expected: 8000
    },
    {
      label: 'typed balance and isManualBalance flag are ignored when lengthMetersBefore + metersRun exist',
      roll: {
        initialWeightKg: 200,
        consumedWeightKg: 150,
        lengthMetersBefore: 10000,
        metersRun: 2000,
        balanceLengthMeters: 2500,
        isManualBalance: true
      },
      expected: 8000
    },
    {
      label: 'typed manual balance without metersRun returns null',
      roll: {
        initialWeightKg: 200,
        consumedWeightKg: 150,
        balanceLengthMeters: 2500,
        isManualBalance: true
      },
      expected: null
    },
    {
      label: 'metersRun === lengthMetersBefore yields 0 (no -BAL roll)',
      roll: {
        initialWeightKg: 200,
        consumedWeightKg: 200,
        lengthMetersBefore: 10000,
        metersRun: 10000
      },
      expected: 0
    },
    {
      label: 'metersRun = 0 keeps full starting length',
      roll: {
        initialWeightKg: 200,
        consumedWeightKg: 50,
        lengthMetersBefore: 10000,
        metersRun: 0
      },
      expected: 10000
    },
    {
      label: 'metersRun > lengthMetersBefore returns null',
      roll: {
        initialWeightKg: 200,
        consumedWeightKg: 150,
        lengthMetersBefore: 10000,
        metersRun: 10001
      },
      expected: null
    },
    {
      label: 'negative metersRun returns null',
      roll: {
        lengthMetersBefore: 10000,
        metersRun: -1
      },
      expected: null
    },
    {
      label: 'missing starting length with metersRun returns null (no weight or film spec fallback)',
      roll: {
        filmType: 'PET',
        micron: 12,
        widthMm: 800,
        initialWeightKg: 200,
        consumedWeightKg: 150,
        metersRun: 2000
      },
      expected: null
    },
    {
      label: 'fractional subtraction rounds to whole meters',
      roll: {
        lengthMetersBefore: 10000.4,
        metersRun: 2000.1
      },
      expected: 8000
    },
    {
      label: 'legacy pre-PR-2 payload without metersRun or lengthMetersBefore preserves saved balance',
      roll: {
        balanceLengthMeters: 640
      },
      expected: 640
    }
  ];

  for (const { label, roll, expected } of cases) {
    const jsResult = derivedBalanceMeters(roll);
    const sqlRes = await db.query(
      `SELECT private.resolve_print_balance_meters($1::jsonb) AS balance`,
      [JSON.stringify(roll)]
    );
    const rawSql = sqlRes.rows[0].balance;
    const sqlResult = rawSql === null ? null : Number(rawSql);
    assert.equal(jsResult, expected, `JS mismatch for: ${label}`);
    assert.equal(sqlResult, jsResult, `SQL/JS mismatch for: ${label}`);
  }
});

test('stamp_balance_roll_length stamps 8,000 m onto -BAL roll and suppresses -BAL when balance is 0', async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE authenticated;
    CREATE ROLE anon;
    CREATE TABLE public.orders (id text PRIMARY KEY);
    CREATE OR REPLACE FUNCTION private.print_patch_number(payload jsonb, key text)
    RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $$
    DECLARE raw text;
    BEGIN
      IF payload IS NULL OR jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;
      raw := btrim(coalesce(payload ->> key, ''));
      IF raw = '' THEN RETURN NULL; END IF;
      RETURN raw::numeric;
    EXCEPTION WHEN others THEN RETURN NULL;
    END;
    $$;
    CREATE TABLE public.inventory_rolls (
      barcode_id text PRIMARY KEY,
      net_weight_kg numeric,
      available_weight_kg numeric,
      length_meters numeric,
      status text
    );
    CREATE TABLE public.inventory_ledger_entries (
      id text PRIMARY KEY,
      entry_kind text,
      scope_key text,
      barcode text,
      parent_barcode text,
      balance_barcode text,
      balance_kg numeric,
      print_payload jsonb,
      record_payload jsonb,
      updated_at timestamptz DEFAULT now()
    );
  `);
  await db.exec(migrationSql);

  // Case 1: 10,000 m start - 2,000 m run with 50/200 kg left -> -BAL roll gets 8,000 m
  await db.exec(`
    INSERT INTO public.inventory_rolls (barcode_id, net_weight_kg, available_weight_kg, status)
    VALUES ('RM-10K-BAL', 50, 50, 'In Stock (RM)');
    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, barcode, balance_barcode, balance_kg, print_payload
    ) VALUES (
      'issue:1', 'issue', 'ord:ORD-1', 'RM-10K', 'RM-10K-BAL', 50,
      '{"barcodeId":"RM-10K","initialWeightKg":200,"consumedWeightKg":150,"lengthMetersBefore":10000,"metersRun":2000}'::jsonb
    );
    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, barcode, parent_barcode, balance_barcode, balance_kg
    ) VALUES (
      'return:1', 'balance_receipt', 'ord:ORD-1', 'RM-10K-BAL', 'RM-10K', 'RM-10K-BAL', 50
    );
  `);
  const balRoll = await db.query(
    `SELECT length_meters, status FROM public.inventory_rolls WHERE barcode_id = 'RM-10K-BAL'`
  );
  assert.equal(Number(balRoll.rows[0].length_meters), 8000);
  assert.equal(balRoll.rows[0].status, 'In Stock (RM)');

  // Case 2: metersRun === lengthMetersBefore -> 0 m -> no -BAL roll created/kept
  await db.exec(`
    INSERT INTO public.inventory_rolls (barcode_id, net_weight_kg, available_weight_kg, length_meters, status)
    VALUES ('RM-ZERO-BAL', 0.1, 0.1, 10000, 'In Stock (RM)');
    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, barcode, balance_barcode, balance_kg, print_payload
    ) VALUES (
      'issue:2', 'issue', 'ord:ORD-2', 'RM-ZERO', 'RM-ZERO-BAL', 0.1,
      '{"barcodeId":"RM-ZERO","initialWeightKg":200,"consumedWeightKg":199.9,"lengthMetersBefore":10000,"metersRun":10000}'::jsonb
    );
    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, barcode, parent_barcode, balance_barcode, balance_kg
    ) VALUES (
      'return:2', 'balance_receipt', 'ord:ORD-2', 'RM-ZERO-BAL', 'RM-ZERO', 'RM-ZERO-BAL', 0.1
    );
  `);
  const zeroRoll = await db.query(
    `SELECT length_meters, net_weight_kg, available_weight_kg, status FROM public.inventory_rolls WHERE barcode_id = 'RM-ZERO-BAL'`
  );
  assert.equal(Number(zeroRoll.rows[0].length_meters), 0);
  assert.equal(Number(zeroRoll.rows[0].available_weight_kg), 0);
  assert.equal(zeroRoll.rows[0].status, 'Consumed');
  const zeroLedger = await db.query(
    `SELECT id FROM public.inventory_ledger_entries WHERE id = 'return:2'`
  );
  assert.equal(zeroLedger.rows.length, 0);
});

test('hold_print_run enforces subtraction meter validation rules and stamps -BAL length_meters', async () => {
  const OPERATOR = '11111111-1111-4111-8111-111111111111';
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE SCHEMA auth;
    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    CREATE TABLE public.users (
      id text PRIMARY KEY, role text, assigned_roles text[], auth_user_id uuid,
      active boolean DEFAULT true, status text DEFAULT 'Active', full_name text
    );
    CREATE TABLE public.role_permissions (role text PRIMARY KEY, permissions jsonb);
    CREATE TABLE public.orders (
      id text PRIMARY KEY, status text, close_mode text, job_name text, job_details jsonb,
      client_name text, order_qty_kg numeric, printing_status text,
      printing_start_time timestamptz, printing_end_time timestamptz,
      printing_duration_minutes numeric, printing_duration_formatted text,
      actual_meters_printed numeric, printed_output_kg numeric,
      ink_gsm_in_speed numeric, printing_notes text, machine_id text, job_master_id text
    );
    CREATE TABLE public.inventory_items (id text PRIMARY KEY, available_qty_kg numeric);
    CREATE TABLE public.inventory_rolls (
      barcode_id text PRIMARY KEY, roll_type text, item_id text, item_name text, category text,
      job_name text, order_id text, job_code text, client_name text, film_type text,
      micron numeric, width_mm numeric, net_weight_kg numeric, available_weight_kg numeric,
      gross_weight_kg numeric, tare_weight_kg numeric, length_meters numeric,
      status text, qc_status text, sfg_type text, location_bay text, machine_name text,
      operator_name text, shift text, inward_datetime timestamptz, production_date date, metadata jsonb
    );
    CREATE TABLE public.inventory_ledger_entries (
      id text PRIMARY KEY, entry_kind text, scope_key text, barcode text, parent_barcode text,
      order_id text, qty_kg numeric, consumed_kg numeric, balance_kg numeric,
      stock_item_id text, balance_barcode text, print_payload jsonb, record_payload jsonb,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.sfg_goods (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sfg_batch_code text UNIQUE, sfg_type text,
      order_id text, job_name text, job_code text, client_name text, film_type text,
      micron numeric, width_mm numeric, total_gross_kg numeric, gross_weight_kg numeric,
      tare_weight_kg numeric, total_net_kg numeric, consumed_kg numeric, available_kg numeric,
      total_meters numeric, rolls_count integer, machine_name text, operator_name text,
      shift text, storage_bay text, production_date date, status text, notes text, updated_at timestamptz
    );
    CREATE TABLE public.sfg_qc_hold_items (id text PRIMARY KEY, payload jsonb, updated_at timestamptz);
    CREATE TABLE public.custom_barcodes (id text PRIMARY KEY, payload jsonb);
    CREATE SCHEMA private;
    CREATE OR REPLACE FUNCTION private.app_roles()
    RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, auth AS $$
      SELECT ARRAY['Printing Operator']::text[];
    $$;
    CREATE OR REPLACE FUNCTION private.print_patch_number(p_obj jsonb, p_key text)
    RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $$
    DECLARE raw text;
    BEGIN
      IF p_obj IS NULL OR NOT (p_obj ? p_key) THEN RETURN NULL; END IF;
      raw := NULLIF(btrim(p_obj ->> p_key), '');
      IF raw IS NULL THEN RETURN NULL; END IF;
      RETURN raw::numeric;
    EXCEPTION WHEN others THEN RETURN NULL;
    END $$;
    CREATE OR REPLACE FUNCTION private.current_print_operator_name()
    RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT 'Ramesh' $$;
    CREATE OR REPLACE FUNCTION private.caller_can_print()
    RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
    CREATE OR REPLACE FUNCTION private.note_printed_barcode(p_barcode text, p_order_id text, p_label text, p_kind text)
    RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
    CREATE OR REPLACE FUNCTION public.order_is_manually_closed(p_close_mode text, p_job_details jsonb)
    RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT false $$;
    CREATE OR REPLACE FUNCTION public.order_print_run_is_active(p_status text, p_start timestamptz, p_end timestamptz)
    RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
      SELECT p_end IS NULL AND p_start IS NOT NULL
        AND lower(btrim(coalesce(p_status, ''))) NOT IN ('completed', 'cancelled', 'canceled')
    $$;
    CREATE OR REPLACE FUNCTION private.log_print_run_event(text, text, text, text, timestamptz, timestamptz, text)
    RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
    CREATE OR REPLACE FUNCTION private.sync_job_roll_issues(p_order_id text, p_record_id text, p_origin text)
    RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
    DECLARE
      order_row public.orders;
      roll jsonb;
      barcode text;
      consumed numeric;
      initial_kg numeric;
      balance_kg numeric;
      bal_code text;
      found jsonb := '[]'::jsonb;
    BEGIN
      SELECT * INTO order_row FROM public.orders WHERE id = p_order_id;
      FOR roll IN
        SELECT value FROM jsonb_array_elements(coalesce(order_row.job_details -> 'inputRollsList', '[]'::jsonb))
      LOOP
        barcode := btrim(coalesce(roll ->> 'barcodeId', roll ->> 'barcode', ''));
        consumed := COALESCE((roll ->> 'consumedWeightKg')::numeric, 0);
        initial_kg := COALESCE((roll ->> 'initialWeightKg')::numeric, consumed);
        IF barcode = '' OR consumed <= 0 THEN CONTINUE; END IF;
        INSERT INTO public.inventory_ledger_entries (
          id, entry_kind, scope_key, barcode, order_id, consumed_kg, qty_kg, print_payload
        ) VALUES (
          'roll-issue:ord:' || p_order_id || ':' || lower(barcode), 'issue', 'ord:' || p_order_id,
          barcode, p_order_id, consumed, consumed, roll
        )
        ON CONFLICT (id) DO UPDATE SET print_payload = EXCLUDED.print_payload;
        balance_kg := greatest(initial_kg - consumed, 0);
        IF balance_kg > 0 THEN
          bal_code := barcode || '-BAL';
          INSERT INTO public.inventory_rolls (
            barcode_id, roll_type, net_weight_kg, available_weight_kg, status
          ) VALUES (
            bal_code, 'RAW_MATERIAL', balance_kg, balance_kg, 'In Stock (RM)'
          )
          ON CONFLICT (barcode_id) DO UPDATE SET net_weight_kg = EXCLUDED.net_weight_kg, available_weight_kg = EXCLUDED.available_weight_kg;
          INSERT INTO public.inventory_ledger_entries (
            id, entry_kind, scope_key, barcode, parent_barcode, order_id, balance_kg, qty_kg, balance_barcode
          ) VALUES (
            'roll-return:ord:' || p_order_id || ':' || lower(barcode), 'balance_receipt', 'ord:' || p_order_id,
            bal_code, barcode, p_order_id, balance_kg, balance_kg, bal_code
          )
          ON CONFLICT (id) DO UPDATE SET balance_kg = EXCLUDED.balance_kg;
          found := found || jsonb_build_array(jsonb_build_object(
            'barcodeId', bal_code,
            'parentBarcodeId', barcode,
            'netWeightKg', balance_kg
          ));
        END IF;
      END LOOP;
      RETURN found;
    END $$;
  `);
  await db.exec(holdBaseSql);
  await db.exec(migrationSql);

  await db.query(
    `INSERT INTO public.role_permissions (role, permissions) VALUES ('Printing Operator', '{"printing_scheduler": true}'::jsonb)`
  );
  await db.query(
    `INSERT INTO public.users (id, role, auth_user_id, full_name) VALUES ('u-op', 'Printing Operator', $1::uuid, 'Ramesh')`,
    [OPERATOR]
  );
  await db.exec(`
    INSERT INTO public.orders (id, status, job_name, client_name, order_qty_kg, printing_status, printing_start_time, machine_id, job_details)
    VALUES ('ORD-SUB', 'In Production', 'Trial', 'Acme', 200, 'Printing', now() - interval '1 hour', 'M1', '{}'::jsonb);
  `);
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [OPERATOR]);

  const baseHold = (rollOverride) => JSON.stringify({
    holdReason: 'Machine Maintenance',
    printedUsable: true,
    actualMetersPrinted: 2000,
    printedOutputKg: 140,
    filmType: 'PET',
    inputRollsList: [{
      barcodeId: 'RM-H1',
      initialWeightKg: 200,
      consumedWeightKg: 150,
      ...rollOverride
    }]
  });

  // Reject missing starting length on leftover roll
  await assert.rejects(
    () => db.query(`SELECT public.hold_print_run('ORD-SUB', $1::jsonb)`, [baseHold({ metersRun: 2000 })]),
    /Starting length/i
  );

  // Reject typed balanceLengthMeters without metersRun
  await assert.rejects(
    () => db.query(`SELECT public.hold_print_run('ORD-SUB', $1::jsonb)`, [baseHold({ balanceLengthMeters: 8000 })]),
    /Starting length|meters run/i
  );

  // Reject missing metersRun when lengthMetersBefore IS known
  await assert.rejects(
    () => db.query(`SELECT public.hold_print_run('ORD-SUB', $1::jsonb)`, [baseHold({ lengthMetersBefore: 10000 })]),
    /Enter the meters run/i
  );

  // Reject overrun (metersRun > lengthMetersBefore)
  await assert.rejects(
    () => db.query(`SELECT public.hold_print_run('ORD-SUB', $1::jsonb)`, [baseHold({ lengthMetersBefore: 10000, metersRun: 10001 })]),
    /cannot exceed the starting length/i
  );

  // Reject negative metersRun
  await assert.rejects(
    () => db.query(`SELECT public.hold_print_run('ORD-SUB', $1::jsonb)`, [baseHold({ lengthMetersBefore: 10000, metersRun: -5 })]),
    /cannot be negative/i
  );

  // Accept valid 10,000 m start - 2,000 m run with 50/200 kg left -> stamps 8,000 m onto RM-H1-BAL
  await db.query(
    `SELECT public.hold_print_run('ORD-SUB', $1::jsonb)`,
    [baseHold({ lengthMetersBefore: 10000, metersRun: 2000, balanceLengthMeters: 2500, isManualBalance: true })]
  );
  const stamped = await db.query(
    `SELECT length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-H1-BAL'`
  );
  assert.equal(Number(stamped.rows[0].length_meters), 8000);
});
