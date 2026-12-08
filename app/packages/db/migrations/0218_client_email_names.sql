-- 0218 · Elise, 2026-12-08. The email intake ("Entramos") decides which
-- client a ServiceChannel, Corrigo or SeamGo email is for from the client
-- records alone: the value the subject gives (ServiceChannel's customer,
-- Corrigo's "received from", SeamGo's work order prefix) is matched with
-- each client's name in the email (client.email_intake_match), else its own
-- name. The clients the code listed until now are filled below with the
-- value their subjects carry: read from the emails received to date, else
-- the name the code looked for. Only an EMPTY name in the email is filled;
-- the Client portal is not touched. Each client filled is a client_updated
-- row signed "Client setup" (0216). No seed twin: the seed truncates no client.

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'Client setup', 'service', 'CS'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'Client setup');

CREATE TEMP TABLE c218_names (client text, source text, match text) ON COMMIT DROP;
INSERT INTO c218_names (client, source, match) VALUES
  -- Corrigo: the name after "received from"
  ('AMC', 'corrigo', 'AMC Theatres'),
  ('OXXO', 'corrigo', 'Southwest Convenience Stores'),
  ('Pollo Campero', 'corrigo', 'Pollo Campero'),
  ('Basha''s', 'corrigo', 'Bashas'),
  ('WKS', 'corrigo', 'WKS Restaurant Group'),
  ('Vuori', 'corrigo', 'Vuori'),
  ('Learning Experience', 'corrigo', 'The Learning Experience'),
  ('Biscuit Ville', 'corrigo', 'Biscuitville'),
  ('RMH', 'corrigo', 'RMH'),
  ('Wendy''s Corp', 'corrigo', 'Wendy''s'),
  -- ServiceChannel: the customer in the subject
  ('DoorDash', 'servicechannel', 'ServiceChannel.com, Inc.'),
  ('Mobettah''s', 'servicechannel', 'Savory MB'),
  ('Qdoba', 'servicechannel', 'Qdoba'),
  ('Menards', 'servicechannel', 'Menards'),
  ('Cheesecake Factory', 'servicechannel', 'Cheesecake Factory'),
  ('Love''s Travel', 'servicechannel', 'Loves'),
  ('CAVA', 'servicechannel', 'CAVA'),
  ('Macy''s', 'servicechannel', 'Macy''s'),
  ('JRSK', 'servicechannel', 'JRSK'),
  ('Rural King', 'servicechannel', 'Rural King'),
  ('First Watch', 'servicechannel', 'First Watch'),
  ('Habit Burger', 'servicechannel', 'Habit Burger'),
  -- SeamGo: the work order prefix
  ('Sun Holdings', 'seamgo', 'SUN'),
  ('Riser Fitness', 'seamgo', 'RFT'),
  ('Portland Leather', 'seamgo', 'PLG');

CREATE TEMP TABLE c218_fill ON COMMIT DROP AS
SELECT c.id, c.name, n.source, n.match
  FROM client c
  JOIN c218_names n ON lower(btrim(n.client)) = lower(btrim(c.name))
 WHERE c.deleted_at IS NULL
   AND NULLIF(btrim(c.email_intake_match), '') IS NULL
   AND NOT EXISTS (
     SELECT 1 FROM client o
      WHERE o.deleted_at IS NULL AND o.id <> c.id AND o.email_intake_source = n.source
        AND lower(btrim(o.email_intake_match)) = lower(btrim(n.match)));

UPDATE client c
   SET email_intake_source = f.source, email_intake_match = f.match, updated_at = now()
  FROM c218_fill f WHERE c.id = f.id;

INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'Client setup' LIMIT 1),
       'client', f.id::text, 'client_updated', NULL,
       jsonb_build_object('name', f.name),
       jsonb_build_object('name', f.name, 'email_intake_source', f.source, 'email_intake_match', f.match,
         'via', 'migration',
         'reason', 'How its work order emails name the client, as their subjects read on 2026-12-08')
  FROM c218_fill f;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM c218_fill;
  RAISE NOTICE '0218: % client(s) given their name in the email', n;
END $$;
