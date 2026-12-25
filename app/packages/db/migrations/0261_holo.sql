-- 0261 · Holo and the Innovation Team (Elise, 2026-12-25).
--
-- Holo is the helper on every OBI page: a person reports a bug, asks for a
-- feature, adds a note or asks to talk, and it lands as a ticket in Admin ›
-- Innovation inbox. The people ticked as Innovation Team in Admin › Users
-- work the tickets; a super admin without the tick reads them.
--
-- Tickets are never deleted. holo_ticket / holo_event / holo_setting have no
-- foreign key to principal or task, so they survive a re-seed.

-- Who is on the Innovation Team. A tick, not a role: it changes nothing else
-- the person can do. seed.ts carries the same two people: KEEP IN STEP.
CREATE TABLE IF NOT EXISTS innovation_team (
  principal_id uuid PRIMARY KEY REFERENCES principal(id) ON DELETE CASCADE,
  -- The member's own OBI notification choices, only where they differ from
  -- the defaults (HOLO_NOTIFY_EVENTS in shared holo.ts).
  obi_choices  jsonb       NOT NULL DEFAULT '{}'::jsonb,
  added_by     uuid,
  created_at   timestamptz NOT NULL DEFAULT now()
);

INSERT INTO innovation_team (principal_id)
SELECT id FROM principal
 WHERE kind = 'human' AND status <> 'disabled'
   AND lower(email) IN ('eliseam@byblosvista.com', 'jordan@byblosvista.com')
ON CONFLICT DO NOTHING;

-- One row, key 'config'. everyone = false: only the Innovation Team sees Holo.
CREATE TABLE IF NOT EXISTS holo_setting (
  key               text PRIMARY KEY,
  everyone          boolean     NOT NULL DEFAULT false,
  teams_webhook_url text,
  teams_choices     jsonb       NOT NULL DEFAULT '{}'::jsonb,
  teams_error       text,
  teams_error_at    timestamptz,
  updated_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
INSERT INTO holo_setting (key) VALUES ('config') ON CONFLICT DO NOTHING;

-- BUG-001, FEATURE-001 …: one running number per kind.
CREATE TABLE IF NOT EXISTS holo_sequence (
  kind text PRIMARY KEY,
  last integer NOT NULL
);

CREATE TABLE IF NOT EXISTS holo_ticket (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref             text        NOT NULL UNIQUE,
  kind            text        NOT NULL CHECK (kind IN ('bug', 'feature', 'talk', 'unsure', 'note')),
  status          text        NOT NULL CHECK (status IN ('new', 'in_progress', 'fixed', 'not_a_bug', 'planned', 'done', 'declined', 'closed', 'read', 'solved')),
  title           text        NOT NULL,
  -- What the person typed, by question (shared holo.ts).
  answers         jsonb       NOT NULL DEFAULT '{}'::jsonb,
  blocking        boolean     NOT NULL DEFAULT false,
  page            text,
  wo_number       text,
  last_message    text,
  browser         text,
  picture_key     text,
  picture_type    text,
  reporter_id     uuid        NOT NULL,
  reporter_name   text        NOT NULL,
  -- Sent while a super admin was viewing as this person.
  viewing_as_name text,
  owner_id        uuid,
  -- A bug's promise: 48 working hours, or the new date a reply gave.
  due_at          timestamptz,
  warned_soon_at  timestamptz,
  warned_late_at  timestamptz,
  finished_at     timestamptz,
  -- "Contact the Innovation Team" on this ticket, until somebody follows up.
  talk_at         timestamptz,
  merged_into     uuid REFERENCES holo_ticket(id),
  merged_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS holo_ticket_reporter ON holo_ticket (reporter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS holo_ticket_created ON holo_ticket (created_at DESC);
CREATE INDEX IF NOT EXISTS holo_ticket_merged ON holo_ticket (merged_into) WHERE merged_into IS NOT NULL;
CREATE INDEX IF NOT EXISTS holo_ticket_due ON holo_ticket (due_at) WHERE due_at IS NOT NULL AND finished_at IS NULL;

-- What happened on a ticket. visible = the person who sent it reads it too;
-- only_for = of the people on a merged ticket, just this one.
CREATE TABLE IF NOT EXISTS holo_event (
  id          bigserial PRIMARY KEY,
  ticket_id   uuid        NOT NULL REFERENCES holo_ticket(id),
  kind        text        NOT NULL CHECK (kind IN ('sent', 'reply', 'status', 'owner', 'type', 'merged', 'contact', 'followed_up', 'reopened')),
  body        text,
  detail      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  visible     boolean     NOT NULL DEFAULT false,
  only_for    uuid,
  author_id   uuid,
  author_name text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS holo_event_ticket ON holo_event (ticket_id, id);
