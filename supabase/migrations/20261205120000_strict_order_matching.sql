-- Strict Order Matching Hotfix (Dispatch, Auto-Close, Wastage % of Dispatch)
--
-- Depends ONLY on objects already present on production (20261114020000 and earlier).
-- Does not depend on 20261201+ migrations and does NOT alter the 90%/95% close formula
-- inside private.refresh_order_dispatch_status; it replaces the matching helpers called
-- by private.refresh_order_dispatch_status, guard_delivery_challan_write, and
-- high_scrap_audit_registry.
--
-- Rule enforced everywhere:
-- 1. Order IDs compare trimmed and case-insensitive, stripping leading PR-/REC- prefixes
--    and ignoring blank / N/A tokens.
-- 2. A row (document header, document line, packing list, or challan) that carries a
--    usable order_id belongs ONLY to that order. It never falls back to job_name.
-- 3. Job name fallback applies ONLY when the row has a blank order_id AND exactly one
--    row in public.orders has that cleaned job_name (ambiguous names match none).
-- 4. Never use substring includes/LIKE to link dispatch rows to orders.
-- 5. Keeps private.order_dispatched_kg(text, text) signature intact because
--    public.high_scrap_audit_registry depends on it.
--
-- Function changes vs 20261114020000_delivery_challan_once.sql:
-- - private.dispatch_document_matches(jsonb, text, text, text, text) changes from
--   IMMUTABLE / SECURITY INVOKER to STABLE / SECURITY DEFINER (reads public.orders
--   via private.is_unique_order_job_name).
-- - private.dispatch_kg_for_order(jsonb, numeric, text, text, text, text, text) changes
--   from SECURITY INVOKER to SECURITY DEFINER.
-- - Adds 2 new private functions:
--     1. private.clean_order_id(text) (IMMUTABLE)
--     2. private.is_unique_order_job_name(text) (STABLE / SECURITY DEFINER)

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;

CREATE OR REPLACE FUNCTION private.clean_order_id(p_id text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    NULLIF(
      NULLIF(
        btrim(regexp_replace(lower(btrim(coalesce(p_id, ''))), '^(pr-|rec-)+', '')),
        ''
      ),
      'n/a'
    ),
    ''
  );
$$;

