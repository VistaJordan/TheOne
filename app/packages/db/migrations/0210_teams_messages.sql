-- 0210 · Teams messages (Elise, 2026-12-04). A check-in needs a note like a
-- check-out does, and both are posted to the Teams group chats set in Admin ›
-- Integrations › Microsoft Teams, from the Teams account of whoever did it.

ALTER TABLE wo_visit ADD COLUMN IF NOT EXISTS checkin_note text;

-- A person's own permission for OBI to post as them. refresh_token is sealed
-- (AES-GCM, lib/teamsApi.ts), never stored as Microsoft sent it.
CREATE TABLE IF NOT EXISTS teams_connection (
  principal_id  uuid PRIMARY KEY REFERENCES principal(id) ON DELETE CASCADE,
  account       text NOT NULL,
  refresh_token text NOT NULL,
  connected_at  timestamptz NOT NULL DEFAULT now()
);

-- No FK to principal: the groups are configuration and survive a re-seed.
CREATE TABLE IF NOT EXISTS teams_group (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  chat_id    text NOT NULL UNIQUE,
  events     text[] NOT NULL DEFAULT '{}',
  enabled    boolean NOT NULL DEFAULT false,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- What was posted and what was not, with the reason.
CREATE TABLE IF NOT EXISTS teams_message (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id      uuid REFERENCES task(id) ON DELETE CASCADE,
  principal_id uuid,
  group_name   text NOT NULL,
  event        text NOT NULL,
  error        text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS teams_message_created_idx ON teams_message (created_at DESC);
CREATE INDEX IF NOT EXISTS teams_message_task_idx ON teams_message (task_id);
