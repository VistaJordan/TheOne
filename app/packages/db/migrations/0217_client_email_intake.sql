-- 0217 · Elise, 2026-12-08. A new client for the email intake ("Entramos")
-- is set up on its own record: ServiceChannel, Corrigo and SeamGo send every
-- client the same email, so the only thing that changes is how the email
-- names the client. Clients › Edit › Work orders by email holds it:
--
--   email_intake_source  servicechannel | corrigo | seamgo
--   email_intake_match   ServiceChannel: the customer name in the subject;
--                        Corrigo: the name after "received from";
--                        SeamGo: the work order number's prefix (SUN).
--
-- The intake reads these only where its built-in table (the clients it knew
-- before) finds nothing, so nothing on file changes. A work order filed this
-- way is filed under the client, so its SharePoint folder and ClickUp name
-- (0216) follow. One client per source and name. The seed truncates no
-- client row: no seed twin.

ALTER TABLE client ADD COLUMN IF NOT EXISTS email_intake_source text;
ALTER TABLE client ADD COLUMN IF NOT EXISTS email_intake_match text;

ALTER TABLE client DROP CONSTRAINT IF EXISTS client_email_intake_source_check;
ALTER TABLE client ADD CONSTRAINT client_email_intake_source_check
  CHECK (email_intake_source IS NULL OR email_intake_source IN ('servicechannel', 'corrigo', 'seamgo'));

CREATE UNIQUE INDEX IF NOT EXISTS client_email_intake_match_uq
  ON client (email_intake_source, lower(btrim(email_intake_match)))
  WHERE deleted_at IS NULL AND email_intake_source IS NOT NULL AND NULLIF(btrim(email_intake_match), '') IS NOT NULL;
