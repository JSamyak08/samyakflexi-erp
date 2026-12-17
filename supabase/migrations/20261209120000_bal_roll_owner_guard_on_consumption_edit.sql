-- Guard balance rolls when a creator order edits consumption after reuse,
-- support stock-hold on non-admin partial->full / remove / zero edits,
-- require PR4 caller proof, and align admin correction audit & receipt rules.
--
-- 11a. Full-consumption ELSIF branch in private.realize_roll_issue: require
--      (order_id IS NULL OR matching non-blank order_id) and not Issued so
--      another order's (or same-order later-stage) -BAL roll stays untouched.
-- 11b. Partial-consumption edit guard (before any write):
--      * Skip first posts (COALESCE(entry.consumed_kg, 0) > 0).
--      * Allow when B returned -BAL to 'In Stock (RM)' with no live issue
--        (unless creator order_id is blank -> raised under rule O).
--      * Raise distinct message when A's own later stage holds -BAL (AB), or
--        Print run vs Production record kg disagree on re-sync (AF).
--      * Admin Correct Entry skip requires GUC='on' + pr4_is_admin() + row in
--        private.pr4_active_corrections (txid_current(), record_id) (AJ).
-- AG.  Non-admin partial->full or remove/set-0 when another order B owns or used
--      -BAL: save A's record without moving item stock, touching B's -BAL /
--      -BAL-BAL, restoring parent, or modifying balance_receipt; write 1 AG
--      audit_logs row.
-- AH/AI/AE. When Admin Correct Entry sets bal_reused = true:
--      * Skip updating/inserting -BAL and never mark -BAL Consumed (ELSIF NOT
--        bal_reused).
--      * Keep entry's existing balance_kg / balance_barcode and leave the
--        existing balance_receipt row untouched (no INSERT/UPDATE/DELETE).
--      * Write BOTH 1 production_record_corrections row and 1 audit_logs row
--        naming record, parent roll, -BAL, order that used it, old/new kg, and
--        'BAL roll already used by <B>; balance receipt skipped'.
--
-- AZ/BK. Keep booked kg as inventory_ledger_entries.consumed_kg (= applied_stock_kg)
--        and store hold state separately (stock_held, held_kg, held_requested_kg,
--        held_by_order) so reports, wastage %, costing and roll totals never
--        exceed parent roll weight while hold re-syncs remain idempotent.
-- BL.    While A is in a hold and B still owns/holds -BAL, any non-admin change
--        to A's kg (including returning to original) raises 42501 ('used by order').
--        Once B returns -BAL first (G3), changing A's kg back to 40 saves cleanly.
-- BA.    Guard private.stamp_balance_roll_length() so A's balance_receipt upsert
--        never rewrites length_meters on a -BAL owned/issued/held by another order.
-- BB.    Non-admin partial->full or remove/0 when A's own later stage used -BAL
--        raises 42501; Admin Correct Entry keeps receipt, -BAL, and stock un-doubled.
-- BC/AP. On first post when -BAL already belongs to another order, skip A's
--        balance_receipt insert while keeping issue.balance_barcode pointing at -BAL.
--
-- Prerequisite migrations (must already be in supabase_migrations.schema_migrations):
--   20261204100000_pr4_entry_locking_and_cascade_corrections
--   20261209090000_stop_bal_roll_rehome
--   20261209100000_allow_bal_cross_order_reuse

ALTER TABLE public.inventory_ledger_entries
  ADD COLUMN IF NOT EXISTS stock_held boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS held_kg numeric,
  ADD COLUMN IF NOT EXISTS held_requested_kg numeric,
  ADD COLUMN IF NOT EXISTS held_by_order text,
  ADD COLUMN IF NOT EXISTS resolved_hold_requested_kg numeric;

CREATE TABLE IF NOT EXISTS private.pr4_active_corrections (
  txid bigint NOT NULL,
  record_id text NOT NULL,
  PRIMARY KEY (txid, record_id)
);
REVOKE ALL ON TABLE private.pr4_active_corrections FROM PUBLIC, anon, authenticated;

DO $guard$
BEGIN
  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NULL THEN
    RAISE EXCEPTION 'supabase_migrations.schema_migrations not found; apply 20261204100000, 20261209090000, and 20261209100000 first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261204100000')
     OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261209090000')
     OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261209100000')
  THEN
    RAISE EXCEPTION 'Apply 20261204100000_pr4_entry_locking_and_cascade_corrections, 20261209090000_stop_bal_roll_rehome, and 20261209100000_allow_bal_cross_order_reuse before 20261209120000_bal_roll_owner_guard_on_consumption_edit';
  END IF;
