-- SELECT-only diagnostic report (safe to run BEFORE or AFTER migration 20261207100000).
-- Uses only pre-migration objects (orders, sfg_goods, system_settings,
-- private.clean_job_name, private.order_dispatched_kg) and inlines the pending-stock
-- and >95% threshold rules (does NOT reference order_pending_stock_kg,
-- sfg_non_pending_statuses, order_close_dispatch_pct, or close_dispatched_kg).

-- Section 1: Completed auto-closed orders not meeting dispatched > threshold% AND pending <= 0.05 kg (reported only; nothing is reopened)
WITH pct_cfg AS (
  SELECT COALESCE((
    SELECT CASE
      WHEN btrim(COALESCE(setting_value, '')) ~ '^[+-]?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$' THEN
        CASE WHEN btrim(setting_value)::numeric <= 0 THEN 95::numeric
             ELSE GREATEST(50::numeric, LEAST(100::numeric, btrim(setting_value)::numeric))
        END
      ELSE 95::numeric
    END
    FROM public.system_settings
    WHERE setting_key = 'order_close_dispatch_pct'
    LIMIT 1
  ), 95::numeric) AS pct
),
pending_by_order AS (
  SELECT
    NULLIF(NULLIF(btrim(regexp_replace(lower(btrim(coalesce(s.order_id, ''))), '^(pr-|rec-)+', '')), ''), 'n/a') AS order_id,
    COALESCE(SUM(
      COALESCE(s.available_kg, GREATEST(COALESCE(s.total_net_kg, 0) - COALESCE(s.consumed_kg, 0), 0))
    ), 0) AS pending_stock_kg
  FROM public.sfg_goods AS s
  WHERE NULLIF(NULLIF(btrim(regexp_replace(lower(btrim(coalesce(s.order_id, ''))), '^(pr-|rec-)+', '')), ''), 'n/a') IS NOT NULL
    AND COALESCE(s.available_kg, GREATEST(COALESCE(s.total_net_kg, 0) - COALESCE(s.consumed_kg, 0), 0)) > 0.05
    AND lower(btrim(COALESCE(s.status, ''))) NOT IN (
      'dispatched', 'fully consumed', 'consumed', 'reversed', 'reverted', 'scrapped'
    )
    AND COALESCE(s.sfg_batch_code, '') NOT LIKE 'SFG-LOT-%'
  GROUP BY 1
),
order_eval AS (
  SELECT
    o.id AS order_id,
    private.clean_job_name(o.job_name) AS job_name,
    o.status,
    o.close_mode,
    o.order_qty_kg,
    COALESCE(private.order_dispatched_kg(o.id, private.clean_job_name(o.job_name)), 0) AS dispatched_kg,
    COALESCE(p.pending_stock_kg, 0) AS pending_stock_kg,
    o.closed_at,
    cfg.pct AS close_dispatch_pct
  FROM public.orders AS o
  CROSS JOIN pct_cfg AS cfg
  LEFT JOIN pending_by_order AS p
    ON p.order_id = NULLIF(NULLIF(btrim(regexp_replace(lower(btrim(coalesce(o.id, ''))), '^(pr-|rec-)+', '')), ''), 'n/a')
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

-- Section 2: Open sfg_goods lots with NULL/blank order_id and available_kg > 0.05 (excluding SFG-LOT-% and terminal statuses)
SELECT
  'sfg_goods_null_order_with_stock'::text AS report_section,
  s.id,
  s.sfg_batch_code,
  s.order_id,
  s.job_name,
  s.status,
  COALESCE(s.available_kg, GREATEST(COALESCE(s.total_net_kg, 0) - COALESCE(s.consumed_kg, 0), 0)) AS pending_kg,
  s.total_net_kg
FROM public.sfg_goods AS s
WHERE nullif(btrim(COALESCE(s.order_id, '')), '') IS NULL
  AND COALESCE(s.available_kg, GREATEST(COALESCE(s.total_net_kg, 0) - COALESCE(s.consumed_kg, 0), 0)) > 0.05
  AND lower(btrim(COALESCE(s.status, ''))) NOT IN (
    'dispatched', 'fully consumed', 'consumed', 'reversed', 'reverted', 'scrapped'
  )
  AND COALESCE(s.sfg_batch_code, '') NOT LIKE 'SFG-LOT-%'
ORDER BY s.sfg_batch_code, s.id;

-- Section 3: Open sfg_goods lots whose non-blank order_id has no matching row in public.orders
SELECT
  'sfg_goods_orphan_order_with_stock'::text AS report_section,
  s.id,
  s.sfg_batch_code,
  s.order_id,
  s.job_name,
  s.status,
  COALESCE(s.available_kg, GREATEST(COALESCE(s.total_net_kg, 0) - COALESCE(s.consumed_kg, 0), 0)) AS pending_kg,
  s.total_net_kg
FROM public.sfg_goods AS s
WHERE NULLIF(NULLIF(btrim(regexp_replace(lower(btrim(coalesce(s.order_id, ''))), '^(pr-|rec-)+', '')), ''), 'n/a') IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.orders AS o
    WHERE NULLIF(NULLIF(btrim(regexp_replace(lower(btrim(coalesce(o.id, ''))), '^(pr-|rec-)+', '')), ''), 'n/a')
        = NULLIF(NULLIF(btrim(regexp_replace(lower(btrim(coalesce(s.order_id, ''))), '^(pr-|rec-)+', '')), ''), 'n/a')
  )
  AND COALESCE(s.available_kg, GREATEST(COALESCE(s.total_net_kg, 0) - COALESCE(s.consumed_kg, 0), 0)) > 0.05
  AND lower(btrim(COALESCE(s.status, ''))) NOT IN (
    'dispatched', 'fully consumed', 'consumed', 'reversed', 'reverted', 'scrapped'
  )
  AND COALESCE(s.sfg_batch_code, '') NOT LIKE 'SFG-LOT-%'
ORDER BY s.order_id, s.sfg_batch_code, s.id;
