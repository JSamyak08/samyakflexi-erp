import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import {
  HISTORICAL_INVENTORY_ROLL_STATUSES,
  LIVE_ROLLS_POSTGREST_OR_FILTER,
  hydrateMissingRollsForRecord,
  isHistoricalRollStatus,
  isLiveInventoryRoll,
  isRealStockReconciliationRoll,
  isZeroKgInStockRoll
} from '../src/utils/inventoryRollStatuses.js';
import {
  fetchAllPages,
  fetchWithTruncationCheck,
  throwIfRowsTruncated
} from '../src/utils/supabasePagination.js';
import { buildRollLineage } from '../src/utils/rollLineage.js';
import {
  buildReconciliationRollRows,
  partitionReconciliationRolls,
  summarizeReconciliationRows
} from '../src/utils/physicalReconciliation.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadDataService() {
  const vite = await createViteServer({
    root,
    logLevel: 'silent',
    server: { middlewareMode: true, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: 'custom'
  });
  const mod = await vite.ssrLoadModule('/src/services/supabaseDataService.js');
  return { mod, close: () => vite.close() };
}

function makeRollMockSupabase(allRows, { serverCap = 1000 } = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      const state = {
        table,
        orFilters: [],
        inFilters: [],
        eqFilters: [],
        orders: []
      };
      const api = {
        select() { return api; },
        or(expr) { state.orFilters.push(expr); return api; },
        in(col, vals) { state.inFilters.push({ col, vals }); return api; },
        eq(col, val) { state.eqFilters.push({ col, val }); return api; },
        order(col, opts = {}) { state.orders.push({ col, ...opts }); return api; },
        limit(max) {
          calls.push({ ...state, limit: max });
          return Promise.resolve({ data: allRows.slice(0, max), error: null });
        },
        range(from, to) {
          calls.push({ ...state, range: [from, to] });
          let filtered = [...allRows];
          if (state.orFilters.some((e) => e.includes('status.not.in.'))) {
            filtered = filtered.filter((r) => isLiveInventoryRoll({ status: r.status }));
          }
          for (const { col, vals } of state.inFilters) {
            filtered = filtered.filter((r) => vals.includes(r[col]));
          }
          for (const { col, val } of state.eqFilters) {
            filtered = filtered.filter((r) => String(r[col] ?? '') === String(val));
          }
          const cappedTo = Math.min(to, from + serverCap - 1);
          return Promise.resolve({ data: filtered.slice(from, cappedTo + 1), error: null });
        }
      };
      return api;
    }
  };
}

test('Live-only fetchInventoryRolls includes all active statuses, paginates cleanly, and excludes Consumed/Void/Deleted/Reversed/Dispatched', async () => {
  const liveStatuses = [
    'In Stock',
    'In Stock (RM)',
    'In Stock (SFG)',
    'In Stock (WIP)',
    'Issued to Printing',
    'Issued to Lamination',
    'Pending QC',
    'QC Hold',
    'Ready for Dispatch',
    'Partially Dispatched',
    'Partial Roll (In Store)',
    null
  ];
  const historicalStatuses = [...HISTORICAL_INVENTORY_ROLL_STATUSES];

  // Build 1,050 live rows + 200 historical rows to test both status filtering AND multi-page range
  const rows = [
    ...liveStatuses.map((status, idx) => ({
      barcode_id: `RM-LIVE-${idx + 1}`,
      item_name: 'PET 12u',
      status,
      available_weight_kg: 100,
      net_weight_kg: 100,
      inward_datetime: '2026-12-01T00:00:00Z'
    })),
    ...Array.from({ length: 1040 }, (_, i) => ({
      barcode_id: `RM-BULK-${String(i + 1).padStart(4, '0')}`,
      item_name: 'BOPP 20u',
      status: 'In Stock (RM)',
      available_weight_kg: 80,
      net_weight_kg: 80,
      inward_datetime: '2026-11-30T00:00:00Z'
    })),
    ...historicalStatuses.map((status, idx) => ({
      barcode_id: `RM-HIST-${idx + 1}`,
      item_name: 'PET 12u Old',
      status,
      available_weight_kg: 0,
      net_weight_kg: 120,
      inward_datetime: '2026-10-01T00:00:00Z'
    }))
  ];

  const { mod: { fetchInventoryRolls }, close } = await loadDataService();
  try {
    const mockClient = makeRollMockSupabase(rows, { serverCap: 1000 });
    const live = await fetchInventoryRolls({ client: mockClient });

    assert.equal(live.length, liveStatuses.length + 1040);
    assert.ok(mockClient.calls[0].orFilters[0].includes('status.is.null,status.not.in.'));
    assert.equal(LIVE_ROLLS_POSTGREST_OR_FILTER.includes('Consumed'), true);
    assert.deepEqual(
      mockClient.calls[0].orders.map((o) => o.col),
      ['inward_datetime', 'barcode_id']
    );
    assert.deepEqual(
      mockClient.calls.map((c) => c.range),
      [[0, 999], [1000, 1999]]
    );
    for (const r of live) {
      assert.equal(isHistoricalRollStatus(r.status), false, `Must not return historical status ${r.status}`);
    }
  } finally {
    await close();
  }
});

