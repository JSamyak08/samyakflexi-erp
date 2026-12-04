import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'vite';
import {
  PROCESS_METER_COLUMNS,
  applyProcessMeterAndVarianceColumns,
  mapMeterAndVarianceFields,
  stripMissingOptionalColumns
} from '../src/utils/productionRecordPersistence.js';
import { measureColumnsForSave } from '../src/utils/jobMasterGuardrails.js';
import { buildSfgFgBatchPlan, carryProcessMeasures } from '../src/utils/sfgFgBatchEntry.js';
import {
  buildChildOutputRoll,
  buildLegacyOutputRoll,
  consumptionOutputPouchCount
} from '../src/utils/consumeRollEntries.js';
import { buildChildStockRecords } from '../src/services/consumeOutputFirst.js';
import {
  buildConsumeStageUpdates,
  substrateBalanceLengthMeters
} from '../src/utils/consumeProductionSync.js';

test('production_records persistence preserves meters_variance, all 5 waste meters, and pouchCount -> qty_pouching_pcs', () => {
  const variance = [{ stage: 'printing', batchCode: 'SFG-LOT-ORD-1', entered: 3000, expected: 2000, variancePct: 50, tolerancePct: 8 }];
  const record = {
    qtyPouching: 45,
    pouchCount: 12500,
    printingWasteMeters: 0,
    laminationWasteMetersL1: 42,
    laminationWasteMetersL2: null,
    slittingWasteMeters: 18,
    pouchingWasteMeters: 25,
    laminationMetersL1: 2400,
    slittingMeters: 2350,
    pouchingMeters: 2300,
    meters_variance: variance
  };

  const measures = measureColumnsForSave(record);
  assert.equal(measures.qty_pouching_pcs, 12500);

  const { extra, fullPayload } = applyProcessMeterAndVarianceColumns(
    record,
    { orderId: 'ORD-1' },
    { id: 'PR-ORD-1', qty_pouching_pcs: measures.qty_pouching_pcs },
    measures
  );

  assert.equal(fullPayload.printing_waste_meters, 0);
  assert.equal(fullPayload.lamination_waste_meters_l1, 42);
  assert.equal('lamination_waste_meters_l2' in fullPayload, false);
  assert.equal(fullPayload.slitting_waste_meters, 18);
  assert.equal(fullPayload.pouching_waste_meters, 25);
  assert.deepEqual(fullPayload.meters_variance, variance);
  assert.deepEqual(extra.meters_variance, variance);
  assert.equal(extra.qtyPouchingPcs, 12500);
  assert.equal(extra.pouchCount, 12500);

  const mapped = mapMeterAndVarianceFields(fullPayload, extra);
  assert.equal(mapped.qtyPouchingPcs, 12500);
  assert.equal(mapped.pouchCount, 12500);
  assert.equal(mapped.printingWasteMeters, 0);
  assert.equal(mapped.laminationWasteMetersL1, 42);
  assert.equal(mapped.laminationWasteMetersL2, null);
  assert.equal(mapped.slittingWasteMeters, 18);
  assert.equal(mapped.pouchingWasteMeters, 25);
  assert.deepEqual(mapped.meters_variance, variance);

  assert.ok(PROCESS_METER_COLUMNS.some(([col]) => col === 'pouching_waste_meters'));
});

test('stripMissingOptionalColumns removes only the unmigrated column named in Postgres error', () => {
  const payload = { id: 'PR-1', meters_variance: [{ stage: 'printing' }], lamination_meters_l1: 1200, printing_waste_meters: 15 };
  const res = stripMissingOptionalColumns(
    payload,
    'Could not find the "meters_variance" column of "production_records" in the schema cache',
    ['meters_variance', 'lamination_meters_l1', 'printing_waste_meters']
  );
  assert.deepEqual(res.stripped, ['meters_variance']);
  assert.equal('meters_variance' in res.payload, false);
  assert.equal(res.payload.lamination_meters_l1, 1200);
  assert.equal(res.payload.printing_waste_meters, 15);
});

