-- 0185 · Four more duplicate clients merged (Elise, 2026-12-01).
--
-- The Ecotrak sync wrote Ecotrak's own customer name on its sites, and the
-- client list adopts every name a site carries, so each Ecotrak client got a
-- second record beside ours (the one holding the account team). Kept ← merged:
--
--   Flynn Group   ← Flynn Restaurant Group
--   Green Thumb   ← Green Thumb Industries (GTI)
--   PCRK          ← PCRK Group
--   Wingstop      ← Wingstop Restaurants Inc.
--
-- The sync now writes our record's name on the site too (ingest.ts
-- `upsertSite`), so they do not come back. Everything else is 0184's merge,
-- unchanged: every place naming the client as text takes the kept spelling,
-- teams / check-in rows / people move, the merged record is removed, the moved
-- open work orders get the team in empty AM / TL / ATL seats; `via:
-- 'migration'`, signed "Client merge"; a pair only when both records are live.

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'Client merge', 'service', 'CM'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'Client merge');

CREATE TEMP TABLE merge_pair ON COMMIT DROP AS
SELECT d.id AS drop_id, d.name AS drop_name, k.id AS keep_id, k.name AS keep_name
  FROM (VALUES ('flynn restaurant group', 'flynn group'),
               ('green thumb industries (gti)', 'green thumb'),
               ('pcrk group', 'pcrk'),
               ('wingstop restaurants inc.', 'wingstop')) AS p(drop_key, keep_key)
  JOIN client d ON d.deleted_at IS NULL AND lower(btrim(d.name)) = p.drop_key
  JOIN client k ON k.deleted_at IS NULL AND lower(btrim(k.name)) = p.keep_key;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM merge_pair;
  RAISE NOTICE '0185: % of 4 client pairs found with both records live', n;
END $$;

CREATE TEMP TABLE merge_actor ON COMMIT DROP AS
SELECT id FROM principal WHERE kind = 'service' AND display_name = 'Client merge' LIMIT 1;

-- ── Work orders ─────────────────────────────────────────────────────────────

CREATE TEMP TABLE merge_task ON COMMIT DROP AS
SELECT t.id, t.fields -> 'Client' AS bag_before, p.keep_name, p.keep_id,
       (t.deleted_at IS NULL AND t.status_group IN ('open', 'active', 'pending')) AS live
  FROM task t
  JOIN merge_pair p
    ON lower(btrim(t.client)) = lower(btrim(p.drop_name))
    OR lower(btrim(t.fields ->> 'Client')) = lower(btrim(p.drop_name));

UPDATE task t
   SET client = CASE WHEN lower(btrim(t.client)) = lower(btrim(p.drop_name)) THEN p.keep_name ELSE t.client END,
       fields = CASE WHEN lower(btrim(t.fields ->> 'Client')) = lower(btrim(p.drop_name))
                     THEN jsonb_set(t.fields, '{Client}', to_jsonb(p.keep_name))
                     ELSE t.fields END
  FROM merge_task m
  JOIN merge_pair p ON p.keep_id = m.keep_id
 WHERE t.id = m.id;

INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM merge_actor), 'task', m.id::text, 'field_updated', 'fields.Client',
       jsonb_build_object('value', m.bag_before),
       jsonb_build_object('value', m.keep_name, 'via', 'migration',
                          'reason', 'Duplicate client records merged')
  FROM merge_task m
 WHERE m.bag_before IS DISTINCT FROM to_jsonb(m.keep_name);

-- ── Everything else that names a client as text ─────────────────────────────

