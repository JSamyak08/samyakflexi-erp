-- PR-6 Slice L-0: Lamination Operator role, lamination module key, RLS helpers,
-- role_permissions backfill (only when key is missing), SFG view-only enforcement
-- for Lamination Operator, settings denylist, and queue/roll table access.
--
-- Idempotent and safe on repeated runs. Does not rewrite existing role_permissions
-- rows or existing updated_at values when the key is already present.

CREATE SCHEMA IF NOT EXISTS private;

-- 1. Register 'Lamination Operator' in private.app_role() and private.app_roles()
CREATE OR REPLACE FUNCTION private.app_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT u.role
  FROM public.users u
  WHERE (
      u.auth_user_id = auth.uid()
      OR (u.auth_user_id IS NULL AND u.id = auth.uid()::text)
    )
    AND u.id NOT LIKE 'USR-SETTING-%'
    AND coalesce(u.active, true) = true
    AND lower(coalesce(u.status, 'Active')) = 'active'
    AND u.role IN (
      'Admin',
      'Plant Manager',
      'Production Manager',
      'Sales Manager',
      'Purchase Manager',
      'Store Manager',
      'QC Chemist',
      'Printing Operator',
      'Lamination Operator',
      'Shop Floor Operator',
      'HR & Payroll Manager',
      'Accounts Manager',
      'Accounts'
    )
  ORDER BY (u.auth_user_id = auth.uid()) DESC
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION private.app_roles()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT ARRAY(
      SELECT DISTINCT candidate
      FROM (
        SELECT u.role AS candidate
        UNION ALL
        SELECT unnest(coalesce(u.assigned_roles, ARRAY[]::text[]))
      ) AS raw(candidate)
      WHERE candidate IN (
        'Admin',
        'Plant Manager',
        'Production Manager',
        'Sales Manager',
        'Purchase Manager',
        'Store Manager',
        'QC Chemist',
        'Printing Operator',
        'Lamination Operator',
        'Shop Floor Operator',
        'HR & Payroll Manager',
        'Accounts Manager',
        'Accounts'
      )
    )
    FROM public.users AS u
    WHERE (
        u.auth_user_id = auth.uid()
        OR (u.auth_user_id IS NULL AND u.id = auth.uid()::text)
      )
      AND u.id NOT LIKE 'USR-SETTING-%'
      AND coalesce(u.active, true) = true
      AND lower(coalesce(u.status, 'Active')) = 'active'
    ORDER BY (u.auth_user_id = auth.uid()) DESC
    LIMIT 1
  ), ARRAY[]::text[]);
$$;

REVOKE ALL ON FUNCTION private.app_role() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.app_roles() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.app_role() FROM anon;
    REVOKE ALL ON FUNCTION private.app_roles() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION private.app_role() TO authenticated;
    GRANT EXECUTE ON FUNCTION private.app_roles() TO authenticated;
  END IF;
END $$;

-- 2. Allow 'Lamination Operator' in public.users CHECK constraint
DO $$
BEGIN
  IF to_regclass('public.users') IS NOT NULL THEN
    ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_allowed;
    ALTER TABLE public.users ADD CONSTRAINT users_role_allowed CHECK (
      role IS NULL
      OR role IN (
        'Admin',
        'Plant Manager',
        'Production Manager',
        'Sales Manager',
        'Purchase Manager',
        'Store Manager',
        'QC Chemist',
        'Printing Operator',
        'Lamination Operator',
        'Shop Floor Operator',
        'HR & Payroll Manager',
        'Accounts Manager',
        'Accounts',
        'System'
      )
    );
  END IF;
END $$;

-- 3. Lamination RLS helpers (read includes Store Manager 'view'; edit requires boolean true)
CREATE OR REPLACE FUNCTION private.can_read_lamination()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM unnest(private.app_roles()) AS granted(role_name)
    WHERE granted.role_name = 'Admin'
       OR EXISTS (
         SELECT 1
         FROM public.role_permissions AS rp
         WHERE rp.role = granted.role_name
           AND (
             rp.permissions -> 'lamination' = 'true'::jsonb
             OR rp.permissions ->> 'lamination' = 'view'
           )
       )
  );
$$;

