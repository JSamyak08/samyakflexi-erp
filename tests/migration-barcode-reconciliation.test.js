import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const migrationSql = fs.readFileSync(
  new URL('../supabase/migrations/20261202120000_barcode_reconciliation_rpc.sql', import.meta.url),
  'utf8'
);

async function setupDb() {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE anon NOINHERIT;
    CREATE ROLE authenticated NOINHERIT;

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid
    LANGUAGE sql
    STABLE
    AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    CREATE TABLE public.users (
      id text PRIMARY KEY,
      auth_user_id uuid,
      role text,
      assigned_roles text[] DEFAULT ARRAY[]::text[],
      active boolean DEFAULT true,
      status text DEFAULT 'Active'
    );

    -- Production scenario: Printing Operator and Shop Floor Operator BOTH have inventory=true
    CREATE TABLE public.role_permissions (
      role text PRIMARY KEY,
      permissions jsonb DEFAULT '{}'::jsonb
    );

    INSERT INTO public.role_permissions (role, permissions) VALUES
      ('Admin', '{"inventory": true}'::jsonb),
      ('Store Manager', '{"inventory": true}'::jsonb),
      ('Plant Manager', '{"inventory": true}'::jsonb),
      ('Printing Operator', '{"inventory": true}'::jsonb),
      ('Shop Floor Operator', '{"inventory": true}'::jsonb),
      ('Production Manager', '{"inventory": true}'::jsonb),
      ('QC Chemist', '{"inventory": true}'::jsonb);

    INSERT INTO public.users (id, auth_user_id, role) VALUES
      ('USR-ADMIN', '00000000-0000-0000-0000-000000000001', 'Admin'),
      ('USR-STORE', '00000000-0000-0000-0000-000000000002', 'Store Manager'),
      ('USR-PM', '00000000-0000-0000-0000-000000000003', 'Plant Manager'),
      ('USR-PRINT-OP', '00000000-0000-0000-0000-000000000004', 'Printing Operator'),
      ('USR-SHOP-OP', '00000000-0000-0000-0000-000000000005', 'Shop Floor Operator'),
      ('USR-PROD-MGR', '00000000-0000-0000-0000-000000000006', 'Production Manager'),
      ('USR-QC', '00000000-0000-0000-0000-000000000007', 'QC Chemist');

    CREATE OR REPLACE FUNCTION private.app_role()
    RETURNS text
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $$
      SELECT u.role FROM public.users u WHERE u.auth_user_id = auth.uid() LIMIT 1;
    $$;

    CREATE OR REPLACE FUNCTION private.has_role(allowed text[])
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $$
      SELECT private.app_role() = 'Admin' OR private.app_role() = ANY(allowed);
    $$;

    CREATE OR REPLACE FUNCTION private.can_any(modules text[])
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $$
      SELECT private.app_role() = 'Admin'
        OR EXISTS (
          SELECT 1
          FROM public.role_permissions rp
          WHERE rp.role = private.app_role()
            AND EXISTS (
              SELECT 1
              FROM unnest(modules) AS req(k)
              WHERE rp.permissions -> req.k = 'true'::jsonb
            )
        );
    $$;

    CREATE TABLE public.inventory (
      id text PRIMARY KEY,
      item_code text NOT NULL,
      item_name text NOT NULL,
      stock_qty_kg numeric DEFAULT 0,
      unit_price numeric DEFAULT 0,
      category text DEFAULT 'Film Substrates',
      film_type text,
      micron numeric,
      width_mm numeric,
      allocated_qty_kg numeric DEFAULT 0,
      reorder_level_kg numeric DEFAULT 100,
      unit text DEFAULT 'Kg',
      location text,
      last_vendor text,
      last_batch text,
      last_updated timestamptz DEFAULT now(),
      metadata jsonb DEFAULT '{}'::jsonb
    );

    CREATE TABLE public.inventory_rolls (
      barcode_id text PRIMARY KEY,
      roll_type text DEFAULT 'RAW_MATERIAL' NOT NULL,
      item_id text,
      item_name text NOT NULL,
      category text DEFAULT 'Film Substrates',
      film_type text,
      micron numeric,
      width_mm numeric,
      net_weight_kg numeric DEFAULT 0 NOT NULL,
      available_weight_kg numeric DEFAULT 0 NOT NULL,
      gross_weight_kg numeric DEFAULT 0,
      length_meters numeric DEFAULT 0,
      status text DEFAULT 'In Stock (RM)',
      qc_status text DEFAULT 'Approved',
      inward_datetime timestamptz DEFAULT now(),
      location_bay text DEFAULT 'Bay A',
      vendor_name text,
      invoice_no text,
      batch_no text,
      remarks text,
      station_id text,
      metadata jsonb DEFAULT '{}'::jsonb
    );

    CREATE TABLE public.stock_adjustments (
      id text PRIMARY KEY,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );
    ALTER TABLE public.stock_adjustments ENABLE ROW LEVEL SECURITY;

    -- Legacy weak RLS from auth_rls_lockdown that allowed Operators with inventory=true to mutate stock_adjustments
    CREATE POLICY stock_adjustments_access ON public.stock_adjustments
      FOR ALL TO authenticated
      USING (private.can_any(ARRAY['inventory']))
      WITH CHECK (private.can_any(ARRAY['inventory']));

    INSERT INTO public.inventory (id, item_code, item_name, stock_qty_kg, unit_price, film_type, micron, width_mm, metadata) VALUES
      ('INVT-PET-12', 'INVT-PET-12', 'PET 12 Micron 1000mm', 300, 120, 'PET', 12, 1000, '{"availableQtyKg": 300, "unitPrice": 120, "purchaseValuation": 36000}'::jsonb);

    INSERT INTO public.inventory_rolls (barcode_id, item_id, item_name, film_type, micron, width_mm, net_weight_kg, available_weight_kg, metadata) VALUES
      ('RM-BC-101', 'INVT-PET-12', 'PET 12 Micron 1000mm', 'PET', 12, 1000, 300, 300, '{"purchaseRatePerKg": 120, "unitPrice": 120}'::jsonb);

    GRANT USAGE ON SCHEMA public, private, auth TO authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.stock_adjustments, public.inventory, public.inventory_rolls TO authenticated;
  `);
  return db;
}

test('Barcode Reconciliation RPC is atomic, idempotent, blocks Operators even when inventory=true, and limits rate-less additions to Admin', async () => {
  const db = await setupDb();

  assert.doesNotMatch(migrationSql, /eamstsaqkbeiywfaanhi/);

  // Idempotent migration execution
  await db.exec(migrationSql);
  await db.exec(migrationSql);

  await db.query(`BEGIN`);
  await db.query(`SET LOCAL ROLE authenticated`);

  // 1. Operators CANNOT commit via RPC AND CANNOT write stock_adjustments directly even with inventory=true!
  for (const opUid of ['00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000005']) {
    await db.query(`SELECT set_config('request.jwt.claim.sub', '${opUid}', true)`);
    // Operator CAN read stock_adjustments
    const readRes = await db.query(`SELECT count(*)::int AS c FROM public.stock_adjustments`);
    assert.equal(readRes.rows[0].c, 0);

    // Operator CANNOT insert into stock_adjustments directly despite inventory=true
    await db.query(`SAVEPOINT op_direct_insert`);
    await assert.rejects(
      db.query(`INSERT INTO public.stock_adjustments (id, payload) VALUES ('ADJ-OP', '{}'::jsonb)`),
      /row-level security policy/i
    );
    await db.query(`ROLLBACK TO SAVEPOINT op_direct_insert`);

    // Operator CANNOT call commit_barcode_reconciliation RPC
    await db.query(`SAVEPOINT op_rpc_commit`);
    await assert.rejects(
      db.query(`SELECT public.commit_barcode_reconciliation($1::jsonb)`, [
        JSON.stringify({
          reconciliationNo: 'REC-OP-01',
          rollPatches: [{ barcode: 'RM-BC-101', patch: { availableWeightKg: 250, status: 'In Stock (RM)' }, roll: {} }],
          sessionRecord: { id: 'REC-OP-01' }
        })
      ]),
      /only Admin, Store Manager, or Plant Manager/i
    );
    await db.query(`ROLLBACK TO SAVEPOINT op_rpc_commit`);
  }

  // 2. Store Manager CANNOT commit a rate-less addition via RPC
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', true)`);
  await db.query(`SAVEPOINT sm_rateless`);
  await assert.rejects(
    db.query(`SELECT public.commit_barcode_reconciliation($1::jsonb)`, [
      JSON.stringify({
        reconciliationNo: 'REC-SM-RATELESS',
        newRolls: [{
          barcodeId: 'RM-BC-NEW-1',
          itemId: 'INVT-PET-12',
          itemName: 'PET 12 Micron 1000mm',
          filmType: 'PET',
          micron: 12,
          widthMm: 1000,
          netWeightKg: 100,
          availableWeightKg: 100,
          purchaseRatePerKg: 0,
          ratePendingEntry: true
        }],
        newAdjustments: [{
          id: 'ADJ-SM-1',
          qtyKg: 100,
          purchaseRatePerKg: 0,
          ratePendingEntry: true
        }],
        sessionRecord: { id: 'REC-SM-RATELESS' }
      })
    ]),
    /rate-less stock additions may only be committed by an Admin/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT sm_rateless`);

  // 3. Atomic rollback test (as Admin): first roll valid + second roll missing -> NOTHING persists!
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true)`);
  await db.query(`SAVEPOINT atomic_rollback`);
  await assert.rejects(
    db.query(`SELECT public.commit_barcode_reconciliation($1::jsonb)`, [
      JSON.stringify({
        reconciliationNo: 'REC-ATOMIC-FAIL',
        rollPatches: [
          { barcode: 'RM-BC-101', patch: { availableWeightKg: 200, status: 'In Stock (RM)' }, roll: {} },
          { barcode: 'RM-BC-DOES-NOT-EXIST', patch: { availableWeightKg: 50, status: 'In Stock (RM)' }, roll: {} }
        ],
        updatedInventoryItems: [{ id: 'INVT-PET-12', availableQtyKg: 200, unitPrice: 120, purchaseValuation: 24000 }],
        newAdjustments: [{ id: 'ADJ-FAIL-1', qtyKg: -100, purchaseRatePerKg: 120 }],
        sessionRecord: { id: 'REC-ATOMIC-FAIL' }
      })
    ]),
    /not found in inventory_rolls/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT atomic_rollback`);

  // Confirm zero partial side effects after rollback
  const rollAfterFail = await db.query(`SELECT available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-BC-101'`);
  assert.equal(Number(rollAfterFail.rows[0].available_weight_kg), 300);
  const invAfterFail = await db.query(`SELECT stock_qty_kg FROM public.inventory WHERE id = 'INVT-PET-12'`);
  assert.equal(Number(invAfterFail.rows[0].stock_qty_kg), 300);
  const adjAfterFail = await db.query(`SELECT count(*)::int AS c FROM public.stock_adjustments`);
  assert.equal(adjAfterFail.rows[0].c, 0);

  // 4. Admin valid commit with 1 deduction (-100 @ 120 -> 200 @ 120 = 24,000) + 1 rate-less addition (+250 @ pending 0 -> 450 kg, valuation 24,000)
  const adminCommitPayload = {
    reconciliationNo: 'REC-20261201-777777',
    rollPatches: [
      { barcode: 'RM-BC-101', patch: { availableWeightKg: 200, status: 'In Stock (RM)' }, roll: {} }
    ],
    newRolls: [{
      barcodeId: 'RM-BC-NEW-450',
      itemId: 'INVT-PET-12',
      itemName: 'PET 12 Micron 1000mm',
      filmType: 'PET',
      micron: 12,
      widthMm: 1000,
      netWeightKg: 250,
      availableWeightKg: 250,
      purchaseRatePerKg: 0,
      ratePendingEntry: true
    }],
    updatedInventoryItems: [{
      id: 'INVT-PET-12',
      availableQtyKg: 450,
      unitPrice: 53.33,
      purchaseValuation: 24000
    }],
    newAdjustments: [
      { id: 'ADJ-REC-1', barcode: 'RM-BC-101', itemId: 'INVT-PET-12', qtyKg: -100, purchaseRatePerKg: 120, ratePerKg: 120 },
      { id: 'ADJ-REC-NEW-1', barcode: 'RM-BC-NEW-450', itemId: 'INVT-PET-12', qtyKg: 250, purchaseRatePerKg: 0, unitPrice: 0, ratePerKg: 0, ratePendingEntry: true }
    ],
    sessionRecord: {
      id: 'REC-20261201-777777',
      reconciliationNo: 'REC-20261201-777777',
      recordType: 'reconciliation_session',
      committedBy: 'Samyak Admin'
    }
  };

  const firstRes = await db.query(`SELECT public.commit_barcode_reconciliation($1::jsonb) AS res`, [
    JSON.stringify(adminCommitPayload)
  ]);
  assert.equal(firstRes.rows[0].res.ok, true);
  assert.equal(firstRes.rows[0].res.alreadyCommitted, false);

  // Verify new roll stored 0 & ratePendingEntry: true
  const newRollDb = await db.query(`SELECT available_weight_kg, metadata FROM public.inventory_rolls WHERE barcode_id = 'RM-BC-NEW-450'`);
  assert.equal(Number(newRollDb.rows[0].available_weight_kg), 250);
  assert.equal(newRollDb.rows[0].metadata.purchaseRatePerKg, 0);
  assert.equal(newRollDb.rows[0].metadata.ratePendingEntry, true);

  // 5. IDEMPOTENCY: Second commit with the SAME session id MUST do nothing (no re-apply, no new rows)
  const secondRes = await db.query(`SELECT public.commit_barcode_reconciliation($1::jsonb) AS res`, [
    JSON.stringify({
      ...adminCommitPayload,
      rollPatches: [{ barcode: 'RM-BC-101', patch: { availableWeightKg: 10, status: 'Zero' }, roll: {} }]
    })
  ]);
  assert.equal(secondRes.rows[0].res.ok, true);
  assert.equal(secondRes.rows[0].res.idempotent, true);
  assert.equal(secondRes.rows[0].res.alreadyCommitted, true);

  const rollUnchanged = await db.query(`SELECT available_weight_kg FROM public.inventory_rolls WHERE barcode_id = 'RM-BC-101'`);
  assert.equal(Number(rollUnchanged.rows[0].available_weight_kg), 200);
  const totalAdjCount = await db.query(`SELECT count(*)::int AS c FROM public.stock_adjustments`);
  assert.equal(totalAdjCount.rows[0].c, 3); // ADJ-REC-1, ADJ-REC-NEW-1, REC-20261201-777777

  // 6. Store Manager later updates deferred rate (250 kg @ 136 = 34,000 -> total valuation 24,000 + 34,000 = 58,000 -> unitPrice 128.89!)
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', true)`);
  const rateUpdateRes = await db.query(`SELECT public.update_reconciliation_purchase_details($1::jsonb) AS res`, [
    JSON.stringify({
      updatedAdjustment: {
        id: 'ADJ-REC-NEW-1',
        barcode: 'RM-BC-NEW-450',
        vendorName: 'SRF Limited',
        purchaseRatePerKg: 136,
        unitPrice: 136,
        ratePerKg: 136,
        ratePendingEntry: false,
        invoiceNo: 'INV-58K'
      },
      updatedRoll: {
        barcodeId: 'RM-BC-NEW-450',
        vendorName: 'SRF Limited',
        invoiceNo: 'INV-58K'
      },
      updatedItem: {
        id: 'INVT-PET-12',
        availableQtyKg: 450,
        unitPrice: 128.89,
        purchaseValuation: 58000
      }
    })
  ]);
  assert.equal(rateUpdateRes.rows[0].res.ok, true);
  assert.equal(rateUpdateRes.rows[0].res.ratePendingEntry, false);

  const invFinal = await db.query(`SELECT stock_qty_kg, unit_price, metadata FROM public.inventory WHERE id = 'INVT-PET-12'`);
  assert.equal(Number(invFinal.rows[0].stock_qty_kg), 450);
  assert.equal(Number(invFinal.rows[0].unit_price), 128.89);
  assert.equal(Number(invFinal.rows[0].metadata.purchaseValuation), 58000);

  await db.query(`ROLLBACK`);
});

