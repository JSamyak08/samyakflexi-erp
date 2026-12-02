import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { PGlite } from '@electric-sql/pglite';
import {
  buildConsolidatedIndent,
  createConsolidatedPoWithIndentTransactional,
  indiaYear,
  nextIndentNumber,
  resolvePoIndentDisplay,
} from '../src/utils/materialIndents.js';
import { buildPurchaseOrderAmendment } from '../src/utils/poAmendment.js';

async function withViteSsr(fn) {
  const server = await createServer({
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true },
  });
  try {
    return await fn(server);
  } finally {
    await server.close();
  }
}

const MIGRATION_NAME = '20261205100000_purchase_order_indents_and_numbering.sql';
const FOLLOWUP_MIGRATION_NAME = '20261205110000_tighten_indent_rpc_role_gates.sql';
const migrationSql = fs.readFileSync(
  new URL(`../supabase/migrations/${MIGRATION_NAME}`, import.meta.url),
  'utf8'
);
const followUpSql = fs.readFileSync(
  new URL(`../supabase/migrations/${FOLLOWUP_MIGRATION_NAME}`, import.meta.url),
  'utf8'
);

async function createTestDb(seedRows = []) {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE TABLE public.material_indents (
      id text PRIMARY KEY,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.purchase_orders (
      id text PRIMARY KEY,
      po_number text UNIQUE,
      po_date date,
      delivery_date date,
      promised_delivery_date date,
      vendor_id text,
      vendor_name text,
      vendor_details jsonb,
      category text,
      items jsonb,
      total_qty_kg numeric,
      subtotal numeric,
      tax_amount numeric,
      total_amount numeric,
      payment_terms text,
      logistic_details text,
      notes text,
      remarks text,
      status text,
      source text,
      linked_order_id text,
      linked_order_name text,
      linked_requirements jsonb,
      created_by text,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );
    INSERT INTO public.purchase_orders (id, po_number, po_date, vendor_name, status)
    VALUES ('PO-OLD-1', 'SIL/PO/26-27/001', '2026-04-01', 'Legacy Vendor', 'Received');
  `);

  for (const row of seedRows) {
    await db.query(
      'INSERT INTO public.material_indents (id, payload) VALUES ($1, $2::jsonb)',
      [row.id, JSON.stringify(row)]
    );
  }

  await db.exec(migrationSql);
  await db.exec(followUpSql);
  return db;
}

test('migration is ordered after 20261204120000, idempotent, and does not rewrite existing purchase_orders rows', async () => {
  const names = fs
    .readdirSync(new URL('../supabase/migrations/', import.meta.url))
    .filter((name) => name.endsWith('.sql'))
    .sort();
  assert.ok(names.indexOf(MIGRATION_NAME) > names.indexOf('20261204120000_role_gates_flags_and_allowances.sql'));
  assert.ok(names.indexOf(FOLLOWUP_MIGRATION_NAME) > names.indexOf(MIGRATION_NAME));
  assert.doesNotMatch(migrationSql, /UPDATE\s+public\.purchase_orders/i);
  assert.doesNotMatch(migrationSql, /UPDATE\s+public\.material_indents/i);
  assert.doesNotMatch(followUpSql, /UPDATE\s+public\.purchase_orders/i);
  assert.doesNotMatch(followUpSql, /UPDATE\s+public\.material_indents/i);
  assert.doesNotMatch(followUpSql, /UPDATE\s+public\.role_permissions/i);

  const db = await createTestDb();
  // Re-running both migrations must succeed idempotently
  await db.exec(migrationSql);
  await db.exec(followUpSql);
  const oldPo = await db.query(
    `SELECT po_number, indent_number, indent_date FROM public.purchase_orders WHERE id = 'PO-OLD-1'`
  );
  assert.equal(oldPo.rows.length, 1);
  assert.equal(oldPo.rows[0].po_number, 'SIL/PO/26-27/001');
  assert.equal(oldPo.rows[0].indent_number, null);
  assert.equal(oldPo.rows[0].indent_date, null);
});

test('PurchaseOrderPDF shows stored indentNumber and indentDate, shows Direct PO without indent, and has no sample defaults', async () => {
  await withViteSsr(async (server) => {
    const { default: PurchaseOrderPDF } = await server.ssrLoadModule('/src/components/PurchaseOrderPDF.jsx');
    const todayStr = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' });

    const withIndentHtml = renderToStaticMarkup(
      React.createElement(PurchaseOrderPDF, {
        poData: {
          poNumber: 'SIL/PO/26-27/301',
          poDate: '2026-12-02',
          deliveryDate: '2026-12-10',
          indentNumber: 'IND-2026-101',
          indentDate: '2026-12-01',
          vendor: { companyName: 'Test Film Supplier' },
          items: [{ id: 1, itemDesc: 'PET 12µ', qtyKg: 500, rate: 160, hsnCode: '3920' }],
        },
        vendors: [],
      })
    );
    assert.match(withIndentHtml, /IND-2026-101/);
    assert.match(withIndentHtml, /2026-12-01/);
    assert.doesNotMatch(withIndentHtml, /IND\/107/);
    assert.doesNotMatch(withIndentHtml, /24\/07\/2026/);
    assert.doesNotMatch(withIndentHtml, /Flint Process Magenta/);

    const directPoHtml = renderToStaticMarkup(
      React.createElement(PurchaseOrderPDF, {
        poData: {
          poNumber: 'SIL/PO/26-27/302',
          poDate: '2026-12-02',
          vendor: { companyName: 'Ink Supplier' },
          items: [],
        },
        vendors: [],
      })
    );
    assert.match(directPoHtml, /Direct PO/);
    assert.doesNotMatch(directPoHtml, /IND\/107/);
    assert.doesNotMatch(directPoHtml, /24\/07\/2026/);
    assert.doesNotMatch(directPoHtml, /Flint Process Magenta/);
    assert.doesNotMatch(directPoHtml, /Flint Super White/);
    assert.match(directPoHtml, /No line items specified/);
    // Indent Date cell must be blank (not today's locale date) when there is no indent
    const indentDateCellMatch = directPoHtml.match(/<td class="label-col">Indent Date<\/td>\s*<td class="value-col">([\s\S]*?)<\/td>/);
    assert.ok(indentDateCellMatch, 'Indent Date cell should be rendered');
    assert.equal(indentDateCellMatch[1].trim(), '');
    assert.notEqual(indentDateCellMatch[1].trim(), todayStr);
  });
});

test('sanitizePurchaseOrder, amendments, and DB round-trip keep indentNumber and indentDate', async () => {
  await withViteSsr(async (server) => {
    const { sanitizePurchaseOrder } = await server.ssrLoadModule('/src/services/supabaseDataService.js');
    const sanitized = sanitizePurchaseOrder({
      id: 'SIL/PO/26-27/305',
      po_number: 'SIL/PO/26-27/305',
      po_date: '2026-12-02',
      indent_number: 'IND-2026-101',
      indent_date: '2026-12-01',
      vendor_name: 'Polyester Corp',
      items: [{ id: 1, itemDesc: 'PET 12µ', qtyKg: 200, rate: 150 }],
    });
    assert.equal(sanitized.indentNumber, 'IND-2026-101');
    assert.equal(sanitized.indentDate, '2026-12-01');

    const directSanitized = sanitizePurchaseOrder({
      id: 'SIL/PO/26-27/306',
      poNumber: 'SIL/PO/26-27/306',
      indentNumber: 'Direct PO',
      indentDate: '2026-12-02',
      vendorName: 'Ink Co',
      items: [],
    });
    assert.equal(directSanitized.indentNumber, null);
    assert.equal(directSanitized.indentDate, null);
    assert.deepEqual(resolvePoIndentDisplay(directSanitized), {
      hasIndent: false,
      indentNumber: 'Direct PO',
      indentDate: '',
    });

    const amended = buildPurchaseOrderAmendment({
      previous: {
        ...sanitized,
        promisedDeliveryDate: '2026-12-10',
      },
      draft: {
        ...sanitized,
        promisedDeliveryDate: '2026-12-12',
      },
      reason: 'Delivery schedule update',
    });
    assert.equal(amended.ok, true);
    assert.equal(amended.updated.indentNumber, 'IND-2026-101');
    assert.equal(amended.updated.indentDate, '2026-12-01');

    // Round-trip through SQL purchase_orders table
    const db = await createTestDb();
    await db.query(
      `INSERT INTO public.purchase_orders (id, po_number, po_date, vendor_name, items, indent_number, indent_date)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
      ['PO-RT-1', 'SIL/PO/26-27/305', '2026-12-02', 'Polyester Corp', JSON.stringify(sanitized.items), 'IND-2026-101', '2026-12-01']
    );
    const fetched = await db.query(
      `SELECT * FROM public.purchase_orders WHERE po_number = 'SIL/PO/26-27/305'`
    );
    const roundTripped = sanitizePurchaseOrder(fetched.rows[0]);
    assert.equal(roundTripped.indentNumber, 'IND-2026-101');
    assert.ok(String(roundTripped.indentDate).startsWith('2026-12-01'));
  });
});

