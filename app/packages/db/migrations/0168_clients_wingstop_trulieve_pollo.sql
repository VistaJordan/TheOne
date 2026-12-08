-- 0168 · Three clients the ClickUp export names and OBI had no record of
-- (Elise, 2026-11-30): Wingstop, Trulieve and Pollo Campero, each with its
-- SFM account team, so their work orders import.
--
-- Names are stored as typed (the 0096 rule): a team name resolves to an
-- account when exactly one person answers to it. A client already on file
-- under the same name (any case) keeps its record and is made active; a team
-- already on file for SFM is kept as it is. The seed truncates neither table.

CREATE TEMP TABLE new_clients (name text, portal text, tl text, atl text, sales text, am text) ON COMMIT DROP;
INSERT INTO new_clients VALUES
  ('Wingstop',      'Ecotrak', 'Josh Stone',    'Fady Curtis',    NULL,     'Peter Rossi'),
  ('Trulieve',      NULL,      'Charles Saul',  'Lucas Samuels',  'Rocio',  'Peter Rossi'),
  ('Pollo Campero', 'Corrigo', 'Josh',          'Fady',           'Teresa', NULL);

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
