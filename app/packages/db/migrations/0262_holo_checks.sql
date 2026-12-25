-- 0262 · Holo checks a request before the team gets it (Elise, 2026-12-25).
--
-- Holo reads a bug or a feature request against the version of OBI people are
-- using, as the person who sent it, and gives one of eight answers (HOLO_SAID
-- in shared holo.ts). It has its own row in Dashboard › AI usage: 15 checks a
-- person a day and $50 a month. Past either, or with the AI off, a request
-- goes straight to the team as before.

ALTER TABLE holo_ticket
  -- NULL = not checked (a note, a wish to talk, the AI off, before 0262).
  ADD COLUMN IF NOT EXISTS check_state    text CHECK (check_state IN ('checking', 'done')),
  ADD COLUMN IF NOT EXISTS checking_since timestamptz,
  ADD COLUMN IF NOT EXISTS check_step     smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS said           text CHECK (said IN ('can_do', 'another_way', 'not_in_obi', 'on_purpose', 'bug', 'known', 'unsure', 'no_access')),
  -- What the person reads: {message, steps, page}.
  ADD COLUMN IF NOT EXISTS answer         jsonb,
  -- What only the team reads: {found, where, sure, problem, looked, model}.
  ADD COLUMN IF NOT EXISTS found          jsonb,
  -- "This solved it".
  ADD COLUMN IF NOT EXISTS confirmed_at   timestamptz;
CREATE INDEX IF NOT EXISTS holo_ticket_checking ON holo_ticket (checking_since) WHERE check_state = 'checking';

ALTER TABLE holo_event DROP CONSTRAINT IF EXISTS holo_event_kind_check;
ALTER TABLE holo_event ADD CONSTRAINT holo_event_kind_check
  CHECK (kind IN ('sent', 'reply', 'status', 'owner', 'type', 'merged', 'contact', 'followed_up', 'reopened', 'answered', 'solved'));

ALTER TABLE ai_setting DROP CONSTRAINT IF EXISTS ai_setting_feature_check;
ALTER TABLE ai_setting ADD CONSTRAINT ai_setting_feature_check
  CHECK (feature IN ('assistant', 'quote_draft', 'message_improve', 'holo'));
INSERT INTO ai_setting (feature, model, daily_limit, monthly_budget_usd)
VALUES ('holo', 'claude-opus-5-5', 15, 50)
ON CONFLICT (feature) DO NOTHING;
