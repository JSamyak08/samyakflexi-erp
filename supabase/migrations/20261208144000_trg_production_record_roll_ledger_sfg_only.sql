-- Narrow private.trg_production_record_roll_ledger() so output-roll-only saves
-- inside process_logs (e.g. outputRolls / rollsBreakdown) do not re-post the
-- roll consumption ledger when process_logs -> 'sfgConsumptions' has not changed.

CREATE OR REPLACE FUNCTION private.trg_production_record_roll_ledger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM private.sync_job_roll_issues(OLD.order_id, OLD.id, 'production_record_delete', NULL::jsonb);
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.materials_list IS NOT DISTINCT FROM NEW.materials_list
     AND OLD.input_rolls_list IS NOT DISTINCT FROM NEW.input_rolls_list
     AND (OLD.process_logs -> 'sfgConsumptions') IS NOT DISTINCT FROM (NEW.process_logs -> 'sfgConsumptions')
     AND OLD.sfg_consumptions IS NOT DISTINCT FROM NEW.sfg_consumptions
     AND OLD.order_id IS NOT DISTINCT FROM NEW.order_id
     AND OLD.job_name IS NOT DISTINCT FROM NEW.job_name
     AND OLD.job_code IS NOT DISTINCT FROM NEW.job_code
  THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    PERFORM private.sync_job_roll_issues(
      NEW.order_id,
      NEW.id,
      'production_record',
      to_jsonb(private.record_consumption_line_keys(
        OLD.input_rolls_list,
        OLD.materials_list,
        COALESCE(OLD.sfg_consumptions, OLD.process_logs -> 'sfgConsumptions')
      ))
    );
    RETURN NEW;
  END IF;

  PERFORM private.sync_job_roll_issues(NEW.order_id, NEW.id, 'production_record', NULL::jsonb);
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_production_record_roll_ledger() FROM PUBLIC, anon, authenticated;
