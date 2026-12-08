-- Fill missing output-roll specs inside production_records.process_logs only.
-- outputRolls and rollsBreakdown are the arrays the Production Record table reads.
-- A missing filmType, micron, widthMm, or inwardDatetime is copied from
-- sfg_goods (sfg_batch_code), then inventory_rolls (barcode_id), then this
-- record's print film fields. An existing value, including 0, is left as it is.
-- A rollNo or unitNo saved as "Roll #3" (or "Roll #Roll #3") becomes the number.
-- No other column is written. Running this again changes nothing.
--
-- Dry run: the SELECT at the bottom of this file is commented out. Uncomment
-- that SELECT and skip the UPDATE to list the rolls that would change.
-- The same SELECT is in
-- supabase/manual/20261208143000_backfill_output_roll_specs_dry_run.sql.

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
  barcode text;
  sfg_film text;
  sfg_micron numeric;
  sfg_width numeric;
  sfg_at timestamptz;
  inv_film text;
  inv_micron numeric;
  inv_width numeric;
  inv_at timestamptz;
  film text;
  micron numeric;
  width_mm numeric;
  inward timestamptz;
BEGIN
  IF roll IS NULL OR pg_catalog.jsonb_typeof(roll) IS DISTINCT FROM 'object' THEN
    RETURN roll;
  END IF;

  next_roll := private.normalize_output_roll_label(next_roll, 'rollNo');
  next_roll := private.normalize_output_roll_label(next_roll, 'unitNo');

  barcode := pg_catalog.btrim(coalesce(
    nullif(roll ->> 'barcodeId', ''),
    nullif(roll ->> 'barcode', ''),
    nullif(roll ->> 'rollId', ''),
    nullif(roll ->> 'sfgBatchCode', ''),
    nullif(roll ->> 'id', ''),
    ''
  ));

  IF barcode <> '' AND pg_catalog.to_regclass('public.sfg_goods') IS NOT NULL THEN
    SELECT
      nullif(pg_catalog.btrim(s.film_type), ''),
      CASE WHEN s.micron > 0 THEN s.micron ELSE NULL END,
      CASE WHEN s.width_mm > 0 THEN s.width_mm ELSE NULL END,
      s.created_at
    INTO sfg_film, sfg_micron, sfg_width, sfg_at
    FROM public.sfg_goods AS s
    WHERE pg_catalog.lower(pg_catalog.btrim(s.sfg_batch_code)) = pg_catalog.lower(barcode)
    LIMIT 1;
  END IF;

  IF barcode <> '' AND pg_catalog.to_regclass('public.inventory_rolls') IS NOT NULL THEN
    SELECT
      nullif(pg_catalog.btrim(i.film_type), ''),
      CASE WHEN i.micron > 0 THEN i.micron ELSE NULL END,
      CASE WHEN i.width_mm > 0 THEN i.width_mm ELSE NULL END,
      i.inward_datetime
    INTO inv_film, inv_micron, inv_width, inv_at
    FROM public.inventory_rolls AS i
    WHERE pg_catalog.lower(pg_catalog.btrim(i.barcode_id)) = pg_catalog.lower(barcode)
    LIMIT 1;
  END IF;

  IF private.output_roll_text_missing(next_roll, 'filmType') THEN
    film := coalesce(
      sfg_film,
      inv_film,
      nullif(pg_catalog.btrim(coalesce(print_film, '')), '')
    );
    IF film IS NOT NULL AND pg_catalog.lower(film) NOT IN ('not recorded', '-', 'null') THEN
      next_roll := pg_catalog.jsonb_set(next_roll, '{filmType}', pg_catalog.to_jsonb(film), true);
    END IF;
  END IF;

  IF private.output_roll_number_missing(next_roll, 'micron') THEN
    micron := coalesce(
      sfg_micron,
      inv_micron,
      CASE WHEN print_micron > 0 THEN print_micron ELSE NULL END
    );
    IF micron IS NOT NULL THEN
      next_roll := pg_catalog.jsonb_set(next_roll, '{micron}', pg_catalog.to_jsonb(micron), true);
    END IF;
  END IF;

  IF private.output_roll_number_missing(next_roll, 'widthMm') THEN
    width_mm := coalesce(
      sfg_width,
      inv_width,
      CASE WHEN print_width > 0 THEN print_width ELSE NULL END
    );
    IF width_mm IS NOT NULL THEN
      next_roll := pg_catalog.jsonb_set(next_roll, '{widthMm}', pg_catalog.to_jsonb(width_mm), true);
    END IF;
  END IF;

  IF private.output_roll_text_missing(next_roll, 'inwardDatetime') THEN
    inward := coalesce(inv_at, sfg_at);
    IF inward IS NOT NULL THEN
      next_roll := pg_catalog.jsonb_set(next_roll, '{inwardDatetime}', pg_catalog.to_jsonb(inward), true);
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

