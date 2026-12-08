-- 0171 · Email intake (Elise, 2026-11-30): client emails become work orders
-- in Incoming Work Orders, as the n8n "Entramos" workflows made ClickUp tasks.
-- Five sources (7-Eleven, ServiceChannel, OpenWrench, Trulieve, Corrigo), each
-- with its own switch in Admin › Integrations (integration_setting, keys
-- email_intake_*, OFF until turned on — no row is inserted here). The rules
-- are in packages/shared/src/emailIntake.ts, the work in
-- apps/api/src/services/emailIntake.ts.
--
-- Configuration and a log, no FK: the seed truncates neither, and a task id
-- kept in the log after a re-seed simply opens nothing.

-- A Gmail mailbox OBI may read, connected with Admin › Integrations › Connect
-- mailbox (Google sign-in as that mailbox, scope gmail.modify). The refresh
-- token is encrypted with a key derived from GMAIL_OAUTH_CLIENT_SECRET, so the
-- database alone cannot read mail.
CREATE TABLE gmail_mailbox (
  email             text PRIMARY KEY,
  refresh_token_enc text NOT NULL,
  scope             text,
  connected_by      uuid,
  connected_at      timestamptz NOT NULL DEFAULT now(),
  last_error        text,
  last_error_at     timestamptz
);

-- One row per source: the mailbox it reads (NULL = its default) and how its
-- last run went. run_started_at is the lease that stops two runs overlapping.
CREATE TABLE email_intake_setting (
  source         text PRIMARY KEY CHECK (source IN ('seven_eleven', 'servicechannel', 'openwrench', 'trulieve', 'corrigo')),
  mailbox        text,
  run_started_at timestamptz,
  last_run_at    timestamptz,
  last_run_ok    boolean,
  last_run_note  text,
  updated_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Every email a source read, once: (mailbox, gmail_id) is the key, so the same
-- email is never filed twice whatever its labels say.
CREATE TABLE email_intake_message (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source       text NOT NULL,
  mailbox      text NOT NULL,
  gmail_id     text NOT NULL,
  thread_id    text,
  subject      text,
  from_addr    text,
  received_at  timestamptz,
  outcome      text NOT NULL CHECK (outcome IN ('created', 'duplicate', 'skipped', 'error')),
  wo_number    text,
  task_id      uuid,
  note         text,
  attempts     integer NOT NULL DEFAULT 1,
  processed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (mailbox, gmail_id)
);
CREATE INDEX email_intake_message_source_idx ON email_intake_message (source, processed_at DESC);
