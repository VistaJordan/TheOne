-- 0188 · Elise, 2026-12-01. On the Clients tab every account team whose AM
-- reads just "Peter" now reads "Peter Hope", the Account Manager's full name
-- (the team sheet 0096 loaded wrote first names). Only the bare "Peter" is
-- changed; any other Peter (e.g. "Peter Rossi") is left as it is. Each team
-- changed gets a `client_team_updated` row on its client, signed by the
-- "Client merge" service principal (0184's), `via: 'migration'`. Work orders
-- that already carry "Peter" in their AM field are not rewritten.

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'Client merge', 'service', 'CM'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'Client merge');

CREATE TEMP TABLE peter_team ON COMMIT DROP AS
SELECT t.id, t.client_id, c.name AS client_name, t.billing_entity, t.tl, t.atl, t.sales, t.am
  FROM client_team t
  JOIN client c ON c.id = t.client_id
 WHERE lower(btrim(COALESCE(t.am, ''))) = 'peter';

UPDATE client_team t
   SET am = 'Peter Hope', updated_at = now()
  FROM peter_team p
 WHERE t.id = p.id;

INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'Client merge' LIMIT 1),
       'client', p.client_id::text, 'client_team_updated', 'team:' || p.id::text,
       jsonb_build_object('name', p.client_name, 'billing_entity', p.billing_entity, 'tl', p.tl, 'atl', p.atl, 'sales', p.sales, 'am', p.am),
       jsonb_build_object('name', p.client_name, 'billing_entity', p.billing_entity, 'tl', p.tl, 'atl', p.atl, 'sales', p.sales, 'am', 'Peter Hope',
                          'via', 'migration', 'reason', 'AM written as the full name')
  FROM peter_team p;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM peter_team;
  RAISE NOTICE '0188: % account team(s) changed from Peter to Peter Hope', n;
END $$;
