-- 0175 · OP Admin accepts work orders on Incoming (Elise, 2026-11-30).
--
-- Rule 7.1 acceptance is the inbox section approvals/intake (0036): view
-- draws the To accept queue, approve draws Accept / Reject and is what the
-- API's decide() asks. 0036 granted it to TL, ATL, AM and Admin; OP Admin
-- (`oa`) inherited `approvals` (0026: view yes, approve no), so it saw the
-- queue but could not decide it. This sets view + approve on the path for
-- oa outright, merging into whatever the path already held.
--
-- Accept still asks for an active dispatcher as the assignee and the Ready
-- to Assign gate (11.1.1); maker ≠ checker still applies to the task.
-- Role rows are migration-owned (seed.ts never truncates `role`), so there
-- is no seed twin. Per-person overrides are untouched.
UPDATE role
   SET permissions = permissions
     || jsonb_build_object(
          'approvals/intake',
          COALESCE(permissions -> 'approvals/intake', '{}'::jsonb)
            || jsonb_build_object('view', true, 'approve', true))
 WHERE code = 'oa';