test('shared indent number generator starts at 101 after IND-<YEAR>-003, increments cleanly, and leaves old indents untouched', async () => {
  const year = indiaYear();
  const seedIndents = [
    { id: `IND-${year}-001`, indentNo: `IND-${year}-001`, date: `${year}-05-01`, status: 'Approved', items: [{ itemName: 'Solvent', reqQty: 10 }] },
    { id: `IND-${year}-002`, indentNo: `IND-${year}-002`, date: `${year}-05-02`, status: 'Pending Approval', items: [{ itemName: 'Ink', reqQty: 20 }] },
    { id: `IND-${year}-003`, indentNo: `IND-${year}-003`, date: `${year}-05-03`, status: 'PO Issued', items: [{ itemName: 'Tape', reqQty: 5 }] },
    { id: 'IND-2025-999', indentNo: 'IND-2025-999', date: '2025-12-30', status: 'Approved', items: [{ itemName: 'Old', reqQty: 1 }] },
  ];

  const first = nextIndentNumber(seedIndents);
  assert.equal(first, `IND-${year}-101`);
  const second = nextIndentNumber([...seedIndents, { indentNo: first }]);
  assert.equal(second, `IND-${year}-102`);

  // DB allocator + concurrency + unique index test
  const db = await createTestDb(seedIndents);

  const concurrent = await Promise.all(
    Array.from({ length: 10 }, (_, idx) => db.query(
      `SELECT public.save_material_indent($1::jsonb) AS created`,
      [JSON.stringify({
        autoNumber: true,
        department: 'Production & Printing',
        items: [{ itemName: `Solvent-${idx}`, reqQty: 25 }],
      })]
    ))
  );

  const issuedNumbers = concurrent.map((r) => r.rows[0].created.indentNo).sort();
  const expectedNumbers = Array.from({ length: 10 }, (_, i) => `IND-${year}-${101 + i}`).sort();
  assert.deepEqual(issuedNumbers, expectedNumbers);

  // Old 001..003 stay untouched
  const oldRows = await db.query(
    `SELECT id, payload->>'indentNo' AS indent_no FROM public.material_indents WHERE id IN ($1, $2, $3) ORDER BY id`,
    [`IND-${year}-001`, `IND-${year}-002`, `IND-${year}-003`]
  );
  assert.deepEqual(
    oldRows.rows.map((r) => r.indent_no),
    [`IND-${year}-001`, `IND-${year}-002`, `IND-${year}-003`]
  );

  // Duplicate indentNo rejected case-insensitively by unique guard
  await assert.rejects(
    db.query(
      `INSERT INTO public.material_indents (id, payload) VALUES ('IND-DUP-ROW', $1::jsonb)`,
      [JSON.stringify({ id: 'IND-DUP-ROW', indentNo: `ind-${year}-101`, items: [{ itemName: 'X', reqQty: 1 }] })]
    ),
    (err) => err.code === '23505' || /duplicate|already/i.test(err.message)
  );
});

