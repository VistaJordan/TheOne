-- 0221 · Main Dashboard: "Received by day, by client" takes the whole width
-- (Elise, 2026-12-08). A full-width stacked card names up to 24 clients
-- (stackSeriesMax); the rest fold into Other. The shipped definition in
-- packages/shared/src/mainDashboard.ts says the same for a new database.
-- A person's own copy of the card (Edit in My view) keeps the width they chose.
UPDATE dashboard_widget w
   SET width = 'full'
  FROM dashboard d
 WHERE d.id = w.dashboard_id
   AND d.system_key = 'main'
   AND w.label = 'Received by day, by client'
   AND w.kind = 'stacked'
   AND w.width <> 'full';
