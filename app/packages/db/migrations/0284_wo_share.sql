-- 0284 · Share a work order (Elise, 2026-12-30).
--
-- One row per (work order, person). `viewer` opens it to read; `editor` puts it
-- inside their work orders, where they do what their own role allows. A share
-- never takes anything away from somebody who already had the work order.

CREATE TABLE IF NOT EXISTS wo_share (
  task_id      uuid NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  principal_id uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  access       text NOT NULL CHECK (access IN ('viewer', 'editor')),
  -- Plain uuid: who shared it, for the list in the dialog.
  shared_by    uuid,
  shared_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, principal_id)
);

CREATE INDEX IF NOT EXISTS wo_share_person_idx ON wo_share (principal_id, access);
