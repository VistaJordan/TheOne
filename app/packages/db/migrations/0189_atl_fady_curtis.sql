-- 0189 · Elise, 2026-12-01. Every ATL that reads just "Fady" now reads
-- "Fady Curtis", the ATL's account name (the team sheet 0096 loaded wrote
-- first names, and the work orders filled from those teams carry it). A bare
-- "Fady" matches no account, so the ATL seat on those work orders named
-- nobody and the picker showed the stray name beside the real one.
--
-- 1. Account teams (client_team.atl): a `client_team_updated` row on each
--    client, as 0188 did for "Peter".
-- 2. Work orders not in the Trash whose ATL field holds "Fady" (alone or as
--    one name of a comma-joined list): that name becomes "Fady Curtis", one
--    `field_updated` row per work order, `via: 'migration'`.
-- Signed by the "Client merge" service principal (0184's). Only the bare
-- first name changes, any case; any other Fady is left as it is.

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'Client merge', 'service', 'CM'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'Client merge');

-- 1 · account teams
CREATE TEMP TABLE fady_team ON COMMIT DROP AS
SELECT t.id, t.client_id, c.name AS client_name, t.billing_entity, t.tl, t.atl, t.sales, t.am
  FROM client_team t
  JOIN client c ON c.id = t.client_id
 WHERE lower(btrim(COALESCE(t.atl, ''))) = 'fady';

UPDATE client_team t
   SET atl = 'Fady Curtis', updated_at = now()
  FROM fady_team f
 WHERE t.id = f.id;

INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'Client merge' LIMIT 1),
       'client', f.client_id::text, 'client_team_updated', 'team:' || f.id::text,
       jsonb_build_object('name', f.client_name, 'billing_entity', f.billing_entity, 'tl', f.tl, 'atl', f.atl, 'sales', f.sales, 'am', f.am),
       jsonb_build_object('name', f.client_name, 'billing_entity', f.billing_entity, 'tl', f.tl, 'atl', 'Fady Curtis', 'sales', f.sales, 'am', f.am,
                          'via', 'migration', 'reason', 'ATL written as the full name')
  FROM fady_team f;

-- 2 · work orders
CREATE TEMP TABLE fady_task ON COMMIT DROP AS
SELECT t.id,
       t.fields->>'ATL' AS before,
       (SELECT string_agg(CASE WHEN lower(btrim(x.n)) = 'fady' THEN 'Fady Curtis' ELSE btrim(x.n) END, ', ' ORDER BY x.i)
          FROM unnest(string_to_array(t.fields->>'ATL', ',')) WITH ORDINALITY AS x(n, i)
         WHERE btrim(x.n) <> '') AS after
  FROM task t
 WHERE t.deleted_at IS NULL
   AND EXISTS (SELECT 1 FROM unnest(string_to_array(COALESCE(t.fields->>'ATL', ''), ',')) AS y(n)
                WHERE lower(btrim(y.n)) = 'fady');

UPDATE task t
   SET fields = jsonb_set(t.fields, '{ATL}', to_jsonb(f.after)), updated_at = now()
  FROM fady_task f
 WHERE t.id = f.id;

INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'Client merge' LIMIT 1),
       'task', f.id::text, 'field_updated', 'fields.ATL',
       jsonb_build_object('value', f.before),
       jsonb_build_object('value', f.after, 'via', 'migration', 'reason', 'ATL written as the full name')
  FROM fady_task f;

DO $$
DECLARE nt int; nw int;
BEGIN
  SELECT count(*) INTO nt FROM fady_team;
  SELECT count(*) INTO nw FROM fady_task;
  RAISE NOTICE '0189: % account team(s) and % work order(s) changed from Fady to Fady Curtis', nt, nw;
END $$;
