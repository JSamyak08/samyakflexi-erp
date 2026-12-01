-- Atomic, idempotent, role-enforced Barcode Stock Reconciliation commit RPC,
-- deferred rate/purchase update RPC, and tightened RLS on public.stock_adjustments.
--
-- Fixes:
-- 1) Single-transaction commit across inventory_rolls, inventory, and stock_adjustments,
--    idempotent by reconciliationNo session ID (retries do not mint a new REC- id or re-apply).
-- 2) Rate-less additions allowed ONLY for Admin (checked against private.has_role).
-- 3) Operators (Printing Operator, Shop Floor Operator) cannot commit or mutate
--    stock_adjustments even if role_permissions grants inventory = true.

CREATE SCHEMA IF NOT EXISTS private;

-- Tighten public.stock_adjustments write RLS so Operators with inventory=true cannot
-- insert/update/delete stock_adjustments directly, while keeping Stock Count Corrections
-- and Opening Stock Receipt bulk imports working for Admin, Plant Manager, Production Manager,
-- and Store Manager. SELECT stays governed by inventory module access.
-- NOTE: Reconciliation RPCs remain strictly limited to Admin / Store Manager / Plant Manager.
DO $$
BEGIN
  IF to_regclass('public.stock_adjustments') IS NOT NULL
     AND to_regprocedure('private.has_role(text[])') IS NOT NULL
     AND to_regprocedure('private.can_any(text[])') IS NOT NULL THEN
    ALTER TABLE public.stock_adjustments ENABLE ROW LEVEL SECURITY;

    DROP POLICY IF EXISTS stock_adjustments_access ON public.stock_adjustments;
    DROP POLICY IF EXISTS stock_adjustments_select_inventory ON public.stock_adjustments;
    DROP POLICY IF EXISTS stock_adjustments_write_managers ON public.stock_adjustments;
    DROP POLICY IF EXISTS stock_adjustments_update_managers ON public.stock_adjustments;
    DROP POLICY IF EXISTS stock_adjustments_delete_managers ON public.stock_adjustments;

    CREATE POLICY stock_adjustments_select_inventory
      ON public.stock_adjustments
      FOR SELECT
      TO authenticated
      USING (private.can_any(ARRAY['inventory']));

    CREATE POLICY stock_adjustments_write_managers
      ON public.stock_adjustments
      FOR INSERT
      TO authenticated
      WITH CHECK (private.has_role(ARRAY['Admin', 'Plant Manager', 'Production Manager', 'Store Manager']));

    CREATE POLICY stock_adjustments_update_managers
      ON public.stock_adjustments
      FOR UPDATE
      TO authenticated
      USING (private.has_role(ARRAY['Admin', 'Plant Manager', 'Production Manager', 'Store Manager']))
      WITH CHECK (private.has_role(ARRAY['Admin', 'Plant Manager', 'Production Manager', 'Store Manager']));

    CREATE POLICY stock_adjustments_delete_managers
      ON public.stock_adjustments
      FOR DELETE
      TO authenticated
      USING (private.has_role(ARRAY['Admin', 'Plant Manager', 'Production Manager', 'Store Manager']));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.commit_barcode_reconciliation(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session_id text;
  v_existing_session jsonb;
  v_session_record jsonb;
  v_is_admin boolean := false;
  v_caller_role text;
  v_actor text;
  v_iso_now timestamptz := pg_catalog.now();
  v_has_rateless_addition boolean := false;

  v_roll_patches jsonb;
  v_new_rolls jsonb;
  v_new_items jsonb;
  v_updated_items jsonb;
  v_new_adjustments jsonb;

  v_elem jsonb;
  v_barcode text;
  v_roll jsonb;
  v_patch jsonb;
  v_after_qty numeric;
  v_before_qty numeric;
  v_edit_rate numeric;
  v_existing_rate numeric;
  v_has_rate_edit boolean;
  v_roll_meta jsonb;

  v_item_id text;
  v_item_qty numeric;
  v_item_rate numeric;
  v_item_val numeric;
  v_adj_id text;
  v_adj_qty numeric;
  v_adj_rate numeric;
  v_rate_pending boolean;
  v_len numeric;
BEGIN
  -- Enforce caller role from server-side user directory (not client payload)
  IF NOT private.has_role(ARRAY['Admin', 'Store Manager', 'Plant Manager']) THEN
    RAISE EXCEPTION 'Permission denied: only Admin, Store Manager, or Plant Manager can commit barcode stock reconciliation.';
  END IF;
  v_is_admin := private.has_role(ARRAY['Admin']);
  v_caller_role := COALESCE(private.app_role(), CASE WHEN v_is_admin THEN 'Admin' ELSE '' END);

  IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Reconciliation payload must be a JSON object.';
  END IF;

  v_session_record := COALESCE(p_payload -> 'sessionRecord', '{}'::jsonb);
  v_session_id := pg_catalog.btrim(COALESCE(p_payload ->> 'reconciliationNo', v_session_record ->> 'id', v_session_record ->> 'reconciliationNo', ''));
  IF v_session_id = '' THEN
    RAISE EXCEPTION 'Reconciliation session id (reconciliationNo) is required for idempotency.';
  END IF;

  -- Serialize concurrent commits of the same session id and return cached result if already committed
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('barcode_reconciliation:' || v_session_id));

  SELECT payload INTO v_existing_session
  FROM public.stock_adjustments
  WHERE id = v_session_id
  LIMIT 1;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'alreadyCommitted', true,
      'reconciliationNo', v_session_id,
      'sessionRecord', v_existing_session
    );
  END IF;

  v_roll_patches := CASE WHEN pg_catalog.jsonb_typeof(p_payload -> 'rollPatches') = 'array' THEN p_payload -> 'rollPatches' ELSE '[]'::jsonb END;
  v_new_rolls := CASE WHEN pg_catalog.jsonb_typeof(p_payload -> 'newRolls') = 'array' THEN p_payload -> 'newRolls' ELSE '[]'::jsonb END;
  v_new_items := CASE WHEN pg_catalog.jsonb_typeof(p_payload -> 'newInventoryItems') = 'array' THEN p_payload -> 'newInventoryItems' ELSE '[]'::jsonb END;
  v_updated_items := CASE WHEN pg_catalog.jsonb_typeof(p_payload -> 'updatedInventoryItems') = 'array' THEN p_payload -> 'updatedInventoryItems' ELSE '[]'::jsonb END;
  v_new_adjustments := CASE WHEN pg_catalog.jsonb_typeof(p_payload -> 'newAdjustments') = 'array' THEN p_payload -> 'newAdjustments' ELSE '[]'::jsonb END;

  IF pg_catalog.jsonb_array_length(v_roll_patches) = 0 AND pg_catalog.jsonb_array_length(v_new_rolls) = 0 THEN
    RAISE EXCEPTION 'No roll changes or new rolls provided to commit.';
  END IF;

  -- Detect any rate-less addition (new roll or surplus addition without positive rate)
  FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(v_new_rolls) LOOP
    v_adj_rate := COALESCE(NULLIF(pg_catalog.btrim(v_elem ->> 'purchaseRatePerKg'), '')::numeric, NULLIF(pg_catalog.btrim(v_elem ->> 'unitPrice'), '')::numeric, 0);
    IF COALESCE((v_elem ->> 'ratePendingEntry')::boolean, false) OR v_adj_rate <= 0 THEN
      v_has_rateless_addition := true;
    END IF;
  END LOOP;

  FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(v_new_adjustments) LOOP
    v_adj_qty := COALESCE((v_elem ->> 'qtyKg')::numeric, 0);
    IF v_adj_qty > 0 THEN
      v_adj_rate := COALESCE(
        NULLIF(pg_catalog.btrim(v_elem ->> 'purchaseRatePerKg'), '')::numeric,
        NULLIF(pg_catalog.btrim(v_elem ->> 'unitPrice'), '')::numeric,
        NULLIF(pg_catalog.btrim(v_elem ->> 'ratePerKg'), '')::numeric,
        0
      );
      IF COALESCE((v_elem ->> 'ratePendingEntry')::boolean, false) OR v_adj_rate <= 0 THEN
        v_has_rateless_addition := true;
      END IF;
    END IF;
  END LOOP;

  IF v_has_rateless_addition AND NOT v_is_admin THEN
    RAISE EXCEPTION 'Permission denied: rate-less stock additions may only be committed by an Admin.';
  END IF;

  v_actor := COALESCE(NULLIF(pg_catalog.btrim(v_session_record ->> 'committedBy'), ''), v_caller_role, 'System User');

  -- 1. Patch existing inventory_rolls atomically (lock row FOR UPDATE)
  FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(v_roll_patches) LOOP
    v_barcode := pg_catalog.btrim(COALESCE(v_elem ->> 'barcode', v_elem -> 'roll' ->> 'barcodeId', ''));
    v_patch := COALESCE(v_elem -> 'patch', '{}'::jsonb);
    v_roll := COALESCE(v_elem -> 'roll', '{}'::jsonb);
    v_after_qty := COALESCE((v_patch ->> 'availableWeightKg')::numeric, (v_roll ->> 'availableWeightKg')::numeric);

    IF v_barcode = '' OR v_after_qty IS NULL OR v_after_qty < 0 THEN
      RAISE EXCEPTION 'Invalid roll patch payload for barcode %.', COALESCE(NULLIF(v_barcode, ''), '<blank>');
    END IF;

    SELECT available_weight_kg, metadata
      INTO v_before_qty, v_roll_meta
    FROM public.inventory_rolls
    WHERE barcode_id = v_barcode
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Roll barcode % not found in inventory_rolls.', v_barcode;
    END IF;

    v_has_rate_edit := (v_roll ? 'purchaseRatePerKg') AND v_after_qty > COALESCE(v_before_qty, 0);
    IF v_has_rate_edit THEN
      v_edit_rate := GREATEST(0, COALESCE(NULLIF(pg_catalog.btrim(v_roll ->> 'purchaseRatePerKg'), '')::numeric, 0));
    END IF;

    IF v_after_qty > COALESCE(v_before_qty, 0) THEN
      v_existing_rate := COALESCE(
        NULLIF(pg_catalog.btrim(COALESCE(v_roll_meta ->> 'purchaseRatePerKg', v_roll_meta ->> 'unitPrice', '')), '')::numeric,
        0
      );
      IF COALESCE(CASE WHEN v_has_rate_edit THEN v_edit_rate ELSE v_existing_rate END, 0) <= 0 AND NOT v_is_admin THEN
        RAISE EXCEPTION 'Permission denied: rate-less addition on roll % may only be committed by an Admin.', v_barcode;
      END IF;
    END IF;

    UPDATE public.inventory_rolls
    SET available_weight_kg = v_after_qty,
        status = COALESCE(NULLIF(pg_catalog.btrim(v_patch ->> 'status'), ''), status),
        qc_status = COALESCE(NULLIF(pg_catalog.btrim(v_patch ->> 'qcStatus'), ''), qc_status),
        vendor_name = CASE WHEN NULLIF(pg_catalog.btrim(v_roll ->> 'vendorName'), '') IS NOT NULL THEN v_roll ->> 'vendorName' ELSE vendor_name END,
        invoice_no = CASE WHEN NULLIF(pg_catalog.btrim(v_roll ->> 'invoiceNo'), '') IS NOT NULL THEN v_roll ->> 'invoiceNo' ELSE invoice_no END,
        metadata = COALESCE(metadata, '{}'::jsonb) || CASE
          WHEN v_has_rate_edit THEN pg_catalog.jsonb_build_object(
            'purchaseRatePerKg', v_edit_rate,
            'unitPrice', v_edit_rate,
            'ratePendingEntry', (v_edit_rate <= 0)
          )
          ELSE '{}'::jsonb
        END
    WHERE barcode_id = v_barcode;
  END LOOP;

  -- 2. Create synthesized inventory items first (for newly discovered SKUs)
  FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(v_new_items) LOOP
    v_item_id := pg_catalog.btrim(COALESCE(v_elem ->> 'id', ''));
    IF v_item_id = '' THEN
      RAISE EXCEPTION 'New inventory item is missing id.';
    END IF;
    v_item_qty := GREATEST(0, COALESCE((v_elem ->> 'availableQtyKg')::numeric, 0));
    v_item_rate := GREATEST(0, COALESCE((v_elem ->> 'unitPrice')::numeric, (v_elem ->> 'purchaseRatePerKg')::numeric, 0));
    v_item_val := GREATEST(0, COALESCE((v_elem ->> 'purchaseValuation')::numeric, 0));

    INSERT INTO public.inventory (
      id, item_code, item_name, stock_qty_kg, unit_price, category,
      film_type, micron, width_mm, allocated_qty_kg, reorder_level_kg,
      unit, location, last_vendor, last_batch, last_updated, metadata
    ) VALUES (
      v_item_id,
      COALESCE(NULLIF(v_elem ->> 'itemCode', ''), v_item_id),
      COALESCE(NULLIF(v_elem ->> 'itemName', ''), v_item_id),
      v_item_qty,
      v_item_rate,
      COALESCE(NULLIF(v_elem ->> 'category', ''), 'Film Substrates'),
      NULLIF(v_elem ->> 'filmType', ''),
      NULLIF(pg_catalog.btrim(v_elem ->> 'micron'), '')::numeric,
      NULLIF(pg_catalog.btrim(v_elem ->> 'widthMm'), '')::numeric,
      GREATEST(0, COALESCE((v_elem ->> 'allocatedQtyKg')::numeric, 0)),
      GREATEST(0, COALESCE((v_elem ->> 'reorderLevelKg')::numeric, 100)),
      COALESCE(NULLIF(v_elem ->> 'unit', ''), 'Kg'),
      COALESCE(NULLIF(v_elem ->> 'location', ''), 'Store Bay'),
      COALESCE(v_elem ->> 'lastVendor', 'Physical Reconciliation'),
      COALESCE(v_elem ->> 'lastBatch', v_session_id),
      v_iso_now,
      pg_catalog.jsonb_build_object(
        'category', COALESCE(NULLIF(v_elem ->> 'category', ''), 'Film Substrates'),
        'filmType', COALESCE(v_elem ->> 'filmType', ''),
        'micron', (v_elem -> 'micron'),
        'widthMm', (v_elem -> 'widthMm'),
        'availableQtyKg', v_item_qty,
        'unitPrice', v_item_rate,
        'purchaseRatePerKg', v_item_rate,
        'purchaseValuation', v_item_val,
        'unit', COALESCE(NULLIF(v_elem ->> 'unit', ''), 'Kg'),
        'location', COALESCE(NULLIF(v_elem ->> 'location', ''), 'Store Bay'),
        'lastVendor', COALESCE(v_elem ->> 'lastVendor', 'Physical Reconciliation'),
        'lastBatch', COALESCE(v_elem ->> 'lastBatch', v_session_id),
        'lastUpdated', v_iso_now
      )
    )
    ON CONFLICT (id) DO NOTHING;
  END LOOP;

  -- 3. Insert newly added RM-BC barcode rolls
  FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(v_new_rolls) LOOP
    v_barcode := pg_catalog.btrim(COALESCE(v_elem ->> 'barcodeId', v_elem ->> 'id', ''));
    IF v_barcode = '' THEN
      RAISE EXCEPTION 'New roll barcode cannot be blank.';
    END IF;
    v_after_qty := COALESCE((v_elem ->> 'availableWeightKg')::numeric, (v_elem ->> 'netWeightKg')::numeric, 0);
    IF v_after_qty <= 0 THEN
      RAISE EXCEPTION 'New roll % must have weight > 0.', v_barcode;
    END IF;
    v_adj_rate := GREATEST(0, COALESCE((v_elem ->> 'purchaseRatePerKg')::numeric, (v_elem ->> 'unitPrice')::numeric, 0));
    v_rate_pending := COALESCE((v_elem ->> 'ratePendingEntry')::boolean, v_adj_rate <= 0);
    IF v_rate_pending THEN
      v_adj_rate := 0;
    END IF;
    v_len := NULLIF(COALESCE((v_elem ->> 'lengthMeters')::numeric, 0), 0);

    IF EXISTS (SELECT 1 FROM public.inventory_rolls WHERE barcode_id = v_barcode) THEN
      RAISE EXCEPTION 'Roll barcode % already exists in inventory_rolls.', v_barcode;
    END IF;

    INSERT INTO public.inventory_rolls (
      barcode_id, roll_type, item_id, item_name, category, film_type,
      micron, width_mm, net_weight_kg, available_weight_kg, gross_weight_kg,
      length_meters, status, qc_status, inward_datetime, location_bay,
      vendor_name, invoice_no, batch_no, remarks, station_id, metadata
    ) VALUES (
      v_barcode,
      COALESCE(NULLIF(v_elem ->> 'rollType', ''), 'RAW_MATERIAL'),
      COALESCE(v_elem ->> 'itemId', ''),
      COALESCE(NULLIF(v_elem ->> 'itemName', ''), v_barcode),
      COALESCE(NULLIF(v_elem ->> 'category', ''), 'Film Substrates'),
      NULLIF(pg_catalog.btrim(v_elem ->> 'filmType'), ''),
      COALESCE((v_elem ->> 'micron')::numeric, 0),
      COALESCE((v_elem ->> 'widthMm')::numeric, 0),
      v_after_qty,
      v_after_qty,
      COALESCE((v_elem ->> 'grossWeightKg')::numeric, v_after_qty),
      v_len,
      COALESCE(NULLIF(v_elem ->> 'status', ''), 'In Stock (RM)'),
      COALESCE(NULLIF(v_elem ->> 'qcStatus', ''), 'Approved'),
      COALESCE(NULLIF(v_elem ->> 'inwardDatetime', '')::timestamptz, v_iso_now),
      COALESCE(NULLIF(v_elem ->> 'locationBay', ''), 'Store Bay'),
      COALESCE(v_elem ->> 'vendorName', ''),
      COALESCE(v_elem ->> 'invoiceNo', ''),
      COALESCE(v_elem ->> 'batchNo', v_session_id),
      COALESCE(v_elem ->> 'remarks', ''),
      COALESCE(NULLIF(v_elem ->> 'stationId', ''), 'PHYSICAL_RECONCILIATION'),
      pg_catalog.jsonb_build_object(
        'unit', COALESCE(NULLIF(v_elem ->> 'unit', ''), 'Kg'),
        'filmType', COALESCE(v_elem ->> 'filmType', ''),
        'purchaseRatePerKg', v_adj_rate,
        'unitPrice', v_adj_rate,
        'ratePendingEntry', v_rate_pending,
        'reconciliationNo', v_session_id
      )
    );
  END LOOP;

  -- 4. Update affected inventory items (qty, weighted-avg rate, purchaseValuation preserved in metadata)
  FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(v_updated_items) LOOP
    v_item_id := pg_catalog.btrim(COALESCE(v_elem ->> 'id', ''));
    IF v_item_id = '' THEN
      CONTINUE;
    END IF;
    v_item_qty := GREATEST(0, COALESCE((v_elem ->> 'availableQtyKg')::numeric, 0));
    v_item_rate := GREATEST(0, COALESCE((v_elem ->> 'unitPrice')::numeric, (v_elem ->> 'purchaseRatePerKg')::numeric, 0));
    v_item_val := GREATEST(0, COALESCE((v_elem ->> 'purchaseValuation')::numeric, pg_catalog.round(v_item_qty * v_item_rate, 2)));

    UPDATE public.inventory
    SET stock_qty_kg = v_item_qty,
        unit_price = v_item_rate,
        last_updated = v_iso_now,
        metadata = COALESCE(metadata, '{}'::jsonb) || pg_catalog.jsonb_build_object(
          'availableQtyKg', v_item_qty,
          'unitPrice', v_item_rate,
          'purchaseRatePerKg', v_item_rate,
          'purchaseValuation', v_item_val,
          'lastReconciledAt', v_iso_now,
          'lastReconciledBy', v_actor,
          'lastUpdated', v_iso_now
        )
    WHERE id = v_item_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Inventory item % not found during reconciliation update.', v_item_id;
    END IF;
  END LOOP;

  -- 5. Insert per-barcode stock_adjustments ledger entries
  FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(v_new_adjustments) LOOP
    v_adj_id := pg_catalog.btrim(COALESCE(v_elem ->> 'id', ''));
    IF v_adj_id = '' THEN
      RAISE EXCEPTION 'Adjustment record is missing id.';
    END IF;
    INSERT INTO public.stock_adjustments (id, payload, created_at, updated_at)
    VALUES (
      v_adj_id,
      v_elem || pg_catalog.jsonb_build_object('reconciliationId', v_session_id),
      v_iso_now,
      v_iso_now
    );
  END LOOP;

  -- 6. Persist canonical Reconciliation Session Record (marks session committed atomically)
  v_session_record := v_session_record || pg_catalog.jsonb_build_object(
    'id', v_session_id,
    'reconciliationNo', v_session_id,
    'committedByRole', v_caller_role
  );

  INSERT INTO public.stock_adjustments (id, payload, created_at, updated_at)
  VALUES (v_session_id, v_session_record, v_iso_now, v_iso_now);

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'alreadyCommitted', false,
    'reconciliationNo', v_session_id,
    'sessionRecord', v_session_record
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_reconciliation_purchase_details(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_adj jsonb;
  v_adj_id text;
  v_session jsonb;
  v_session_id text;
  v_roll jsonb;
  v_barcode text;
  v_item jsonb;
  v_item_id text;
  v_rate numeric;
  v_vendor text;
  v_invoice text;
  v_batch text;
  v_iso_now timestamptz := pg_catalog.now();
  v_item_qty numeric;
  v_item_rate numeric;
  v_item_val numeric;
BEGIN
  IF NOT private.has_role(ARRAY['Admin', 'Store Manager', 'Plant Manager']) THEN
    RAISE EXCEPTION 'Permission denied: only Admin, Store Manager, or Plant Manager can update reconciliation purchase details.';
  END IF;

  IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Purchase details payload must be a JSON object.';
  END IF;

  v_adj := p_payload -> 'updatedAdjustment';
  v_adj_id := pg_catalog.btrim(COALESCE(v_adj ->> 'id', ''));
  IF v_adj_id = '' THEN
    RAISE EXCEPTION 'updatedAdjustment.id is required.';
  END IF;

  v_rate := GREATEST(0, COALESCE((v_adj ->> 'purchaseRatePerKg')::numeric, 0));
  v_vendor := COALESCE(v_adj ->> 'vendorName', '');
  v_invoice := COALESCE(v_adj ->> 'invoiceNo', '');
  v_batch := COALESCE(v_adj ->> 'batchNo', '');

  INSERT INTO public.stock_adjustments (id, payload, created_at, updated_at)
  VALUES (v_adj_id, v_adj, v_iso_now, v_iso_now)
  ON CONFLICT (id) DO UPDATE SET
    payload = EXCLUDED.payload,
    updated_at = EXCLUDED.updated_at;

  v_session := p_payload -> 'updatedSession';
  IF v_session IS NOT NULL AND pg_catalog.jsonb_typeof(v_session) = 'object' THEN
    v_session_id := pg_catalog.btrim(COALESCE(v_session ->> 'id', v_session ->> 'reconciliationNo', ''));
    IF v_session_id <> '' THEN
      UPDATE public.stock_adjustments
      SET payload = v_session,
          updated_at = v_iso_now
      WHERE id = v_session_id;
    END IF;
  END IF;

  v_roll := p_payload -> 'updatedRoll';
  IF v_roll IS NOT NULL AND pg_catalog.jsonb_typeof(v_roll) = 'object' THEN
    v_barcode := pg_catalog.btrim(COALESCE(v_roll ->> 'barcodeId', v_roll ->> 'id', v_adj ->> 'barcode', ''));
    IF v_barcode <> '' THEN
      UPDATE public.inventory_rolls
      SET vendor_name = CASE WHEN NULLIF(pg_catalog.btrim(v_vendor), '') IS NOT NULL THEN v_vendor ELSE vendor_name END,
          invoice_no = CASE WHEN NULLIF(pg_catalog.btrim(v_invoice), '') IS NOT NULL THEN v_invoice ELSE invoice_no END,
          batch_no = CASE WHEN NULLIF(pg_catalog.btrim(v_batch), '') IS NOT NULL THEN v_batch ELSE batch_no END,
          metadata = COALESCE(metadata, '{}'::jsonb) || pg_catalog.jsonb_build_object(
            'purchaseRatePerKg', v_rate,
            'unitPrice', v_rate,
            'ratePendingEntry', (v_rate <= 0)
          )
      WHERE barcode_id = v_barcode;
    END IF;
  END IF;

  v_item := p_payload -> 'updatedItem';
  IF v_item IS NOT NULL AND pg_catalog.jsonb_typeof(v_item) = 'object' THEN
    v_item_id := pg_catalog.btrim(COALESCE(v_item ->> 'id', ''));
    IF v_item_id <> '' THEN
      v_item_qty := GREATEST(0, COALESCE((v_item ->> 'availableQtyKg')::numeric, 0));
      v_item_rate := GREATEST(0, COALESCE((v_item ->> 'unitPrice')::numeric, (v_item ->> 'purchaseRatePerKg')::numeric, 0));
      v_item_val := GREATEST(0, COALESCE((v_item ->> 'purchaseValuation')::numeric, pg_catalog.round(v_item_qty * v_item_rate, 2)));
      UPDATE public.inventory
      SET unit_price = v_item_rate,
          last_vendor = CASE WHEN NULLIF(pg_catalog.btrim(v_vendor), '') IS NOT NULL THEN v_vendor ELSE last_vendor END,
          last_updated = v_iso_now,
          metadata = COALESCE(metadata, '{}'::jsonb) || pg_catalog.jsonb_build_object(
            'unitPrice', v_item_rate,
            'purchaseRatePerKg', v_item_rate,
            'purchaseValuation', v_item_val,
            'lastUpdated', v_iso_now
          )
      WHERE id = v_item_id;
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'adjustmentId', v_adj_id,
    'ratePerKg', v_rate,
    'ratePendingEntry', (v_rate <= 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.commit_barcode_reconciliation(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.commit_barcode_reconciliation(jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.update_reconciliation_purchase_details(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_reconciliation_purchase_details(jsonb) TO authenticated;
