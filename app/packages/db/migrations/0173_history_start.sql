-- 0173 · Start fresh (Elise, 2026-11-30). The screens stop showing the audit
-- log and the notifications from before this moment; nothing is deleted.
-- The audit log stays append-only (0029) and complete, so sign-ins and who
-- did what can still be read (Admin › Audit, "Include history before the
-- fresh start", super admins only). The readers that show history ask
-- `HISTORY_START_SQL` (apps/api/src/lib/historyStart.ts).
--
-- Notifications from before are also marked read, so nobody's badge or
-- Unread view carries testing noise even on a screen that does not ask the
-- cut-off.
--
-- app_meta is never truncated by the seed, so a re-seed keeps the cut-off;
-- the seed's own sample rows are older than it only on a database that ran
-- this migration before seeding (setup migrates then seeds, so on a fresh
-- local database the seed rows land AFTER the cut-off and stay visible).

INSERT INTO app_meta (key, value, updated_at)
VALUES ('history_start', jsonb_build_object('at', now()), now())
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

UPDATE app_notice   SET read_at = now() WHERE read_at IS NULL;
UPDATE notification SET read_at = now() WHERE read_at IS NULL;
