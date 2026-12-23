// 0075 · BRD parts: automations, and the admin console.

import type { DocPart } from '../types';

export const AUTOMATION_PART: DocPart = {
  key: 'automation',
  title: 'Automations',
  intro: 'Rules that watch work orders and act: set a field, raise an approval task, after an optional wait.',
  modules: [
    {
      key: 'automations',
      title: 'Automations',
      where: 'Admin › Automations; Enroll in the bulk bar; ?rule=<id> deep links from audit rows.',
      purpose: 'When a work order is created, a field changes (to a value, past a number, or past another field) or people enrol it by hand: if conditions hold (AND / OR), then set fields or raise an approval task, optionally after a wait.',
      value: 'Business rules such as the NTE override live as data the team can read and pause; new rules need no deploy.',
      features: [
        {
          name: 'Builder',
          what: 'New automation: Name; Trigger tiles A work order is created / A field changes (which field or Any field; "to exactly / to more than / to at least / to less than / to at most" against "an amount" or "another field", money and number fields only) / Manually enrolled; Applies to (Work orders; Vendors, Quotes and Invoices are drawn disabled with a Soon chip); Conditions ("+ Add a condition (optional — no conditions means always)", AND / OR with brackets); Actions ("+ Add an action": Set a field — status, priority or a custom field, "new value (empty clears)" — or Raise an approval task — nte_override or manager_review, "for any approver / for <role>"); Next on each step, Review and turn on (Save changes and Back when editing). Each rule is a card with the switch ("On — click to pause" / "Paused — click to enable"), a Manual chip, "n runs" with the log (When, Work order, Result: Applied / Skipped — conditions no longer matched / error), edit and delete ("run history is deleted with it. Changes it already made … stay").',
          value: 'Readable by a manager, not only a developer.',
          rules: [
            'Settable: status (by name, validated at save; a rename makes later runs error), priority (urgent / high / normal / low) and custom fields except formula and attachment types; visit-owned and computed fields are refused; up to 10 actions; a role code must exist.',
            'Untriggerable keys: age, created / updated stamps, WO #, status group; a field never compares against itself; a missing or non-numeric NTE never matches.',
            'A wait (API only; the builder does not expose it yet) of up to 30 days: conditions are checked when it ends, another matching change restarts the clock, timers are database rows (swept every 30 seconds, 25 a sweep), and a paused or deleted rule drops its timers.',
            'A rule\'s own change does not trigger itself (depth cap 5); the dispatcher also runs the approval-task reconcile, Previous Assignees and the sign-off generation before any rule.',
            'Enroll from the bulk bar takes any ENABLED rule (Manual or Automatic (re-run by hand)), up to 500 work orders, and refuses a paused rule.',
          ],
          permissions: ['admin/automations view / edit', 'work_orders edit (Enroll)'],
          audit: ['automation_created', 'automation_updated', 'automation_deleted', 'field_updated / status_changed via automation'],
          since: '0017 / 0018',
        },
        {
          name: 'Seeded rules',
          what: '"Rule 1.5.2 · Manager escalation (cost over NTE)": Cost changed to more than NTE → raise nte_override (on). "Rule 2.5.1 · Emergency from client priority": priority changed to urgent → Emergency = true (paused until the portals drive priority).',
          value: 'Rule 1.5.2 ships as a rule the team can see.',
        },
      ],
    },
  ],
};

