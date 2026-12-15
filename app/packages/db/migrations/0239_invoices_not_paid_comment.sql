-- 0239 · Invoices Not Paid Comment (Elise, 2026-12-15).
--
-- ClickUp's long-text field of the same name joins the AR section (All
-- fields) under the same key, so the ClickUp sync matches it by name and
-- sends what is typed in OBI. Edited by the dispatchers (OM Under Probation,
-- OM, Senior OM), OP Admin, ATL, TL, AM and Admin: AR as a whole is view-only
-- for the dispatchers and OP Admin, so the grant is on the field's own path.
-- AR keeps whatever rights it has on the section; every other role reads it
-- at most. Change it in Admin › Roles or per person with Adjust.
-- Never client-safe (AR is a client-unsafe section).
--
-- seed.ts carries the same row; role is not truncated by the seed, so the
-- grants live here only. KEEP IN STEP.

INSERT INTO field_def (container_id, key, label, type, type_config, position, client_safe)
SELECT c.id, 'Invoices Not Paid Comment', 'Invoices Not Paid Comment', 'long_text'::field_type, '{}'::jsonb,
       (SELECT COALESCE(max(position), 0) FROM field_def WHERE container_id = c.id) + 1,
       false
  FROM container c
 WHERE c.kind = 'space'
ON CONFLICT (container_id, key) DO NOTHING;

UPDATE field_def SET client_safe = false WHERE key = 'Invoices Not Paid Comment';

CREATE FUNCTION pg_temp.inpc_grant(p_code text, p_path text, p_grant jsonb) RETURNS void AS $$
  UPDATE role
     SET permissions = COALESCE(permissions, '{}'::jsonb)
                       || jsonb_build_object(p_path, COALESCE(permissions -> p_path, '{}'::jsonb) || p_grant)
   WHERE code = p_code;
$$ LANGUAGE sql;

SELECT pg_temp.inpc_grant(r.code, 'work_orders/fields/ar/fields.Invoices Not Paid Comment', '{"view": true, "edit": true}')
  FROM role r
 WHERE r.code IN ('om_probation', 'om', 'senior_om', 'oa', 'atl', 'tl', 'am', 'admin');

SELECT pg_temp.inpc_grant(r.code, 'work_orders/fields/ar/fields.Invoices Not Paid Comment', '{"edit": false}')
  FROM role r
 WHERE r.code NOT IN ('om_probation', 'om', 'senior_om', 'oa', 'atl', 'tl', 'am', 'admin', 'ar', 'service');
