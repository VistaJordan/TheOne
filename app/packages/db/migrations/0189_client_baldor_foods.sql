-- 0189 · Baldor Foods, a new client (Elise, 2026-12-01), with its SFM account
-- team: AM Peter Hope, TL Charles Saul, ATL Lucas Samuels (the accounts'
-- spellings). No salesperson or portal was given. Same rules as 0170: a client
-- already on file under the name keeps its record and is made active; an SFM
-- team already on file is kept. The seed truncates neither table.

CREATE TEMP TABLE new_clients (name text, portal text, tl text, atl text, sales text, am text) ON COMMIT DROP;
INSERT INTO new_clients VALUES
  ('Baldor Foods', NULL, 'Charles Saul', 'Lucas Samuels', NULL, 'Peter Hope');

INSERT INTO client (name, billing_entity, portal_type)
SELECT n.name, 'SFM', n.portal
  FROM new_clients n
 WHERE NOT EXISTS (
   SELECT 1 FROM client c WHERE c.deleted_at IS NULL AND lower(btrim(c.name)) = lower(n.name)
 );

UPDATE client c
   SET is_active = true,
       billing_entity = COALESCE(c.billing_entity, 'SFM'),
       portal_type = COALESCE(c.portal_type, n.portal)
  FROM new_clients n
 WHERE c.deleted_at IS NULL AND lower(btrim(c.name)) = lower(n.name);

INSERT INTO client_team (client_id, billing_entity, tl, atl, sales, am)
SELECT c.id, 'SFM', n.tl, n.atl, n.sales, n.am
  FROM new_clients n
  JOIN client c ON c.deleted_at IS NULL AND lower(btrim(c.name)) = lower(n.name)
ON CONFLICT DO NOTHING;
