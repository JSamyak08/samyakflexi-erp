-- Correct balance roll meter derivation to be proportional to remaining weight,
-- and repair records for RM-BC-SIL/GRN/26-27/213-L1-R2-BAL.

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

  -- 1. Proportional calculation from weight:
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

-- Direct correction for the balance roll created on ORD-2026-228:
-- Mother roll: 191.40 kg with 13,073 m. Consumed: 54.00 kg. Balance: 137.40 kg -> 9,385 m.
UPDATE public.inventory_rolls
SET length_meters = 9385
WHERE lower(btrim(barcode_id)) = 'rm-bc-sil/grn/26-27/213-l1-r2-bal';

-- Update JSON payloads in orders where this roll was recorded
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'orders') THEN
    UPDATE public.orders
    SET printing_details = jsonb_set(
      printing_details,
      '{balanceRolls}',
      (
        SELECT jsonb_agg(
          CASE
            WHEN lower(btrim(elem->>'barcodeId')) = 'rm-bc-sil/grn/26-27/213-l1-r2-bal'
            THEN jsonb_set(elem, '{lengthMeters}', '9385'::jsonb)
            ELSE elem
          END
        )
        FROM jsonb_array_elements(COALESCE(printing_details->'balanceRolls', '[]'::jsonb)) AS elem
      )
    )
    WHERE printing_details ? 'balanceRolls'
      AND printing_details::text LIKE '%RM-BC-SIL/GRN/26-27/213-L1-R2-BAL%';
  END IF;
END $$;
