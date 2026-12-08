-- 0212 · Teams (Elise, 2026-12-04): people are connected as they sign in with
-- Microsoft, and a group takes one company's messages at certain hours.

-- Someone who turned their own messages off stays off at the next sign-in.
ALTER TABLE teams_connection ADD COLUMN IF NOT EXISTS paused boolean NOT NULL DEFAULT false;

-- entity NULL = every company; hours NULL = all day (Lebanon time, 16 to 1 runs
-- past midnight). people = a test group: their messages go there and nowhere
-- else while it is on, and nobody else's do.
ALTER TABLE teams_group ADD COLUMN IF NOT EXISTS entity text;
ALTER TABLE teams_group ADD COLUMN IF NOT EXISTS from_hour smallint CHECK (from_hour BETWEEN 0 AND 23);
ALTER TABLE teams_group ADD COLUMN IF NOT EXISTS to_hour smallint CHECK (to_hour BETWEEN 0 AND 23);
ALTER TABLE teams_group ADD COLUMN IF NOT EXISTS people uuid[] NOT NULL DEFAULT '{}';

UPDATE teams_group
   SET people = ARRAY(SELECT id FROM principal WHERE lower(email) IN ('eliseam@byblosvista.com', 'jordan@byblosvista.com'))
 WHERE chat_id = '19:7660388e5fda487eb5eff3cdb1c6f0b9@thread.v2';
