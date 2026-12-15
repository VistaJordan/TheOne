-- 0241 · Twelve open work orders whose assignee never reached ClickUp (Elise, 2026-12-15).
--
-- OBI linked them to a task already in ClickUp and took the assignee as already
-- there, so it was never sent. The sync forgets that one value and sends it on
-- its next run; nothing else on the task is touched. Ecotrak work orders of the
-- live database only: no seed twin.
UPDATE clickup_link l
   SET pushed = l.pushed - 'assignees', dirty = true, dirty_since = now(), next_try_at = NULL
  FROM task t
 WHERE t.id = l.task_id
   AND t.deleted_at IS NULL
   AND l.clickup_task_id IS NOT NULL
   AND l.matched_existing
   AND COALESCE(btrim(t.fields->>'Assignee'), '') <> ''
   AND t.wo_number IN (
     'ECO-8158230',
     'ECO-8173800',
     'ECO-8173804',
     'ECO-8173810',
     'ECO-8154971',
     'ECO-8142038',
     'ECO-8141161',
     'ECO-8091207',
     'ECO-8085604',
     'ECO-8176671',
     'ECO-8163385',
     'ECO-8166432'
   );
