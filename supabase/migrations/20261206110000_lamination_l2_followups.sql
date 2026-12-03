-- PR-6 Slice L-2 follow-up fixes & access hardening.
-- Idempotent; never touches production data or existing migration timestamps.

CREATE SCHEMA IF NOT EXISTS private;

-- =========================================================================
-- 2. Restrict private.sync_job_roll_issues lamination clause to production_record only
-- =========================================================================

CREATE OR REPLACE FUNCTION private.sync_job_roll_issues(
  p_order_id text,
  p_record_id text,
  p_origin text,
  p_prior_lines jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_variable
DECLARE
  desired jsonb := '[]'::jsonb;
  elem jsonb;
  roll jsonb;
  logs jsonb;
  order_row public.orders%ROWTYPE;
  record_row public.production_records%ROWTYPE;
  has_record boolean := false;
  active_run boolean := false;
  scope_key text;
  stage text;
  barcode text;
  consumed numeric;
  initial_kg numeric;
  returned numeric;
  issued numeric;
  payload jsonb;
  key text;
  existing_id text;
  affected text[] := ARRAY[]::text[];
  idx integer;
  balance_rows jsonb;
  postable jsonb := '[]'::jsonb;
  roll_line text;
  hint_item text;
  resolved_item text;
  job_name text;
  job_code text;
  occurred timestamptz;
BEGIN
  IF to_regprocedure('private.can_any(text[])') IS NOT NULL AND auth.uid() IS NOT NULL THEN
    IF NOT (
      private.can_any(ARRAY['printing_scheduler', 'production_records', 'inventory']::text[])
      OR (
        to_regprocedure('private.can_edit_lamination()') IS NOT NULL
        AND private.can_edit_lamination()
        AND p_origin = 'production_record'
        AND (
          EXISTS (SELECT 1 FROM public.lamination_runs r WHERE r.production_record_id = p_record_id)
          OR EXISTS (
            SELECT 1 FROM public.production_records pr
            WHERE pr.id = p_record_id
              AND (
                pr.status ILIKE '%lamination%'
                OR COALESCE(pr.lamination_meters_l1, 0) <> 0
                OR COALESCE(pr.lamination_meters_l2, 0) <> 0
                OR COALESCE(pr.adhesive_consumed_total_kg, 0) <> 0
              )
          )
        )
      )
    ) THEN
      RAISE EXCEPTION 'Not allowed to post roll consumption'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_origin = 'production_record_delete' THEN
    FOR existing_id IN
      SELECT id FROM public.inventory_ledger_entries
      WHERE entry_kind = 'issue' AND production_record_id = p_record_id
    LOOP
      UPDATE public.inventory_ledger_entries
      SET record_consumed = NULL,
          record_initial = NULL,
          record_payload = NULL,
          qty_source = CASE WHEN print_consumed IS NOT NULL THEN 'print_run' ELSE qty_source END
      WHERE id = existing_id;
      affected := array_append(affected, existing_id);
    END LOOP;
    UPDATE public.roll_consumption_exceptions
    SET status = 'resolved',
        resolved_at = pg_catalog.now(),
        updated_at = pg_catalog.now()
    WHERE production_record_id = p_record_id
      AND status = 'open';
  ELSE
    IF p_order_id IS NOT NULL THEN
      SELECT * INTO order_row FROM public.orders WHERE id = p_order_id;
      IF FOUND AND to_regprocedure('public.order_print_run_is_active(text, timestamptz, timestamptz)') IS NOT NULL THEN
        active_run := public.order_print_run_is_active(order_row.printing_status, order_row.printing_start_time, order_row.printing_end_time);
      ELSIF FOUND THEN
        active_run := order_row.printing_end_time IS NULL AND order_row.printing_start_time IS NOT NULL
          AND lower(btrim(coalesce(order_row.printing_status, ''))) NOT IN ('completed', 'cancelled', 'canceled');
      END IF;
    END IF;

    IF p_record_id IS NOT NULL AND p_origin = 'production_record' THEN
      SELECT * INTO record_row FROM public.production_records WHERE id = p_record_id;
      has_record := FOUND;
    END IF;

    job_name := private.job_label_text(COALESCE(record_row.job_name, order_row.job_name));
    job_code := NULLIF(btrim(COALESCE(record_row.job_code, order_row.job_details ->> 'jobCode', '')), '');
    occurred := COALESCE(order_row.printing_end_time, record_row.recorded_at, pg_catalog.now());
    scope_key := CASE
      WHEN NULLIF(btrim(COALESCE(p_order_id, record_row.order_id, '')), '') IS NOT NULL
        THEN 'ord:' || COALESCE(NULLIF(btrim(p_order_id), ''), record_row.order_id)
      ELSE 'rec:' || p_record_id
    END;

    IF p_origin = 'print_run' AND order_row.id IS NOT NULL THEN
      IF order_row.printing_end_time IS NULL
         OR lower(btrim(COALESCE(order_row.printing_status, ''))) IS DISTINCT FROM 'completed'
      THEN
        RETURN '[]'::jsonb;
      END IF;
      FOR elem IN
        SELECT value FROM jsonb_array_elements(COALESCE(order_row.job_details -> 'inputRollsList', '[]'::jsonb))
      LOOP
        barcode := NULLIF(btrim(COALESCE(elem ->> 'barcodeId', elem ->> 'barcode', '')), '');
        consumed := COALESCE(private.json_number(elem, 'consumedWeightKg'), private.json_number(elem, 'consumedKg'));
        initial_kg := COALESCE(private.json_number(elem, 'initialWeightKg'), private.json_number(elem, 'initialKg'), private.json_number(elem, 'netWeightKg'));
        IF barcode IS NULL OR COALESCE(consumed, 0) <= 0 THEN
          CONTINUE;
        END IF;
        IF private.roll_barcode_blocked(barcode) THEN
          CONTINUE;
        END IF;
        IF lower(barcode) LIKE 'sfg-%' OR lower(barcode) LIKE 'fg-%' THEN
          CONTINUE;
        END IF;
        payload := elem || jsonb_build_object('stage', 'Printing', 'barcode', barcode);
        desired := (
          SELECT COALESCE(jsonb_agg(item), '[]'::jsonb)
          FROM jsonb_array_elements(desired) AS item
          WHERE lower(item ->> 'barcode') IS DISTINCT FROM lower(barcode)
        ) || jsonb_build_array(jsonb_build_object(
          'barcode', barcode,
          'stage', 'Printing',
          'consumed', private.round_kg(consumed),
          'initial', private.round_kg(COALESCE(initial_kg, consumed)),
          'payload', payload
        ));
      END LOOP;
    END IF;

    IF has_record THEN
      logs := COALESCE(record_row.sfg_consumptions, record_row.process_logs -> 'sfgConsumptions', '[]'::jsonb);
      IF jsonb_typeof(logs) IS DISTINCT FROM 'array' THEN
        logs := '[]'::jsonb;
      END IF;

      FOR elem IN
        SELECT value FROM jsonb_array_elements(COALESCE(record_row.input_rolls_list, '[]'::jsonb))
      LOOP
        barcode := NULLIF(btrim(COALESCE(elem ->> 'barcodeId', elem ->> 'barcode', '')), '');
        consumed := COALESCE(private.json_number(elem, 'consumedWeightKg'), private.json_number(elem, 'consumedKg'));
        initial_kg := COALESCE(private.json_number(elem, 'initialWeightKg'), private.json_number(elem, 'initialKg'), private.json_number(elem, 'netWeightKg'));
        IF barcode IS NULL OR COALESCE(consumed, 0) <= 0 THEN
          CONTINUE;
        END IF;
        IF active_run AND p_origin IS DISTINCT FROM 'print_run' THEN
          CONTINUE;
        END IF;
        IF private.roll_barcode_blocked(barcode) OR lower(barcode) LIKE 'sfg-%' OR lower(barcode) LIKE 'fg-%' THEN
          CONTINUE;
        END IF;
        payload := elem || jsonb_build_object('stage', 'Printing', 'barcode', barcode);
        desired := (
          SELECT COALESCE(jsonb_agg(item), '[]'::jsonb)
          FROM jsonb_array_elements(desired) AS item
          WHERE lower(item ->> 'barcode') IS DISTINCT FROM lower(barcode)
        ) || jsonb_build_array(jsonb_build_object(
          'barcode', barcode,
          'stage', 'Printing',
          'consumed', private.round_kg(consumed),
          'initial', private.round_kg(COALESCE(initial_kg, consumed)),
          'payload', payload
        ));
      END LOOP;

      FOR elem IN
        SELECT value FROM jsonb_array_elements(COALESCE(record_row.materials_list, '[]'::jsonb))
      LOOP
        barcode := NULLIF(btrim(COALESCE(elem ->> 'barcode', elem ->> 'barcodeId', '')), '');
        returned := COALESCE(private.json_number(elem, 'returnQtyKg'), 0);
        issued := COALESCE(private.json_number(elem, 'issueQtyKg'), private.json_number(elem, 'netConsumedQtyKg'));
        consumed := COALESCE(private.json_number(elem, 'netConsumedQtyKg'), private.json_number(elem, 'consumedWeightKg'));
        IF consumed IS NULL AND issued IS NOT NULL THEN
          consumed := GREATEST(issued - returned, 0);
        END IF;
        initial_kg := COALESCE(private.json_number(elem, 'initialWeightKg'), private.json_number(elem, 'initialKg'));
        IF initial_kg IS NULL AND consumed IS NOT NULL THEN
          initial_kg := consumed + GREATEST(returned, 0);
        END IF;
        stage := COALESCE(NULLIF(btrim(elem ->> 'stage'), ''), NULLIF(btrim(elem ->> 'targetProcess'), ''));
        IF stage IS NULL THEN
          IF COALESCE(elem ->> 'ledgerSource', '') = 'printing-input-roll' OR COALESCE(elem ->> 'itemName', '') ILIKE '%input substrate%' THEN
            stage := 'Printing';
          ELSIF COALESCE(elem ->> 'itemName', '') ILIKE '%substrate 3%' THEN
            stage := 'Lamination (Pass 2)';
          ELSIF COALESCE(elem ->> 'itemName', '') ILIKE '%substrate 2%' OR COALESCE(elem ->> 'ledgerSource', '') = 'lamination-substrate' THEN
            stage := COALESCE(NULLIF(btrim(elem ->> 'stage'), ''), 'Lamination (Pass 1)');
          ELSE
            stage := 'Production';
          END IF;
        END IF;
        IF barcode IS NULL OR COALESCE(consumed, 0) <= 0 THEN
          CONTINUE;
        END IF;
        IF lower(barcode) LIKE 'sfg-%' OR lower(barcode) LIKE 'fg-%' OR lower(barcode) LIKE 'mat-%' THEN
          CONTINUE;
        END IF;
        IF private.roll_barcode_blocked(barcode) THEN
          CONTINUE;
        END IF;
        IF active_run AND (
          stage = 'Printing'
          OR EXISTS (
            SELECT 1
            FROM jsonb_array_elements(COALESCE(order_row.job_details -> 'inputRollsList', '[]'::jsonb)) AS active_roll
            WHERE lower(btrim(COALESCE(active_roll ->> 'barcodeId', active_roll ->> 'barcode', ''))) = lower(barcode)
          )
        ) THEN
          CONTINUE;
        END IF;
        IF EXISTS (
          SELECT 1 FROM jsonb_array_elements(desired) AS item
          WHERE lower(item ->> 'barcode') = lower(barcode)
        ) THEN
          CONTINUE;
        END IF;
        payload := elem || jsonb_build_object('stage', stage, 'barcode', barcode);
        desired := desired || jsonb_build_array(jsonb_build_object(
          'barcode', barcode,
          'stage', stage,
          'consumed', private.round_kg(consumed),
          'initial', private.round_kg(COALESCE(initial_kg, consumed)),
          'payload', payload
        ));
      END LOOP;

      FOR elem IN SELECT value FROM jsonb_array_elements(logs)
      LOOP
        FOR roll IN
          SELECT value
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(elem -> 'substrate2Rolls') = 'array' AND jsonb_array_length(elem -> 'substrate2Rolls') > 0
                THEN elem -> 'substrate2Rolls'
              WHEN jsonb_typeof(elem -> 'substrate2') = 'object' THEN jsonb_build_array(elem -> 'substrate2')
              ELSE '[]'::jsonb
            END
          )
        LOOP
          stage := COALESCE(NULLIF(btrim(elem ->> 'targetProcess'), ''), 'Lamination (Pass 1)');
          barcode := NULLIF(btrim(COALESCE(roll ->> 'barcode', roll ->> 'barcodeId', '')), '');
          consumed := COALESCE(private.json_number(roll, 'consumedKg'), private.json_number(roll, 'consumedWeightKg'));
          initial_kg := COALESCE(private.json_number(roll, 'initialKg'), private.json_number(roll, 'initialWeightKg'));
          IF barcode IS NULL OR COALESCE(consumed, 0) <= 0 OR private.roll_barcode_blocked(barcode) THEN
            CONTINUE;
          END IF;
          IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(desired) AS item
            WHERE lower(item ->> 'barcode') = lower(barcode)
          ) THEN
            CONTINUE;
          END IF;
          payload := roll || jsonb_build_object('stage', stage, 'barcode', barcode);
          desired := desired || jsonb_build_array(jsonb_build_object(
            'barcode', barcode,
            'stage', stage,
            'consumed', private.round_kg(consumed),
            'initial', private.round_kg(COALESCE(initial_kg, consumed)),
            'payload', payload
          ));
        END LOOP;
        FOR roll IN
          SELECT value
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(elem -> 'substrate3Rolls') = 'array' AND jsonb_array_length(elem -> 'substrate3Rolls') > 0
                THEN elem -> 'substrate3Rolls'
              WHEN jsonb_typeof(elem -> 'substrate3') = 'object' THEN jsonb_build_array(elem -> 'substrate3')
              ELSE '[]'::jsonb
            END
          )
        LOOP
          stage := COALESCE(NULLIF(btrim(elem ->> 'targetProcess'), ''), 'Lamination (Pass 2)');
          barcode := NULLIF(btrim(COALESCE(roll ->> 'barcode', roll ->> 'barcodeId', '')), '');
          consumed := COALESCE(private.json_number(roll, 'consumedKg'), private.json_number(roll, 'consumedWeightKg'));
          initial_kg := COALESCE(private.json_number(roll, 'initialKg'), private.json_number(roll, 'initialWeightKg'));
          IF barcode IS NULL OR COALESCE(consumed, 0) <= 0 OR private.roll_barcode_blocked(barcode) THEN
            CONTINUE;
          END IF;
          IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(desired) AS item
            WHERE lower(item ->> 'barcode') = lower(barcode)
          ) THEN
            CONTINUE;
          END IF;
          payload := roll || jsonb_build_object('stage', stage, 'barcode', barcode);
          desired := desired || jsonb_build_array(jsonb_build_object(
            'barcode', barcode,
            'stage', stage,
            'consumed', private.round_kg(consumed),
            'initial', private.round_kg(COALESCE(initial_kg, consumed)),
            'payload', payload
          ));
        END LOOP;
      END LOOP;
    END IF;


    -- An update may only post lines this trigger already posted for the record,
    -- lines it already warned about, or lines that were not on the record before
    -- this save. Lines that were already on the record and were never posted stay
    -- unposted, so editing a historical job does not deduct them again.
    IF p_origin = 'production_record' AND p_prior_lines IS NOT NULL AND jsonb_typeof(p_prior_lines) = 'array' THEN
      FOR elem IN SELECT value FROM jsonb_array_elements(desired)
      LOOP
        roll_line := lower(btrim(COALESCE(elem ->> 'barcode', '')));
        IF roll_line = '' THEN
          CONTINUE;
        END IF;
        IF EXISTS (
          SELECT 1
          FROM public.inventory_ledger_entries AS issue
          WHERE issue.entry_kind = 'issue'
            AND issue.production_record_id = p_record_id
            AND COALESCE(issue.line_key, lower(btrim(issue.barcode))) = roll_line
            AND issue.record_consumed IS NOT NULL
        ) OR EXISTS (
          SELECT 1
          FROM public.roll_consumption_exceptions AS ex
          WHERE ex.production_record_id = p_record_id
            AND ex.line_key = roll_line
            AND ex.status = 'open'
        ) OR NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(p_prior_lines) AS prior(prior_key)
          WHERE prior.prior_key = roll_line
        ) THEN
          postable := postable || jsonb_build_array(elem);
        END IF;
      END LOOP;
    ELSE
      postable := desired;
    END IF;

    FOR elem IN SELECT value FROM jsonb_array_elements(postable)
    LOOP
      barcode := elem ->> 'barcode';
      stage := elem ->> 'stage';
      roll_line := lower(btrim(barcode));
      key := 'roll-issue:' || scope_key || ':' || roll_line;
      hint_item := COALESCE(
        NULLIF(btrim(elem #>> '{payload,itemId}'), ''),
        NULLIF(btrim(elem #>> '{payload,stockItemId}'), ''),
        NULLIF(btrim(elem #>> '{payload,item_id}'), '')
      );
      resolved_item := NULL;
      SELECT issue.stock_item_id
        INTO resolved_item
      FROM public.inventory_ledger_entries AS issue
      WHERE issue.id = key
        AND COALESCE(issue.applied_stock_kg, 0) <> 0;
      resolved_item := private.resolve_roll_stock_item(barcode, hint_item, NULL, NULL, NULL, resolved_item);
      IF resolved_item IS NULL THEN
        PERFORM private.note_roll_consumption_exception(
          CASE WHEN p_origin = 'production_record' THEN p_record_id ELSE NULL END,
          NULLIF(btrim(COALESCE(p_order_id, record_row.order_id, '')), ''),
          barcode,
          hint_item,
          'Barcode ' || barcode || ' did not match exactly one inventory item, so nothing was posted. Link that barcode to one inventory item, or set an item id that matches one item, then save again.',
          jsonb_strip_nulls(jsonb_build_object(
            'barcode', barcode,
            'itemId', hint_item,
            'filmType', elem #>> '{payload,filmType}',
            'micron', elem #>> '{payload,micron}',
            'widthMm', elem #>> '{payload,widthMm}'
          ))
        );
        DELETE FROM public.inventory_ledger_entries
        WHERE id IN (key, 'roll-return:' || scope_key || ':' || roll_line)
          AND COALESCE(applied_stock_kg, 0) = 0;
        CONTINUE;
      END IF;
      PERFORM private.clear_roll_consumption_exception(
        CASE WHEN p_origin = 'production_record' THEN p_record_id ELSE NULL END,
        NULLIF(btrim(COALESCE(p_order_id, record_row.order_id, '')), ''),
        barcode
      );
      INSERT INTO public.inventory_ledger_entries (
        id, entry_kind, scope_key, stage, barcode, line_key, order_id, production_record_id,
        job_name, job_code, qty_kg, consumed_kg, applied_stock_kg, occurred_at,
        print_consumed, print_initial, print_payload, record_consumed, record_initial, record_payload, qty_source
      )
      VALUES (
        key, 'issue', scope_key, stage, barcode, roll_line,
        NULLIF(btrim(COALESCE(p_order_id, record_row.order_id, '')), ''),
        CASE WHEN p_origin = 'production_record' THEN p_record_id ELSE NULL END,
        job_name, job_code, 0, 0, 0, occurred,
        CASE WHEN p_origin = 'print_run' THEN (elem ->> 'consumed')::numeric ELSE NULL END,
        CASE WHEN p_origin = 'print_run' THEN (elem ->> 'initial')::numeric ELSE NULL END,
        CASE WHEN p_origin = 'print_run' THEN elem -> 'payload' ELSE NULL END,
        CASE WHEN p_origin = 'production_record' THEN (elem ->> 'consumed')::numeric ELSE NULL END,
        CASE WHEN p_origin = 'production_record' THEN (elem ->> 'initial')::numeric ELSE NULL END,
        CASE WHEN p_origin = 'production_record' THEN elem -> 'payload' ELSE NULL END,
        p_origin
      )
      ON CONFLICT (id) DO UPDATE
      SET stage = EXCLUDED.stage,
          line_key = EXCLUDED.line_key,
          order_id = COALESCE(EXCLUDED.order_id, public.inventory_ledger_entries.order_id),
          production_record_id = CASE
            WHEN p_origin = 'production_record' THEN EXCLUDED.production_record_id
            ELSE public.inventory_ledger_entries.production_record_id
          END,
          job_name = COALESCE(NULLIF(EXCLUDED.job_name, ''), public.inventory_ledger_entries.job_name),
          job_code = COALESCE(EXCLUDED.job_code, public.inventory_ledger_entries.job_code),
          occurred_at = COALESCE(EXCLUDED.occurred_at, public.inventory_ledger_entries.occurred_at),
          print_consumed = CASE WHEN p_origin = 'print_run' THEN EXCLUDED.print_consumed ELSE public.inventory_ledger_entries.print_consumed END,
          print_initial = CASE WHEN p_origin = 'print_run' THEN EXCLUDED.print_initial ELSE public.inventory_ledger_entries.print_initial END,
          print_payload = CASE WHEN p_origin = 'print_run' THEN EXCLUDED.print_payload ELSE public.inventory_ledger_entries.print_payload END,
          record_consumed = CASE WHEN p_origin = 'production_record' THEN EXCLUDED.record_consumed ELSE public.inventory_ledger_entries.record_consumed END,
          record_initial = CASE WHEN p_origin = 'production_record' THEN EXCLUDED.record_initial ELSE public.inventory_ledger_entries.record_initial END,
          record_payload = CASE WHEN p_origin = 'production_record' THEN EXCLUDED.record_payload ELSE public.inventory_ledger_entries.record_payload END,
          qty_source = p_origin,
          updated_at = pg_catalog.now();
      affected := array_append(affected, key);
    END LOOP;

    IF p_origin = 'print_run' THEN
      FOR existing_id IN
        SELECT issue.id
        FROM public.inventory_ledger_entries AS issue
        WHERE issue.entry_kind = 'issue'
          AND issue.order_id = p_order_id
          AND issue.print_consumed IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(desired) AS item
            WHERE lower(item ->> 'barcode') = lower(issue.barcode)
              AND item ->> 'stage' = 'Printing'
          )
          AND NOT private.roll_barcode_blocked(issue.barcode)
      LOOP
        UPDATE public.inventory_ledger_entries
        SET print_consumed = NULL,
            print_initial = NULL,
            print_payload = NULL,
            qty_source = CASE WHEN record_consumed IS NOT NULL THEN 'production_record' ELSE qty_source END
        WHERE id = existing_id;
        affected := array_append(affected, existing_id);
      END LOOP;
    ELSIF p_origin = 'production_record' THEN
      FOR existing_id IN
        SELECT issue.id
        FROM public.inventory_ledger_entries AS issue
        WHERE issue.entry_kind = 'issue'
          AND issue.production_record_id = p_record_id
          AND issue.record_consumed IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(desired) AS item
            WHERE lower(item ->> 'barcode') = lower(issue.barcode)
          )
          AND NOT private.roll_barcode_blocked(issue.barcode)
      LOOP
        UPDATE public.inventory_ledger_entries
        SET record_consumed = NULL,
            record_initial = NULL,
            record_payload = NULL,
            qty_source = CASE WHEN print_consumed IS NOT NULL THEN 'print_run' ELSE qty_source END
        WHERE id = existing_id;
        affected := array_append(affected, existing_id);
      END LOOP;
      UPDATE public.roll_consumption_exceptions AS ex
      SET status = 'resolved',
          resolved_at = pg_catalog.now(),
          updated_at = pg_catalog.now()
      WHERE ex.production_record_id = p_record_id
        AND ex.status = 'open'
        AND NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(desired) AS item
          WHERE lower(btrim(COALESCE(item ->> 'barcode', ''))) = ex.line_key
        );
    END IF;
  END IF;

  IF affected IS NOT NULL THEN
    FOREACH existing_id IN ARRAY affected LOOP
      PERFORM private.realize_roll_issue(existing_id);
    END LOOP;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', receipt.barcode,
    'barcodeId', receipt.barcode,
    'parentBarcodeId', receipt.parent_barcode,
    'netWeightKg', receipt.qty_kg,
    'availableWeightKg', receipt.qty_kg,
    'grossWeightKg', receipt.qty_kg,
    'filmType', receipt.film_type,
    'micron', receipt.micron,
    'widthMm', receipt.width_mm,
    'itemName', receipt.item_name,
    'itemId', receipt.stock_item_id,
    'orderId', receipt.order_id,
    'jobName', receipt.job_name,
    'stage', receipt.stage,
    'status', 'In Stock (RM)',
    'rollType', 'RAW_MATERIAL',
    'category', 'Raw Material (RM)',
    'unit', 'Kg'
  ) ORDER BY receipt.barcode), '[]'::jsonb)
  INTO balance_rows
  FROM public.inventory_ledger_entries AS receipt
  WHERE receipt.entry_kind = 'balance_receipt'
    AND (
      (p_origin = 'print_run' AND receipt.order_id = p_order_id AND receipt.stage = 'Printing')
      OR (p_origin IN ('production_record', 'production_record_delete') AND receipt.production_record_id = p_record_id)
    );

  RETURN COALESCE(balance_rows, '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION private.sync_job_roll_issues(text, text, text, jsonb) FROM PUBLIC, anon, authenticated;

-- =========================================================================
-- 3. Hide PR-3 R01-R06 'Wastage Allowance' flags from Production Manager
--    via raw-table RLS restriction + role-filtered view
-- =========================================================================

DROP POLICY IF EXISTS production_record_flags_select_authorized ON public.production_record_flags;
DROP POLICY IF EXISTS production_record_flags_select_admin_plant_mgr ON public.production_record_flags;
CREATE POLICY production_record_flags_select_admin_plant_mgr
  ON public.production_record_flags
  FOR SELECT
  TO authenticated
  USING (private.has_role(ARRAY['Admin', 'Plant Manager']));

CREATE OR REPLACE FUNCTION private.visible_production_record_flags(p_flags jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN COALESCE(jsonb_typeof(p_flags), '') <> 'array' THEN '[]'::jsonb
    WHEN private.has_role(ARRAY['Admin', 'Plant Manager']) THEN p_flags
    ELSE COALESCE(
      (
        SELECT jsonb_agg(el.val ORDER BY el.ord)
        FROM jsonb_array_elements(p_flags) WITH ORDINALITY AS el(val, ord)
        WHERE UPPER(COALESCE(el.val ->> 'code', '')) NOT IN ('R01', 'R02', 'R03', 'R04', 'R05', 'R06')
          AND COALESCE(el.val ->> 'category', '') NOT ILIKE '%wastage allowance%'
          AND COALESCE(el.val ->> 'title', '') NOT ILIKE '%allowance%'
          AND COALESCE(el.val ->> 'message', '') NOT ILIKE '%allowance%'
      ),
      '[]'::jsonb
    )
  END;
$$;

REVOKE ALL ON FUNCTION private.visible_production_record_flags(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.visible_production_record_flags(jsonb) TO authenticated;

CREATE OR REPLACE VIEW public.production_record_flags_masked AS
SELECT
  f.record_id,
  f.order_id,
  f.job_code,
  f.job_name,
  CASE
    WHEN private.has_role(ARRAY['Admin', 'Plant Manager']) THEN f.total_rules
    ELSE pg_catalog.jsonb_array_length(v.filtered_flags)
  END AS total_rules,
  CASE
    WHEN private.has_role(ARRAY['Admin', 'Plant Manager']) THEN f.evaluated_count
    ELSE (
      SELECT COUNT(*)::integer
      FROM jsonb_array_elements(v.filtered_flags) AS item(val)
      WHERE COALESCE(item.val ->> 'status', '') <> 'na'
    )
  END AS evaluated_count,
  CASE
    WHEN private.has_role(ARRAY['Admin', 'Plant Manager']) THEN f.passed_count
    ELSE (
      SELECT COUNT(*)::integer
      FROM jsonb_array_elements(v.filtered_flags) AS item(val)
      WHERE COALESCE(item.val ->> 'status', '') = 'pass'
    )
  END AS passed_count,
  CASE
    WHEN private.has_role(ARRAY['Admin', 'Plant Manager']) THEN f.failed_count
    ELSE (
      SELECT COUNT(*)::integer
      FROM jsonb_array_elements(v.filtered_flags) AS item(val)
      WHERE COALESCE(item.val ->> 'status', '') = 'fail'
    )
  END AS failed_count,
  CASE
    WHEN private.has_role(ARRAY['Admin', 'Plant Manager']) THEN f.na_count
    ELSE (
      SELECT COUNT(*)::integer
      FROM jsonb_array_elements(v.filtered_flags) AS item(val)
      WHERE COALESCE(item.val ->> 'status', '') = 'na'
    )
  END AS na_count,
  CASE
    WHEN private.has_role(ARRAY['Admin', 'Plant Manager']) THEN f.is_flagged
    ELSE EXISTS (
      SELECT 1
      FROM jsonb_array_elements(v.filtered_flags) AS item(val)
      WHERE COALESCE(item.val ->> 'status', '') = 'fail'
    )
  END AS is_flagged,
  v.filtered_flags AS flags,
  f.evaluated_at
FROM public.production_record_flags f
CROSS JOIN LATERAL (
  SELECT private.visible_production_record_flags(f.flags) AS filtered_flags
) v
WHERE private.has_role(ARRAY['Admin', 'Plant Manager', 'Production Manager']);

REVOKE ALL ON public.production_record_flags_masked FROM PUBLIC, anon;
GRANT SELECT ON public.production_record_flags_masked TO authenticated;

-- =========================================================================
-- 4. Admin-only write guard for meters_variance_tolerance_pct
-- =========================================================================

INSERT INTO public.system_settings (setting_key, setting_value)
VALUES ('meters_variance_tolerance_pct', '8')
ON CONFLICT (setting_key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.guard_meters_variance_tolerance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_key text;
BEGIN
  v_key := pg_catalog.lower(COALESCE(CASE WHEN TG_OP = 'DELETE' THEN OLD.setting_key ELSE NEW.setting_key END, ''));
  IF v_key <> 'meters_variance_tolerance_pct' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF auth.uid() IS NULL AND current_user NOT IN ('authenticated', 'anon') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF private.has_role(ARRAY['Admin']) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Only an Admin can edit meters variance tolerance settings'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.guard_meters_variance_tolerance() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.guard_meters_variance_tolerance() TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'system_settings_guard_meters_variance_tolerance'
      AND tgrelid = 'public.system_settings'::regclass
  ) THEN
    CREATE TRIGGER system_settings_guard_meters_variance_tolerance
      BEFORE INSERT OR UPDATE OR DELETE ON public.system_settings
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_meters_variance_tolerance();
  END IF;
END $$;

-- =========================================================================
-- 5. Read-only lamination progress view for Lamination Operators (no wastage,
--    no direct SELECT on production_records required)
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
  END AS last_pass_output_kg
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
    SUM(CASE WHEN lr.pass IS DISTINCT FROM 2 THEN COALESCE(lr.output_net_kg, 0) ELSE 0 END) AS l1_kg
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
      WHEN layer_info.layer_cnt = 1 OR (layer_info.printing_mode LIKE '%surface%' AND layer_info.layer_cnt <= 1) THEN 0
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
  AND (
    spec.resolved_passes > 0
    OR COALESCE(runs_agg.l1_kg, 0) > 0
    OR COALESCE(runs_agg.l2_kg, 0) > 0
    OR COALESCE(rec_agg.l1_kg, 0) > 0
    OR COALESCE(rec_agg.l2_kg, 0) > 0
    OR COALESCE(sfg_agg.l1_kg, 0) > 0
    OR COALESCE(sfg_agg.l2_kg, 0) > 0
  );

REVOKE ALL ON public.lamination_order_progress FROM PUBLIC, anon;
GRANT SELECT ON public.lamination_order_progress TO authenticated;
