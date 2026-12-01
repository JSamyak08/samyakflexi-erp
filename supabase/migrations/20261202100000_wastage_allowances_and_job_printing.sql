-- PR-1: Wastage allowances (Admin-editable only, hidden from operators at DB layer)
-- and required Printing field (Reverse / Surface) on public.job_masters.
-- Idempotent: safe to re-run without overwriting existing settings or failing on existing data.

-- 1. Admin-only write trigger for public.system_settings -> 'wastage_allowances'
CREATE OR REPLACE FUNCTION public.guard_wastage_allowances()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  key text;
BEGIN
  key := lower(COALESCE(CASE WHEN TG_OP = 'DELETE' THEN OLD.setting_key ELSE NEW.setting_key END, ''));
  IF key <> 'wastage_allowances' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  IF auth.uid() IS NULL AND current_user NOT IN ('authenticated', 'anon') THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  IF private.has_role(ARRAY['Admin']) THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Only an Admin can edit wastage allowances'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.guard_wastage_allowances() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.guard_wastage_allowances() TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'system_settings_guard_wastage_allowances'
      AND tgrelid = 'public.system_settings'::regclass
  ) THEN
    CREATE TRIGGER system_settings_guard_wastage_allowances
      BEFORE INSERT OR UPDATE OR DELETE ON public.system_settings
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_wastage_allowances();
  END IF;
END $$;

-- 2. Hide wastage_allowances from Printing Operator and Shop Floor Operator at RLS layer
CREATE SCHEMA IF NOT EXISTS private;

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
    IF to_regprocedure('private.app_roles()') IS NOT NULL THEN
      RETURN EXISTS (
        SELECT 1
        FROM unnest(private.app_roles()) AS granted(role_name)
        WHERE granted.role_name NOT IN ('Printing Operator', 'Shop Floor Operator')
      );
    END IF;
    RETURN private.app_role() NOT IN ('Printing Operator', 'Shop Floor Operator');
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

-- 3. Seed default wastage allowances once without overwriting later Admin edits
INSERT INTO public.system_settings (setting_key, setting_value, updated_at)
VALUES (
  'wastage_allowances',
  '{"printing":{"defaultPct":3,"reversePct":null,"surfacePct":null},"laminationL1":{"defaultPct":2,"reversePct":null,"surfacePct":null},"laminationL2":{"defaultPct":2,"reversePct":null,"surfacePct":null},"slitting":{"defaultPct":2,"reversePct":null,"surfacePct":null},"pouching":{"defaultPct":3,"reversePct":null,"surfacePct":null},"overall":{"defaultPct":5,"reversePct":null,"surfacePct":null}}',
  pg_catalog.now()
)
ON CONFLICT (setting_key) DO NOTHING;

-- 4. Make Job Master Printing (Reverse / Surface) required
ALTER TABLE public.job_masters
  ADD COLUMN IF NOT EXISTS printing text;

UPDATE public.job_masters
SET printing = CASE
  WHEN lower(coalesce(printing_process, '')) LIKE '%surface%' THEN 'Surface'
  ELSE 'Reverse'
END
WHERE nullif(btrim(coalesce(printing, '')), '') IS NULL;

ALTER TABLE public.job_masters
  ALTER COLUMN printing DROP DEFAULT,
  ALTER COLUMN printing SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'job_masters_printing_required'
      AND conrelid = 'public.job_masters'::regclass
  ) THEN
    ALTER TABLE public.job_masters
      ADD CONSTRAINT job_masters_printing_required
      CHECK (
        nullif(btrim(printing), '') IS NOT NULL
        AND lower(btrim(printing)) ~ '(reverse|surface)'
      ) NOT VALID;
  END IF;
END $$;

COMMENT ON COLUMN public.job_masters.printing IS
  'Required Reverse or Surface printing classification used for wastage allowances and routing.';

-- Post-migration step for production (run after verifying existing rows):
-- ALTER TABLE public.job_masters VALIDATE CONSTRAINT job_masters_printing_required;