-- Dry run. Uncomment to list rolls this update would change. Do not run it
-- together with the UPDATE above if you only want a preview: comment the
-- UPDATE out first. This SELECT does not write.
--
-- WITH spec_rows AS (
--   SELECT
--     rec.id,
--     rec.order_id,
--     coalesce(
--       nullif(btrim(rec.print_film_type), ''),
--       nullif(btrim(rec.process_logs ->> 'printFilmType'), '')
--     ) AS print_film,
--     coalesce(
--       CASE WHEN rec.print_micron > 0 THEN rec.print_micron END,
--       CASE
--         WHEN btrim(coalesce(rec.process_logs ->> 'printMicron', '')) ~ '^[0-9]+(\.[0-9]+)?$'
--          AND (rec.process_logs ->> 'printMicron')::numeric > 0
--         THEN (rec.process_logs ->> 'printMicron')::numeric
--       END
--     ) AS print_micron,
--     coalesce(
--       CASE WHEN rec.print_width_mm > 0 THEN rec.print_width_mm END,
--       CASE
--         WHEN btrim(coalesce(rec.process_logs ->> 'printWidthMm', '')) ~ '^[0-9]+(\.[0-9]+)?$'
--          AND (rec.process_logs ->> 'printWidthMm')::numeric > 0
--         THEN (rec.process_logs ->> 'printWidthMm')::numeric
--       END
--     ) AS print_width,
--     rec.process_logs
--   FROM public.production_records AS rec
--   WHERE jsonb_typeof(rec.process_logs) = 'object'
-- )
-- SELECT
--   spec_rows.id,
--   spec_rows.order_id,
--   listed.array_name,
--   listed.ordinality AS roll_index,
--   coalesce(listed.roll ->> 'barcodeId', listed.roll ->> 'barcode', listed.roll ->> 'rollId', listed.roll ->> 'id') AS barcode,
--   listed.roll ->> 'rollNo' AS roll_no_before,
--   listed.filled ->> 'rollNo' AS roll_no_after,
--   listed.roll ->> 'filmType' AS film_before,
--   listed.filled ->> 'filmType' AS film_after,
--   listed.roll ->> 'micron' AS micron_before,
--   listed.filled ->> 'micron' AS micron_after,
--   listed.roll ->> 'widthMm' AS width_before,
--   listed.filled ->> 'widthMm' AS width_after,
--   listed.roll ->> 'inwardDatetime' AS inward_before,
--   listed.filled ->> 'inwardDatetime' AS inward_after
-- FROM spec_rows
-- CROSS JOIN LATERAL (
--   SELECT 'outputRolls'::text AS array_name, elems.ordinality, elems.value AS roll,
--          private.fill_output_roll_specs(elems.value, spec_rows.print_film, spec_rows.print_micron, spec_rows.print_width) AS filled
--   FROM jsonb_array_elements(spec_rows.process_logs -> 'outputRolls') WITH ORDINALITY AS elems(value, ordinality)
--   WHERE jsonb_typeof(spec_rows.process_logs -> 'outputRolls') = 'array'
--   UNION ALL
--   SELECT 'rollsBreakdown'::text, elems.ordinality, elems.value,
--          private.fill_output_roll_specs(elems.value, spec_rows.print_film, spec_rows.print_micron, spec_rows.print_width)
--   FROM jsonb_array_elements(spec_rows.process_logs -> 'rollsBreakdown') WITH ORDINALITY AS elems(value, ordinality)
--   WHERE jsonb_typeof(spec_rows.process_logs -> 'rollsBreakdown') = 'array'
-- ) AS listed
-- WHERE listed.roll IS DISTINCT FROM listed.filled
-- ORDER BY spec_rows.id, listed.array_name, listed.ordinality;
