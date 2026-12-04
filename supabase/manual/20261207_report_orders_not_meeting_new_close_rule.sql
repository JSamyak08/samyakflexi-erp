-- SELECT-only diagnostic report:
-- 1. Existing auto-closed Completed orders that do not meet the new >95% dispatched
--    and zero pending SFG/FG stock rule (reported only; nothing is reopened).
-- 2. Open sfg_goods rows with NULL/blank order_id that still have available_kg > 0.05
--    and are not non-pending or SFG-LOT-% reusable lots, so operators/admins can review.

WITH pct_cfg AS (
  SELECT private.order_close_dispatch_pct() AS pct
),
order_eval AS (
  SELECT
    o.id AS order_id,
    private.clean_job_name(o.job_name) AS job_name,
    o.status,
    o.close_mode,
    o.order_qty_kg,
    COALESCE(private.order_dispatched_kg(o.id, private.clean_job_name(o.job_name)), 0) AS dispatched_kg,
    COALESCE(private.order_pending_stock_kg(o.id), 0) AS pending_stock_kg,
    o.close_dispatched_kg,
    o.closed_at,
    cfg.pct AS close_dispatch_pct
  FROM public.orders AS o
  CROSS JOIN pct_cfg AS cfg
  WHERE o.status = 'Completed'
    AND COALESCE(o.close_mode, '') = 'auto'
)
SELECT
  'completed_auto_order_below_new_rule'::text AS report_section,
  order_id,
  job_name,
  order_qty_kg,
  dispatched_kg,
  CASE
    WHEN COALESCE(order_qty_kg, 0) > 0 THEN round((dispatched_kg / order_qty_kg) * 100, 2)
    ELSE NULL
  END AS dispatched_pct,
  pending_stock_kg,
  close_dispatched_kg,
  closed_at,
  concat_ws(
    '; ',
    CASE
      WHEN COALESCE(order_qty_kg, 0) <= 0 OR (dispatched_kg / order_qty_kg) <= (close_dispatch_pct / 100.0)
        THEN format('dispatched <= %s%%', close_dispatch_pct)
    END,
    CASE
      WHEN pending_stock_kg > 0.05 THEN format('pending stock %s kg > 0.05', to_char(pending_stock_kg, 'FM999999990.00'))
    END
  ) AS reason
FROM order_eval
WHERE COALESCE(order_qty_kg, 0) <= 0
   OR (dispatched_kg / order_qty_kg) <= (close_dispatch_pct / 100.0)
   OR pending_stock_kg > 0.05
ORDER BY order_id;

-- NULL/blank order_id sfg_goods lots with pending stock > 0.05 kg (excluding reusable SFG-LOT-*)
SELECT
  'sfg_goods_null_order_with_stock'::text AS report_section,
  s.id,
  s.sfg_batch_code,
  s.order_id,
  s.job_name,
  s.status,
  s.available_kg,
  s.total_net_kg
FROM public.sfg_goods AS s
WHERE (s.order_id IS NULL OR btrim(s.order_id) = '')
  AND COALESCE(s.available_kg, 0) > 0.05
  AND NOT (COALESCE(btrim(s.status), '') = ANY (private.sfg_non_pending_statuses()))
  AND COALESCE(s.sfg_batch_code, '') NOT LIKE 'SFG-LOT-%'
ORDER BY s.sfg_batch_code, s.id;
