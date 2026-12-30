-- 0282 · Who filled in each field of a draft (Elise, 2026-12-30): the person
-- or OBI, kept so the Logs of the work order it becomes can say so
-- (packages/shared/src/createOrigin.ts). Drafts on file say nothing.
ALTER TABLE wo_intake_draft
  ADD COLUMN IF NOT EXISTS field_origins jsonb NOT NULL DEFAULT '{}'::jsonb;
