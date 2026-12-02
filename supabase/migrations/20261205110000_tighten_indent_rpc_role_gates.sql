-- Follow-up security hardening for indent RPC role gates.
--
-- Tightens public.allocate_indent_number(), public.release_indent_number(text),
-- and public.create_consolidated_order_po_with_indent(jsonb, jsonb) so ONLY
-- Plant Manager OR callers holding 'purchase_orders' or 'material_indents'
-- permissions (plus Admin via private.can_any) may allocate, release unbound
-- claims, or atomically create consolidated POs with indents.
--
-- Removes 'orders', 'job_punching', and 'inventory' from these RPC gates so
-- Sales Manager, QC Chemist, and operators (Printing Operator, Shop Floor Operator)
-- are denied with SQLSTATE 42501. Bound claims (indent_id IS NOT NULL) remain
-- protected against release_indent_number.
--
-- Idempotent follow-up to 20261205100000_purchase_order_indents_and_numbering.sql.
-- Does not rewrite existing purchase_orders, material_indents, or role_permissions rows.

CREATE OR REPLACE FUNCTION public.allocate_indent_number()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_end_user boolean := false;
  v_auth_present boolean := false;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth')
     AND to_regprocedure('auth.uid()') IS NOT NULL THEN
    EXECUTE 'SELECT auth.uid() IS NOT NULL' INTO v_auth_present;
  END IF;
  v_end_user := coalesce(current_setting('request.jwt.claim.role', true), '') IN ('anon', 'authenticated')
    OR v_auth_present;

  IF v_end_user THEN
    IF to_regprocedure('private.can_any(text[])') IS NULL THEN
      RAISE EXCEPTION 'This account cannot allocate an indent number'
        USING ERRCODE = '42501';
    END IF;
    IF NOT (
      (
        to_regprocedure('private.has_role(text[])') IS NOT NULL
        AND private.has_role(ARRAY['Plant Manager']::text[])
      )
      OR private.can_any(ARRAY['purchase_orders', 'material_indents']::text[])
    ) THEN
      RAISE EXCEPTION 'This account cannot allocate an indent number'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN private.allocate_indent_number();
END;
$$;

CREATE OR REPLACE FUNCTION public.release_indent_number(p_number text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_end_user boolean := false;
  v_auth_present boolean := false;
  key text := lower(btrim(coalesce(p_number, '')));
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth')
     AND to_regprocedure('auth.uid()') IS NOT NULL THEN
    EXECUTE 'SELECT auth.uid() IS NOT NULL' INTO v_auth_present;
  END IF;
  v_end_user := coalesce(current_setting('request.jwt.claim.role', true), '') IN ('anon', 'authenticated')
    OR v_auth_present;

  IF v_end_user THEN
    IF to_regprocedure('private.can_any(text[])') IS NULL THEN
      RAISE EXCEPTION 'This account cannot release an indent number'
        USING ERRCODE = '42501';
    END IF;
    IF NOT (
      (
        to_regprocedure('private.has_role(text[])') IS NOT NULL
        AND private.has_role(ARRAY['Plant Manager']::text[])
      )
      OR private.can_any(ARRAY['purchase_orders', 'material_indents']::text[])
    ) THEN
      RAISE EXCEPTION 'This account cannot release an indent number'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF key = '' THEN
    RETURN;
  END IF;
  DELETE FROM private.indent_number_claims
  WHERE number_key = key
    AND indent_id IS NULL;
END;
$$;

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

  IF v_end_user THEN
    IF to_regprocedure('private.can_any(text[])') IS NULL THEN
      RAISE EXCEPTION 'This account cannot issue a consolidated purchase order and indent'
        USING ERRCODE = '42501';
    END IF;
    IF NOT (
      (
        to_regprocedure('private.has_role(text[])') IS NOT NULL
        AND private.has_role(ARRAY['Plant Manager']::text[])
      )
      OR private.can_any(ARRAY['purchase_orders', 'material_indents']::text[])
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

REVOKE ALL ON FUNCTION public.allocate_indent_number() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_indent_number(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_consolidated_order_po_with_indent(jsonb, jsonb) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.allocate_indent_number() FROM anon;
    REVOKE ALL ON FUNCTION public.release_indent_number(text) FROM anon;
    REVOKE ALL ON FUNCTION public.create_consolidated_order_po_with_indent(jsonb, jsonb) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.allocate_indent_number() TO authenticated;
    GRANT EXECUTE ON FUNCTION public.release_indent_number(text) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.create_consolidated_order_po_with_indent(jsonb, jsonb) TO authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.allocate_indent_number() TO service_role;
    GRANT EXECUTE ON FUNCTION public.release_indent_number(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.create_consolidated_order_po_with_indent(jsonb, jsonb) TO service_role;
  END IF;
END $$;
