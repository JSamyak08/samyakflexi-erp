import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const migrationSql = fs.readFileSync(
  new URL('../supabase/migrations/20261208143000_backfill_output_roll_specs.sql', import.meta.url),
  'utf8'
);
const dryRunSql = fs.readFileSync(
  new URL('../supabase/manual/20261208143000_backfill_output_roll_specs_dry_run.sql', import.meta.url),
  'utf8'
);

function schemaSql() {
  return `
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE TABLE public.sfg_goods (
      sfg_batch_code text PRIMARY KEY,
      film_type text,
      micron numeric,
      width_mm numeric,
      created_at timestamptz
    );
    CREATE TABLE public.inventory_rolls (
      barcode_id text PRIMARY KEY,
      film_type text,
      micron numeric,
      width_mm numeric,
      inward_datetime timestamptz,
      status text
    );
    CREATE TABLE public.production_records (
      id text PRIMARY KEY,
      order_id text,
      job_name text,
      status text,
      print_film_type text,
      print_micron numeric,
      print_width_mm numeric,
      process_logs jsonb
    );
  `;
}

test('the backfill only rewrites process_logs and does not name the production project', () => {
  assert.doesNotMatch(migrationSql, /eamstsaqkbeiywfaanhi/);
  assert.doesNotMatch(migrationSql, /DROP\s+(TABLE|FUNCTION|TRIGGER|VIEW)/i);
  assert.match(migrationSql, /UPDATE public\.production_records/);
  assert.doesNotMatch(migrationSql, /UPDATE public\.(sfg_goods|inventory_rolls|orders)/);
  assert.match(migrationSql, /SET process_logs = patched\.logs/);
  assert.doesNotMatch(dryRunSql, /UPDATE\s+public/i);
  assert.match(dryRunSql, /fill_output_roll_specs/);
});

