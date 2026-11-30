import test from 'node:test';
import assert from 'node:assert/strict';
import { canSeeInkCosting, isInkCostItem } from '../src/utils/inkCostVisibility.js';

test('Printing Operator and Shop Floor Operator do not see ink costing, and any other role still does', () => {
  assert.equal(canSeeInkCosting({ role: 'Printing Operator' }), false);
  assert.equal(canSeeInkCosting({ role: 'Printing Operator', roles: ['Printing Operator'] }), false);
  assert.equal(canSeeInkCosting({ role: 'Shop Floor Operator' }), false);
  assert.equal(canSeeInkCosting({ role: 'Shop Floor Operator', roles: ['Shop Floor Operator', 'Printing Operator'] }), false);
  assert.equal(canSeeInkCosting({ role: 'Admin' }), true);
  assert.equal(canSeeInkCosting({ role: 'Printing Operator', roles: ['Printing Operator', 'Admin'] }), true);
  assert.equal(canSeeInkCosting({ role: 'Shop Floor Operator', roles: ['Shop Floor Operator', 'Plant Manager'] }), true);
  assert.equal(canSeeInkCosting({ role: 'Plant Manager' }), true);
  assert.equal(canSeeInkCosting(null), true);
});

test('ink stock is recognized without treating adhesive as ink', () => {
  assert.equal(isInkCostItem({ category: 'Printing Inks', itemName: 'Process Cyan' }), true);
  assert.equal(isInkCostItem({ filmType: 'Liquid Inks', itemName: 'Magenta' }), true);
  assert.equal(isInkCostItem({ category: 'Inks & Solvents', itemName: 'Ethyl acetate' }), true);
  assert.equal(isInkCostItem({ category: 'Film Substrates', filmType: 'PET', itemName: 'PET 12' }), false);
  assert.equal(isInkCostItem({ category: 'Adhesives', itemName: 'Solventless adhesive' }), false);
});
