-- 0230 · a dashboard emailed on a schedule, and two new card kinds (Elise,
-- 2026-12-10).
--
-- One row per schedule: which board, who set it up (the email is that
-- person's own view of the board, counted with their own scope, like a Client
-- Update is built as its owner), who it goes to, when (the Client Updates
-- schedule shape, America/New_York) and what happened last time. The hourly
-- client-updates cron sends the due ones, claiming each row by moving
-- next_run_at first so two runs never send twice.
--
-- seed.ts truncates principal CASCADE, which empties this table too: a
-- schedule is a person's, and so is its sample data.

CREATE TABLE IF NOT EXISTS dashboard_email (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dashboard_id  uuid NOT NULL REFERENCES dashboard(id) ON DELETE CASCADE,
  created_by    uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  recipients    text[] NOT NULL DEFAULT '{}',
  subject       text,
  schedule      jsonb NOT NULL,
  next_run_at   timestamptz,
  last_sent_at  timestamptz,
  last_status   text CHECK (last_status IN ('sent', 'failed')),
  last_error    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS dashboard_email_dashboard_idx ON dashboard_email (dashboard_id);
CREATE INDEX IF NOT EXISTS dashboard_email_due_idx ON dashboard_email (next_run_at) WHERE next_run_at IS NOT NULL;

-- A card may be a matrix (rows × columns with totals) or bars with a line
-- (two measures). Keep in step with WIDGET_KINDS (packages/shared/src/dashboards.ts).
ALTER TABLE dashboard_widget DROP CONSTRAINT IF EXISTS dashboard_widget_kind_check;
ALTER TABLE dashboard_widget ADD CONSTRAINT dashboard_widget_kind_check
  CHECK (kind IN ('number', 'bar', 'stacked', 'donut', 'table', 'line', 'matrix', 'combo', 'gauge', 'live', 'narrative', 'image', 'link'));
