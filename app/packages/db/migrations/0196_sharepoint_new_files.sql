-- 0196 · SharePoint: every file added from now on is copied (Elise, 2026-12-03).
--
-- Until now a file was copied only when its WORK ORDER was created after the
-- SharePoint switch went on. From the moment this runs, a file ADDED to any
-- work order is copied once it is approved. Files added before, on older work
-- orders, stay where they are, except the ones asked for here.

INSERT INTO sharepoint_setting (key, value)
VALUES ('files_from', jsonb_build_object('at', now()))
ON CONFLICT (key) DO NOTHING;

-- A file somebody asked for by name: copied whatever its age.
ALTER TABLE sharepoint_file ADD COLUMN IF NOT EXISTS requested boolean NOT NULL DEFAULT false;

-- The files already on 1903-88 (Trulieve) and 372070756 (First Watch). The
-- hourly run copies them; one still waiting for approval goes when approved.
INSERT INTO sharepoint_file (attachment_id, task_id, file_name, status, requested)
SELECT a.id, a.task_id, a.file_name, 'pending', true
  FROM attachment a
  JOIN task t ON t.id = a.task_id
 WHERE t.deleted_at IS NULL
   AND a.storage_key IS NOT NULL
   AND a.review_status <> 'declined'
   AND (btrim(t.ext_name) IN ('1903-88', '372070756') OR btrim(t.wo_number) IN ('1903-88', '372070756'))
ON CONFLICT (attachment_id) DO UPDATE
   SET requested = true, status = 'pending', attempts = 0, error = NULL
 WHERE sharepoint_file.status <> 'copied';
