// 0075 · BRD part: insight — dashboards, the Pulse, the assistant.

import type { DocPart } from '../types';

export const INSIGHT_PART: DocPart = {
  key: 'insight',
  title: 'Dashboards, Pulse and the assistant',
  intro: 'What the records say, drawn for the person looking: boards per role, the obligations watchdog, and an assistant that answers from the data the asker may see.',
  modules: [
    {
      key: 'dashboards',
      title: 'Dashboards',
      where: 'Top bar › Dashboard.',
      purpose: 'The Main Dashboard is everyone\'s and each person may change their own view of it; anyone may build dashboards of their own; the other boards open to the roles ticked for them.',
      value: 'Management questions are answered by a card, not an export; the same board counts each viewer\'s own book, so sharing never leaks a row.',
      features: [
        {
          name: 'Needs Attention and Main Dashboard',
          what: 'Main Dashboard (the first tab): work orders received today, this month, last month and all time; received by day and by week, stacked by client and by status, with the average; by dispatcher (active jobs by status, received and invoiced this and last month); per client; quotes and completion (Waiting for Quote, Quote Ready, Done with the quote to check, active for over 30 days). Each person has My view of it: Add card, Edit, Hide, move by dragging or the arrow keys, their own filters and period; Hidden cards, Put back and Reset my view undo it. A super admin switches to Everyone\'s view to change the shared cards. Needs Attention: "No visit logged" (live work orders whose Visit Type is not set and whose Scheduled Date is empty or on or before today) and "Awaiting approval" (open approval tasks).',
          value: 'The at-a-glance page for the morning, arranged by each person for their own work (a preference, not audited).',
          permissions: ['dashboard view', 'dashboard/boards/attention view', 'dashboard/boards/main view', 'approvals view for the approval card'],
        },
        {
          name: 'Building a board',
          what: '"+ New dashboard"; only its builder sees it until it is shared. Add card: What is this card called?; How should it look? (A single number · Bars · Columns stacked by a second field · A donut · A table · A line over time · A gauge against a target · A live number (re-reads itself) · A block of text · A picture · A button to a page); Asked of (Work orders · Client invoices · Payment requests · Vendor bills · Vendors and technicians · Sites · Assets); What does it measure? (How many <source> · Total of · Average of · Time between two moments); Between which two moments? (From / To: When a field changes "becomes" a value or any change, or A date field\'s value; other sources take two dates); Reduced to (Average · Median); Which number?; Along which date? and Grouped By day / week / month; Cut it by; Which work orders? (any filters, as on the Work Orders list; a date may be Today or Start of this month); Only these statuses and past due only for the other sources; Read against (target); Re-read every (seconds); The text / Picture URL / Where the button goes / Button reads; Tab and Group heading; How wide? (A quarter / Half / Full width). The footer says what the card Still needs, then Add card / Save card. Remove asks "Remove "X"? The work orders it counted are untouched."',
          value: 'The dashboard the manager wants exists in ten minutes.',
          rules: [
            'Server checks: a text card needs text; a picture needs a URL and a button somewhere to go (http(s):// or /); totals and averages need a numeric field the source has; a line needs a date; a group needs a field; a gauge target is above zero; a live card re-reads no faster than every 5 seconds (default 30, max 3600).',
            'Rename and Delete are on a person\'s own dashboards. A shipped board that is deleted is re-inserted on the next read, while edits to it stick.',
          ],
          permissions: ['dashboard view (build their own)', 'dashboard create (share)'],
          since: '0042 / 0049',
        },
        {
          name: 'How cards draw and drill',
          what: 'Eight buckets then "Everything else" (up to 50); a line keeps the 24 most recent points in one hue; money formatting when the field name says so (nte, cost, invoiced, profit, amount, price, total, tax); averages to one decimal; durations as "2d 4h" with "· N work orders"; a gauge with no target reads against the largest plain figure on the board, turning "near" at 80 % and "full" at 100 %; a live dot "Re-reads every Ns"; a card whose field was deleted reports its own error while the rest draw. Clicking a bucket opens the list with the card\'s filters plus the bucket (Not set drills as is not set; Everything else opens the card\'s own list); other sources open Receivables › Invoicing, Payments, Vendor bills, Vendors, Sites or Assets; the drill is plain text when the viewer lacks the list, and the opened list follows the person\'s own Which work orders, never the board\'s.',
          value: 'Every number is a door to the rows behind it.',
        },
        {
          name: 'Sources beyond work orders',
          what: 'Client invoices (total, subtotal, tax, status, client, billing entity, created / issued / due / paid dates; overdue), Payment requests (amount, status, method, payee, client, requested by, billing entity, FM, trade, state, purpose, WO #, the vendor\'s owner / trade / state), Vendor bills (total, status, vendor, client, received / due / paid; overdue), Vendors and technicians (24 fields: status, kind, trades, state, city, owner, paperwork, coverage, W-9 / MSA / COI, blacklisted, rates, jobs; follows the viewer\'s VENDOR scope), Sites and Assets (follow the site restriction). Each source has its own period date (created, received).',
          value: 'The money and the network are measured on the same page as the work.',
        },
        {
          name: 'Period and filter bar',
          what: 'All time · By month · By quarter · By year · Last 30 days with Earlier / Later stepping (UTC; default All time), ANDed into every card on the source\'s own date (work orders: date received). The filter bar (Narrow every card: Client, Billing entity, Trade, Store, Dispatcher, Team Lead, ATL; Any; Clear) applies to work-order cards only.',
          value: 'One control re-asks every card.',
          since: '0044',
        },
        {
          name: 'Time between two moments',
          what: 'A duration measure between two legs (the first time a field changed, to a value or at all, or a date field), average or median, cut by a field or drawn along when the span ended; records with no complete span drop out and are never counted as zero.',
          value: 'Accepted → assigned, assigned → technician found, requested → approved are measured from the audit trail.',
        },
        {
          name: 'Sharing',
          what: 'Share…: Everyone who can open dashboards, Roles (only roles with the Dashboard section; written as role grants dashboard/boards/<ref>), or People, one by one (Find a person…; super admins excluded; a per-person override) — "A person ticked here sees this dashboard whatever their role says. What its cards count is still scoped to them — sharing spreads the question, never the rows."; Save sharing. The board header says "Only you can see this dashboard" / "Everyone can see this dashboard" / "Shared with <roles> and <people>" · built by X. The shared cards are changed by the owner.',
          value: 'A board reaches exactly who should see it.',
          audit: ['role_updated', 'user_permissions_set'],
          since: '0050',
        },
        {
          name: 'Shipped boards',
          what: 'Folders Operations / Finance / Clients / Sales. Dispatch Center (open, emergencies, escalated, nobody assigned, open by trade / client / dispatcher, status donut, received by month); Approvals & bottlenecks (nobody assigned, quote clock running, open by phase / account manager / problem type); Money (NTE and Cost on open work, average NTE, total invoiced, cost by trade / entity, profit by client); Accounting (outstanding, overdue, payments awaiting approval, unpaid vendor bills, invoices by status, billed by client, invoiced per month, paid to vendors, a how-to-read note); Payments (paid, approved not yet paid, awaiting approval, average, per month, by status, top vendors, by dispatcher / client / company / method / trade / state); Sites & assets; Vendors; Service levels (past SLA, due today, due within 7 days, a gauge of open work inside SLA, past SLA by client / dispatcher, deadlines by week); Maintenance Supervisor (tabs Today / Team / Trends / Equipment); Vendor Performance (Network / Compliance / Billing); Technician (Jobs / Roster / Pay); Store Manager (Open now / History groups); Unified Ops (Work / Money in / Money out / Vendors / Portfolio); Sales (work orders received, per day and per month by client, and by client, cancelled ones left out; counted over the person’s clients, held to their entity with Only their clients). Inserted on first read and never overwritten once edited.',
          value: 'Every role has a starting board.',
        },
      ],
    },
    {
      key: 'pulse',
      title: 'Pulse (obligations)',
      where: 'Top bar › Pulse; Top bar › Notifications; the Obligations card on a work order and the Clock column of the list.',
      purpose: 'Who owes what, on which work order, by when, and who hears about it when the clock runs out.',
      value: 'Deadlines chase people instead of people chasing deadlines; the bottleneck of quotes waiting at the client is measured.',
      features: [
        {
          name: 'The seven rules',
          what: 'Ack emergency (Emergency not acknowledged): 2 hours, 24 × 7, on an Open or Emergency work order with high priority, critical on any breach; cleared by any activity on the work order. Quote owed: 2 business days in Waiting for Quote; cleared when any quote exists. ETA owed (after approval): 2 business hours in Approved; cleared by the next status change. Chase client (Client approval needs chasing): 5 business days in Waiting for Approval; cleared by a client-visible staff message or a client update sent, or a status change. Quote review (Quote waiting on review): 4 business hours with the quote pending approval, owed to the ATL role; cleared by approve or reject. Payment owed (Payment request unprocessed): 2 business days in requested, owed to the admin role; cleared by any change on the request. SLA blown: SLA Due Date passed (18:00 Eastern that day) while open or active, with 10 business hours of grace; cleared when the work order leaves open / active. A business day is 10 hours; business clocks pause outside hours. The owner is the dispatcher named by the work order\'s home list, else the owed role.',
          value: 'Each promise has an owner, a clock and a way out.',
          rules: ['The thresholds are rows in the obligation_rule table; there is no admin screen for them yet.', 'The page, the list and the snooze need work_orders view; the list and the snooze follow the viewer\'s Which work orders scope (an obligation outside the book is refused), and ?wo= resolves the work order like every per-work-order route, so a trashed work order answers an empty list.', 'The engine\'s audit-log joins cast the work order id to text since 2026-10-14; from migration 0023 until then they compared text with uuid, the error was swallowed and no obligation was ever raised, so the first read after that deploy raises every open clock at once and sends each tier\'s pings once.'],
          since: '0004',
          deferred: ['A Postgres-backed test that the engine returns rows; tests/obligations-sql.test.ts pins the SQL text only.'],
        },
        {
          name: 'Tiers, escalation and the columns',
          what: 'Watching below 80 % of the budget, Due soon at 80 %, Breached past 100 %, Critical past 200 % (or any breach of Ack emergency). Each tier pings once: tier 1 the owner (or everyone with the owed role), tier 2 adds TL and ATL, tier 3 adds Admin and AM; with nobody resolvable, ATL / TL / AM / Admin are the backstop. Columns: Needs me now (breached and critical), Due soon (80 % gone), Watching (running clocks); the first two hold what is owed to me, or everything for ATL / TL / AM / Admin. Header "N open obligations · N needs attention now · refreshes every minute"; "All clear — the watchdog is watching." The engine is lazy: re-evaluated on reads and after writes, no cron.',
          value: 'Escalation reaches the right level without a meeting.',
        },
        {
          name: 'Snooze',
          what: 'Presets 1h · 2h · 4h · 8h · 1d · 2d · 3d (72 hours at most), a reason of 3 to 500 characters, measured in business hours for business-clock rules; it resets the clock. A critical (tier 3) obligation can be snoozed only by ATL, TL, AM or Admin. There is no dismiss. Without approvals/snooze approve (Elise, 2026-10-22) the button reads Request snooze: a snooze_request task lands in the Approvals inbox\'s Snooze requests lane, the card says "Snooze requested" with the hours and the reason, the clock keeps running, and a manager\'s Approve applies the snooze (snoozed by the manager, the requester\'s reason); Reject needs a note.',
          value: 'A deadline is moved on the record, with a reason, never silenced.',
          rules: ['A snooze on an obligation outside the viewer\'s Which work orders scope is refused with "This work order is not assigned to you" (403).', 'A snooze request on a clock with no work order is refused (there is nowhere to raise the task). One open request per work order: asking again replaces it. A request whose clock was resolved or snoozed directly in the meantime is cancelled by reconcile, and an approval of one is refused (409 SNOOZE_REQUEST_STALE).'],
          permissions: ['work_orders/pulse view (the Pulse row under Work orders in Roles; unset follows work_orders view) for the page, the list and the Pulse pings on Notifications; work_orders view for one work order\'s clocks and the snooze', 'approvals/snooze approve (snooze directly; unset inherits approvals)'],
          audit: ['obligation_snoozed', 'approval_task_created', 'approval_task_approved', 'approval_task_rejected', 'approval_task_cancelled'],
        },
        {
          name: 'Notifications',
          what: 'The bell in the top bar (a sidebar item from 2026-11-04, the bell again since 2026-11-30): the badge is the unread count. One inbox of what happened to the person signed in — their own notices and, with the Pulse grant, the Pulse pings ("<WO> · <rule>", the tier). Left, every type they have, grouped Work orders (Assigned to you, Assignment Manager, Mentions, Dispatch offers, Vendor portal notes) · Approvals & requests (NTE increase requests / decisions, Work permits, Purchasing, Credit notes, Asset requests / decisions) · Vendors (Vendor reviews, Vendor tasks / decisions, Vendors handed to you, Blacklisted vendors, Insurance dates, Vendor onboarding) · Pulse escalations (one per rule) · Other, each with its unread and total count; All notifications, a group or one type filters the list. Top: Unread (the default, since 2026-11-13) · All with counts, and Search notifications; there is no Read view and no Mark all button. Rows are drawn under Today · Yesterday · Earlier this week · Earlier, newest first, 50 at a time (Show older); each row has its type, the WO #, the time, the title and body, who did it, a tick box (Mark read / Mark unread on the ticked rows) and its own read / unread toggle; opening a row marks it read. The filter rides in the URL. Viewing as shows that person\'s notifications.',
          value: 'Nobody has to poll a queue, and a type that matters can be followed on its own.',
          rules: ['Every route reads the acting person\'s own rows; no route takes another person\'s id. Pulse pings join only with work_orders/pulse view. Read notices older than 60 days are pruned; unread ones stay.'],
          since: '0059',
        },
        {
          name: 'OBI updates',
          what: 'What changed in OBI, told to the people who use it. A popup, What’s new in OBI, stays until the person clicks OK (several missed updates show together); the OBI updates section of Notifications keeps every update. A super admin posts one in Admin › Settings › OBI updates: Title, What changed, Who sees it (Everyone or Some roles), Post; each can be edited or removed and shows how many people clicked OK.',
          value: 'A change people did not hear about is a change they do not use.',
          rules: ['An update for some roles is shown to those roles and to super admins. One older than 30 days, or posted before the person\'s account existed, does not pop up but can be read in Notifications. Editing does not show it again to whoever clicked OK. Nothing pops up while viewing as someone.'],
          permissions: ['Reading: anyone signed in', 'Posting, editing, removing: super admins'],
          since: '0209',
          audit: ['app_update_posted', 'app_update_edited', 'app_update_removed'],
        },
      ],
    },
    {
      key: 'assistant',
      title: 'The assistant',
      where: 'The sparkle in the top bar (shown with the assistant grant).',
      purpose: 'Ask anything about the data and how to use the app; Claude answers from look-ups made at that moment through the app\'s own routes with the asker\'s session, so permissions, scope, site restriction and field redaction apply.',
      value: 'New staff ask the app instead of a colleague; management asks a question instead of building a report; nothing is ever changed by it.',
      features: [
        {
          name: 'The panel',
          what: 'Tabs Ask (becomes Conversation) / Earlier / Taught / Marked answers (the last two with the edit grant); New conversation; starters ("Which work orders are waiting on a quote?", "What is due today?", "How do I save a view of the work orders list?", and on a work order "Summarise this work order", "What happened on this work order in the last week?", "Is anything blocking this work order?"); Enter sends, Shift+Enter a new line; "Looking it up…"; a "Looked up N things" disclosure listing each look-up; thumbs "This answer was right" / "This answer was wrong" with "What was wrong? (optional)"; "N questions left today" under ten and "No questions left today. The limit resets at midnight."; questions up to 4,000 characters; conversations belong to the signed-in person (not the acted-as), 40 kept.',
          value: 'A colleague who has read every record you may see.',
          permissions: ['assistant view'],
        },
        {
          name: 'How it answers',
          what: 'Three tools: search_work_orders (the saved-view filter set, group by, count), get_work_order (parts: details, updates, messages, visits, quote, payments, invoice, vendor bills, billing proposals, approvals, calls, record, place, contract, technicians, maintenance, purchasing, dispatch, attachments, field times) and lookup over named resources (quotes, payments, approvals and counts, invoices, vendor bills, billing proposals, contracts, vendors and alerts, sites, assets, clients, site events, planned maintenance, purchase requests, RFQs, purchase orders, budgets, services, job plans, work permits, intake drafts, people, KPIs, Pulse, saved views, and the admin lists: users, roles, audit log, automations, custom fields, status setup, trash, holidays, approval tiers, each checking the signed-in person\'s admin grant). Every look-up runs through the app\'s GET routes with the asker\'s cookie (a 403 reads "Not available to this person"). One question = one request, up to 12 model steps and 240 seconds, 16 earlier messages replayed as text; answers can be cut short or declined, and failed pairs are not replayed. Replies render paragraphs, lists, bold, code and links to in-app paths only.',
          value: 'Read-only by construction; it names a resource, never a path.',
          audit: ['assistant_asked (the look-up summaries, not the question or answer)'],
          since: '0068',
        },
        {
          name: 'How-to guide',
          what: 'A hand-written guide to every screen (labels as on screen, the permission each step needs) with "What this person may do" resolved for the asker (admin rows for the signed-in person, the rest for who they act as); anything outside OBI is declined in one sentence.',
          value: 'The SOP, answered in context.',
        },
        {
          name: 'Teaching and limits',
          what: 'Taught: "Teach it something" (What it is about, 120 characters; What the assistant should know, 2,000), In use / Switched off, edit, delete; notes are read before every answer. Marked answers: "N marked right · N marked wrong", wrong first, Teach from this, Mark reviewed / Reopen. Earlier: the person\'s conversations with Delete. Limit: the daily limit per person and the monthly budget set in Dashboard › AI usage (until saved there, ASSISTANT_DAILY_LIMIT, 100 questions per Eastern day; 409); the panel says it is not switched on when the Claude integration is off or no key is set.',
          value: 'It gets better from the team\'s corrections.',
          permissions: ['assistant edit (teach, review; super admins only since 0233)'],
          audit: ['assistant_note_created', 'assistant_note_updated', 'assistant_note_deleted'],
          deferred: ['Needs ANTHROPIC_API_KEY on the server.'],
        },
      ],
    },
    {
      key: 'ai',
      title: 'Dashboard › AI usage',
      where: 'Dashboard › AI usage (a tab of the Dashboard, drawn for super admins only).',
      purpose: 'Open to super admins only. Every AI feature in OBI on one page — the Assistant, the AI quote draft and Improve message — with the Claude model each runs on, how many times one person may use it a day, what the team may spend on it in a month, and what it cost per feature, per person and per day.',
      value: 'AI spend is a figure an administrator sets and watches, not a surprise on the bill; a person using a feature far more than the rest shows up without anyone digging.',
      features: [
        {
          name: 'Model, daily limit and monthly budget per feature',
          what: 'By feature: one row each with Model (Claude Haiku 5.5, Claude Haiku 4.5, Claude Sonnet 5.5, Claude Opus 5.5, each with its price per million tokens), Daily limit per person (blank = no limit, 0 = off for everyone) and Monthly budget (US$; blank = none), Save, who changed it last, and This month spent against the budget with a meter. A feature nobody has saved runs on what it always did: the assistant on ASSISTANT_AI_MODEL with ASSISTANT_DAILY_LIMIT, the quote draft on QUOTE_AI_MODEL with 30 a day, Improve message on Claude Haiku 5.5 with 100 a day. Before each use the API asks the Claude switch (Admin › Integrations), the key, the perso’ count for the Eastern day and the mont’ spend; a refusal is a 409 with details.code AI_OFF / AI_DAILY_LIMIT / AI_MONTHLY_BUDGET and a sentence saying when it comes back. The allowance is the signed-in perso’ — viewing as someone never spends theirs. The effort setting and the refusal fallback are sent only to models that take them.',
          value: 'The cheapest model that does the job, a cap on each person and on the month, changed without a deploy.',
          permissions: ['super admins only (the person whose view it is: viewing as someone shows what they see)'],
          audit: ['ai_setting_updated (whole before / after; a save that changes nothing logs nothing)'],
          since: '0138',
        },
        {
          name: 'What it cost',
          what: 'A period switch (Today, This month, Last month, Last 30 days); tiles Spent, Uses, People using AI; By feature (uses, cost, people, failed uses); By person (each featur’ cost and uses, the total, today against each daily limit, last used, and a "standing out" flag — reached a daily limit on some day, or spent three times the tea’ median with at least three people using AI); By day. Every use is one ai_usage row (feature, person, model, tokens, cost at the price on file then, work order); a refused use writes nothing, a use Claude failed is kept as failed. Tracking starts with 0138: earlier use is not counted.',
          value: 'Cost per feature and per person, and who is using it too much, at a glance.',
          permissions: ['super admins only'],
          since: '0138',
        },
      ],
    },
  ],
};
