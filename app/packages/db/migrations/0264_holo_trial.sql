-- 0264 · Holo's trial (Elise, 2026-12-25): the people who see Holo before it
-- is shown to everyone. Only that: they are not on the Innovation Team and do
-- not read the inbox. Picked by a super admin in Admin › Innovation inbox ›
-- Who sees Holo.
CREATE TABLE IF NOT EXISTS holo_trial (
  principal_id uuid PRIMARY KEY REFERENCES principal(id) ON DELETE CASCADE,
  added_by     uuid,
  created_at   timestamptz NOT NULL DEFAULT now()
);
