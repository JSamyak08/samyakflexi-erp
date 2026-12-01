-- Tidy follow-up to 20261203100000_production_server_checks.sql:
-- Remove Supabase's default write privileges on public.production_record_flags
-- from PUBLIC, anon, and authenticated, leaving authenticated SELECT-only.
-- The SECURITY DEFINER trigger on public.production_records still populates flags.

REVOKE ALL ON TABLE public.production_record_flags FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.production_record_flags TO authenticated;
