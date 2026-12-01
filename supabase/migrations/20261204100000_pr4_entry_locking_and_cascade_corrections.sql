-- PR-4: Lock saved entries against non-Admin rewrites, provide Admin-only
-- preview & atomic downstream cascade corrections from Production Records,
-- and record field-level old -> new values (who, when, reason) in both
-- production_record_corrections and audit_logs.
--
-- Pure schema/function/trigger migration. Never touches supabase/manual/.

CREATE SCHEMA IF NOT EXISTS private;

-- =========================================================================
-- 1. STRUCTURED CORRECTION AUDIT TABLE
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.production_record_corrections (
  id text PRIMARY KEY,
  production_record_id text NOT NULL REFERENCES public.production_records(id) ON DELETE CASCADE,
  order_id text,
  job_code text,
  job_name text,
  reason text NOT NULL,
  changes jsonb NOT NULL DEFAULT '[]'::jsonb,
  downstream_changes jsonb NOT NULL DEFAULT '[]'::jsonb,
  corrected_by_id uuid,
  corrected_by_name text NOT NULL,
  corrected_by_role text,
  corrected_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_production_record_corrections_rec_at
  ON public.production_record_corrections (production_record_id, corrected_at DESC);

ALTER TABLE public.production_record_corrections ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.production_record_corrections FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.production_record_corrections TO authenticated;

DROP POLICY IF EXISTS production_record_corrections_select_authorized ON public.production_record_corrections;
CREATE POLICY production_record_corrections_select_authorized
  ON public.production_record_corrections
  FOR SELECT
  TO authenticated
  USING (private.has_role(ARRAY['Admin', 'Plant Manager', 'Production Manager']));

-- =========================================================================
-- 2. HELPERS
-- =========================================================================

CREATE OR REPLACE FUNCTION private.pr4_is_admin()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM public.users u
    WHERE u.auth_user_id = v_uid
      AND (
        u.role = 'Admin'
        OR 'Admin' = ANY(COALESCE(u.assigned_roles, ARRAY[]::text[]))
      )
  );
END;
$$;

CREATE OR REPLACE FUNCTION private.pr4_num(p_raw text)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_clean text;
BEGIN
  IF p_raw IS NULL THEN
    RETURN NULL;
  END IF;
  v_clean := pg_catalog.btrim(p_raw);
  IF v_clean = '' OR pg_catalog.lower(v_clean) IN ('null', 'nan', 'undefined', 'n/a', 'na', '-') THEN
    RETURN NULL;
  END IF;
  RETURN v_clean::numeric;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.pr4_json_num(p_obj jsonb, p_key text)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF p_obj IS NULL OR jsonb_typeof(p_obj) IS DISTINCT FROM 'object' OR NOT (p_obj ? p_key) THEN
    RETURN NULL;
  END IF;
  RETURN private.pr4_num(p_obj ->> p_key);
END;
$$;

CREATE OR REPLACE FUNCTION private.pr4_round2(p_val numeric)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN p_val IS NULL THEN NULL ELSE round(p_val, 2) END;
$$;

CREATE OR REPLACE FUNCTION private.pr4_round3(p_val numeric)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN p_val IS NULL THEN NULL ELSE round(p_val, 3) END;
$$;

