-- 0260 · A completed work order's status is locked (Elise, 2026-12-24).
--
-- From Dispatcher Completed on (Ops Completed, Ready to Invoice, Invoiced,
-- Invoiced Not Paid) only the roles holding `work_orders/status/completed`
-- edit move the status by hand, or approve a request that would. The path is
-- read exactly, never inherited, so every role not named here is locked out:
-- the dispatchers, TL, ATL, OP Admin, AR… Super admins always may. Admin ›
-- Roles or Adjust opens it to others. The automatic moves and the ClickUp
-- sync ask no permission. Roles are not truncated by the seed: no seed twin.

UPDATE role
   SET permissions = COALESCE(permissions, '{}'::jsonb)
                     || jsonb_build_object('work_orders/status/completed', '{"edit": true}'::jsonb)
 WHERE code IN ('am', 'admin');