test('carryProcessMeasures preserves waste meters and meters_variance across edits and re-accumulates batches', () => {
  const plan1 = buildSfgFgBatchPlan({
    mode: 'SFG',
    orderId: 'ORD-77',
    jobName: 'Snack Pack',
    stageType: 'Printed Rolls',
    machineName: 'Press 1',
    operatorName: 'Op A',
    shift: 'Day Shift',
    storageBay: 'Bay A',
    productionDate: '2026-12-01',
    widthMm: 800,
    micron: 12,
    filmType: 'PET',
    filmDensity: 1.4,
    actualMeters: 5000,
    printingWasteMeters: 30,
    inkGsm: 1.5,
    inkKg: 2,
    inkItemId: 'ITEM-INK-1',
    inkBarcode: 'INK-1',
    plainSettingKg: 0,
    printingWastageKg: 1,
    outputRolls: [{ barcodeId: 'SFG-PRN-ORD77-R01', grossWeightKg: 42.8, tareWeightKg: 0.8, netWeightKg: 42, lengthMeters: 5000 }],
    inputRolls: [{ barcode: 'RM-77', initialKg: 100, balanceLeftKg: 58, balanceLeftMeters: 5800 }],
    now: 1710000000001,
    inventory: [{ id: 'ITEM-INK-1', itemName: 'Ink', itemCode: 'INK-1', category: 'Inks' }],
    inventoryRolls: [{ barcodeId: 'RM-77', netWeightKg: 100, availableWeightKg: 100, filmType: 'PET', widthMm: 800, micron: 12 }],
    sfgGoods: [],
    metersVarianceTolerancePct: 8
  });
  assert.equal(plan1.ok, true, (plan1.errors || []).join('; '));
  assert.equal(plan1.productionRecord.printingWasteMeters, 30);
  assert.ok(Array.isArray(plan1.productionRecord.meters_variance));
  assert.equal(plan1.productionRecord.meters_variance.length, 1);

  const carried = carryProcessMeasures(plan1.productionRecord);
  assert.equal(carried.printingWasteMeters, 30);
  assert.equal(carried.meters_variance.length, 1);
});

test('SFG Store consume carries stage meters, waste meters, roll lengths, multi-row pouch counts, and -BAL proportional length', () => {
  const r1 = buildLegacyOutputRoll({
    barcode: 'FG-BC-ORD-10-1111',
    outputType: 'FG',
    orderId: 'ORD-10',
    nowMs: 1710000001111,
    grossWeightKg: 25.8,
    tareWeightKg: 0.8,
    netWeightKg: 25,
    storageBay: 'FG Warehouse',
    stage: 'Pouching / Bag Making',
    pouchCount: 4200,
    lengthMeters: 1500,
    timestamp: '2026-12-01T00:00:00.000Z'
  });
  const r2 = buildChildOutputRoll({
    barcode: 'FG-BC-ORD-10-1111-R02',
    outputType: 'FG',
    grossWeightKg: 20.8,
    tareWeightKg: 0.8,
    storageBay: 'FG Warehouse',
    stage: 'Pouching / Bag Making',
    pouchCount: 3300,
    lengthMeters: 1200,
    timestamp: '2026-12-01T00:00:00.000Z',
    parentSfgBatchCode: 'SFG-LOT-ORD-10'
  });
  assert.equal(r1.lengthMeters, 1500);
  assert.equal(r2.lengthMeters, 1200);

  const logEntry = {
    id: 'SFG-LOG-1',
    targetProcess: 'Pouching / Bag Making',
    consumedKg: 50,
    stageMeters: 2700,
    wasteMeters: 35,
    pouchCount: consumptionOutputPouchCount({ outputRolls: [r1, r2] }),
    outputRolls: [r1, r2]
  };
  assert.equal(logEntry.pouchCount, 7500);

  const childRecords = buildChildStockRecords({
    parentItem: { sfgBatchCode: 'SFG-LOT-ORD-10', orderId: 'ORD-10', jobName: 'Tea Pouch' },
    logEntry,
    outputRolls: [r1, r2]
  });
  assert.equal(childRecords[0].roll.lengthMeters, 1500);
  assert.equal(childRecords[0].sfg.totalMeters, 1500);
  assert.equal(childRecords[0].roll.pouchCount, 4200);
  assert.equal(childRecords[1].roll.lengthMeters, 1200);
  assert.equal(childRecords[1].roll.pouchCount, 3300);

  const stageUpdates = buildConsumeStageUpdates({
    matchedRec: { qtyPouching: 10, qtyPouchingPcs: 1000, pouchingMeters: 500, pouchingWasteMeters: 10 },
    updatedSfgItem: { sfgBatchCode: 'SFG-LOT-ORD-10', totalMeters: 1000, totalNetKg: 50 },
    logEntry,
    outNetKg: 45,
    tolerancePct: 8
  });
  assert.equal(stageUpdates.qtyPouching, 55);
  assert.equal(stageUpdates.qtyPouchingPcs, 8500);
  assert.equal(stageUpdates.pouchCount, 8500);
  assert.equal(stageUpdates.pouchingMeters, 3200);
  assert.equal(stageUpdates.pouchingWasteMeters, 45);
  // 2700 m entered vs 1000 m parent -> non-blocking variance flag added
  assert.equal(stageUpdates.meters_variance.length, 1);
  assert.equal(stageUpdates.meters_variance[0].stage, 'pouching');

  // Optional meters left blank remain null (never invented or zeroed)
  const optionalBlank = buildConsumeStageUpdates({
    matchedRec: null,
    updatedSfgItem: { sfgBatchCode: 'SFG-LOT-ORD-11' },
    logEntry: { id: 'SFG-LOG-2', targetProcess: 'Slitting & Rewinding', consumedKg: 20, stageMeters: null, wasteMeters: null },
    outNetKg: 19
  });
  assert.equal(optionalBlank.qtySlitting, 19);
  assert.equal('slittingMeters' in optionalBlank, false);
  assert.equal('slittingWasteMeters' in optionalBlank, false);

  // Lamination substrate -BAL proportional length from parent's stored meters
  const balMeters = substrateBalanceLengthMeters(
    { initialKg: 191.4, balanceKg: 137.4 },
    { lengthMeters: 13073, netWeightKg: 191.4, filmType: 'PET', micron: 12, widthMm: 890 }
  );
  assert.equal(balMeters, 9385);

  // Plain-film fallback when parent had no lengthMeters stored
  const balSpecFallback = substrateBalanceLengthMeters(
    { initialKg: 200, balanceKg: 137.4, filmType: 'PET', micron: 12, widthMm: 890 },
    { netWeightKg: 200, filmType: 'PET', micron: 12, widthMm: 890 }
  );
  assert.equal(balSpecFallback, 9189);
});