test('History fallback resolves missing consumed/void/dispatched rolls in chunks and follows multi-hop input_barcode_ids in lineage', async () => {
  const dbRows = [
    {
      barcode_id: 'RM-OLD-PARENT',
      item_name: 'PET 12u',
      film_type: 'PET',
      micron: 12,
      width_mm: 800,
      status: 'Consumed',
      available_weight_kg: 0,
      net_weight_kg: 180,
      input_barcode_ids: []
    },
    {
      barcode_id: 'SFG-OLD-PRT',
      item_name: 'Printed PET',
      status: 'Consumed',
      available_weight_kg: 0,
      net_weight_kg: 172,
      input_barcode_ids: ['RM-OLD-PARENT']
    },
    {
      barcode_id: 'FG-OLD-DISP',
      item_name: 'Finished Pouch Roll',
      status: 'Dispatched',
      available_weight_kg: 0,
      net_weight_kg: 260,
      input_barcode_ids: ['SFG-OLD-PRT']
    },
    // Add 320 extra historical rolls to verify chunkValues(150) batching
    ...Array.from({ length: 320 }, (_, i) => ({
      barcode_id: `RM-BULK-HIST-${i + 1}`,
      item_name: 'CPP 25u',
      status: 'Void',
      available_weight_kg: 0,
      net_weight_kg: 50,
      input_barcode_ids: []
    }))
  ];

  const {
    mod: { fetchHistoricalInventoryRolls, fetchInventoryRollsByBarcodes, resolveMissingInventoryRolls },
    close
  } = await loadDataService();

  try {
    const mockClient = makeRollMockSupabase(dbRows);
    const liveOnly = []; // None of these are in live inventoryRolls

    // 1. Chunked batch resolution (> 300 codes) splits cleanly into <=150 chunks
    const manyCodes = dbRows.map((r) => r.barcode_id);
    const resolvedMany = await fetchInventoryRollsByBarcodes(manyCodes, { client: mockClient });
    assert.equal(resolvedMany.length, dbRows.length);
    assert.ok(mockClient.calls.every((c) => c.inFilters[0].vals.length <= 150));

    // 2. Multi-hop input_barcode_ids traversal for Production Record lineage & flow report
    const record = {
      id: 'PR-OLD-1',
      orderId: 'ORD-OLD-1',
      printedOutputKg: 172,
      inputRollsList: [{ barcodeId: 'RM-OLD-PARENT', initialWeightKg: 180, consumedWeightKg: 180, balanceKg: 0 }],
      sfgConsumptions: [
        { targetProcess: 'Slitting', sfgBatchCode: 'SFG-OLD-PRT', consumedKg: 172, outputRoll: { barcode: 'FG-OLD-DISP', netWeightKg: 168, outputType: 'FG' } }
      ]
    };

    const hydrated = await hydrateMissingRollsForRecord({
      record,
      inventoryRolls: liveOnly,
      extraBarcodes: ['FG-OLD-DISP'],
      resolveMissingFn: (codes, existing) => resolveMissingInventoryRolls(codes, existing, { client: mockClient })
    });
    const resolvedCodes = hydrated.mergedRolls.map((r) => r.barcodeId).sort();
    assert.deepEqual(resolvedCodes, ['FG-OLD-DISP', 'RM-OLD-PARENT', 'SFG-OLD-PRT']);

    const lineage = buildRollLineage(record, { inventoryRolls: hydrated.mergedRolls });
    assert.equal(lineage.resolvedRolls.length, 3);
    assert.ok(lineage.resolvedRolls.some((r) => r.barcodeId === 'RM-OLD-PARENT' && r.status === 'Consumed'));

    // 3. fetchHistoricalInventoryRolls filters to Void / Dispatched on demand
    const voidOnly = await fetchHistoricalInventoryRolls({ statuses: ['Void'], client: mockClient });
    assert.equal(voidOnly.length, 320);
    assert.ok(voidOnly.every((r) => r.status === 'Void'));
  } finally {
    await close();
  }
});

