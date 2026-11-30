-- 0178 · The Account Manager gives anyone any role (Elise, 2026-11-30).
--
-- Admin › Users is behind `admin/users` (view to see the list, edit to invite
-- and change a role). The AM role held `admin` view / edit false, so the page
-- was closed to them. This opens admin/users (view + edit) on role `am`,
-- merged into whatever the path held; the rest of the admin console stays as
-- it was. In code, `mayAssignAnyRole` (shared access.ts) lets the AM hand out
-- any role, past the "no grant beyond your own" check. Still refused to them:
-- their own role, a super admin's account and the super-admin flag, and
-- per-person overrides (Adjust, super admins only).
-- Role rows are migration-owned (seed.ts never truncates `role`), so there
-- is no seed twin. Per-person overrides are untouched.
UPDATE role
   SET permissions = permissions
     || jsonb_build_object(
          'admin/users',
          COALESCE(permissions -> 'admin/users', '{}'::jsonb)
            || jsonb_build_object('view', true, 'edit', true))
 WHERE code = 'am';
