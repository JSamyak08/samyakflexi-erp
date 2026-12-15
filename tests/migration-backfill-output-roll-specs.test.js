import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const migrationsDir = new URL('../supabase/migrations/', import.meta.url);
const migrationFiles = fs.readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();

const backfillSql = fs.readFileSync(
  new URL('../supabase/migrations/20261209110000_backfill_output_roll_specs.sql', import.meta.url),
  'utf8'
);
const dryRunSql = fs.readFileSync(
  new URL('../supabase/manual/20261209110000_backfill_output_roll_specs_dry_run.sql', import.meta.url),
  'utf8'
);

async function createRealSchemaDb({ upToInclusive = '20261209100000' } = {}) {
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

test('backfill SQL has no transaction/trigger disable wrappers, requires 20261209090000, and dry run uses pg_temp ending with SELECT', () => {
  assert.doesNotMatch(backfillSql, /eamstsaqkbeiywfaanhi/);
  assert.doesNotMatch(backfillSql, /DROP\s+(TABLE|TRIGGER|VIEW)/i);
  assert.doesNotMatch(backfillSql, /^\s*(BEGIN|COMMIT);/im);
  assert.doesNotMatch(backfillSql, /DISABLE\s+TRIGGER/i);
  assert.doesNotMatch(backfillSql, /ENABLE\s+TRIGGER/i);
  assert.match(backfillSql, /Apply 20261209090000_stop_bal_roll_rehome first/);
  assert.match(backfillSql, /\^\(printing\|printed\|print run\|rotogravure\)/);
  assert.match(backfillSql, /\^SFG-PRN-/);
  assert.match(backfillSql, /DROP FUNCTION IF EXISTS private\.fill_output_roll_specs/);
  assert.doesNotMatch(backfillSql, /print_width_mm/);
  assert.doesNotMatch(dryRunSql, /print_width_mm/);
  assert.match(backfillSql, /ORDER BY s\.created_at DESC NULLS LAST/);
  assert.match(backfillSql, /ORDER BY i\.inward_datetime DESC NULLS LAST/);
  assert.match(backfillSql, /to_char\(v_inward AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS\.MS"Z"'\)/);
  assert.match(backfillSql, /UPDATE public\.production_records/);
  assert.doesNotMatch(backfillSql, /UPDATE public\.(sfg_goods|inventory_rolls|orders)/);

  assert.doesNotMatch(dryRunSql, /UPDATE\s+public/i);
  assert.doesNotMatch(dryRunSql, /^\s*(BEGIN|ROLLBACK);/im);
  assert.match(dryRunSql, /CREATE OR REPLACE FUNCTION pg_temp\.fill_output_roll_specs/);
  assert.match(dryRunSql, /pg_temp\.fill_output_roll_specs\(/);
  assert.match(dryRunSql, /ORDER BY spec_rows\.id, listed\.array_name, listed\.ordinality;\s*$/);
});

test('backfill guard raises when 20261209090000_stop_bal_roll_rehome has not been applied', async () => {
  const db = await createRealSchemaDb({ upToInclusive: '20261208120000' });
  await assert.rejects(
    () => db.exec(backfillSql),
    (err) => /Apply 20261209090000_stop_bal_roll_rehome first/.test(String(err?.message))
  );
  await db.close();
});

test('real schema through 20261209100000: backfill runs without trigger disable, handles 209/216/unknown stages, and dry run returns preview last', async () => {
  const db = await createRealSchemaDb({ upToInclusive: '20261209100000' });

  await db.exec(`
    INSERT INTO public.orders (id, job_name, client_name, order_qty_kg, status) VALUES
      ('ORD-2026-209', 'Job 209 (PET 12 / METPET 12 / NGP 30)', 'Test Client', 1000, 'In Production'),
      ('ORD-2026-216', 'Job 216 (PET 12 / NGP 55)', 'Test Client', 800, 'In Production'),
      ('ORD-2026-232', 'Backfill Job 232', 'Test Client', 1000, 'In Production'),
      ('ORD-2026-255', 'Later Job 255', 'Test Client', 500, 'In Production'),
      ('ORD-2026-290', 'Peas 400gm', 'Test Client', 1000, 'In Production'),
      ('ORD-2026-291', 'Surface Job', 'Test Client', 500, 'In Production');

    INSERT INTO public.sfg_goods (id, sfg_batch_code, sfg_type, order_id, job_name, film_type, micron, width_mm, created_at) VALUES
      ('10000000-0000-0000-0000-000000000001', 'SFG-BC-ORD2026290-1111', 'Lamination - First Pass', 'ORD-2026-290', 'Peas 400gm', 'PET', 12, 610, '2026-12-01T08:00:00Z'),
      ('10000000-0000-0000-0000-000000000002', 'FG-BC-ORD2026290-2222', 'Laminated Rolls (Second Pass)', 'ORD-2026-290', 'Peas 400gm', 'METPET', 12, 520, '2026-12-02T09:00:00Z'),
      ('10000000-0000-0000-0000-000000000003', 'SFG-BC-PRINT-1', 'Printed Rolls', 'ORD-2026-290', 'Peas 400gm', 'PET', 12, 610, '2026-11-20T04:00:00Z'),
      ('10000000-0000-0000-0000-000000000209', 'SFG-LAM-209-BLANK', 'Lamination (Pass 1)', 'ORD-2026-209', 'Job 209', 'PET', 12, 955, '2026-12-03T10:00:00Z');

    -- Include explicit real 'barcode' column value + reused -BAL roll owned by ORD-2026-255
    INSERT INTO public.inventory_rolls (
      barcode_id, barcode, roll_type, item_name, category, order_id, job_name,
      film_type, micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg,
      inward_datetime, status, sfg_type
    ) VALUES
      ('RM-BC-SIL/GRN/26-27/166-L2-R1-BAL', 'RM-BC-SIL/GRN/26-27/166-L2-R1-BAL', 'RAW_MATERIAL', 'Film - Remaining Balance Roll', 'Raw Material (RM)', 'ORD-2026-255', 'Later Job 255', 'PET', 12, 800, 0, 0, 0, '2026-11-18T10:00:00Z', 'Issued to Printing', NULL),
      ('SFG-BC-ORD2026290-1111', 'SFG-BC-ORD2026290-1111', 'SEMI_FINISHED_GOODS', 'Lam SFG', 'Semi-Finished Goods (SFG)', 'ORD-2026-290', 'Peas 400gm', 'BOPP', 15, 700, 20, 0, 20, '2026-12-01T08:30:00Z', 'Fully Consumed', 'Lamination - First Pass'),
      ('SFG-BC-PRINT-1', 'SFG-BC-PRINT-1', 'SEMI_FINISHED_GOODS', 'Printed SFG', 'Semi-Finished Goods (SFG)', 'ORD-2026-290', 'Peas 400gm', 'LDPE', 20, 800, 40, 0, 40, '2026-11-20T04:15:00Z', 'Fully Consumed', 'Printed Rolls'),
      ('FG-BC-ORD2026290-2222', 'FG-BC-ORD2026290-2222', 'FG', 'Laminated FG', 'Finished Goods (FG)', 'ORD-2026-290', 'Peas 400gm', 'CPP', 30, 400, 10, 10, 10, '2026-12-02T09:30:00Z', 'Ready for Dispatch', 'Laminated Rolls (Second Pass)'),
      ('FG-SLT-STOCK-WIDTH', 'FG-SLT-STOCK-WIDTH', 'FG', 'Slit FG', 'Finished Goods (FG)', 'ORD-2026-216', 'Job 216 (PET 12 / NGP 55)', 'NGP', 55, 375, 18, 18, 18, '2026-12-04T09:00:00Z', 'Ready for Dispatch', 'Slitting & Rewinding');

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

  // Insert test records with ledger trigger disabled ONLY during seed setup of historical PR-ORD-2026-232 row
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
      'REC-209',
      'ORD-2026-209',
      'Job 209 (PET 12 / METPET 12 / NGP 30)',
      'Filled by Plant Manager',
      'PET',
      12,
      955,
      '[]'::jsonb,
      '{
        "outputRolls": [
          {"rollNo":"Roll #1","barcodeId":"SFG-LAM-209-1","stage":"Lamination (Pass 1)","netWeightKg":30},
          {"rollNo":"Roll #2","barcodeId":"FG-SLT-209-1","rollType":"FG","stage":"Slitting & Rewinding","netWeightKg":28},
          {"rollNo":"Roll #3","barcodeId":"SFG-LAM-209-BLANK","netWeightKg":25}
        ]
      }'::jsonb
    ),
    (
      'REC-216',
      'ORD-2026-216',
      'Job 216 (PET 12 / NGP 55)',
      'Filled by Plant Manager',
      'PET',
      12,
      750,
      '[]'::jsonb,
      '{
        "outputRolls": [
          {"rollNo":"Roll #1","barcodeId":"FG-SLT-216-1","rollType":"FG","stage":"Slitting & Rewinding","netWeightKg":22,"widthMm":375},
          {"rollNo":"Roll #2","barcodeId":"FG-SLT-STOCK-WIDTH","rollType":"FG","stage":"Slitting & Rewinding","netWeightKg":18}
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
          {"barcodeId": "SFG-PRN-PRINT-ONLY", "rollNo": "Roll #1", "netWeightKg": 9},
          {"barcodeId": "SFG-BC-NO-STOCK", "rollNo": "Roll #2", "netWeightKg": 7},
          {"barcodeId": "SFG-STAGE-UPPER", "rollNo": "Roll #3", "stage": "PRINTING ", "netWeightKg": 8},
          {"barcodeId": "SFG-STAGE-RUN", "rollNo": "Roll #4", "stage": "Print Run", "netWeightKg": 8},
          {"barcodeId": "SFG-PRN-TEXT-WIDTH", "rollNo": "Roll #5", "widthMm": "800 mm", "micron": 0, "netWeightKg": 6}
        ]
      }'::jsonb
    );
    ALTER TABLE public.production_records ENABLE TRIGGER production_record_roll_ledger;
  `);

  // Dry run's LAST result must be the preview rows (no trailing ROLLBACK swallowing results)
  const dryResults = await db.exec(dryRunSql);
  const lastRes = dryResults[dryResults.length - 1];
  assert.ok(lastRes?.fields?.some((f) => f.name === 'roll_no_after'));
  assert.ok(lastRes.rows.length >= 6);

  const rollsBefore = await db.query(`SELECT barcode_id, order_id, status, available_weight_kg, film_type FROM public.inventory_rolls ORDER BY barcode_id`);
  const ledgerBefore = await db.query(`SELECT id, qty_kg, barcode, order_id, stage FROM public.inventory_ledger_entries ORDER BY id`);
  const excBefore = await db.query(`SELECT id, status FROM public.roll_consumption_exceptions ORDER BY id`);

  // Apply 20261209110000_backfill_output_roll_specs.sql with NO trigger disable
  await db.exec(backfillSql);

  const helperAfter = await db.query(`SELECT to_regprocedure('private.fill_output_roll_specs(jsonb,text,numeric)') AS fn`);
  assert.equal(helperAfter.rows[0].fn, null);

  // inventory_rolls, inventory_ledger_entries, roll_consumption_exceptions must be untouched
  assert.deepEqual((await db.query(`SELECT barcode_id, order_id, status, available_weight_kg, film_type FROM public.inventory_rolls ORDER BY barcode_id`)).rows, rollsBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, qty_kg, barcode, order_id, stage FROM public.inventory_ledger_entries ORDER BY id`)).rows, ledgerBefore.rows);
  assert.deepEqual((await db.query(`SELECT id, status FROM public.roll_consumption_exceptions ORDER BY id`)).rows, excBefore.rows);

  // ORD-2026-209-shaped non-printing laminated, slit, and blank-stage SFG-LAM rolls keep specs blank
  const rec209 = (await db.query(`SELECT process_logs -> 'outputRolls' AS rolls FROM public.production_records WHERE id = 'REC-209'`)).rows[0].rolls;
  for (const r of rec209) {
    assert.equal(r.filmType, undefined);
    assert.equal(r.micron, undefined);
    assert.equal(r.widthMm, undefined);
  }
  assert.equal(rec209[2].inwardDatetime, '2026-12-03T10:00:00.000Z');

  // ORD-2026-216-shaped slit rolls: saved width 375 stays, blank width fills from inventory_rolls (375), filmType/micron blank
  const rec216All = (await db.query(`SELECT process_logs -> 'outputRolls' AS rolls FROM public.production_records WHERE id = 'REC-216'`)).rows[0].rolls;
  assert.equal(rec216All[0].filmType, undefined);
  assert.equal(rec216All[0].micron, undefined);
  assert.equal(Number(rec216All[0].widthMm), 375);
  assert.equal(rec216All[1].filmType, undefined);
  assert.equal(rec216All[1].micron, undefined);
  assert.equal(Number(rec216All[1].widthMm), 375);

  // BO: dry run fills ONLY blank non-printing widths from inventory_rolls (never sfg_goods, never overwriting saved widths)
  const dryWidthFilled = lastRes.rows.filter((row) => row.width_before !== row.width_after);
  assert.equal(dryWidthFilled.length, 3);
  assert.ok(dryWidthFilled.some((row) => row.barcode === 'FG-SLT-STOCK-WIDTH' && String(row.width_after) === '375'));
  assert.ok(!dryWidthFilled.some((row) => row.barcode === 'SFG-LAM-209-BLANK'));
  assert.ok(!dryWidthFilled.some((row) => row.barcode === 'SFG-PRN-TEXT-WIDTH'));

  // Non-printing lamination SFG and laminated FG in REC-290 keep filmType/micron unchanged; widthMm fills from inventory_rolls only
  const rec290 = await db.query(`SELECT process_logs FROM public.production_records WHERE id = 'REC-290'`);
  const lamRoll = rec290.rows[0].process_logs.outputRolls[0];
  assert.equal(lamRoll.rollNo, 3);
  assert.equal(lamRoll.filmType, undefined);
  assert.equal(lamRoll.micron, undefined);
  assert.equal(Number(lamRoll.widthMm), 700);
  assert.equal(lamRoll.inwardDatetime, '2026-12-01T08:30:00.000Z');

  const fgRoll = rec290.rows[0].process_logs.rollsBreakdown[0];
  assert.equal(fgRoll.rollNo, 8);
  assert.equal(fgRoll.unitNo, 8);
  assert.equal(fgRoll.filmType, 'Not recorded');
  assert.equal(fgRoll.micron, null);
  assert.equal(Number(fgRoll.widthMm), 400);
  assert.equal(fgRoll.inwardDatetime, '2026-12-02T09:30:00.000Z');

  // AC: Printing rolls fill filmType & micron only; missing widthMm is NEVER filled from record/stock (shows Not recorded)
  const rec232Print = (await db.query(`SELECT process_logs -> 'outputRolls' -> 0 AS r FROM public.production_records WHERE id = 'PR-ORD-2026-232'`)).rows[0].r;
  assert.equal(rec232Print.rollNo, 1);
  assert.equal(rec232Print.filmType, 'PET');
  assert.equal(Number(rec232Print.micron), 12);
  assert.equal(rec232Print.widthMm, undefined);
  assert.equal(rec232Print.inwardDatetime, '2026-11-20T04:15:00.000Z');

  const printOnly = (await db.query(`SELECT process_logs -> 'outputRolls' AS rolls FROM public.production_records WHERE id = 'REC-PRINT-ONLY'`)).rows[0].rolls;
  assert.equal(printOnly[0].barcodeId, 'SFG-PRN-PRINT-ONLY');
  assert.equal(printOnly[0].filmType, 'NYLON');
  assert.equal(Number(printOnly[0].micron), 15);
  assert.equal(printOnly[0].widthMm, undefined);
  assert.equal(printOnly[0].rollNo, 1);

  assert.equal(printOnly[1].barcodeId, 'SFG-BC-NO-STOCK');
  assert.equal(printOnly[1].filmType, undefined);
  assert.equal(printOnly[1].micron, undefined);
  assert.equal(printOnly[1].widthMm, undefined);
  assert.equal(printOnly[1].rollNo, 2);

  assert.equal(printOnly[2].barcodeId, 'SFG-STAGE-UPPER');
  assert.equal(printOnly[2].filmType, 'NYLON');
  assert.equal(printOnly[3].barcodeId, 'SFG-STAGE-RUN');
  assert.equal(printOnly[3].filmType, 'NYLON');
  assert.equal(printOnly[4].barcodeId, 'SFG-PRN-TEXT-WIDTH');
  assert.equal(printOnly[4].widthMm, '800 mm');
  assert.equal(printOnly[4].micron, 0);
  assert.equal(printOnly[4].filmType, 'NYLON');

  // Output-roll-only save on PR-ORD-2026-232 leaves ledger untouched
  await db.exec(`
    UPDATE public.production_records
    SET process_logs = jsonb_set(process_logs, '{outputRolls,0,filmType}', '"BOPP"'::jsonb, true)
    WHERE id = 'PR-ORD-2026-232';
  `);
  const dryAfter = await db.exec(dryRunSql);
  const lastAfter = dryAfter[dryAfter.length - 1];
  assert.equal(lastAfter.rows.length, 0);

  await db.close();
});
