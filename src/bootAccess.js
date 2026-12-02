import { SFG_VIEW_ONLY_ROLES } from './sfgStoreAccess.js';

/**
 * Which boot reads and browser caches a signed-in role may keep.
 * A user may have several plant roles. Access is the union of those roles.
 * Admin can open every module. user_management, audit_logs, and bug_reports
 * stay Admin-only, matching isTabAllowed. changelog is Admin and Production
 * Manager only. my_bug_reports is open to every signed-in role, including
 * Printing Operator and Shop Floor Operator.
 * Payroll tables stay with Admin and HR even when the employees flag is on
 * for another role, because that screen does not load them.
 */

function asRoleList(roleOrRoles) {
  if (Array.isArray(roleOrRoles)) {
    return roleOrRoles
      .filter((role) => typeof role === 'string' && role.trim())
      .map((role) => role.trim());
  }
  if (typeof roleOrRoles === 'string' && roleOrRoles.trim()) return [roleOrRoles.trim()];
  return [];
}

function permissionOpensModule(permissions, moduleKey) {
  const value = permissions?.[moduleKey];
  if (value === true) return true;
  // "view" is supported for SFG / FG Store and read-only Lamination view (Store Manager).
  return (moduleKey === 'sfg_store' || moduleKey === 'lamination') && value === 'view';
}

export function roleHasModule(matrix, roleOrRoles, moduleKey) {
  const roles = asRoleList(roleOrRoles);
  if (!roles.length || !moduleKey) return false;
  if (moduleKey === 'changelog') {
    return roles.includes('Admin') || roles.includes('Production Manager');
  }
  if (roles.includes('Admin')) return true;
  if (moduleKey === 'my_bug_reports') return true;
  if (moduleKey === 'stock_count_corrections') {
    return roles.some((role) => (
      role === 'Admin'
      || role === 'Plant Manager'
      || role === 'Production Manager'
      || role === 'Store Manager'
    ));
  }
  if (moduleKey === 'user_management' || moduleKey === 'audit_logs' || moduleKey === 'bug_reports') return false;
  return roles.some((role) => permissionOpensModule(matrix?.[role], moduleKey));
}

/**
 * SFG / FG Store edits. Boolean true on sfg_store grants edit. The string
 * "view" does not, even when that same role can write Inventory or Printing.
 * A different assigned role still grants edit when its own row would have
 * granted it before this screen was view-only.
 */
const SFG_GOODS_WRITE_MODULES = ['production_records', 'inventory', 'printing_scheduler'];

export function roleCanEditSfgStore(matrix, roleOrUser) {
  const roles = namesOf(roleOrUser);
  if (roles.includes('Admin')) return true;
  return roles.some((role) => {
    // These two roles open the store to look up rolls and print tags.
    // Their own row never grants a store edit, even when sfg_store is true
    // or Inventory and the Printing Scheduler are full write.
    if (SFG_VIEW_ONLY_ROLES.includes(role)) return false;
    const permissions = matrix?.[role];
    if (!permissions) return false;
    if (permissions.sfg_store === true) return true;
    if (permissions.sfg_store === 'view') return false;
    return SFG_GOODS_WRITE_MODULES.some((key) => permissions[key] === true);
  });
}

export function roleCanEditLamination(matrix, roleOrUser) {
  const roles = namesOf(roleOrUser);
  if (roles.includes('Admin')) return true;
  return roles.some((role) => matrix?.[role]?.lamination === true);
}

export function roleNeedsAny(matrix, roleOrRoles, moduleKeys) {
  return (moduleKeys || []).some((key) => roleHasModule(matrix, roleOrRoles, key));
}

export function canReadPayroll(roleOrRoles) {
  const roles = asRoleList(roleOrRoles);
  return (
    roles.includes('Admin') ||
    roles.includes('HR & Payroll Manager') ||
    roles.includes('Accounts Manager') ||
    roles.includes('Accounts')
  );
}

