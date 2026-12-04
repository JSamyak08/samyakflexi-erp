-- PR-6 Slice L-2 leftovers & hardening (5% meters default, view grants, layer_cnt=0 unknown).
-- Additive migration only; never modifies already-applied 20261206100000 / 20261206110000.

CREATE SCHEMA IF NOT EXISTS private;

-- =========================================================================
-- 1. Ensure meters_variance_tolerance_pct exists and upgrade any legacy 8
--    ('8', '8.', '8.0', '+08', etc.) to '5' without touching custom Admin values.
--    Note: 20261203100000 private.evaluate_production_record_checks still keeps
--    COALESCE(..., 8) only as a missing-row fallback; keeping this row seeded at
--    '5' ensures production server checks run at 5% without replacing the 600-line trigger.
-- =========================================================================

ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

INSERT INTO public.system_settings (setting_key, setting_value)
VALUES ('meters_variance_tolerance_pct', '5')
ON CONFLICT (setting_key) DO NOTHING;

UPDATE public.system_settings
SET setting_value = '5',
    updated_at = pg_catalog.now()
WHERE setting_key = 'meters_variance_tolerance_pct'
  AND pg_catalog.btrim(COALESCE(setting_value, '')) ~ '^[+]?0*8(\.0*)?$';

-- =========================================================================
-- 2. Treat layer_cnt = 0 as "unknown" (not single-layer) in job spec resolution
-- =========================================================================

