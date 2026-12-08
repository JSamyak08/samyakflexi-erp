-- Variants V-0 Data Model (schema, helpers, idempotent backfill, settings, invoice_no index).
-- Safe, additive migration only: no UI or workflow behavior changes.
-- Leaves legacy shared rows (e.g. PROD-ORD-2026-128-8096, PR-ORD-2026-196, SFG-LOT-ORD-2026-196)
-- with NULL variant_id / variant_label.

-- 1. private.variant_code(n int) -> 'V01'..'V99' (rejects NULL, <= 0, >= 100)
CREATE OR REPLACE FUNCTION private.variant_code(n integer)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF n IS NULL OR n < 1 OR n > 99 THEN
    RAISE EXCEPTION 'variant_no must be between 1 and 99 (got %)', n
      USING ERRCODE = '22023';
  END IF;
  RETURN 'V' || pg_catalog.lpad(n::text, 2, '0');
END;
$$;

REVOKE ALL ON FUNCTION private.variant_code(integer) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.variant_code(integer) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION private.variant_code(integer) TO authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION private.variant_code(integer) TO service_role;
  END IF;
END $$;

-- 2. public.order_variants table
CREATE TABLE IF NOT EXISTS public.order_variants (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  variant_no integer NOT NULL CHECK (variant_no BETWEEN 1 AND 99),
  label text NOT NULL CHECK (nullif(btrim(label), '') IS NOT NULL),
  allocated_kg numeric CHECK (allocated_kg IS NULL OR allocated_kg >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_variants_order_no_uniq UNIQUE (order_id, variant_no)
);

CREATE UNIQUE INDEX IF NOT EXISTS order_variants_order_label_uniq
  ON public.order_variants (order_id, lower(btrim(label)));

CREATE INDEX IF NOT EXISTS order_variants_order_id_idx
  ON public.order_variants (order_id);

ALTER TABLE public.order_variants ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_variants FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.order_variants FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.order_variants FROM authenticated;
    GRANT SELECT ON TABLE public.order_variants TO authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT ALL ON TABLE public.order_variants TO service_role;
  END IF;
END $$;

DROP POLICY IF EXISTS order_variants_select ON public.order_variants;
CREATE POLICY order_variants_select
  ON public.order_variants
  FOR SELECT
  TO authenticated
  USING (
    private.can_any(ARRAY['orders', 'job_punching', 'sales', 'production_records', 'printing_scheduler', 'lamination']::text[])
    OR EXISTS (
      SELECT 1
      FROM unnest(private.app_roles()) AS granted(role_name)
      JOIN public.role_permissions AS rp
        ON rp.role = granted.role_name
      WHERE rp.permissions ->> 'lamination' = 'view'
    )
  );

-- Write RPC for order entry only: variant_no is assigned once and never reused.
CREATE OR REPLACE FUNCTION public.sync_order_variants(
  p_order_id text,
  p_variants jsonb DEFAULT '[]'::jsonb
)
RETURNS SETOF public.order_variants
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_end_user boolean := false;
  v_next_no integer := 0;
  v_item jsonb;
  v_req_id text;
  v_label text;
  v_has_alloc boolean;
  v_alloc_raw text;
  v_alloc numeric;
  v_existing public.order_variants%ROWTYPE;
  v_new_id text;
  v_seen_labels text[] := ARRAY[]::text[];
  v_matched_ids text[] := ARRAY[]::text[];
  v_missing_label text;
BEGIN
  IF auth.uid() IS NOT NULL
     OR COALESCE(current_setting('role', true), '') IN ('authenticated', 'anon') THEN
    v_end_user := true;
  END IF;

  IF v_end_user THEN
    IF NOT private.can_any(ARRAY['orders', 'job_punching', 'sales']::text[]) THEN
      RAISE EXCEPTION 'Only order-entry roles can manage order variants'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_order_id IS NULL OR pg_catalog.btrim(p_order_id) = '' THEN
    RAISE EXCEPTION 'order_id is required'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % does not exist', p_order_id
      USING ERRCODE = '23503';
  END IF;

  IF p_variants IS NULL OR jsonb_typeof(p_variants) <> 'array' THEN
    RAISE EXCEPTION 'variants payload must be a JSON array'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(MAX(ov.variant_no), 0)
  INTO v_next_no
  FROM public.order_variants AS ov
  WHERE ov.order_id = p_order_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_variants)
  LOOP
    v_req_id := nullif(pg_catalog.btrim(COALESCE(v_item->>'id', '')), '');
    v_label := nullif(pg_catalog.btrim(COALESCE(v_item->>'variantName', v_item->>'label', '')), '');
    IF v_label IS NULL THEN
      RAISE EXCEPTION 'Variant label is required'
        USING ERRCODE = '23514';
    END IF;

    IF lower(v_label) = ANY(v_seen_labels) THEN
      RAISE EXCEPTION 'Variant name % appears twice', v_label
        USING ERRCODE = '23505';
    END IF;
    v_seen_labels := array_append(v_seen_labels, lower(v_label));

    v_has_alloc := (v_item ? 'allocatedQtyKg') OR (v_item ? 'allocated_kg');
    v_alloc_raw := nullif(pg_catalog.btrim(COALESCE(v_item->>'allocatedQtyKg', v_item->>'allocated_kg', '')), '');
    IF v_alloc_raw IS NOT NULL THEN
      IF v_alloc_raw !~ '^[0-9]+(\.[0-9]+)?$' THEN
        RAISE EXCEPTION 'Invalid allocated_kg (%) for variant %', v_alloc_raw, v_label
          USING ERRCODE = '22023';
      END IF;
      v_alloc := v_alloc_raw::numeric;
    ELSE
      v_alloc := NULL;
    END IF;

    v_existing := NULL;
    IF v_req_id IS NOT NULL THEN
      SELECT * INTO v_existing
      FROM public.order_variants AS ov
      WHERE ov.order_id = p_order_id
        AND ov.id = v_req_id;
    END IF;
    IF v_existing.id IS NULL THEN
      SELECT * INTO v_existing
      FROM public.order_variants AS ov
      WHERE ov.order_id = p_order_id
        AND lower(pg_catalog.btrim(ov.label)) = lower(v_label);
    END IF;

    IF v_existing.id IS NOT NULL THEN
      v_matched_ids := array_append(v_matched_ids, v_existing.id);

      IF EXISTS (
        SELECT 1
        FROM public.order_variants AS ov
        WHERE ov.order_id = p_order_id
          AND ov.id <> v_existing.id
          AND lower(pg_catalog.btrim(ov.label)) = lower(v_label)
      ) THEN
        RAISE EXCEPTION 'Variant name % already exists on order %', v_label, p_order_id
          USING ERRCODE = '23505';
      END IF;

      UPDATE public.order_variants
      SET label = v_label,
          allocated_kg = CASE WHEN v_has_alloc THEN v_alloc ELSE v_existing.allocated_kg END
      WHERE id = v_existing.id;
    ELSE
      v_next_no := v_next_no + 1;
      IF v_next_no > 99 THEN
        RAISE EXCEPTION 'Order % cannot have more than 99 variants', p_order_id
          USING ERRCODE = '22023';
      END IF;
      IF v_req_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.order_variants AS ov WHERE ov.id = v_req_id) THEN
        v_new_id := v_req_id;
      ELSE
        v_new_id := p_order_id || '-' || private.variant_code(v_next_no);
      END IF;
      INSERT INTO public.order_variants (id, order_id, variant_no, label, allocated_kg)
      VALUES (v_new_id, p_order_id, v_next_no, v_label, v_alloc);
      v_matched_ids := array_append(v_matched_ids, v_new_id);
    END IF;
  END LOOP;

  SELECT ov.label
  INTO v_missing_label
  FROM public.order_variants AS ov
  WHERE ov.order_id = p_order_id
    AND NOT (ov.id = ANY(v_matched_ids))
  ORDER BY ov.variant_no
  LIMIT 1;

  IF v_missing_label IS NOT NULL THEN
    RAISE EXCEPTION 'Removing a variant is not supported yet (variant %)', v_missing_label
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT *
  FROM public.order_variants AS ov
  WHERE ov.order_id = p_order_id
  ORDER BY ov.variant_no;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_order_variants(text, jsonb) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.sync_order_variants(text, jsonb) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.sync_order_variants(text, jsonb) TO authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.sync_order_variants(text, jsonb) TO service_role;
  END IF;
