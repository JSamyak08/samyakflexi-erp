-- Stop re-saves from moving reused balance rolls back to their first order.
--
-- 1. private.realize_roll_issue: when a production record is saved again, the
--    balance-roll upsert (ON CONFLICT (barcode_id) DO UPDATE) used to set the
--    -BAL roll back to 'In Stock (RM)', restore its weight and move it to the
--    first order, even after another order had issued it. Since
--    20261208120000 (inventory_rolls_reject_cross_order_reassign) that move
--    raises 42501, so those records could not be saved at all. The upsert now
--    leaves the roll alone when it belongs to another order, is 'Issued to ...',
--    or has an 'issue' ledger entry of its own. First-time creation and edits by
--    the same order before the roll is issued onward are unchanged.
-- 2. private.trg_production_record_roll_ledger: re-post roll issues only when
--    process_logs -> 'sfgConsumptions' changes (the only part of process_logs
--    sync_job_roll_issues reads), not on every process_logs change such as
--    output-roll specs. The other compared columns are unchanged.
--
-- Bodies are the live production definitions (pg_get_functiondef, 9 Dec 2026)
-- with only the changes above. Owner, SECURITY DEFINER, search_path and
-- grants are unchanged (CREATE OR REPLACE keeps them; the REVOKEs below match
-- production's ACL, postgres only).

CREATE OR REPLACE FUNCTION private.realize_roll_issue(p_id text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_variable
DECLARE
  entry public.inventory_ledger_entries%ROWTYPE;
  chosen_consumed numeric;
  chosen_initial numeric;
  chosen_payload jsonb;
  next_balance numeric;
  outward_kg numeric;
  item_id text;
  hint text;
  film text;
  micron numeric;
  width_mm numeric;
  item_label text;
  parent_barcode text;
  next_bal_code text;
  old_consumed numeric;
  old_applied numeric;
  delta numeric;
  moved numeric;
  existing_parent text;
  parent_status text;
  parent_available numeric;
  blocked boolean;
  issue_status text;
  receipt_id text;
BEGIN
  SELECT * INTO entry FROM public.inventory_ledger_entries WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR entry.entry_kind IS DISTINCT FROM 'issue' THEN
    RETURN;
  END IF;

  IF entry.qty_source = 'print_run' AND entry.print_consumed IS NOT NULL THEN
    chosen_consumed := entry.print_consumed;
    chosen_initial := entry.print_initial;
    chosen_payload := entry.print_payload;
  ELSIF entry.qty_source = 'production_record' AND entry.record_consumed IS NOT NULL THEN
    chosen_consumed := entry.record_consumed;
    chosen_initial := entry.record_initial;
    chosen_payload := entry.record_payload;
  ELSE
    chosen_consumed := COALESCE(entry.record_consumed, entry.print_consumed);
    IF entry.record_consumed IS NOT NULL AND (entry.print_consumed IS NULL OR entry.qty_source = 'production_record') THEN
      chosen_initial := entry.record_initial;
      chosen_payload := entry.record_payload;
    ELSE
      chosen_initial := COALESCE(entry.print_initial, entry.record_initial);
      chosen_payload := COALESCE(entry.print_payload, entry.record_payload);
    END IF;
  END IF;

  old_consumed := COALESCE(entry.consumed_kg, 0);
  old_applied := COALESCE(entry.applied_stock_kg, 0);
  parent_barcode := entry.barcode;
  receipt_id := 'roll-return:' || entry.scope_key || ':' || lower(btrim(parent_barcode));

  IF entry.print_consumed IS NULL AND entry.record_consumed IS NULL OR COALESCE(chosen_consumed, 0) <= 0 THEN
    IF old_applied <> 0 AND entry.stock_item_id IS NOT NULL THEN
      PERFORM private.add_item_stock(entry.stock_item_id, old_applied);
    END IF;
    IF entry.parent_status_before IS NOT NULL AND NOT private.roll_barcode_blocked(parent_barcode) THEN
      UPDATE public.inventory_rolls
      SET available_weight_kg = COALESCE(entry.parent_available_before, available_weight_kg),
          status = entry.parent_status_before
      WHERE lower(btrim(barcode_id)) = lower(btrim(parent_barcode));
    END IF;
    IF entry.balance_barcode IS NOT NULL THEN
      UPDATE public.inventory_rolls
      SET available_weight_kg = 0,
          net_weight_kg = 0,
          status = 'Reversed'
      WHERE lower(btrim(barcode_id)) = lower(btrim(entry.balance_barcode))
        AND NOT private.roll_status_blocked(status);
    END IF;
    DELETE FROM public.inventory_ledger_entries WHERE id IN (entry.id, receipt_id);
    RETURN;
  END IF;

  chosen_consumed := private.round_kg(GREATEST(chosen_consumed, 0));
  chosen_initial := private.round_kg(COALESCE(chosen_initial, chosen_consumed));
  IF chosen_initial < chosen_consumed THEN
    chosen_initial := chosen_consumed;
  END IF;
  next_balance := private.round_kg(GREATEST(chosen_initial - chosen_consumed, 0));
  outward_kg := CASE WHEN next_balance > 0 THEN chosen_initial ELSE chosen_consumed END;
  next_bal_code := CASE WHEN next_balance > 0 THEN parent_barcode || '-BAL' ELSE NULL END;

  film := NULLIF(btrim(COALESCE(chosen_payload ->> 'filmType', entry.film_type, '')), '');
  micron := COALESCE(private.json_number(chosen_payload, 'micron'), entry.micron);
  width_mm := COALESCE(private.json_number(chosen_payload, 'widthMm'), entry.width_mm);
  hint := COALESCE(
    NULLIF(btrim(chosen_payload ->> 'itemId'), ''),
    NULLIF(btrim(chosen_payload ->> 'stockItemId'), ''),
    NULLIF(btrim(chosen_payload ->> 'item_id'), '')
  );
  -- Film, micron, and width are not identifiers. A previous post keeps its item
  -- so an edit adjusts that same stock movement. A new post has to match the
  -- barcode or an explicit item id.
  item_id := private.resolve_roll_stock_item(
    parent_barcode,
    hint,
    NULL,
    NULL,
    NULL,
    CASE WHEN COALESCE(entry.applied_stock_kg, 0) <> 0 THEN entry.stock_item_id ELSE NULL END
  );
  IF item_id IS NULL THEN
    PERFORM private.note_roll_consumption_exception(
      entry.production_record_id,
      entry.order_id,
      parent_barcode,
      hint,
      'Barcode ' || parent_barcode || ' did not match exactly one inventory item, so nothing was posted. Link that barcode to one inventory item, or set an item id that matches one item, then save again.',
      jsonb_build_object(
        'barcode', parent_barcode,
        'itemId', hint,
        'filmType', film,
        'micron', micron,
        'widthMm', width_mm
      )
    );
    IF COALESCE(entry.applied_stock_kg, 0) = 0 THEN
      DELETE FROM public.inventory_ledger_entries WHERE id IN (entry.id, receipt_id);
    END IF;
    RETURN;
  END IF;
  PERFORM private.clear_roll_consumption_exception(entry.production_record_id, entry.order_id, parent_barcode);
  item_label := NULLIF(btrim(COALESCE(
    chosen_payload ->> 'itemName',
    entry.item_name,
    film || ' roll'
  )), '');

  delta := chosen_consumed - old_consumed;
  IF item_id IS NOT NULL AND delta > 0 THEN
    moved := private.add_item_stock(item_id, -delta);
    old_applied := old_applied + (-moved);
  ELSIF item_id IS NOT NULL AND delta < 0 THEN
    moved := LEAST(-delta, old_applied);
    PERFORM private.add_item_stock(item_id, moved);
    old_applied := old_applied - moved;
  ELSIF item_id IS NULL THEN
    old_applied := 0;
  END IF;

  blocked := private.roll_barcode_blocked(parent_barcode);
  IF NOT blocked THEN
    SELECT roll.barcode_id, roll.status, roll.available_weight_kg
      INTO existing_parent, parent_status, parent_available
    FROM public.inventory_rolls AS roll
    WHERE lower(btrim(roll.barcode_id)) = lower(btrim(parent_barcode))
    LIMIT 1;

    IF existing_parent IS NOT NULL THEN
      IF entry.parent_status_before IS NULL THEN
        entry.parent_status_before := parent_status;
        entry.parent_available_before := parent_available;
      END IF;
      issue_status := private.issued_roll_status(COALESCE(chosen_payload ->> 'stage', entry.stage));
      UPDATE public.inventory_rolls
      SET available_weight_kg = 0,
          status = issue_status,
          order_id = COALESCE(NULLIF(entry.order_id, ''), order_id),
          job_name = COALESCE(NULLIF(entry.job_name, ''), job_name)
      WHERE barcode_id = existing_parent;
    END IF;

    IF next_balance > 0 THEN
      INSERT INTO public.inventory_rolls (
        barcode_id, roll_type, item_id, item_name, category, job_name, order_id,
        micron, width_mm, film_type, net_weight_kg, available_weight_kg, gross_weight_kg,
        status, qc_status, location_bay, inward_datetime, metadata
      )
      VALUES (
        next_bal_code,
        'RAW_MATERIAL',
        item_id,
        COALESCE(item_label, film, 'Film') || ' - Remaining Balance Roll',
        'Raw Material (RM)',
        entry.job_name,
        entry.order_id,
        micron,
        width_mm,
        film,
        next_balance,
        next_balance,
        next_balance,
        'In Stock (RM)',
        'Approved',
        'RM Store - Substrate Rolls',
        pg_catalog.now(),
        jsonb_build_object(
          'parentBarcodeId', parent_barcode,
          'orderId', entry.order_id,
          'jobName', entry.job_name,
          'stage', entry.stage,
          'balanceRoll', true
        )
      )
      ON CONFLICT (barcode_id) DO UPDATE
      SET item_id = COALESCE(EXCLUDED.item_id, public.inventory_rolls.item_id),
          item_name = EXCLUDED.item_name,
          film_type = COALESCE(EXCLUDED.film_type, public.inventory_rolls.film_type),
          micron = COALESCE(EXCLUDED.micron, public.inventory_rolls.micron),
          width_mm = COALESCE(EXCLUDED.width_mm, public.inventory_rolls.width_mm),
          net_weight_kg = EXCLUDED.net_weight_kg,
          available_weight_kg = EXCLUDED.available_weight_kg,
          gross_weight_kg = EXCLUDED.gross_weight_kg,
          status = 'In Stock (RM)',
          order_id = COALESCE(EXCLUDED.order_id, public.inventory_rolls.order_id),
          job_name = COALESCE(EXCLUDED.job_name, public.inventory_rolls.job_name),
          metadata = COALESCE(public.inventory_rolls.metadata, '{}'::jsonb) || EXCLUDED.metadata
      WHERE NOT private.roll_status_blocked(public.inventory_rolls.status)
        -- A balance roll that another job has already taken stays where it is:
        -- it is not moved back to this order or put back in stock.
        AND (
          NULLIF(btrim(COALESCE(EXCLUDED.order_id, '')), '') IS NULL
          OR NULLIF(btrim(COALESCE(public.inventory_rolls.order_id, '')), '') IS NULL
          OR lower(btrim(public.inventory_rolls.order_id)) = lower(btrim(EXCLUDED.order_id))
        )
        AND COALESCE(public.inventory_rolls.status, '') NOT ILIKE 'issued to%'
        AND NOT EXISTS (
          SELECT 1
          FROM public.inventory_ledger_entries AS onward
          WHERE onward.entry_kind = 'issue'
            AND lower(btrim(onward.barcode)) = lower(btrim(public.inventory_rolls.barcode_id))
        );
    ELSIF entry.balance_barcode IS NOT NULL OR parent_barcode || '-BAL' IS NOT NULL THEN
      UPDATE public.inventory_rolls
      SET available_weight_kg = 0,
          net_weight_kg = 0,
          status = 'Consumed'
      WHERE lower(btrim(barcode_id)) = lower(btrim(COALESCE(entry.balance_barcode, parent_barcode || '-BAL')))
        AND NOT private.roll_status_blocked(status);
    END IF;
  END IF;

  UPDATE public.inventory_ledger_entries
  SET stock_item_id = item_id,
      qty_kg = outward_kg,
      consumed_kg = chosen_consumed,
      initial_kg = chosen_initial,
      balance_kg = next_balance,
      balance_barcode = next_bal_code,
      applied_stock_kg = old_applied,
      film_type = film,
      micron = micron,
      width_mm = width_mm,
      item_name = item_label,
      stage = COALESCE(NULLIF(chosen_payload ->> 'stage', ''), stage),
      parent_available_before = entry.parent_available_before,
      parent_status_before = entry.parent_status_before,
      updated_at = pg_catalog.now()
  WHERE id = entry.id;

  IF next_balance > 0 THEN
    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, stage, barcode, parent_barcode, balance_barcode,
      stock_item_id, order_id, production_record_id, job_name, job_code,
      qty_kg, consumed_kg, balance_kg, applied_stock_kg,
      film_type, micron, width_mm, item_name, occurred_at, updated_at
    )
    VALUES (
      receipt_id, 'balance_receipt', entry.scope_key, COALESCE(NULLIF(chosen_payload ->> 'stage', ''), entry.stage),
      next_bal_code, entry.barcode, next_bal_code,
      item_id, entry.order_id, entry.production_record_id, entry.job_name, entry.job_code,
      next_balance, 0, next_balance, 0,
      film, micron, width_mm,
      COALESCE(item_label, film, 'Film') || ' - Remaining Balance Roll',
      COALESCE(entry.occurred_at, pg_catalog.now()) + interval '1 second',
      pg_catalog.now()
    )
    ON CONFLICT (id) DO UPDATE
    SET qty_kg = EXCLUDED.qty_kg,
        balance_kg = EXCLUDED.balance_kg,
        barcode = EXCLUDED.barcode,
        stock_item_id = EXCLUDED.stock_item_id,
        order_id = EXCLUDED.order_id,
        production_record_id = EXCLUDED.production_record_id,
        job_name = EXCLUDED.job_name,
        job_code = EXCLUDED.job_code,
        stage = EXCLUDED.stage,
        film_type = EXCLUDED.film_type,
        micron = EXCLUDED.micron,
        width_mm = EXCLUDED.width_mm,
        item_name = EXCLUDED.item_name,
        updated_at = pg_catalog.now();
  ELSE
    DELETE FROM public.inventory_ledger_entries WHERE id = receipt_id;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION private.trg_production_record_roll_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM private.sync_job_roll_issues(OLD.order_id, OLD.id, 'production_record_delete', NULL::jsonb);
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.materials_list IS NOT DISTINCT FROM NEW.materials_list
     AND OLD.input_rolls_list IS NOT DISTINCT FROM NEW.input_rolls_list
     AND (OLD.process_logs -> 'sfgConsumptions') IS NOT DISTINCT FROM (NEW.process_logs -> 'sfgConsumptions')
     AND OLD.sfg_consumptions IS NOT DISTINCT FROM NEW.sfg_consumptions
     AND OLD.order_id IS NOT DISTINCT FROM NEW.order_id
     AND OLD.job_name IS NOT DISTINCT FROM NEW.job_name
     AND OLD.job_code IS NOT DISTINCT FROM NEW.job_code
  THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    PERFORM private.sync_job_roll_issues(
      NEW.order_id,
      NEW.id,
      'production_record',
      to_jsonb(private.record_consumption_line_keys(
        OLD.input_rolls_list,
        OLD.materials_list,
        COALESCE(OLD.sfg_consumptions, OLD.process_logs -> 'sfgConsumptions')
      ))
    );
    RETURN NEW;
  END IF;

  PERFORM private.sync_job_roll_issues(NEW.order_id, NEW.id, 'production_record', NULL::jsonb);
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.realize_roll_issue(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.trg_production_record_roll_ledger() FROM PUBLIC, anon, authenticated, service_role;
