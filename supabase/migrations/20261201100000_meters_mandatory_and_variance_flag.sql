-- Configurable tolerance for meters cross-checking, default 8%,
-- plus nullable stage waste-meter columns and variance flags on production_records.
-- Idempotent: safe to re-run. Out-of-tolerance meters do NOT block save.

ALTER TABLE public.production_records
  ADD COLUMN IF NOT EXISTS meters_variance jsonb,
  ADD COLUMN IF NOT EXISTS printing_waste_meters numeric,
  ADD COLUMN IF NOT EXISTS lamination_waste_meters_l1 numeric,
  ADD COLUMN IF NOT EXISTS lamination_waste_meters_l2 numeric,
  ADD COLUMN IF NOT EXISTS slitting_waste_meters numeric,
  ADD COLUMN IF NOT EXISTS pouching_waste_meters numeric;

COMMENT ON COLUMN public.production_records.meters_variance IS
  'Append-only flags when entered meters fall outside meters_variance_tolerance_pct of expected input/parent meters. Visible to Admin and Plant Manager only. Does not block save.';
COMMENT ON COLUMN public.production_records.printing_waste_meters IS
  'Waste meters recorded on printing. Null means not recorded.';
COMMENT ON COLUMN public.production_records.lamination_waste_meters_l1 IS
  'Waste meters recorded on lamination pass 1. Null means not recorded.';
COMMENT ON COLUMN public.production_records.lamination_waste_meters_l2 IS
  'Waste meters recorded on lamination pass 2. Null means not recorded.';
COMMENT ON COLUMN public.production_records.slitting_waste_meters IS
  'Waste meters recorded on slitting. Null means not recorded.';
COMMENT ON COLUMN public.production_records.pouching_waste_meters IS
  'Waste meters recorded on pouching. Null means not recorded.';

DO $$
BEGIN
  IF to_regprocedure('private.direct_slit_metres(numeric, numeric, numeric, numeric)') IS NOT NULL THEN
    COMMENT ON FUNCTION private.direct_slit_metres(numeric, numeric, numeric, numeric) IS
      'Plain film meters. kg must be unprinted film. Do not pass printed or laminated output kg.';
  END IF;
END $$;

INSERT INTO public.system_settings (setting_key, setting_value, updated_at)
VALUES ('meters_variance_tolerance_pct', '8', pg_catalog.now())
ON CONFLICT (setting_key) DO NOTHING;
