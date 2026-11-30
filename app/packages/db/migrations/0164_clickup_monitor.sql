-- 0164 · ClickUp sync monitor (Elise, 2026-11-30).
--
-- Did every value OBI holds for a field mapped to ClickUp actually reach the
-- ClickUp task? The monitor (services/clickupMonitor.ts) reads the ClickUp
-- tasks back and keeps, per work order and per mapped field, what OBI holds,
-- what ClickUp holds and whether they agree. Scope: work orders created in
-- the last month, plus every work order still open (status group not done /
-- closed), created since the sync was first switched on.
--
-- `clickup_field_check` is meant to be read in the database as well as on
-- the page (Admin › Integrations › ClickUp sync monitor): one row per
-- (work order, ClickUp target), plus one '__task' row per work order that
-- says whether it has a ClickUp task at all.
--
-- When a row stays wrong longer than `alert_after_minutes`, one message goes
-- to the Teams channel whose incoming-webhook link is pasted on the page.
--
-- No FK to principal; the seed truncates task … CASCADE, which empties the
-- checks with it. Settings and the alert log are not truncated by the seed.

CREATE TABLE clickup_field_check (
  task_id          uuid NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  -- 'name' | 'status' | 'description' | 'priority' | 'assignees' |
  -- 'due_date' | 'start_date' | 'cf:<ClickUp field id>' | '__task'
  target_key       text NOT NULL,
  wo_number        text NOT NULL,
  clickup_task_id  text,
  -- Our field ('status', 'fields.Assignee', …) and its label; the ClickUp
  -- field it goes to.
  source           text,
  label            text NOT NULL,
  cu_field_name    text,
  -- What OBI holds, as written in OBI.
  obi_value        text,
  -- What ClickUp should hold, and what it holds, both in one comparable form.
  expected_norm    text,
  clickup_norm     text,
  -- What ClickUp holds, as ClickUp shows it (option name, people, date …).
  clickup_value    text,
  -- ok · waiting · not_sent · refused · differs · not_read · no_task · held
  state            text NOT NULL,
  detail           text,
  -- When this row first went wrong with the value it holds now (null = ok).
  problem_since    timestamptz,
  -- The expected value the last Teams alert was about (one alert per value).
  alerted_norm     text,
  alerted_at       timestamptz,
  clickup_read_at  timestamptz,
  checked_at       timestamptz NOT NULL DEFAULT now(),
  -- Set when the field map changes: the work order is checked again.
  recheck          boolean NOT NULL DEFAULT false,
  PRIMARY KEY (task_id, target_key),
  CONSTRAINT clickup_field_check_state_check
    CHECK (state IN ('ok','waiting','not_sent','refused','differs','not_read','no_task','held'))
);
CREATE INDEX clickup_field_check_state_idx ON clickup_field_check(state) WHERE state <> 'ok';
CREATE INDEX clickup_field_check_cu_idx ON clickup_field_check(clickup_task_id);

CREATE TABLE clickup_monitor_setting (
  id                   int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- The Teams channel's incoming webhook (Workflows or connector) link.
  teams_webhook_url    text,
  alert_after_minutes  int NOT NULL DEFAULT 15 CHECK (alert_after_minutes BETWEEN 5 AND 1440),
  -- Also alert when OBI sent the value but ClickUp shows something else.
  alert_differs        boolean NOT NULL DEFAULT true,
  -- Tasks updated in ClickUp after this (epoch ms) have not been read yet.
  cu_updated_cursor_ms bigint,
  -- activity_log rows past this have not been looked at yet.
  obi_cursor_log_id    bigint NOT NULL DEFAULT 0,
  -- The field map the checks were made against.
  map_sig              text,
  -- Paging through ClickUp: the page reached under the cursor, and the
  -- newest change seen in this pass (the next cursor).
  cu_page              int NOT NULL DEFAULT 0,
  cu_pass_max_ms       bigint,
  lease_until          timestamptz,
  last_check_at        timestamptz,
  last_check_note      text,
  updated_by           uuid,
  updated_at           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO clickup_monitor_setting (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE clickup_monitor_alert (
  id         bigserial PRIMARY KEY,
  sent_at    timestamptz NOT NULL DEFAULT now(),
  kind       text NOT NULL DEFAULT 'alert' CHECK (kind IN ('alert','test')),
  status     text NOT NULL CHECK (status IN ('sent','failed')),
  wo_count   int NOT NULL DEFAULT 0,
  row_count  int NOT NULL DEFAULT 0,
  error      text,
  -- The lines the message carried.
  lines      jsonb NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX clickup_monitor_alert_sent_idx ON clickup_monitor_alert(sent_at DESC);
