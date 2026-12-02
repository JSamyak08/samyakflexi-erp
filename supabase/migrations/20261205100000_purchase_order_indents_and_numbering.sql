-- Purchase Order indent persistence, unified IND-<YEAR>-<NUMBER> allocator,
-- unique indent number guard, and atomic consolidated Order-to-PO + Indent RPC.
--
-- Rules & invariants:
-- 1. Dedicated columns on public.purchase_orders: indent_number text, indent_date date.
--    Existing purchase_orders and material_indents rows are NEVER modified or backfilled.
-- 2. Unique guard on lower(btrim(payload ->> 'indentNo')) in public.material_indents.
-- 3. Indent number format: IND-<YEAR>-<NUMBER> using Asia/Kolkata calendar year.
--    The next number is GREATEST(max existing serial for that year, 100) + 1
--    (so existing IND-2026-001..003 stay untouched and the first new indent is IND-2026-101).
-- 4. Concurrency-safe server allocation uses pg_advisory_xact_lock + private.indent_number_claims
--    so concurrent requests never allocate or insert duplicate indent numbers.
-- 5. Timestamp 20261205100000 is strictly after 20261204120000_role_gates_flags_and_allowances.sql.

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
    GRANT USAGE ON SCHEMA private TO postgres;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT USAGE ON SCHEMA private TO service_role;
  END IF;
END $$;

-- 1. Dedicated columns on public.purchase_orders (no backfill / no rewrite of existing rows)
ALTER TABLE public.purchase_orders ADD COLUMN IF NOT EXISTS indent_number text;
ALTER TABLE public.purchase_orders ADD COLUMN IF NOT EXISTS indent_date date;

-- 2. Unique guard on public.material_indents(payload ->> 'indentNo')
DO $idx$
BEGIN
  IF to_regclass('public.material_indents') IS NULL THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'material_indents_indent_no_ci_unique'
  ) THEN
    IF NOT EXISTS (
      SELECT lower(btrim(payload ->> 'indentNo'))
      FROM public.material_indents
      WHERE NULLIF(btrim(COALESCE(payload ->> 'indentNo', '')), '') IS NOT NULL
      GROUP BY lower(btrim(payload ->> 'indentNo'))
      HAVING count(*) > 1
    ) THEN
      CREATE UNIQUE INDEX material_indents_indent_no_ci_unique
        ON public.material_indents ((lower(btrim(payload ->> 'indentNo'))))
        WHERE NULLIF(btrim(COALESCE(payload ->> 'indentNo', '')), '') IS NOT NULL;
    END IF;
  END IF;
END $idx$;

