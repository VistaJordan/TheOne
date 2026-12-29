-- 0276 · Client Alerts (Elise, 2026-12-29).
--
-- Which clients stopped sending work orders, or send far fewer than usual.
-- The counting rules are shared clientAlerts.ts; nothing they work out is
-- stored, only what people decide: the days per client, the days off, and one
-- row per alert with what the client said.
--
-- principal is never referenced (created_by, handled_by are plain uuids): the
-- seed TRUNCATEs principal CASCADE, client it does not, so all of this
-- survives a re-seed.

-- ClickUp's daily counts before OBI had every work order (loaded by 0277):
-- client_key = lower(btrim(client.name)), days = {"2026-01-05": 3, …}.
CREATE TABLE IF NOT EXISTS client_wo_history (
  client_key text  PRIMARY KEY,
  days       jsonb NOT NULL
);

-- days NULL = the suggested number. decided_at = somebody said whether they
-- are still a client; ended = they are not, so they leave the page.
CREATE TABLE IF NOT EXISTS client_alert_setting (
  client_id  uuid        PRIMARY KEY REFERENCES client(id) ON DELETE CASCADE,
  days       integer     CHECK (days BETWEEN 1 AND 60),
  ended      boolean     NOT NULL DEFAULT false,
  decided_at timestamptz,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- On top of the holidays of Admin › Settings, which also pause the quote
-- clock: a day off added here only stops counting on this page.
CREATE TABLE IF NOT EXISTS client_alert_day_off (
  day        date        PRIMARY KEY,
  name       text        NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One live alert (open or handled) per client; a closed one is its history.
CREATE TABLE IF NOT EXISTS client_alert (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id      uuid        NOT NULL REFERENCES client(id) ON DELETE CASCADE,
  kind           text        NOT NULL CHECK (kind IN ('none', 'slow')),
  status         text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'handled', 'closed')),
  last_day       date,
  opened_on      date        NOT NULL,
  closed_on      date,
  outcome        text        CHECK (outcome IN ('positive', 'negative')),
  spoke_to       text,
  note           text,
  check_again_on date,
  handled_by     uuid,
  handled_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'handled' OR (outcome IS NOT NULL AND note IS NOT NULL AND check_again_on IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS client_alert_one_live ON client_alert (client_id) WHERE status <> 'closed';
CREATE INDEX IF NOT EXISTS client_alert_client ON client_alert (client_id, created_at DESC);

-- The last summary per client: written again only when its facts change.
CREATE TABLE IF NOT EXISTS client_alert_summary (
  client_id  uuid        PRIMARY KEY REFERENCES client(id) ON DELETE CASCADE,
  facts_hash text        NOT NULL,
  text       text        NOT NULL,
  source     text        NOT NULL CHECK (source IN ('ai', 'facts')),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE ai_setting DROP CONSTRAINT IF EXISTS ai_setting_feature_check;
ALTER TABLE ai_setting ADD CONSTRAINT ai_setting_feature_check
  CHECK (feature IN ('assistant', 'quote_draft', 'message_improve', 'holo', 'client_alert'));
INSERT INTO ai_setting (feature, model, daily_limit, monthly_budget_usd)
VALUES ('client_alert', 'claude-sonnet-5-5', 100, 30)
ON CONFLICT (feature) DO NOTHING;

-- ATLs, TLs, AMs and Admin open the tab and act on it. Every other role: off
-- until ticked in Admin › Roles (or for one person with Adjust).
UPDATE role
   SET permissions = COALESCE(permissions, '{}'::jsonb) || '{"client_alerts": {"view": true, "edit": true}}'::jsonb
 WHERE code IN ('admin', 'tl', 'atl', 'am');
