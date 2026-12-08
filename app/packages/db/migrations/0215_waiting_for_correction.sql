-- 0215 · "Quote Ready" is renamed "Waiting for Correction" (Elise, 2026-12-08).
--
-- Same status, same place, same rules: only the name changes. ClickUp keeps
-- its own "quote ready" (clickupValues.ts CLICKUP_STATUS_ALIASES maps it).
-- Apply right before the deploy that carries it goes live: the code matches
-- statuses by name. seed.ts reads the new name from clickup-data.json — KEEP
-- IN STEP.

UPDATE status SET name = 'Waiting for Correction' WHERE name = 'Quote Ready';

-- Saved filters, cards and rules name the status as text.
CREATE FUNCTION pg_temp.p215(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT replace(j::text, '"Quote Ready"', '"Waiting for Correction"')::jsonb
$$;

UPDATE saved_view       SET filters    = pg_temp.p215(filters)    WHERE filters::text    LIKE '%"Quote Ready"%';
UPDATE user_pref        SET value      = pg_temp.p215(value)      WHERE value::text      LIKE '%"Quote Ready"%';
UPDATE dashboard_widget SET config     = pg_temp.p215(config)     WHERE config::text     LIKE '%"Quote Ready"%';
UPDATE client_update    SET filters    = pg_temp.p215(filters)    WHERE filters::text    LIKE '%"Quote Ready"%';
UPDATE automation       SET trigger    = pg_temp.p215(trigger)    WHERE trigger::text    LIKE '%"Quote Ready"%';
UPDATE automation       SET conditions = pg_temp.p215(conditions) WHERE conditions::text LIKE '%"Quote Ready"%';
UPDATE automation       SET actions    = pg_temp.p215(actions)    WHERE actions::text    LIKE '%"Quote Ready"%';

-- Requests waiting for a manager name where they go.
UPDATE approval_task
   SET detail = replace(detail::text, '"Quote Ready"', '"Waiting for Correction"')::jsonb,
       title  = replace(title, 'Quote Ready', 'Waiting for Correction')
 WHERE status = 'open' AND (detail::text LIKE '%"Quote Ready"%' OR title LIKE '%Quote Ready%');
