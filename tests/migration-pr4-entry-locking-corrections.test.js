import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const serverChecksSql = fs.readFileSync(
  new URL('../supabase/migrations/20261203100000_production_server_checks.sql', import.meta.url),
  'utf8'
);
const pr4Sql = fs.readFileSync(
  new URL('../supabase/migrations/20261204100000_pr4_entry_locking_and_cascade_corrections.sql', import.meta.url),
  'utf8'
);

async function setupPr4Db() {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE anon NOINHERIT;
    CREATE ROLE authenticated NOINHERIT;
    GRANT USAGE ON SCHEMA public, private, auth TO authenticated;

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid
    LANGUAGE sql
    STABLE
    AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    CREATE TABLE IF NOT EXISTS public.users (
      id text PRIMARY KEY,
      auth_user_id uuid,
      username text,
      full_name text,
      role text,
      assigned_roles text[] DEFAULT ARRAY[]::text[],
      active boolean DEFAULT true,
      status text DEFAULT 'Active'
    );

    INSERT INTO public.users (id, auth_user_id, username, full_name, role, assigned_roles) VALUES
      ('USR-ADMIN', '00000000-0000-0000-0000-000000000001', 'admin_user', 'Samyak Admin', 'Admin', ARRAY['Admin']),
      ('USR-PM', '00000000-0000-0000-0000-000000000002', 'pm_user', 'Ramesh PlantMgr', 'Plant Manager', ARRAY['Plant Manager']),
      ('USR-OP', '00000000-0000-0000-0000-000000000003', 'op_user', 'Kiran Operator', 'Printing Operator', ARRAY['Printing Operator']);

    CREATE OR REPLACE FUNCTION private.app_role()
    RETURNS text
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $$
      SELECT u.role FROM public.users u WHERE u.auth_user_id = auth.uid() LIMIT 1;
    $$;

    CREATE OR REPLACE FUNCTION private.has_role(allowed text[])
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $$
      SELECT private.app_role() = 'Admin' OR private.app_role() = ANY(allowed);
    $$;

    CREATE TABLE IF NOT EXISTS public.system_settings (
      setting_key text PRIMARY KEY,
      setting_value text,
      updated_at timestamptz DEFAULT now()
    );
    INSERT INTO public.system_settings (setting_key, setting_value) VALUES
      ('wastage_allowances', '{"overall": {"defaultPct": 6}, "printing": {"defaultPct": 3, "reversePct": 4.5, "surfacePct": 2.0}, "laminationL1": {"defaultPct": 3}, "laminationL2": {"defaultPct": 3}, "slitting": {"defaultPct": 2.5}, "pouching": {"defaultPct": 3.5}}'),
      ('meters_variance_tolerance_pct', '8');

    CREATE TABLE IF NOT EXISTS public.audit_logs (
      id text PRIMARY KEY,
      username text DEFAULT 'System',
      user_role text DEFAULT 'Admin',
      action_type text DEFAULT 'UPDATE',
      module text DEFAULT 'System',
      details text DEFAULT '',
      target_id text,
      actor_id uuid,
      created_at timestamptz DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.job_masters (
      id text PRIMARY KEY,
      sku_code text,
      job_name text NOT NULL,
      client_name text NOT NULL,
      printing_process text DEFAULT 'Rotogravure Reverse',
      printing text NOT NULL DEFAULT 'Reverse',
      print_width_mm numeric,
      layers jsonb DEFAULT '[]'::jsonb
    );
    INSERT INTO public.job_masters (id, sku_code, job_name, client_name, printing_process, printing, print_width_mm, layers) VALUES
      ('JM-1', 'SKU-1', 'Standup Pouch', 'Client A', 'Rotogravure Reverse', 'Reverse', 800, '[{"material":"PET","micron":12}]'::jsonb);

    CREATE TABLE IF NOT EXISTS public.orders (
      id text PRIMARY KEY,
      job_name text,
      order_qty_kg numeric,
      actual_meters_printed numeric,
      printed_output_kg numeric,
      status text,
      job_details jsonb DEFAULT '{}'::jsonb
    );
    INSERT INTO public.orders (id, job_name, order_qty_kg, actual_meters_printed, printed_output_kg, status, job_details) VALUES
      ('ORD-100', 'Standup Pouch', 100, 4000, 96, 'In Production', '{"actualMetersPrinted":4000,"printedOutputKg":96,"inputRollsList":[{"barcodeId":"RM-100","initialWeightKg":200,"consumedWeightKg":60,"balanceKg":140,"lengthMetersBefore":10000,"metersRun":2500,"balanceLengthMeters":7500}]}'::jsonb);

    CREATE TABLE IF NOT EXISTS public.production_records (
      id text PRIMARY KEY,
      order_id text,
      job_master_id text,
      job_code text,
      job_name text NOT NULL,
      client_name text,
      status text DEFAULT 'Filled by Plant Manager',
      approved_by text DEFAULT '',
      approval_date text DEFAULT '',
      notes text DEFAULT '',
      gross_production_kg numeric DEFAULT 0,
      net_usable_kg numeric DEFAULT 0,
      total_wastage_kg numeric DEFAULT 0,
      wastage_percentage numeric DEFAULT 0,
      overall_scrap_pct_of_output numeric DEFAULT 0,
      overall_scrap_pct_of_dispatch numeric DEFAULT 0,
      qty_printing numeric DEFAULT 0,
      qty_first_pass_l1 numeric DEFAULT 0,
      qty_inspection numeric DEFAULT 0,
      qty_lamination_l1 numeric DEFAULT 0,
      qty_second_pass_l2 numeric DEFAULT 0,
      qty_slitting numeric DEFAULT 0,
      qty_pouching numeric DEFAULT 0,
      qty_pouching_pcs numeric DEFAULT 0,
      qty_dispatch numeric DEFAULT 0,
      actual_meters_printed numeric,
      lamination_meters_l1 numeric,
      lamination_meters_l2 numeric,
      slitting_meters numeric,
      pouching_meters numeric,
      printing_waste_meters numeric,
      lamination_waste_meters_l1 numeric,
      lamination_waste_meters_l2 numeric,
      slitting_waste_meters numeric,
      pouching_waste_meters numeric,
      printing_wastage_kg numeric DEFAULT 0,
      printing_plain_setting_wastage_kg numeric DEFAULT 0,
      lamination_plain_substrate_wastage_kg numeric DEFAULT 0,
      lamination_plain_substrate_wastage_l2_kg numeric DEFAULT 0,
      printed_wastage_kg numeric DEFAULT 0,
      laminate_wastage_kg numeric DEFAULT 0,
      trim_wastage_kg numeric DEFAULT 0,
      pouching_scrap_kg numeric DEFAULT 0,
      adhesive_consumed_l1_kg numeric DEFAULT 0,
      adhesive_consumed_l2_kg numeric DEFAULT 0,
      paper_core_consumed_kg numeric DEFAULT 0,
      zipper_consumed_kg numeric DEFAULT 0,
      zipper_consumed_m numeric,
      actual_ink_gsm numeric,
      actual_adhesive_gsm numeric,
      actual_adhesive_gsm_l2 numeric,
      print_film_type text,
      print_micron numeric,
      print_width_mm numeric,
      guardrail_warning_reason text,
      film_type_override_reason text,
      materials_list jsonb DEFAULT '[]'::jsonb,
      input_rolls_list jsonb DEFAULT '[]'::jsonb,
      output_rolls jsonb DEFAULT '[]'::jsonb,
      rolls_breakdown jsonb DEFAULT '[]'::jsonb,
      sfg_consumptions jsonb DEFAULT '[]'::jsonb,
      meters_variance jsonb,
      process_logs jsonb DEFAULT '{}'::jsonb
    );

    CREATE TABLE IF NOT EXISTS public.inventory_rolls (
      barcode_id text PRIMARY KEY,
      order_id text,
      net_weight_kg numeric,
      available_weight_kg numeric,
      gross_weight_kg numeric,
      tare_weight_kg numeric DEFAULT 0.5,
      length_meters numeric,
      status text,
      metadata jsonb DEFAULT '{}'::jsonb
    );
    INSERT INTO public.inventory_rolls (barcode_id, order_id, net_weight_kg, available_weight_kg, gross_weight_kg, length_meters, status) VALUES
      ('RM-100', 'ORD-100', 200, 0, 200.5, 10000, 'Issued to Printing'),
      ('RM-100-BAL', 'ORD-100', 140, 140, 140.5, 7500, 'In Stock (RM)'),
      ('SFG-ORD-100-1', 'ORD-100', 96, 96, 96.5, 4000, 'In Stock (WIP)');

    CREATE TABLE IF NOT EXISTS public.inventory_ledger_entries (
      id text PRIMARY KEY,
      order_id text,
      production_record_id text,
      entry_kind text,
      barcode text,
      balance_barcode text,
      qty_kg numeric
    );

    CREATE TABLE IF NOT EXISTS public.sfg_goods (
      id uuid PRIMARY KEY,
      sfg_batch_code text NOT NULL,
      sfg_type text NOT NULL,
      order_id text,
      job_name text NOT NULL,
      film_type text DEFAULT 'PET',
      micron numeric DEFAULT 12,
      width_mm numeric DEFAULT 800,
      total_gross_kg numeric DEFAULT 0,
      total_net_kg numeric DEFAULT 0,
      total_meters numeric DEFAULT 0,
      consumed_kg numeric DEFAULT 0,
      available_kg numeric DEFAULT 0,
      status text DEFAULT 'In Stock (WIP)',
      consumption_history jsonb DEFAULT '[]'::jsonb,
      notes text DEFAULT '{}',
      updated_at timestamptz DEFAULT now()
    );
    INSERT INTO public.sfg_goods (id, sfg_batch_code, sfg_type, order_id, job_name, total_gross_kg, total_net_kg, total_meters, consumed_kg, available_kg) VALUES
      ('11111111-1111-4111-8111-111111111111', 'SFG-LOT-ORD-100', 'Printed Rolls', 'ORD-100', 'Standup Pouch', 96.5, 96, 4000, 20, 76);

    CREATE TABLE IF NOT EXISTS public.sfg_scrap_items (
      id text PRIMARY KEY,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );
    INSERT INTO public.sfg_scrap_items (id, payload) VALUES
      ('print-scrap:ORD-100:printing-wastage', '{"id":"print-scrap:ORD-100:printing-wastage","orderId":"ORD-100","scrapQtyKg":6,"wastageKg":6,"stage":"Printing","type":"Printing Wastage"}'::jsonb);

    CREATE TABLE IF NOT EXISTS public.dispatch_shipments (
      dispatch_id text PRIMARY KEY,
      order_id text,
      job_name text,
      total_net_weight_kg numeric,
      packing_status text
    );
    CREATE TABLE IF NOT EXISTS public.packing_list_consumptions (
      id text PRIMARY KEY,
      order_id text,
      job_name text,
      consumed_kg numeric
    );

    GRANT SELECT, INSERT, UPDATE, DELETE ON public.production_records, public.sfg_goods, public.orders, public.inventory_rolls, public.sfg_scrap_items TO authenticated;
    GRANT SELECT ON public.job_masters, public.system_settings, public.audit_logs TO authenticated;
  `);

  await db.exec(serverChecksSql);
  await db.exec(pr4Sql);

  // Seed a saved Production Record (4000m diverges from PET 12u 60kg, waste 6kg = 6% > Reverse 4.5%)
  await db.query(`
    INSERT INTO public.production_records (
      id, order_id, job_master_id, job_code, job_name, client_name, status,
      qty_printing, qty_first_pass_l1, actual_meters_printed, printing_waste_meters,
      printing_wastage_kg, actual_ink_gsm, print_film_type, print_micron, print_width_mm,
      net_usable_kg, total_wastage_kg, gross_production_kg, wastage_percentage,
      materials_list, input_rolls_list, output_rolls, rolls_breakdown
    ) VALUES (
      'PR-ORD-100', 'ORD-100', 'JM-1', 'SKU-1', 'Standup Pouch', 'Client A', 'Filled by Plant Manager',
      96, 96, 4000, 120,
      6, 1.8, 'PET', 12, 800,
      96, 6, 102, 5.88,
      '[{"category":"Film","filmType":"PET Film","barcode":"RM-100","issueQtyKg":200,"returnQtyKg":140,"netConsumedQtyKg":60,"gsm":16.8,"widthMm":800,"unitPricePerKg":150,"totalMaterialCost":9000}]'::jsonb,
      '[{"barcodeId":"RM-100","filmType":"PET Film","micron":12,"widthMm":800,"initialWeightKg":200,"consumedWeightKg":60,"balanceKg":140,"lengthMetersBefore":10000,"metersRun":2500,"balanceLengthMeters":7500}]'::jsonb,
      '[{"barcodeId":"SFG-ORD-100-1","netWeightKg":96,"lengthMeters":4000}]'::jsonb,
      '[{"barcodeId":"SFG-ORD-100-1","netWeightKg":96,"lengthMeters":4000}]'::jsonb
    )
  `);

  return db;
}

test('PR-4 locks saved production_records and sfg_goods against direct rewrites while preserving floor appends and Admin approval', async () => {
  const db = await setupPr4Db();

  await db.query(`BEGIN`);
  await db.query(`SET LOCAL ROLE authenticated`);

  // Plant Manager cannot rewrite saved printing_wastage_kg or delete record directly
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', true)`);
  await db.query(`SAVEPOINT sp_pm_edit`);
  await assert.rejects(
    db.query(`UPDATE public.production_records SET printing_wastage_kg = 2, total_wastage_kg = 2 WHERE id = 'PR-ORD-100'`),
    /locked/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT sp_pm_edit`);

  await db.query(`SAVEPOINT sp_pm_del`);
  await assert.rejects(
    db.query(`DELETE FROM public.production_records WHERE id = 'PR-ORD-100'`),
    /locked/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT sp_pm_del`);

  // Plant Manager cannot rewrite saved sfg_goods weights directly
  await db.query(`SAVEPOINT sp_sfg_edit`);
  await assert.rejects(
    db.query(`UPDATE public.sfg_goods SET total_net_kg = 80 WHERE sfg_batch_code = 'SFG-LOT-ORD-100'`),
    /locked/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT sp_sfg_edit`);

  // Additive shop-floor SFG consumption appending a new stage (Lamination L1) STILL succeeds
  await db.query(`
    UPDATE public.production_records
    SET qty_lamination_l1 = 70,
        lamination_meters_l1 = 3000,
        lamination_waste_meters_l1 = 50,
        sfg_consumptions = '[{"id":"CONS-1","targetProcess":"Lamination (Pass 1)","consumedKg":20,"stageMeters":3000,"wasteMeters":50}]'::jsonb
    WHERE id = 'PR-ORD-100'
  `);
  await db.query(`
    UPDATE public.sfg_goods
    SET consumed_kg = 40, available_kg = 56, status = 'Partially Consumed'
    WHERE sfg_batch_code = 'SFG-LOT-ORD-100'
  `);

  // Mutating an existing sfg_consumptions log directly is blocked
  await db.query(`SAVEPOINT sp_log_mutate`);
  await assert.rejects(
    db.query(`
      UPDATE public.production_records
      SET sfg_consumptions = '[{"id":"CONS-1","targetProcess":"Lamination (Pass 1)","consumedKg":5,"stageMeters":3000,"wasteMeters":50}]'::jsonb
      WHERE id = 'PR-ORD-100'
    `),
    /locked/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT sp_log_mutate`);

  // Non-Admin cannot preview or apply PR-4 correction RPCs
  await db.query(`SAVEPOINT sp_pm_rpc`);
  await assert.rejects(
    db.query(`SELECT public.preview_production_record_correction('PR-ORD-100', '{"printingWastageKg":2}'::jsonb)`),
    /Only Admin/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT sp_pm_rpc`);

  // Admin can still click Approve Production Record (approval columns only)
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true)`);
  await db.query(`
    UPDATE public.production_records
    SET status = 'Approved by Admin', approved_by = 'Samyak Admin', approval_date = '2026-12-01T18:00:00Z'
    WHERE id = 'PR-ORD-100'
  `);
  const approved = await db.query(`SELECT status FROM public.production_records WHERE id = 'PR-ORD-100'`);
  assert.equal(approved.rows[0].status, 'Approved by Admin');

  await db.query(`ROLLBACK`);
});

