-- BY(3) & CC: Server checks evaluate held rolls on ledger booked kg instead of unbooked requested/empty JSON.
--
-- Redefines private.evaluate_production_record_flags(p_record_id text) from
-- 20261203100000_production_server_checks.sql without altering 20261203100000.
-- For any roll/material with an active stock hold (stock_held = true) on the
-- record's inventory_ledger_entries issue row:
--   * R01, R06, R12 and R16 substitute COALESCE(applied_stock_kg, consumed_kg, 0).
--   * After a remove-hold (input_rolls_list = [] / materials_list = []), held issue
--     rows for the record are still counted toward v_roll_input_kg, v_print_input_kg,
--     and v_mat_input_kg (so R01/R06/R16 see the booked kg, e.g. 40 kg).
--   * Unbarcoded materials_list rows matching a held stock_item_id resolve their
--     booked total from the record's issue ledger rows (covering set-0/remove-hold).
--   * NULL-production_record_id held rows match deterministically to a single
--     posting record on the order rather than every record of that order.

DO $guard$
BEGIN
  IF pg_catalog.to_regprocedure('private.evaluate_production_record_flags(text)') IS NULL THEN
    RAISE EXCEPTION 'private.evaluate_production_record_flags(text) not found; apply 20261203100000_production_server_checks first';
  END IF;
  IF pg_catalog.to_regclass('public.inventory_ledger_entries') IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_attribute
       WHERE attrelid = pg_catalog.to_regclass('public.inventory_ledger_entries')
         AND attname = 'stock_held'
         AND NOT attisdropped
     )
  THEN
    RAISE EXCEPTION 'public.inventory_ledger_entries.stock_held not found; apply 20261209120000_bal_roll_owner_guard_on_consumption_edit first';
  END IF;
END
$guard$;

-- Deterministically resolve at most one target production_records row when a held
-- issue entry has production_record_id IS NULL (e.g. posted solely by print_run).
-- 1) Prefer a record on the order that lists p_barcode in input_rolls_list or materials_list.
-- 2) If no record lists p_barcode and the order has exactly one production record, use that record.
-- 3) Otherwise return NULL instead of guessing across sibling records.
CREATE OR REPLACE FUNCTION private.held_issue_target_record_id(
  p_order_id text,
  p_barcode text,
  p_stage text
)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    (
      SELECT pr.id
      FROM public.production_records AS pr
      WHERE NULLIF(pg_catalog.btrim(COALESCE(p_order_id, '')), '') IS NOT NULL
        AND NULLIF(pg_catalog.btrim(COALESCE(p_barcode, '')), '') IS NOT NULL
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(pr.order_id, ''))) = pg_catalog.lower(pg_catalog.btrim(p_order_id))
        AND (
          EXISTS (
            SELECT 1
            FROM pg_catalog.jsonb_array_elements(
              CASE WHEN pr.input_rolls_list IS NOT NULL AND pg_catalog.jsonb_typeof(pr.input_rolls_list) = 'array'
                   THEN pr.input_rolls_list ELSE '[]'::jsonb END
            ) AS ir(value)
            WHERE pg_catalog.lower(pg_catalog.btrim(COALESCE(ir.value ->> 'barcodeId', ir.value ->> 'barcode', ''))) = pg_catalog.lower(pg_catalog.btrim(p_barcode))
          )
          OR EXISTS (
            SELECT 1
            FROM pg_catalog.jsonb_array_elements(
              CASE WHEN pr.materials_list IS NOT NULL AND pg_catalog.jsonb_typeof(pr.materials_list) = 'array'
                   THEN pr.materials_list ELSE '[]'::jsonb END
            ) AS ml(value)
            WHERE pg_catalog.lower(pg_catalog.btrim(COALESCE(ml.value ->> 'barcode', ml.value ->> 'barcodeId', ''))) = pg_catalog.lower(pg_catalog.btrim(p_barcode))
          )
        )
      ORDER BY
        CASE
          WHEN EXISTS (
            SELECT 1
            FROM pg_catalog.jsonb_array_elements(
              CASE WHEN pr.input_rolls_list IS NOT NULL AND pg_catalog.jsonb_typeof(pr.input_rolls_list) = 'array'
                   THEN pr.input_rolls_list ELSE '[]'::jsonb END
            ) AS ir(value)
            WHERE pg_catalog.lower(pg_catalog.btrim(COALESCE(ir.value ->> 'barcodeId', ir.value ->> 'barcode', ''))) = pg_catalog.lower(pg_catalog.btrim(p_barcode))
          ) THEN 0
          ELSE 1
        END ASC,
        pr.recorded_at ASC NULLS LAST,
        pr.id ASC
      LIMIT 1
    ),
    (
      SELECT pg_catalog.min(pr.id)
      FROM public.production_records AS pr
      WHERE NULLIF(pg_catalog.btrim(COALESCE(p_order_id, '')), '') IS NOT NULL
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(pr.order_id, ''))) = pg_catalog.lower(pg_catalog.btrim(p_order_id))
      HAVING pg_catalog.count(*) = 1
    )
  );
$$;

