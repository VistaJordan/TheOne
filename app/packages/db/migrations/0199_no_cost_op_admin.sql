-- 0199 · OP Admins tick "No cost" too (Elise, 2026-12-03). 0198 had left them
-- reading it only, like Not fully paid, which stays as it is.
UPDATE role
   SET permissions = COALESCE(permissions, '{}'::jsonb)
                     || '{"work_orders/fields/finances/fields.No Cost": {"view": true, "edit": true}}'::jsonb
 WHERE code = 'oa';
