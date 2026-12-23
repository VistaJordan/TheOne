-- 0258 · The AI connector (Elise, 2026-12-23): Claude, ChatGPT and other MCP
-- apps read OBI as the person who connected them. READ ONLY.
--
-- Nobody may connect until a super admin turns it on for them in Admin ›
-- Users (ai_access), where the areas they may read through it are ticked too.
-- Those areas only narrow what the person's own role already shows.
--
-- Codes and tokens are kept as SHA-256 hashes only.

CREATE TABLE IF NOT EXISTS ai_access (
  principal_id uuid PRIMARY KEY REFERENCES principal(id) ON DELETE CASCADE,
  enabled      boolean     NOT NULL DEFAULT false,
  areas        text[]      NOT NULL DEFAULT '{}',
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- One row per app a person connected.
CREATE TABLE IF NOT EXISTS ai_connection (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  principal_id uuid        NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  platform     text        NOT NULL,
  client_id    text        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
CREATE INDEX IF NOT EXISTS ai_connection_live ON ai_connection (principal_id) WHERE revoked_at IS NULL;

-- The one-time code between "Allow" and the app's first token.
CREATE TABLE IF NOT EXISTS ai_auth_code (
  code_hash      text PRIMARY KEY,
  principal_id   uuid        NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  platform       text        NOT NULL,
  client_id      text        NOT NULL,
  redirect_uri   text        NOT NULL,
  code_challenge text        NOT NULL,
  expires_at     timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_token (
  token_hash    text PRIMARY KEY,
  connection_id uuid        NOT NULL REFERENCES ai_connection(id) ON DELETE CASCADE,
  kind          text        NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at    timestamptz NOT NULL,
  -- A refresh token already exchanged. Seen again later = stolen or replayed.
  rotated_at    timestamptz
);
CREATE INDEX IF NOT EXISTS ai_token_connection ON ai_token (connection_id);

-- What was looked up, by whom, through which app (and the daily count).
CREATE TABLE IF NOT EXISTS ai_use (
  id            bigserial PRIMARY KEY,
  principal_id  uuid        NOT NULL,
  connection_id uuid,
  tool          text        NOT NULL,
  summary       text        NOT NULL,
  ok            boolean     NOT NULL,
  -- NULL while it is still running.
  ms            integer,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_use_person ON ai_use (principal_id, created_at DESC);
