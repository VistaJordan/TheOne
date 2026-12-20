-- 0251 · Teams: the CICO groups (Elise, 2026-12-20). A group may ask for one TL
-- and / or one ATL on the work order (their display names, matched against the
-- TL / ATL seat); such a group takes those work orders ALONE in its hours, the
-- groups that name nobody do not (teamsGroupsFor).
ALTER TABLE teams_group ADD COLUMN IF NOT EXISTS tl text;
ALTER TABLE teams_group ADD COLUMN IF NOT EXISTS atl text;

-- The three group chats, both events ticked, every one OFF: each is switched on
-- in Admin › Integrations › Microsoft Teams when the team is ready.
--   Working hours           4 PM → 1 AM Lebanon time, everyone else's work orders
--   Gloria & Sammy          4 PM → 1 AM, work orders with TL Gloria AND ATL Sammy
--   After hours             1 AM → 4 PM, whoever the TL and ATL are
-- Gloria and Sammy are written as their accounts' display names when exactly one
-- active TL / ATL answers to the first name, else as typed (the group then
-- matches nobody until the right person is picked on the page).
INSERT INTO teams_group (name, chat_id, events, enabled, from_hour, to_hour, tl, atl)
VALUES
  ('CICO · working hours', '19:b11e0a9344d74649ba324369c5b87304@thread.v2', ARRAY['check_in', 'check_out'], false, 16, 1, NULL, NULL),
  ('CICO · Gloria & Sammy', '19:edaa1d0ddcd44f4494f3410b6a23c23f@thread.v2', ARRAY['check_in', 'check_out'], false, 16, 1,
    COALESCE((SELECT min(display_name) FROM principal
               WHERE role = 'tl' AND status <> 'disabled' AND display_name ILIKE 'Gloria%'
              HAVING count(*) = 1), 'Gloria'),
    COALESCE((SELECT min(display_name) FROM principal
               WHERE role = 'atl' AND status <> 'disabled' AND display_name ILIKE 'Sammy%'
              HAVING count(*) = 1), 'Sammy')),
  ('CICO · after hours', '19:49d1f37c1973454bbafbb7a5568deaa0@thread.v2', ARRAY['check_in', 'check_out'], false, 1, 16, NULL, NULL)
ON CONFLICT (chat_id) DO NOTHING;
