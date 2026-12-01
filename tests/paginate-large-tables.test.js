import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SUPABASE_PAGE_SIZE,
  chunkValues,
  fetchAllPages,
  paginateQuery
} from '../src/utils/supabasePagination.js';
import { fetchPayloadRecords } from '../src/services/businessRecords.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeMockSupabase(rowsByTable, { serverCap = 1000 } = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      const state = {
        table,
        selectArgs: null,
        orders: [],
        filters: [],
        range: null
      };
      const builder = {
        select(columns) {
          state.selectArgs = columns;
          return builder;
        },
        order(column, opts = {}) {
          state.orders.push({ column, ...opts });
          return builder;
        },
        eq(column, value) {
          state.filters.push({ op: 'eq', column, value });
          return builder;
        },
        in(column, values) {
          state.filters.push({ op: 'in', column, values });
          return builder;
        },
        range(from, to) {
          state.range = [from, to];
          calls.push({ ...state, orders: [...state.orders], filters: [...state.filters] });
          const allRows = rowsByTable[table] || [];
          const cappedTo = Math.min(to, from + serverCap - 1);
          const slice = allRows.slice(from, cappedTo + 1);
          return Promise.resolve({ data: slice, error: null });
        }
      };
      return builder;
    }
  };
}

test('fetchAllPages returns all 2,500 rows across 3 pages when server caps responses at 1,000 rows', async () => {
  const total = 2500;
  const rows = Array.from({ length: total }, (_, index) => ({
    barcode_id: `RM-BC-20261029-${String(index + 1).padStart(5, '0')}`,
    inward_datetime: new Date(Date.UTC(2026, 9, 29, 0, index)).toISOString(),
    available_weight_kg: 192.15
  }));
  const mockSupabase = makeMockSupabase({ inventory_rolls: rows }, { serverCap: 1000 });

  const result = await fetchAllPages(
    (from) => mockSupabase
      .from('inventory_rolls')
      .select('*')
      .order('inward_datetime', { ascending: false, nullsFirst: false })
      .order('barcode_id', { ascending: true })
      .range(from, from + 999),
    { pageSize: SUPABASE_PAGE_SIZE }
  );

  assert.equal(result.length, 2500);
  assert.equal(result[0].barcode_id, 'RM-BC-20261029-00001');
  assert.equal(result[999].barcode_id, 'RM-BC-20261029-01000');
  assert.equal(result[1000].barcode_id, 'RM-BC-20261029-01001');
  assert.equal(result[2499].barcode_id, 'RM-BC-20261029-02500');
  assert.deepEqual(
    mockSupabase.calls.map((c) => c.range),
    [[0, 999], [1000, 1999], [2000, 2999]]
  );
  assert.deepEqual(mockSupabase.calls[0].orders, [
    { column: 'inward_datetime', ascending: false, nullsFirst: false },
    { column: 'barcode_id', ascending: true }
  ]);
});

test('paginateQuery handles exact page-size multiples (2,000 rows) and empty tables', async () => {
  const exactRows = Array.from({ length: 2000 }, (_, i) => ({ id: `ROW-${i + 1}` }));
  const exactMock = makeMockSupabase({ production_records: exactRows }, { serverCap: 1000 });

  const exactResult = await paginateQuery(() =>
    exactMock
      .from('production_records')
      .select('*')
      .order('recorded_at', { ascending: false, nullsFirst: false })
      .order('id', { ascending: true })
  );
  assert.equal(exactResult.length, 2000);
  assert.deepEqual(
    exactMock.calls.map((c) => c.range),
    [[0, 999], [1000, 1999], [2000, 2999]]
  );

  const emptyMock = makeMockSupabase({ production_records: [] }, { serverCap: 1000 });
  const emptyResult = await paginateQuery(() =>
    emptyMock.from('production_records').select('*').order('id', { ascending: true })
  );
  assert.deepEqual(emptyResult, []);
  assert.deepEqual(emptyMock.calls.map((c) => c.range), [[0, 999]]);
});

test('fetchPayloadRecords paginates stock_adjustments past 1,000 rows (2,500 rows)', async () => {
  const stockAdjustments = Array.from({ length: 2500 }, (_, i) => ({
    id: `ADJ-${String(i + 1).padStart(4, '0')}`,
    payload: {
      id: `ADJ-${String(i + 1).padStart(4, '0')}`,
      type: 'Physical Reconciliation',
      deltaKg: 1.5
    }
  }));
  const mockSupabase = makeMockSupabase({ stock_adjustments: stockAdjustments }, { serverCap: 1000 });

  const result = await fetchPayloadRecords(mockSupabase, 'stock_adjustments');
  assert.equal(result.length, 2500);
  assert.equal(result[0].id, 'ADJ-0001');
  assert.equal(result[2499].id, 'ADJ-2500');
  assert.deepEqual(
    mockSupabase.calls.map((c) => c.range),
    [[0, 999], [1000, 1999], [2000, 2999]]
  );
  assert.deepEqual(mockSupabase.calls[0].orders, [
    { column: 'created_at', ascending: false, nullsFirst: false },
    { column: 'id', ascending: true }
  ]);
});

test('chunkValues splits barcode lists into 150-item URL-safe batches', () => {
  const items = Array.from({ length: 305 }, (_, i) => `BC-${i + 1}`);
  const batches = chunkValues(items, 150);
  assert.equal(batches.length, 3);
  assert.equal(batches[0].length, 150);
  assert.equal(batches[1].length, 150);
  assert.equal(batches[2].length, 5);
});

