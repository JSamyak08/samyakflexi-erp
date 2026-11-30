-- Meters run on a print input roll. Balance meters are derived.
-- New payloads carry metersRun and lengthMetersBefore.
-- balanceLengthMeters is the derived leftover when both are known.
-- Older payloads that only stored balanceLengthMeters (or lengthMeters)
-- still resolve to that saved balance. Nothing is dropped.

CREATE OR REPLACE FUNCTION private.resolve_print_balance_meters(roll jsonb)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  meters_run numeric;
  before_m numeric;
  legacy numeric;
BEGIN
  IF roll IS NULL OR jsonb_typeof(roll) IS DISTINCT FROM 'object' THEN
    RETURN NULL;
  END IF;
  meters_run := private.print_patch_number(roll, 'metersRun');
  IF meters_run IS NOT NULL THEN
    before_m := private.print_patch_number(roll, 'lengthMetersBefore');
    IF before_m IS NOT NULL AND meters_run >= 0 AND before_m > meters_run THEN
      RETURN before_m - meters_run;
    END IF;
    RETURN NULL;
  END IF;
  legacy := COALESCE(
    private.print_patch_number(roll, 'balanceLengthMeters'),
    private.print_patch_number(roll, 'lengthMeters')
  );
  IF legacy IS NOT NULL AND legacy > 0 THEN
    RETURN legacy;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.resolve_print_balance_meters(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.resolve_print_balance_meters(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION private.stamp_balance_roll_length()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  payload jsonb;
  meters numeric;
BEGIN
  IF NEW.entry_kind IS DISTINCT FROM 'balance_receipt' THEN
    RETURN NEW;
  END IF;
  IF to_regclass('public.inventory_ledger_entries') IS NULL
     OR to_regclass('public.inventory_rolls') IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT COALESCE(issue.print_payload, issue.record_payload)
    INTO payload
  FROM public.inventory_ledger_entries AS issue
  WHERE issue.entry_kind = 'issue'
    AND issue.scope_key = NEW.scope_key
    AND lower(btrim(COALESCE(issue.barcode, ''))) = lower(btrim(COALESCE(NEW.parent_barcode, '')))
  ORDER BY issue.updated_at DESC NULLS LAST
  LIMIT 1;
  meters := private.resolve_print_balance_meters(payload);
  IF meters IS NOT NULL AND meters > 0 THEN
    UPDATE public.inventory_rolls
    SET length_meters = meters
    WHERE lower(btrim(barcode_id)) = lower(btrim(COALESCE(NEW.barcode, '')));
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.stamp_balance_roll_length() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.stamp_balance_roll_length() TO authenticated;

CREATE OR REPLACE FUNCTION public.hold_print_run(
  p_order_id text,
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
  history jsonb;
  entry jsonb;
  roll jsonb;
  reason text;
  note text;
  usable boolean;
  meters numeric;
  printed_kg numeric;
  initial_kg numeric;
  consumed_kg numeric;
  balance_meters numeric;
  consumed_total numeric := 0;
  actor text;
  ended_at timestamptz := pg_catalog.now();
  segment text;
  hold_id text;
  merged jsonb;
  balance_rolls jsonb := '[]'::jsonb;
  outputs jsonb := '{}'::jsonb;
  qc_hold jsonb := NULL;
  empty_inputs jsonb := '[]'::jsonb;
  idx integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to hold a print job'
      USING ERRCODE = '42501';
  END IF;
  IF NOT private.caller_can_hold_print() THEN
    RAISE EXCEPTION 'Not allowed to hold a print job'
      USING ERRCODE = '42501';
  END IF;
  IF to_regprocedure('public.order_print_run_is_active(text, timestamptz, timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'Print run recording is not available'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO row FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found', p_order_id
      USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.order_print_run_is_active(row.printing_status, row.printing_start_time, row.printing_end_time) THEN
    RAISE EXCEPTION 'Only a running print job can be held'
      USING ERRCODE = '22023';
  END IF;

  p_patch := COALESCE(p_patch, '{}'::jsonb);
  reason := btrim(coalesce(p_patch ->> 'holdReason', ''));
  note := btrim(coalesce(p_patch ->> 'holdNote', ''));
  IF reason NOT IN (
    'Cylinder Chroming Issue',
    'Cylinder Damage Issue',
    'Machine Maintenance',
    'Urgent Job Changeover',
    'Rubber Roller Issue',
    'Raw Material Issue',
    'Other Reason'
  ) THEN
    RAISE EXCEPTION 'Choose a hold reason'
      USING ERRCODE = '22023';
  END IF;
  IF reason = 'Other Reason' AND note = '' THEN
    RAISE EXCEPTION 'Other Reason needs a note'
      USING ERRCODE = '22023';
  END IF;
  IF NOT (p_patch ? 'printedUsable') THEN
    RAISE EXCEPTION 'Say whether the printed quantity is usable'
      USING ERRCODE = '22023';
  END IF;
  usable := lower(btrim(coalesce(p_patch ->> 'printedUsable', ''))) IN ('true', 't', 'yes', '1');
  meters := private.print_patch_number(p_patch, 'actualMetersPrinted');
  printed_kg := private.print_patch_number(p_patch, 'printedOutputKg');
  IF meters IS NULL OR meters <= 0 THEN
    RAISE EXCEPTION 'Enter the meters run before stop'
      USING ERRCODE = '22023';
  END IF;
  IF printed_kg IS NULL OR printed_kg <= 0 THEN
    RAISE EXCEPTION 'Enter the print quantity in kilograms'
      USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_patch -> 'inputRollsList') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Enter the consumed weight for at least one input roll'
      USING ERRCODE = '22023';
  END IF;
  FOR roll IN SELECT value FROM jsonb_array_elements(p_patch -> 'inputRollsList') AS listed(value)
  LOOP
    consumed_kg := COALESCE(private.print_patch_number(roll, 'consumedWeightKg'), private.print_patch_number(roll, 'consumedKg'));
    initial_kg := COALESCE(private.print_patch_number(roll, 'initialWeightKg'), private.print_patch_number(roll, 'initialKg'));
    IF consumed_kg IS NOT NULL AND consumed_kg > 0 THEN
      consumed_total := consumed_total + consumed_kg;
    END IF;
    IF initial_kg IS NOT NULL AND consumed_kg IS NOT NULL AND initial_kg > consumed_kg AND consumed_kg > 0 THEN
      IF private.print_patch_number(roll, 'metersRun') IS NOT NULL THEN
        IF private.print_patch_number(roll, 'metersRun') <= 0 THEN
          RAISE EXCEPTION 'Enter the meters run for the leftover input roll'
            USING ERRCODE = '22023';
        END IF;
        IF private.print_patch_number(roll, 'lengthMetersBefore') IS NOT NULL
           AND private.print_patch_number(roll, 'metersRun') > private.print_patch_number(roll, 'lengthMetersBefore') THEN
          RAISE EXCEPTION 'Meters run cannot exceed the length recorded on the roll before this run'
            USING ERRCODE = '22023';
        END IF;
      ELSE
        balance_meters := COALESCE(private.print_patch_number(roll, 'balanceLengthMeters'), private.print_patch_number(roll, 'lengthMeters'));
        IF balance_meters IS NULL OR balance_meters <= 0 THEN
          RAISE EXCEPTION 'Input roll has leftover film and needs the meters run'
            USING ERRCODE = '22023';
        END IF;
      END IF;
    END IF;
  END LOOP;
  IF consumed_total <= 0 THEN
    RAISE EXCEPTION 'Enter the consumed weight for at least one input roll'
      USING ERRCODE = '22023';
  END IF;

  details := COALESCE(row.job_details, '{}'::jsonb);
  history := CASE
    WHEN jsonb_typeof(details -> 'printHoldHistory') = 'array' THEN details -> 'printHoldHistory'
    ELSE '[]'::jsonb
  END;
  segment := 'hold-' || (jsonb_array_length(history) + 1)::text;
  hold_id := 'QCHOLD-PRINT-' || p_order_id || '-' || (jsonb_array_length(history) + 1)::text;
  actor := COALESCE(
    CASE
      WHEN to_regprocedure('private.current_print_operator_name()') IS NOT NULL THEN private.current_print_operator_name()
      ELSE NULL
    END,
    auth.uid()::text
  );
  IF usable AND (
    jsonb_typeof(p_patch -> 'outputRolls') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_patch -> 'outputRolls') = 0
  ) THEN
    p_patch := jsonb_set(p_patch, '{outputRolls}', jsonb_build_array(jsonb_build_object(
      'netWeightKg', printed_kg,
      'lengthMeters', meters,
      'filmType', coalesce(p_patch ->> 'filmType', '')
    )), true);
  END IF;
  p_patch := jsonb_set(p_patch, '{outputSegmentId}', to_jsonb(segment), true);

  entry := jsonb_build_object(
    'reason', reason,
    'note', note,
    'meters', meters,
    'printedKg', printed_kg,
    'usable', usable,
    'heldBy', actor,
    'heldAt', ended_at,
    'machineId', row.machine_id,
    'segmentStartedAt', row.printing_start_time,
    'inputRolls', p_patch -> 'inputRollsList',
    'segmentId', segment,
    'restartedAt', NULL,
    'restartMachineId', NULL,
    'restartedBy', NULL
  );
  history := history || jsonb_build_array(entry);
  merged := private.merge_hold_input_rolls(history, '[]'::jsonb);
  details := jsonb_set(details, '{printHoldHistory}', history, true);
  details := jsonb_set(details, '{holdReason}', to_jsonb(reason), true);
  details := jsonb_set(details, '{printingStatus}', to_jsonb('Hold on Printing'::text), true);
  details := jsonb_set(details, '{isPrintingCompleted}', to_jsonb(false), true);
  details := jsonb_set(details, '{printingEndTime}', to_jsonb(ended_at), true);
  details := jsonb_set(details, '{inputRollsList}', merged, true);
  details := jsonb_set(details, '{actualMetersPrinted}', to_jsonb(COALESCE(row.actual_meters_printed, 0) + meters), true);
  IF usable THEN
    details := jsonb_set(details, '{printedOutputKg}', to_jsonb(COALESCE(row.printed_output_kg, 0) + printed_kg), true);
  END IF;

  -- sync_job_roll_issues posts only when the column says Completed and the
  -- run has an end time. The status is flipped to Hold on Printing in this
  -- same transaction after the ledger posts, so the job is never stored as
  -- Completed.
  UPDATE public.orders
  SET
    printing_status = 'Completed',
    printing_end_time = ended_at,
    actual_meters_printed = COALESCE(row.actual_meters_printed, 0) + meters,
    printed_output_kg = CASE
      WHEN usable THEN COALESCE(row.printed_output_kg, 0) + printed_kg
      ELSE row.printed_output_kg
    END,
    job_details = details,
    job_name = private.print_job_name(
      row.job_name, details, 'Completed', false, row.machine_id, merged, row.printing_start_time, ended_at
    )
  WHERE id = p_order_id
  RETURNING * INTO row;

  IF to_regprocedure('private.sync_job_roll_issues(text, text, text)') IS NOT NULL THEN
    balance_rolls := private.sync_job_roll_issues(row.id, NULL, 'print_run');
  END IF;
  balance_rolls := COALESCE(balance_rolls, '[]'::jsonb);

  IF usable THEN
    outputs := private.post_additional_print_rolls(p_order_id, p_patch, balance_rolls);
  ELSE
    qc_hold := private.post_print_qc_hold(p_order_id, hold_id, p_patch, reason, note, printed_kg);
    outputs := jsonb_build_object(
      'printedRolls', '[]'::jsonb,
      'balanceRolls', balance_rolls,
      'consumedRolls', '[]'::jsonb
    );
  END IF;

  idx := jsonb_array_length(history) - 1;
  history := jsonb_set(history, ARRAY[idx::text, 'balanceRolls'], COALESCE(balance_rolls, '[]'::jsonb), true);
  history := jsonb_set(history, ARRAY[idx::text, 'printedRolls'], COALESCE(outputs -> 'printedRolls', '[]'::jsonb), true);
  IF qc_hold IS NOT NULL THEN
    history := jsonb_set(history, ARRAY[idx::text, 'qcHoldId'], to_jsonb(hold_id), true);
  END IF;
  details := jsonb_set(details, '{printHoldHistory}', history, true);
  details := jsonb_set(details, '{inputRollsList}', empty_inputs, true);
  details := jsonb_set(details, '{printingStatus}', to_jsonb('Hold on Printing'::text), true);
  details := jsonb_set(details, '{isPrintingCompleted}', to_jsonb(false), true);

  UPDATE public.orders
  SET
    printing_status = 'Hold on Printing',
    printing_end_time = ended_at,
    job_details = details,
    job_name = private.print_job_name(
      row.job_name, details, 'Hold on Printing', false, row.machine_id, empty_inputs, row.printing_start_time, ended_at
    )
  WHERE id = p_order_id
  RETURNING * INTO row;

  IF to_regprocedure('private.log_print_run_event(text, text, text, text, timestamptz, timestamptz, text)') IS NOT NULL THEN
    PERFORM private.log_print_run_event(
      'end',
      row.id,
      NULLIF(btrim(row.machine_id), ''),
      row.job_name,
      row.printing_start_time,
      row.printing_end_time,
      NULL
    );
  END IF;

  RETURN jsonb_build_object(
    'id', row.id,
    'status', row.status,
    'printingStatus', row.printing_status,
    'printingStartTime', row.printing_start_time,
    'printingEndTime', row.printing_end_time,
    'isPrintingCompleted', false,
    'machineId', row.machine_id,
    'actualMetersPrinted', row.actual_meters_printed,
    'printedOutputKg', row.printed_output_kg,
    'inputRollsList', empty_inputs,
    'printHoldHistory', history,
    'holdReason', reason,
    'balanceRolls', balance_rolls,
    'printedRolls', COALESCE(outputs -> 'printedRolls', '[]'::jsonb),
    'consumedRolls', COALESCE(outputs -> 'consumedRolls', '[]'::jsonb),
    'qcHold', qc_hold
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hold_print_run(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hold_print_run(text, jsonb) TO authenticated;