export const ADMIN_PART: DocPart = {
  key: 'admin',
  title: 'Admin console',
  intro:
    'Users, Roles, Settings, Automations, Custom fields, Themes, Audit log, Trash, Vendors & map, Sites & assets, Integrations and Documentation. Each is its own permission row, read from the person whose view it is (the viewed person while viewing as — D6, Wave B); the locked page says "Ask a super admin — …" and names the super admins on file at that moment (GET /principals/super-admins, UAT Wave D L4).',
  modules: [
    {
      key: 'admin-users',
      title: 'Admin › Users and Roles',
      where: 'Admin › Users; Admin › Roles.',
      purpose: 'Who is on file, with what role, super-admin flag, status, clients and adjustments; and what each role may do.',
      value: 'Access is granted and revoked in one screen, and every change is logged.',
      features: [
        {
          name: 'Users',
          what: 'Columns User (a You chip), Role (a select that saves at once), Status (Active "Has signed in at least once" / Invited "Can sign in, but never has" / Disabled "Blocked from signing in"), Super admin (a switch; super admins only, titled "Only a super admin can change this" for anyone else and off while viewing as someone; disabled on yourself; "Every permission, the admin console, and view as anyone"), Last sign-in ("Never"), Clients (All clients for super admins; chips + Assign / Edit → Find a client…, Save clients), Permissions (Everything for super admins; Adjust; an Adjusted pill), Disable ("Blocks sign-in and ends every live session") / Re-enable (back to invited). Invite a user: Work email (name@byblosvista.com), Full name, Role, Super admin (super admins only), Send invitation (no email is sent: the row is the invitation).',
          value: 'The invitation is the row.',
          rules: ['UAT #18 (0084): nobody, super admins included, changes their own role, status, super-admin flag, client list or permissions (403 SELF_EDIT; the row is locked with "You cannot change your own role, status, clients or permissions — ask another administrator."); someone who is not a super admin cannot hand out a role that grants more than they hold (403 GRANT_EXCEEDS_OWN; such roles read "— grants more than you hold" in the Role select).', 'A duplicate email is refused ("is already a user"); the last active super admin cannot be demoted or disabled; disabling destroys every session; users are never deleted; a client list on a super admin is refused, and only a super admin may clear one.', 'Only a super admin sets or clears the Super admin switch, on an invitation or on a row (403 SUPER_ADMIN_ONLY, checked against the person really signed in, never the one viewed as); a super admin\'s Role, Disable and Re-enable are locked for anyone who is not one ("Only a super admin can change a super admin\'s account"); the last-super-admin check runs under a database lock.'],
          permissions: ['admin/users view / edit', 'super admin (Adjust)'],
          audit: ['user_invited', 'user_updated (name, email, role, status, super admin)', 'user_disabled', 'user_clients_changed', 'user_permissions_set', 'user_site_access_changed'],
        },
        {
          name: 'Roles',
          what: 'New role: Name (the code is derived from it), Description, Start from (Copy of <role>), the tree, Create role ("Assignable immediately after saving"). A role card: the tree with Find a section or field…, the legend "Inherited · from the <role> role", × Back to inherited, a section button to clear a whole section, choice rows as radio groups; Save role; Delete → Cancel / Confirm ("Built-in roles are referenced by the seed and by migrations"; "Move its users to another role first").',
          value: 'See Roles, permissions and data visibility.',
          rules: ['UAT #18 (0084): role definitions (New role, Save role, Delete) are changed only by super admins and people in the Admin or Account Manager role (am since 2026-11-30, Elise), on top of admin/roles edit (403 ROLE_EDIT_RESTRICTED; the page says "Only a super admin or someone in the Admin or Account Manager role can change roles." and opens read-only); a non-super-admin cannot add a grant they do not hold themselves (403 GRANT_EXCEEDS_OWN).', 'A built-in role\'s code is fixed (label, description and permissions edit); the only role that can reach the admin console cannot lose that row ("This is the only role that can reach the admin console"); a role with users cannot be deleted; a code change cascades to the people holding it.'],
          permissions: ['admin/roles view / edit (the list is readable with Users view)'],
          audit: ['role_created', 'role_updated', 'role_deleted'],
        },
      ],
    },
    {
      key: 'admin-fields',
      title: 'Admin › Custom fields and statuses',
      where: 'Admin › Custom fields.',
      purpose: 'The field catalogue (type, options, order, the Add work order column), the statuses in their phases, and the check-in method by FM table.',
      value: 'The data model is configuration.',
      features: [
        {
          name: 'Fields',
          what: 'Columns Field / Type / Options / Add work order / Used by with a drag handle. New field: Name (becomes the permanent key; must be unique), Type (Text, Long text, Dropdown, Checkbox, Date, Date & time, $ amount, Number, People, Phone number, Link, Address, Attachment, Function, Rating), Dropdown values one per line, Create … field. Rename with the pencil; change the type in the row (values that no longer parse read as not set); edit options under "<n> values ▾" with Save values / Reset (de-duplicated; removing a value never changes work orders holding it); drag to reorder; Add work order column (Not on the form / On the form / Required; WO # is always required); Client-safe column (UAT #17, 0084: Yes / No — No for the Finances, Payments, Invoicing and AR sections and the money figures by default; a No field is never sent to a client on a shared Client Update). Fields are never deleted.',
          value: 'A new field is live everywhere in a minute.',
          permissions: ['admin/fields edit'],
          audit: ['field_def_created', 'field_def_updated', 'field_defs_reordered'],
        },
        {
          name: 'Statuses and phases',
          what: 'Per phase card: Add a status to … with a colour (default grey), Add; pencil to rename; a Managers only tick per status (0091: ticked, a person who must request status changes is never offered it in the status menu and a request for it is refused — Approved, Waiting for Advice, Waiting for Approval, Ready to Invoice and Cancelled / Postponed ship ticked); trash then Delete status. New phase (Name, Create phase) becomes a list tab; only an empty, non-built-in phase can be deleted.',
          value: 'The pipeline is edited where the fields are.',
          rules: ['A duplicate status name (case-insensitive) is refused; a status with work orders at it, trashed ones included ("(n in the trash)"), cannot be deleted; renaming Waiting for Approval or Ready to Invoice empties two dashboard tiles (warned on screen); a Managers only status is still reached by a manager\'s direct move, Send to client and the client\'s approval.'],
          audit: ['status_created', 'status_updated', 'status_deleted', 'status_group_created', 'status_group_renamed', 'status_group_deleted'],
        },
        {
          name: 'Check-in method by FM',
          what: 'FM company ("Type or pick an FM"), Method, Portal (shown for the Portal method: which portal — Service Channel, Corrigo, Ecotrak suggested, any name typed; 0098), Detail, Add; a Portal column editable on Portal rows; an Updated column; delete per row. Pre-fills a new visit\'s method, portal and detail from the work order\'s FM, so the visit reads "Portal: Service Channel".',
          value: 'Pre-fills visits.',
          permissions: ['admin/fields edit'],
          audit: ['cico_method_created', 'cico_method_changed', 'cico_method_deleted'],
        },
      ],
    },
    {
      key: 'admin-settings',
      title: 'Admin › Settings',
      where: 'Admin › Settings.',
      purpose: 'How the instance is configured (read-only: Authentication — mode, access, directory, redirect URI, session length; Server — environment, web origin, API port, secure cookies; Database — engine, migrations applied, latest; Contents — work orders, users, roles, statuses, custom fields) plus the editable tables.',
      value: 'Every operating table the business owns is editable by the business.',
      features: [
        { name: 'Holidays', what: 'Day and Name; the button reads Add, or Rename when the day is on file; remove per row; "48 hours from an assessment check-out … add the observed weekday". Quote due dates already stamped do not move until the visit is next edited.', value: 'Rule 2.3.2 as a table.', permissions: ['admin/settings edit'], audit: ['holiday_created', 'holiday_changed', 'holiday_deleted'] },
        { name: 'Sub-categories', what: 'Per trade: Add a sub-category of …, Rename, Switch off / on; the only values the Sub Category field takes for that trade (since 2026-12-21; a trade with none takes no sub-category, values already on work orders are kept).', value: 'One list of sub-categories per trade.', audit: ['wo_subcategory_added', 'wo_subcategory_updated'] },
        { name: 'Add work order layouts', what: 'New layout: Name, For the client and / or For the trade ("Pick a client, a trade, or both"), then Hidden / Optional / Required per field; Add the layout. The most specific layout wins (client + trade, then client, then trade); Client and Trade can never be hidden.', value: 'Client-specific intake without code.', audit: ['wo_form_layout_added', 'wo_form_layout_updated', 'wo_form_layout_deleted'] },
        { name: 'Fault and action codes', what: 'Fault or Action, the CODE and What it means, Add; Reword; switched off, not deleted; a code\'s letters never change.', value: 'Completion is coded for reporting.', audit: ['wo_code_added', 'wo_code_updated'] },
        { name: 'Tax rates and document templates', what: 'Tax rates (Name, %, State, Make default) and document templates per printed kind (quote, invoice, purchase order). Detailed under Purchasing.', value: 'The printed paper carries the right letterhead and the right tax without hand editing.' },
        { name: 'Approval tiers by amount', what: 'One table per kind (Payment requests / Vendor bills / Client invoices): From $, Up to $ (blank = no ceiling), Roles, Add band; Remove this band. Detailed under Technician payments.', value: 'Rule 6.2.3.' },
        { name: 'SharePoint folders', what: 'The SharePoint card (site URL, library, the three path templates, the three switches, Test connection, Run now, the filed-so-far tables). Detailed under SharePoint folders.', value: 'Filing is configured by the business, not deployed.' },
        { name: 'Guided tour', what: 'One switch (On / Off). While on, a dispatcher (OM Under Probation, OM, Senior OM), an ATL, a TL or an AM who has not taken the tour since it was switched on is walked through it the next time they open OBI: each step opens a page or a work-order tab their role can see, lights up one thing and explains it; Next, Back and Skip tour. Each person sees it once; switching it off and on again shows it to everyone again; Take a tour beside the search box runs it again. Who has seen it lists each person as Finished, Skipped or Not yet. Admins and super admins never get it; nothing is shown or recorded while viewing as.', value: 'New people learn the screens on their first day without a trainer.', permissions: ['admin/settings edit'], since: '0172', audit: ['tour_settings_updated', 'tour_finished', 'tour_skipped'] },
      ],
    },
    {
      key: 'admin-other',
      title: 'Admin › Themes, Audit log, Trash, Vendors & map, Sites & assets',
      where: 'Admin.',
      purpose: 'The remaining console sections.',
      value: 'Each is one screen with one job.',
      features: [
        { name: 'Themes', what: 'Cards Blackout ("Dark blue-grey ground, blue accent…") and Daylight Dispatch, for this browser; a Current palette card showing the live tokens (Background, Surface, Text, Muted text, Accent, Warning, Danger, Border).', value: 'Preview both.', permissions: ['admin/themes view'] },
        { name: 'Audit log', what: 'Every change in the system with filters, paging and CSV export; nobody can edit or delete a row. Detailed under Audit and traceability.', value: 'Evidence on demand.', permissions: ['admin/audit view'] },
        { name: 'Trash', what: 'A search box (WO #, Client WO #, title, client, status) narrows the list as it is typed. Columns WO # (the Client WO # under it), Title, Client, Status at deletion, Deleted; Restore per row. Tick rows or Select all, then Restore, or Delete permanently (super admins only, behind a confirm): the work order and everything on it (visits, messages, files, quotes, payment requests, invoices, vendor bills) are removed for good; the audit log keeps their history and a Deleted permanently row; the ClickUp task and SharePoint folder are not touched. Not scoped by Which work orders (admin only).', value: 'Rule 8.1.1; a trash that can be emptied.', permissions: ['admin/trash view / edit', 'work_orders delete (restore)', 'super admin (delete permanently)'], audit: ['restored', 'deleted_permanently'] },
        { name: 'Vendors & map', what: 'The map (Search radius (miles) 5 to 500, Daily alert at — "An alert only — nobody is blocked.", Hiring › Warn when a vendor\'s COI is missing or expired — "It never stops the hire.", Save); Required fields (18 tickable; defaults Name, a phone, Email, Owner, City, State; "A vendor always needs a name"); Preferred vendors (Client, Trade, State, City, Vendor, Rank, Note); Suggested vendors (Vendors on the list 1 to 20, Fill the places left over automatically, An automatic pick must: Be filed under the work order\'s trade / Cover its location / Take same-day emergencies when the work order is an Emergency; Paperwork and offers: Leave out a vendor whose COI is missing or expired / Dispatch offers may go to automatic picks; Tie-breakers, in order with Move up / Move down / Turn on / Turn off); Dispatch offers (Allow dispatch offers, Start by itself when a work order is added with no vendor, Hours a vendor has to answer); Vendor invoicing rules (seven, warn-only, with their numbers); the lists Vendor statuses (colour, Rename, Turn off / on, Built in lock), Brand sources, Vendor trades, Skills, Consumables; Map use, last 14 days (Day, Person, Map opens; "Over N" chips).', value: 'The vendor module\'s dials.', permissions: ['admin/vendors edit'], audit: ['vendor_settings_updated', 'vendor_setting_updated', 'vendor_required_field_changed', 'preferred_vendor_created', 'preferred_vendor_updated', 'preferred_vendor_deleted', 'vendor_list_value_added', 'vendor_list_value_updated'] },
        { name: 'Sites & assets', what: 'Site types and Asset categories (Add a value…, Rename — carries every record holding the old value — Switch off / on, an in-use count); Site access (super admins only: Restrict another person, Choose a person…, pick sites, Restrict to sites — on with no sites means none at all, off lifts it; principal.site_restricted since 0084).', value: 'The portfolio\'s lists.', permissions: ['admin/portfolio view / edit', 'super admin (site access)'], audit: ['portfolio_list_value_added', 'portfolio_list_value_updated', 'user_site_access_changed'] },
      ],
    },
    {
      key: 'integrations',
      title: 'Admin › Integrations',
      where: 'Admin › Integrations.',
      purpose: 'Every connector on one page, one line each (its texts and its own panel open with See more), grouped Client systems / Team tools / Calls, texts and email / AI / Files / Platform, each with the tool\'s mark, what it does, whether it is set up on the server ("Connected", "On · not set up on the server", "Connector not built yet", "Off", "Not connected yet"), a "When off:" line, who changed it and one switch: Ecotrak → OBI, OBI → Ecotrak (locked off until go-live), ServiceChannel, Corrigo, ClickUp, ClickUp → OBI (payments made in Yoda for now: a 34. Cost changed on the task becomes OBI’s Cost, and each PPR payment comment from Yoda’s bot is filed as a paid payment, both logged via ClickUp; a finished task reopened in ClickUp brings its work order back, when its FM and its Comp are both ticked under “FMs / Comps to sync when a task is reopened or invoiced not paid”; a task moved to Ready to Invoice, Invoiced Not Paid or Invoiced in ClickUp moves its work order to the same status, and one moved to Invoiced Not Paid that OBI does not have is created with all its fields, under the same ticks; read only, off until turned on, its webhook registered by a super admin), Google Maps, Quo, Outgoing email, Escalation emails, Claude, SharePoint, File storage, Microsoft sign-in (Always on).',
      value: 'An integration misbehaving is switched off in one click, every button that uses it explains itself, and the keys stay on the server so switching back on needs nothing else.',
      features: [
        {
          name: 'Switches',
          what: 'The list is code; the switch is a row per key (no row = on, so a connector added later is on — except the two Ecotrak switches, which read off when unset or unreadable). A flip is read by every server instance within 20 seconds. Off: Quo refuses texts and its webhook (Quo retries once it is back on); Ecotrak refuses the ingest; Claude refuses the assistant and the quote draft; Outgoing email refuses sends ("switched off"); Escalation emails answers the webhook 409; SharePoint stops filing whatever the Settings switches say; File storage refuses uploads (stored files still open). ServiceChannel and Corrigo have no connector yet: the switch is remembered. Microsoft sign-in cannot be switched off (409 INTEGRATION_LOCKED).',
          value: 'Operational control without a developer.',
          permissions: ['admin/integrations view / edit (read from the viewed person while viewing as, D6)'],
          audit: ['integration_turned_on', 'integration_turned_off (a no-op flip logs nothing)'],
          since: '0074',
        },
        {
          name: 'Ecotrak → OBI (read only)',
          what: 'Two switches. Ecotrak → OBI: while on, Vercel\'s cron reads Ecotrak every minute (today and yesterday, every page), and Sync now on its panel reads it at once; off, OBI does not contact Ecotrak at all — not even for a sign-in token — and the switch is read from the table before every run, failing closed. Accepting a work order on Ecotrak is what brings it into OBI (since 2026-12-01): one still waiting for us there (Pending SP acceptance, Unassigned, Reassign), or rejected / cancelled before it was ever accepted, is not added and is looked at again on the next read; once Ecotrak shows it accepted it is created — only when that acceptance came after the switch was last turned on (OBI saw it still waiting since then, or it was raised on Ecotrak after then; anything accepted earlier or while the switch was off stays out) — with no assignee (Ecotrak does not say who), so it shows under Unassigned on Incoming Work Orders and raises no acceptance. A work order filed before that rule and still waiting in Incoming closes by itself when Ecotrak\'s status moves: approved "Accepted on Ecotrak", or cancelled when Ecotrak says Rejected / Cancelled. ClickUp waits for that acceptance: while the acceptance is open a work order is neither looked for nor created there, and an Ecotrak work order waits 10 more minutes after it so the old Ecotrak → ClickUp integration has made its task before the lookup links to it. What Ecotrak fills (since 2026-12-01, as the old Ecotrak → ClickUp automation did): the client under our record\'s name (aliases such as Flynn Restaurant Group = Flynn), the Store as the location\'s name, the WO Description as Problem / Type / Asset, and — only while empty — Trade, Comp (SFM), Received on, the Due Date from Ecotrak\'s ETA and AM / TL / ATL from the client\'s account team; work orders already here with no dispatcher are caught up 20 per run. A trade the map does not know is Handyman. The Ecotrak work-order sheet (a PDF of its details with up to 4 photos) and each photo or PDF attached on Ecotrak are filed on the Drive tab as From client files, approved as they land, once per work order. A work order already here is refreshed only when Ecotrak\'s copy changed, its Ecotrak keys are merged over what is on file so Assignee, FM, Comp and every hand-set field survive, and each change is an audit row signed "Ecotrak sync" (via Ecotrak) — which also carries it to ClickUp. A status moved by hand here is not dragged back unless Ecotrak\'s status itself changed. The panel shows whether the credentials are on the server, the count of work orders from Ecotrak and the last run (when, automatic or Sync now, what it brought in, errors). OBI → Ecotrak: shown locked off ("Not connected yet") — the client has no method that writes to Ecotrak; it is built and tested on Ecotrak\'s test system before go-live. Both ship off (0079). POST /integrations/ecotrak/sync and the Admin routes need admin/integrations edit; 403 in the public demo.',
          value: 'Intake from the biggest client portal is automatic and the team sees Ecotrak\'s changes without retyping them, while nothing the client sees on Ecotrak can change.',
          permissions: ['admin/integrations view / edit'],
          audit: ['created (source ecotrak)', 'status_changed / field_updated via ecotrak', 'integration_turned_on / integration_turned_off'],
          brd: ['2.6.1', '2.6.3'],
          since: '0079',
        },
        {
          name: 'ClickUp (outbound only)',
          what: 'Every work order created after the switch was first turned on becomes a task in the ClickUp List chosen on the ClickUp panel (paste the List link); every later change made in OBI follows it — status, Cost, assignee, any mapped field. One-way: OBI is the source of truth and nothing is read back, so an edit made in ClickUp is overwritten by the next change here. Work orders that existed before are never sent. The panel matches our fields to the List\'s fields by name (our keys are the old ClickUp names) and lets an editor change any row (Not sent, the task\'s own name / description / status / priority / assignees / due / start date, or a ClickUp custom field of a fitting type); it lists our statuses the List lacks and our people with no ClickUp account of the same email (assignees are matched by email). The push runs straight after each save and from a once-a-minute cron; only values that differ from the last push are sent. A value ClickUp refuses (a missing status or option, a field absent from the List the task was moved to) shows under the work order with a Retry and is not sent again until it changes; network and rate-limit failures back off and retry. Trashed work orders are left alone in ClickUp; a task deleted in ClickUp is created again. Before creating a task it always looks for one ClickUp already has, at any age: a task whose custom id is our WO #, or whose name or "Ecotrak ID" field is the work order\'s Client WO #, WO # or Ecotrak ID, not already linked to another work order, is linked instead and OBI\'s values are pushed onto it ("found already in ClickUp"); until the copy of the space\'s tasks is complete, creations wait rather than risk a duplicate. With "Wait a minute before sending a new work order to ClickUp" on (the default), a new work order waits one minute before it goes to ClickUp, so a task made for it elsewhere in that minute is found. The check reads a local copy of every task in the space, topped up once a run, so it adds no call per work order. Switching it off skips for good: nothing done while it is off is ever sent, and work orders received while it is off are never created in ClickUp (counted as "skipped while off"); turning it back on carries on from that moment. Ships off; needs CLICKUP_API_TOKEN on the server.',
          value: 'The team keeps working in ClickUp during the move without anyone typing a work order twice.',
          permissions: ['admin/integrations view / edit'],
          audit: ['integration_turned_on / integration_turned_off', 'clickup_list_set', 'clickup_map_updated', 'clickup_dedupe_changed', 'clickup_reopen_filter_changed'],
          since: '0078, 0080, 0081',
        },
        {
          name: 'Microsoft Teams',
          what: 'Each check-in and check-out (or the request for one) is posted with its note to the Teams group chats on the list, from the Teams account of the person who did it. The message reads the task name, company, client and CI or CO with its type in bold, then the technician and their number, then the note. Each group has its own On / Off switch, the company and the hours (Lebanon time) it takes, an optional TL and ATL the work order must have (such a group takes those work orders alone in its hours), and ticks for Check-ins and Check-outs; approving a request posts nothing; an increase asked on site (a quote above the NTE submitted while a technician is on site) is posted too as it is sent (client, store, city, state; task name and trade; the quote\'s text; task name and the quote\'s Total Cost), from the person who clicked Request increase on site, to the groups ticking NTE increase requests; a test group takes only its testers\' messages; the panel also shows what was posted and what was not, with the reason. Signing in to OBI with Microsoft connects a person. Someone not connected checks in as usual and nothing is posted.',
          value: 'The team sees each check-in and check-out in its Teams group, under the name of the person who did it, without anyone typing it twice.',
          permissions: ['admin/integrations (view the panel, edit the groups)'],
          audit: ['teams_group_added / teams_group_updated / teams_group_removed'],
          since: '0210, 0212, 0252',
        },
        {
          name: 'Google Maps (address suggestions)',
          what: 'While an address is typed on Add work order, on a draft or in the work order\'s own Address field, the addresses Google Maps knows are listed under the box (US only, from four characters, "powered by Google"); picking one writes Google\'s spelling of it with its ZIP, which fills Street Address, City, State and Zip code like any typed address, and the line under the box reads "Address from Google Maps". An address the map does not list is still accepted as typed ("Not checked against Google Maps"); the line is a hint on the form and is not stored. The browser asks OBI\'s API, which asks Google\'s Places API with the key on the server (GOOGLE_MAPS_API_KEY, the key the ClickUp address lookup uses). Every request to Google is counted per day — addresses picked, suggestion requests, addresses placed for ClickUp — and the row shows today, this month and last month, with a link to Google Cloud billing for the dollars. Suggestion requests have a daily limit for the whole team, typed in the Daily limit box under the row and saved with Save limit (0 = no limit, at most 100,000; it applies from the next request; until someone sets it the server\'s GOOGLE_PLACES_DAILY_CAP, else 3,000, is in force); past it the box is plain typing until the next day. Off: nothing is sent to Google, the box is plain typing, and addresses going to ClickUp wait without their map point. Work orders that do not come through a form (Ecotrak, the CSV import) are not checked.',
          value: 'A wrong address from a client is caught against the map at intake, and what the lookup costs is visible and capped.',
          permissions: ['work_orders view or intake view (suggestions)', 'admin/integrations view / edit (the switch and the counts)'],
          audit: ['integration_turned_on / integration_turned_off', 'google_maps_limit_changed'],
          since: '0140, 0141',
        },
        {
          name: 'Work orders by email: 7-Eleven emails, ServiceChannel emails, OpenWrench emails, Trulieve emails, Corrigo emails, SeamGo emails',
          what: 'Six switches, one per client system that sends us new work orders by email, each off until turned on and each with its own panel. 7-Eleven: every "has been dispatched" email ServiceNow sends to 7-eleven@seamlessfm.com, no label needed, labelled WO Created and marked read once filed (only emails received after the switch went on are read). ServiceChannel, OpenWrench, Trulieve, Corrigo and SeamGo (Sun Holdings, Riser Fitness and Portland Leather, told apart by the work order number: SUN, RFT, PLG): emails in contact@seamlessfm.com from their sender that carry the Entramos label; the label is taken off as each one is filed and Done (made, or already in OBI) or Error is added, with the email put back in the Inbox. Each email is parsed the way the n8n "Entramos" workflows read it (ServiceChannel from the TN….htm file attached; Trulieve keeps its pdf) into a work order: WO # and Client WO # the client\'s number, Client (one of our client records; an email naming a client we have no record of is not filed and says so), Comp SFM, Store, Address with City / State / Zip Code, Trade, WO Description, Client NTE, Date-Time Received, Due Date (Corrigo\'s On-Site By also as the SLA Due Date), Client AFM, and 7-Eleven\'s incident as Portal ID. A value that does not fit its field is left out with a note, never the work order. It starts Open with no assignee, the account team and portal type fill from the client, the create rules and the SharePoint folder run, the email is kept as a "From client" pdf, and an acceptance lands in Incoming Work Orders › To accept ("from Email"). A WO # already in OBI is not filed twice. The panel: the mailbox it reads with Connect mailbox (Google sign-in as that mailbox; OBI asks to read and label its email, never to send), Read another mailbox, Disconnect, the last 30 days\' counts, Check now, the last run, and the last emails read with what became of each and a Retry on one that was not filed. Read every minute by the cron.',
          value: 'New work orders from the client portals that only speak email arrive in OBI on their own, filled in, without a person retyping them, and the team only accepts and assigns.',
          permissions: ['admin/integrations view / edit (the switches, the panels, Check now, Retry); connecting or disconnecting a mailbox is the person signed in, never while viewing as'],
          audit: ['integration_turned_on / integration_turned_off', 'gmail_mailbox_connected / gmail_mailbox_disconnected', 'email_intake_mailbox_set', 'email_intake_retried', 'created (source email) on each work order'],
          since: '0171, 0180',
        },
        {
          name: 'Quo, Claude, Outgoing email, Escalation emails, SharePoint, File storage, Microsoft sign-in',
          what: 'Quo: calls, transcripts and summaries by webhook (signature verified), texts through the API from the Quo line. Claude: the AI quote draft and the assistant. Outgoing email: client updates from contact@seamlessfm.com through Gmail (Google Workspace: a service account allowed by domain-wide delegation to send as the mailbox with the gmail.send scope); Microsoft Graph and Resend remain as alternatives. Escalation emails: the mailbox webhook that flags a work order Escalated. SharePoint: the folder tree through Graph. File storage: the private Vercel Blob store behind photos, documents and sheets. Microsoft sign-in: the platform\'s sign-in, always on.',
          value: 'Each is one switch and one credential set, and the page says which credentials are present.',
        },
        {
          name: 'Webhooks and scheduled runs',
          what: 'POST /api/webhooks/email-escalation (shared secret), POST /api/webhooks/quo (Quo signature), and the two cron endpoints planned-maintenance-run (daily 12:00 UTC) and client-updates-run (hourly; also sweeps lapsed dispatch offers), sharepoint-run (every 10 minutes; retries SharePoint filing) and clickup-sync (every minute), each accepting GET from Vercel or POST by hand with the CRON_SECRET as a Bearer or x-webhook-secret header; an unset secret answers 403, a wrong one 401, the public demo 403. Server functions may run up to 300 seconds (the AI draft).',
          value: 'The scheduled work has a door, a key and a log.',
        },
      ],
    },
    {
      key: 'docs',
      title: 'Admin › Documentation',
      where: 'Admin › Documentation: BRD, SOP, Lifecycle.',
      purpose: 'This document, the SOP and the lifecycle chart, drawn from a registry in the code and from the live instance (statuses, fields, roles, automations, integrations, migrations), with print and download.',
      value: 'The documentation describes the system as it is today, because the live sections are read when the page opens and the test suite fails when a screen exists that the registry forgets.',
      features: [
        {
          name: 'Three documents',
          what: 'BRD (what and why, with the live appendix), SOP (how, step by step, in the Tech Locator SOP format) and Lifecycle (the work-order flow with gates, side processes, live counts and Ecotrak pushes; click a status for its card). Print / Save as PDF ("Opens the print dialog; choose Save as PDF"), Download Markdown, Download Word (BRD and SOP) or Download SVG (Lifecycle); a Contents rail.',
          value: 'One link to send a reviewer, a new hire or an auditor.',
          permissions: ['admin/docs view'],
          since: '0075',
        },
      ],
    },
  ],
};
