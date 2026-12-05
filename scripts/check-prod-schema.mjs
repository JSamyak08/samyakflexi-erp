#!/usr/bin/env node
/**
 * Read-only pre-deploy schema verification for Samyak FlexiERP.
 *
 * Checks that every table, required column (added across recent migrations),
 * and RPC called by the frontend exists on the target Supabase PostgREST schema
 * BEFORE a Vercel frontend deploy goes live.
 *
 * Uses read-only GET requests against /rest/v1/ (PostgREST OpenAPI spec, with
 * read-only SELECT ... LIMIT 0 / OPTIONS fallbacks). Never performs writes or
 * invokes mutating RPCs.
 *
 * Usage:
 *   SUPABASE_URL=... SUPABASE_ANON_KEY=... npm run check:prod-schema
 *   VITE_SUPABASE_URL=... VITE_SUPABASE_ANON_KEY=... npm run check:prod-schema
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REQUIRED_TABLES = {
  purchase_orders: {
    columns: [
      'id', 'po_number', 'po_date', 'delivery_date', 'promised_delivery_date',
      'indent_number', 'indent_date',
      'vendor_id', 'vendor_name', 'vendor_details', 'category', 'items',
      'total_qty_kg', 'subtotal', 'tax_amount', 'total_amount',
      'payment_terms', 'logistic_details', 'notes', 'remarks', 'status',
      'source', 'linked_order_id', 'linked_order_name', 'linked_requirements',
      'revision_no', 'amendment_no', 'amended_at', 'amended_by', 'amendment_reason',
      'created_by', 'updated_at'
    ],
    migrationHint: {
      indent_number: '20261205100000_purchase_order_indents_and_numbering.sql',
      indent_date: '20261205100000_purchase_order_indents_and_numbering.sql',
      revision_no: '20261029140000_purchase_order_amendments.sql',
      amendment_no: '20261029140000_purchase_order_amendments.sql'
    }
  },
  purchase_order_revisions: { columns: ['id', 'po_number', 'revision_no'] },
  material_indents: { columns: ['id', 'payload'] },
  orders: {
    columns: [
      'id', 'job_name', 'order_qty_kg', 'status',
      'close_mode', 'closed_by', 'closed_at', 'close_reason', 'over_dispatch_warning',
      'job_details', 'print_active_slot'
    ]
  },
  production_records: {
    columns: [
      'id', 'order_id', 'job_name',
      'lamination_meters_l1', 'lamination_meters_l2', 'slitting_meters', 'pouching_meters',
      'actual_adhesive_gsm_l2',
      'meters_variance', 'printing_waste_meters',
      'lamination_waste_meters_l1', 'lamination_waste_meters_l2',
      'slitting_waste_meters', 'pouching_waste_meters', 'process_logs'
    ],
    migrationHint: {
      lamination_meters_l1: '20261118130000_production_process_meters.sql',
      lamination_meters_l2: '20261118130000_production_process_meters.sql',
      slitting_meters: '20261118130000_production_process_meters.sql',
      pouching_meters: '20261118130000_production_process_meters.sql',
      actual_adhesive_gsm_l2: '20261118130000_production_process_meters.sql',
      meters_variance: '20261201100000_meters_mandatory_and_variance_flag.sql',
      printing_waste_meters: '20261201100000_meters_mandatory_and_variance_flag.sql',
      lamination_waste_meters_l1: '20261201100000_meters_mandatory_and_variance_flag.sql',
      lamination_waste_meters_l2: '20261201100000_meters_mandatory_and_variance_flag.sql',
      slitting_waste_meters: '20261201100000_meters_mandatory_and_variance_flag.sql',
      pouching_waste_meters: '20261201100000_meters_mandatory_and_variance_flag.sql'
    }
  },
  production_record_flags: {
    columns: ['id', 'production_record_id', 'status'],
    migrationHint: { _table: '20261203100000_production_server_checks.sql' }
  },
  production_record_corrections: {
    columns: ['id', 'production_record_id'],
    migrationHint: { _table: '20261204100000_pr4_entry_locking_and_cascade_corrections.sql' }
  },
  job_masters: {
    columns: ['id', 'job_name', 'cylinder_sku', 'printing'],
    migrationHint: { printing: '20261202100000_wastage_allowances_and_job_printing.sql' }
  },
  inventory_rolls: {
    columns: [
      'id', 'barcode_id', 'purchase_rate',
      'vendor_name', 'batch_no', 'grn_no', 'parent_net_kg', 'parent_inward_at'
    ]
  },
  sfg_goods: {
    columns: ['id', 'order_id', 'sfg_batch_code', 'available_kg', 'total_net_kg', 'consumed_kg', 'is_opening_balance']
  },
  delivery_challans: { columns: ['id', 'challan_no', 'payload', 'challan_nature'] },
  dispatch_shipments: { columns: ['id', 'dispatch_id', 'order_id', 'job_name', 'packing_status', 'total_net_weight_kg', 'items', 'payload'] },
  dispatch_production_jobs: { columns: ['id', 'job_name', 'status'] },
  packing_list_consumptions: { columns: ['id'] },
  grns: { columns: ['id', 'deleted_by', 'deleted_at', 'delete_reason'] },
  grn_line_items: { columns: ['id', 'grn_id'] },
  clients: { columns: ['id', 'name', 'email'] },
  vendors: { columns: ['id', 'name'] },
  cylinders: { columns: ['id', 'sku', 'is_locked'] },
  inventory: { columns: ['id'] },
  inventory_ledger_entries: { columns: ['id'] },
  barcode_registry: { columns: ['barcode'] },
  deleted_barcodes: { columns: ['barcode'] },
  job_datasheets: { columns: ['id'] },
  job_card_specs: { columns: ['id'] },
  material_structure_templates: { columns: ['id'] },
  inks: { columns: ['id'] },
  film_substrates: { columns: ['id'] },
  printing_machines: { columns: ['id'] },
  press_board: { columns: ['id'] },
  production_schedules: { columns: ['id'] },
  order_confirmations: { columns: ['id'] },
  order_deadline_revisions: { columns: ['id'] },
  sales_quotations: { columns: ['id'] },
  certificate_of_analyses: { columns: ['id'] },
  pellet_inwards: { columns: ['id'] },
  pellet_consumptions: { columns: ['id'] },
  roll_consumption_exceptions: { columns: ['id'] },
  roll_conversions: { columns: ['id'] },
  high_scrap_registry: { columns: ['id'] },
  sfg_scrap_items: { columns: ['id'] },
  scrap_disposals: { columns: ['id'] },
  stock_adjustments: { columns: ['id'] },
  store_issue_transactions: { columns: ['id'] },
  role_permissions: { columns: ['role'] },
  system_settings: { columns: ['setting_key', 'setting_value'] },
  users: { columns: ['id', 'role', 'assigned_roles'] },
  employees: { columns: ['id'] },
  employee_attendance: { columns: ['id'] },
  salary_advances: { columns: ['id'] },
  salary_payments: { columns: ['id'] },
  email_settings: { columns: ['id'] },
  email_templates: { columns: ['id'] },
  erp_notifications: { columns: ['id'] },
  audit_logs: { columns: ['id'] },
  bug_reports: { columns: ['id'] },
  changelog_entries: { columns: ['id'] }
};

export const REQUIRED_RPCS = {
  allocate_indent_number: '20261205100000_purchase_order_indents_and_numbering.sql / 20261205110000_tighten_indent_rpc_role_gates.sql',
  release_indent_number: '20261205100000_purchase_order_indents_and_numbering.sql / 20261205110000_tighten_indent_rpc_role_gates.sql',
  save_material_indent: '20261205100000_purchase_order_indents_and_numbering.sql',
  create_consolidated_order_po_with_indent: '20261205100000_purchase_order_indents_and_numbering.sql / 20261205110000_tighten_indent_rpc_role_gates.sql',
  allocate_delivery_challan_no: '20261114020000_delivery_challan_once.sql',
  release_delivery_challan_no: '20261114020000_delivery_challan_once.sql',
  allocate_packing_list_no: '20261121130000_packing_list_numbers.sql',
  release_packing_list_no: '20261121130000_packing_list_numbers.sql',
  allocate_order_id: '20261112130000_allocate_order_id.sql',
  allocate_job_master_id: '20261110120000_cylinder_sku_allocation.sql',
  allocate_cylinder_sku: '20261110120000_cylinder_sku_allocation.sql',
  release_cylinder_sku: '20261110120000_cylinder_sku_allocation.sql',
  allocate_pellet_grn_number: null,
  save_grn_with_lines: null,
  delete_inward_qc_inspection: '20261105120000_delete_inward_qc_inspection.sql',
  save_pellet_inward_with_grn: null,
  save_printing_sfg_lot: '20261125160000_retired_order_ids_and_sfg_lot_owner.sql',
  save_consume_child_rolls: null,
  record_dispatch_packing_consumption: null,
  packing_gain_loss_report: null,
  record_printing_wastage: '20261113210000_wastage_pct_of_dispatch.sql',
  preview_production_record_correction: '20261204100000_pr4_entry_locking_and_cascade_corrections.sql',
  apply_production_record_correction: '20261204100000_pr4_entry_locking_and_cascade_corrections.sql',
  post_roll_conversion: '20261125120000_direct_roll_slitting.sql',
  reverse_roll_conversion: '20261125120000_direct_roll_slitting.sql',
  complete_print_run: null,
  record_print_run: '20261101193000_one_active_print_run_and_utilization.sql',
  hold_print_run: '20261107150000_hold_print_job.sql',
  restart_held_print_run: null,
  print_machine_run_idle: null,
  preview_sfg_consumption_revert: null,
  revert_sfg_consumption: null,
  preview_delete_inventory_items: null,
  delete_inventory_items: null,
  list_deleted_barcodes: null,
  deleted_barcode_hits: null,
  record_audit_log: '20261103041322_audit_reads_and_one_print_run.sql'
};

export function loadEnvFiles(cwd = process.cwd()) {
  for (const filename of ['.env.local', '.env']) {
    const filePath = path.join(cwd, filename);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  }
}

export function checkOpenApiSpec(spec, { tables = REQUIRED_TABLES, rpcs = REQUIRED_RPCS } = {}) {
  const definitions = spec?.definitions && typeof spec.definitions === 'object' ? spec.definitions : {};
  const paths = spec?.paths && typeof spec.paths === 'object' ? spec.paths : {};
  const missingTables = [];
  const missingColumns = [];
  const missingRpcs = [];

  for (const [table, meta] of Object.entries(tables)) {
    const def = definitions[table];
    if (!def) {
      missingTables.push({ table, hint: meta?.migrationHint?._table || null });
      continue;
    }
    const props = def.properties && typeof def.properties === 'object' ? def.properties : null;
    if (!props) continue;
    for (const column of meta.columns || []) {
      if (!Object.prototype.hasOwnProperty.call(props, column)) {
        missingColumns.push({
          table,
          column,
          hint: meta?.migrationHint?.[column] || meta?.migrationHint?._table || null
        });
      }
    }
  }

  for (const [rpc, hint] of Object.entries(rpcs)) {
    if (!Object.prototype.hasOwnProperty.call(paths, `/rpc/${rpc}`)) {
      missingRpcs.push({ rpc, hint });
    }
  }

  return {
    ok: missingTables.length === 0 && missingColumns.length === 0 && missingRpcs.length === 0,
    missingTables,
    missingColumns,
    missingRpcs
  };
}

export async function checkProdSchema({
  supabaseUrl,
  supabaseKey,
  fetchFn = globalThis.fetch,
  tables = REQUIRED_TABLES,
  rpcs = REQUIRED_RPCS
} = {}) {
  const url = String(supabaseUrl || '').trim().replace(/\/+$/, '');
  const key = String(supabaseKey || '').trim();
  if (!url || !key) {
    throw new Error('SUPABASE_URL / VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY / VITE_SUPABASE_ANON_KEY are required.');
  }

  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    Accept: 'application/json'
  };

  const openApiRes = await fetchFn(`${url}/rest/v1/`, { method: 'GET', headers });
  if (openApiRes.ok) {
    const spec = await openApiRes.json();
    if (spec && spec.definitions && spec.paths) {
      return checkOpenApiSpec(spec, { tables, rpcs });
    }
  }

  // Fallback when PostgREST OpenAPI document is disabled: read-only SELECT ... LIMIT 0 & OPTIONS /rpc/
  const missingTables = [];
  const missingColumns = [];
  const missingRpcs = [];

  for (const [table, meta] of Object.entries(tables)) {
    const cols = (meta.columns && meta.columns.length > 0 ? meta.columns : ['*']).join(',');
    const res = await fetchFn(`${url}/rest/v1/${table}?select=${encodeURIComponent(cols)}&limit=0`, {
      method: 'GET',
      headers
    });
    if (res.ok) continue;
    let body = {};
    try { body = await res.json(); } catch { /* ignore */ }
    const msg = `${body?.message || ''} ${body?.details || ''}`;
    if (res.status === 404 || body?.code === 'PGRST205' || /could not find the table/i.test(msg)) {
      missingTables.push({ table, hint: meta?.migrationHint?._table || null });
    } else if (body?.code === 'PGRST204' || /could not find the ['"]?([a-z0-9_]+)['"]? column/i.test(msg)) {
      const match = msg.match(/could not find the ['"]?([a-z0-9_]+)['"]? column/i);
      const col = match?.[1] || cols;
      missingColumns.push({ table, column: col, hint: meta?.migrationHint?.[col] || null });
    } else {
      throw new Error(`Unexpected response checking ${table}: HTTP ${res.status} ${msg}`);
    }
  }

  for (const [rpc, hint] of Object.entries(rpcs)) {
    const res = await fetchFn(`${url}/rest/v1/rpc/${rpc}`, { method: 'OPTIONS', headers });
    if (res.status === 404) {
      missingRpcs.push({ rpc, hint });
    }
  }

  return {
    ok: missingTables.length === 0 && missingColumns.length === 0 && missingRpcs.length === 0,
    missingTables,
    missingColumns,
    missingRpcs
  };
}

async function main() {
  loadEnvFiles();
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) {
    console.error('Error: set SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY / VITE_SUPABASE_ANON_KEY.');
    process.exit(1);
  }
  const result = await checkProdSchema({ supabaseUrl: url, supabaseKey: key });
  if (result.ok) {
    console.log(
      `Schema check PASSED for ${url}: ${Object.keys(REQUIRED_TABLES).length} tables and ${Object.keys(REQUIRED_RPCS).length} RPCs verified.`
    );
    return;
  }

  console.error(`Schema check FAILED for ${url}:`);
  for (const item of result.missingTables) {
    console.error(`  - Missing table: ${item.table}${item.hint ? ` (migration: ${item.hint})` : ''}`);
  }
  for (const item of result.missingColumns) {
    console.error(`  - Missing column: ${item.table}.${item.column}${item.hint ? ` (migration: ${item.hint})` : ''}`);
  }
  for (const item of result.missingRpcs) {
    console.error(`  - Missing RPC: ${item.rpc}${item.hint ? ` (migration: ${item.hint})` : ''}`);
  }
  process.exit(1);
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isCli) {
  main().catch((err) => {
    console.error('Schema check error:', err?.message || err);
    process.exit(1);
  });
}
