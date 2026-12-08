-- Preview only. This file does not UPDATE any row.
-- It lists production_records.process_logs rolls whose outputRolls or
-- rollsBreakdown entries the backfill would change.
-- Create the helper functions first by applying
-- supabase/migrations/20261208143000_backfill_output_roll_specs.sql
-- up to (and not including) its UPDATE, or run this after that migration
-- to confirm the remaining set is empty.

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
         private.fill_output_roll_specs(elems.value, spec_rows.print_film, spec_rows.print_micron, spec_rows.print_width) AS filled
  FROM jsonb_array_elements(spec_rows.process_logs -> 'outputRolls') WITH ORDINALITY AS elems(value, ordinality)
  WHERE jsonb_typeof(spec_rows.process_logs -> 'outputRolls') = 'array'
  UNION ALL
  SELECT 'rollsBreakdown'::text, elems.ordinality, elems.value,
         private.fill_output_roll_specs(elems.value, spec_rows.print_film, spec_rows.print_micron, spec_rows.print_width)
  FROM jsonb_array_elements(spec_rows.process_logs -> 'rollsBreakdown') WITH ORDINALITY AS elems(value, ordinality)
  WHERE jsonb_typeof(spec_rows.process_logs -> 'rollsBreakdown') = 'array'
) AS listed
WHERE listed.roll IS DISTINCT FROM listed.filled
ORDER BY spec_rows.id, listed.array_name, listed.ordinality;
