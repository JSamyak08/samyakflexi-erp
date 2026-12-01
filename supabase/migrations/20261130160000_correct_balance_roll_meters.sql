-- Correct balance roll meter derivation to be proportional to remaining weight.
-- Pure schema/function migration: no one-off production data mutations.

CREATE OR REPLACE FUNCTION private.resolve_print_balance_meters(roll jsonb)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  meters_run numeric;
  before_m numeric;
  initial_kg numeric;
  consumed_kg numeric;
  balance_kg numeric;
  legacy numeric;
BEGIN
  IF roll IS NULL OR jsonb_typeof(roll) IS DISTINCT FROM 'object' THEN
    RETURN NULL;
  END IF;

  IF lower(coalesce(roll ->> 'isManualBalance', '')) IN ('true', 't', '1') THEN
    legacy := private.print_patch_number(roll, 'balanceLengthMeters');
    IF legacy IS NOT NULL AND legacy > 0 THEN
      RETURN round(legacy);
    END IF;
  END IF;

  initial_kg := COALESCE(
    private.print_patch_number(roll, 'initialWeightKg'),
    private.print_patch_number(roll, 'initialKg')
  );
  consumed_kg := COALESCE(
    private.print_patch_number(roll, 'consumedWeightKg'),
    private.print_patch_number(roll, 'consumedKg')
  );
  balance_kg := COALESCE(
    private.print_patch_number(roll, 'balanceKg'),
    private.print_patch_number(roll, 'availableWeightKg'),
    CASE WHEN initial_kg IS NOT NULL AND consumed_kg IS NOT NULL AND initial_kg > consumed_kg
         THEN initial_kg - consumed_kg
         ELSE NULL END
  );
  before_m := COALESCE(
    private.print_patch_number(roll, 'lengthMetersBefore'),
    private.print_patch_number(roll, 'lengthMeters')
  );

  -- 1. Proportional calculation from remaining plain film weight:
  IF before_m IS NOT NULL AND before_m > 0 AND initial_kg IS NOT NULL AND initial_kg > 0 AND balance_kg IS NOT NULL AND balance_kg > 0 THEN
    RETURN round((before_m * balance_kg) / initial_kg);
  END IF;

  -- 2. Explicit or legacy balance length:
  legacy := private.print_patch_number(roll, 'balanceLengthMeters');
  IF legacy IS NOT NULL AND legacy > 0 THEN
    RETURN legacy;
  END IF;

  -- 3. Fallback: before - meters_run (only when weights are missing):
  meters_run := private.print_patch_number(roll, 'metersRun');
  IF meters_run IS NOT NULL AND before_m IS NOT NULL AND meters_run >= 0 AND before_m > meters_run THEN
    RETURN round(before_m - meters_run);
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.resolve_print_balance_meters(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.resolve_print_balance_meters(jsonb) TO authenticated;
