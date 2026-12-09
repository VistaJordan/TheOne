-- 0224 · the Sales board counts only work orders received (Elise, 2026-12-09)
--
-- "For sales, the dashboard should only be the work orders received per day or
-- month per client, their clients, excluding the cancelled ones." The board's
-- cards are SALES_WIDGETS in packages/shared/src/dashboards.ts; a shipped board
-- is inserted once by ensureSystemDashboards and never rewritten, so this puts
-- the same cards on the board already on file. A database where the board does
-- not exist yet gets them from the code on its first read.
--
-- Which clients a salesperson's cards count is their work-order scope: the new
-- "Only their clients" tick under Roles › Work orders › Which work orders (or
-- Adjust) with the entities ticked beside it. No grant changes here.

DELETE FROM dashboard_widget
 WHERE dashboard_id IN (SELECT id FROM dashboard WHERE system_key = 'sales');

INSERT INTO dashboard_widget (dashboard_id, kind, label, config, width, position)
SELECT d.id, w.kind, w.label, w.config::jsonb, w.width, w.position
  FROM dashboard d
 CROSS JOIN (VALUES
   ('number', 'Work orders received', '{"metric":"count","filters":{"match":"all","rules":[{"field":"status_group","op":"not_in","value":["closed"]}]}}', 'quarter', 0),
   ('stacked', 'Received per day, by client', '{"metric":"count","time_field":"date_received","bucket":"day","stack_field":"client","stack_all":true,"average_line":true,"filters":{"match":"all","rules":[{"field":"status_group","op":"not_in","value":["closed"]}]},"limit":31}', 'full', 1),
   ('stacked', 'Received per month, by client', '{"metric":"count","time_field":"date_received","bucket":"month","stack_field":"client","stack_all":true,"average_line":true,"filters":{"match":"all","rules":[{"field":"status_group","op":"not_in","value":["closed"]}]},"limit":12}', 'full', 2),
   ('bar', 'Received by client', '{"metric":"count","group_field":"client","filters":{"match":"all","rules":[{"field":"status_group","op":"not_in","value":["closed"]}]},"limit":30}', 'full', 3)
 ) AS w(kind, label, config, width, position)
 WHERE d.system_key = 'sales';

UPDATE dashboard
   SET description = 'Work orders received for your clients, per day and per month, cancelled ones left out.'
 WHERE system_key = 'sales';