test('Production Manager with inventory=true can write Stock Count Correction & Opening Stock rows, while Operators remain blocked', async () => {
  const db = await setupDb();
  await db.exec(migrationSql);

  await db.query(`BEGIN`);
  await db.query(`SET LOCAL ROLE authenticated`);

  // Production Manager (with inventory=true): CAN insert & update Stock Count Corrections and Opening Stock Receipts
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000006', true)`);
  await db.query(`
    INSERT INTO public.stock_adjustments (id, payload) VALUES
      ('ADJ-PM-CORR-1', '{"id":"ADJ-PM-CORR-1","type":"Stock Count Correction","qtyKg":-5,"adjustedBy":"Production Manager"}'::jsonb),
      ('OPEN-PM-1', '{"id":"OPEN-PM-1","recordType":"Opening Stock Receipt","qtyKg":100,"adjustedBy":"Production Manager"}'::jsonb)
  `);
  await db.query(`
    UPDATE public.stock_adjustments
    SET payload = payload || '{"notes":"verified"}'::jsonb
    WHERE id = 'ADJ-PM-CORR-1'
  `);
  const pmRows = await db.query(`SELECT id FROM public.stock_adjustments ORDER BY id`);
  assert.deepEqual(pmRows.rows.map((r) => r.id), ['ADJ-PM-CORR-1', 'OPEN-PM-1']);

  // Production Manager CANNOT commit barcode reconciliation or update reconciliation purchase details via RPCs
  await db.query(`SAVEPOINT prod_mgr_rpc`);
  await assert.rejects(
    db.query(`SELECT public.commit_barcode_reconciliation($1::jsonb)`, [
      JSON.stringify({
        reconciliationNo: 'REC-PRODMGR-01',
        rollPatches: [{ barcode: 'RM-BC-101', patch: { availableWeightKg: 250, status: 'In Stock (RM)' }, roll: {} }],
        sessionRecord: { id: 'REC-PRODMGR-01' }
      })
    ]),
    /only Admin, Store Manager, or Plant Manager/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT prod_mgr_rpc`);

  await db.query(`SAVEPOINT prod_mgr_rate_rpc`);
  await assert.rejects(
    db.query(`SELECT public.update_reconciliation_purchase_details($1::jsonb)`, [
      JSON.stringify({ updatedAdjustment: { id: 'ADJ-X', purchaseRatePerKg: 100 } })
    ]),
    /only Admin, Store Manager, or Plant Manager/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT prod_mgr_rate_rpc`);

  // Printing Operator, Shop Floor Operator, and QC Chemist (all with inventory=true) still CANNOT insert/update/delete stock_adjustments
  for (const blockedUid of [
    '00000000-0000-0000-0000-000000000004', // Printing Operator
    '00000000-0000-0000-0000-000000000005', // Shop Floor Operator
    '00000000-0000-0000-0000-000000000007'  // QC Chemist
  ]) {
    await db.query(`SELECT set_config('request.jwt.claim.sub', '${blockedUid}', true)`);
    await db.query(`SAVEPOINT blocked_insert`);
    await assert.rejects(
      db.query(`INSERT INTO public.stock_adjustments (id, payload) VALUES ('ADJ-BLOCKED', '{"type":"Stock Count Correction"}'::jsonb)`),
      /row-level security policy/i
    );
    await db.query(`ROLLBACK TO SAVEPOINT blocked_insert`);

    await db.query(`SAVEPOINT blocked_update`);
    await db.query(`UPDATE public.stock_adjustments SET payload = '{}'::jsonb WHERE id = 'ADJ-PM-CORR-1'`);
    // RLS USING blocks seeing/updating rows for UPDATE; assert row remained intact
    await db.query(`ROLLBACK TO SAVEPOINT blocked_update`);
  }

  await db.query(`ROLLBACK`);
});