-- Strip volatile approval keys before comparing process_logs during Admin approval
CREATE OR REPLACE FUNCTION private.pr4_strip_approval_json(p_logs jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT COALESCE(p_logs, '{}'::jsonb) - 'approvedBy' - 'approvalDate' - 'status';
$$;

-- Verify every previously recorded consumption log still exists unchanged in NEW
CREATE OR REPLACE FUNCTION private.pr4_logs_preserved(p_old jsonb, p_new jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_old_elem jsonb;
  v_old_id text;
  v_matched jsonb;
BEGIN
  IF p_old IS NULL OR jsonb_typeof(p_old) IS DISTINCT FROM 'array' OR jsonb_array_length(p_old) = 0 THEN
    RETURN true;
  END IF;
  IF p_new IS NULL OR jsonb_typeof(p_new) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  IF jsonb_array_length(p_new) < jsonb_array_length(p_old) THEN
    RETURN false;
  END IF;
  FOR v_old_elem IN SELECT value FROM jsonb_array_elements(p_old)
  LOOP
    v_old_id := NULLIF(btrim(COALESCE(v_old_elem ->> 'id', '')), '');
    IF v_old_id IS NULL THEN
      CONTINUE;
    END IF;
    SELECT value INTO v_matched
    FROM jsonb_array_elements(p_new)
    WHERE NULLIF(btrim(COALESCE(value ->> 'id', '')), '') = v_old_id
    LIMIT 1;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    IF private.pr4_num(v_matched ->> 'consumedKg') IS DISTINCT FROM private.pr4_num(v_old_elem ->> 'consumedKg')
       OR private.pr4_num(v_matched ->> 'stageMeters') IS DISTINCT FROM private.pr4_num(v_old_elem ->> 'stageMeters')
       OR private.pr4_num(v_matched ->> 'wasteMeters') IS DISTINCT FROM private.pr4_num(v_old_elem ->> 'wasteMeters')
       OR COALESCE(v_matched ->> 'targetProcess', '') IS DISTINCT FROM COALESCE(v_old_elem ->> 'targetProcess', '')
    THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;

-- Verify previously recorded input rolls remain unchanged in NEW
CREATE OR REPLACE FUNCTION private.pr4_input_rolls_preserved(p_old jsonb, p_new jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_old_elem jsonb;
  v_code text;
  v_matched jsonb;
BEGIN
  IF p_old IS NULL OR jsonb_typeof(p_old) IS DISTINCT FROM 'array' OR jsonb_array_length(p_old) = 0 THEN
    RETURN true;
  END IF;
  IF p_new IS NULL OR jsonb_typeof(p_new) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  IF jsonb_array_length(p_new) < jsonb_array_length(p_old) THEN
    RETURN false;
  END IF;
  FOR v_old_elem IN SELECT value FROM jsonb_array_elements(p_old)
  LOOP
    v_code := lower(btrim(COALESCE(v_old_elem ->> 'barcodeId', v_old_elem ->> 'barcode', '')));
    IF v_code = '' THEN
      CONTINUE;
    END IF;
    SELECT value INTO v_matched
    FROM jsonb_array_elements(p_new)
    WHERE lower(btrim(COALESCE(value ->> 'barcodeId', value ->> 'barcode', ''))) = v_code
    LIMIT 1;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    IF COALESCE(private.pr4_json_num(v_matched, 'consumedWeightKg'), private.pr4_json_num(v_matched, 'consumedKg'))
         IS DISTINCT FROM COALESCE(private.pr4_json_num(v_old_elem, 'consumedWeightKg'), private.pr4_json_num(v_old_elem, 'consumedKg'))
       OR private.pr4_json_num(v_matched, 'metersRun') IS DISTINCT FROM private.pr4_json_num(v_old_elem, 'metersRun')
    THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;

-- =========================================================================
-- 3. ENTRY LOCKING TRIGGERS (production_records & sfg_goods)
-- =========================================================================

CREATE OR REPLACE FUNCTION private.pr4_enforce_production_record_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_is_admin boolean;
  v_old_logs jsonb;
  v_new_logs jsonb;
  v_old_batches jsonb;
  v_new_batches jsonb;
  v_old_rolls jsonb;
  v_new_rolls jsonb;
  v_added_log boolean := false;
  v_added_batch boolean := false;
  v_added_input boolean := false;
  v_added_dispatch boolean := false;
  v_only_approval boolean := false;
BEGIN
  -- SECURITY DEFINER RPCs (apply_production_record_correction, revert_sfg_consumption)
  -- execute as the function owner, not 'authenticated'/'anon'.
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_is_admin := private.pr4_is_admin();

  IF TG_OP = 'DELETE' THEN
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'Saved production entries are locked and cannot be deleted. Ask an Admin to correct the entry.'
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  -- Admin clicking "Approve Production Record" without altering recorded figures
  IF v_is_admin
     AND OLD.order_id IS NOT DISTINCT FROM NEW.order_id
     AND OLD.job_name IS NOT DISTINCT FROM NEW.job_name
     AND OLD.gross_production_kg IS NOT DISTINCT FROM NEW.gross_production_kg
     AND OLD.net_usable_kg IS NOT DISTINCT FROM NEW.net_usable_kg
     AND OLD.total_wastage_kg IS NOT DISTINCT FROM NEW.total_wastage_kg
     AND OLD.wastage_percentage IS NOT DISTINCT FROM NEW.wastage_percentage
     AND OLD.qty_printing IS NOT DISTINCT FROM NEW.qty_printing
     AND OLD.qty_first_pass_l1 IS NOT DISTINCT FROM NEW.qty_first_pass_l1
     AND OLD.qty_lamination_l1 IS NOT DISTINCT FROM NEW.qty_lamination_l1
     AND OLD.qty_second_pass_l2 IS NOT DISTINCT FROM NEW.qty_second_pass_l2
     AND OLD.qty_slitting IS NOT DISTINCT FROM NEW.qty_slitting
     AND OLD.qty_pouching IS NOT DISTINCT FROM NEW.qty_pouching
     AND OLD.qty_pouching_pcs IS NOT DISTINCT FROM NEW.qty_pouching_pcs
     AND OLD.qty_dispatch IS NOT DISTINCT FROM NEW.qty_dispatch
     AND OLD.actual_meters_printed IS NOT DISTINCT FROM NEW.actual_meters_printed
     AND OLD.lamination_meters_l1 IS NOT DISTINCT FROM NEW.lamination_meters_l1
     AND OLD.lamination_meters_l2 IS NOT DISTINCT FROM NEW.lamination_meters_l2
     AND OLD.slitting_meters IS NOT DISTINCT FROM NEW.slitting_meters
     AND OLD.pouching_meters IS NOT DISTINCT FROM NEW.pouching_meters
     AND OLD.printing_waste_meters IS NOT DISTINCT FROM NEW.printing_waste_meters
     AND OLD.lamination_waste_meters_l1 IS NOT DISTINCT FROM NEW.lamination_waste_meters_l1
     AND OLD.lamination_waste_meters_l2 IS NOT DISTINCT FROM NEW.lamination_waste_meters_l2
     AND OLD.slitting_waste_meters IS NOT DISTINCT FROM NEW.slitting_waste_meters
     AND OLD.pouching_waste_meters IS NOT DISTINCT FROM NEW.pouching_waste_meters
     AND OLD.printing_plain_setting_wastage_kg IS NOT DISTINCT FROM NEW.printing_plain_setting_wastage_kg
     AND OLD.printing_wastage_kg IS NOT DISTINCT FROM NEW.printing_wastage_kg
     AND OLD.lamination_plain_substrate_wastage_kg IS NOT DISTINCT FROM NEW.lamination_plain_substrate_wastage_kg
     AND OLD.lamination_plain_substrate_wastage_l2_kg IS NOT DISTINCT FROM NEW.lamination_plain_substrate_wastage_l2_kg
     AND OLD.printed_wastage_kg IS NOT DISTINCT FROM NEW.printed_wastage_kg
     AND OLD.laminate_wastage_kg IS NOT DISTINCT FROM NEW.laminate_wastage_kg
     AND OLD.trim_wastage_kg IS NOT DISTINCT FROM NEW.trim_wastage_kg
     AND OLD.pouching_scrap_kg IS NOT DISTINCT FROM NEW.pouching_scrap_kg
     AND OLD.adhesive_consumed_l1_kg IS NOT DISTINCT FROM NEW.adhesive_consumed_l1_kg
     AND OLD.adhesive_consumed_l2_kg IS NOT DISTINCT FROM NEW.adhesive_consumed_l2_kg
     AND OLD.paper_core_consumed_kg IS NOT DISTINCT FROM NEW.paper_core_consumed_kg
     AND OLD.zipper_consumed_kg IS NOT DISTINCT FROM NEW.zipper_consumed_kg
     AND OLD.actual_ink_gsm IS NOT DISTINCT FROM NEW.actual_ink_gsm
     AND OLD.actual_adhesive_gsm IS NOT DISTINCT FROM NEW.actual_adhesive_gsm
     AND OLD.actual_adhesive_gsm_l2 IS NOT DISTINCT FROM NEW.actual_adhesive_gsm_l2
     AND OLD.materials_list IS NOT DISTINCT FROM NEW.materials_list
     AND OLD.input_rolls_list IS NOT DISTINCT FROM NEW.input_rolls_list
     AND OLD.output_rolls IS NOT DISTINCT FROM NEW.output_rolls
     AND OLD.rolls_breakdown IS NOT DISTINCT FROM NEW.rolls_breakdown
     AND OLD.sfg_consumptions IS NOT DISTINCT FROM NEW.sfg_consumptions
     AND private.pr4_strip_approval_json(OLD.process_logs) IS NOT DISTINCT FROM private.pr4_strip_approval_json(NEW.process_logs)
  THEN
    RETURN NEW;
  END IF;

  v_old_logs := COALESCE(OLD.sfg_consumptions, OLD.process_logs -> 'sfgConsumptions', '[]'::jsonb);
  v_new_logs := COALESCE(NEW.sfg_consumptions, NEW.process_logs -> 'sfgConsumptions', '[]'::jsonb);
  IF jsonb_typeof(v_old_logs) IS DISTINCT FROM 'array' THEN v_old_logs := '[]'::jsonb; END IF;
  IF jsonb_typeof(v_new_logs) IS DISTINCT FROM 'array' THEN v_new_logs := '[]'::jsonb; END IF;

  v_old_batches := COALESCE(OLD.process_logs -> 'sfgFgBatches', '[]'::jsonb);
  v_new_batches := COALESCE(NEW.process_logs -> 'sfgFgBatches', '[]'::jsonb);
  IF jsonb_typeof(v_old_batches) IS DISTINCT FROM 'array' THEN v_old_batches := '[]'::jsonb; END IF;
  IF jsonb_typeof(v_new_batches) IS DISTINCT FROM 'array' THEN v_new_batches := '[]'::jsonb; END IF;

  v_old_rolls := COALESCE(OLD.input_rolls_list, '[]'::jsonb);
  v_new_rolls := COALESCE(NEW.input_rolls_list, '[]'::jsonb);
  IF jsonb_typeof(v_old_rolls) IS DISTINCT FROM 'array' THEN v_old_rolls := '[]'::jsonb; END IF;
  IF jsonb_typeof(v_new_rolls) IS DISTINCT FROM 'array' THEN v_new_rolls := '[]'::jsonb; END IF;

  -- Never allow direct modification/deletion of already-saved consumption logs or input rolls
  IF NOT private.pr4_logs_preserved(v_old_logs, v_new_logs) THEN
    RAISE EXCEPTION 'Saved consumption log entries are locked. Ask an Admin to correct or revert them.'
      USING ERRCODE = '42501';
  END IF;
  IF NOT private.pr4_input_rolls_preserved(v_old_rolls, v_new_rolls) THEN
    RAISE EXCEPTION 'Saved input roll entries are locked. An Admin must use Correct Entry to update them.'
      USING ERRCODE = '42501';
  END IF;

  v_added_log := jsonb_array_length(v_new_logs) > jsonb_array_length(v_old_logs);
  v_added_batch := jsonb_array_length(v_new_batches) > jsonb_array_length(v_old_batches);
  v_added_input := jsonb_array_length(v_new_rolls) > jsonb_array_length(v_old_rolls);
  v_added_dispatch := COALESCE(NEW.qty_dispatch, 0) > COALESCE(OLD.qty_dispatch, 0)
    OR (COALESCE(OLD.process_logs -> 'dispatchHistory', '[]'::jsonb) IS DISTINCT FROM COALESCE(NEW.process_logs -> 'dispatchHistory', '[]'::jsonb)
        AND jsonb_array_length(COALESCE(NEW.process_logs -> 'dispatchHistory', '[]'::jsonb)) > jsonb_array_length(COALESCE(OLD.process_logs -> 'dispatchHistory', '[]'::jsonb)));

  -- Once saved, no scalar stage qty / wastage / meters / GSM may be lowered or cleared directly
  IF (OLD.qty_first_pass_l1 IS NOT NULL AND OLD.qty_first_pass_l1 > 0 AND COALESCE(NEW.qty_first_pass_l1, 0) < OLD.qty_first_pass_l1)
     OR (OLD.qty_lamination_l1 IS NOT NULL AND OLD.qty_lamination_l1 > 0 AND COALESCE(NEW.qty_lamination_l1, 0) < OLD.qty_lamination_l1)
     OR (OLD.qty_second_pass_l2 IS NOT NULL AND OLD.qty_second_pass_l2 > 0 AND COALESCE(NEW.qty_second_pass_l2, 0) < OLD.qty_second_pass_l2)
     OR (OLD.qty_slitting IS NOT NULL AND OLD.qty_slitting > 0 AND COALESCE(NEW.qty_slitting, 0) < OLD.qty_slitting)
     OR (OLD.qty_pouching IS NOT NULL AND OLD.qty_pouching > 0 AND COALESCE(NEW.qty_pouching, 0) < OLD.qty_pouching)
     OR (OLD.qty_dispatch IS NOT NULL AND OLD.qty_dispatch > 0 AND COALESCE(NEW.qty_dispatch, 0) < OLD.qty_dispatch)
     OR (OLD.actual_meters_printed IS NOT NULL AND OLD.actual_meters_printed > 0 AND COALESCE(NEW.actual_meters_printed, 0) < OLD.actual_meters_printed)
     OR (OLD.lamination_meters_l1 IS NOT NULL AND OLD.lamination_meters_l1 > 0 AND COALESCE(NEW.lamination_meters_l1, 0) < OLD.lamination_meters_l1)
     OR (OLD.lamination_meters_l2 IS NOT NULL AND OLD.lamination_meters_l2 > 0 AND COALESCE(NEW.lamination_meters_l2, 0) < OLD.lamination_meters_l2)
     OR (OLD.slitting_meters IS NOT NULL AND OLD.slitting_meters > 0 AND COALESCE(NEW.slitting_meters, 0) < OLD.slitting_meters)
     OR (OLD.pouching_meters IS NOT NULL AND OLD.pouching_meters > 0 AND COALESCE(NEW.pouching_meters, 0) < OLD.pouching_meters)
     OR (OLD.total_wastage_kg IS NOT NULL AND OLD.total_wastage_kg > 0 AND COALESCE(NEW.total_wastage_kg, 0) < OLD.total_wastage_kg)
  THEN
    RAISE EXCEPTION 'Saved production entries are locked. An Admin must use Correct Entry from Production Records to adjust figures.'
      USING ERRCODE = '42501';
  END IF;

  -- If no additive floor step occurred (new consumption log, new batch, new input roll, or new dispatch),
  -- block direct overwrites of already-saved metrics, waste, meters, GSM, or materials.
  IF NOT (v_added_log OR v_added_batch OR v_added_input OR v_added_dispatch) THEN
    IF OLD.qty_printing IS DISTINCT FROM NEW.qty_printing
       OR OLD.qty_first_pass_l1 IS DISTINCT FROM NEW.qty_first_pass_l1
       OR OLD.qty_lamination_l1 IS DISTINCT FROM NEW.qty_lamination_l1
       OR OLD.qty_second_pass_l2 IS DISTINCT FROM NEW.qty_second_pass_l2
       OR OLD.qty_slitting IS DISTINCT FROM NEW.qty_slitting
       OR OLD.qty_pouching IS DISTINCT FROM NEW.qty_pouching
       OR OLD.qty_pouching_pcs IS DISTINCT FROM NEW.qty_pouching_pcs
       OR OLD.qty_dispatch IS DISTINCT FROM NEW.qty_dispatch
       OR OLD.actual_meters_printed IS DISTINCT FROM NEW.actual_meters_printed
       OR OLD.lamination_meters_l1 IS DISTINCT FROM NEW.lamination_meters_l1
       OR OLD.lamination_meters_l2 IS DISTINCT FROM NEW.lamination_meters_l2
       OR OLD.slitting_meters IS DISTINCT FROM NEW.slitting_meters
       OR OLD.pouching_meters IS DISTINCT FROM NEW.pouching_meters
       OR OLD.printing_waste_meters IS DISTINCT FROM NEW.printing_waste_meters
       OR OLD.lamination_waste_meters_l1 IS DISTINCT FROM NEW.lamination_waste_meters_l1
       OR OLD.lamination_waste_meters_l2 IS DISTINCT FROM NEW.lamination_waste_meters_l2
       OR OLD.slitting_waste_meters IS DISTINCT FROM NEW.slitting_waste_meters
       OR OLD.pouching_waste_meters IS DISTINCT FROM NEW.pouching_waste_meters
       OR OLD.printing_plain_setting_wastage_kg IS DISTINCT FROM NEW.printing_plain_setting_wastage_kg
       OR OLD.printing_wastage_kg IS DISTINCT FROM NEW.printing_wastage_kg
       OR OLD.lamination_plain_substrate_wastage_kg IS DISTINCT FROM NEW.lamination_plain_substrate_wastage_kg
       OR OLD.lamination_plain_substrate_wastage_l2_kg IS DISTINCT FROM NEW.lamination_plain_substrate_wastage_l2_kg
       OR OLD.printed_wastage_kg IS DISTINCT FROM NEW.printed_wastage_kg
       OR OLD.laminate_wastage_kg IS DISTINCT FROM NEW.laminate_wastage_kg
       OR OLD.trim_wastage_kg IS DISTINCT FROM NEW.trim_wastage_kg
       OR OLD.pouching_scrap_kg IS DISTINCT FROM NEW.pouching_scrap_kg
       OR OLD.total_wastage_kg IS DISTINCT FROM NEW.total_wastage_kg
       OR OLD.net_usable_kg IS DISTINCT FROM NEW.net_usable_kg
       OR OLD.gross_production_kg IS DISTINCT FROM NEW.gross_production_kg
       OR OLD.actual_ink_gsm IS DISTINCT FROM NEW.actual_ink_gsm
       OR OLD.actual_adhesive_gsm IS DISTINCT FROM NEW.actual_adhesive_gsm
       OR OLD.actual_adhesive_gsm_l2 IS DISTINCT FROM NEW.actual_adhesive_gsm_l2
       OR OLD.materials_list IS DISTINCT FROM NEW.materials_list
       OR OLD.output_rolls IS DISTINCT FROM NEW.output_rolls
       OR OLD.rolls_breakdown IS DISTINCT FROM NEW.rolls_breakdown
       OR (OLD.status = 'Approved by Admin' AND OLD.status IS DISTINCT FROM NEW.status)
    THEN
      RAISE EXCEPTION 'Saved production entries are locked. An Admin must use Correct Entry from Production Records to edit saved values.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS production_records_pr4_entry_lock ON public.production_records;
CREATE TRIGGER production_records_pr4_entry_lock
  BEFORE UPDATE OR DELETE ON public.production_records
  FOR EACH ROW
  EXECUTE FUNCTION private.pr4_enforce_production_record_lock();

-- Lock saved sfg_goods entries against direct edits once saved (consumption updates stay allowed)
CREATE OR REPLACE FUNCTION private.pr4_enforce_sfg_goods_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_consuming boolean;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF NOT private.pr4_is_admin() THEN
      RAISE EXCEPTION 'Saved SFG/FG stock entries are locked and cannot be deleted.'
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.sfg_batch_code IS DISTINCT FROM NEW.sfg_batch_code
     OR OLD.sfg_type IS DISTINCT FROM NEW.sfg_type
     OR OLD.film_type IS DISTINCT FROM NEW.film_type
     OR COALESCE(OLD.micron, 0) IS DISTINCT FROM COALESCE(NEW.micron, 0)
     OR COALESCE(OLD.width_mm, 0) IS DISTINCT FROM COALESCE(NEW.width_mm, 0)
     OR COALESCE(NEW.total_net_kg, 0) < COALESCE(OLD.total_net_kg, 0)
     OR COALESCE(NEW.total_gross_kg, 0) < COALESCE(OLD.total_gross_kg, 0)
     OR COALESCE(NEW.total_meters, 0) < COALESCE(OLD.total_meters, 0)
  THEN
    RAISE EXCEPTION 'Saved SFG/FG batch measurements are locked. An Admin must correct them from Production Records.'
      USING ERRCODE = '42501';
  END IF;

  -- If total_net_kg or total_meters increased on a non-Printed-Lot batch, reject direct overwrite
  v_consuming := COALESCE(NEW.consumed_kg, 0) > COALESCE(OLD.consumed_kg, 0)
    OR OLD.consumption_history IS DISTINCT FROM NEW.consumption_history;
  IF (COALESCE(NEW.total_net_kg, 0) IS DISTINCT FROM COALESCE(OLD.total_net_kg, 0)
      OR COALESCE(NEW.total_meters, 0) IS DISTINCT FROM COALESCE(OLD.total_meters, 0))
     AND NOT (OLD.sfg_type = 'Printed Rolls' AND COALESCE(NEW.total_net_kg, 0) > COALESCE(OLD.total_net_kg, 0))
     AND NOT v_consuming
  THEN
    RAISE EXCEPTION 'Saved SFG/FG batch weights and meters are locked. An Admin must use Correct Entry from Production Records.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sfg_goods_pr4_entry_lock ON public.sfg_goods;
CREATE TRIGGER sfg_goods_pr4_entry_lock
  BEFORE UPDATE OR DELETE ON public.sfg_goods
  FOR EACH ROW
  EXECUTE FUNCTION private.pr4_enforce_sfg_goods_lock();

-- =========================================================================
-- 4. ADMIN CASCADE CORRECTION (PREVIEW & ATOMIC APPLY + AUDIT LOG)
-- =========================================================================

CREATE OR REPLACE FUNCTION private.pr4_correct_production_record(
  p_record_id text,
  p_patch jsonb,
  p_reason text,
  p_apply boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_variable
DECLARE
  v_uid uuid := auth.uid();
  v_actor_name text := 'Admin';
  v_actor_role text := 'Admin';
  v_rec public.production_records%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_has_order boolean := false;
  v_blocks text[] := ARRAY[]::text[];
  v_field_changes jsonb := '[]'::jsonb;
  v_derived_changes jsonb := '[]'::jsonb;
  v_roll_changes jsonb := '[]'::jsonb;
  v_downstream jsonb := '[]'::jsonb;
  v_process jsonb;
  v_input_rolls jsonb;
  v_output_rolls jsonb;
  v_materials jsonb;
  v_order_details jsonb;
  v_order_inputs jsonb;
  v_patch jsonb := COALESCE(p_patch, '{}'::jsonb);
  v_reason text := btrim(COALESCE(p_reason, ''));

  -- Working scalar fields (initialized from existing record)
  v_qty_print numeric;
  v_qty_l1 numeric;
  v_qty_l2 numeric;
  v_qty_slit numeric;
  v_qty_pouch numeric;
  v_qty_pouch_pcs numeric;
  v_qty_dispatch numeric;
  v_m_print numeric;
  v_m_l1 numeric;
  v_m_l2 numeric;
  v_m_slit numeric;
  v_m_pouch numeric;
  v_wm_print numeric;
  v_wm_l1 numeric;
  v_wm_l2 numeric;
  v_wm_slit numeric;
  v_wm_pouch numeric;
  v_w_print_plain numeric;
  v_w_print numeric;
  v_w_lam_plain_l1 numeric;
  v_w_lam_plain_l2 numeric;
  v_w_printed numeric;
  v_w_laminate numeric;
  v_w_trim numeric;
  v_w_pouch numeric;
  v_adh_l1 numeric;
  v_adh_l2 numeric;
  v_core_kg numeric;
  v_zip_kg numeric;
  v_zip_m numeric;
  v_ink_gsm numeric;
  v_adh_gsm_l1 numeric;
  v_adh_gsm_l2 numeric;
  v_notes text;

  -- Old vs new derived totals
  v_old_total_waste numeric;
  v_new_total_waste numeric;
  v_old_net numeric;
  v_new_net numeric;
  v_old_gross numeric;
  v_new_gross numeric;
  v_old_waste_pct numeric;
  v_new_waste_pct numeric;
  v_new_dispatch_waste_pct numeric;
  v_extra_slit_setting numeric := 0;
  v_extra_excess_film numeric := 0;

  -- Spec map loop record
  v_spec record;
  v_old_num numeric;
  v_new_num numeric;

  -- Roll correction iteration vars
  v_rc jsonb;
  v_code text;
  v_code_key text;
  v_found_idx integer;
  v_old_roll jsonb;
  v_new_roll jsonb;
  v_init_kg numeric;
  v_old_cons_kg numeric;
  v_new_cons_kg numeric;
  v_new_bal_kg numeric;
  v_old_m_run numeric;
  v_new_m_run numeric;
  v_len_before numeric;
  v_new_bal_m numeric;
  v_old_bal_m numeric;
  v_bal_code text;
  v_bal_roll public.inventory_rolls%ROWTYPE;
  v_mat_idx integer;
  v_mat jsonb;
  v_mat_rate numeric;
  v_old_out_wt numeric;
  v_new_out_wt numeric;
  v_old_out_m numeric;
  v_new_out_m numeric;
  v_inv_roll public.inventory_rolls%ROWTYPE;
  v_roll_delta numeric;
  v_new_avail numeric;

  -- Downstream SFG batch & scrap vars
  v_sfg public.sfg_goods%ROWTYPE;
  v_stage_delta numeric;
  v_sfg_old_net numeric;
  v_sfg_new_net numeric;
  v_sfg_old_m numeric;
  v_sfg_new_m numeric;
  v_sfg_new_avail numeric;
  v_sfg_new_status text;
  v_sfg_notes jsonb;
  v_printing_sfg_count integer := 0;
  v_l1_sfg_count integer := 0;
  v_l2_sfg_count integer := 0;
  v_slit_sfg_count integer := 0;
  v_pouch_sfg_count integer := 0;

  v_scrap_row record;
  v_scrap_id text;
  v_scrap_old numeric;
  v_scrap_new numeric;
  v_scrap_payload jsonb;
  v_existing_scrap jsonb;
  v_scrap_rate numeric;

  v_corr_id text;
  v_audit_details text;
  v_change_texts text[] := ARRAY[]::text[];
  v_flags_row record;
  v_at timestamptz := pg_catalog.now();
  v_print_changed boolean := false;
  v_ledger_roll_touched boolean := false;
BEGIN
  IF v_uid IS NULL OR NOT private.pr4_is_admin() THEN
    RAISE EXCEPTION 'Only Admin can preview or apply corrections to saved production entries.'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(NULLIF(btrim(u.full_name), ''), NULLIF(btrim(u.username), ''), 'Admin'),
         COALESCE(NULLIF(btrim(u.role), ''), 'Admin')
    INTO v_actor_name, v_actor_role
  FROM public.users u
  WHERE u.auth_user_id = v_uid
  LIMIT 1;

  SELECT * INTO v_rec
  FROM public.production_records
  WHERE id = p_record_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production record "%" was not found.', COALESCE(p_record_id, '')
      USING ERRCODE = '22023';
  END IF;

  IF NULLIF(btrim(COALESCE(v_rec.order_id, '')), '') IS NOT NULL THEN
    SELECT * INTO v_order
    FROM public.orders
    WHERE id = v_rec.order_id
    FOR UPDATE;
    v_has_order := FOUND;
  END IF;

  IF p_apply AND v_reason = '' THEN
    RAISE EXCEPTION 'Please enter a reason describing why this correction is being made.'
      USING ERRCODE = '22023';
  END IF;

  v_process := COALESCE(v_rec.process_logs, '{}'::jsonb);
  IF jsonb_typeof(v_process) IS DISTINCT FROM 'object' THEN
    v_process := '{}'::jsonb;
  END IF;

  v_input_rolls := COALESCE(v_rec.input_rolls_list, v_process -> 'inputRollsList', '[]'::jsonb);
  IF jsonb_typeof(v_input_rolls) IS DISTINCT FROM 'array' THEN v_input_rolls := '[]'::jsonb; END IF;

  v_output_rolls := COALESCE(v_rec.output_rolls, v_process -> 'outputRolls', v_rec.rolls_breakdown, '[]'::jsonb);
  IF jsonb_typeof(v_output_rolls) IS DISTINCT FROM 'array' THEN v_output_rolls := '[]'::jsonb; END IF;

  v_materials := COALESCE(v_rec.materials_list, v_process -> 'materialsList', '[]'::jsonb);
  IF jsonb_typeof(v_materials) IS DISTINCT FROM 'array' THEN v_materials := '[]'::jsonb; END IF;

  v_order_details := CASE WHEN v_has_order THEN COALESCE(v_order.job_details, '{}'::jsonb) ELSE '{}'::jsonb END;
  v_order_inputs := COALESCE(v_order_details -> 'inputRollsList', '[]'::jsonb);
  IF jsonb_typeof(v_order_inputs) IS DISTINCT FROM 'array' THEN v_order_inputs := '[]'::jsonb; END IF;

  -- Initialize scalars
  v_qty_print := COALESCE(v_rec.qty_first_pass_l1, v_rec.qty_printing, 0);
  v_qty_l1 := COALESCE(v_rec.qty_lamination_l1, 0);
  v_qty_l2 := COALESCE(v_rec.qty_second_pass_l2, 0);
  v_qty_slit := COALESCE(v_rec.qty_slitting, 0);
  v_qty_pouch := COALESCE(v_rec.qty_pouching, 0);
  v_qty_pouch_pcs := v_rec.qty_pouching_pcs;
  v_qty_dispatch := COALESCE(v_rec.qty_dispatch, 0);

  v_m_print := COALESCE(v_rec.actual_meters_printed, private.pr4_json_num(v_process, 'actualMetersPrinted'));
  v_m_l1 := COALESCE(v_rec.lamination_meters_l1, private.pr4_json_num(v_process, 'laminationMetersL1'));
  v_m_l2 := COALESCE(v_rec.lamination_meters_l2, private.pr4_json_num(v_process, 'laminationMetersL2'));
  v_m_slit := COALESCE(v_rec.slitting_meters, private.pr4_json_num(v_process, 'slittingMeters'));
  v_m_pouch := COALESCE(v_rec.pouching_meters, private.pr4_json_num(v_process, 'pouchingMeters'));

  v_wm_print := COALESCE(v_rec.printing_waste_meters, private.pr4_json_num(v_process, 'printingWasteMeters'));
  v_wm_l1 := COALESCE(v_rec.lamination_waste_meters_l1, private.pr4_json_num(v_process, 'laminationWasteMetersL1'));
  v_wm_l2 := COALESCE(v_rec.lamination_waste_meters_l2, private.pr4_json_num(v_process, 'laminationWasteMetersL2'));
  v_wm_slit := COALESCE(v_rec.slitting_waste_meters, private.pr4_json_num(v_process, 'slittingWasteMeters'));
  v_wm_pouch := COALESCE(v_rec.pouching_waste_meters, private.pr4_json_num(v_process, 'pouchingWasteMeters'));

  v_w_print_plain := COALESCE(v_rec.printing_plain_setting_wastage_kg, 0);
  v_w_print := COALESCE(v_rec.printing_wastage_kg, 0);
  v_w_lam_plain_l1 := COALESCE(v_rec.lamination_plain_substrate_wastage_kg, 0);
  v_w_lam_plain_l2 := COALESCE(v_rec.lamination_plain_substrate_wastage_l2_kg, 0);
  v_w_printed := COALESCE(v_rec.printed_wastage_kg, 0);
  v_w_laminate := COALESCE(v_rec.laminate_wastage_kg, 0);
  v_w_trim := COALESCE(v_rec.trim_wastage_kg, 0);
  v_w_pouch := COALESCE(v_rec.pouching_scrap_kg, 0);

  v_adh_l1 := COALESCE(v_rec.adhesive_consumed_l1_kg, 0);
  v_adh_l2 := COALESCE(v_rec.adhesive_consumed_l2_kg, 0);
  v_core_kg := COALESCE(v_rec.paper_core_consumed_kg, 0);
  v_zip_kg := COALESCE(v_rec.zipper_consumed_kg, 0);
  v_zip_m := v_rec.zipper_consumed_m;

  v_ink_gsm := v_rec.actual_ink_gsm;
  v_adh_gsm_l1 := v_rec.actual_adhesive_gsm;
  v_adh_gsm_l2 := COALESCE(v_rec.actual_adhesive_gsm_l2, private.pr4_json_num(v_process, 'actualAdhesiveGsmL2'));
  v_notes := COALESCE(v_rec.notes, '');

  v_extra_slit_setting := COALESCE(private.pr4_json_num(v_process, 'slittingSettingWastageKg'), 0);
  v_extra_excess_film := COALESCE(private.pr4_json_num(v_process, 'excessFilmWastageKg'), 0);

  v_old_total_waste := COALESCE(v_rec.total_wastage_kg, 0);
  v_old_net := COALESCE(v_rec.net_usable_kg, 0);
  v_old_gross := COALESCE(v_rec.gross_production_kg, 0);
  v_old_waste_pct := COALESCE(v_rec.wastage_percentage, 0);

  -- Evaluate scalar patch entries cleanly
  FOR v_spec IN
    SELECT * FROM (VALUES
      ('qtyFirstPassL1', 'Printing Output (kg)', false),
      ('actualMetersPrinted', 'Actual Meters Printed (m)', true),
      ('printingWasteMeters', 'Printing Waste Meters (m)', false),
      ('printingPlainSettingWastageKg', 'Printing Plain Setting Wastage (kg)', false),
      ('printingWastageKg', 'Printing Wastage (kg)', false),
      ('printedWastageKg', 'Printed Wastage (kg)', false),
      ('actualInkGsm', 'Actual Ink GSM (g/m²)', false),
      ('qtyLaminationL1', 'Lamination L1 Output (kg)', false),
      ('laminationMetersL1', 'Lamination L1 Meters (m)', true),
      ('laminationWasteMetersL1', 'Lamination L1 Waste Meters (m)', false),
      ('laminationPlainSubstrateWastageKg', 'L1 Plain Substrate Wastage (kg)', false),
      ('adhesiveConsumedL1Kg', 'L1 Adhesive Consumed (kg)', false),
      ('actualAdhesiveGsm', 'L1 Adhesive GSM (g/m²)', false),
      ('qtySecondPassL2', 'Lamination L2 Output (kg)', false),
      ('laminationMetersL2', 'Lamination L2 Meters (m)', true),
      ('laminationWasteMetersL2', 'Lamination L2 Waste Meters (m)', false),
      ('laminationPlainSubstrateWastageL2Kg', 'L2 Plain Substrate Wastage (kg)', false),
      ('adhesiveConsumedL2Kg', 'L2 Adhesive Consumed (kg)', false),
      ('actualAdhesiveGsmL2', 'L2 Adhesive GSM (g/m²)', false),
      ('laminateWastageKg', 'Laminate Wastage (kg)', false),
      ('qtySlitting', 'Slitting Output (kg)', false),
      ('slittingMeters', 'Slitting Meters (m)', true),
      ('slittingWasteMeters', 'Slitting Waste Meters (m)', false),
      ('trimWastageKg', 'Trim Wastage (kg)', false),
      ('paperCoreConsumedKg', 'Paper Core Consumed (kg)', false),
      ('qtyPouching', 'Pouching Output (kg)', false),
      ('qtyPouchingPcs', 'Pouching Count (pcs)', false),
      ('pouchingMeters', 'Pouching Meters (m)', true),
      ('pouchingWasteMeters', 'Pouching Waste Meters (m)', false),
      ('pouchingScrapKg', 'Pouching Scrap (kg)', false),
      ('zipperConsumedKg', 'Zipper Consumed (kg)', false),
      ('zipperConsumedM', 'Zipper Consumed (m)', false),
      ('qtyDispatch', 'Dispatch Qty (kg)', false)
    ) AS t(key, label, positive_only)
  LOOP
    IF NOT (v_patch ? v_spec.key) THEN
      CONTINUE;
    END IF;
    v_new_num := private.pr4_json_num(v_patch, v_spec.key);
    IF v_new_num IS NULL THEN
      v_blocks := array_append(v_blocks, v_spec.label || ' must be a valid number.');
      CONTINUE;
    END IF;
    IF v_spec.positive_only AND v_new_num <= 0 THEN
      v_blocks := array_append(v_blocks, v_spec.label || ' must be greater than 0.');
      CONTINUE;
    END IF;
    IF NOT v_spec.positive_only AND v_new_num < 0 THEN
      v_blocks := array_append(v_blocks, v_spec.label || ' cannot be negative.');
      CONTINUE;
    END IF;

    CASE v_spec.key
      WHEN 'qtyFirstPassL1' THEN v_old_num := v_qty_print; v_qty_print := v_new_num;
      WHEN 'actualMetersPrinted' THEN v_old_num := v_m_print; v_m_print := v_new_num;
      WHEN 'printingWasteMeters' THEN v_old_num := v_wm_print; v_wm_print := v_new_num;
      WHEN 'printingPlainSettingWastageKg' THEN v_old_num := v_w_print_plain; v_w_print_plain := v_new_num;
      WHEN 'printingWastageKg' THEN v_old_num := v_w_print; v_w_print := v_new_num;
      WHEN 'printedWastageKg' THEN v_old_num := v_w_printed; v_w_printed := v_new_num;
      WHEN 'actualInkGsm' THEN v_old_num := v_ink_gsm; v_ink_gsm := v_new_num;
      WHEN 'qtyLaminationL1' THEN v_old_num := v_qty_l1; v_qty_l1 := v_new_num;
      WHEN 'laminationMetersL1' THEN v_old_num := v_m_l1; v_m_l1 := v_new_num;
      WHEN 'laminationWasteMetersL1' THEN v_old_num := v_wm_l1; v_wm_l1 := v_new_num;
      WHEN 'laminationPlainSubstrateWastageKg' THEN v_old_num := v_w_lam_plain_l1; v_w_lam_plain_l1 := v_new_num;
      WHEN 'adhesiveConsumedL1Kg' THEN v_old_num := v_adh_l1; v_adh_l1 := v_new_num;
      WHEN 'actualAdhesiveGsm' THEN v_old_num := v_adh_gsm_l1; v_adh_gsm_l1 := v_new_num;
      WHEN 'qtySecondPassL2' THEN v_old_num := v_qty_l2; v_qty_l2 := v_new_num;
      WHEN 'laminationMetersL2' THEN v_old_num := v_m_l2; v_m_l2 := v_new_num;
      WHEN 'laminationWasteMetersL2' THEN v_old_num := v_wm_l2; v_wm_l2 := v_new_num;
      WHEN 'laminationPlainSubstrateWastageL2Kg' THEN v_old_num := v_w_lam_plain_l2; v_w_lam_plain_l2 := v_new_num;
      WHEN 'adhesiveConsumedL2Kg' THEN v_old_num := v_adh_l2; v_adh_l2 := v_new_num;
      WHEN 'actualAdhesiveGsmL2' THEN v_old_num := v_adh_gsm_l2; v_adh_gsm_l2 := v_new_num;
      WHEN 'laminateWastageKg' THEN v_old_num := v_w_laminate; v_w_laminate := v_new_num;
      WHEN 'qtySlitting' THEN v_old_num := v_qty_slit; v_qty_slit := v_new_num;
      WHEN 'slittingMeters' THEN v_old_num := v_m_slit; v_m_slit := v_new_num;
      WHEN 'slittingWasteMeters' THEN v_old_num := v_wm_slit; v_wm_slit := v_new_num;
      WHEN 'trimWastageKg' THEN v_old_num := v_w_trim; v_w_trim := v_new_num;
      WHEN 'paperCoreConsumedKg' THEN v_old_num := v_core_kg; v_core_kg := v_new_num;
      WHEN 'qtyPouching' THEN v_old_num := v_qty_pouch; v_qty_pouch := v_new_num;
      WHEN 'qtyPouchingPcs' THEN v_old_num := v_qty_pouch_pcs; v_qty_pouch_pcs := v_new_num;
      WHEN 'pouchingMeters' THEN v_old_num := v_m_pouch; v_m_pouch := v_new_num;
      WHEN 'pouchingWasteMeters' THEN v_old_num := v_wm_pouch; v_wm_pouch := v_new_num;
      WHEN 'pouchingScrapKg' THEN v_old_num := v_w_pouch; v_w_pouch := v_new_num;
      WHEN 'zipperConsumedKg' THEN v_old_num := v_zip_kg; v_zip_kg := v_new_num;
      WHEN 'zipperConsumedM' THEN v_old_num := v_zip_m; v_zip_m := v_new_num;
      WHEN 'qtyDispatch' THEN v_old_num := v_qty_dispatch; v_qty_dispatch := v_new_num;
    END CASE;

    IF v_old_num IS DISTINCT FROM v_new_num THEN
      v_field_changes := v_field_changes || jsonb_build_array(jsonb_build_object(
        'field', v_spec.key,
        'label', v_spec.label,
        'oldValue', v_old_num,
        'newValue', v_new_num
      ));
      IF v_spec.key IN ('qtyFirstPassL1', 'actualMetersPrinted', 'printingWasteMeters') THEN
        v_print_changed := true;
      END IF;
    END IF;
  END LOOP;

  IF v_patch ? 'notes' AND COALESCE(v_patch ->> 'notes', '') IS DISTINCT FROM v_notes THEN
    v_field_changes := v_field_changes || jsonb_build_array(jsonb_build_object(
      'field', 'notes',
      'label', 'Production Notes',
      'oldValue', v_notes,
      'newValue', COALESCE(v_patch ->> 'notes', '')
    ));
    v_notes := COALESCE(v_patch ->> 'notes', '');
  END IF;

  -- Process per-roll input changes (consumedWeightKg / metersRun)
  IF jsonb_typeof(v_patch -> 'inputRollChanges') = 'array' THEN
    FOR v_rc IN SELECT value FROM jsonb_array_elements(v_patch -> 'inputRollChanges')
    LOOP
      v_code := btrim(COALESCE(v_rc ->> 'barcodeId', v_rc ->> 'barcode', ''));
      v_code_key := lower(v_code);
      IF v_code_key = '' THEN
        CONTINUE;
      END IF;

      v_found_idx := NULL;
      SELECT idx - 1 INTO v_found_idx
      FROM jsonb_array_elements(v_input_rolls) WITH ORDINALITY AS t(elem, idx)
      WHERE lower(btrim(COALESCE(elem ->> 'barcodeId', elem ->> 'barcode', ''))) = v_code_key
      LIMIT 1;

      IF v_found_idx IS NULL THEN
        v_blocks := array_append(v_blocks, 'Input roll "' || v_code || '" was not found on this production record.');
        CONTINUE;
      END IF;

      v_old_roll := v_input_rolls -> v_found_idx;
      v_new_roll := v_old_roll;
      v_init_kg := COALESCE(private.pr4_json_num(v_old_roll, 'initialWeightKg'), private.pr4_json_num(v_old_roll, 'initialKg'), private.pr4_json_num(v_old_roll, 'netWeightKg'), 0);
      v_old_cons_kg := COALESCE(private.pr4_json_num(v_old_roll, 'consumedWeightKg'), private.pr4_json_num(v_old_roll, 'consumedKg'), 0);
      v_new_cons_kg := CASE WHEN v_rc ? 'consumedWeightKg' THEN private.pr4_json_num(v_rc, 'consumedWeightKg') ELSE v_old_cons_kg END;

      IF v_new_cons_kg IS NULL OR v_new_cons_kg < 0 THEN
        v_blocks := array_append(v_blocks, 'Consumed weight for roll ' || v_code || ' must be 0 or greater.');
        CONTINUE;
      END IF;
      IF v_init_kg > 0 AND v_new_cons_kg > v_init_kg THEN
        v_blocks := array_append(v_blocks, 'Consumed weight (' || v_new_cons_kg || ' kg) exceeds roll ' || v_code || ' initial weight (' || v_init_kg || ' kg).');
        CONTINUE;
      END IF;

      v_len_before := COALESCE(private.pr4_json_num(v_old_roll, 'lengthMetersBefore'), private.pr4_json_num(v_old_roll, 'lengthMeters'));
      v_old_m_run := private.pr4_json_num(v_old_roll, 'metersRun');
      v_new_m_run := CASE WHEN v_rc ? 'metersRun' THEN private.pr4_json_num(v_rc, 'metersRun') ELSE v_old_m_run END;

      IF v_rc ? 'metersRun' AND (v_new_m_run IS NULL OR v_new_m_run < 0) THEN
        v_blocks := array_append(v_blocks, 'Meters Run for roll ' || v_code || ' must be 0 or greater.');
        CONTINUE;
      END IF;
      IF v_new_m_run IS NOT NULL AND v_len_before IS NOT NULL AND v_len_before > 0 AND v_new_m_run > v_len_before THEN
        v_blocks := array_append(v_blocks, 'Meters Run (' || v_new_m_run || ' m) exceeds roll ' || v_code || ' starting length (' || v_len_before || ' m).');
        CONTINUE;
      END IF;

      v_new_bal_kg := private.pr4_round3(GREATEST(v_init_kg - v_new_cons_kg, 0));
      v_old_bal_m := private.pr4_json_num(v_old_roll, 'balanceLengthMeters');
      v_new_roll := jsonb_set(v_new_roll, '{consumedWeightKg}', to_jsonb(private.pr4_round3(v_new_cons_kg)), true);
      v_new_roll := jsonb_set(v_new_roll, '{consumedKg}', to_jsonb(private.pr4_round3(v_new_cons_kg)), true);
      v_new_roll := jsonb_set(v_new_roll, '{balanceKg}', to_jsonb(v_new_bal_kg), true);

      IF v_new_m_run IS NOT NULL THEN
        v_new_roll := jsonb_set(v_new_roll, '{metersRun}', to_jsonb(round(v_new_m_run)), true);
      END IF;
      IF v_len_before IS NOT NULL AND v_len_before > 0 AND v_new_m_run IS NOT NULL THEN
        v_new_bal_m := round(GREATEST(v_len_before - v_new_m_run, 0));
        v_new_roll := jsonb_set(v_new_roll, '{balanceLengthMeters}', to_jsonb(v_new_bal_m), true);
        v_new_roll := jsonb_set(v_new_roll, '{isManualBalance}', 'false'::jsonb, true);
      ELSIF to_regprocedure('private.resolve_print_balance_meters(jsonb)') IS NOT NULL THEN
        v_new_bal_m := private.resolve_print_balance_meters(v_new_roll);
        IF v_new_bal_m IS NOT NULL THEN
          v_new_roll := jsonb_set(v_new_roll, '{balanceLengthMeters}', to_jsonb(round(v_new_bal_m)), true);
        END IF;
      END IF;

      IF v_old_cons_kg IS DISTINCT FROM v_new_cons_kg OR v_old_m_run IS DISTINCT FROM v_new_m_run THEN
        v_ledger_roll_touched := true;
        v_input_rolls := jsonb_set(v_input_rolls, ARRAY[v_found_idx::text], v_new_roll, false);

        -- Sync same roll inside order job_details.inputRollsList if present
        SELECT idx - 1 INTO v_mat_idx
        FROM jsonb_array_elements(v_order_inputs) WITH ORDINALITY AS t(elem, idx)
        WHERE lower(btrim(COALESCE(elem ->> 'barcodeId', elem ->> 'barcode', ''))) = v_code_key
        LIMIT 1;
        IF v_mat_idx IS NOT NULL THEN
          v_order_inputs := jsonb_set(v_order_inputs, ARRAY[v_mat_idx::text], v_new_roll, false);
        END IF;

        -- Sync matching barcode row in materials_list
        SELECT idx - 1 INTO v_mat_idx
        FROM jsonb_array_elements(v_materials) WITH ORDINALITY AS t(elem, idx)
        WHERE lower(btrim(COALESCE(elem ->> 'barcode', elem ->> 'barcodeId', ''))) = v_code_key
        LIMIT 1;
        IF v_mat_idx IS NOT NULL THEN
          v_mat := v_materials -> v_mat_idx;
          v_mat_rate := COALESCE(private.pr4_json_num(v_mat, 'unitPricePerKg'), private.pr4_json_num(v_mat, 'ratePerKg'), 0);
          v_mat := v_mat || jsonb_build_object(
            'issueQtyKg', private.pr4_round3(v_init_kg),
            'returnQtyKg', v_new_bal_kg,
            'netConsumedQtyKg', private.pr4_round3(v_new_cons_kg),
            'totalMaterialCost', round(private.pr4_round3(v_new_cons_kg) * v_mat_rate)
          );
          v_materials := jsonb_set(v_materials, ARRAY[v_mat_idx::text], v_mat, false);
        END IF;

        IF v_old_cons_kg IS DISTINCT FROM v_new_cons_kg THEN
          v_roll_changes := v_roll_changes || jsonb_build_array(jsonb_build_object(
            'kind', 'input_roll',
            'barcodeId', v_code,
            'field', 'consumedWeightKg',
            'label', 'Input Roll ' || v_code || ' Consumed (kg)',
            'oldValue', v_old_cons_kg,
            'newValue', private.pr4_round3(v_new_cons_kg)
          ));
        END IF;
        IF v_old_m_run IS DISTINCT FROM v_new_m_run THEN
          v_roll_changes := v_roll_changes || jsonb_build_array(jsonb_build_object(
            'kind', 'input_roll',
            'barcodeId', v_code,
            'field', 'metersRun',
            'label', 'Input Roll ' || v_code || ' Meters Run (m)',
            'oldValue', v_old_m_run,
            'newValue', round(v_new_m_run)
          ));
        END IF;

        v_bal_code := v_code || '-BAL';
        SELECT * INTO v_bal_roll
        FROM public.inventory_rolls
        WHERE lower(btrim(barcode_id)) = lower(v_bal_code)
        LIMIT 1;

        v_downstream := v_downstream || jsonb_build_array(jsonb_build_object(
          'table', 'inventory_ledger_entries',
          'id', 'issue:' || v_code,
          'label', 'Ledger Issue & Balance Receipt (' || v_code || ')',
          'summary', pg_catalog.format('Issued %s -> %s kg; Balance %s -> %s kg; adjust item stock accordingly',
            round(v_old_cons_kg, 2), round(v_new_cons_kg, 2),
            round(GREATEST(v_init_kg - v_old_cons_kg, 0), 2), round(v_new_bal_kg, 2))
        ));
        IF FOUND OR v_new_bal_kg > 0 THEN
          v_downstream := v_downstream || jsonb_build_array(jsonb_build_object(
            'table', 'inventory_rolls',
            'id', v_bal_code,
            'label', 'Balance Roll ' || v_bal_code,
            'summary', pg_catalog.format('Available weight %s -> %s kg%s',
              COALESCE(round(v_bal_roll.available_weight_kg, 2), 0), round(v_new_bal_kg, 2),
              CASE WHEN v_new_bal_m IS NOT NULL THEN pg_catalog.format('; length %s -> %s m', COALESCE(v_old_bal_m, v_bal_roll.length_meters, 0), round(v_new_bal_m)) ELSE '' END)
          ));
        END IF;

        IF p_apply AND FOUND AND v_new_bal_m IS NOT NULL AND v_new_bal_kg > 0 THEN
          -- After production_records trigger runs sync_job_roll_issues, we also stamp length_meters below
          NULL;
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- Process per-roll output changes (netWeightKg / lengthMeters)
  IF jsonb_typeof(v_patch -> 'outputRollChanges') = 'array' THEN
    FOR v_rc IN SELECT value FROM jsonb_array_elements(v_patch -> 'outputRollChanges')
    LOOP
      v_code := btrim(COALESCE(v_rc ->> 'barcodeId', v_rc ->> 'id', ''));
      v_code_key := lower(v_code);
      IF v_code_key = '' THEN
        CONTINUE;
      END IF;

      v_found_idx := NULL;
      SELECT idx - 1 INTO v_found_idx
      FROM jsonb_array_elements(v_output_rolls) WITH ORDINALITY AS t(elem, idx)
      WHERE lower(btrim(COALESCE(elem ->> 'barcodeId', elem ->> 'id', ''))) = v_code_key
      LIMIT 1;

      SELECT * INTO v_inv_roll
      FROM public.inventory_rolls
      WHERE lower(btrim(barcode_id)) = v_code_key
      LIMIT 1;

      IF v_found_idx IS NULL AND NOT FOUND THEN
        v_blocks := array_append(v_blocks, 'Output roll "' || v_code || '" was not found on this production record or inventory.');
        CONTINUE;
      END IF;

      v_old_roll := CASE WHEN v_found_idx IS NOT NULL THEN v_output_rolls -> v_found_idx ELSE '{}'::jsonb END;
      v_old_out_wt := COALESCE(private.pr4_json_num(v_old_roll, 'netWeightKg'), private.pr4_json_num(v_old_roll, 'weightKg'), v_inv_roll.net_weight_kg, 0);
      v_old_out_m := COALESCE(private.pr4_json_num(v_old_roll, 'lengthMeters'), v_inv_roll.length_meters, 0);
      v_new_out_wt := CASE WHEN v_rc ? 'netWeightKg' THEN private.pr4_json_num(v_rc, 'netWeightKg') ELSE v_old_out_wt END;
      v_new_out_m := CASE WHEN v_rc ? 'lengthMeters' THEN private.pr4_json_num(v_rc, 'lengthMeters') ELSE v_old_out_m END;

      IF v_new_out_wt IS NULL OR v_new_out_wt <= 0 THEN
        v_blocks := array_append(v_blocks, 'Net weight for output roll ' || v_code || ' must be greater than 0.');
        CONTINUE;
      END IF;
      IF v_rc ? 'lengthMeters' AND (v_new_out_m IS NULL OR v_new_out_m <= 0) THEN
        v_blocks := array_append(v_blocks, 'Length (m) for output roll ' || v_code || ' must be greater than 0.');
        CONTINUE;
      END IF;

      IF v_inv_roll.barcode_id IS NOT NULL THEN
        v_roll_delta := v_new_out_wt - COALESCE(v_inv_roll.net_weight_kg, v_old_out_wt);
        v_new_avail := COALESCE(v_inv_roll.available_weight_kg, v_inv_roll.net_weight_kg, 0) + v_roll_delta;
        IF v_new_avail < -0.001 THEN
          v_blocks := array_append(v_blocks, pg_catalog.format('Cannot reduce output roll %s to %s kg because part of it has already been consumed or dispatched.', v_code, v_new_out_wt));
          CONTINUE;
        END IF;
      END IF;

      IF v_old_out_wt IS DISTINCT FROM v_new_out_wt OR v_old_out_m IS DISTINCT FROM v_new_out_m THEN
        IF v_found_idx IS NOT NULL THEN
          v_new_roll := v_old_roll || jsonb_build_object(
            'netWeightKg', private.pr4_round2(v_new_out_wt),
            'weightKg', private.pr4_round2(v_new_out_wt)
          );
          IF v_new_out_m IS NOT NULL AND v_new_out_m > 0 THEN
            v_new_roll := v_new_roll || jsonb_build_object('lengthMeters', round(v_new_out_m));
          END IF;
          v_output_rolls := jsonb_set(v_output_rolls, ARRAY[v_found_idx::text], v_new_roll, false);
        END IF;

        IF v_old_out_wt IS DISTINCT FROM v_new_out_wt THEN
          v_roll_changes := v_roll_changes || jsonb_build_array(jsonb_build_object(
            'kind', 'output_roll',
            'barcodeId', v_code,
            'field', 'netWeightKg',
            'label', 'Output Roll ' || v_code || ' Net Weight (kg)',
            'oldValue', v_old_out_wt,
            'newValue', private.pr4_round2(v_new_out_wt)
          ));
        END IF;
        IF v_old_out_m IS DISTINCT FROM v_new_out_m THEN
          v_roll_changes := v_roll_changes || jsonb_build_array(jsonb_build_object(
            'kind', 'output_roll',
            'barcodeId', v_code,
            'field', 'lengthMeters',
            'label', 'Output Roll ' || v_code || ' Length (m)',
            'oldValue', v_old_out_m,
            'newValue', round(v_new_out_m)
          ));
        END IF;

        IF v_inv_roll.barcode_id IS NOT NULL THEN
          v_downstream := v_downstream || jsonb_build_array(jsonb_build_object(
            'table', 'inventory_rolls',
            'id', v_inv_roll.barcode_id,
            'label', 'Output Roll ' || v_inv_roll.barcode_id,
            'summary', pg_catalog.format('Net %s -> %s kg; Length %s -> %s m',
              COALESCE(round(v_inv_roll.net_weight_kg, 2), 0), round(v_new_out_wt, 2),
              COALESCE(v_inv_roll.length_meters, 0), COALESCE(round(v_new_out_m), 0))
          ));
          IF p_apply THEN
            UPDATE public.inventory_rolls
            SET net_weight_kg = private.pr4_round2(v_new_out_wt),
                available_weight_kg = GREATEST(private.pr4_round2(COALESCE(available_weight_kg, net_weight_kg, 0) + (v_new_out_wt - COALESCE(net_weight_kg, v_old_out_wt))), 0),
                gross_weight_kg = CASE WHEN tare_weight_kg IS NOT NULL THEN private.pr4_round2(v_new_out_wt + tare_weight_kg) ELSE gross_weight_kg END,
                length_meters = CASE WHEN v_new_out_m IS NOT NULL AND v_new_out_m > 0 THEN round(v_new_out_m) ELSE length_meters END
            WHERE barcode_id = v_inv_roll.barcode_id;
          END IF;
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- Recalculate derived totals on production_records
  v_new_total_waste := private.pr4_round2(
    COALESCE(v_w_print_plain, 0)
    + COALESCE(v_w_print, 0)
    + COALESCE(v_w_lam_plain_l1, 0)
    + COALESCE(v_w_lam_plain_l2, 0)
    + COALESCE(v_w_printed, 0)
    + COALESCE(v_w_laminate, 0)
    + COALESCE(v_w_trim, 0)
    + COALESCE(v_w_pouch, 0)
    + COALESCE(v_extra_slit_setting, 0)
    + COALESCE(v_extra_excess_film, 0)
  );
  v_new_net := COALESCE(NULLIF(v_qty_dispatch, 0), NULLIF(v_qty_pouch, 0), NULLIF(v_qty_slit, 0), NULLIF(v_qty_l2, 0), NULLIF(v_qty_l1, 0), NULLIF(v_qty_print, 0), v_old_net, 0);
  v_new_gross := private.pr4_round2(v_new_net + v_new_total_waste);
  v_new_waste_pct := CASE WHEN v_new_gross > 0 THEN private.pr4_round2((v_new_total_waste / v_new_gross) * 100) ELSE 0 END;
  v_new_dispatch_waste_pct := CASE WHEN COALESCE(v_qty_dispatch, 0) > 0 THEN private.pr4_round2((v_new_total_waste / v_qty_dispatch) * 100) ELSE COALESCE(v_rec.overall_scrap_pct_of_dispatch, 0) END;

  IF v_old_total_waste IS DISTINCT FROM v_new_total_waste THEN
    v_derived_changes := v_derived_changes || jsonb_build_array(jsonb_build_object(
      'field', 'totalWastageKg', 'label', 'Total Wastage (kg)',
      'oldValue', v_old_total_waste, 'newValue', v_new_total_waste
    ));
  END IF;
  IF v_old_net IS DISTINCT FROM v_new_net THEN
    v_derived_changes := v_derived_changes || jsonb_build_array(jsonb_build_object(
      'field', 'netUsableKg', 'label', 'Net Usable Output (kg)',
      'oldValue', v_old_net, 'newValue', v_new_net
    ));
  END IF;
  IF v_old_gross IS DISTINCT FROM v_new_gross THEN
    v_derived_changes := v_derived_changes || jsonb_build_array(jsonb_build_object(
      'field', 'grossProductionKg', 'label', 'Gross Production (kg)',
      'oldValue', v_old_gross, 'newValue', v_new_gross
    ));
  END IF;

  -- Check & cascade downstream sfg_goods rows linked by order_id when a single stage batch matches
  IF NULLIF(btrim(COALESCE(v_rec.order_id, '')), '') IS NOT NULL THEN
    SELECT count(*) FILTER (WHERE sfg_type = 'Printed Rolls'),
           count(*) FILTER (WHERE sfg_type IN ('Laminated Rolls', 'Laminated (Pass 1)')),
           count(*) FILTER (WHERE sfg_type IN ('Laminated (Pass 2)', 'Laminated Rolls (Pass 2)')),
           count(*) FILTER (WHERE sfg_type IN ('Slitted Rolls', 'Slitted')),
           count(*) FILTER (WHERE sfg_type IN ('Pouches', 'Pouching', 'Finished Goods (FG)'))
      INTO v_printing_sfg_count, v_l1_sfg_count, v_l2_sfg_count, v_slit_sfg_count, v_pouch_sfg_count
    FROM public.sfg_goods
    WHERE order_id = v_rec.order_id;

    FOR v_sfg IN
      SELECT * FROM public.sfg_goods
      WHERE order_id = v_rec.order_id
      FOR UPDATE
    LOOP
      v_stage_delta := NULL;
      v_sfg_old_net := COALESCE(v_sfg.total_net_kg, 0);
      v_sfg_new_net := v_sfg_old_net;
      v_sfg_old_m := COALESCE(v_sfg.total_meters, 0);
      v_sfg_new_m := v_sfg_old_m;

      IF v_sfg.sfg_type = 'Printed Rolls' AND v_printing_sfg_count = 1 THEN
        IF v_qty_print IS DISTINCT FROM COALESCE(v_rec.qty_first_pass_l1, v_rec.qty_printing, 0) THEN
          v_stage_delta := v_qty_print - COALESCE(v_rec.qty_first_pass_l1, v_rec.qty_printing, 0);
          v_sfg_new_net := private.pr4_round2(GREATEST(v_sfg_old_net + v_stage_delta, 0));
        END IF;
        IF v_m_print IS NOT NULL AND v_m_print IS DISTINCT FROM COALESCE(v_rec.actual_meters_printed, private.pr4_json_num(v_process, 'actualMetersPrinted')) THEN
          v_sfg_new_m := round(v_m_print);
        END IF;
      ELSIF v_sfg.sfg_type IN ('Laminated Rolls', 'Laminated (Pass 1)') AND v_l1_sfg_count = 1 THEN
        IF v_qty_l1 IS DISTINCT FROM COALESCE(v_rec.qty_lamination_l1, 0) THEN
          v_stage_delta := v_qty_l1 - COALESCE(v_rec.qty_lamination_l1, 0);
          v_sfg_new_net := private.pr4_round2(GREATEST(v_sfg_old_net + v_stage_delta, 0));
        END IF;
        IF v_m_l1 IS NOT NULL AND v_m_l1 IS DISTINCT FROM COALESCE(v_rec.lamination_meters_l1, private.pr4_json_num(v_process, 'laminationMetersL1')) THEN
          v_sfg_new_m := round(v_m_l1);
        END IF;
      ELSIF v_sfg.sfg_type IN ('Laminated (Pass 2)', 'Laminated Rolls (Pass 2)') AND v_l2_sfg_count = 1 THEN
        IF v_qty_l2 IS DISTINCT FROM COALESCE(v_rec.qty_second_pass_l2, 0) THEN
          v_stage_delta := v_qty_l2 - COALESCE(v_rec.qty_second_pass_l2, 0);
          v_sfg_new_net := private.pr4_round2(GREATEST(v_sfg_old_net + v_stage_delta, 0));
        END IF;
        IF v_m_l2 IS NOT NULL AND v_m_l2 IS DISTINCT FROM COALESCE(v_rec.lamination_meters_l2, private.pr4_json_num(v_process, 'laminationMetersL2')) THEN
          v_sfg_new_m := round(v_m_l2);
        END IF;
      ELSIF v_sfg.sfg_type IN ('Slitted Rolls', 'Slitted') AND v_slit_sfg_count = 1 THEN
        IF v_qty_slit IS DISTINCT FROM COALESCE(v_rec.qty_slitting, 0) THEN
          v_stage_delta := v_qty_slit - COALESCE(v_rec.qty_slitting, 0);
          v_sfg_new_net := private.pr4_round2(GREATEST(v_sfg_old_net + v_stage_delta, 0));
        END IF;
        IF v_m_slit IS NOT NULL AND v_m_slit IS DISTINCT FROM COALESCE(v_rec.slitting_meters, private.pr4_json_num(v_process, 'slittingMeters')) THEN
          v_sfg_new_m := round(v_m_slit);
        END IF;
      ELSIF v_sfg.sfg_type IN ('Pouches', 'Pouching', 'Finished Goods (FG)') AND v_pouch_sfg_count = 1 THEN
        IF v_qty_pouch IS DISTINCT FROM COALESCE(v_rec.qty_pouching, 0) THEN
          v_stage_delta := v_qty_pouch - COALESCE(v_rec.qty_pouching, 0);
          v_sfg_new_net := private.pr4_round2(GREATEST(v_sfg_old_net + v_stage_delta, 0));
        END IF;
        IF v_m_pouch IS NOT NULL AND v_m_pouch IS DISTINCT FROM COALESCE(v_rec.pouching_meters, private.pr4_json_num(v_process, 'pouchingMeters')) THEN
          v_sfg_new_m := round(v_m_pouch);
        END IF;
      END IF;

      IF v_sfg_new_net IS DISTINCT FROM v_sfg_old_net OR v_sfg_new_m IS DISTINCT FROM v_sfg_old_m THEN
        IF v_sfg_new_net < COALESCE(v_sfg.consumed_kg, 0) - 0.009 THEN
          v_blocks := array_append(v_blocks, pg_catalog.format('Cannot reduce SFG batch %s to %s kg because %s kg has already been consumed downstream.',
            v_sfg.sfg_batch_code, v_sfg_new_net, round(COALESCE(v_sfg.consumed_kg, 0), 2)));
          CONTINUE;
        END IF;
        v_sfg_new_avail := private.pr4_round2(GREATEST(v_sfg_new_net - COALESCE(v_sfg.consumed_kg, 0), 0));
        v_sfg_new_status := CASE
          WHEN v_sfg.status IN ('Dispatched', 'Partially Dispatched', 'Ready for Dispatch') THEN v_sfg.status
          WHEN COALESCE(v_sfg.consumed_kg, 0) > 0 AND v_sfg_new_avail <= 0.009 THEN 'Fully Consumed'
          WHEN COALESCE(v_sfg.consumed_kg, 0) > 0 THEN 'Partially Consumed'
          ELSE 'In Stock (WIP)'
        END;

        v_downstream := v_downstream || jsonb_build_array(jsonb_build_object(
          'table', 'sfg_goods',
          'id', v_sfg.sfg_batch_code,
          'label', 'SFG Batch ' || v_sfg.sfg_batch_code || ' (' || v_sfg.sfg_type || ')',
          'summary', pg_catalog.format('Net %s -> %s kg, Available %s -> %s kg, Meters %s -> %s m',
            round(v_sfg_old_net, 2), round(v_sfg_new_net, 2),
            round(COALESCE(v_sfg.available_kg, 0), 2), round(v_sfg_new_avail, 2),
            COALESCE(v_sfg_old_m, 0), COALESCE(v_sfg_new_m, 0))
        ));

        IF p_apply THEN
          v_sfg_notes := '{}'::jsonb;
          IF COALESCE(v_sfg.notes, '') LIKE '{%' THEN
            BEGIN
              v_sfg_notes := v_sfg.notes::jsonb;
            EXCEPTION WHEN OTHERS THEN
              v_sfg_notes := '{}'::jsonb;
            END;
          END IF;
          v_sfg_notes := v_sfg_notes || jsonb_build_object(
            'totalNetKg', v_sfg_new_net,
            'availableKg', v_sfg_new_avail,
            'totalMeters', v_sfg_new_m,
            'status', v_sfg_new_status
          );
          UPDATE public.sfg_goods
          SET total_net_kg = v_sfg_new_net,
              total_gross_kg = GREATEST(v_sfg_new_net, COALESCE(total_gross_kg, 0) + COALESCE(v_stage_delta, 0)),
              available_kg = v_sfg_new_avail,
              total_meters = v_sfg_new_m,
              status = v_sfg_new_status,
              notes = v_sfg_notes::text,
              updated_at = v_at
          WHERE id = v_sfg.id;
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- Check & cascade scrap store (public.sfg_scrap_items) when any wastage field changed
  IF to_regclass('public.sfg_scrap_items') IS NOT NULL
     AND NULLIF(btrim(COALESCE(v_rec.order_id, '')), '') IS NOT NULL
  THEN
    FOR v_scrap_row IN
      SELECT * FROM (VALUES
        ('printingPlainSettingWastageKg', 'print-scrap:' || v_rec.order_id || ':plain-setting', 'Printing', 'Plain Setting', 'printing', COALESCE(v_rec.printing_plain_setting_wastage_kg, 0), COALESCE(v_w_print_plain, 0)),
        ('printingWastageKg', 'print-scrap:' || v_rec.order_id || ':printing-wastage', 'Printing', 'Printing Wastage', 'printing', COALESCE(v_rec.printing_wastage_kg, 0), COALESCE(v_w_print, 0)),
        ('laminationPlainSubstrateWastageKg', 'job-scrap:' || v_rec.order_id || ':lamination-plain-substrate', 'Lamination', 'Lamination Plain Substrate', 'lamination', COALESCE(v_rec.lamination_plain_substrate_wastage_kg, 0), COALESCE(v_w_lam_plain_l1, 0)),
        ('laminationPlainSubstrateWastageL2Kg', 'job-scrap:' || v_rec.order_id || ':lamination-plain-substrate-l2', 'Lamination', 'Lamination Plain Substrate (L2)', 'lamination', COALESCE(v_rec.lamination_plain_substrate_wastage_l2_kg, 0), COALESCE(v_w_lam_plain_l2, 0)),
        ('laminateWastageKg', 'job-scrap:' || v_rec.order_id || ':laminate-wastage', 'Lamination', 'Laminate Wastage', 'lamination', COALESCE(v_rec.laminate_wastage_kg, 0), COALESCE(v_w_laminate, 0)),
        ('printedWastageKg', 'job-scrap:' || v_rec.order_id || ':printed-defect', 'Inspection', 'Printed Defect Wastage', 'inspection', COALESCE(v_rec.printed_wastage_kg, 0), COALESCE(v_w_printed, 0)),
        ('trimWastageKg', 'job-scrap:' || v_rec.order_id || ':trim-wastage', 'Slitting', 'Trim Wastage', 'slitting', COALESCE(v_rec.trim_wastage_kg, 0), COALESCE(v_w_trim, 0)),
        ('pouchingScrapKg', 'job-scrap:' || v_rec.order_id || ':pouching-scrap', 'Pouching', 'Pouching Scrap', 'pouching', COALESCE(v_rec.pouching_scrap_kg, 0), COALESCE(v_w_pouch, 0))
      ) AS s(field_key, scrap_id, stage_name, type_name, src, old_kg, new_kg)
      WHERE s.old_kg IS DISTINCT FROM s.new_kg
    LOOP
      SELECT payload INTO v_existing_scrap
      FROM public.sfg_scrap_items
      WHERE id = v_scrap_row.scrap_id
      FOR UPDATE;

      v_downstream := v_downstream || jsonb_build_array(jsonb_build_object(
        'table', 'sfg_scrap_items',
        'id', v_scrap_row.scrap_id,
        'label', 'Scrap Store (' || v_scrap_row.stage_name || ' / ' || v_scrap_row.type_name || ')',
        'summary', CASE
          WHEN v_scrap_row.new_kg <= 0 THEN pg_catalog.format('Remove %s kg entry (0 kg after correction)', round(v_scrap_row.old_kg, 2))
          ELSE pg_catalog.format('Scrap qty %s -> %s kg', round(v_scrap_row.old_kg, 2), round(v_scrap_row.new_kg, 2))
        END
      ));

      IF p_apply THEN
        IF v_scrap_row.new_kg <= 0 THEN
          DELETE FROM public.sfg_scrap_items WHERE id = v_scrap_row.scrap_id;
        ELSE
          v_scrap_rate := COALESCE(private.pr4_json_num(v_existing_scrap, 'ratePerKg'), 0);
          v_scrap_payload := COALESCE(v_existing_scrap, '{}'::jsonb) || jsonb_build_object(
            'id', v_scrap_row.scrap_id,
            'orderId', v_rec.order_id,
            'jobNo', COALESCE(NULLIF(v_rec.job_code, ''), v_rec.order_id),
            'jobCode', COALESCE(NULLIF(v_rec.job_code, ''), v_rec.order_id),
            'jobName', v_rec.job_name,
            'clientName', COALESCE(v_rec.client_name, ''),
            'scrapQtyKg', v_scrap_row.new_kg,
            'wastageKg', v_scrap_row.new_kg,
            'defectCategory', v_scrap_row.type_name,
            'type', v_scrap_row.type_name,
            'stage', v_scrap_row.stage_name,
            'source', v_scrap_row.src,
            'productionRecordId', v_rec.id,
            'sourceRecordId', v_rec.id,
            'valueRs', CASE WHEN v_scrap_rate > 0 THEN round(v_scrap_row.new_kg * v_scrap_rate, 2) ELSE COALESCE(private.pr4_json_num(v_existing_scrap, 'valueRs'), 0) END,
            'updatedAt', v_at
          );
          INSERT INTO public.sfg_scrap_items (id, payload, created_at, updated_at)
          VALUES (v_scrap_row.scrap_id, v_scrap_payload, v_at, v_at)
          ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = v_at;
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- Check linked orders sync when press metrics or input rolls changed
  IF v_has_order AND (v_print_changed OR v_ledger_roll_touched) THEN
    v_downstream := v_downstream || jsonb_build_array(jsonb_build_object(
      'table', 'orders',
      'id', v_order.id,
      'label', 'Order Press Metrics (' || v_order.id || ')',
      'summary', pg_catalog.format('actual_meters_printed: %s m; printed_output_kg: %s kg',
        COALESCE(round(v_m_print), 0), round(v_qty_print, 2))
    ));
  END IF;

  -- Always include production_records, production_record_flags, and audit_logs when changes exist
  IF jsonb_array_length(v_field_changes) > 0 OR jsonb_array_length(v_roll_changes) > 0 THEN
    v_downstream := jsonb_build_array(
      jsonb_build_object(
        'table', 'production_records',
        'id', v_rec.id,
        'label', 'Production Record ' || v_rec.id,
        'summary', pg_catalog.format('%s field(s), %s roll update(s); total wastage %s -> %s kg',
          jsonb_array_length(v_field_changes), jsonb_array_length(v_roll_changes),
          round(v_old_total_waste, 2), round(v_new_total_waste, 2))
      )
    ) || v_downstream || jsonb_build_array(
      jsonb_build_object(
        'table', 'production_record_flags',
        'id', v_rec.id,
        'label', 'Server Validation Checks (R01..R20)',
        'summary', 'Re-evaluate all 20 post-save checks against updated figures'
      ),
      jsonb_build_object(
        'table', 'audit_logs',
        'id', 'NEW',
        'label', 'Audit Log & Correction History',
        'summary', 'Log old value, new value, actor (' || v_actor_name || '), and timestamp'
      )
    );
  END IF;

  IF NOT p_apply THEN
    RETURN jsonb_build_object(
      'ok', cardinality(v_blocks) = 0,
      'blocked', cardinality(v_blocks) > 0,
      'blocks', to_jsonb(v_blocks),
      'recordId', v_rec.id,
      'orderId', v_rec.order_id,
      'jobName', v_rec.job_name,
      'fieldChanges', v_field_changes,
      'derivedChanges', v_derived_changes,
      'rollChanges', v_roll_changes,
      'downstream', v_downstream
    );
  END IF;

  IF cardinality(v_blocks) > 0 THEN
    RAISE EXCEPTION '%', array_to_string(v_blocks, ' ')
      USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(v_field_changes) = 0 AND jsonb_array_length(v_roll_changes) = 0 THEN
    RAISE EXCEPTION 'No changes were detected to apply.'
      USING ERRCODE = '22023';
  END IF;

  -- =======================================================================
  -- APPLY ALL UPDATES ATOMICALLY
  -- =======================================================================

  -- Sync linked order BEFORE production_records update so roll ledger trigger reads updated order inputRollsList
  IF v_has_order AND (v_print_changed OR v_ledger_roll_touched) THEN
    IF v_ledger_roll_touched THEN
      v_order_details := jsonb_set(v_order_details, '{inputRollsList}', v_order_inputs, true);
    END IF;
    IF v_m_print IS NOT NULL THEN
      v_order_details := jsonb_set(v_order_details, '{actualMetersPrinted}', to_jsonb(round(v_m_print)), true);
    END IF;
    IF v_wm_print IS NOT NULL THEN
      v_order_details := jsonb_set(v_order_details, '{printingWasteMeters}', to_jsonb(round(v_wm_print)), true);
    END IF;
    v_order_details := jsonb_set(v_order_details, '{printedOutputKg}', to_jsonb(private.pr4_round2(v_qty_print)), true);

    UPDATE public.orders
    SET actual_meters_printed = COALESCE(round(v_m_print), actual_meters_printed),
        printed_output_kg = CASE WHEN v_print_changed THEN private.pr4_round2(v_qty_print) ELSE printed_output_kg END,
        job_details = v_order_details
    WHERE id = v_order.id;
  END IF;

  -- Sync process_logs JSON copy
  v_process := v_process || jsonb_strip_nulls(jsonb_build_object(
    'actualMetersPrinted', CASE WHEN v_m_print IS NOT NULL THEN round(v_m_print) ELSE NULL END,
    'laminationMetersL1', CASE WHEN v_m_l1 IS NOT NULL THEN round(v_m_l1) ELSE NULL END,
    'laminationMetersL2', CASE WHEN v_m_l2 IS NOT NULL THEN round(v_m_l2) ELSE NULL END,
    'slittingMeters', CASE WHEN v_m_slit IS NOT NULL THEN round(v_m_slit) ELSE NULL END,
    'pouchingMeters', CASE WHEN v_m_pouch IS NOT NULL THEN round(v_m_pouch) ELSE NULL END,
    'printingWasteMeters', CASE WHEN v_wm_print IS NOT NULL THEN round(v_wm_print) ELSE NULL END,
    'laminationWasteMetersL1', CASE WHEN v_wm_l1 IS NOT NULL THEN round(v_wm_l1) ELSE NULL END,
    'laminationWasteMetersL2', CASE WHEN v_wm_l2 IS NOT NULL THEN round(v_wm_l2) ELSE NULL END,
    'slittingWasteMeters', CASE WHEN v_wm_slit IS NOT NULL THEN round(v_wm_slit) ELSE NULL END,
    'pouchingWasteMeters', CASE WHEN v_wm_pouch IS NOT NULL THEN round(v_wm_pouch) ELSE NULL END,
    'actualAdhesiveGsmL2', v_adh_gsm_l2
  )) || jsonb_build_object(
    'qtyPrinting', v_qty_print,
    'qtyFirstPassL1', v_qty_print,
    'qtyLaminationL1', v_qty_l1,
    'qtySecondPassL2', v_qty_l2,
    'qtySlitting', v_qty_slit,
    'qtyPouching', v_qty_pouch,
    'qtyPouchingPcs', v_qty_pouch_pcs,
    'qtyDispatch', v_qty_dispatch,
    'printingPlainSettingWastageKg', v_w_print_plain,
    'printingWastageKg', v_w_print,
    'laminationPlainSubstrateWastageKg', v_w_lam_plain_l1,
    'laminationPlainSubstrateWastageL2Kg', v_w_lam_plain_l2,
    'printedWastageKg', v_w_printed,
    'laminateWastageKg', v_w_laminate,
    'trimWastageKg', v_w_trim,
    'pouchingScrapKg', v_w_pouch,
    'adhesiveConsumedL1Kg', v_adh_l1,
    'adhesiveConsumedL2Kg', v_adh_l2,
    'paperCoreConsumedKg', v_core_kg,
    'zipperConsumedKg', v_zip_kg,
    'zipperConsumedM', v_zip_m,
    'actualInkGsm', v_ink_gsm,
    'actualAdhesiveGsm', v_adh_gsm_l1,
    'totalWastageKg', v_new_total_waste,
    'totalScrapQtyKg', v_new_total_waste,
    'netUsableKg', v_new_net,
    'grossProductionKg', v_new_gross,
    'totalProductionQtyKg', v_new_gross,
    'wastagePercentage', v_new_waste_pct,
    'overallScrapPctOfOutput', v_new_waste_pct,
    'overallScrapPctOfDispatch', v_new_dispatch_waste_pct,
    'materialsList', v_materials,
    'inputRollsList', v_input_rolls,
    'outputRolls', v_output_rolls,
    'rollsBreakdown', v_output_rolls,
    'notes', v_notes
  );

  -- Update production_records (fires production_record_roll_ledger & production_record_server_checks)
  UPDATE public.production_records
  SET qty_printing = v_qty_print,
      qty_first_pass_l1 = v_qty_print,
      qty_lamination_l1 = v_qty_l1,
      qty_second_pass_l2 = v_qty_l2,
      qty_slitting = v_qty_slit,
      qty_pouching = v_qty_pouch,
      qty_pouching_pcs = v_qty_pouch_pcs,
      qty_dispatch = v_qty_dispatch,
      actual_meters_printed = v_m_print,
      lamination_meters_l1 = v_m_l1,
      lamination_meters_l2 = v_m_l2,
      slitting_meters = v_m_slit,
      pouching_meters = v_m_pouch,
      printing_waste_meters = v_wm_print,
      lamination_waste_meters_l1 = v_wm_l1,
      lamination_waste_meters_l2 = v_wm_l2,
      slitting_waste_meters = v_wm_slit,
      pouching_waste_meters = v_wm_pouch,
      printing_plain_setting_wastage_kg = v_w_print_plain,
      printing_wastage_kg = v_w_print,
      lamination_plain_substrate_wastage_kg = v_w_lam_plain_l1,
      lamination_plain_substrate_wastage_l2_kg = v_w_lam_plain_l2,
      printed_wastage_kg = v_w_printed,
      laminate_wastage_kg = v_w_laminate,
      trim_wastage_kg = v_w_trim,
      pouching_scrap_kg = v_w_pouch,
      adhesive_consumed_l1_kg = v_adh_l1,
      adhesive_consumed_l2_kg = v_adh_l2,
      paper_core_consumed_kg = v_core_kg,
      zipper_consumed_kg = v_zip_kg,
      zipper_consumed_m = v_zip_m,
      actual_ink_gsm = v_ink_gsm,
      actual_adhesive_gsm = v_adh_gsm_l1,
      actual_adhesive_gsm_l2 = v_adh_gsm_l2,
      total_wastage_kg = v_new_total_waste,
      net_usable_kg = v_new_net,
      gross_production_kg = v_new_gross,
      wastage_percentage = v_new_waste_pct,
      overall_scrap_pct_of_output = v_new_waste_pct,
      overall_scrap_pct_of_dispatch = v_new_dispatch_waste_pct,
      materials_list = v_materials,
      input_rolls_list = v_input_rolls,
      output_rolls = v_output_rolls,
      rolls_breakdown = v_output_rolls,
      notes = v_notes,
      process_logs = v_process
  WHERE id = v_rec.id;

  -- Update balance roll length_meters on inventory_rolls after roll ledger trigger runs
  IF v_ledger_roll_touched THEN
    FOR v_new_roll IN SELECT value FROM jsonb_array_elements(v_input_rolls)
    LOOP
      v_code := btrim(COALESCE(v_new_roll ->> 'barcodeId', v_new_roll ->> 'barcode', ''));
      v_new_bal_m := private.pr4_json_num(v_new_roll, 'balanceLengthMeters');
      IF v_code <> '' AND v_new_bal_m IS NOT NULL THEN
        UPDATE public.inventory_rolls
        SET length_meters = round(v_new_bal_m)
        WHERE lower(btrim(barcode_id)) = lower(v_code || '-BAL');
      END IF;
    END LOOP;
  END IF;

  -- Record structured correction history
  v_corr_id := 'CORR-' || to_char(v_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS')
    || '-' || substr(pg_catalog.md5(v_rec.id || v_uid::text || v_at::text || pg_catalog.random()::text), 1, 6);

  INSERT INTO public.production_record_corrections (
    id, production_record_id, order_id, job_code, job_name, reason,
    changes, downstream_changes, corrected_by_id, corrected_by_name, corrected_by_role, corrected_at
  ) VALUES (
    v_corr_id, v_rec.id, v_rec.order_id, v_rec.job_code, v_rec.job_name, v_reason,
    v_field_changes || v_roll_changes, v_downstream, v_uid, v_actor_name, v_actor_role, v_at
  );

  SELECT array_agg(pg_catalog.format('%s: %s -> %s', COALESCE(c ->> 'label', c ->> 'field'), COALESCE(c ->> 'oldValue', 'blank'), COALESCE(c ->> 'newValue', 'blank')))
    INTO v_change_texts
  FROM jsonb_array_elements(v_field_changes || v_roll_changes) AS c;

  v_audit_details := left(pg_catalog.format(
    'Admin corrected production record %s (%s): %s | Reason: %s',
    v_rec.id,
    v_rec.job_name,
    COALESCE(array_to_string(v_change_texts, '; '), 'No scalar changes'),
    v_reason
  ), 4000);

  ALTER TABLE public.audit_logs
    ADD COLUMN IF NOT EXISTS actor_id uuid;

  INSERT INTO public.audit_logs (
    id, username, user_role, action_type, module, details, target_id, created_at, actor_id
  ) VALUES (
    'LOG-' || to_char(v_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS')
      || '-' || substr(pg_catalog.md5(v_corr_id || v_uid::text), 1, 8),
    v_actor_name,
    v_actor_role,
    'UPDATE',
    'Production Records',
    v_audit_details,
    v_rec.id,
    v_at,
    v_uid
  );

  IF to_regclass('public.production_record_flags') IS NOT NULL THEN
    SELECT total_rules, evaluated_count, passed_count, failed_count, na_count, is_flagged, flags, evaluated_at
      INTO v_flags_row
    FROM public.production_record_flags
    WHERE record_id = v_rec.id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'correctionId', v_corr_id,
    'recordId', v_rec.id,
    'orderId', v_rec.order_id,
    'correctedBy', v_actor_name,
    'correctedAt', v_at,
    'reason', v_reason,
    'fieldChanges', v_field_changes,
    'derivedChanges', v_derived_changes,
    'rollChanges', v_roll_changes,
    'downstream', v_downstream,
    'serverChecks', CASE WHEN v_flags_row.evaluated_at IS NOT NULL THEN jsonb_build_object(
      'totalRules', v_flags_row.total_rules,
      'evaluatedCount', v_flags_row.evaluated_count,
      'passedCount', v_flags_row.passed_count,
      'failedCount', v_flags_row.failed_count,
      'naCount', v_flags_row.na_count,
      'isFlagged', v_flags_row.is_flagged,
      'flags', v_flags_row.flags,
      'evaluatedAt', v_flags_row.evaluated_at
    ) ELSE NULL END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.preview_production_record_correction(
  p_record_id text,
  p_patch jsonb
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.pr4_correct_production_record(p_record_id, p_patch, NULL, false);
$$;

CREATE OR REPLACE FUNCTION public.apply_production_record_correction(
  p_record_id text,
  p_patch jsonb,
  p_reason text
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.pr4_correct_production_record(p_record_id, p_patch, p_reason, true);
$$;

REVOKE ALL ON FUNCTION private.pr4_is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.pr4_is_admin() TO authenticated;
REVOKE ALL ON FUNCTION private.pr4_num(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.pr4_num(text) TO authenticated;
REVOKE ALL ON FUNCTION private.pr4_json_num(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.pr4_json_num(jsonb, text) TO authenticated;
REVOKE ALL ON FUNCTION private.pr4_round2(numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.pr4_round3(numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.pr4_strip_approval_json(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.pr4_strip_approval_json(jsonb) TO authenticated;
REVOKE ALL ON FUNCTION private.pr4_logs_preserved(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.pr4_logs_preserved(jsonb, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION private.pr4_input_rolls_preserved(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.pr4_input_rolls_preserved(jsonb, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION private.pr4_enforce_production_record_lock() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.pr4_enforce_production_record_lock() TO authenticated;
REVOKE ALL ON FUNCTION private.pr4_enforce_sfg_goods_lock() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.pr4_enforce_sfg_goods_lock() TO authenticated;
REVOKE ALL ON FUNCTION private.pr4_correct_production_record(text, jsonb, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.pr4_correct_production_record(text, jsonb, text, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.preview_production_record_correction(text, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.apply_production_record_correction(text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_production_record_correction(text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.apply_production_record_correction(text, jsonb, text) TO authenticated;
