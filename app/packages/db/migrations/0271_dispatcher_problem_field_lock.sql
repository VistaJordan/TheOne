-- 0271 · Dispatchers do not change what the problem is (Elise, 2026-12-27).
--
-- OM, Senior OM and OM Under Probation become view-only on the Sub Category,
-- the Problem Type and its "What is the problem?", and on "Is this WO a
-- recall?" with its Original WO. Same merge as 0129. The paths are
-- DISPATCHER_PROBLEM_LOCKED_FIELD_KEYS through fieldPermKey, the roles
-- CLIENT_FM_LOCKED_ROLES: keep the three in step
-- (tests/dispatcher-problem-lock.test.ts pins them to this file).
--
-- Raising a work order still takes them (CREATE_FILLABLE_FIELD_KEYS). Roles
-- are not truncated by the seed, so there is no seed twin. Admin > Roles or a
-- per-person Adjust can loosen it again.

UPDATE role r
   SET permissions = COALESCE(r.permissions, '{}'::jsonb) || (
         SELECT jsonb_object_agg(f.path, COALESCE(r.permissions -> f.path, '{}'::jsonb) || '{"edit": false}'::jsonb)
           FROM unnest(ARRAY[
             'work_orders/fields/overview/fields.Sub Category',
             'work_orders/fields/overview/fields.Problem Type',
             'work_orders/fields/overview/fields.Problem Type Other',
             'work_orders/fields/overview/fields.Is Recall',
             'work_orders/fields/overview/fields.Original WO'
           ]) AS f(path))
 WHERE r.code IN ('om_probation', 'om', 'senior_om');
