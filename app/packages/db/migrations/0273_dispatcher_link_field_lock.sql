-- 0273 · Dispatchers do not change a link (Elise, 2026-12-27).
--
-- OM, Senior OM and OM Under Probation become view-only on the PDF Link. The
-- Sign-Off Link (0205) and the IVR Link (0129) already were; they are written
-- again so the three stay together. The SharePoint Link is typed by nobody.
-- Same merge as 0271. The paths are DISPATCHER_LINK_LOCKED_FIELD_KEYS through
-- fieldPermKey, the roles CLIENT_FM_LOCKED_ROLES: keep the three in step
-- (tests/dispatcher-link-lock.test.ts pins them to this file).
--
-- Roles are not truncated by the seed, so there is no seed twin. Admin > Roles
-- or a per-person Adjust can loosen it again.

UPDATE role r
   SET permissions = COALESCE(r.permissions, '{}'::jsonb) || (
         SELECT jsonb_object_agg(f.path, COALESCE(r.permissions -> f.path, '{}'::jsonb) || '{"edit": false}'::jsonb)
           FROM unnest(ARRAY[
             'work_orders/fields/cico/fields.24. Sign-Off Link',
             'work_orders/fields/cico/fields.25. IVR Link',
             'work_orders/fields/overview/fields.29. PDF Link'
           ]) AS f(path))
 WHERE r.code IN ('om_probation', 'om', 'senior_om');
