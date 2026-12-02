-- Role gates follow-up:
-- 1. Widen public.production_record_flags SELECT RLS policy to include Production Manager
--    alongside Admin and Plant Manager (needed for server flags R01..R20, lamination flags, and GSM figures).
-- 2. Restrict system_settings 'wastage_allowances' reads strictly to Admin and Plant Manager
--    so Production Manager, operators, and other roles cannot read allowance percentages.
-- Idempotent and does not modify older migration files.

CREATE SCHEMA IF NOT EXISTS private;

-- 1. Widen read access on public.production_record_flags
DROP POLICY IF EXISTS production_record_flags_select_admin_plant_mgr ON public.production_record_flags;
DROP POLICY IF EXISTS production_record_flags_select_authorized ON public.production_record_flags;
CREATE POLICY production_record_flags_select_authorized
  ON public.production_record_flags
  FOR SELECT
  TO authenticated
  USING (private.has_role(ARRAY['Admin', 'Plant Manager', 'Production Manager']));

-- 2. Restrict wastage_allowances setting reads strictly to Admin and Plant Manager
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

  -- These keys duplicated payroll, SMTP secrets, or the permission matrix.
  -- They must not be readable or writable through the settings table.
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

REVOKE ALL ON FUNCTION private.can_read_setting(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_read_setting(text) TO authenticated;
