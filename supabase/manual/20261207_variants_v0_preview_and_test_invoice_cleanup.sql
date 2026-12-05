-- Manual V-0 preview & TEST-only fixture cleanup script.
-- 1) Part A & B below are SELECT-only previews safe anywhere.
-- 2) Part C is TEST ONLY (`awtjvrhpoyzjwrfumhip`): exact-match cleanup for duplicate
--    test fixture invoice_no values ('inv-admin' x4, 'inv-plant' x2) before running
--    20261207110000_variants_v0_data_model.sql on TEST. NEVER run Part C on production.

-- Part A: SELECT preview of order_variants rows to be backfilled + missing/duplicate JSON id flags
WITH raw_variants AS (
  SELECT
    o.id AS order_id,
    v.ordinality::int AS variant_no,
    nullif(btrim(coalesce(v.elem->>'id', '')), '') AS raw_json_id,
    btrim(coalesce(v.elem->>'variantName', v.elem->>'label', '')) AS label,
    CASE
      WHEN btrim(coalesce(v.elem->>'allocatedQtyKg', v.elem->>'allocated_kg', '')) ~ '^[0-9]+(\.[0-9]+)?$'
        THEN btrim(coalesce(v.elem->>'allocatedQtyKg', v.elem->>'allocated_kg'))::numeric
      ELSE NULL
    END AS allocated_kg
  FROM public.orders AS o
  CROSS JOIN LATERAL jsonb_array_elements(o.job_details->'variants') WITH ORDINALITY AS v(elem, ordinality)
  WHERE jsonb_typeof(o.job_details->'variants') = 'array'
    AND jsonb_array_length(o.job_details->'variants') > 0
),
id_counts AS (
  SELECT raw_json_id, count(*) AS cnt
  FROM raw_variants
  WHERE raw_json_id IS NOT NULL
  GROUP BY raw_json_id
)
SELECT
  rv.order_id,
  rv.variant_no,
  'V' || lpad(rv.variant_no::text, 2, '0') AS variant_code,
  rv.raw_json_id,
  coalesce(ic.cnt, 0) AS raw_id_occurrences,
  CASE
    WHEN rv.raw_json_id IS NULL THEN 'missing_json_id'
    WHEN coalesce(ic.cnt, 0) > 1 THEN 'duplicate_json_id'
    ELSE 'ok'
  END AS id_status,
  CASE
    WHEN rv.raw_json_id IS NOT NULL AND coalesce(ic.cnt, 0) = 1 THEN rv.raw_json_id
    ELSE rv.order_id || '-V' || lpad(rv.variant_no::text, 2, '0')
  END AS resolved_id,
  rv.label,
  rv.allocated_kg
FROM raw_variants AS rv
LEFT JOIN id_counts AS ic ON ic.raw_json_id = rv.raw_json_id
ORDER BY rv.order_id, rv.variant_no;

-- Part B: Check duplicate non-blank dispatch_shipments.invoice_no values
SELECT
  lower(btrim(invoice_no)) AS invoice_key,
  count(*) AS cnt,
  string_agg(COALESCE(id, dispatch_id) || ' (' || dispatch_id || ')', ', ' ORDER BY dispatch_id) AS dispatch_ids
FROM public.dispatch_shipments
WHERE nullif(btrim(invoice_no), '') IS NOT NULL
GROUP BY 1
HAVING count(*) > 1
ORDER BY 1;

-- Part C (TEST ONLY — exact match, never ILIKE; uncomment only when cleaning TEST before V-0):
-- DO $$
-- DECLARE
--   v_expected_admin constant text[] := ARRAY[
--     'DISP-PL-1794627481423',
--     'DISP-PL-1794627535609',
--     'DISP-PL-1794627601198',
--     'DISP-PL-1794627702128'
--   ];
--   v_expected_plant constant text[] := ARRAY[
--     'DISP-PL-1794627632354',
--     'DISP-PL-1794627715864'
--   ];
--   v_expected_all constant text[] := v_expected_admin || v_expected_plant;
--   v_admin_count integer;
--   v_plant_count integer;
--   v_extra_count integer;
--   v_updated integer;
-- BEGIN
--   SELECT
--     count(*) FILTER (WHERE id = ANY(v_expected_admin) AND invoice_no = 'inv-admin'),
--     count(*) FILTER (WHERE id = ANY(v_expected_plant) AND invoice_no = 'inv-plant'),
--     count(*) FILTER (WHERE NOT (id = ANY(v_expected_all)))
--   INTO v_admin_count, v_plant_count, v_extra_count
--   FROM public.dispatch_shipments
--   WHERE invoice_no IN ('inv-admin', 'inv-plant');
--
--   IF v_admin_count <> 4 OR v_plant_count <> 2 OR v_extra_count <> 0 THEN
--     RAISE EXCEPTION 'TEST-only invoice cleanup aborted: expected exactly 4 inv-admin rows and 2 inv-plant rows by exact id (got admin=%, plant=%, extra=%)',
--       v_admin_count, v_plant_count, v_extra_count;
--   END IF;
--
--   WITH ranked AS (
--     SELECT id, invoice_no,
--            row_number() OVER (PARTITION BY invoice_no ORDER BY created_at NULLS FIRST, id) AS rn
--     FROM public.dispatch_shipments
--     WHERE id IN (
--         'DISP-PL-1794627481423',
--         'DISP-PL-1794627535609',
--         'DISP-PL-1794627601198',
--         'DISP-PL-1794627702128',
--         'DISP-PL-1794627632354',
--         'DISP-PL-1794627715864'
--       )
--       AND invoice_no IN ('inv-admin', 'inv-plant')
--   )
--   UPDATE public.dispatch_shipments AS d
--   SET invoice_no = d.invoice_no || '-test-' || r.rn::text
--   FROM ranked AS r
--   WHERE d.id = r.id
--     AND d.id IN (
--       'DISP-PL-1794627481423',
--       'DISP-PL-1794627535609',
--       'DISP-PL-1794627601198',
--       'DISP-PL-1794627702128',
--       'DISP-PL-1794627632354',
--       'DISP-PL-1794627715864'
--     )
--     AND d.invoice_no IN ('inv-admin', 'inv-plant')
--     AND r.rn > 1;
--
--   GET DIAGNOSTICS v_updated = ROW_COUNT;
--   IF v_updated <> 4 THEN
--     RAISE EXCEPTION 'Expected 4 duplicate rows updated, got %', v_updated;
--   END IF;
-- END $$;
