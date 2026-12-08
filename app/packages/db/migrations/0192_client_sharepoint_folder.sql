-- 0192 · Elise, 2026-12-02. A client's folder in SharePoint.
--
-- The team's library already has a folder per client under
-- "Work Orders - {year} / {year} - {Comp}", often spelled otherwise than the
-- client record ("Flynn" for Flynn Group, "7-Eleven" for 7-11). OBI files a
-- work order under `client.sharepoint_folder` when it is set; when it is not,
-- it looks for a folder of the same name (letters and digits) and remembers
-- it here, and otherwise makes nothing until a person writes the name on the
-- client (Clients › the client › Edit).
--
-- Filled below for the clients whose folder is spelled differently, read off
-- the SharePoint Links already on their work orders (2026-12-02). Only an
-- empty value is filled; each fill is a `client_updated` row, signed by the
-- "SharePoint" service principal.

ALTER TABLE client ADD COLUMN IF NOT EXISTS sharepoint_folder text;

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'SharePoint', 'service', 'SP'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'SharePoint');

CREATE TEMP TABLE sp_client_folder (client text, folder text) ON COMMIT DROP;
INSERT INTO sp_client_folder (client, folder) VALUES
  ('Flynn Group', 'Flynn'),
  ('7-11', '7-Eleven'),
  ('Green Thumb', 'Green Thumb Industries'),
  ('Cheesecake Factory', 'The Cheesecake Factory'),
  ('OXXO', 'OXXO - SouthwestConvenienceStores'),
  ('Pollo Campero', 'Polo Campero'),
  ('Basha''s', 'Bashas'),
  ('Mobettah''s', 'Mobettahs'),
  ('PCRK', 'PCRK Group'),
  ('Biscuit Ville', 'Biscuitville'),
  ('MOD Pizza', 'MOD PIZZA'),
  ('Qdoba', 'QDOBA'),
  ('First Watch', 'First watch');

CREATE TEMP TABLE sp_client_filled ON COMMIT DROP AS
SELECT c.id, c.name, m.folder
  FROM client c
  JOIN sp_client_folder m ON lower(btrim(m.client)) = lower(btrim(c.name))
 WHERE c.deleted_at IS NULL AND NULLIF(btrim(c.sharepoint_folder), '') IS NULL;

UPDATE client c SET sharepoint_folder = f.folder, updated_at = now()
  FROM sp_client_filled f WHERE c.id = f.id;

INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'SharePoint' LIMIT 1),
       'client', f.id::text, 'client_updated', NULL,
       jsonb_build_object('name', f.name, 'sharepoint_folder', NULL),
       jsonb_build_object('name', f.name, 'sharepoint_folder', f.folder, 'via', 'migration',
                          'reason', 'The client''s folder in SharePoint, as its work orders'' links show')
  FROM sp_client_filled f;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM sp_client_filled;
  RAISE NOTICE '0192: % client(s) given their SharePoint folder name', n;
END $$;
