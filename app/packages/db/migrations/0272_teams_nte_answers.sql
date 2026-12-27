-- 0272 · The manager's answer to an NTE increase on Teams (Elise, 2026-12-27).
-- Teams gives each message an id; kept from now on, with the chat it is in, so
-- the manager's reaction and note land on that very message. Messages posted
-- before this have no id and are never answered.
ALTER TABLE teams_message ADD COLUMN IF NOT EXISTS chat_id text;
ALTER TABLE teams_message ADD COLUMN IF NOT EXISTS message_id text;
-- What was answered, by whom, and why Teams did not take it (NULL = it did).
ALTER TABLE teams_message ADD COLUMN IF NOT EXISTS decision text CHECK (decision IN ('approved', 'rejected'));
ALTER TABLE teams_message ADD COLUMN IF NOT EXISTS decided_by uuid;
ALTER TABLE teams_message ADD COLUMN IF NOT EXISTS decided_at timestamptz;
ALTER TABLE teams_message ADD COLUMN IF NOT EXISTS decision_error text;
CREATE INDEX IF NOT EXISTS teams_message_task_event_idx ON teams_message (task_id, event, created_at DESC);
