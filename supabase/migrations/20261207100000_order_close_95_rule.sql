-- Order Close 95% Rule:
-- 1. Seeds setting order_close_dispatch_pct = 95 (clamped 50..100, default 95)
--    via private.order_close_dispatch_pct(); leaves order_close_tolerance_pct
--    row in place for rollback without reading it.
-- 2. Adds private.sfg_non_pending_statuses() and private.order_pending_stock_kg(text)
--    matching strictly via private.clean_order_id(order_id) = private.clean_order_id(p_order_id), excluding Dispatched /
--    Fully Consumed / Consumed / Reversed / Reverted / Scrapped, available_kg > 0.05,
--    and excluding SFG-LOT-% reusable lots.
-- 3. Adds orders.close_dispatched_kg, backfills existing auto-closed Completed orders
--    only when strict dispatched > 0 (zero-dispatch auto closes stay NULL and are
--    re-checked / may reopen on apply), and rewrites private.refresh_order_dispatch_status
--    to close strictly above pct% dispatched with pending <= 0.05 and only reopen an
--    auto-closed order when dispatched kg drops below close_dispatched_kg - 0.01 (or <= 0 / NULL).
-- 4. Adds statement-level AFTER INSERT, AFTER UPDATE, and AFTER DELETE triggers on
--    public.sfg_goods (REFERENCING transition tables) to refresh order close status
--    when stock changes or is deleted.
-- 5. Updates private.guard_delivery_challan_write to use private.order_close_dispatch_pct().
-- 6. Aligns public.guard_manual_order_close with private.app_roles() (assigned_roles).

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS close_dispatched_kg numeric;

DO $$
BEGIN
  IF to_regclass('public.system_settings') IS NOT NULL THEN
    INSERT INTO public.system_settings (setting_key, setting_value)
    VALUES ('order_close_dispatch_pct', '95')
    ON CONFLICT (setting_key) DO NOTHING;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.guard_order_close_dispatch_pct()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_key text;
BEGIN
  v_key := lower(COALESCE(CASE WHEN TG_OP = 'DELETE' THEN OLD.setting_key ELSE NEW.setting_key END, ''));
  IF v_key NOT IN ('order_close_dispatch_pct', 'order_auto_close_enabled', 'order_close_tolerance_pct') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF auth.uid() IS NULL AND COALESCE(current_setting('role', true), '') NOT IN ('authenticated', 'anon') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF to_regprocedure('private.app_roles()') IS NOT NULL AND ('Admin' = ANY (private.app_roles())) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  ELSIF to_regprocedure('private.has_role(text[])') IS NOT NULL AND private.has_role(ARRAY['Admin']) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Only an Admin can edit order close settings'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.guard_order_close_dispatch_pct() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.guard_order_close_dispatch_pct() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.guard_order_close_dispatch_pct() TO authenticated;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.system_settings') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS system_settings_guard_order_close_dispatch_pct ON public.system_settings;
    CREATE TRIGGER system_settings_guard_order_close_dispatch_pct
      BEFORE INSERT OR UPDATE OR DELETE ON public.system_settings
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_order_close_dispatch_pct();
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.order_close_dispatch_pct()
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  raw_val text;
  parsed numeric;
BEGIN
  IF to_regclass('public.system_settings') IS NOT NULL THEN
    SELECT setting_value INTO raw_val
    FROM public.system_settings
    WHERE setting_key = 'order_close_dispatch_pct';
  END IF;
  IF btrim(COALESCE(raw_val, '')) ~ '^[+-]?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$' THEN
    parsed := btrim(raw_val)::numeric;
    IF parsed <= 0 THEN
      RETURN 95::numeric;
    END IF;
    RETURN GREATEST(50::numeric, LEAST(100::numeric, parsed));
  END IF;
  RETURN 95::numeric;
END;
$$;

CREATE OR REPLACE FUNCTION private.sfg_non_pending_statuses()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT ARRAY['dispatched', 'fully consumed', 'consumed', 'reversed', 'reverted', 'scrapped']::text[];
$$;

CREATE OR REPLACE FUNCTION private.order_pending_stock_kg(p_order_id text)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  total_pending numeric := 0;
  v_order_id text := private.clean_order_id(p_order_id);