END $$;

-- 3. Idempotent backfill from orders.job_details->'variants'
--    Reads variantName first (fallback label). Missing or duplicate JSON ids receive
--    stable generated ids (<order_id>-V<nn>) without colliding with existing ids.
DO $backfill$
DECLARE
  rec record;
  v_fallback_id text;
  v_replaced_report text := '';
  v_replaced_count integer := 0;
  v_skipped_report text := '';
  v_skipped_count integer := 0;
  v_inserted integer := 0;
  v_next_no integer;
BEGIN
  FOR rec IN
    WITH raw_variants AS (
      SELECT
        o.id AS order_id,
        v.ordinality::integer AS ord,
        nullif(pg_catalog.btrim(COALESCE(v.elem->>'id', '')), '') AS raw_json_id,
        COALESCE(
          nullif(pg_catalog.btrim(COALESCE(v.elem->>'variantName', '')), ''),
          nullif(pg_catalog.btrim(COALESCE(v.elem->>'label', '')), ''),
          'Variant ' || v.ordinality::text
        ) AS label,
        CASE
          WHEN pg_catalog.btrim(COALESCE(v.elem->>'allocatedQtyKg', v.elem->>'allocated_kg', '')) ~ '^[0-9]+(\.[0-9]+)?$'
            THEN pg_catalog.btrim(COALESCE(v.elem->>'allocatedQtyKg', v.elem->>'allocated_kg'))::numeric
          ELSE NULL
        END AS allocated_kg
      FROM public.orders AS o
      CROSS JOIN LATERAL jsonb_array_elements(o.job_details->'variants') WITH ORDINALITY AS v(elem, ordinality)
      WHERE jsonb_typeof(o.job_details->'variants') = 'array'
        AND jsonb_array_length(o.job_details->'variants') > 0
    ),
    id_counts AS (
      SELECT raw_json_id, count(*)::integer AS cnt
      FROM raw_variants
      WHERE raw_json_id IS NOT NULL
      GROUP BY raw_json_id
    )
    SELECT
      rv.order_id,
      rv.ord,
      rv.raw_json_id,
      COALESCE(ic.cnt, 0) AS raw_id_count,
      rv.label,
      rv.allocated_kg
    FROM raw_variants AS rv
    LEFT JOIN id_counts AS ic ON ic.raw_json_id = rv.raw_json_id
    ORDER BY rv.order_id, rv.ord
  LOOP
    -- Idempotent: if this order already backfilled this label, keep its existing id and variant_no.
    IF EXISTS (
      SELECT 1
      FROM public.order_variants AS ov
      WHERE ov.order_id = rec.order_id
        AND lower(pg_catalog.btrim(ov.label)) = lower(rec.label)
    ) THEN
      CONTINUE;
    END IF;

    SELECT GREATEST(
      COALESCE((SELECT MAX(ov.variant_no) FROM public.order_variants AS ov WHERE ov.order_id = rec.order_id), 0) + 1,
      rec.ord
    )
    INTO v_next_no;

    IF v_next_no > 99 THEN
      RAISE EXCEPTION 'Order % exceeds 99 variants during backfill', rec.order_id
        USING ERRCODE = '22023';
    END IF;

    IF rec.raw_json_id IS NOT NULL
       AND rec.raw_id_count = 1
       AND NOT EXISTS (SELECT 1 FROM public.order_variants AS ov WHERE ov.id = rec.raw_json_id) THEN
      v_fallback_id := rec.raw_json_id;
    ELSE
      v_fallback_id := rec.order_id || '-' || private.variant_code(v_next_no);
      v_replaced_count := v_replaced_count + 1;
      v_replaced_report := v_replaced_report || format(
        '%s[%s] raw_id=%L -> %L; ',
        rec.order_id, rec.ord, rec.raw_json_id, v_fallback_id
      );
    END IF;

    INSERT INTO public.order_variants (id, order_id, variant_no, label, allocated_kg)
    VALUES (v_fallback_id, rec.order_id, v_next_no, rec.label, rec.allocated_kg)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    IF v_inserted = 0 THEN
      v_skipped_count := v_skipped_count + 1;
      v_skipped_report := v_skipped_report || format(
        '%s[%s] id=%L label=%L; ',
        rec.order_id, rec.ord, v_fallback_id, rec.label
      );
    END IF;
  END LOOP;

  IF v_replaced_count > 0 THEN
    RAISE NOTICE 'order_variants backfill replaced % missing/duplicate JSON id(s): %',
      v_replaced_count, v_replaced_report;
  END IF;
  IF v_skipped_count > 0 THEN
    RAISE NOTICE 'order_variants backfill skipped % conflicting row(s): %',
      v_skipped_count, v_skipped_report;
  END IF;
