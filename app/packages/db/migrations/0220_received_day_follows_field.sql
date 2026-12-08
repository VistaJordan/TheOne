-- 0220 · "Date received" is the day of Date-Time Received, always (Elise, 2026-12-08).
--
-- The work order's received moment lives in ONE place: the Date-Time Received
-- field (task.fields). task.date_received is the day of it, kept by the
-- database so nothing can set the two apart. Dashboards, their period, sorts
-- and filters read the column; before this, the CSV import, bulk edit, the
-- Ecotrak refresh and a field saved as a UTC stamp ("…Z", read on a GMT
-- session) each wrote the column their own way, and 479 work orders had a
-- received time with no day (the OBI card showed 48 for 30 November, not 82).
--
-- The rule, on every INSERT and every UPDATE of fields / date_received:
--   the field holds a readable date → the column is its day in Eastern time
--   (a stamp with a zone is converted; a wall time or a bare date is its own
--   day); the field is cleared → so is the column; the field is empty or
--   unreadable and was before → the column is left as written (the Ecotrak
--   sync's day on a work order nobody filled in).
--
-- Filled here: ONLY the live work orders whose field says 30 November 2026
-- (Elise: check that day first). Every other row takes its day the next time
-- it is saved, or from a later migration.

CREATE OR REPLACE FUNCTION obi_received_day(v text) RETURNS date
LANGUAGE plpgsql STABLE AS $$
DECLARE s text := btrim(COALESCE(v, ''));
BEGIN
  IF s ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$' THEN
    RETURN (s::timestamptz AT TIME ZONE 'America/New_York')::date;
  ELSIF s ~ '^\d{4}-\d{2}-\d{2}' THEN
    RETURN left(s, 10)::date;
  END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN
  RETURN NULL; -- 2026-02-30 and the like: not a day
END;
$$;

CREATE OR REPLACE FUNCTION task_received_day() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE d date := obi_received_day(NEW.fields->>'Date-Time Received');
BEGIN
  IF d IS NOT NULL THEN
    NEW.date_received := d;
  ELSIF TG_OP = 'UPDATE'
    AND obi_received_day(OLD.fields->>'Date-Time Received') IS NOT NULL
    AND NEW.date_received IS NOT DISTINCT FROM OLD.date_received THEN
    NEW.date_received := NULL; -- the field was cleared: so is its day
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS task_received_day ON task;
CREATE TRIGGER task_received_day
  BEFORE INSERT OR UPDATE OF fields, date_received ON task
  FOR EACH ROW EXECUTE FUNCTION task_received_day();

-- 30 November 2026 only (the trigger sets the day).
UPDATE task
   SET date_received = obi_received_day(fields->>'Date-Time Received')
 WHERE deleted_at IS NULL
   AND obi_received_day(fields->>'Date-Time Received') = DATE '2026-11-30'
   AND date_received IS DISTINCT FROM DATE '2026-11-30';