test('consumeChildRolls serializer forwards roll.lengthMeters instead of zero', () => {
  const src = fs.readFileSync(new URL('../src/services/consumeChildRolls.js', import.meta.url), 'utf8');
  assert.match(src, /positiveMetersOrNull\(roll\.lengthMeters\)/);
  assert.match(src, /length_meters:\s*rollLengthMeters/);
  assert.doesNotMatch(src, /length_meters:\s*0,/);
});

test('applyProcessMeterAndVarianceColumns does not overwrite existing saved meters when given whitespace-only or empty string', () => {
  const { extra, fullPayload } = applyProcessMeterAndVarianceColumns(
    {
      laminationMetersL1: '   ',
      slittingMeters: '',
      pouchingMeters: ' 2300 ',
      actualAdhesiveGsmL2: '   '
    },
    {
      orderId: 'ORD-WS-1',
      laminationMetersL1: 2400,
      slittingMeters: 2350,
      actualAdhesiveGsmL2: 1.85
    },
    {
      id: 'PR-ORD-WS-1',
      lamination_meters_l1: 2400,
      slitting_meters: 2350,
      actual_adhesive_gsm_l2: 1.85
    },
    {}
  );

  assert.equal(fullPayload.lamination_meters_l1, 2400);
  assert.equal(fullPayload.slitting_meters, 2350);
  assert.equal(fullPayload.actual_adhesive_gsm_l2, 1.85);
  assert.equal(fullPayload.pouching_meters, 2300);
  assert.equal(extra.laminationMetersL1, 2400);
  assert.equal(extra.slittingMeters, 2350);
  assert.equal(extra.actualAdhesiveGsmL2, 1.85);
  assert.equal(extra.pouchingMeters, 2300);

  const mapped = mapMeterAndVarianceFields(fullPayload, extra);
  assert.equal(mapped.laminationMetersL1, 2400);
  assert.equal(mapped.slittingMeters, 2350);
  assert.equal(mapped.actualAdhesiveGsmL2, 1.85);
  assert.equal(mapped.pouchingMeters, 2300);

  const mappedFromExtraOnly = mapMeterAndVarianceFields({}, extra);
  assert.equal(mappedFromExtraOnly.laminationMetersL1, 2400);
  assert.equal(mappedFromExtraOnly.slittingMeters, 2350);
  assert.equal(mappedFromExtraOnly.actualAdhesiveGsmL2, 1.85);
  assert.equal(mappedFromExtraOnly.pouchingMeters, 2300);
});