REVOKE ALL ON FUNCTION private.held_issue_target_record_id(text, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- Evaluate all 20 server rules (R01..R20) for one production_records row
CREATE OR REPLACE FUNCTION private.evaluate_production_record_flags(p_record_id text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  rec public.production_records%ROWTYPE;
  jm public.job_masters%ROWTYPE;
  v_has_jm boolean := false;
  v_extra jsonb := '{}'::jsonb;
  v_allowances jsonb := NULL;
  v_tol_pct numeric := 8;
  v_tol_factor numeric;
  v_allow_pct numeric;
  v_allow_src text;
  v_printing_mode text := '';

  v_qty_print numeric;
  v_qty_lam1 numeric;
  v_qty_lam2 numeric;
  v_qty_slit numeric;
  v_qty_pouch numeric;
  v_qty_pouch_pcs numeric;
  v_qty_disp numeric;

  v_print_m numeric;
  v_lam1_m numeric;
  v_lam2_m numeric;
  v_slit_m numeric;
  v_pouch_m numeric;

  v_print_wm numeric;
  v_lam1_wm numeric;
  v_lam2_wm numeric;
  v_slit_wm numeric;
  v_pouch_wm numeric;

  v_print_wkg numeric;
  v_lam1_wkg numeric;
  v_lam2_wkg numeric;
  v_slit_wkg numeric;
  v_pouch_wkg numeric;

  v_mat_input_kg numeric := 0;
  v_roll_input_kg numeric := 0;
  v_total_input_kg numeric := 0;
  v_print_input_kg numeric := 0;

  v_flags jsonb := '[]'::jsonb;
  v_elem jsonb;
  v_elem_kg numeric;
  v_elem_mic numeric;
  v_elem_wid numeric;
  v_elem_dens numeric;
  v_elem_film text;
  v_elem_code text;
  v_elem_item_id text;
  v_held_booked numeric;
  v_held_delta numeric;
  v_held_rec record;
  v_seen_roll_codes text[] := ARRAY[]::text[];
  v_seen_mat_codes text[] := ARRAY[]::text[];
  v_seen_mat_items text[] := ARRAY[]::text[];

  v_waste_pct numeric;
  v_waste_basis text;
  v_expected_m numeric := 0;
  v_m_cnt integer := 0;
  v_gap_pct numeric;
  v_violations text[];
  v_max_up numeric;
  v_ink_gsm numeric;
  v_adh1_gsm numeric;
  v_adh2_gsm numeric;
  v_vals text[];
  v_bad text[];
  v_net_out numeric;
  v_waste_out numeric;
  v_account_out numeric;
  v_spec_layer jsonb;
  v_spec_film text;
  v_spec_mic numeric;
  v_spec_width numeric;
  v_r_film text;
  v_r_mic numeric;
  v_r_wid numeric;
  v_issues text[];
  v_has_warn boolean;
  v_has_over boolean;
  v_warn_arr jsonb;
  v_mv_arr jsonb;
  v_bal_arr jsonb;
  v_bad_bal int := 0;
  v_fin_cap numeric;

  v_pass_count int := 0;
  v_fail_count int := 0;
  v_na_count int := 0;
  v_status text;
  v_msg text;
BEGIN
  SELECT * INTO rec FROM public.production_records WHERE id = p_record_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF rec.process_logs IS NOT NULL AND pg_catalog.jsonb_typeof(rec.process_logs) = 'object' THEN
    v_extra := rec.process_logs;
  END IF;

  -- Load wastage_allowances & meters_variance_tolerance_pct
  SELECT CASE WHEN setting_value ~ '^\s*\{' THEN setting_value::jsonb ELSE NULL END
    INTO v_allowances
  FROM public.system_settings
  WHERE pg_catalog.lower(setting_key) = 'wastage_allowances'
  LIMIT 1;

  SELECT COALESCE(private.server_check_num(setting_value), 8)
    INTO v_tol_pct
  FROM public.system_settings
  WHERE pg_catalog.lower(setting_key) = 'meters_variance_tolerance_pct'
  LIMIT 1;
  IF v_tol_pct IS NULL OR v_tol_pct <= 0 THEN v_tol_pct := 8; END IF;
  v_tol_factor := 1 + (v_tol_pct / 100.0);

  -- Resolve linked Job Master (by id -> sku/job_code -> job_name)
  IF COALESCE(pg_catalog.btrim(rec.job_master_id), '') <> '' THEN
    SELECT * INTO jm FROM public.job_masters WHERE id = rec.job_master_id LIMIT 1;
    v_has_jm := FOUND;
  END IF;
  IF NOT v_has_jm AND COALESCE(pg_catalog.btrim(rec.job_code), '') <> '' THEN
    SELECT * INTO jm FROM public.job_masters
    WHERE pg_catalog.upper(pg_catalog.btrim(sku_code)) = pg_catalog.upper(pg_catalog.btrim(rec.job_code))
       OR id = rec.job_code
    LIMIT 1;
    v_has_jm := FOUND;
  END IF;
  IF NOT v_has_jm AND COALESCE(pg_catalog.btrim(rec.job_name), '') <> '' THEN
    SELECT * INTO jm FROM public.job_masters
    WHERE pg_catalog.lower(pg_catalog.btrim(job_name)) = pg_catalog.lower(pg_catalog.btrim(rec.job_name))
    LIMIT 1;
    v_has_jm := FOUND;
  END IF;

  IF v_has_jm THEN
    IF pg_catalog.lower(COALESCE(jm.printing, jm.printing_process, '')) LIKE '%surface%' THEN
      v_printing_mode := 'Surface';
    ELSIF pg_catalog.lower(COALESCE(jm.printing, jm.printing_process, '')) LIKE '%reverse%' THEN
      v_printing_mode := 'Reverse';
    END IF;
  END IF;

  -- Extract stage outputs, meters, waste meters & scrap kg
  v_qty_print := GREATEST(COALESCE(rec.qty_printing, 0), COALESCE(rec.qty_first_pass_l1, 0), 0);
  v_qty_lam1 := GREATEST(COALESCE(rec.qty_lamination_l1, 0), 0);
  v_qty_lam2 := GREATEST(COALESCE(rec.qty_second_pass_l2, 0), 0);
  v_qty_slit := GREATEST(COALESCE(rec.qty_slitting, 0), 0);
  v_qty_pouch := GREATEST(COALESCE(rec.qty_pouching, 0), 0);
  v_qty_pouch_pcs := GREATEST(COALESCE(rec.qty_pouching_pcs, private.server_check_num(v_extra ->> 'qtyPouchingPcs'), private.server_check_num(v_extra ->> 'pouchCount'), 0), 0);
  v_qty_disp := GREATEST(COALESCE(rec.qty_dispatch, 0), 0);

  v_print_m := GREATEST(COALESCE(rec.actual_meters_printed, private.server_check_num(v_extra ->> 'actualMetersPrinted'), 0), 0);
  v_lam1_m := GREATEST(COALESCE(rec.lamination_meters_l1, private.server_check_num(v_extra ->> 'laminationMetersL1'), 0), 0);
  v_lam2_m := GREATEST(COALESCE(rec.lamination_meters_l2, private.server_check_num(v_extra ->> 'laminationMetersL2'), 0), 0);
  v_slit_m := GREATEST(COALESCE(rec.slitting_meters, private.server_check_num(v_extra ->> 'slittingMeters'), 0), 0);
  v_pouch_m := GREATEST(COALESCE(rec.pouching_meters, private.server_check_num(v_extra ->> 'pouchingMeters'), 0), 0);

  v_print_wm := COALESCE(rec.printing_waste_meters, private.server_check_num(v_extra ->> 'printingWasteMeters'));
  v_lam1_wm := COALESCE(rec.lamination_waste_meters_l1, private.server_check_num(v_extra ->> 'laminationWasteMetersL1'));
  v_lam2_wm := COALESCE(rec.lamination_waste_meters_l2, private.server_check_num(v_extra ->> 'laminationWasteMetersL2'));
  v_slit_wm := COALESCE(rec.slitting_waste_meters, private.server_check_num(v_extra ->> 'slittingWasteMeters'));
  v_pouch_wm := COALESCE(rec.pouching_waste_meters, private.server_check_num(v_extra ->> 'pouchingWasteMeters'));

  v_print_wkg := GREATEST(COALESCE(rec.printing_plain_setting_wastage_kg, 0), 0) + GREATEST(COALESCE(rec.printing_wastage_kg, 0), 0);
  v_lam1_wkg := GREATEST(COALESCE(rec.lamination_plain_substrate_wastage_kg, 0), 0) + GREATEST(COALESCE(rec.printed_wastage_kg, 0), 0);
  v_lam2_wkg := GREATEST(COALESCE(rec.lamination_plain_substrate_wastage_l2_kg, 0), 0);
  v_slit_wkg := GREATEST(COALESCE(rec.trim_wastage_kg, 0), 0);
  v_pouch_wkg := GREATEST(COALESCE(rec.pouching_scrap_kg, 0), 0);

  -- Compute input kg from materials_list & input_rolls_list, substituting booked ledger kg for held rolls
  IF rec.materials_list IS NOT NULL AND pg_catalog.jsonb_typeof(rec.materials_list) = 'array' THEN
    FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(rec.materials_list)
    LOOP
      v_elem_kg := COALESCE(
        private.server_check_num(v_elem ->> 'netConsumedQtyKg'),
        private.server_check_num(v_elem ->> 'consumedKg'),
        private.server_check_num(v_elem ->> 'issueQtyKg'),
        0
      );
      v_elem_code := pg_catalog.lower(pg_catalog.btrim(COALESCE(v_elem ->> 'barcode', v_elem ->> 'barcodeId', '')));
      v_elem_item_id := pg_catalog.btrim(COALESCE(v_elem ->> 'stockItemId', v_elem ->> 'itemId', ''));
      IF v_elem_code <> '' THEN
        v_seen_mat_codes := v_seen_mat_codes || v_elem_code;
        SELECT COALESCE(e.applied_stock_kg, e.consumed_kg, 0)
          INTO v_held_booked
        FROM public.inventory_ledger_entries AS e
        WHERE e.entry_kind = 'issue'
          AND e.stock_held = true
          AND pg_catalog.lower(pg_catalog.btrim(e.barcode)) = v_elem_code
          AND (
            e.production_record_id = rec.id
            OR (
              NULLIF(pg_catalog.btrim(COALESCE(e.production_record_id, '')), '') IS NULL
              AND rec.id = private.held_issue_target_record_id(e.order_id, e.barcode, e.stage)
            )
          )
        LIMIT 1;
        IF FOUND THEN
          v_elem_kg := v_held_booked;
        END IF;
      ELSIF v_elem_item_id <> '' THEN
        v_seen_mat_items := v_seen_mat_items || v_elem_item_id;
        SELECT COALESCE(pg_catalog.sum(COALESCE(e.applied_stock_kg, e.consumed_kg, 0)), 0)
          INTO v_held_booked
        FROM public.inventory_ledger_entries AS e
        WHERE e.entry_kind = 'issue'
          AND pg_catalog.btrim(COALESCE(e.stock_item_id, '')) = v_elem_item_id
          AND (
            e.production_record_id = rec.id
            OR (
              NULLIF(pg_catalog.btrim(COALESCE(e.production_record_id, '')), '') IS NULL
              AND rec.id = private.held_issue_target_record_id(e.order_id, e.barcode, e.stage)
            )
          )
          AND EXISTS (
            SELECT 1
            FROM public.inventory_ledger_entries AS h
            WHERE h.entry_kind = 'issue'
              AND h.stock_held = true
              AND pg_catalog.btrim(COALESCE(h.stock_item_id, '')) = v_elem_item_id
              AND (
                h.production_record_id = rec.id
                OR (
                  NULLIF(pg_catalog.btrim(COALESCE(h.production_record_id, '')), '') IS NULL
                  AND rec.id = private.held_issue_target_record_id(h.order_id, h.barcode, h.stage)
                )
              )
          );
        IF v_held_booked > 0 THEN
          v_elem_kg := v_held_booked;
        ELSIF EXISTS (
          SELECT 1
          FROM public.inventory_ledger_entries AS h
          WHERE h.entry_kind = 'issue'
            AND h.stock_held = true
            AND pg_catalog.btrim(COALESCE(h.stock_item_id, '')) = v_elem_item_id
            AND (
              h.production_record_id = rec.id
              OR (
                NULLIF(pg_catalog.btrim(COALESCE(h.production_record_id, '')), '') IS NULL
                AND rec.id = private.held_issue_target_record_id(h.order_id, h.barcode, h.stage)
              )
            )
        ) THEN
          v_elem_kg := 0;
        END IF;
      END IF;
      IF v_elem_kg > 0 THEN
        v_mat_input_kg := v_mat_input_kg + v_elem_kg;
      END IF;
    END LOOP;
  END IF;

  IF rec.input_rolls_list IS NOT NULL AND pg_catalog.jsonb_typeof(rec.input_rolls_list) = 'array' THEN
    FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(rec.input_rolls_list)
    LOOP
      v_elem_kg := COALESCE(
        private.server_check_num(v_elem ->> 'consumedWeightKg'),
        private.server_check_num(v_elem ->> 'consumedKg'),
        0
      );
      v_elem_code := pg_catalog.lower(pg_catalog.btrim(COALESCE(v_elem ->> 'barcodeId', v_elem ->> 'barcode', '')));
      IF v_elem_code <> '' THEN
        v_seen_roll_codes := v_seen_roll_codes || v_elem_code;
        SELECT COALESCE(e.applied_stock_kg, e.consumed_kg, 0)
          INTO v_held_booked
        FROM public.inventory_ledger_entries AS e
        WHERE e.entry_kind = 'issue'
          AND e.stock_held = true
          AND pg_catalog.lower(pg_catalog.btrim(e.barcode)) = v_elem_code
          AND (
            e.production_record_id = rec.id
            OR (
              NULLIF(pg_catalog.btrim(COALESCE(e.production_record_id, '')), '') IS NULL
              AND rec.id = private.held_issue_target_record_id(e.order_id, e.barcode, e.stage)
            )
          )
        LIMIT 1;
        IF FOUND THEN
          v_elem_kg := v_held_booked;
        END IF;
      END IF;
      IF v_elem_kg > 0 THEN
        v_roll_input_kg := v_roll_input_kg + v_elem_kg;
        IF COALESCE(v_elem ->> 'stage', '') = '' OR pg_catalog.lower(v_elem ->> 'stage') LIKE '%print%' THEN
          v_print_input_kg := v_print_input_kg + v_elem_kg;
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- CC: Include held issue rows removed from input_rolls_list (e.g. remove-hold -> input_rolls_list = [])
  FOR v_held_rec IN
    SELECT
      pg_catalog.lower(pg_catalog.btrim(e.barcode)) AS code_norm,
      COALESCE(pg_catalog.btrim(e.stock_item_id), '') AS item_id,
      COALESCE(e.applied_stock_kg, e.consumed_kg, 0) AS booked_kg,
      COALESCE(e.stage, '') AS stage
    FROM public.inventory_ledger_entries AS e
    WHERE e.entry_kind = 'issue'
      AND e.stock_held = true
      AND COALESCE(e.applied_stock_kg, e.consumed_kg, 0) > 0
      AND (
        e.production_record_id = rec.id
        OR (
          NULLIF(pg_catalog.btrim(COALESCE(e.production_record_id, '')), '') IS NULL
          AND rec.id = private.held_issue_target_record_id(e.order_id, e.barcode, e.stage)
        )
      )
      AND NOT (pg_catalog.lower(pg_catalog.btrim(e.barcode)) = ANY(v_seen_roll_codes))
  LOOP
    v_roll_input_kg := v_roll_input_kg + v_held_rec.booked_kg;
    IF COALESCE(v_held_rec.stage, '') = '' OR pg_catalog.lower(v_held_rec.stage) LIKE '%print%' THEN
      v_print_input_kg := v_print_input_kg + v_held_rec.booked_kg;
    END IF;
    IF NOT (v_held_rec.code_norm = ANY(v_seen_mat_codes))
       AND (v_held_rec.item_id = '' OR NOT (v_held_rec.item_id = ANY(v_seen_mat_items)))
    THEN
      v_mat_input_kg := v_mat_input_kg + v_held_rec.booked_kg;
    END IF;
  END LOOP;

  v_total_input_kg := CASE WHEN v_mat_input_kg > 0 THEN v_mat_input_kg ELSE v_roll_input_kg END;
  IF v_print_input_kg <= 0 THEN v_print_input_kg := v_total_input_kg; END IF;

  -- R01: Printing Waste vs Allowance
  SELECT pct, source INTO v_allow_pct, v_allow_src FROM private.server_check_allowance(v_allowances, 'printing', v_printing_mode, 3);
  IF NOT (v_qty_print > 0 OR v_print_m > 0 OR COALESCE(v_print_wm, 0) > 0 OR v_print_wkg > 0) THEN
    v_status := 'na'; v_msg := 'Printing not recorded yet.'; v_na_count := v_na_count + 1;
  ELSE
    v_waste_pct := NULL; v_waste_basis := 'meters';
    IF v_print_m > 0 AND v_print_wm IS NOT NULL AND v_print_wm >= 0 THEN
      v_waste_pct := pg_catalog.round((v_print_wm / v_print_m) * 100.0, 2);
    ELSIF v_print_input_kg > 0 AND v_print_wkg >= 0 THEN
      v_waste_pct := pg_catalog.round((v_print_wkg / v_print_input_kg) * 100.0, 2); v_waste_basis := 'kg';
    END IF;
    IF v_waste_pct IS NULL THEN
      v_status := 'na'; v_msg := 'Printing waste rate cannot be calculated yet.'; v_na_count := v_na_count + 1;
    ELSIF v_waste_pct <= v_allow_pct + 0.01 THEN
      v_status := 'pass'; v_msg := pg_catalog.format('Printing waste %s%% (%s) is within %s%% allowance (%s).', v_waste_pct, v_waste_basis, v_allow_pct, v_allow_src); v_pass_count := v_pass_count + 1;
    ELSE
      v_status := 'fail'; v_msg := pg_catalog.format('Printing waste %s%% (%s) exceeds %s%% allowance (%s).', v_waste_pct, v_waste_basis, v_allow_pct, v_allow_src); v_fail_count := v_fail_count + 1;
    END IF;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R01', 'stage', 'Printing', 'category', 'Wastage Allowance', 'title', 'Printing waste % within allowance', 'status', v_status, 'message', v_msg));

  -- R02: Lamination L1 Waste vs Allowance
  SELECT pct, source INTO v_allow_pct, v_allow_src FROM private.server_check_allowance(v_allowances, 'laminationL1', v_printing_mode, 2);
  IF NOT (v_qty_lam1 > 0 OR v_lam1_m > 0 OR COALESCE(v_lam1_wm, 0) > 0 OR v_lam1_wkg > 0) THEN
    v_status := 'na'; v_msg := 'Lamination L1 not recorded yet.'; v_na_count := v_na_count + 1;
  ELSE
    v_waste_pct := NULL; v_waste_basis := 'meters';
    IF v_lam1_m > 0 AND v_lam1_wm IS NOT NULL AND v_lam1_wm >= 0 THEN
      v_waste_pct := pg_catalog.round((v_lam1_wm / v_lam1_m) * 100.0, 2);
    ELSIF (v_qty_lam1 + v_lam1_wkg) > 0 THEN
      v_waste_pct := pg_catalog.round((v_lam1_wkg / (v_qty_lam1 + v_lam1_wkg)) * 100.0, 2); v_waste_basis := 'kg';
    END IF;
    IF v_waste_pct IS NULL THEN
      v_status := 'na'; v_msg := 'Lamination L1 waste rate cannot be calculated yet.'; v_na_count := v_na_count + 1;
    ELSIF v_waste_pct <= v_allow_pct + 0.01 THEN
      v_status := 'pass'; v_msg := pg_catalog.format('Lamination L1 waste %s%% (%s) is within %s%% allowance (%s).', v_waste_pct, v_waste_basis, v_allow_pct, v_allow_src); v_pass_count := v_pass_count + 1;
    ELSE
      v_status := 'fail'; v_msg := pg_catalog.format('Lamination L1 waste %s%% (%s) exceeds %s%% allowance (%s).', v_waste_pct, v_waste_basis, v_allow_pct, v_allow_src); v_fail_count := v_fail_count + 1;
    END IF;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R02', 'stage', 'Lamination L1', 'category', 'Wastage Allowance', 'title', 'Lamination Pass 1 waste % within allowance', 'status', v_status, 'message', v_msg));

  -- R03: Lamination L2 Waste vs Allowance
  SELECT pct, source INTO v_allow_pct, v_allow_src FROM private.server_check_allowance(v_allowances, 'laminationL2', v_printing_mode, 2);
  IF NOT (v_qty_lam2 > 0 OR v_lam2_m > 0 OR COALESCE(v_lam2_wm, 0) > 0 OR v_lam2_wkg > 0) THEN
    v_status := 'na'; v_msg := 'Lamination L2 not recorded yet.'; v_na_count := v_na_count + 1;
  ELSE
    v_waste_pct := NULL; v_waste_basis := 'meters';
    IF v_lam2_m > 0 AND v_lam2_wm IS NOT NULL AND v_lam2_wm >= 0 THEN
      v_waste_pct := pg_catalog.round((v_lam2_wm / v_lam2_m) * 100.0, 2);
    ELSIF (v_qty_lam2 + v_lam2_wkg) > 0 THEN
      v_waste_pct := pg_catalog.round((v_lam2_wkg / (v_qty_lam2 + v_lam2_wkg)) * 100.0, 2); v_waste_basis := 'kg';
    END IF;
    IF v_waste_pct IS NULL THEN
      v_status := 'na'; v_msg := 'Lamination L2 waste rate cannot be calculated yet.'; v_na_count := v_na_count + 1;
    ELSIF v_waste_pct <= v_allow_pct + 0.01 THEN
      v_status := 'pass'; v_msg := pg_catalog.format('Lamination L2 waste %s%% (%s) is within %s%% allowance (%s).', v_waste_pct, v_waste_basis, v_allow_pct, v_allow_src); v_pass_count := v_pass_count + 1;
    ELSE
      v_status := 'fail'; v_msg := pg_catalog.format('Lamination L2 waste %s%% (%s) exceeds %s%% allowance (%s).', v_waste_pct, v_waste_basis, v_allow_pct, v_allow_src); v_fail_count := v_fail_count + 1;
    END IF;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R03', 'stage', 'Lamination L2', 'category', 'Wastage Allowance', 'title', 'Lamination Pass 2 waste % within allowance', 'status', v_status, 'message', v_msg));

  -- R04: Slitting Waste vs Allowance
  SELECT pct, source INTO v_allow_pct, v_allow_src FROM private.server_check_allowance(v_allowances, 'slitting', v_printing_mode, 2);
  IF NOT (v_qty_slit > 0 OR v_slit_m > 0 OR COALESCE(v_slit_wm, 0) > 0 OR v_slit_wkg > 0) THEN
    v_status := 'na'; v_msg := 'Slitting not recorded yet.'; v_na_count := v_na_count + 1;
  ELSE
    v_waste_pct := NULL; v_waste_basis := 'meters';
    IF v_slit_m > 0 AND v_slit_wm IS NOT NULL AND v_slit_wm >= 0 THEN
      v_waste_pct := pg_catalog.round((v_slit_wm / v_slit_m) * 100.0, 2);
    ELSIF (v_qty_slit + v_slit_wkg) > 0 THEN
      v_waste_pct := pg_catalog.round((v_slit_wkg / (v_qty_slit + v_slit_wkg)) * 100.0, 2); v_waste_basis := 'kg';
    END IF;
    IF v_waste_pct IS NULL THEN
      v_status := 'na'; v_msg := 'Slitting waste rate cannot be calculated yet.'; v_na_count := v_na_count + 1;
    ELSIF v_waste_pct <= v_allow_pct + 0.01 THEN
      v_status := 'pass'; v_msg := pg_catalog.format('Slitting waste %s%% (%s) is within %s%% allowance (%s).', v_waste_pct, v_waste_basis, v_allow_pct, v_allow_src); v_pass_count := v_pass_count + 1;
    ELSE
      v_status := 'fail'; v_msg := pg_catalog.format('Slitting waste %s%% (%s) exceeds %s%% allowance (%s).', v_waste_pct, v_waste_basis, v_allow_pct, v_allow_src); v_fail_count := v_fail_count + 1;
    END IF;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R04', 'stage', 'Slitting', 'category', 'Wastage Allowance', 'title', 'Slitting waste % within allowance', 'status', v_status, 'message', v_msg));

  -- R05: Pouching Waste vs Allowance
  SELECT pct, source INTO v_allow_pct, v_allow_src FROM private.server_check_allowance(v_allowances, 'pouching', v_printing_mode, 3);
  IF NOT (v_qty_pouch > 0 OR v_pouch_m > 0 OR COALESCE(v_pouch_wm, 0) > 0 OR v_pouch_wkg > 0) THEN
    v_status := 'na'; v_msg := 'Pouching not recorded yet.'; v_na_count := v_na_count + 1;
  ELSE
    v_waste_pct := NULL; v_waste_basis := 'meters';
    IF v_pouch_m > 0 AND v_pouch_wm IS NOT NULL AND v_pouch_wm >= 0 THEN
      v_waste_pct := pg_catalog.round((v_pouch_wm / v_pouch_m) * 100.0, 2);
    ELSIF (v_qty_pouch + v_pouch_wkg) > 0 THEN
      v_waste_pct := pg_catalog.round((v_pouch_wkg / (v_qty_pouch + v_pouch_wkg)) * 100.0, 2); v_waste_basis := 'kg';
    END IF;
    IF v_waste_pct IS NULL THEN
      v_status := 'na'; v_msg := 'Pouching waste rate cannot be calculated yet.'; v_na_count := v_na_count + 1;
    ELSIF v_waste_pct <= v_allow_pct + 0.01 THEN
      v_status := 'pass'; v_msg := pg_catalog.format('Pouching waste %s%% (%s) is within %s%% allowance (%s).', v_waste_pct, v_waste_basis, v_allow_pct, v_allow_src); v_pass_count := v_pass_count + 1;
    ELSE
      v_status := 'fail'; v_msg := pg_catalog.format('Pouching waste %s%% (%s) exceeds %s%% allowance (%s).', v_waste_pct, v_waste_basis, v_allow_pct, v_allow_src); v_fail_count := v_fail_count + 1;
    END IF;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R05', 'stage', 'Pouching', 'category', 'Wastage Allowance', 'title', 'Pouching waste % within allowance', 'status', v_status, 'message', v_msg));

  -- R06: Overall Job Total Waste vs Allowance
  SELECT pct, source INTO v_allow_pct, v_allow_src FROM private.server_check_allowance(v_allowances, 'overall', v_printing_mode, 5);
  v_waste_out := GREATEST(COALESCE(rec.total_wastage_kg, 0), 0);
  v_net_out := GREATEST(COALESCE(rec.gross_production_kg, 0), 0);
  v_waste_pct := rec.wastage_percentage;
  IF (v_waste_pct IS NULL OR v_waste_pct <= 0) AND v_waste_out > 0 THEN
    IF v_total_input_kg > 0 THEN
      v_waste_pct := pg_catalog.round((v_waste_out / v_total_input_kg) * 100.0, 2);
    ELSIF (v_net_out + v_waste_out) > 0 THEN
      v_waste_pct := pg_catalog.round((v_waste_out / (v_net_out + v_waste_out)) * 100.0, 2);
    END IF;
  END IF;
  IF v_waste_pct IS NULL AND v_net_out <= 0 AND v_waste_out <= 0 THEN
    v_status := 'na'; v_msg := 'Overall job production & waste not recorded yet.'; v_na_count := v_na_count + 1;
  ELSIF COALESCE(v_waste_pct, 0) <= v_allow_pct + 0.01 THEN
    v_status := 'pass'; v_msg := pg_catalog.format('Overall waste %s%% is within %s%% allowance (%s).', pg_catalog.round(COALESCE(v_waste_pct, 0), 2), v_allow_pct, v_allow_src); v_pass_count := v_pass_count + 1;
  ELSE
    v_status := 'fail'; v_msg := pg_catalog.format('Overall waste %s%% exceeds %s%% allowance (%s).', pg_catalog.round(COALESCE(v_waste_pct, 0), 2), v_allow_pct, v_allow_src); v_fail_count := v_fail_count + 1;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R06', 'stage', 'Overall', 'category', 'Wastage Allowance', 'title', 'Overall job waste % within allowance', 'status', v_status, 'message', v_msg));

  -- R07: Printing meters & waste meters recorded
  IF v_qty_print <= 0 THEN
    v_status := 'na'; v_msg := 'Printing output not recorded.'; v_na_count := v_na_count + 1;
  ELSIF v_print_m > 0 AND v_print_wm IS NOT NULL AND v_print_wm >= 0 THEN
    v_status := 'pass'; v_msg := pg_catalog.format('Printing meters (%s m) & waste meters (%s m) recorded.', v_print_m, v_print_wm); v_pass_count := v_pass_count + 1;
  ELSE
    v_status := 'fail'; v_msg := 'Missing required Printing meters or waste meters.'; v_fail_count := v_fail_count + 1;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R07', 'stage', 'Printing', 'category', 'Stage Meters', 'title', 'Printing run meters & waste meters recorded', 'status', v_status, 'message', v_msg));

  -- R08: Lamination Pass 1 meters & waste meters recorded
  IF v_qty_lam1 <= 0 THEN
    v_status := 'na'; v_msg := 'Lamination L1 output not recorded.'; v_na_count := v_na_count + 1;
  ELSIF v_lam1_m > 0 AND v_lam1_wm IS NOT NULL AND v_lam1_wm >= 0 THEN
    v_status := 'pass'; v_msg := pg_catalog.format('Lamination L1 meters (%s m) & waste meters (%s m) recorded.', v_lam1_m, v_lam1_wm); v_pass_count := v_pass_count + 1;
  ELSE
    v_status := 'fail'; v_msg := 'Missing required Lamination L1 meters or waste meters.'; v_fail_count := v_fail_count + 1;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R08', 'stage', 'Lamination L1', 'category', 'Stage Meters', 'title', 'Lamination Pass 1 meters & waste meters recorded', 'status', v_status, 'message', v_msg));

  -- R09: Lamination Pass 2 meters & waste meters recorded
  IF v_qty_lam2 <= 0 THEN
    v_status := 'na'; v_msg := 'Lamination L2 output not recorded.'; v_na_count := v_na_count + 1;
  ELSIF v_lam2_m > 0 AND v_lam2_wm IS NOT NULL AND v_lam2_wm >= 0 THEN
    v_status := 'pass'; v_msg := pg_catalog.format('Lamination L2 meters (%s m) & waste meters (%s m) recorded.', v_lam2_m, v_lam2_wm); v_pass_count := v_pass_count + 1;
  ELSE
    v_status := 'fail'; v_msg := 'Missing required Lamination L2 meters or waste meters.'; v_fail_count := v_fail_count + 1;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R09', 'stage', 'Lamination L2', 'category', 'Stage Meters', 'title', 'Lamination Pass 2 meters & waste meters recorded', 'status', v_status, 'message', v_msg));

  -- R10: Slitting meters & waste meters recorded
  IF v_qty_slit <= 0 THEN
    v_status := 'na'; v_msg := 'Slitting output not recorded.'; v_na_count := v_na_count + 1;
  ELSIF v_slit_m > 0 AND v_slit_wm IS NOT NULL AND v_slit_wm >= 0 THEN
    v_status := 'pass'; v_msg := pg_catalog.format('Slitting meters (%s m) & waste meters (%s m) recorded.', v_slit_m, v_slit_wm); v_pass_count := v_pass_count + 1;
  ELSE
    v_status := 'fail'; v_msg := 'Missing required Slitting meters or waste meters.'; v_fail_count := v_fail_count + 1;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R10', 'stage', 'Slitting', 'category', 'Stage Meters', 'title', 'Slitting meters & waste meters recorded', 'status', v_status, 'message', v_msg));

  -- R11: Pouching meters, waste meters & pouch count recorded
  IF v_qty_pouch <= 0 THEN
    v_status := 'na'; v_msg := 'Pouching output not recorded.'; v_na_count := v_na_count + 1;
  ELSIF v_pouch_m > 0 AND v_pouch_wm IS NOT NULL AND v_pouch_wm >= 0 AND v_qty_pouch_pcs > 0 THEN
    v_status := 'pass'; v_msg := pg_catalog.format('Pouching meters (%s m), waste (%s m) & pcs (%s) recorded.', v_pouch_m, v_pouch_wm, v_qty_pouch_pcs); v_pass_count := v_pass_count + 1;
  ELSE
    v_status := 'fail'; v_msg := 'Missing required Pouching meters, waste meters or pouch count pcs.'; v_fail_count := v_fail_count + 1;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R11', 'stage', 'Pouching', 'category', 'Stage Meters', 'title', 'Pouching meters, waste meters & pouch count recorded', 'status', v_status, 'message', v_msg));

  -- R12: Printing meters vs consumed plain film weight (using booked kg when held)
  IF v_print_m > 0 THEN
    IF rec.input_rolls_list IS NOT NULL AND pg_catalog.jsonb_typeof(rec.input_rolls_list) = 'array' THEN
      FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(rec.input_rolls_list)
      LOOP
        IF COALESCE(v_elem ->> 'stage', '') = '' OR pg_catalog.lower(v_elem ->> 'stage') LIKE '%print%' THEN
          v_elem_kg := COALESCE(private.server_check_num(v_elem ->> 'consumedWeightKg'), private.server_check_num(v_elem ->> 'consumedKg'), 0);
          v_elem_code := pg_catalog.lower(pg_catalog.btrim(COALESCE(v_elem ->> 'barcodeId', v_elem ->> 'barcode', '')));
          IF v_elem_code <> '' THEN
            SELECT COALESCE(e.applied_stock_kg, e.consumed_kg, 0)
              INTO v_held_booked
            FROM public.inventory_ledger_entries AS e
            WHERE e.entry_kind = 'issue'
              AND e.stock_held = true
              AND pg_catalog.lower(pg_catalog.btrim(e.barcode)) = v_elem_code
              AND (
                e.production_record_id = rec.id
                OR (
                  NULLIF(pg_catalog.btrim(COALESCE(e.production_record_id, '')), '') IS NULL
                  AND rec.id = private.held_issue_target_record_id(e.order_id, e.barcode, e.stage)
                )
              )
            LIMIT 1;
            IF FOUND THEN
              v_elem_kg := v_held_booked;
            END IF;
          END IF;
          v_elem_mic := COALESCE(private.server_check_num(v_elem ->> 'micron'), rec.print_micron, 0);
          v_elem_wid := COALESCE(private.server_check_num(v_elem ->> 'widthMm'), rec.print_width_mm, 0);
          v_elem_dens := private.server_check_density(COALESCE(NULLIF(v_elem ->> 'filmType', ''), NULLIF(rec.print_film_type, ''), NULLIF(jm.layers -> 0 ->> 'filmType', ''), jm.layers -> 0 ->> 'material'));
          IF v_elem_kg > 0 AND v_elem_mic > 0 AND v_elem_wid > 0 AND COALESCE(v_elem_dens, 0) > 0 THEN
            v_expected_m := v_expected_m + ((v_elem_kg * 1000000.0) / (v_elem_dens * v_elem_wid * v_elem_mic));
            v_m_cnt := v_m_cnt + 1;
          END IF;
        END IF;
      END LOOP;
    END IF;
    FOR v_held_rec IN
      SELECT
        COALESCE(e.applied_stock_kg, e.consumed_kg, 0) AS booked_kg,
        e.micron,
        e.width_mm,
        e.film_type
      FROM public.inventory_ledger_entries AS e
      WHERE e.entry_kind = 'issue'
        AND e.stock_held = true
        AND COALESCE(e.applied_stock_kg, e.consumed_kg, 0) > 0
        AND (COALESCE(e.stage, '') = '' OR pg_catalog.lower(e.stage) LIKE '%print%')
        AND (
          e.production_record_id = rec.id
          OR (
            NULLIF(pg_catalog.btrim(COALESCE(e.production_record_id, '')), '') IS NULL
            AND rec.id = private.held_issue_target_record_id(e.order_id, e.barcode, e.stage)
          )
        )
        AND NOT (pg_catalog.lower(pg_catalog.btrim(e.barcode)) = ANY(v_seen_roll_codes))
    LOOP
      v_elem_mic := COALESCE(v_held_rec.micron, rec.print_micron, 0);
      v_elem_wid := COALESCE(v_held_rec.width_mm, rec.print_width_mm, 0);
      v_elem_dens := private.server_check_density(COALESCE(NULLIF(v_held_rec.film_type, ''), NULLIF(rec.print_film_type, ''), NULLIF(jm.layers -> 0 ->> 'filmType', ''), jm.layers -> 0 ->> 'material'));
      IF v_held_rec.booked_kg > 0 AND v_elem_mic > 0 AND v_elem_wid > 0 AND COALESCE(v_elem_dens, 0) > 0 THEN
        v_expected_m := v_expected_m + ((v_held_rec.booked_kg * 1000000.0) / (v_elem_dens * v_elem_wid * v_elem_mic));
        v_m_cnt := v_m_cnt + 1;
      END IF;
    END LOOP;
  END IF;
  IF v_m_cnt = 0 OR v_print_m <= 0 OR v_expected_m <= 0 THEN
    v_status := 'na'; v_msg := 'Insufficient roll dimensions/meters for film-weight cross-check.'; v_na_count := v_na_count + 1;
  ELSE
    v_expected_m := pg_catalog.round(v_expected_m);
    v_gap_pct := pg_catalog.round((pg_catalog.abs(v_print_m - v_expected_m) / v_expected_m) * 100.0, 2);
    IF v_gap_pct <= v_tol_pct THEN
      v_status := 'pass'; v_msg := pg_catalog.format('Printed %s m matches plain film theory (%s m, %s%% gap).', v_print_m, v_expected_m, v_gap_pct); v_pass_count := v_pass_count + 1;
    ELSE
      v_status := 'fail'; v_msg := pg_catalog.format('Printed %s m diverges from film theory (%s m, %s%% > %s%%).', v_print_m, v_expected_m, v_gap_pct, v_tol_pct); v_fail_count := v_fail_count + 1;
    END IF;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R12', 'stage', 'Printing', 'category', 'Meters vs Kg', 'title', 'Printing meters match consumed plain film weight', 'status', v_status, 'message', v_msg));

  -- R13: Cross-stage meters flow conservation
  v_violations := ARRAY[]::text[];
  IF v_print_m > 0 AND v_lam1_m > 0 AND v_lam1_m > v_print_m * v_tol_factor THEN
    v_violations := v_violations || pg_catalog.format('Lamination L1 (%s m) exceeds Printing (%s m)', v_lam1_m, v_print_m);
  END IF;
  IF v_lam1_m > 0 AND v_lam2_m > 0 AND v_lam2_m > v_lam1_m * v_tol_factor THEN
    v_violations := v_violations || pg_catalog.format('Lamination L2 (%s m) exceeds Lamination L1 (%s m)', v_lam2_m, v_lam1_m);
  END IF;
  v_max_up := GREATEST(v_lam2_m, v_lam1_m, v_print_m, 0);
  IF v_max_up > 0 AND v_slit_m > 0 AND v_slit_m > v_max_up * v_tol_factor THEN
    v_violations := v_violations || pg_catalog.format('Slitting (%s m) exceeds upstream (%s m)', v_slit_m, v_max_up);
  END IF;
  IF v_max_up > 0 AND v_pouch_m > 0 AND v_pouch_m > v_max_up * v_tol_factor THEN
    v_violations := v_violations || pg_catalog.format('Pouching (%s m) exceeds upstream (%s m)', v_pouch_m, v_max_up);
  END IF;
  IF NOT ((v_print_m > 0 AND v_lam1_m > 0) OR (v_lam1_m > 0 AND v_lam2_m > 0) OR (v_max_up > 0 AND (v_slit_m > 0 OR v_pouch_m > 0))) THEN
    v_status := 'na'; v_msg := 'At least two stages with meters required to check flow.'; v_na_count := v_na_count + 1;
  ELSIF pg_catalog.array_length(v_violations, 1) IS NULL THEN
    v_status := 'pass'; v_msg := pg_catalog.format('Downstream stage meters remain within +%s%% of upstream meters.', v_tol_pct); v_pass_count := v_pass_count + 1;
  ELSE
    v_status := 'fail'; v_msg := pg_catalog.array_to_string(v_violations, '; '); v_fail_count := v_fail_count + 1;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R13', 'stage', 'Process Flow', 'category', 'Meters vs Kg', 'title', 'Downstream stage meters within upstream stage meters', 'status', v_status, 'message', v_msg));

  -- R14: Dry Ink GSM Bounds (0.2 - 12.0 g/m2)
  v_ink_gsm := rec.actual_ink_gsm;
  IF v_ink_gsm IS NULL OR v_ink_gsm <= 0 THEN
    v_status := 'na'; v_msg := 'Actual dry ink GSM not recorded.'; v_na_count := v_na_count + 1;
  ELSIF v_ink_gsm >= 0.2 AND v_ink_gsm <= 12.0 THEN
    v_status := 'pass'; v_msg := pg_catalog.format('Actual ink GSM (%s g/m2) within 0.2-12.0 g/m2.', v_ink_gsm); v_pass_count := v_pass_count + 1;
  ELSE
    v_status := 'fail'; v_msg := pg_catalog.format('Actual ink GSM (%s g/m2) outside realistic range (0.2-12.0 g/m2).', v_ink_gsm); v_fail_count := v_fail_count + 1;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R14', 'stage', 'Printing', 'category', 'Material Chemistry', 'title', 'Printing dry ink GSM within valid bounds (0.2-12.0)', 'status', v_status, 'message', v_msg));

  -- R15: Adhesive GSM Bounds (0.3 - 15.0 g/m2)
  v_adh1_gsm := rec.actual_adhesive_gsm;
  v_adh2_gsm := rec.actual_adhesive_gsm_l2;
  v_vals := ARRAY[]::text[];
  v_bad := ARRAY[]::text[];
  IF COALESCE(v_adh1_gsm, 0) > 0 THEN
    v_vals := v_vals || v_adh1_gsm::text;
    IF v_adh1_gsm < 0.3 OR v_adh1_gsm > 15.0 THEN v_bad := v_bad || v_adh1_gsm::text; END IF;
  END IF;
  IF COALESCE(v_adh2_gsm, 0) > 0 THEN
    v_vals := v_vals || v_adh2_gsm::text;
    IF v_adh2_gsm < 0.3 OR v_adh2_gsm > 15.0 THEN v_bad := v_bad || v_adh2_gsm::text; END IF;
  END IF;
  IF pg_catalog.array_length(v_vals, 1) IS NULL THEN
    v_status := 'na'; v_msg := 'Adhesive coat GSM not recorded.'; v_na_count := v_na_count + 1;
  ELSIF pg_catalog.array_length(v_bad, 1) IS NULL THEN
    v_status := 'pass'; v_msg := pg_catalog.format('Adhesive GSM (%s g/m2) within 0.3-15.0 g/m2.', pg_catalog.array_to_string(v_vals, ', ')); v_pass_count := v_pass_count + 1;
  ELSE
    v_status := 'fail'; v_msg := pg_catalog.format('Adhesive GSM (%s g/m2) outside realistic range (0.3-15.0 g/m2).', pg_catalog.array_to_string(v_bad, ', ')); v_fail_count := v_fail_count + 1;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R15', 'stage', 'Lamination', 'category', 'Material Chemistry', 'title', 'Lamination adhesive GSM within valid bounds (0.3-15.0)', 'status', v_status, 'message', v_msg));

  -- R16: Overall Mass Balance (total input vs output + waste)
  v_net_out := COALESCE(NULLIF(rec.net_usable_kg, 0), rec.gross_production_kg, 0);
  v_waste_out := GREATEST(COALESCE(rec.total_wastage_kg, 0), 0);
  IF v_total_input_kg <= 0 OR (v_net_out + v_waste_out) <= 0 THEN
    v_status := 'na'; v_msg := 'Input and output/waste kg required for mass balance check.'; v_na_count := v_na_count + 1;
  ELSE
    v_account_out := pg_catalog.round(v_net_out + v_waste_out, 2);
    v_gap_pct := pg_catalog.round((pg_catalog.abs(v_account_out - v_total_input_kg) / v_total_input_kg) * 100.0, 2);
    IF v_gap_pct <= GREATEST(v_tol_pct, 10) THEN
      v_status := 'pass'; v_msg := pg_catalog.format('Accounted output+waste (%s kg) matches total input (%s kg, %s%% gap).', v_account_out, v_total_input_kg, v_gap_pct); v_pass_count := v_pass_count + 1;
    ELSE
      v_status := 'fail'; v_msg := pg_catalog.format('Mass balance mismatch: output+waste %s kg vs input %s kg (%s%% > %s%%).', v_account_out, v_total_input_kg, v_gap_pct, GREATEST(v_tol_pct, 10)); v_fail_count := v_fail_count + 1;
    END IF;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R16', 'stage', 'Overall', 'category', 'Mass Balance', 'title', 'Total input kg reconciles with output + waste kg', 'status', v_status, 'message', v_msg));

  -- R17: Job Master Linked & Reverse/Surface Printing classified
  IF v_has_jm AND v_printing_mode IN ('Reverse', 'Surface') THEN
    v_status := 'pass'; v_msg := pg_catalog.format('Linked to Job Master (%s printing).', v_printing_mode); v_pass_count := v_pass_count + 1;
  ELSE
    v_status := 'fail';
    v_msg := CASE WHEN NOT v_has_jm THEN 'Production record is not linked to a valid Job Master.' ELSE 'Linked Job Master is missing Reverse/Surface Printing classification.' END;
    v_fail_count := v_fail_count + 1;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R17', 'stage', 'Job Master', 'category', 'Specification', 'title', 'Job Master linked & Reverse/Surface Printing classified', 'status', v_status, 'message', v_msg));

  -- R18: Consumed printing rolls match Job Master spec
  v_spec_layer := CASE WHEN v_has_jm AND jm.layers IS NOT NULL AND pg_catalog.jsonb_typeof(jm.layers) = 'array' AND pg_catalog.jsonb_array_length(jm.layers) > 0 THEN jm.layers -> 0 ELSE NULL END;
  v_spec_film := private.server_check_film_key(COALESCE(NULLIF(v_spec_layer ->> 'filmType', ''), NULLIF(v_spec_layer ->> 'material', ''), rec.print_film_type));
  v_spec_mic := COALESCE(private.server_check_num(v_spec_layer ->> 'micron'), rec.print_micron, 0);
  v_spec_width := COALESCE(CASE WHEN v_has_jm THEN jm.print_width_mm ELSE NULL END, rec.print_width_mm, 0);
  v_issues := ARRAY[]::text[];
  v_m_cnt := 0;
  IF COALESCE(v_spec_film, '') <> '' AND rec.input_rolls_list IS NOT NULL AND pg_catalog.jsonb_typeof(rec.input_rolls_list) = 'array' THEN
    FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(rec.input_rolls_list)
    LOOP
      IF COALESCE(v_elem ->> 'stage', '') = '' OR pg_catalog.lower(v_elem ->> 'stage') LIKE '%print%' THEN
        v_m_cnt := v_m_cnt + 1;
        v_r_film := private.server_check_film_key(v_elem ->> 'filmType');
        v_r_mic := COALESCE(private.server_check_num(v_elem ->> 'micron'), 0);
        v_r_wid := COALESCE(private.server_check_num(v_elem ->> 'widthMm'), 0);
        IF COALESCE(v_r_film, '') <> '' AND v_r_film <> v_spec_film THEN
          v_issues := v_issues || pg_catalog.format('Film %s != %s', COALESCE(v_elem ->> 'filmType', ''), v_spec_film);
        END IF;
        IF v_spec_mic > 0 AND v_r_mic > 0 AND pg_catalog.abs(v_r_mic - v_spec_mic) > 0.5 THEN
          v_issues := v_issues || pg_catalog.format('Micron %s != %s', v_r_mic, v_spec_mic);
        END IF;
        IF v_spec_width > 0 AND v_r_wid > 0 AND v_r_wid < v_spec_width - 0.5 THEN
          v_issues := v_issues || pg_catalog.format('Width %smm < %smm', v_r_wid, v_spec_width);
        END IF;
      END IF;
    END LOOP;
  END IF;
  IF COALESCE(v_spec_film, '') = '' OR v_m_cnt = 0 THEN
    v_status := 'na'; v_msg := 'No linked print layer spec or consumed print rolls to compare.'; v_na_count := v_na_count + 1;
  ELSIF pg_catalog.array_length(v_issues, 1) IS NULL THEN
    v_status := 'pass'; v_msg := 'All consumed print rolls match Job Master substrate spec.'; v_pass_count := v_pass_count + 1;
  ELSE
    v_status := 'fail'; v_msg := pg_catalog.array_to_string(v_issues[1:3], '; '); v_fail_count := v_fail_count + 1;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R18', 'stage', 'Printing', 'category', 'Specification', 'title', 'Consumed printing film matches Job Master spec', 'status', v_status, 'message', v_msg));

  -- R19: Guardrail override or warning reason active
  v_has_warn := COALESCE(pg_catalog.btrim(rec.guardrail_warning_reason), '') <> '';
  v_has_over := COALESCE(pg_catalog.btrim(rec.film_type_override_reason), '') <> '';
  v_warn_arr := CASE WHEN pg_catalog.jsonb_typeof(v_extra -> 'guardrailWarnings') = 'array' THEN v_extra -> 'guardrailWarnings' ELSE '[]'::jsonb END;
  IF v_has_warn OR v_has_over OR pg_catalog.jsonb_array_length(v_warn_arr) > 0 THEN
    v_status := 'fail'; v_msg := 'Entry guardrail warning or manual film override logged for review.'; v_fail_count := v_fail_count + 1;
  ELSE
    v_status := 'pass'; v_msg := 'No guardrail overrides or entry warnings logged.'; v_pass_count := v_pass_count + 1;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R19', 'stage', 'Overrides', 'category', 'Governance', 'title', 'No manual guardrail warning or film override active', 'status', v_status, 'message', v_msg));

  -- R20: Balance rolls, stored meters_variance & dispatch overrun integrity
  v_issues := ARRAY[]::text[];
  v_mv_arr := CASE WHEN pg_catalog.jsonb_typeof(rec.meters_variance) = 'array' THEN rec.meters_variance ELSE '[]'::jsonb END;
  IF pg_catalog.jsonb_array_length(v_mv_arr) > 0 THEN
    v_issues := v_issues || pg_catalog.format('%s meters variance flag(s)', pg_catalog.jsonb_array_length(v_mv_arr));
  END IF;
  v_bal_arr := CASE WHEN pg_catalog.jsonb_typeof(v_extra -> 'createdBalanceRolls') = 'array' THEN v_extra -> 'createdBalanceRolls' ELSE '[]'::jsonb END;
  FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(v_bal_arr)
  LOOP
    IF COALESCE(private.server_check_num(v_elem ->> 'balanceWeightKg'), private.server_check_num(v_elem ->> 'availableWeightKg'), 0) > 0
       AND COALESCE(private.server_check_num(v_elem ->> 'balanceMeters'), private.server_check_num(v_elem ->> 'lengthMeters'), 0) <= 0 THEN
      v_bad_bal := v_bad_bal + 1;
    END IF;
  END LOOP;
  IF v_bad_bal > 0 THEN
    v_issues := v_issues || pg_catalog.format('%s balance roll(s) missing meters', v_bad_bal);
  END IF;
  v_fin_cap := GREATEST(v_qty_slit, v_qty_pouch, COALESCE(rec.gross_production_kg, 0), 0);
  IF v_fin_cap > 0 AND v_qty_disp > v_fin_cap * 1.05 THEN
    v_issues := v_issues || pg_catalog.format('Dispatched (%s kg) exceeds produced (%s kg)', v_qty_disp, v_fin_cap);
  END IF;
  IF pg_catalog.array_length(v_issues, 1) IS NULL THEN
    v_status := 'pass'; v_msg := 'Balance roll meters and dispatch quantities are consistent.'; v_pass_count := v_pass_count + 1;
  ELSE
    v_status := 'fail'; v_msg := pg_catalog.array_to_string(v_issues, '; '); v_fail_count := v_fail_count + 1;
  END IF;
  v_flags := v_flags || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'R20', 'stage', 'Rolls & Dispatch', 'category', 'Traceability', 'title', 'No balance-roll meter gaps or dispatch overruns', 'status', v_status, 'message', v_msg));

  INSERT INTO public.production_record_flags (
    record_id, order_id, job_code, job_name,
    total_rules, evaluated_count, passed_count, failed_count, na_count,
    is_flagged, flags, evaluated_at
  ) VALUES (
    rec.id, rec.order_id, COALESCE(NULLIF(rec.job_code, ''), jm.sku_code), rec.job_name,
    20, 20 - v_na_count, v_pass_count, v_fail_count, v_na_count,
    v_fail_count > 0, v_flags, pg_catalog.now()
  )
  ON CONFLICT (record_id) DO UPDATE SET
    order_id = EXCLUDED.order_id,
    job_code = EXCLUDED.job_code,
    job_name = EXCLUDED.job_name,
    total_rules = EXCLUDED.total_rules,
    evaluated_count = EXCLUDED.evaluated_count,
    passed_count = EXCLUDED.passed_count,
    failed_count = EXCLUDED.failed_count,
    na_count = EXCLUDED.na_count,
    is_flagged = EXCLUDED.is_flagged,
    flags = EXCLUDED.flags,
    evaluated_at = EXCLUDED.evaluated_at;
END;
$$;

REVOKE ALL ON FUNCTION private.evaluate_production_record_flags(text) FROM PUBLIC, anon;

-- Refresh already-held records so production_record_flags reflect booked kg immediately on deploy,
-- including held print_run rows whose production_record_id is NULL.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT DISTINCT COALESCE(
      NULLIF(pg_catalog.btrim(COALESCE(e.production_record_id, '')), ''),
      private.held_issue_target_record_id(e.order_id, e.barcode, e.stage)
    ) AS id
    FROM public.inventory_ledger_entries AS e
    WHERE e.entry_kind = 'issue'
      AND e.stock_held = true
  LOOP
    CONTINUE WHEN r.id IS NULL;
    BEGIN
      PERFORM private.evaluate_production_record_flags(r.id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Refresh server check skipped for held record %: %', r.id, SQLERRM;
    END;
  END LOOP;
END $$;