CREATE OR REPLACE FUNCTION private.can_edit_lamination()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM unnest(private.app_roles()) AS granted(role_name)
    WHERE granted.role_name = 'Admin'
       OR EXISTS (
         SELECT 1
         FROM public.role_permissions AS rp
         WHERE rp.role = granted.role_name
           AND rp.permissions -> 'lamination' = 'true'::jsonb
       )
  );
$$;

REVOKE ALL ON FUNCTION private.can_read_lamination() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.can_edit_lamination() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.can_read_lamination() FROM anon;
    REVOKE ALL ON FUNCTION private.can_edit_lamination() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION private.can_read_lamination() TO authenticated;
    GRANT EXECUTE ON FUNCTION private.can_edit_lamination() TO authenticated;
  END IF;
END $$;

-- 4. Keep Lamination Operator view-only on SFG / FG Store direct writes
DO $access$
BEGIN
  IF to_regprocedure('private.app_roles()') IS NULL THEN
    RETURN;
  END IF;

  EXECUTE $edit$
CREATE OR REPLACE FUNCTION private.can_edit_sfg_store(modules text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT EXISTS (
    SELECT 1
    FROM unnest(private.app_roles()) AS granted(role_name)
    WHERE granted.role_name = 'Admin'
       OR (
         granted.role_name NOT IN ('Printing Operator', 'Shop Floor Operator', 'Lamination Operator')
         AND EXISTS (
           SELECT 1
           FROM public.role_permissions AS rp
           WHERE rp.role = granted.role_name
             AND (
               rp.permissions -> 'sfg_store' = 'true'::jsonb
               OR (
                 coalesce(rp.permissions ->> 'sfg_store', '') IS DISTINCT FROM 'view'
                 AND EXISTS (
                   SELECT 1
                   FROM unnest(modules) AS requested(module_key)
                   WHERE rp.permissions -> requested.module_key = 'true'::jsonb
                 )
               )
             )
         )
       )
  );
$fn$
$edit$;

  REVOKE ALL ON FUNCTION private.can_edit_sfg_store(text[]) FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.can_edit_sfg_store(text[]) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION private.can_edit_sfg_store(text[]) TO authenticated;
  END IF;
END
$access$;

-- 5. Keep wastage_allowances (Admin / Plant Manager only) & lamination_adhesive_settings
--    hidden from operator roles (Printing Operator, Shop Floor Operator, Lamination Operator).
CREATE OR REPLACE FUNCTION private.can_read_setting(setting_key text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  k text := lower(coalesce(setting_key, ''));
BEGIN
  IF private.app_role() IS NULL THEN
    RETURN false;
  END IF;

  IF k IN (
    'employees',
    'employee_attendance',
    'salary_advances',
    'salary_payments',
    'email_settings',
    'role_permissions'
  ) THEN
    RETURN false;
  END IF;

  IF k = 'wastage_allowances' THEN
    IF to_regprocedure('private.has_role(text[])') IS NOT NULL THEN
      RETURN private.has_role(ARRAY['Admin', 'Plant Manager']);
    END IF;
    RETURN private.app_role() IN ('Admin', 'Plant Manager');
  END IF;

  IF k = 'lamination_adhesive_settings' THEN
    IF to_regprocedure('private.app_roles()') IS NOT NULL THEN
      RETURN EXISTS (
        SELECT 1
        FROM unnest(private.app_roles()) AS granted(role_name)
        WHERE granted.role_name NOT IN ('Printing Operator', 'Shop Floor Operator', 'Lamination Operator')
      );
    END IF;
    RETURN private.app_role() NOT IN ('Printing Operator', 'Shop Floor Operator', 'Lamination Operator');
  END IF;

  IF k IN ('delivery_challans', 'dispatch_shipments') THEN
    RETURN private.can_any(ARRAY['dispatch', 'sales', 'inventory']);
  END IF;

  IF k IN ('purchase_orders', 'samyak_erp_issued_pos') THEN
    RETURN private.can_any(ARRAY['purchase_orders', 'inventory']);
  END IF;

  IF k IN ('pellet_inwards', 'pellet_consumptions') THEN
    RETURN private.can_any(ARRAY['pellet_fuel', 'inventory']);
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION private.can_read_setting(text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.can_read_setting(text) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION private.can_read_setting(text) TO authenticated;
  END IF;
END $$;

-- 6. Seed Lamination Operator permissions and add missing 'lamination' key cleanly
DO $seed$
DECLARE
  has_updated boolean;
BEGIN
  IF to_regclass('public.role_permissions') IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'role_permissions'
      AND column_name = 'permissions'
  ) THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'role_permissions'
      AND column_name = 'updated_at'
  ) INTO has_updated;

  IF has_updated THEN
    INSERT INTO public.role_permissions (role, permissions, updated_at)
    SELECT 'Lamination Operator',
           jsonb_build_object(
             'lamination', true,
             'sfg_store', 'view',
             'dashboard', false,
             'production_records', false,
             'inventory', false,
             'printing_scheduler', false,
             'dispatch', false,
             'pellet_fuel', false,
             'barcodes', false,
             'audit_logs', false
           ),
           now()
    WHERE NOT EXISTS (
      SELECT 1 FROM public.role_permissions AS existing WHERE existing.role = 'Lamination Operator'
    );

    UPDATE public.role_permissions AS rp
    SET permissions = jsonb_set(
          COALESCE(rp.permissions, '{}'::jsonb),
          '{lamination}',
          CASE
            WHEN rp.role IN ('Admin', 'Plant Manager', 'Production Manager', 'Lamination Operator') THEN 'true'::jsonb
            WHEN rp.role = 'Store Manager' THEN '"view"'::jsonb
            ELSE 'false'::jsonb
          END,
          true
        ),
        updated_at = now()
    WHERE NOT (COALESCE(rp.permissions, '{}'::jsonb) ? 'lamination');

    UPDATE public.role_permissions AS rp
    SET permissions = jsonb_set(
          COALESCE(rp.permissions, '{}'::jsonb),
          '{sfg_store}',
          '"view"'::jsonb,
          true
        ),
        updated_at = now()
    WHERE rp.role = 'Lamination Operator'
      AND COALESCE(rp.permissions ->> 'sfg_store', '') IS DISTINCT FROM 'view';
  ELSE
    INSERT INTO public.role_permissions (role, permissions)
    SELECT 'Lamination Operator',
           jsonb_build_object(
             'lamination', true,
             'sfg_store', 'view',
             'dashboard', false,
             'production_records', false,
             'inventory', false,
             'printing_scheduler', false,
             'dispatch', false,
             'pellet_fuel', false,
             'barcodes', false,
             'audit_logs', false
           )
    WHERE NOT EXISTS (
      SELECT 1 FROM public.role_permissions AS existing WHERE existing.role = 'Lamination Operator'
    );

    UPDATE public.role_permissions AS rp
    SET permissions = jsonb_set(
          COALESCE(rp.permissions, '{}'::jsonb),
          '{lamination}',
          CASE
            WHEN rp.role IN ('Admin', 'Plant Manager', 'Production Manager', 'Lamination Operator') THEN 'true'::jsonb
            WHEN rp.role = 'Store Manager' THEN '"view"'::jsonb
            ELSE 'false'::jsonb
          END,
          true
        )
    WHERE NOT (COALESCE(rp.permissions, '{}'::jsonb) ? 'lamination');

    UPDATE public.role_permissions AS rp
    SET permissions = jsonb_set(
          COALESCE(rp.permissions, '{}'::jsonb),
          '{sfg_store}',
          '"view"'::jsonb,
          true
        )
    WHERE rp.role = 'Lamination Operator'
      AND COALESCE(rp.permissions ->> 'sfg_store', '') IS DISTINCT FROM 'view';
  END IF;
END
$seed$;

-- 7. Allow lamination module access on rolls and queue metadata tables without
--    widening production_records, production_record_flags, or SFG store writes.
--    Replaces the five *_access policies directly so reads allow
--    can_any(...) OR private.can_read_lamination() (including Store Manager 'view'),
--    writes on inventory_rolls allow can_any(...) OR private.can_edit_lamination(),
--    and writes on orders, job_masters, inventory, and printing_machines require
--    can_any(<existing modules>) only (read-only for Lamination Operator / Store Manager).
DO $rls$
DECLARE
  pol record;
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

    FOR pol IN
      SELECT policyname
      FROM pg_catalog.pg_policies
      WHERE schemaname = 'public'
        AND tablename = spec.tbl
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, spec.tbl);
    END LOOP;

    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (private.can_any(%s) OR private.can_read_lamination())',
      spec.tbl || '_select',
      spec.tbl,
      mod_array
    );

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
