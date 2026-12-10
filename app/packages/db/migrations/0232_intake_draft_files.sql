-- 0232 · Pictures and files on a draft (Elise, 2026-12-10).
--
-- Add work order takes the client's pictures and files; a draft could not
-- (a draft is not a work order, and a file lives on a work order). The file
-- goes to the private store now and waits here; Submit files each one on the
-- new work order as From client, approved, named C1, C2… (the create form's
-- rule). A draft that is discarded keeps its rows for the audit trail.
-- No seed twin: the table starts empty, and the seed's TRUNCATE of the drafts
-- (through principal … CASCADE) reaches it by the foreign key.

CREATE TABLE IF NOT EXISTS intake_draft_file (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  draft_id      uuid NOT NULL REFERENCES wo_intake_draft(id) ON DELETE CASCADE,
  file_name     text NOT NULL,
  storage_key   text NOT NULL UNIQUE,
  content_type  text NOT NULL,
  byte_size     bigint NOT NULL,
  uploaded_by   uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- Set at Submit: the attachment it became on the work order.
  attachment_id uuid
);

CREATE INDEX IF NOT EXISTS intake_draft_file_draft_idx ON intake_draft_file (draft_id, created_at);