test('Reconciliation totals count only real stock (>0 kg, In Stock / In Stock (RM), not QC Hold); Not in stock & 0-kg In Stock anomaly stay separate', () => {
  const sampleInventory = [
    { id: 'ITEM-PET', itemName: 'PET 12u', filmType: 'PET', micron: 12, widthMm: 1000, availableQtyKg: 150, unitPrice: 100 }
  ];
  const mixedRolls = [
    { barcodeId: 'RM-REAL-1', rollType: 'RAW_MATERIAL', itemId: 'ITEM-PET', filmType: 'PET', micron: 12, widthMm: 1000, netWeightKg: 100, availableWeightKg: 100, status: 'In Stock', qcStatus: 'Approved', purchaseRatePerKg: 100 },
    { barcodeId: 'RM-REAL-2', rollType: 'RAW_MATERIAL', itemId: 'ITEM-PET', filmType: 'PET', micron: 12, widthMm: 1000, netWeightKg: 50, availableWeightKg: 50, status: 'In Stock (RM)', qcStatus: 'Approved', purchaseRatePerKg: 100 },
    { barcodeId: 'RM-HOLD-1', rollType: 'RAW_MATERIAL', itemId: 'ITEM-PET', filmType: 'PET', micron: 12, widthMm: 1000, netWeightKg: 75, availableWeightKg: 75, status: 'QC Hold', qcStatus: 'QC Hold', purchaseRatePerKg: 100 },
    { barcodeId: 'RM-PEND-1', rollType: 'RAW_MATERIAL', itemId: 'ITEM-PET', filmType: 'PET', micron: 12, widthMm: 1000, netWeightKg: 40, availableWeightKg: 40, status: 'Pending QC', qcStatus: 'Pending QC', purchaseRatePerKg: 100 },
    { barcodeId: 'RM-ISSUED-1', rollType: 'RAW_MATERIAL', itemId: 'ITEM-PET', filmType: 'PET', micron: 12, widthMm: 1000, netWeightKg: 60, availableWeightKg: 60, status: 'Issued to Printing', qcStatus: 'Approved', purchaseRatePerKg: 100 },
    { barcodeId: 'RM-CONS-0', rollType: 'RAW_MATERIAL', itemId: 'ITEM-PET', filmType: 'PET', micron: 12, widthMm: 1000, netWeightKg: 90, availableWeightKg: 0, status: 'Consumed', qcStatus: 'Approved', purchaseRatePerKg: 100 },
    { barcodeId: 'RM-ANOMALY-0', rollType: 'RAW_MATERIAL', itemId: 'ITEM-PET', filmType: 'PET', micron: 12, widthMm: 1000, netWeightKg: 80, availableWeightKg: 0, status: 'In Stock', qcStatus: 'Approved', purchaseRatePerKg: 100 }
  ];

  assert.equal(isRealStockReconciliationRoll(mixedRolls[0]), true);
  assert.equal(isRealStockReconciliationRoll(mixedRolls[2]), false);
  assert.equal(isZeroKgInStockRoll(mixedRolls[6]), true);
  assert.equal(isZeroKgInStockRoll(mixedRolls[5]), false);

  const { realStockRows, notInStockRows, zeroKgInStockRolls } = partitionReconciliationRolls({
    inventoryRolls: mixedRolls,
    inventory: sampleInventory
  });

  assert.deepEqual(realStockRows.map((r) => r.barcode), ['RM-REAL-1', 'RM-REAL-2']);
  assert.equal(notInStockRows.length, 5);
  assert.deepEqual(zeroKgInStockRolls.map((r) => r.barcode), ['RM-ANOMALY-0']);
  // Anomaly stays un-mutated (not auto-fixed)
  assert.equal(mixedRolls[6].status, 'In Stock');
  assert.equal(mixedRolls[6].availableWeightKg, 0);

  // Header summary uses realStockRows ONLY; toggling Not in stock must not alter totals or valuation
  const summaryDefault = summarizeReconciliationRows(realStockRows);
  const summaryWithToggleOn = summarizeReconciliationRows(
    buildReconciliationRollRows({ inventoryRolls: mixedRolls, inventory: sampleInventory, includeZeroAndHold: false })
  );
  assert.equal(summaryDefault.totalCount, 2);
  assert.equal(summaryDefault.totalSystemKg, 150);
  assert.equal(summaryDefault.valuationBefore, 15000);
  assert.deepEqual(summaryWithToggleOn, summaryDefault);
});