CREATE OR REPLACE FUNCTION private.resolve_lamination_job_spec(
  p_order public.orders,
  p_job_master_id text DEFAULT NULL,
  p_job_code text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_jm public.job_masters%ROWTYPE;
  v_jm_json jsonb := '{}'::jsonb;
  v_has_jm boolean := false;
  v_job_master_id text;
  v_job_code text;
  v_printing_mode text := '';
  v_routing_json jsonb;
  v_lam_step_cnt integer := 0;
  v_layer_cnt integer := 0;
  v_passes integer := NULL;
BEGIN
  v_job_master_id := NULLIF(pg_catalog.btrim(COALESCE(
    NULLIF(pg_catalog.btrim(COALESCE(p_job_master_id, '')), ''),
    p_order.job_details ->> 'jobMasterId',
    ''
  )), '');
  v_job_code := COALESCE(
    NULLIF(pg_catalog.btrim(COALESCE(
      NULLIF(pg_catalog.btrim(COALESCE(p_job_code, '')), ''),
      p_order.job_details ->> 'jobCode',
      p_order.job_details ->> 'skuCode',
      ''
    )), ''),
    ''
  );

  IF v_job_master_id IS NOT NULL THEN
    SELECT * INTO v_jm FROM public.job_masters WHERE id = v_job_master_id LIMIT 1;
    v_has_jm := FOUND;
  END IF;
  IF NOT v_has_jm AND v_job_code <> '' THEN
    SELECT * INTO v_jm FROM public.job_masters
    WHERE pg_catalog.upper(pg_catalog.btrim(sku_code)) = pg_catalog.upper(v_job_code)
       OR id = v_job_code
    LIMIT 1;
    v_has_jm := FOUND;
  END IF;
  IF NOT v_has_jm AND COALESCE(pg_catalog.btrim(p_order.job_name), '') <> '' THEN
    SELECT * INTO v_jm FROM public.job_masters
    WHERE pg_catalog.lower(pg_catalog.btrim(job_name)) = pg_catalog.lower(pg_catalog.btrim(p_order.job_name))
    LIMIT 1;
    v_has_jm := FOUND;
  END IF;
  IF v_has_jm THEN
    v_jm_json := to_jsonb(v_jm);
  END IF;

  v_printing_mode := pg_catalog.lower(COALESCE(
    NULLIF(pg_catalog.btrim(v_jm_json ->> 'printing'), ''),
    NULLIF(pg_catalog.btrim(v_jm_json ->> 'printing_process'), ''),
    NULLIF(pg_catalog.btrim(p_order.job_details ->> 'printing'), ''),
    ''
  ));
  v_routing_json := COALESCE(
    CASE WHEN pg_catalog.jsonb_typeof(p_order.job_details -> 'processRouting') = 'array' AND pg_catalog.jsonb_array_length(p_order.job_details -> 'processRouting') > 0 THEN p_order.job_details -> 'processRouting' ELSE NULL END,
    CASE WHEN v_has_jm AND pg_catalog.jsonb_typeof(v_jm_json -> 'process_routing') = 'array' AND pg_catalog.jsonb_array_length(v_jm_json -> 'process_routing') > 0 THEN v_jm_json -> 'process_routing' ELSE NULL END
  );
  IF v_routing_json IS NOT NULL THEN
    SELECT COUNT(*) INTO v_lam_step_cnt
    FROM jsonb_array_elements(v_routing_json) AS s(val)
    WHERE COALESCE(s.val ->> 'operation', '') || ' ' || COALESCE(s.val ->> 'machineType', '') || ' ' || COALESCE(s.val ->> 'stageDescription', '') ~* 'laminat'
      AND COALESCE(s.val ->> 'operation', '') !~* 'pre-?laminat';
  END IF;
  IF pg_catalog.jsonb_typeof(p_order.job_details -> 'layers') = 'array' AND pg_catalog.jsonb_array_length(p_order.job_details -> 'layers') > 0 THEN
    v_layer_cnt := pg_catalog.jsonb_array_length(p_order.job_details -> 'layers');
  ELSIF v_has_jm AND pg_catalog.jsonb_typeof(v_jm_json -> 'layers') = 'array' AND pg_catalog.jsonb_array_length(v_jm_json -> 'layers') > 0 THEN
    v_layer_cnt := pg_catalog.jsonb_array_length(v_jm_json -> 'layers');
  END IF;

  -- Only a known 1-layer job is excluded regardless of Surface/Reverse mode;
  -- layer_cnt = 0 means "unknown" and falls through to routing, then unknown (NULL).
  IF v_layer_cnt = 1 THEN
    v_passes := 0;
  ELSIF v_routing_json IS NOT NULL THEN
    v_passes := LEAST(2, v_lam_step_cnt);
  ELSIF v_layer_cnt >= 3 THEN
    v_passes := 2;
  ELSIF v_layer_cnt = 2 THEN
    v_passes := 1;
  ELSE
    v_passes := NULL;
  END IF;

  RETURN jsonb_build_object(
    'hasJm', v_has_jm,
    'jmJson', v_jm_json,
    'printingMode', v_printing_mode,
    'layerCount', v_layer_cnt,
    'lamStepCount', v_lam_step_cnt,
    'hasRouting', v_routing_json IS NOT NULL,
    'laminationPasses', v_passes
  );
END;
$$;

REVOKE ALL ON FUNCTION private.resolve_lamination_job_spec(public.orders, text, text) FROM PUBLIC, anon, authenticated;

-- =========================================================================
-- 3. Update public.post_lamination_run eligibility check so layer_cnt = 0
--    falls through to routing / unknown instead of rejecting Surface 0-layer
-- =========================================================================

CREATE OR REPLACE FUNCTION public.post_lamination_run(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_client_req_id text;
  v_existing_run public.lamination_runs%ROWTYPE;
  v_rec public.production_records%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_spec jsonb := '{}'::jsonb;
  v_jm_json jsonb := '{}'::jsonb;
  v_resolved_passes integer := NULL;
  v_order_id text;
  v_pass integer;
  v_stage text;
  v_run_id text;
  v_machine text;
  v_operator text;
  v_shift text;
  v_notes text;
  v_gsm_entered numeric;
  v_nco_kg numeric;
  v_oh_kg numeric;
  v_waste_plain numeric;
  v_waste_lam numeric;
  v_waste_meters numeric;
  v_stage_meters numeric;
  v_input_arr jsonb;
  v_sub_arr jsonb;
  v_out_arr jsonb;
  v_settings jsonb;
  v_layer_cnt integer := 0;
  v_printing_mode text := '';
  v_elem jsonb;

  v_in_code text;
  v_in_cons numeric;
  v_in_meters_run numeric;
  v_sfg_row public.sfg_goods%ROWTYPE;
  v_roll_row public.inventory_rolls%ROWTYPE;
  v_in_avail numeric;
  v_in_notes jsonb;
  v_in_hist jsonb;
  v_total_consumed_in numeric := 0;
  v_primary_parent_batch text := '';
  v_resolved_width numeric := NULL;

  v_nco_item public.inventory%ROWTYPE;
  v_oh_item public.inventory%ROWTYPE;
  v_has_nco boolean := false;
  v_has_oh boolean := false;
  v_adh_ledger_id text;
  v_applied_before numeric := 0;
  v_delta numeric := 0;
  v_stock_after numeric;
  v_notif_id text;
  v_notif_payload jsonb;
  v_notifications jsonb := '[]'::jsonb;
  v_notif_type text;

  v_sub_code text;
  v_sub_cons numeric;
  v_sub_init numeric;
  v_sub_bal numeric;
  v_bal_code text;
  v_bal_meters numeric;
  v_sub_inv public.inventory%ROWTYPE;
  v_has_sub_inv boolean := false;
  v_bal_rows jsonb := '[]'::jsonb;
  v_bal_row_obj jsonb;
  v_film_ledger_id text;

  v_children jsonb := '[]'::jsonb;
  v_out_total_net numeric := 0;
  v_out_idx integer := 0;
  v_out_code text;
  v_out_gross numeric;
  v_out_tare numeric;
  v_out_net numeric;
  v_out_m numeric;
  v_out_bay text;
  v_sfg_type text;

  v_rec_id text;
  v_job_master_id text;
  v_job_code text;
  v_extra jsonb;
  v_logs_arr jsonb;
  v_mats_arr jsonb;
  v_out_rolls_arr jsonb;
  v_log_entry jsonb;
  v_actor_name text;
  v_inserted_run public.lamination_runs%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in before posting a lamination run.'
      USING ERRCODE = '42501';
  END IF;
  IF NOT private.can_edit_lamination() THEN
    RAISE EXCEPTION 'Your role cannot post lamination runs.'
      USING ERRCODE = '42501';
  END IF;

  IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Lamination run payload must be a JSON object.'
      USING ERRCODE = '22023';
  END IF;

  v_client_req_id := NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'clientRequestId', p_payload ->> 'client_request_id', '')), '');
  IF v_client_req_id IS NULL THEN
    RAISE EXCEPTION 'clientRequestId is required.'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent retries carrying the same clientRequestId
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('lam_run:' || v_client_req_id));

  -- 1. Idempotency check
  SELECT * INTO v_existing_run
  FROM public.lamination_runs
  WHERE client_request_id = v_client_req_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_run.status = 'voided' THEN
      RAISE EXCEPTION 'This lamination run request (%) was already voided.', v_client_req_id
        USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_rec
    FROM public.production_records
    WHERE id = v_existing_run.production_record_id
    LIMIT 1;
    RETURN jsonb_build_object(
      'idempotent', true,
      'run', to_jsonb(v_existing_run),
      'productionRecord', CASE WHEN v_rec.id IS NOT NULL THEN to_jsonb(v_rec) ELSE NULL END,
      'notifications', '[]'::jsonb,
      'createdBalanceRolls', '[]'::jsonb
    );
  END IF;

  -- 2. Parse & validate required fields
  v_order_id := NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'orderId', p_payload ->> 'order_id', '')), '');
  IF v_order_id IS NULL THEN
    RAISE EXCEPTION 'orderId is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = v_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % was not found.', v_order_id USING ERRCODE = '22023';
  END IF;

  v_pass := COALESCE(
    (private.json_finite_number(p_payload, 'pass'))::integer,
    1
  );
  IF v_pass NOT IN (1, 2) THEN
    RAISE EXCEPTION 'Pass must be 1 or 2 (got %).', v_pass USING ERRCODE = '22023';
  END IF;
  v_stage := CASE WHEN v_pass = 2 THEN 'Lamination (Pass 2)' ELSE 'Lamination (Pass 1)' END;

  v_job_master_id := NULLIF(pg_catalog.btrim(COALESCE(
    p_payload ->> 'jobMasterId',
    p_payload ->> 'job_master_id',
    v_order.job_details ->> 'jobMasterId',
    ''
  )), '');
  v_job_code := COALESCE(
    NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'jobCode', v_order.job_details ->> 'jobCode', v_order.job_details ->> 'skuCode', '')), ''),
    ''
  );

  v_spec := private.resolve_lamination_job_spec(v_order, v_job_master_id, v_job_code);
  v_jm_json := COALESCE(v_spec -> 'jmJson', '{}'::jsonb);
  v_printing_mode := COALESCE(v_spec ->> 'printingMode', '');
  v_layer_cnt := COALESCE((v_spec ->> 'layerCount')::integer, 0);
  v_resolved_passes := (v_spec ->> 'laminationPasses')::integer;

  -- Check lamination pass eligibility (1-layer Reverse/Surface rejected; layer_cnt = 0 means unknown)
  IF v_layer_cnt = 1 THEN
    RAISE EXCEPTION 'Single-layer Reverse and Surface jobs do not enter lamination.'
      USING ERRCODE = '22023';
  END IF;
  IF v_resolved_passes = 0 THEN
    RAISE EXCEPTION 'This job''s process routing does not include lamination.'
      USING ERRCODE = '22023';
  END IF;
  IF v_pass = 2 AND v_resolved_passes IS NOT NULL AND v_resolved_passes < 2 THEN
    RAISE EXCEPTION 'Pass 2 (L2) is not allowed on a 2-layer / single-pass lamination job.'
      USING ERRCODE = '22023';
  END IF;

  v_gsm_entered := COALESCE(
    private.json_finite_number(p_payload, 'adhesiveGsmEntered'),
    private.json_finite_number(p_payload, 'adhesive_gsm_entered')
  );
  v_nco_kg := COALESCE(private.json_finite_number(p_payload, 'ncoKg'), private.json_finite_number(p_payload, 'nco_kg'));
  v_oh_kg := COALESCE(private.json_finite_number(p_payload, 'ohKg'), private.json_finite_number(p_payload, 'oh_kg'));
  v_waste_plain := COALESCE(
    private.json_finite_number(p_payload, 'wastePlainSubstrateKg'),
    private.json_finite_number(p_payload, 'waste_plain_substrate_kg'),
    0
  );
  v_waste_lam := COALESCE(
    private.json_finite_number(p_payload, 'wasteLaminateKg'),
    private.json_finite_number(p_payload, 'waste_laminate_kg'),
    0
  );
  v_waste_meters := COALESCE(
    private.json_finite_number(p_payload, 'wasteMeters'),
    private.json_finite_number(p_payload, 'waste_meters')
  );
  v_stage_meters := COALESCE(
    private.json_finite_number(p_payload, 'outputMeters'),
    private.json_finite_number(p_payload, 'stageMeters'),
    private.json_finite_number(p_payload, 'output_meters')
  );

  IF v_gsm_entered IS NULL OR v_gsm_entered < 0 THEN
    RAISE EXCEPTION 'Adhesive GSM must be 0 or greater.' USING ERRCODE = '22023';
  END IF;
  IF v_nco_kg IS NULL OR v_nco_kg < 0 THEN
    RAISE EXCEPTION 'NCO weight (kg) must be 0 or greater.' USING ERRCODE = '22023';
  END IF;
  IF v_oh_kg IS NULL OR v_oh_kg < 0 THEN
    RAISE EXCEPTION 'OH weight (kg) must be 0 or greater.' USING ERRCODE = '22023';
  END IF;
  IF v_waste_meters IS NULL OR v_waste_meters < 0 THEN
    RAISE EXCEPTION '% waste meters is required (enter 0 if none).', v_stage USING ERRCODE = '22023';
  END IF;

  v_input_arr := CASE WHEN pg_catalog.jsonb_typeof(p_payload -> 'inputRolls') = 'array' THEN p_payload -> 'inputRolls' ELSE COALESCE(p_payload -> 'input_rolls', '[]'::jsonb) END;
  v_sub_arr := CASE WHEN pg_catalog.jsonb_typeof(p_payload -> 'substrateRolls') = 'array' THEN p_payload -> 'substrateRolls' ELSE COALESCE(p_payload -> 'substrate_rolls', '[]'::jsonb) END;
  v_out_arr := CASE WHEN pg_catalog.jsonb_typeof(p_payload -> 'outputRolls') = 'array' THEN p_payload -> 'outputRolls' ELSE COALESCE(p_payload -> 'output_rolls', '[]'::jsonb) END;

  IF pg_catalog.jsonb_array_length(v_input_arr) < 1 THEN
    RAISE EXCEPTION 'At least one input roll is required.' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_array_length(v_out_arr) < 1 THEN
    RAISE EXCEPTION 'At least one laminated output roll is required.' USING ERRCODE = '22023';
  END IF;

  -- Sum / validate output rolls & infer total stage meters if omitted at top level
  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_out_arr)
  LOOP
    v_out_net := COALESCE(
      private.json_finite_number(v_elem, 'netWeightKg'),
      private.json_finite_number(v_elem, 'netKg'),
      GREATEST(0, COALESCE(private.json_finite_number(v_elem, 'grossWeightKg'), private.json_finite_number(v_elem, 'grossKg'), 0) - COALESCE(private.json_finite_number(v_elem, 'tareWeightKg'), private.json_finite_number(v_elem, 'tareKg'), 0))
    );
    v_out_m := COALESCE(private.json_finite_number(v_elem, 'lengthMeters'), private.json_finite_number(v_elem, 'length_meters'));
    IF v_out_net IS NULL OR v_out_net <= 0 THEN
      RAISE EXCEPTION 'Each laminated output roll must have net kg greater than 0.' USING ERRCODE = '22023';
    END IF;
    IF v_out_m IS NULL OR v_out_m <= 0 THEN
      RAISE EXCEPTION 'Child roll length (m) must be greater than 0.' USING ERRCODE = '22023';
    END IF;
    v_out_total_net := ROUND(v_out_total_net + v_out_net, 3);
    IF v_resolved_width IS NULL THEN
      v_resolved_width := NULLIF(COALESCE(private.json_finite_number(v_elem, 'widthMm'), private.json_finite_number(v_elem, 'width_mm'), 0), 0);
    END IF;
  END LOOP;

  IF v_stage_meters IS NULL OR v_stage_meters <= 0 THEN
    SELECT COALESCE(SUM(COALESCE(private.json_finite_number(el.val, 'lengthMeters'), private.json_finite_number(el.val, 'length_meters'), 0)), 0)
    INTO v_stage_meters
    FROM jsonb_array_elements(v_out_arr) AS el(val);
  END IF;
  IF v_stage_meters IS NULL OR v_stage_meters <= 0 THEN
    RAISE EXCEPTION '% meters run must be greater than 0.', v_stage USING ERRCODE = '22023';
  END IF;

  v_run_id := COALESCE(
    NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'runId', p_payload ->> 'id', '')), ''),
    'LAM-RUN-' || REPLACE(gen_random_uuid()::text, '-', '')
  );
  SELECT full_name INTO v_actor_name FROM public.users WHERE auth_user_id = v_uid LIMIT 1;
  v_machine := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'machineName', p_payload ->> 'machine_name', '')), ''), 'Solventless Laminator');
  v_operator := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'operatorName', p_payload ->> 'operator_name', '')), ''), COALESCE(v_actor_name, 'Operator'));
  v_shift := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'shift', '')), ''), 'Day');
  v_notes := NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'notes', '')), '');

  -- 3. Lock & deduct input SFG / inventory_rolls rows (SELECT ... FOR UPDATE)
  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_input_arr)
  LOOP
    v_in_code := NULLIF(pg_catalog.btrim(COALESCE(v_elem ->> 'barcode', v_elem ->> 'sfgBatchCode', v_elem ->> 'barcodeId', '')), '');
    v_in_cons := COALESCE(private.json_finite_number(v_elem, 'consumedKg'), private.json_finite_number(v_elem, 'consumedWeightKg'), 0);
    v_in_meters_run := COALESCE(private.json_finite_number(v_elem, 'metersRun'), private.json_finite_number(v_elem, 'stageMeters'), v_stage_meters);

    IF v_in_code IS NULL OR v_in_cons <= 0 THEN
      RAISE EXCEPTION 'Each input roll needs a valid barcode and consumed kg > 0.' USING ERRCODE = '22023';
    END IF;
    IF v_primary_parent_batch = '' THEN
      v_primary_parent_batch := v_in_code;
    END IF;

    SELECT * INTO v_sfg_row
    FROM public.sfg_goods
    WHERE sfg_batch_code = v_in_code
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Input SFG roll % was not found or was already consumed.', v_in_code USING ERRCODE = '22023';
    END IF;

    v_in_avail := COALESCE(v_sfg_row.available_kg, GREATEST(0, COALESCE(v_sfg_row.total_net_kg, 0) - COALESCE(v_sfg_row.consumed_kg, 0)), 0);
    IF v_in_avail + 0.01 < v_in_cons THEN
      RAISE EXCEPTION 'Roll % already consumed or insufficient available kg (available % kg, requested % kg).', v_in_code, ROUND(v_in_avail, 2), ROUND(v_in_cons, 2)
        USING ERRCODE = '22023';
    END IF;

    IF v_resolved_width IS NULL THEN
      v_resolved_width := COALESCE(
        NULLIF(COALESCE(private.json_finite_number(v_elem, 'widthMm'), private.json_finite_number(v_elem, 'width_mm'), 0), 0),
        NULLIF(COALESCE(v_sfg_row.width_mm, 0), 0)
      );
    END IF;

    v_in_notes := '{}'::jsonb;
    BEGIN
      IF COALESCE(pg_catalog.btrim(v_sfg_row.notes), '') <> '' THEN
        v_in_notes := v_sfg_row.notes::jsonb;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_in_notes := '{}'::jsonb;
    END;
    IF pg_catalog.jsonb_typeof(v_in_notes) <> 'object' THEN
      v_in_notes := '{}'::jsonb;
    END IF;
    v_in_hist := CASE WHEN pg_catalog.jsonb_typeof(v_in_notes -> 'consumptionHistory') = 'array' THEN v_in_notes -> 'consumptionHistory' ELSE '[]'::jsonb END;
    v_in_hist := v_in_hist || jsonb_build_array(jsonb_build_object(
      'id', v_run_id,
      'laminationRunId', v_run_id,
      'date', CURRENT_DATE::text,
      'timestamp', pg_catalog.now()::text,
      'targetProcess', v_stage,
      'consumedKg', ROUND(v_in_cons, 2),
      'stageMeters', v_in_meters_run,
      'wasteMeters', v_waste_meters,
      'machineName', v_machine,
      'operatorName', v_operator,
      'shift', v_shift
    ));
    v_in_notes := v_in_notes || jsonb_build_object('consumptionHistory', v_in_hist);

    UPDATE public.sfg_goods
    SET
      consumed_kg = ROUND(COALESCE(consumed_kg, 0) + v_in_cons, 2),
      available_kg = ROUND(GREATEST(0, v_in_avail - v_in_cons), 2),
      status = CASE
        WHEN ROUND(GREATEST(0, v_in_avail - v_in_cons), 2) <= 0.05
        THEN 'Fully Consumed'
        ELSE 'Partially Consumed'
      END,
      notes = v_in_notes::text,
      consumption_history = v_in_hist,
      updated_at = pg_catalog.now()
    WHERE sfg_batch_code = v_in_code;

    SELECT * INTO v_roll_row
    FROM public.inventory_rolls
    WHERE barcode_id = v_in_code
    FOR UPDATE;
    IF FOUND THEN
      IF v_resolved_width IS NULL AND COALESCE(v_roll_row.width_mm, 0) > 0 THEN
        v_resolved_width := v_roll_row.width_mm;
      END IF;
      UPDATE public.inventory_rolls
      SET
        available_weight_kg = ROUND(GREATEST(0, COALESCE(available_weight_kg, net_weight_kg, 0) - v_in_cons), 2),
        status = CASE
          WHEN ROUND(GREATEST(0, COALESCE(available_weight_kg, net_weight_kg, 0) - v_in_cons), 2) <= 0.05
          THEN 'Consumed'
          ELSE status
        END
      WHERE barcode_id = v_in_code;
    END IF;

    v_total_consumed_in := ROUND(v_total_consumed_in + v_in_cons, 3);
  END LOOP;

  IF v_resolved_width IS NULL THEN
    v_resolved_width := COALESCE(
      NULLIF(private.json_finite_number(v_jm_json, 'print_width_mm'), 0),
      NULLIF(private.json_finite_number(v_order.job_details, 'printWidthMm'), 0),
      NULLIF(private.json_finite_number(v_order.job_details, 'print_width_mm'), 0),
      NULLIF(private.json_finite_number(v_order.job_details, 'widthMm'), 0)
    );
  END IF;

  -- 4. Resolve NCO and OH items & deduct idempotently (negative stock allowed)
  v_settings := private.lamination_setting_json();

  -- Resolve NCO item
  IF COALESCE(p_payload ->> 'ncoItemId', v_settings ->> 'ncoItemId', '') <> '' THEN
    SELECT * INTO v_nco_item FROM public.inventory
    WHERE id = COALESCE(NULLIF(p_payload ->> 'ncoItemId', ''), v_settings ->> 'ncoItemId')
    FOR UPDATE;
    v_has_nco := FOUND;
  END IF;
  IF NOT v_has_nco THEN
    SELECT * INTO v_nco_item FROM public.inventory
    WHERE COALESCE(is_active, true) = true
      AND category IN ('Adhesives & Hardener', 'Adhesives', 'Lamination Adhesives')
      AND (item_name ~* '^\[NCO\]' OR item_code ~* '^\[NCO\]')
    ORDER BY id ASC
    LIMIT 1
    FOR UPDATE;
    v_has_nco := FOUND;
  END IF;

  -- Resolve OH item
  IF COALESCE(p_payload ->> 'ohItemId', v_settings ->> 'ohItemId', '') <> '' THEN
    SELECT * INTO v_oh_item FROM public.inventory
    WHERE id = COALESCE(NULLIF(p_payload ->> 'ohItemId', ''), v_settings ->> 'ohItemId')
    FOR UPDATE;
    v_has_oh := FOUND;
  END IF;
  IF NOT v_has_oh THEN
    SELECT * INTO v_oh_item FROM public.inventory
    WHERE COALESCE(is_active, true) = true
      AND category IN ('Adhesives & Hardener', 'Adhesives', 'Lamination Adhesives')
      AND (item_name ~* '^\[OH\]' OR item_code ~* '^\[OH\]')
    ORDER BY id ASC
    LIMIT 1
    FOR UPDATE;
    v_has_oh := FOUND;
  END IF;

  -- Deduct NCO
  IF v_nco_kg > 0 THEN
    v_adh_ledger_id := 'lam-adh:' || v_order_id || ':' || v_run_id || ':NCO';
    SELECT COALESCE(applied_stock_kg, 0) INTO v_applied_before
    FROM public.inventory_ledger_entries
    WHERE id = v_adh_ledger_id;
    v_delta := ROUND(v_nco_kg - COALESCE(v_applied_before, 0), 3);

    IF v_has_nco AND v_delta <> 0 THEN
      v_stock_after := ROUND(COALESCE(v_nco_item.stock_qty_kg, 0) - v_delta, 3);
      UPDATE public.inventory
      SET
        stock_qty_kg = v_stock_after,
        allocated_qty_kg = ROUND(GREATEST(0, COALESCE(allocated_qty_kg, 0) + v_delta), 3),
        last_updated = pg_catalog.now()
      WHERE id = v_nco_item.id;

      IF v_stock_after < 0 OR (COALESCE(v_nco_item.reorder_level_kg, 0) > 0 AND v_stock_after <= v_nco_item.reorder_level_kg) THEN
        v_notif_id := 'lam-adh-stock:' || v_run_id || ':NCO';
        v_notif_type := CASE WHEN v_stock_after < 0 THEN 'lamination_adhesive_negative_stock' ELSE 'lamination_adhesive_below_reorder' END;
        v_notif_payload := jsonb_build_object(
          'type', v_notif_type,
          'component', 'NCO',
          'itemId', v_nco_item.id,
          'itemName', v_nco_item.item_name,
          'orderId', v_order_id,
          'runId', v_run_id,
          'stage', v_stage,
          'qtyPostedKg', v_nco_kg,
          'stockAfterKg', v_stock_after,
          'reorderLevelKg', COALESCE(v_nco_item.reorder_level_kg, 0),
          'negative', (v_stock_after < 0),
          'below_reorder', (COALESCE(v_nco_item.reorder_level_kg, 0) > 0 AND v_stock_after <= v_nco_item.reorder_level_kg),
          'read', false
        );
        INSERT INTO public.erp_notifications (id, payload, created_at, updated_at)
        VALUES (v_notif_id, v_notif_payload, pg_catalog.now(), pg_catalog.now())
        ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = pg_catalog.now();
        v_notifications := v_notifications || jsonb_build_array(v_notif_payload || jsonb_build_object('id', v_notif_id));
      END IF;
    END IF;

    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, stage, barcode, stock_item_id, order_id,
      job_name, job_code, qty_kg, consumed_kg, applied_stock_kg, item_name
    ) VALUES (
      v_adh_ledger_id, 'issue', 'lam-adh:' || v_order_id || ':' || v_run_id, v_stage,
      COALESCE(v_nco_item.item_code, v_nco_item.id, 'NCO'),
      CASE WHEN v_has_nco THEN v_nco_item.id ELSE NULL END,
      v_order_id, v_order.job_name, v_job_code, v_nco_kg, v_nco_kg,
      CASE WHEN v_has_nco THEN v_nco_kg ELSE 0 END,
      COALESCE(v_nco_item.item_name, 'NCO Adhesive')
    )
    ON CONFLICT (id) DO UPDATE SET
      qty_kg = EXCLUDED.qty_kg,
      consumed_kg = EXCLUDED.consumed_kg,
      applied_stock_kg = EXCLUDED.applied_stock_kg,
      updated_at = pg_catalog.now();
  END IF;

  -- Deduct OH
  IF v_oh_kg > 0 THEN
    v_adh_ledger_id := 'lam-adh:' || v_order_id || ':' || v_run_id || ':OH';
    SELECT COALESCE(applied_stock_kg, 0) INTO v_applied_before
    FROM public.inventory_ledger_entries
    WHERE id = v_adh_ledger_id;
    v_delta := ROUND(v_oh_kg - COALESCE(v_applied_before, 0), 3);

    IF v_has_oh AND v_delta <> 0 THEN
      v_stock_after := ROUND(COALESCE(v_oh_item.stock_qty_kg, 0) - v_delta, 3);
      UPDATE public.inventory
      SET
        stock_qty_kg = v_stock_after,
        allocated_qty_kg = ROUND(GREATEST(0, COALESCE(allocated_qty_kg, 0) + v_delta), 3),
        last_updated = pg_catalog.now()
      WHERE id = v_oh_item.id;

      IF v_stock_after < 0 OR (COALESCE(v_oh_item.reorder_level_kg, 0) > 0 AND v_stock_after <= v_oh_item.reorder_level_kg) THEN
        v_notif_id := 'lam-adh-stock:' || v_run_id || ':OH';
        v_notif_type := CASE WHEN v_stock_after < 0 THEN 'lamination_adhesive_negative_stock' ELSE 'lamination_adhesive_below_reorder' END;
        v_notif_payload := jsonb_build_object(
          'type', v_notif_type,
          'component', 'OH',
          'itemId', v_oh_item.id,
          'itemName', v_oh_item.item_name,
          'orderId', v_order_id,
          'runId', v_run_id,
          'stage', v_stage,
          'qtyPostedKg', v_oh_kg,
          'stockAfterKg', v_stock_after,
          'reorderLevelKg', COALESCE(v_oh_item.reorder_level_kg, 0),
          'negative', (v_stock_after < 0),
          'below_reorder', (COALESCE(v_oh_item.reorder_level_kg, 0) > 0 AND v_stock_after <= v_oh_item.reorder_level_kg),
          'read', false
        );
        INSERT INTO public.erp_notifications (id, payload, created_at, updated_at)
        VALUES (v_notif_id, v_notif_payload, pg_catalog.now(), pg_catalog.now())
        ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = pg_catalog.now();
        v_notifications := v_notifications || jsonb_build_array(v_notif_payload || jsonb_build_object('id', v_notif_id));
      END IF;
    END IF;

    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, stage, barcode, stock_item_id, order_id,
      job_name, job_code, qty_kg, consumed_kg, applied_stock_kg, item_name
    ) VALUES (
      v_adh_ledger_id, 'issue', 'lam-adh:' || v_order_id || ':' || v_run_id, v_stage,
      COALESCE(v_oh_item.item_code, v_oh_item.id, 'OH'),
      CASE WHEN v_has_oh THEN v_oh_item.id ELSE NULL END,
      v_order_id, v_order.job_name, v_job_code, v_oh_kg, v_oh_kg,
      CASE WHEN v_has_oh THEN v_oh_kg ELSE 0 END,
      COALESCE(v_oh_item.item_name, 'OH Hardener')
    )
    ON CONFLICT (id) DO UPDATE SET
      qty_kg = EXCLUDED.qty_kg,
      consumed_kg = EXCLUDED.consumed_kg,
      applied_stock_kg = EXCLUDED.applied_stock_kg,
      updated_at = pg_catalog.now();
  END IF;

  -- 5. Substrate film issue + -BAL leftover roll creation
  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_sub_arr)
  LOOP
    v_sub_code := NULLIF(pg_catalog.btrim(COALESCE(v_elem ->> 'barcode', v_elem ->> 'barcodeId', '')), '');
    v_sub_cons := COALESCE(private.json_finite_number(v_elem, 'consumedKg'), 0);
    IF v_sub_code IS NULL OR v_sub_cons <= 0 THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_roll_row FROM public.inventory_rolls WHERE barcode_id = v_sub_code FOR UPDATE;
    IF FOUND THEN
      v_sub_init := COALESCE(v_roll_row.available_weight_kg, v_roll_row.net_weight_kg, v_sub_cons);
      IF v_sub_init + 0.01 < v_sub_cons THEN
        RAISE EXCEPTION 'Substrate roll % has only % kg available (requested % kg).', v_sub_code, ROUND(v_sub_init, 2), ROUND(v_sub_cons, 2)
          USING ERRCODE = '22023';
      END IF;
      v_sub_bal := ROUND(GREATEST(0, v_sub_init - v_sub_cons), 2);

      UPDATE public.inventory_rolls
      SET available_weight_kg = 0, status = 'Consumed'
      WHERE barcode_id = v_sub_code;

      IF v_sub_bal > 0.05 THEN
        v_bal_code := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(v_elem ->> 'balanceBarcode', '')), ''), v_sub_code || '-BAL');
        IF EXISTS (SELECT 1 FROM public.inventory_rolls WHERE barcode_id = v_bal_code) THEN
          v_bal_code := v_sub_code || '-BAL-' || SUBSTRING(REPLACE(gen_random_uuid()::text, '-', ''), 1, 4);
        END IF;
        v_bal_meters := CASE
          WHEN COALESCE(v_roll_row.length_meters, 0) > 0 AND v_sub_init > 0
          THEN ROUND((v_roll_row.length_meters * v_sub_bal) / v_sub_init)
          ELSE NULL
        END;

        INSERT INTO public.inventory_rolls (
          barcode_id, roll_type, item_id, item_name, category, job_name, order_id,
          film_type, micron, width_mm, inward_datetime, production_date,
          vendor_name, invoice_no, batch_no,
          gross_weight_kg, tare_weight_kg, net_weight_kg, available_weight_kg, length_meters,
          qc_status, location_bay, status, job_code, client_name, metadata
        ) VALUES (
          v_bal_code, 'RAW_MATERIAL', v_roll_row.item_id, v_roll_row.item_name, 'Raw Material (RM)',
          v_order.job_name, v_order_id,
          v_roll_row.film_type, v_roll_row.micron, v_roll_row.width_mm,
          pg_catalog.now(), CURRENT_DATE,
          v_roll_row.vendor_name, v_roll_row.invoice_no, v_roll_row.batch_no,
          v_sub_bal, 0, v_sub_bal, v_sub_bal, v_bal_meters,
          'Approved', COALESCE(NULLIF(v_roll_row.location_bay, ''), 'RM Store - Substrate Rolls'), 'In Stock (RM)',
          v_job_code, v_order.client_name,
          jsonb_build_object('balanceRoll', true, 'parentBarcodeId', v_sub_code, 'laminationRunId', v_run_id)
        );
        v_bal_row_obj := jsonb_build_object(
          'barcodeId', v_bal_code,
          'parentBarcodeId', v_sub_code,
          'balanceWeightKg', v_sub_bal,
          'availableWeightKg', v_sub_bal,
          'balanceMeters', v_bal_meters,
          'lengthMeters', v_bal_meters
        );
        v_bal_rows := v_bal_rows || jsonb_build_array(v_bal_row_obj);
      END IF;

      -- Deduct from parent inventory item idempotently
      v_has_sub_inv := false;
      IF COALESCE(v_roll_row.item_id, '') <> '' THEN
        SELECT * INTO v_sub_inv FROM public.inventory
        WHERE id = v_roll_row.item_id OR item_code = v_roll_row.item_id
        LIMIT 1 FOR UPDATE;
        v_has_sub_inv := FOUND;
      END IF;
      v_film_ledger_id := 'lam-film:' || v_order_id || ':' || v_run_id || ':' || v_sub_code;
      SELECT COALESCE(applied_stock_kg, 0) INTO v_applied_before FROM public.inventory_ledger_entries WHERE id = v_film_ledger_id;
      v_delta := ROUND(v_sub_cons - COALESCE(v_applied_before, 0), 3);
      IF v_has_sub_inv AND v_delta <> 0 THEN
        UPDATE public.inventory
        SET
          stock_qty_kg = ROUND(COALESCE(stock_qty_kg, 0) - v_delta, 3),
          allocated_qty_kg = ROUND(GREATEST(0, COALESCE(allocated_qty_kg, 0) + v_delta), 3),
          last_updated = pg_catalog.now()
        WHERE id = v_sub_inv.id;
      END IF;
      INSERT INTO public.inventory_ledger_entries (
        id, entry_kind, scope_key, stage, barcode, stock_item_id, order_id,
        job_name, job_code, qty_kg, consumed_kg, applied_stock_kg,
        film_type, micron, width_mm, item_name
      ) VALUES (
        v_film_ledger_id, 'issue', 'lam-film:' || v_order_id || ':' || v_run_id, v_stage,
        v_sub_code, CASE WHEN v_has_sub_inv THEN v_sub_inv.id ELSE NULL END, v_order_id,
        v_order.job_name, v_job_code, v_sub_cons, v_sub_cons,
        CASE WHEN v_has_sub_inv THEN v_sub_cons ELSE 0 END,
        v_roll_row.film_type, v_roll_row.micron, v_roll_row.width_mm,
        COALESCE(v_roll_row.item_name, v_roll_row.film_type, 'Substrate Film')
      )
      ON CONFLICT (id) DO UPDATE SET
        qty_kg = EXCLUDED.qty_kg,
        consumed_kg = EXCLUDED.consumed_kg,
        applied_stock_kg = EXCLUDED.applied_stock_kg,
        updated_at = pg_catalog.now();
    END IF;
  END LOOP;

  -- 6. Build output child payloads & call save_consume_child_rolls
  v_sfg_type := CASE WHEN v_pass = 2 THEN 'Laminated (Pass 2)' ELSE 'Laminated (Pass 1)' END;
  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_out_arr)
  LOOP
    v_out_idx := v_out_idx + 1;
    v_out_code := COALESCE(
      NULLIF(pg_catalog.btrim(COALESCE(v_elem ->> 'barcode', v_elem ->> 'barcodeId', v_elem ->> 'sfgBatchCode', '')), ''),
      'SFG-BC-' || REPLACE(v_order_id, '-', '') || '-' || SUBSTRING(REPLACE(v_run_id, '-', ''), 1, 6) || CASE WHEN v_out_idx > 1 THEN '-R' || LPAD(v_out_idx::text, 2, '0') ELSE '' END
    );
    v_out_gross := COALESCE(private.json_finite_number(v_elem, 'grossWeightKg'), private.json_finite_number(v_elem, 'grossKg'), private.json_finite_number(v_elem, 'netWeightKg'), private.json_finite_number(v_elem, 'netKg'));
    v_out_tare := COALESCE(private.json_finite_number(v_elem, 'tareWeightKg'), private.json_finite_number(v_elem, 'tareKg'), 0);
    v_out_net := COALESCE(private.json_finite_number(v_elem, 'netWeightKg'), private.json_finite_number(v_elem, 'netKg'), GREATEST(0, v_out_gross - v_out_tare));
    v_out_m := COALESCE(private.json_finite_number(v_elem, 'lengthMeters'), private.json_finite_number(v_elem, 'length_meters'));
    v_out_bay := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(v_elem ->> 'storageBay', '')), ''), 'SFG Store (Bay C - Pre-Slitting)');

    v_children := v_children || jsonb_build_array(jsonb_build_object(
      'parent_batch', v_primary_parent_batch,
      'target_process', v_stage,
      'stage_meters', v_stage_meters,
      'waste_meters', v_waste_meters,
      'sfg', jsonb_build_object(
        'sfg_batch_code', v_out_code,
        'sfg_type', v_sfg_type,
        'order_id', v_order_id,
        'job_name', v_order.job_name,
        'job_code', v_job_code,
        'client_name', COALESCE(v_order.client_name, ''),
        'structure', COALESCE(v_order.job_details ->> 'structure', v_jm_json ->> 'structure', v_jm_json ->> 'film_structure', ''),
        'film_type', COALESCE(v_sfg_row.film_type, ''),
        'micron', COALESCE(v_sfg_row.micron, 0),
        'width_mm', COALESCE(v_resolved_width, v_sfg_row.width_mm, 0),
        'total_gross_kg', v_out_gross,
        'gross_weight_kg', v_out_gross,
        'tare_weight_kg', v_out_tare,
        'total_net_kg', v_out_net,
        'consumed_kg', 0,
        'available_kg', v_out_net,
        'total_meters', v_out_m,
        'rolls_count', 1,
        'machine_name', v_machine,
        'operator_name', v_operator,
        'shift', v_shift,
        'storage_bay', v_out_bay,
        'status', 'In Stock (SFG)',
        'notes', jsonb_build_object(
          'parentSfgBatchCode', v_primary_parent_batch,
          'laminationRunId', v_run_id,
          'stage', v_stage
        )::text
      ),
      'roll', jsonb_build_object(
        'barcode_id', v_out_code,
        'roll_type', 'SEMI_FINISHED_GOODS',
        'item_name', COALESCE(v_order.job_name, 'Laminated Roll'),
        'category', 'Semi-Finished Goods (SFG)',
        'sfg_type', v_sfg_type,
        'job_name', COALESCE(v_order.job_name, ''),
        'job_code', v_job_code,
        'order_id', v_order_id,
        'client_name', COALESCE(v_order.client_name, ''),
        'micron', COALESCE(v_sfg_row.micron, 0),
        'width_mm', COALESCE(v_resolved_width, v_sfg_row.width_mm, 0),
        'gross_weight_kg', v_out_gross,
        'tare_weight_kg', v_out_tare,
        'net_weight_kg', v_out_net,
        'available_weight_kg', v_out_net,
        'length_meters', v_out_m,
        'machine_name', v_machine,
        'operator_name', v_operator,
        'shift', v_shift,
        'location_bay', v_out_bay,
        'stage', v_stage,
        'remarks', 'Produced from ' || v_stage,
        'input_barcode_ids', jsonb_build_array(v_primary_parent_batch),
        'status', 'In Stock (SFG)',
        'qc_status', 'Approved',
        'metadata', jsonb_build_object(
          'parentSfgBatchCode', v_primary_parent_batch,
          'laminationRunId', v_run_id,
          'stage', v_stage
        )
      )
    ));
  END LOOP;

  PERFORM public.save_consume_child_rolls(v_children);

  -- 7. Ensure / lock production_records row for this order
  SELECT * INTO v_rec
  FROM public.production_records
  WHERE order_id = v_order_id
  ORDER BY recorded_at DESC NULLS LAST, id ASC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    v_rec_id := 'PR-' || v_order_id;
    INSERT INTO public.production_records (
      id, order_id, job_name, job_code, job_master_id, client_name,
      operator_name, shift, date_filled, machine_name,
      qty_lamination_l1, qty_second_pass_l2,
      lamination_meters_l1, lamination_meters_l2,
      lamination_waste_meters_l1, lamination_waste_meters_l2,
      lamination_plain_substrate_wastage_kg, lamination_plain_substrate_wastage_l2_kg,
      laminate_wastage_kg,
      target_adhesive_gsm, status, recorded_at, process_logs
    ) VALUES (
      v_rec_id, v_order_id, COALESCE(v_order.job_name, 'Production Record'), v_job_code, v_job_master_id,
      COALESCE(v_order.client_name, ''), v_operator, v_shift, CURRENT_DATE, v_machine,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      COALESCE(v_order.adhesive_gsm, 1.5), 'Lamination In Progress', pg_catalog.now(), '{}'::jsonb
    )
    RETURNING * INTO v_rec;
  END IF;

  -- 8. Persist lamination_runs row
  INSERT INTO public.lamination_runs (
    id, client_request_id, order_id, production_record_id, job_master_id,
    pass, stage, machine_name, operator_name, shift, status,
    input_rolls, substrate_rolls, output_rolls,
    consumed_input_kg, output_net_kg, output_meters, width_mm,
    adhesive_gsm_entered, nco_kg, oh_kg, nco_item_id, oh_item_id,
    waste_plain_substrate_kg, waste_laminate_kg, waste_meters,
    notes, posted_by, posted_at, locked_at
  ) VALUES (
    v_run_id, v_client_req_id, v_order_id, v_rec.id, v_job_master_id,
    v_pass, v_stage, v_machine, v_operator, v_shift, 'posted',
    v_input_arr, v_sub_arr, v_out_arr,
    v_total_consumed_in, v_out_total_net, v_stage_meters, v_resolved_width,
    v_gsm_entered, v_nco_kg, v_oh_kg,
    CASE WHEN v_has_nco THEN v_nco_item.id ELSE NULL END,
    CASE WHEN v_has_oh THEN v_oh_item.id ELSE NULL END,
    v_waste_plain, v_waste_lam, v_waste_meters,
    v_notes, v_uid, pg_catalog.now(), pg_catalog.now()
  )
  RETURNING * INTO v_inserted_run;

  -- 9. Update production_records stage totals, logs, and recompute GSM + flags
  v_extra := CASE WHEN v_rec.process_logs IS NOT NULL AND pg_catalog.jsonb_typeof(v_rec.process_logs) = 'object' THEN v_rec.process_logs ELSE '{}'::jsonb END;
  v_logs_arr := CASE WHEN pg_catalog.jsonb_typeof(v_rec.sfg_consumptions) = 'array' THEN v_rec.sfg_consumptions ELSE COALESCE(v_extra -> 'sfgConsumptions', '[]'::jsonb) END;
  v_mats_arr := CASE WHEN pg_catalog.jsonb_typeof(v_rec.materials_list) = 'array' THEN v_rec.materials_list ELSE '[]'::jsonb END;
  v_out_rolls_arr := CASE WHEN pg_catalog.jsonb_typeof(v_rec.output_rolls) = 'array' THEN v_rec.output_rolls ELSE COALESCE(v_extra -> 'outputRolls', '[]'::jsonb) END;

  v_log_entry := jsonb_build_object(
    'id', v_run_id,
    'laminationRunId', v_run_id,
    'clientRequestId', v_client_req_id,
    'timestamp', pg_catalog.now()::text,
    'date', CURRENT_DATE::text,
    'sfgBatchCode', v_primary_parent_batch,
    'orderId', v_order_id,
    'targetProcess', v_stage,
    'machineName', v_machine,
    'operatorName', v_operator,
    'shift', v_shift,
    'consumedKg', v_total_consumed_in,
    'outputNetKg', v_out_total_net,
    'stageMeters', v_stage_meters,
    'wasteMeters', v_waste_meters,
    'adhesiveGsmEntered', v_gsm_entered,
    'ncoKg', v_nco_kg,
    'ohKg', v_oh_kg
  );
  v_logs_arr := v_logs_arr || jsonb_build_array(v_log_entry);

  IF v_nco_kg > 0 THEN
    v_mats_arr := v_mats_arr || jsonb_build_array(jsonb_build_object(
      'id', 'lam-adh:' || v_order_id || ':' || v_run_id || ':NCO',
      'ledgerSource', 'lamination-adhesive',
      'stage', v_stage,
      'itemName', COALESCE(v_nco_item.item_name, 'NCO Adhesive'),
      'stockItemId', CASE WHEN v_has_nco THEN v_nco_item.id ELSE '' END,
      'netConsumedQtyKg', v_nco_kg,
      'appliedStockQtyKg', CASE WHEN v_has_nco THEN v_nco_kg ELSE 0 END,
      'unit', 'Kg'
    ));
  END IF;
  IF v_oh_kg > 0 THEN
    v_mats_arr := v_mats_arr || jsonb_build_array(jsonb_build_object(
      'id', 'lam-adh:' || v_order_id || ':' || v_run_id || ':OH',
      'ledgerSource', 'lamination-adhesive',
      'stage', v_stage,
      'itemName', COALESCE(v_oh_item.item_name, 'OH Hardener'),
      'stockItemId', CASE WHEN v_has_oh THEN v_oh_item.id ELSE '' END,
      'netConsumedQtyKg', v_oh_kg,
      'appliedStockQtyKg', CASE WHEN v_has_oh THEN v_oh_kg ELSE 0 END,
      'unit', 'Kg'
    ));
  END IF;

  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_children)
  LOOP
    v_out_rolls_arr := v_out_rolls_arr || jsonb_build_array(jsonb_build_object(
      'rollId', v_elem -> 'roll' ->> 'barcode_id',
      'barcodeId', v_elem -> 'roll' ->> 'barcode_id',
      'grossWeightKg', (v_elem -> 'roll' ->> 'gross_weight_kg')::numeric,
      'tareWeightKg', (v_elem -> 'roll' ->> 'tare_weight_kg')::numeric,
      'netWeightKg', (v_elem -> 'roll' ->> 'net_weight_kg')::numeric,
      'availableKg', (v_elem -> 'roll' ->> 'available_weight_kg')::numeric,
      'lengthMeters', (v_elem -> 'roll' ->> 'length_meters')::numeric,
      'rollType', 'SFG',
      'status', 'In Stock (SFG)',
      'stage', v_stage,
      'operator', v_operator,
      'createdAt', pg_catalog.now()::text
    ));
  END LOOP;

  v_extra := v_extra || jsonb_build_object(
    'sfgConsumptions', v_logs_arr,
    'outputRolls', v_out_rolls_arr,
    'createdBalanceRolls', COALESCE(v_extra -> 'createdBalanceRolls', '[]'::jsonb) || v_bal_rows
  );

  UPDATE public.production_records
  SET
    qty_lamination_l1 = CASE WHEN v_pass = 1 THEN ROUND(COALESCE(qty_lamination_l1, 0) + v_out_total_net, 2) ELSE COALESCE(qty_lamination_l1, 0) END,
    qty_second_pass_l2 = CASE WHEN v_pass = 2 THEN ROUND(COALESCE(qty_second_pass_l2, 0) + v_out_total_net, 2) ELSE COALESCE(qty_second_pass_l2, 0) END,
    lamination_meters_l1 = CASE WHEN v_pass = 1 THEN ROUND(COALESCE(lamination_meters_l1, 0) + v_stage_meters, 2) ELSE COALESCE(lamination_meters_l1, 0) END,
    lamination_meters_l2 = CASE WHEN v_pass = 2 THEN ROUND(COALESCE(lamination_meters_l2, 0) + v_stage_meters, 2) ELSE COALESCE(lamination_meters_l2, 0) END,
    lamination_waste_meters_l1 = CASE WHEN v_pass = 1 THEN ROUND(COALESCE(lamination_waste_meters_l1, 0) + v_waste_meters, 2) ELSE COALESCE(lamination_waste_meters_l1, 0) END,
    lamination_waste_meters_l2 = CASE WHEN v_pass = 2 THEN ROUND(COALESCE(lamination_waste_meters_l2, 0) + v_waste_meters, 2) ELSE COALESCE(lamination_waste_meters_l2, 0) END,
    lamination_plain_substrate_wastage_kg = CASE WHEN v_pass = 1 THEN ROUND(COALESCE(lamination_plain_substrate_wastage_kg, 0) + v_waste_plain, 2) ELSE COALESCE(lamination_plain_substrate_wastage_kg, 0) END,
    lamination_plain_substrate_wastage_l2_kg = CASE WHEN v_pass = 2 THEN ROUND(COALESCE(lamination_plain_substrate_wastage_l2_kg, 0) + v_waste_plain, 2) ELSE COALESCE(lamination_plain_substrate_wastage_l2_kg, 0) END,
    laminate_wastage_kg = ROUND(COALESCE(laminate_wastage_kg, 0) + v_waste_lam, 2),
    sfg_consumptions = v_logs_arr,
    materials_list = v_mats_arr,
    output_rolls = v_out_rolls_arr,
    process_logs = v_extra
  WHERE id = v_rec.id;

  v_rec := private.recompute_production_record_lamination_totals(v_rec.id);
  PERFORM private.evaluate_lamination_flags_for_record(v_rec.id);

  RETURN jsonb_build_object(
    'idempotent', false,
    'run', to_jsonb(v_inserted_run),
    'productionRecord', to_jsonb(v_rec),
    'notifications', v_notifications,
    'createdBalanceRolls', v_bal_rows
  );
