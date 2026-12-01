-- 0180 · Email intake: SeamGo (Elise, 2026-12-01). A sixth source beside
-- 0171's five: emails from alerts@seamgofm.com labelled Entramos in
-- contact@seamlessfm.com (Sun Holdings, Riser Fitness, Portland Leather — the
-- n8n "Entramos - SFM - SeamGo" workflow). Its switch is the integration key
-- email_intake_seamgo, OFF until turned on (no row is inserted here). Only the
-- list of sources a settings row may name changes.

ALTER TABLE email_intake_setting DROP CONSTRAINT IF EXISTS email_intake_setting_source_check;
ALTER TABLE email_intake_setting
  ADD CONSTRAINT email_intake_setting_source_check
  CHECK (source IN ('seven_eleven', 'servicechannel', 'openwrench', 'trulieve', 'corrigo', 'seamgo'));
