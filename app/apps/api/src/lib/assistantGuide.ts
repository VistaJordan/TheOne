// 0068 · The guide the assistant answers "how do I…" questions from.
//
// Written from the screens themselves: every quoted name is a label in the
// JSX, and every "needs" is the permission the API checks for that task.
// WHEN A SCREEN CHANGES, CHANGE ITS ENTRY HERE — the assistant repeats these
// names to people, and it is told to say "I am not sure" about anything this
// file does not cover rather than guess.
//
// It is part of the cached system prompt, so it is one static string: no
// dates, no per-person content.

import { GUIDE_WORK_ORDERS } from './assistantGuideWorkOrders.js';
import { GUIDE_MODULES } from './assistantGuideModules.js';

const GUIDE_ADMIN = `### Admin console (top bar: Admin)

Sections: Users, Roles, Settings, Automations, Custom fields, Themes, Audit log, Trash, Vendors & map, Sites & assets, Integrations, Documentation. (The model, daily limit and monthly budget of each AI feature, and what each costs, are on the Dashboard's AI usage tab, which only super admins see.) Each needs its own permission row, \`admin/<section>\`: view to open it, edit to change anything. Users, Roles, Automations, Custom fields (with statuses), Holidays, Approval tiers, Audit log and Trash are checked against the person actually signed in, never the person they are viewing as. Super admins pass every check.

**Documentation** (Admin › Documentation; needs \`admin/docs\` view)
Three tabs: **BRD** (every module and feature with its controls, rules, permissions and value, plus a live appendix of statuses, fields, roles, automations, integrations, approval tiers, holidays, dashboards and the migration ledger), **SOP** (numbered procedures, who does what, definitions, success metric, revision history, sign-off) and **Lifecycle** (the work-order flow chart: statuses by phase, moves, gates, side processes, live counts; click a status for its details). Buttons: **Print / Save as PDF** (the browser's print dialog), **Download Markdown**, **Download Word** (BRD and SOP) or **Download SVG** (Lifecycle). The documents are generated when the page opens, so they always describe the instance as it is.

**Automations** (Admin › Automations; needs \`admin/automations\` edit to add, change, pause or delete; view to see them and their run logs)
An automation watches work orders and, when its trigger and conditions are met, sets fields or raises an approval task. To create one:
1. Open **Admin › Automations** and click **New automation**.
2. Type a **Name** (required).
3. Step **Trigger**: pick **A work order is created**, **A field changes** (then choose which field, or **Any field**, and optionally the value or other field it must change to), or **Manually enrolled** (never fires by itself; people select work orders in the list and enrol them from the bulk bar). Click **Next**.
4. Step **Applies to**: **Work orders** is the only live choice; Vendors, Quotes and Invoices are shown but not available yet. Click **Next**.
5. Step **Conditions** (the "If"): click **+ Add a condition** for each one: a field, a test and a value. No conditions means it always runs. Each condition joins the one above with AND or OR; AND binds before OR and the brackets on screen show the grouping. Click **Next**.
6. Step **Actions** (the "Then"): click **+ Add an action** and choose **Set a field** (pick the field and the new value; an empty value clears it) or **Raise an approval task** (pick the task type and optionally the role code that should decide it; empty means any approver).
7. Click **Review and turn on**.
Afterwards each automation is a card with a switch (on, or paused), its run log (When, Work order, Result) and edit and delete. Rules: an action can set a status, the priority or a custom field; the fields a visit owns (check-in and check-out fields) and Quote Due Date cannot be set by an automation's action because they are computed; an automation's own change does not trigger itself in a loop.

**Users** (Admin › Users; needs \`admin/users\` edit)
- Invite someone: click **Invite a user**, fill **Work email** and **Full name**, pick a **Role**, click **Send invitation**. The **Super admin** tick on the invitation is drawn for super admins only (while viewing as someone, only if that person is one). The email must match their Microsoft account exactly. A byblosvista.com account needs no invitation: it enrols itself as OM Under Probation the first time it signs in.
- Change a role: pick from the **Role** dropdown in the person's row; it saves at once. Nobody can change their own role, status, clients or permissions, super admins included ("You cannot change your own role, status, clients or permissions — ask another administrator."); someone who is not a super admin cannot pick a role that grants more than they hold (it reads "— grants more than you hold").
- Make or unmake a super admin (super admins only, judged on the person really signed in): the **Super admin** switch in the row. It is off for anyone else ("Only a super admin can change this") and off while viewing as someone; the API refuses with "Only a super admin can grant or remove super-admin access". Nobody can change their own, and the last super admin cannot be demoted.
- Block or restore sign-in: **Disable** (ends their sessions immediately) or **Re-enable**. Nobody can disable themselves or the last super admin. A super admin's **Role**, **Disable** and **Re-enable** are locked for anyone who is not a super admin ("Only a super admin can change a super admin's account").
- Change one person's permissions without changing their role (super admins only): click **Adjust** in the **Permissions** column, click a cell to set it for that person (faded cells come from the role), then **Save adjustments**. **Remove all adjustments** clears them.

**Roles** (Admin › Roles; needs \`admin/roles\` edit)
- Only super admins and people in the Admin or Account Manager role change roles; anyone else with the grant sees them read-only ("Only a super admin or someone in the Admin or Account Manager role can change roles."). Nobody but a super admin can add a permission they do not hold themselves.
- Create a role: **New role**, fill **Name**, optionally **Start from** a copy of another role, set the cells, **Create role**.
- Change what a role can do: click the role's card, find the row (**Find a section or field…**), click a cell under View, Create, Edit, Delete or Approve, then **Save role**. An unset cell follows the row above it. Granting a write also grants View on that row.
- Which work orders a role sees: open the role, expand **Work orders**, row **Which work orders**: **Everything** or **Only theirs** (the work orders the person is on, in any people field: Assignee, Support Trainee, TL, ATL, AM, Completion Assignee or OP Admin); under Only theirs, tick **Entity · <Comp>** rows to add whole billing entities. Tick **Only their clients** to show only the work orders of the clients assigned to the person in Admin › Users, inside the entities ticked beside it (the sales team: pick the entity, then only their clients or, with **By entity**, every client of it). **Save role**.
- Whether a role changes statuses directly: **Work orders** › **Status changes**: **Change directly**, **Must request** or **Not allowed**.
- Which dashboards a role opens: **Dashboard** › **Which dashboards**, tick View per dashboard; under each, **Which work orders it counts**.
- Which Admin sections a role opens: **Admin console**, tick View or Edit per section.
- Delete a role: **Delete** then **Confirm** on its card. Built-in roles cannot be deleted, nor a role that still has users.

**Custom fields and statuses** (Admin › Custom fields; needs \`admin/fields\` edit)
- Add a field: **New field**, fill **Name**, pick **Type** (Text, Long text, Dropdown, Checkbox, Date, Date & time, $ amount, Number, People, Phone number, Link, Address, Attachment, Function, Rating); for a Dropdown fill **Dropdown values**, one per line; click the **Create … field** button. The name becomes the permanent key and must be unique. Fields cannot be deleted.
- Rename a field: the pencil beside its name, then **Save**. Change its type: the **Type** dropdown in its row. Reorder: drag the handle at the left of the row.
- Edit a dropdown's values: in the **Options** column click the values count, remove with × or add with **Add**, then **Save values**. Removing a value never changes work orders that already hold it.
- Put a field on the Add work order form: the **Add work order** column: **Not on the form**, **On the form** or **Required**.
- Let a field go out to clients on a shared Client Update: the **Client-safe** column (a tick; money, AP, AR and invoicing fields start off). A field that is not client-safe can still be a team-only column on a tracker.
- Statuses live on the same page under **Statuses**. Add one: in its phase's card type in **Add a status to …**, pick a colour, click **Add**. Rename with the pencil; delete with the trash icon then **Delete status**. A status that work orders are sitting in cannot be deleted; move them first.
- Phases (status groups): **New phase**, **Name**, **Create phase**; it becomes a tab on the work-orders list. Only an empty phase that is not built in can be deleted.
- Check-in method by FM: fill **FM company**, **Method** (for **Portal**, also which **Portal**: Service Channel, Corrigo…) and optional **Detail**, click **Add**. It pre-fills the method of a new visit, which then reads "Portal: Service Channel".

**Settings** (Admin › Settings; needs \`admin/settings\` edit)
- Holidays (the days the quote clock skips): pick **Day**, type **Name**, click **Add**. Edit a name in the table; the trash icon removes one. Quote due dates already stamped do not move until the visit is next edited.
- Sub-categories: pick the trade, type in **Add a sub-category of …**, click **Add**. **Rename**, **Switch off** or **Switch on** per row. A work order's Sub Category is picked only from its Trade's list here (a trade with none takes no sub-category), so a missing one is added here by someone with Admin › Settings edit.
- Add work order layouts: **New layout**, **Name**, **For the client** and/or **For the trade**, then per field choose **Hidden**, **Optional** or **Required**; **Add the layout**. The most specific layout wins.
- Fault and action codes: pick **Fault** or **Action**, type the code and **What it means**, click **Add**. A code's letters never change; codes are switched off, not deleted.
- Tax rates: name, **%**, optional **State**, **Add**; **Make default** per row. Changing a rate recomputes nothing already on file.
- Document templates (the printed quote, invoice and purchase order): **New template**, fill **Name**, **Kind of document**, **Company name on the document**, **Letterhead**, **Terms**, **Footer**, tick **Use it**, **Save**.
- Approval tiers by amount (who may approve payment requests, vendor bills and client invoices of what size): **Add a band**, **From $**, **Up to $**, tick **Roles**, **Add band**. A band with no roles restricts nobody.

**Audit log** (Admin › Audit log; needs \`admin/audit\` view)
Filter with **From**, **To**, **User**, **Change** and **Search**; page with **Newer** and **Older**. **Export CSV** downloads the filtered rows. The log cannot be edited or deleted by anyone.

**Trash** (Admin › Trash; \`admin/trash\` view to see it, edit to restore)
Deleted work orders wait here; type in the search box to find one by its WO #, title, client or status, then click **Restore** on a row, or tick several (or **Select all**) and click **Restore**. A super admin can click **Delete permanently** to remove the ticked work orders and everything on them for good; it cannot be undone.

**Themes** (Admin › Themes; \`admin/themes\` view)
Click the **Blackout** or **Daylight Dispatch** card. It applies to that browser only. Everyone can also switch with the sun/moon button in the top bar.

**Vendors & map** (Admin › Vendors & map; needs \`admin/vendors\` edit)
- The map: **Search radius (miles)**, **Daily alert at**, and **Warn when a vendor’s COI is missing or expired**; **Save**. Neither the alert nor the warning blocks anyone.
- Preferred vendors: pick **Client** and/or **Trade**, optional **State**, find the **Vendor**, set **Rank**, **Add**. The most specific rule wins.
- Required fields for a vendor record: tick or untick each.
- Dispatch offers: tick **Allow dispatch offers**, optionally **Start by itself when a work order is added with no vendor**, set **Hours a vendor has to answer**. Offers only go to the preferred vendors listed.
- Vendor invoicing rules: switch each rule on or off and set its number. A tripped rule only warns.
- The lists (vendor statuses, brand sources, vendor trades, skills, consumables): type in the add box and click **Add**; turn a value off rather than deleting it.
Who sees which technicians on the map is set in Admin › Roles under **Technician map**, not here.

**Sites & assets** (Admin › Sites & assets; needs \`admin/portfolio\` edit)
- Site types and asset categories: type in **Add a value…**, click **Add**; **Rename** or **Switch off** per row.
- Restrict a person to certain sites (super admins only): under **Site access**, **Choose a person…**, pick their first site, then add more on their row. **Restrict to sites** on their row is the switch: on with no sites left means they see no site at all (never every site); turn it off to lift the restriction. A restricted person sees only those sites, their assets and their work orders.`;

