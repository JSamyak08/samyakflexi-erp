-- PR-6 Slice L-2: lamination_runs, post_lamination_run RPC, NCO/OH adhesive ledger
-- deductions, Store negative/below-reorder notifications, entered/computed GSM columns,
-- lamination quality flags hooked into PR-3 production_record_flags, and stage close RPC.
-- Pure schema/function/trigger/seed migration. Idempotent; never touches production data.

CREATE SCHEMA IF NOT EXISTS private;

-- =========================================================================
-- 1. TABLES: lamination_runs & lamination_stage_closes
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.lamination_runs (
  id text PRIMARY KEY,
  client_request_id text NOT NULL UNIQUE,
  order_id text NOT NULL REFERENCES public.orders(id),
  production_record_id text REFERENCES public.production_records(id),
  job_master_id text,
  pass smallint NOT NULL CHECK (pass >= 1),
  stage text NOT NULL,
  machine_name text,
  operator_name text,
  shift text,
  status text NOT NULL DEFAULT 'posted'
    CHECK (status IN ('posted', 'voided', 'corrected')),
  input_rolls jsonb NOT NULL DEFAULT '[]'::jsonb,
  substrate_rolls jsonb NOT NULL DEFAULT '[]'::jsonb,
  output_rolls jsonb NOT NULL DEFAULT '[]'::jsonb,
  consumed_input_kg numeric NOT NULL DEFAULT 0,
  output_net_kg numeric NOT NULL DEFAULT 0,
  output_meters numeric,
  width_mm numeric,
  adhesive_gsm_entered numeric NOT NULL DEFAULT 0 CHECK (adhesive_gsm_entered >= 0),
  nco_kg numeric NOT NULL DEFAULT 0 CHECK (nco_kg >= 0),
  oh_kg numeric NOT NULL DEFAULT 0 CHECK (oh_kg >= 0),
  adhesive_kg numeric GENERATED ALWAYS AS (nco_kg + oh_kg) STORED,
  nco_item_id text,
  oh_item_id text,
  waste_plain_substrate_kg numeric DEFAULT 0,
  waste_laminate_kg numeric DEFAULT 0,
  waste_meters numeric NOT NULL DEFAULT 0 CHECK (waste_meters >= 0),
  waste_other jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes text,
  quality_warning_reason text,
  posted_by uuid,
  posted_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  voided_by uuid,
  voided_at timestamptz,
  void_reason text,
  locked_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  correction_of text REFERENCES public.lamination_runs(id),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS lamination_runs_order_pass_idx
  ON public.lamination_runs (order_id, pass, status);
CREATE INDEX IF NOT EXISTS lamination_runs_record_idx
  ON public.lamination_runs (production_record_id);

ALTER TABLE public.lamination_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.lamination_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.lamination_runs TO authenticated;

DROP POLICY IF EXISTS lamination_runs_select_read ON public.lamination_runs;
CREATE POLICY lamination_runs_select_read
  ON public.lamination_runs
  FOR SELECT
  TO authenticated
  USING (private.can_read_lamination());

CREATE TABLE IF NOT EXISTS public.lamination_stage_closes (
  order_id text PRIMARY KEY REFERENCES public.orders(id),
  status text NOT NULL DEFAULT 'closed' CHECK (status IN ('closed', 'reopened')),
  last_required_pass smallint NOT NULL DEFAULT 1,
  last_pass_output_kg numeric NOT NULL DEFAULT 0,
  target_qty_kg numeric NOT NULL DEFAULT 0,
  completion_pct numeric NOT NULL DEFAULT 0,
  is_short_close boolean NOT NULL DEFAULT false,
  short_close_reason text,
  closed_by_id uuid,
  closed_by_name text,
  closed_by_role text,
  closed_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  reopened_reason text,
  reopened_by_id uuid,
  reopened_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE public.lamination_stage_closes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.lamination_stage_closes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.lamination_stage_closes TO authenticated;

DROP POLICY IF EXISTS lamination_stage_closes_select_read ON public.lamination_stage_closes;
CREATE POLICY lamination_stage_closes_select_read
  ON public.lamination_stage_closes
  FOR SELECT
  TO authenticated
  USING (private.can_read_lamination());

-- =========================================================================
-- 2. NEW PRODUCTION_RECORDS ADHESIVE & GSM COLUMNS (PRD §7.4)
-- =========================================================================

ALTER TABLE public.production_records
  ADD COLUMN IF NOT EXISTS adhesive_consumed_nco_kg numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS adhesive_consumed_oh_kg numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS adhesive_consumed_total_kg numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS entered_adhesive_gsm_total numeric,
  ADD COLUMN IF NOT EXISTS computed_adhesive_gsm numeric,
  ADD COLUMN IF NOT EXISTS computed_adhesive_gsm_l2 numeric,
  ADD COLUMN IF NOT EXISTS computed_adhesive_gsm_total numeric;

-- =========================================================================
-- 3. SETTINGS: lamination_adhesive_settings (DEFAULT 100:71) + RLS GUARD
-- =========================================================================

INSERT INTO public.system_settings (setting_key, setting_value)
VALUES (
  'lamination_adhesive_settings',
  '{"ncoParts":100,"ohParts":71,"ncoOhRatioTolerancePct":10,"gsmVarianceTolerancePct":5,"ncoItemId":null,"ohItemId":null}'
)
ON CONFLICT (setting_key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.guard_lamination_adhesive_settings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_key text;
BEGIN
  v_key := pg_catalog.lower(COALESCE(CASE WHEN TG_OP = 'DELETE' THEN OLD.setting_key ELSE NEW.setting_key END, ''));
  IF v_key <> 'lamination_adhesive_settings' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF auth.uid() IS NULL AND current_user NOT IN ('authenticated', 'anon') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF private.has_role(ARRAY['Admin']) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Only an Admin can edit lamination adhesive settings'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.guard_lamination_adhesive_settings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.guard_lamination_adhesive_settings() TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'system_settings_guard_lamination_adhesive_settings'
      AND tgrelid = 'public.system_settings'::regclass
  ) THEN
    CREATE TRIGGER system_settings_guard_lamination_adhesive_settings
      BEFORE INSERT OR UPDATE OR DELETE ON public.system_settings
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_lamination_adhesive_settings();
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.can_read_setting(setting_key text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  k text := pg_catalog.lower(COALESCE(setting_key, ''));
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
    IF to_regprocedure('private.has_role(text[])') IS NOT NULL THEN
      RETURN private.has_role(ARRAY['Admin', 'Plant Manager', 'Production Manager']);
    END IF;
    RETURN private.app_role() IN ('Admin', 'Plant Manager', 'Production Manager');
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

-- =========================================================================
-- 4. STORE NOTIFICATIONS POLICY ON erp_notifications (PRD §8)
-- =========================================================================

DO $$
BEGIN
  IF to_regclass('public.erp_notifications') IS NULL
     OR to_regprocedure('private.has_role(text[])') IS NULL THEN
    RETURN;
  END IF;

  EXECUTE 'DROP POLICY IF EXISTS erp_notifications_lamination_adhesive_store ON public.erp_notifications';
  EXECUTE $policy$
    CREATE POLICY erp_notifications_lamination_adhesive_store
      ON public.erp_notifications
      FOR ALL
      TO authenticated
      USING (
        COALESCE(payload ->> 'type', '') IN (
          'lamination_adhesive_negative_stock',
          'lamination_adhesive_below_reorder'
        )
        AND private.has_role(ARRAY[
          'Admin',
          'Plant Manager',
          'Production Manager',
          'Store Manager'
        ])
      )
      WITH CHECK (
        COALESCE(payload ->> 'type', '') IN (
          'lamination_adhesive_negative_stock',
          'lamination_adhesive_below_reorder'
        )
        AND private.has_role(ARRAY[
          'Admin',
          'Plant Manager',
          'Production Manager',
          'Store Manager'
        ])
      )
  $policy$;
END $$;

-- =========================================================================
-- 5. HELPERS: GSM AGGREGATION, MIX RATIO & GSM VARIANCE FLAGS (PRD §7 & §9)
-- =========================================================================

CREATE OR REPLACE FUNCTION private.lamination_setting_json()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_raw text;
  v_parsed jsonb;
BEGIN
  SELECT setting_value INTO v_raw
  FROM public.system_settings
  WHERE pg_catalog.lower(setting_key) = 'lamination_adhesive_settings'
  LIMIT 1;

  IF v_raw IS NULL OR pg_catalog.btrim(v_raw) = '' THEN
    RETURN '{"ncoParts":100,"ohParts":71,"ncoOhRatioTolerancePct":10,"gsmVarianceTolerancePct":5,"ncoItemId":null,"ohItemId":null}'::jsonb;
  END IF;
  v_parsed := v_raw::jsonb;
  RETURN jsonb_build_object(
    'ncoParts', COALESCE(private.json_finite_number(v_parsed, 'ncoParts'), 100),
    'ohParts', COALESCE(private.json_finite_number(v_parsed, 'ohParts'), 71),
    'ncoOhRatioTolerancePct', COALESCE(private.json_finite_number(v_parsed, 'ncoOhRatioTolerancePct'), 10),
    'gsmVarianceTolerancePct', COALESCE(private.json_finite_number(v_parsed, 'gsmVarianceTolerancePct'), 5),
    'ncoItemId', NULLIF(pg_catalog.btrim(COALESCE(v_parsed ->> 'ncoItemId', '')), ''),
    'ohItemId', NULLIF(pg_catalog.btrim(COALESCE(v_parsed ->> 'ohItemId', '')), '')
  );
EXCEPTION WHEN OTHERS THEN
  RETURN '{"ncoParts":100,"ohParts":71,"ncoOhRatioTolerancePct":10,"gsmVarianceTolerancePct":5,"ncoItemId":null,"ohItemId":null}'::jsonb;
END;
$$;

CREATE OR REPLACE FUNCTION private.recompute_production_record_lamination_totals(p_record_id text)
RETURNS public.production_records
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rec public.production_records%ROWTYPE;
  v_run_count integer := 0;
  v_adh_l1 numeric := 0;
  v_adh_l2 numeric := 0;
  v_adh_nco numeric := 0;
  v_adh_oh numeric := 0;
  v_adh_total numeric := 0;
  v_ent_l1 numeric;
  v_ent_l2 numeric;
  v_ent_total numeric;
  v_cmp_l1 numeric;
  v_cmp_l2 numeric;
  v_cmp_total numeric;
  v_extra jsonb;
BEGIN
  SELECT * INTO v_rec FROM public.production_records WHERE id = p_record_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COUNT(*) INTO v_run_count
  FROM public.lamination_runs r
  WHERE r.order_id = v_rec.order_id
    AND r.status IN ('posted', 'corrected');

  IF v_run_count = 0 THEN
    RETURN v_rec;
  END IF;

  SELECT
    COALESCE(SUM(CASE WHEN r.pass = 1 THEN COALESCE(r.nco_kg, 0) + COALESCE(r.oh_kg, 0) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN r.pass = 2 THEN COALESCE(r.nco_kg, 0) + COALESCE(r.oh_kg, 0) ELSE 0 END), 0),
    COALESCE(SUM(COALESCE(r.nco_kg, 0)), 0),
    COALESCE(SUM(COALESCE(r.oh_kg, 0)), 0),
    CASE
      WHEN SUM(CASE WHEN r.pass = 1 THEN CASE WHEN COALESCE(r.output_meters, 0) > 0 THEN r.output_meters WHEN COALESCE(r.output_net_kg, 0) > 0 THEN r.output_net_kg ELSE 0 END ELSE 0 END) > 0
      THEN ROUND(
        SUM(CASE WHEN r.pass = 1 THEN COALESCE(r.adhesive_gsm_entered, 0) * (CASE WHEN COALESCE(r.output_meters, 0) > 0 THEN r.output_meters WHEN COALESCE(r.output_net_kg, 0) > 0 THEN r.output_net_kg ELSE 0 END) ELSE 0 END)
        / SUM(CASE WHEN r.pass = 1 THEN CASE WHEN COALESCE(r.output_meters, 0) > 0 THEN r.output_meters WHEN COALESCE(r.output_net_kg, 0) > 0 THEN r.output_net_kg ELSE 0 END ELSE 0 END),
        3
      )
      ELSE NULL
    END,
    CASE
      WHEN SUM(CASE WHEN r.pass = 2 THEN CASE WHEN COALESCE(r.output_meters, 0) > 0 THEN r.output_meters WHEN COALESCE(r.output_net_kg, 0) > 0 THEN r.output_net_kg ELSE 0 END ELSE 0 END) > 0
      THEN ROUND(
        SUM(CASE WHEN r.pass = 2 THEN COALESCE(r.adhesive_gsm_entered, 0) * (CASE WHEN COALESCE(r.output_meters, 0) > 0 THEN r.output_meters WHEN COALESCE(r.output_net_kg, 0) > 0 THEN r.output_net_kg ELSE 0 END) ELSE 0 END)
        / SUM(CASE WHEN r.pass = 2 THEN CASE WHEN COALESCE(r.output_meters, 0) > 0 THEN r.output_meters WHEN COALESCE(r.output_net_kg, 0) > 0 THEN r.output_net_kg ELSE 0 END ELSE 0 END),
        3
      )
      ELSE NULL
    END,
    CASE
      WHEN SUM(CASE WHEN r.pass = 1 AND COALESCE(r.output_meters, 0) > 0 AND COALESCE(r.width_mm, 0) > 0 THEN r.output_meters * r.width_mm ELSE 0 END) > 0
      THEN ROUND(
        (SUM(CASE WHEN r.pass = 1 AND COALESCE(r.output_meters, 0) > 0 AND COALESCE(r.width_mm, 0) > 0 THEN COALESCE(r.nco_kg, 0) + COALESCE(r.oh_kg, 0) ELSE 0 END) * 1000000.0)
        / SUM(CASE WHEN r.pass = 1 AND COALESCE(r.output_meters, 0) > 0 AND COALESCE(r.width_mm, 0) > 0 THEN r.output_meters * r.width_mm ELSE 0 END),
        3
      )
      ELSE NULL
    END,
    CASE
      WHEN SUM(CASE WHEN r.pass = 2 AND COALESCE(r.output_meters, 0) > 0 AND COALESCE(r.width_mm, 0) > 0 THEN r.output_meters * r.width_mm ELSE 0 END) > 0
      THEN ROUND(
        (SUM(CASE WHEN r.pass = 2 AND COALESCE(r.output_meters, 0) > 0 AND COALESCE(r.width_mm, 0) > 0 THEN COALESCE(r.nco_kg, 0) + COALESCE(r.oh_kg, 0) ELSE 0 END) * 1000000.0)
        / SUM(CASE WHEN r.pass = 2 AND COALESCE(r.output_meters, 0) > 0 AND COALESCE(r.width_mm, 0) > 0 THEN r.output_meters * r.width_mm ELSE 0 END),
        3
      )
      ELSE NULL
    END
  INTO v_adh_l1, v_adh_l2, v_adh_nco, v_adh_oh, v_ent_l1, v_ent_l2, v_cmp_l1, v_cmp_l2
  FROM public.lamination_runs r
  WHERE r.order_id = v_rec.order_id
    AND r.status IN ('posted', 'corrected');

  v_adh_l1 := ROUND(v_adh_l1, 3);
  v_adh_l2 := ROUND(v_adh_l2, 3);
  v_adh_nco := ROUND(v_adh_nco, 3);
  v_adh_oh := ROUND(v_adh_oh, 3);
  v_adh_total := ROUND(v_adh_nco + v_adh_oh, 3);

  v_ent_total := CASE
    WHEN v_ent_l1 IS NOT NULL OR v_ent_l2 IS NOT NULL THEN ROUND(COALESCE(v_ent_l1, 0) + COALESCE(v_ent_l2, 0), 3)
    ELSE NULL
  END;
  v_cmp_total := CASE
    WHEN v_cmp_l1 IS NOT NULL OR v_cmp_l2 IS NOT NULL THEN ROUND(COALESCE(v_cmp_l1, 0) + COALESCE(v_cmp_l2, 0), 3)
    ELSE NULL
  END;

  v_extra := CASE
    WHEN v_rec.process_logs IS NOT NULL AND pg_catalog.jsonb_typeof(v_rec.process_logs) = 'object'
    THEN v_rec.process_logs
    ELSE '{}'::jsonb
  END;
  v_extra := v_extra || jsonb_build_object(
    'adhesiveConsumedL1Kg', v_adh_l1,
    'adhesiveConsumedL2Kg', v_adh_l2,
    'adhesiveConsumedNcoKg', v_adh_nco,
    'adhesiveConsumedOhKg', v_adh_oh,
    'adhesiveConsumedTotalKg', v_adh_total,
    'actualAdhesiveGsm', v_ent_l1,
    'actualAdhesiveGsmL2', v_ent_l2,
    'enteredAdhesiveGsmTotal', v_ent_total,
    'computedAdhesiveGsm', v_cmp_l1,
    'computedAdhesiveGsmL2', v_cmp_l2,
    'computedAdhesiveGsmTotal', v_cmp_total
  );

  UPDATE public.production_records
  SET
    adhesive_consumed_l1_kg = v_adh_l1,
    adhesive_consumed_l2_kg = v_adh_l2,
    adhesive_consumed_nco_kg = v_adh_nco,
    adhesive_consumed_oh_kg = v_adh_oh,
    adhesive_consumed_total_kg = v_adh_total,
    actual_adhesive_gsm = v_ent_l1,
    actual_adhesive_gsm_l2 = v_ent_l2,
    entered_adhesive_gsm_total = v_ent_total,
    computed_adhesive_gsm = v_cmp_l1,
    computed_adhesive_gsm_l2 = v_cmp_l2,
    computed_adhesive_gsm_total = v_cmp_total,
    process_logs = v_extra
  WHERE id = v_rec.id
  RETURNING * INTO v_rec;

  RETURN v_rec;
END;
$$;

CREATE OR REPLACE FUNCTION private.evaluate_lamination_flags_for_record(p_record_id text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rec public.production_records%ROWTYPE;
  v_settings jsonb;
  v_nco_parts numeric;
  v_oh_parts numeric;
  v_mix_tol numeric;
  v_gsm_tol numeric;
  v_lam_flags jsonb := '[]'::jsonb;
  v_existing jsonb := '[]'::jsonb;
  v_merged jsonb := '[]'::jsonb;
  v_flag_row public.production_record_flags%ROWTYPE;
  v_run record;
  v_l1_runs integer := 0;
  v_l2_runs integer := 0;
  v_l1_mix_bad integer := 0;
  v_l2_mix_bad integer := 0;
  v_l1_max_dev numeric := 0;
  v_l2_max_dev numeric := 0;
  v_exp_oh numeric;
  v_dev numeric;
  v_gap numeric;
  v_eval_cnt integer := 0;
  v_pass_cnt integer := 0;
  v_fail_cnt integer := 0;
  v_na_cnt integer := 0;
  v_item jsonb;
BEGIN
  SELECT * INTO v_rec FROM public.production_records WHERE id = p_record_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_settings := private.lamination_setting_json();
  v_nco_parts := GREATEST(COALESCE(private.json_finite_number(v_settings, 'ncoParts'), 100), 0.001);
  v_oh_parts := GREATEST(COALESCE(private.json_finite_number(v_settings, 'ohParts'), 71), 0);
  v_mix_tol := GREATEST(COALESCE(private.json_finite_number(v_settings, 'ncoOhRatioTolerancePct'), 10), 0);
  v_gsm_tol := GREATEST(COALESCE(private.json_finite_number(v_settings, 'gsmVarianceTolerancePct'), 5), 0);

  FOR v_run IN
    SELECT *
    FROM public.lamination_runs r
    WHERE r.order_id = v_rec.order_id
      AND r.status IN ('posted', 'corrected')
  LOOP
    IF v_run.pass = 1 THEN
      v_l1_runs := v_l1_runs + 1;
    ELSIF v_run.pass = 2 THEN
      v_l2_runs := v_l2_runs + 1;
    END IF;

    IF COALESCE(v_run.nco_kg, 0) + COALESCE(v_run.oh_kg, 0) > 0 THEN
      IF COALESCE(v_run.nco_kg, 0) = 0 THEN
        v_dev := 100;
      ELSE
        v_exp_oh := COALESCE(v_run.nco_kg, 0) * (v_oh_parts / v_nco_parts);
        IF v_exp_oh > 0 THEN
          v_dev := ROUND((ABS(COALESCE(v_run.oh_kg, 0) - v_exp_oh) / v_exp_oh) * 100.0, 2);
        ELSE
          v_dev := CASE WHEN COALESCE(v_run.oh_kg, 0) > 0 THEN 100 ELSE 0 END;
        END IF;
      END IF;

      IF v_run.pass = 1 THEN
        v_l1_max_dev := GREATEST(v_l1_max_dev, v_dev);
        IF v_dev > v_mix_tol THEN v_l1_mix_bad := v_l1_mix_bad + 1; END IF;
      ELSIF v_run.pass = 2 THEN
        v_l2_max_dev := GREATEST(v_l2_max_dev, v_dev);
        IF v_dev > v_mix_tol THEN v_l2_mix_bad := v_l2_mix_bad + 1; END IF;
      END IF;
    END IF;
  END LOOP;

  -- Only add lamination rules when lamination_runs exist for this order
  IF (v_l1_runs + v_l2_runs) > 0 THEN
    -- 1. Mix ratio L1
    IF v_l1_runs > 0 THEN
      v_lam_flags := v_lam_flags || jsonb_build_array(jsonb_build_object(
        'code', 'LAM_MIX_L1',
        'checkCode', 'adhesive_mix_ratio_l1',
        'stage', 'Lamination (Pass 1)',
        'category', 'Lamination Quality',
        'title', 'L1 NCO:OH Mix Ratio Check',
        'status', CASE WHEN v_l1_mix_bad > 0 THEN 'fail' ELSE 'pass' END,
        'actual', pg_catalog.format('%s%% max dev', v_l1_max_dev),
        'expected', pg_catalog.format('±%s%% of %s:%s', v_mix_tol, ROUND(v_nco_parts, 2), ROUND(v_oh_parts, 2)),
        'message', CASE
          WHEN v_l1_mix_bad > 0 THEN pg_catalog.format('%s L1 run(s) exceeded %s%% NCO:OH mix ratio tolerance (max %s%%).', v_l1_mix_bad, v_mix_tol, v_l1_max_dev)
          ELSE 'All L1 runs within configured NCO:OH mix ratio tolerance.'
        END
      ));
    END IF;

    -- 2. Mix ratio L2
    IF v_l2_runs > 0 THEN
      v_lam_flags := v_lam_flags || jsonb_build_array(jsonb_build_object(
        'code', 'LAM_MIX_L2',
        'checkCode', 'adhesive_mix_ratio_l2',
        'stage', 'Lamination (Pass 2)',
        'category', 'Lamination Quality',
        'title', 'L2 NCO:OH Mix Ratio Check',
        'status', CASE WHEN v_l2_mix_bad > 0 THEN 'fail' ELSE 'pass' END,
        'actual', pg_catalog.format('%s%% max dev', v_l2_max_dev),
        'expected', pg_catalog.format('±%s%% of %s:%s', v_mix_tol, ROUND(v_nco_parts, 2), ROUND(v_oh_parts, 2)),
        'message', CASE
          WHEN v_l2_mix_bad > 0 THEN pg_catalog.format('%s L2 run(s) exceeded %s%% NCO:OH mix ratio tolerance (max %s%%).', v_l2_mix_bad, v_mix_tol, v_l2_max_dev)
          ELSE 'All L2 runs within configured NCO:OH mix ratio tolerance.'
        END
      ));
    END IF;

    -- 3. Mix ratio job total
    IF COALESCE(v_rec.adhesive_consumed_total_kg, 0) > 0 THEN
      IF COALESCE(v_rec.adhesive_consumed_nco_kg, 0) = 0 THEN
        v_dev := 100;
      ELSE
        v_exp_oh := COALESCE(v_rec.adhesive_consumed_nco_kg, 0) * (v_oh_parts / v_nco_parts);
        v_dev := CASE WHEN v_exp_oh > 0 THEN ROUND((ABS(COALESCE(v_rec.adhesive_consumed_oh_kg, 0) - v_exp_oh) / v_exp_oh) * 100.0, 2) ELSE 0 END;
      END IF;
      v_lam_flags := v_lam_flags || jsonb_build_array(jsonb_build_object(
        'code', 'LAM_MIX_TOTAL',
        'checkCode', 'adhesive_mix_ratio_total',
        'stage', 'Lamination (Job Total)',
        'category', 'Lamination Quality',
        'title', 'Job Total NCO:OH Mix Ratio Check',
        'status', CASE WHEN (v_dev > v_mix_tol OR v_l1_mix_bad > 0 OR v_l2_mix_bad > 0) THEN 'fail' ELSE 'pass' END,
        'actual', pg_catalog.format('NCO %s kg / OH %s kg (%s%% dev)', COALESCE(v_rec.adhesive_consumed_nco_kg, 0), COALESCE(v_rec.adhesive_consumed_oh_kg, 0), v_dev),
        'expected', pg_catalog.format('±%s%% of %s:%s', v_mix_tol, ROUND(v_nco_parts, 2), ROUND(v_oh_parts, 2)),
        'message', CASE
          WHEN (v_dev > v_mix_tol OR v_l1_mix_bad > 0 OR v_l2_mix_bad > 0) THEN pg_catalog.format('Job adhesive NCO:OH ratio deviated %s%% (tolerance %s%%).', v_dev, v_mix_tol)
          ELSE 'Job total NCO:OH mix ratio is within tolerance.'
        END
      ));
    END IF;

    -- 4. GSM variance L1 (entered vs computed; skipped when computed is NULL)
    IF v_rec.actual_adhesive_gsm IS NOT NULL AND v_rec.computed_adhesive_gsm IS NOT NULL THEN
      IF v_rec.actual_adhesive_gsm = 0 THEN
        v_gap := CASE WHEN v_rec.computed_adhesive_gsm > 0 THEN 100 ELSE 0 END;
      ELSE
        v_gap := ROUND((ABS(v_rec.computed_adhesive_gsm - v_rec.actual_adhesive_gsm) / v_rec.actual_adhesive_gsm) * 100.0, 2);
      END IF;
      v_lam_flags := v_lam_flags || jsonb_build_array(jsonb_build_object(
        'code', 'LAM_GSM_L1',
        'checkCode', 'adhesive_gsm_variance_l1',
        'stage', 'Lamination (Pass 1)',
        'category', 'Lamination Quality',
        'title', 'L1 Entered vs Computed Adhesive GSM',
        'status', CASE WHEN v_gap > v_gsm_tol THEN 'fail' ELSE 'pass' END,
        'actual', pg_catalog.format('Computed %s GSM', v_rec.computed_adhesive_gsm),
        'expected', pg_catalog.format('Entered %s GSM (±%s%%)', v_rec.actual_adhesive_gsm, v_gsm_tol),
        'message', CASE
          WHEN v_gap > v_gsm_tol THEN pg_catalog.format('L1 computed GSM (%s) differs from entered GSM (%s) by %s%% (limit %s%%).', v_rec.computed_adhesive_gsm, v_rec.actual_adhesive_gsm, v_gap, v_gsm_tol)
          ELSE pg_catalog.format('L1 computed GSM (%s) matches entered GSM (%s) within %s%%.', v_rec.computed_adhesive_gsm, v_rec.actual_adhesive_gsm, v_gsm_tol)
        END
      ));
    END IF;

    -- 5. GSM variance L2
    IF v_rec.actual_adhesive_gsm_l2 IS NOT NULL AND v_rec.computed_adhesive_gsm_l2 IS NOT NULL THEN
      IF v_rec.actual_adhesive_gsm_l2 = 0 THEN
        v_gap := CASE WHEN v_rec.computed_adhesive_gsm_l2 > 0 THEN 100 ELSE 0 END;
      ELSE
        v_gap := ROUND((ABS(v_rec.computed_adhesive_gsm_l2 - v_rec.actual_adhesive_gsm_l2) / v_rec.actual_adhesive_gsm_l2) * 100.0, 2);
      END IF;
      v_lam_flags := v_lam_flags || jsonb_build_array(jsonb_build_object(
        'code', 'LAM_GSM_L2',
        'checkCode', 'adhesive_gsm_variance_l2',
        'stage', 'Lamination (Pass 2)',
        'category', 'Lamination Quality',
        'title', 'L2 Entered vs Computed Adhesive GSM',
        'status', CASE WHEN v_gap > v_gsm_tol THEN 'fail' ELSE 'pass' END,
        'actual', pg_catalog.format('Computed %s GSM', v_rec.computed_adhesive_gsm_l2),
        'expected', pg_catalog.format('Entered %s GSM (±%s%%)', v_rec.actual_adhesive_gsm_l2, v_gsm_tol),
        'message', CASE
          WHEN v_gap > v_gsm_tol THEN pg_catalog.format('L2 computed GSM (%s) differs from entered GSM (%s) by %s%% (limit %s%%).', v_rec.computed_adhesive_gsm_l2, v_rec.actual_adhesive_gsm_l2, v_gap, v_gsm_tol)
          ELSE pg_catalog.format('L2 computed GSM (%s) matches entered GSM (%s) within %s%%.', v_rec.computed_adhesive_gsm_l2, v_rec.actual_adhesive_gsm_l2, v_gsm_tol)
        END
      ));
    END IF;

    -- 6. GSM variance job total
    IF v_rec.entered_adhesive_gsm_total IS NOT NULL AND v_rec.computed_adhesive_gsm_total IS NOT NULL THEN
      IF v_rec.entered_adhesive_gsm_total = 0 THEN
        v_gap := CASE WHEN v_rec.computed_adhesive_gsm_total > 0 THEN 100 ELSE 0 END;
      ELSE
        v_gap := ROUND((ABS(v_rec.computed_adhesive_gsm_total - v_rec.entered_adhesive_gsm_total) / v_rec.entered_adhesive_gsm_total) * 100.0, 2);
      END IF;
      v_lam_flags := v_lam_flags || jsonb_build_array(jsonb_build_object(
        'code', 'LAM_GSM_TOTAL',
        'checkCode', 'adhesive_gsm_variance_total',
        'stage', 'Lamination (Job Total)',
        'category', 'Lamination Quality',
        'title', 'Job Total Entered vs Computed Adhesive GSM',
        'status', CASE WHEN v_gap > v_gsm_tol THEN 'fail' ELSE 'pass' END,
        'actual', pg_catalog.format('Computed %s GSM', v_rec.computed_adhesive_gsm_total),
        'expected', pg_catalog.format('Entered %s GSM (±%s%%)', v_rec.entered_adhesive_gsm_total, v_gsm_tol),
        'message', CASE
          WHEN v_gap > v_gsm_tol THEN pg_catalog.format('Job total computed GSM (%s) differs from entered GSM (%s) by %s%% (limit %s%%).', v_rec.computed_adhesive_gsm_total, v_rec.entered_adhesive_gsm_total, v_gap, v_gsm_tol)
          ELSE pg_catalog.format('Job total computed GSM (%s) matches entered GSM (%s) within %s%%.', v_rec.computed_adhesive_gsm_total, v_rec.entered_adhesive_gsm_total, v_gsm_tol)
        END
      ));
    END IF;
  END IF;

  SELECT * INTO v_flag_row
  FROM public.production_record_flags
  WHERE record_id = v_rec.id;

  IF FOUND AND pg_catalog.jsonb_typeof(v_flag_row.flags) = 'array' THEN
    v_existing := v_flag_row.flags;
  END IF;

  -- Keep non-lamination flags (R01..R20) intact and replace LAM_% entries cleanly
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_existing)
  LOOP
    IF COALESCE(v_item ->> 'code', '') NOT LIKE 'LAM\_%' ESCAPE '\' THEN
      v_merged := v_merged || jsonb_build_array(v_item);
    END IF;
  END LOOP;
  v_merged := v_merged || v_lam_flags;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_merged)
  LOOP
    IF COALESCE(v_item ->> 'status', '') = 'fail' THEN
      v_fail_cnt := v_fail_cnt + 1;
      v_eval_cnt := v_eval_cnt + 1;
    ELSIF COALESCE(v_item ->> 'status', '') = 'pass' THEN
      v_pass_cnt := v_pass_cnt + 1;
      v_eval_cnt := v_eval_cnt + 1;
    ELSE
      v_na_cnt := v_na_cnt + 1;
    END IF;
  END LOOP;

  INSERT INTO public.production_record_flags (
    record_id, order_id, job_code, job_name,
    total_rules, evaluated_count, passed_count, failed_count, na_count,
    is_flagged, flags, evaluated_at
  ) VALUES (
    v_rec.id, v_rec.order_id, v_rec.job_code, v_rec.job_name,
    v_eval_cnt + v_na_cnt, v_eval_cnt, v_pass_cnt, v_fail_cnt, v_na_cnt,
    v_fail_cnt > 0, v_merged, pg_catalog.now()
  )
  ON CONFLICT (record_id) DO UPDATE SET
    order_id = EXCLUDED.order_id,
    job_code = EXCLUDED.job_code,
    job_name = EXCLUDED.job_name,
    total_rules = EXCLUDED.total_rules,
    evaluated_count = EXCLUDED.evaluated_count,
    passed_count = EXCLUDED.passed_count,
    failed_count = EXCLUDED.failed_count,
    na_count = EXCLUDED.na_count,
    is_flagged = EXCLUDED.is_flagged,
    flags = EXCLUDED.flags,
    evaluated_at = EXCLUDED.evaluated_at;
END;
$$;

CREATE OR REPLACE FUNCTION private.trg_evaluate_lamination_flags()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  BEGIN
    PERFORM private.evaluate_lamination_flags_for_record(NEW.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Lamination flag evaluation skipped for %: %', NEW.id, SQLERRM;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS production_records_z_lamination_flags ON public.production_records;
CREATE TRIGGER production_records_z_lamination_flags
  AFTER INSERT OR UPDATE
  ON public.production_records
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_evaluate_lamination_flags();

-- =========================================================================
-- 5b. Allow Lamination Operators through private.sync_job_roll_issues
--     and share job-spec pass resolution across lamination RPCs
-- =========================================================================

CREATE OR REPLACE FUNCTION private.sync_job_roll_issues(
  p_order_id text,
  p_record_id text,
  p_origin text,
  p_prior_lines jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_variable
DECLARE
  desired jsonb := '[]'::jsonb;
  elem jsonb;
  roll jsonb;
  logs jsonb;
  order_row public.orders%ROWTYPE;
  record_row public.production_records%ROWTYPE;
  has_record boolean := false;
  active_run boolean := false;
  scope_key text;
  stage text;
  barcode text;
  consumed numeric;
  initial_kg numeric;
  returned numeric;
  issued numeric;
  payload jsonb;
  key text;
  existing_id text;
  affected text[] := ARRAY[]::text[];
  idx integer;
  balance_rows jsonb;
  postable jsonb := '[]'::jsonb;
  roll_line text;
  hint_item text;
  resolved_item text;
  job_name text;
  job_code text;
  occurred timestamptz;
BEGIN
  IF to_regprocedure('private.can_any(text[])') IS NOT NULL AND auth.uid() IS NOT NULL THEN
    IF NOT (
      private.can_any(ARRAY['printing_scheduler', 'production_records', 'inventory']::text[])
      OR (
        to_regprocedure('private.can_edit_lamination()') IS NOT NULL
        AND private.can_edit_lamination()
        AND p_origin IN ('production_record', 'production_record_delete')
        AND (
          EXISTS (SELECT 1 FROM public.lamination_runs r WHERE r.production_record_id = p_record_id)
          OR EXISTS (
            SELECT 1 FROM public.production_records pr
            WHERE pr.id = p_record_id
              AND (
                pr.status ILIKE '%lamination%'
                OR COALESCE(pr.lamination_meters_l1, 0) <> 0
                OR COALESCE(pr.lamination_meters_l2, 0) <> 0
                OR COALESCE(pr.adhesive_consumed_total_kg, 0) <> 0
              )
          )
        )
      )
    ) THEN
      RAISE EXCEPTION 'Not allowed to post roll consumption'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_origin = 'production_record_delete' THEN
    FOR existing_id IN
      SELECT id FROM public.inventory_ledger_entries
      WHERE entry_kind = 'issue' AND production_record_id = p_record_id
    LOOP
      UPDATE public.inventory_ledger_entries
      SET record_consumed = NULL,
          record_initial = NULL,
          record_payload = NULL,
          qty_source = CASE WHEN print_consumed IS NOT NULL THEN 'print_run' ELSE qty_source END
      WHERE id = existing_id;
      affected := array_append(affected, existing_id);
    END LOOP;
    UPDATE public.roll_consumption_exceptions
    SET status = 'resolved',
        resolved_at = pg_catalog.now(),
        updated_at = pg_catalog.now()
    WHERE production_record_id = p_record_id
      AND status = 'open';
  ELSE
    IF p_order_id IS NOT NULL THEN
      SELECT * INTO order_row FROM public.orders WHERE id = p_order_id;
      IF FOUND AND to_regprocedure('public.order_print_run_is_active(text, timestamptz, timestamptz)') IS NOT NULL THEN
        active_run := public.order_print_run_is_active(order_row.printing_status, order_row.printing_start_time, order_row.printing_end_time);
      ELSIF FOUND THEN
        active_run := order_row.printing_end_time IS NULL AND order_row.printing_start_time IS NOT NULL
          AND lower(btrim(coalesce(order_row.printing_status, ''))) NOT IN ('completed', 'cancelled', 'canceled');
      END IF;
    END IF;

    IF p_record_id IS NOT NULL AND p_origin = 'production_record' THEN
      SELECT * INTO record_row FROM public.production_records WHERE id = p_record_id;
      has_record := FOUND;
    END IF;

    job_name := private.job_label_text(COALESCE(record_row.job_name, order_row.job_name));
    job_code := NULLIF(btrim(COALESCE(record_row.job_code, order_row.job_details ->> 'jobCode', '')), '');
    occurred := COALESCE(order_row.printing_end_time, record_row.recorded_at, pg_catalog.now());
    scope_key := CASE
      WHEN NULLIF(btrim(COALESCE(p_order_id, record_row.order_id, '')), '') IS NOT NULL
        THEN 'ord:' || COALESCE(NULLIF(btrim(p_order_id), ''), record_row.order_id)
      ELSE 'rec:' || p_record_id
    END;

    IF p_origin = 'print_run' AND order_row.id IS NOT NULL THEN
      IF order_row.printing_end_time IS NULL
         OR lower(btrim(COALESCE(order_row.printing_status, ''))) IS DISTINCT FROM 'completed'
      THEN
        RETURN '[]'::jsonb;
      END IF;
      FOR elem IN
        SELECT value FROM jsonb_array_elements(COALESCE(order_row.job_details -> 'inputRollsList', '[]'::jsonb))
      LOOP
        barcode := NULLIF(btrim(COALESCE(elem ->> 'barcodeId', elem ->> 'barcode', '')), '');
        consumed := COALESCE(private.json_number(elem, 'consumedWeightKg'), private.json_number(elem, 'consumedKg'));
        initial_kg := COALESCE(private.json_number(elem, 'initialWeightKg'), private.json_number(elem, 'initialKg'), private.json_number(elem, 'netWeightKg'));
        IF barcode IS NULL OR COALESCE(consumed, 0) <= 0 THEN
          CONTINUE;
        END IF;
        IF private.roll_barcode_blocked(barcode) THEN
          CONTINUE;
        END IF;
        IF lower(barcode) LIKE 'sfg-%' OR lower(barcode) LIKE 'fg-%' THEN
          CONTINUE;
        END IF;
        payload := elem || jsonb_build_object('stage', 'Printing', 'barcode', barcode);
        desired := (
          SELECT COALESCE(jsonb_agg(item), '[]'::jsonb)
          FROM jsonb_array_elements(desired) AS item
          WHERE lower(item ->> 'barcode') IS DISTINCT FROM lower(barcode)
        ) || jsonb_build_array(jsonb_build_object(
          'barcode', barcode,
          'stage', 'Printing',
          'consumed', private.round_kg(consumed),
          'initial', private.round_kg(COALESCE(initial_kg, consumed)),
          'payload', payload
        ));
      END LOOP;
    END IF;

    IF has_record THEN
      logs := COALESCE(record_row.sfg_consumptions, record_row.process_logs -> 'sfgConsumptions', '[]'::jsonb);
      IF jsonb_typeof(logs) IS DISTINCT FROM 'array' THEN
        logs := '[]'::jsonb;
      END IF;

      FOR elem IN
        SELECT value FROM jsonb_array_elements(COALESCE(record_row.input_rolls_list, '[]'::jsonb))
      LOOP
        barcode := NULLIF(btrim(COALESCE(elem ->> 'barcodeId', elem ->> 'barcode', '')), '');
        consumed := COALESCE(private.json_number(elem, 'consumedWeightKg'), private.json_number(elem, 'consumedKg'));
        initial_kg := COALESCE(private.json_number(elem, 'initialWeightKg'), private.json_number(elem, 'initialKg'), private.json_number(elem, 'netWeightKg'));
        IF barcode IS NULL OR COALESCE(consumed, 0) <= 0 THEN
          CONTINUE;
        END IF;
        IF active_run AND p_origin IS DISTINCT FROM 'print_run' THEN
          CONTINUE;
        END IF;
        IF private.roll_barcode_blocked(barcode) OR lower(barcode) LIKE 'sfg-%' OR lower(barcode) LIKE 'fg-%' THEN
          CONTINUE;
        END IF;
        payload := elem || jsonb_build_object('stage', 'Printing', 'barcode', barcode);
        desired := (
          SELECT COALESCE(jsonb_agg(item), '[]'::jsonb)
          FROM jsonb_array_elements(desired) AS item
          WHERE lower(item ->> 'barcode') IS DISTINCT FROM lower(barcode)
        ) || jsonb_build_array(jsonb_build_object(
          'barcode', barcode,
          'stage', 'Printing',
          'consumed', private.round_kg(consumed),
          'initial', private.round_kg(COALESCE(initial_kg, consumed)),
          'payload', payload
        ));
      END LOOP;

      FOR elem IN
        SELECT value FROM jsonb_array_elements(COALESCE(record_row.materials_list, '[]'::jsonb))
      LOOP
        barcode := NULLIF(btrim(COALESCE(elem ->> 'barcode', elem ->> 'barcodeId', '')), '');
        returned := COALESCE(private.json_number(elem, 'returnQtyKg'), 0);
        issued := COALESCE(private.json_number(elem, 'issueQtyKg'), private.json_number(elem, 'netConsumedQtyKg'));
        consumed := COALESCE(private.json_number(elem, 'netConsumedQtyKg'), private.json_number(elem, 'consumedWeightKg'));
        IF consumed IS NULL AND issued IS NOT NULL THEN
          consumed := GREATEST(issued - returned, 0);
        END IF;
        initial_kg := COALESCE(private.json_number(elem, 'initialWeightKg'), private.json_number(elem, 'initialKg'));
        IF initial_kg IS NULL AND consumed IS NOT NULL THEN
          initial_kg := consumed + GREATEST(returned, 0);
        END IF;
        stage := COALESCE(NULLIF(btrim(elem ->> 'stage'), ''), NULLIF(btrim(elem ->> 'targetProcess'), ''));
        IF stage IS NULL THEN
          IF COALESCE(elem ->> 'ledgerSource', '') = 'printing-input-roll' OR COALESCE(elem ->> 'itemName', '') ILIKE '%input substrate%' THEN
            stage := 'Printing';
          ELSIF COALESCE(elem ->> 'itemName', '') ILIKE '%substrate 3%' THEN
            stage := 'Lamination (Pass 2)';
          ELSIF COALESCE(elem ->> 'itemName', '') ILIKE '%substrate 2%' OR COALESCE(elem ->> 'ledgerSource', '') = 'lamination-substrate' THEN
            stage := COALESCE(NULLIF(btrim(elem ->> 'stage'), ''), 'Lamination (Pass 1)');
          ELSE
            stage := 'Production';
          END IF;
        END IF;
        IF barcode IS NULL OR COALESCE(consumed, 0) <= 0 THEN
          CONTINUE;
        END IF;
        IF lower(barcode) LIKE 'sfg-%' OR lower(barcode) LIKE 'fg-%' OR lower(barcode) LIKE 'mat-%' THEN
          CONTINUE;
        END IF;
        IF private.roll_barcode_blocked(barcode) THEN
          CONTINUE;
        END IF;
        IF active_run AND (
          stage = 'Printing'
          OR EXISTS (
            SELECT 1
            FROM jsonb_array_elements(COALESCE(order_row.job_details -> 'inputRollsList', '[]'::jsonb)) AS active_roll
            WHERE lower(btrim(COALESCE(active_roll ->> 'barcodeId', active_roll ->> 'barcode', ''))) = lower(barcode)
          )
        ) THEN
          CONTINUE;
        END IF;
        IF EXISTS (
          SELECT 1 FROM jsonb_array_elements(desired) AS item
          WHERE lower(item ->> 'barcode') = lower(barcode)
        ) THEN
          CONTINUE;
        END IF;
        payload := elem || jsonb_build_object('stage', stage, 'barcode', barcode);
        desired := desired || jsonb_build_array(jsonb_build_object(
          'barcode', barcode,
          'stage', stage,
          'consumed', private.round_kg(consumed),
          'initial', private.round_kg(COALESCE(initial_kg, consumed)),
          'payload', payload
        ));
      END LOOP;

      FOR elem IN SELECT value FROM jsonb_array_elements(logs)
      LOOP
        FOR roll IN
          SELECT value
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(elem -> 'substrate2Rolls') = 'array' AND jsonb_array_length(elem -> 'substrate2Rolls') > 0
                THEN elem -> 'substrate2Rolls'
              WHEN jsonb_typeof(elem -> 'substrate2') = 'object' THEN jsonb_build_array(elem -> 'substrate2')
              ELSE '[]'::jsonb
            END
          )
        LOOP
          stage := COALESCE(NULLIF(btrim(elem ->> 'targetProcess'), ''), 'Lamination (Pass 1)');
          barcode := NULLIF(btrim(COALESCE(roll ->> 'barcode', roll ->> 'barcodeId', '')), '');
          consumed := COALESCE(private.json_number(roll, 'consumedKg'), private.json_number(roll, 'consumedWeightKg'));
          initial_kg := COALESCE(private.json_number(roll, 'initialKg'), private.json_number(roll, 'initialWeightKg'));
          IF barcode IS NULL OR COALESCE(consumed, 0) <= 0 OR private.roll_barcode_blocked(barcode) THEN
            CONTINUE;
          END IF;
          IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(desired) AS item
            WHERE lower(item ->> 'barcode') = lower(barcode)
          ) THEN
            CONTINUE;
          END IF;
          payload := roll || jsonb_build_object('stage', stage, 'barcode', barcode);
          desired := desired || jsonb_build_array(jsonb_build_object(
            'barcode', barcode,
            'stage', stage,
            'consumed', private.round_kg(consumed),
            'initial', private.round_kg(COALESCE(initial_kg, consumed)),
            'payload', payload
          ));
        END LOOP;
        FOR roll IN
          SELECT value
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(elem -> 'substrate3Rolls') = 'array' AND jsonb_array_length(elem -> 'substrate3Rolls') > 0
                THEN elem -> 'substrate3Rolls'
              WHEN jsonb_typeof(elem -> 'substrate3') = 'object' THEN jsonb_build_array(elem -> 'substrate3')
              ELSE '[]'::jsonb
            END
          )
        LOOP
          stage := COALESCE(NULLIF(btrim(elem ->> 'targetProcess'), ''), 'Lamination (Pass 2)');
          barcode := NULLIF(btrim(COALESCE(roll ->> 'barcode', roll ->> 'barcodeId', '')), '');
          consumed := COALESCE(private.json_number(roll, 'consumedKg'), private.json_number(roll, 'consumedWeightKg'));
          initial_kg := COALESCE(private.json_number(roll, 'initialKg'), private.json_number(roll, 'initialWeightKg'));
          IF barcode IS NULL OR COALESCE(consumed, 0) <= 0 OR private.roll_barcode_blocked(barcode) THEN
            CONTINUE;
          END IF;
          IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(desired) AS item
            WHERE lower(item ->> 'barcode') = lower(barcode)
          ) THEN
            CONTINUE;
          END IF;
          payload := roll || jsonb_build_object('stage', stage, 'barcode', barcode);
          desired := desired || jsonb_build_array(jsonb_build_object(
            'barcode', barcode,
            'stage', stage,
            'consumed', private.round_kg(consumed),
            'initial', private.round_kg(COALESCE(initial_kg, consumed)),
            'payload', payload
          ));
        END LOOP;
      END LOOP;
    END IF;


    -- An update may only post lines this trigger already posted for the record,
    -- lines it already warned about, or lines that were not on the record before
    -- this save. Lines that were already on the record and were never posted stay
    -- unposted, so editing a historical job does not deduct them again.
    IF p_origin = 'production_record' AND p_prior_lines IS NOT NULL AND jsonb_typeof(p_prior_lines) = 'array' THEN
      FOR elem IN SELECT value FROM jsonb_array_elements(desired)
      LOOP
        roll_line := lower(btrim(COALESCE(elem ->> 'barcode', '')));
        IF roll_line = '' THEN
          CONTINUE;
        END IF;
        IF EXISTS (
          SELECT 1
          FROM public.inventory_ledger_entries AS issue
          WHERE issue.entry_kind = 'issue'
            AND issue.production_record_id = p_record_id
            AND COALESCE(issue.line_key, lower(btrim(issue.barcode))) = roll_line
            AND issue.record_consumed IS NOT NULL
        ) OR EXISTS (
          SELECT 1
          FROM public.roll_consumption_exceptions AS ex
          WHERE ex.production_record_id = p_record_id
            AND ex.line_key = roll_line
            AND ex.status = 'open'
        ) OR NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(p_prior_lines) AS prior(prior_key)
          WHERE prior.prior_key = roll_line
        ) THEN
          postable := postable || jsonb_build_array(elem);
        END IF;
      END LOOP;
    ELSE
      postable := desired;
    END IF;

    FOR elem IN SELECT value FROM jsonb_array_elements(postable)
    LOOP
      barcode := elem ->> 'barcode';
      stage := elem ->> 'stage';
      roll_line := lower(btrim(barcode));
      key := 'roll-issue:' || scope_key || ':' || roll_line;
      hint_item := COALESCE(
        NULLIF(btrim(elem #>> '{payload,itemId}'), ''),
        NULLIF(btrim(elem #>> '{payload,stockItemId}'), ''),
        NULLIF(btrim(elem #>> '{payload,item_id}'), '')
      );
      resolved_item := NULL;
      SELECT issue.stock_item_id
        INTO resolved_item
      FROM public.inventory_ledger_entries AS issue
      WHERE issue.id = key
        AND COALESCE(issue.applied_stock_kg, 0) <> 0;
      resolved_item := private.resolve_roll_stock_item(barcode, hint_item, NULL, NULL, NULL, resolved_item);
      IF resolved_item IS NULL THEN
        PERFORM private.note_roll_consumption_exception(
          CASE WHEN p_origin = 'production_record' THEN p_record_id ELSE NULL END,
          NULLIF(btrim(COALESCE(p_order_id, record_row.order_id, '')), ''),
          barcode,
          hint_item,
          'Barcode ' || barcode || ' did not match exactly one inventory item, so nothing was posted. Link that barcode to one inventory item, or set an item id that matches one item, then save again.',
          jsonb_strip_nulls(jsonb_build_object(
            'barcode', barcode,
            'itemId', hint_item,
            'filmType', elem #>> '{payload,filmType}',
            'micron', elem #>> '{payload,micron}',
            'widthMm', elem #>> '{payload,widthMm}'
          ))
        );
        DELETE FROM public.inventory_ledger_entries
        WHERE id IN (key, 'roll-return:' || scope_key || ':' || roll_line)
          AND COALESCE(applied_stock_kg, 0) = 0;
        CONTINUE;
      END IF;
      PERFORM private.clear_roll_consumption_exception(
        CASE WHEN p_origin = 'production_record' THEN p_record_id ELSE NULL END,
        NULLIF(btrim(COALESCE(p_order_id, record_row.order_id, '')), ''),
        barcode
      );
      INSERT INTO public.inventory_ledger_entries (
        id, entry_kind, scope_key, stage, barcode, line_key, order_id, production_record_id,
        job_name, job_code, qty_kg, consumed_kg, applied_stock_kg, occurred_at,
        print_consumed, print_initial, print_payload, record_consumed, record_initial, record_payload, qty_source
      )
      VALUES (
        key, 'issue', scope_key, stage, barcode, roll_line,
        NULLIF(btrim(COALESCE(p_order_id, record_row.order_id, '')), ''),
        CASE WHEN p_origin = 'production_record' THEN p_record_id ELSE NULL END,
        job_name, job_code, 0, 0, 0, occurred,
        CASE WHEN p_origin = 'print_run' THEN (elem ->> 'consumed')::numeric ELSE NULL END,
        CASE WHEN p_origin = 'print_run' THEN (elem ->> 'initial')::numeric ELSE NULL END,
        CASE WHEN p_origin = 'print_run' THEN elem -> 'payload' ELSE NULL END,
        CASE WHEN p_origin = 'production_record' THEN (elem ->> 'consumed')::numeric ELSE NULL END,
        CASE WHEN p_origin = 'production_record' THEN (elem ->> 'initial')::numeric ELSE NULL END,
        CASE WHEN p_origin = 'production_record' THEN elem -> 'payload' ELSE NULL END,
        p_origin
      )
      ON CONFLICT (id) DO UPDATE
      SET stage = EXCLUDED.stage,
          line_key = EXCLUDED.line_key,
          order_id = COALESCE(EXCLUDED.order_id, public.inventory_ledger_entries.order_id),
          production_record_id = CASE
            WHEN p_origin = 'production_record' THEN EXCLUDED.production_record_id
            ELSE public.inventory_ledger_entries.production_record_id
          END,
          job_name = COALESCE(NULLIF(EXCLUDED.job_name, ''), public.inventory_ledger_entries.job_name),
          job_code = COALESCE(EXCLUDED.job_code, public.inventory_ledger_entries.job_code),
          occurred_at = COALESCE(EXCLUDED.occurred_at, public.inventory_ledger_entries.occurred_at),
          print_consumed = CASE WHEN p_origin = 'print_run' THEN EXCLUDED.print_consumed ELSE public.inventory_ledger_entries.print_consumed END,
          print_initial = CASE WHEN p_origin = 'print_run' THEN EXCLUDED.print_initial ELSE public.inventory_ledger_entries.print_initial END,
          print_payload = CASE WHEN p_origin = 'print_run' THEN EXCLUDED.print_payload ELSE public.inventory_ledger_entries.print_payload END,
          record_consumed = CASE WHEN p_origin = 'production_record' THEN EXCLUDED.record_consumed ELSE public.inventory_ledger_entries.record_consumed END,
          record_initial = CASE WHEN p_origin = 'production_record' THEN EXCLUDED.record_initial ELSE public.inventory_ledger_entries.record_initial END,
          record_payload = CASE WHEN p_origin = 'production_record' THEN EXCLUDED.record_payload ELSE public.inventory_ledger_entries.record_payload END,
          qty_source = p_origin,
          updated_at = pg_catalog.now();
      affected := array_append(affected, key);
    END LOOP;

    IF p_origin = 'print_run' THEN
      FOR existing_id IN
        SELECT issue.id
        FROM public.inventory_ledger_entries AS issue
        WHERE issue.entry_kind = 'issue'
          AND issue.order_id = p_order_id
          AND issue.print_consumed IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(desired) AS item
            WHERE lower(item ->> 'barcode') = lower(issue.barcode)
              AND item ->> 'stage' = 'Printing'
          )
          AND NOT private.roll_barcode_blocked(issue.barcode)
      LOOP
        UPDATE public.inventory_ledger_entries
        SET print_consumed = NULL,
            print_initial = NULL,
            print_payload = NULL,
            qty_source = CASE WHEN record_consumed IS NOT NULL THEN 'production_record' ELSE qty_source END
        WHERE id = existing_id;
        affected := array_append(affected, existing_id);
      END LOOP;
    ELSIF p_origin = 'production_record' THEN
      FOR existing_id IN
        SELECT issue.id
        FROM public.inventory_ledger_entries AS issue
        WHERE issue.entry_kind = 'issue'
          AND issue.production_record_id = p_record_id
          AND issue.record_consumed IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(desired) AS item
            WHERE lower(item ->> 'barcode') = lower(issue.barcode)
          )
          AND NOT private.roll_barcode_blocked(issue.barcode)
      LOOP
        UPDATE public.inventory_ledger_entries
        SET record_consumed = NULL,
            record_initial = NULL,
            record_payload = NULL,
            qty_source = CASE WHEN print_consumed IS NOT NULL THEN 'print_run' ELSE qty_source END
        WHERE id = existing_id;
        affected := array_append(affected, existing_id);
      END LOOP;
      UPDATE public.roll_consumption_exceptions AS ex
      SET status = 'resolved',
          resolved_at = pg_catalog.now(),
          updated_at = pg_catalog.now()
      WHERE ex.production_record_id = p_record_id
        AND ex.status = 'open'
        AND NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(desired) AS item
          WHERE lower(btrim(COALESCE(item ->> 'barcode', ''))) = ex.line_key
        );
    END IF;
  END IF;

  IF affected IS NOT NULL THEN
    FOREACH existing_id IN ARRAY affected LOOP
      PERFORM private.realize_roll_issue(existing_id);
    END LOOP;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', receipt.barcode,
    'barcodeId', receipt.barcode,
    'parentBarcodeId', receipt.parent_barcode,
    'netWeightKg', receipt.qty_kg,
    'availableWeightKg', receipt.qty_kg,
    'grossWeightKg', receipt.qty_kg,
    'filmType', receipt.film_type,
    'micron', receipt.micron,
    'widthMm', receipt.width_mm,
    'itemName', receipt.item_name,
    'itemId', receipt.stock_item_id,
    'orderId', receipt.order_id,
    'jobName', receipt.job_name,
    'stage', receipt.stage,
    'status', 'In Stock (RM)',
    'rollType', 'RAW_MATERIAL',
    'category', 'Raw Material (RM)',
    'unit', 'Kg'
  ) ORDER BY receipt.barcode), '[]'::jsonb)
  INTO balance_rows
  FROM public.inventory_ledger_entries AS receipt
  WHERE receipt.entry_kind = 'balance_receipt'
    AND (
      (p_origin = 'print_run' AND receipt.order_id = p_order_id AND receipt.stage = 'Printing')
      OR (p_origin IN ('production_record', 'production_record_delete') AND receipt.production_record_id = p_record_id)
    );

  RETURN COALESCE(balance_rows, '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION private.sync_job_roll_issues(text, text, text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.resolve_lamination_job_spec(
  p_order public.orders,
  p_job_master_id text DEFAULT NULL,
  p_job_code text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_jm public.job_masters%ROWTYPE;
  v_jm_json jsonb := '{}'::jsonb;
  v_has_jm boolean := false;
  v_job_master_id text;
  v_job_code text;
  v_printing_mode text := '';
  v_routing_json jsonb;
  v_lam_step_cnt integer := 0;
  v_layer_cnt integer := 0;
  v_passes integer := NULL;
BEGIN
  v_job_master_id := NULLIF(pg_catalog.btrim(COALESCE(
    NULLIF(pg_catalog.btrim(COALESCE(p_job_master_id, '')), ''),
    p_order.job_details ->> 'jobMasterId',
    ''
  )), '');
  v_job_code := COALESCE(
    NULLIF(pg_catalog.btrim(COALESCE(
      NULLIF(pg_catalog.btrim(COALESCE(p_job_code, '')), ''),
      p_order.job_details ->> 'jobCode',
      p_order.job_details ->> 'skuCode',
      ''
    )), ''),
    ''
  );

  IF v_job_master_id IS NOT NULL THEN
    SELECT * INTO v_jm FROM public.job_masters WHERE id = v_job_master_id LIMIT 1;
    v_has_jm := FOUND;
  END IF;
  IF NOT v_has_jm AND v_job_code <> '' THEN
    SELECT * INTO v_jm FROM public.job_masters
    WHERE pg_catalog.upper(pg_catalog.btrim(sku_code)) = pg_catalog.upper(v_job_code)
       OR id = v_job_code
    LIMIT 1;
    v_has_jm := FOUND;
  END IF;
  IF NOT v_has_jm AND COALESCE(pg_catalog.btrim(p_order.job_name), '') <> '' THEN
    SELECT * INTO v_jm FROM public.job_masters
    WHERE pg_catalog.lower(pg_catalog.btrim(job_name)) = pg_catalog.lower(pg_catalog.btrim(p_order.job_name))
    LIMIT 1;
    v_has_jm := FOUND;
  END IF;
  IF v_has_jm THEN
    v_jm_json := to_jsonb(v_jm);
  END IF;

  v_printing_mode := pg_catalog.lower(COALESCE(
    NULLIF(pg_catalog.btrim(v_jm_json ->> 'printing'), ''),
    NULLIF(pg_catalog.btrim(v_jm_json ->> 'printing_process'), ''),
    NULLIF(pg_catalog.btrim(p_order.job_details ->> 'printing'), ''),
    ''
  ));
  v_routing_json := COALESCE(
    CASE WHEN pg_catalog.jsonb_typeof(p_order.job_details -> 'processRouting') = 'array' AND pg_catalog.jsonb_array_length(p_order.job_details -> 'processRouting') > 0 THEN p_order.job_details -> 'processRouting' ELSE NULL END,
    CASE WHEN v_has_jm AND pg_catalog.jsonb_typeof(v_jm_json -> 'process_routing') = 'array' AND pg_catalog.jsonb_array_length(v_jm_json -> 'process_routing') > 0 THEN v_jm_json -> 'process_routing' ELSE NULL END
  );
  IF v_routing_json IS NOT NULL THEN
    SELECT COUNT(*) INTO v_lam_step_cnt
    FROM jsonb_array_elements(v_routing_json) AS s(val)
    WHERE COALESCE(s.val ->> 'operation', '') || ' ' || COALESCE(s.val ->> 'machineType', '') || ' ' || COALESCE(s.val ->> 'stageDescription', '') ~* 'laminat'
      AND COALESCE(s.val ->> 'operation', '') !~* 'pre-?laminat';
  END IF;
  IF pg_catalog.jsonb_typeof(p_order.job_details -> 'layers') = 'array' AND pg_catalog.jsonb_array_length(p_order.job_details -> 'layers') > 0 THEN
    v_layer_cnt := pg_catalog.jsonb_array_length(p_order.job_details -> 'layers');
  ELSIF v_has_jm AND pg_catalog.jsonb_typeof(v_jm_json -> 'layers') = 'array' AND pg_catalog.jsonb_array_length(v_jm_json -> 'layers') > 0 THEN
    v_layer_cnt := pg_catalog.jsonb_array_length(v_jm_json -> 'layers');
  END IF;

  IF v_layer_cnt = 1 OR (v_printing_mode LIKE '%surface%' AND v_layer_cnt <= 1) THEN
    v_passes := 0;
  ELSIF v_routing_json IS NOT NULL THEN
    v_passes := LEAST(2, v_lam_step_cnt);
  ELSIF v_layer_cnt >= 3 THEN
    v_passes := 2;
  ELSIF v_layer_cnt = 2 THEN
    v_passes := 1;
  ELSE
    v_passes := NULL;
  END IF;

  RETURN jsonb_build_object(
    'hasJm', v_has_jm,
    'jmJson', v_jm_json,
    'printingMode', v_printing_mode,
    'layerCount', v_layer_cnt,
    'lamStepCount', v_lam_step_cnt,
    'hasRouting', v_routing_json IS NOT NULL,
    'laminationPasses', v_passes
  );
END;
$$;

REVOKE ALL ON FUNCTION private.resolve_lamination_job_spec(public.orders, text, text) FROM PUBLIC, anon, authenticated;

-- =========================================================================
-- 6. RPC: public.post_lamination_run(p_payload jsonb) (PRD §10.2)
-- =========================================================================

CREATE OR REPLACE FUNCTION public.post_lamination_run(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_client_req_id text;
  v_existing_run public.lamination_runs%ROWTYPE;
  v_rec public.production_records%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_spec jsonb := '{}'::jsonb;
  v_jm_json jsonb := '{}'::jsonb;
  v_resolved_passes integer := NULL;
  v_order_id text;
  v_pass integer;
  v_stage text;
  v_run_id text;
  v_machine text;
  v_operator text;
  v_shift text;
  v_notes text;
  v_gsm_entered numeric;
  v_nco_kg numeric;
  v_oh_kg numeric;
  v_waste_plain numeric;
  v_waste_lam numeric;
  v_waste_meters numeric;
  v_stage_meters numeric;
  v_input_arr jsonb;
  v_sub_arr jsonb;
  v_out_arr jsonb;
  v_settings jsonb;
  v_layer_cnt integer := 0;
  v_printing_mode text := '';
  v_elem jsonb;

  v_in_code text;
  v_in_cons numeric;
  v_in_meters_run numeric;
  v_sfg_row public.sfg_goods%ROWTYPE;
  v_roll_row public.inventory_rolls%ROWTYPE;
  v_in_avail numeric;
  v_in_notes jsonb;
  v_in_hist jsonb;
  v_total_consumed_in numeric := 0;
  v_primary_parent_batch text := '';
  v_resolved_width numeric := NULL;

  v_nco_item public.inventory%ROWTYPE;
  v_oh_item public.inventory%ROWTYPE;
  v_has_nco boolean := false;
  v_has_oh boolean := false;
  v_adh_ledger_id text;
  v_applied_before numeric := 0;
  v_delta numeric := 0;
  v_stock_after numeric;
  v_notif_id text;
  v_notif_payload jsonb;
  v_notifications jsonb := '[]'::jsonb;
  v_notif_type text;

  v_sub_code text;
  v_sub_cons numeric;
  v_sub_init numeric;
  v_sub_bal numeric;
  v_bal_code text;
  v_bal_meters numeric;
  v_sub_inv public.inventory%ROWTYPE;
  v_has_sub_inv boolean := false;
  v_bal_rows jsonb := '[]'::jsonb;
  v_bal_row_obj jsonb;
  v_film_ledger_id text;

  v_children jsonb := '[]'::jsonb;
  v_out_total_net numeric := 0;
  v_out_idx integer := 0;
  v_out_code text;
  v_out_gross numeric;
  v_out_tare numeric;
  v_out_net numeric;
  v_out_m numeric;
  v_out_bay text;
  v_sfg_type text;

  v_rec_id text;
  v_job_master_id text;
  v_job_code text;
  v_extra jsonb;
  v_logs_arr jsonb;
  v_mats_arr jsonb;
  v_out_rolls_arr jsonb;
  v_log_entry jsonb;
  v_actor_name text;
  v_inserted_run public.lamination_runs%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in before posting a lamination run.'
      USING ERRCODE = '42501';
  END IF;
  IF NOT private.can_edit_lamination() THEN
    RAISE EXCEPTION 'Your role cannot post lamination runs.'
      USING ERRCODE = '42501';
  END IF;

  IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Lamination run payload must be a JSON object.'
      USING ERRCODE = '22023';
  END IF;

  v_client_req_id := NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'clientRequestId', p_payload ->> 'client_request_id', '')), '');
  IF v_client_req_id IS NULL THEN
    RAISE EXCEPTION 'clientRequestId is required.'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent retries carrying the same clientRequestId
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('lam_run:' || v_client_req_id));

  -- 1. Idempotency check
  SELECT * INTO v_existing_run
  FROM public.lamination_runs
  WHERE client_request_id = v_client_req_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_run.status = 'voided' THEN
      RAISE EXCEPTION 'This lamination run request (%) was already voided.', v_client_req_id
        USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_rec
    FROM public.production_records
    WHERE id = v_existing_run.production_record_id
    LIMIT 1;
    RETURN jsonb_build_object(
      'idempotent', true,
      'run', to_jsonb(v_existing_run),
      'productionRecord', CASE WHEN v_rec.id IS NOT NULL THEN to_jsonb(v_rec) ELSE NULL END,
      'notifications', '[]'::jsonb,
      'createdBalanceRolls', '[]'::jsonb
    );
  END IF;

  -- 2. Parse & validate required fields
  v_order_id := NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'orderId', p_payload ->> 'order_id', '')), '');
  IF v_order_id IS NULL THEN
    RAISE EXCEPTION 'orderId is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = v_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % was not found.', v_order_id USING ERRCODE = '22023';
  END IF;

  v_pass := COALESCE(
    (private.json_finite_number(p_payload, 'pass'))::integer,
    1
  );
  IF v_pass NOT IN (1, 2) THEN
    RAISE EXCEPTION 'Pass must be 1 or 2 (got %).', v_pass USING ERRCODE = '22023';
  END IF;
  v_stage := CASE WHEN v_pass = 2 THEN 'Lamination (Pass 2)' ELSE 'Lamination (Pass 1)' END;

  v_job_master_id := NULLIF(pg_catalog.btrim(COALESCE(
    p_payload ->> 'jobMasterId',
    p_payload ->> 'job_master_id',
    v_order.job_details ->> 'jobMasterId',
    ''
  )), '');
  v_job_code := COALESCE(
    NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'jobCode', v_order.job_details ->> 'jobCode', v_order.job_details ->> 'skuCode', '')), ''),
    ''
  );

  v_spec := private.resolve_lamination_job_spec(v_order, v_job_master_id, v_job_code);
  v_jm_json := COALESCE(v_spec -> 'jmJson', '{}'::jsonb);
  v_printing_mode := COALESCE(v_spec ->> 'printingMode', '');
  v_layer_cnt := COALESCE((v_spec ->> 'layerCount')::integer, 0);
  v_resolved_passes := (v_spec ->> 'laminationPasses')::integer;

  -- Check lamination pass eligibility (1-layer Surface/Reverse rejected; 2-layer L2 rejected)
  IF v_layer_cnt = 1 OR (v_printing_mode LIKE '%surface%' AND v_layer_cnt <= 1) THEN
    RAISE EXCEPTION 'Single-layer Reverse and Surface jobs do not enter lamination.'
      USING ERRCODE = '22023';
  END IF;
  IF v_resolved_passes = 0 THEN
    RAISE EXCEPTION 'This job''s process routing does not include lamination.'
      USING ERRCODE = '22023';
  END IF;
  IF v_pass = 2 AND v_resolved_passes IS NOT NULL AND v_resolved_passes < 2 THEN
    RAISE EXCEPTION 'Pass 2 (L2) is not allowed on a 2-layer / single-pass lamination job.'
      USING ERRCODE = '22023';
  END IF;

  v_gsm_entered := COALESCE(
    private.json_finite_number(p_payload, 'adhesiveGsmEntered'),
    private.json_finite_number(p_payload, 'adhesive_gsm_entered')
  );
  v_nco_kg := COALESCE(private.json_finite_number(p_payload, 'ncoKg'), private.json_finite_number(p_payload, 'nco_kg'));
  v_oh_kg := COALESCE(private.json_finite_number(p_payload, 'ohKg'), private.json_finite_number(p_payload, 'oh_kg'));
  v_waste_plain := COALESCE(
    private.json_finite_number(p_payload, 'wastePlainSubstrateKg'),
    private.json_finite_number(p_payload, 'waste_plain_substrate_kg'),
    0
  );
  v_waste_lam := COALESCE(
    private.json_finite_number(p_payload, 'wasteLaminateKg'),
    private.json_finite_number(p_payload, 'waste_laminate_kg'),
    0
  );
  v_waste_meters := COALESCE(
    private.json_finite_number(p_payload, 'wasteMeters'),
    private.json_finite_number(p_payload, 'waste_meters')
  );
  v_stage_meters := COALESCE(
    private.json_finite_number(p_payload, 'outputMeters'),
    private.json_finite_number(p_payload, 'stageMeters'),
    private.json_finite_number(p_payload, 'output_meters')
  );

  IF v_gsm_entered IS NULL OR v_gsm_entered < 0 THEN
    RAISE EXCEPTION 'Adhesive GSM must be 0 or greater.' USING ERRCODE = '22023';
  END IF;
  IF v_nco_kg IS NULL OR v_nco_kg < 0 THEN
    RAISE EXCEPTION 'NCO weight (kg) must be 0 or greater.' USING ERRCODE = '22023';
  END IF;
  IF v_oh_kg IS NULL OR v_oh_kg < 0 THEN
    RAISE EXCEPTION 'OH weight (kg) must be 0 or greater.' USING ERRCODE = '22023';
  END IF;
  IF v_waste_meters IS NULL OR v_waste_meters < 0 THEN
    RAISE EXCEPTION '% waste meters is required (enter 0 if none).', v_stage USING ERRCODE = '22023';
  END IF;

  v_input_arr := CASE WHEN pg_catalog.jsonb_typeof(p_payload -> 'inputRolls') = 'array' THEN p_payload -> 'inputRolls' ELSE COALESCE(p_payload -> 'input_rolls', '[]'::jsonb) END;
  v_sub_arr := CASE WHEN pg_catalog.jsonb_typeof(p_payload -> 'substrateRolls') = 'array' THEN p_payload -> 'substrateRolls' ELSE COALESCE(p_payload -> 'substrate_rolls', '[]'::jsonb) END;
  v_out_arr := CASE WHEN pg_catalog.jsonb_typeof(p_payload -> 'outputRolls') = 'array' THEN p_payload -> 'outputRolls' ELSE COALESCE(p_payload -> 'output_rolls', '[]'::jsonb) END;

  IF pg_catalog.jsonb_array_length(v_input_arr) < 1 THEN
    RAISE EXCEPTION 'At least one input roll is required.' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_array_length(v_out_arr) < 1 THEN
    RAISE EXCEPTION 'At least one laminated output roll is required.' USING ERRCODE = '22023';
  END IF;

  -- Sum / validate output rolls & infer total stage meters if omitted at top level
  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_out_arr)
  LOOP
    v_out_net := COALESCE(
      private.json_finite_number(v_elem, 'netWeightKg'),
      private.json_finite_number(v_elem, 'netKg'),
      GREATEST(0, COALESCE(private.json_finite_number(v_elem, 'grossWeightKg'), private.json_finite_number(v_elem, 'grossKg'), 0) - COALESCE(private.json_finite_number(v_elem, 'tareWeightKg'), private.json_finite_number(v_elem, 'tareKg'), 0))
    );
    v_out_m := COALESCE(private.json_finite_number(v_elem, 'lengthMeters'), private.json_finite_number(v_elem, 'length_meters'));
    IF v_out_net IS NULL OR v_out_net <= 0 THEN
      RAISE EXCEPTION 'Each laminated output roll must have net kg greater than 0.' USING ERRCODE = '22023';
    END IF;
    IF v_out_m IS NULL OR v_out_m <= 0 THEN
      RAISE EXCEPTION 'Child roll length (m) must be greater than 0.' USING ERRCODE = '22023';
    END IF;
    v_out_total_net := ROUND(v_out_total_net + v_out_net, 3);
    IF v_resolved_width IS NULL THEN
      v_resolved_width := NULLIF(COALESCE(private.json_finite_number(v_elem, 'widthMm'), private.json_finite_number(v_elem, 'width_mm'), 0), 0);
    END IF;
  END LOOP;

  IF v_stage_meters IS NULL OR v_stage_meters <= 0 THEN
    SELECT COALESCE(SUM(COALESCE(private.json_finite_number(el.val, 'lengthMeters'), private.json_finite_number(el.val, 'length_meters'), 0)), 0)
    INTO v_stage_meters
    FROM jsonb_array_elements(v_out_arr) AS el(val);
  END IF;
  IF v_stage_meters IS NULL OR v_stage_meters <= 0 THEN
    RAISE EXCEPTION '% meters run must be greater than 0.', v_stage USING ERRCODE = '22023';
  END IF;

  v_run_id := COALESCE(
    NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'runId', p_payload ->> 'id', '')), ''),
    'LAM-RUN-' || REPLACE(gen_random_uuid()::text, '-', '')
  );
  SELECT full_name INTO v_actor_name FROM public.users WHERE auth_user_id = v_uid LIMIT 1;
  v_machine := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'machineName', p_payload ->> 'machine_name', '')), ''), 'Solventless Laminator');
  v_operator := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'operatorName', p_payload ->> 'operator_name', '')), ''), COALESCE(v_actor_name, 'Operator'));
  v_shift := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'shift', '')), ''), 'Day');
  v_notes := NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'notes', '')), '');

  -- 3. Lock & deduct input SFG / inventory_rolls rows (SELECT ... FOR UPDATE)
  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_input_arr)
  LOOP
    v_in_code := NULLIF(pg_catalog.btrim(COALESCE(v_elem ->> 'barcode', v_elem ->> 'sfgBatchCode', v_elem ->> 'barcodeId', '')), '');
    v_in_cons := COALESCE(private.json_finite_number(v_elem, 'consumedKg'), private.json_finite_number(v_elem, 'consumedWeightKg'), 0);
    v_in_meters_run := COALESCE(private.json_finite_number(v_elem, 'metersRun'), private.json_finite_number(v_elem, 'stageMeters'), v_stage_meters);

    IF v_in_code IS NULL OR v_in_cons <= 0 THEN
      RAISE EXCEPTION 'Each input roll needs a valid barcode and consumed kg > 0.' USING ERRCODE = '22023';
    END IF;
    IF v_primary_parent_batch = '' THEN
      v_primary_parent_batch := v_in_code;
    END IF;

    SELECT * INTO v_sfg_row
    FROM public.sfg_goods
    WHERE sfg_batch_code = v_in_code
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Input SFG roll % was not found or was already consumed.', v_in_code USING ERRCODE = '22023';
    END IF;

    v_in_avail := COALESCE(v_sfg_row.available_kg, GREATEST(0, COALESCE(v_sfg_row.total_net_kg, 0) - COALESCE(v_sfg_row.consumed_kg, 0)), 0);
    IF v_in_avail + 0.01 < v_in_cons THEN
      RAISE EXCEPTION 'Roll % already consumed or insufficient available kg (available % kg, requested % kg).', v_in_code, ROUND(v_in_avail, 2), ROUND(v_in_cons, 2)
        USING ERRCODE = '22023';
    END IF;

    IF v_resolved_width IS NULL THEN
      v_resolved_width := COALESCE(
        NULLIF(COALESCE(private.json_finite_number(v_elem, 'widthMm'), private.json_finite_number(v_elem, 'width_mm'), 0), 0),
        NULLIF(COALESCE(v_sfg_row.width_mm, 0), 0)
      );
    END IF;

    v_in_notes := '{}'::jsonb;
    BEGIN
      IF COALESCE(pg_catalog.btrim(v_sfg_row.notes), '') <> '' THEN
        v_in_notes := v_sfg_row.notes::jsonb;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_in_notes := '{}'::jsonb;
    END;
    IF pg_catalog.jsonb_typeof(v_in_notes) <> 'object' THEN
      v_in_notes := '{}'::jsonb;
    END IF;
    v_in_hist := CASE WHEN pg_catalog.jsonb_typeof(v_in_notes -> 'consumptionHistory') = 'array' THEN v_in_notes -> 'consumptionHistory' ELSE '[]'::jsonb END;
    v_in_hist := v_in_hist || jsonb_build_array(jsonb_build_object(
      'id', v_run_id,
      'laminationRunId', v_run_id,
      'date', CURRENT_DATE::text,
      'timestamp', pg_catalog.now()::text,
      'targetProcess', v_stage,
      'consumedKg', ROUND(v_in_cons, 2),
      'stageMeters', v_in_meters_run,
      'wasteMeters', v_waste_meters,
      'machineName', v_machine,
      'operatorName', v_operator,
      'shift', v_shift
    ));
    v_in_notes := v_in_notes || jsonb_build_object('consumptionHistory', v_in_hist);

    UPDATE public.sfg_goods
    SET
      consumed_kg = ROUND(COALESCE(consumed_kg, 0) + v_in_cons, 2),
      available_kg = ROUND(GREATEST(0, v_in_avail - v_in_cons), 2),
      status = CASE
        WHEN ROUND(GREATEST(0, v_in_avail - v_in_cons), 2) <= 0.05
        THEN 'Fully Consumed'
        ELSE 'Partially Consumed'
      END,
      notes = v_in_notes::text,
      consumption_history = v_in_hist,
      updated_at = pg_catalog.now()
    WHERE sfg_batch_code = v_in_code;

    SELECT * INTO v_roll_row
    FROM public.inventory_rolls
    WHERE barcode_id = v_in_code
    FOR UPDATE;
    IF FOUND THEN
      IF v_resolved_width IS NULL AND COALESCE(v_roll_row.width_mm, 0) > 0 THEN
        v_resolved_width := v_roll_row.width_mm;
      END IF;
      UPDATE public.inventory_rolls
      SET
        available_weight_kg = ROUND(GREATEST(0, COALESCE(available_weight_kg, net_weight_kg, 0) - v_in_cons), 2),
        status = CASE
          WHEN ROUND(GREATEST(0, COALESCE(available_weight_kg, net_weight_kg, 0) - v_in_cons), 2) <= 0.05
          THEN 'Consumed'
          ELSE status
        END
      WHERE barcode_id = v_in_code;
    END IF;

    v_total_consumed_in := ROUND(v_total_consumed_in + v_in_cons, 3);
  END LOOP;

  IF v_resolved_width IS NULL THEN
    v_resolved_width := COALESCE(
      NULLIF(private.json_finite_number(v_jm_json, 'print_width_mm'), 0),
      NULLIF(private.json_finite_number(v_order.job_details, 'printWidthMm'), 0),
      NULLIF(private.json_finite_number(v_order.job_details, 'print_width_mm'), 0),
      NULLIF(private.json_finite_number(v_order.job_details, 'widthMm'), 0)
    );
  END IF;

  -- 4. Resolve NCO and OH items & deduct idempotently (negative stock allowed)
  v_settings := private.lamination_setting_json();

  -- Resolve NCO item
  IF COALESCE(p_payload ->> 'ncoItemId', v_settings ->> 'ncoItemId', '') <> '' THEN
    SELECT * INTO v_nco_item FROM public.inventory
    WHERE id = COALESCE(NULLIF(p_payload ->> 'ncoItemId', ''), v_settings ->> 'ncoItemId')
    FOR UPDATE;
    v_has_nco := FOUND;
  END IF;
  IF NOT v_has_nco THEN
    SELECT * INTO v_nco_item FROM public.inventory
    WHERE COALESCE(is_active, true) = true
      AND category IN ('Adhesives & Hardener', 'Adhesives', 'Lamination Adhesives')
      AND (item_name ~* '^\[NCO\]' OR item_code ~* '^\[NCO\]')
    ORDER BY id ASC
    LIMIT 1
    FOR UPDATE;
    v_has_nco := FOUND;
  END IF;

  -- Resolve OH item
  IF COALESCE(p_payload ->> 'ohItemId', v_settings ->> 'ohItemId', '') <> '' THEN
    SELECT * INTO v_oh_item FROM public.inventory
    WHERE id = COALESCE(NULLIF(p_payload ->> 'ohItemId', ''), v_settings ->> 'ohItemId')
    FOR UPDATE;
    v_has_oh := FOUND;
  END IF;
  IF NOT v_has_oh THEN
    SELECT * INTO v_oh_item FROM public.inventory
    WHERE COALESCE(is_active, true) = true
      AND category IN ('Adhesives & Hardener', 'Adhesives', 'Lamination Adhesives')
      AND (item_name ~* '^\[OH\]' OR item_code ~* '^\[OH\]')
    ORDER BY id ASC
    LIMIT 1
    FOR UPDATE;
    v_has_oh := FOUND;
  END IF;

  -- Deduct NCO
  IF v_nco_kg > 0 THEN
    v_adh_ledger_id := 'lam-adh:' || v_order_id || ':' || v_run_id || ':NCO';
    SELECT COALESCE(applied_stock_kg, 0) INTO v_applied_before
    FROM public.inventory_ledger_entries
    WHERE id = v_adh_ledger_id;
    v_delta := ROUND(v_nco_kg - COALESCE(v_applied_before, 0), 3);

    IF v_has_nco AND v_delta <> 0 THEN
      v_stock_after := ROUND(COALESCE(v_nco_item.stock_qty_kg, 0) - v_delta, 3);
      UPDATE public.inventory
      SET
        stock_qty_kg = v_stock_after,
        allocated_qty_kg = ROUND(GREATEST(0, COALESCE(allocated_qty_kg, 0) + v_delta), 3),
        last_updated = pg_catalog.now()
      WHERE id = v_nco_item.id;

      IF v_stock_after < 0 OR (COALESCE(v_nco_item.reorder_level_kg, 0) > 0 AND v_stock_after <= v_nco_item.reorder_level_kg) THEN
        v_notif_id := 'lam-adh-stock:' || v_run_id || ':NCO';
        v_notif_type := CASE WHEN v_stock_after < 0 THEN 'lamination_adhesive_negative_stock' ELSE 'lamination_adhesive_below_reorder' END;
        v_notif_payload := jsonb_build_object(
          'type', v_notif_type,
          'component', 'NCO',
          'itemId', v_nco_item.id,
          'itemName', v_nco_item.item_name,
          'orderId', v_order_id,
          'runId', v_run_id,
          'stage', v_stage,
          'qtyPostedKg', v_nco_kg,
          'stockAfterKg', v_stock_after,
          'reorderLevelKg', COALESCE(v_nco_item.reorder_level_kg, 0),
          'negative', (v_stock_after < 0),
          'below_reorder', (COALESCE(v_nco_item.reorder_level_kg, 0) > 0 AND v_stock_after <= v_nco_item.reorder_level_kg),
          'read', false
        );
        INSERT INTO public.erp_notifications (id, payload, created_at, updated_at)
        VALUES (v_notif_id, v_notif_payload, pg_catalog.now(), pg_catalog.now())
        ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = pg_catalog.now();
        v_notifications := v_notifications || jsonb_build_array(v_notif_payload || jsonb_build_object('id', v_notif_id));
      END IF;
    END IF;

    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, stage, barcode, stock_item_id, order_id,
      job_name, job_code, qty_kg, consumed_kg, applied_stock_kg, item_name
    ) VALUES (
      v_adh_ledger_id, 'issue', 'lam-adh:' || v_order_id || ':' || v_run_id, v_stage,
      COALESCE(v_nco_item.item_code, v_nco_item.id, 'NCO'),
      CASE WHEN v_has_nco THEN v_nco_item.id ELSE NULL END,
      v_order_id, v_order.job_name, v_job_code, v_nco_kg, v_nco_kg,
      CASE WHEN v_has_nco THEN v_nco_kg ELSE 0 END,
      COALESCE(v_nco_item.item_name, 'NCO Adhesive')
    )
    ON CONFLICT (id) DO UPDATE SET
      qty_kg = EXCLUDED.qty_kg,
      consumed_kg = EXCLUDED.consumed_kg,
      applied_stock_kg = EXCLUDED.applied_stock_kg,
      updated_at = pg_catalog.now();
  END IF;

  -- Deduct OH
  IF v_oh_kg > 0 THEN
    v_adh_ledger_id := 'lam-adh:' || v_order_id || ':' || v_run_id || ':OH';
    SELECT COALESCE(applied_stock_kg, 0) INTO v_applied_before
    FROM public.inventory_ledger_entries
    WHERE id = v_adh_ledger_id;
    v_delta := ROUND(v_oh_kg - COALESCE(v_applied_before, 0), 3);

    IF v_has_oh AND v_delta <> 0 THEN
      v_stock_after := ROUND(COALESCE(v_oh_item.stock_qty_kg, 0) - v_delta, 3);
      UPDATE public.inventory
      SET
        stock_qty_kg = v_stock_after,
        allocated_qty_kg = ROUND(GREATEST(0, COALESCE(allocated_qty_kg, 0) + v_delta), 3),
        last_updated = pg_catalog.now()
      WHERE id = v_oh_item.id;

      IF v_stock_after < 0 OR (COALESCE(v_oh_item.reorder_level_kg, 0) > 0 AND v_stock_after <= v_oh_item.reorder_level_kg) THEN
        v_notif_id := 'lam-adh-stock:' || v_run_id || ':OH';
        v_notif_type := CASE WHEN v_stock_after < 0 THEN 'lamination_adhesive_negative_stock' ELSE 'lamination_adhesive_below_reorder' END;
        v_notif_payload := jsonb_build_object(
          'type', v_notif_type,
          'component', 'OH',
          'itemId', v_oh_item.id,
          'itemName', v_oh_item.item_name,
          'orderId', v_order_id,
          'runId', v_run_id,
          'stage', v_stage,
          'qtyPostedKg', v_oh_kg,
          'stockAfterKg', v_stock_after,
          'reorderLevelKg', COALESCE(v_oh_item.reorder_level_kg, 0),
          'negative', (v_stock_after < 0),
          'below_reorder', (COALESCE(v_oh_item.reorder_level_kg, 0) > 0 AND v_stock_after <= v_oh_item.reorder_level_kg),
          'read', false
        );
        INSERT INTO public.erp_notifications (id, payload, created_at, updated_at)
        VALUES (v_notif_id, v_notif_payload, pg_catalog.now(), pg_catalog.now())
        ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = pg_catalog.now();
        v_notifications := v_notifications || jsonb_build_array(v_notif_payload || jsonb_build_object('id', v_notif_id));
      END IF;
    END IF;

    INSERT INTO public.inventory_ledger_entries (
      id, entry_kind, scope_key, stage, barcode, stock_item_id, order_id,
      job_name, job_code, qty_kg, consumed_kg, applied_stock_kg, item_name
    ) VALUES (
      v_adh_ledger_id, 'issue', 'lam-adh:' || v_order_id || ':' || v_run_id, v_stage,
      COALESCE(v_oh_item.item_code, v_oh_item.id, 'OH'),
      CASE WHEN v_has_oh THEN v_oh_item.id ELSE NULL END,
      v_order_id, v_order.job_name, v_job_code, v_oh_kg, v_oh_kg,
      CASE WHEN v_has_oh THEN v_oh_kg ELSE 0 END,
      COALESCE(v_oh_item.item_name, 'OH Hardener')
    )
    ON CONFLICT (id) DO UPDATE SET
      qty_kg = EXCLUDED.qty_kg,
      consumed_kg = EXCLUDED.consumed_kg,
      applied_stock_kg = EXCLUDED.applied_stock_kg,
      updated_at = pg_catalog.now();
  END IF;

  -- 5. Substrate film issue + -BAL leftover roll creation
  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_sub_arr)
  LOOP
    v_sub_code := NULLIF(pg_catalog.btrim(COALESCE(v_elem ->> 'barcode', v_elem ->> 'barcodeId', '')), '');
    v_sub_cons := COALESCE(private.json_finite_number(v_elem, 'consumedKg'), 0);
    IF v_sub_code IS NULL OR v_sub_cons <= 0 THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_roll_row FROM public.inventory_rolls WHERE barcode_id = v_sub_code FOR UPDATE;
    IF FOUND THEN
      v_sub_init := COALESCE(v_roll_row.available_weight_kg, v_roll_row.net_weight_kg, v_sub_cons);
      IF v_sub_init + 0.01 < v_sub_cons THEN
        RAISE EXCEPTION 'Substrate roll % has only % kg available (requested % kg).', v_sub_code, ROUND(v_sub_init, 2), ROUND(v_sub_cons, 2)
          USING ERRCODE = '22023';
      END IF;
      v_sub_bal := ROUND(GREATEST(0, v_sub_init - v_sub_cons), 2);

      UPDATE public.inventory_rolls
      SET available_weight_kg = 0, status = 'Consumed'
      WHERE barcode_id = v_sub_code;

      IF v_sub_bal > 0.05 THEN
        v_bal_code := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(v_elem ->> 'balanceBarcode', '')), ''), v_sub_code || '-BAL');
        IF EXISTS (SELECT 1 FROM public.inventory_rolls WHERE barcode_id = v_bal_code) THEN
          v_bal_code := v_sub_code || '-BAL-' || SUBSTRING(REPLACE(gen_random_uuid()::text, '-', ''), 1, 4);
        END IF;
        v_bal_meters := CASE
          WHEN COALESCE(v_roll_row.length_meters, 0) > 0 AND v_sub_init > 0
          THEN ROUND((v_roll_row.length_meters * v_sub_bal) / v_sub_init)
          ELSE NULL
        END;

        INSERT INTO public.inventory_rolls (
          barcode_id, roll_type, item_id, item_name, category, job_name, order_id,
          film_type, micron, width_mm, inward_datetime, production_date,
          vendor_name, invoice_no, batch_no,
          gross_weight_kg, tare_weight_kg, net_weight_kg, available_weight_kg, length_meters,
          qc_status, location_bay, status, job_code, client_name, metadata
        ) VALUES (
          v_bal_code, 'RAW_MATERIAL', v_roll_row.item_id, v_roll_row.item_name, 'Raw Material (RM)',
          v_order.job_name, v_order_id,
          v_roll_row.film_type, v_roll_row.micron, v_roll_row.width_mm,
          pg_catalog.now(), CURRENT_DATE,
          v_roll_row.vendor_name, v_roll_row.invoice_no, v_roll_row.batch_no,
          v_sub_bal, 0, v_sub_bal, v_sub_bal, v_bal_meters,
          'Approved', COALESCE(NULLIF(v_roll_row.location_bay, ''), 'RM Store - Substrate Rolls'), 'In Stock (RM)',
          v_job_code, v_order.client_name,
          jsonb_build_object('balanceRoll', true, 'parentBarcodeId', v_sub_code, 'laminationRunId', v_run_id)
        );
        v_bal_row_obj := jsonb_build_object(
          'barcodeId', v_bal_code,
          'parentBarcodeId', v_sub_code,
          'balanceWeightKg', v_sub_bal,
          'availableWeightKg', v_sub_bal,
          'balanceMeters', v_bal_meters,
          'lengthMeters', v_bal_meters
        );
        v_bal_rows := v_bal_rows || jsonb_build_array(v_bal_row_obj);
      END IF;

      -- Deduct from parent inventory item idempotently
      v_has_sub_inv := false;
      IF COALESCE(v_roll_row.item_id, '') <> '' THEN
        SELECT * INTO v_sub_inv FROM public.inventory
        WHERE id = v_roll_row.item_id OR item_code = v_roll_row.item_id
        LIMIT 1 FOR UPDATE;
        v_has_sub_inv := FOUND;
      END IF;
      v_film_ledger_id := 'lam-film:' || v_order_id || ':' || v_run_id || ':' || v_sub_code;
      SELECT COALESCE(applied_stock_kg, 0) INTO v_applied_before FROM public.inventory_ledger_entries WHERE id = v_film_ledger_id;
      v_delta := ROUND(v_sub_cons - COALESCE(v_applied_before, 0), 3);
      IF v_has_sub_inv AND v_delta <> 0 THEN
        UPDATE public.inventory
        SET
          stock_qty_kg = ROUND(COALESCE(stock_qty_kg, 0) - v_delta, 3),
          allocated_qty_kg = ROUND(GREATEST(0, COALESCE(allocated_qty_kg, 0) + v_delta), 3),
          last_updated = pg_catalog.now()
        WHERE id = v_sub_inv.id;
      END IF;
      INSERT INTO public.inventory_ledger_entries (
        id, entry_kind, scope_key, stage, barcode, stock_item_id, order_id,
        job_name, job_code, qty_kg, consumed_kg, applied_stock_kg,
        film_type, micron, width_mm, item_name
      ) VALUES (
        v_film_ledger_id, 'issue', 'lam-film:' || v_order_id || ':' || v_run_id, v_stage,
        v_sub_code, CASE WHEN v_has_sub_inv THEN v_sub_inv.id ELSE NULL END, v_order_id,
        v_order.job_name, v_job_code, v_sub_cons, v_sub_cons,
        CASE WHEN v_has_sub_inv THEN v_sub_cons ELSE 0 END,
        v_roll_row.film_type, v_roll_row.micron, v_roll_row.width_mm,
        COALESCE(v_roll_row.item_name, v_roll_row.film_type, 'Substrate Film')
      )
      ON CONFLICT (id) DO UPDATE SET
        qty_kg = EXCLUDED.qty_kg,
        consumed_kg = EXCLUDED.consumed_kg,
        applied_stock_kg = EXCLUDED.applied_stock_kg,
        updated_at = pg_catalog.now();
    END IF;
  END LOOP;

  -- 6. Build output child payloads & call save_consume_child_rolls
  v_sfg_type := CASE WHEN v_pass = 2 THEN 'Laminated (Pass 2)' ELSE 'Laminated (Pass 1)' END;
  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_out_arr)
  LOOP
    v_out_idx := v_out_idx + 1;
    v_out_code := COALESCE(
      NULLIF(pg_catalog.btrim(COALESCE(v_elem ->> 'barcode', v_elem ->> 'barcodeId', v_elem ->> 'sfgBatchCode', '')), ''),
      'SFG-BC-' || REPLACE(v_order_id, '-', '') || '-' || SUBSTRING(REPLACE(v_run_id, '-', ''), 1, 6) || CASE WHEN v_out_idx > 1 THEN '-R' || LPAD(v_out_idx::text, 2, '0') ELSE '' END
    );
    v_out_gross := COALESCE(private.json_finite_number(v_elem, 'grossWeightKg'), private.json_finite_number(v_elem, 'grossKg'), private.json_finite_number(v_elem, 'netWeightKg'), private.json_finite_number(v_elem, 'netKg'));
    v_out_tare := COALESCE(private.json_finite_number(v_elem, 'tareWeightKg'), private.json_finite_number(v_elem, 'tareKg'), 0);
    v_out_net := COALESCE(private.json_finite_number(v_elem, 'netWeightKg'), private.json_finite_number(v_elem, 'netKg'), GREATEST(0, v_out_gross - v_out_tare));
    v_out_m := COALESCE(private.json_finite_number(v_elem, 'lengthMeters'), private.json_finite_number(v_elem, 'length_meters'));
    v_out_bay := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(v_elem ->> 'storageBay', '')), ''), 'SFG Store (Bay C - Pre-Slitting)');

    v_children := v_children || jsonb_build_array(jsonb_build_object(
      'parent_batch', v_primary_parent_batch,
      'target_process', v_stage,
      'stage_meters', v_stage_meters,
      'waste_meters', v_waste_meters,
      'sfg', jsonb_build_object(
        'sfg_batch_code', v_out_code,
        'sfg_type', v_sfg_type,
        'order_id', v_order_id,
        'job_name', v_order.job_name,
        'job_code', v_job_code,
        'client_name', COALESCE(v_order.client_name, ''),
        'structure', COALESCE(v_order.job_details ->> 'structure', v_jm_json ->> 'structure', v_jm_json ->> 'film_structure', ''),
        'film_type', COALESCE(v_sfg_row.film_type, ''),
        'micron', COALESCE(v_sfg_row.micron, 0),
        'width_mm', COALESCE(v_resolved_width, v_sfg_row.width_mm, 0),
        'total_gross_kg', v_out_gross,
        'gross_weight_kg', v_out_gross,
        'tare_weight_kg', v_out_tare,
        'total_net_kg', v_out_net,
        'consumed_kg', 0,
        'available_kg', v_out_net,
        'total_meters', v_out_m,
        'rolls_count', 1,
        'machine_name', v_machine,
        'operator_name', v_operator,
        'shift', v_shift,
        'storage_bay', v_out_bay,
        'status', 'In Stock (SFG)',
        'notes', jsonb_build_object(
          'parentSfgBatchCode', v_primary_parent_batch,
          'laminationRunId', v_run_id,
          'stage', v_stage
        )::text
      ),
      'roll', jsonb_build_object(
        'barcode_id', v_out_code,
        'roll_type', 'SEMI_FINISHED_GOODS',
        'item_name', COALESCE(v_order.job_name, 'Laminated Roll'),
        'category', 'Semi-Finished Goods (SFG)',
        'sfg_type', v_sfg_type,
        'job_name', COALESCE(v_order.job_name, ''),
        'job_code', v_job_code,
        'order_id', v_order_id,
        'client_name', COALESCE(v_order.client_name, ''),
        'micron', COALESCE(v_sfg_row.micron, 0),
        'width_mm', COALESCE(v_resolved_width, v_sfg_row.width_mm, 0),
        'gross_weight_kg', v_out_gross,
        'tare_weight_kg', v_out_tare,
        'net_weight_kg', v_out_net,
        'available_weight_kg', v_out_net,
        'length_meters', v_out_m,
        'machine_name', v_machine,
        'operator_name', v_operator,
        'shift', v_shift,
        'location_bay', v_out_bay,
        'stage', v_stage,
        'remarks', 'Produced from ' || v_stage,
        'input_barcode_ids', jsonb_build_array(v_primary_parent_batch),
        'status', 'In Stock (SFG)',
        'qc_status', 'Approved',
        'metadata', jsonb_build_object(
          'parentSfgBatchCode', v_primary_parent_batch,
          'laminationRunId', v_run_id,
          'stage', v_stage
        )
      )
    ));
  END LOOP;

  PERFORM public.save_consume_child_rolls(v_children);

  -- 7. Ensure / lock production_records row for this order
  SELECT * INTO v_rec
  FROM public.production_records
  WHERE order_id = v_order_id
  ORDER BY recorded_at DESC NULLS LAST, id ASC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    v_rec_id := 'PR-' || v_order_id;
    INSERT INTO public.production_records (
      id, order_id, job_name, job_code, job_master_id, client_name,
      operator_name, shift, date_filled, machine_name,
      qty_lamination_l1, qty_second_pass_l2,
      lamination_meters_l1, lamination_meters_l2,
      lamination_waste_meters_l1, lamination_waste_meters_l2,
      lamination_plain_substrate_wastage_kg, lamination_plain_substrate_wastage_l2_kg,
      laminate_wastage_kg,
      target_adhesive_gsm, status, recorded_at, process_logs
    ) VALUES (
      v_rec_id, v_order_id, COALESCE(v_order.job_name, 'Production Record'), v_job_code, v_job_master_id,
      COALESCE(v_order.client_name, ''), v_operator, v_shift, CURRENT_DATE, v_machine,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      COALESCE(v_order.adhesive_gsm, 1.5), 'Lamination In Progress', pg_catalog.now(), '{}'::jsonb
    )
    RETURNING * INTO v_rec;
  END IF;

  -- 8. Persist lamination_runs row
  INSERT INTO public.lamination_runs (
    id, client_request_id, order_id, production_record_id, job_master_id,
    pass, stage, machine_name, operator_name, shift, status,
    input_rolls, substrate_rolls, output_rolls,
    consumed_input_kg, output_net_kg, output_meters, width_mm,
    adhesive_gsm_entered, nco_kg, oh_kg, nco_item_id, oh_item_id,
    waste_plain_substrate_kg, waste_laminate_kg, waste_meters,
    notes, posted_by, posted_at, locked_at
  ) VALUES (
    v_run_id, v_client_req_id, v_order_id, v_rec.id, v_job_master_id,
    v_pass, v_stage, v_machine, v_operator, v_shift, 'posted',
    v_input_arr, v_sub_arr, v_out_arr,
    v_total_consumed_in, v_out_total_net, v_stage_meters, v_resolved_width,
    v_gsm_entered, v_nco_kg, v_oh_kg,
    CASE WHEN v_has_nco THEN v_nco_item.id ELSE NULL END,
    CASE WHEN v_has_oh THEN v_oh_item.id ELSE NULL END,
    v_waste_plain, v_waste_lam, v_waste_meters,
    v_notes, v_uid, pg_catalog.now(), pg_catalog.now()
  )
  RETURNING * INTO v_inserted_run;

  -- 9. Update production_records stage totals, logs, and recompute GSM + flags
  v_extra := CASE WHEN v_rec.process_logs IS NOT NULL AND pg_catalog.jsonb_typeof(v_rec.process_logs) = 'object' THEN v_rec.process_logs ELSE '{}'::jsonb END;
  v_logs_arr := CASE WHEN pg_catalog.jsonb_typeof(v_rec.sfg_consumptions) = 'array' THEN v_rec.sfg_consumptions ELSE COALESCE(v_extra -> 'sfgConsumptions', '[]'::jsonb) END;
  v_mats_arr := CASE WHEN pg_catalog.jsonb_typeof(v_rec.materials_list) = 'array' THEN v_rec.materials_list ELSE '[]'::jsonb END;
  v_out_rolls_arr := CASE WHEN pg_catalog.jsonb_typeof(v_rec.output_rolls) = 'array' THEN v_rec.output_rolls ELSE COALESCE(v_extra -> 'outputRolls', '[]'::jsonb) END;

  v_log_entry := jsonb_build_object(
    'id', v_run_id,
    'laminationRunId', v_run_id,
    'clientRequestId', v_client_req_id,
    'timestamp', pg_catalog.now()::text,
    'date', CURRENT_DATE::text,
    'sfgBatchCode', v_primary_parent_batch,
    'orderId', v_order_id,
    'targetProcess', v_stage,
    'machineName', v_machine,
    'operatorName', v_operator,
    'shift', v_shift,
    'consumedKg', v_total_consumed_in,
    'outputNetKg', v_out_total_net,
    'stageMeters', v_stage_meters,
    'wasteMeters', v_waste_meters,
    'adhesiveGsmEntered', v_gsm_entered,
    'ncoKg', v_nco_kg,
    'ohKg', v_oh_kg
  );
  v_logs_arr := v_logs_arr || jsonb_build_array(v_log_entry);

  IF v_nco_kg > 0 THEN
    v_mats_arr := v_mats_arr || jsonb_build_array(jsonb_build_object(
      'id', 'lam-adh:' || v_order_id || ':' || v_run_id || ':NCO',
      'ledgerSource', 'lamination-adhesive',
      'stage', v_stage,
      'itemName', COALESCE(v_nco_item.item_name, 'NCO Adhesive'),
      'stockItemId', CASE WHEN v_has_nco THEN v_nco_item.id ELSE '' END,
      'netConsumedQtyKg', v_nco_kg,
      'appliedStockQtyKg', CASE WHEN v_has_nco THEN v_nco_kg ELSE 0 END,
      'unit', 'Kg'
    ));
  END IF;
  IF v_oh_kg > 0 THEN
    v_mats_arr := v_mats_arr || jsonb_build_array(jsonb_build_object(
      'id', 'lam-adh:' || v_order_id || ':' || v_run_id || ':OH',
      'ledgerSource', 'lamination-adhesive',
      'stage', v_stage,
      'itemName', COALESCE(v_oh_item.item_name, 'OH Hardener'),
      'stockItemId', CASE WHEN v_has_oh THEN v_oh_item.id ELSE '' END,
      'netConsumedQtyKg', v_oh_kg,
      'appliedStockQtyKg', CASE WHEN v_has_oh THEN v_oh_kg ELSE 0 END,
      'unit', 'Kg'
    ));
  END IF;

  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_children)
  LOOP
    v_out_rolls_arr := v_out_rolls_arr || jsonb_build_array(jsonb_build_object(
      'rollId', v_elem -> 'roll' ->> 'barcode_id',
      'barcodeId', v_elem -> 'roll' ->> 'barcode_id',
      'grossWeightKg', (v_elem -> 'roll' ->> 'gross_weight_kg')::numeric,
      'tareWeightKg', (v_elem -> 'roll' ->> 'tare_weight_kg')::numeric,
      'netWeightKg', (v_elem -> 'roll' ->> 'net_weight_kg')::numeric,
      'availableKg', (v_elem -> 'roll' ->> 'available_weight_kg')::numeric,
      'lengthMeters', (v_elem -> 'roll' ->> 'length_meters')::numeric,
      'rollType', 'SFG',
      'status', 'In Stock (SFG)',
      'stage', v_stage,
      'operator', v_operator,
      'createdAt', pg_catalog.now()::text
    ));
  END LOOP;

  v_extra := v_extra || jsonb_build_object(
    'sfgConsumptions', v_logs_arr,
    'outputRolls', v_out_rolls_arr,
    'createdBalanceRolls', COALESCE(v_extra -> 'createdBalanceRolls', '[]'::jsonb) || v_bal_rows
  );

  UPDATE public.production_records
  SET
    qty_lamination_l1 = CASE WHEN v_pass = 1 THEN ROUND(COALESCE(qty_lamination_l1, 0) + v_out_total_net, 2) ELSE COALESCE(qty_lamination_l1, 0) END,
    qty_second_pass_l2 = CASE WHEN v_pass = 2 THEN ROUND(COALESCE(qty_second_pass_l2, 0) + v_out_total_net, 2) ELSE COALESCE(qty_second_pass_l2, 0) END,
    lamination_meters_l1 = CASE WHEN v_pass = 1 THEN ROUND(COALESCE(lamination_meters_l1, 0) + v_stage_meters, 2) ELSE COALESCE(lamination_meters_l1, 0) END,
    lamination_meters_l2 = CASE WHEN v_pass = 2 THEN ROUND(COALESCE(lamination_meters_l2, 0) + v_stage_meters, 2) ELSE COALESCE(lamination_meters_l2, 0) END,
    lamination_waste_meters_l1 = CASE WHEN v_pass = 1 THEN ROUND(COALESCE(lamination_waste_meters_l1, 0) + v_waste_meters, 2) ELSE COALESCE(lamination_waste_meters_l1, 0) END,
    lamination_waste_meters_l2 = CASE WHEN v_pass = 2 THEN ROUND(COALESCE(lamination_waste_meters_l2, 0) + v_waste_meters, 2) ELSE COALESCE(lamination_waste_meters_l2, 0) END,
    lamination_plain_substrate_wastage_kg = CASE WHEN v_pass = 1 THEN ROUND(COALESCE(lamination_plain_substrate_wastage_kg, 0) + v_waste_plain, 2) ELSE COALESCE(lamination_plain_substrate_wastage_kg, 0) END,
    lamination_plain_substrate_wastage_l2_kg = CASE WHEN v_pass = 2 THEN ROUND(COALESCE(lamination_plain_substrate_wastage_l2_kg, 0) + v_waste_plain, 2) ELSE COALESCE(lamination_plain_substrate_wastage_l2_kg, 0) END,
    laminate_wastage_kg = ROUND(COALESCE(laminate_wastage_kg, 0) + v_waste_lam, 2),
    sfg_consumptions = v_logs_arr,
    materials_list = v_mats_arr,
    output_rolls = v_out_rolls_arr,
    process_logs = v_extra
  WHERE id = v_rec.id;

  v_rec := private.recompute_production_record_lamination_totals(v_rec.id);
  PERFORM private.evaluate_lamination_flags_for_record(v_rec.id);

  RETURN jsonb_build_object(
    'idempotent', false,
    'run', to_jsonb(v_inserted_run),
    'productionRecord', to_jsonb(v_rec),
    'notifications', v_notifications,
    'createdBalanceRolls', v_bal_rows
  );