UPDATE site x SET client = p.keep_name FROM merge_pair p WHERE lower(btrim(x.client)) = lower(btrim(p.drop_name));
UPDATE pm_schedule x SET client = p.keep_name FROM merge_pair p WHERE lower(btrim(x.client)) = lower(btrim(p.drop_name));
UPDATE contract x SET client = p.keep_name FROM merge_pair p WHERE lower(btrim(x.client)) = lower(btrim(p.drop_name));
UPDATE invoice x SET client = p.keep_name FROM merge_pair p WHERE lower(btrim(x.client)) = lower(btrim(p.drop_name));
UPDATE client_update x SET client = p.keep_name FROM merge_pair p WHERE lower(btrim(x.client)) = lower(btrim(p.drop_name));
UPDATE preferred_vendor x SET client = p.keep_name FROM merge_pair p WHERE lower(btrim(x.client)) = lower(btrim(p.drop_name));
UPDATE wo_form_layout x SET client = p.keep_name FROM merge_pair p WHERE lower(btrim(x.client)) = lower(btrim(p.drop_name));
UPDATE vendor_induction x SET client = p.keep_name FROM merge_pair p WHERE lower(btrim(x.client)) = lower(btrim(p.drop_name));
UPDATE cost_center x SET client = p.keep_name FROM merge_pair p WHERE lower(btrim(x.client)) = lower(btrim(p.drop_name));
UPDATE wo_intake_draft x SET fields = jsonb_set(x.fields, '{Client}', to_jsonb(p.keep_name))
  FROM merge_pair p WHERE lower(btrim(x.fields ->> 'Client')) = lower(btrim(p.drop_name));
UPDATE wo_create_template x SET fields = jsonb_set(x.fields, '{Client}', to_jsonb(p.keep_name))
  FROM merge_pair p WHERE lower(btrim(x.fields ->> 'Client')) = lower(btrim(p.drop_name));

-- A price card moves unless the kept client already has one for that Comp
-- (one card per entity + client); a card left behind is removed.
UPDATE price_card x SET client = p.keep_name
  FROM merge_pair p
 WHERE lower(btrim(x.client)) = lower(btrim(p.drop_name))
   AND NOT EXISTS (SELECT 1 FROM price_card k
                    WHERE lower(btrim(k.client)) = lower(btrim(p.keep_name))
                      AND upper(btrim(k.billing_entity)) = upper(btrim(x.billing_entity)));
DELETE FROM price_card x USING merge_pair p WHERE lower(btrim(x.client)) = lower(btrim(p.drop_name));

-- ── The records hung on the client id ───────────────────────────────────────

UPDATE client_team x SET client_id = p.keep_id
  FROM merge_pair p
 WHERE x.client_id = p.drop_id
   AND NOT EXISTS (SELECT 1 FROM client_team k
                    WHERE k.client_id = p.keep_id
                      AND upper(btrim(k.billing_entity)) = upper(btrim(x.billing_entity)));
DELETE FROM client_team x USING merge_pair p WHERE x.client_id = p.drop_id;

UPDATE client_cico_method x SET client_id = p.keep_id
  FROM merge_pair p
 WHERE x.client_id = p.drop_id
   AND NOT EXISTS (SELECT 1 FROM client_cico_method k
                    WHERE k.client_id = p.keep_id
                      AND upper(btrim(k.billing_entity)) = upper(btrim(x.billing_entity)));
DELETE FROM client_cico_method x USING merge_pair p WHERE x.client_id = p.drop_id;

INSERT INTO principal_client (principal_id, client_id)
SELECT pc.principal_id, p.keep_id
  FROM principal_client pc JOIN merge_pair p ON pc.client_id = p.drop_id
ON CONFLICT DO NOTHING;
DELETE FROM principal_client x USING merge_pair p WHERE x.client_id = p.drop_id;

-- The kept record takes what it lacked from the merged one.
UPDATE client k
   SET billing_entity = COALESCE(k.billing_entity, d.billing_entity),
       portal_type    = COALESCE(k.portal_type, d.portal_type),
       contact_name   = COALESCE(k.contact_name, d.contact_name),
       contact_email  = COALESCE(k.contact_email, d.contact_email),
       contact_phone  = COALESCE(k.contact_phone, d.contact_phone),
       billing_email  = COALESCE(k.billing_email, d.billing_email),
       address        = COALESCE(k.address, d.address),
       is_active      = true
  FROM merge_pair p JOIN client d ON d.id = p.drop_id
 WHERE k.id = p.keep_id;

UPDATE client d SET deleted_at = now(), is_active = false FROM merge_pair p WHERE d.id = p.drop_id;

INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM merge_actor), 'client', p.drop_id::text, 'client_merged', NULL,
       jsonb_build_object('name', p.drop_name),
       jsonb_build_object('merged_into', p.keep_name, 'merged_into_id', p.keep_id, 'via', 'migration')
  FROM merge_pair p
