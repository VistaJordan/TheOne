-- 0280 · AI usage › By client (Elise, 2026-12-30: "we should include
-- everything").
--
-- Each use keeps the name of the client it was about: the client of a Client
-- Alerts summary, else the client of its work order (a quote draft, an
-- improved message). A name, not a link, so the figure stays when a work order
-- is deleted. NULL = about no one client (the assistant, Komobi), or not known
-- (Client Alerts summaries written before today, which kept no client).

ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS client_name text;

UPDATE ai_usage u SET client_name = btrim(t.client)
  FROM task t
 WHERE t.id = u.task_id AND u.client_name IS NULL AND btrim(COALESCE(t.client, '')) <> '';