END;
$$;

REVOKE ALL ON FUNCTION public.post_lamination_run(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_lamination_run(jsonb) TO authenticated;

-- =========================================================================
-- 7. RPC: public.close_lamination_stage(p_payload jsonb) (PRD §6)
-- =========================================================================

CREATE OR REPLACE FUNCTION public.close_lamination_stage(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_order_id text;
  v_order public.orders%ROWTYPE;
  v_spec jsonb := '{}'::jsonb;
  v_reason text;
  v_passes integer;
  v_target_kg numeric;
  v_l1_kg numeric := 0;
  v_l2_kg numeric := 0;
  v_last_kg numeric := 0;
  v_pct numeric := 0;
  v_short boolean := false;
  v_actor_name text;
  v_actor_role text;
  v_close_row public.lamination_stage_closes%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in before closing lamination.' USING ERRCODE = '42501';
  END IF;
  IF NOT private.can_edit_lamination() THEN
    RAISE EXCEPTION 'Your role cannot close lamination jobs.' USING ERRCODE = '42501';
  END IF;

  v_order_id := NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'orderId', p_payload ->> 'order_id', '')), '');
  IF v_order_id IS NULL THEN
    RAISE EXCEPTION 'orderId is required.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_order FROM public.orders WHERE id = v_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % was not found.', v_order_id USING ERRCODE = '22023';
  END IF;

  -- Server derives pass count strictly from order/job-master layers & routing (never trust client laminationPasses)
  v_spec := private.resolve_lamination_job_spec(v_order, NULL, '');
  v_passes := (v_spec ->> 'laminationPasses')::integer;
  IF v_passes = 0 THEN
    RAISE EXCEPTION 'Single-layer or non-lamination jobs cannot be closed in lamination.'
      USING ERRCODE = '22023';
  END IF;

  v_reason := NULLIF(pg_catalog.btrim(COALESCE(p_payload ->> 'shortCloseReason', p_payload ->> 'reason', '')), '');
  v_target_kg := COALESCE(v_order.order_qty_kg, private.json_finite_number(p_payload, 'targetQtyKg'), 0);

  SELECT
    COALESCE(SUM(CASE WHEN r.pass = 1 THEN COALESCE(r.output_net_kg, 0) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN r.pass = 2 THEN COALESCE(r.output_net_kg, 0) ELSE 0 END), 0)
  INTO v_l1_kg, v_l2_kg
  FROM public.lamination_runs r
  WHERE r.order_id = v_order_id
    AND r.status IN ('posted', 'corrected');

  -- Fall back to client-passed SFG totals only if no lamination_runs exist yet
  IF v_l1_kg = 0 AND v_l2_kg = 0 THEN
    SELECT
      COALESCE(SUM(CASE WHEN COALESCE(s.sfg_type, '') ~* 'pass\s*2|\bl2\b' THEN COALESCE(s.total_net_kg, 0) ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN COALESCE(s.sfg_type, '') ~* 'laminat' AND COALESCE(s.sfg_type, '') !~* 'pass\s*2|\bl2\b' THEN COALESCE(s.total_net_kg, 0) ELSE 0 END), 0)
    INTO v_l2_kg, v_l1_kg
    FROM public.sfg_goods s
    WHERE s.order_id = v_order_id;
  END IF;

  v_passes := COALESCE(v_passes, CASE WHEN v_l2_kg > 0 THEN 2 ELSE 1 END);

  IF v_passes >= 2 AND v_l2_kg <= 0 THEN
    RAISE EXCEPTION 'Complete Pass 2 (L2) output before closing this lamination job.'
      USING ERRCODE = '22023';
  END IF;

  v_last_kg := ROUND(CASE WHEN v_passes >= 2 THEN v_l2_kg ELSE v_l1_kg END, 2);
  v_pct := CASE WHEN v_target_kg > 0 THEN ROUND((v_last_kg / v_target_kg) * 100.0, 2) ELSE 0 END;
  v_short := CASE WHEN v_target_kg > 0 THEN v_pct < 90 ELSE v_last_kg <= 0 END;

  IF v_short THEN
    IF NOT private.has_role(ARRAY['Admin', 'Plant Manager', 'Production Manager']) THEN
      RAISE EXCEPTION 'Short close below 90%% requires Admin, Plant Manager, or Production Manager confirmation.'
        USING ERRCODE = '42501';
    END IF;
    IF v_reason IS NULL OR pg_catalog.char_length(v_reason) < 5 THEN
      RAISE EXCEPTION 'A short-close reason (minimum 5 characters) is required below 90%%.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  SELECT full_name, role INTO v_actor_name, v_actor_role
  FROM public.users WHERE auth_user_id = v_uid LIMIT 1;

  INSERT INTO public.lamination_stage_closes (
    order_id, status, last_required_pass, last_pass_output_kg, target_qty_kg,
    completion_pct, is_short_close, short_close_reason,
    closed_by_id, closed_by_name, closed_by_role, closed_at, updated_at
  ) VALUES (
    v_order_id, 'closed', v_passes, v_last_kg, v_target_kg,
    v_pct, v_short, v_reason,
    v_uid, COALESCE(v_actor_name, 'User'), COALESCE(v_actor_role, private.app_role()), pg_catalog.now(), pg_catalog.now()
  )
  ON CONFLICT (order_id) DO UPDATE SET
    status = 'closed',
    last_required_pass = EXCLUDED.last_required_pass,
    last_pass_output_kg = EXCLUDED.last_pass_output_kg,
    target_qty_kg = EXCLUDED.target_qty_kg,
    completion_pct = EXCLUDED.completion_pct,
    is_short_close = EXCLUDED.is_short_close,
    short_close_reason = EXCLUDED.short_close_reason,
    closed_by_id = EXCLUDED.closed_by_id,
    closed_by_name = EXCLUDED.closed_by_name,
    closed_by_role = EXCLUDED.closed_by_role,
    closed_at = pg_catalog.now(),
    updated_at = pg_catalog.now()
  RETURNING * INTO v_close_row;

  BEGIN
    PERFORM public.record_audit_log(
      CASE WHEN v_short THEN 'SHORT_CLOSE' ELSE 'CLOSE' END,
      'Lamination',
      pg_catalog.format('Closed lamination stage for %s (%s%% of %s kg)%s', v_order_id, v_pct, v_target_kg, CASE WHEN v_short THEN ' — Reason: ' || COALESCE(v_reason, '') ELSE '' END),
      v_order_id
    );
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN to_jsonb(v_close_row);
END;
$$;

REVOKE ALL ON FUNCTION public.close_lamination_stage(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_lamination_stage(jsonb) TO authenticated;
