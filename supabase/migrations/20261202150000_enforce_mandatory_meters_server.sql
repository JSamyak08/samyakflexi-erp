-- PR-2 follow-up: enforce mandatory stage meters and waste meters on the server.
-- 1. complete_print_run / record_print_run('end') reject missing or non-positive
--    actualMetersPrinted, and missing or negative printingWasteMeters (0 allowed).
-- 2. hold_print_run stays without printingWasteMeters (Hold UI has no waste field).
-- 3. save_consume_child_rolls, public.sfg_goods, and public.production_records reject
--    consume saves (Lamination Pass 1/2, Printing Pass 2, Slitting & Rewinding,
--    Pouching / Bag Making) unless stage meters > 0 and waste meters >= 0.
--    Opening-balance entries stay exempt.
-- 4. save_consume_child_rolls stops coercing missing length_meters/total_meters to 0.
-- 5. Non-negative CHECK constraints (NOT VALID) guard *_waste_meters & stage meter columns.
-- Pure schema/function/trigger migration: no one-off production data mutations.

CREATE SCHEMA IF NOT EXISTS private;

-- Finite numeric extractor that rejects blanks, booleans, objects, NaN, and Infinity.
CREATE OR REPLACE FUNCTION private.json_finite_number(p_obj jsonb, p_key text)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  val_type text;
  raw text;