BEGIN
  IF v_order_id = '' THEN
    RETURN 0::numeric;
  END IF;
  SELECT COALESCE(SUM(
    COALESCE(s.available_kg, GREATEST(COALESCE(s.total_net_kg, 0) - COALESCE(s.consumed_kg, 0), 0))
  ), 0)
  INTO total_pending
  FROM public.sfg_goods AS s
  WHERE private.clean_order_id(s.order_id) = v_order_id
    AND COALESCE(s.available_kg, GREATEST(COALESCE(s.total_net_kg, 0) - COALESCE(s.consumed_kg, 0), 0)) > 0.05
    AND NOT (lower(btrim(COALESCE(s.status, ''))) = ANY (private.sfg_non_pending_statuses()))
    AND COALESCE(s.sfg_batch_code, '') NOT LIKE 'SFG-LOT-%';
  RETURN COALESCE(total_pending, 0::numeric);
END;
$$;

DROP FUNCTION IF EXISTS private.write_order_dispatch_status(text, text, text, text, timestamptz, text, text);

CREATE OR REPLACE FUNCTION private.write_order_dispatch_status(
  p_order_id text,
  p_status text,
  p_close_mode text,
  p_closed_by text,
  p_closed_at timestamptz,
  p_close_reason text,
  p_warning text,
  p_close_dispatched_kg numeric DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  row public.orders%ROWTYPE;
  display_name text;
  envelope jsonb := '{}'::jsonb;
  raw_env text;
  delim_at integer;
  details jsonb;
  parsed boolean := false;
BEGIN
  PERFORM set_config('samyak.dispatch_status_write', '1', true);
  SELECT * INTO row FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF row.status IS NOT DISTINCT FROM p_status
     AND row.close_mode IS NOT DISTINCT FROM p_close_mode
     AND row.closed_by IS NOT DISTINCT FROM p_closed_by
     AND row.close_reason IS NOT DISTINCT FROM p_close_reason
     AND row.over_dispatch_warning IS NOT DISTINCT FROM p_warning
     AND row.close_dispatched_kg IS NOT DISTINCT FROM p_close_dispatched_kg
     AND (
       (p_closed_at IS NULL AND row.closed_at IS NULL)
       OR (p_closed_at IS NOT NULL AND row.closed_at IS NOT NULL)
     ) THEN
    RETURN;
  END IF;

  display_name := split_part(coalesce(row.job_name, ''), ' ||| ', 1);
  delim_at := position(' ||| ' IN coalesce(row.job_name, ''));
  IF delim_at > 0 THEN
    raw_env := substring(row.job_name FROM delim_at + 5);
    BEGIN
      envelope := raw_env::jsonb;
      parsed := jsonb_typeof(envelope) = 'object';
    EXCEPTION WHEN others THEN
      parsed := false;
    END;
  ELSE
    parsed := true;
  END IF;
  IF NOT parsed OR envelope IS NULL OR jsonb_typeof(envelope) IS DISTINCT FROM 'object' THEN
    envelope := '{}'::jsonb;
  END IF;
  details := private.patch_order_close_json(envelope->'jobDetails', p_close_mode, p_closed_by, p_closed_at, p_close_reason, p_warning);
  details := jsonb_set(
    details,
    '{closeDispatchedKg}',
    CASE WHEN p_close_dispatched_kg IS NULL THEN 'null'::jsonb ELSE to_jsonb(p_close_dispatched_kg) END,
    true
  );
  IF parsed THEN
    envelope := jsonb_set(envelope, '{jobDetails}', details, true);
  END IF;

  UPDATE public.orders
  SET status = p_status,
      close_mode = p_close_mode,
      closed_by = p_closed_by,
      closed_at = p_closed_at,
      close_reason = p_close_reason,
      over_dispatch_warning = p_warning,
      close_dispatched_kg = p_close_dispatched_kg,
      job_details = jsonb_set(
        private.patch_order_close_json(
          CASE WHEN jsonb_typeof(job_details) = 'object' THEN job_details ELSE '{}'::jsonb END,
          p_close_mode, p_closed_by, p_closed_at, p_close_reason, p_warning
        ),
        '{closeDispatchedKg}',
        CASE WHEN p_close_dispatched_kg IS NULL THEN 'null'::jsonb ELSE to_jsonb(p_close_dispatched_kg) END,
        true
      ),
      job_name = CASE
        WHEN parsed THEN display_name || ' ||| ' || envelope::text
        ELSE job_name
      END
  WHERE id = p_order_id;
END;
$$;

-- Backfill close_dispatched_kg ONLY where strict dispatched kg > 0 so existing
-- valid auto-closed Completed orders stay closed; orders with 0 strict dispatch
-- stay NULL and are re-checked below by private.refresh_order_dispatch_status.
UPDATE public.orders AS o
SET close_dispatched_kg = private.order_dispatched_kg(o.id, private.clean_job_name(o.job_name))
WHERE o.status = 'Completed'
  AND COALESCE(o.close_mode, '') = 'auto'
  AND o.close_dispatched_kg IS NULL
  AND COALESCE(private.order_dispatched_kg(o.id, private.clean_job_name(o.job_name)), 0) > 0;

CREATE OR REPLACE FUNCTION private.refresh_order_dispatch_status(p_order_id text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  row public.orders%ROWTYPE;
  job_key text;
  enabled_raw text;
  enabled boolean := true;
  pct numeric := 95;
  dispatched numeric := 0;
  pending numeric := 0;
  order_qty numeric := 0;
  ratio numeric;
  qualifies boolean := false;
  next_status text;
BEGIN
  SELECT * INTO row FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF to_regclass('public.system_settings') IS NOT NULL THEN
    SELECT setting_value INTO enabled_raw FROM public.system_settings WHERE setting_key = 'order_auto_close_enabled';
  END IF;
  IF lower(btrim(coalesce(enabled_raw, ''))) IN ('false', '0') THEN
    enabled := false;
  END IF;
  IF NOT enabled THEN
    RETURN;
  END IF;
  IF coalesce(row.order_type, '') = 'Rotogravure Cylinder'
     OR coalesce(row.job_details->>'materialFormat', '') = 'Rotogravure Cylinder'
     OR coalesce(row.job_details->>'orderType', '') = 'Rotogravure Cylinder'
     OR lower(coalesce(row.job_details->>'isCylinderOrder', '')) IN ('true', 't') THEN
    RETURN;
  END IF;
  IF coalesce(row.close_mode, '') = 'manual'
     OR coalesce(row.job_details->>'closeMode', '') = 'manual' THEN
    RETURN;
  END IF;
  IF row.status = 'Cancelled' THEN
    RETURN;
  END IF;
  IF row.status = 'Completed' AND coalesce(row.close_mode, '') IS DISTINCT FROM 'auto' THEN
    RETURN;
  END IF;

  pct := private.order_close_dispatch_pct();
  job_key := private.clean_job_name(row.job_name);
  dispatched := COALESCE(private.order_dispatched_kg(row.id, job_key), 0);
  pending := COALESCE(private.order_pending_stock_kg(row.id), 0);
  order_qty := COALESCE(row.order_qty_kg, 0);

  IF order_qty > 0 THEN
    ratio := dispatched / order_qty;
  END IF;

  qualifies := dispatched > 0
    AND order_qty > 0
    AND ratio IS NOT NULL
    AND ratio > (pct / 100.0)
    AND pending <= 0.05;

  IF qualifies THEN
    PERFORM private.write_order_dispatch_status(
      row.id,
      'Completed',
      'auto',
      'auto-close',
      CASE WHEN row.close_mode = 'auto' AND row.closed_at IS NOT NULL THEN row.closed_at ELSE now() END,
      'Dispatched ' || trim(to_char(dispatched, 'FM999999990.00'))
        || ' kg is above '
        || trim(to_char(pct, 'FM999990.##'))
        || '% of order quantity '
        || trim(to_char(order_qty, 'FM999999990.00'))
        || ' kg with no pending SFG/FG stock.',
      NULL,
      dispatched
    );
    RETURN;
  END IF;

  IF row.status = 'Completed' AND row.close_mode = 'auto' THEN
    IF COALESCE(row.close_dispatched_kg, 0) <= 0
       OR dispatched <= 0
       OR dispatched < row.close_dispatched_kg - 0.01 THEN
      next_status := CASE WHEN dispatched > 0 AND order_qty > 0 THEN 'Balance Dispatch Pending' ELSE 'In Production' END;
      PERFORM private.write_order_dispatch_status(row.id, next_status, NULL, NULL, NULL, NULL, NULL, NULL);
    END IF;
    RETURN;
  END IF;

  IF dispatched > 0 AND order_qty > 0 AND row.status IS DISTINCT FROM 'On Hold' THEN
    IF row.status IS DISTINCT FROM 'Balance Dispatch Pending' THEN
      PERFORM private.write_order_dispatch_status(row.id, 'Balance Dispatch Pending', NULL, NULL, NULL, NULL, NULL, NULL);
    END IF;
    RETURN;
  END IF;

  IF row.status IN ('Balance Dispatch Pending', 'Partially Dispatched') AND dispatched <= 0 AND row.status IS DISTINCT FROM 'On Hold' THEN
    PERFORM private.write_order_dispatch_status(row.id, 'In Production', NULL, NULL, NULL, NULL, NULL, NULL);
    RETURN;
  END IF;

  IF row.over_dispatch_warning IS NOT NULL THEN
    PERFORM private.write_order_dispatch_status(
      row.id, row.status, row.close_mode, row.closed_by, row.closed_at, row.close_reason, NULL, row.close_dispatched_kg
    );
  END IF;
END;
$$;

-- Re-check any auto-closed Completed order whose strict dispatch is 0 (close_dispatched_kg NULL/0)
-- so bogus cross-order auto-closes (e.g. ORD-2026-276) reopen cleanly on migration apply.
DO $$
DECLARE
  v_order record;
BEGIN
  FOR v_order IN
    SELECT id
    FROM public.orders
    WHERE status = 'Completed'
      AND COALESCE(close_mode, '') = 'auto'
      AND COALESCE(close_dispatched_kg, 0) <= 0
  LOOP
    PERFORM private.refresh_order_dispatch_status(v_order.id);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION private.refresh_sfg_goods_insert_order_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order_ids text[];
BEGIN
  SELECT COALESCE(array_agg(DISTINCT o.id), ARRAY[]::text[])
  INTO v_order_ids
  FROM new_rows AS n
  JOIN public.orders AS o
    ON private.clean_order_id(o.id) = private.clean_order_id(n.order_id)
  WHERE private.clean_order_id(n.order_id) <> '';
  PERFORM private.refresh_orders_dispatch_status(v_order_ids);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.refresh_sfg_goods_update_order_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order_ids text[];
BEGIN
  SELECT COALESCE(array_agg(DISTINCT oid), ARRAY[]::text[])
  INTO v_order_ids
  FROM (
    SELECT o.id AS oid
    FROM new_rows AS n
    JOIN old_rows AS old_r ON old_r.id = n.id
    JOIN public.orders AS o
      ON private.clean_order_id(o.id) = private.clean_order_id(n.order_id)
    WHERE (n.available_kg IS DISTINCT FROM old_r.available_kg
           OR n.status IS DISTINCT FROM old_r.status
           OR n.order_id IS DISTINCT FROM old_r.order_id)
      AND private.clean_order_id(n.order_id) <> ''
    UNION
    SELECT o.id AS oid
    FROM old_rows AS old_r
    JOIN new_rows AS n ON n.id = old_r.id
    JOIN public.orders AS o
      ON private.clean_order_id(o.id) = private.clean_order_id(old_r.order_id)
    WHERE n.order_id IS DISTINCT FROM old_r.order_id
      AND private.clean_order_id(old_r.order_id) <> ''
  ) AS changed;
  PERFORM private.refresh_orders_dispatch_status(v_order_ids);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.refresh_sfg_goods_delete_order_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order_ids text[];
BEGIN
  SELECT COALESCE(array_agg(DISTINCT o.id), ARRAY[]::text[])
  INTO v_order_ids
  FROM old_rows AS old_r
  JOIN public.orders AS o
    ON private.clean_order_id(o.id) = private.clean_order_id(old_r.order_id)
  WHERE private.clean_order_id(old_r.order_id) <> '';
  PERFORM private.refresh_orders_dispatch_status(v_order_ids);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS refresh_order_status_on_sfg_insert ON public.sfg_goods;
CREATE TRIGGER refresh_order_status_on_sfg_insert
  AFTER INSERT ON public.sfg_goods
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refresh_sfg_goods_insert_order_status();

DROP TRIGGER IF EXISTS refresh_order_status_on_sfg_update ON public.sfg_goods;
CREATE TRIGGER refresh_order_status_on_sfg_update
  AFTER UPDATE ON public.sfg_goods
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refresh_sfg_goods_update_order_status();

DROP TRIGGER IF EXISTS refresh_order_status_on_sfg_delete ON public.sfg_goods;
CREATE TRIGGER refresh_order_status_on_sfg_delete
  AFTER DELETE ON public.sfg_goods
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refresh_sfg_goods_delete_order_status();

CREATE OR REPLACE FUNCTION private.guard_delivery_challan_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  key text;
  others integer := 0;
  old_orders text[] := ARRAY[]::text[];
  new_orders text[] := ARRAY[]::text[];
  added text;
  existing_no text;
  existing_order text;
  order_label text;
  sale_count integer := 0;
  order_qty numeric := 0;
  dispatched numeric := 0;
  except_ids text[] := ARRAY[]::text[];
  pct numeric := 95;
BEGIN
  IF TG_OP = 'DELETE' THEN
    old_orders := ARRAY(SELECT private.orders_covered_by_document(OLD.payload));
    PERFORM private.refresh_orders_dispatch_status(old_orders);
    RETURN OLD;
  END IF;

  key := lower(btrim(coalesce(NEW.challan_no, '')));
  IF key = '' THEN
    RAISE EXCEPTION 'Delivery challan number is required'
      USING ERRCODE = '23514';
  END IF;

  SELECT count(*) INTO others
  FROM public.delivery_challans AS c
  WHERE lower(btrim(c.challan_no)) = key
    AND c.id IS DISTINCT FROM NEW.id;

  IF TG_OP = 'INSERT' AND others > 0 THEN
    RAISE EXCEPTION 'Delivery challan number % is already used. Existing documents keep their numbers.', NEW.challan_no
      USING ERRCODE = '23505';
  END IF;
  IF TG_OP = 'UPDATE'
     AND lower(btrim(coalesce(OLD.challan_no, ''))) IS DISTINCT FROM key
     AND others > 0 THEN
    RAISE EXCEPTION 'Delivery challan number % is already used. Existing documents keep their numbers.', NEW.challan_no
      USING ERRCODE = '23505';
  END IF;
  IF others = 0 THEN
    PERFORM private.claim_delivery_challan_no(NEW.challan_no, NEW.id);
  END IF;
  IF TG_OP = 'UPDATE'
     AND lower(btrim(coalesce(OLD.challan_no, ''))) IS DISTINCT FROM key THEN
    DELETE FROM private.delivery_challan_number_claims
    WHERE number_key = lower(btrim(OLD.challan_no))
      AND (challan_id IS NULL OR challan_id = NEW.id);
  END IF;

  IF private.challan_is_sale(NEW.payload, NEW.challan_nature)
     AND NOT private.challan_is_cancelled(NEW.payload) THEN
    new_orders := ARRAY(SELECT private.orders_covered_by_document(NEW.payload));
    IF TG_OP = 'UPDATE'
       AND private.challan_is_sale(OLD.payload, OLD.challan_nature)
       AND NOT private.challan_is_cancelled(OLD.payload) THEN
      old_orders := ARRAY(SELECT private.orders_covered_by_document(OLD.payload));
    END IF;
    pct := private.order_close_dispatch_pct();
    FOREACH added IN ARRAY new_orders LOOP
      IF added = ANY (old_orders) THEN
        CONTINUE;
      END IF;
      SELECT count(*)::integer,
             string_agg(c.challan_no, ', ' ORDER BY c.challan_no)
        INTO sale_count, existing_no
      FROM public.delivery_challans AS c
      WHERE c.id IS DISTINCT FROM NEW.id
        AND private.challan_is_sale(c.payload, c.challan_nature)
        AND NOT private.challan_is_cancelled(c.payload)
        AND added IN (SELECT private.orders_covered_by_document(c.payload));
      IF COALESCE(sale_count, 0) = 0 THEN
        CONTINUE;
      END IF;
      SELECT o.id, private.clean_job_name(o.job_name), COALESCE(o.order_qty_kg, 0)
        INTO existing_order, order_label, order_qty
      FROM public.orders AS o
      WHERE o.id = added;
      IF sale_count >= 2 THEN
        RAISE EXCEPTION 'Job order % (%) already has two Sale of Goods delivery challans (%). A third challan is not issued.',
          COALESCE(existing_order, added), COALESCE(order_label, added), existing_no
          USING ERRCODE = '23505';
      END IF;
      SELECT COALESCE(array_agg(DISTINCT value), ARRAY[]::text[])
        INTO except_ids
      FROM (
        SELECT jsonb_array_elements_text(
          CASE
            WHEN jsonb_typeof(NEW.payload->'linkedPackingListIds') = 'array'
              THEN NEW.payload->'linkedPackingListIds'
            ELSE '[]'::jsonb
          END
        ) AS value
        UNION
        SELECT item.value->>'packingListId'
        FROM jsonb_array_elements(
          CASE
            WHEN jsonb_typeof(NEW.payload->'items') = 'array' THEN NEW.payload->'items'
            ELSE '[]'::jsonb
          END
        ) AS item(value)
        WHERE nullif(btrim(item.value->>'packingListId'), '') IS NOT NULL
      ) AS ids
      WHERE nullif(btrim(value), '') IS NOT NULL;
      dispatched := COALESCE(private.order_dispatched_kg_except(added, order_label, except_ids), 0);
      IF COALESCE(order_qty, 0) <= 0 THEN
        RAISE EXCEPTION 'Order quantity is missing, so a second Sale of Goods challan is not issued.'
          USING ERRCODE = '23514';
      END IF;
      IF dispatched > 0 AND (dispatched / order_qty) > (pct / 100.0) THEN
        RAISE EXCEPTION 'Job order % (%) already has Sale of Goods delivery challan %. Dispatch exceeds the close threshold, so another challan is not issued.',
          COALESCE(existing_order, added), COALESCE(order_label, added), existing_no
          USING ERRCODE = '23505';
      END IF;
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_manual_order_close()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  allowed boolean;
  new_manual boolean;
  old_manual boolean;
  old_completed boolean;
  new_completed boolean;
BEGIN
  IF current_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin', 'service_role') THEN
    RETURN NEW;
  END IF;

  new_manual := public.order_is_manually_closed(NEW.close_mode, NEW.job_details);
  old_manual := TG_OP = 'UPDATE' AND public.order_is_manually_closed(OLD.close_mode, OLD.job_details);
  old_completed := TG_OP = 'UPDATE' AND lower(btrim(COALESCE(OLD.status, ''))) = 'completed';
  new_completed := lower(btrim(COALESCE(NEW.status, ''))) = 'completed';

  IF new_manual = old_manual AND NOT (old_manual AND old_completed AND NOT new_completed) THEN
    RETURN NEW;
  END IF;

  IF to_regprocedure('private.app_roles()') IS NOT NULL THEN
    allowed := ('Admin' = ANY (private.app_roles()));
  ELSE
    SELECT EXISTS (
      SELECT 1
      FROM public.users AS u
      WHERE auth.uid() IS NOT NULL
        AND u.id NOT LIKE 'USR-SETTING-%'
        AND (
          u.auth_user_id = auth.uid()
          OR (u.auth_user_id IS NULL AND u.id = (auth.uid())::text)
        )
        AND (
          u.role = 'Admin'
          OR 'Admin' = ANY (COALESCE(u.assigned_roles, ARRAY[]::text[]))
        )
        AND u.active IS NOT FALSE
        AND (u.status IS NULL OR u.status = 'Active')
    ) INTO allowed;
  END IF;

  IF allowed IS TRUE THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Only an Admin can manually close or reopen an order'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION private.order_close_dispatch_pct() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.sfg_non_pending_statuses() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.order_pending_stock_kg(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.write_order_dispatch_status(text, text, text, text, timestamptz, text, text, numeric) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.refresh_sfg_goods_insert_order_status() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.refresh_sfg_goods_update_order_status() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.refresh_sfg_goods_delete_order_status() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.order_close_dispatch_pct() FROM anon;
    REVOKE ALL ON FUNCTION private.sfg_non_pending_statuses() FROM anon;
    REVOKE ALL ON FUNCTION private.order_pending_stock_kg(text) FROM anon;
    REVOKE ALL ON FUNCTION private.refresh_sfg_goods_insert_order_status() FROM anon;
    REVOKE ALL ON FUNCTION private.refresh_sfg_goods_update_order_status() FROM anon;
    REVOKE ALL ON FUNCTION private.refresh_sfg_goods_delete_order_status() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION private.order_close_dispatch_pct() FROM authenticated;
    REVOKE ALL ON FUNCTION private.order_pending_stock_kg(text) FROM authenticated;
    GRANT EXECUTE ON FUNCTION private.sfg_non_pending_statuses() TO authenticated;
  END IF;
END $$;
