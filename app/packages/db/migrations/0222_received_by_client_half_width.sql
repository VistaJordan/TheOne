-- 0222 · Main Dashboard: "Received by day, by client" goes back to half width
-- (Elise, 2026-12-08, undoing 0221's width) and still names every client:
-- `stack_all` gives it up to 24 named clients, each its own colour, in a
-- taller chart; the rest fold into Other. mainDashboard.ts says the same for a
-- new database. A person's own copy of the card (My view) is theirs.
UPDATE dashboard_widget w
   SET width = 'half',
       config = w.config || '{"stack_all": true}'::jsonb
  FROM dashboard d
 WHERE d.id = w.dashboard_id
   AND d.system_key = 'main'
   AND w.label = 'Received by day, by client'
   AND w.kind = 'stacked';
