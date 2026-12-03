-- 0202 · rate change requests get their own section in Approvals (Elise,
-- 2026-12-03). They sat under Manager reviews, which is drawn only when a row
-- exists, so a Team Lead did not find them.
--
-- TL, ATL, AM and Admin see and decide them. Everyone else keeps what Manager
-- reviews gave them. role is not truncated by the seed.
UPDATE role
   SET permissions = permissions || jsonb_build_object('approvals/rates', permissions->'approvals/reviews')
 WHERE permissions ? 'approvals/reviews';

UPDATE principal
   SET permission_overrides = permission_overrides || jsonb_build_object('approvals/rates', permission_overrides->'approvals/reviews')
 WHERE permission_overrides ? 'approvals/reviews';

UPDATE role
   SET permissions = COALESCE(permissions, '{}'::jsonb) || '{"approvals/rates": {"view": true, "approve": true}}'::jsonb
 WHERE code IN ('tl', 'atl', 'am', 'admin');
