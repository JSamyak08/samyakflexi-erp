-- Printing Scheduler input-roll balance meters: strict subtraction rule.
-- Operator enters ONLY metersRun (press counter per input roll).
-- balanceMeters = round(lengthMetersBefore - metersRun), never weight-proportional
-- and never copied from typed manual overrides or film specs.
-- Pure schema/function migration: no one-off production data mutations.

CREATE OR REPLACE FUNCTION private.resolve_print_balance_meters(roll jsonb)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  before_m numeric;
  meters_run numeric;
  legacy numeric;
  is_manual boolean;
BEGIN
  IF roll IS NULL OR pg_catalog.jsonb_typeof(roll) IS DISTINCT FROM 'object' THEN
    RETURN NULL;
  END IF;

  before_m := private.print_patch_number(roll, 'lengthMetersBefore');
  meters_run := private.print_patch_number(roll, 'metersRun');

  IF before_m IS NOT NULL AND before_m > 0 THEN
    IF meters_run IS NULL OR meters_run < 0 OR meters_run > before_m THEN
      RETURN NULL;
    END IF;
    IF meters_run = before_m THEN
      RETURN 0;
    END IF;
    RETURN pg_catalog.round(before_m - meters_run);
  END IF;

  IF meters_run IS NOT NULL THEN
    RETURN NULL;
  END IF;

  is_manual := pg_catalog.lower(pg_catalog.btrim(COALESCE(roll ->> 'isManualBalance', ''))) IN ('true', 't', '1');
  IF is_manual THEN
    RETURN NULL;
  END IF;

  -- Legacy / non-printing payloads (e.g., Slitting & Lamination or pre-PR-2 runs
  -- without metersRun or lengthMetersBefore) keep their stored balance length.
  legacy := COALESCE(
    private.print_patch_number(roll, 'balanceLengthMeters'),
    private.print_patch_number(roll, 'lengthMeters')
  );
  IF legacy IS NOT NULL AND legacy > 0 THEN
    RETURN pg_catalog.round(legacy);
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
  issue_id text;
  payload jsonb;
  meters numeric;
  bal_code text;
  can_check_blocked boolean;
BEGIN
  IF NEW.entry_kind IS DISTINCT FROM 'balance_receipt' THEN
    RETURN NEW;
  END IF;
  IF pg_catalog.to_regclass('public.inventory_ledger_entries') IS NULL
     OR pg_catalog.to_regclass('public.inventory_rolls') IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT issue.id, COALESCE(issue.print_payload, issue.record_payload)
    INTO issue_id, payload
  FROM public.inventory_ledger_entries AS issue
  WHERE issue.entry_kind = 'issue'
    AND issue.scope_key = NEW.scope_key
    AND pg_catalog.lower(pg_catalog.btrim(COALESCE(issue.barcode, ''))) = pg_catalog.lower(pg_catalog.btrim(COALESCE(NEW.parent_barcode, '')))
  ORDER BY issue.updated_at DESC NULLS LAST
  LIMIT 1;

  meters := private.resolve_print_balance_meters(payload);
  bal_code := NULLIF(pg_catalog.btrim(COALESCE(NEW.barcode, '')), '');

  IF meters IS NOT NULL AND meters > 0 THEN
    IF bal_code IS NOT NULL THEN
      UPDATE public.inventory_rolls
      SET length_meters = meters
      WHERE pg_catalog.lower(pg_catalog.btrim(barcode_id)) = pg_catalog.lower(bal_code);
    END IF;
  ELSIF meters = 0 THEN
    -- When metersRun equals lengthMetersBefore, balance is 0 and no -BAL roll is kept.
    IF bal_code IS NOT NULL THEN
      can_check_blocked := pg_catalog.to_regprocedure('private.roll_status_blocked(text)') IS NOT NULL;
      IF can_check_blocked THEN
        UPDATE public.inventory_rolls
        SET available_weight_kg = 0,
            net_weight_kg = 0,
            length_meters = 0,
            status = 'Consumed'
        WHERE pg_catalog.lower(pg_catalog.btrim(barcode_id)) = pg_catalog.lower(bal_code)
          AND NOT private.roll_status_blocked(status);
      ELSE
        UPDATE public.inventory_rolls
        SET available_weight_kg = 0,
            net_weight_kg = 0,
            length_meters = 0,
            status = 'Consumed'
        WHERE pg_catalog.lower(pg_catalog.btrim(barcode_id)) = pg_catalog.lower(bal_code);
      END IF;
    END IF;
    IF issue_id IS NOT NULL THEN
      UPDATE public.inventory_ledger_entries
      SET balance_kg = 0,
          balance_barcode = NULL
      WHERE id = issue_id;
    END IF;
    DELETE FROM public.inventory_ledger_entries WHERE id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.stamp_balance_roll_length() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.stamp_balance_roll_length() TO authenticated;

