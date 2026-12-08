import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const sql = fs.readFileSync(
  new URL('../supabase/migrations/20261208120000_unique_print_barcodes_and_sfg_batch_gate.sql', import.meta.url),
  'utf8'
);

test('print barcodes include the order and a foreign roll is not reassigned', () => {
  assert.match(sql, /CREATE OR REPLACE FUNCTION private\.allocate_printed_sfg_barcode/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION private\.post_print_run_outputs/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION private\.post_additional_print_rolls/);
  assert.match(sql, /private\.allocate_printed_sfg_barcode\(p_order_id, code_base, seq, NULL\)/);
  assert.match(sql, /private\.allocate_printed_sfg_barcode\(p_order_id, code_base, seq, prefix\)/);
  assert.match(sql, /belongs to another order and was not reassigned/);
  assert.match(sql, /cannot be moved to order/);
  assert.match(sql, /SFG \/ FG Store is view-only for this account/);
  assert.doesNotMatch(sql, /DROP FUNCTION/i);
  assert.doesNotMatch(sql, /DROP TABLE/i);
});

test('two orders with the same job code get different barcodes and cannot take each other\'s roll', async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE TABLE public.inventory_rolls (
      barcode_id text PRIMARY KEY,
      order_id text,
      roll_type text,
      item_name text
    );
    CREATE TABLE public.production_records (
      id text PRIMARY KEY,
      process_logs jsonb
    );
    CREATE TABLE public.sfg_goods (
      id text PRIMARY KEY
    );
  `);
  await db.exec(sql);
  const first = await db.query(
    `SELECT private.allocate_printed_sfg_barcode('ORD-2026-103', 'SKU-QA-YIELD-2411', 1, NULL) AS barcode`
  );
  const second = await db.query(
    `SELECT private.allocate_printed_sfg_barcode('ORD-2026-104', 'SKU-QA-YIELD-2411', 1, NULL) AS barcode`
  );
  assert.equal(first.rows[0].barcode, 'SFG-BC-SKU-QA-YIELD-2411-ORD-2026-103-1');
  assert.equal(second.rows[0].barcode, 'SFG-BC-SKU-QA-YIELD-2411-ORD-2026-104-1');
  assert.notEqual(first.rows[0].barcode, second.rows[0].barcode);

  await db.query(
    `INSERT INTO public.inventory_rolls (barcode_id, order_id, roll_type, item_name)
     VALUES
       ('SFG-BC-SKU-QA-YIELD-2411-1', 'ORD-2026-103', 'SEMI_FINISHED_GOODS', 'Old printed'),
       ('SFG-BC-SKU-QA-YIELD-2411-ORD-2026-104-1', 'ORD-2026-103', 'SEMI_FINISHED_GOODS', 'Taken')`
  );
  const avoided = await db.query(
    `SELECT private.allocate_printed_sfg_barcode('ORD-2026-104', 'SKU-QA-YIELD-2411', 1, NULL) AS barcode`
  );
  assert.equal(avoided.rows[0].barcode, 'SFG-BC-SKU-QA-YIELD-2411-ORD-2026-104-2');
  assert.notEqual(avoided.rows[0].barcode, 'SFG-BC-SKU-QA-YIELD-2411-1');
  // The new formula does not reuse the old job-only code. If a caller still
  // targets that barcode, the row stays on ORD-2026-103.
  await assert.rejects(
    () => db.query(
      `UPDATE public.inventory_rolls SET order_id = 'ORD-2026-104' WHERE barcode_id = 'SFG-BC-SKU-QA-YIELD-2411-1'`
    ),
    /cannot be moved/
  );
  const owner = await db.query(
    `SELECT order_id FROM public.inventory_rolls WHERE barcode_id = 'SFG-BC-SKU-QA-YIELD-2411-1'`
  );
  assert.equal(owner.rows[0].order_id, 'ORD-2026-103');

  await db.exec(`
    CREATE OR REPLACE FUNCTION private.can_edit_sfg_store(modules text[])
    RETURNS boolean
    LANGUAGE sql
    STABLE
    AS $$ SELECT false $$;
  `);
  await db.exec(`
    GRANT USAGE ON SCHEMA private TO authenticated;
    GRANT EXECUTE ON FUNCTION private.can_edit_sfg_store(text[]) TO authenticated;
    GRANT EXECUTE ON FUNCTION private.reject_view_only_sfg_batch_write() TO authenticated;
    GRANT SELECT, INSERT, UPDATE ON public.production_records TO authenticated;
    INSERT INTO public.production_records (id, process_logs)
    VALUES ('PR-1', '{"sfgFgBatches":[]}'::jsonb);
  `);
  await db.query(`SET ROLE authenticated`);
  try {
    await assert.rejects(
      () => db.query(`
        UPDATE public.production_records
        SET process_logs = '{"sfgFgBatches":[{"batchCode":"SFG-1"}]}'::jsonb
        WHERE id = 'PR-1'
      `),
      /view-only/
    );
  } finally {
    await db.query(`RESET ROLE`);
  }
  const kept = await db.query(`SELECT process_logs FROM public.production_records WHERE id = 'PR-1'`);
  assert.equal(kept.rows[0].process_logs.sfgFgBatches.length, 0);
  await db.close();
});
