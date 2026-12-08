-- 0207 · OBI runs on US Eastern time everywhere (Elise, 2026-12-04).
--
-- 1. The database's own clock: CURRENT_DATE, now()::date and day grouping are
--    the Eastern day for every new connection.
-- 2. Times stored without a zone ('2026-12-04T15:00') were written by the
--    system in Central and are now read as Eastern, so those move to the same
--    moment on an Eastern clock. A time a person typed keeps what they typed.
--    Same moment, or same text: not an edit, so no audit rows (an audit row
--    would also wake the ClickUp sync for every work order).
-- 3. ClickUp: the moment a kept time names moves by an hour, so what the sync
--    remembers having sent moves with it and nothing is sent again.
-- The seed needs no twin: it stores days.

DO $$ BEGIN
  EXECUTE format('ALTER DATABASE %I SET timezone = %L', current_database(), 'America/New_York');
END $$;

CREATE TEMP TABLE et_time ON COMMIT DROP AS
SELECT s.task_id, s.key, s.old, s.moved,
       -- Due Date is a day (0195): a move past midnight would change it.
       (s.typed OR (s.is_day AND left(s.moved, 10) <> left(s.old, 10))) AS keep,
       (extract(epoch FROM s.old::timestamp AT TIME ZONE 'America/Chicago') * 1000)::bigint AS old_ms,
       (extract(epoch FROM s.old::timestamp AT TIME ZONE 'America/New_York') * 1000)::bigint AS new_ms
  FROM (
    SELECT t.id AS task_id, f.key, f.type::text = 'date' AS is_day, v.old,
           to_char((v.old::timestamp AT TIME ZONE 'America/Chicago') AT TIME ZONE 'America/New_York',
                   CASE WHEN length(v.old) > 16 THEN 'YYYY-MM-DD"T"HH24:MI:SS' ELSE 'YYYY-MM-DD"T"HH24:MI' END) AS moved,
           COALESCE(a.typed, false) AS typed
      FROM task t
      JOIN field_def f ON f.type::text = 'datetime' OR f.key = 'Due Date'
      CROSS JOIN LATERAL (
        -- The CASE keeps anything that is not a real time away from the casts.
        SELECT CASE WHEN t.fields->>f.key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(:[0-9]{2})?$'
                     AND t.fields->>f.key !~ '[T ]00:00(:00)?$'
                     AND pg_input_is_valid(t.fields->>f.key, 'timestamp')
                    THEN t.fields->>f.key END AS old
        OFFSET 0
      ) v
      LEFT JOIN LATERAL (
        SELECT p.kind::text = 'human' AND COALESCE(l.after->>'via', 'bulk') = 'bulk' AS typed
          FROM activity_log l LEFT JOIN principal p ON p.id = l.actor_principal_id
         WHERE l.entity_type = 'task' AND l.entity_id = t.id::text AND l.field = 'fields.' || f.key
         ORDER BY l.id DESC LIMIT 1
      ) a ON true
     WHERE v.old IS NOT NULL
  ) s;

UPDATE task t
   SET fields = t.fields || m.bag,
       date_received = CASE WHEN m.received_old = t.date_received THEN m.received_new ELSE t.date_received END
  FROM (SELECT task_id, jsonb_object_agg(key, moved) AS bag,
               max(left(old, 10)) FILTER (WHERE key = 'Date-Time Received')::date AS received_old,
               max(left(moved, 10)) FILTER (WHERE key = 'Date-Time Received')::date AS received_new
          FROM et_time WHERE NOT keep GROUP BY task_id) m
 WHERE t.id = m.task_id;

-- Received on saved with its zone: the day column had taken the UTC day.
UPDATE task t
   SET date_received = ((t.fields->>'Date-Time Received')::timestamptz AT TIME ZONE 'America/New_York')::date
 WHERE CASE WHEN t.fields->>'Date-Time Received' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}.*Z$'
             AND pg_input_is_valid(t.fields->>'Date-Time Received', 'timestamptz')
            THEN t.date_received = left(t.fields->>'Date-Time Received', 10)::date
             AND t.date_received <> ((t.fields->>'Date-Time Received')::timestamptz AT TIME ZONE 'America/New_York')::date
            ELSE false END;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT task_id, old_ms, new_ms FROM et_time WHERE keep ORDER BY task_id, old_ms LOOP
    UPDATE clickup_link
       SET pushed = replace(pushed::text, r.old_ms::text, r.new_ms::text)::jsonb,
           baseline = replace(baseline::text, r.old_ms::text, r.new_ms::text)::jsonb
     WHERE task_id = r.task_id;
    -- The monitor: ClickUp still shows the old moment; not a new alert.
    UPDATE clickup_field_check
       SET alerted_norm = to_char(to_timestamp(r.new_ms / 1000) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI')
     WHERE task_id = r.task_id
       AND expected_norm = to_char(to_timestamp(r.old_ms / 1000) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI');
  END LOOP;
END $$;

-- The ClickUp sync and its monitor wait for this row (services/clickup.ts).
INSERT INTO app_meta (key, value) VALUES ('eastern_time', jsonb_build_object('at', now()))
ON CONFLICT (key) DO NOTHING;