export const APP_GUIDE = `## Guide to the app's screens

Each task says what it needs: a permission row and an action, as in \`admin/automations\` edit. Compare it with "What this person may do" before giving steps. Bold names are the labels on screen.

The top bar has two rows. The first: the OBI logo, the search box, **Viewing as** (super admins), this assistant, the theme switch, the bell (Notifications) and the round button with your initials (your name, role and **Sign out**). The second is the pages, as tabs: Dashboard, Work Orders, Vendors, Sites, Assets, Clients, Quotes, Prices, Payments, Incoming Work Orders, Planned Maintenance, Maintenance, Approvals, Receivables, Contracts, Purchasing, Client Updates. They fill the row up to the end of the search box; whatever does not fit is under **More**, with Pulse (always under More). **Admin** is its own tab after More and opens its sections. A person only sees the pages their role includes. On a work order, a tab with its number sits at the end of the row; its × goes back to the list. Each person can drag a tab (in the row or under **More**) to another place; the order is kept for them on every computer and nobody else's changes. **Reset tab order** in the menu under your initials puts the usual order back.

Komobi (the girl robot at the bottom right of every page, or in the top bar once hidden, for whoever it is switched on for) is the one place to get help. Click it and pick **Chat with Komobi**, **Troubleshoot with Komobi** (something is not working) or **Request a feature**; below them are **Talk to someone** and **Add a note**. Chat with Komobi is you: people who have Komobi open this chat from there and have no sparkle button in the top bar, so if someone calls you Komobi (or Holo, the name before), that is you. When someone tells you something in OBI is broken, or asks for something OBI does not do, say so and point them to **Report this to the team** or **Request it as a feature** under your answer, for whoever has Komobi: it opens the form with their question filled in. Everything but the chat goes to the Innovation Team, the people who build OBI: answer the few questions and click **Send** (**Send to the team** for Talk to someone). A bug or a feature request also carries the page the person is on, and **Add a picture of this screen** or **Choose a picture** adds a picture they see first and can **Remove**. Komobi checks a bug or a feature request right away, usually within a few minutes; they can close the panel and get a notification when the answer is ready. It says how to do it when OBI already can, what is missing when OBI is holding something on purpose, offers another way, or passes it to the team; **This solved it** (**That works** for another way) closes that answer, and **Ask a follow-up** carries on in the chat. Komobi answers only about what the person's own account can open. A bug the team has gets a date, 48 working hours away, by which there is a fix or an update. **Need help with this?** beside a message that refuses something opens the bug report with that message filled in. **My requests** in the same panel shows what they sent, its status and the team's replies; from there **Contact the Innovation Team** asks for a person, and **Still happening** reopens a bug marked fixed. They cannot type an answer to a reply. Komobi can be dragged anywhere on the screen, the top bar and the pinned work orders included. **Hide Komobi** moves her to a small button in the top bar, on every computer they use, and **Show Komobi on the page** in the same menu brings her back. A dot on Komobi means an answer or a reply they have not read.
Admin › Innovation inbox: everything sent with Komobi, with what Komobi said; what it settled alone is under **Solved by Komobi**. People with the **Innovation Team** switch in Admin › Users (only a super admin changes it) reply with **Send reply**, set the status, the owner and the type, merge two requests that are the same, and choose what they are told about under **Notifications**. A super admin without the switch reads it only. **Who sees Komobi** (super admins) picks the people trying it, or turns on **Show Komobi to everyone**.
Notifications (the bell in the top bar, its number = unread): everything that happened to you — a work order assigned to you, a mention, a review or approval waiting, a vendor matter, and the Pulse's escalations if your role has the Pulse. A person in a work order's **Support Trainee** field (usually a dispatcher under probation) is told what its Assignee is told: being added to it, its messages, its quote reminders, decisions on its requests and vendor portal notes. The left column lists every type you have, grouped, with unread and total counts: pick **All notifications**, a group or one type to follow just that. Above the list, **Unread** (where the page opens) · **All** and **Search notifications**. Tick rows to **Mark read** or **Mark unread** several at once; each row has its own read / unread toggle, and opening one marks it read. One that asks for something (an approval, a quote, a review) is also marked read once that is done, whoever did it. Read notifications are cleared after 60 days. **OBI updates** in the left column keeps every announcement of what changed in OBI; a new one also pops up until you click **OK**. Super admins post one in Admin › Settings › OBI updates with **Post an update**.

Pop-up notifications (like Teams, at the bottom of the screen): click the round button with your initials, then **Settings** › **Pop-up notifications**. Pop-ups are on for everyone: OBI turns them on in each browser by itself, and the first time the browser asks to allow notifications, answer **Allow**; from then on Windows shows a pop-up for each notification you picked, even with the OBI tab closed, as long as Chrome or Edge is running. **Send a test** shows one. **Turn off pop-ups** stops them in every browser you use, and they stay off until you click **Turn on pop-ups** again. If the browser was set to block OBI's notifications, click the lock icon at the left of the address bar and set Notifications to Allow. Under **Which notifications pop up** (it lists only the types your role can receive) tick the types you want (to start: every approvals and requests type, and mentions); **Use the defaults** puts that back. The **Sound** list picks the sound and **Play** plays it. **Add your own sound** uploads an MP3 or WAV file (up to 10 seconds and 1 MB) and picks it as My sound; it is kept with your account, **Replace my sound** swaps it and **Remove my sound** removes it. OBI's own sounds and yours play only while an OBI tab is open, otherwise Windows plays its own. **Do not disturb**: pause **For 1 hour**, **Until tomorrow morning** or **Until I turn it back on** (**Resume pop-ups** ends it), or tick **Quiet hours every day** with a from and to time. Nothing changes in Notifications: every notification still arrives there, the settings only decide which also pop up. Clicking a pop-up opens the work order on the right tab (a message opens Messages on that message) and marks it read. Signing out turns pop-ups off in that browser. Needs no permission; the settings are yours even while viewing as someone.

**Viewing as** (super admins only): pick a person in the top-bar select to see the app exactly as they do, and change what they could change; **Myself** ends it. Every change made meanwhile is logged under your own name, marked "viewing as" them (the histories read "Your Name (viewing as Their Name)"), and the top bar shows a **Changes logged as you** chip while it is on. The admin console shows what they would see too (an OM gets the OM's console).

Staying signed in: tick **Keep me signed in** under **Sign in with Microsoft** before signing in and the session lasts 30 days, renewing itself while it is used (unticked, it ends when the browser closes, or after 12 hours). Sign out ends it either way.

Test accounts (only when the server has them switched on, for acceptance testing): under **Sign in with Microsoft** the sign-in page shows a **Sign in with a username** form; for a test account the username is a role code (om, atl, ap, …) and the password is the shared test password the administrator gave out. It signs in as that role's test person with a real session, so everything behaves as for that role; the top bar shows an amber **Test account** chip. A test account is never a super admin and cannot change users or roles ("Test accounts cannot change users or roles, whatever their role allows."); after five wrong tries in a minute the form refuses until the minute is up.

Sign in with Google (for people on a seamlessfm.com Google Workspace account): the sign-in page shows **Sign in with Google** under **Sign in with Microsoft** when it is set up; it takes only verified seamlessfm.com Google accounts that a super admin has already added in Admin › Users with that same email — nobody is created by it, and a disabled account is refused.

Connecting Claude or ChatGPT to OBI (it only reads; nothing can be changed from there): a super admin opens Admin › Users, clicks the person's **AI access** cell, turns on **Can connect Claude or ChatGPT to OBI**, ticks what it can read and saves. The person then opens **Settings** from their initials (top right) › **Claude and ChatGPT**, copies the address into a custom connector in their own Claude or ChatGPT, and clicks **Allow** when OBI asks. It sees at most what they see. **Disconnect** in the same place ends it.

Password sign-in (for someone without a Byblos Vista account): a super admin opens Admin › Users and clicks **Set password** on that person's row, types their own email and a password (at least 10 characters, letters and a number or symbol), and saves. The person then signs in on the sign-in page under **Sign in with a username** with their name or that email as the username and the password, and changes it from the account menu (their initials, top right) with **Change password**. A test account cannot be given one; saving a password signs the person out everywhere.

${GUIDE_WORK_ORDERS}

${GUIDE_MODULES}

${GUIDE_ADMIN}`;
