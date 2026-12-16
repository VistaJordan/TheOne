-- 0243 · The Operations Admins of a client (Elise, 2026-12-16).
--
-- A client's account team (client_team, one row per client and Comp) gains its
-- Operations Admins: one or more `oa` accounts, kept as display names. They
-- fill the work order's `OP Admin` field (0161) the way AM, TL and ATL are
-- filled (packages/shared/src/clientTeams.ts).
--
-- 1. client_team.ops_admins, and OP Admin on the Add work order form
--    (WO_CREATE_DEFAULT_KEYS; seed.ts applies the same list. KEEP IN STEP).
-- 2. The teams on file: Josh + Fady = Dean Benson, Charles + Lucas = Tom
--    Riley. Every other team starts with nobody.
-- 3. Every work order of those clients that is not in the Trash and whose OP
--    Admin is empty takes its client's. One `field_updated` row each, `via:
--    'migration'` (so the ClickUp sync sends nothing). updated_at is left as
--    it is: nobody worked on these work orders.
-- Signed by the "Client merge" service principal, like 0184 to 0189.

ALTER TABLE client_team ADD COLUMN ops_admins text[] NOT NULL DEFAULT '{}';

UPDATE field_def SET create_mode = 'optional' WHERE key = 'OP Admin' AND create_mode = 'off';

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'Client merge', 'service', 'CM'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'Client merge');

-- 2 · account teams ("Josh" or "Josh Stone": the first name decides)
CREATE TEMP TABLE oa_team ON COMMIT DROP AS
SELECT x.* FROM (
  SELECT t.id, t.client_id, c.name AS client_name, t.billing_entity, t.tl, t.atl, t.sales, t.am,
         CASE WHEN split_part(lower(btrim(t.tl)), ' ', 1) = 'josh'
               AND split_part(lower(btrim(t.atl)), ' ', 1) = 'fady' THEN 'Dean Benson'
              WHEN split_part(lower(btrim(t.tl)), ' ', 1) = 'charles'
               AND split_part(lower(btrim(t.atl)), ' ', 1) = 'lucas' THEN 'Tom Riley'
         END AS oa
    FROM client_team t
    JOIN client c ON c.id = t.client_id
   WHERE c.deleted_at IS NULL
) x WHERE x.oa IS NOT NULL;

UPDATE client_team t
   SET ops_admins = ARRAY[o.oa], updated_at = now()
  FROM oa_team o
 WHERE t.id = o.id;

INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'Client merge' LIMIT 1),
       'client', o.client_id::text, 'client_team_updated', 'team:' || o.id::text,
       jsonb_build_object('name', o.client_name, 'billing_entity', o.billing_entity, 'tl', o.tl, 'atl', o.atl, 'sales', o.sales, 'am', o.am, 'ops_admins', NULL),
       jsonb_build_object('name', o.client_name, 'billing_entity', o.billing_entity, 'tl', o.tl, 'atl', o.atl, 'sales', o.sales, 'am', o.am, 'ops_admins', o.oa,
                          'via', 'migration', 'reason', 'Operations Admin of the client')
  FROM oa_team o;

-- 3 · work orders: the team for the Comp, or the client's only team while the
-- Comp is blank (pickClientTeam's rule).
CREATE TEMP TABLE oa_task ON COMMIT DROP AS
SELECT w.id, o.oa
  FROM (SELECT t.id,
               lower(btrim(COALESCE(NULLIF(btrim(t.fields->>'Client'), ''), t.client))) AS client,
               upper(btrim(COALESCE(NULLIF(btrim(t.fields->>'21. Comp'), ''), t.billing_entity, ''))) AS comp
          FROM task t
         WHERE t.deleted_at IS NULL
           AND btrim(COALESCE(t.fields->>'OP Admin', '')) = '') w
  JOIN oa_team o
    ON lower(btrim(o.client_name)) = w.client
   AND (upper(btrim(o.billing_entity)) = w.comp
        OR (w.comp = '' AND (SELECT count(*) FROM client_team ct WHERE ct.client_id = o.client_id) = 1));

UPDATE task t
   SET fields = jsonb_set(COALESCE(t.fields, '{}'::jsonb), '{OP Admin}', to_jsonb(k.oa))
  FROM oa_task k
 WHERE t.id = k.id;

INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'Client merge' LIMIT 1),
       'task', k.id::text, 'field_updated', 'fields.OP Admin',
       jsonb_build_object('value', NULL),
       jsonb_build_object('value', k.oa, 'via', 'migration', 'reason', 'Operations Admin of the client')
  FROM oa_task k;

DO $$
DECLARE nd int; nt int; wd int; wt int;
BEGIN
  SELECT count(*) FILTER (WHERE oa = 'Dean Benson'), count(*) FILTER (WHERE oa = 'Tom Riley') INTO nd, nt FROM oa_team;
  SELECT count(*) FILTER (WHERE oa = 'Dean Benson'), count(*) FILTER (WHERE oa = 'Tom Riley') INTO wd, wt FROM oa_task;
  RAISE NOTICE '0243: Dean Benson % client team(s), % work order(s); Tom Riley % client team(s), % work order(s)', nd, wd, nt, wt;
END $$;
