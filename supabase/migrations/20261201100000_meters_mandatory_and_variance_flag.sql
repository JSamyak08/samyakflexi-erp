-- Configurable tolerance for meters cross-checking, default 8%.
-- Admin and Plant Manager may review records flagged when entered meters fall outside tolerance of expected input film meters or parent run meters.
-- Non-blocking: out-of-tolerance meters do NOT block save.

ALTER TABLE public.production_records
  ADD COLUMN IF NOT EXISTS meters_variance jsonb;

COMMENT ON COLUMN public.production_records.meters_variance IS
  'Append-only flags when entered meters fall outside meters_variance_tolerance_pct of expected input/parent meters. Visible to Admin and Plant Manager only. Does not block save.';

DO $$
BEGIN
  IF to_regclass('private.direct_slit_metres') IS NOT NULL THEN
    COMMENT ON FUNCTION private.direct_slit_metres(numeric, numeric, numeric, numeric) IS
      'Plain film meters. kg must be unprinted film. Do not pass printed or laminated output kg.';
  END IF;
END $$;

INSERT INTO public.system_settings (setting_key, setting_value, updated_at)
VALUES ('meters_variance_tolerance_pct', '8', pg_catalog.now())
ON CONFLICT (setting_key) DO NOTHING;