test('Truncation checks never fail silently when server limits or guard caps are hit', async () => {
  // 1. fetchAllPages throws loud "More rows exist, results incomplete" when maxRows exceeded
  await assert.rejects(
    fetchAllPages(
      async () => ({ data: [{ id: 1 }, { id: 2 }], error: null }),
      { pageSize: 2, maxRows: 2, label: 'inventory_rolls' }
    ),
    /More rows exist, results incomplete/i
  );

  // 2. fetchAllPages detects server count exceeding received rows (e.g. PostgREST max-rows cut)
  await assert.rejects(
    fetchAllPages(
      async () => ({ data: Array.from({ length: 500 }, (_, i) => ({ id: i })), error: null, count: 2500 }),
      { pageSize: 1000, label: 'production_schedules' }
    ),
    /More rows exist, results incomplete/i
  );

  // 3. fetchWithTruncationCheck flags capped queries (40+1) visibly and throws when requested
  const capped = await fetchWithTruncationCheck(
    async (max) => ({ data: Array.from({ length: max }, (_, i) => ({ id: i })), error: null }),
    { limit: 40, label: 'direct slitting conversions' }
  );
  assert.equal(capped.truncated, true);
  assert.equal(capped.rows.length, 40);
  assert.match(capped.warning, /More rows exist, results incomplete/);

  await assert.rejects(
    fetchWithTruncationCheck(
      async (max) => ({ data: Array.from({ length: max }, (_, i) => ({ id: i })), error: null }),
      { limit: 40, label: 'direct slitting conversions', throwOnTruncated: true }
    ),
    /More rows exist, results incomplete/
  );

  // 4. throwIfRowsTruncated catches unpaged max-rows hits (e.g. 2,500)
  assert.throws(
    () => throwIfRowsTruncated(Array.from({ length: 2500 }), 2500, 'sample'),
    /More rows exist, results incomplete/
  );

  // 5. Verify supabaseDataService + bugReports + changelog no longer run risky unpaged selects
  const sds = fs.readFileSync(path.join(root, 'src/services/supabaseDataService.js'), 'utf8');
  const bugs = fs.readFileSync(path.join(root, 'src/services/bugReports.js'), 'utf8');
  const chg = fs.readFileSync(path.join(root, 'src/services/changelog.js'), 'utf8');
  assert.equal(/\.limit\(500\)/.test(bugs), false);
  assert.equal(/\.limit\(500\)/.test(chg), false);
  assert.equal(/for\s*\(\s*let\s+from\s*=\s*0;\s*from\s*<\s*20000/.test(sds), false);
});
