import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import { PGlite } from '@electric-sql/pglite';

await register(new URL('../scripts/resolve-js-hook.mjs', import.meta.url));

const {
  DEFAULT_WASTAGE_ALLOWANCES,
  WASTAGE_ALLOWANCES_SETTING,
  WASTAGE_ALLOWANCE_STAGES,
  canEditWastageAllowances,
  canSeeWastageAllowances,
  canonicalJobPrinting,
  normalizePrintingMode,
  normalizeWastageAllowances,
  resolveJobMasterPrinting,
  resolveStageAllowance,
  validateWastageAllowances
} = await import('../src/utils/wastageAllowances.js');
const { autoMapCylinderCsvHeaders } = await import('../src/utils/cylinderCost.js');
const { buildCylinderJobCardDraft } = await import('../src/utils/cylinderJobCardDraft.js');

const migrationSql = fs.readFileSync(
  new URL('../supabase/migrations/20261202100000_wastage_allowances_and_job_printing.sql', import.meta.url),
  'utf8'
);
const validateConstraintSql = fs.readFileSync(
  new URL('../supabase/manual/20261202_validate_job_masters_printing_constraint.sql', import.meta.url),
  'utf8'
);

test('wastage allowance defaults cover every production stage and overall job total', () => {
  const keys = WASTAGE_ALLOWANCE_STAGES.map((s) => s.key);
  assert.deepEqual(keys, ['printing', 'laminationL1', 'laminationL2', 'slitting', 'pouching', 'overall']);
  for (const stage of WASTAGE_ALLOWANCE_STAGES) {
    assert.equal(DEFAULT_WASTAGE_ALLOWANCES[stage.key].defaultPct, stage.defaultPct);
    assert.equal(DEFAULT_WASTAGE_ALLOWANCES[stage.key].reversePct, null);
    assert.equal(DEFAULT_WASTAGE_ALLOWANCES[stage.key].surfacePct, null);
  }
});

test('resolveStageAllowance uses optional Reverse/Surface overrides and falls back to default', () => {
  const config = normalizeWastageAllowances({
    printing: { defaultPct: 3, reversePct: 3.5, surfacePct: 2.25 },
    laminationL1: { defaultPct: 2, reversePct: '', surfacePct: null },
    overall: { defaultPct: 5, reversePct: 6, surfacePct: 4 }
  });

  assert.deepEqual(resolveStageAllowance(config, 'printing', { printing: 'Reverse' }), {
    pct: 3.5,
    source: 'reverse',
    mode: 'reverse',
    stage: 'printing'
  });
  assert.deepEqual(resolveStageAllowance(config, 'printing', 'Surface Gloss'), {
    pct: 2.25,
    source: 'surface',
    mode: 'surface',
    stage: 'printing'
  });
  assert.deepEqual(resolveStageAllowance(config, 'laminationL1', 'Reverse'), {
    pct: 2,
    source: 'default',
    mode: 'reverse',
    stage: 'laminationL1'
  });
  assert.deepEqual(resolveStageAllowance(config, 'overall', { printing: 'Surface' }), {
    pct: 4,
    source: 'surface',
    mode: 'surface',
    stage: 'overall'
  });
});

