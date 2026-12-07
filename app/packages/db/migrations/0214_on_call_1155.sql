-- 0214 · On call starts at 11:55 PM Lebanon time on the calendar's date and
-- ends at 3 PM the next day (Elise, 2026-12-07); a Saturday or Sunday shift
-- runs from Friday 11:55 PM to Monday 3 PM (that part is code: onCall.ts).
-- The saved setting moves only while it still holds the old default
-- (12 AM → 3 PM); a time somebody chose since is left alone.
UPDATE on_call_setting
   SET value = value || '{"start_hour": 23, "start_minute": 55}'::jsonb,
       updated_at = now()
 WHERE key = 'config'
   AND COALESCE((value ->> 'start_hour')::int, 0) = 0
   AND COALESCE((value ->> 'start_minute')::int, 0) = 0
   AND COALESCE((value ->> 'end_hour')::int, 15) = 15;
