-- 0201 · a Cancelled status, beside Cancelled / Postponed (Elise, 2026-12-03).
--
-- Same group, also a manager's call. ClickUp's own "canceled" is its twin.
-- seed.ts carries the same status — KEEP IN STEP.
INSERT INTO status (status_set_id, name, status_group, color, position, is_archive, request_hidden)
SELECT s.status_set_id, 'Cancelled', s.status_group, s.color, 21, false, true
  FROM status s
 WHERE s.name = 'Cancelled / Postponed'
ON CONFLICT (status_set_id, name) DO NOTHING;
