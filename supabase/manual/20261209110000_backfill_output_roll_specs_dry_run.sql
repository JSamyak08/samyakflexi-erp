-- Self-contained preview only using pg_temp helpers.
-- Does not UPDATE any row and ends with the preview SELECT so SQL Editor shows results directly.

CREATE OR REPLACE FUNCTION pg_temp.output_roll_text_missing(roll jsonb, key text)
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

CREATE OR REPLACE FUNCTION pg_temp.output_roll_number_missing(roll jsonb, key text)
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

CREATE OR REPLACE FUNCTION pg_temp.normalize_output_roll_label(roll jsonb, key text)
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

CREATE OR REPLACE FUNCTION pg_temp.fill_output_roll_specs(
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

  next_roll := pg_temp.normalize_output_roll_label(next_roll, 'rollNo');
  next_roll := pg_temp.normalize_output_roll_label(next_roll, 'unitNo');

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
    IF pg_temp.output_roll_text_missing(next_roll, 'filmType') THEN
      v_film := coalesce(
        sfg_film,
        inv_film,
        nullif(pg_catalog.btrim(coalesce(print_film, '')), '')
      );
      IF v_film IS NOT NULL AND pg_catalog.lower(v_film) NOT IN ('not recorded', '-', 'null') THEN
        next_roll := pg_catalog.jsonb_set(next_roll, '{filmType}', pg_catalog.to_jsonb(v_film), true);
      END IF;
    END IF;

    IF pg_temp.output_roll_number_missing(next_roll, 'micron') THEN
      v_micron := coalesce(
        sfg_micron,
        inv_micron,
        CASE WHEN print_micron > 0 THEN print_micron ELSE NULL END
      );
      IF v_micron IS NOT NULL THEN
        next_roll := pg_catalog.jsonb_set(next_roll, '{micron}', pg_catalog.to_jsonb(v_micron), true);
      END IF;
    END IF;

    IF pg_temp.output_roll_number_missing(next_roll, 'widthMm') THEN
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

  IF pg_temp.output_roll_text_missing(next_roll, 'inwardDatetime') THEN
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

WITH spec_rows AS (
  SELECT
    rec.id,
    rec.order_id,
    coalesce(
      nullif(btrim(rec.print_film_type), ''),
      nullif(btrim(rec.process_logs ->> 'printFilmType'), '')
    ) AS print_film,
    coalesce(
      CASE WHEN rec.print_micron > 0 THEN rec.print_micron END,
      CASE
        WHEN btrim(coalesce(rec.process_logs ->> 'printMicron', '')) ~ '^[0-9]+(\.[0-9]+)?$'
         AND (rec.process_logs ->> 'printMicron')::numeric > 0
        THEN (rec.process_logs ->> 'printMicron')::numeric
      END
    ) AS print_micron,
    coalesce(
      CASE WHEN rec.print_width_mm > 0 THEN rec.print_width_mm END,
      CASE
        WHEN btrim(coalesce(rec.process_logs ->> 'printWidthMm', '')) ~ '^[0-9]+(\.[0-9]+)?$'
         AND (rec.process_logs ->> 'printWidthMm')::numeric > 0
        THEN (rec.process_logs ->> 'printWidthMm')::numeric
      END
    ) AS print_width,
    rec.process_logs
  FROM public.production_records AS rec
  WHERE jsonb_typeof(rec.process_logs) = 'object'
)
SELECT
  spec_rows.id,
  spec_rows.order_id,
  listed.array_name,
  listed.ordinality AS roll_index,
  coalesce(listed.roll ->> 'barcodeId', listed.roll ->> 'barcode', listed.roll ->> 'rollId', listed.roll ->> 'id') AS barcode,
  listed.roll ->> 'rollNo' AS roll_no_before,
  listed.filled ->> 'rollNo' AS roll_no_after,
  listed.roll ->> 'filmType' AS film_before,
  listed.filled ->> 'filmType' AS film_after,
  listed.roll ->> 'micron' AS micron_before,
  listed.filled ->> 'micron' AS micron_after,
  listed.roll ->> 'widthMm' AS width_before,
  listed.filled ->> 'widthMm' AS width_after,
  listed.roll ->> 'inwardDatetime' AS inward_before,
  listed.filled ->> 'inwardDatetime' AS inward_after
FROM spec_rows
CROSS JOIN LATERAL (
  SELECT 'outputRolls'::text AS array_name, elems.ordinality, elems.value AS roll,
         pg_temp.fill_output_roll_specs(elems.value, spec_rows.print_film, spec_rows.print_micron, spec_rows.print_width) AS filled
  FROM jsonb_array_elements(spec_rows.process_logs -> 'outputRolls') WITH ORDINALITY AS elems(value, ordinality)
  WHERE jsonb_typeof(spec_rows.process_logs -> 'outputRolls') = 'array'
  UNION ALL
  SELECT 'rollsBreakdown'::text, elems.ordinality, elems.value,
         pg_temp.fill_output_roll_specs(elems.value, spec_rows.print_film, spec_rows.print_micron, spec_rows.print_width)
  FROM jsonb_array_elements(spec_rows.process_logs -> 'rollsBreakdown') WITH ORDINALITY AS elems(value, ordinality)
  WHERE jsonb_typeof(spec_rows.process_logs -> 'rollsBreakdown') = 'array'
) AS listed
WHERE listed.roll IS DISTINCT FROM listed.filled
ORDER BY spec_rows.id, listed.array_name, listed.ordinality;
