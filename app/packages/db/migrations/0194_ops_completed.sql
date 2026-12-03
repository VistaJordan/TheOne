-- 0194 · "Done / Incurred" becomes Done, and Ops Completed comes after it
-- (Elise, 2026-12-03).
--
-- Done now needs only the check-out. Ops Completed needs everything else the
-- dispatcher owes: the quote corrected, the approved after photo and sign-off.
-- Billing starts from Ops Completed. Nothing
-- changes on the client's portal, and ClickUp stays at done/incurred with its
-- flag turned grey. The rules are in packages/shared/src/statusGates.ts.
--
-- Apply this right before the deploy that carries it goes live: the code
-- matches statuses by name.
-- seed.ts carries the same statuses and positions — KEEP IN STEP.

-- 1. Work orders already in Done / Incurred keep the old rules: they may be
--    billed from there. The mark goes with the first status change.
ALTER TABLE task ADD COLUMN done_before_ops boolean NOT NULL DEFAULT false;

ALTER TABLE task DISABLE TRIGGER task_touch;
UPDATE task t
   SET done_before_ops = true
  FROM status s
 WHERE s.id = t.status_id AND s.name = 'Done / Incurred';
ALTER TABLE task ENABLE TRIGGER task_touch;

CREATE FUNCTION task_clear_done_before_ops() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.done_before_ops := false;
  RETURN NEW;
END;
$$;

CREATE TRIGGER task_done_before_ops
  BEFORE UPDATE OF status_id ON task
  FOR EACH ROW
  WHEN (OLD.done_before_ops AND NEW.status_id IS DISTINCT FROM OLD.status_id)
  EXECUTE FUNCTION task_clear_done_before_ops();

-- 2. The two statuses, in the order the work goes.
UPDATE status SET name = 'Done' WHERE name = 'Done / Incurred';

INSERT INTO status (status_set_id, name, status_group, color, position, is_archive)
SELECT s.status_set_id, 'Ops Completed', s.status_group, '#2f8f6f', 16, false
  FROM status s
 WHERE s.name = 'Done'
ON CONFLICT (status_set_id, name) DO NOTHING;

UPDATE status s
   SET position = v.pos
  FROM (VALUES
    ('Done',                  15),
    ('Ops Completed',         16),
    ('Ready to Invoice',      17),
    ('Invoiced',              18),
    ('Invoiced Not Paid',     19),
    ('Cancelled / Postponed', 20)
  ) AS v(name, pos)
 WHERE s.name = v.name;

-- 3. Saved filters, cards and rules name the status as text. A list that held
--    Done / Incurred now holds both, so it keeps showing the finished jobs.
CREATE FUNCTION pg_temp.p194(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT replace(
           regexp_replace(j::text, '([[,] ?)"Done / Incurred"(?=[],])', '\1"Done", "Ops Completed"', 'g'),
           '"Done / Incurred"', '"Done"')::jsonb
$$;

UPDATE saved_view       SET filters    = pg_temp.p194(filters)    WHERE filters::text    LIKE '%"Done / Incurred"%';
UPDATE user_pref        SET value      = pg_temp.p194(value)      WHERE value::text      LIKE '%"Done / Incurred"%';
UPDATE dashboard_widget SET config     = pg_temp.p194(config)     WHERE config::text     LIKE '%"Done / Incurred"%';
UPDATE client_update    SET filters    = pg_temp.p194(filters)    WHERE filters::text    LIKE '%"Done / Incurred"%';
UPDATE automation       SET trigger    = pg_temp.p194(trigger)    WHERE trigger::text    LIKE '%"Done / Incurred"%';
UPDATE automation       SET conditions = pg_temp.p194(conditions) WHERE conditions::text LIKE '%"Done / Incurred"%';
UPDATE automation       SET actions    = pg_temp.p194(actions)    WHERE actions::text    LIKE '%"Done / Incurred"%';

-- 4. Requests waiting for a manager name where they go.
UPDATE approval_task
   SET detail = replace(detail::text, '"Done / Incurred"', '"Done"')::jsonb,
       title  = replace(title, 'Done / Incurred', 'Done')
 WHERE status = 'open' AND (detail::text LIKE '%"Done / Incurred"%' OR title LIKE '%Done / Incurred%');
