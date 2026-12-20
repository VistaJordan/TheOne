-- 0252 · Teams: NTE increase requests (Elise, 2026-12-20). A request is posted,
-- as it is sent, from the account of whoever clicked Request NTE increase, to
-- the groups ticking "NTE increase requests" (teams_message.event / the group's
-- events are text, no CHECK to widen). The team's group takes every company,
-- all day. It ships OFF: switched on in Admin › Integrations › Microsoft Teams.
INSERT INTO teams_group (name, chat_id, events, enabled)
VALUES ('NTE increase', '19:348798b22d9e43daa5090bbb79a0d4f3@thread.v2', ARRAY['nte_increase'], false)
-- Already on the list (added from the page): it gains the tick, nothing else.
ON CONFLICT (chat_id) DO UPDATE
  SET events = CASE WHEN 'nte_increase' = ANY(teams_group.events) THEN teams_group.events
                    ELSE teams_group.events || ARRAY['nte_increase'] END;