test('validateWastageAllowances rejects invalid default or override percentages', () => {
  const valid = validateWastageAllowances({
    printing: { defaultPct: '3.25', reversePct: '', surfacePct: '2.5' },
    laminationL1: { defaultPct: 2, reversePct: null, surfacePct: null },
    laminationL2: { defaultPct: 2, reversePct: '', surfacePct: '' },
    slitting: { defaultPct: 2, reversePct: '', surfacePct: '' },
    pouching: { defaultPct: 3, reversePct: '', surfacePct: '' },
    overall: { defaultPct: 5, reversePct: '5.5', surfacePct: '4' }
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.normalized.printing.defaultPct, 3.25);
  assert.equal(valid.normalized.printing.reversePct, null);
  assert.equal(valid.normalized.printing.surfacePct, 2.5);

  const badDefault = validateWastageAllowances({
    ...DEFAULT_WASTAGE_ALLOWANCES,
    printing: { defaultPct: '', reversePct: 2, surfacePct: 2 }
  });
  assert.equal(badDefault.valid, false);
  assert.match(badDefault.errors[0], /Printing: Default allowance/);

  const negativeOverride = validateWastageAllowances({
    ...DEFAULT_WASTAGE_ALLOWANCES,
    slitting: { defaultPct: 2, reversePct: -1, surfacePct: '' }
  });
  assert.equal(negativeOverride.valid, false);
  assert.match(negativeOverride.errors[0], /Slitting & Rewinding: Reverse override/);
});

test('role checks allow Admin edit, Admin/Plant Manager read, and hide allowances from Production Manager and operators', () => {
  assert.equal(canSeeWastageAllowances({ role: 'Admin' }), true);
  assert.equal(canEditWastageAllowances({ role: 'Admin' }), true);

  assert.equal(canSeeWastageAllowances({ role: 'Plant Manager' }), true);
  assert.equal(canEditWastageAllowances({ role: 'Plant Manager' }), false);

  assert.equal(canSeeWastageAllowances({ role: 'Production Manager' }), false);
  assert.equal(canEditWastageAllowances({ role: 'Production Manager' }), false);

  assert.equal(canSeeWastageAllowances({ role: 'Printing Operator' }), false);
  assert.equal(canEditWastageAllowances({ role: 'Printing Operator' }), false);

  assert.equal(canSeeWastageAllowances({ role: 'Shop Floor Operator' }), false);
  assert.equal(canEditWastageAllowances({ role: 'Shop Floor Operator' }), false);

  assert.equal(canSeeWastageAllowances({ role: 'Printing Operator', assigned_roles: ['Production Manager'] }), false);
  assert.equal(canSeeWastageAllowances({ role: 'Printing Operator', assigned_roles: ['Plant Manager'] }), true);
  assert.equal(canEditWastageAllowances({ role: 'Printing Operator', assigned_roles: ['Production Manager'] }), false);
});

test('resolveJobMasterPrinting honors explicit Surface over legacy Rotogravure Reverse default', () => {
  assert.equal(
    resolveJobMasterPrinting({ printing: 'Surface', printing_process: 'Rotogravure Reverse' }, {}),
    'Surface'
  );
  assert.equal(
    resolveJobMasterPrinting({ printing: '', printing_process: 'Rotogravure Surface' }, {}),
    'Surface'
  );
  assert.equal(canonicalJobPrinting('Reverse Printing'), 'Reverse');
  assert.equal(canonicalJobPrinting('Surface Gloss'), 'Surface');
  assert.equal(normalizePrintingMode(''), null);
});

test('migration is idempotent, enforces Admin-only write, hides wastage_allowances from operators via RLS, and requires job_masters.printing', async () => {
  const db = new PGlite();

  await db.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
    END $$;

    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid
    LANGUAGE sql
    STABLE
    AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    CREATE SCHEMA IF NOT EXISTS private;
    CREATE TABLE IF NOT EXISTS public.users (
      id text PRIMARY KEY,
      auth_user_id uuid,
      role text,
      assigned_roles text[] DEFAULT ARRAY[]::text[],
      active boolean DEFAULT true,
      status text DEFAULT 'Active'
    );
    CREATE TABLE IF NOT EXISTS public.role_permissions (
      role text PRIMARY KEY,
      permissions jsonb DEFAULT '{}'::jsonb
    );
    CREATE TABLE IF NOT EXISTS public.system_settings (
      setting_key text PRIMARY KEY,
      setting_value text,
      updated_at timestamptz DEFAULT now()
    );
    ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;

    CREATE TABLE IF NOT EXISTS public.job_masters (
      id text PRIMARY KEY,
      sku_code text,
      job_name text NOT NULL,
      client_name text NOT NULL,
      printing_process text DEFAULT 'Rotogravure Reverse'::text,
      printing text DEFAULT 'Reverse'::text
    );

    INSERT INTO public.users (id, auth_user_id, role) VALUES
      ('USR-ADMIN', '00000000-0000-0000-0000-000000000001', 'Admin'),
      ('USR-PM', '00000000-0000-0000-0000-000000000002', 'Plant Manager'),
      ('USR-PRINT-OP', '00000000-0000-0000-0000-000000000003', 'Printing Operator'),
      ('USR-SHOP-OP', '00000000-0000-0000-0000-000000000004', 'Shop Floor Operator');

    INSERT INTO public.job_masters (id, job_name, client_name, printing_process, printing) VALUES
      ('JM-NULL-REV', 'Legacy Blank Reverse', 'Client A', 'Rotogravure Reverse', NULL),
      ('JM-BLANK-SURF', 'Legacy Blank Surface', 'Client B', 'Rotogravure Surface', '   '),
      ('JM-SURF', 'Explicit Surface', 'Client C', 'Rotogravure Reverse', 'Surface');

    INSERT INTO public.system_settings (setting_key, setting_value)
    VALUES ('extra_print_percent', '3');

    CREATE OR REPLACE FUNCTION private.app_role()
    RETURNS text
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $$
      SELECT u.role FROM public.users u WHERE u.auth_user_id = auth.uid() LIMIT 1;
    $$;

    CREATE OR REPLACE FUNCTION private.app_roles()
    RETURNS text[]
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $$
      SELECT COALESCE((
        SELECT ARRAY[u.role] || COALESCE(u.assigned_roles, ARRAY[]::text[])
        FROM public.users u
        WHERE u.auth_user_id = auth.uid()
        LIMIT 1
      ), ARRAY[]::text[]);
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
      SELECT private.app_role() = 'Admin';
    $$;

    CREATE OR REPLACE FUNCTION private.can_read_setting(setting_key text)
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $$ SELECT true; $$;

    CREATE POLICY system_settings_read ON public.system_settings
      FOR SELECT TO authenticated USING (private.can_read_setting(setting_key));
    CREATE POLICY system_settings_insert ON public.system_settings
      FOR INSERT TO authenticated WITH CHECK (private.can_read_setting(setting_key));
    CREATE POLICY system_settings_update ON public.system_settings
      FOR UPDATE TO authenticated USING (private.can_read_setting(setting_key))
      WITH CHECK (private.can_read_setting(setting_key));
    CREATE POLICY system_settings_delete ON public.system_settings
      FOR DELETE TO authenticated USING (private.has_role(ARRAY['Admin']) AND private.can_read_setting(setting_key));

    GRANT USAGE ON SCHEMA public, private, auth TO authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.system_settings TO authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.job_masters TO authenticated;
  `);

  assert.doesNotMatch(migrationSql, /eamstsaqkbeiywfaanhi/);
  assert.doesNotMatch(migrationSql, /DROP TABLE|DROP VIEW|DROP FUNCTION|DROP POLICY/i);

  // Run twice for idempotency
  await db.exec(migrationSql);
  await db.exec(migrationSql);

  // Backfill checks on legacy job_masters rows
  const jmRows = await db.query(`SELECT id, printing FROM public.job_masters ORDER BY id`);
  assert.deepEqual(
    Object.fromEntries(jmRows.rows.map((r) => [r.id, r.printing])),
    {
      'JM-BLANK-SURF': 'Surface',
      'JM-NULL-REV': 'Reverse',
      'JM-SURF': 'Surface'
    }
  );

  // Omitting printing on new INSERT fails (DEFAULT dropped + NOT NULL)
  await assert.rejects(
    db.query(`INSERT INTO public.job_masters (id, job_name, client_name) VALUES ('JM-OMIT', 'No Printing', 'Client X')`),
    /null value in column "printing"|violates not-null constraint/i
  );

  // Blank or invalid printing fails check constraint
  await assert.rejects(
    db.query(`INSERT INTO public.job_masters (id, job_name, client_name, printing) VALUES ('JM-BAD', 'Bad', 'Client X', 'Flexo')`),
    /job_masters_printing_required/i
  );

  // Valid Reverse / Surface inserts succeed
  await db.query(`INSERT INTO public.job_masters (id, job_name, client_name, printing) VALUES ('JM-NEW-SURF', 'Surface pouch', 'Client S', 'Surface')`);

  // Non-Admin update rejected by trigger, Admin update succeeds and survives second migration run
  await db.query(`BEGIN`);
  await db.query(`SET LOCAL ROLE authenticated`);
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', true)`);
  const pmRead = await db.query(`SELECT setting_key FROM public.system_settings WHERE setting_key = $1`, [WASTAGE_ALLOWANCES_SETTING]);
  assert.equal(pmRead.rows.length, 1);
  await db.query(`SAVEPOINT before_pm_update`);
  await assert.rejects(
    db.query(`UPDATE public.system_settings SET setting_value = '{}' WHERE setting_key = $1`, [WASTAGE_ALLOWANCES_SETTING]),
    /Only an Admin can edit wastage allowances/i
  );
  await db.query(`ROLLBACK TO SAVEPOINT before_pm_update`);

  // Printing Operator cannot even read wastage_allowances via RLS, but can read extra_print_percent
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000003', true)`);
  const printOpRead = await db.query(`SELECT setting_key FROM public.system_settings WHERE setting_key IN ($1, 'extra_print_percent') ORDER BY setting_key`, [WASTAGE_ALLOWANCES_SETTING]);
  assert.deepEqual(printOpRead.rows.map((r) => r.setting_key), ['extra_print_percent']);

  // Shop Floor Operator also cannot read wastage_allowances via RLS
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000004', true)`);
  const shopOpRead = await db.query(`SELECT setting_key FROM public.system_settings WHERE setting_key = $1`, [WASTAGE_ALLOWANCES_SETTING]);
  assert.equal(shopOpRead.rows.length, 0);

  // Admin edits wastage_allowances and re-running migration does not overwrite it
  await db.query(`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true)`);
  const customVal = JSON.stringify({
    ...DEFAULT_WASTAGE_ALLOWANCES,
    printing: { defaultPct: 4, reversePct: 4.5, surfacePct: 2.5 }
  });
  await db.query(`UPDATE public.system_settings SET setting_value = $2 WHERE setting_key = $1`, [WASTAGE_ALLOWANCES_SETTING, customVal]);
  await db.query(`COMMIT`);

  await db.exec(migrationSql);
  const afterRerun = await db.query(`SELECT setting_value FROM public.system_settings WHERE setting_key = $1`, [WASTAGE_ALLOWANCES_SETTING]);
  assert.equal(JSON.parse(afterRerun.rows[0].setting_value).printing.surfacePct, 2.5);

  // Validate script is read-only by default and VALIDATE CONSTRAINT marks convalidated = true
  const previewResults = await db.exec(validateConstraintSql);
  assert.equal(previewResults[0].rows.length, 1);
  assert.equal(previewResults[0].rows[0].convalidated, false);
  assert.equal(previewResults[1].rows.length, 0);

  const validateMatch = validateConstraintSql.match(/-- 2\. VALIDATE[\s\S]*?\n(--\s*ALTER TABLE[\s\S]*)$/);
  assert.ok(validateMatch, 'VALIDATE block missing');
  const validateStmt = validateMatch[1].replace(/^--\s?/gm, '');
  await db.exec(validateStmt);

  const validatedCheck = await db.query(
    `SELECT convalidated FROM pg_constraint WHERE conrelid = 'public.job_masters'::regclass AND conname = 'job_masters_printing_required'`
  );
  assert.equal(validatedCheck.rows[0].convalidated, true);

  await db.close();
});

