-- 0166 · ClickUp comments for parts requests (Elise, 2026-11-30).
--
-- Asking for parts is announced on the work order's ClickUp task: when a save
-- of `Parts Required` adds or changes a POP request, one comment carrying its
-- ten lines (and the screenshot, uploaded to the task as an attachment) is
-- queued here and sent by the ClickUp sync once the work order has its task.
-- Queued only while the ClickUp switch is on (off skips for good, as 0080).
--
-- `dedupe_key` = task + the audit row that saved the field + the request's
-- place, so the same save never queues twice. ON DELETE CASCADE like
-- clickup_link: the seed truncates task.

CREATE TABLE clickup_comment (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id            uuid NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  kind               text NOT NULL DEFAULT 'pop_request' CHECK (kind IN ('pop_request')),
  dedupe_key         text NOT NULL UNIQUE,
  body               text NOT NULL,
  -- The work order's files to attach (the request's screenshot); plain ids,
  -- an attachment removed since is simply left out.
  attachment_ids     uuid[] NOT NULL DEFAULT '{}',
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'skipped')),
  error              text,
  attempts           int NOT NULL DEFAULT 0,
  next_try_at        timestamptz,
  clickup_comment_id text,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  sent_at            timestamptz
);
CREATE INDEX clickup_comment_pending_idx ON clickup_comment (created_at) WHERE status IN ('pending', 'failed');