test('Select All Materials consolidated PO atomically creates IND-<YEAR>-101+ and rolls back both on failure', async () => {
  const year = indiaYear();
  const seedIndents = [
    { id: `IND-${year}-001`, indentNo: `IND-${year}-001`, date: `${year}-05-01`, status: 'Approved', items: [{ itemName: 'X', reqQty: 1 }] },
    { id: `IND-${year}-003`, indentNo: `IND-${year}-003`, date: `${year}-05-03`, status: 'Approved', items: [{ itemName: 'Y', reqQty: 1 }] },
  ];
  const db = await createTestDb(seedIndents);

  const selectedRequirements = [
    {
      id: 'req-1',
      orderId: 'ORD-2026-265',
      jobName: 'Masala Sev Standy',
      filmType: 'PET',
      micron: '12',
      widthMm: '770',
      qtyKg: 350,
    },
  ];
  const editablePoItems = [
    {
      id: 'req-1',
      lineKey: 'ORD-2026-265::req-1',
      orderId: 'ORD-2026-265',
      jobName: 'Masala Sev Standy',
      filmType: 'PET',
      micron: '12',
      widthMm: '770',
      qtyKg: 350,
      rate: 165,
    },
  ];
  const indentDraft = buildConsolidatedIndent({
    date: `${year}-12-02`,
    poNumber: 'PO-2026-199',
    poDate: `${year}-12-02`,
    vendorName: 'Film Vendor Pvt Ltd',
    selectedRequirements,
    editablePoItems,
    selectedReqKeys: ['ORD-2026-265::req-1'],
  });
  const poPayload = {
    id: 'PO-2026-199',
    po_number: 'PO-2026-199',
    po_date: `${year}-12-02`,
    delivery_date: `${year}-12-16`,
    promised_delivery_date: `${year}-12-16`,
    vendor_name: 'Film Vendor Pvt Ltd',
    category: 'Film Substrates',
    items: [{ id: 'ORD-2026-265::req-1', itemDesc: 'PET 12µ', qtyKg: 350, rate: 165, amount: 57750 }],
    total_qty_kg: 350,
    subtotal: 57750,
    tax_amount: 10395,
    total_amount: 68145,
    linked_order_id: 'ORD-2026-265',
    linked_order_name: 'Masala Sev Standy',
    linked_requirements: ['ORD-2026-265::req-1'],
  };

  const rpcRes = await db.query(
    `SELECT public.create_consolidated_order_po_with_indent($1::jsonb, $2::jsonb) AS res`,
    [JSON.stringify(poPayload), JSON.stringify(indentDraft)]
  );
  const { po, indent } = rpcRes.rows[0].res;
  assert.equal(indent.indentNo, `IND-${year}-101`);
  assert.equal(indent.status, 'PO Issued');
  assert.equal(indent.poNumber, 'PO-2026-199');
  assert.deepEqual(indent.linkedRequirements, ['ORD-2026-265::req-1']);
  assert.equal(po.indent_number, `IND-${year}-101`);
  await withViteSsr(async (server) => {
    const { sanitizePurchaseOrder } = await server.ssrLoadModule('/src/services/supabaseDataService.js');
    assert.equal(sanitizePurchaseOrder(po).indentNumber, `IND-${year}-101`);
  });

  // Attempt failing duplicate PO -> neither new indent IND-<YEAR>-102 nor duplicate PO may persist
  const dupIndent = buildConsolidatedIndent({
    date: `${year}-12-02`,
    poNumber: 'PO-2026-199',
    vendorName: 'Film Vendor Pvt Ltd',
    selectedRequirements,
    editablePoItems,
  });
  await assert.rejects(
    db.query(
      `SELECT public.create_consolidated_order_po_with_indent($1::jsonb, $2::jsonb) AS res`,
      [JSON.stringify(poPayload), JSON.stringify(dupIndent)]
    ),
    /already exists|23505/i
  );

  const indentCount = await db.query(`SELECT count(*)::int AS n FROM public.material_indents`);
  assert.equal(indentCount.rows[0].n, 3, 'failed PO must roll back the new indent so no orphan remains');

  // Verify JS transactional rollback removes fallback indent if PO save fails
  const savedIndents = [];
  await assert.rejects(
    createConsolidatedPoWithIndentTransactional({
      poData: { poNumber: 'PO-FAIL-1', items: [{ itemDesc: 'PET', qtyKg: 10 }] },
      indentDraft,
      saveIndentFallback: async (draft) => {
        const created = { ...draft, id: `IND-${year}-102`, indentNo: `IND-${year}-102` };
        savedIndents.push(created);
        return created;
      },
      savePoFallback: async () => {
        throw new Error('PO insert failed');
      },
      deleteIndentFallback: async (id) => {
        const idx = savedIndents.findIndex((i) => i.id === id);
        if (idx >= 0) savedIndents.splice(idx, 1);
      },
    }),
    /PO insert failed/
  );
  assert.equal(savedIndents.length, 0);
});

