-- 0168 · ClickUp → OBI, and the YODA link (Elise, 2026-11-30).
--
-- Payments are made in Yoda for now, not requested in OBI. Yoda keeps the
-- ClickUp task's `34. Cost` and, for each payment it processes, its bot
-- ("Ion") posts a "PPR: …" comment on the task. A second ClickUp switch,
-- `clickup_inbound` ("ClickUp → OBI", off until turned on), lets OBI take
-- both back:
--   * the cost, when it changes on ClickUp (ClickUp's figure wins);
--   * each PPR comment, filed as a PAID payment on the work order with only
--     what Payments on this work order shows (date, recipient, method,
--     purpose, amount) — never the phone or the bank numbers.
-- ClickUp tells us through a webhook OBI registers itself (Admin ›
-- Integrations › ClickUp, super admins): `clickup_webhook` keeps its id and
-- the secret ClickUp signs every delivery with (HMAC-SHA256, X-Signature).
-- The secret must stay readable to check signatures, like the API tokens it
-- sits beside; it is never shown or logged.
--
-- The YODA link on the Finances card is
-- https://alphafixers.azurewebsites.net/quote?customTaskId=<custom id>, the
-- ClickUp task's own "WO-48863" id: `clickup_link.clickup_custom_id` holds it
-- for the work orders OBI created or linked, `clickup_recent_task.custom_id`
-- for every task in the copy of the space (0165).

ALTER TABLE clickup_link ADD COLUMN IF NOT EXISTS clickup_custom_id text;
ALTER TABLE clickup_recent_task ADD COLUMN IF NOT EXISTS custom_id text;

-- Where a payment request came from, and the ClickUp comment it was read
-- from (one payment per comment, whatever ClickUp re-sends).
ALTER TABLE payment_request
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'obi',
  ADD COLUMN IF NOT EXISTS clickup_comment_id text;
ALTER TABLE payment_request DROP CONSTRAINT IF EXISTS payment_request_source_check;
ALTER TABLE payment_request ADD CONSTRAINT payment_request_source_check CHECK (source IN ('obi', 'clickup'));
CREATE UNIQUE INDEX IF NOT EXISTS payment_request_clickup_comment_uniq
  ON payment_request (clickup_comment_id) WHERE clickup_comment_id IS NOT NULL;

-- The one webhook OBI registered on the ClickUp workspace. No FK to
-- principal (the seed truncates it; this is configuration).
CREATE TABLE IF NOT EXISTS clickup_webhook (
  id            int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  webhook_id    text NOT NULL,
  team_id       text NOT NULL,
  space_id      text,
  endpoint      text NOT NULL,
  secret        text NOT NULL,
  events        text[] NOT NULL,
  registered_by uuid,
  registered_at timestamptz NOT NULL DEFAULT now()
);

-- Every delivery, kept 30 days: what came, what OBI did with it.
CREATE TABLE IF NOT EXISTS clickup_inbound_event (
  id          bigserial PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now(),
  event       text,
  cu_task_id  text,
  task_id     uuid,
  outcome     text NOT NULL,
  detail      text
);
CREATE INDEX IF NOT EXISTS clickup_inbound_event_received_idx ON clickup_inbound_event (received_at DESC);

-- Off until a super admin turns it on (the shared list says default_on false).
INSERT INTO integration_setting (key, enabled) VALUES ('clickup_inbound', false)
ON CONFLICT (key) DO NOTHING;
