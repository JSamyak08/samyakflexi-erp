import { isSupabaseConfigured, supabase } from './supabaseClient.js';

/**
 * Lightweight on-demand barcode existence lookup for inventory_rolls.
 * Imports only supabaseClient (with explicit .js extension) so both Vite
 * and native Node ESM tests can import it statically without circular
 * dependencies or dynamic-import bundle warnings.
 */
export async function fetchInventoryRollsByBarcodesMinimal(barcodes = [], { client = supabase } = {}) {
  if (client === supabase && !isSupabaseConfigured()) {
    return [];
  }
  const uniqueCodes = [];
  const seen = new Set();
  for (const raw of barcodes || []) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueCodes.push(clean);
  }
  if (uniqueCodes.length === 0) return [];

  const rows = [];
  const chunkSize = 150;
  for (let i = 0; i < uniqueCodes.length; i += chunkSize) {
    const batch = uniqueCodes.slice(i, i + chunkSize);
    const { data, error } = await client
      .from('inventory_rolls')
      .select('barcode_id')
      .in('barcode_id', batch)
      .order('barcode_id', { ascending: true });
    if (error) {
      throw new Error(`Failed loading inventory_rolls by barcodes: ${error.message || error}`);
    }
    if (Array.isArray(data)) rows.push(...data);
  }
  return rows;
}
