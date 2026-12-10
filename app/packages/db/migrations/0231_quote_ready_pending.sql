-- 0231 · Quote Ready is listed under Pending (Elise, 2026-12-10).
--
-- The quote is written and waits for a manager to check and send it, so the
-- work order sits with the pending ones on the Work Orders status tabs.
-- seed.ts's PENDING_STATUSES carries the same name — KEEP IN STEP.

UPDATE status SET status_group = 'pending' WHERE name = 'Quote Ready';

-- task.status_group is denormalised from status (0007): it follows, without
-- touching updated_at.
ALTER TABLE task DISABLE TRIGGER task_touch;
UPDATE task t SET status_group = s.status_group
  FROM status s
 WHERE s.id = t.status_id AND t.status_group IS DISTINCT FROM s.status_group;
ALTER TABLE task ENABLE TRIGGER task_touch;
