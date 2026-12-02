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
import {
  assertAllSaved,
  consumePartialHeadline,
  PartialSaveError
} from '../src/services/guardedWrite.js';
import { buildRollLineage } from '../src/utils/rollLineage.js';
import {
  buildReconciliationRollRows,
  generateUniqueReconciliationBarcode,
  partitionReconciliationRolls,
  planBarcodeReconciliationCommit,
  summarizeReconciliationRows,
  validateCandidateReconciliationBarcode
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

test('Historical Consumed or Deleted barcodes cannot be added in Reconciliation or overwritten via saveInventoryRollToSupabase', async () => {
  const { mod, close } = await loadDataService();
  const {
    findBarcodeConflictsInDatabase,
    generateFreshDatabaseBarcode,
    resolveMissingInventoryRolls,
    saveInventoryRollToSupabase
  } = mod;

  const inventoryRollsTable = [
    { barcode_id: 'RM-LIVE-01', roll_type: 'RAW_MATERIAL', item_id: 'ITEM-PET', film_type: 'PET', micron: 12, width_mm: 1000, net_weight_kg: 120, available_weight_kg: 120, status: 'In Stock (RM)', qc_status: 'Approved' },
    { barcode_id: 'RM-HIST-CONSUMED', roll_type: 'RAW_MATERIAL', item_id: 'ITEM-PET', film_type: 'PET', micron: 12, width_mm: 1000, net_weight_kg: 100, available_weight_kg: 0, status: 'Consumed', qc_status: 'Approved' },
    { barcode_id: 'RM-HIST-DELETED', roll_type: 'RAW_MATERIAL', item_id: 'ITEM-PET', film_type: 'PET', micron: 12, width_mm: 1000, net_weight_kg: 90, available_weight_kg: 0, status: 'Deleted', qc_status: 'Approved' }
  ];
  const deletedBarcodesTable = [
    { barcode: 'RM-DEL-ONLY', source_module: 'Raw Material', description: 'Deleted roll', deleted_reason: 'Duplicate' }
  ];
  const barcodeRegistryTable = [
    ...inventoryRollsTable.map((r) => ({ barcode: r.barcode_id, source_module: 'Raw Material', status: r.status, source_table: 'inventory_rolls' })),
    { barcode: 'RM-DEL-ONLY', source_module: 'Deleted', status: 'Deleted', source_table: 'deleted_barcodes' },
    { barcode: 'RM-REG-ONLY', source_module: 'SFG Store', status: 'Consumed', source_table: 'sfg_goods' }
  ];

  const writeOps = { insert: [], upsert: [] };
  const client = {
    from(table) {
      const rowsByTable = {
        inventory_rolls: inventoryRollsTable,
        deleted_barcodes: deletedBarcodesTable,
        barcode_registry: barcodeRegistryTable
      };
      const tableRows = rowsByTable[table] || [];
      const state = { inFilters: [], ilikeFilter: null };
      const api = {
        select() { return api; },
        in(col, vals) { state.inFilters.push({ col, vals }); return api; },
        ilike(col, pat) { state.ilikeFilter = { col, pat: String(pat || '').toLowerCase() }; return api; },
        order() { return api; },
        limit() {
          const filtered = tableRows.filter((r) => !state.ilikeFilter || String(r[state.ilikeFilter.col] || '').toLowerCase() === state.ilikeFilter.pat);
          return Promise.resolve({ data: filtered, error: null });
        },
        range(from, to) {
          let filtered = [...tableRows];
          for (const { col, vals } of state.inFilters) {
            filtered = filtered.filter((r) => vals.includes(r[col]));
          }
          return Promise.resolve({ data: filtered.slice(from, to + 1), error: null });
        },
        insert(payload) {
          writeOps.insert.push({ table, payload });
          if (table === 'inventory_rolls') inventoryRollsTable.push(payload);
          return Promise.resolve({ error: null });
        },
        upsert(payload) {
          writeOps.upsert.push({ table, payload });
          return Promise.resolve({ error: null });
        }
      };
      return api;
    }
  };

  try {
    // 1. Live list intentionally does NOT include Consumed or Deleted rows
    const liveInventoryRolls = [
      { barcodeId: 'RM-LIVE-01', status: 'In Stock (RM)', availableWeightKg: 120, netWeightKg: 120, itemId: 'ITEM-PET' }
    ];

    // 2. Full-table lookup catches Consumed (case-insensitive), Deleted, and Registry barcodes
    const conflicts = await findBarcodeConflictsInDatabase(
      ['rm-hist-consumed', 'RM-DEL-ONLY', 'RM-REG-ONLY', 'RM-FRESH-999'],
      { client }
    );
    assert.deepEqual(
      conflicts.map((c) => c.key).sort(),
      ['rm-del-only', 'rm-hist-consumed', 'rm-reg-only']
    );

    // 3. Auto-generation skips historical Consumed / Deleted / Registry codes even when live list lacks them
    const seq = ['RM-HIST-CONSUMED', 'RM-DEL-ONLY', 'RM-REG-ONLY', 'RM-FRESH-777'];
    let idx = 0;
    const allocated = await generateFreshDatabaseBarcode({
      existingRolls: liveInventoryRolls,
      deletedBarcodes: [],
      generator: () => seq[idx++],
      client
    });
    assert.equal(allocated, 'RM-FRESH-777');

    // Also ensure helper generateUniqueReconciliationBarcode respects extraTakenBarcodes
    assert.equal(
      generateUniqueReconciliationBarcode(liveInventoryRolls, [], [], (() => {
        const list = ['RM-HIST-CONSUMED', 'RM-CLEAN-1'];
        let k = 0;
        return () => list[k++];
      })(), conflicts),
      'RM-CLEAN-1'
    );

    // 4. Reconciliation plan MUST reject typed Consumed or Deleted barcodes (never enter newRolls)
    const missingHist = await resolveMissingInventoryRolls(['RM-HIST-CONSUMED', 'RM-HIST-DELETED', 'RM-DEL-ONLY'], liveInventoryRolls, { client });
    const recConflicts = await findBarcodeConflictsInDatabase(['RM-HIST-CONSUMED', 'RM-DEL-ONLY'], { client });

    assert.equal(
      validateCandidateReconciliationBarcode('RM-HIST-CONSUMED', {
        existingRolls: liveInventoryRolls,
        historicalRolls: missingHist,
        conflictingBarcodes: recConflicts
      }).ok,
      false
    );

    const commitWithHistorical = planBarcodeReconciliationCommit({
      rollRows: [],
      pendingAddedRolls: [
        { barcode: 'RM-HIST-CONSUMED', filmType: 'PET', micron: 12, widthMm: 1000, netWeightKg: 55 },
        { barcode: 'RM-DEL-ONLY', filmType: 'PET', micron: 12, widthMm: 1000, netWeightKg: 60 }
      ],
      inventory: [{ id: 'ITEM-PET', itemName: 'PET 12u', filmType: 'PET', micron: 12, widthMm: 1000, availableQtyKg: 120, unitPrice: 100 }],
      inventoryRolls: liveInventoryRolls,
      historicalRolls: missingHist,
      conflictingBarcodes: recConflicts
    });
    assert.equal(commitWithHistorical.ok, false);
    assert.equal(commitWithHistorical.newRolls.length, 0, 'Consumed or Deleted barcode must NOT enter newRolls');
    assert.equal(commitWithHistorical.newAdjustments.length, 0);
    assert.ok(commitWithHistorical.errors.some((e) => /RM-HIST-CONSUMED/i.test(e)));
    assert.ok(commitWithHistorical.errors.some((e) => /RM-DEL-ONLY/i.test(e)));

    // 5. saveInventoryRollToSupabase with insertOnly=true aborts before write and NEVER upserts over historical rows
    await assert.rejects(
      saveInventoryRollToSupabase(
        { barcodeId: 'RM-HIST-CONSUMED', itemId: 'ITEM-PET', netWeightKg: 55, availableWeightKg: 55, status: 'In Stock (RM)' },
        { insertOnly: true, client }
      ),
      /already exists|cannot be reused or overwritten/i
    );
    await assert.rejects(
      saveInventoryRollToSupabase(
        { barcodeId: 'RM-DEL-ONLY', itemId: 'ITEM-PET', netWeightKg: 60, availableWeightKg: 60, status: 'In Stock (RM)' },
        { insertOnly: true, client }
      ),
      /Deleted|cannot be reused or overwritten/i
    );
    assert.equal(writeOps.upsert.length, 0, 'Historical rows must NEVER be upserted');
    assert.equal(writeOps.insert.length, 0);

    // 6. Truly new barcode inserts cleanly without calling upsert
    await saveInventoryRollToSupabase(
      { barcodeId: 'RM-FRESH-999', itemId: 'ITEM-PET', netWeightKg: 45, availableWeightKg: 45, status: 'In Stock (RM)' },
      { insertOnly: true, client }
    );
    assert.equal(writeOps.insert.length, 1);
    assert.equal(writeOps.insert[0].payload.barcode_id, 'RM-FRESH-999');
    assert.equal(writeOps.upsert.length, 0);
  } finally {
    await close();
  }
});

test('Balance roll creation inserts -BAL before zeroing parent, avoids double-scan, and GRN/Bulk skip per-roll re-scans', async () => {
  const { mod, close } = await loadDataService();
  const {
    saveInventoryRollToSupabase,
    saveNewBalanceRollToSupabase,
    persistSubstrateBalanceStep
  } = mod;

  const inventoryRollsTable = [
    { barcode_id: 'RM-100-BAL', roll_type: 'RAW_MATERIAL', item_id: 'ITEM-PET', net_weight_kg: 30, available_weight_kg: 0, status: 'Consumed' }
  ];
  const deletedBarcodesTable = [
    { barcode: 'RM-150-BAL', source_module: 'Raw Material', description: 'Deleted balance roll' }
  ];
  const barcodeRegistryTable = [
    { barcode: 'RM-100-BAL', source_module: 'Raw Material', status: 'Consumed', source_table: 'inventory_rolls' },
    { barcode: 'RM-150-BAL', source_module: 'Deleted', status: 'Deleted', source_table: 'deleted_barcodes' }
  ];

  let selectOps = 0;
  const writeOps = { insert: [], upsert: [] };
  const client = {
    from(table) {
      const tableRows = {
        inventory_rolls: inventoryRollsTable,
        deleted_barcodes: deletedBarcodesTable,
        barcode_registry: barcodeRegistryTable
      }[table] || [];
      const state = { inFilters: [], ilikeFilter: null };
      const api = {
        select() {
          selectOps += 1;
          return api;
        },
        in(col, vals) { state.inFilters.push({ col, vals }); return api; },
        ilike(col, pat) { state.ilikeFilter = { col, pat: String(pat || '').toLowerCase() }; return api; },
        order() { return api; },
        limit() {
          const filtered = tableRows.filter((r) => !state.ilikeFilter || String(r[state.ilikeFilter.col] || '').toLowerCase() === state.ilikeFilter.pat);
          return Promise.resolve({ data: filtered, error: null });
        },
        range(from, to) {
          let filtered = [...tableRows];
          for (const { col, vals } of state.inFilters) {
            filtered = filtered.filter((r) => vals.includes(r[col]));
          }
          return Promise.resolve({ data: filtered.slice(from, to + 1), error: null });
        },
        insert(payload) {
          writeOps.insert.push({ table, payload });
          if (table === 'inventory_rolls') inventoryRollsTable.push(payload);
          return Promise.resolve({ error: null });
        },
        upsert(payload) {
          writeOps.upsert.push({ table, payload });
          return Promise.resolve({ error: null });
        }
      };
      return api;
    }
  };

  try {
    // 1. Historical Consumed or Deleted -BAL barcode must reject before any insert or upsert
    await assert.rejects(
      saveNewBalanceRollToSupabase(
        { barcodeId: 'RM-100-BAL', parentBarcodeId: 'RM-100', itemId: 'ITEM-PET', netWeightKg: 25, availableWeightKg: 25 },
        { client }
      ),
      /Consumed|already exists|cannot be reused or overwritten/i
    );
    await assert.rejects(
      saveNewBalanceRollToSupabase(
        { barcodeId: 'RM-150-BAL', parentBarcodeId: 'RM-150', itemId: 'ITEM-PET', netWeightKg: 25, availableWeightKg: 25 },
        { client }
      ),
      /Deleted|cannot be reused or overwritten/i
    );
    assert.equal(writeOps.insert.length, 0);
    assert.equal(writeOps.upsert.length, 0);

    // 2. Fresh -BAL barcode runs ONE conflict check pass (no double-scan) and inserts without upserting
    selectOps = 0;
    await saveNewBalanceRollToSupabase(
      { barcodeId: 'RM-200-BAL', parentBarcodeId: 'RM-200', itemId: 'ITEM-PET', netWeightKg: 25, availableWeightKg: 25 },
      { client }
    );
    assert.equal(selectOps, 4, 'Expected single findBarcodeConflictsInDatabase pass (inventory in + ilike + deleted + registry)');
    assert.equal(writeOps.insert.length, 1);
    assert.equal(writeOps.insert[0].payload.barcode_id, 'RM-200-BAL');
    assert.equal(writeOps.upsert.length, 0);

    // 3. skipConflictCheck: true skips per-roll select re-scan while still using .insert() instead of .upsert()
    selectOps = 0;
    await saveInventoryRollToSupabase(
      { barcodeId: 'RM-BATCH-01', itemId: 'ITEM-PET', netWeightKg: 30, availableWeightKg: 30 },
      { insertOnly: true, skipConflictCheck: true, client }
    );
    assert.equal(selectOps, 0);
    assert.equal(writeOps.insert.length, 2);
    assert.equal(writeOps.upsert.length, 0);

    // 4. persistSubstrateBalanceStep ordering & error handling:
    // (a) -BAL insert fails -> parent is NEVER zeroed
    const callOrderFailInsert = [];
    await assert.rejects(
      persistSubstrateBalanceStep({
        balance: { parentBarcodeId: 'RM-300', balanceBarcodeId: 'RM-300-BAL', balanceKg: 15, status: 'Consumed' },
        balanceRoll: { barcodeId: 'RM-300-BAL', netWeightKg: 15, availableWeightKg: 15 },
        saveBalanceRollFn: async () => {
          callOrderFailInsert.push('save_bal');
          throw new Error('unique violation on RM-300-BAL');
        },
        markParentZeroFn: async () => {
          callOrderFailInsert.push('zero_parent');
        }
      }),
      /unique violation on RM-300-BAL/
    );
    assert.deepEqual(callOrderFailInsert, ['save_bal']);

    // (b) -BAL insert succeeds, parent zeroing fails -> reports BOTH created -BAL and zeroing failure
    const callOrderFailParent = [];
    await assert.rejects(
      persistSubstrateBalanceStep({
        balance: { parentBarcodeId: 'RM-301', balanceBarcodeId: 'RM-301-BAL', balanceKg: 12, status: 'Consumed' },
        balanceRoll: { barcodeId: 'RM-301-BAL', netWeightKg: 12, availableWeightKg: 12 },
        saveBalanceRollFn: async () => { callOrderFailParent.push('save_bal'); },
        markParentZeroFn: async () => {
          callOrderFailParent.push('zero_parent');
          throw new Error('network timeout');
        }
      }),
      /Balance roll RM-301-BAL was created, but marking parent RM-301 at 0 kg failed: network timeout/
    );
    assert.deepEqual(callOrderFailParent, ['save_bal', 'zero_parent']);

    // (c) Happy path inserts -BAL strictly BEFORE zeroing parent
    const callOrderOk = [];
    await persistSubstrateBalanceStep({
      balance: { parentBarcodeId: 'RM-302', balanceBarcodeId: 'RM-302-BAL', balanceKg: 10, status: 'Consumed' },
      balanceRoll: { barcodeId: 'RM-302-BAL', netWeightKg: 10, availableWeightKg: 10 },
      saveBalanceRollFn: async () => { callOrderOk.push('save_bal'); },
      markParentZeroFn: async () => { callOrderOk.push('zero_parent'); }
    });
    assert.deepEqual(callOrderOk, ['save_bal', 'zero_parent']);
  } finally {
    await close();
  }

  // 5. Verify InventoryManagement GRN create/edit/fallback, Reconciliation, Bulk import, and App.jsx wiring
  const invSrc = fs.readFileSync(path.join(root, 'src/components/InventoryManagement.jsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8');

  // GRN fallback mirrors primary path: rollsToUpsert (insertOnly: false) and newInwardRolls (insertOnly: true, skipConflictCheck: true)
  assert.match(invSrc, /for \(const rollObj of rollsToUpsert\)[\s\S]*?onAddRoll\(rollObj,\s*\{\s*insertOnly:\s*false\s*\}\)/);
  assert.match(invSrc, /for \(const rollObj of newInwardRolls\)[\s\S]*?onAddRoll\(rollObj,\s*\{\s*insertOnly:\s*true,\s*skipConflictCheck:\s*true\s*\}\)/);
  // GRN primary & Bulk import skip redundant per-roll re-scans after batched check
  assert.match(invSrc, /await onUpdateInventoryRolls\(newInwardRolls,\s*\{\s*insertOnly:\s*true,\s*skipConflictCheck:\s*true\s*\}\)/);
  assert.match(invSrc, /await onUpdateInventoryRolls\(rollsToUpsert,\s*\{\s*insertOnly:\s*false\s*\}\)/);
  assert.match(invSrc, /await onUpdateInventoryRolls\(payload\.rolls,\s*\{\s*insertOnly:\s*true,\s*skipConflictCheck:\s*true\s*\}\)/);
  assert.match(invSrc, /await onAddRoll\(roll,\s*\{\s*insertOnly:\s*true,\s*skipConflictCheck:\s*true\s*\}\)/);
  // App.jsx handleConsumeSFG uses persistSubstrateBalanceStep + saveNewBalanceRollToSupabase
  assert.match(appSrc, /handleUpdateInventoryRolls\s*=\s*async\s*\(updatedRollsList,\s*options\s*=\s*\{\}\)/);
  assert.match(appSrc, /await persistSubstrateBalanceStep\(/);
  assert.match(appSrc, /saveNewBalanceRollToSupabase\(rollToInsert\)/);
  assert.match(appSrc, /consumePartialHeadline\(/);

  // 6. PartialSaveError wording when -BAL balance step fails vs other follow-ups
  const balFailList = [{
    label: 'substrate balance RM-300',
    parentBarcodeId: 'RM-300',
    error: new Error('Barcode "RM-300-BAL" already exists')
  }];
  let balErr = null;
  try {
    assertAllSaved(
      consumePartialHeadline({ sfgBatchCode: 'SFG-1', availableKg: 10, followUpFailures: balFailList }),
      balFailList
    );
  } catch (err) {
    balErr = err;
  }
  assert.ok(balErr instanceof PartialSaveError);
  const [firstLine, secondLine] = balErr.message.split('\n');
  assert.equal(
    firstLine,
    'The balance roll for RM-300 was NOT saved. The parent roll is unchanged and its leftover kg is still available.'
  );
  assert.equal(
    secondLine,
    'The SFG consumption itself was saved. Do not submit it again. Create the balance roll again from the roll screen, or contact an admin.'
  );
  assert.match(balErr.message, /was NOT saved/);
  assert.match(balErr.message, /parent roll is unchanged/);
  assert.match(balErr.message, /Do not submit it again/);

  // Other follow-ups (and post-insert parent-zeroing error) keep existing headline
  const otherFailList = [{ label: 'production record', error: new Error('timeout') }];
  assert.match(
    consumePartialHeadline({ sfgBatchCode: 'SFG-1', availableKg: 10, followUpFailures: otherFailList }),
    /^SFG consumption for SFG-1 was saved \(10 kg remaining\)\. Do not submit this consumption again\.$/
  );
  const postInsertFailList = [{
    label: 'substrate balance RM-301',
    parentBarcodeId: 'RM-301',
    error: new Error('Balance roll RM-301-BAL was created, but marking parent RM-301 at 0 kg failed: timeout')
  }];
  assert.match(
    consumePartialHeadline({ sfgBatchCode: 'SFG-1', availableKg: 10, followUpFailures: postInsertFailList }),
    /^SFG consumption for SFG-1 was saved \(10 kg remaining\)\. Do not submit this consumption again\.$/
  );
});