export const BOOT_NEEDS = {
  orders: ['dashboard', 'orders', 'job_punching', 'sales', 'production_records', 'printing_scheduler', 'lamination', 'dispatch', 'inventory', 'scrap_analytics'],
  jobMasters: ['job_masters', 'job_punching', 'orders', 'cylinders', 'printing_scheduler', 'lamination', 'production_records'],
  inventory: ['inventory', 'material_indents', 'purchase_orders', 'production_records', 'printing_scheduler', 'lamination', 'ink_management', 'pellet_fuel', 'dispatch'],
  cylinders: ['cylinders', 'job_masters', 'printing_scheduler', 'orders'],
  vendors: ['vendors', 'purchase_orders', 'inventory', 'ink_management', 'pellet_fuel'],
  clients: ['clients', 'sales', 'orders', 'job_punching', 'dispatch'],
  machines: ['printing_scheduler', 'lamination', 'production_records', 'doc_settings', 'material_indents'],
  schedules: ['printing_scheduler', 'production_records'],
  grns: ['inventory', 'purchase_orders', 'pellet_fuel'],
  productionRecords: ['dashboard', 'production_records', 'scrap_analytics', 'printing_scheduler', 'dispatch'],
  datasheets: ['job_masters', 'production_records', 'scrap_analytics', 'job_punching'],
  rolls: ['inventory', 'material_indents', 'production_records', 'printing_scheduler', 'lamination'],
  shipments: ['dispatch', 'sales', 'inventory', 'scrap_analytics'],
  inks: ['ink_management', 'inventory'],
  sfg: ['production_records', 'inventory', 'printing_scheduler', 'lamination', 'sfg_store'],
  laminationRuns: ['lamination', 'production_records', 'sfg_store', 'dashboard'],
  challans: ['dispatch', 'sales', 'inventory', 'scrap_analytics'],
  coas: ['inventory', 'production_records', 'dispatch'],
  // Fuel rows are not part of Inventory or the printing scheduler.
  // Operators keep those screens without reading the pellet book.
  pellets: ['pellet_fuel'],
  purchaseOrders: ['purchase_orders', 'inventory'],
  indents: ['material_indents', 'inventory'],
  barcodes: ['barcodes'],
  ocns: ['job_punching', 'orders', 'sales'],
};

const MODULE_CACHE_KEYS = {
  job_punching: ['samyak_cache_order_confirmations'],
  orders: ['samyak_cache_orders'],
  job_masters: ['samyak_cache_job_masters', 'samyak_cache_job_datasheets'],
  inventory: ['samyak_cache_inventory', 'samyak_cache_grns', 'samyak_cache_inventory_rolls'],
  cylinders: ['samyak_cache_cylinders'],
  vendors: ['samyak_cache_vendors'],
  clients: ['samyak_cache_clients'],
  printing_scheduler: ['samyak_cache_printing_machines', 'samyak_cache_production_schedules'],
  production_records: ['samyak_cache_production_records', 'samyak_cache_certificate_of_analyses'],
  ink_management: ['samyak_cache_inks'],
  dispatch: ['samyak_cache_dispatch_shipments', 'samyak_cache_delivery_challans'],
  sfg_store: ['samyak_cache_sfg_goods'],
  pellet_fuel: ['samyak_cache_pellet_inwards', 'samyak_cache_pellet_consumptions'],
  barcodes: ['samyak_cache_barcode_registry'],
  purchase_orders: ['samyak_cache_purchase_orders'],
  audit_logs: ['samyak_cache_audit_logs', 'samyak_erp_audit_logs'],
};

const PAYROLL_CACHE_KEYS = [
  'samyak_cache_employees',
  'samyak_cache_employee_attendance',
  'samyak_cache_salary_advances',
  'samyak_cache_salary_payments',
];

const LANDING_ORDER = [
  'dashboard',
  'production_records',
  'printing_scheduler',
  'inventory',
  'purchase_orders',
  'material_indents',
  'sales',
  'job_punching',
  'orders',
  'dispatch',
  'lamination',
  'sfg_store',
  'ink_management',
  'pellet_fuel',
  'cylinders',
  'job_masters',
  'clients',
  'vendors',
  'barcodes',
  'scrap_analytics',
  'employees',
];

/**
 * First module this person can open. Dashboard is first only when the
 * matrix allows it. Printing and shop-floor operators land on Printing,
 * and a Store Manager lands on Inventory.
 */
function namesOf(roleOrUser) {
  if (roleOrUser && typeof roleOrUser === 'object' && !Array.isArray(roleOrUser)) {
    return asRoleList([
      ...(Array.isArray(roleOrUser.roles) ? roleOrUser.roles : []),
      ...(Array.isArray(roleOrUser.assigned_roles) ? roleOrUser.assigned_roles : []),
      roleOrUser.role,
    ]);
  }
  return asRoleList(roleOrUser);
}

export function firstAllowedModule(matrix, roleOrUser) {
  const roles = namesOf(roleOrUser);
  if (roles.includes('Admin')) return 'dashboard';
  const allowed = LANDING_ORDER.find((key) => roleHasModule(matrix, roles, key));
  return allowed || 'dashboard';
}

/**
 * Direct links to a module this person cannot open land on their first
 * allowed module. An allowed tab is left as it is. A denied tab with no
 * allowed home stays put so the caller does not navigate in a loop.
 */
export function nextModuleForDeniedTab(matrix, roleOrUser, tabKey) {
  const roles = namesOf(roleOrUser);
  if (roleHasModule(matrix, roles, tabKey)) return tabKey;
  const home = firstAllowedModule(matrix, roleOrUser);
  if (home && home !== tabKey && roleHasModule(matrix, roles, home)) return home;
  return tabKey;
}

export function cachesToDrop(matrix, role) {
  const keys = [];
  Object.entries(MODULE_CACHE_KEYS).forEach(([moduleKey, storageKeys]) => {
    if (!roleHasModule(matrix, role, moduleKey)) keys.push(...storageKeys);
  });
  if (!canReadPayroll(role)) keys.push(...PAYROLL_CACHE_KEYS);
  return [...new Set(keys)];
}
