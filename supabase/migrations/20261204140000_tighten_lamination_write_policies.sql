-- Follow-up to 20261204130000_lamination_role_and_module.sql (already applied on test).
-- Tightens write policies (INSERT, UPDATE, DELETE) on orders, job_masters, inventory,
-- and printing_machines so they check private.can_any(<existing modules>) only, with
-- no private.can_edit_lamination(). SELECT remains can_any(...) OR can_read_lamination(),
-- and inventory_rolls writes remain can_any(...) OR can_edit_lamination().
--
-- Idempotent; does not touch production_records, production_record_flags, or role_permissions.

DO $rls$
DECLARE
  spec record;
  mod_array text;
  write_expr text;
BEGIN
  IF to_regprocedure('private.can_any(text[])') IS NULL
     OR to_regprocedure('private.can_read_lamination()') IS NULL
     OR to_regprocedure('private.can_edit_lamination()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    RETURN;
  END IF;

  FOR spec IN
    SELECT * FROM (
      VALUES
        ('inventory_rolls',   ARRAY['inventory','material_indents','production_records','printing_scheduler']::text[], true),
        ('orders',            ARRAY['orders','job_punching','sales','production_records','printing_scheduler']::text[], false),
        ('job_masters',       ARRAY['job_masters','job_punching','orders','cylinders','printing_scheduler']::text[], false),
        ('inventory',         ARRAY['inventory','material_indents','purchase_orders','production_records','printing_scheduler']::text[], false),
        ('printing_machines', ARRAY['printing_scheduler','production_records']::text[], false)
    ) AS specs(tbl, mods, allow_lam_write)
  LOOP
    IF to_regclass('public.' || spec.tbl) IS NULL THEN
      CONTINUE;
    END IF;

    SELECT 'ARRAY[' || string_agg(quote_literal(k), ',') || ']::text[]'
      INTO mod_array
    FROM unnest(spec.mods) AS u(k);

    IF spec.allow_lam_write THEN
      write_expr := format('private.can_any(%s) OR private.can_edit_lamination()', mod_array);
    ELSE
      write_expr := format('private.can_any(%s)', mod_array);
    END IF;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', spec.tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', spec.tbl || '_insert', spec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', spec.tbl || '_update', spec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', spec.tbl || '_delete', spec.tbl);

    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (%s)',
      spec.tbl || '_insert',
      spec.tbl,
      write_expr
    );

    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)',
      spec.tbl || '_update',
      spec.tbl,
      write_expr,
      write_expr
    );

    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (%s)',
      spec.tbl || '_delete',
      spec.tbl,
      write_expr
    );
  END LOOP;
END
$rls$;