END
$backfill$;

-- 4. Nullable variant_id and variant_label columns on downstream tables (NULL = shared / legacy)
ALTER TABLE public.production_records
  ADD COLUMN IF NOT EXISTS variant_id text,
  ADD COLUMN IF NOT EXISTS variant_label text;

ALTER TABLE public.sfg_goods
  ADD COLUMN IF NOT EXISTS variant_id text,
  ADD COLUMN IF NOT EXISTS variant_label text;

ALTER TABLE public.dispatch_shipments
  ADD COLUMN IF NOT EXISTS variant_id text,
  ADD COLUMN IF NOT EXISTS variant_label text;

ALTER TABLE public.packing_list_consumptions
  ADD COLUMN IF NOT EXISTS variant_id text,
  ADD COLUMN IF NOT EXISTS variant_label text;

ALTER TABLE public.print_runs
  ADD COLUMN IF NOT EXISTS variant_id text,
  ADD COLUMN IF NOT EXISTS variant_label text;

-- 5. System settings seeds + validation for order_close_scope
DO $$
BEGIN
  IF to_regclass('public.system_settings') IS NOT NULL THEN
    INSERT INTO public.system_settings (setting_key, setting_value)
    VALUES
      ('over_production_warn_pct', '7'),
      ('order_close_scope', 'order')
    ON CONFLICT (setting_key) DO NOTHING;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.guard_variant_v0_settings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_key text;
  v_val text;
