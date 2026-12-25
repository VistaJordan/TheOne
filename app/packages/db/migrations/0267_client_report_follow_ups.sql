-- 0267 · Follow-ups on the client dashboards (Elise, 2026-12-25).
--
-- The times a client had to come back to us for an update, a quote, an invoice…
-- The escalation bot decides them; OBI keeps a copy (services/reportFollowUps.ts)
-- and only ever reads. asks_us false = corrected since: kept, never counted.
-- wo_number is Ecotrak's, null when the message names none. No FK, so the
-- seed's TRUNCATEs leave it alone.
CREATE TABLE client_report_follow_up (
  report      text        NOT NULL,
  id          text        NOT NULL,
  asked_at    timestamptz NOT NULL,
  channel     text        NOT NULL,
  wo_number   text,
  asks_us     boolean     NOT NULL,
  ask_kind    text,
  summary     text,
  author      text,
  updated_at  timestamptz NOT NULL,
  PRIMARY KEY (report, id)
);
