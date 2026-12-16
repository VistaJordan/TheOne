-- 0245 · What a client's quotes are taxed on (Elise, 2026-12-16).
--
-- Clients › Edit has a box, "Tax material and equipment only". Ticked, the
-- quote's sales tax % is charged on its Material lines only (equipment is
-- entered as Material); not ticked, on every line, as until now.
--
-- 1. client.tax_materials_only, ticked for 7-Eleven alone.
-- 2. quote.tax_basis: the rule a quote is held to. NULL = it follows its
--    client's box. Send to client writes it, so a quote the client has seen
--    never changes its tax, whatever round or correction comes after.
-- 3. Every quote already shared with a client once (sent, decided, or taken
--    back since), and every quote on a job that is Ops Completed or later,
--    is held to the old rule: every line.
-- The statuses are OPS_OR_LATER_STATUS_NAMES (shared statusGates.ts).
-- The seed truncates neither client nor needs a twin: both columns default.

ALTER TABLE client ADD COLUMN tax_materials_only boolean NOT NULL DEFAULT false;

ALTER TABLE quote ADD COLUMN tax_basis text
  CONSTRAINT quote_tax_basis_check CHECK (tax_basis IN ('all', 'material'));

UPDATE quote q
   SET tax_basis = 'all'
 WHERE q.status::text IN ('sent', 'client_approved', 'client_declined')
    OR q.sent_at IS NOT NULL
    OR q.client_decided_at IS NOT NULL
    OR EXISTS (SELECT 1 FROM quote_revision_snapshot r WHERE r.quote_id = q.id)
    OR EXISTS (SELECT 1 FROM activity_log a
                WHERE a.entity_type = 'task' AND a.entity_id = q.task_id::text AND a.action = 'quote_sent')
    OR EXISTS (SELECT 1 FROM task t JOIN status s ON s.id = t.status_id
                WHERE t.id = q.task_id
                  AND lower(s.name) IN ('ops completed', 'ready to invoice', 'invoiced not paid', 'invoiced'));

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'Client merge', 'service', 'CM'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'Client merge');

WITH ticked AS (
  UPDATE client SET tax_materials_only = true
   WHERE deleted_at IS NULL
     AND regexp_replace(lower(name), '[^a-z0-9]', '', 'g') IN ('711', '7eleven')
  RETURNING id, name
)
INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'Client merge' LIMIT 1),
       'client', id::text, 'client_updated', NULL,
       jsonb_build_object('name', name, 'tax_materials_only', false),
       jsonb_build_object('name', name, 'tax_materials_only', true, 'via', 'migration')
  FROM ticked;

DO $$
DECLARE c int; held int; moved int;
BEGIN
  SELECT count(*) INTO c FROM client WHERE tax_materials_only;
  SELECT count(*) INTO held FROM quote WHERE tax_basis = 'all';
  SELECT count(*) INTO moved
    FROM quote q JOIN task t ON t.id = q.task_id
    JOIN client k ON k.deleted_at IS NULL AND k.tax_materials_only AND lower(btrim(k.name)) = lower(btrim(t.client))
   WHERE q.tax_basis IS NULL;
  RAISE NOTICE '0245: % client(s) ticked; % quote(s) keep the old tax; % quote(s) now taxed on material only', c, held, moved;
END $$;
