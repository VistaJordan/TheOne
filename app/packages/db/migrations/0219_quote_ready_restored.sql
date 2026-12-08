-- 0219 · The status is "Quote Ready" again (Elise, 2026-12-08).
--
-- 0215 renamed the work-order status "Quote Ready" to "Waiting for
-- Correction" by mistake: what Elise asked for was the name of a SECTION of
-- the Approvals page (the quotes above the NTE with nobody on site), not the
-- status. This puts back the status name and everything 0215 rewrote; the
-- Approvals section is renamed in the code (ApprovalsPage.tsx SECTION_LABEL).
-- Apply right before the deploy that carries it goes live: the code matches
-- statuses by name. seed.ts reads the name from clickup-data.json — KEEP IN
-- STEP.

UPDATE status SET name = 'Quote Ready' WHERE name = 'Waiting for Correction';

-- Saved filters, cards and rules name the status as text.
CREATE FUNCTION pg_temp.p219(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT replace(j::text, '"Waiting for Correction"', '"Quote Ready"')::jsonb
$$;

UPDATE saved_view       SET filters    = pg_temp.p219(filters)    WHERE filters::text    LIKE '%"Waiting for Correction"%';
UPDATE user_pref        SET value      = pg_temp.p219(value)      WHERE value::text      LIKE '%"Waiting for Correction"%';
UPDATE dashboard_widget SET config     = pg_temp.p219(config)     WHERE config::text     LIKE '%"Waiting for Correction"%';
UPDATE client_update    SET filters    = pg_temp.p219(filters)    WHERE filters::text    LIKE '%"Waiting for Correction"%';
UPDATE automation       SET trigger    = pg_temp.p219(trigger)    WHERE trigger::text    LIKE '%"Waiting for Correction"%';
UPDATE automation       SET conditions = pg_temp.p219(conditions) WHERE conditions::text LIKE '%"Waiting for Correction"%';
UPDATE automation       SET actions    = pg_temp.p219(actions)    WHERE actions::text    LIKE '%"Waiting for Correction"%';

-- Requests waiting for a manager name where they go.
UPDATE approval_task
   SET detail = replace(detail::text, '"Waiting for Correction"', '"Quote Ready"')::jsonb,
       title  = replace(title, 'Waiting for Correction', 'Quote Ready')
 WHERE status = 'open' AND (detail::text LIKE '%"Waiting for Correction"%' OR title LIKE '%Waiting for Correction%');