DO $$
BEGIN
  IF pg_catalog.to_regclass('public.inventory_ledger_entries') IS NULL THEN
    RETURN;
  END IF;
  DROP TRIGGER IF EXISTS stamp_balance_roll_length ON public.inventory_ledger_entries;
  CREATE TRIGGER stamp_balance_roll_length
    AFTER INSERT OR UPDATE ON public.inventory_ledger_entries
    FOR EACH ROW
    EXECUTE FUNCTION private.stamp_balance_roll_length();
END $$;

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
  leftover_kg numeric;
  before_m numeric;
  meters_run numeric;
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
  IF pg_catalog.to_regprocedure('public.order_print_run_is_active(text, timestamptz, timestamptz)') IS NULL THEN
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
  reason := pg_catalog.btrim(coalesce(p_patch ->> 'holdReason', ''));
  note := pg_catalog.btrim(coalesce(p_patch ->> 'holdNote', ''));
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
  usable := pg_catalog.lower(pg_catalog.btrim(coalesce(p_patch ->> 'printedUsable', ''))) IN ('true', 't', 'yes', '1');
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
  IF pg_catalog.jsonb_typeof(p_patch -> 'inputRollsList') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Enter the consumed weight for at least one input roll'
      USING ERRCODE = '22023';
  END IF;
  FOR roll IN SELECT value FROM pg_catalog.jsonb_array_elements(p_patch -> 'inputRollsList') AS listed(value)
  LOOP
    consumed_kg := COALESCE(private.print_patch_number(roll, 'consumedWeightKg'), private.print_patch_number(roll, 'consumedKg'));
    initial_kg := COALESCE(private.print_patch_number(roll, 'initialWeightKg'), private.print_patch_number(roll, 'initialKg'));
    before_m := private.print_patch_number(roll, 'lengthMetersBefore');
    meters_run := private.print_patch_number(roll, 'metersRun');
    leftover_kg := CASE
      WHEN initial_kg IS NOT NULL AND consumed_kg IS NOT NULL AND initial_kg > consumed_kg
        THEN initial_kg - consumed_kg
      ELSE 0
    END;
    IF consumed_kg IS NOT NULL AND consumed_kg > 0 THEN
      consumed_total := consumed_total + consumed_kg;
    END IF;
    IF meters_run IS NOT NULL AND meters_run < 0 THEN
      RAISE EXCEPTION 'Meters run cannot be negative'
        USING ERRCODE = '22023';
    END IF;
    IF before_m IS NOT NULL AND before_m > 0 AND meters_run IS NOT NULL AND meters_run > before_m THEN
      RAISE EXCEPTION 'Meters run cannot exceed the starting length recorded on the roll'
        USING ERRCODE = '22023';
    END IF;
    IF consumed_kg IS NOT NULL AND consumed_kg > 0 AND leftover_kg > 0.05 THEN
      IF before_m IS NULL OR before_m <= 0 THEN
        RAISE EXCEPTION 'Starting length on the leftover input roll is missing. Record or verify the roll length before continuing.'
          USING ERRCODE = '22023';
      END IF;
      IF meters_run IS NULL THEN
        RAISE EXCEPTION 'Enter the meters run for the leftover input roll'
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;
  IF consumed_total <= 0 THEN
    RAISE EXCEPTION 'Enter the consumed weight for at least one input roll'
      USING ERRCODE = '22023';
  END IF;

  details := COALESCE(row.job_details, '{}'::jsonb);
  history := CASE
    WHEN pg_catalog.jsonb_typeof(details -> 'printHoldHistory') = 'array' THEN details -> 'printHoldHistory'
    ELSE '[]'::jsonb
  END;
  segment := 'hold-' || (pg_catalog.jsonb_array_length(history) + 1)::text;
  hold_id := 'QCHOLD-PRINT-' || p_order_id || '-' || (pg_catalog.jsonb_array_length(history) + 1)::text;
  actor := COALESCE(
    CASE
      WHEN pg_catalog.to_regprocedure('private.current_print_operator_name()') IS NOT NULL THEN private.current_print_operator_name()
      ELSE NULL
    END,
    auth.uid()::text
  );
  IF usable AND (
    pg_catalog.jsonb_typeof(p_patch -> 'outputRolls') IS DISTINCT FROM 'array'
    OR pg_catalog.jsonb_array_length(p_patch -> 'outputRolls') = 0
  ) THEN
    p_patch := pg_catalog.jsonb_set(p_patch, '{outputRolls}', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'netWeightKg', printed_kg,
      'lengthMeters', meters,
      'filmType', coalesce(p_patch ->> 'filmType', '')
    )), true);
  END IF;
  p_patch := pg_catalog.jsonb_set(p_patch, '{outputSegmentId}', pg_catalog.to_jsonb(segment), true);

  entry := pg_catalog.jsonb_build_object(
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
  history := history || pg_catalog.jsonb_build_array(entry);
  merged := private.merge_hold_input_rolls(history, '[]'::jsonb);
  details := pg_catalog.jsonb_set(details, '{printHoldHistory}', history, true);
  details := pg_catalog.jsonb_set(details, '{holdReason}', pg_catalog.to_jsonb(reason), true);
  details := pg_catalog.jsonb_set(details, '{printingStatus}', pg_catalog.to_jsonb('Hold on Printing'::text), true);
  details := pg_catalog.jsonb_set(details, '{isPrintingCompleted}', pg_catalog.to_jsonb(false), true);
  details := pg_catalog.jsonb_set(details, '{printingEndTime}', pg_catalog.to_jsonb(ended_at), true);
  details := pg_catalog.jsonb_set(details, '{inputRollsList}', merged, true);
  details := pg_catalog.jsonb_set(details, '{actualMetersPrinted}', pg_catalog.to_jsonb(COALESCE(row.actual_meters_printed, 0) + meters), true);
  IF usable THEN
    details := pg_catalog.jsonb_set(details, '{printedOutputKg}', pg_catalog.to_jsonb(COALESCE(row.printed_output_kg, 0) + printed_kg), true);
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

  IF pg_catalog.to_regprocedure('private.sync_job_roll_issues(text, text, text)') IS NOT NULL THEN
    balance_rolls := private.sync_job_roll_issues(row.id, NULL, 'print_run');
  END IF;
  balance_rolls := COALESCE(balance_rolls, '[]'::jsonb);

  IF usable THEN
    outputs := private.post_additional_print_rolls(p_order_id, p_patch, balance_rolls);
  ELSE
    qc_hold := private.post_print_qc_hold(p_order_id, hold_id, p_patch, reason, note, printed_kg);
    outputs := pg_catalog.jsonb_build_object(
      'printedRolls', '[]'::jsonb,
      'balanceRolls', balance_rolls,
      'consumedRolls', '[]'::jsonb
    );
  END IF;

  idx := pg_catalog.jsonb_array_length(history) - 1;
  history := pg_catalog.jsonb_set(history, ARRAY[idx::text, 'balanceRolls'], COALESCE(balance_rolls, '[]'::jsonb), true);
  history := pg_catalog.jsonb_set(history, ARRAY[idx::text, 'printedRolls'], COALESCE(outputs -> 'printedRolls', '[]'::jsonb), true);
  IF qc_hold IS NOT NULL THEN
    history := pg_catalog.jsonb_set(history, ARRAY[idx::text, 'qcHoldId'], pg_catalog.to_jsonb(hold_id), true);
  END IF;
  details := pg_catalog.jsonb_set(details, '{printHoldHistory}', history, true);
  details := pg_catalog.jsonb_set(details, '{inputRollsList}', empty_inputs, true);
  details := pg_catalog.jsonb_set(details, '{printingStatus}', pg_catalog.to_jsonb('Hold on Printing'::text), true);
  details := pg_catalog.jsonb_set(details, '{isPrintingCompleted}', pg_catalog.to_jsonb(false), true);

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

  IF pg_catalog.to_regprocedure('private.log_print_run_event(text, text, text, text, timestamptz, timestamptz, text)') IS NOT NULL THEN
    PERFORM private.log_print_run_event(
      'end',
      row.id,
      NULLIF(pg_catalog.btrim(row.machine_id), ''),
      row.job_name,
      row.printing_start_time,
      row.printing_end_time,
      NULL
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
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
