-- One-off data repair for balance roll RM-BC-SIL/GRN/26-27/213-L1-R2-BAL (ORD-2026-228).
-- Not part of migrations and NEVER run automatically.
-- Verified production values (read-only):
--   Mother roll RM-BC-SIL/GRN/26-27/213-L1-R2: 191.40 kg initial with 24,240 m.
--   Consumed: 54.00 kg. Remaining balance: 137.40 kg.
--   Correct length: round(24240 * 137.40 / 191.40) = 17,401 m (owner-approved).
--   Previous bug stored: 6,640 m.
--   Note: There is no sfg_goods row for this -BAL roll (raw-material balance rolls
--   live only in public.inventory_rolls and orders.job_details -> 'inputRollsList').
--
-- Pasting this whole file runs ONLY the read-only PREVIEW below.
-- Sections 2 (APPLY) and 3 (ROLLBACK) are commented out so nothing mutates
-- until you deliberately review the preview and uncomment Section 2 after approval.

-- ============================================================================
-- 1. PREVIEW (Read-only — safe to paste & run; matches 1 roll + 1 R2 element)
-- ============================================================================
SELECT
  barcode_id,
  net_weight_kg,
  available_weight_kg,
  length_meters AS current_length_meters,
  17401 AS target_length_meters,
  order_id,
  status,
  inward_datetime
FROM public.inventory_rolls
WHERE lower(btrim(barcode_id)) = 'rm-bc-sil/grn/26-27/213-l1-r2-bal';

SELECT
  o.id AS order_id,
  o.job_name,
  elem.ordinality - 1 AS input_roll_index,
  elem.value ->> 'barcodeId' AS mother_barcode_id,
  nullif(btrim(elem.value ->> 'balanceLengthMeters'), '')::numeric AS current_balance_length_meters,
  17401 AS target_balance_length_meters,
  elem.value AS mother_element
FROM public.orders AS o
CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.job_details -> 'inputRollsList', '[]'::jsonb)) WITH ORDINALITY AS elem(value, ordinality)
WHERE o.id = 'ORD-2026-228'
  AND lower(btrim(coalesce(elem.value ->> 'barcodeId', elem.value ->> 'barcode', ''))) = 'rm-bc-sil/grn/26-27/213-l1-r2';

-- ============================================================================
-- 2. APPLY (Commented out — uncomment & run ONLY after owner approval)
-- ============================================================================
-- BEGIN;
--
-- UPDATE public.inventory_rolls
-- SET length_meters = 17401
-- WHERE lower(btrim(barcode_id)) = 'rm-bc-sil/grn/26-27/213-l1-r2-bal'
--   AND coalesce(length_meters, 0) = 6640;
--
-- UPDATE public.orders
-- SET job_details = jsonb_set(
--   job_details,
--   '{inputRollsList}',
--   (
--     SELECT jsonb_agg(
--       CASE
--         WHEN lower(btrim(coalesce(elem ->> 'barcodeId', elem ->> 'barcode', ''))) = 'rm-bc-sil/grn/26-27/213-l1-r2'
--           AND coalesce(nullif(btrim(elem ->> 'balanceLengthMeters'), '')::numeric, 0) = 6640
--         THEN jsonb_set(elem, '{balanceLengthMeters}', '17401'::jsonb, true)
--         ELSE elem
--       END
--     )
--     FROM jsonb_array_elements(COALESCE(job_details -> 'inputRollsList', '[]'::jsonb)) AS elem
--   ),
--   true
-- )
-- WHERE id = 'ORD-2026-228'
--   AND job_details IS NOT NULL
--   AND jsonb_typeof(job_details -> 'inputRollsList') = 'array'
--   AND EXISTS (
--     SELECT 1
--     FROM jsonb_array_elements(job_details -> 'inputRollsList') AS target(elem)
--     WHERE lower(btrim(coalesce(target.elem ->> 'barcodeId', target.elem ->> 'barcode', ''))) = 'rm-bc-sil/grn/26-27/213-l1-r2'
--       AND coalesce(nullif(btrim(target.elem ->> 'balanceLengthMeters'), '')::numeric, 0) = 6640
--   );
--
-- COMMIT;

-- ============================================================================
-- 3. ROLLBACK (Commented out — restores 6,640 m if needed)
-- ============================================================================
-- BEGIN;
--
-- UPDATE public.inventory_rolls
-- SET length_meters = 6640
-- WHERE lower(btrim(barcode_id)) = 'rm-bc-sil/grn/26-27/213-l1-r2-bal'
--   AND length_meters = 17401;
--
-- UPDATE public.orders
-- SET job_details = jsonb_set(
--   job_details,
--   '{inputRollsList}',
--   (
--     SELECT jsonb_agg(
--       CASE
--         WHEN lower(btrim(coalesce(elem ->> 'barcodeId', elem ->> 'barcode', ''))) = 'rm-bc-sil/grn/26-27/213-l1-r2'
--           AND coalesce(nullif(btrim(elem ->> 'balanceLengthMeters'), '')::numeric, 0) = 17401
--         THEN jsonb_set(elem, '{balanceLengthMeters}', '6640'::jsonb, true)
--         ELSE elem
--       END
--     )
--     FROM jsonb_array_elements(COALESCE(job_details -> 'inputRollsList', '[]'::jsonb)) AS elem
--   ),
--   true
-- )
-- WHERE id = 'ORD-2026-228'
--   AND job_details IS NOT NULL
--   AND jsonb_typeof(job_details -> 'inputRollsList') = 'array'
--   AND EXISTS (
--     SELECT 1
--     FROM jsonb_array_elements(job_details -> 'inputRollsList') AS target(elem)
--     WHERE lower(btrim(coalesce(target.elem ->> 'barcodeId', target.elem ->> 'barcode', ''))) = 'rm-bc-sil/grn/26-27/213-l1-r2'
--       AND coalesce(nullif(btrim(target.elem ->> 'balanceLengthMeters'), '')::numeric, 0) = 17401
--   );
--
-- COMMIT;
