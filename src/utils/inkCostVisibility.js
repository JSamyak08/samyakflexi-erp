/**
 * Ink rates, prices, and cost totals.
 * The plant calls the press user a Machine Operator. In this app that
 * account role is Printing Operator. Shop Floor Operator is hidden the
 * same way. A person who also holds another role still sees ink costing,
 * because that other role keeps it.
 */
import { assignedRolesOf } from '../assignedRoles.js';

export const INK_COST_HIDDEN_ROLES = ['Printing Operator', 'Shop Floor Operator', 'Lamination Operator'];

export function canSeeInkCosting(user) {
  const roles = assignedRolesOf(user);
  if (!roles.length) return true;
  return roles.some((role) => !INK_COST_HIDDEN_ROLES.includes(role));
}

function inkText(item) {
  return [
    item?.category,
    item?.filmType,
    item?.itemName,
    item?.itemType,
    item?.shade,
    item?.sfgType
  ].filter(Boolean).join(' ').toLowerCase();
}

/** Printing ink stock. Adhesive and plain solvent rows are not ink. */
export function isInkCostItem(item) {
  if (!item || typeof item !== 'object') return false;
  const text = inkText(item);
  if (!text) return false;
  if (text.includes('adhesive') || text.includes('hardener')) return false;
  if (text.includes('printing ink') || text.includes('liquid ink')) return true;
  if (text.includes('inks &') || text.includes('ink &')) return true;
  return /\binks?\b/.test(text);
}