test('saveProductionRecordToSupabase preserves existing process_logs and SQL meters across blank saves and omits keys on new records', async () => {
  const rowsById = {
    'REC-LOCKSTEP-1': {
      id: 'REC-LOCKSTEP-1',
      lamination_meters_l1: 2400,
      slitting_meters: 2350,
      actual_adhesive_gsm_l2: 1.85,
      process_logs: {
        laminationMetersL1: 2400,
        slittingMeters: 2350,
        actualAdhesiveGsmL2: 1.85
      }
    }
  };
  const capturedUpserts = [];

  const prevFetch = globalThis.fetch;
  const prevLocalStorage = globalThis.localStorage;
  const storeMap = new Map([
    ['samyak_supabase_url', 'http://127.0.0.1:54321'],
    ['samyak_supabase_key', 'test-anon-key']
  ]);
  globalThis.localStorage = {
    getItem: (key) => (storeMap.has(key) ? storeMap.get(key) : null),
    setItem: (key, val) => storeMap.set(key, String(val)),
    removeItem: (key) => storeMap.delete(key)
  };
  globalThis.fetch = async (url, init = {}) => {
    const reqUrl = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    const headers = init.headers || {};
    const accept = typeof headers.get === 'function' ? headers.get('accept') : (headers.Accept || headers.accept || '');

    if (reqUrl.includes('/rest/v1/orders')) {
      const idMatch = reqUrl.match(/id=eq\.([^&]+)/);
      const id = idMatch ? decodeURIComponent(idMatch[1]) : null;
      return new Response(JSON.stringify(id ? { id } : null), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (reqUrl.includes('/rest/v1/production_record_flags')) {
      return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (reqUrl.includes('/rest/v1/production_records')) {
      if (method === 'POST' || method === 'PATCH') {
        const body = JSON.parse(init.body || '{}');
        const payload = Array.isArray(body) ? body[0] : body;
        capturedUpserts.push(payload);
        rowsById[payload.id] = { ...(rowsById[payload.id] || {}), ...payload };
        return new Response(JSON.stringify([rowsById[payload.id]]), { status: 201, headers: { 'Content-Type': 'application/json' } });
      }
      const idMatch = reqUrl.match(/id=eq\.([^&]+)/);
      const id = idMatch ? decodeURIComponent(idMatch[1]) : null;
      const found = id && rowsById[id] ? rowsById[id] : null;
      if (String(accept).includes('application/vnd.pgrst.object+json') && !found) {
        return new Response(JSON.stringify({ code: 'PGRST116', message: 'The result contains 0 rows' }), { status: 406, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify(found ? (String(accept).includes('vnd.pgrst.object+json') ? found : [found]) : null), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ data: { session: null } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const server = await createServer({
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true }
  });

  try {
    const { saveProductionRecordToSupabase } = await server.ssrLoadModule('/src/services/supabaseDataService.js');

    // 1) Existing record edited from a form that dropped processLogs: blank/whitespace fields must preserve stored values
    await saveProductionRecordToSupabase({
      id: 'REC-LOCKSTEP-1',
      orderId: 'ORD-LS-1',
      jobName: 'Lockstep Pouch',
      laminationMetersL1: ' ',
      slittingMeters: '',
      actualAdhesiveGsmL2: '   ',
      pouchingMeters: ' 2300 '
    });
    const payload1 = capturedUpserts[0];
    const row1 = rowsById['REC-LOCKSTEP-1'];
    assert.equal(payload1.process_logs.laminationMetersL1, 2400);
    assert.equal(payload1.process_logs.slittingMeters, 2350);
    assert.equal(payload1.process_logs.actualAdhesiveGsmL2, 1.85);
    assert.equal(payload1.process_logs.pouchingMeters, 2300);
    assert.equal('lamination_meters_l1' in payload1, false);
    assert.equal('slitting_meters' in payload1, false);
    assert.equal('actual_adhesive_gsm_l2' in payload1, false);
    assert.equal(payload1.pouching_meters, 2300);
    assert.equal(row1.lamination_meters_l1, 2400);
    assert.equal(row1.slitting_meters, 2350);
    assert.equal(row1.actual_adhesive_gsm_l2, 1.85);
    assert.equal(row1.pouching_meters, 2300);

    // 2) Explicit 0 still overwrites both process_logs and SQL column
    await saveProductionRecordToSupabase({
      id: 'REC-LOCKSTEP-1',
      orderId: 'ORD-LS-1',
      jobName: 'Lockstep Pouch',
      laminationMetersL1: 0,
      pouchingWasteMeters: '0'
    });
    const payload2 = capturedUpserts[1];
    assert.equal(payload2.process_logs.laminationMetersL1, 0);
    assert.equal(payload2.lamination_meters_l1, 0);
    assert.equal(payload2.process_logs.pouchingWasteMeters, 0);
    assert.equal(payload2.pouching_waste_meters, 0);
    assert.equal(rowsById['REC-LOCKSTEP-1'].lamination_meters_l1, 0);
    assert.equal(rowsById['REC-LOCKSTEP-1'].pouching_waste_meters, 0);

    // 3) Brand-new record with no prior logs keeps all PROCESS_METER_COLUMNS keys absent, never 0
    await saveProductionRecordToSupabase({
      id: 'REC-NEW-LOCKSTEP',
      orderId: 'ORD-NEW-1',
      jobName: 'Brand New Pouch',
      laminationMetersL1: ' ',
      slittingMeters: '',
      actualAdhesiveGsmL2: undefined
    });
    const payload3 = capturedUpserts[2];
    for (const [column, field] of PROCESS_METER_COLUMNS) {
      assert.equal(field in payload3.process_logs, false, `expected ${field} absent in process_logs for new record`);
      assert.equal(column in payload3, false, `expected ${column} absent in SQL payload for new record`);
    }
  } finally {
    await server.close();
    globalThis.fetch = prevFetch;
    globalThis.localStorage = prevLocalStorage;
  }
});
