-- 0249: each person's own pop-up sound (Elise, 2026-12-20).
--
-- Settings › Pop-up notifications › Sound offers "My sound" beside the
-- built-in ones: one short MP3 or WAV per person (1 MB at most), kept with
-- their account so it plays on any computer they sign in on. The file is
-- read back through GET /api/popups/sound by its owner only. A new upload
-- replaces the old one; deleting the person deletes it.

CREATE TABLE IF NOT EXISTS popup_sound (
  principal_id uuid PRIMARY KEY REFERENCES principal(id) ON DELETE CASCADE,
  file_name    text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('audio/mpeg', 'audio/wav')),
  bytes        bytea NOT NULL,
  byte_size    integer NOT NULL CHECK (byte_size > 0 AND byte_size <= 1048576),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
