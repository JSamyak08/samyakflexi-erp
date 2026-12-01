-- One-off data repair for balance roll RM-BC-SIL/GRN/26-27/213-L1-R2-BAL (ORD-2026-228).
-- Not part of migrations and NEVER run automatically.
-- Mother roll RM-BC-SIL/GRN/26-27/213-L1-R2: 191.40 kg initial with 13,073 m.
-- Consumed: 54.00 kg. Remaining balance: 137.40 kg -> round(13073 * 137.40 / 191.40) = 9,385 m.
-- Previous bug stored 13,073 - 6,433 = 6,640 m.
--
-- Pasting this whole file runs ONLY the read-only PREVIEW below.
-- Sections 2 (APPLY) and 3 (ROLLBACK) are commented out so nothing mutates
-- until you explicitly review the preview and run Section 2 after approval.

-- ============================================================================
-- 1. PREVIEW (Read-only — safe to paste & run)
-- ============================================================================
SELECT
  barcode_id,
  net_weight_kg,
  available_weight_kg,
  length_meters AS current_length_meters,
  9385 AS target_length_meters,
  order_id,
  status,
  inward_datetime
FROM public.inventory_rolls
WHERE lower(btrim(barcode_id)) = 'rm-bc-sil/grn/26-27/213-l1-r2-bal';

SELECT
  id AS order_id,
  job_name,
  job_details -> 'inputRollsList' AS input_rolls_list
FROM public.orders
WHERE id = 'ORD-2026-228'
   OR job_details::text ILIKE '%RM-BC-SIL/GRN/26-27/213-L1-R2%';

SELECT
  sfg_batch_code,
  order_id,
  CASE
    WHEN notes ~ '^\s*\{' THEN (notes::jsonb -> 'runBalanceRolls')
    ELSE NULL
  END AS run_balance_rolls
FROM public.sfg_goods
WHERE order_id = 'ORD-2026-228'
   OR notes ILIKE '%RM-BC-SIL/GRN/26-27/213-L1-R2-BAL%';

-- ============================================================================
-- 2. APPLY (Commented out — uncomment & run ONLY after owner approval)
-- ============================================================================
-- BEGIN;
--
-- UPDATE public.inventory_rolls
-- SET length_meters = 9385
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
--           AND coalesce((elem ->> 'balanceLengthMeters')::numeric, 0) = 6640
--         THEN jsonb_set(elem, '{balanceLengthMeters}', '9385'::jsonb, true)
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
--   AND (job_details -> 'inputRollsList')::text ILIKE '%RM-BC-SIL/GRN/26-27/213-L1-R2%';
--
-- UPDATE public.sfg_goods
-- SET notes = jsonb_set(
--   notes::jsonb,
--   '{runBalanceRolls}',
--   (
--     SELECT jsonb_agg(
--       CASE
--         WHEN lower(btrim(coalesce(elem ->> 'barcodeId', elem ->> 'id', ''))) = 'rm-bc-sil/grn/26-27/213-l1-r2-bal'
--           AND coalesce((elem ->> 'lengthMeters')::numeric, 0) = 6640
--         THEN jsonb_set(elem, '{lengthMeters}', '9385'::jsonb, true)
--         ELSE elem
--       END
--     )
--     FROM jsonb_array_elements(COALESCE(notes::jsonb -> 'runBalanceRolls', '[]'::jsonb)) AS elem
--   ),
--   true
-- )::text
-- WHERE (order_id = 'ORD-2026-228' OR notes ILIKE '%RM-BC-SIL/GRN/26-27/213-L1-R2-BAL%')
--   AND notes ~ '^\s*\{'
--   AND jsonb_typeof(notes::jsonb -> 'runBalanceRolls') = 'array';
--
-- COMMIT;

-- ============================================================================
-- 3. ROLLBACK (Commented out — restores 6,640 m across all 3 tables if needed)
-- ============================================================================
-- BEGIN;
--
-- UPDATE public.inventory_rolls
-- SET length_meters = 6640
-- WHERE lower(btrim(barcode_id)) = 'rm-bc-sil/grn/26-27/213-l1-r2-bal'
--   AND length_meters = 9385;
--
-- UPDATE public.orders
-- SET job_details = jsonb_set(
--   job_details,
--   '{inputRollsList}',
--   (
--     SELECT jsonb_agg(
--       CASE
--         WHEN lower(btrim(coalesce(elem ->> 'barcodeId', elem ->> 'barcode', ''))) = 'rm-bc-sil/grn/26-27/213-l1-r2'
--           AND coalesce((elem ->> 'balanceLengthMeters')::numeric, 0) = 9385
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
--   AND jsonb_typeof(job_details -> 'inputRollsList') = 'array';
--
-- UPDATE public.sfg_goods
-- SET notes = jsonb_set(
--   notes::jsonb,
--   '{runBalanceRolls}',
--   (
--     SELECT jsonb_agg(
--       CASE
--         WHEN lower(btrim(coalesce(elem ->> 'barcodeId', elem ->> 'id', ''))) = 'rm-bc-sil/grn/26-27/213-l1-r2-bal'
--           AND coalesce((elem ->> 'lengthMeters')::numeric, 0) = 9385
--         THEN jsonb_set(elem, '{lengthMeters}', '6640'::jsonb, true)
--         ELSE elem
--       END
--     )
--     FROM jsonb_array_elements(COALESCE(notes::jsonb -> 'runBalanceRolls', '[]'::jsonb)) AS elem
--   ),
--   true
-- )::text
-- WHERE (order_id = 'ORD-2026-228' OR notes ILIKE '%RM-BC-SIL/GRN/26-27/213-L1-R2-BAL%')
--   AND notes ~ '^\s*\{'
--   AND jsonb_typeof(notes::jsonb -> 'runBalanceRolls') = 'array';
--
-- COMMIT;
