-- 0167 · A password for a person who has no Byblos Vista account (Elise,
-- 2026-11-30). A super admin sets it from Admin › Users (Set password); the
-- person signs in with their name or email and that password on the sign-in
-- page's password form, and changes it from their account menu.
--
-- Only a scrypt hash is stored (apps/api/src/lib/passwordHash.ts), never the
-- password. NULL = no password: the person signs in with Microsoft only, as
-- everyone did before. Setting, changing or removing it ends the person's
-- other sessions (services/passwordAccounts.ts).

ALTER TABLE principal
  ADD COLUMN IF NOT EXISTS password_hash   text,
  ADD COLUMN IF NOT EXISTS password_set_at timestamptz;
