import { supabase, isSupabaseConfigured } from './supabaseClient';
import { ensureValidSession } from './supabaseDataService';
import { paginateQuery } from '../utils/supabasePagination';

function rpcError(error, fallback) {
  const err = new Error(error?.message || fallback);
  err.code = error?.code || '';
  err.details = error?.details || '';
  return err;
}

export async function previewProductionRecordCorrection(recordId, patch) {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase database connection is not available.');
  }
  await ensureValidSession();
  const { data, error } = await supabase.rpc('preview_production_record_correction', {
    p_record_id: String(recordId || ''),
    p_patch: patch || {}
  });
  if (error) {
    throw rpcError(error, 'Could not preview downstream correction impact.');
  }
  return data || {};
}

export async function applyProductionRecordCorrection(recordId, patch, reason) {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase database connection is not available.');
  }
  await ensureValidSession();
  const { data, error } = await supabase.rpc('apply_production_record_correction', {
    p_record_id: String(recordId || ''),
    p_patch: patch || {},
    p_reason: String(reason || '').trim()
  });
  if (error) {
    throw rpcError(error, 'Could not apply production record correction.');
  }
  return data || {};
}

export async function fetchProductionRecordCorrections(recordId) {
  if (!isSupabaseConfigured() || !recordId) return [];
  try {
    const data = await paginateQuery(
      () => supabase
        .from('production_record_corrections')
        .select('*')
        .eq('production_record_id', String(recordId))
        .order('corrected_at', { ascending: false })
        .order('id', { ascending: true }),
      { label: 'production_record_corrections' }
    );
    if (!Array.isArray(data)) return [];
    return data.map((row) => ({
      id: row.id,
      productionRecordId: row.production_record_id,
      orderId: row.order_id,
      jobCode: row.job_code,
      jobName: row.job_name,
      reason: row.reason,
      changes: Array.isArray(row.changes) ? row.changes : [],
      downstreamChanges: Array.isArray(row.downstream_changes) ? row.downstream_changes : [],
      correctedById: row.corrected_by_id,
      correctedByName: row.corrected_by_name,
      correctedByRole: row.corrected_by_role,
      correctedAt: row.corrected_at
    }));
  } catch {
    return [];
  }
}