-- 3. Private claim registry and concurrency-safe allocator
CREATE TABLE IF NOT EXISTS private.indent_number_claims (
  number_key text PRIMARY KEY,
  indent_id text,
  claimed_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON TABLE private.indent_number_claims FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.indent_year()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata'), 'YYYY');
$$;

REVOKE ALL ON FUNCTION private.indent_year() FROM PUBLIC;

CREATE OR REPLACE FUNCTION private.indent_today()
RETURNS date
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date;
$$;

REVOKE ALL ON FUNCTION private.indent_today() FROM PUBLIC;

CREATE OR REPLACE FUNCTION private.indent_serial(p_number text, p_year text)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN coalesce(p_year, '') ~ '^[0-9]{4}$'
     AND lower(btrim(coalesce(p_number, ''))) ~ ('^ind-' || p_year || '-[0-9]+$')
    THEN (regexp_match(lower(btrim(p_number)), '^ind-[0-9]{4}-([0-9]+)$'))[1]::bigint
    ELSE NULL
  END;
$$;

REVOKE ALL ON FUNCTION private.indent_serial(text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION private.allocate_indent_number()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_year text;
  max_found bigint := 0;
  serial bigint := 100;
  candidate text;
  key text;
  guard integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('samyak-indent-no'));
  v_year := private.indent_year();

  SELECT COALESCE(MAX(n), 0)
    INTO max_found
  FROM (
    SELECT private.indent_serial(m.payload ->> 'indentNo', v_year) AS n
    FROM public.material_indents AS m
    UNION ALL
    SELECT private.indent_serial(m.id, v_year) AS n
    FROM public.material_indents AS m
    UNION ALL
    SELECT private.indent_serial(c.number_key, v_year) AS n
    FROM private.indent_number_claims AS c
  ) AS used;

  serial := GREATEST(COALESCE(max_found, 0), 100);

  LOOP
    serial := serial + 1;
    guard := guard + 1;
    IF guard > 100000 THEN
      RAISE EXCEPTION 'Could not allocate an indent number';
    END IF;
    candidate := 'IND-' || v_year || '-' || serial::text;
    key := lower(btrim(candidate));
    IF EXISTS (
      SELECT 1
      FROM public.material_indents AS m
      WHERE lower(btrim(coalesce(m.payload ->> 'indentNo', ''))) = key
         OR lower(btrim(coalesce(m.id, ''))) = key
    ) OR EXISTS (
      SELECT 1
      FROM private.indent_number_claims AS c
      WHERE c.number_key = key
    ) THEN
      CONTINUE;
    END IF;
    INSERT INTO private.indent_number_claims (number_key, indent_id)
    VALUES (key, NULL);
    RETURN candidate;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION private.allocate_indent_number() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.allocate_indent_number()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  end_user boolean := false;
  auth_present boolean := false;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth')
     AND to_regprocedure('auth.uid()') IS NOT NULL THEN
    EXECUTE 'SELECT auth.uid() IS NOT NULL' INTO auth_present;
  END IF;
  end_user := coalesce(current_setting('request.jwt.claim.role', true), '') IN ('anon', 'authenticated')
    OR auth_present;
  IF end_user AND to_regprocedure('private.can_any(text[])') IS NOT NULL THEN
    IF NOT (
      (to_regprocedure('private.has_role(text[])') IS NOT NULL AND private.has_role(ARRAY['Plant Manager']::text[]))
      OR private.can_any(ARRAY['material_indents', 'inventory', 'orders', 'job_punching', 'purchase_orders']::text[])
    ) THEN
      RAISE EXCEPTION 'This account cannot allocate an indent number'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN private.allocate_indent_number();
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_indent_number() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.allocate_indent_number() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.release_indent_number(p_number text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  key text := lower(btrim(coalesce(p_number, '')));
BEGIN
  IF key = '' THEN
    RETURN;
  END IF;
  DELETE FROM private.indent_number_claims
  WHERE number_key = key
    AND indent_id IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.release_indent_number(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_indent_number(text) TO authenticated, service_role;

-- 4. Helper to enforce indent approval role gates even inside SECURITY DEFINER RPCs
CREATE OR REPLACE FUNCTION private.assert_indent_approval_allowed(p_payload jsonb)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_decision text := NULL;
  v_keys jsonb := '{}'::jsonb;
  v_end_user boolean := false;
  v_auth_present boolean := false;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth')
     AND to_regprocedure('auth.uid()') IS NOT NULL THEN
    EXECUTE 'SELECT auth.uid() IS NOT NULL' INTO v_auth_present;
  END IF;
  v_end_user := coalesce(current_setting('request.jwt.claim.role', true), '') IN ('anon', 'authenticated')
    OR v_auth_present;
  IF NOT v_end_user THEN
    RETURN;
  END IF;

  IF to_regprocedure('private.material_indent_decision(text)') IS NOT NULL THEN
    v_decision := private.material_indent_decision(p_payload ->> 'status');
  ELSIF lower(btrim(coalesce(p_payload ->> 'status', ''))) LIKE '%approved%' THEN
    v_decision := 'approved';
  ELSIF lower(btrim(coalesce(p_payload ->> 'status', ''))) LIKE '%reject%' THEN
    v_decision := 'rejected';
  END IF;

  IF to_regprocedure('private.material_indent_approval_keys(jsonb)') IS NOT NULL THEN
    v_keys := private.material_indent_approval_keys(p_payload);
  END IF;

  IF v_decision IS NOT NULL OR v_keys <> '{}'::jsonb THEN
    IF to_regprocedure('private.can_approve_material_indent()') IS NOT NULL THEN
      IF NOT private.can_approve_material_indent() THEN
        RAISE EXCEPTION 'Only an Admin can approve or reject a material indent'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION private.assert_indent_approval_allowed(jsonb) FROM PUBLIC;

-- 5. Concurrency-safe RPC to create a new material indent without overwriting other concurrent indents
CREATE OR REPLACE FUNCTION public.save_material_indent(p_indent jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_end_user boolean := false;
  v_auth_present boolean := false;
  v_auto boolean := false;
  v_indent_no text;
  v_indent_key text;
  v_id text;
  v_date text;
  v_payload jsonb;
  v_claim_owner text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth')
     AND to_regprocedure('auth.uid()') IS NOT NULL THEN
    EXECUTE 'SELECT auth.uid() IS NOT NULL' INTO v_auth_present;
  END IF;
  v_end_user := coalesce(current_setting('request.jwt.claim.role', true), '') IN ('anon', 'authenticated')
    OR v_auth_present;
  IF v_end_user AND to_regprocedure('private.can_any(text[])') IS NOT NULL THEN
    IF NOT private.can_any(ARRAY['material_indents']::text[]) THEN
      RAISE EXCEPTION 'This account cannot create a material indent'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_indent IS NULL OR jsonb_typeof(p_indent) <> 'object' THEN
    RAISE EXCEPTION 'Material indent payload is required'
      USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(COALESCE(p_indent -> 'items', '[]'::jsonb)) <> 'array'
     OR jsonb_array_length(COALESCE(p_indent -> 'items', '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'Material indent must contain at least one line item'
      USING ERRCODE = '23514';
  END IF;

  PERFORM private.assert_indent_approval_allowed(p_indent);
  PERFORM pg_advisory_xact_lock(hashtext('samyak-indent-no'));

  v_indent_no := NULLIF(btrim(COALESCE(p_indent ->> 'indentNo', '')), '');
  v_auto := lower(coalesce(p_indent ->> 'autoNumber', '')) IN ('true', '1', 'yes') OR v_indent_no IS NULL;

  IF v_auto THEN
    v_indent_no := private.allocate_indent_number();
    v_id := v_indent_no;
  ELSE
    v_id := COALESCE(NULLIF(btrim(COALESCE(p_indent ->> 'id', '')), ''), v_indent_no);
  END IF;

  v_indent_key := lower(btrim(v_indent_no));

  IF EXISTS (
    SELECT 1
    FROM public.material_indents AS m
    WHERE lower(btrim(coalesce(m.payload ->> 'indentNo', ''))) = v_indent_key
       OR lower(btrim(coalesce(m.id, ''))) = lower(btrim(v_id))
  ) THEN
    RAISE EXCEPTION 'Material indent number % already exists.', v_indent_no
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO private.indent_number_claims (number_key, indent_id)
  VALUES (v_indent_key, v_id)
  ON CONFLICT (number_key) DO NOTHING;

  SELECT indent_id INTO v_claim_owner
  FROM private.indent_number_claims
  WHERE number_key = v_indent_key;

  IF v_claim_owner IS NULL THEN
    UPDATE private.indent_number_claims
    SET indent_id = v_id
    WHERE number_key = v_indent_key
      AND indent_id IS NULL;
    SELECT indent_id INTO v_claim_owner
    FROM private.indent_number_claims
    WHERE number_key = v_indent_key;
  END IF;

  IF v_claim_owner IS DISTINCT FROM v_id THEN
    RAISE EXCEPTION 'Material indent number % is already claimed.', v_indent_no
      USING ERRCODE = '23505';
  END IF;

  v_date := COALESCE(
    NULLIF(btrim(COALESCE(p_indent ->> 'date', '')), ''),
    to_char(private.indent_today(), 'YYYY-MM-DD')
  );

  v_payload := (p_indent - 'autoNumber') || jsonb_build_object(
    'id', v_id,
    'indentNo', v_indent_no,
    'date', v_date,
    'status', COALESCE(NULLIF(btrim(COALESCE(p_indent ->> 'status', '')), ''), 'Pending Approval')
  );

  INSERT INTO public.material_indents (id, payload, created_at, updated_at)
  VALUES (v_id, v_payload, now(), now());

  RETURN v_payload;
END;
$$;

REVOKE ALL ON FUNCTION public.save_material_indent(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_material_indent(jsonb) TO authenticated, service_role;

-- 6. Atomic all-or-nothing RPC for Order Management consolidated PO + automatic Material Indent
CREATE OR REPLACE FUNCTION public.create_consolidated_order_po_with_indent(
  p_po jsonb,
  p_indent jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_end_user boolean := false;
  v_auth_present boolean := false;
  v_po_number text;
  v_po_id text;
  v_po_date date;
  v_delivery_date date;
  v_promised_date date;
  v_indent_no text;
  v_indent_key text;
  v_indent_date date;
  v_indent_date_text text;
  v_indent_payload jsonb;
  v_po_row public.purchase_orders%ROWTYPE;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth')
     AND to_regprocedure('auth.uid()') IS NOT NULL THEN
    EXECUTE 'SELECT auth.uid() IS NOT NULL' INTO v_auth_present;
  END IF;
  v_end_user := coalesce(current_setting('request.jwt.claim.role', true), '') IN ('anon', 'authenticated')
    OR v_auth_present;
  IF v_end_user AND to_regprocedure('private.can_any(text[])') IS NOT NULL THEN
    IF NOT (
      (to_regprocedure('private.has_role(text[])') IS NOT NULL AND private.has_role(ARRAY['Plant Manager']::text[]))
      OR private.can_any(ARRAY['orders', 'job_punching', 'purchase_orders', 'inventory', 'material_indents']::text[])
    ) THEN
      RAISE EXCEPTION 'This account cannot issue a consolidated purchase order and indent'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_po IS NULL OR jsonb_typeof(p_po) <> 'object' THEN
    RAISE EXCEPTION 'Purchase order payload is required'
      USING ERRCODE = '22023';
  END IF;

  v_po_number := NULLIF(btrim(COALESCE(p_po ->> 'po_number', p_po ->> 'poNumber', '')), '');
  IF v_po_number IS NULL THEN
    RAISE EXCEPTION 'Purchase order number is required'
      USING ERRCODE = '23514';
  END IF;
  v_po_id := COALESCE(NULLIF(btrim(COALESCE(p_po ->> 'id', '')), ''), v_po_number);

  IF jsonb_typeof(COALESCE(p_po -> 'items', '[]'::jsonb)) <> 'array'
     OR jsonb_array_length(COALESCE(p_po -> 'items', '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'Purchase order must include at least one item'
      USING ERRCODE = '23514';
  END IF;

  IF jsonb_typeof(COALESCE(p_indent -> 'items', '[]'::jsonb)) <> 'array'
     OR jsonb_array_length(COALESCE(p_indent -> 'items', '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'Material indent must include at least one requirement item'
      USING ERRCODE = '23514';
  END IF;

  PERFORM private.assert_indent_approval_allowed(COALESCE(p_indent, '{}'::jsonb));

  IF EXISTS (
    SELECT 1
    FROM public.purchase_orders AS p
    WHERE lower(btrim(coalesce(p.po_number, ''))) = lower(btrim(v_po_number))
       OR lower(btrim(coalesce(p.id, ''))) = lower(btrim(v_po_id))
  ) THEN
    RAISE EXCEPTION 'Purchase order % already exists.', v_po_number
      USING ERRCODE = '23505';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('samyak-indent-no'));
  v_indent_no := private.allocate_indent_number();
  v_indent_key := lower(btrim(v_indent_no));

  UPDATE private.indent_number_claims
  SET indent_id = v_indent_no
  WHERE number_key = v_indent_key;

  v_indent_date := COALESCE(
    NULLIF(btrim(COALESCE(p_indent ->> 'date', p_po ->> 'indent_date', '')), '')::date,
    private.indent_today()
  );
  v_indent_date_text := to_char(v_indent_date, 'YYYY-MM-DD');

  v_po_date := COALESCE(
    NULLIF(btrim(COALESCE(p_po ->> 'po_date', p_po ->> 'poDate', '')), '')::date,
    private.indent_today()
  );
  v_delivery_date := NULLIF(btrim(COALESCE(p_po ->> 'delivery_date', p_po ->> 'deliveryDate', '')), '')::date;
  v_promised_date := COALESCE(
    NULLIF(btrim(COALESCE(p_po ->> 'promised_delivery_date', p_po ->> 'promisedDeliveryDate', '')), '')::date,
    v_delivery_date
  );

  v_indent_payload := (COALESCE(p_indent, '{}'::jsonb) - 'autoNumber') || jsonb_build_object(
    'id', v_indent_no,
    'indentNo', v_indent_no,
    'date', v_indent_date_text,
    'priority', COALESCE(NULLIF(btrim(COALESCE(p_indent ->> 'priority', '')), ''), 'Normal'),
    'department', COALESCE(NULLIF(btrim(COALESCE(p_indent ->> 'department', '')), ''), 'Order Planning & Procurement'),
    'status', COALESCE(NULLIF(btrim(COALESCE(p_indent ->> 'status', '')), ''), 'PO Issued'),
    'poNumber', v_po_number,
    'poDate', to_char(v_po_date, 'YYYY-MM-DD'),
    'vendorName', NULLIF(btrim(COALESCE(p_indent ->> 'vendorName', p_po ->> 'vendor_name', p_po ->> 'vendorName', '')), '')
  );

  INSERT INTO public.material_indents (id, payload, created_at, updated_at)
  VALUES (v_indent_no, v_indent_payload, now(), now());

  INSERT INTO public.purchase_orders (
    id,
    po_number,
    po_date,
    delivery_date,
    promised_delivery_date,
    vendor_id,
    vendor_name,
    vendor_details,
    category,
    items,
    total_qty_kg,
    subtotal,
    tax_amount,
    total_amount,
    payment_terms,
    logistic_details,
    notes,
    remarks,
    status,
    source,
    linked_order_id,
    linked_order_name,
    linked_requirements,
    indent_number,
    indent_date,
    created_by,
    created_at,
    updated_at
  )
  VALUES (
    v_po_id,
    v_po_number,
    v_po_date,
    v_delivery_date,
    v_promised_date,
    NULLIF(btrim(COALESCE(p_po ->> 'vendor_id', p_po ->> 'vendorId', '')), ''),
    COALESCE(NULLIF(btrim(COALESCE(p_po ->> 'vendor_name', p_po ->> 'vendorName', '')), ''), 'Vendor'),
    COALESCE(p_po -> 'vendor_details', p_po -> 'vendor', '{}'::jsonb),
    COALESCE(NULLIF(btrim(COALESCE(p_po ->> 'category', '')), ''), 'Film Substrates'),
    COALESCE(p_po -> 'items', '[]'::jsonb),
    COALESCE((p_po ->> 'total_qty_kg')::numeric, (p_po ->> 'totalQtyKg')::numeric, 0),
    COALESCE((p_po ->> 'subtotal')::numeric, 0),
    COALESCE((p_po ->> 'tax_amount')::numeric, (p_po ->> 'taxAmount')::numeric, 0),
    COALESCE((p_po ->> 'total_amount')::numeric, (p_po ->> 'totalAmount')::numeric, 0),
    COALESCE(NULLIF(btrim(COALESCE(p_po ->> 'payment_terms', p_po ->> 'paymentTerms', '')), ''), '30 Days Net'),
    COALESCE(NULLIF(btrim(COALESCE(p_po ->> 'logistic_details', p_po ->> 'logisticDetails', '')), ''), 'Freight Included within Indore'),
    COALESCE(p_po ->> 'notes', ''),
    COALESCE(p_po ->> 'remarks', p_po ->> 'notes', ''),
    COALESCE(NULLIF(btrim(COALESCE(p_po ->> 'status', '')), ''), 'Pending Delivery'),
    COALESCE(NULLIF(btrim(COALESCE(p_po ->> 'source', '')), ''), 'Order Management'),
    NULLIF(btrim(COALESCE(p_po ->> 'linked_order_id', p_po ->> 'linkedOrderId', '')), ''),
    NULLIF(btrim(COALESCE(p_po ->> 'linked_order_name', p_po ->> 'linkedOrderName', '')), ''),
    COALESCE(p_po -> 'linked_requirements', p_po -> 'linkedRequirements', '[]'::jsonb),
    v_indent_no,
    v_indent_date,
    COALESCE(NULLIF(btrim(COALESCE(p_po ->> 'created_by', p_po ->> 'createdBy', '')), ''), 'Operations Desk'),
    now(),
    now()
  )
  RETURNING * INTO v_po_row;

  RETURN jsonb_build_object(
    'po', row_to_json(v_po_row)::jsonb,
    'indent', v_indent_payload
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_consolidated_order_po_with_indent(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_consolidated_order_po_with_indent(jsonb, jsonb) TO authenticated, service_role;
