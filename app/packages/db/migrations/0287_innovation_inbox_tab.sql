-- 0287 · The Innovation Inbox tab takes the place of Payments
-- (Elise, 2026-12-31).
--
-- For super admins and the Innovation Team the top bar now shows the
-- Innovation Inbox where Payments was; Payments goes last, under More. The
-- default order is code (inboxForPayments, web lib/navOrder.ts); this does the
-- same, once, to the orders these people saved by dragging. They can drag the
-- tabs again afterwards. No seed twin: user_pref is each person's own.

UPDATE user_pref u
   SET value = (
         SELECT jsonb_agg(x.label ORDER BY x.n)
           FROM (
             SELECT CASE WHEN e.label = 'Payments' THEN 'Innovation Inbox' ELSE e.label END AS label, e.n
               FROM jsonb_array_elements_text(u.value) WITH ORDINALITY AS e(label, n)
              WHERE lower(e.label) <> 'innovation inbox'
             UNION ALL
             SELECT 'Payments', 1000000
           ) x
       ),
       updated_at = now()
 WHERE u.key = 'nav.order'
   AND jsonb_typeof(u.value) = 'array'
   AND u.value ? 'Payments'
   AND u.principal_id IN (
         SELECT id FROM principal WHERE is_super_admin
         UNION
         SELECT principal_id FROM innovation_team
       );
