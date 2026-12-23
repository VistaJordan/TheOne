-- 0256 · The Green Thumb dashboard (/green-thumb), Elise 2026-12-23.
--
-- client_report_wo: one row per Ecotrak work order of a reported client, kept
-- from the moment Ecotrak first shows it to us (before anyone accepts it, and
-- after Ecotrak stops showing it). The whole answer and the whole history are
-- kept, so a later metric is a new calculation, not a new read. It is not a
-- work order: nothing in OBI's lists reads it. No FK, so the seed's TRUNCATEs
-- leave it alone.
CREATE TABLE client_report_wo (
  report           text        NOT NULL,
  external_id      text        NOT NULL,
  status           text        NOT NULL,
  assigned_at      timestamptz,
  accepted_at      timestamptz,
  completed_at     timestamptz,
  place            text,
  city             text,
  state            text,
  zip              text,
  trade            text,
  priority         text,
  problem          text,
  -- The proposal's total on Ecotrak, and how it ended (shared reportProposal).
  quote            numeric(12,2),
  proposal         text,
  payload          jsonb       NOT NULL,
  payload_hash     text        NOT NULL,
  history          jsonb,
  -- The payload changed since the history was last read.
  history_due      boolean     NOT NULL DEFAULT true,
  checked_at       timestamptz NOT NULL DEFAULT now(),
  first_seen_at    timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  -- Ecotrak answered "not found": no longer ours. The row stays.
  gone_at          timestamptz,
  PRIMARY KEY (report, external_id)
);

-- client_report_clickup: what each ClickUp task of those work orders says about
-- money. Kept by the ClickUp monitor's own reads (services/clientReport.ts).
CREATE TABLE client_report_clickup (
  cu_task_id   text        PRIMARY KEY,
  report       text        NOT NULL,
  external_id  text        NOT NULL,
  status       text,
  cost         numeric(12,2),
  invoiced     numeric(12,2),
  read_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_report_clickup_wo_idx ON client_report_clickup (report, external_id);

-- client_report_access: who may open a report. Named people only: a role, a
-- per-person Adjust and the super admin flag do NOT open it.
CREATE TABLE client_report_access (
  report       text        NOT NULL,
  principal_id uuid        NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (report, principal_id)
);

-- Elise, Jordan, Ashley Reitzer, Michael, Bernard, Steven, Peter. A name that fits no
-- account, or more than one, is skipped with a NOTICE: never guessed.
DO $$
DECLARE
  who text;
  ids uuid[];
BEGIN
  FOREACH who IN ARRAY ARRAY['Elise%', 'Jordan Brown', 'Ashley Reitzer', 'Michael Khoury', 'Bernard Khoury', 'Steven Khoury', 'Peter Hope'] LOOP
    SELECT array_agg(id) INTO ids FROM principal
     WHERE kind = 'human' AND status <> 'disabled' AND display_name ILIKE who
       AND COALESCE(email, '') NOT LIKE 'test+%';
    IF COALESCE(array_length(ids, 1), 0) = 1 THEN
      INSERT INTO client_report_access (report, principal_id) VALUES ('green-thumb', ids[1]) ON CONFLICT DO NOTHING;
    ELSE
      RAISE NOTICE '0256: % matches % accounts, not given access', who, COALESCE(array_length(ids, 1), 0);
    END IF;
  END LOOP;
END $$;
