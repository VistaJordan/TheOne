-- 0206 · the Dashboard for everyone (Elise, 2026-12-04).

-- A card may be columns stacked by a second field. Keep in step with
-- WIDGET_KINDS (packages/shared/src/dashboards.ts).
ALTER TABLE dashboard_widget DROP CONSTRAINT IF EXISTS dashboard_widget_kind_check;
ALTER TABLE dashboard_widget ADD CONSTRAINT dashboard_widget_kind_check
  CHECK (kind IN ('number', 'bar', 'stacked', 'donut', 'table', 'line', 'gauge', 'live', 'narrative', 'image', 'link'));

-- Every role opens the section and the Main Dashboard, and nothing else in it;
-- the Admin role opens every dashboard we ship (super admins always do). The
-- shipped boards are named so a database that has not made one yet does not
-- reopen it to its first audience. What each board COUNTS (…/scope) and the
-- right to share (create) are left as they are. Admin › Roles changes any of it.
WITH boards AS (
  SELECT 'dashboard/boards/' || k AS key, true AS shipped
    FROM unnest(ARRAY['attention', 'main', 'dispatch-center', 'bottlenecks', 'money', 'accounting', 'payments',
                      'portfolio', 'vendors', 'service-levels', 'maintenance-supervisor', 'vendor-performance',
                      'technician', 'store-manager', 'unified-ops', 'sales']) AS k
  UNION
  SELECT 'dashboard/boards/' || id, false FROM dashboard WHERE system_key IS NULL
), wanted AS (
  SELECT r.id, b.key,
         b.key = 'dashboard/boards/main' OR (r.code = 'admin' AND b.shipped) AS view
    FROM role r CROSS JOIN boards b
   WHERE r.code <> 'service'
     -- A board somebody built is named only where a role was given it.
     AND (b.shipped OR r.permissions ? b.key)
  UNION ALL SELECT id, 'dashboard', true FROM role WHERE code <> 'service'
  UNION ALL SELECT id, 'dashboard/boards', false FROM role WHERE code <> 'service'
), merged AS (
  SELECT r.id, jsonb_object_agg(w.key, COALESCE(r.permissions -> w.key, '{}'::jsonb) || jsonb_build_object('view', w.view)) AS grants
    FROM role r JOIN wanted w ON w.id = r.id
   GROUP BY r.id
)
UPDATE role r SET permissions = r.permissions || m.grants FROM merged m WHERE m.id = r.id;

-- The personal cards of the old Main Dashboard become cards of that person's
-- own view of the new one.
INSERT INTO user_pref (principal_id, key, value)
SELECT p.principal_id, 'dashboard.view.main', jsonb_build_object('added', a.cards)
  FROM user_pref p
 CROSS JOIN LATERAL (
   SELECT jsonb_agg(jsonb_build_object(
            'id', 'mine-' || (c ->> 'id'),
            'label', left(c ->> 'label', 120),
            'width', CASE c ->> 'kind' WHEN 'breakdown' THEN 'half' ELSE 'quarter' END,
            'kind', CASE c ->> 'kind' WHEN 'breakdown' THEN 'bar' ELSE 'number' END,
            'config', CASE c ->> 'kind'
              WHEN 'breakdown' THEN jsonb_build_object('metric', 'count', 'group_field', c -> 'field')
              WHEN 'duration' THEN jsonb_build_object('metric', 'duration',
                'from', (c -> 'from') || '{"kind":"event"}'::jsonb, 'to', (c -> 'to') || '{"kind":"event"}'::jsonb)
              ELSE jsonb_build_object('metric', 'count', 'filters', c -> 'filters') END)) AS cards
     FROM jsonb_array_elements(CASE jsonb_typeof(p.value) WHEN 'array' THEN p.value ELSE '[]'::jsonb END) AS c
    WHERE (c ->> 'kind' = 'breakdown' AND c ? 'field')
       OR (c ->> 'kind' = 'duration' AND c ? 'from' AND c ? 'to')
       OR (c ->> 'kind' = 'count' AND c ? 'filters')
 ) a
 WHERE p.key = 'dashboard.cards' AND a.cards IS NOT NULL
ON CONFLICT (principal_id, key) DO NOTHING;
