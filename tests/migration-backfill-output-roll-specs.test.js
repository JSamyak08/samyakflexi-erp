import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const migrationsDir = new URL('../supabase/migrations/', import.meta.url);
const migrationFiles = fs.readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();

const backfillSql = fs.readFileSync(
  new URL('../supabase/migrations/20261208143000_backfill_output_roll_specs.sql', import.meta.url),
  'utf8'
);
const trgLedgerSql = fs.readFileSync(
  new URL('../supabase/migrations/20261208144000_trg_production_record_roll_ledger_sfg_only.sql', import.meta.url),
  'utf8'
);
const dryRunSql = fs.readFileSync(
  new URL('../supabase/manual/20261208143000_backfill_output_roll_specs_dry_run.sql', import.meta.url),
  'utf8'
);

async function createRealSchemaDb({ upToInclusive = '20261208120000' } = {}) {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE SCHEMA IF NOT EXISTS storage;
    CREATE ROLE anon NOINHERIT;
    CREATE ROLE authenticated NOINHERIT;
    CREATE ROLE service_role NOINHERIT;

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
  `);

  for (const name of migrationFiles) {
    const stamp = name.slice(0, 14);
    if (stamp > upToInclusive) continue;
    const sql = fs.readFileSync(new URL(name, migrationsDir), 'utf8');
    await db.exec(sql);
  }
  return db;
}

test('backfill SQL safety guards, helper cleanup, non-printing skip, trigger disable, and self-contained dry run', () => {
  assert.doesNotMatch(backfillSql, /eamstsaqkbeiywfaanhi/);
  assert.doesNotMatch(backfillSql, /DROP\s+(TABLE|TRIGGER|VIEW)/i);
  assert.match(backfillSql, /ALTER TABLE public\.production_records DISABLE TRIGGER production_record_roll_ledger/);
  assert.match(backfillSql, /ALTER TABLE public\.production_records ENABLE TRIGGER production_record_roll_ledger/);
  assert.match(backfillSql, /DROP FUNCTION IF EXISTS private\.fill_output_roll_specs/);
  assert.match(backfillSql, /ORDER BY s\.created_at DESC NULLS LAST/);
  assert.match(backfillSql, /ORDER BY i\.inward_datetime DESC NULLS LAST/);
  assert.match(backfillSql, /to_char\(v_inward AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS\.MS"Z"'\)/);
  assert.match(backfillSql, /UPDATE public\.production_records/);
  assert.doesNotMatch(backfillSql, /UPDATE public\.(sfg_goods|inventory_rolls|orders)/);
  assert.doesNotMatch(dryRunSql, /UPDATE\s+public/i);
  assert.match(dryRunSql, /^\s*BEGIN;/m);
  assert.match(dryRunSql, /ROLLBACK;\s*$/m);
  assert.match(dryRunSql, /fill_output_roll_specs/);
  assert.match(trgLedgerSql, /OLD\.process_logs -> 'sfgConsumptions'\).*IS NOT DISTINCT FROM.*NEW\.process_logs -> 'sfgConsumptions'/);
});

test('real schema (baseline + all migrations incl. 20261208120000): backfill handles barcode col, reused -BAL roll, laminated FG roll, and leaves ledger/inventory untouched', async () => {
  const db = await createRealSchemaDb({ upToInclusive: '20261208120000' });

  await db.exec(`
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-2026-232', 'Backfill Job 232', 'Test Client', 1000, 'In Production'),
      ('ORD-2026-255', 'Later Job 255', 'Test Client', 500, 'In Production'),
      ('ORD-2026-290', 'Peas 400gm', 'Test Client', 1000, 'In Production'),
      ('ORD-2026-291', 'Surface Job', 'Test Client', 500, 'In Production');

    INSERT INTO public.sfg_goods (id, sfg_batch_code, sfg_type, order_id, job_name, film_type, micron, width_mm, created_at) VALUES
      ('10000000-0000-0000-0000-000000000001', 'SFG-BC-ORD2026290-1111', 'Lamination - First Pass', 'ORD-2026-290', 'Peas 400gm', 'PET', 12, 610, '2026-12-01T08:00:00Z'),
      ('10000000-0000-0000-0000-000000000002', 'FG-BC-ORD2026290-2222', 'Laminated Rolls (Second Pass)', 'ORD-2026-290', 'Peas 400gm', 'METPET', 12, 520, '2026-12-02T09:00:00Z'),
      ('10000000-0000-0000-0000-000000000003', 'SFG-BC-PRINT-1', 'Printed Rolls', 'ORD-2026-290', 'Peas 400gm', 'PET', 12, 610, '2026-11-20T04:00:00Z');

    -- Include explicit real 'barcode' column value + reused -BAL roll owned by ORD-2026-255
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_name, category, order_id, job_name,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg,
      inward_datetime, status, sfg_type
    ) VALUES
      ('RM-BC-SIL/GRN/26-27/166-L2-R1-BAL', 'RM-BC-SIL/GRN/26-27/166-L2-R1-BAL', 'RAW_MATERIAL', 'Film - Remaining Balance Roll', 'Raw Material (RM)', 'ORD-2026-255', 'Later Job 255', 'PET', 12, 800, 0, 0, 0, '2026-11-18T10:00:00Z', 'Issued to Printing', NULL),
      ('SFG-BC-ORD2026290-1111', 'SFG-BC-ORD2026290-1111', 'SEMI_FINISHED_GOODS', 'Lam SFG', 'Semi-Finished Goods (SFG)', 'ORD-2026-290', 'Peas 400gm', 'BOPP', 15, 700, 20, 0, 20, '2026-12-01T08:30:00Z', 'Fully Consumed', 'Lamination - First Pass'),
      ('SFG-BC-PRINT-1', 'SFG-BC-PRINT-1', 'SEMI_FINISHED_GOODS', 'Printed SFG', 'Semi-Finished Goods (SFG)', 'ORD-2026-290', 'Peas 400gm', 'LDPE', 20, 800, 40, 0, 40, '2026-11-20T04:15:00Z', 'Fully Consumed', 'Printed Rolls'),
      ('FG-BC-ORD2026290-2222', 'FG-BC-ORD2026290-2222', 'FG', 'Laminated FG', 'Finished Goods (FG)', 'ORD-2026-290', 'Peas 400gm', 'CPP', 30, 400, 10, 10, 10, '2026-12-02T09:30:00Z', 'Ready for Dispatch', 'Laminated Rolls (Second Pass)');

    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, stage, barcode, order_id, production_record_id, qty_kg
    ) VALUES (
      'LED-KEEP-1', 'issue', 'ord:ORD-2026-232', 'Printing', 'RM-BC-SIL/GRN/26-27/166-L2-R1-BAL', 'ORD-2026-232', 'PR-ORD-2026-232', 50
    );

    INSERT INTO public.roll_consumption_exceptions (
      id, production_record_id, order_id, barcode, line_key, status, reason
    ) VALUES (
      'EXC-KEEP-1', 'PR-ORD-2026-232', 'ORD-2026-232', 'RM-BC-SIL/GRN/26-27/166-L2-R1-BAL', 'line-232', 'open', 'Test exception row'
    );
  `);

  // Insert PR-ORD-2026-232 referencing reused -BAL roll (with ledger trigger disabled during seed)
  await db.exec(`
    ALTER TABLE public.production_records DISABLE TRIGGER production_record_roll_ledger;
    INSERT INTO public.production_records (id, order_id, job_name, status, print_film_type, print_micron, print_width_mm, input_rolls_list, process_logs) VALUES
    (
      'PR-ORD-2026-232',
      'ORD-2026-232',
      'Backfill Job 232',
      'Filled by Plant Manager',
      'PET',
      12,
      800,
      '[{"barcodeId":"RM-BC-SIL/GRN/26-27/166-L2-R1-BAL","consumedWeightKg":40,"initialWeightKg":100,"balanceLeftKg":60}]'::jsonb,
      '{
        "sfgConsumptions": [{"id":"cons-232","barcodeId":"RM-BC-SIL/GRN/26-27/166-L2-R1-BAL"}],
        "outputRolls": [
          {"rollNo":"Roll #1","barcodeId":"SFG-BC-PRINT-1","netWeightKg":40,"stage":"Printing","status":"In Stock"}
        ]
      }'::jsonb
    ),
    (
      'REC-290',
      'ORD-2026-290',
      'Peas 400gm',
      'Filled by Plant Manager',
      NULL,
      NULL,
      NULL,
      '[]'::jsonb,
      '{
        "printFilmType": "PET",
        "printMicron": 12,
        "printWidthMm": 610,
        "sfgConsumptions": [{"id": "keep-me"}],
        "outputRolls": [
          {
            "rollNo": "Roll #Roll #3",
            "barcodeId": "sfg-bc-ord2026290-1111",
            "netWeightKg": 20,
            "stage": "Lamination (Pass 1)",
            "status": "In Stock (SFG)"
          },
          {
            "rollNo": 1,
            "barcodeId": "SFG-BC-PRINT-1",
            "filmType": "PET",
            "micron": 12,
            "widthMm": 610,
            "netWeightKg": 40,
            "stage": "Printing",
            "status": "In Stock"
          },
          {
            "rollNo": "Roll #4",
            "barcodeId": "SFG-BC-ZERO",
            "micron": 0,
            "widthMm": 0,
            "filmType": "BOPP",
            "netWeightKg": 5
          }
        ],
        "rollsBreakdown": [
          {
            "rollNo": "Roll #8",
            "unitNo": "Roll #Roll #8",
            "barcodeId": "FG-BC-ORD2026290-2222",
            "rollType": "FG",
            "filmType": "Not recorded",
            "micron": null,
            "netWeightKg": 10,
            "status": "Ready for Dispatch"
          }
        ]
      }'::jsonb
    ),
    (
      'REC-PRINT-ONLY',
      'ORD-2026-291',
      'Surface Job',
      'Filled by Plant Manager',
      'NYLON',
      15,
      800,
      '[]'::jsonb,
      '{
        "notes": "keep this note",
        "outputRolls": [
          {"barcodeId": "SFG-BC-NO-STOCK", "rollNo": "Roll #2", "netWeightKg": 7}
        ]
      }'::jsonb
    );
    ALTER TABLE public.production_records ENABLE TRIGGER production_record_roll_ledger;
  `);

  // Self-contained dry run must work BEFORE migration and leave no helper functions or updates behind
  const dryResults = await db.exec(dryRunSql);
  const selectRes = dryResults.find((res) => res?.fields?.some((f) => f.name === 'roll_no_after'));
  assert.ok(selectRes && selectRes.rows.length >= 4);
  const dryHelperAfter = await db.query(`SELECT to_regprocedure('private.fill_output_roll_specs(jsonb,text,numeric,numeric)') AS fn`);
  assert.equal(dryHelperAfter.rows[0].fn, null);

  const rollsBefore = await db.query(`SELECT barcode_id, order_id, status, available_weight_kg, film_type FROM public.inventory_rolls ORDER BY barcode_id`);
  const ledgerBefore = await db.query(`SELECT id, qty_kg, barcode, order_id, stage FROM public.inventory_ledger_entries ORDER BY id`);
  const excBefore = await db.query(`SELECT id, status FROM public.roll_consumption_exceptions ORDER BY id`);

  // Apply backfill + narrowed ledger trigger migration
  await db.exec(backfillSql);
  await db.exec(trgLedgerSql);

  // Trigger must be enabled again after migration and helper functions must be dropped
  const trgState = await db.query(`
    SELECT tgenabled FROM pg_trigger
    WHERE tgrelid = 'public.production_records'::regclass
      AND tgname = 'production_record_roll_ledger'
  `);
  assert.equal(trgState.rows[0].tgenabled, 'O');
  const helperAfter = await db.query(`SELECT to_regprocedure('private.fill_output_roll_specs(jsonb,text,numeric,numeric)') AS fn`);
  assert.equal(helperAfter.rows[0].fn, null);

  // inventory_rolls, inventory_ledger_entries, roll_consumption_exceptions must be untouched
  assert.deepEqual((await db.query(`SELECT barcode_id, order_id, status, available_weight_kg, film_type FROM public.inventory_rolls ORDER BY barcode_id`)).rows, rollsBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, qty_kg, barcode, order_id, stage FROM public.inventory_ledger_entries ORDER BY id`)).rows, ledgerBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, status FROM public.roll_consumption_exceptions ORDER BY id`)).rows, excBefore.rows);

  // Non-printing lamination SFG and laminated FG keep specs blank; only rollNo + UTC Z inwardDatetime filled
  const rec290 = await db.query(`SELECT process_logs FROM public.production_records WHERE id = 'REC-290'`);
  const lamRoll = rec290.rows[0].process_logs.outputRolls[0];
  assert.equal(lamRoll.rollNo, 3);
  assert.equal(lamRoll.filmType, undefined);
  assert.equal(lamRoll.micron, undefined);
  assert.equal(lamRoll.widthMm, undefined);
  assert.equal(lamRoll.inwardDatetime, '2026-12-01T08:30:00.000Z');

  const fgRoll = rec290.rows[0].process_logs.rollsBreakdown[0];
  assert.equal(fgRoll.rollNo, 8);
  assert.equal(fgRoll.unitNo, 8);
  assert.equal(fgRoll.filmType, 'Not recorded');
  assert.equal(fgRoll.micron, null);
  assert.equal(fgRoll.widthMm, undefined);
  assert.equal(fgRoll.inwardDatetime, '2026-12-02T09:30:00.000Z');

  // Printing rolls keep / fill filmType, micron, widthMm, and UTC Z inwardDatetime
  const rec232Print = (await db.query(`SELECT process_logs -> 'outputRolls' -> 0 AS r FROM public.production_records WHERE id = 'PR-ORD-2026-232'`)).rows[0].r;
  assert.equal(rec232Print.rollNo, 1);
  assert.equal(rec232Print.filmType, 'PET');
  assert.equal(Number(rec232Print.micron), 12);
  assert.equal(Number(rec232Print.widthMm), 610);
  assert.equal(rec232Print.inwardDatetime, '2026-11-20T04:15:00.000Z');

  const printOnly = (await db.query(`SELECT process_logs -> 'outputRolls' -> 0 AS r FROM public.production_records WHERE id = 'REC-PRINT-ONLY'`)).rows[0].r;
  assert.equal(printOnly.filmType, 'NYLON');
  assert.equal(Number(printOnly.micron), 15);
  assert.equal(Number(printOnly.widthMm), 800);
  assert.equal(printOnly.rollNo, 2);

  // Output-roll-only save on PR-ORD-2026-232 (leaving process_logs->'sfgConsumptions' unchanged) must NOT re-post ledger / fail 42501
  await db.exec(`
    UPDATE public.production_records
    SET process_logs = jsonb_set(process_logs, '{outputRolls,0,filmType}', '"BOPP"'::jsonb, true)
    WHERE id = 'PR-ORD-2026-232';
  `);
  const dryAfter = await db.exec(dryRunSql);
  const remaining = dryAfter.find((res) => res?.fields?.some((f) => f.name === 'roll_no_after'));
  assert.equal(remaining.rows.length, 0);

  await db.close();
});