test('CSV bulk upload, cylinder auto-link, and job card draft do not silently default Printing to Reverse', () => {
  const mapped = autoMapCylinderCsvHeaders(['SKU', 'Job Name', 'Printing']);
  assert.equal(mapped.printing, 'Printing');

  const emptyDraft = buildCylinderJobCardDraft({ jobName: 'New Job' }, null);
  assert.equal(emptyDraft.formData.printing, '');

  for (const relPath of [
    '../src/components/JobMasterDirectory.jsx',
    '../src/components/CylinderManagement.jsx',
    '../src/CylinderJobCardForm.jsx',
    '../src/utils/cylinderJobCardDraft.js'
  ]) {
    const src = fs.readFileSync(new URL(relPath, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /printing[^;\n]*\|\|\s*['"]Reverse['"]/, relPath);
  }

  const cylSrc = fs.readFileSync(new URL('../src/components/CylinderManagement.jsx', import.meta.url), 'utf8');
  assert.match(cylSrc, /if \(missingPrinting\.length > 0\)/);
  const missingIdx = cylSrc.indexOf('if (missingPrinting.length > 0)');
  const readyIdx = cylSrc.indexOf('if (ready.length === 0)', cylSrc.indexOf('const handleConfirmBulkUpload'));
  assert.ok(missingIdx > -1 && readyIdx > -1 && missingIdx < readyIdx, 'missingPrinting guard must run before ready.length === 0');
});
