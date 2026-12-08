-- 0209 · OBI updates (Elise, 2026-12-04). What changed in OBI, told to the
-- people who use it: a popup each person closes with OK, and the OBI updates
-- section of Notifications, where every update can be read again.
--
-- app_update has no FK to principal (the seed truncates principal … CASCADE
-- and the posted updates should survive a re-seed); app_update_seen is a
-- person's own OK, so it goes with the person.

CREATE TABLE IF NOT EXISTS app_update (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title      text NOT NULL,
  body       text NOT NULL,
  -- Role codes it is for; empty = everyone.
  roles      text[] NOT NULL DEFAULT '{}',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);

CREATE TABLE IF NOT EXISTS app_update_seen (
  update_id    uuid NOT NULL REFERENCES app_update(id) ON DELETE CASCADE,
  principal_id uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  seen_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (update_id, principal_id)
);
