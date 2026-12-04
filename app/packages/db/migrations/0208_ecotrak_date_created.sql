-- 0208 · Date Created on Ecotrak work orders was stored in UTC, and 0207 read
-- it as Central and added an hour. It takes the Eastern time of Ecotrak's own
-- creation date. Only a value that is exactly the UTC time, or that plus 0207's
-- hour, is touched: a date a person typed stays. No audit rows, as in 0207.

WITH src AS (
  SELECT l.task_id, e.at
    FROM cmms_wo_link l
    JOIN LATERAL (
      SELECT CASE WHEN pg_input_is_valid(v.raw, 'timestamptz') THEN v.raw::timestamptz END AS at
        FROM (SELECT (x.payload->>'date_created')
                     || CASE WHEN x.payload->>'date_created' ~ '(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN '' ELSE 'Z' END AS raw
                FROM cmms_event_raw x
               WHERE x.connection_id = l.connection_id AND x.external_id = l.external_id
                 AND x.payload->>'date_created' IS NOT NULL
               ORDER BY x.id DESC LIMIT 1) v
    ) e ON e.at IS NOT NULL
)
UPDATE task t
   SET fields = t.fields || jsonb_build_object('Date Created',
         to_char(src.at AT TIME ZONE 'America/New_York', 'YYYY-MM-DD"T"HH24:MI'))
  FROM src
 WHERE t.id = src.task_id
   AND t.fields->>'Date Created' IN (
         to_char(src.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'),
         to_char(src.at AT TIME ZONE 'UTC' + interval '1 hour', 'YYYY-MM-DD"T"HH24:MI'));
