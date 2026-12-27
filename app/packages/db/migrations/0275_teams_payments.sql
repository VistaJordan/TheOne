-- 0275 · Payment requests read from the team's Teams group (Elise, 2026-12-27).
-- Requested in Yoda through the PPR link, posted in Teams, answered there with
-- reactions; the payment itself is still filed from ClickUp (0169). A row here
-- is for information: it is never paid, approved or added to the Cost in OBI.
-- No phone and no bank numbers.
CREATE TABLE teams_payment (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id            text NOT NULL,
  message_id         text NOT NULL,
  posted_at          timestamptz NOT NULL,
  posted_by          text,
  task_id            uuid REFERENCES task(id) ON DELETE CASCADE,
  recipient          text,
  method             text,
  purpose            text,
  amount             numeric(12,2),
  reference          text,
  note               text,
  status             text NOT NULL DEFAULT 'requested'
                       CHECK (status IN ('requested', 'pending', 'approved', 'refused', 'paid_outside')),
  -- Why it is on no work order (NULL = it is on one).
  problem            text,
  -- The payment ClickUp filed for it, once Yoda paid it.
  payment_request_id uuid UNIQUE REFERENCES payment_request(id) ON DELETE SET NULL,
  in_cost_at         timestamptz,
  in_cost_by         uuid,
  -- The message was deleted in Teams.
  deleted_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chat_id, message_id)
);
CREATE INDEX teams_payment_task_idx ON teams_payment (task_id, posted_at DESC);
CREATE INDEX teams_payment_open_idx ON teams_payment (posted_at) WHERE payment_request_id IS NULL AND deleted_at IS NULL;

-- The group that is read, and where the reading stands. One row: Seamless.
CREATE TABLE teams_payment_setting (
  id             text PRIMARY KEY DEFAULT 'config' CHECK (id = 'config'),
  group_name     text NOT NULL,
  chat_id        text NOT NULL,
  -- Requests posted before this are never read (set on the first run).
  started_at     timestamptz,
  -- Everything changed up to here has been read.
  read_up_to     timestamptz,
  run_started_at timestamptz,
  last_run_at    timestamptz,
  last_run_ok    boolean,
  last_run_note  text
);
INSERT INTO teams_payment_setting (group_name, chat_id)
VALUES ('Seamless payment requests', '19:0d6b13d7f8e74e50934e8903d6df4eb7@thread.v2');
