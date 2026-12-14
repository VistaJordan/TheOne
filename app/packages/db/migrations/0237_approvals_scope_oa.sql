-- 0237 · Approvals › Which work orders; OP Admin sees every approval (Elise, 2026-12-14).
--
-- Since 2026-11-16 the Approvals inbox, its quote / payment / purchase / NTE
-- lanes and the badge show a person only the work orders they are ON. The new
-- Roles row Approvals › Which work orders (`approvals/scope`, read at its
-- exact path; shared permissions.ts APPROVALS_SCOPE_CHOICES) lets a role see
-- every work order, or the work orders of some billing entities, always inside
-- their Work orders › Which work orders. Unset = Only theirs, so nobody else
-- changes. OP Admin may approve everything and sits on no seat: Every work
-- order. Changed later from Admin › Roles (or per person with Adjust). `role`
-- is not truncated by the seed, so this lives here only.
UPDATE role
   SET permissions = jsonb_set(
         permissions,
         '{approvals/scope}',
         '{"view": true}'::jsonb,
         true)
 WHERE code = 'oa';
