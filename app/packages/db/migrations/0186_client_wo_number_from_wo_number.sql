-- 0186 · The Client WO # of a work order typed into OBI (Elise, 2026-12-01).
--
-- On Add work order and on a draft's Submit the WO # typed IS the client's
-- number (SUN-113-766), but it was saved as our WO # only and the Client WO #
-- (task.ext_name) was left empty. ClickUp names a task by the Client WO #, so
-- with it empty the task went up named after the description ("Fry Standup
-- Not keeping temp") and nobody could find it by its number. The create paths
-- now fill both; this fills the work orders made that way before.
--
-- Only rows whose `created` audit row says source manual or intake, not in
-- the Trash, with an empty Client WO #. Each change is an audit row signed
-- "Client WO # fix" with via 'client_wo_number' — NOT 'migration': the ClickUp
-- sync skips a 'migration' change (rule 4), and this one must reach ClickUp
-- so the task is renamed to the number on its next run.

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'Client WO # fix', 'service', 'CW'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'Client WO # fix');

WITH hit AS (
  SELECT t.id, t.wo_number
    FROM task t
   WHERE t.deleted_at IS NULL
     AND coalesce(btrim(t.ext_name), '') = ''
     AND EXISTS (
       SELECT 1 FROM activity_log a
        WHERE a.entity_type = 'task' AND a.entity_id = t.id::text AND a.action = 'created'
          AND a.after->>'source' IN ('manual', 'intake')
     )
), moved AS (
  UPDATE task t SET ext_name = hit.wo_number, updated_at = now()
    FROM hit
   WHERE t.id = hit.id
  RETURNING t.id, t.wo_number
)
INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'Client WO # fix' LIMIT 1),
       'task', m.id::text, 'field_updated', 'ext_name',
       jsonb_build_object('value', NULL),
       jsonb_build_object('value', m.wo_number, 'via', 'client_wo_number',
                          'reason', 'The WO # typed on Add work order / a draft is the client''s number')
  FROM moved m;