test('ConsumablesAndIndents uses shared generator and keeps real indentNo without IND-2026-001 fallback', () => {
  const source = fs.readFileSync(
    new URL('../src/components/ConsumablesAndIndents.jsx', import.meta.url),
    'utf8'
  );
  const createBlock = source.slice(
    source.indexOf('const handleCreateIndent ='),
    source.indexOf('// Indent Line Item Handlers')
  );
  assert.match(createBlock, /nextIndentNumber\(/);
  assert.doesNotMatch(createBlock, /\(indents \|\| \[\]\)\.length \+ 1/);

  const raisePoBlock = source.slice(
    source.indexOf('const handleConfirmIssuePO ='),
    source.indexOf('// New Issue Form Data')
  );
  assert.match(raisePoBlock, /targetIndentForPO\?\.indentNo/);
  assert.doesNotMatch(raisePoBlock, /"IND-2026-001"|'IND-2026-001'/);
});

test('indent RPC role gates deny Sales Manager, QC Chemist, and Printing Operator while allowing authorized roles and protecting bound claims', async () => {
  const year = indiaYear();
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS private;
    CREATE ROLE anon NOINHERIT;
    CREATE ROLE authenticated NOINHERIT;
    CREATE ROLE service_role NOINHERIT;

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid LANGUAGE sql STABLE AS $$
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
    CREATE TABLE public.role_permissions (
      role text PRIMARY KEY,
      permissions jsonb NOT NULL DEFAULT '{}'::jsonb
    );
    CREATE TABLE public.material_indents (
      id text PRIMARY KEY,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.purchase_orders (
      id text PRIMARY KEY,
      po_number text UNIQUE,
      po_date date,
      delivery_date date,
      promised_delivery_date date,
      vendor_id text,
      vendor_name text,
      vendor_details jsonb,
      category text,
      items jsonb,
      total_qty_kg numeric,
      subtotal numeric,
      tax_amount numeric,
      total_amount numeric,
      payment_terms text,
      logistic_details text,
      notes text,
      remarks text,
      status text,
      source text,
      linked_order_id text,
      linked_order_name text,
      linked_requirements jsonb,
      created_by text,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );

    CREATE OR REPLACE FUNCTION private.app_roles()
    RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT COALESCE((
        SELECT ARRAY(
          SELECT DISTINCT candidate
          FROM (
            SELECT u.role AS candidate
            UNION ALL
            SELECT unnest(coalesce(u.assigned_roles, ARRAY[]::text[]))
          ) AS raw(candidate)
        )
        FROM public.users u
        WHERE u.auth_user_id = auth.uid()
        LIMIT 1
      ), ARRAY[]::text[]);
    $$;

    CREATE OR REPLACE FUNCTION private.has_role(allowed text[])
    RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT EXISTS (
        SELECT 1 FROM unnest(private.app_roles()) AS r(name)
        WHERE r.name = ANY(allowed)
      );
    $$;

    CREATE OR REPLACE FUNCTION private.can_any(modules text[])
    RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT EXISTS (
        SELECT 1
        FROM unnest(private.app_roles()) AS granted(role_name)
        WHERE granted.role_name = 'Admin'
           OR EXISTS (
             SELECT 1
             FROM public.role_permissions rp, unnest(modules) m(module_key)
             WHERE rp.role = granted.role_name
               AND rp.permissions -> m.module_key = 'true'::jsonb
           )
      );
    $$;

    INSERT INTO public.role_permissions (role, permissions) VALUES
      ('Admin', '{"dashboard":true}'::jsonb),
      ('Plant Manager', '{"dashboard":true}'::jsonb),
      ('Production Manager', '{"purchase_orders":true,"material_indents":true}'::jsonb),
      ('Store Manager', '{"purchase_orders":true,"material_indents":true,"inventory":true}'::jsonb),
      ('Purchase Manager', '{"purchase_orders":true,"material_indents":true,"inventory":true}'::jsonb),
      ('Sales Manager', '{"orders":true,"job_punching":true,"sales":true,"purchase_orders":false,"material_indents":false}'::jsonb),
      ('QC Chemist', '{"inventory":true,"purchase_orders":false,"material_indents":false}'::jsonb),
      ('Printing Operator', '{"inventory":true,"printing_scheduler":true,"purchase_orders":false,"material_indents":false}'::jsonb);

    INSERT INTO public.users (id, auth_user_id, role, assigned_roles) VALUES
      ('U-ADMIN', '10000000-0000-0000-0000-000000000001', 'Admin', ARRAY['Admin']),
      ('U-PLANT', '10000000-0000-0000-0000-000000000002', 'Plant Manager', ARRAY['Plant Manager']),
      ('U-PROD',  '10000000-0000-0000-0000-000000000003', 'Production Manager', ARRAY['Production Manager']),
      ('U-STORE', '10000000-0000-0000-0000-000000000004', 'Store Manager', ARRAY['Store Manager']),
      ('U-PURCH', '10000000-0000-0000-0000-000000000005', 'Purchase Manager', ARRAY['Purchase Manager']),
      ('U-SALES', '10000000-0000-0000-0000-000000000006', 'Sales Manager', ARRAY['Sales Manager']),
      ('U-QC',    '10000000-0000-0000-0000-000000000007', 'QC Chemist', ARRAY['QC Chemist']),
      ('U-PRINT', '10000000-0000-0000-0000-000000000008', 'Printing Operator', ARRAY['Printing Operator']);
  `);

  await db.exec(migrationSql);
  await db.exec(followUpSql);
  await db.exec(`
    GRANT USAGE ON SCHEMA private TO authenticated;
    GRANT EXECUTE ON FUNCTION private.app_roles() TO authenticated;
    GRANT EXECUTE ON FUNCTION private.has_role(text[]) TO authenticated;
    GRANT EXECUTE ON FUNCTION private.can_any(text[]) TO authenticated;
  `);

  const switchRole = async (uid) => {
    await db.exec('RESET ROLE');
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    await db.query(`SELECT set_config('request.jwt.claim.role', 'authenticated', false)`);
    await db.exec('SET ROLE authenticated');
  };

  // Seed one unbound claim via Admin and assert Printing Operator/Sales Manager/QC Chemist cannot release, allocate, or create PO+indent
  await switchRole('10000000-0000-0000-0000-000000000001');
  const firstAlloc = await db.query(`SELECT public.allocate_indent_number() AS indent_no`);
  const unboundNo = firstAlloc.rows[0].indent_no;
  assert.equal(unboundNo, `IND-${year}-101`);

  const basePo = (poNo) => JSON.stringify({
    id: poNo,
    po_number: poNo,
    po_date: `${year}-12-02`,
    vendor_name: 'Vendor',
    items: [{ id: '1', itemDesc: 'PET 12µ', qtyKg: 100, rate: 150, amount: 15000 }],
  });
  const baseIndent = JSON.stringify({
    date: `${year}-12-02`,
    items: [{ id: '1', itemName: 'PET 12µ', reqQty: 100 }],
  });

  // Denied roles: Sales Manager, QC Chemist, Printing Operator
  for (const [label, uid] of [
    ['Sales Manager', '10000000-0000-0000-0000-000000000006'],
    ['QC Chemist', '10000000-0000-0000-0000-000000000007'],
    ['Printing Operator', '10000000-0000-0000-0000-000000000008'],
  ]) {
    await switchRole(uid);
    await assert.rejects(
      db.query(`SELECT public.allocate_indent_number()`),
      (err) => err.code === '42501',
      `${label} must be denied allocate_indent_number`
    );
    await assert.rejects(
      db.query(`SELECT public.release_indent_number($1)`, [unboundNo]),
      (err) => err.code === '42501',
      `${label} must be denied release_indent_number`
    );
    await assert.rejects(
      db.query(`SELECT public.create_consolidated_order_po_with_indent($1::jsonb, $2::jsonb)`, [basePo(`PO-DENY-${label}`), baseIndent]),
      (err) => err.code === '42501',
      `${label} must be denied create_consolidated_order_po_with_indent`
    );
  }

  // Purchase Manager can release the unbound claim
  await switchRole('10000000-0000-0000-0000-000000000005');
  await db.query(`SELECT public.release_indent_number($1)`, [unboundNo]);

  // Allowed roles: Store Manager, Purchase Manager, Production Manager, Plant Manager, Admin
  let seq = 1;
  for (const [label, uid] of [
    ['Store Manager', '10000000-0000-0000-0000-000000000004'],
    ['Purchase Manager', '10000000-0000-0000-0000-000000000005'],
    ['Production Manager', '10000000-0000-0000-0000-000000000003'],
    ['Plant Manager', '10000000-0000-0000-0000-000000000002'],
    ['Admin', '10000000-0000-0000-0000-000000000001'],
  ]) {
    await switchRole(uid);
    const poNo = `PO-ALLOW-${seq++}`;
    const res = await db.query(
      `SELECT public.create_consolidated_order_po_with_indent($1::jsonb, $2::jsonb) AS res`,
      [basePo(poNo), baseIndent]
    );
    const createdIndentNo = res.rows[0].res.indent.indentNo;
    assert.ok(createdIndentNo.startsWith(`IND-${year}-`), `${label} must succeed cleanly`);

    // Calling release_indent_number on a bound claim must NOT delete the claim
    await db.query(`SELECT public.release_indent_number($1)`, [createdIndentNo]);
  }

  // Verify bound claims stayed protected
  await db.exec('RESET ROLE');
  const claims = await db.query(
    `SELECT count(*)::int AS n FROM private.indent_number_claims WHERE indent_id IS NOT NULL`
  );
  assert.equal(claims.rows[0].n, 5);
  await db.close();
});