BEGIN
  v_key := lower(COALESCE(
    CASE WHEN TG_OP = 'DELETE' THEN OLD.setting_key ELSE NEW.setting_key END,
    ''
  ));
  IF v_key NOT IN ('order_close_scope', 'over_production_warn_pct') THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF auth.uid() IS NOT NULL
     OR COALESCE(current_setting('role', true), '') IN ('authenticated', 'anon') THEN
    IF NOT ('Admin' = ANY(private.app_roles())) THEN
      RAISE EXCEPTION 'Only an Admin can modify % setting', v_key
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  IF v_key = 'order_close_scope' THEN
    v_val := lower(pg_catalog.btrim(COALESCE(NEW.setting_value, '')));
    IF v_val NOT IN ('order', 'variant') THEN
      RAISE EXCEPTION 'order_close_scope must be order or variant (got %)', NEW.setting_value
        USING ERRCODE = '23514';
    END IF;
    NEW.setting_value := v_val;
  ELSIF v_key = 'over_production_warn_pct' THEN
    v_val := pg_catalog.btrim(COALESCE(NEW.setting_value, ''));
    IF v_val = ''
       OR v_val !~ '^[0-9]+(\.[0-9]+)?$'
       OR v_val::numeric < 0
       OR v_val::numeric > 100 THEN
      RAISE EXCEPTION 'over_production_warn_pct must be numeric between 0 and 100 (got %)', NEW.setting_value
        USING ERRCODE = '23514';
    END IF;
    NEW.setting_value := v_val;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_variant_v0_settings() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.guard_variant_v0_settings() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.guard_variant_v0_settings() TO authenticated;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.system_settings') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS system_settings_guard_variant_v0 ON public.system_settings;
    CREATE TRIGGER system_settings_guard_variant_v0
      BEFORE INSERT OR UPDATE OR DELETE ON public.system_settings
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_variant_v0_settings();
  END IF;
END $$;

-- 6. Partial unique index on lower(btrim(dispatch_shipments.invoice_no)) where non-blank
--    Pre-check fails with a readable list of conflicting duplicate values instead of a raw 23505 index error.
ALTER TABLE public.dispatch_shipments
  ADD COLUMN IF NOT EXISTS invoice_no text;

DO $inv_check$
DECLARE
  v_dups text;
BEGIN
  SELECT pg_catalog.string_agg(
    pg_catalog.format('%L (%sx)', invoice_key, cnt),
    ', ' ORDER BY invoice_key
  )
  INTO v_dups
  FROM (
    SELECT lower(pg_catalog.btrim(invoice_no)) AS invoice_key, count(*)::integer AS cnt
    FROM public.dispatch_shipments
    WHERE nullif(pg_catalog.btrim(invoice_no), '') IS NOT NULL
    GROUP BY 1
    HAVING count(*) > 1
  ) AS dups;

  IF v_dups IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot create unique index on dispatch_shipments.invoice_no because duplicate non-blank values exist: %', v_dups
      USING ERRCODE = '23505';
  END IF;
END
$inv_check$;

CREATE UNIQUE INDEX IF NOT EXISTS dispatch_shipments_invoice_no_uniq
  ON public.dispatch_shipments (lower(btrim(invoice_no)))
  WHERE nullif(btrim(invoice_no), '') IS NOT NULL;
