-- 0233 · Only super admins teach the assistant (Elise, 2026-12-11)
--
-- "Everyone should only view except super admins." Permission path
-- `assistant`: view = ask, edit = teach it (Taught) and review the answers
-- people marked (Marked answers). 0068 gave edit to the Admin role. This takes
-- edit away from every role and every per-person override; super admins pass
-- every permission check (permAllows), so they keep it. Whether a role may ASK
-- (view) is left as it stands.

UPDATE role
   SET permissions = jsonb_set(permissions, '{assistant,edit}', 'false'::jsonb)
 WHERE jsonb_typeof(permissions -> 'assistant') = 'object'
   AND (permissions -> 'assistant' ->> 'edit') IS DISTINCT FROM 'false';

UPDATE principal
   SET permission_overrides = CASE
         WHEN (permission_overrides -> 'assistant') - 'edit' = '{}'::jsonb
           THEN permission_overrides - 'assistant'
         ELSE jsonb_set(permission_overrides, '{assistant}', (permission_overrides -> 'assistant') - 'edit')
       END
 WHERE jsonb_typeof(permission_overrides -> 'assistant') = 'object'
   AND (permission_overrides -> 'assistant') ? 'edit';
