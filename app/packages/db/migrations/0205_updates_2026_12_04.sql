-- 0205 · Elise, 2026-12-04.

-- 1 · Material ETA on the Parts tab. The field has been on file since 0024 as
--     "Parts Arrival Date" (Due Today › Parts arriving reads it): it takes the
--     team's name for it, and the dispatchers, view-only on the Dates section
--     (0151, 0160), may fill this one. seed.ts declares the same label.
UPDATE field_def SET label = 'Material ETA' WHERE key = 'Parts Arrival Date';

UPDATE role
   SET permissions = COALESCE(permissions, '{}'::jsonb)
                     || jsonb_build_object('work_orders/fields/dates/fields.Parts Arrival Date',
                          COALESCE(permissions -> 'work_orders/fields/dates/fields.Parts Arrival Date', '{}'::jsonb) || '{"edit": true}'::jsonb)
 WHERE code IN ('om', 'senior_om', 'om_probation');

-- 2 · The dispatchers do not edit the Sign-Off Link. (The sign-off sheet's own
--     writes are the system's and are not asked.)
UPDATE role
   SET permissions = COALESCE(permissions, '{}'::jsonb)
                     || jsonb_build_object('work_orders/fields/cico/fields.24. Sign-Off Link',
                          COALESCE(permissions -> 'work_orders/fields/cico/fields.24. Sign-Off Link', '{}'::jsonb) || '{"edit": false}'::jsonb)
 WHERE code IN ('om', 'senior_om', 'om_probation');

-- 3 · Problem Type "Other" says what it is (applyProblemTypeRule in shared
--     woCreate.ts). seed.ts and WO_CREATE_DEFAULT_KEYS carry it — KEEP IN STEP.
INSERT INTO field_def (container_id, key, label, type, type_config, position, create_mode)
SELECT c.id, 'Problem Type Other', 'What is the problem?', 'short_text'::field_type, '{}'::jsonb,
       (SELECT COALESCE(max(position), 0) FROM field_def WHERE container_id = c.id) + 1, 'optional'
  FROM container c
 WHERE c.kind = 'space'
ON CONFLICT (container_id, key) DO NOTHING;

-- 4 · Internal messages: deleted ones leave a trace, reactions, photos and videos.
--     A deleted message keeps its row with an empty body, so no screen can show
--     the text; the activity log holds what it said.
ALTER TABLE comment ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE comment ADD COLUMN IF NOT EXISTS deleted_by uuid;

CREATE TABLE IF NOT EXISTS comment_reaction (
  comment_id   uuid NOT NULL REFERENCES comment(id) ON DELETE CASCADE,
  principal_id uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  emoji        text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, principal_id)
);

-- Files sent in a message. Not the Drive tab's files (attachment): nobody
-- reviews them and no gate reads them; whoever reads the message sees them.
CREATE TABLE IF NOT EXISTS comment_file (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  comment_id   uuid NOT NULL REFERENCES comment(id) ON DELETE CASCADE,
  file_name    text NOT NULL,
  content_type text NOT NULL,
  byte_size    bigint NOT NULL,
  storage_key  text NOT NULL UNIQUE,
  position     int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS comment_file_comment_idx ON comment_file (comment_id);

-- 5 · A notification is read once what it asks for is done (services/
--     noticeSettle.ts). settled_at = that has been asked once, so marking it
--     unread afterwards sticks.
ALTER TABLE app_notice ADD COLUMN IF NOT EXISTS settled_at timestamptz;
ALTER TABLE notification ADD COLUMN IF NOT EXISTS settled_at timestamptz;
CREATE INDEX IF NOT EXISTS app_notice_unsettled_idx ON app_notice (principal_id, kind) WHERE read_at IS NULL AND settled_at IS NULL;

-- 6 · AF, TPM and EDS (closed in 0134): whatever rates, teams, check-in rows
--     and contracts are still filed under them go, and so do the client records
--     that were only theirs — named here because 0134 removed the rows that said
--     so. A client is kept if anything ties it to a company that is open: a
--     team, a check-in row, a price card, or a work order not under a closed one.
--     Work orders, invoices and payments are untouched.
DELETE FROM client_team        WHERE upper(btrim(billing_entity)) IN ('AF', 'TPM', 'EDS');
DELETE FROM client_cico_method WHERE upper(btrim(billing_entity)) IN ('AF', 'TPM', 'EDS');
DELETE FROM price_card         WHERE upper(btrim(billing_entity)) IN ('AF', 'TPM', 'EDS');
UPDATE contract SET active = false WHERE upper(btrim(COALESCE(billing_entity, ''))) IN ('AF', 'TPM', 'EDS') AND active;
UPDATE client SET billing_entity = NULL WHERE upper(btrim(COALESCE(billing_entity, ''))) IN ('AF', 'TPM', 'EDS');

UPDATE client c
   SET deleted_at = now()
 WHERE c.deleted_at IS NULL
   AND NOT c.is_active
   AND lower(btrim(c.name)) IN (
         '23rd group', 'aafm', 'afs', 'all systems', 'boss', 'davaco', 'fsfs', 'ferrandino&son', 'freshco',
         'hero', 'impact', 'kfm', 'laser', 'nest', 'o''reilly', 'outback staekhouse', 'prs', 'patriot', 'rmm',
         'rsm leo', 'resq', 'sfs', 'sheer', 'truesource', 'vixxo')
   AND btrim(COALESCE(c.billing_entity, '')) = ''
   AND NOT EXISTS (SELECT 1 FROM client_team x WHERE x.client_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM client_cico_method x WHERE x.client_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM price_card x WHERE lower(btrim(x.client)) = lower(btrim(c.name)))
   AND NOT EXISTS (SELECT 1 FROM task t
                    WHERE t.deleted_at IS NULL AND lower(btrim(t.client)) = lower(btrim(c.name))
                      AND upper(btrim(COALESCE(t.billing_entity, ''))) NOT IN ('AF', 'TPM', 'EDS', 'RF'));
