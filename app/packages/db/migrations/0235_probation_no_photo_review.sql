-- 0235 · OM Under Probation does not approve pictures (Elise, 2026-12-11).
--
-- The dispatchers (OM, Senior OM) and the managers approve or decline what is
-- uploaded on a work order; OM Under Probation's own uploads wait for them.
-- 0061 never granted it to the probation tier, but an unset `approve` there
-- could still come from the role's other grants, so it is set to false here
-- and the Roles screen shows it. The API refuses it whatever an Adjust says
-- (mayReviewPhotosByRole in shared attachments.ts). `role` is not truncated by
-- the seed, so this lives here only.
UPDATE role
   SET permissions = jsonb_set(
         permissions,
         '{work_orders/attachments}',
         COALESCE(permissions -> 'work_orders/attachments', '{}'::jsonb) || '{"approve": false}'::jsonb,
         true)
 WHERE code = 'om_probation';