UNION ALL
SELECT (SELECT id FROM merge_actor), 'client', p.keep_id::text, 'client_merged', NULL,
       jsonb_build_object('name', p.keep_name),
       jsonb_build_object('merged_from', p.drop_name, 'merged_from_id', p.drop_id,
                          'work_orders', (SELECT count(*) FROM merge_task m WHERE m.keep_id = p.keep_id),
                          'via', 'migration')
  FROM merge_pair p;

-- ── AM / TL / ATL from the kept client's team ───────────────────────────────

CREATE FUNCTION pg_temp.m185_norm(s text) RETURNS text LANGUAGE sql IMMUTABLE AS
$$ SELECT lower(btrim(regexp_replace(COALESCE(s, ''), '\s+', ' ', 'g'))) $$;

-- `resolvePersonName` over the active people of one role, else the name as
-- the team has it; NULL for a blank or "House".
CREATE FUNCTION pg_temp.m185_person(raw text, want_role text) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  w text := pg_temp.m185_norm(raw);
  hits text[];
BEGIN
  IF w = '' OR w = 'house' THEN RETURN NULL; END IF;
  SELECT array_agg(display_name) INTO hits FROM principal
   WHERE kind = 'human' AND status <> 'disabled' AND role = want_role AND pg_temp.m185_norm(display_name) = w;
  IF cardinality(hits) = 1 THEN RETURN hits[1]; END IF;
  IF cardinality(hits) > 1 THEN RETURN btrim(raw); END IF;
  SELECT array_agg(display_name) INTO hits FROM principal
   WHERE kind = 'human' AND status <> 'disabled' AND role = want_role AND split_part(pg_temp.m185_norm(display_name), ' ', 1) = w;
  IF cardinality(hits) = 1 THEN RETURN hits[1]; END IF;
  IF cardinality(hits) > 1 THEN RETURN btrim(raw); END IF;
  SELECT array_agg(display_name) INTO hits FROM principal
   WHERE kind = 'human' AND status <> 'disabled' AND role = want_role AND starts_with(pg_temp.m185_norm(display_name), w);
  IF cardinality(hits) = 1 THEN RETURN hits[1]; END IF;
  RETURN btrim(raw);
END $$;

CREATE TEMP TABLE merge_seat ON COMMIT DROP AS
WITH wo AS (
  SELECT m.id, m.keep_id, t.fields,
         pg_temp.m185_norm(COALESCE(NULLIF(btrim(t.fields ->> '21. Comp'), ''), t.billing_entity)) AS comp
    FROM merge_task m JOIN task t ON t.id = m.id
   WHERE m.live
), team AS (
  SELECT wo.id, wo.fields, ct.am, ct.tl, ct.atl
    FROM wo
    JOIN LATERAL (
      SELECT c.* FROM client_team c
       WHERE c.client_id = wo.keep_id
         AND (CASE WHEN wo.comp <> '' THEN pg_temp.m185_norm(c.billing_entity) = wo.comp
                   ELSE (SELECT count(*) FROM client_team c2 WHERE c2.client_id = wo.keep_id) = 1 END)
       LIMIT 1
    ) ct ON true
), seat AS (
  SELECT team.id, team.fields, s.key, pg_temp.m185_person(s.raw, s.role) AS value
    FROM team
    CROSS JOIN LATERAL (VALUES ('AM', team.am, 'am'), ('TL', team.tl, 'tl'), ('ATL', team.atl, 'atl')) AS s(key, raw, role)
)
SELECT id, key, fields -> key AS before, value
  FROM seat
 WHERE value IS NOT NULL
   AND (fields -> key IS NULL OR jsonb_typeof(fields -> key) = 'null' OR btrim(fields ->> key) = '');

UPDATE task t
   SET fields = COALESCE(t.fields, '{}'::jsonb) || s.add
  FROM (SELECT id, jsonb_object_agg(key, value) AS add FROM merge_seat GROUP BY id) s
 WHERE t.id = s.id;

INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM merge_actor), 'task', s.id::text, 'field_updated', 'fields.' || s.key,
       jsonb_build_object('value', s.before),
       jsonb_build_object('value', s.value, 'via', 'migration',
                          'reason', 'Filled from the client''s account team after duplicate clients were merged')
  FROM merge_seat s;
