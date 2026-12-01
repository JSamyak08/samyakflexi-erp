import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { buildChildStockRecords } from '../src/services/consumeOutputFirst.js';

function recordsToRpcPayload(records) {
  return (records || []).map(({ sfg, roll, targetProcess, stageMeters, wasteMeters, isOpeningBalance }) => ({
    parent_batch: sfg.parentSfgBatchCode,
    target_process: targetProcess || roll.stage || '',
    stage_meters: stageMeters,
    waste_meters: wasteMeters,
    is_opening_balance: Boolean(isOpeningBalance),
    sfg: {
      sfg_batch_code: sfg.sfgBatchCode,
      sfg_type: sfg.sfgType,
      order_id: sfg.orderId || null,
      job_name: sfg.jobName || 'Untitled Job',
      total_net_kg: Number(sfg.totalNetKg) || 0,
      available_kg: Number(sfg.availableKg) || 0,
      total_meters: Number(sfg.totalMeters) > 0 ? Number(sfg.totalMeters) : null,
      notes: JSON.stringify({
        sfgBatchCode: sfg.sfgBatchCode,
        parentSfgBatchCode: sfg.parentSfgBatchCode
      })
    },
    roll: {
      barcode_id: roll.barcodeId,
      roll_type: roll.rollType,
      job_name: roll.jobName || '',
      order_id: roll.orderId || '',
      net_weight_kg: Number(roll.netWeightKg) || 0,
      available_weight_kg: Number(roll.availableWeightKg) || 0,
      length_meters: Number(roll.lengthMeters) > 0 ? Number(roll.lengthMeters) : null,
      stage: targetProcess || '',
      remarks: roll.remarks || '',
      metadata: { parentSfgBatchCode: roll.parentSfgBatchCode || '' }
    }
  }));
}

const baseHoldPrintSql = fs.readFileSync(
  new URL('../supabase/migrations/20261111200000_hold_print_job.sql', import.meta.url),
  'utf8'
);
const baseConsumeChildSql = fs.readFileSync(
  new URL('../supabase/migrations/20261023193000_save_consume_child_rolls.sql', import.meta.url),
  'utf8'
);
const metersColsSql = fs.readFileSync(
  new URL('../supabase/migrations/20261118130000_production_process_meters.sql', import.meta.url),
  'utf8'
);
const wasteColsSql = fs.readFileSync(
  new URL('../supabase/migrations/20261201100000_meters_mandatory_and_variance_flag.sql', import.meta.url),
  'utf8'
);
const enforceSql = fs.readFileSync(
  new URL('../supabase/migrations/20261202150000_enforce_mandatory_meters_server.sql', import.meta.url),
  'utf8'
);

const OPERATOR_UID = '11111111-1111-4111-8111-111111111111';

