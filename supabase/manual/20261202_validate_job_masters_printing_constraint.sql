-- Post-migration validation script for public.job_masters.printing.
-- PREVIEW runs read-only checks. VALIDATE stays commented out until after the
-- production migration (20261202100000_wastage_allowances_and_job_printing.sql)
-- has been applied and zero invalid rows are confirmed.

-- 1. PREVIEW (read-only)
SELECT
  c.conname,
  c.convalidated,
  pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint AS c
WHERE c.conrelid = 'public.job_masters'::regclass
  AND c.conname = 'job_masters_printing_required';

SELECT
  id,
  sku_code,
  job_name,
  printing,
  printing_process
FROM public.job_masters
WHERE nullif(btrim(coalesce(printing, '')), '') IS NULL
   OR lower(btrim(printing)) !~ '(reverse|surface)';

-- 2. VALIDATE (commented out — uncomment & run ONLY after production migration)
-- ALTER TABLE public.job_masters VALIDATE CONSTRAINT job_masters_printing_required;
