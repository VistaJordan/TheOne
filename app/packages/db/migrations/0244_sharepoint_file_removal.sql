-- 0244 · A file removed from a work order's Drive tab leaves SharePoint too
-- (Elise, 2026-12-16).
--
-- Removing a file in OBI left the copy OBI had made in SharePoint. From now on
-- the copy goes to SharePoint's recycle bin, so a mistake can be undone there.
-- Only copies OBI made itself (item_id is written by the upload and nothing
-- else). The request is written with the removal and the 10-minute run retries
-- it, so a file open in Word or a SharePoint outage only delays it.
--
-- Files removed before this have no request: their copies stay where they are.

ALTER TABLE sharepoint_file
  ADD COLUMN IF NOT EXISTS removal_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS removal_requested_by uuid,
  ADD COLUMN IF NOT EXISTS removal_attempts     integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS removed_at           timestamptz;

CREATE INDEX IF NOT EXISTS sharepoint_file_removal_idx
  ON sharepoint_file (updated_at)
  WHERE removal_requested_at IS NOT NULL AND removed_at IS NULL;