CREATE OR REPLACE FUNCTION private.is_unique_order_job_name(p_job_key text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_key text := private.clean_job_name(p_job_key);
  v_count bigint := 0;
BEGIN
  IF v_key = '' OR to_regclass('public.orders') IS NULL THEN
    RETURN false;
  END IF;
  SELECT count(*)
    INTO v_count
  FROM public.orders AS o
  WHERE private.clean_job_name(o.job_name) = v_key;
  RETURN v_count = 1;
END;
$$;

CREATE OR REPLACE FUNCTION private.dispatch_document_matches(
  doc jsonb,
  column_order_id text,
  column_job_name text,
  order_key text,
  job_key text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order_key text := private.clean_order_id(order_key);
  v_job_key text := private.clean_job_name(job_key);
  v_doc_order text;
  v_doc_job text;
BEGIN
  v_doc_order := private.clean_order_id(coalesce(nullif(btrim(doc->>'orderId'), ''), column_order_id, ''));
  IF v_doc_order <> '' THEN
    RETURN v_order_key <> '' AND v_doc_order = v_order_key;
  END IF;

  IF v_job_key = '' THEN
    RETURN false;
  END IF;

  v_doc_job := private.clean_job_name(coalesce(nullif(btrim(doc->>'jobName'), ''), column_job_name, ''));
  IF v_doc_job = '' OR v_doc_job IS DISTINCT FROM v_job_key THEN
    RETURN false;
  END IF;

  RETURN private.is_unique_order_job_name(v_job_key);
END;
$$;

CREATE OR REPLACE FUNCTION private.dispatch_kg_for_order(
  doc jsonb,
  column_net_kg numeric,
  column_packing_status text,
  column_order_id text,
  column_job_name text,
  order_key text,
  job_key text
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  items jsonb;
  has_item_ids boolean := false;
  has_item_names boolean := false;
  matched numeric := 0;
  v_order_key text := private.clean_order_id(order_key);
  v_job_key text := private.clean_job_name(job_key);
  v_doc_order text := private.clean_order_id(coalesce(nullif(btrim(doc->>'orderId'), ''), column_order_id, ''));
  v_doc_job text := private.clean_job_name(coalesce(nullif(btrim(doc->>'jobName'), ''), column_job_name, ''));
  v_job_unique boolean := false;
BEGIN
  IF NOT private.dispatch_document_counts(doc, column_packing_status) THEN
    RETURN 0;
  END IF;

  items := doc->'items';
  IF jsonb_typeof(items) = 'array' AND jsonb_array_length(items) > 0 THEN
    SELECT
      bool_or(private.clean_order_id(value->>'orderId') <> ''),
      bool_or(private.clean_job_name(value->>'jobName') <> '')
      INTO has_item_ids, has_item_names
    FROM jsonb_array_elements(items) AS listed(value);

    IF coalesce(has_item_ids, false) OR coalesce(has_item_names, false) THEN
      IF v_job_key <> '' AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(items) AS listed(value)
        WHERE private.clean_order_id(value->>'orderId') = ''
          AND (
            v_doc_order = ''
            OR (
              private.clean_job_name(value->>'jobName') <> ''
              AND private.clean_job_name(value->>'jobName') <> v_doc_job
            )
          )
          AND private.clean_job_name(value->>'jobName') = v_job_key
      ) THEN
        v_job_unique := private.is_unique_order_job_name(v_job_key);
      END IF;

      SELECT COALESCE(sum(private.dispatch_item_kg(value)), 0)
        INTO matched
      FROM jsonb_array_elements(items) AS listed(value)
      WHERE (
        CASE
          WHEN private.clean_order_id(value->>'orderId') <> ''
            THEN v_order_key <> '' AND private.clean_order_id(value->>'orderId') = v_order_key
          WHEN v_doc_order <> ''
               AND (
                 private.clean_job_name(value->>'jobName') = ''
                 OR private.clean_job_name(value->>'jobName') = v_doc_job
               )
            THEN v_order_key <> '' AND v_doc_order = v_order_key
          ELSE v_job_key <> ''
               AND v_job_unique
               AND private.clean_job_name(value->>'jobName') = v_job_key
        END
      );
      RETURN COALESCE(matched, 0);
    END IF;
  END IF;

  IF NOT private.dispatch_document_matches(doc, column_order_id, column_job_name, v_order_key, v_job_key) THEN
    RETURN 0;
  END IF;
  RETURN private.dispatch_document_kg(doc, column_net_kg, column_packing_status);
END;
$$;

CREATE OR REPLACE FUNCTION private.order_dispatched_kg_except(
  p_order_id text,
  p_job_name text,
  p_except_shipment_ids text[]
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  order_key text := private.clean_order_id(p_order_id);
  job_key text := private.clean_job_name(p_job_name);
  challan_kg numeric := 0;
  shipment_kg numeric := 0;
  result numeric := 0;
BEGIN
  IF job_key <> '' AND NOT private.is_unique_order_job_name(job_key) THEN
    job_key := '';
  END IF;

  IF to_regclass('public.delivery_challans') IS NOT NULL THEN
    SELECT COALESCE(sum(private.dispatch_kg_for_order(c.payload, NULL, NULL, NULL, NULL, order_key, job_key)), 0)
      INTO challan_kg
    FROM public.delivery_challans AS c;
  END IF;

  IF to_regclass('public.dispatch_shipments') IS NOT NULL THEN
    SELECT COALESCE(sum(
      private.dispatch_kg_for_order(
        CASE
          WHEN s.payload IS NOT NULL
               AND jsonb_typeof(s.payload) = 'object'
               AND s.payload <> '{}'::jsonb
            THEN s.payload
          ELSE jsonb_build_object(
            'orderId', s.order_id,
            'jobName', s.job_name,
            'items', COALESCE(s.items, '[]'::jsonb),
            'totalNetWeightKg', s.total_net_weight_kg,
            'packingStatus', s.packing_status
          )
        END,
        s.total_net_weight_kg,
        s.packing_status,
        s.order_id,
        s.job_name,
        order_key,
        job_key
      )
    ), 0)
      INTO shipment_kg
    FROM public.dispatch_shipments AS s
    WHERE p_except_shipment_ids IS NULL
       OR (
         COALESCE(s.dispatch_id, '') <> ALL (p_except_shipment_ids)
         AND COALESCE(s.id, '') <> ALL (p_except_shipment_ids)
       );
  END IF;

  IF challan_kg > 0 AND shipment_kg > 0 THEN
    result := round(greatest(challan_kg, shipment_kg), 2);
  ELSE
    result := round(coalesce(challan_kg, 0) + coalesce(shipment_kg, 0), 2);
  END IF;
  IF result IS NULL OR result <= 0 THEN
    RETURN 0;
  END IF;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION private.orders_covered_by_document(doc jsonb)
RETURNS SETOF text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_doc_order text;
  v_doc_job text;
  v_doc_has_item_ids boolean := false;
BEGIN
  IF doc IS NULL OR jsonb_typeof(doc) IS DISTINCT FROM 'object' THEN
    RETURN;
  END IF;

  v_doc_order := private.clean_order_id(doc->>'orderId');
  v_doc_job := private.clean_job_name(doc->>'jobName');
  SELECT coalesce(bool_or(private.clean_order_id(item->>'orderId') <> ''), false)
    INTO v_doc_has_item_ids
  FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(doc->'items') = 'array' THEN doc->'items' ELSE '[]'::jsonb END
  ) AS listed(item);

  RETURN QUERY
  WITH unique_order_jobs AS (
    SELECT private.clean_job_name(o_u.job_name) AS job_key
    FROM public.orders AS o_u
    WHERE private.clean_job_name(o_u.job_name) <> ''
    GROUP BY private.clean_job_name(o_u.job_name)
    HAVING count(*) = 1
  ),
  linked_shipments AS (
    SELECT s.*
    FROM public.dispatch_shipments AS s
    WHERE to_regclass('public.dispatch_shipments') IS NOT NULL
      AND (
        lower(btrim(s.dispatch_id)) IN (
          SELECT lower(btrim(value))
          FROM jsonb_array_elements_text(
            CASE
              WHEN jsonb_typeof(doc->'linkedPackingListIds') = 'array' THEN doc->'linkedPackingListIds'
              ELSE '[]'::jsonb
            END
          ) AS linked(value)
        )
        OR lower(btrim(s.id)) IN (
          SELECT lower(btrim(value))
          FROM jsonb_array_elements_text(
            CASE
              WHEN jsonb_typeof(doc->'linkedPackingListIds') = 'array' THEN doc->'linkedPackingListIds'
              ELSE '[]'::jsonb
            END
          ) AS linked(value)
        )
      )
  ),
  raw_sources AS (
    -- Document header: name fallback only when header orderId is blank AND items carry no usable orderIds
    SELECT
      NULLIF(v_doc_order, '') AS order_key,
      CASE
        WHEN v_doc_order = '' AND NOT v_doc_has_item_ids THEN NULLIF(v_doc_job, '')
        ELSE NULL
      END AS job_key
    UNION ALL
    -- Document items
    SELECT
      CASE
        WHEN private.clean_order_id(item->>'orderId') <> '' THEN private.clean_order_id(item->>'orderId')
        WHEN v_doc_order <> '' AND (private.clean_job_name(item->>'jobName') = '' OR private.clean_job_name(item->>'jobName') = v_doc_job) THEN v_doc_order
        ELSE NULL
      END AS order_key,
      CASE
        WHEN private.clean_order_id(item->>'orderId') = ''
             AND (v_doc_order = '' OR (private.clean_job_name(item->>'jobName') <> '' AND private.clean_job_name(item->>'jobName') <> v_doc_job))
          THEN NULLIF(private.clean_job_name(item->>'jobName'), '')
        ELSE NULL
      END AS job_key
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(doc->'items') = 'array' THEN doc->'items' ELSE '[]'::jsonb END
    ) AS listed(item)
    UNION ALL
    -- Linked packing list headers
    SELECT
      NULLIF(private.clean_order_id(s.order_id), '') AS order_key,
      CASE
        WHEN private.clean_order_id(s.order_id) = ''
             AND NOT EXISTS (
               SELECT 1
               FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.items) = 'array' THEN s.items ELSE '[]'::jsonb END) AS r(val)
               WHERE private.clean_order_id(r.val->>'orderId') <> ''
             )
          THEN NULLIF(private.clean_job_name(s.job_name), '')
        ELSE NULL
      END AS job_key
    FROM linked_shipments AS s
    UNION ALL
    -- Linked packing list rolls
    SELECT
      CASE
        WHEN private.clean_order_id(roll->>'orderId') <> '' THEN private.clean_order_id(roll->>'orderId')
        WHEN private.clean_order_id(s.order_id) <> ''
             AND (private.clean_job_name(roll->>'jobName') = '' OR private.clean_job_name(roll->>'jobName') = private.clean_job_name(s.job_name))
          THEN private.clean_order_id(s.order_id)
        ELSE NULL
      END AS order_key,
      CASE
        WHEN private.clean_order_id(roll->>'orderId') = ''
             AND (
               private.clean_order_id(s.order_id) = ''
               OR (private.clean_job_name(roll->>'jobName') <> '' AND private.clean_job_name(roll->>'jobName') <> private.clean_job_name(s.job_name))
             )
          THEN NULLIF(private.clean_job_name(roll->>'jobName'), '')
        ELSE NULL
      END AS job_key
    FROM linked_shipments AS s
    CROSS JOIN jsonb_array_elements(
      CASE WHEN jsonb_typeof(s.items) = 'array' THEN s.items ELSE '[]'::jsonb END
    ) AS rolls(roll)
  )
  SELECT DISTINCT o.id
  FROM public.orders AS o
  JOIN raw_sources AS k
    ON (
      k.order_key IS NOT NULL AND private.clean_order_id(o.id) = k.order_key
    ) OR (
      k.order_key IS NULL
      AND k.job_key IS NOT NULL
      AND private.clean_job_name(o.job_name) = k.job_key
      AND EXISTS (
        SELECT 1
        FROM unique_order_jobs AS u
        WHERE u.job_key = k.job_key
      )
    );
