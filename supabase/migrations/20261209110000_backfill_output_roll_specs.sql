-- Fill missing output-roll specs inside production_records.process_logs only.
-- outputRolls and rollsBreakdown are the arrays the Production Record table reads.
-- For Printing rolls (stage starts with Printing / Printed / Print run / Rotogravure,
-- or blank stage on a non-FG SFG-PRN-* barcode or stock with printing sfg_type), a missing
-- filmType, micron, or widthMm is copied from sfg_goods (sfg_batch_code), then
-- inventory_rolls (barcode_id), then this record's print film fields. Non-printing stages
-- (Lamination, Slitting, Pouching, Reprint, Inspection, FG, or unknown non-SFG-PRN- barcodes)
-- keep rollNo / unitNo normalization and inwardDatetime only (skipping filmType/micron/widthMm).
-- An existing value, including 0, is left as it is.
-- A rollNo or unitNo saved as "Roll #3" (or "Roll #Roll #3") becomes the number.
-- Requires 20261209090000_stop_bal_roll_rehome (so output-roll-only saves skip ledger triggers).
-- The 5 temporary helper functions are dropped at the end. Running this again
-- changes nothing.
--
-- Dry run: run supabase/manual/20261209110000_backfill_output_roll_specs_dry_run.sql
-- (uses pg_temp.* helpers and ends with the preview SELECT).

DO $g$ BEGIN IF pg_get_functiondef('private.trg_production_record_roll_ledger()'::regprocedure) NOT LIKE '%(OLD.process_logs -> ''sfgConsumptions'') IS NOT DISTINCT FROM (NEW.process_logs -> ''sfgConsumptions'')%' THEN RAISE EXCEPTION 'Apply 20261209090000_stop_bal_roll_rehome first'; END IF; END $g$;

CREATE SCHEMA IF NOT EXISTS private;

