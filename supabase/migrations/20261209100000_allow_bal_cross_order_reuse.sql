-- 20261209100000_allow_bal_cross_order_reuse
--
-- An order may take another order's leftover balance roll (-BAL) from the RM store.
-- #167's inventory_rolls_reject_cross_order_reassign trigger refused every order change on a
-- roll, so order B could not consume order A's in-stock -BAL roll. The move is now allowed only when:
--   * the roll is a raw-material balance roll (barcode ends in -BAL, roll_type RAW_MATERIAL),
--   * it is currently 'In Stock (RM)' with more than 0 kg available, and
--   * it is moved to a named order.
-- Every other order change stays refused as before: issued, consumed or reversed rolls, rolls with
-- no kg, rolls that are not -BAL, and printed/SFG rolls.
-- The allowed move is recorded as an inventory_ledger_entries row of the new kind 'roll_transfer'
-- (from-order, to-order, barcode, kg; applied_stock_kg 0, so item stock does not change) and as an
-- audit_logs row. The normal issue to the new order then posts as usual.
-- The trigger function becomes SECURITY DEFINER so it can write the ledger and audit rows (both
-- tables have row-level security with no INSERT policy for signed-in users). A trigger function
-- cannot be called on its own, so this adds no callable entry point.

ALTER TABLE public.inventory_ledger_entries
  DROP CONSTRAINT inventory_ledger_entries_entry_kind_check,
  ADD CONSTRAINT inventory_ledger_entries_entry_kind_check CHECK ((entry_kind = ANY (ARRAY['issue'::text, 'balance_receipt'::text, 'conversion_issue'::text, 'conversion_receipt'::text, 'conversion_balance'::text, 'roll_transfer'::text])));

CREATE OR REPLACE FUNCTION private.reject_cross_order_roll_reassign()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  moved_kg numeric;
  actor uuid;
  actor_name text;
  actor_role text;
  stamp timestamptz;
BEGIN
  IF TG_OP = 'UPDATE'
     AND btrim(coalesce(OLD.order_id, '')) <> ''
     AND lower(btrim(OLD.order_id)) IS DISTINCT FROM lower(btrim(coalesce(NEW.order_id, '')))
  THEN
    -- A leftover balance roll sitting in the RM store may go to another order.
    -- The move is written to the roll ledger and the audit log.
    IF OLD.barcode_id ~* '-BAL$'
       AND NEW.barcode_id = OLD.barcode_id
       AND COALESCE(OLD.roll_type, '') = 'RAW_MATERIAL'
       AND lower(btrim(COALESCE(OLD.status, ''))) = 'in stock (rm)'
       AND COALESCE(OLD.available_weight_kg, 0) > 0
       AND btrim(coalesce(NEW.order_id, '')) <> ''
    THEN
      moved_kg := private.round_kg(OLD.available_weight_kg);
      stamp := pg_catalog.clock_timestamp();
      actor := auth.uid();
      IF actor IS NOT NULL THEN
        SELECT d.username, d.user_role INTO actor_name, actor_role
        FROM private.directory_for_uid(actor) AS d;
      END IF;

      INSERT INTO public.inventory_ledger_entries (
        id, entry_kind, scope_key, stage, barcode, parent_barcode, stock_item_id,
        order_id, job_name, job_code, qty_kg, consumed_kg, balance_kg, applied_stock_kg,
        parent_status_before, parent_available_before,
        film_type, micron, width_mm, item_name, record_payload, occurred_at, updated_at
      )
      VALUES (
        'roll-transfer:' || lower(btrim(OLD.barcode_id)) || ':' || lower(btrim(OLD.order_id))
          || '>' || lower(btrim(NEW.order_id)) || ':' || to_char(stamp AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS'),
        'roll_transfer',
        'transfer:' || btrim(NEW.order_id),
        COALESCE(NULLIF(btrim(OLD.metadata ->> 'stage'), ''), 'Printing'),
        OLD.barcode_id,
        NULLIF(btrim(COALESCE(OLD.metadata ->> 'parentBarcodeId', '')), ''),
        OLD.item_id,
        btrim(NEW.order_id),
        COALESCE(NULLIF(NEW.job_name, ''), OLD.job_name),
        COALESCE(NULLIF(NEW.job_code, ''), OLD.job_code),
        moved_kg,
        0,
        moved_kg,
        0,
        OLD.status,
        OLD.available_weight_kg,
        OLD.film_type,
        OLD.micron,
        OLD.width_mm,
        OLD.item_name,
        jsonb_build_object(
          'fromOrderId', btrim(OLD.order_id),
          'toOrderId', btrim(NEW.order_id),
          'fromJobName', OLD.job_name,
          'toJobName', NEW.job_name,
          'kg', moved_kg,
          'actorId', actor
        ),
        stamp,
        stamp
      );

      INSERT INTO public.audit_logs (
        id, username, user_role, action_type, module, details, target_id, created_at, actor_id
      ) VALUES (
        'LOG-' || to_char(stamp AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS') || '-'
          || substr(pg_catalog.md5(OLD.barcode_id || stamp::text || pg_catalog.random()::text), 1, 8),
        left(COALESCE(actor_name, 'System'), 200),
        left(COALESCE(actor_role, ''), 80),
        'UPDATE',
        'Inventory',
        left('Balance roll ' || OLD.barcode_id || ' (' || moved_kg || ' kg) moved from order '
          || btrim(OLD.order_id) || ' to order ' || btrim(NEW.order_id) || '.', 4000),
        left(OLD.barcode_id, 200),
        stamp,
        actor
      );
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Roll % belongs to order % and cannot be moved to order %',
      OLD.barcode_id, OLD.order_id, COALESCE(NEW.order_id, '')
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