test('source queries for rolls, production records, ledger, and adjustments paginate with stable tie-breaks', () => {
  const dataService = fs.readFileSync(path.join(root, 'src/services/supabaseDataService.js'), 'utf8');
  const inventoryUi = fs.readFileSync(path.join(root, 'src/components/InventoryManagement.jsx'), 'utf8');
  const scannerUi = fs.readFileSync(path.join(root, 'src/components/UniversalBarcodeScannerModal.jsx'), 'utf8');

  const rollsFn = dataService.slice(
    dataService.indexOf('export async function fetchInventoryRolls'),
    dataService.indexOf('export async function fetchRollConsumptionExceptions')
  );
  assert.match(rollsFn, /fetchAllPages\(/);
  assert.match(rollsFn, /\.order\('inward_datetime',\s*\{\s*ascending:\s*false,\s*nullsFirst:\s*false\s*\}\)/);
  assert.match(rollsFn, /\.order\('barcode_id',\s*\{\s*ascending:\s*true\s*\}\)/);
  assert.match(rollsFn, /\.range\(from,\s*from \+ 999\)/);
  assert.match(rollsFn, /barcodeId:\s*r\.barcode_id/);

  const prodFn = dataService.slice(
    dataService.indexOf('export async function fetchProductionRecords'),
    dataService.indexOf('export async function saveProductionRecordToSupabase')
  );
  assert.match(prodFn, /paginateQuery\(/);
  assert.match(prodFn, /\.order\('recorded_at',\s*\{\s*ascending:\s*false,\s*nullsFirst:\s*false\s*\}\)/);
  assert.match(prodFn, /\.order\('id',\s*\{\s*ascending:\s*true\s*\}\)/);

  const balFn = dataService.slice(
    dataService.indexOf('export async function fetchRecordBalanceRolls'),
    dataService.indexOf('export async function saveInventoryRollToSupabase')
  );
  assert.match(balFn, /paginateQuery\(/);
  assert.match(balFn, /\.order\('id',\s*\{\s*ascending:\s*true\s*\}\)/);

  assert.match(inventoryUi, /paginateQuery\(\(\)\s*=>[\s\S]*from\('inventory_ledger_entries'\)/);
  assert.match(inventoryUi, /paginateQuery\(\(\)\s*=>\s*supabase\.from\('inventory'\)\.select\('id'\)\.order\('id'/);
  assert.match(inventoryUi, /paginateQuery\(\(\)\s*=>\s*supabase\.from\('inventory_rolls'\)\.select\('barcode_id'\)\.order\('barcode_id'/);
  assert.match(scannerUi, /paginateQuery\(/);

  const attendanceFn = dataService.slice(
    dataService.indexOf('export async function fetchEmployeeAttendanceFromSupabase'),
    dataService.indexOf('export async function saveEmployeeAttendanceToSupabase')
  );
  assert.match(attendanceFn, /paginateQuery\(/);
  assert.match(attendanceFn, /\.order\('date',\s*\{\s*ascending:\s*false,\s*nullsFirst:\s*false\s*\}\)/);
  assert.match(attendanceFn, /\.order\('id',\s*\{\s*ascending:\s*true\s*\}\)/);
});

test('fetchAllPages and paginateQuery throw when a table exceeds 100,000 rows instead of silently truncating', async () => {
  const exactTotal = 100000;
  const exactResult = await fetchAllPages(async (from, to) => {
    const end = Math.min(to, from + 999, exactTotal - 1);
    const count = end >= from ? (end - from + 1) : 0;
    return {
      data: Array.from({ length: count }, (_, idx) => ({ id: from + idx + 1 })),
      error: null
    };
  });
  assert.equal(exactResult.length, 100000);

  const overTotal = 100001;
  await assert.rejects(
    fetchAllPages(async (from, to) => {
      const end = Math.min(to, from + 999, overTotal - 1);
      const count = end >= from ? (end - from + 1) : 0;
      return {
        data: Array.from({ length: count }, (_, idx) => ({ id: from + idx + 1 })),
        error: null
      };
    }),
    /exceeded.*100,000-row limit/i
  );

  // Also verify custom maxRows throws cleanly
  const rows2500 = Array.from({ length: 2500 }, (_, i) => ({ id: `R-${i + 1}` }));
  const mockSupabase = makeMockSupabase({ employee_attendance: rows2500 }, { serverCap: 1000 });
  await assert.rejects(
    paginateQuery(
      () => mockSupabase.from('employee_attendance').select('*').order('date', { ascending: false }).order('id', { ascending: true }),
      { maxRows: 2000 }
    ),
    /exceeded.*2,000-row limit/i
  );
});

test('fetchAllPages and paginateQuery fail cleanly when a page fails midway instead of returning partial rows', async () => {
  let attempts = 0;
  await assert.rejects(
    fetchAllPages(async (from, to) => {
      attempts += 1;
      if (attempts === 1) {
        assert.deepEqual([from, to], [0, 999]);
        return {
          data: Array.from({ length: 1000 }, (_, i) => ({ id: `ROW-${i + 1}` })),
          error: null
        };
      }
      assert.deepEqual([from, to], [1000, 1999]);
      return {
        data: null,
        error: new Error('gateway timeout on page 2')
      };
    }),
    /gateway timeout on page 2/i
  );
  assert.equal(attempts, 2);

  // Also verify midway rejected promise bubbles up cleanly through paginateQuery
  let pageCount = 0;
  await assert.rejects(
    paginateQuery(() => ({
      range(from, to) {
        pageCount += 1;
        if (pageCount === 1) {
          assert.deepEqual([from, to], [0, 999]);
          return Promise.resolve({
            data: Array.from({ length: 1000 }, (_, i) => ({ id: `ATT-${i + 1}` })),
            error: null
          });
        }
        return Promise.reject(new Error('network drop midway'));
      }
    })),
    /network drop midway/i
  );
  assert.equal(pageCount, 2);
});