CREATE OR REPLACE FUNCTION private.output_roll_text_missing(roll jsonb, key text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN roll IS NULL OR pg_catalog.jsonb_typeof(roll) IS DISTINCT FROM 'object' THEN true
    WHEN NOT (roll ? key) THEN true
    WHEN pg_catalog.jsonb_typeof(roll -> key) = 'null' THEN true
    WHEN pg_catalog.lower(pg_catalog.btrim(coalesce(roll ->> key, ''))) IN ('', '-', 'not recorded', 'null') THEN true
    ELSE false
  END;
$$;

CREATE OR REPLACE FUNCTION private.output_roll_number_missing(roll jsonb, key text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN roll IS NULL OR pg_catalog.jsonb_typeof(roll) IS DISTINCT FROM 'object' THEN true
    WHEN NOT (roll ? key) THEN true
    WHEN pg_catalog.jsonb_typeof(roll -> key) = 'null' THEN true
    WHEN pg_catalog.jsonb_typeof(roll -> key) = 'number' THEN false
    WHEN pg_catalog.jsonb_typeof(roll -> key) = 'string'
      AND pg_catalog.btrim(roll ->> key) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN false
    WHEN pg_catalog.jsonb_typeof(roll -> key) = 'string'
      AND pg_catalog.btrim(roll ->> key) = '' THEN true
    ELSE true
  END;
$$;

CREATE OR REPLACE FUNCTION private.normalize_output_roll_label(roll jsonb, key text)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  label text;
  stripped text;
BEGIN
  IF roll IS NULL OR pg_catalog.jsonb_typeof(roll) IS DISTINCT FROM 'object' THEN
    RETURN roll;
  END IF;
  label := roll ->> key;
  IF label IS NULL OR label !~* '^\s*(roll\s*#)' THEN
    RETURN roll;
  END IF;
  stripped := pg_catalog.btrim(pg_catalog.regexp_replace(label, '^\s*((roll\s*#\s*)+)', '', 'i'));
  IF stripped ~ '^[0-9]+$' THEN
    RETURN pg_catalog.jsonb_set(roll, ARRAY[key], pg_catalog.to_jsonb(stripped::integer), true);
  END IF;
  IF stripped <> '' THEN
    RETURN pg_catalog.jsonb_set(roll, ARRAY[key], pg_catalog.to_jsonb(stripped), true);
  END IF;
  RETURN roll;
END;
$$;

CREATE OR REPLACE FUNCTION private.fill_output_roll_specs(
  roll jsonb,
  print_film text,
  print_micron numeric,
  print_width numeric
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  next_roll jsonb := roll;
  v_barcode text;
  v_stage text;
  v_roll_type text;
  v_category text;
  sfg_film text;
  sfg_micron numeric;
  sfg_width numeric;
  sfg_at timestamptz;
  sfg_stage text;
  inv_film text;
  inv_micron numeric;
  inv_width numeric;
  inv_at timestamptz;
  inv_stage text;
  v_stock_stage text;
  v_is_printing boolean;
  v_film text;
  v_micron numeric;
  v_width_mm numeric;
  v_inward timestamptz;
BEGIN
  IF roll IS NULL OR pg_catalog.jsonb_typeof(roll) IS DISTINCT FROM 'object' THEN
    RETURN roll;
  END IF;

  next_roll := private.normalize_output_roll_label(next_roll, 'rollNo');
  next_roll := private.normalize_output_roll_label(next_roll, 'unitNo');

  v_barcode := pg_catalog.btrim(coalesce(
    nullif(roll ->> 'barcodeId', ''),
    nullif(roll ->> 'barcode', ''),
    nullif(roll ->> 'rollId', ''),
    nullif(roll ->> 'sfgBatchCode', ''),
    nullif(roll ->> 'id', ''),
    ''
  ));

  IF v_barcode <> '' AND pg_catalog.to_regclass('public.sfg_goods') IS NOT NULL THEN
    SELECT
      nullif(pg_catalog.btrim(s.film_type), ''),
      CASE WHEN s.micron > 0 THEN s.micron ELSE NULL END,
      CASE WHEN s.width_mm > 0 THEN s.width_mm ELSE NULL END,
      s.created_at,
      nullif(pg_catalog.btrim(s.sfg_type), '')
    INTO sfg_film, sfg_micron, sfg_width, sfg_at, sfg_stage
    FROM public.sfg_goods AS s
    WHERE pg_catalog.lower(pg_catalog.btrim(s.sfg_batch_code)) = pg_catalog.lower(v_barcode)
    ORDER BY s.created_at DESC NULLS LAST, s.sfg_batch_code ASC
    LIMIT 1;
  END IF;

  IF v_barcode <> '' AND pg_catalog.to_regclass('public.inventory_rolls') IS NOT NULL THEN
    SELECT
      nullif(pg_catalog.btrim(i.film_type), ''),
      CASE WHEN i.micron > 0 THEN i.micron ELSE NULL END,
      CASE WHEN i.width_mm > 0 THEN i.width_mm ELSE NULL END,
      i.inward_datetime,
      nullif(pg_catalog.btrim(i.sfg_type), '')
    INTO inv_film, inv_micron, inv_width, inv_at, inv_stage
    FROM public.inventory_rolls AS i
    WHERE pg_catalog.lower(pg_catalog.btrim(i.barcode_id)) = pg_catalog.lower(v_barcode)
    ORDER BY i.inward_datetime DESC NULLS LAST, i.barcode_id ASC
    LIMIT 1;
  END IF;

  v_stage := pg_catalog.btrim(coalesce(roll ->> 'stage', ''));
  v_roll_type := pg_catalog.lower(pg_catalog.btrim(coalesce(roll ->> 'rollType', '')));
  v_category := pg_catalog.lower(pg_catalog.btrim(coalesce(roll ->> 'category', '')));
  v_stock_stage := pg_catalog.btrim(coalesce(sfg_stage, inv_stage, ''));

  IF v_stage <> '' THEN
    v_is_printing := (v_stage ~* '^(printing|printed|print run|rotogravure)');
  ELSIF v_roll_type = 'fg' OR v_category LIKE 'finished%' OR v_barcode ~* '^fg-' THEN
    v_is_printing := false;
  ELSIF v_stock_stage <> '' THEN
    v_is_printing := (v_stock_stage ~* '^(printing|printed|print run|rotogravure)');
  ELSE
    v_is_printing := (v_barcode ~* '^SFG-PRN-');
  END IF;

  IF v_is_printing THEN
    IF private.output_roll_text_missing(next_roll, 'filmType') THEN
      v_film := coalesce(
        sfg_film,
        inv_film,
        nullif(pg_catalog.btrim(coalesce(print_film, '')), '')
      );
      IF v_film IS NOT NULL AND pg_catalog.lower(v_film) NOT IN ('not recorded', '-', 'null') THEN
        next_roll := pg_catalog.jsonb_set(next_roll, '{filmType}', pg_catalog.to_jsonb(v_film), true);
      END IF;
    END IF;

    IF private.output_roll_number_missing(next_roll, 'micron') THEN
      v_micron := coalesce(
        sfg_micron,
        inv_micron,
        CASE WHEN print_micron > 0 THEN print_micron ELSE NULL END
      );
      IF v_micron IS NOT NULL THEN
        next_roll := pg_catalog.jsonb_set(next_roll, '{micron}', pg_catalog.to_jsonb(v_micron), true);
      END IF;
    END IF;

    IF private.output_roll_number_missing(next_roll, 'widthMm') THEN
      v_width_mm := coalesce(
        sfg_width,
        inv_width,
        CASE WHEN print_width > 0 THEN print_width ELSE NULL END
      );
      IF v_width_mm IS NOT NULL THEN
        next_roll := pg_catalog.jsonb_set(next_roll, '{widthMm}', pg_catalog.to_jsonb(v_width_mm), true);
      END IF;
    END IF;
  END IF;

  IF private.output_roll_text_missing(next_roll, 'inwardDatetime') THEN
    v_inward := coalesce(inv_at, sfg_at);
    IF v_inward IS NOT NULL THEN
      next_roll := pg_catalog.jsonb_set(
        next_roll,
        '{inwardDatetime}',
        pg_catalog.to_jsonb(pg_catalog.to_char(v_inward AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
        true
      );
    END IF;
  END IF;

  RETURN next_roll;
END;
$$;

CREATE OR REPLACE FUNCTION private.fill_output_roll_array(
  rolls jsonb,
  print_film text,
  print_micron numeric,
  print_width numeric
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN pg_catalog.jsonb_typeof(rolls) IS DISTINCT FROM 'array' THEN rolls
    ELSE coalesce((
      SELECT pg_catalog.jsonb_agg(
        private.fill_output_roll_specs(listed.value, print_film, print_micron, print_width)
        ORDER BY listed.ordinality
      )
      FROM pg_catalog.jsonb_array_elements(rolls) WITH ORDINALITY AS listed(value, ordinality)
    ), '[]'::jsonb)
  END;
$$;

UPDATE public.production_records AS pr
SET process_logs = patched.logs
FROM (
  SELECT
    rec.id,
    rec.process_logs
      || CASE
           WHEN pg_catalog.jsonb_typeof(rec.process_logs -> 'outputRolls') = 'array' THEN
             pg_catalog.jsonb_build_object(
               'outputRolls',
               private.fill_output_roll_array(
                 rec.process_logs -> 'outputRolls',
                 spec.print_film,
                 spec.print_micron,
                 spec.print_width
               )
             )
           ELSE '{}'::jsonb
         END
      || CASE
           WHEN pg_catalog.jsonb_typeof(rec.process_logs -> 'rollsBreakdown') = 'array' THEN
             pg_catalog.jsonb_build_object(
               'rollsBreakdown',
               private.fill_output_roll_array(
                 rec.process_logs -> 'rollsBreakdown',
                 spec.print_film,
                 spec.print_micron,
                 spec.print_width
               )
             )
           ELSE '{}'::jsonb
         END AS logs
  FROM public.production_records AS rec
  CROSS JOIN LATERAL (
    SELECT
      coalesce(
        nullif(pg_catalog.btrim(rec.print_film_type), ''),
        nullif(pg_catalog.btrim(rec.process_logs ->> 'printFilmType'), '')
      ) AS print_film,
      coalesce(
        CASE WHEN rec.print_micron > 0 THEN rec.print_micron END,
        CASE
          WHEN pg_catalog.btrim(coalesce(rec.process_logs ->> 'printMicron', '')) ~ '^[0-9]+(\.[0-9]+)?$'
           AND (rec.process_logs ->> 'printMicron')::numeric > 0
          THEN (rec.process_logs ->> 'printMicron')::numeric
        END
      ) AS print_micron,
      coalesce(
        CASE WHEN rec.print_width_mm > 0 THEN rec.print_width_mm END,
        CASE
          WHEN pg_catalog.btrim(coalesce(rec.process_logs ->> 'printWidthMm', '')) ~ '^[0-9]+(\.[0-9]+)?$'
           AND (rec.process_logs ->> 'printWidthMm')::numeric > 0
          THEN (rec.process_logs ->> 'printWidthMm')::numeric
        END
      ) AS print_width
  ) AS spec
  WHERE pg_catalog.jsonb_typeof(rec.process_logs) = 'object'
) AS patched
WHERE pr.id = patched.id
  AND pr.process_logs IS DISTINCT FROM patched.logs;

DROP FUNCTION IF EXISTS private.fill_output_roll_array(jsonb, text, numeric, numeric);
DROP FUNCTION IF EXISTS private.fill_output_roll_specs(jsonb, text, numeric, numeric);
DROP FUNCTION IF EXISTS private.normalize_output_roll_label(jsonb, text);
DROP FUNCTION IF EXISTS private.output_roll_number_missing(jsonb, text);
DROP FUNCTION IF EXISTS private.output_roll_text_missing(jsonb, text);