END
$guard$;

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
  old_held boolean := false;
  old_held_requested numeric;
  stock_base numeric;
  held_delta numeric;
  next_held_kg numeric := NULL;
  next_held_requested numeric := NULL;
  next_held_by_order text := NULL;
  is_first_post boolean := false;
  hold_stock_for_admin boolean := false;
  next_held boolean := false;
  delta numeric;
  moved numeric;
  existing_parent text;
  parent_status text;
  parent_available numeric;
  blocked boolean;
  issue_status text;
  receipt_id text;
  bal_code text;
  bal_roll public.inventory_rolls%ROWTYPE;
  bal_roll_found boolean := false;
  bal_other_issue_order text;
  bal_same_order_issue boolean := false;
  bal_blank_order_issue boolean := false;
  bal_other_roll_owner text;
  bal_other_transfer_order text;
  bal_other_order text;
  bal_roll_in_stock_rm boolean := false;
  bal_roll_status_held boolean := false;
  bal_used_by_same_order boolean := false;
  bal_held_by_other boolean := false;
  bal_any_protected boolean := false;
  bal_partial_blocked boolean := false;
  bal_reused boolean := false;
  skip_receipt_insert boolean := false;
  is_admin_correction boolean := false;
  ag_actor uuid;
  ag_actor_name text;
  ag_actor_role text;
  ag_stamp timestamptz;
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
  old_held := COALESCE(entry.stock_held, false);
  old_held_requested := COALESCE(entry.held_requested_kg, entry.consumed_kg, 0);
  stock_base := CASE WHEN old_held THEN old_applied ELSE old_consumed END;
  is_first_post := (
    old_consumed <= 0
    AND old_applied <= 0
    AND NOT old_held
    AND NULLIF(btrim(COALESCE(entry.balance_barcode, '')), '') IS NULL
    AND entry.parent_status_before IS NULL
  );
  parent_barcode := entry.barcode;
  receipt_id := 'roll-return:' || entry.scope_key || ':' || lower(btrim(parent_barcode));
  bal_code := COALESCE(NULLIF(btrim(COALESCE(entry.balance_barcode, '')), ''), parent_barcode || '-BAL');

  is_admin_correction := (
    pg_catalog.current_setting('samyakflexi.admin_correction', true) = 'on'
    AND private.pr4_is_admin()
    AND entry.production_record_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM private.pr4_active_corrections AS ac
      WHERE ac.txid = pg_catalog.txid_current()
        AND ac.record_id = entry.production_record_id
    )
  );

  SELECT * INTO bal_roll
  FROM public.inventory_rolls AS r
  WHERE lower(btrim(r.barcode_id)) = lower(btrim(bal_code))
  LIMIT 1;
  bal_roll_found := FOUND;

  IF bal_roll_found THEN
    bal_roll_in_stock_rm := (lower(btrim(COALESCE(bal_roll.status, ''))) = 'in stock (rm)');
    bal_roll_status_held := (
      private.roll_status_blocked(bal_roll.status)
      OR lower(btrim(COALESCE(bal_roll.status, ''))) = 'issued'
      OR COALESCE(bal_roll.status, '') ILIKE 'issued to%'
    );
    IF NULLIF(btrim(COALESCE(bal_roll.order_id, '')), '') IS NOT NULL
       AND (
         NULLIF(btrim(COALESCE(entry.order_id, '')), '') IS NULL
         OR lower(btrim(bal_roll.order_id)) IS DISTINCT FROM lower(btrim(entry.order_id))
       )
    THEN
      bal_other_roll_owner := btrim(bal_roll.order_id);
    END IF;
  END IF;

  SELECT NULLIF(btrim(COALESCE(onward.order_id, '')), '')
    INTO bal_other_issue_order
  FROM public.inventory_ledger_entries AS onward
  WHERE lower(btrim(onward.barcode)) = lower(btrim(bal_code))
    AND onward.entry_kind = 'issue'
    AND NULLIF(btrim(COALESCE(onward.order_id, '')), '') IS NOT NULL
    AND (
      NULLIF(btrim(COALESCE(entry.order_id, '')), '') IS NULL
      OR lower(btrim(onward.order_id)) IS DISTINCT FROM lower(btrim(entry.order_id))
    )
  ORDER BY onward.occurred_at DESC NULLS LAST, onward.id DESC
  LIMIT 1;

  bal_same_order_issue := (
    NULLIF(btrim(COALESCE(entry.order_id, '')), '') IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.inventory_ledger_entries AS onward
      WHERE lower(btrim(onward.barcode)) = lower(btrim(bal_code))
        AND onward.entry_kind = 'issue'
        AND NULLIF(btrim(COALESCE(onward.order_id, '')), '') IS NOT NULL
        AND lower(btrim(onward.order_id)) = lower(btrim(entry.order_id))
    )
  );

  bal_blank_order_issue := EXISTS (
    SELECT 1
    FROM public.inventory_ledger_entries AS onward
    WHERE lower(btrim(onward.barcode)) = lower(btrim(bal_code))
      AND onward.entry_kind = 'issue'
      AND NULLIF(btrim(COALESCE(onward.order_id, '')), '') IS NULL
  );

  SELECT NULLIF(btrim(COALESCE(onward.order_id, '')), '')
    INTO bal_other_transfer_order
  FROM public.inventory_ledger_entries AS onward
  WHERE lower(btrim(onward.barcode)) = lower(btrim(bal_code))
    AND onward.entry_kind = 'roll_transfer'
    AND NULLIF(btrim(COALESCE(onward.order_id, '')), '') IS NOT NULL
    AND (
      NULLIF(btrim(COALESCE(entry.order_id, '')), '') IS NULL
      OR lower(btrim(onward.order_id)) IS DISTINCT FROM lower(btrim(entry.order_id))
    )
    AND NOT (
      bal_roll_found
      AND bal_roll_in_stock_rm
      AND NOT bal_same_order_issue
      AND NOT bal_blank_order_issue
      AND bal_other_issue_order IS NULL
      AND NULLIF(btrim(COALESCE(entry.order_id, '')), '') IS NOT NULL
      AND lower(btrim(COALESCE(bal_roll.order_id, ''))) = lower(btrim(entry.order_id))
    )
  ORDER BY onward.occurred_at DESC NULLS LAST, onward.id DESC
  LIMIT 1;

  bal_other_order := COALESCE(bal_other_issue_order, bal_other_roll_owner, bal_other_transfer_order);
  bal_held_by_other := (
    bal_other_issue_order IS NOT NULL
    OR bal_other_roll_owner IS NOT NULL
    OR (bal_other_transfer_order IS NOT NULL AND NOT (
      bal_roll_found
      AND bal_roll_in_stock_rm
      AND bal_other_roll_owner IS NULL
      AND NULLIF(btrim(COALESCE(entry.order_id, '')), '') IS NOT NULL
    ))
  );
  bal_used_by_same_order := (
    bal_same_order_issue
    OR (
      NULLIF(btrim(COALESCE(entry.order_id, '')), '') IS NOT NULL
      AND bal_other_roll_owner IS NULL
      AND bal_roll_status_held
    )
  );
  bal_any_protected := (
    bal_held_by_other
    OR bal_used_by_same_order
    OR bal_roll_status_held
    OR bal_blank_order_issue
  );
  bal_partial_blocked := (
    bal_used_by_same_order
    OR bal_other_issue_order IS NOT NULL
    OR bal_roll_status_held
    OR bal_blank_order_issue
    OR (bal_other_roll_owner IS NOT NULL AND NOT bal_roll_in_stock_rm)
    OR (bal_other_transfer_order IS NOT NULL AND NOT (bal_roll_found AND bal_roll_in_stock_rm))
  );

  -- AF: Print run vs production record kg mismatch keeps raising on re-sync
  IF NOT is_admin_correction
     AND bal_any_protected
     AND entry.qty_source = 'print_run'
     AND entry.print_consumed IS NOT NULL
     AND entry.record_consumed IS NOT NULL
     AND private.round_kg(entry.print_consumed) IS DISTINCT FROM private.round_kg(entry.record_consumed)
  THEN
    RAISE EXCEPTION 'Print run (% kg) and production record (% kg) disagree on roll %; align both before saving or use Admin Correct Entry.',
      private.round_kg(entry.print_consumed), private.round_kg(entry.record_consumed), parent_barcode
      USING ERRCODE = '42501';
  END IF;

  IF entry.print_consumed IS NULL AND entry.record_consumed IS NULL OR COALESCE(chosen_consumed, 0) <= 0 THEN
    -- AZ idempotency + CA clear hold once B has returned -BAL to In Stock (RM)
    IF old_held AND COALESCE(private.round_kg(old_held_requested), 0) <= 0 THEN
      IF NOT bal_partial_blocked AND bal_roll_found AND bal_roll_in_stock_rm THEN
        UPDATE public.inventory_ledger_entries
        SET stock_held = false,
            held_kg = NULL,
            held_requested_kg = NULL,
            held_by_order = NULL,
            resolved_hold_requested_kg = COALESCE(private.round_kg(old_held_requested), 0),
            updated_at = pg_catalog.now()
        WHERE id = entry.id;
      END IF;
      RETURN;
    END IF;
    -- CH(2): Unchanged <=0 / remove re-save after CA already cleared the hold must not re-hold or write a new audit row
    IF NOT is_admin_correction
       AND NOT old_held
       AND entry.resolved_hold_requested_kg IS NOT NULL
       AND entry.resolved_hold_requested_kg <= 0
       AND NOT bal_partial_blocked
       AND bal_roll_found
       AND bal_roll_in_stock_rm
    THEN
      RETURN;
    END IF;

    -- BL: While A is in a hold and B still owns or holds -BAL, any non-admin change to A's kg must raise 42501
    IF old_held AND NOT is_admin_correction AND NOT is_first_post
       AND (bal_partial_blocked OR (bal_held_by_other AND bal_other_transfer_order IS NULL AND bal_other_roll_owner IS NOT NULL))
    THEN
      IF bal_used_by_same_order THEN
        RAISE EXCEPTION 'Balance roll % was already used by a later stage of this order; use Admin Correct Entry to change this consumption.',
          bal_code
          USING ERRCODE = '42501';
      ELSIF bal_other_order IS NOT NULL THEN
        RAISE EXCEPTION 'Balance roll % was already used by order %; use Admin Correct Entry to change this consumption.',
          bal_code, bal_other_order
          USING ERRCODE = '42501';
      ELSIF bal_roll_status_held THEN
        RAISE EXCEPTION 'Balance roll % is marked %; use Admin Correct Entry to change this consumption.',
          bal_code, NULLIF(btrim(COALESCE(bal_roll.status, '')), '')
          USING ERRCODE = '42501';
      ELSE
        RAISE EXCEPTION 'Balance roll % was already used by another order; use Admin Correct Entry to change this consumption.',
          bal_code
          USING ERRCODE = '42501';
      END IF;
    END IF;

    -- BB: Non-admin remove/zero when same order's later stage already used -BAL must raise
    IF NOT is_admin_correction AND NOT is_first_post AND bal_used_by_same_order THEN
      RAISE EXCEPTION 'Balance roll % was already used by a later stage of this order; use Admin Correct Entry to change this consumption.',
        bal_code
        USING ERRCODE = '42501';
    END IF;

    -- AG & BK: Non-admin remove/zero when another order owns or used -BAL keeps booked consumed_kg,
    -- stores held_kg + held_by_order, leaves stock/parent/B roll/balance_receipt untouched
    IF NOT is_admin_correction AND NOT is_first_post AND NOT old_held AND bal_held_by_other THEN
      held_delta := private.round_kg(ABS(0 - old_applied));
      UPDATE public.inventory_ledger_entries
      SET consumed_kg = old_applied,
          applied_stock_kg = old_applied,
          stock_held = true,
          held_kg = held_delta,
          held_requested_kg = 0,
          held_by_order = COALESCE(bal_other_order, 'another order'),
          resolved_hold_requested_kg = NULL,
          updated_at = pg_catalog.now()
      WHERE id = entry.id;

      ag_stamp := pg_catalog.clock_timestamp();
      ag_actor := auth.uid();
      IF ag_actor IS NOT NULL THEN
        SELECT d.username, d.user_role INTO ag_actor_name, ag_actor_role
        FROM private.directory_for_uid(ag_actor) AS d;
      END IF;
      INSERT INTO public.audit_logs (
        id, username, user_role, action_type, module, details, target_id, created_at, actor_id
      ) VALUES (
        'LOG-' || to_char(ag_stamp AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS') || '-'
          || substr(pg_catalog.md5(parent_barcode || ag_stamp::text || pg_catalog.random()::text), 1, 8),
        left(COALESCE(ag_actor_name, 'System'), 200),
        left(COALESCE(ag_actor_role, ''), 80),
        'UPDATE',
        'Inventory',
        left(pg_catalog.format(
          'Stock held on production record %s for parent roll %s (balance roll %s, %s -> %s kg) because %s already used the balance.',
          COALESCE(entry.production_record_id, entry.order_id, entry.id),
          parent_barcode,
          bal_code,
          stock_base,
          COALESCE(private.round_kg(chosen_consumed), 0),
          COALESCE(bal_other_order, 'another order')
        ), 4000),
        left(COALESCE(entry.production_record_id, parent_barcode), 200),
        ag_stamp,
        ag_actor
      );
      RETURN;
    END IF;

    IF is_admin_correction AND bal_any_protected THEN
      bal_reused := true;
    END IF;

    IF old_applied <> 0 AND entry.stock_item_id IS NOT NULL THEN
      PERFORM private.add_item_stock(entry.stock_item_id, old_applied);
    END IF;
    IF entry.parent_status_before IS NOT NULL AND NOT private.roll_barcode_blocked(parent_barcode) THEN
      UPDATE public.inventory_rolls
      SET available_weight_kg = COALESCE(entry.parent_available_before, available_weight_kg),
          status = entry.parent_status_before
      WHERE lower(btrim(barcode_id)) = lower(btrim(parent_barcode));
    END IF;
    IF entry.balance_barcode IS NOT NULL AND NOT bal_reused THEN
      UPDATE public.inventory_rolls
      SET available_weight_kg = 0,
          net_weight_kg = 0,
          status = 'Reversed'
      WHERE lower(btrim(barcode_id)) = lower(btrim(entry.balance_barcode))
        AND NOT private.roll_status_blocked(status)
        AND lower(btrim(COALESCE(status, ''))) <> 'issued'
        AND COALESCE(status, '') NOT ILIKE 'issued to%'
        AND (
          NULLIF(btrim(COALESCE(order_id, '')), '') IS NULL
          OR (
            NULLIF(btrim(COALESCE(entry.order_id, '')), '') IS NOT NULL
            AND lower(btrim(order_id)) = lower(btrim(entry.order_id))
          )
        );
    END IF;
    IF NOT bal_reused AND NOT skip_receipt_insert THEN
      DELETE FROM public.inventory_ledger_entries WHERE id IN (entry.id, receipt_id);
    ELSE
      DELETE FROM public.inventory_ledger_entries WHERE id = entry.id;
    END IF;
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

  IF is_first_post THEN
    -- BC/AP: On first post when -BAL already belongs to another order or is held, keep A issue.balance_barcode at -BAL without inserting balance_receipt
    IF bal_any_protected THEN
      bal_reused := true;
    END IF;
  ELSIF old_held
     AND chosen_consumed IS NOT DISTINCT FROM private.round_kg(old_held_requested)
  THEN
    IF NOT bal_partial_blocked AND bal_roll_found AND bal_roll_in_stock_rm THEN
      -- CA: Once B returned -BAL to In Stock (RM) with no live issue, clear stale hold metadata while preserving booked kg
      UPDATE public.inventory_ledger_entries
      SET initial_kg = chosen_initial,
          stock_held = false,
          held_kg = NULL,
          held_requested_kg = NULL,
          held_by_order = NULL,
          resolved_hold_requested_kg = chosen_consumed,
          updated_at = pg_catalog.now()
      WHERE id = entry.id;
    ELSIF chosen_initial IS DISTINCT FROM COALESCE(entry.initial_kg, chosen_initial) THEN
      -- CB (M6): Updating only parent initial_kg while held (consumed_kg unchanged) saves without raising BL or moving stock
      UPDATE public.inventory_ledger_entries
      SET initial_kg = chosen_initial,
          updated_at = pg_catalog.now()
      WHERE id = entry.id;
    END IF;
    -- AZ: Idempotent re-save while in an active stock hold writes no duplicate audit row and keeps stock/receipt untouched
    RETURN;
  ELSIF NOT old_held
     AND NOT is_admin_correction
     AND entry.resolved_hold_requested_kg IS NOT NULL
     AND chosen_consumed IS NOT DISTINCT FROM private.round_kg(entry.resolved_hold_requested_kg)
     AND NOT bal_partial_blocked
     AND bal_roll_found
     AND bal_roll_in_stock_rm
  THEN
    -- CH(2): Unchanged re-save after CA cleared the hold keeps booked kg & does not re-hold or write a new audit row
    IF chosen_initial IS DISTINCT FROM COALESCE(entry.initial_kg, chosen_initial) THEN
      UPDATE public.inventory_ledger_entries
      SET initial_kg = chosen_initial,
          updated_at = pg_catalog.now()
      WHERE id = entry.id;
    END IF;
    RETURN;
  ELSIF old_held
     AND NOT is_admin_correction
     AND chosen_consumed IS DISTINCT FROM private.round_kg(old_held_requested)
     AND (bal_partial_blocked OR (bal_held_by_other AND bal_other_transfer_order IS NULL AND bal_other_roll_owner IS NOT NULL))
  THEN
    -- BL: When A is in a hold and B still owns or holds -BAL, any non-admin change to A's kg must raise 42501
    IF bal_used_by_same_order THEN
      RAISE EXCEPTION 'Balance roll % was already used by a later stage of this order; use Admin Correct Entry to change this consumption.',
        bal_code
        USING ERRCODE = '42501';
    ELSIF bal_other_order IS NOT NULL THEN
      RAISE EXCEPTION 'Balance roll % was already used by order %; use Admin Correct Entry to change this consumption.',
        bal_code, bal_other_order
        USING ERRCODE = '42501';
    ELSIF bal_roll_status_held THEN
      RAISE EXCEPTION 'Balance roll % is marked %; use Admin Correct Entry to change this consumption.',
        bal_code, NULLIF(btrim(COALESCE(bal_roll.status, '')), '')
        USING ERRCODE = '42501';
    ELSE
      RAISE EXCEPTION 'Balance roll % was already used by another order; use Admin Correct Entry to change this consumption.',
        bal_code
        USING ERRCODE = '42501';
    END IF;
  ELSIF chosen_consumed IS DISTINCT FROM stock_base
     OR chosen_initial IS DISTINCT FROM COALESCE(entry.initial_kg, chosen_initial)
     OR old_held
  THEN
    IF next_balance <= 0 THEN
      -- BB: Non-admin partial->full when own later stage already used -BAL raises 42501
      IF NOT is_admin_correction AND bal_used_by_same_order THEN
        RAISE EXCEPTION 'Balance roll % was already used by a later stage of this order; use Admin Correct Entry to change this consumption.',
          bal_code
          USING ERRCODE = '42501';
      END IF;
      -- AG & BK: Non-admin partial->full when another order owns or used -BAL keeps booked consumed_kg,
      -- stores held_kg + held_by_order, and leaves stock & B roll/receipt untouched.
      -- CZ: When held_delta = 0 (e.g., input roll removed while barcoded materials line kept same kg with no initial),
      -- leave the ledger row untouched without creating a 0 kg hold or audit row.
      IF NOT is_admin_correction AND bal_held_by_other THEN
        held_delta := private.round_kg(ABS(chosen_consumed - old_applied));
        IF held_delta = 0 THEN
          IF old_held THEN
            UPDATE public.inventory_ledger_entries
            SET stock_held = false,
                held_kg = NULL,
                held_requested_kg = NULL,
                held_by_order = NULL,
                resolved_hold_requested_kg = chosen_consumed,
                updated_at = pg_catalog.now()
            WHERE id = entry.id;
          END IF;
          RETURN;
        END IF;
        UPDATE public.inventory_ledger_entries
        SET consumed_kg = old_applied,
            initial_kg = chosen_initial,
            applied_stock_kg = old_applied,
            stock_held = true,
            held_kg = held_delta,
            held_requested_kg = chosen_consumed,
            held_by_order = COALESCE(bal_other_order, 'another order'),
            resolved_hold_requested_kg = NULL,
            updated_at = pg_catalog.now()
        WHERE id = entry.id;

        ag_stamp := pg_catalog.clock_timestamp();
        ag_actor := auth.uid();
        IF ag_actor IS NOT NULL THEN
          SELECT d.username, d.user_role INTO ag_actor_name, ag_actor_role
          FROM private.directory_for_uid(ag_actor) AS d;
        END IF;
        INSERT INTO public.audit_logs (
          id, username, user_role, action_type, module, details, target_id, created_at, actor_id
        ) VALUES (
          'LOG-' || to_char(ag_stamp AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS') || '-'
            || substr(pg_catalog.md5(parent_barcode || ag_stamp::text || pg_catalog.random()::text), 1, 8),
          left(COALESCE(ag_actor_name, 'System'), 200),
          left(COALESCE(ag_actor_role, ''), 80),
          'UPDATE',
          'Inventory',
          left(pg_catalog.format(
            'Stock held on production record %s for parent roll %s (balance roll %s, %s -> %s kg) because %s already used the balance.',
            COALESCE(entry.production_record_id, entry.order_id, entry.id),
            parent_barcode,
            bal_code,
            stock_base,
            chosen_consumed,
            COALESCE(bal_other_order, 'another order')
          ), 4000),
          left(COALESCE(entry.production_record_id, parent_barcode), 200),
          ag_stamp,
          ag_actor
        );
        RETURN;
      ELSIF NOT is_admin_correction AND bal_roll_status_held THEN
        RAISE EXCEPTION 'Balance roll % is marked %; use Admin Correct Entry to change this consumption.',
          bal_code, NULLIF(btrim(COALESCE(bal_roll.status, '')), '')
          USING ERRCODE = '42501';
      ELSIF is_admin_correction AND bal_any_protected THEN
        -- BB/AI: Admin partial->full keeps receipt & -BAL untouched and holds extra stock so already-used -BAL is not double-booked
        next_held_kg := private.round_kg(ABS(chosen_consumed - old_applied));
        IF next_held_kg = 0 THEN
          IF old_held THEN
            UPDATE public.inventory_ledger_entries
            SET stock_held = false,
                held_kg = NULL,
                held_requested_kg = NULL,
                held_by_order = NULL,
                resolved_hold_requested_kg = chosen_consumed,
                updated_at = pg_catalog.now()
            WHERE id = entry.id;
          END IF;
          RETURN;
        END IF;
        bal_reused := true;
        hold_stock_for_admin := true;
        next_held_requested := chosen_consumed;
        next_held_by_order := COALESCE(bal_other_order, entry.order_id, 'later stage');
      END IF;
    ELSE
      -- Partial->partial edit (next_balance > 0)
      -- AZ (G3 after B returned) or Admin edit: allow once bal_partial_blocked is false
      IF bal_partial_blocked THEN
        IF is_admin_correction THEN
          bal_reused := true;
        ELSIF bal_used_by_same_order THEN
          RAISE EXCEPTION 'Balance roll % was already used by a later stage of this order; use Admin Correct Entry to change this consumption.',
            next_bal_code
            USING ERRCODE = '42501';
        ELSIF bal_other_order IS NOT NULL THEN
          RAISE EXCEPTION 'Balance roll % was already used by order %; use Admin Correct Entry to change this consumption.',
            next_bal_code, bal_other_order
            USING ERRCODE = '42501';
        ELSIF bal_roll_status_held THEN
          RAISE EXCEPTION 'Balance roll % is marked %; use Admin Correct Entry to change this consumption.',
            next_bal_code, NULLIF(btrim(COALESCE(bal_roll.status, '')), '')
            USING ERRCODE = '42501';
        ELSE
          RAISE EXCEPTION 'Balance roll % was already used by another order; use Admin Correct Entry to change this consumption.',
            next_bal_code
            USING ERRCODE = '42501';
        END IF;
      END IF;
      -- CE (R1b): If A's first save skipped inserting balance_receipt because B owns -BAL, keep it skipped on A's later kg edit while B still owns -BAL
      IF NOT is_admin_correction
         AND NOT bal_partial_blocked
         AND bal_other_roll_owner IS NOT NULL
         AND NOT EXISTS (
           SELECT 1
           FROM public.inventory_ledger_entries AS existing_rec
           WHERE existing_rec.id = receipt_id
         )
      THEN
        skip_receipt_insert := true;
      END IF;
    END IF;
  END IF;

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

  IF hold_stock_for_admin THEN
    delta := 0;
    next_held := true;
  ELSE
    delta := chosen_consumed - stock_base;
    next_held := false;
  END IF;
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

    IF next_balance > 0 AND NOT bal_reused AND NOT skip_receipt_insert THEN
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
          NULLIF(btrim(COALESCE(public.inventory_rolls.order_id, '')), '') IS NULL
          OR (
            NULLIF(btrim(COALESCE(EXCLUDED.order_id, '')), '') IS NOT NULL
            AND lower(btrim(public.inventory_rolls.order_id)) = lower(btrim(EXCLUDED.order_id))
          )
        )
        AND lower(btrim(COALESCE(public.inventory_rolls.status, ''))) <> 'issued'
        AND COALESCE(public.inventory_rolls.status, '') NOT ILIKE 'issued to%'
        AND NOT EXISTS (
          SELECT 1
          FROM public.inventory_ledger_entries AS onward
          WHERE onward.entry_kind = 'issue'
            AND lower(btrim(onward.barcode)) = lower(btrim(public.inventory_rolls.barcode_id))
        );
    ELSIF NOT bal_reused AND (entry.balance_barcode IS NOT NULL OR parent_barcode || '-BAL' IS NOT NULL) THEN
      UPDATE public.inventory_rolls
      SET available_weight_kg = 0,
          net_weight_kg = 0,
          status = 'Consumed'
      WHERE lower(btrim(barcode_id)) = lower(btrim(COALESCE(entry.balance_barcode, parent_barcode || '-BAL')))
        AND NOT private.roll_status_blocked(status)
        AND lower(btrim(COALESCE(status, ''))) <> 'issued'
        AND COALESCE(status, '') NOT ILIKE 'issued to%'
        AND (
          NULLIF(btrim(COALESCE(order_id, '')), '') IS NULL
          OR (
            NULLIF(btrim(COALESCE(entry.order_id, '')), '') IS NOT NULL
            AND lower(btrim(order_id)) = lower(btrim(entry.order_id))
          )
        );
    END IF;
  END IF;

  UPDATE public.inventory_ledger_entries
  SET stock_item_id = item_id,
      qty_kg = CASE WHEN bal_reused AND NOT is_first_post THEN qty_kg ELSE outward_kg END,
      consumed_kg = CASE WHEN hold_stock_for_admin THEN old_applied ELSE chosen_consumed END,
      initial_kg = chosen_initial,
      balance_kg = CASE WHEN bal_reused AND NOT is_first_post THEN balance_kg ELSE next_balance END,
      balance_barcode = CASE WHEN bal_reused THEN COALESCE(NULLIF(btrim(COALESCE(balance_barcode, '')), ''), next_bal_code) ELSE next_bal_code END,
      applied_stock_kg = old_applied,
      stock_held = next_held,
      held_kg = CASE WHEN next_held THEN next_held_kg ELSE NULL END,
      held_requested_kg = CASE WHEN next_held THEN next_held_requested ELSE NULL END,
      held_by_order = CASE WHEN next_held THEN next_held_by_order ELSE NULL END,
      resolved_hold_requested_kg = NULL,
      film_type = film,
      micron = micron,
      width_mm = width_mm,
      item_name = item_label,
      stage = COALESCE(NULLIF(chosen_payload ->> 'stage', ''), stage),
      parent_available_before = entry.parent_available_before,
      parent_status_before = entry.parent_status_before,
      updated_at = pg_catalog.now()
  WHERE id = entry.id;

  IF NOT bal_reused AND NOT skip_receipt_insert THEN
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
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION private.pr4_correct_production_record(
  p_record_id text,
  p_patch jsonb,
  p_reason text,
  p_apply boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_variable
DECLARE
  v_uid uuid := auth.uid();
  v_actor_name text := 'Admin';
  v_actor_role text := 'Admin';
  v_rec public.production_records%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_has_order boolean := false;
  v_blocks text[] := ARRAY[]::text[];
  v_field_changes jsonb := '[]'::jsonb;
  v_derived_changes jsonb := '[]'::jsonb;
  v_roll_changes jsonb := '[]'::jsonb;
  v_downstream jsonb := '[]'::jsonb;
  v_process jsonb;
  v_input_rolls jsonb;
  v_output_rolls jsonb;
  v_materials jsonb;
  v_order_details jsonb;
  v_order_inputs jsonb;
  v_patch jsonb := COALESCE(p_patch, '{}'::jsonb);
  v_reason text := btrim(COALESCE(p_reason, ''));

  -- Working scalar fields (initialized from existing record)
  v_qty_print numeric;
  v_qty_l1 numeric;
  v_qty_l2 numeric;
  v_qty_slit numeric;
  v_qty_pouch numeric;
  v_qty_pouch_pcs numeric;
  v_qty_dispatch numeric;
  v_m_print numeric;
  v_m_l1 numeric;
  v_m_l2 numeric;
  v_m_slit numeric;
  v_m_pouch numeric;
  v_wm_print numeric;
  v_wm_l1 numeric;
  v_wm_l2 numeric;
  v_wm_slit numeric;
  v_wm_pouch numeric;
  v_w_print_plain numeric;
  v_w_print numeric;
  v_w_lam_plain_l1 numeric;
  v_w_lam_plain_l2 numeric;
  v_w_printed numeric;
  v_w_laminate numeric;
  v_w_trim numeric;
  v_w_pouch numeric;
  v_adh_l1 numeric;
  v_adh_l2 numeric;
  v_core_kg numeric;
  v_zip_kg numeric;
  v_zip_m numeric;
  v_ink_gsm numeric;
  v_adh_gsm_l1 numeric;
  v_adh_gsm_l2 numeric;
  v_notes text;

  -- Old vs new derived totals
  v_old_total_waste numeric;
  v_new_total_waste numeric;
  v_old_net numeric;
  v_new_net numeric;
  v_old_gross numeric;
  v_new_gross numeric;
  v_old_waste_pct numeric;
  v_new_waste_pct numeric;
  v_new_dispatch_waste_pct numeric;
  v_extra_slit_setting numeric := 0;
  v_extra_excess_film numeric := 0;

  -- Spec map loop record
  v_spec record;
  v_old_num numeric;
  v_new_num numeric;

  -- Roll correction iteration vars
  v_rc jsonb;
  v_code text;
  v_code_key text;
  v_found_idx integer;
  v_old_roll jsonb;
  v_new_roll jsonb;
  v_init_kg numeric;
  v_old_cons_kg numeric;
  v_new_cons_kg numeric;
  v_new_bal_kg numeric;
  v_old_m_run numeric;
  v_new_m_run numeric;
  v_len_before numeric;
  v_new_bal_m numeric;
  v_old_bal_m numeric;
  v_bal_code text;
  v_bal_roll public.inventory_rolls%ROWTYPE;
  v_mat_idx integer;
  v_mat jsonb;
  v_mat_rate numeric;
  v_old_out_wt numeric;
  v_new_out_wt numeric;
  v_old_out_m numeric;
  v_new_out_m numeric;
  v_inv_roll public.inventory_rolls%ROWTYPE;
  v_roll_delta numeric;
  v_new_avail numeric;

  -- Downstream SFG batch & scrap vars
  v_sfg public.sfg_goods%ROWTYPE;
  v_stage_delta numeric;
  v_sfg_old_net numeric;
  v_sfg_new_net numeric;
  v_sfg_old_m numeric;
  v_sfg_new_m numeric;
  v_sfg_new_avail numeric;
  v_sfg_new_status text;
  v_sfg_notes jsonb;
  v_printing_sfg_count integer := 0;
  v_l1_sfg_count integer := 0;
  v_l2_sfg_count integer := 0;
  v_slit_sfg_count integer := 0;
  v_pouch_sfg_count integer := 0;

  v_scrap_row record;
  v_scrap_id text;
  v_scrap_old numeric;
  v_scrap_new numeric;
  v_scrap_payload jsonb;
  v_existing_scrap jsonb;
  v_scrap_rate numeric;

  v_corr_id text;
  v_audit_details text;
  v_bal_notes text[] := ARRAY[]::text[];
  v_bal_used_by text;
  v_change_texts text[] := ARRAY[]::text[];
  v_flags_row record;
  v_at timestamptz := pg_catalog.now();
  v_print_changed boolean := false;
  v_ledger_roll_touched boolean := false;
BEGIN
  IF v_uid IS NULL OR NOT private.pr4_is_admin() THEN
    RAISE EXCEPTION 'Only Admin can preview or apply corrections to saved production entries.'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(NULLIF(btrim(u.full_name), ''), NULLIF(btrim(u.username), ''), 'Admin'),
         COALESCE(NULLIF(btrim(u.role), ''), 'Admin')
    INTO v_actor_name, v_actor_role
  FROM public.users u
  WHERE u.auth_user_id = v_uid
  LIMIT 1;

  SELECT * INTO v_rec
  FROM public.production_records
  WHERE id = p_record_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production record "%" was not found.', COALESCE(p_record_id, '')
      USING ERRCODE = '22023';
  END IF;

  IF NULLIF(btrim(COALESCE(v_rec.order_id, '')), '') IS NOT NULL THEN
    SELECT * INTO v_order
    FROM public.orders
    WHERE id = v_rec.order_id
    FOR UPDATE;
    v_has_order := FOUND;
  END IF;

  IF p_apply AND v_reason = '' THEN
    RAISE EXCEPTION 'Please enter a reason describing why this correction is being made.'
      USING ERRCODE = '22023';
  END IF;

  v_process := COALESCE(v_rec.process_logs, '{}'::jsonb);
  IF jsonb_typeof(v_process) IS DISTINCT FROM 'object' THEN
    v_process := '{}'::jsonb;
  END IF;

  v_input_rolls := COALESCE(v_rec.input_rolls_list, v_process -> 'inputRollsList', '[]'::jsonb);
  IF jsonb_typeof(v_input_rolls) IS DISTINCT FROM 'array' THEN v_input_rolls := '[]'::jsonb; END IF;

  v_output_rolls := COALESCE(v_rec.output_rolls, v_process -> 'outputRolls', v_rec.rolls_breakdown, '[]'::jsonb);
  IF jsonb_typeof(v_output_rolls) IS DISTINCT FROM 'array' THEN v_output_rolls := '[]'::jsonb; END IF;

  v_materials := COALESCE(v_rec.materials_list, v_process -> 'materialsList', '[]'::jsonb);
  IF jsonb_typeof(v_materials) IS DISTINCT FROM 'array' THEN v_materials := '[]'::jsonb; END IF;

  v_order_details := CASE WHEN v_has_order THEN COALESCE(v_order.job_details, '{}'::jsonb) ELSE '{}'::jsonb END;
  v_order_inputs := COALESCE(v_order_details -> 'inputRollsList', '[]'::jsonb);
  IF jsonb_typeof(v_order_inputs) IS DISTINCT FROM 'array' THEN v_order_inputs := '[]'::jsonb; END IF;

  -- Initialize scalars
  v_qty_print := COALESCE(v_rec.qty_first_pass_l1, v_rec.qty_printing, 0);
  v_qty_l1 := COALESCE(v_rec.qty_lamination_l1, 0);
  v_qty_l2 := COALESCE(v_rec.qty_second_pass_l2, 0);
  v_qty_slit := COALESCE(v_rec.qty_slitting, 0);
  v_qty_pouch := COALESCE(v_rec.qty_pouching, 0);
  v_qty_pouch_pcs := v_rec.qty_pouching_pcs;
  v_qty_dispatch := COALESCE(v_rec.qty_dispatch, 0);

  v_m_print := COALESCE(v_rec.actual_meters_printed, private.pr4_json_num(v_process, 'actualMetersPrinted'));
  v_m_l1 := COALESCE(v_rec.lamination_meters_l1, private.pr4_json_num(v_process, 'laminationMetersL1'));
  v_m_l2 := COALESCE(v_rec.lamination_meters_l2, private.pr4_json_num(v_process, 'laminationMetersL2'));
  v_m_slit := COALESCE(v_rec.slitting_meters, private.pr4_json_num(v_process, 'slittingMeters'));
  v_m_pouch := COALESCE(v_rec.pouching_meters, private.pr4_json_num(v_process, 'pouchingMeters'));

  v_wm_print := COALESCE(v_rec.printing_waste_meters, private.pr4_json_num(v_process, 'printingWasteMeters'));
  v_wm_l1 := COALESCE(v_rec.lamination_waste_meters_l1, private.pr4_json_num(v_process, 'laminationWasteMetersL1'));
  v_wm_l2 := COALESCE(v_rec.lamination_waste_meters_l2, private.pr4_json_num(v_process, 'laminationWasteMetersL2'));
  v_wm_slit := COALESCE(v_rec.slitting_waste_meters, private.pr4_json_num(v_process, 'slittingWasteMeters'));
  v_wm_pouch := COALESCE(v_rec.pouching_waste_meters, private.pr4_json_num(v_process, 'pouchingWasteMeters'));

  v_w_print_plain := COALESCE(v_rec.printing_plain_setting_wastage_kg, 0);
  v_w_print := COALESCE(v_rec.printing_wastage_kg, 0);
  v_w_lam_plain_l1 := COALESCE(v_rec.lamination_plain_substrate_wastage_kg, 0);
  v_w_lam_plain_l2 := COALESCE(v_rec.lamination_plain_substrate_wastage_l2_kg, 0);
  v_w_printed := COALESCE(v_rec.printed_wastage_kg, 0);
  v_w_laminate := COALESCE(v_rec.laminate_wastage_kg, 0);
  v_w_trim := COALESCE(v_rec.trim_wastage_kg, 0);
  v_w_pouch := COALESCE(v_rec.pouching_scrap_kg, 0);

  v_adh_l1 := COALESCE(v_rec.adhesive_consumed_l1_kg, 0);
  v_adh_l2 := COALESCE(v_rec.adhesive_consumed_l2_kg, 0);
  v_core_kg := COALESCE(v_rec.paper_core_consumed_kg, 0);
  v_zip_kg := COALESCE(v_rec.zipper_consumed_kg, 0);
  v_zip_m := v_rec.zipper_consumed_m;

  v_ink_gsm := v_rec.actual_ink_gsm;
  v_adh_gsm_l1 := v_rec.actual_adhesive_gsm;
  v_adh_gsm_l2 := COALESCE(v_rec.actual_adhesive_gsm_l2, private.pr4_json_num(v_process, 'actualAdhesiveGsmL2'));
  v_notes := COALESCE(v_rec.notes, '');

  v_extra_slit_setting := COALESCE(private.pr4_json_num(v_process, 'slittingSettingWastageKg'), 0);
  v_extra_excess_film := COALESCE(private.pr4_json_num(v_process, 'excessFilmWastageKg'), 0);

  v_old_total_waste := COALESCE(v_rec.total_wastage_kg, 0);
  v_old_net := COALESCE(v_rec.net_usable_kg, 0);
  v_old_gross := COALESCE(v_rec.gross_production_kg, 0);
  v_old_waste_pct := COALESCE(v_rec.wastage_percentage, 0);

  -- Evaluate scalar patch entries cleanly
  FOR v_spec IN
    SELECT * FROM (VALUES
      ('qtyFirstPassL1', 'Printing Output (kg)', false),
      ('actualMetersPrinted', 'Actual Meters Printed (m)', true),
      ('printingWasteMeters', 'Printing Waste Meters (m)', false),
      ('printingPlainSettingWastageKg', 'Printing Plain Setting Wastage (kg)', false),
      ('printingWastageKg', 'Printing Wastage (kg)', false),
      ('printedWastageKg', 'Printed Wastage (kg)', false),
      ('actualInkGsm', 'Actual Ink GSM (g/m²)', false),
      ('qtyLaminationL1', 'Lamination L1 Output (kg)', false),
      ('laminationMetersL1', 'Lamination L1 Meters (m)', true),
      ('laminationWasteMetersL1', 'Lamination L1 Waste Meters (m)', false),
      ('laminationPlainSubstrateWastageKg', 'L1 Plain Substrate Wastage (kg)', false),
      ('adhesiveConsumedL1Kg', 'L1 Adhesive Consumed (kg)', false),
      ('actualAdhesiveGsm', 'L1 Adhesive GSM (g/m²)', false),
      ('qtySecondPassL2', 'Lamination L2 Output (kg)', false),
      ('laminationMetersL2', 'Lamination L2 Meters (m)', true),
      ('laminationWasteMetersL2', 'Lamination L2 Waste Meters (m)', false),
      ('laminationPlainSubstrateWastageL2Kg', 'L2 Plain Substrate Wastage (kg)', false),
      ('adhesiveConsumedL2Kg', 'L2 Adhesive Consumed (kg)', false),
      ('actualAdhesiveGsmL2', 'L2 Adhesive GSM (g/m²)', false),
      ('laminateWastageKg', 'Laminate Wastage (kg)', false),
      ('qtySlitting', 'Slitting Output (kg)', false),
      ('slittingMeters', 'Slitting Meters (m)', true),
      ('slittingWasteMeters', 'Slitting Waste Meters (m)', false),
      ('trimWastageKg', 'Trim Wastage (kg)', false),
      ('paperCoreConsumedKg', 'Paper Core Consumed (kg)', false),
      ('qtyPouching', 'Pouching Output (kg)', false),
      ('qtyPouchingPcs', 'Pouching Count (pcs)', false),
      ('pouchingMeters', 'Pouching Meters (m)', true),
      ('pouchingWasteMeters', 'Pouching Waste Meters (m)', false),
      ('pouchingScrapKg', 'Pouching Scrap (kg)', false),
      ('zipperConsumedKg', 'Zipper Consumed (kg)', false),
      ('zipperConsumedM', 'Zipper Consumed (m)', false),
      ('qtyDispatch', 'Dispatch Qty (kg)', false)
    ) AS t(key, label, positive_only)
  LOOP
    IF NOT (v_patch ? v_spec.key) THEN
      CONTINUE;
    END IF;
    v_new_num := private.pr4_json_num(v_patch, v_spec.key);
    IF v_new_num IS NULL THEN
      v_blocks := array_append(v_blocks, v_spec.label || ' must be a valid number.');
      CONTINUE;
    END IF;
    IF v_spec.positive_only AND v_new_num <= 0 THEN
      v_blocks := array_append(v_blocks, v_spec.label || ' must be greater than 0.');
      CONTINUE;
    END IF;
    IF NOT v_spec.positive_only AND v_new_num < 0 THEN
      v_blocks := array_append(v_blocks, v_spec.label || ' cannot be negative.');
      CONTINUE;
    END IF;

    CASE v_spec.key
      WHEN 'qtyFirstPassL1' THEN v_old_num := v_qty_print; v_qty_print := v_new_num;
      WHEN 'actualMetersPrinted' THEN v_old_num := v_m_print; v_m_print := v_new_num;
      WHEN 'printingWasteMeters' THEN v_old_num := v_wm_print; v_wm_print := v_new_num;
      WHEN 'printingPlainSettingWastageKg' THEN v_old_num := v_w_print_plain; v_w_print_plain := v_new_num;
      WHEN 'printingWastageKg' THEN v_old_num := v_w_print; v_w_print := v_new_num;
      WHEN 'printedWastageKg' THEN v_old_num := v_w_printed; v_w_printed := v_new_num;
      WHEN 'actualInkGsm' THEN v_old_num := v_ink_gsm; v_ink_gsm := v_new_num;
      WHEN 'qtyLaminationL1' THEN v_old_num := v_qty_l1; v_qty_l1 := v_new_num;
      WHEN 'laminationMetersL1' THEN v_old_num := v_m_l1; v_m_l1 := v_new_num;
      WHEN 'laminationWasteMetersL1' THEN v_old_num := v_wm_l1; v_wm_l1 := v_new_num;
      WHEN 'laminationPlainSubstrateWastageKg' THEN v_old_num := v_w_lam_plain_l1; v_w_lam_plain_l1 := v_new_num;
      WHEN 'adhesiveConsumedL1Kg' THEN v_old_num := v_adh_l1; v_adh_l1 := v_new_num;
      WHEN 'actualAdhesiveGsm' THEN v_old_num := v_adh_gsm_l1; v_adh_gsm_l1 := v_new_num;
      WHEN 'qtySecondPassL2' THEN v_old_num := v_qty_l2; v_qty_l2 := v_new_num;
      WHEN 'laminationMetersL2' THEN v_old_num := v_m_l2; v_m_l2 := v_new_num;
      WHEN 'laminationWasteMetersL2' THEN v_old_num := v_wm_l2; v_wm_l2 := v_new_num;
      WHEN 'laminationPlainSubstrateWastageL2Kg' THEN v_old_num := v_w_lam_plain_l2; v_w_lam_plain_l2 := v_new_num;
      WHEN 'adhesiveConsumedL2Kg' THEN v_old_num := v_adh_l2; v_adh_l2 := v_new_num;
      WHEN 'actualAdhesiveGsmL2' THEN v_old_num := v_adh_gsm_l2; v_adh_gsm_l2 := v_new_num;
      WHEN 'laminateWastageKg' THEN v_old_num := v_w_laminate; v_w_laminate := v_new_num;
      WHEN 'qtySlitting' THEN v_old_num := v_qty_slit; v_qty_slit := v_new_num;
      WHEN 'slittingMeters' THEN v_old_num := v_m_slit; v_m_slit := v_new_num;
      WHEN 'slittingWasteMeters' THEN v_old_num := v_wm_slit; v_wm_slit := v_new_num;
      WHEN 'trimWastageKg' THEN v_old_num := v_w_trim; v_w_trim := v_new_num;
      WHEN 'paperCoreConsumedKg' THEN v_old_num := v_core_kg; v_core_kg := v_new_num;
      WHEN 'qtyPouching' THEN v_old_num := v_qty_pouch; v_qty_pouch := v_new_num;
      WHEN 'qtyPouchingPcs' THEN v_old_num := v_qty_pouch_pcs; v_qty_pouch_pcs := v_new_num;
      WHEN 'pouchingMeters' THEN v_old_num := v_m_pouch; v_m_pouch := v_new_num;
      WHEN 'pouchingWasteMeters' THEN v_old_num := v_wm_pouch; v_wm_pouch := v_new_num;
      WHEN 'pouchingScrapKg' THEN v_old_num := v_w_pouch; v_w_pouch := v_new_num;
      WHEN 'zipperConsumedKg' THEN v_old_num := v_zip_kg; v_zip_kg := v_new_num;
      WHEN 'zipperConsumedM' THEN v_old_num := v_zip_m; v_zip_m := v_new_num;
      WHEN 'qtyDispatch' THEN v_old_num := v_qty_dispatch; v_qty_dispatch := v_new_num;
    END CASE;

    IF v_old_num IS DISTINCT FROM v_new_num THEN
      v_field_changes := v_field_changes || jsonb_build_array(jsonb_build_object(
        'field', v_spec.key,
        'label', v_spec.label,
        'oldValue', v_old_num,
        'newValue', v_new_num
      ));
      IF v_spec.key IN ('qtyFirstPassL1', 'actualMetersPrinted', 'printingWasteMeters') THEN
        v_print_changed := true;
      END IF;
    END IF;
  END LOOP;

  IF v_patch ? 'notes' AND COALESCE(v_patch ->> 'notes', '') IS DISTINCT FROM v_notes THEN
    v_field_changes := v_field_changes || jsonb_build_array(jsonb_build_object(
      'field', 'notes',
      'label', 'Production Notes',
      'oldValue', v_notes,
      'newValue', COALESCE(v_patch ->> 'notes', '')
    ));
    v_notes := COALESCE(v_patch ->> 'notes', '');
  END IF;

  -- Process per-roll input changes (consumedWeightKg / metersRun)
  IF jsonb_typeof(v_patch -> 'inputRollChanges') = 'array' THEN
    FOR v_rc IN SELECT value FROM jsonb_array_elements(v_patch -> 'inputRollChanges')
    LOOP
      v_code := btrim(COALESCE(v_rc ->> 'barcodeId', v_rc ->> 'barcode', ''));
      v_code_key := lower(v_code);
      IF v_code_key = '' THEN
        CONTINUE;
      END IF;

      v_found_idx := NULL;
      SELECT idx - 1 INTO v_found_idx
      FROM jsonb_array_elements(v_input_rolls) WITH ORDINALITY AS t(elem, idx)
      WHERE lower(btrim(COALESCE(elem ->> 'barcodeId', elem ->> 'barcode', ''))) = v_code_key
      LIMIT 1;

      IF v_found_idx IS NULL THEN
        v_blocks := array_append(v_blocks, 'Input roll "' || v_code || '" was not found on this production record.');
        CONTINUE;
      END IF;

      v_old_roll := v_input_rolls -> v_found_idx;
      v_new_roll := v_old_roll;
      v_init_kg := COALESCE(private.pr4_json_num(v_old_roll, 'initialWeightKg'), private.pr4_json_num(v_old_roll, 'initialKg'), private.pr4_json_num(v_old_roll, 'netWeightKg'), 0);
      v_old_cons_kg := COALESCE(private.pr4_json_num(v_old_roll, 'consumedWeightKg'), private.pr4_json_num(v_old_roll, 'consumedKg'), 0);
      v_new_cons_kg := CASE WHEN v_rc ? 'consumedWeightKg' THEN private.pr4_json_num(v_rc, 'consumedWeightKg') ELSE v_old_cons_kg END;

      IF v_new_cons_kg IS NULL OR v_new_cons_kg < 0 THEN
        v_blocks := array_append(v_blocks, 'Consumed weight for roll ' || v_code || ' must be 0 or greater.');
        CONTINUE;
      END IF;
      IF v_init_kg > 0 AND v_new_cons_kg > v_init_kg THEN
        v_blocks := array_append(v_blocks, 'Consumed weight (' || v_new_cons_kg || ' kg) exceeds roll ' || v_code || ' initial weight (' || v_init_kg || ' kg).');
        CONTINUE;
      END IF;

      v_len_before := COALESCE(private.pr4_json_num(v_old_roll, 'lengthMetersBefore'), private.pr4_json_num(v_old_roll, 'lengthMeters'));
      v_old_m_run := private.pr4_json_num(v_old_roll, 'metersRun');
      v_new_m_run := CASE WHEN v_rc ? 'metersRun' THEN private.pr4_json_num(v_rc, 'metersRun') ELSE v_old_m_run END;

      IF v_rc ? 'metersRun' AND (v_new_m_run IS NULL OR v_new_m_run < 0) THEN
        v_blocks := array_append(v_blocks, 'Meters Run for roll ' || v_code || ' must be 0 or greater.');
        CONTINUE;
      END IF;
      IF v_new_m_run IS NOT NULL AND v_len_before IS NOT NULL AND v_len_before > 0 AND v_new_m_run > v_len_before THEN
        v_blocks := array_append(v_blocks, 'Meters Run (' || v_new_m_run || ' m) exceeds roll ' || v_code || ' starting length (' || v_len_before || ' m).');
        CONTINUE;
      END IF;

      v_new_bal_kg := private.pr4_round3(GREATEST(v_init_kg - v_new_cons_kg, 0));
      v_old_bal_m := private.pr4_json_num(v_old_roll, 'balanceLengthMeters');
      v_new_roll := jsonb_set(v_new_roll, '{consumedWeightKg}', to_jsonb(private.pr4_round3(v_new_cons_kg)), true);
      v_new_roll := jsonb_set(v_new_roll, '{consumedKg}', to_jsonb(private.pr4_round3(v_new_cons_kg)), true);
      v_new_roll := jsonb_set(v_new_roll, '{balanceKg}', to_jsonb(v_new_bal_kg), true);

      IF v_new_m_run IS NOT NULL THEN
        v_new_roll := jsonb_set(v_new_roll, '{metersRun}', to_jsonb(round(v_new_m_run)), true);
      END IF;
      IF v_len_before IS NOT NULL AND v_len_before > 0 AND v_new_m_run IS NOT NULL THEN
        v_new_bal_m := round(GREATEST(v_len_before - v_new_m_run, 0));
        v_new_roll := jsonb_set(v_new_roll, '{balanceLengthMeters}', to_jsonb(v_new_bal_m), true);
        v_new_roll := jsonb_set(v_new_roll, '{isManualBalance}', 'false'::jsonb, true);
      ELSIF to_regprocedure('private.resolve_print_balance_meters(jsonb)') IS NOT NULL THEN
        v_new_bal_m := private.resolve_print_balance_meters(v_new_roll);
        IF v_new_bal_m IS NOT NULL THEN
          v_new_roll := jsonb_set(v_new_roll, '{balanceLengthMeters}', to_jsonb(round(v_new_bal_m)), true);
        END IF;
      END IF;

      IF v_old_cons_kg IS DISTINCT FROM v_new_cons_kg OR v_old_m_run IS DISTINCT FROM v_new_m_run THEN
        v_ledger_roll_touched := true;
        v_input_rolls := jsonb_set(v_input_rolls, ARRAY[v_found_idx::text], v_new_roll, false);

        -- Sync same roll inside order job_details.inputRollsList if present
        SELECT idx - 1 INTO v_mat_idx
        FROM jsonb_array_elements(v_order_inputs) WITH ORDINALITY AS t(elem, idx)
        WHERE lower(btrim(COALESCE(elem ->> 'barcodeId', elem ->> 'barcode', ''))) = v_code_key
        LIMIT 1;
        IF v_mat_idx IS NOT NULL THEN
          v_order_inputs := jsonb_set(v_order_inputs, ARRAY[v_mat_idx::text], v_new_roll, false);
        END IF;

        -- Sync matching barcode row in materials_list
        SELECT idx - 1 INTO v_mat_idx
        FROM jsonb_array_elements(v_materials) WITH ORDINALITY AS t(elem, idx)
        WHERE lower(btrim(COALESCE(elem ->> 'barcode', elem ->> 'barcodeId', ''))) = v_code_key
        LIMIT 1;
        IF v_mat_idx IS NOT NULL THEN
          v_mat := v_materials -> v_mat_idx;
          v_mat_rate := COALESCE(private.pr4_json_num(v_mat, 'unitPricePerKg'), private.pr4_json_num(v_mat, 'ratePerKg'), 0);
          v_mat := v_mat || jsonb_build_object(
            'issueQtyKg', private.pr4_round3(v_init_kg),
            'returnQtyKg', v_new_bal_kg,
            'netConsumedQtyKg', private.pr4_round3(v_new_cons_kg),
            'totalMaterialCost', round(private.pr4_round3(v_new_cons_kg) * v_mat_rate)
          );
          v_materials := jsonb_set(v_materials, ARRAY[v_mat_idx::text], v_mat, false);
        END IF;

        IF v_old_cons_kg IS DISTINCT FROM v_new_cons_kg THEN
          v_bal_used_by := NULL;
          v_bal_code := v_code || '-BAL';
          SELECT NULLIF(btrim(COALESCE(onward.order_id, '')), '')
            INTO v_bal_used_by
          FROM public.inventory_ledger_entries AS onward
          WHERE lower(btrim(onward.barcode)) = lower(btrim(v_bal_code))
            AND onward.entry_kind = 'issue'
            AND onward.production_record_id IS DISTINCT FROM v_rec.id
          ORDER BY onward.occurred_at DESC NULLS LAST, onward.id DESC
          LIMIT 1;
          IF v_bal_used_by IS NOT NULL
             AND NULLIF(btrim(COALESCE(v_rec.order_id, '')), '') IS NOT NULL
             AND lower(btrim(v_bal_used_by)) = lower(btrim(v_rec.order_id))
          THEN
            v_bal_used_by := 'a later stage of ' || btrim(v_rec.order_id);
          END IF;
          IF v_bal_used_by IS NULL THEN
            SELECT * INTO v_bal_roll
            FROM public.inventory_rolls
            WHERE lower(btrim(barcode_id)) = lower(btrim(v_bal_code))
            LIMIT 1;
            IF FOUND THEN
              IF NULLIF(btrim(COALESCE(v_bal_roll.order_id, '')), '') IS NOT NULL
                 AND (
                   NULLIF(btrim(COALESCE(v_rec.order_id, '')), '') IS NULL
                   OR lower(btrim(v_bal_roll.order_id)) IS DISTINCT FROM lower(btrim(v_rec.order_id))
                 )
                 AND (
                   NULLIF(btrim(COALESCE(v_rec.order_id, '')), '') IS NULL
                   OR lower(btrim(COALESCE(v_bal_roll.status, ''))) <> 'in stock (rm)'
                 )
              THEN
                v_bal_used_by := btrim(v_bal_roll.order_id);
              ELSIF private.roll_status_blocked(v_bal_roll.status)
                    OR lower(btrim(COALESCE(v_bal_roll.status, ''))) = 'issued'
                    OR COALESCE(v_bal_roll.status, '') ILIKE 'issued to%'
              THEN
                IF NULLIF(btrim(COALESCE(v_rec.order_id, '')), '') IS NOT NULL
                   AND lower(btrim(COALESCE(v_bal_roll.order_id, ''))) = lower(btrim(v_rec.order_id))
                THEN
                  v_bal_used_by := 'a later stage of ' || btrim(v_rec.order_id);
                ELSE
                  v_bal_used_by := COALESCE(NULLIF(btrim(COALESCE(v_bal_roll.order_id, '')), ''), 'another order');
                END IF;
              END IF;
            END IF;
          END IF;
          IF v_bal_used_by IS NULL THEN
            SELECT NULLIF(btrim(COALESCE(onward.order_id, '')), '')
              INTO v_bal_used_by
            FROM public.inventory_ledger_entries AS onward
            WHERE lower(btrim(onward.barcode)) = lower(btrim(v_bal_code))
              AND onward.entry_kind = 'roll_transfer'
              AND NOT EXISTS (
                SELECT 1 FROM public.inventory_rolls AS cur
                WHERE lower(btrim(cur.barcode_id)) = lower(btrim(v_bal_code))
                  AND lower(btrim(COALESCE(cur.status, ''))) = 'in stock (rm)'
              )
              AND (
                NULLIF(btrim(COALESCE(v_rec.order_id, '')), '') IS NULL
                OR lower(btrim(COALESCE(onward.order_id, ''))) IS DISTINCT FROM lower(btrim(v_rec.order_id))
              )
            ORDER BY onward.occurred_at DESC NULLS LAST, onward.id DESC
            LIMIT 1;
          END IF;

          v_roll_changes := v_roll_changes || jsonb_build_array(jsonb_build_object(
            'kind', 'input_roll',
            'barcodeId', v_code,
            'field', 'consumedWeightKg',
            'label', 'Input Roll ' || v_code || ' Consumed (kg)',
            'oldValue', v_old_cons_kg,
            'newValue', private.pr4_round3(v_new_cons_kg),
            'balanceRoll', CASE WHEN v_bal_used_by IS NOT NULL THEN v_bal_code ELSE NULL END,
            'balanceRollNote', CASE
              WHEN v_bal_used_by IS NOT NULL THEN pg_catalog.format(
                'BAL roll already used by %s; balance receipt skipped (record %s, parent %s, %s -> %s kg)',
                v_bal_used_by, v_rec.id, v_code, v_old_cons_kg, private.pr4_round3(v_new_cons_kg)
              )
              ELSE NULL
            END
          ));
          IF v_bal_used_by IS NOT NULL THEN
            v_bal_notes := array_append(
              v_bal_notes,
              pg_catalog.format(
                'Record %s, parent %s (%s -> %s kg), BAL roll %s: BAL roll already used by %s; balance receipt skipped',
                v_rec.id, v_code, v_old_cons_kg, private.pr4_round3(v_new_cons_kg), v_bal_code, v_bal_used_by
              )
            );
            v_downstream := v_downstream || jsonb_build_array(jsonb_build_object(
              'table', 'inventory_rolls',
              'id', v_bal_code,
              'label', pg_catalog.format('Balance Roll %s (parent %s, record %s)', v_bal_code, v_code, v_rec.id),
              'summary', pg_catalog.format('BAL roll already used by %s; balance receipt skipped (%s -> %s kg)',
                v_bal_used_by, v_old_cons_kg, private.pr4_round3(v_new_cons_kg))
            ));
          END IF;
        END IF;
        IF v_old_m_run IS DISTINCT FROM v_new_m_run THEN
          v_roll_changes := v_roll_changes || jsonb_build_array(jsonb_build_object(
            'kind', 'input_roll',
            'barcodeId', v_code,
            'field', 'metersRun',
            'label', 'Input Roll ' || v_code || ' Meters Run (m)',
            'oldValue', v_old_m_run,
            'newValue', round(v_new_m_run)
          ));
        END IF;

        v_bal_code := v_code || '-BAL';
        SELECT * INTO v_bal_roll
        FROM public.inventory_rolls
        WHERE lower(btrim(barcode_id)) = lower(v_bal_code)
        LIMIT 1;

        v_downstream := v_downstream || jsonb_build_array(jsonb_build_object(
          'table', 'inventory_ledger_entries',
          'id', 'issue:' || v_code,
          'label', 'Ledger Issue & Balance Receipt (' || v_code || ')',
          'summary', pg_catalog.format('Issued %s -> %s kg; Balance %s -> %s kg; adjust item stock accordingly',
            round(v_old_cons_kg, 2), round(v_new_cons_kg, 2),
            round(GREATEST(v_init_kg - v_old_cons_kg, 0), 2), round(v_new_bal_kg, 2))
        ));
        IF FOUND OR v_new_bal_kg > 0 THEN
          v_downstream := v_downstream || jsonb_build_array(jsonb_build_object(
            'table', 'inventory_rolls',
            'id', v_bal_code,
            'label', 'Balance Roll ' || v_bal_code,
            'summary', pg_catalog.format('Available weight %s -> %s kg%s',
              COALESCE(round(v_bal_roll.available_weight_kg, 2), 0), round(v_new_bal_kg, 2),
              CASE WHEN v_new_bal_m IS NOT NULL THEN pg_catalog.format('; length %s -> %s m', COALESCE(v_old_bal_m, v_bal_roll.length_meters, 0), round(v_new_bal_m)) ELSE '' END)
          ));
        END IF;

        IF p_apply AND FOUND AND v_new_bal_m IS NOT NULL AND v_new_bal_kg > 0 THEN
          -- After production_records trigger runs sync_job_roll_issues, we also stamp length_meters below
          NULL;
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- Process per-roll output changes (netWeightKg / lengthMeters)
  IF jsonb_typeof(v_patch -> 'outputRollChanges') = 'array' THEN
    FOR v_rc IN SELECT value FROM jsonb_array_elements(v_patch -> 'outputRollChanges')
    LOOP
      v_code := btrim(COALESCE(v_rc ->> 'barcodeId', v_rc ->> 'id', ''));
      v_code_key := lower(v_code);
      IF v_code_key = '' THEN
        CONTINUE;
      END IF;

      v_found_idx := NULL;
      SELECT idx - 1 INTO v_found_idx
      FROM jsonb_array_elements(v_output_rolls) WITH ORDINALITY AS t(elem, idx)
      WHERE lower(btrim(COALESCE(elem ->> 'barcodeId', elem ->> 'id', ''))) = v_code_key
      LIMIT 1;

      SELECT * INTO v_inv_roll
      FROM public.inventory_rolls
      WHERE lower(btrim(barcode_id)) = v_code_key
      LIMIT 1;

      IF v_found_idx IS NULL AND NOT FOUND THEN
        v_blocks := array_append(v_blocks, 'Output roll "' || v_code || '" was not found on this production record or inventory.');
        CONTINUE;
      END IF;

      v_old_roll := CASE WHEN v_found_idx IS NOT NULL THEN v_output_rolls -> v_found_idx ELSE '{}'::jsonb END;
      v_old_out_wt := COALESCE(private.pr4_json_num(v_old_roll, 'netWeightKg'), private.pr4_json_num(v_old_roll, 'weightKg'), v_inv_roll.net_weight_kg, 0);
      v_old_out_m := COALESCE(private.pr4_json_num(v_old_roll, 'lengthMeters'), v_inv_roll.length_meters, 0);
      v_new_out_wt := CASE WHEN v_rc ? 'netWeightKg' THEN private.pr4_json_num(v_rc, 'netWeightKg') ELSE v_old_out_wt END;
      v_new_out_m := CASE WHEN v_rc ? 'lengthMeters' THEN private.pr4_json_num(v_rc, 'lengthMeters') ELSE v_old_out_m END;

      IF v_new_out_wt IS NULL OR v_new_out_wt <= 0 THEN
        v_blocks := array_append(v_blocks, 'Net weight for output roll ' || v_code || ' must be greater than 0.');
        CONTINUE;
      END IF;
      IF v_rc ? 'lengthMeters' AND (v_new_out_m IS NULL OR v_new_out_m <= 0) THEN
        v_blocks := array_append(v_blocks, 'Length (m) for output roll ' || v_code || ' must be greater than 0.');
        CONTINUE;
      END IF;

      IF v_inv_roll.barcode_id IS NOT NULL THEN
        v_roll_delta := v_new_out_wt - COALESCE(v_inv_roll.net_weight_kg, v_old_out_wt);
        v_new_avail := COALESCE(v_inv_roll.available_weight_kg, v_inv_roll.net_weight_kg, 0) + v_roll_delta;
        IF v_new_avail < -0.001 THEN
          v_blocks := array_append(v_blocks, pg_catalog.format('Cannot reduce output roll %s to %s kg because part of it has already been consumed or dispatched.', v_code, v_new_out_wt));
          CONTINUE;
        END IF;
      END IF;

      IF v_old_out_wt IS DISTINCT FROM v_new_out_wt OR v_old_out_m IS DISTINCT FROM v_new_out_m THEN
        IF v_found_idx IS NOT NULL THEN
          v_new_roll := v_old_roll || jsonb_build_object(
            'netWeightKg', private.pr4_round2(v_new_out_wt),
            'weightKg', private.pr4_round2(v_new_out_wt)
          );
          IF v_new_out_m IS NOT NULL AND v_new_out_m > 0 THEN
            v_new_roll := v_new_roll || jsonb_build_object('lengthMeters', round(v_new_out_m));
          END IF;
          v_output_rolls := jsonb_set(v_output_rolls, ARRAY[v_found_idx::text], v_new_roll, false);
        END IF;

        IF v_old_out_wt IS DISTINCT FROM v_new_out_wt THEN
          v_roll_changes := v_roll_changes || jsonb_build_array(jsonb_build_object(
            'kind', 'output_roll',
            'barcodeId', v_code,
            'field', 'netWeightKg',
            'label', 'Output Roll ' || v_code || ' Net Weight (kg)',
            'oldValue', v_old_out_wt,
            'newValue', private.pr4_round2(v_new_out_wt)
          ));
        END IF;
        IF v_old_out_m IS DISTINCT FROM v_new_out_m THEN
          v_roll_changes := v_roll_changes || jsonb_build_array(jsonb_build_object(
            'kind', 'output_roll',
            'barcodeId', v_code,
            'field', 'lengthMeters',
            'label', 'Output Roll ' || v_code || ' Length (m)',
            'oldValue', v_old_out_m,
            'newValue', round(v_new_out_m)
          ));
        END IF;

        IF v_inv_roll.barcode_id IS NOT NULL THEN
          v_downstream := v_downstream || jsonb_build_array(jsonb_build_object(
            'table', 'inventory_rolls',
            'id', v_inv_roll.barcode_id,
            'label', 'Output Roll ' || v_inv_roll.barcode_id,
            'summary', pg_catalog.format('Net %s -> %s kg; Length %s -> %s m',
              COALESCE(round(v_inv_roll.net_weight_kg, 2), 0), round(v_new_out_wt, 2),
              COALESCE(v_inv_roll.length_meters, 0), COALESCE(round(v_new_out_m), 0))
          ));
          IF p_apply THEN
            UPDATE public.inventory_rolls
            SET net_weight_kg = private.pr4_round2(v_new_out_wt),
                available_weight_kg = GREATEST(private.pr4_round2(COALESCE(available_weight_kg, net_weight_kg, 0) + (v_new_out_wt - COALESCE(net_weight_kg, v_old_out_wt))), 0),
                gross_weight_kg = CASE WHEN tare_weight_kg IS NOT NULL THEN private.pr4_round2(v_new_out_wt + tare_weight_kg) ELSE gross_weight_kg END,
                length_meters = CASE WHEN v_new_out_m IS NOT NULL AND v_new_out_m > 0 THEN round(v_new_out_m) ELSE length_meters END
            WHERE barcode_id = v_inv_roll.barcode_id;
          END IF;
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- Recalculate derived totals on production_records
  v_new_total_waste := private.pr4_round2(
    COALESCE(v_w_print_plain, 0)
    + COALESCE(v_w_print, 0)
    + COALESCE(v_w_lam_plain_l1, 0)
    + COALESCE(v_w_lam_plain_l2, 0)
    + COALESCE(v_w_printed, 0)
    + COALESCE(v_w_laminate, 0)
    + COALESCE(v_w_trim, 0)
    + COALESCE(v_w_pouch, 0)
    + COALESCE(v_extra_slit_setting, 0)
    + COALESCE(v_extra_excess_film, 0)
  );
  v_new_net := COALESCE(NULLIF(v_qty_dispatch, 0), NULLIF(v_qty_pouch, 0), NULLIF(v_qty_slit, 0), NULLIF(v_qty_l2, 0), NULLIF(v_qty_l1, 0), NULLIF(v_qty_print, 0), v_old_net, 0);
  v_new_gross := private.pr4_round2(v_new_net + v_new_total_waste);
  v_new_waste_pct := CASE WHEN v_new_gross > 0 THEN private.pr4_round2((v_new_total_waste / v_new_gross) * 100) ELSE 0 END;
  v_new_dispatch_waste_pct := CASE WHEN COALESCE(v_qty_dispatch, 0) > 0 THEN private.pr4_round2((v_new_total_waste / v_qty_dispatch) * 100) ELSE COALESCE(v_rec.overall_scrap_pct_of_dispatch, 0) END;

  IF v_old_total_waste IS DISTINCT FROM v_new_total_waste THEN
    v_derived_changes := v_derived_changes || jsonb_build_array(jsonb_build_object(
      'field', 'totalWastageKg', 'label', 'Total Wastage (kg)',
      'oldValue', v_old_total_waste, 'newValue', v_new_total_waste
    ));
  END IF;
  IF v_old_net IS DISTINCT FROM v_new_net THEN
    v_derived_changes := v_derived_changes || jsonb_build_array(jsonb_build_object(
      'field', 'netUsableKg', 'label', 'Net Usable Output (kg)',
      'oldValue', v_old_net, 'newValue', v_new_net
    ));
  END IF;
  IF v_old_gross IS DISTINCT FROM v_new_gross THEN
    v_derived_changes := v_derived_changes || jsonb_build_array(jsonb_build_object(
      'field', 'grossProductionKg', 'label', 'Gross Production (kg)',
      'oldValue', v_old_gross, 'newValue', v_new_gross
    ));
  END IF;

  -- Check & cascade downstream sfg_goods rows linked by order_id when a single stage batch matches
  IF NULLIF(btrim(COALESCE(v_rec.order_id, '')), '') IS NOT NULL THEN
    SELECT count(*) FILTER (WHERE sfg_type = 'Printed Rolls'),
           count(*) FILTER (WHERE sfg_type IN ('Laminated Rolls', 'Laminated (Pass 1)')),
           count(*) FILTER (WHERE sfg_type IN ('Laminated (Pass 2)', 'Laminated Rolls (Pass 2)')),
           count(*) FILTER (WHERE sfg_type IN ('Slitted Rolls', 'Slitted')),
           count(*) FILTER (WHERE sfg_type IN ('Pouches', 'Pouching', 'Finished Goods (FG)'))
      INTO v_printing_sfg_count, v_l1_sfg_count, v_l2_sfg_count, v_slit_sfg_count, v_pouch_sfg_count
    FROM public.sfg_goods
    WHERE order_id = v_rec.order_id;

    FOR v_sfg IN
      SELECT * FROM public.sfg_goods
      WHERE order_id = v_rec.order_id
      FOR UPDATE
    LOOP
      v_stage_delta := NULL;
      v_sfg_old_net := COALESCE(v_sfg.total_net_kg, 0);
      v_sfg_new_net := v_sfg_old_net;
      v_sfg_old_m := COALESCE(v_sfg.total_meters, 0);
      v_sfg_new_m := v_sfg_old_m;

      IF v_sfg.sfg_type = 'Printed Rolls' AND v_printing_sfg_count = 1 THEN
        IF v_qty_print IS DISTINCT FROM COALESCE(v_rec.qty_first_pass_l1, v_rec.qty_printing, 0) THEN
          v_stage_delta := v_qty_print - COALESCE(v_rec.qty_first_pass_l1, v_rec.qty_printing, 0);
          v_sfg_new_net := private.pr4_round2(GREATEST(v_sfg_old_net + v_stage_delta, 0));
        END IF;
        IF v_m_print IS NOT NULL AND v_m_print IS DISTINCT FROM COALESCE(v_rec.actual_meters_printed, private.pr4_json_num(v_process, 'actualMetersPrinted')) THEN
          v_sfg_new_m := round(v_m_print);
        END IF;
      ELSIF v_sfg.sfg_type IN ('Laminated Rolls', 'Laminated (Pass 1)') AND v_l1_sfg_count = 1 THEN
        IF v_qty_l1 IS DISTINCT FROM COALESCE(v_rec.qty_lamination_l1, 0) THEN
          v_stage_delta := v_qty_l1 - COALESCE(v_rec.qty_lamination_l1, 0);
          v_sfg_new_net := private.pr4_round2(GREATEST(v_sfg_old_net + v_stage_delta, 0));
        END IF;
        IF v_m_l1 IS NOT NULL AND v_m_l1 IS DISTINCT FROM COALESCE(v_rec.lamination_meters_l1, private.pr4_json_num(v_process, 'laminationMetersL1')) THEN
          v_sfg_new_m := round(v_m_l1);
        END IF;
      ELSIF v_sfg.sfg_type IN ('Laminated (Pass 2)', 'Laminated Rolls (Pass 2)') AND v_l2_sfg_count = 1 THEN
        IF v_qty_l2 IS DISTINCT FROM COALESCE(v_rec.qty_second_pass_l2, 0) THEN
          v_stage_delta := v_qty_l2 - COALESCE(v_rec.qty_second_pass_l2, 0);
          v_sfg_new_net := private.pr4_round2(GREATEST(v_sfg_old_net + v_stage_delta, 0));
        END IF;
        IF v_m_l2 IS NOT NULL AND v_m_l2 IS DISTINCT FROM COALESCE(v_rec.lamination_meters_l2, private.pr4_json_num(v_process, 'laminationMetersL2')) THEN
          v_sfg_new_m := round(v_m_l2);
        END IF;
      ELSIF v_sfg.sfg_type IN ('Slitted Rolls', 'Slitted') AND v_slit_sfg_count = 1 THEN
        IF v_qty_slit IS DISTINCT FROM COALESCE(v_rec.qty_slitting, 0) THEN
          v_stage_delta := v_qty_slit - COALESCE(v_rec.qty_slitting, 0);
          v_sfg_new_net := private.pr4_round2(GREATEST(v_sfg_old_net + v_stage_delta, 0));
        END IF;
        IF v_m_slit IS NOT NULL AND v_m_slit IS DISTINCT FROM COALESCE(v_rec.slitting_meters, private.pr4_json_num(v_process, 'slittingMeters')) THEN
          v_sfg_new_m := round(v_m_slit);
        END IF;
      ELSIF v_sfg.sfg_type IN ('Pouches', 'Pouching', 'Finished Goods (FG)') AND v_pouch_sfg_count = 1 THEN
        IF v_qty_pouch IS DISTINCT FROM COALESCE(v_rec.qty_pouching, 0) THEN
          v_stage_delta := v_qty_pouch - COALESCE(v_rec.qty_pouching, 0);
          v_sfg_new_net := private.pr4_round2(GREATEST(v_sfg_old_net + v_stage_delta, 0));
        END IF;
        IF v_m_pouch IS NOT NULL AND v_m_pouch IS DISTINCT FROM COALESCE(v_rec.pouching_meters, private.pr4_json_num(v_process, 'pouchingMeters')) THEN
          v_sfg_new_m := round(v_m_pouch);
        END IF;
      END IF;

      IF v_sfg_new_net IS DISTINCT FROM v_sfg_old_net OR v_sfg_new_m IS DISTINCT FROM v_sfg_old_m THEN
        IF v_sfg_new_net < COALESCE(v_sfg.consumed_kg, 0) - 0.009 THEN
          v_blocks := array_append(v_blocks, pg_catalog.format('Cannot reduce SFG batch %s to %s kg because %s kg has already been consumed downstream.',
            v_sfg.sfg_batch_code, v_sfg_new_net, round(COALESCE(v_sfg.consumed_kg, 0), 2)));
          CONTINUE;
        END IF;
        v_sfg_new_avail := private.pr4_round2(GREATEST(v_sfg_new_net - COALESCE(v_sfg.consumed_kg, 0), 0));
        v_sfg_new_status := CASE
          WHEN v_sfg.status IN ('Dispatched', 'Partially Dispatched', 'Ready for Dispatch') THEN v_sfg.status
          WHEN COALESCE(v_sfg.consumed_kg, 0) > 0 AND v_sfg_new_avail <= 0.009 THEN 'Fully Consumed'
          WHEN COALESCE(v_sfg.consumed_kg, 0) > 0 THEN 'Partially Consumed'
          ELSE 'In Stock (WIP)'
        END;

        v_downstream := v_downstream || jsonb_build_array(jsonb_build_object(
          'table', 'sfg_goods',
          'id', v_sfg.sfg_batch_code,
          'label', 'SFG Batch ' || v_sfg.sfg_batch_code || ' (' || v_sfg.sfg_type || ')',
          'summary', pg_catalog.format('Net %s -> %s kg, Available %s -> %s kg, Meters %s -> %s m',
            round(v_sfg_old_net, 2), round(v_sfg_new_net, 2),
            round(COALESCE(v_sfg.available_kg, 0), 2), round(v_sfg_new_avail, 2),
            COALESCE(v_sfg_old_m, 0), COALESCE(v_sfg_new_m, 0))
        ));

        IF p_apply THEN
          v_sfg_notes := '{}'::jsonb;
          IF COALESCE(v_sfg.notes, '') LIKE '{%' THEN
            BEGIN
              v_sfg_notes := v_sfg.notes::jsonb;
            EXCEPTION WHEN OTHERS THEN
              v_sfg_notes := '{}'::jsonb;
            END;
          END IF;
          v_sfg_notes := v_sfg_notes || jsonb_build_object(
            'totalNetKg', v_sfg_new_net,
            'availableKg', v_sfg_new_avail,
            'totalMeters', v_sfg_new_m,
            'status', v_sfg_new_status
          );
          UPDATE public.sfg_goods
          SET total_net_kg = v_sfg_new_net,
              total_gross_kg = GREATEST(v_sfg_new_net, COALESCE(total_gross_kg, 0) + COALESCE(v_stage_delta, 0)),
              available_kg = v_sfg_new_avail,
              total_meters = v_sfg_new_m,
              status = v_sfg_new_status,
              notes = v_sfg_notes::text,
              updated_at = v_at
          WHERE id = v_sfg.id;
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- Check & cascade scrap store (public.sfg_scrap_items) when any wastage field changed
  IF to_regclass('public.sfg_scrap_items') IS NOT NULL
     AND NULLIF(btrim(COALESCE(v_rec.order_id, '')), '') IS NOT NULL
  THEN
    FOR v_scrap_row IN
      SELECT * FROM (VALUES
        ('printingPlainSettingWastageKg', 'print-scrap:' || v_rec.order_id || ':plain-setting', 'Printing', 'Plain Setting', 'printing', COALESCE(v_rec.printing_plain_setting_wastage_kg, 0), COALESCE(v_w_print_plain, 0)),
        ('printingWastageKg', 'print-scrap:' || v_rec.order_id || ':printing-wastage', 'Printing', 'Printing Wastage', 'printing', COALESCE(v_rec.printing_wastage_kg, 0), COALESCE(v_w_print, 0)),
        ('laminationPlainSubstrateWastageKg', 'job-scrap:' || v_rec.order_id || ':lamination-plain-substrate', 'Lamination', 'Lamination Plain Substrate', 'lamination', COALESCE(v_rec.lamination_plain_substrate_wastage_kg, 0), COALESCE(v_w_lam_plain_l1, 0)),
        ('laminationPlainSubstrateWastageL2Kg', 'job-scrap:' || v_rec.order_id || ':lamination-plain-substrate-l2', 'Lamination', 'Lamination Plain Substrate (L2)', 'lamination', COALESCE(v_rec.lamination_plain_substrate_wastage_l2_kg, 0), COALESCE(v_w_lam_plain_l2, 0)),
        ('laminateWastageKg', 'job-scrap:' || v_rec.order_id || ':laminate-wastage', 'Lamination', 'Laminate Wastage', 'lamination', COALESCE(v_rec.laminate_wastage_kg, 0), COALESCE(v_w_laminate, 0)),
        ('printedWastageKg', 'job-scrap:' || v_rec.order_id || ':printed-defect', 'Inspection', 'Printed Defect Wastage', 'inspection', COALESCE(v_rec.printed_wastage_kg, 0), COALESCE(v_w_printed, 0)),
        ('trimWastageKg', 'job-scrap:' || v_rec.order_id || ':trim-wastage', 'Slitting', 'Trim Wastage', 'slitting', COALESCE(v_rec.trim_wastage_kg, 0), COALESCE(v_w_trim, 0)),
        ('pouchingScrapKg', 'job-scrap:' || v_rec.order_id || ':pouching-scrap', 'Pouching', 'Pouching Scrap', 'pouching', COALESCE(v_rec.pouching_scrap_kg, 0), COALESCE(v_w_pouch, 0))
      ) AS s(field_key, scrap_id, stage_name, type_name, src, old_kg, new_kg)
      WHERE s.old_kg IS DISTINCT FROM s.new_kg
    LOOP
      SELECT payload INTO v_existing_scrap
      FROM public.sfg_scrap_items
      WHERE id = v_scrap_row.scrap_id
      FOR UPDATE;

      v_downstream := v_downstream || jsonb_build_array(jsonb_build_object(
        'table', 'sfg_scrap_items',
        'id', v_scrap_row.scrap_id,
        'label', 'Scrap Store (' || v_scrap_row.stage_name || ' / ' || v_scrap_row.type_name || ')',
        'summary', CASE
          WHEN v_scrap_row.new_kg <= 0 THEN pg_catalog.format('Remove %s kg entry (0 kg after correction)', round(v_scrap_row.old_kg, 2))
          ELSE pg_catalog.format('Scrap qty %s -> %s kg', round(v_scrap_row.old_kg, 2), round(v_scrap_row.new_kg, 2))
        END
      ));

      IF p_apply THEN
        IF v_scrap_row.new_kg <= 0 THEN
          DELETE FROM public.sfg_scrap_items WHERE id = v_scrap_row.scrap_id;
        ELSE
          v_scrap_rate := COALESCE(private.pr4_json_num(v_existing_scrap, 'ratePerKg'), 0);
          v_scrap_payload := COALESCE(v_existing_scrap, '{}'::jsonb) || jsonb_build_object(
            'id', v_scrap_row.scrap_id,
            'orderId', v_rec.order_id,
            'jobNo', COALESCE(NULLIF(v_rec.job_code, ''), v_rec.order_id),
            'jobCode', COALESCE(NULLIF(v_rec.job_code, ''), v_rec.order_id),
            'jobName', v_rec.job_name,
            'clientName', COALESCE(v_rec.client_name, ''),
            'scrapQtyKg', v_scrap_row.new_kg,
            'wastageKg', v_scrap_row.new_kg,
            'defectCategory', v_scrap_row.type_name,
            'type', v_scrap_row.type_name,
            'stage', v_scrap_row.stage_name,
            'source', v_scrap_row.src,
            'productionRecordId', v_rec.id,
            'sourceRecordId', v_rec.id,
            'valueRs', CASE WHEN v_scrap_rate > 0 THEN round(v_scrap_row.new_kg * v_scrap_rate, 2) ELSE COALESCE(private.pr4_json_num(v_existing_scrap, 'valueRs'), 0) END,
            'updatedAt', v_at
          );
          INSERT INTO public.sfg_scrap_items (id, payload, created_at, updated_at)
          VALUES (v_scrap_row.scrap_id, v_scrap_payload, v_at, v_at)
          ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = v_at;
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- Check linked orders sync when press metrics or input rolls changed
  IF v_has_order AND (v_print_changed OR v_ledger_roll_touched) THEN
    v_downstream := v_downstream || jsonb_build_array(jsonb_build_object(
      'table', 'orders',
      'id', v_order.id,
      'label', 'Order Press Metrics (' || v_order.id || ')',
      'summary', pg_catalog.format('actual_meters_printed: %s m; printed_output_kg: %s kg',
        COALESCE(round(v_m_print), 0), round(v_qty_print, 2))
    ));
  END IF;

  -- Always include production_records, production_record_flags, and audit_logs when changes exist
  IF jsonb_array_length(v_field_changes) > 0 OR jsonb_array_length(v_roll_changes) > 0 THEN
    v_downstream := jsonb_build_array(
      jsonb_build_object(
        'table', 'production_records',
        'id', v_rec.id,
        'label', 'Production Record ' || v_rec.id,
        'summary', pg_catalog.format('%s field(s), %s roll update(s); total wastage %s -> %s kg',
          jsonb_array_length(v_field_changes), jsonb_array_length(v_roll_changes),
          round(v_old_total_waste, 2), round(v_new_total_waste, 2))
      )
    ) || v_downstream || jsonb_build_array(
      jsonb_build_object(
        'table', 'production_record_flags',
        'id', v_rec.id,
        'label', 'Server Validation Checks (R01..R20)',
        'summary', 'Re-evaluate all 20 post-save checks against updated figures'
      ),
      jsonb_build_object(
        'table', 'audit_logs',
        'id', 'NEW',
        'label', 'Audit Log & Correction History',
        'summary', 'Log old value, new value, actor (' || v_actor_name || '), and timestamp'
      )
    );
  END IF;

  IF NOT p_apply THEN
    RETURN jsonb_build_object(
      'ok', cardinality(v_blocks) = 0,
      'blocked', cardinality(v_blocks) > 0,
      'blocks', to_jsonb(v_blocks),
      'recordId', v_rec.id,
      'orderId', v_rec.order_id,
      'jobName', v_rec.job_name,
      'fieldChanges', v_field_changes,
      'derivedChanges', v_derived_changes,
      'rollChanges', v_roll_changes,
      'downstream', v_downstream
    );
  END IF;

  IF cardinality(v_blocks) > 0 THEN
    RAISE EXCEPTION '%', array_to_string(v_blocks, ' ')
      USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(v_field_changes) = 0 AND jsonb_array_length(v_roll_changes) = 0 THEN
    RAISE EXCEPTION 'No changes were detected to apply.'
      USING ERRCODE = '22023';
  END IF;

  -- =======================================================================
  -- APPLY ALL UPDATES ATOMICALLY
  -- =======================================================================

  -- Sync linked order BEFORE production_records update so roll ledger trigger reads updated order inputRollsList
  IF v_has_order AND (v_print_changed OR v_ledger_roll_touched) THEN
    IF v_ledger_roll_touched THEN
      v_order_details := jsonb_set(v_order_details, '{inputRollsList}', v_order_inputs, true);
    END IF;
    IF v_m_print IS NOT NULL THEN
      v_order_details := jsonb_set(v_order_details, '{actualMetersPrinted}', to_jsonb(round(v_m_print)), true);
    END IF;
    IF v_wm_print IS NOT NULL THEN
      v_order_details := jsonb_set(v_order_details, '{printingWasteMeters}', to_jsonb(round(v_wm_print)), true);
    END IF;
    v_order_details := jsonb_set(v_order_details, '{printedOutputKg}', to_jsonb(private.pr4_round2(v_qty_print)), true);

    UPDATE public.orders
    SET actual_meters_printed = COALESCE(round(v_m_print), actual_meters_printed),
        printed_output_kg = CASE WHEN v_print_changed THEN private.pr4_round2(v_qty_print) ELSE printed_output_kg END,
        job_details = v_order_details
    WHERE id = v_order.id;
  END IF;

  -- Sync process_logs JSON copy
  v_process := v_process || jsonb_strip_nulls(jsonb_build_object(
    'actualMetersPrinted', CASE WHEN v_m_print IS NOT NULL THEN round(v_m_print) ELSE NULL END,
    'laminationMetersL1', CASE WHEN v_m_l1 IS NOT NULL THEN round(v_m_l1) ELSE NULL END,
    'laminationMetersL2', CASE WHEN v_m_l2 IS NOT NULL THEN round(v_m_l2) ELSE NULL END,
    'slittingMeters', CASE WHEN v_m_slit IS NOT NULL THEN round(v_m_slit) ELSE NULL END,
    'pouchingMeters', CASE WHEN v_m_pouch IS NOT NULL THEN round(v_m_pouch) ELSE NULL END,
    'printingWasteMeters', CASE WHEN v_wm_print IS NOT NULL THEN round(v_wm_print) ELSE NULL END,
    'laminationWasteMetersL1', CASE WHEN v_wm_l1 IS NOT NULL THEN round(v_wm_l1) ELSE NULL END,
    'laminationWasteMetersL2', CASE WHEN v_wm_l2 IS NOT NULL THEN round(v_wm_l2) ELSE NULL END,
    'slittingWasteMeters', CASE WHEN v_wm_slit IS NOT NULL THEN round(v_wm_slit) ELSE NULL END,
    'pouchingWasteMeters', CASE WHEN v_wm_pouch IS NOT NULL THEN round(v_wm_pouch) ELSE NULL END,
    'actualAdhesiveGsmL2', v_adh_gsm_l2
  )) || jsonb_build_object(
    'qtyPrinting', v_qty_print,
    'qtyFirstPassL1', v_qty_print,
    'qtyLaminationL1', v_qty_l1,
    'qtySecondPassL2', v_qty_l2,
    'qtySlitting', v_qty_slit,
    'qtyPouching', v_qty_pouch,
    'qtyPouchingPcs', v_qty_pouch_pcs,
    'qtyDispatch', v_qty_dispatch,
    'printingPlainSettingWastageKg', v_w_print_plain,
    'printingWastageKg', v_w_print,
    'laminationPlainSubstrateWastageKg', v_w_lam_plain_l1,
    'laminationPlainSubstrateWastageL2Kg', v_w_lam_plain_l2,
    'printedWastageKg', v_w_printed,
    'laminateWastageKg', v_w_laminate,
    'trimWastageKg', v_w_trim,
    'pouchingScrapKg', v_w_pouch,
    'adhesiveConsumedL1Kg', v_adh_l1,
    'adhesiveConsumedL2Kg', v_adh_l2,
    'paperCoreConsumedKg', v_core_kg,
    'zipperConsumedKg', v_zip_kg,
    'zipperConsumedM', v_zip_m,
    'actualInkGsm', v_ink_gsm,
    'actualAdhesiveGsm', v_adh_gsm_l1,
    'totalWastageKg', v_new_total_waste,
    'totalScrapQtyKg', v_new_total_waste,
    'netUsableKg', v_new_net,
    'grossProductionKg', v_new_gross,
    'totalProductionQtyKg', v_new_gross,
    'wastagePercentage', v_new_waste_pct,
    'overallScrapPctOfOutput', v_new_waste_pct,
    'overallScrapPctOfDispatch', v_new_dispatch_waste_pct,
    'materialsList', v_materials,
    'inputRollsList', v_input_rolls,
    'outputRolls', v_output_rolls,
    'rollsBreakdown', v_output_rolls,
    'notes', v_notes
  );

  -- Update production_records (fires production_record_roll_ledger & production_record_server_checks)
  PERFORM pg_catalog.set_config('samyakflexi.admin_correction', 'on', true);
  INSERT INTO private.pr4_active_corrections (txid, record_id)
  VALUES (pg_catalog.txid_current(), v_rec.id)
  ON CONFLICT (txid, record_id) DO NOTHING;
  BEGIN
    UPDATE public.production_records
    SET qty_printing = v_qty_print,
        qty_first_pass_l1 = v_qty_print,
        qty_lamination_l1 = v_qty_l1,
        qty_second_pass_l2 = v_qty_l2,
        qty_slitting = v_qty_slit,
        qty_pouching = v_qty_pouch,
        qty_pouching_pcs = v_qty_pouch_pcs,
        qty_dispatch = v_qty_dispatch,
        actual_meters_printed = v_m_print,
        lamination_meters_l1 = v_m_l1,
        lamination_meters_l2 = v_m_l2,
        slitting_meters = v_m_slit,
        pouching_meters = v_m_pouch,
        printing_waste_meters = v_wm_print,
        lamination_waste_meters_l1 = v_wm_l1,
        lamination_waste_meters_l2 = v_wm_l2,
        slitting_waste_meters = v_wm_slit,
        pouching_waste_meters = v_wm_pouch,
        printing_plain_setting_wastage_kg = v_w_print_plain,
        printing_wastage_kg = v_w_print,
        lamination_plain_substrate_wastage_kg = v_w_lam_plain_l1,
        lamination_plain_substrate_wastage_l2_kg = v_w_lam_plain_l2,
        printed_wastage_kg = v_w_printed,
        laminate_wastage_kg = v_w_laminate,
        trim_wastage_kg = v_w_trim,
        pouching_scrap_kg = v_w_pouch,
        adhesive_consumed_l1_kg = v_adh_l1,
        adhesive_consumed_l2_kg = v_adh_l2,
        paper_core_consumed_kg = v_core_kg,
        zipper_consumed_kg = v_zip_kg,
        zipper_consumed_m = v_zip_m,
        actual_ink_gsm = v_ink_gsm,
        actual_adhesive_gsm = v_adh_gsm_l1,
        actual_adhesive_gsm_l2 = v_adh_gsm_l2,
        total_wastage_kg = v_new_total_waste,
        net_usable_kg = v_new_net,
        gross_production_kg = v_new_gross,
        wastage_percentage = v_new_waste_pct,
        overall_scrap_pct_of_output = v_new_waste_pct,
        overall_scrap_pct_of_dispatch = v_new_dispatch_waste_pct,
        materials_list = v_materials,
        input_rolls_list = v_input_rolls,
        output_rolls = v_output_rolls,
        rolls_breakdown = v_output_rolls,
        notes = v_notes,
        process_logs = v_process
    WHERE id = v_rec.id;
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('samyakflexi.admin_correction', 'off', true);
    DELETE FROM private.pr4_active_corrections
    WHERE txid = pg_catalog.txid_current()
      AND record_id = v_rec.id;
    RAISE;
  END;
  DELETE FROM private.pr4_active_corrections
  WHERE txid = pg_catalog.txid_current()
    AND record_id = v_rec.id;
  PERFORM pg_catalog.set_config('samyakflexi.admin_correction', 'off', true);

  -- Update balance roll length_meters on inventory_rolls after roll ledger trigger runs
  IF v_ledger_roll_touched THEN
    FOR v_new_roll IN SELECT value FROM jsonb_array_elements(v_input_rolls)
    LOOP
      v_code := btrim(COALESCE(v_new_roll ->> 'barcodeId', v_new_roll ->> 'barcode', ''));
      v_new_bal_m := private.pr4_json_num(v_new_roll, 'balanceLengthMeters');
      IF v_code <> '' AND v_new_bal_m IS NOT NULL THEN
        UPDATE public.inventory_rolls
        SET length_meters = round(v_new_bal_m)
        WHERE lower(btrim(barcode_id)) = lower(v_code || '-BAL')
          AND NOT private.roll_status_blocked(status)
          AND lower(btrim(COALESCE(status, ''))) <> 'issued'
          AND COALESCE(status, '') NOT ILIKE 'issued to%'
          AND NOT EXISTS (
            SELECT 1 FROM public.inventory_ledger_entries AS onward
            WHERE lower(btrim(onward.barcode)) = lower(btrim(v_code || '-BAL'))
              AND onward.entry_kind = 'issue'
          )
          AND (
            NULLIF(btrim(COALESCE(order_id, '')), '') IS NULL
            OR (
              NULLIF(btrim(COALESCE(v_rec.order_id, '')), '') IS NOT NULL
              AND lower(btrim(order_id)) = lower(btrim(v_rec.order_id))
            )
          );
      END IF;
    END LOOP;
  END IF;

  -- Record structured correction history
  v_corr_id := 'CORR-' || to_char(v_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS')
    || '-' || substr(pg_catalog.md5(v_rec.id || v_uid::text || v_at::text || pg_catalog.random()::text), 1, 6);

  INSERT INTO public.production_record_corrections (
    id, production_record_id, order_id, job_code, job_name, reason,
    changes, downstream_changes, corrected_by_id, corrected_by_name, corrected_by_role, corrected_at
  ) VALUES (
    v_corr_id, v_rec.id, v_rec.order_id, v_rec.job_code, v_rec.job_name, v_reason,
    v_field_changes || v_roll_changes, v_downstream, v_uid, v_actor_name, v_actor_role, v_at
  );

  SELECT array_agg(pg_catalog.format('%s: %s -> %s', COALESCE(c ->> 'label', c ->> 'field'), COALESCE(c ->> 'oldValue', 'blank'), COALESCE(c ->> 'newValue', 'blank')))
    INTO v_change_texts
  FROM jsonb_array_elements(v_field_changes || v_roll_changes) AS c;

  v_audit_details := left(pg_catalog.format(
    'Admin corrected production record %s (%s): %s%s | Reason: %s',
    v_rec.id,
    v_rec.job_name,
    COALESCE(array_to_string(v_change_texts, '; '), 'No scalar changes'),
    CASE WHEN cardinality(v_bal_notes) > 0 THEN ' | ' || array_to_string(v_bal_notes, '; ') ELSE '' END,
    v_reason
  ), 4000);

  ALTER TABLE public.audit_logs
    ADD COLUMN IF NOT EXISTS actor_id uuid;

  INSERT INTO public.audit_logs (
    id, username, user_role, action_type, module, details, target_id, created_at, actor_id
  ) VALUES (
    'LOG-' || to_char(v_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS')
      || '-' || substr(pg_catalog.md5(v_corr_id || v_uid::text), 1, 8),
    v_actor_name,
    v_actor_role,
    'UPDATE',
    'Production Records',
    v_audit_details,
    v_rec.id,
    v_at,
    v_uid
  );

  IF to_regclass('public.production_record_flags') IS NOT NULL THEN
    SELECT total_rules, evaluated_count, passed_count, failed_count, na_count, is_flagged, flags, evaluated_at
      INTO v_flags_row
    FROM public.production_record_flags
    WHERE record_id = v_rec.id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'correctionId', v_corr_id,
    'recordId', v_rec.id,
    'orderId', v_rec.order_id,
    'correctedBy', v_actor_name,
    'correctedAt', v_at,
    'reason', v_reason,
    'fieldChanges', v_field_changes,
    'derivedChanges', v_derived_changes,
    'rollChanges', v_roll_changes,
    'downstream', v_downstream,
    'serverChecks', CASE WHEN v_flags_row.evaluated_at IS NOT NULL THEN jsonb_build_object(
      'totalRules', v_flags_row.total_rules,
      'evaluatedCount', v_flags_row.evaluated_count,
      'passedCount', v_flags_row.passed_count,
      'failedCount', v_flags_row.failed_count,
      'naCount', v_flags_row.na_count,
      'isFlagged', v_flags_row.is_flagged,
      'flags', v_flags_row.flags,
      'evaluatedAt', v_flags_row.evaluated_at
    ) ELSE NULL END
  );
END;
$$;

REVOKE ALL ON FUNCTION private.realize_roll_issue(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.pr4_correct_production_record(text, jsonb, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.pr4_correct_production_record(text, jsonb, text, boolean) TO authenticated;

-- BA: Guard stamp_balance_roll_length() so a creator balance_receipt upsert never
-- rewrites length_meters on a -BAL owned by another order or issued/blocked.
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
    WHERE lower(btrim(barcode_id)) = lower(btrim(COALESCE(NEW.barcode, '')))
      AND NOT private.roll_status_blocked(status)
      AND lower(btrim(COALESCE(status, ''))) <> 'issued'
      AND COALESCE(status, '') NOT ILIKE 'issued to%'
      AND (
        NULLIF(btrim(COALESCE(order_id, '')), '') IS NULL
        OR (
          NULLIF(btrim(COALESCE(NEW.order_id, '')), '') IS NOT NULL
          AND lower(btrim(order_id)) = lower(btrim(NEW.order_id))
        )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.inventory_ledger_entries AS onward
        WHERE onward.entry_kind = 'issue'
          AND lower(btrim(onward.barcode)) = lower(btrim(public.inventory_rolls.barcode_id))
      );
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.stamp_balance_roll_length() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.stamp_balance_roll_length() TO authenticated;


-- CH(3): Also re-realize held issue rows whose record_consumed is NULL (set-0 / remove-hold)
-- on subsequent production_records re-saves so stale holds clear once -BAL returns.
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
    IF NOT private.can_any(ARRAY['printing_scheduler', 'production_records', 'inventory']::text[]) THEN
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
          AND (issue.record_consumed IS NOT NULL OR COALESCE(issue.stock_held, false) = true)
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