test('missing output-roll specs and Roll # labels are filled once and left alone the next time', async () => {
  const db = new PGlite();
  await db.exec(schemaSql());
  await db.exec(`
    INSERT INTO public.sfg_goods (sfg_batch_code, film_type, micron, width_mm, created_at)
    VALUES
      ('SFG-BC-ORD2026290-1111', 'PET', 12, 610, '2026-12-01T08:00:00Z'),
      ('FG-BC-ORD2026290-2222', 'METPET', 12, 520, '2026-12-02T09:00:00Z');
    INSERT INTO public.inventory_rolls (barcode_id, film_type, micron, width_mm, inward_datetime, status)
    VALUES
      ('SFG-BC-ORD2026290-1111', 'BOPP', 15, 700, '2026-12-01T08:30:00Z', 'Fully Consumed'),
      ('SFG-BC-PRINT-1', 'LDPE', 20, 800, '2026-11-20T04:15:00Z', 'Fully Consumed'),
      ('FG-BC-ORD2026290-2222', 'CPP', 30, 400, '2026-12-02T09:30:00Z', 'Ready for Dispatch');
    INSERT INTO public.production_records (id, order_id, job_name, status, print_film_type, print_micron, print_width_mm, process_logs)
    VALUES (
      'REC-290',
      'ORD-2026-290',
      'Peas 400gm',
      'Filled by Plant Manager',
      NULL,
      NULL,
      NULL,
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
            "filmType": "Not recorded",
            "micron": null,
            "netWeightKg": 10,
            "status": "Ready for Dispatch",
            "inwardDatetime": "2026-12-02T01:00:00.000Z"
          }
        ]
      }'::jsonb
    ),
    (
      'REC-PRINT-ONLY',
      'ORD-2026-291',
      'Surface job',
      'Filled by Plant Manager',
      'NYLON',
      15,
      800,
      '{
        "notes": "keep this note",
        "outputRolls": [
          {"barcodeId": "SFG-BC-NO-STOCK", "rollNo": "Roll #2", "netWeightKg": 7}
        ]
      }'::jsonb
    ),
    (
      'REC-DONE',
      'ORD-2026-1',
      'Already filled',
      'Approved by Admin',
      'PET',
      12,
      610,
      '{
        "outputRolls": [
          {
            "rollNo": 1,
            "barcodeId": "SFG-BC-PRINT-1",
            "filmType": "PET",
            "micron": 12,
            "widthMm": 610,
            "inwardDatetime": "2026-01-01T00:00:00.000Z",
            "status": "In Stock"
          }
        ],
        "rollsBreakdown": [
          {
            "rollNo": 1,
            "barcodeId": "SFG-BC-PRINT-1",
            "filmType": "PET",
            "micron": 12,
            "widthMm": 610,
            "inwardDatetime": "2026-01-01T00:00:00.000Z",
            "status": "In Stock"
          }
        ]
      }'::jsonb
    );
  `);

  await db.exec(migrationSql);

  const lam = await db.query(`
    SELECT process_logs -> 'outputRolls' -> 0 AS roll,
           process_logs -> 'sfgConsumptions' AS logs,
           job_name, status
    FROM public.production_records WHERE id = 'REC-290'
  `);
  const laminated = lam.rows[0].roll;
  assert.equal(laminated.rollNo, 3);
  assert.equal(laminated.filmType, 'PET');
  assert.equal(Number(laminated.micron), 12);
  assert.equal(Number(laminated.widthMm), 610);
  assert.equal(new Date(laminated.inwardDatetime).toISOString(), '2026-12-01T08:30:00.000Z');
  assert.equal(laminated.status, 'In Stock (SFG)');
  assert.equal(laminated.netWeightKg, 20);
  assert.equal(laminated.stage, 'Lamination (Pass 1)');
  assert.deepEqual(lam.rows[0].logs, [{ id: 'keep-me' }]);
  assert.equal(lam.rows[0].job_name, 'Peas 400gm');
  assert.equal(lam.rows[0].status, 'Filled by Plant Manager');

  const printed = await db.query(`
    SELECT process_logs -> 'outputRolls' -> 1 AS printed,
           process_logs -> 'outputRolls' -> 2 AS zeroed,
           process_logs -> 'rollsBreakdown' -> 0 AS slit
    FROM public.production_records WHERE id = 'REC-290'
  `);
  assert.equal(printed.rows[0].printed.filmType, 'PET');
  assert.equal(Number(printed.rows[0].printed.micron), 12);
  assert.equal(printed.rows[0].printed.rollNo, 1);
  assert.equal(printed.rows[0].printed.status, 'In Stock');
  assert.equal(new Date(printed.rows[0].printed.inwardDatetime).toISOString(), '2026-11-20T04:15:00.000Z');
  assert.equal(printed.rows[0].zeroed.filmType, 'BOPP');
  assert.equal(printed.rows[0].zeroed.micron, 0);
  assert.equal(printed.rows[0].zeroed.widthMm, 0);
  assert.equal(printed.rows[0].zeroed.rollNo, 4);
  assert.equal(printed.rows[0].slit.rollNo, 8);
  assert.equal(printed.rows[0].slit.unitNo, 8);
  assert.equal(printed.rows[0].slit.filmType, 'METPET');
  assert.equal(Number(printed.rows[0].slit.micron), 12);
  assert.equal(Number(printed.rows[0].slit.widthMm), 520);
  assert.equal(printed.rows[0].slit.inwardDatetime, '2026-12-02T01:00:00.000Z');
  assert.equal(printed.rows[0].slit.status, 'Ready for Dispatch');

  const printOnly = await db.query(`
    SELECT process_logs -> 'outputRolls' -> 0 AS roll, process_logs ->> 'notes' AS notes, job_name
    FROM public.production_records WHERE id = 'REC-PRINT-ONLY'
  `);
  assert.equal(printOnly.rows[0].roll.filmType, 'NYLON');
  assert.equal(Number(printOnly.rows[0].roll.micron), 15);
  assert.equal(Number(printOnly.rows[0].roll.widthMm), 800);
  assert.equal(printOnly.rows[0].roll.rollNo, 2);
  assert.equal(printOnly.rows[0].roll.inwardDatetime, undefined);
  assert.equal(printOnly.rows[0].notes, 'keep this note');
  assert.equal(printOnly.rows[0].job_name, 'Surface job');

  const doneBefore = await db.query(`SELECT process_logs, job_name, status FROM public.production_records WHERE id = 'REC-DONE'`);
  const stockBefore = await db.query(`SELECT barcode_id, film_type, status FROM public.inventory_rolls ORDER BY barcode_id`);
  const sfgBefore = await db.query(`SELECT sfg_batch_code, film_type, micron FROM public.sfg_goods ORDER BY sfg_batch_code`);

  await db.exec(migrationSql);

  const doneAfter = await db.query(`SELECT process_logs, job_name, status FROM public.production_records WHERE id = 'REC-DONE'`);
  assert.deepEqual(doneAfter.rows[0].process_logs, doneBefore.rows[0].process_logs);
  assert.equal(doneAfter.rows[0].job_name, 'Already filled');
  assert.equal(doneAfter.rows[0].status, 'Approved by Admin');
  const stockAfter = await db.query(`SELECT barcode_id, film_type, status FROM public.inventory_rolls ORDER BY barcode_id`);
  const sfgAfter = await db.query(`SELECT sfg_batch_code, film_type, micron FROM public.sfg_goods ORDER BY sfg_batch_code`);
  assert.deepEqual(stockAfter.rows, stockBefore.rows);
  assert.deepEqual(sfgAfter.rows, sfgBefore.rows);

  const lamAgain = await db.query(`
    SELECT process_logs -> 'outputRolls' -> 0 AS roll
    FROM public.production_records WHERE id = 'REC-290'
  `);
  assert.deepEqual(lamAgain.rows[0].roll, laminated);

  await db.exec(`
    INSERT INTO public.production_records (id, order_id, job_name, status, process_logs)
    VALUES (
      'REC-LATER',
      'ORD-LATER',
      'Later',
      'Filled by Plant Manager',
      '{"outputRolls":[{"rollNo":"Roll #1","barcodeId":"SFG-BC-ORD2026290-1111","netWeightKg":1}]}'::jsonb
    );
  `);
  const preview = await db.query(dryRunSql);
  assert.equal(preview.rows.length, 1);
  assert.equal(preview.rows[0].id, 'REC-LATER');
  assert.equal(preview.rows[0].roll_no_before, 'Roll #1');
  assert.equal(preview.rows[0].roll_no_after, '1');
  assert.equal(preview.rows[0].film_before, null);
  assert.equal(preview.rows[0].film_after, 'PET');
  const untouched = await db.query(`SELECT process_logs -> 'outputRolls' -> 0 ->> 'rollNo' AS roll_no FROM public.production_records WHERE id = 'REC-LATER'`);
  assert.equal(untouched.rows[0].roll_no, 'Roll #1');
});
