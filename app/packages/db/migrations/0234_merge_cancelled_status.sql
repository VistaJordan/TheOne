-- 0234 · Cancelled and Cancelled / Postponed are one status again (Elise,
-- 2026-12-11).
--
-- 0201 added a plain "Cancelled" beside "Cancelled / Postponed". The team
-- reads them as the same thing, so the work orders in "Cancelled" move to
-- "Cancelled / Postponed" — each move a `status_changed` row (`via:
-- 'migration'`, signed by the "Status cleanup" service principal), the
-- cancel stamps kept — and "Cancelled" is deleted. ClickUp's "canceled" now
-- maps onto Cancelled / Postponed. seed.ts no longer creates it (keep in step).

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'Status cleanup', 'service', 'SC'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'Status cleanup')
   AND EXISTS (SELECT 1 FROM status WHERE lower(btrim(name)) = 'cancelled');

WITH old AS (
  SELECT id, status_set_id, name FROM status WHERE lower(btrim(name)) = 'cancelled'
), target AS (
  SELECT DISTINCT ON (old.id) old.id AS from_id, old.name AS from_name, s.id AS to_id, s.name AS to_name, s.status_group AS to_group
    FROM old
    JOIN status s ON lower(btrim(s.name)) = 'cancelled / postponed'
   ORDER BY old.id, (s.status_set_id = old.status_set_id) DESC, s.position
), hit AS (
  SELECT t.id, target.*
    FROM task t
    JOIN target ON t.status_id = target.from_id
), moved AS (
  UPDATE task t
     SET status_id = hit.to_id,
         status_group = hit.to_group
    FROM hit
   WHERE t.id = hit.id
  RETURNING t.id
), actor AS (
  SELECT id FROM principal WHERE kind = 'service' AND display_name = 'Status cleanup' LIMIT 1
)
INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM actor), 'task', h.id::text, 'status_changed', 'status_id',
       jsonb_build_object('status_id', h.from_id, 'status_name', h.from_name),
       jsonb_build_object('status_id', h.to_id, 'status_name', h.to_name, 'via', 'migration',
                          'reason', 'Cancelled and Cancelled / Postponed are one status')
  FROM hit h JOIN moved m ON m.id = h.id;

-- Where a cancel came from, an Ecotrak status map: onto Cancelled / Postponed.
UPDATE task t
   SET cancelled_from_status_id = (SELECT c.id FROM status c WHERE lower(btrim(c.name)) = 'cancelled / postponed' ORDER BY c.position LIMIT 1)
 WHERE t.cancelled_from_status_id IN (SELECT id FROM status WHERE lower(btrim(name)) = 'cancelled');

UPDATE cmms_status_map m
   SET status_id = (SELECT c.id FROM status c WHERE lower(btrim(c.name)) = 'cancelled / postponed' ORDER BY c.position LIMIT 1)
 WHERE m.status_id IN (SELECT id FROM status WHERE lower(btrim(name)) = 'cancelled');

DELETE FROM status s
 WHERE lower(btrim(s.name)) = 'cancelled'
   AND EXISTS (SELECT 1 FROM status c WHERE lower(btrim(c.name)) = 'cancelled / postponed')
   AND NOT EXISTS (SELECT 1 FROM task t WHERE t.status_id = s.id);