async function createServerDb() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE SCHEMA auth;
    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    CREATE TABLE public.system_settings (
      setting_key text PRIMARY KEY,
      setting_value text,
      updated_at timestamptz
    );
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
      joint_count integer, status text, qc_status text, sfg_type text, location_bay text,
      machine_name text, operator_name text, shift text, inward_datetime timestamptz,
      production_date date, vendor_name text, invoice_no text, batch_no text,
      remarks text, core_dia text, input_barcode_ids jsonb, station_id text,
      structure text, metadata jsonb
    );
    CREATE TABLE public.inventory_ledger_entries (
      id text PRIMARY KEY, entry_kind text, scope_key text, barcode text, order_id text,
      qty_kg numeric, consumed_kg numeric, balance_kg numeric, stock_item_id text, balance_barcode text
    );
    CREATE TABLE public.sfg_goods (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sfg_batch_code text UNIQUE, sfg_type text,
      job_id text, order_id text, job_name text, job_code text, client_name text,
      structure text, film_type text, micron numeric, width_mm numeric,
      total_gross_kg numeric, gross_weight_kg numeric, tare_weight_kg numeric,
      total_net_kg numeric, consumed_kg numeric, available_kg numeric,
      total_meters numeric, rolls_count integer, machine_name text, operator_name text,
      shift text, storage_bay text, production_date date, status text, notes text,
      is_opening_balance boolean DEFAULT false, updated_at timestamptz
    );
    CREATE TABLE public.production_records (
      id text PRIMARY KEY,
      order_id text,
      job_name text,
      actual_meters_printed numeric,
      sfg_consumptions jsonb,
      process_logs jsonb
    );
    CREATE TABLE public.sfg_qc_hold_items (id text PRIMARY KEY, payload jsonb, updated_at timestamptz);
    CREATE TABLE public.custom_barcodes (id text PRIMARY KEY, payload jsonb);

    CREATE SCHEMA private;
    CREATE OR REPLACE FUNCTION private.app_roles()
    RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER AS $$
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
    RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'Ramesh' $$;
    CREATE OR REPLACE FUNCTION private.caller_can_print()
    RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
    CREATE OR REPLACE FUNCTION private.note_printed_barcode(text, text, text, text)
    RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
    CREATE OR REPLACE FUNCTION public.order_is_manually_closed(text, jsonb)
    RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT false $$;
    CREATE OR REPLACE FUNCTION public.order_print_run_is_active(p_status text, p_start timestamptz, p_end timestamptz)
    RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
      SELECT p_end IS NULL AND p_start IS NOT NULL
        AND lower(btrim(coalesce(p_status, ''))) NOT IN ('completed', 'cancelled', 'canceled')
    $$;
    CREATE OR REPLACE FUNCTION private.log_print_run_event(text, text, text, text, timestamptz, timestamptz, text)
    RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
    CREATE OR REPLACE FUNCTION private.sync_job_roll_issues(text, text, text)
    RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '[]'::jsonb $$;
    CREATE OR REPLACE FUNCTION private.post_print_run_outputs(text, jsonb, jsonb)
    RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$ SELECT '{}'::jsonb $$;
    CREATE OR REPLACE FUNCTION private.print_run_wastage_plan(text, jsonb)
    RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$ SELECT '{}'::jsonb $$;
    CREATE OR REPLACE FUNCTION public.record_printing_wastage(jsonb)
    RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
  `);

  await db.exec(baseHoldPrintSql);
  await db.exec(baseConsumeChildSql);
  await db.exec(metersColsSql);
  await db.exec(wasteColsSql);
  await db.query(`
    INSERT INTO public.sfg_goods (sfg_batch_code, sfg_type, job_name, notes)
    VALUES ('SFG-LOT-HIST', 'Printed Rolls', 'Old Job', $1)
  `, [JSON.stringify({
    sfgBatchCode: 'SFG-LOT-HIST',
    consumptionHistory: [{ id: 'LEGACY-1', targetProcess: 'Lamination (Pass 1)', consumedKg: 10 }]
  })]);
  await db.exec(enforceSql);
  return db;
}

test('20261202150000 does not touch supabase/manual and is pure schema/function/trigger migration', () => {
  assert.doesNotMatch(enforceSql, /rm-bc-sil/i);
  assert.match(enforceSql, /CREATE OR REPLACE FUNCTION public\.record_print_run/i);
  assert.match(enforceSql, /CREATE OR REPLACE FUNCTION public\.complete_print_run/i);
  assert.match(enforceSql, /CREATE OR REPLACE FUNCTION public\.save_consume_child_rolls/i);
  assert.match(enforceSql, /sfg_goods_enforce_consume_meters/i);
  assert.match(enforceSql, /production_records_enforce_consume_meters/i);
  assert.match(enforceSql, /production_records_waste_meters_nonneg/i);
});

test('End Job (record_print_run end and complete_print_run) rejects missing meters or blank/negative waste and allows 0 waste', async () => {
  const db = await createServerDb();
  await db.query(
    `INSERT INTO public.orders (id, status, job_name, client_name, order_qty_kg, printing_status, printing_start_time, machine_id, job_details)
     VALUES ('ORD-END-1', 'In Production', 'Snack Pouch', 'Acme', 100, 'In Production', now() - interval '1 hour', 'M1', '{}'::jsonb)`
  );
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [OPERATOR_UID]);

  const makeEndPatch = (overrides = {}) => JSON.stringify({
    printingEndTime: new Date().toISOString(),
    actualMetersPrinted: 4000,
    printingWasteMeters: 0,
    printedOutputKg: 50,
    outputRolls: [{ netWeightKg: 50, lengthMeters: 4000, filmType: 'PET' }],
    ...overrides
  });

  // Missing / 0 / blank actualMetersPrinted fail on both record_print_run and complete_print_run
  for (const badMeters of [{}, { actualMetersPrinted: 0 }, { actualMetersPrinted: '' }, { actualMetersPrinted: null }, { actualMetersPrinted: -5 }]) {
    const patch = JSON.stringify({
      printingEndTime: new Date().toISOString(),
      printingWasteMeters: 0,
      printedOutputKg: 50,
      ...badMeters
    });
    await assert.rejects(
      () => db.query(`SELECT public.record_print_run('ORD-END-1', 'end', $1::jsonb)`, [patch]),
      /Actual Meters Printed/i
    );
    await assert.rejects(
      () => db.query(`SELECT public.complete_print_run('ORD-END-1', $1::jsonb)`, [patch]),
      /Actual Meters Printed/i
    );
  }

  // Missing / blank / negative / non-numeric printingWasteMeters fail on both RPCs
  for (const badWaste of [
    {},
    { printingWasteMeters: '' },
    { printingWasteMeters: '   ' },
    { printingWasteMeters: null },
    { printingWasteMeters: 'NaN' },
    { printingWasteMeters: -1 }
  ]) {
    const raw = {
      printingEndTime: new Date().toISOString(),
      actualMetersPrinted: 4000,
      printedOutputKg: 50,
      ...badWaste
    };
    if (!('printingWasteMeters' in badWaste)) delete raw.printingWasteMeters;
    const patch = JSON.stringify(raw);
    await assert.rejects(
      () => db.query(`SELECT public.record_print_run('ORD-END-1', 'end', $1::jsonb)`, [patch]),
      /Printing Waste Meters \(m\) \(enter 0 if none\)/i
    );
    await assert.rejects(
      () => db.query(`SELECT public.complete_print_run('ORD-END-1', $1::jsonb)`, [patch]),
      /Printing Waste Meters \(m\) \(enter 0 if none\)/i
    );
  }

  // waste = 0 succeeds!
  const res = await db.query(
    `SELECT public.complete_print_run('ORD-END-1', $1::jsonb) AS run`,
    [makeEndPatch({ printingWasteMeters: 0 })]
  );
  assert.equal(res.rows[0].run.actualMetersPrinted, 4000);
  assert.equal(res.rows[0].run.printingWasteMeters, 0);
});

test('consume child roll serializer forwards target_process, stage_meters, waste_meters (including 0) and leaves missing length null', () => {
  const childRollsSrc = fs.readFileSync(new URL('../src/services/consumeChildRolls.js', import.meta.url), 'utf8');
  assert.match(childRollsSrc, /target_process:\s*resolvedTargetProcess/);
  assert.match(childRollsSrc, /stage_meters:\s*resolvedStageMeters/);
  assert.match(childRollsSrc, /waste_meters:\s*resolvedWasteMeters/);
  assert.match(childRollsSrc, /length_meters:\s*rollLengthMeters/);

  const records = buildChildStockRecords({
    parentItem: { sfgBatchCode: 'SFG-LOT-1', orderId: 'ORD-1', jobName: 'Tea Pouch' },
    logEntry: {
      id: 'LOG-1',
      targetProcess: 'Pouching / Bag Making',
      stageMeters: 1800,
      wasteMeters: 0,
      consumedKg: 50
    },
    outputRolls: [
      { barcode: 'FG-1', outputType: 'FG', grossWeightKg: 25, tareWeightKg: 0, netWeightKg: 25 },
      { barcode: 'FG-2', outputType: 'FG', grossWeightKg: 25, tareWeightKg: 0, netWeightKg: 25 }
    ]
  });
  const payload = recordsToRpcPayload(records);
  assert.equal(payload.length, 2);
  assert.equal(payload[0].target_process, 'Pouching / Bag Making');
  assert.equal(payload[0].stage_meters, 1800);
  assert.equal(payload[0].waste_meters, 0);
  assert.equal(payload[0].roll.length_meters, null);
  assert.equal(payload[0].sfg.total_meters, null);
});

test('consume path (save_consume_child_rolls, sfg_goods, production_records) enforces stage > 0 and waste >= 0 while exempting opening balance', async () => {
  const db = await createServerDb();
  const buildChild = (overrides = {}) => {
    const baseRecords = buildChildStockRecords({
      parentItem: { sfgBatchCode: 'SFG-PARENT-1', orderId: 'ORD-C1', jobName: 'Coffee Pack' },
      logEntry: {
        id: 'LOG-C1',
        targetProcess: overrides.targetProcess ?? 'Lamination (Pass 1)',
        stageMeters: overrides.stageMeters,
        wasteMeters: overrides.wasteMeters,
        isOpeningBalance: overrides.isOpeningBalance === true,
        consumedKg: 40
      },
      outputRolls: [{
        barcode: overrides.barcode || 'SFG-LAM-C1',
        outputType: overrides.outputType || 'SFG',
        grossWeightKg: 40,
        tareWeightKg: 0,
        netWeightKg: 40,
        lengthMeters: overrides.lengthMeters
      }]
    });
    return recordsToRpcPayload(baseRecords);
  };

  // Every consume stage fails with missing stage meters or 0 stage meters, or blank/negative waste meters
  for (const stage of [
    'Lamination (Pass 1)',
    'Lamination (Pass 2)',
    'Printing (Pass 2)',
    'Slitting & Rewinding',
    'Pouching / Bag Making'
  ]) {
    await assert.rejects(
      () => db.query(`SELECT public.save_consume_child_rolls($1::jsonb)`, [
        JSON.stringify(buildChild({ targetProcess: stage, stageMeters: null, wasteMeters: 0, lengthMeters: 2000 }))
      ]),
      /meters run is required/i
    );
    await assert.rejects(
      () => db.query(`SELECT public.save_consume_child_rolls($1::jsonb)`, [
        JSON.stringify(buildChild({ targetProcess: stage, stageMeters: 0, wasteMeters: 0, lengthMeters: 2000 }))
      ]),
      /meters run must be greater than 0/i
    );
    await assert.rejects(
      () => db.query(`SELECT public.save_consume_child_rolls($1::jsonb)`, [
        JSON.stringify(buildChild({ targetProcess: stage, stageMeters: 2000, wasteMeters: null, lengthMeters: 2000 }))
      ]),
      /waste meters is required \(enter 0 if none\)/i
    );
    await assert.rejects(
      () => db.query(`SELECT public.save_consume_child_rolls($1::jsonb)`, [
        JSON.stringify(buildChild({ targetProcess: stage, stageMeters: 2000, wasteMeters: -5, lengthMeters: 2000 }))
      ]),
      /waste meters must be 0 or greater/i
    );
  }

  // Non-pouching stage rejects missing child length_meters; Pouching stores NULL instead of 0
  const missingChildLenPayload = buildChild({ targetProcess: 'Lamination (Pass 1)', stageMeters: 2000, wasteMeters: 0, lengthMeters: 2000 });
  missingChildLenPayload[0].roll.length_meters = null;
  missingChildLenPayload[0].sfg.total_meters = null;
  await assert.rejects(
    () => db.query(`SELECT public.save_consume_child_rolls($1::jsonb)`, [
      JSON.stringify(missingChildLenPayload)
    ]),
    /Child roll length \(m\) must be greater than 0/i
  );

  // waste = 0 succeeds and NULL length_meters on multi-row Pouching stays NULL (not 0)
  const multiPouchRecords = buildChildStockRecords({
    parentItem: { sfgBatchCode: 'SFG-PARENT-1', orderId: 'ORD-C1', jobName: 'Coffee Pack' },
    logEntry: {
      id: 'LOG-P1',
      targetProcess: 'Pouching / Bag Making',
      stageMeters: 1800,
      wasteMeters: 0,
      consumedKg: 40
    },
    outputRolls: [
      { barcode: 'FG-POUCH-NULL-LEN', outputType: 'FG', grossWeightKg: 20, tareWeightKg: 0, netWeightKg: 20 },
      { barcode: 'FG-POUCH-NULL-LEN-2', outputType: 'FG', grossWeightKg: 20, tareWeightKg: 0, netWeightKg: 20 }
    ]
  });
  await db.query(`SELECT public.save_consume_child_rolls($1::jsonb)`, [
    JSON.stringify(recordsToRpcPayload(multiPouchRecords))
  ]);
  const pouchRow = await db.query(`SELECT length_meters FROM public.inventory_rolls WHERE barcode_id = 'FG-POUCH-NULL-LEN'`);
  assert.equal(pouchRow.rows[0].length_meters, null);

  // Opening balance child roll stays exempt from stage/waste meters
  await db.query(`SELECT public.save_consume_child_rolls($1::jsonb)`, [
    JSON.stringify(buildChild({
      barcode: 'SFG-OPEN-1',
      targetProcess: 'Lamination (Pass 1)',
      stageMeters: null,
      wasteMeters: null,
      lengthMeters: null,
      isOpeningBalance: true
    }))
  ]);

  // Updating historical row (seeded pre-migration) via PostgREST-style UPSERT with a NEW bad consume log fails
  await assert.rejects(
    () => db.query(`
      INSERT INTO public.sfg_goods (sfg_batch_code, sfg_type, job_name, notes)
      VALUES ('SFG-LOT-HIST', 'Printed Rolls', 'Old Job', $1)
      ON CONFLICT (sfg_batch_code) DO UPDATE SET notes = EXCLUDED.notes
    `, [JSON.stringify({
      sfgBatchCode: 'SFG-LOT-HIST',
      consumptionHistory: [
        { id: 'LEGACY-1', targetProcess: 'Lamination (Pass 1)', consumedKg: 10 },
        { id: 'NEW-BAD', targetProcess: 'Slitting & Rewinding', consumedKg: 20, stageMeters: 1500, wasteMeters: '' }
      ]
    })]),
    /Slitting & Rewinding waste meters is required/i
  );

  // Updating historical row via UPSERT with a valid new consume log (wasteMeters: 0) succeeds even though LEGACY-1 lacks meters
  await db.query(`
    INSERT INTO public.sfg_goods (sfg_batch_code, sfg_type, job_name, notes)
    VALUES ('SFG-LOT-HIST', 'Printed Rolls', 'Old Job', $1)
    ON CONFLICT (sfg_batch_code) DO UPDATE SET notes = EXCLUDED.notes
  `, [JSON.stringify({
    sfgBatchCode: 'SFG-LOT-HIST',
    consumptionHistory: [
      { id: 'LEGACY-1', targetProcess: 'Lamination (Pass 1)', consumedKg: 10 },
      { id: 'NEW-OK', targetProcess: 'Slitting & Rewinding', consumedKg: 20, stageMeters: 1500, wasteMeters: 0 }
    ]
  })]);

  // production_records CHECK constraint rejects negative *_waste_meters
  await assert.rejects(
    () => db.query(`
      INSERT INTO public.production_records (id, job_name, lamination_waste_meters_l1)
      VALUES ('PR-NEG', 'Neg Test', -1)
    `),
    /production_records_waste_meters_nonneg/i
  );

  // production_records trigger rejects consume log with blank wasteMeters and accepts wasteMeters = 0
  await assert.rejects(
    () => db.query(`
      INSERT INTO public.production_records (id, job_name, slitting_meters, slitting_waste_meters, sfg_consumptions)
      VALUES ('PR-BAD-CONSUME', 'Bad Consume', 1200, 0, $1::jsonb)
    `, [JSON.stringify([{ id: 'L-1', targetProcess: 'Slitting & Rewinding', stageMeters: 1200 }])]),
    /Slitting & Rewinding waste meters is required/i
  );
  await db.query(`
    INSERT INTO public.production_records (id, job_name, slitting_meters, slitting_waste_meters, sfg_consumptions)
    VALUES ('PR-OK-CONSUME', 'Good Consume', 1200, 0, $1::jsonb)
  `, [JSON.stringify([{ id: 'L-2', targetProcess: 'Slitting & Rewinding', stageMeters: 1200, wasteMeters: 0 }])]);
});