test('PR-4 Admin preview shows downstream changes without mutating, then apply updates atomically with audit trail & PR-3 re-check', async () => {
  const db = await setupPr4Db();

  await db.query(`BEGIN`);
  await db.query(`SET LOCAL ROLE authenticated`);
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true)`);

  // Confirm record initially has R01/R12 flags
  const beforeFlag = await db.query(`SELECT is_flagged, failed_count FROM public.production_record_flags WHERE record_id = 'PR-ORD-100'`);
  assert.equal(beforeFlag.rows[0].is_flagged, true);

  const patch = {
    qtyFirstPassL1: 98,
    actualMetersPrinted: 4464,
    printingWastageKg: 2,
    inputRollChanges: [{ barcodeId: 'RM-100', consumedWeightKg: 50, metersRun: 2000 }],
    outputRollChanges: [{ barcodeId: 'SFG-ORD-100-1', netWeightKg: 98, lengthMeters: 4464 }]
  };

  // 1. Preview only — must list downstream updates and leave rows untouched
  const previewRes = await db.query(
    `SELECT public.preview_production_record_correction('PR-ORD-100', $1::jsonb) AS plan`,
    [JSON.stringify(patch)]
  );
  const plan = previewRes.rows[0].plan;
  assert.equal(plan.ok, true);
  assert.equal(plan.blocked, false);
  assert.ok(plan.fieldChanges.some((c) => c.field === 'printingWastageKg' && c.oldValue === 6 && c.newValue === 2));
  assert.ok(plan.rollChanges.some((c) => c.barcodeId === 'RM-100' && c.field === 'consumedWeightKg' && c.oldValue === 60 && c.newValue === 50));
  assert.ok(plan.rollChanges.some((c) => c.barcodeId === 'RM-100' && c.field === 'metersRun' && c.oldValue === 2500 && c.newValue === 2000));
  assert.ok(plan.downstream.some((d) => d.table === 'production_records'));
  assert.ok(plan.downstream.some((d) => d.table === 'sfg_goods'));
  assert.ok(plan.downstream.some((d) => d.table === 'inventory_rolls' && d.id === 'RM-100-BAL'));
  assert.ok(plan.downstream.some((d) => d.table === 'inventory_rolls' && d.id === 'SFG-ORD-100-1'));
  assert.ok(plan.downstream.some((d) => d.table === 'sfg_scrap_items'));
  assert.ok(plan.downstream.some((d) => d.table === 'orders'));
  assert.ok(plan.downstream.some((d) => d.table === 'production_record_flags'));
  assert.ok(plan.downstream.some((d) => d.table === 'audit_logs'));

  // Preview did not change production_records
  const stillUnchanged = await db.query(`SELECT printing_wastage_kg FROM public.production_records WHERE id = 'PR-ORD-100'`);
  assert.equal(Number(stillUnchanged.rows[0].printing_wastage_kg), 6);

  // 2. Apply correction atomically
  const applyRes = await db.query(
    `SELECT public.apply_production_record_correction('PR-ORD-100', $1::jsonb, $2) AS result`,
    [JSON.stringify(patch), 'Corrected roll counter and scale printout']
  );
  const result = applyRes.rows[0].result;
  assert.equal(result.ok, true);
  assert.ok(result.correctionId.startsWith('CORR-'));

  // Verify every downstream table updated together
  const recAfter = await db.query(`SELECT qty_first_pass_l1, actual_meters_printed, printing_wastage_kg, total_wastage_kg, net_usable_kg, input_rolls_list FROM public.production_records WHERE id = 'PR-ORD-100'`);
  assert.equal(Number(recAfter.rows[0].qty_first_pass_l1), 98);
  assert.equal(Number(recAfter.rows[0].actual_meters_printed), 4464);
  assert.equal(Number(recAfter.rows[0].printing_wastage_kg), 2);
  assert.equal(Number(recAfter.rows[0].total_wastage_kg), 2);
  assert.equal(Number(recAfter.rows[0].net_usable_kg), 98);
  assert.equal(Number(recAfter.rows[0].input_rolls_list[0].consumedWeightKg), 50);
  assert.equal(Number(recAfter.rows[0].input_rolls_list[0].balanceKg), 150);
  assert.equal(Number(recAfter.rows[0].input_rolls_list[0].balanceLengthMeters), 8000);

  const ordAfter = await db.query(`SELECT actual_meters_printed, printed_output_kg FROM public.orders WHERE id = 'ORD-100'`);
  assert.equal(Number(ordAfter.rows[0].actual_meters_printed), 4464);
  assert.equal(Number(ordAfter.rows[0].printed_output_kg), 98);

  const sfgAfter = await db.query(`SELECT total_net_kg, available_kg, total_meters FROM public.sfg_goods WHERE sfg_batch_code = 'SFG-LOT-ORD-100'`);
  assert.equal(Number(sfgAfter.rows[0].total_net_kg), 98);
  assert.equal(Number(sfgAfter.rows[0].available_kg), 78);
  assert.equal(Number(sfgAfter.rows[0].total_meters), 4464);

  const outRollAfter = await db.query(`SELECT net_weight_kg, available_weight_kg, length_meters FROM public.inventory_rolls WHERE barcode_id = 'SFG-ORD-100-1'`);
  assert.equal(Number(outRollAfter.rows[0].net_weight_kg), 98);
  assert.equal(Number(outRollAfter.rows[0].available_weight_kg), 98);
  assert.equal(Number(outRollAfter.rows[0].length_meters), 4464);

  const balRollAfter = await db.query(`SELECT length_meters FROM public.inventory_rolls WHERE barcode_id = 'RM-100-BAL'`);
  assert.equal(Number(balRollAfter.rows[0].length_meters), 8000);

  const scrapAfter = await db.query(`SELECT payload FROM public.sfg_scrap_items WHERE id = 'print-scrap:ORD-100:printing-wastage'`);
  assert.equal(Number(scrapAfter.rows[0].payload.scrapQtyKg), 2);

  // Verify correction log & audit_logs recorded old -> new + actor + reason
  const corrRows = await db.query(`SELECT corrected_by_name, reason, changes FROM public.production_record_corrections WHERE production_record_id = 'PR-ORD-100'`);
  assert.equal(corrRows.rows.length, 1);
  assert.equal(corrRows.rows[0].corrected_by_name, 'Samyak Admin');
  assert.equal(corrRows.rows[0].reason, 'Corrected roll counter and scale printout');

  const auditRows = await db.query(`SELECT username, action_type, module, target_id, details FROM public.audit_logs WHERE target_id = 'PR-ORD-100'`);
  assert.equal(auditRows.rows.length, 1);
  assert.equal(auditRows.rows[0].username, 'Samyak Admin');
  assert.equal(auditRows.rows[0].module, 'Production Records');
  assert.match(auditRows.rows[0].details, /6 -> 2/);

  // 3. Rejects blank reason or reducing batch below already-consumed kg without changing data
  await db.query(`SAVEPOINT sp_blank_reason`);
  await assert.rejects(
    db.query(`SELECT public.apply_production_record_correction('PR-ORD-100', '{"printingWastageKg":1}'::jsonb, '   ')`),
    /reason/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT sp_blank_reason`);

  // Reducing qtyFirstPassL1 to 10 (delta -88 => sfg_goods 98 - 88 = 10 < 20 already consumed!) blocks
  const overReduce = await db.query(`SELECT public.preview_production_record_correction('PR-ORD-100', '{"qtyFirstPassL1":10}'::jsonb) AS plan`);
  assert.equal(overReduce.rows[0].plan.blocked, true);
  assert.ok(overReduce.rows[0].plan.blocks.some((b) => /already been consumed/i.test(b)));

  await db.query(`ROLLBACK`);
});
