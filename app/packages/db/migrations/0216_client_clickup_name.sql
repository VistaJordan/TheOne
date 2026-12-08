-- 0216 · Elise, 2026-12-08. How ClickUp names each client, and the
-- SharePoint folder of every client whose folder was found.
--
-- client.clickup_name is the client's choice in ClickUp's "22. FM" (in OBI the
-- Client and the FM are the same company). The ClickUp sync sends it for the
-- work order's Client and reads ClickUp's value back as this client; a client
-- with none falls back to the sync's built-in spelling table
-- (CLICKUP_OPTION_ALIASES), then to its own name. Set on Clients › Edit.
--
-- Filled below from a read of production on 2026-12-08: the "22. FM" option
-- the sync already matched for each client (so nothing it sends changes), and
-- the client folder found under "2026 - SFM" / "2026 - BKR" in SharePoint for
-- the clients 0192 left empty (same name, or the obvious folder: "Five Guys"
-- for 5Guys, "Extra Space" for Extra Space Storage, "Menards Casper" for
-- Menards, …; a client with no folder yet takes its own name, made with its
-- next work order). Only an EMPTY value is
-- filled, matched by the client's name; a database without that client skips
-- it. Each client filled is a client_updated row signed "Client setup".
-- The seed truncates neither client nor activity_log for clients: no seed twin.

ALTER TABLE client ADD COLUMN IF NOT EXISTS clickup_name text;

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'Client setup', 'service', 'CS'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'Client setup');

CREATE TEMP TABLE c216_sp (client text, folder text) ON COMMIT DROP;
INSERT INTO c216_sp (client, folder) VALUES
  ('5Guys', 'Five Guys'),
  ('AMP', 'AMP'),
  ('Baldor Foods', 'Baldor Foods'),
  ('Car Mart', 'Car Mart'),
  ('Din Tai Fung', 'Din Tai Fung'),
  ('Extra Space Storage', 'Extra Space'),
  ('Fedex', 'FedEx'),
  ('Habit Burger', 'Habit Burger'),
  ('Hawkers', 'Hawkers'),
  ('JRSK', 'JRSK'),
  ('KinderCare', 'Kinder Care Education'),
  ('Learning Experience', 'The Learning Experience'),
  ('Macy''s', 'Macy''s'),
  ('Mimi''s Cafe', 'Mimi''s Cafe'),
  ('Net Lease', 'Net Lease Capital'),
  ('ONO BBQ', 'ONO BBQ'),
  ('Portland Leather', 'Portland Leather'),
  ('Puttshack', 'Puttshack'),
  ('RMH', 'RMH'),
  ('Rural King', 'Rural King'),
  ('Sizzling Platter', 'Sizzling Platter'),
  ('Swig Stores', 'Swig Stores'),
  ('Uncommon Brands', 'Uncommon Brands'),
  ('Wendy''s Corp', 'Wendy''s'),
  ('Wingstop', 'Wingstop'),
  -- Elise, 2026-12-08: Menards is filed in "Menards Casper"; EMCOR's work
  -- orders already sit in "EMCOR -BKR"; the others get a folder of their name.
  ('Menards', 'Menards Casper'),
  ('EMCOR', 'EMCOR -BKR'),
  ('Baseline Fitness', 'Baseline Fitness'),
  ('CAVA', 'CAVA'),
  ('Corner Bakery Cafe', 'Corner Bakery Cafe'),
  ('Love''s Travel', 'Love''s Travel'),
  ('ALDI', 'ALDI'),
  ('Dollar General', 'Dollar General');