END;
$$;

REVOKE ALL ON FUNCTION public.post_lamination_run(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_lamination_run(jsonb) TO authenticated;

-- =========================================================================
-- 4. Update public.lamination_order_progress view (layer_cnt = 1 exclusion
--    only; keep default SECURITY DEFINER, 8 columns, COMMENT, and SELECT-only
--    grant to authenticated).
-- =========================================================================

DROP VIEW IF EXISTS public.lamination_order_progress;

CREATE VIEW public.lamination_order_progress AS
SELECT
  o.id AS order_id,
  spec.resolved_passes AS lamination_passes,
  ROUND(GREATEST(COALESCE(runs_agg.l1_kg, 0), COALESCE(rec_agg.l1_kg, 0), COALESCE(sfg_agg.l1_kg, 0)), 2) AS l1_output_kg,
  ROUND(GREATEST(COALESCE(runs_agg.l2_kg, 0), COALESCE(rec_agg.l2_kg, 0), COALESCE(sfg_agg.l2_kg, 0)), 2) AS l2_output_kg,
  CASE
    WHEN spec.resolved_passes >= 2
      THEN ROUND(GREATEST(COALESCE(runs_agg.l2_kg, 0), COALESCE(rec_agg.l2_kg, 0), COALESCE(sfg_agg.l2_kg, 0)), 2)
    WHEN spec.resolved_passes = 1
      THEN ROUND(GREATEST(COALESCE(runs_agg.l1_kg, 0), COALESCE(rec_agg.l1_kg, 0), COALESCE(sfg_agg.l1_kg, 0)), 2)
    ELSE 0::numeric
  END AS last_pass_output_kg,
  ROUND(COALESCE(o.order_qty_kg, 0), 2) AS target_kg,
  CASE
    WHEN COALESCE(o.order_qty_kg, 0) > 0 THEN ROUND(
      ((CASE
        WHEN spec.resolved_passes >= 2
          THEN GREATEST(COALESCE(runs_agg.l2_kg, 0), COALESCE(rec_agg.l2_kg, 0), COALESCE(sfg_agg.l2_kg, 0))
        WHEN spec.resolved_passes = 1
          THEN GREATEST(COALESCE(runs_agg.l1_kg, 0), COALESCE(rec_agg.l1_kg, 0), COALESCE(sfg_agg.l1_kg, 0))
        ELSE 0::numeric
      END) / o.order_qty_kg) * 100.0,
      2
    )
    WHEN (CASE
      WHEN spec.resolved_passes >= 2
        THEN GREATEST(COALESCE(runs_agg.l2_kg, 0), COALESCE(rec_agg.l2_kg, 0), COALESCE(sfg_agg.l2_kg, 0))
      WHEN spec.resolved_passes = 1
        THEN GREATEST(COALESCE(runs_agg.l1_kg, 0), COALESCE(rec_agg.l1_kg, 0), COALESCE(sfg_agg.l1_kg, 0))
      ELSE 0::numeric
    END) > 0 THEN 100::numeric
    ELSE 0::numeric
  END AS progress_pct,
  COALESCE(runs_agg.posted_runs, '[]'::jsonb) AS posted_runs
FROM public.orders o
LEFT JOIN LATERAL (
  SELECT to_jsonb(jm) AS jm_json
  FROM public.job_masters jm
  WHERE jm.id = NULLIF(pg_catalog.btrim(COALESCE(o.job_details ->> 'jobMasterId', '')), '')
     OR (
       NULLIF(pg_catalog.btrim(COALESCE(o.job_details ->> 'jobCode', o.job_details ->> 'skuCode', '')), '') IS NOT NULL
       AND (
         pg_catalog.upper(pg_catalog.btrim(COALESCE(jm.sku_code, ''))) = pg_catalog.upper(pg_catalog.btrim(COALESCE(o.job_details ->> 'jobCode', o.job_details ->> 'skuCode', '')))
         OR jm.id = pg_catalog.btrim(COALESCE(o.job_details ->> 'jobCode', o.job_details ->> 'skuCode', ''))
       )
     )
     OR (
       COALESCE(pg_catalog.btrim(o.job_name), '') <> ''
       AND pg_catalog.lower(pg_catalog.btrim(COALESCE(jm.job_name, ''))) = pg_catalog.lower(pg_catalog.btrim(o.job_name))
     )
  ORDER BY
    CASE
      WHEN jm.id = NULLIF(pg_catalog.btrim(COALESCE(o.job_details ->> 'jobMasterId', '')), '') THEN 1
      WHEN NULLIF(pg_catalog.btrim(COALESCE(o.job_details ->> 'jobCode', o.job_details ->> 'skuCode', '')), '') IS NOT NULL
       AND (
         pg_catalog.upper(pg_catalog.btrim(COALESCE(jm.sku_code, ''))) = pg_catalog.upper(pg_catalog.btrim(COALESCE(o.job_details ->> 'jobCode', o.job_details ->> 'skuCode', '')))
         OR jm.id = pg_catalog.btrim(COALESCE(o.job_details ->> 'jobCode', o.job_details ->> 'skuCode', ''))
       ) THEN 2
      ELSE 3
    END
  LIMIT 1
) jm_match ON true
LEFT JOIN (
  SELECT
    lr.order_id,
    SUM(CASE WHEN lr.pass = 2 THEN COALESCE(lr.output_net_kg, 0) ELSE 0 END) AS l2_kg,
    SUM(CASE WHEN lr.pass IS DISTINCT FROM 2 THEN COALESCE(lr.output_net_kg, 0) ELSE 0 END) AS l1_kg,
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', lr.id,
          'pass', lr.pass,
          'outputKg', ROUND(COALESCE(lr.output_net_kg, 0), 2),
          'postedAt', lr.posted_at
        )
        ORDER BY lr.posted_at DESC, lr.id ASC
      ),
      '[]'::jsonb
    ) AS posted_runs
  FROM public.lamination_runs lr
  WHERE COALESCE(lr.status, 'posted') <> 'voided'
    AND lr.order_id IS NOT NULL
  GROUP BY lr.order_id
) runs_agg ON runs_agg.order_id = o.id
LEFT JOIN (
  SELECT
    pr.order_id,
    SUM(COALESCE(pr.qty_lamination_l1, 0)) AS l1_kg,
    SUM(COALESCE(pr.qty_second_pass_l2, 0)) AS l2_kg
  FROM public.production_records pr
  WHERE pr.order_id IS NOT NULL
  GROUP BY pr.order_id
) rec_agg ON rec_agg.order_id = o.id
LEFT JOIN (
  SELECT
    s.order_id,
    SUM(
      CASE
        WHEN COALESCE(s.sfg_type, '') ~* 'laminat'
         AND COALESCE(s.sfg_type, '') !~* '(slit|pouch|bag|sachet|hold|quarantine)'
         AND COALESCE(s.status, '') !~* '(hold|quarantine|scrap)'
         AND COALESCE(s.sfg_type, '') !~* '(pass\s*2|\ml2\M|triplex)'
        THEN COALESCE(s.total_net_kg, 0)
        ELSE 0
      END
    ) AS l1_kg,
    SUM(
      CASE
        WHEN COALESCE(s.sfg_type, '') ~* 'laminat'
         AND COALESCE(s.sfg_type, '') !~* '(slit|pouch|bag|sachet|hold|quarantine)'
         AND COALESCE(s.status, '') !~* '(hold|quarantine|scrap)'
         AND COALESCE(s.sfg_type, '') ~* '(pass\s*2|\ml2\M|triplex)'
        THEN COALESCE(s.total_net_kg, 0)
        ELSE 0
      END
    ) AS l2_kg
  FROM public.sfg_goods s
  WHERE s.order_id IS NOT NULL
  GROUP BY s.order_id
) sfg_agg ON sfg_agg.order_id = o.id
CROSS JOIN LATERAL (
  SELECT
    CASE
      WHEN layer_info.layer_cnt = 1 THEN 0
      WHEN layer_info.routing_json IS NOT NULL THEN LEAST(2, (
        SELECT COUNT(*)::integer
        FROM jsonb_array_elements(layer_info.routing_json) AS rs(val)
        WHERE (COALESCE(rs.val ->> 'operation', '') || ' ' || COALESCE(rs.val ->> 'machineType', '') || ' ' || COALESCE(rs.val ->> 'stageDescription', '')) ~* 'laminat'
          AND COALESCE(rs.val ->> 'operation', '') !~* 'pre-?laminat'
      ))
      WHEN layer_info.layer_cnt >= 3 THEN 2
      WHEN layer_info.layer_cnt = 2 THEN 1
      WHEN GREATEST(COALESCE(runs_agg.l2_kg, 0), COALESCE(rec_agg.l2_kg, 0), COALESCE(sfg_agg.l2_kg, 0)) > 0 THEN 2
      WHEN GREATEST(COALESCE(runs_agg.l1_kg, 0), COALESCE(rec_agg.l1_kg, 0), COALESCE(sfg_agg.l1_kg, 0)) > 0 THEN 1
      ELSE 0
    END AS resolved_passes
  FROM (
    SELECT
      pg_catalog.lower(COALESCE(
        NULLIF(pg_catalog.btrim(jm_match.jm_json ->> 'printing'), ''),
        NULLIF(pg_catalog.btrim(jm_match.jm_json ->> 'printing_process'), ''),
        NULLIF(pg_catalog.btrim(o.job_details ->> 'printing'), ''),
        ''
      )) AS printing_mode,
      COALESCE(
        CASE WHEN pg_catalog.jsonb_typeof(o.job_details -> 'processRouting') = 'array' AND pg_catalog.jsonb_array_length(o.job_details -> 'processRouting') > 0 THEN o.job_details -> 'processRouting' ELSE NULL END,
        CASE WHEN pg_catalog.jsonb_typeof(jm_match.jm_json -> 'process_routing') = 'array' AND pg_catalog.jsonb_array_length(jm_match.jm_json -> 'process_routing') > 0 THEN jm_match.jm_json -> 'process_routing' ELSE NULL END
      ) AS routing_json,
      CASE
        WHEN pg_catalog.jsonb_typeof(o.job_details -> 'layers') = 'array' AND pg_catalog.jsonb_array_length(o.job_details -> 'layers') > 0
          THEN pg_catalog.jsonb_array_length(o.job_details -> 'layers')
        WHEN pg_catalog.jsonb_typeof(jm_match.jm_json -> 'layers') = 'array' AND pg_catalog.jsonb_array_length(jm_match.jm_json -> 'layers') > 0
          THEN pg_catalog.jsonb_array_length(jm_match.jm_json -> 'layers')
        ELSE 0
      END AS layer_cnt
  ) layer_info
) spec
WHERE private.can_read_lamination()
  AND spec.resolved_passes > 0;

COMMENT ON VIEW public.lamination_order_progress IS
  'Default SECURITY DEFINER view (do NOT set security_invoker=true; operators read this without direct SELECT on production_records). Column list is deliberately limited to the 8 operator-safe columns: order_id, lamination_passes, l1_output_kg, l2_output_kg, last_pass_output_kg, target_kg, progress_pct, posted_runs.';

REVOKE ALL ON public.lamination_order_progress FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.lamination_order_progress TO authenticated;