BEGIN
  IF p_obj IS NULL OR jsonb_typeof(p_obj) IS DISTINCT FROM 'object' OR NOT (p_obj ? p_key) THEN
    RETURN NULL;
  END IF;
  val_type := jsonb_typeof(p_obj -> p_key);
  IF val_type = 'number' THEN
    RETURN (p_obj ->> p_key)::numeric;
  ELSIF val_type = 'string' THEN
    raw := btrim(p_obj ->> p_key);
    IF raw = '' OR lower(raw) IN ('nan', 'infinity', '+infinity', '-infinity') THEN
      RETURN NULL;
    END IF;
    RETURN raw::numeric;
  END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.json_bool(p_obj jsonb, p_key text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_obj IS NULL OR jsonb_typeof(p_obj) IS DISTINCT FROM 'object' THEN false
    ELSE lower(btrim(coalesce(p_obj ->> p_key, ''))) IN ('true', 't', '1', 'yes')
  END;
$$;

CREATE OR REPLACE FUNCTION private.is_consume_meter_stage(p_stage text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT btrim(coalesce(p_stage, '')) IN (
    'Lamination (Pass 1)',
    'Lamination (Pass 2)',
    'Printing (Pass 2)',
    'Slitting & Rewinding',
    'Pouching / Bag Making'
  );
$$;

CREATE OR REPLACE FUNCTION private.assert_consume_log_meters(p_log jsonb)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  stage text;
  stage_m numeric;
  waste_m numeric;
BEGIN
  IF p_log IS NULL OR jsonb_typeof(p_log) IS DISTINCT FROM 'object' THEN
    RETURN;
  END IF;
  IF private.json_bool(p_log, 'isOpeningBalance') OR private.json_bool(p_log, 'opening') THEN
    RETURN;
  END IF;

  stage := btrim(coalesce(p_log ->> 'targetProcess', ''));
  IF NOT private.is_consume_meter_stage(stage) THEN
    RETURN;
  END IF;

  stage_m := COALESCE(
    private.json_finite_number(p_log, 'stageMeters'),
    private.json_finite_number(p_log, 'stage_meters')
  );
  IF stage_m IS NULL THEN
    RAISE EXCEPTION '% meters run is required.', stage
      USING ERRCODE = '22023';
  END IF;
  IF stage_m <= 0 THEN
    RAISE EXCEPTION '% meters run must be greater than 0.', stage
      USING ERRCODE = '22023';
  END IF;

  waste_m := COALESCE(
    private.json_finite_number(p_log, 'wasteMeters'),
    private.json_finite_number(p_log, 'waste_meters')
  );
  IF waste_m IS NULL THEN
    RAISE EXCEPTION '% waste meters is required (enter 0 if none).', stage
      USING ERRCODE = '22023';
  END IF;
  IF waste_m < 0 THEN
    RAISE EXCEPTION '% waste meters must be 0 or greater.', stage
      USING ERRCODE = '22023';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION private.json_finite_number(jsonb, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.json_bool(jsonb, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.is_consume_meter_stage(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.assert_consume_log_meters(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.json_finite_number(jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION private.json_bool(jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_consume_meter_stage(text) TO authenticated;
GRANT EXECUTE ON FUNCTION private.assert_consume_log_meters(jsonb) TO authenticated;

-- ---------------------------------------------------------------------------
-- 1. End Job server enforcement: record_print_run('end') & complete_print_run
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_print_run(
  p_order_id text,
  p_action text,
  p_patch jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  row public.orders;
  details jsonb;
  envelope jsonb;
  name_base text;
  raw_env text;
  delim_at integer;
  manual boolean;
  next_status text;
  next_printing_status text;
  start_time timestamptz;
  end_time timestamptz;
  duration_minutes numeric;
  meters numeric;
  waste_meters numeric;
  output_kg numeric;
  next_ink_gsm numeric;
  close_key text;
  printing_done boolean;
  close_keys text[] := ARRAY[
    'closeMode', 'closedBy', 'closedAt', 'closeReason',
    'overDispatchWarning', 'reopenedBy', 'reopenedAt', 'reopenReason'
  ];
  balance_rolls jsonb := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to record a print run'
      USING ERRCODE = '42501';
  END IF;

  IF p_action NOT IN ('start', 'end', 'progress') THEN
    RAISE EXCEPTION 'Unknown print run action'
      USING ERRCODE = '22023';
  END IF;

  p_patch := COALESCE(p_patch, '{}'::jsonb);

  IF p_action = 'end' THEN
    meters := private.json_finite_number(p_patch, 'actualMetersPrinted');
    IF meters IS NULL OR meters <= 0 THEN
      RAISE EXCEPTION 'Please enter a valid number for ''Actual Meters Printed''.'
        USING ERRCODE = '22023';
    END IF;
    waste_meters := private.json_finite_number(p_patch, 'printingWasteMeters');
    IF waste_meters IS NULL OR waste_meters < 0 THEN
      RAISE EXCEPTION 'Please enter Printing Waste Meters (m) (enter 0 if none).'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  SELECT * INTO row FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found', p_order_id
      USING ERRCODE = 'P0002';
  END IF;

  IF p_action = 'start' AND lower(btrim(COALESCE(row.printing_status, ''))) = 'hold on printing' THEN
    RAISE EXCEPTION 'Restart a held print job with restart_held_print_run'
      USING ERRCODE = '22023';
  END IF;

  IF p_action = 'progress' AND (
    lower(btrim(COALESCE(row.printing_status, ''))) = 'completed'
    OR lower(btrim(COALESCE(row.job_details->>'isPrintingCompleted', ''))) IN ('true', 't')
    OR row.printing_end_time IS NOT NULL
    OR lower(btrim(COALESCE(row.printing_status, ''))) = 'hold on printing'
  ) THEN
    RETURN jsonb_build_object(
      'id', row.id,
      'status', row.status,
      'closeMode', row.close_mode,
      'printingStatus', row.printing_status,
      'printingStartTime', row.printing_start_time,
      'printingEndTime', row.printing_end_time,
      'isPrintingCompleted', (
        lower(btrim(COALESCE(row.printing_status, ''))) = 'completed'
        OR lower(btrim(COALESCE(row.job_details->>'isPrintingCompleted', ''))) IN ('true', 't')
      ) AND lower(btrim(COALESCE(row.printing_status, ''))) IS DISTINCT FROM 'hold on printing',
      'machineId', row.machine_id,
      'actualMetersPrinted', row.actual_meters_printed,
      'printedOutputKg', row.printed_output_kg,
      'inkGsmInSpeed', row.ink_gsm_in_speed,
      'printingNotes', row.printing_notes,
      'nextProcess', row.job_details->>'nextProcess',
      'inputRollsList', COALESCE(row.job_details->'inputRollsList', '[]'::jsonb),
      'printHoldHistory', COALESCE(row.job_details->'printHoldHistory', '[]'::jsonb),
      'holdReason', COALESCE(row.job_details->>'holdReason', ''),
      'balanceRolls', '[]'::jsonb
    );
  END IF;

  manual := public.order_is_manually_closed(row.close_mode, row.job_details);
  details := COALESCE(row.job_details, '{}'::jsonb);

  IF p_action = 'start' THEN
    next_printing_status := 'In Production';
    BEGIN
      start_time := COALESCE(NULLIF(p_patch->>'printingStartTime', '')::timestamptz, now());
    EXCEPTION WHEN others THEN
      start_time := COALESCE(row.printing_start_time, now());
    END;
    end_time := NULL;
    duration_minutes := NULL;
  ELSIF p_action = 'end' THEN
    next_printing_status := 'Completed';
    start_time := row.printing_start_time;
    BEGIN
      IF NULLIF(p_patch->>'printingStartTime', '') IS NOT NULL THEN
        start_time := NULLIF(p_patch->>'printingStartTime', '')::timestamptz;
      END IF;
    EXCEPTION WHEN others THEN
      start_time := row.printing_start_time;
    END;
    BEGIN
      end_time := COALESCE(NULLIF(p_patch->>'printingEndTime', '')::timestamptz, now());
    EXCEPTION WHEN others THEN
      end_time := now();
    END;
    BEGIN
      duration_minutes := NULLIF(p_patch->>'printingDurationMinutes', '')::numeric;
    EXCEPTION WHEN others THEN
      duration_minutes := row.printing_duration_minutes;
    END;
  ELSE
    next_printing_status := COALESCE(NULLIF(details->>'printingStatus', ''), row.printing_status, 'In Production');
    start_time := row.printing_start_time;
    end_time := row.printing_end_time;
    duration_minutes := row.printing_duration_minutes;
  END IF;

  IF p_action <> 'end' THEN
    BEGIN
      meters := CASE
        WHEN p_patch ? 'actualMetersPrinted' THEN private.json_finite_number(p_patch, 'actualMetersPrinted')
        ELSE row.actual_meters_printed
      END;
    EXCEPTION WHEN others THEN
      meters := row.actual_meters_printed;
    END;
  END IF;
  BEGIN
    output_kg := CASE
      WHEN p_patch ? 'printedOutputKg' THEN NULLIF(p_patch->>'printedOutputKg', '')::numeric
      ELSE row.printed_output_kg
    END;
  EXCEPTION WHEN others THEN
    output_kg := row.printed_output_kg;
  END;
  BEGIN
    next_ink_gsm := CASE
      WHEN p_patch ? 'inkGsmInSpeed' THEN NULLIF(p_patch->>'inkGsmInSpeed', '')::numeric
      ELSE row.ink_gsm_in_speed
    END;
  EXCEPTION WHEN others THEN
    next_ink_gsm := row.ink_gsm_in_speed;
  END;

  IF p_action = 'end'
     AND jsonb_typeof(details->'printHoldHistory') = 'array'
     AND jsonb_array_length(details->'printHoldHistory') > 0 THEN
    IF public.order_print_run_is_active(row.printing_status, row.printing_start_time, row.printing_end_time) THEN
      IF p_patch ? 'inputRollsList' AND jsonb_typeof(p_patch->'inputRollsList') = 'array' THEN
        p_patch := jsonb_set(
          p_patch,
          '{inputRollsList}',
          private.merge_hold_input_rolls(details->'printHoldHistory', p_patch->'inputRollsList'),
          true
        );
      END IF;
      meters := COALESCE(row.actual_meters_printed, 0) + COALESCE(meters, 0);
      IF p_patch ? 'printedOutputKg' THEN
        output_kg := COALESCE(row.printed_output_kg, 0) + COALESCE(output_kg, 0);
      END IF;
    ELSE
      meters := row.actual_meters_printed;
      output_kg := row.printed_output_kg;
      p_patch := p_patch - 'inputRollsList' - 'actualMetersPrinted' - 'printedOutputKg';
    END IF;
  END IF;

  printing_done := CASE
    WHEN p_action = 'end' THEN true
    WHEN p_action = 'start' THEN false
    ELSE COALESCE(row.job_details->>'isPrintingCompleted', '') = 'true'
  END;

  details := jsonb_set(details, '{printingStatus}', to_jsonb(next_printing_status), true);
  details := jsonb_set(details, '{isPrintingCompleted}', to_jsonb(printing_done), true);
  IF start_time IS NOT NULL THEN
    details := jsonb_set(details, '{printingStartTime}', to_jsonb(start_time), true);
  ELSIF p_action = 'start' THEN
    details := details - 'printingStartTime';
  END IF;
  IF p_action = 'start' THEN
    details := details - 'printingEndTime';
  ELSIF end_time IS NOT NULL THEN
    details := jsonb_set(details, '{printingEndTime}', to_jsonb(end_time), true);
  END IF;
  IF p_patch ? 'machineId' THEN
    details := jsonb_set(details, '{machineId}', COALESCE(p_patch->'machineId', 'null'::jsonb), true);
  END IF;
  IF p_patch ? 'inputRollsList' AND jsonb_typeof(p_patch->'inputRollsList') = 'array' THEN
    details := jsonb_set(details, '{inputRollsList}', p_patch->'inputRollsList', true);
  END IF;
  IF p_patch ? 'actualMetersPrinted' THEN
    details := jsonb_set(details, '{actualMetersPrinted}', COALESCE(to_jsonb(meters), 'null'::jsonb), true);
  END IF;
  IF p_action = 'end' AND waste_meters IS NOT NULL THEN
    details := jsonb_set(details, '{printingWasteMeters}', to_jsonb(waste_meters), true);
  ELSIF p_patch ? 'printingWasteMeters' THEN
    details := jsonb_set(details, '{printingWasteMeters}', COALESCE(to_jsonb(private.json_finite_number(p_patch, 'printingWasteMeters')), 'null'::jsonb), true);
  END IF;
  IF p_patch ? 'printedOutputKg' THEN
    details := jsonb_set(details, '{printedOutputKg}', COALESCE(to_jsonb(output_kg), 'null'::jsonb), true);
  END IF;
  IF p_patch ? 'inkGsmInSpeed' THEN
    details := jsonb_set(details, '{inkGsmInSpeed}', COALESCE(to_jsonb(next_ink_gsm), 'null'::jsonb), true);
  END IF;
  IF p_patch ? 'printingNotes' THEN
    details := jsonb_set(details, '{printingNotes}', COALESCE(p_patch->'printingNotes', 'null'::jsonb), true);
  END IF;
  IF p_patch ? 'printingDurationMinutes' THEN
    details := jsonb_set(details, '{printingDurationMinutes}', COALESCE(to_jsonb(duration_minutes), 'null'::jsonb), true);
  END IF;
  IF p_patch ? 'printingDurationFormatted' THEN
    details := jsonb_set(details, '{printingDurationFormatted}', COALESCE(p_patch->'printingDurationFormatted', 'null'::jsonb), true);
  END IF;
  IF p_action = 'end' AND p_patch ? 'nextProcess' THEN
    details := jsonb_set(details, '{nextProcess}', COALESCE(p_patch->'nextProcess', 'null'::jsonb), true);
  END IF;

  FOREACH close_key IN ARRAY close_keys LOOP
    IF row.job_details ? close_key THEN
      details := jsonb_set(details, ARRAY[close_key], row.job_details -> close_key, true);
    ELSE
      details := details - close_key;
    END IF;
  END LOOP;

  IF NOT manual
     AND p_action IN ('start', 'end')
     AND lower(btrim(COALESCE(row.status, ''))) NOT IN ('cancelled', 'canceled', 'on hold') THEN
    next_status := 'In Production';
  ELSE
    next_status := row.status;
  END IF;

  delim_at := position(' ||| ' IN COALESCE(row.job_name, ''));
  IF delim_at > 0 THEN
    name_base := substring(row.job_name FROM 1 FOR delim_at - 1);
    raw_env := substring(row.job_name FROM delim_at + 5);
  ELSE
    name_base := COALESCE(row.job_name, '');
    raw_env := '';
  END IF;
  BEGIN
    envelope := CASE WHEN raw_env = '' THEN '{}'::jsonb ELSE raw_env::jsonb END;
  EXCEPTION WHEN others THEN
    envelope := '{}'::jsonb;
  END;
  IF jsonb_typeof(envelope) IS DISTINCT FROM 'object' THEN
    envelope := '{}'::jsonb;
  END IF;
  envelope := jsonb_set(envelope, '{jobDetails}', details, true);
  envelope := jsonb_set(envelope, '{printingStatus}', to_jsonb(next_printing_status), true);
  envelope := jsonb_set(envelope, '{isPrintingCompleted}', to_jsonb(printing_done), true);
  IF p_patch ? 'inputRollsList' AND jsonb_typeof(p_patch->'inputRollsList') = 'array' THEN
    envelope := jsonb_set(envelope, '{inputRollsList}', p_patch->'inputRollsList', true);
  END IF;
  IF p_patch ? 'machineId' THEN
    envelope := jsonb_set(envelope, '{machineId}', COALESCE(p_patch->'machineId', 'null'::jsonb), true);
  END IF;

  UPDATE public.orders
  SET
    status = next_status,
    printing_status = next_printing_status,
    printing_start_time = CASE WHEN p_action = 'progress' THEN row.printing_start_time ELSE start_time END,
    printing_end_time = CASE WHEN p_action = 'progress' THEN row.printing_end_time WHEN p_action = 'start' THEN NULL ELSE end_time END,
    printing_duration_minutes = CASE WHEN p_action = 'end' THEN duration_minutes ELSE row.printing_duration_minutes END,
    printing_duration_formatted = CASE
      WHEN p_action = 'end' AND p_patch ? 'printingDurationFormatted' THEN NULLIF(p_patch->>'printingDurationFormatted', '')
      ELSE row.printing_duration_formatted
    END,
    actual_meters_printed = CASE
      WHEN p_action = 'end' OR p_patch ? 'actualMetersPrinted' THEN meters
      ELSE row.actual_meters_printed
    END,
    printed_output_kg = CASE WHEN p_patch ? 'printedOutputKg' THEN output_kg ELSE row.printed_output_kg END,
    ink_gsm_in_speed = CASE WHEN p_patch ? 'inkGsmInSpeed' THEN next_ink_gsm ELSE row.ink_gsm_in_speed END,
    printing_notes = CASE
      WHEN p_patch ? 'printingNotes' THEN NULLIF(p_patch->>'printingNotes', '')
      ELSE row.printing_notes
    END,
    machine_id = CASE
      WHEN p_patch ? 'machineId' THEN NULLIF(p_patch->>'machineId', '')
      ELSE row.machine_id
    END,
    job_master_id = CASE
      WHEN COALESCE(p_patch->>'jobMasterId', '') <> '' THEN p_patch->>'jobMasterId'
      ELSE row.job_master_id
    END,
    job_details = details,
    job_name = name_base || ' ||| ' || envelope::text
  WHERE id = p_order_id
  RETURNING * INTO row;

  PERFORM private.log_print_run_event(
    p_action,
    row.id,
    NULLIF(btrim(row.machine_id), ''),
    row.job_name,
    row.printing_start_time,
    row.printing_end_time,
    NULLIF(row.job_details ->> 'nextProcess', '')
  );

  IF p_action = 'end' THEN
    balance_rolls := private.sync_job_roll_issues(row.id, NULL, 'print_run');
  END IF;

  RETURN jsonb_build_object(
    'id', row.id,
    'status', row.status,
    'closeMode', row.close_mode,
    'printingStatus', row.printing_status,
    'printingStartTime', row.printing_start_time,
    'printingEndTime', row.printing_end_time,
    'isPrintingCompleted', COALESCE(row.job_details->>'isPrintingCompleted', '') = 'true',
    'machineId', row.machine_id,
    'actualMetersPrinted', row.actual_meters_printed,
    'printingWasteMeters', private.json_finite_number(row.job_details, 'printingWasteMeters'),
    'printedOutputKg', row.printed_output_kg,
    'inkGsmInSpeed', row.ink_gsm_in_speed,
    'printingNotes', row.printing_notes,
    'nextProcess', row.job_details->>'nextProcess',
    'inputRollsList', COALESCE(row.job_details->'inputRollsList', '[]'::jsonb),
    'printHoldHistory', COALESCE(row.job_details->'printHoldHistory', '[]'::jsonb),
    'holdReason', COALESCE(row.job_details->>'holdReason', ''),
    'balanceRolls', COALESCE(balance_rolls, '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_print_run(
  p_order_id text,
  p_patch jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  meters numeric;
  waste_meters numeric;
  result jsonb;
  outputs jsonb;
  details jsonb;
  segment_patch jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to record a print run'
      USING ERRCODE = '42501';
  END IF;
  IF NOT private.caller_can_print() THEN
    RAISE EXCEPTION 'Not allowed to record printed output from a print run'
      USING ERRCODE = '42501';
  END IF;
  IF to_regprocedure('public.record_print_run(text, text, jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Print run recording is not available'
      USING ERRCODE = 'P0001';
  END IF;

  p_patch := COALESCE(p_patch, '{}'::jsonb);
  meters := private.json_finite_number(p_patch, 'actualMetersPrinted');
  IF meters IS NULL OR meters <= 0 THEN
    RAISE EXCEPTION 'Please enter a valid number for ''Actual Meters Printed''.'
      USING ERRCODE = '22023';
  END IF;
  waste_meters := private.json_finite_number(p_patch, 'printingWasteMeters');
  IF waste_meters IS NULL OR waste_meters < 0 THEN
    RAISE EXCEPTION 'Please enter Printing Waste Meters (m) (enter 0 if none).'
      USING ERRCODE = '22023';
  END IF;

  result := public.record_print_run(p_order_id, 'end', p_patch);
  SELECT o.job_details INTO details FROM public.orders AS o WHERE o.id = p_order_id;
  IF jsonb_typeof(details -> 'printHoldHistory') = 'array'
     AND jsonb_array_length(details -> 'printHoldHistory') > 0 THEN
    segment_patch := p_patch
      || jsonb_build_object('outputSegmentId', COALESCE(NULLIF(btrim(p_patch ->> 'outputSegmentId'), ''), 'end'));
    outputs := private.post_additional_print_rolls(
      p_order_id,
      segment_patch,
      COALESCE(result -> 'balanceRolls', '[]'::jsonb)
    );
  ELSE
    outputs := private.post_print_run_outputs(
      p_order_id,
      p_patch,
      COALESCE(result -> 'balanceRolls', '[]'::jsonb)
    );
  END IF;
  PERFORM public.record_printing_wastage(private.print_run_wastage_plan(p_order_id, p_patch));
  RETURN COALESCE(result, '{}'::jsonb) || COALESCE(outputs, '{}'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.record_print_run(text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_print_run(text, text, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.complete_print_run(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_print_run(text, jsonb) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Consume child rolls RPC: require stage_meters > 0 & waste_meters >= 0,
--    require child length_meters > 0 for non-pouching stages,
--    and keep missing length_meters/total_meters NULL (never coerce to 0).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_consume_child_rolls(p_children jsonb)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
DECLARE
  child jsonb;
  sfg jsonb;
  roll jsonb;
  parent_batch text;
  n integer := 0;
  existing_notes text;
  existing_parent text;
  existing_meta jsonb;
  existing_roll_parent text;
  sfg_id uuid;
  is_opening boolean;
  stage_name text;
  stage_label text;
  stage_m numeric;
  waste_m numeric;
  sfg_total_m numeric;
  roll_length_m numeric;
BEGIN
  IF p_children IS NULL OR jsonb_typeof(p_children) <> 'array' OR jsonb_array_length(p_children) < 1 THEN
    RAISE EXCEPTION 'save_consume_child_rolls expects a non-empty JSON array';
  END IF;

  IF (
    SELECT COUNT(*) <> COUNT(DISTINCT lower(value->'sfg'->>'sfg_batch_code'))
       OR COUNT(*) <> COUNT(DISTINCT lower(value->'roll'->>'barcode_id'))
    FROM jsonb_array_elements(p_children)
  ) THEN
    RAISE EXCEPTION 'duplicate child roll barcodes in one save';
  END IF;

  FOR child IN SELECT value FROM jsonb_array_elements(p_children)
  LOOP
    sfg := child->'sfg';
    roll := child->'roll';
    parent_batch := coalesce(nullif(child->>'parent_batch', ''), nullif(sfg->>'parent_batch', ''), '');

    IF coalesce(sfg->>'sfg_batch_code', '') = '' OR coalesce(roll->>'barcode_id', '') = '' THEN
      RAISE EXCEPTION 'each child needs sfg.sfg_batch_code and roll.barcode_id';
    END IF;
    IF parent_batch = '' THEN
      RAISE EXCEPTION 'each child needs parent_batch';
    END IF;
    IF lower(sfg->>'sfg_batch_code') <> lower(roll->>'barcode_id') THEN
      RAISE EXCEPTION 'sfg batch code and inventory barcode must match';
    END IF;

    is_opening := private.json_bool(child, 'is_opening_balance')
      OR private.json_bool(child, 'isOpeningBalance')
      OR private.json_bool(sfg, 'is_opening_balance')
      OR private.json_bool(sfg, 'isOpeningBalance');

    stage_name := COALESCE(
      NULLIF(btrim(child ->> 'target_process'), ''),
      NULLIF(btrim(child ->> 'targetProcess'), ''),
      NULLIF(btrim(roll ->> 'stage'), ''),
      CASE
        WHEN coalesce(roll ->> 'remarks', '') ~* 'Lamination \(Pass 2\)' THEN 'Lamination (Pass 2)'
        WHEN coalesce(roll ->> 'remarks', '') ~* 'Lamination \(Pass 1\)' THEN 'Lamination (Pass 1)'
        WHEN coalesce(roll ->> 'remarks', '') ~* 'Printing \(Pass 2\)' THEN 'Printing (Pass 2)'
        WHEN coalesce(roll ->> 'remarks', '') ~* 'Slitting & Rewinding' THEN 'Slitting & Rewinding'
        WHEN coalesce(roll ->> 'remarks', '') ~* 'Pouching / Bag Making' THEN 'Pouching / Bag Making'
        ELSE NULL
      END,
      ''
    );

    sfg_total_m := private.json_finite_number(sfg, 'total_meters');
    roll_length_m := private.json_finite_number(roll, 'length_meters');

    IF NOT is_opening THEN
      stage_label := COALESCE(NULLIF(stage_name, ''), 'Consume');
      stage_m := COALESCE(
        private.json_finite_number(child, 'stage_meters'),
        private.json_finite_number(child, 'stageMeters')
      );
      IF stage_m IS NULL THEN
        RAISE EXCEPTION '% meters run is required.', stage_label
          USING ERRCODE = '22023';
      END IF;
      IF stage_m <= 0 THEN
        RAISE EXCEPTION '% meters run must be greater than 0.', stage_label
          USING ERRCODE = '22023';
      END IF;

      waste_m := COALESCE(
        private.json_finite_number(child, 'waste_meters'),
        private.json_finite_number(child, 'wasteMeters')
      );
      IF waste_m IS NULL THEN
        RAISE EXCEPTION '% waste meters is required (enter 0 if none).', stage_label
          USING ERRCODE = '22023';
      END IF;
      IF waste_m < 0 THEN
        RAISE EXCEPTION '% waste meters must be 0 or greater.', stage_label
          USING ERRCODE = '22023';
      END IF;

      IF roll_length_m IS NOT NULL AND roll_length_m < 0 THEN
        RAISE EXCEPTION 'Child roll length (m) must be 0 or greater.'
          USING ERRCODE = '22023';
      END IF;
      IF stage_name <> 'Pouching / Bag Making' AND (roll_length_m IS NULL OR roll_length_m <= 0) THEN
        RAISE EXCEPTION 'Child roll length (m) must be greater than 0.'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    SELECT notes INTO existing_notes
    FROM public.sfg_goods
    WHERE sfg_batch_code = sfg->>'sfg_batch_code';
    IF FOUND THEN
      existing_parent := NULL;
      BEGIN
        existing_parent := existing_notes::jsonb->>'parentSfgBatchCode';
      EXCEPTION WHEN others THEN
        existing_parent := NULL;
      END;
      IF existing_parent IS DISTINCT FROM parent_batch THEN
        RAISE EXCEPTION 'sfg batch % already belongs to another roll', sfg->>'sfg_batch_code';
      END IF;

      UPDATE public.sfg_goods SET
        sfg_type = coalesce(sfg->>'sfg_type', sfg_type),
        job_id = nullif(sfg->>'job_id', ''),
        order_id = nullif(sfg->>'order_id', ''),
        job_name = coalesce(nullif(sfg->>'job_name', ''), job_name),
        job_code = coalesce(sfg->>'job_code', ''),
        client_name = coalesce(sfg->>'client_name', ''),
        structure = coalesce(sfg->>'structure', ''),
        film_type = coalesce(sfg->>'film_type', ''),
        micron = coalesce((sfg->>'micron')::numeric, 0),
        width_mm = coalesce((sfg->>'width_mm')::numeric, 0),
        total_gross_kg = coalesce((sfg->>'total_gross_kg')::numeric, 0),
        gross_weight_kg = coalesce((sfg->>'gross_weight_kg')::numeric, 0),
        tare_weight_kg = coalesce((sfg->>'tare_weight_kg')::numeric, 0),
        total_net_kg = coalesce((sfg->>'total_net_kg')::numeric, 0),
        consumed_kg = coalesce((sfg->>'consumed_kg')::numeric, 0),
        available_kg = coalesce((sfg->>'available_kg')::numeric, 0),
        total_meters = sfg_total_m,
        rolls_count = coalesce((sfg->>'rolls_count')::integer, 1),
        machine_name = coalesce(sfg->>'machine_name', ''),
        operator_name = coalesce(sfg->>'operator_name', ''),
        shift = coalesce(sfg->>'shift', ''),
        storage_bay = coalesce(sfg->>'storage_bay', ''),
        production_date = CASE
          WHEN coalesce(sfg->>'production_date', '') = '' THEN production_date
          ELSE (sfg->>'production_date')::date
        END,
        status = coalesce(sfg->>'status', status),
        notes = coalesce(sfg->>'notes', notes),
        updated_at = CASE
          WHEN coalesce(sfg->>'updated_at', '') = '' THEN pg_catalog.now()
          ELSE (sfg->>'updated_at')::timestamptz
        END
      WHERE sfg_batch_code = sfg->>'sfg_batch_code';
    ELSE
      sfg_id := gen_random_uuid();
      INSERT INTO public.sfg_goods (
        id, sfg_batch_code, sfg_type, job_id, order_id, job_name, job_code, client_name,
        structure, film_type, micron, width_mm, total_gross_kg, gross_weight_kg, tare_weight_kg,
        total_net_kg, consumed_kg, available_kg, total_meters, rolls_count, machine_name,
        operator_name, shift, storage_bay, production_date, status, notes, updated_at
      ) VALUES (
        sfg_id,
        sfg->>'sfg_batch_code',
        coalesce(nullif(sfg->>'sfg_type', ''), 'Laminated / Processed Rolls'),
        nullif(sfg->>'job_id', ''),
        nullif(sfg->>'order_id', ''),
        coalesce(nullif(sfg->>'job_name', ''), 'Untitled Job'),
        coalesce(sfg->>'job_code', ''),
        coalesce(sfg->>'client_name', ''),
        coalesce(sfg->>'structure', ''),
        coalesce(sfg->>'film_type', ''),
        coalesce((sfg->>'micron')::numeric, 0),
        coalesce((sfg->>'width_mm')::numeric, 0),
        coalesce((sfg->>'total_gross_kg')::numeric, 0),
        coalesce((sfg->>'gross_weight_kg')::numeric, 0),
        coalesce((sfg->>'tare_weight_kg')::numeric, 0),
        coalesce((sfg->>'total_net_kg')::numeric, 0),
        coalesce((sfg->>'consumed_kg')::numeric, 0),
        coalesce((sfg->>'available_kg')::numeric, 0),
        sfg_total_m,
        coalesce((sfg->>'rolls_count')::integer, 1),
        coalesce(sfg->>'machine_name', ''),
        coalesce(sfg->>'operator_name', ''),
        coalesce(sfg->>'shift', ''),
        coalesce(sfg->>'storage_bay', ''),
        CASE
          WHEN coalesce(sfg->>'production_date', '') = '' THEN CURRENT_DATE
          ELSE (sfg->>'production_date')::date
        END,
        coalesce(nullif(sfg->>'status', ''), 'In Stock (WIP)'),
        coalesce(sfg->>'notes', ''),
        CASE
          WHEN coalesce(sfg->>'updated_at', '') = '' THEN pg_catalog.now()
          ELSE (sfg->>'updated_at')::timestamptz
        END
      );
    END IF;

    SELECT metadata INTO existing_meta
    FROM public.inventory_rolls
    WHERE barcode_id = roll->>'barcode_id';
    IF FOUND THEN
      existing_roll_parent := NULL;
      IF existing_meta IS NOT NULL THEN
        existing_roll_parent := existing_meta->>'parentSfgBatchCode';
      END IF;
      IF existing_roll_parent IS DISTINCT FROM parent_batch THEN
        RAISE EXCEPTION 'inventory barcode % already belongs to another roll', roll->>'barcode_id';
      END IF;

      UPDATE public.inventory_rolls SET
        roll_type = coalesce(nullif(roll->>'roll_type', ''), roll_type),
        item_id = coalesce(roll->>'item_id', ''),
        item_name = coalesce(nullif(roll->>'item_name', ''), item_name),
        category = coalesce(roll->>'category', ''),
        job_name = coalesce(roll->>'job_name', ''),
        order_id = coalesce(roll->>'order_id', ''),
        micron = coalesce((roll->>'micron')::numeric, 0),
        width_mm = coalesce((roll->>'width_mm')::numeric, 0),
        inward_datetime = CASE
          WHEN coalesce(roll->>'inward_datetime', '') = '' THEN inward_datetime
          ELSE (roll->>'inward_datetime')::timestamptz
        END,
        production_date = CASE
          WHEN coalesce(roll->>'production_date', '') = '' THEN production_date
          ELSE (roll->>'production_date')::date
        END,
        gross_weight_kg = coalesce((roll->>'gross_weight_kg')::numeric, 0),
        tare_weight_kg = coalesce((roll->>'tare_weight_kg')::numeric, 0),
        net_weight_kg = coalesce((roll->>'net_weight_kg')::numeric, 0),
        available_weight_kg = coalesce((roll->>'available_weight_kg')::numeric, 0),
        length_meters = roll_length_m,
        joint_count = coalesce((roll->>'joint_count')::integer, 0),
        qc_status = coalesce(nullif(roll->>'qc_status', ''), qc_status),
        machine_name = coalesce(roll->>'machine_name', ''),
        operator_name = coalesce(roll->>'operator_name', ''),
        shift = coalesce(roll->>'shift', ''),
        remarks = coalesce(roll->>'remarks', ''),
        input_barcode_ids = coalesce(roll->'input_barcode_ids', '[]'::jsonb),
        location_bay = coalesce(roll->>'location_bay', ''),
        status = coalesce(nullif(roll->>'status', ''), status),
        sfg_type = nullif(roll->>'sfg_type', ''),
        job_code = coalesce(roll->>'job_code', ''),
        client_name = coalesce(roll->>'client_name', ''),
        structure = coalesce(roll->>'structure', ''),
        metadata = coalesce(roll->'metadata', '{}'::jsonb)
      WHERE barcode_id = roll->>'barcode_id';
    ELSE
      INSERT INTO public.inventory_rolls (
        barcode_id, roll_type, item_id, item_name, category, job_name, order_id,
        micron, width_mm, inward_datetime, production_date, vendor_name, invoice_no, batch_no,
        gross_weight_kg, tare_weight_kg, net_weight_kg, available_weight_kg, length_meters,
        joint_count, qc_status, machine_name, operator_name, shift, remarks, core_dia,
        input_barcode_ids, station_id, location_bay, status, sfg_type, job_code, client_name,
        structure, metadata
      ) VALUES (
        roll->>'barcode_id',
        coalesce(nullif(roll->>'roll_type', ''), 'SEMI_FINISHED_GOODS'),
        coalesce(roll->>'item_id', ''),
        coalesce(nullif(roll->>'item_name', ''), 'Untitled Job'),
        coalesce(roll->>'category', ''),
        coalesce(roll->>'job_name', ''),
        coalesce(roll->>'order_id', ''),
        coalesce((roll->>'micron')::numeric, 0),
        coalesce((roll->>'width_mm')::numeric, 0),
        CASE
          WHEN coalesce(roll->>'inward_datetime', '') = '' THEN pg_catalog.now()
          ELSE (roll->>'inward_datetime')::timestamptz
        END,
        CASE
          WHEN coalesce(roll->>'production_date', '') = '' THEN CURRENT_DATE
          ELSE (roll->>'production_date')::date
        END,
        coalesce(roll->>'vendor_name', ''),
        coalesce(roll->>'invoice_no', ''),
        coalesce(roll->>'batch_no', ''),
        coalesce((roll->>'gross_weight_kg')::numeric, 0),
        coalesce((roll->>'tare_weight_kg')::numeric, 0),
        coalesce((roll->>'net_weight_kg')::numeric, 0),
        coalesce((roll->>'available_weight_kg')::numeric, 0),
        roll_length_m,
        coalesce((roll->>'joint_count')::integer, 0),
        coalesce(nullif(roll->>'qc_status', ''), 'Approved'),
        coalesce(roll->>'machine_name', ''),
        coalesce(roll->>'operator_name', ''),
        coalesce(roll->>'shift', ''),
        coalesce(roll->>'remarks', ''),
        coalesce(roll->>'core_dia', ''),
        coalesce(roll->'input_barcode_ids', '[]'::jsonb),
        coalesce(roll->>'station_id', ''),
        coalesce(roll->>'location_bay', ''),
        coalesce(nullif(roll->>'status', ''), 'In Stock'),
        nullif(roll->>'sfg_type', ''),
        coalesce(roll->>'job_code', ''),
        coalesce(roll->>'client_name', ''),
        coalesce(roll->>'structure', ''),
        coalesce(roll->'metadata', '{}'::jsonb)
      );
    END IF;

    n := n + 1;
  END LOOP;

  RETURN n;
END;
$fn$;

REVOKE ALL ON FUNCTION public.save_consume_child_rolls(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_consume_child_rolls(jsonb) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. Trigger on public.sfg_goods: validate new/modified consume logs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.enforce_sfg_consume_log_meters()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  new_notes jsonb;
  prior_notes_text text;
  old_notes jsonb := '{}'::jsonb;
  new_history jsonb;
  old_history jsonb := '[]'::jsonb;
  has_prior boolean := false;
  entry jsonb;
  already_stored boolean;
BEGIN
  IF COALESCE(NEW.is_opening_balance, false) THEN
    RETURN NEW;
  END IF;
  IF NULLIF(btrim(COALESCE(NEW.notes, '')), '') IS NULL THEN
    RETURN NEW;
  END IF;

  BEGIN
    new_notes := NEW.notes::jsonb;
  EXCEPTION WHEN others THEN
    RETURN NEW;
  END;
  IF jsonb_typeof(new_notes) IS DISTINCT FROM 'object' THEN
    RETURN NEW;
  END IF;
  IF private.json_bool(new_notes, 'isOpeningBalance') THEN
    RETURN NEW;
  END IF;

  new_history := new_notes -> 'consumptionHistory';
  IF jsonb_typeof(new_history) IS DISTINCT FROM 'array' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    has_prior := true;
    prior_notes_text := OLD.notes;
  ELSIF TG_OP = 'INSERT' AND NULLIF(btrim(COALESCE(NEW.sfg_batch_code, '')), '') IS NOT NULL THEN
    -- Handle INSERT ... ON CONFLICT (sfg_batch_code) DO UPDATE used by PostgREST upsert.
    SELECT g.notes INTO prior_notes_text
    FROM public.sfg_goods AS g
    WHERE g.sfg_batch_code = NEW.sfg_batch_code
    LIMIT 1;
    IF FOUND THEN
      has_prior := true;
    END IF;
  END IF;

  IF has_prior AND NULLIF(btrim(COALESCE(prior_notes_text, '')), '') IS NOT NULL THEN
    BEGIN
      old_notes := prior_notes_text::jsonb;
    EXCEPTION WHEN others THEN
      old_notes := '{}'::jsonb;
    END;
    IF jsonb_typeof(old_notes -> 'consumptionHistory') = 'array' THEN
      old_history := old_notes -> 'consumptionHistory';
    END IF;
  END IF;

  FOR entry IN SELECT value FROM jsonb_array_elements(new_history) AS listed(value)
  LOOP
    already_stored := false;
    IF has_prior THEN
      SELECT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(old_history) AS prior(value)
        WHERE prior.value = entry
          OR (
            NULLIF(prior.value ->> 'id', '') IS NOT NULL
            AND prior.value ->> 'id' = entry ->> 'id'
            AND (prior.value -> 'stageMeters') IS NOT DISTINCT FROM (entry -> 'stageMeters')
            AND (prior.value -> 'wasteMeters') IS NOT DISTINCT FROM (entry -> 'wasteMeters')
          )
      ) INTO already_stored;
    END IF;
    IF NOT already_stored THEN
      PERFORM private.assert_consume_log_meters(entry);
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.enforce_sfg_consume_log_meters() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.enforce_sfg_consume_log_meters() TO authenticated;

DO $$
BEGIN
  IF to_regclass('public.sfg_goods') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS sfg_goods_enforce_consume_meters ON public.sfg_goods;
    CREATE TRIGGER sfg_goods_enforce_consume_meters
      BEFORE INSERT OR UPDATE ON public.sfg_goods
      FOR EACH ROW
      EXECUTE FUNCTION private.enforce_sfg_consume_log_meters();
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Non-negative CHECK constraints & trigger on public.production_records
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.production_records') IS NOT NULL THEN
    ALTER TABLE public.production_records DROP CONSTRAINT IF EXISTS production_records_waste_meters_nonneg;
    ALTER TABLE public.production_records
      ADD CONSTRAINT production_records_waste_meters_nonneg
      CHECK (
        (printing_waste_meters IS NULL OR printing_waste_meters >= 0)
        AND (lamination_waste_meters_l1 IS NULL OR lamination_waste_meters_l1 >= 0)
        AND (lamination_waste_meters_l2 IS NULL OR lamination_waste_meters_l2 >= 0)
        AND (slitting_waste_meters IS NULL OR slitting_waste_meters >= 0)
        AND (pouching_waste_meters IS NULL OR pouching_waste_meters >= 0)
        AND (lamination_meters_l1 IS NULL OR lamination_meters_l1 >= 0)
        AND (lamination_meters_l2 IS NULL OR lamination_meters_l2 >= 0)
        AND (slitting_meters IS NULL OR slitting_meters >= 0)
        AND (pouching_meters IS NULL OR pouching_meters >= 0)
      ) NOT VALID;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.enforce_production_record_meters()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  new_logs jsonb;
  prior_consumptions jsonb;
  prior_process_logs jsonb;
  has_prior boolean := false;
  old_logs jsonb := '[]'::jsonb;
  new_batches jsonb;
  old_batches jsonb := '[]'::jsonb;
  entry jsonb;
  batch jsonb;
  already_stored boolean;
  stage text;
  proc text;
  m numeric;
  wm numeric;
BEGIN
  -- Merge sfg_consumptions and process_logs.sfgConsumptions arrays for validation.
  new_logs := COALESCE(
    CASE WHEN jsonb_typeof(NEW.sfg_consumptions) = 'array' THEN NEW.sfg_consumptions ELSE '[]'::jsonb END,
    '[]'::jsonb
  ) || COALESCE(
    CASE
      WHEN jsonb_typeof(NEW.process_logs) = 'object'
           AND jsonb_typeof(NEW.process_logs -> 'sfgConsumptions') = 'array'
        THEN NEW.process_logs -> 'sfgConsumptions'
      ELSE '[]'::jsonb
    END,
    '[]'::jsonb
  );

  IF TG_OP = 'UPDATE' THEN
    has_prior := true;
    prior_consumptions := OLD.sfg_consumptions;
    prior_process_logs := OLD.process_logs;
  ELSIF TG_OP = 'INSERT' AND NULLIF(btrim(COALESCE(NEW.id, '')), '') IS NOT NULL THEN
    -- Handle INSERT ... ON CONFLICT (id) DO UPDATE used by PostgREST upsert.
    SELECT pr.sfg_consumptions, pr.process_logs
      INTO prior_consumptions, prior_process_logs
    FROM public.production_records AS pr
    WHERE pr.id = NEW.id
    LIMIT 1;
    IF FOUND THEN
      has_prior := true;
    END IF;
  END IF;

  IF has_prior THEN
    old_logs := COALESCE(
      CASE WHEN jsonb_typeof(prior_consumptions) = 'array' THEN prior_consumptions ELSE '[]'::jsonb END,
      '[]'::jsonb
    ) || COALESCE(
      CASE
        WHEN jsonb_typeof(prior_process_logs) = 'object'
             AND jsonb_typeof(prior_process_logs -> 'sfgConsumptions') = 'array'
          THEN prior_process_logs -> 'sfgConsumptions'
        ELSE '[]'::jsonb
      END,
      '[]'::jsonb
    );
  END IF;

  FOR entry IN SELECT value FROM jsonb_array_elements(new_logs) AS listed(value)
  LOOP
    already_stored := false;
    IF has_prior THEN
      SELECT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(old_logs) AS prior(value)
        WHERE prior.value = entry
          OR (
            NULLIF(prior.value ->> 'id', '') IS NOT NULL
            AND prior.value ->> 'id' = entry ->> 'id'
            AND (prior.value -> 'stageMeters') IS NOT DISTINCT FROM (entry -> 'stageMeters')
            AND (prior.value -> 'wasteMeters') IS NOT DISTINCT FROM (entry -> 'wasteMeters')
          )
      ) INTO already_stored;
    END IF;
    IF NOT already_stored THEN
      PERFORM private.assert_consume_log_meters(entry);
      IF NOT private.json_bool(entry, 'isOpeningBalance') THEN
        stage := btrim(coalesce(entry ->> 'targetProcess', ''));
        IF stage = 'Lamination (Pass 1)' THEN
          IF NEW.lamination_meters_l1 IS NULL OR NEW.lamination_meters_l1 <= 0 THEN
            RAISE EXCEPTION 'Lamination (Pass 1) meters run must be greater than 0.'
              USING ERRCODE = '22023';
          END IF;
          IF NEW.lamination_waste_meters_l1 IS NULL OR NEW.lamination_waste_meters_l1 < 0 THEN
            RAISE EXCEPTION 'Lamination (Pass 1) waste meters is required (enter 0 if none).'
              USING ERRCODE = '22023';
          END IF;
        ELSIF stage = 'Lamination (Pass 2)' THEN
          IF NEW.lamination_meters_l2 IS NULL OR NEW.lamination_meters_l2 <= 0 THEN
            RAISE EXCEPTION 'Lamination (Pass 2) meters run must be greater than 0.'
              USING ERRCODE = '22023';
          END IF;
          IF NEW.lamination_waste_meters_l2 IS NULL OR NEW.lamination_waste_meters_l2 < 0 THEN
            RAISE EXCEPTION 'Lamination (Pass 2) waste meters is required (enter 0 if none).'
              USING ERRCODE = '22023';
          END IF;
        ELSIF stage = 'Printing (Pass 2)' THEN
          IF NEW.actual_meters_printed IS NULL OR NEW.actual_meters_printed <= 0 THEN
            RAISE EXCEPTION 'Printing (Pass 2) meters run must be greater than 0.'
              USING ERRCODE = '22023';
          END IF;
          IF NEW.printing_waste_meters IS NULL OR NEW.printing_waste_meters < 0 THEN
            RAISE EXCEPTION 'Printing (Pass 2) waste meters is required (enter 0 if none).'
              USING ERRCODE = '22023';
          END IF;
        ELSIF stage = 'Slitting & Rewinding' THEN
          IF NEW.slitting_meters IS NULL OR NEW.slitting_meters <= 0 THEN
            RAISE EXCEPTION 'Slitting & Rewinding meters run must be greater than 0.'
              USING ERRCODE = '22023';
          END IF;
          IF NEW.slitting_waste_meters IS NULL OR NEW.slitting_waste_meters < 0 THEN
            RAISE EXCEPTION 'Slitting & Rewinding waste meters is required (enter 0 if none).'
              USING ERRCODE = '22023';
          END IF;
        ELSIF stage = 'Pouching / Bag Making' THEN
          IF NEW.pouching_meters IS NULL OR NEW.pouching_meters <= 0 THEN
            RAISE EXCEPTION 'Pouching / Bag Making meters run must be greater than 0.'
              USING ERRCODE = '22023';
          END IF;
          IF NEW.pouching_waste_meters IS NULL OR NEW.pouching_waste_meters < 0 THEN
            RAISE EXCEPTION 'Pouching / Bag Making waste meters is required (enter 0 if none).'
              USING ERRCODE = '22023';
          END IF;
        END IF;
      END IF;
    END IF;
  END LOOP;

  -- Also enforce non-opening Add Batch entries stored in process_logs.sfgFgBatches.
  new_batches := CASE
    WHEN jsonb_typeof(NEW.process_logs) = 'object'
         AND jsonb_typeof(NEW.process_logs -> 'sfgFgBatches') = 'array'
      THEN NEW.process_logs -> 'sfgFgBatches'
    ELSE '[]'::jsonb
  END;
  IF has_prior AND jsonb_typeof(prior_process_logs) = 'object'
     AND jsonb_typeof(prior_process_logs -> 'sfgFgBatches') = 'array' THEN
    old_batches := prior_process_logs -> 'sfgFgBatches';
  END IF;

  FOR batch IN SELECT value FROM jsonb_array_elements(new_batches) AS listed(value)
  LOOP
    already_stored := false;
    IF has_prior THEN
      SELECT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(old_batches) AS prior(value)
        WHERE prior.value = batch
          OR (
            NULLIF(prior.value ->> 'batchCode', '') IS NOT NULL
            AND prior.value ->> 'batchCode' = batch ->> 'batchCode'
            AND (prior.value -> 'meters') IS NOT DISTINCT FROM (batch -> 'meters')
            AND (prior.value -> 'wasteMeters') IS NOT DISTINCT FROM (batch -> 'wasteMeters')
          )
      ) INTO already_stored;
    END IF;
    IF NOT already_stored
       AND NOT private.json_bool(batch, 'isOpeningBalance')
       AND NOT private.json_bool(batch, 'opening') THEN
      proc := lower(btrim(coalesce(batch ->> 'process', '')));
      m := private.json_finite_number(batch, 'meters');
      wm := private.json_finite_number(batch, 'wasteMeters');
      IF proc = 'printing' THEN
        IF m IS NULL OR m <= 0 THEN
          RAISE EXCEPTION 'Actual meters printed is required.'
            USING ERRCODE = '22023';
        END IF;
        IF wm IS NULL THEN
          RAISE EXCEPTION 'Printing waste meters is required.'
            USING ERRCODE = '22023';
        END IF;
        IF wm < 0 THEN
          RAISE EXCEPTION 'Printing waste meters cannot be negative.'
            USING ERRCODE = '22023';
        END IF;
      ELSIF proc IN ('lamination-1', 'lamination-2') THEN
        IF m IS NULL OR m <= 0 THEN
          RAISE EXCEPTION 'Meters for lamination % is required.', CASE WHEN proc = 'lamination-2' THEN 'pass 2' ELSE 'pass 1' END
            USING ERRCODE = '22023';
        END IF;
        IF wm IS NULL THEN
          RAISE EXCEPTION 'Lamination waste meters for % is required.', CASE WHEN proc = 'lamination-2' THEN 'pass 2' ELSE 'pass 1' END
            USING ERRCODE = '22023';
        END IF;
        IF wm < 0 THEN
          RAISE EXCEPTION 'Lamination waste meters for % cannot be negative.', CASE WHEN proc = 'lamination-2' THEN 'pass 2' ELSE 'pass 1' END
            USING ERRCODE = '22023';
        END IF;
      END IF;
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.enforce_production_record_meters() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.enforce_production_record_meters() TO authenticated;

DO $$
BEGIN
  IF to_regclass('public.production_records') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS production_records_enforce_consume_meters ON public.production_records;
    CREATE TRIGGER production_records_enforce_consume_meters
      BEFORE INSERT OR UPDATE ON public.production_records
      FOR EACH ROW
      EXECUTE FUNCTION private.enforce_production_record_meters();
  END IF;
END $$;
