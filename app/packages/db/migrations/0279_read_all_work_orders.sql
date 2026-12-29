-- 0279 · Dispatchers keep their own list and may read every work order
-- (Elise, 2026-12-29).
--
-- Two ticks under Work orders › Which work orders, for a role on "Only
-- theirs": the All work orders tab (…/all_tab) and finding any work order in
-- the search box (…/all_search). Somebody else's job opens view only. On for
-- OM, Senior OM and OM Under Probation; Admin › Roles turns either off.
--
-- Senior OM was put on "By entity · SFM" the same day so they could see every
-- job, which filled their own list with everybody's: back to Only theirs.
--
-- Roles are not truncated by the seed, so there is no seed twin.

UPDATE role
   SET permissions = COALESCE(permissions, '{}'::jsonb)
       || '{"work_orders/scope/all_tab": {"view": true}, "work_orders/scope/all_search": {"view": true}}'::jsonb
 WHERE code IN ('om_probation', 'om', 'senior_om');

UPDATE role
   SET permissions = (permissions - 'work_orders/scope/entity/SFM')
       || '{"work_orders/scope": {"view": false, "approve": false}}'::jsonb
 WHERE code = 'senior_om';