END;
$$;

REVOKE ALL ON FUNCTION private.clean_order_id(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.is_unique_order_job_name(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.dispatch_document_matches(jsonb, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.dispatch_kg_for_order(jsonb, numeric, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.order_dispatched_kg_except(text, text, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.orders_covered_by_document(jsonb) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.clean_order_id(text) FROM anon;
    REVOKE ALL ON FUNCTION private.is_unique_order_job_name(text) FROM anon;
    REVOKE ALL ON FUNCTION private.dispatch_document_matches(jsonb, text, text, text, text) FROM anon;
    REVOKE ALL ON FUNCTION private.dispatch_kg_for_order(jsonb, numeric, text, text, text, text, text) FROM anon;
    REVOKE ALL ON FUNCTION private.order_dispatched_kg_except(text, text, text[]) FROM anon;
    REVOKE ALL ON FUNCTION private.orders_covered_by_document(jsonb) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION private.clean_order_id(text) FROM authenticated;
    REVOKE ALL ON FUNCTION private.is_unique_order_job_name(text) FROM authenticated;
    REVOKE ALL ON FUNCTION private.dispatch_document_matches(jsonb, text, text, text, text) FROM authenticated;
    REVOKE ALL ON FUNCTION private.dispatch_kg_for_order(jsonb, numeric, text, text, text, text, text) FROM authenticated;
    REVOKE ALL ON FUNCTION private.orders_covered_by_document(jsonb) FROM authenticated;
    GRANT EXECUTE ON FUNCTION private.order_dispatched_kg_except(text, text, text[]) TO authenticated;
    GRANT EXECUTE ON FUNCTION private.order_dispatched_kg(text, text) TO authenticated;
  END IF;
END $$;