CREATE TEMP TABLE c216_cu (client text, cu text) ON COMMIT DROP;
INSERT INTO c216_cu (client, cu) VALUES
  ('5Guys', 'FiveGuys'),
  ('7-11', '7-Eleven'),
  ('AMC', 'AMC'),
  ('AMP', 'AMP'),
  ('Baldor Foods', 'Baldor Foods'),
  ('Baseline Fitness', 'Baseline Fitness'),
  ('Basha''s', 'Bashas'),
  ('Biscuit Ville', 'Biscuitville'),
  ('CAVA', 'CAVA'),
  ('Canteen', 'Canteen'),
  ('Car Mart', 'CarMart'),
  ('Cheesecake Factory', 'CHEESECAKE FACTORY'),
  ('Corner Bakery Cafe', 'Corner Bakery Cafe'),
  ('Din Tai Fung', 'DinTai'),
  ('DoorDash', 'DoorDash'),
  ('EMCOR', 'EMCOR'),
  ('Extra Space Storage', 'Extra Space'),
  ('Fedex', 'FedEx'),
  ('First Watch', 'First Watch'),
  ('Flynn Group', 'Flynn'),
  ('Green Thumb', 'GreenThumbIndustries'),
  ('Habit Burger', 'Habit Burger'),
  ('Hawkers', 'Hawkers'),
  ('IRC', 'InnovativeRenalCare'),
  ('JRSK', 'JRSK'),
  ('KinderCare', 'KINDERCARE'),
  ('Learning Experience', 'Learning'),
  ('Lessen', 'Lessen'),
  ('Lids', 'Lids'),
  ('MOD Pizza', 'MOD Pizza'),
  ('Macy''s', 'MACYS'),
  ('Menards', 'Menards'),
  ('Mimi''s Cafe', 'Mimi''sCafe'),
  ('Mobettah''s', 'Mobettahs'),
  ('Net Lease', 'NETLeaseCapital'),
  ('ONO BBQ', 'ONO-BBQ'),
  ('OXXO', 'OXXO'),
  ('PCRK', 'PCRK'),
  ('Planned Parenthood', 'PlannedParentHood'),
  ('Pollo Campero', 'Pollo Campero'),
  ('Portland Leather', 'Portland Leather'),
  ('Puttshack', 'Puttshack'),
  ('Qdoba', 'QDOBA'),
  ('RMH', 'RMH'),
  ('Riser Fitness', 'Riser Fitness'),
  ('Rural King', 'Rural King'),
  ('Sizzling Platter', 'SizzlingPlatter'),
  ('Sun Holdings', 'SunHoldings'),
  ('Swig Stores', 'Swig Stores'),
  ('Trulieve', 'Trulieve'),
  ('Uncommon Brands', 'Uncommon Brands'),
  ('Vuori', 'Vuori'),
  ('WKS', 'WKS'),
  ('Wendy''s Corp', 'Wendy''s'),
  ('Wingstop', 'Wingstop');

CREATE TEMP TABLE c216_fill ON COMMIT DROP AS
SELECT c.id, c.name,
       CASE WHEN NULLIF(btrim(c.sharepoint_folder), '') IS NULL THEN s.folder END AS folder,
       CASE WHEN NULLIF(btrim(c.clickup_name), '') IS NULL THEN u.cu END AS cu
  FROM client c
  LEFT JOIN c216_sp s ON lower(btrim(s.client)) = lower(btrim(c.name))
  LEFT JOIN c216_cu u ON lower(btrim(u.client)) = lower(btrim(c.name))
 WHERE c.deleted_at IS NULL;
DELETE FROM c216_fill WHERE folder IS NULL AND cu IS NULL;

UPDATE client c
   SET sharepoint_folder = COALESCE(f.folder, c.sharepoint_folder),
       clickup_name = COALESCE(f.cu, c.clickup_name),
       updated_at = now()
  FROM c216_fill f WHERE c.id = f.id;

INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'Client setup' LIMIT 1),
       'client', f.id::text, 'client_updated', NULL,
       jsonb_build_object('name', f.name),
       jsonb_strip_nulls(jsonb_build_object('name', f.name, 'sharepoint_folder', f.folder, 'clickup_name', f.cu,
         'via', 'migration',
         'reason', 'The client''s ClickUp name and SharePoint folder, as found in ClickUp and SharePoint on 2026-12-08'))
  FROM c216_fill f;

DO $$
DECLARE s int; u int;
BEGIN
  SELECT count(*) FILTER (WHERE folder IS NOT NULL), count(*) FILTER (WHERE cu IS NOT NULL) INTO s, u FROM c216_fill;
  RAISE NOTICE '0216: % client(s) given their SharePoint folder, % their ClickUp name', s, u;
END $$;
