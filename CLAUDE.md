# OBI (formerly The One) — guide for Claude Code

Work-order, quote and vendor-payment platform for Seamless FM (Byblos Vista).
React + Vite front end, Fastify API, Postgres 16 through node-postgres (a local
server in development, native or under Docker; Neon in production). Read this
before touching code; it is the map, the run book and the list of rules that
are easy to break without noticing.

## Layout

```
app/                      npm workspace root — run npm commands here (or use the root shim)
  packages/shared/        @theone/shared — types + shared vocab (status groups, capability names)
  packages/db/            @theone/db — node-postgres (pg.Pool) client, migrations/, migrate.ts, seed.ts
  apps/api/               @theone/api — Fastify on :5174 (src/routes, src/services, src/auth, src/plugins)
  apps/worker/            @theone/worker — a second process on the same pool, started by `npm run dev`
  apps/web/               @theone/web — React on :5173 (src/pages, src/components, src/styles, src/theme)
  tests/                  vitest suite (tests/**/*.test.ts); tests/setup.ts makes it hermetic
  docker-compose.yml      Postgres 16 for local development under Docker (service `db`, localhost:5432); optional
product/                  product docs: feature-roadmap.md is the sprint plan; the others are domain specs
docs/ (inside app/)       SPRINT1-SPEC.md — original schema/API contract
package.json (root)       scripts-only shim that forwards to app/ so `npm run dev` works from the repo root
```

## Run

First, a Postgres 16 server on localhost:5432 with user, password and database
`theone`. `app/docker-compose.yml` defines one for Docker users (`docker compose
up -d db` from `app/`); a native install works the same and is what the main
machine runs (it has no Docker: PostgreSQL 16.14 runs natively from the
`@embedded-postgres/windows-x64` binaries under `%LOCALAPPDATA%\theone-pg`,
cluster in `data\`, log in `server.log`). Then:

```
npm run setup             # migrate + seed whatever DATABASE_URL names (unset = postgres://theone:theone@localhost:5432/theone, the client.ts default)
npm run dev               # API :5174 + worker + web :5173 via concurrently
```

Open http://localhost:5173. `npm run setup` and `npm run dev` work from the repo
root or `app/`; `docker compose` needs `app/`, where `docker-compose.yml` is.

Rules that bite:
- **The database is a real Postgres server** (node-postgres `pg.Pool`,
  `packages/db/src/client.ts`), shared by the API, the worker and `setup`, so
  nothing is single-writer any more: a read-then-write must lock its row
  inside `withTransaction` (a `task.fields` write: `FOR NO KEY UPDATE`, the
  reason in `woFieldValues.ts` `updateWorkOrderFields`; see "Guards added
  2026-10-14"). `setup` does not load `app/.env` (the API and the worker do):
  it reads `DATABASE_URL` from the shell, else the `client.ts` default, so a
  server named only in `app/.env` is not the one it migrates and seeds.
- **`db:seed` TRUNCATEs and re-inserts.** Re-seeding wipes local edits. It
  refuses a `DATABASE_URL` host that is not localhost unless
  `ALLOW_SEED=<host>/<database>` is set (`packages/db/src/seedGuard.ts`), so it
  cannot empty Neon by accident. `db:migrate` records a sha256 per file and
  refuses an applied file that changed (`MIGRATE_ALLOW_CHECKSUM_MISMATCH=1`
  accepts the new checksums), and a file to apply that runs its own BEGIN /
  COMMIT or a CONCURRENTLY (no override: fix the file).
- Vite binds `127.0.0.1` (see `vite.config.ts` comment); the API is v4-only too.
- `EADDRINUSE` on :5174 means an old `tsx src/index.ts` is still alive — find it
  with `netstat -ano | findstr 5174` and stop that PID.

## Auth (the part most likely to confuse a reviewer)

Two mutually exclusive modes, chosen by env (`app/.env`, template in `.env.example`):

| Mode   | Trigger                                               | What sign-in does |
|--------|-------------------------------------------------------|-------------------|
| entra  | `ENTRA_TENANT_ID` + `ENTRA_CLIENT_ID` + `ENTRA_CLIENT_SECRET` set | Real Microsoft OIDC round trip (`apps/api/src/auth/entra.ts`) |
| bypass | `AUTH_DEV_BYPASS=true` (refuses to boot if `NODE_ENV=production`) | The same "Sign in with Microsoft" button signs in as `DEV_DEFAULT_EMAIL` (`eliseam@byblosvista.com`, set in `apps/web/src/pages/SignInPage.tsx`) with no password; a footnote can reveal the full account picker |

- Sessions are **server-side rows** (`session` table) sent as an httpOnly
  cookie — not JWTs — so sign-out and "disable user" revoke immediately.
  **Keep me signed in** (0088) on the sign-in page: ticked, the session lasts
  `REMEMBER_ME_DAYS` (30) as a dated cookie, pushed out once a day while used;
  unticked, a browser-session cookie that also ends after `SESSION_TTL_HOURS`.
- `plugins/authGuard.ts` 401s every `/api/*` route except the allowlist at its top.
- Sign-in policy (rule 5.1.1): the callback looks the principal up by verified
  email. Nobody on file and the address is on `AUTH_ALLOWED_DOMAINS` (default
  `byblosvista.com`) → the row is created on the spot as `AUTH_AUTO_ENROL_ROLE`
  (default `om_probation`, OM Under Probation), logged `user_auto_enrolled`, and
  a super admin promotes them from Admin › Users. Any other address is
  **invite-only**: creating the row in Admin › Users *is* the invitation.
- **Password sign-in for one person** (migration 0167, Elise 2026-11-30;
`services/passwordAccounts.ts`, `lib/passwordHash.ts`, shared
`passwordAccounts.ts`, `components/PasswordDialogs.tsx`,
`tests/password-sign-in.test.ts`). For someone with no Byblos Vista account
(Peter Hope): a super admin signed in as themselves (`assertRealSuperAdmin`,
never while viewing as) clicks **Set password** in Admin › Users (`PUT
/admin/users/:id/password {password|null, email?}`; the email box sets their
sign-in address, unique), refused on test accounts and service rows — a super
admin MAY have one (Peter is one, Elise's call, so the attempt limit and the
strength rule guard the admin console there); only a scrypt hash is stored (`principal.password_hash`). The sign-in
page's **Sign in with a username** form (drawn when `/auth/me` says
`password_sign_in` or `test_accounts`) posts `/auth/password-login`: a role
code while test accounts are on is the T1 test sign-in, anything else is the
name or email of a passworded person (5 failures a minute per IP and per name,
one refusal sentence, logged `password_sign_in` / `_failed`, an invited row
turns active). **Change password** in the account menu (`POST /auth/password`,
current one required) ends their other sessions; setting or removing one ends
all. Audit `user_password_set|removed`, `password_changed`; the password is
never written anywhere.
- **Sign in with Google** (Elise 2026-11-30, no migration; `auth/google.ts`,
  `services/googleSignIn.ts`, `tests/google-sign-in.test.ts`): on beside
  either mode when `GOOGLE_AUTH_CLIENT_ID` + `GOOGLE_AUTH_CLIENT_SECRET` are
  set (Vercel, Sensitive; the OAuth client is in the OBI-Locations Google
  Cloud project, Internal audience). Same round trip as Microsoft's (PKCE,
  state prefixed `g.` so neither callback takes the other's, nonce, JWKS with
  issuer and audience pinned); `googleClaimsProblem` then wants a verified
  address whose `hd` and domain are both on `GOOGLE_AUTH_ALLOWED_DOMAINS`
  (default `seamlessfm.com`). Invite-only: the address must already be a
  person in Admin › Users (`lower(email)`), never created; disabled refused,
  invited turns active; logged `signed_in` `method: 'google'`. Redirect URI =
  `GOOGLE_AUTH_REDIRECT_URI` else `WEB_ORIGIN` + `/api/auth/google/callback`
  (registered for obi-one-vista, obi-sandy and localhost:5173).
- **Super admins** (`principal.is_super_admin`) gate the whole admin console.
  The four are Elise, Jordan Brown, Jeff S, Jack — created by migration 0004
  *and* by `seed.ts` (see "keep in step" below).
- Roles live in the `role` table. Since migration 0015 what a role grants is a
  **permission tree** in `role.permissions` (jsonb, path → `{view, create,
  edit, delete, approve}`; e.g. `work_orders/fields/finances/fields.34. Cost`).
  An unset action inherits from the parent path. `principal.permission_overrides`
  holds one person's exceptions on top of their role (super admins only can set
  them, from the Adjust button in Admin › Users). The resolver is
  `packages/shared/src/permissions.ts` (`permAllows`) and runs identically on
  the API and in the browser; `apps/api/src/services/permissions.ts` adds the
  403s and the field redaction of work-order payloads. The five legacy
  `can_*` columns are kept in step by `services/roles.ts` but no longer gate
  anything. `principal.role` holds the role *code*.

## Data: migrations and seed must stay in step

The audit log is one table, `activity_log`, and every write goes there: work-order
edits (`services/woAudit.ts`), sign-ins, and since migration 0023 the admin
changes too — custom-field definitions, statuses and phase groups, roles, users,
automation rules (`services/adminAudit.ts`, whole before/after snapshots with a
`name`). Rule 1.2.1 ("every button") also covers saved views (`view_created|
updated|deleted`, entity `saved_view`), CSV downloads (`work_orders_exported`,
`audit_log_exported`, entity `export`, entity_id = the actor) and quote
revisions (`quote_updated` carries whole-quote snapshots from `snapshotQuote`
in `services/quotes.ts`; an autosave that changed nothing logs nothing).
Deliberately not logged: per-user prefs (column widths, collapsed cards) and
pure UI clicks (tabs, folds, filters) — they change no record. A sweep of every
write route on 2026-10-20 closed the last gaps (labor rates, purchasing
documents with no work order, dashboards and their cards, vendor tasks /
targets / saved lists / skill and induction edits, the technician on a visit,
ClickUp / Ecotrak / SharePoint buttons, automation enrol, assistant thumbs,
reviews and deletes; pinned by `tests/audit-gaps-*.test.ts`); a new write
needs its row. A role or Adjust row lists its permission changes path by path
(`permMapChanges`, shared `permDiff.ts`) on the screen and in the CSV. Since migration
0029 the table is **append-only at the database**:
a `BEFORE UPDATE OR DELETE` trigger raises (rule 1.2.2), so a correction is a
new row, never an edit; TRUNCATE still works for the local seed. `entity_id`
is **text** since 0023 (phase groups are keyed by code):
join it as `t.id::text = a.entity_id`, and never feed one `$n` parameter to both
a uuid column and `entity_id` in the same statement: Postgres infers one type
per parameter and the statement fails.

**Approval tasks** (migration 0026, `services/approvals.ts`, `/approvals` in
the sidebar) are the generic "a manager has to say yes or no" queue. The rules
engine raises them (automation action kind `approval_task`) and business rule
1.5.2 ships as a seeded automation: when `34. Cost` changes to more than the
`nte` core field, an `nte_override` task lands in the inbox. Two engine
additions carry it: a trigger may compare against another field
(`trigger.to_field`) and an action may be `{kind:'approval_task', field:
'approval_task', value:<type>, assign_role}`. One open task per (work order,
type); `reconcileApprovalTasks` (called from `dispatchAutomations`) cancels an
NTE task once the cost is back under the NTE. Decisions post an internal
comment on the work order. Permission path `approvals` (view / approve).
The second half of 1.5.2 ("financial progression is blocked") is
`assertNoOpenNteOverride` in the same service: quote approve / send / client
approval and payment approve / pay call it first and get a **409 `CONFLICT`**
while an `nte_override` task is open; rejecting is never blocked. The
`Quote` payload and each `/api/payments` row carry `nte_override_open` so the
builder and the Payments tab draw the verb locked before the click. The
`/approvals` page is a sectioned inbox — All · NTE override (cost over NTE) ·
NTE increase requests (0064's manual asks, Wave D M25) · (Money
holds, 0083) · (Manager reviews) · Quotes (`pending_approval`) · Payments
(`requested`) — built
client-side from `/approvals`, `/quotes` and `/payments`; open rows sort
oldest first (rule 7.2.2) and every decision is per row (7.2.3).

**Status change requests** (migration 0025, rules 2.4.1–2.4.4) ride the same
table: a request is an `approval_task` of type `status_change` with the
from/to in `detail` and the rejection reason in `decision_note`; 0025 adds
`acknowledged_by/_at`. "Dispatcher" is a permission, not a role name:
`work_orders/status` has `edit` (change directly) and `create` (must
request); the Roles screen and per-user Adjust draw the pair as ONE
three-way choice (`choices` on the PermNode, `STATUS_MODE_CHOICES`). 0025
sets OM / OM Under Probation / Senior OM to request, TL / ATL / AM / Admin
to direct. The inbox sections are permission paths `approvals/nte|status|
reviews|quotes|payments` (view / approve; unset inherits from `approvals`);
the API trims `/approvals` to the viewer's sections **plus their own
requests**, and every decision requires the task's section `approve`.
`POST /work-orders/:id/status-request` raises one (201 new / 200 re-targeted);
approving calls `changeStatus` after the decision commits with source
`{kind:'approval_task'}`, so the `status_changed` row reads `via:
'approval_task'`; `reconcileApprovalTasks` cancels an open request once the
work order sits in the requested status by any other route. The requester
sees the decision on the work-order header chip and in the **My requests**
lane of `/approvals` until they acknowledge it (Continue after an approval,
Understood or Request again after a rejection — `POST …/acknowledge`,
`…/withdraw`); `GET /approvals/counts` feeds the sidebar badge. Rule 2.4.4
needs no code: nothing pauses a timer and the quote clock keys off visits.
The status button reads "Request status change" for request-mode users and
the bulk bar hides its status move for them.

**Who asked and who approved** (Elise, 2026-10-30, no migration;
`AFTER_WITH_REQUESTER_SQL` in `apps/api/src/lib/actorName.ts`,
`statusRequesterName` in `apps/web/src/lib/auditFormat.ts`,
`tests/status-request-audit.test.ts`): the `status_changed` row of an
approved request is signed by the approver; `getActivityForTask` and
`listAuditLog` add `requested_by` {id, name} to it from the request's
`created_by` (read time, so older rows show it too), and the work order's
Audit trail, Admin › Audit and its CSV print "requested by A · approved by B".

**Pending acceptance / Incoming Work Orders** (migration 0036, rules
7.1.1–7.1.4) is the third kind riding the same table: an `approval_task` of
type `wo_acceptance`, section `intake` (permission path `approvals/intake`,
view / approve; 0036 grants it to TL / ATL / AM / Admin, 0175 to OP Admin). It has its **own
sidebar page, Incoming Work Orders** (`/incoming`): the same `ApprovalsPage`
in `mode="intake"`, which shows only intake rows, while `/approvals` never
shows them (intake is a different job from approving). Since the drafts of
section 14 joined it, that page has **two tabs — To accept** (this queue,
`approvals/intake` view) **and Drafts** (`/incoming/drafts`, `intake`
view) — drawn by `components/IncomingTabs.tsx` only for someone who holds
both grants; with one grant the page simply is that queue, and `/incoming`
sends a drafts-only person on to the Drafts tab (`IncomingRoute` in
`App.tsx`). The sidebar item shows for either grant (`NAV_PERM` takes a
list) and its badge adds the open drafts to `to_accept`. `GET
/approvals/counts` carries `to_accept`; `to_decide` no longer
counts acceptances. Nothing new on the
work order: "pending" = the open task + an empty `Assignee` (the status stays
Open). `raiseAcceptanceTasks(ids, actorId, source)` in `services/approvals.ts`
is what the creators call **after their transaction commits** — the Ecotrak
ingest (signed by the `Ecotrak sync` service principal, `services/
serviceActors.ts`) and the CSV import (after its automations ran, so an
auto-assign on create needs no acceptance); a row that already has an
assignee is skipped. Accept = `POST /approval-tasks/:id/approve` with
`assignee` (an active DISPATCHER's display name since UAT Wave D, required,
checked by `assertDispatchers`); the decision commits, then the name is written through
`updateWorkOrderFields` so it is audited as the manager's edit and the 0032
scope puts the work order in that dispatcher's list (7.1.4). Reject needs the
reason and, after the commit, calls `changeStatus` to `Cancelled / Postponed`
(`ACCEPTANCE_REJECT_STATUS_NAME`, looked up by name — 409 if the status is
gone) with source `{kind:'approval_task'}`. `reconcileApprovalTasks` cancels
an open acceptance once somebody fills `Assignee` by hand or moves the work
order to Cancelled / Postponed. The detail payload carries `acceptance`
(`AcceptanceState`, with `missing`) and the header draws an "Awaiting
acceptance · from Ecotrak · N intake fields to fill" chip linking to
`/incoming`; the Incoming row reads Accept (opens the assignee picker,
dispatcher tiers first) / Reject. Rule-raised tasks are still only the two the builder offers
(`APPROVAL_TASK_TYPES`); a rule cannot raise an acceptance. Deferred: the
auto-assign suggester (7.1.3's note), and no work order is created by hand
in the app today, so `source: 'manual'` is reserved.

**Ready to Assign gate** (migration 0037, rules 11.1.1 / 11.1.2). A work
order cannot be assigned until Received on, Due date, SLA, Address, City,
State, Zip code, Store, Trade, WO description, Client, Comp and Client NTE
are filled (WO# is the row key; a $0.00 NTE counts as filled; Received on /
WO description / Client NTE / Client also accept their promoted `task`
columns, which is what the Ecotrak ingest writes). The Client stands in the
rule's FM place since 2026-10-27 (0103, below). Vocabulary in `packages/shared/src/
intakeGate.ts` (`INTAKE_REQUIRED_FIELDS`, `intakeMissing`,
`describeIntakeGate`); `apps/api/src/services/intakeGate.ts` reads the row
and `assertReadyToAssign` throws a **409 `CONFLICT`** (`details.code =
INTAKE_GATE`, `details.missing`). It runs on Accept in `decide` (before the
decision commits, so a refused accept stays open), and on a direct or bulk
write of `Assignee` **while a `wo_acceptance` task is open**
(`awaitingAcceptance`), checked against the bag as the save leaves it —
filling Address and Assignee in one save is fine. Work orders nobody is
waiting to accept are never gated. Every `/approvals` row carries
`intake_missing` (labels; `[]` on non-acceptance rows) so the Incoming page
locks Accept with the list and the row says "Fill before assigning: …" with
a link to the work order. 0037 defines `SLA Due Date` as a datetime
(Dates section) — the header and Pulse already read that key, but no
field_def declared it, so nobody could type it; seed.ts carries the same
row. Self-checks: `tests/intake-gate.test.ts`.

**City, State and Zip Code follow the address** (Elise, 2026-10-22, no
migration; `packages/shared/src/addressParts.ts` pure,
`apps/api/src/services/addressFill.ts`, `tests/address-parts.test.ts`).
Whenever a save puts a non-blank `17. Address` on a work order,
`parseAddressParts` reads city, state and ZIP off its end (the team's shape is
"7898 Bradley Long Dr, Sherrills Ford, NC 28673, USA"; also a spelled-out
state, ZIP+4, a suite part, "City ST ZIP" with no comma) and `fillFromAddress`
writes them into `City` / `State` / `Zip Code`; a city or state the text
leaves out is completed from `geo_zip` (0056, our own table: parsing, never
an outside geocoder). Called by every writer of the address:
`updateWorkOrderFields` (editor, automations), `bulkUpdate`, both halves of
the CSV import, `createWorkOrder`, intake draft create / update (the form
sends every value, so "set by hand" there means changed from the stored one)
and the PM raise; the Add work order form also fills them as the address is
typed. The Ecotrak sync writes city / state columns but never the address, so
it is untouched. Rules: the parts OVERWRITE what the three fields held; a
part the same save sets explicitly wins; a bare street changes nothing; the
City / State mirror columns follow; updates are logged `via: 'address'`
(creations are part of the `created` row). Going forward only: nothing
back-filled the work orders on file. **Street Address** (migration 0117, Elise 2026-11-02) is the fourth part: everything before the city (a suite written as its own part stays with it), `ADDRESS_STREET_KEY`, filled by the same writers under the same rules; on Add work order it follows Address, and Store moved to the Client section. seed.ts and `WO_CREATE_DEFAULT_KEYS` carry it — keep in step.

**Which work orders a person sees** (migration 0032, rule 8.5, the
roadmap's "my book / my entity") is two more paths in the same permission
tree, so Roles and per-user Adjust draw it with no UI of its own:
`work_orders/scope` view = everything (unset inherits `work_orders` view) or
**false = only work orders assigned to them**, plus every billing entity
granted as `work_orders/scope/entity/<Comp>`. The Roles screen shows it as
the "Which work orders" row (Everything / Only theirs, `WO_SCOPE_CHOICES`)
with one tickable child per Comp value (`/admin/permission-fields` returns
`entities`). 0032 puts OM / OM Under Probation / Senior OM on "Only theirs".
The resolver is `resolveWoScope` in `packages/shared/src/permissions.ts`;
`apps/api/src/services/woScope.ts` turns it into one SQL predicate
(`woScopeSql`: the acting principal's name in ANY people seat —
`ASSIGNED_SEAT_KEYS`: Assignee, Support Trainee, TL, ATL, AM, Completion
Assignee, OP Admin, each a comma-joined list of display names
(`assignedToSql`; the Assignee seat alone until Elise, 2026-12-01, which left a
Team Lead on Only theirs with an empty list) — `Assignee Name TXT` as the
backstop, OR `t.billing_entity IN (...)`; `tests/scope-any-seat.test.ts`). It is appended by `buildListWhere` (list, ids,
export, group counts), the approvals inbox and badge (own requests always
stay), the quotes and payments queues, KPIs and metrics; `resolveTaskId(id,
actor)` in `services/activity.ts` is what every per-work-order route resolves
through and throws a **403** for a row outside the scope, and bulk edit /
delete refuse a selection that is not wholly inside it. The list header shows
a "Yours only" / "Yours + SFM" chip for a scoped person. Super admins are
never scoped. Not scoped on purpose: the admin console counts and Trash
(admin only), the automations engine (system), and the distinct-value
dropdowns (they list vocabulary, not rows). **By entity** (Elise, 2026-12-01,
no migration; `tests/wo-scope-by-entity.test.ts`) is the row's third choice:
only the ticked entities' work orders, NOT the ones the person is on
elsewhere (`WoScope.own` false; none ticked = nothing; assigned clients still
count). Stored as `approve: true` on `work_orders/scope` with view false, so
the Roles screen, Adjust, the audit diff and inheritance needed nothing new;
the list chip reads "SFM only". **By entity holds them to it everywhere**
(Elise, same day; `entityOnlyScope` / `seesWholeScope` / `assertEntityAllowed`
in `woScope.ts`, `tests/wo-scope-by-entity.test.ts`): inside their entity
they see every approval, queue row and notice, not only the work orders they
sit on (`onTheJobSql`, `assignedOnly` and the notices inbox are lifted, as
After hours does); Prices, Contracts (plus the cards with no entity, which
they cannot change) and Planned maintenance list only their entities and
refuse a write for another (403 `ENTITY_SCOPE`); purchasing hides documents
tied to no work order and asks for one on save; Add work order offers and
accepts only their Comps (a draft's Submit too); Clients lists only the
clients filed under their entity (an account team or check-in row there, the
record's billing entity, or a work order of it — `clientInEntitySql`), and a
client's teams and check-in rows only their entity's. **Nothing of another entity on
any page** (Elise, 2026-12-04; `entityTaskSql` / `siteInEntitySql` in
`woScope.ts`, `services/woFieldScope.ts`): the Client, FM and Comp filters and
pickers (`GET /wo-fields`) offer only theirs; a dashboard set to Everything does
not lift the limit (`withDashboardScope`); a client filed under an entity (record,
team, check-in row) is judged by that filing, work orders decide only for one
filed nowhere; sites and assets, Trash, Admin › Audit, drafts, Client Updates,
notices, budgets, vendor notes / jobs / preferred clients, form layouts, a
person's clients in Admin › Users and check-in methods follow it too. **Vendors too**
(same day; `vendorBrandSql` / `hiddenVendorBrands` in `woScope.ts`): a vendor whose
Brand source is another company's (BKR National for SFM, Seamless FM for BKR) is
hidden from the Vendors pages, the map, suggestions, technician search and Request
payment; Both or a blank brand is everyone's, and one hired on a work order still
shows on it. Roles and After hours (on call) are not narrowed. A new screen that
lists records or client names must ask `entityTaskSql` or `clientNameFilter`.
**Client filters list only clients on file** (Elise, 2026-12-08, no migration;
`keepClientsOnFile` / `keepFmOptionsOnFile` / `clientNamesOnFile` in
`services/woFields.ts`, `tests/filters-clients-on-file.test.ts`): the Client and
FM options of the catalogue (every filter, the dashboard bar) and the client
lists of Sites / Assets, Purchasing budgets, vendor inductions, preferred
vendor rules and form layouts offer a name only when it is a client record (not
removed; inactive ones kept). An FM option is kept when a client on file is it,
directly or through the ClickUp alias table, and is shown under that client's
name ("PH", not "Powerhouse"; the value is unchanged so the filter still
matches), once per client. A new client list must ask the same.

**Visits** (migration 0021, `services/visits.ts`, `components/wo/CicoCard.tsx`)
replaced the three check-in/out fields with a log: one `wo_visit` row per
visit (type, tech name + phone, method, own check-in / check-out stamps to
the second; moving `status` stamps the time). The seven legacy bag keys —
`Visit Type`, `18. Check-in/out Status`, `Checked-in At`, `Checked-out At`,
`Tech Name`, `Tech Phone Number`, `CICO Method` (`VISIT_OWNED_KEYS` in shared)
— **mirror the latest visit** and are refused by the field editor and bulk
edit, so columns / filters / automations on them keep working. Mirror writes
are logged `via: 'visit'`; visit writes are logged as `visit_created|updated|
deleted` with snapshots under field `visit:<id>`. `fm_cico_method` (FM → IVR /
App / Phone / …, Admin › Custom fields) pre-fills a new visit's method from the
WO's `22. FM`. Since 0098 a Portal row also names WHICH portal
(`fm_cico_method.portal`, copied to `wo_visit.method_portal` with the method,
kept only while the method is Portal — `portalFor`), and the visit reads
"Portal: Service Channel" (`cicoMethodLabel`; the `CICO Method` mirror
"Portal: Corrigo - <detail>"). Suggestions `CICO_PORTAL_SUGGESTIONS`; no
FM row was filled in by 0098; 0099 moved the twelve FMs filed as IVR /
"Service Channel" to Portal: Service Channel (detail cleared; only rows
still as 0028 wrote them; seed.ts in step). `tests/cico-portal.test.ts`. The same `CicoCard` renders in the CICO tab and as the CICO
section of All-fields. Gate: `work_orders/fields/cico` view / edit.

**Quote clock and the Due Today view** (migration 0030, rules 2.3.1–2.3.3,
4.1 and 4.3). (**When the clock starts and stops was
replaced on 2026-12-27: "The quote clock starts only at Check out - Quote", below.**)
`Quote Due Date` is a **computed** bag field: the latest *Assessment*
visit's check-out + 48 wall-clock hours, skipping Saturdays, Sundays and the
`holiday` table as whole days, in America/Chicago (`apps/api/src/lib/
businessDays.ts`, pure, self-checks via `tsx`). `syncMirrors` in
`services/visits.ts` re-derives it on every visit write (a Job or Return-trip
check-out never sets it; deleting the assessment visit clears it), logged
`via: 'visit'` like the mirrored keys; the field editor and bulk edit refuse
it (`COMPUTED_KEYS` in shared, same guard as `VISIT_OWNED_KEYS`). `Scheduled
Date` and `Parts Arrival Date` are ordinary hand-typed datetimes; all three
live in the Dates section. The Work Orders page has a **built-in "Due Today"
tab** (`lib/dueToday.ts`, id `builtin:due-today`, never saved or pinned):
under it the status-group segment becomes All · Escalations · Scheduled ·
Quote · Parts arriving, each a filter on a **target day** — rule 4.3's daily
to-do engine, grouped by day: a second segment offers Today (`businessDay()`,
the default, rolls over at midnight) · Tomorrow · any date. Escalations is
Due Date *on or before* the day AND status not Job Sched / On Site (Job) /
Waiting for Parts / Advice / Approval (`ESCALATION_EXEMPT_STATUSES`; Elise,
2026-12-27, who also took finished and cancelled jobs off every section:
`STILL_TO_DO`, `tests/due-today.test.ts`); Quote is Quote Due Date *on* the day AND
status still before Quote Ready (`isQuoteOwed`, phases Intake / Assessment /
Quote), widened to *on or earlier* when the day is today so a missed quote
does not vanish the next day; Scheduled and Parts arriving are equality on
the day (Parts Arrival Date is 4.3's "Parts ETA"). The
sections are OR groups in the filter compiler's join mode and the quick-filter
chips are ANDed into every group; the Filter menu is hidden there. The list
cell, the Dates card and the CICO summary turn the date red only while the
quote is still owed (`lib/quoteDue.ts`). Holidays: Admin › Settings card,
`/api/admin/holidays` (grant `admin/settings` edit), seeded with US federal
observed dates for 2026–27 by the migration; the table is **not** truncated
by the seed (configuration, no FKs — the 0012 reasoning). Rule 8.5 scoping
applies to the view like any list (the scope predicate rides in
`buildListWhere`). Deferred: the Pulse's `quote_owed` clock still starts at
Waiting for Quote and should be rewired to this field.

**Emergency flag** (migration 0034, rule 2.5.1). One checkbox custom field,
`Emergency` (`FIELD.emergency`, Overview section, so its permission path is
`work_orders/fields/overview/fields.Emergency`), ticked by hand for now. Every
row payload projects it so the red needs no bag fetch: `emergency` on the
work-order list item, `wo_emergency` on approvals / quotes / payments rows.
The web draws it in one place, `components/EmergencyBadge.tsx`, plus an
`is-emergency` class on list / inbox / queue rows and the header card (red
rail, `.emg` styles in `app.css`); the Flags card lists it first. Later the
client portals decide it: the Ecotrak ingest already maps priority L1 to core
`priority = 'urgent'`, and 0034 seeds a **paused** automation "priority
changed to urgent → Emergency = true" as the hook (the ingest does not
dispatch automations yet). It fires only when the priority changes, so an
admin unticking the box sticks until the client changes their priority again.
The `automation` table is not truncated by the seed, so the rule lives in the
migration only; the field is in `CURATED_FIELDS` too — keep in step.

**Escalation Tracker** (migration 0038, rules 7.3.1–7.3.3; 8.1.3 needs no
code — 0031 already makes OM / OM Under Probation / Senior OM request-only on
the status). The Emergency pattern again, in amber: one checkbox custom
field `Escalated` (`FIELD.escalated`, Overview section, permission path
`work_orders/fields/overview/fields.Escalated`; 0038 sets the three
dispatcher tiers to view-only on it, so **Escalation** (was Mark as Escalated) in the
work-order header is a manager's button — whoever has the field's edit).
Rows project it as `escalated` / `wo_escalated`; `components/
EscalatedBadge.tsx` + `is-escalated` (`.esc` styles; the red rail wins when
a row is both). 7.3.3: the Approvals inbox is the "unified to-do list"
(Elise's call) and `lib/inboxOrder.ts` pins escalated rows above the rest of
the waiting lanes; the team-wide tracker is a second built-in tab on Work
Orders, `builtin:escalations` (`lib/escalations.ts`, an ordinary filter set
`Escalated is_true`, so status tabs / chips / Filter menu still work; not
saveable or pinnable), reached only from the Work Orders view strip; the
sidebar entry was dropped 2026-09-15 as redundant). Not the same thing as Due Today's *Escalations* list
(rule 4.3, a due-date test). 7.3.2: `POST /api/webhooks/email-escalation`
(`routes/webhooks.ts`, allowlisted in `authGuard`, refused in DEMO_MODE)
takes `{wo_number, reason?, source_email?, subject?, message_id?}` with the
shared secret `ESCALATION_WEBHOOK_SECRET` in `x-webhook-secret` or a Bearer
header (`lib/webhookAuth.ts`, constant-time; unset secret = 403 for every
call). `services/escalations.ts` sets the flag through
`updateWorkOrderFields` as the **Email escalations** service principal, so
the `field_updated` row reads `via: 'webhook'` and automations dispatch,
then logs the raw payload as `escalation_received` on the work order (or
`escalation_unmatched`, entity `webhook`, keyed by the number as sent, and
answers 404). The webhook never clears the flag. The email tool is
standalone today: the payload shape is the contract to align it to.

**Ecotrak allowed transitions** (rules 2.6.3 / 2.7, no migration). Ecotrak
only lets a service provider move a work order to a few statuses from
wherever it sits on THEIR side, and 2.7 says which Ecotrak status each of
our statuses would push ("Nexxess to Ecotrack"; On Site is En route *then*
Arrived). Both tables are pure data in `packages/shared/src/ecotrak.ts`
(`ECOTRAK_ALLOWED_TRANSITIONS`, `ECOTRAK_PUSH_BY_STATUS_NAME`) and
`checkEcotrakTransition(currentEcotrakStatus, targetStatusName)` answers
`not_linked | no_push | unlisted | allowed | blocked | locked`. The current
Ecotrak status is the `Ecotrak Status` bag key, which Jordan's inbound sync
on phase-0-ground writes; **nothing here talks to Ecotrak** (the adapter is
read-only until go-live and this file must not import from or edit it).
`changeStatus` runs the check: `ECOTRAK_TRANSITION_MODE=warn` (default) lets
the move through and stamps `after.ecotrak = {outcome, from, to}` on the
`status_changed` row (the audit trail and Admin › Audit read it); `block`
refuses with a **409 `CONFLICT`** (`details.code = ECOTRAK_TRANSITION`). The
status menu takes `ecotrakStatus` and tags a pick Ecotrak would refuse; the
header shows an "Ecotrak · <status>" chip. Deferred on purpose and answered
`unlisted`, never refused: targets no allowed list names (PROPOSAL_SUBMITTED
comes from the proposal push, CANCELLED is not SP-writable, ACCEPTED is a
one-time act), the "NA" statuses, and SOFT_COMPLETED as a current state.
The 2.7 "Proposed Internal Status Transitions" (our own status order) is a
separate rule, not modelled. Self-checks: `npx tsx
apps/api/src/lib/ecotrakTransitions.selfcheck.ts` from `app/`.

**Quoting & Parts gate** (rules 11.2.1 / 11.2.2, migration 0035). Two
statuses cannot be entered empty-handed: **Quote Ready** needs the work
order's quote to contain data (at least one line item or one non-blank
scope line in any section — an empty draft does not count; Waiting for
Quote needs nothing), and **Waiting for Parts / Please Order Parts** need
the `Parts Required` bag field (0035, long text, Overview section for
permissions, edited on the Parts tab). Vocabulary and "filled" live in
`packages/shared/src/statusGates.ts` (`statusGateFor`, `partsRequiredFilled`,
`quoteSectionsHaveData`, `describeStatusGate`); the database half is
`apps/api/src/services/statusGates.ts` (`assertStatusGate`, one 409
`CONFLICT` with `details.code = STATUS_GATE`, `details.gate = quote|parts`).
It runs in `changeStatus` (so the single move, an approved request and an
automation's status action are all covered — the engine records the refusal
as an errored run), in `bulkUpdate` (the whole selection is refused when any
row would fail, and a Parts Required value in the same patch counts), in
`requestStatusChange` (a request the gate would refuse is refused up front)
and in `decide` before an approval commits (asked again, in case the quote
or the list was emptied since). The status menu tags a pick "Needs quote" /
"Needs parts" from `gateHints` (the detail page hands it the quote query
and the bag) and prints the API's sentence after a refused click. Not
gated on purpose: the CSV import (an upsert that names a status is a data
load, not a person pausing a job) and the seed's own statuses. **Quote Ready
widened (Elise, 2026-10-22, no migration):** the quote must also be
SUBMITTED (its status past `draft` — `pending_correction` from a
dispatcher's Submit for correction counts, `quoteSubmitted` in shared) and
the work order must hold at least one APPROVED picture (an `attachment` with
a file in storage, an `image/*` content type and `review_status =
'approved'`, whoever approved it). `quoteGateMissing` (shared) /
`quoteGateMissingFor` (API, batched for bulk) answer `quote` /
`quote_submitted` / `photo` as `details.missing` on the 409; the menu tags
Needs quote / Needs quote submitted / Needs photo (Not ready for several)
from `quoteStatus` + `approvedPhotos` hints the header reads off the quote
query and the `['wo-attachments', id]` cache. Only entry is gated: M3 still
holds the quote's DATA in Quote Ready, not its status or the picture.
**The picture must be a Before picture** (Elise, 2026-12-20, no migration;
`before_photo` in `QuoteGateCheck`, `approvedBeforePhotos`): only an approved
file filed as Before (`attachment.kind = 'before'`) counts; the refusal reads
"Must add 1 approved before pic" and the menu tags "Needs before photo".
`tests/status-gates.test.ts`. **Submit and the photo, either order** (Elise,
2026-12-21, no migration; `moveToQuoteReadyAfterPhoto` in `services/quotes.ts`,
`afterFileApproved` in `services/attachments.ts`,
`tests/quote-ready-after-photo.test.ts`): when Submit for correction's move to
Quote Ready was refused (the before photo not approved yet), approving a file
later tries the same move again — a review, a From client upload, a file the
system files approved — for a quote submitted or marked correct above the NTE
(`correction_path` off_site), the work order still where Submit moves from,
nobody checked in and the gate passing; signed by the approver, `via: 'quote'`.
**Technician buys the materials** (migration
0190, Elise 2026-12-02; `TECH_BUYS_PARTS_KEY` / `partsGateMet` in shared
`statusGates.ts`, the tick on the Parts card, `tests/tech-buys-materials.test.ts`):
ticked, Waiting for Parts and (since the same day) Please Order Parts go
ahead with no parts request. While in either the request and the tick stand in
for each other (`gateHoldingField` takes the bag after the save), so neither
is emptied with the other missing. The refusal now says where: "Fill the parts
request on the Parts tab". seed.ts carries the field — keep in step.
**The imported Client Quote no longer counts** (Elise, 2026-12-10, no
migration; `tests/imported-client-quote.test.ts`). From 2026-12-01 a work order
the CSV import created with `Client Quote` filled and no quote on the Quote tab
passed every quote step (data, submitted, corrected, the client's approval);
WO-44576 reached Ops Completed on it with the client's approval still owed. The
exemption (`importedClientQuoteTaskIds`, `WorkOrderDetail.imported_client_quote`)
is gone: such a work order needs a quote on the Quote tab like any other. Only
No Charge waives the quote steps.

**Job is Done gate** (rules 11.3.1–11.3.3, no migration) is the third gate
in the same two files: **Done / Incurred** needs a visit that checked in AND
out (any `wo_visit` row with both stamps — 11.3.1), the final vendor cost
(the `34. Cost` bag key, `FINAL_COST_KEY`, hand-typed in V1 — 11.3.2) and a
quote with data (the 11.2.1 test — 11.3.3). `statusGateFor` answers `done`,
`doneGateMissing` / `doneGateMissingFor` say which of `visit|cost|quote` is
absent, the 409 carries `details.missing`, and the sentence and the menu
tag ("Needs check-out" / "Needs cost" / "Needs quote", "Not ready" for
several) name only what is missing. The header's hints for the tag read the
mirrored keys of the LATEST visit and the Cost field; the API reads every
visit. Deferred with the subsystems they need: the After-photo / BFI check
(11.3.4, no drive) and the tech rating (11.3.5 / 3.3.1, no tech database).

**Missing steps** (Elise, 2026-11-16, no migration): every gate sentence
(`describeStatusGate`, `describeCheckInRequired`) reads "Missing step:" or
"Missing steps:" followed by one short "- " line per step — "Must CICO",
"Must add 1 approved after pic", "Must have a quote" (Jack, same day; the
status is not repeated, the person just picked it; `CHECK_TEXT` and
`missingStepsText` in shared `statusGates.ts`); the web draws
the lines as bullets with `components/MessageLines.tsx` (status menu, Approved
dialog, CICO card, quote builder, record bar, bulk bar, lifecycle chart). A new
place that shows an API refusal should render it through `MessageLines`.

**Check-in moves On Site** (rule 2.2.2, no migration). A visit moving INTO
`checked_in` — created as checked in, or planned → checked in — moves the
work order to **On Site (Assessment)** for an Assessment visit and **On Site
(Job)** for a Job *or a Return trip* (`onSiteStatusNameForVisitType` in
`packages/shared/src/visitStatus.ts`; an unknown visit type moves nothing).
`moveOnSite` in `services/visits.ts` runs after the visit's transaction and
moves the work order directly through the ordinary `changeStatus` with source
`'visit'` (the audit row reads `via: 'visit'`), whoever checked in and without
asking the status permission — a dispatcher in request mode included (Elise,
2026-11-15; UAT Wave C #15 had them raise a status request instead). Likewise
`NO_APPROVAL_STATUS_MOVES` (shared `workflow.ts`, read by
`statusMoveNeedsNoApproval(target, from)`) lets a request-mode person move
**Assessment Sched → On Site (Job)** directly from the status menu (the route
reads the current status); every other move still asks a manager. Both still run the gates and the Ecotrak check. A refusal never
undoes the check-in: the reply's `status_move` carries the reason and the
CICO card prints it. Correcting a stamp moves nothing; since
M8 typing a check-in time on a planned visit IS a check-in (the status is
read off the stamps, `nextVisitStamps`).

**Check-in / check-out requests and the four check-outs** (migration 0157,
Elise 2026-11-18; vocabulary at the foot of shared `visitStatus.ts`,
`tests/cico-requests.test.ts`). "Checked out" became **Check out -
Completed / Quote / Return / Parts** (`wo_visit.checkout_outcome`,
`CHECK_OUT_OUTCOMES`; `return_trip_needed` = outcome `return`; a new
check-out without one is 400 `VISIT_OUTCOME_REQUIRED`), and a check-out moves
the work order (`moveAfterCheckOut`, `CHECK_OUT_STATUS_NAME`): Done /
Incurred, Waiting for Quote, Return Trip Needed, Waiting for Parts; changing
the outcome afterwards moves nothing. **This replaces the 2026-11-15 "no
request" rule above for the people in request mode** (`isStatusRequestMode`):
their check-in and check-out are requests. `createVisit` / `updateVisit` ask
`visitRequestPlan` (approvals.ts) first — Managers only statuses, the gates
(`assertCheckOutGate`: the Done gate's visit check counts the check-out being
asked), Ecotrak, the portal's steps, one check-in at a time — then save the
rest of the patch with the visit unstamped (a new visit is logged planned)
and `raiseVisitRequest` files a `status_change` task whose `detail.visit`
(`VisitRequestDetail`) holds the action, the stamps asked for and the
outcome (to = from when the work order is already there). So it rides
Approvals › Status change, the header chip (`visit_label`, `moves`), Hold,
Withdraw and Understood unchanged. `decide` re-asks the plan, then after the
commit `applyVisitRequest` stamps the visit with the requested times, signed
by the requester (the `visit_updated` row is the approver's), then
`changeStatus` moves it. One open status request per work order, so while a
visit request waits nothing replaces it (409 `VISIT_REQUEST_PENDING`, also on
`requestStatusChange`); reconcile cancels one whose visit was deleted or
moved another way, never by the status. Each visit carries
`pending_request`; the card draws "… requested · waiting for a manager",
locks the row's select and reads **Request check-in** / Request Check out - …
for them. The Assessment Sched → On Site (Job) direct status move stays.

**Reassignment lock** (rule 8.5.4, migration 0039) is one permission, not
code: OM / OM Under Probation / Senior OM are view-only on
`work_orders/fields/people/fields.Assignee`, so `assertFieldWrites` refuses
their Assignee writes and the editor draws it read-only; Accept & assign
(0036) and a manager's edit are untouched. Loosen it per role in Admin ›
Roles or per person with Adjust.

**Status order per client portal** (BRD 2.7, Elise 2026-11-04, no
migration; `packages/shared/src/statusOrder.ts` pure,
`apps/api/src/services/statusOrder.ts`, `tests/status-order.test.ts`). Each
client follows its portal's steps: `STATUS_ORDER_BY_PORTAL` (Ecotrak, Corrigo,
ServiceChannel) is the default map in `product/status-maps/*-default-map.md`,
picked by `Client Portal Type` (`clientMessageTarget`); the test reads the map
files and fails when a table drifts from them — change the file and the table
together. **No portal = not restricted** (on hold, Elise). `assertStatusOrder`
(409 `STATUS_ORDER`) runs in `changeStatus` for a person's move, a check-in,
an approved request and Cancel / Reopen — not an automation's move nor the
quote's own (`source 'quote'`: Send, the client's decision) — and in bulk edit
(whole selection), `requestStatusChange` and `decide` (before the commit);
`cancelWo` asks before it stamps. The status menu offers only the allowed
next steps (`portalType` prop, passed by `WoHeader`; the list's row menu does
not pass it, so there the API refuses). Loose on purpose: a status no table
names (Emergency, an admin-added one) is never restricted; Approved (ours)
sits after Waiting for Approval with the "once approved" moves; the
portal-side conditions ("while the portal shows Accepted") are not asked; the
maps' New rows are out (a new work order is Open). Not asked: the CSV import.
Per-client map changes (`ecotrack-<client>.md`, …) are not in yet.

**Status requests vs Ecotrak** (rule 2.6.4). `assertEcotrakAllowsMove` in
`services/approvals.ts` runs at request time and again in `decide` BEFORE
the decision commits (so an approval never lands without its move — in
block mode the old order approved the task and then 409'd the move). It
follows `ECOTRAK_TRANSITION_MODE` like a direct move: `block` refuses with
"API Violation: Ecotrack does not allow this status transition." plus the
2.6.3 sentence; `warn` (default) lets it through and stamps the
`status_changed` row. Every inbox row carries `wo_ecotrak_status` and the
Approvals page tags an open status request Ecotrak would refuse.

**WO Intake** (section 14, migration 0040, the **Drafts tab of Incoming Work
Orders**, `/incoming/drafts`; the old `/intake` URLs redirect there) is the
OP Admin's staging area for work orders typed in by hand — the first manual
creation path (until now only the CSV import and the Ecotrak ingest created
rows). A draft is a `wo_intake_draft` row, **not a task**: nothing that
lists work orders knows it exists, so no query changed. Vocabulary in
`packages/shared/src/intakeDrafts.ts` (`INTAKE_FORM_FIELDS` = WO# + the 13
fields of 11.1.1 + the Client, required since UAT Wave D (#22, a client
record's name); `intakeDraftMissing` reuses
`intakeMissing`; `intakeDraftReady` adds the assignee), rows and the
submit in `apps/api/src/services/intake.ts`, routes under `/api/intake/
drafts`. **Submit** (`submitIntakeDraft`) refuses with a 409
`INTAKE_SUBMIT` (`details.missing`, `details.assignee_missing`) until every
required field and an active assignee are in, refuses a WO# that already
exists, then INSERTs the task the way the import does (status **Open** by
name, title = first line of the description, promoted columns from the
bag, `applyProfitFormula`), logs `created` with `source: 'intake'`,
dispatches the create rules, and writes the Assignee through
`updateWorkOrderFields` so the assignment is audited, mirrored and scoped
like any other. **No acceptance task is raised** — the OP Admin's
assignment is the handoff (14.3.3); rule 7.1 stays for rows the system or a
client created unassigned. Discard is an UPDATE (`discarded_at`, rule
8.1.1). Audit: `intake_draft_created|updated|submitted|discarded`, entity
`intake_draft`, whole snapshots (Admin › Audit links them to the draft).
Permission path `intake` (view / create / edit; a node in the Roles
tree); 0040 grants it to Operations Admin (`oa`, the BRD's OP Admin) and
Admin. The form draws every field from the work-order catalogue
(`useWoCatalogue`, keyed `fields.<key>`) so types and dropdown options
match the editor; dates go in as ISO, money as a number.

**Add work order** (migration 0041, `services/woCreate.ts`,
`components/wo/list/CreateWorkOrderDialog.tsx`) is the same act without the
draft: the **Add work order** button on Incoming Work Orders (both tabs,
`components/wo/list/AddWorkOrderButton.tsx`; moved off the list on
2026-10-22, Elise), gated on `work_orders:create`, opens a form
and POSTs `/api/work-orders`. **The form is configuration**:
`field_def.create_mode` (`off` | `optional` | `required`) says per field
whether it is offered and whether Create refuses without it, set from the
"Add work order" column in Admin › Custom fields and read back by
`GET /work-orders/new/form` — so putting a field on intake needs no deploy.
0041 switches on the 18 keys of `WO_CREATE_DEFAULT_KEYS`
(`packages/shared/src/woCreate.ts`), all `optional`; the seed re-applies the
same list (keep in step). WO # is not a field_def (`task.wo_number`, NOT NULL
UNIQUE) so it is always shown, always required, and drawn as its own row.
**Duplicates, two kinds:** the WO # is identity — `GET /work-orders/new/check`
(debounced, live) and `createWorkOrder` both refuse a repeat with 409
`WO_NUMBER_TAKEN`, trash included, matching on
`normalizeWoNumber` (case, punctuation and a leading "WO" dropped, mirrored in
SQL so the browser and the API agree); a **near match** — same Store and Trade,
still open, inside `WO_NEAR_DUPLICATE_DAYS` — only warns with links, because a
store really can break twice. There is no override (Elise, 2026-09-20). The
INSERT is the intake submit's, verbatim: status **Open** by name, title = first
line of the description, promoted columns, `applyProfitFormula`, `created`
logged with `source: 'manual'`, then the create rules, then the Assignee
through `updateWorkOrderFields`. Per-field edit grants are checked on the way
in (`assertFieldWrites`), and a key the form does not offer is dropped rather
than written. Creation stays lighter than assignment on purpose: rule 11.1.1
still holds the work order back from a dispatcher until its 13 fields are in,
whatever is required here. **Save as draft** (2026-10-27, Elise; shown with
`intake` create) files what the form holds as a `wo_intake_draft` instead
(`createIntakeDraft`: WO # may be blank, the Assignee becomes the draft's
assignee, every other bag key rides along — the draft form lists the ones it
does not draw under "Also on this draft" and Submit carries them); the site,
the asset and chosen files are not kept, and the button's title says so. The
Drafts tab's own button reads **New draft** (it read "New work order", beside
Add work order).

**Dashboards** (migration 0042, `services/dashboards.ts`,
`components/dash/DashboardBoard.tsx`) are records now, not one person's
prefs: `dashboard_folder` → `dashboard` → `dashboard_widget`. **Sharing is
not scope** — `shared_all` / `shared_roles` (role codes) decide who may OPEN
one; what its cards COUNT still goes through `woScopeSql` per viewer (0026),
so two dispatchers open the same board and each sees their own book, and
sharing can never leak a row. Edit is the owner's or a super admin's.
A widget is `{kind: number|bar|donut|table, config:{metric: count|sum|avg,
value_field, group_field, filters, limit}}`; `metricWidget` in
`woMetrics.ts` answers it (`compileNumericExpr` in `woFields.ts` refuses a
non-numeric field rather than totalling zero), the headline number is its
own query (an average of averages is not an average), and one bad card
reports its own error instead of failing the page. `GET /dashboards/:id/data`
answers every card in ONE call so the whole board is measured at one
instant. The three we ship (Dispatch Center, Approvals & bottlenecks, Money)
live in `packages/shared/src/dashboards.ts` and are upserted by
`ensureSystemDashboards()` on first read, keyed by `system_key` — **not** in
the migration and **not** in the seed, which is the pair that kept drifting;
it INSERTs only what is missing, so an edited one stays edited. Every card
uses data that exists today: vendor, site and invoice cards wait for those
modules, because a board with blanks reads as broken. Charts are Recharts,
**lazily loaded** (`WidgetCharts.tsx`, its own 380KB chunk) — the palette and
row shape live in `chartPalette.ts` precisely so `WidgetCard` can draw a
table without pulling the library in; import them from the wrong side and
the split silently stops working. The eight `--chart-N` tokens per theme
(`theme/tokens.css`) were validated, not eyeballed: lightness band, chroma
floor, 3:1 on their own surface, and every adjacent pair separated under
deuteranopia, protanopia and tritanopia. Permission path `dashboard`
(view / **create** = build and share); 0042 grants create to admin / tl /
atl / am. The old per-user cards (`DashCards`, user_pref
`dashboard.cards`) stay exactly as they were, on the Main Dashboard tab.

**Attachments** (migration 0043, `services/attachments.ts`,
`components/wo/PhotosCard.tsx`) turn the three disabled upload buttons on.
Files live in a **private Vercel Blob store**; `attachment.storage_key` is the
blob pathname and **no URL is ever stored or handed out** — every read goes
back through `GET /work-orders/:id/attachments/:attId`, which runs
`resolveTaskId` first, so a photo is exactly as visible as its work order and
a copied link is useless to anyone else. The token is
`BLOB_READ_WRITE_TOKEN`; without it `storageReady()` is false, the list says
so and the buttons explain themselves rather than failing on click. An upload
is base64 JSON (one hop, no multipart) capped at `ATTACHMENT_MAX_BYTES` (4MB)
against an allow-list of types — and the BROWSER shrinks a photo first
(`lib/upload.ts`, 2000px longest edge), because a phone picture is several
times what a serverless request body will take; HEIC cannot be decoded on a
canvas so it goes up as-is or is refused. Images group before/after by
`client_visible` (internal = the assessment, client-visible = sign-off);
anything else lists underneath. **No size limit since 2026-12-01** (Elise;
`lib/upload.ts` `uploadFile`, `startAttachmentUpload` in
`services/attachments.ts`, `tests/upload-direct.test.ts`): the browser no
longer shrinks or caps anything. `POST /work-orders/:id/attachments/upload-start
{file_name, content_type, byte_size}` (attachments create) returns a path
under the work order's folder, a Blob client token for exactly that path and
type (1 h), and an HMAC ticket (keyed by the Blob token, over task + actor +
path); the browser `put`s the file itself (`@vercel/blob/client`, lazy-loaded,
private, multipart past 50 MB), then POSTs …/attachments with `storage_key` +
`ticket`, and the API checks the ticket, the folder, that the key is not filed
already, and `head` for size and type. The base64 `data` body still works up to
`ATTACHMENT_MAX_BYTES` (older tabs; server-fetched files). **From client needs
no approval** (same day, `attachmentLandsApproved`): any upload of kind
`client` — the Drive card's **From client** button, a drop on its column, Add
work order — is filed approved and named C1…, by whoever adds it (the
creator-within-an-hour window is gone). Logged `attachment_added|removed` under field
`attachment:<id>`. Permission path `work_orders/attachments` (create /
delete); reading needs only `work_orders` view. Since 2026-10-22 the Photos card
sits on its own **Drive** tab (`work_orders/tabs/drive`, unset inherits
like every tab; links that pointed at photos say `?tab=drive`; since 2026-11-16 its head has **Add photo** / **Upload files** and a file dropped anywhere on the tab uploads (window listeners, so a near miss no longer opens the file in the browser) — same upload, internal, Pending — beside the message box), Overview
leads the strip and is the landing tab (bare URL). Since 2026-11-03 (Elise)
the tabs are named Quote (was Quotes) and Logs (was Audit trail); since
2026-11-09 the strip reads Overview · CICO · Quote · Finances · Drive ·
Messages · Penalties · Parts · Tech Hub · Logs · All fields (Elise: People and
Dates are no longer tabs; their cards and Assignment history sit on Overview,
each behind its old `work_orders/tabs/people` / `dates` row, like Timelog on
CICO, and `?tab=people` / `?tab=dates` open Overview);
other tab ids and `?tab=` links are unchanged. Site and
Notifications have no button (same day); `?tab=site` / `?tab=notifications`
still open them.

**Photo approval and proof before Done** (migration 0061, rules 1.3.1–1.3.4
and 11.3.4). Every upload lands `attachment.review_status = 'pending'` and is
**quarantined**: `listAttachments` and the bytes route show a pending or
declined file only to a reviewer (`work_orders/attachments` **approve**) and
to the person who uploaded it — to anyone else it answers like a missing
file. `POST /work-orders/:id/attachments/:attId/review {decision, kind?,
file_name?, viewed}` approves or declines ONE file (1.3.4; `viewed: true`
comes from the full-size viewer, Wave D M14); approving needs a `kind`
(`before | after | signoff | other`) and may rename the file (1.3.3), and a
decision can be reversed by deciding again. Logged `attachment_approved|
declined`. The Photos card draws a "Waiting for approval" list on top with
the name, a "What is it?" select and Approve / Decline per row; approved
images group by `kind` (no longer by `client_visible`). 0061 stamps the files
that already existed as approved (internal image = before, client-visible =
after) and grants `approve` to admin / tl / atl / am / oa / senior_om / om —
not the probation tiers. There is no Tech Chat yet, so "uploaded in the Tech
Chat" (1.3.1) is every upload on the work order. Rule 11.3.4 is two more
checks in the Job is Done gate (`after_photo`, `bfi_proof` in
`DoneGateCheck`; `completionProofMissing` in shared `attachments.ts`):
Done / Incurred needs an approved after photo, or — when the new checkbox
field `Bill For Incurred` (`BFI_KEY`, AR section, seed + 0061 in step) is
ticked — an approved before photo AND an approved sign-off instead. Only
files with a blob behind them count. The header feeds the status menu the
approved kinds from the same `['wo-attachments', id]` cache entry, so the
"Needs after photo" tag clears the moment a photo is approved.

**OP Admin on the work order, and their interim rights** (migration 0161,
Elise 2026-11-19; `OA_SEAT_KEY` / `seatNamesInclude` in shared
`dataQuality.ts`, `services/oaInterim.ts`, `tests/oa-interim.test.ts`). A new
**OP Admin** people field (People section; picker lists role `oa` only,
`ROLE_LIMITED_PERSON_FIELDS`; `assertOaSeat`, 400 `OA_SEAT_NOT_OA`, in the
field editor, bulk edit and Add work order; seed.ts in step) that counts as on
the job (`ASSIGNED_SEAT_KEYS`). OP Admin is request mode by role (status and,
since 0157, check-in / check-out). **While OBI → Ecotrak (`ecotrak_outbound`,
`OA_INTERIM_INTEGRATION`) is off**, `oaInterimFor(actor, taskId)` — role `oa`,
the switch off, named in the field — lets them: move the status directly
(`PATCH …/status`), check in / out directly (`createVisit` / `updateVisit` skip
the request), and approve / reject the dispatchers' `status_change` requests on
that work order (`requireDecideOrOa`; the inbox row carries `can_decide`).
`WorkOrderDetail.oa_interim` drives the screens (`StatusChangeMenu
forceDirect`, `StatusChangeBanner oaDecides`, the CICO card). Turning the
switch on ends it everywhere; no other role changes.

**Switching tabs keeps what was typed** (Elise, 2026-11-19, no migration;
`keep()` in `WorkOrderDetailPage.tsx`, `lib/woTabActive.ts`). A work-order tab
is mounted the first time it is opened and then only hidden (`.wo-tabkeep`,
`display: contents` / `[hidden]`) when another is picked, so a half-written
message, a payment request, penalties, CICO forms and the rest are still there
on the way back; the set starts again for another work order (panels keyed by
its id). Inside a tab, `useWoTabActive()` says whether it is the one showing:
the Drive drop zone (window listeners) ignores drags while hidden, and the
Quote tab portals its autosave chip beside the tab strip only while shown. A
hidden tab's queries keep their own refresh rules. Checklist / Timelog /
Related (no buttons) still mount per visit.

**Drop on a Drive column** (Elise, 2026-11-19, no migration; `PhotosCard.tsx`
`kindUnder` / `data-drop-kind`, `AttachmentUpload.kind`). While a file is
dragged over the Drive tab, Before · After · Sign-off · From client are each a
drop target (a banner says what the drop will do). A file dropped on one
uploads **pending** like any upload but with `attachment.kind` set to that
group (logged `dropped_on`), so the review viewer opens with **What is it?**
already on it — the reviewer looks and approves (or changes it). Nothing reads
the kind of a pending file (lists, gates and names go by approved files). A
drop anywhere else on the tab uploads with no group, as before.

**Files are named by their group** (Elise, 2026-11-14, no migration;
`ATTACHMENT_KIND_PREFIX` / `autoAttachmentName` / `nextAutoNumber` in shared
`attachments.ts`, `autoNameFor` in `services/attachments.ts`,
`tests/attachment-auto-names.test.ts`). Approving a file into a group renames
it B1, B2… (before), A1… (after), SO1… (sign-off), C1… (from client),
numbered per work order in the order filed (one past the highest used, gaps
not reused), the stored file's extension kept; numbers are handed out under
the task row lock (`FOR NO KEY UPDATE`). A file already holding a name of its
group keeps it on re-approval; moved to another group it takes that group's
next number; Other keeps the typed name. Client files from Add work order are
named C1… as they land. The viewer draws "Named A1, A2… automatically" in
place of the name box for the four groups. Nothing on file was renamed.

**Trend cards and the board's period** (migration 0044, rule-free, the
dashboards' second half). A fifth widget kind, `line`, cuts by WHEN instead of
by a category: `config.time_field` + `bucket` (day/week/month),
`compileDateTruncExpr` in `woFields.ts` (refuses a non-date), newest-first out
of SQL so the limit keeps RECENT points, reversed on the way out so it reads
left to right. It wears one hue — consecutive months are not separate
categories — and has no "everything else" bucket. The **period** is one
control for the whole board (`resolvePeriod` in shared, computed in UTC so
browser and API agree on which month it is): presets All time / month /
quarter / year / last 30, with ‹ › stepping on the three that can step. It
ANDs `date_received` into every card's own filters rather than replacing them,
and defaults to All time so a board means what it meant before anyone touched
it.

**Invoices** (migration 0045, `services/invoices.ts`,
`components/rcv/InvoicingTab.tsx`, `components/wo/InvoiceCard.tsx`) are the
last money record to become real: Receivables › Invoicing kept its stages in
React state and derived "Invoice #" from the work order's id, so a reload
undid the lot. Decisions (Elise, 2026-09-20): **one invoice per work order**
(one LIVE — not void — invoice since 0083, a partial unique index; a repeat
Create returns it) (consolidating a month of jobs becomes a join table when it is wanted, not a
rewrite); the amount **starts from the approved quote** — incurred plus every
option flagged `include_in_summary`, overtime folded into the unit price —
and stays editable until it is sent; the **number is per billing entity and
year** (`SFM-2026-0007`), claimed by an UPDATE on `invoice_sequence` inside
the issuing transaction so two simultaneous Creates cannot collide, and never
reused. Lines are a **snapshot**, not a join: a sent invoice keeps saying what
it said when it was sent. `draft → sent → paid`, or `void` (which keeps the
number and can be reopened); the transition table is enforced in `move()`, not
just hidden in the UI, and only `invoicing:approve` may send. **Money is
computed in integer hundredths** (`lineAmount`, `invoiceTotals` in shared):
`1.5 × 99.99` is 149.985, which must bill as 149.99 — rounding the double
gives 149.98 and short-changes the client a cent. The queue is scoped by
`woScopeSql` like every other read. Logged `invoice_created|updated|
status_changed` under field `invoice:<id>`. Permission path `invoicing` (view
/ create / edit / **approve** = send); 0045 grants the full set to admin + ar
and view/create to am + tl. The Ready lane is DERIVED, not stored (since
2026-10-14, W2-1): a Done work order whose quote is approved, sent or
client-approved and that has no invoice row yet, read from the quotes list;
everything past it is a record.

**Contracts and labor rates** (migration 0046, `services/contracts.ts`,
`/contracts` in the sidebar, permission path `contracts`) are the client rate
cards: hourly / overtime / double-time / trip charge / markup on parts, for a
client (or all), an entity (or all), some sites and trades (or all), between
two dates. `contractForTask(taskId)` picks the most specific card in force
on the day the work order was RECEIVED, at the rates version in force then
(`contract_rate_version`, UAT Wave D M30)
(`pickContract` + `resolveRates` in `packages/shared/src/contracts.ts`, pure
and tested). Two readers: **the quote builder** snapshots `quote.contract_id`
+ `quote.ot_multiplier` (overtime ÷ standard, else the house ×1.5) when a
quote is created, so an approved quote never re-prices; **the invoice**, when
a work order has no quote and a T&M contract covers it, bills hours on site
(every checked-out `wo_visit`, to the quarter hour) at the standard rate plus
the trip charge per visit (`prefillFromContract`). Logged as admin changes
(`contract_created|updated|deleted`).

**The Financial tab, the rest of BRD §6.4** (migration 0053,
`services/billingProposals.ts`, `components/wo/BillingProposalBlock.tsx`,
`components/quote/QuoteDecision.tsx`). A contract now has a **party**:
`client` (what we bill, matched as before) or `vendor` (what the vendor bills
us, matched by `contract.vendor_name` against the work order's vendor —
`taskVendor`: the latest visit's `Tech Name`, else the newest payment
request's payee; vendors are still names on a work order). `contractScore`
refuses the other party, so a vendor card never prices a client invoice.
**`contract.auto_invoice`** ("Bill automatically on completion") is the
switch: when `changeStatus` lands a work order in the `done` group from
outside it, `proposeBillingOnCompletion` (after the commit, never throws)
writes at most one pending **`billing_proposal`** per kind — `invoice` from
the client card (the approved quote's lines, else hours × rate + trip charge:
`draftInvoice`, the same lines Raise invoice would write) and `vendor_bill`
from the vendor card (hours × rate + trip charge, `contractBillingLines` in
`packages/shared/src/billing.ts`, tested). A proposal is not a document: no
number, no queue totals. **Confirm** (`POST /billing-proposals/:id/confirm`,
needs the kind's `create` grant — `invoicing` or `payments`) files the
invoice / vendor bill with exactly the proposal's lines, through the normal
`createInvoice` / `createVendorBill`; **Dismiss** files nothing and keeps the
note. Drawn on the Finances card (Confirm invoice), the Payables card
(Confirm bill) and as a **Proposed** lane in Receivables › Invoicing. Logged
`billing_proposed|billing_proposal_confirmed|dismissed` under field
`proposal:<id>`. The invoice also snapshots `title`, `site` (Store + address
line), `vendor_name` / `vendor_contact` and `contract_id` when raised
(BRD "invoice contents"); a vendor bill keeps its `contract_id`. Quotes can
be approved / declined from the Finances card and from the Quotes list rows
(`QuoteDecision`: **Approve** only since UAT Wave C (M4) — sending is the
builder's own **Send to client**; decline needs a note), gated by
`quote.permissions.can_approve` / `quotes:approve`.

**Vendor bills** (migration 0047, `services/vendorBills.ts`, Payments ›
Vendor bills lane; the work order's card was removed 2026-11-03, Elise) are the AP
half of invoicing: the vendor's own invoice against a work order, `received →
approved → paid`, or `disputed` (internal comment, back to received on
resolve) or `void`. Same integer-cent arithmetic as the client invoice. Gates
reuse Payments: `payments:create` records, `payments:approve` approves,
`payments/process:edit` pays. Logged `vendor_bill_created|updated|
status_changed` under field `vendor_bill:<id>`.

**Approval tiers by amount** (0047, rule 6.2.3, `services/approvalTiers.ts`,
Admin › Settings card, `/api/admin/approval-tiers` under `admin/settings`
edit) are bands of money per decision kind (`payment`, `vendor_bill`,
`invoice`) naming the roles that may say yes inside them; empty roles = anyone
with the base permission; super admins never restricted. Enforced at the
decision — payment approve, vendor-bill approve, invoice send — as a **403**
with `details.code = APPROVAL_TIER`; the queue rows carry `tier: {label,
allowed}` so the button locks with the reason first. 0047 seeds the BRD's
bands (under $500 anyone · $500–3,000 tl/atl/am/admin · over $3,000 tl/admin;
invoices $10,000+ ar/tl/admin) only when the table is empty; the seed never
touches it.

**The quote as a document** (migration 0048): `quote.number`
(`Q-SFM-2026-0001`, per entity per year from `quote_sequence`, issued at
create, existing quotes back-numbered by the migration), `document_type`
(quote / proposal / estimate), `currency`, `bill_to`, `ship_to`; per line
`uom`, `tax_pct`, `markup_pct`. Amount = qty × rate × (1 + markup) × (OT ?
multiplier : 1); a line's tax rides with its option and lands in
`totals.line_tax`, added to the grand total beside the manual sales tax — both
sides of the parity test (web `lib/quoteTotals.ts`, API `computeQuoteTotals`)
take the multiplier as a parameter and default to the old figures. The
printable document is `/work-orders/:wo/quote/print` (`QuotePrintPage`, its
own print stylesheet in `quote.css`, "save as PDF" is the browser's print
dialog — no server renderer). The Quotes list has status lanes and the number.

**Dashboards, the rest of the library** (migration 0049): card kinds `gauge`
(a figure against `config.target`, or the largest plain figure on the board),
`live` (re-reads every `refresh_seconds`, the fastest card sets the board's
`refetchInterval`), `narrative`, `image`, `link` (furniture — never queried,
`widgetAsksQuestion`). A card may name a **source** other than work orders —
`invoices`, `payments`, `vendor_bills` — with `SOURCE_FIELDS` as the only
columns it may total, cut by or run along and `source_status` /
`source_overdue` as its narrowing (`metricSourceWidget` in `woMetrics.ts`,
still joined to `task` for the viewer's scope). The board has a **filter bar**
(client, entity, trade, store, dispatcher — `PAGE_FILTER_FIELDS`) that ANDs
into every work-order card like the period does (`?filters=` on `/data`).
Date filter rules may say `today`, `today+7`, `today-1` (resolved to
`CURRENT_DATE` in `compileRule`), which is what the new **Service levels**
board runs on; the **Accounting** board is built from the money records.
Prebuilt boards are still upserted by `system_key` on first read.

**Which dashboards a role opens** (migration 0050). Visibility left the
dashboard row and joined the permission tree, so Admin › Roles (and per-user
Adjust) decide it: Dashboard › **Which dashboards** has one row per page —
Needs Attention and Main Dashboard (`DASH_BUILTIN_BOARDS`, refs `attention` /
`main`) and every record (ref = `system_key`, else the id;
`/admin/permission-fields` returns `dashboards`) at
`dashboard/boards/<ref>` view. Under each, **"Which work orders it counts"**
(`…/scope`, `DASH_SCOPE_CHOICES`): Same as work orders (unset) / Everything /
Only theirs. That path is read **exactly** (`resolveDashboardScope`, PermNode
`exact`), never inherited from the tick above it; `withDashboardScope` swaps it
in for `work_orders/scope` and `boardViewer` in `services/dashboards.ts` is
what `/dashboards/:id/data`, the preview and `?board=main|attention` on
`/kpis`, `/metrics/*` and the new count-only `/work-orders/count` count with.
It widens or narrows the **counts only**: the list a card opens stays scoped
by "Which work orders", and `/work-orders/count` returns no rows for that
reason. 0050 copies each dashboard's old sharing into grants, sets
`dashboard/boards` to no (a new dashboard stays with its builder) and both
built-in pages to yes; a shipped board inserted later takes its
`shared_roles` as grants in `ensureSystemDashboards`. The Share button writes
the same role grants through `updateRole` (so each is a `role_updated` audit
row); `shared_roles` / `shared_all` are kept in step and decide nothing.

**Planned maintenance** (migration 0051, `services/plannedMaintenance.ts`,
`/planned-maintenance` in the sidebar, permission path `planned_maintenance`:
admin / tl / atl / am full, the OM tiers + ops_coord + oa view). A
`pm_schedule` is one job at one place on a rhythm — client / entity / store /
site / address / trade / description / NTE / assignee (a display name, checked
like intake's), `every` × `unit` (day / week / month / year) from
`starts_on` to `ends_on`, `lead_days` ahead — with a sequence code
`PM-0001`. The date arithmetic is pure in `packages/shared/src/
plannedMaintenance.ts` (`nextDueOn`: whole periods from the anchor, month
ends clamped without drifting; tests in `tests/planned-maintenance.test.ts`).
`raiseDueWorkOrders` raises one work order per due date inside the lead
window (12 at most per schedule per run): a `pm_occurrence` row is claimed
first (UNIQUE schedule_id + due_on, so the page read, the button and the
cron cannot double-raise), then the same task INSERT the intake Submit runs
(WO # `<code>-<due>`, `ext_name` = code, status **PM Sched** falling back to
Open, `Scheduled Date` / `Due Date` = the due date, `task.pm_schedule_id`,
'created' activity with `source: 'planned_maintenance'`, automations, then
the assignee through the field path), signed by the 'Planned maintenance'
service principal. No 7.1 acceptance task: planned work was accepted when it
was scheduled. It runs on every GET of the list, after create/update, on
**Raise now** (next date, lead window or not), and daily from Vercel's cron
(`vercel.json` → GET `/api/webhooks/planned-maintenance-run`, allowlisted in
authGuard, checks `CRON_SECRET` — unset = 403, the other triggers still
work). **Skip** records a skipped occurrence. Deleting a schedule keeps its
work orders (`pm_schedule_id` → NULL). Admin audit entity `pm_schedule`
(`pm_schedule_created|updated|deleted|skipped`). Not built: the work-order
detail does not yet show its schedule; sites / assets stay text until batch 2.

**Messages** (migration 0052, `services/woMessages.ts`, `components/wo/
messages/`). The Messages tab is the work order's own conversation on EVERY
work order: a message is internal (the team) or client-visible, and the
Overview composer moved here (the Updates feed only reads now, with a "Write
a message" button). The store is still the `comment` table: 0052 adds
`source` (`staff` | `client` — a note the client wrote in their CMMS has no
principal, `external_author` / `external_target` / `external_id` say who and
where, unique on the last two so a re-sync never duplicates), `edited_at`,
and the **outbox** `comment_delivery` — one row per (message, client system)
for a client-visible message on a work order whose `Client Portal Type` names
Ecotrak / Corrigo / ServiceChannel (`clientMessageTarget` in
`packages/shared/src/messaging.ts`); `pending` until an adapter sends it,
then `sent` (external id) or `failed` (error). **No adapter is registered**
(`modules/integrations/clientMessages.ts` is the port; Ecotrak stays out
until go-live, Corrigo and ServiceChannel are not built), so every delivery
sits at pending and the bubble says "Queued for X · sends once that
integration is live". Rules: **no edits once sent** (any `sent` row locks it,
409 `MESSAGE_SENT`), only the author edits, never a client-sourced note;
editing can flip visibility (queues / drops the pending row). Routes:
`GET|POST /work-orders/:id/messages`, `PATCH …/messages/:messageId`; the Quo
technician thread moved to `…/messages/quo` and rides in the same GET under
`quo`. Permissions: `work_orders/comments` create (post) / edit (own unsent),
child `work_orders/comments/client` create = "Message the client" in Roles
(unset inherits; 0052 sets it false for om_probation and ops_coord). Audit:
`comment_added` (+ `source`, `delivery`), `message_edited` (before/after body
and visibility), `client_message_sent|failed|received`. The obligations
engine counts only a `staff` client-visible message as a chase. Inbound
(`receiveClientMessage`) is the function an adapter calls; no route yet.
Deferred: email as a delivery target, and the adapters themselves.

**@mentions in messages** (migration 0089, `packages/shared/src/mentions.ts`
pure, `services/woMessages.ts`, `components/wo/messages/MentionTextarea.tsx`,
`tests/wo-mentions.test.ts`). Typing @ in the Messages composer (or the edit
box of one's own message) opens the people who can open THIS work order —
`GET /work-orders/:id/mention-candidates` (`work_orders/comments` create):
active humans with `work_orders` view and the Messages tab, the work order
inside each one's OWN `woScopeSql` (one statement, one predicate per person).
The body stays plain text ("@Display Name", it may go to a client CMMS); who
an @Name is travels beside it as `mentions: uuid[]` on POST / PATCH (max
`MENTION_MAX` 20) and lives in `comment_mention` (both keys ON DELETE
CASCADE, so the seed's TRUNCATE needs nothing). An id that is not a
candidate is 400 `MENTION_NOT_ALLOWED`; only ids whose @Name is still in the
body are kept (`mentionsInBody`), so deleting the name drops the mention; a
PATCH without `mentions` keeps the old ones still named. The rows commit with
the message; after the commit `notify()` raises an `app_notice` of kind
`wo_mention` ("<who> mentioned you on <WO #>", link
`/work-orders/<WO #>?tab=messages&msg=<id>`) — an edit tells only the people
it ADDED. `WoMessage.mentions` drives the highlight (`splitMentions`, the
reader's own name in accent) and `WoThread` scrolls to and outlines `?msg=`.
`comment_added` / `message_edited` carry the mentions (id + name).

**Calls through Quo and the AI quote draft** (migration 0054,
`services/woCalls.ts`, `services/aiQuote.ts`, `lib/aiQuotePrompt.ts`,
`components/wo/calls/`, `pages/AiQuoteReviewPage.tsx`). Quo's API **cannot
start a call**, so the **Call** button (since 0095: **Call client** on Messages › Client calls, **Call technician** on Tech Hub › Technician calls) records the
intent first — a `wo_call` row (who, E.164 phone, purpose `call` | `quote` =
"Just call" / "Call and draft a quote") — then hands `tel:+1…` to the Quo
desktop app (it must be the Windows tel: handler). Quo's webhooks come back to
`POST /api/webhooks/quo` (public path; signature checked in
`lib/quoSignature.ts` against `QUO_WEBHOOK_SECRET`, legacy
`openphone-signature` and Standard Webhooks both accepted; unset = 403):
`call.completed` matches the newest unmatched row for the dialled number
placed ≤30 min before / 5 min after the call started and stamps
`quo_call_id`; `call.transcript.completed` stores the dialogue by that id (or
by number when it beats the completed event); `call.summary.completed`
stores Quo's summary. **A call nobody placed from a work order is dropped** —
the webhook sees every call on the line. A `dialing` row with nothing from
Quo after 3 h reads `expired` (derived, `displayCallStatus`). A transcript can
be pasted by hand (`parsePastedTranscript`, "Name: text" lines). The call log
is a Calls card at the top of the Messages tab (polls every 15 s while a call
waits on Quo). **The AI draft** (`quote_ai_draft`, one per call):
`POST …/calls/:callId/quote-draft` sends the transcript, the work order and
its client contract rates (`contractForTask`) to Claude (`ANTHROPIC_API_KEY`,
`QUOTE_AI_MODEL` default `claude-haiku-4-5` (cheapest, Elise 2026-10-13; the
server-side fallback is sent only to models that take it), structured JSON output, server-side
refusal fallback) and stores the answer as **the quote builder's PUT body**
plus `assumptions` / `missing_info`. Prices are never invented: stated client
price → vendor cost + contract markup → contract hourly / trip rate → rate 0
and a `missing_info` entry. The review page shows the draft in the builder's
own editors beside the transcript, autosaves edits to the draft (`PUT`), and
**Submit quote** runs the ordinary `createQuote` + `updateQuote` — same
number, permissions and `quote_updated` row as typing it — then lands in the
builder. A quote with content is replaced only after a confirm (409
`QUOTE_HAS_CONTENT` → `replace: true`); approved / sent is never touched (409
`QUOTE_LOCKED`). Generation runs inside the request (20–60 s), hence
`functions["api/index.js"].maxDuration = 300` in `vercel.json`. Permissions:
`work_orders/calls` view / create (0054 grants both to every role); drafting
and submitting also need `quotes` edit (create when the WO has no quote).
Audit: `call_placed`, `call_completed`, `call_transcribed` (the 'Quo' service
principal, or the person who pasted), `quote_ai_drafted|redrafted|submitted|
discarded`. Next: past quotes from the ClickUp import as pricing references
(vector search) go into `buildUserMessage`. **Import transcript** (migration
0077, `components/quote/ImportTranscriptButton.tsx`, on the quote builder and
the Client quote card): a conversation held outside Quo (Teams / Zoom / Meet
.vtt or .srt, a .txt, or pasted) → `POST /work-orders/:id/transcripts`
(`quotes` edit) → a `wo_call` row with **`phone` NULL**, `transcript_source
'imported'`, purpose `quote`, already `transcribed` (a CHECK allows a NULL
phone only for imported rows; the webhook matches by number so never sees
them), parsed by `parseTranscriptFile` in shared, logged `call_transcribed`
with `source: 'imported'` + `file_name`. The browser then opens the AI draft
page on it, which drafts straight away; everything after is the call path.
**From a Quo call** (no migration, 2026-10-22, Elise's ask; the dialog's
second mode under "Where is the conversation?"): a call the person already
had on their Quo line but did not place from the work order. They type the
other party's number; `GET /work-orders/:id/quo-calls?phone=` (`quotes`
edit) finds THEIR Quo lines by the email they signed in with
(`listQuoPhoneNumbers` + `quoLinesForEmail`, the line's `users[].email`;
Quo runs on the same Byblos Vista accounts), lists the calls between each
line and the number over `QUO_CALL_LOOKUP_DAYS` (90, `listQuoCalls`: Quo's
`GET /calls` wants ONE `phoneNumberId` and ONE participant) and answers
`QuoCallsLookup` — newest first, `QUO_CALL_LOOKUP_MAX` 25, each with
`answered` (an unanswered call has no transcript) and `already_on` (the
`wo_call` row holding that `quo_call_id`, same work order or another).
`POST …/quo-calls/:quoCallId/import {phone, contact_name?, contact_role?}`
(`importQuoCall`) checks the call is on one of those lines AND with that
number (`getQuoCall`), fetches `GET /call-transcripts/{id}`
(`getQuoTranscript`; a 404 reads `absent`), refuses 409 `QUO_NO_TRANSCRIPT`
(in-progress says so), `QUO_CALL_USED` (on another work order — `quo_call_id`
is UNIQUE since 0054, so one Quo call is one row), `QUO_CALL_MISMATCH`,
`QUO_API_MISSING` / `QUO_NO_EMAIL`, and INSERTs a `wo_call` row with the
number, purpose `quote`, status `transcribed`, `transcript_source 'quo'`,
Quo's id, user, direction, stamps and duration — a same-work-order row with
no transcript yet is filled in instead, one with a transcript is returned as
is. Logged `call_transcribed` with `source: 'quo'`, `fetched_from_quo:
true`, `quo_call_id`, `call_at`. `quoDialogueToLines` (shared) is the one
dialogue → lines mapping, used by the webhook too. Reading needs only
`QUO_API_KEY` + the Quo switch (`quoReadReady`; `QUO_FROM_NUMBER` is for
sending); each Quo read is bounded (15 s) and never retried. Tests:
`tests/quo-call-lookup.test.ts`.

**Sign-off sheets** (migration 0070, `services/signoff.ts`,
`lib/signoffPdf.ts`, `lib/signoffAssets.ts`, `lib/quoApi.ts`,
`routes/signoff.ts`, `packages/shared/src/signoff.ts`,
`components/wo/SignoffPanel.tsx` at the foot of the CICO card). What the
Make + Paperform automation did for ClickUp: a **one-page blank sheet in the
billing entity's branding** (`21. Comp` → layout `sfm | bkr | bkr_emcor` —
AF, TPM, EDS closed in 0134, RF in 0137 —, BKR's EMCOR variant carries a Closeout Number line;
`signoffLayoutFor`) with the client's WO number (`ext_name`, else
`wo_number`) and `17. Address` printed, drawn by **pdf-lib** (US Letter,
standard fonts, `safeText` folds non-Latin-1) with the header / footer /
logo images **inlined as base64** in `signoffAssets.ts` (extracted from the
sample PDFs; regenerate, never hand-edit). It is **generated automatically
when the work order is assigned to a dispatcher** — `Assignee` set on any
write path: `dispatchAutomations` (post-commit, every path reports there)
calls `ensureSignoff` on a `created` event with an Assignee or a `changed`
event on `fields.Assignee`; never throws — and by the Generate / New sheet
button; the newest un-superseded `wo_signoff` row is
the sheet, stored in the Blob store, and `stale` flags a number / address
change. **Share with tech** picks a technician (hired vendors' phones + visit
techs, deduplicated by E.164, or another number) and texts the sheet's link:
through **Quo's API** (`POST {QUO_API_BASE}/messages`, bare `Authorization`
key, `QUO_FROM_NUMBER`) when `QUO_API_KEY` is set, else the browser opens
`sms:+1…?body=…` so the Quo desktop app sends it; both record a
`wo_signoff_share`. The link is `GET /api/public/signoff/<32-char token>`
(allowlisted by pattern in `authGuard`; the token lives in clear in
`wo_signoff.token` because it only names a blank sheet; a superseded
sheet's link answers 404). **The signed copy comes back as a text with a
file**: `message.received` on the same Quo webhook → `handleQuoEvent` →
`onInboundMessage` (both payload generations read) matches the sender's
number to the sheets shared with it in the last 45 days; exactly one open
sheet → `fileSignedCopy`: `addSystemAttachment` (kind `signoff`, pending
review per 1.3.1, uploaded by the 'Quo' service principal), `24. Sign-Off
Link` set to the attachment's API URL (`via: 'signoff'`, automations
dispatched), `wo_signoff.signed_at`; several open sheets → the file is held
in `wo_signoff_reply` with its candidates and each candidate's CICO card
shows a strip with **Yes, file it here / Not this one** (`claim` /
`dismiss`). A text with no file, or from a number with no open sheet, is
acknowledged and dropped. Permission: `work_orders/fields/cico` view / edit
(+ `work_orders` edit). Audit on the task: `signoff_generated`,
`signoff_shared`, `signoff_received`, `signoff_reply_held|dismissed`, plus
the ordinary `attachment_added` and `field_updated`. Self-check:
`tests/signoff.test.ts` renders every layout and asserts ONE page. **The
sheet is a form, in the new designs** (migration 0156, Elise 2026-11-17;
`tests/signoff-form.test.ts`): `lib/signoffPdf.ts` draws the approved
designs — Seamless "the seam" (black band, cyan-to-blue line through four
numbered steps) and BKR's field service ticket (red numerals, tear-off
manager stub, red footer band) — in design units (816 × 1056 px → points),
with the design's fonts embedded through `@pdf-lib/fontkit` from Latin-1
subsets inlined in `lib/signoffFonts.ts` (GENERATED by
`scripts/build-signoff-fonts.mjs` from `apps/api/assets/signoff-fonts/*.ttf`;
replace a TTF and re-run, never hand-edit). The **Form link** is now OBI's own
page, `/signoff/<token>` (`pages/SignoffFormPage.tsx`, no sign-in, the
sheet's token is the credential; `components/SignaturePad.tsx`): the manager
types their name (and the closeout number on an EMCOR sheet) and signs;
`POST /api/public/signoff/:token/submit` (`submitSignoffForm`; `GET …/form`
reads it; the auth guard allows `(/form|/submit)?` after the token) claims the
sheet (`wo_signoff.signed_name` set where NULL — one signature per sheet, 409
`SIGNOFF_ALREADY_SIGNED`, undone if filing fails), draws the signed PDF and
files it through `fileSignedCopy` as a `signoff` attachment **approved as it
lands** (`addSystemAttachment({approved: true})`: named SO1…, then
`fileAttachment` copies it to SharePoint when that integration copies files),
signed by the "Sign-off form" service principal, `signed_via = 'form'`. The
Sign-Off Link field and `form_link` point at the form; sending the form link
draws a sheet first when there is none. The Paperform links (0116) stay in
shared but nothing sends them. The page and the printed quote use the same
fonts, self-hosted in `public/fonts/` (declared in `theme/fonts.css`), and
the logos in `public/brand/sheets/`.
**The manager rates the work** (migration 0158, Elise 2026-11-19;
`signoffRatingSeats` / `SIGNOFF_LOW_RATING_*` in shared `signoff.ts`,
`tests/signoff-form.test.ts`): the form asks "How was the work?", 1 to 5
stars, required (`signoffFormProblem`, the route schema); step 3 of five on the
Seamless sheet, first in the BKR stub. Stored in `wo_signoff.signed_rating`
(cleared with the claim if filing fails), in the `signoff_received` row, and
printed on the signed PDF (the blank sheet draws five empty stars to circle).
After the filing, 3 stars or fewer raise a `signoff_low_rating` notice for the
work order's TL and ATL, 2 or fewer for its AM as well (`notifyLowRating`,
seat names matched to active people, one per sheet, never throws).
Notifications only: nothing to approve.
**The printed quote wears its company's design** (same day, no migration):
`QuoteDocument` picks `quoteBrandFor(Comp)` (`signoffLayoutFor`): SFM and BKR
get the branded header (`BrandHead`), numbered sections for BKR, the black
Total bar / red-ruled totals box, a client acceptance block and the branded
footer (`.qdoc-b*` in `quote.css`, paper colours whatever the theme,
`print-color-adjust: exact`); any other Comp prints as before. **The form link** (migration 0116, Elise 2026-11-02, `tests/signoff-form-link.test.ts`): `SIGNOFF_FORM_URLS` (shared `signoff.ts`) is each layout's Paperform the team texted before The One (SFM, BKR, BKR EMCOR since 0134 / 0137); `signoffFormLink` prefills `ed9ra` = the client's WO # and `bf7ou` = the address, and `WoSignoffResponse.form_link` carries it (Comp only, no drawn sheet). The panel shows it with Copy link; Send to tech asks Form link or PDF (`kind` on the share; 0116 lets a link share have no `signoff_id`, and reply matching joins the sheet so it never matches one). Needs on
Vercel: `BLOB_READ_WRITE_TOKEN` (set), `QUO_API_KEY` + `QUO_FROM_NUMBER`
(not yet), and `message.received` added to the Quo webhook.

**Vendors, technicians and the technician map** (migrations 0056 + 0057,
`services/vendors.ts`, `services/vendorMap.ts`, `services/geo.ts`,
`routes/vendors.ts`, `packages/shared/src/vendors.ts`, `pages/VendorsPage.tsx`,
`pages/VendorDetailPage.tsx`, `pages/admin/AdminVendorsPage.tsx`,
`components/wo/tech/`, `components/map/VendorMap.tsx`). The One's own copy of
what **VR - CRM** and **Tech Locator** do. Those two apps keep running,
untouched, until The One replaces them: **nothing here reads or writes their
code or their database**, and the module starts with no imported data.
One `vendor` table (0001, grown by 0057) holds both kinds: `kind 'vendor'` (a
company the VR team recruited — Tech Locator's "VR Data") and `kind 'tech'` (a
technician a dispatcher has worked with). Columns carry what the list and the
map read; the long tail of the CRM profile lives in `vendor.details` (jsonb),
keyed by `VENDOR_DETAIL_SECTIONS` in shared, so a new profile section needs no
migration. `trades` (0001) is kept as primary + secondary (the Quo thread and
payables read it). Removal is a soft delete (`deleted_at`).
*Geo (0056):* `geo_zip` (GeoNames) and `geo_city` (Census places + towns) are
centre points in our own database — **no outside geocoder**. `geoLookup` takes
a ZIP first, else city + state through `cityKey` (must match
`geo_city.name_key`); `workOrderPlace` reads the work order's `Zip Code`, the
ZIP at the tail of `17. Address`, else city + state. A vendor's home city is
its primary `vendor_location` (lat/lng NULL when it cannot be placed → "Not on
the map"); a technician may have several.
*Rules:* a new vendor whose name or any phone matches one on file is a 409
`VENDOR_DUPLICATE` until `override_duplicate` (then saved flagged); a
technician is a duplicate by phone only. `compliance_status` is **derived**
(`recomputeCompliance`): a current insurance date in the past → EXPIRED; W-9 +
MSA + COI received **and the COI approved** → APPROVED, which is also when a
New / Interested / Ready vendor turns Active (not on upload); only the latest
`vendor_expiry` date per (company, type) counts. Statuses, brand sources and
vendor trades are tables every dropdown reads (`vendor_status`,
`vendor_brand_source`, `vendor_trade`). Dispatchers never remove a technician:
they add a `vendor_note` or **blacklist** (flag + required reason, visible to
all, sorts last; clearing is `vendors/blacklist` edit).
*The map* opens **from a work order only** (Tech Hub tab › Technicians › Find a
technician; `GET /work-orders/:id/tech-map`), centred on the work order, radius
from `vendor_setting.map_radius_miles` (100). Who is on it is the role's
`vendor_map/*` grants (`resolveVendorMapScope`): VR vendors (`/vr`), all
technicians or only theirs (`/techs`, choices row), statewide, nationwide,
subcontractors, add a technician. "Theirs" = `vendor_dispatcher` links, added
when a person adds a technician, **hires one, or logs a visit with one picked
from the records** (`linkVisitVendor`, called by the visit routes after
`createVisit` / `updateVisit`; `wo_visit.vendor_id`). Nothing filters on vendor
status or paperwork; Hire **warns, never blocks** (`complianceWarning`).
Preferred vendors (`preferred_vendor`: client and/or trade, optional state,
optional city inside it since 0069, ranked) are marked and sorted first
(`preferredRuleScore`, most specific rule wins). A statewide / nationwide vendor with no placed city is pinned at the
work order, as Tech Locator did. Each open is logged (`vendor_map_log`);
over `map_daily_alert` a day shows in Admin › Vendors & map — alert only.
Postgres cannot type a bound parameter the statement never uses, so the map
query binds the state only for roles that see statewide vendors.
*Hiring:* `wo_technician` (the People tab's Technicians card); Call goes
through the Quo `CallDialog` (`preset`). The visit forms' Technician box is
`TechPicker`: free text as before, with the technicians on file underneath,
hired ones first; a dispatcher finds only their own plus those hired on the
work order (Elise, 2026-12-04; `theirTechniciansSql`, shared with Request
payment).
*The map canvas* is MapLibre GL over OpenFreeMap (Positron by day, Dark at
night), lazy-loaded in its own chunk; marker colours are the `--map-*` tokens
read off `:root`; vendors sharing a city centre are fanned out by
`spreadOverlaps`. Vendors › Coverage map is the same canvas over every placed
location — the admin's "where do we recruit next" view, not the work-order map.
*Permissions:* `vendors` (view/create/edit/delete — 0057 overwrites 0021's
placeholder: managers, admin and VR Officer in, everyone else out),
`vendors/scope` (everything / only theirs), `vendors/blacklist`,
`vendor_map` (view = open, create = hire) and its children, `admin/vendors`.
Audit: entity `vendor` (`vendor_created|updated|deleted|note_added|
blacklisted|blacklist_cleared|expiry_added|expiry_removed`), `vendor_setting`,
`preferred_vendor`; `tech_hired|tech_released|tech_added` on the work order.
*Payments dashboard:* a prebuilt `payments` board (shared `PREBUILT_DASHBOARDS`)
over The One's own payment requests; the `payments` card source gained
dispatcher, company, FM, trade, state, purpose, work order and vendor fields.
No Teams payment history is imported.
**Not built yet (VR - CRM parity still to come):** document uploads (COI / W-9
/ MSA) and the COI review loop, the task types, Alerts, Data Quality, the CSV
import wizard, saved lists / advanced filters / bulk edit, the call log on a
vendor, daily targets, notifications, and the data import from the two apps
(`vendor.ext_source` / `ext_id` are the hooks). No emails are sent.

**The vendor relations workflow** (migration 0058, the second half of the VR
CRM's features; nothing here sends an email — that is held on purpose).
Shared rules live in `packages/shared/src/vendorWorkflow.ts`; the API is
`services/vendorTasks.ts` (opening / auto-closing tasks, the missing-field
check), `services/vendorWork.ts` (everything else), `services/vendorImport.ts`
and `routes/vendorWork.ts`. On the Vendors page the views are `?view=` list ·
tasks · alerts · quality · map.
- **List tools**: tick rows (or "Select all N that match", `GET /vendors/ids`)
  → `BulkBar` edits ONE field across them (`POST /vendors/bulk`, which calls
  `updateVendor` per record so each change is logged as if by hand) or removes
  them; Export CSV (`vendors/export`, logged `vendors_exported`); "Look up a
  list" (paste names / phones / emails → on file or not → `ids=` filter);
  saved lists (`vendor_saved_view`, private or everyone, `vendors/lists`).
- **Required fields** (`VENDOR_REQUIRABLE_FIELDS`, overridable per field in
  Admin › Vendors & map, table `vendor_required_field`): creating a VR vendor
  without one is a **409 `VENDOR_MISSING_FIELDS`**; `override_missing: true`
  saves it with `vendor.flagged_missing` and opens a `MISSING_INFO_REVIEW`
  task that closes itself once the fields are filled. Technicians are exempt.
- **Tasks** (`vendor_task`): review types (`DUPLICATE_REVIEW`,
  `MISSING_INFO_REVIEW`, `COMPLIANCE_REVIEW`) have no assignee — they are one
  review queue decided by `vendors/review` approve; `COMPLIANCE_FIX` and
  `MANUAL` belong to a person. Daily targets (`vendor_daily_target`) count the
  nationwide / statewide vendors a rep added today.
- **Documents** (`vendor_document`, W-9 / MSA / COI / other): base64 in JSON
  to the private Vercel Blob, streamed back through the API; with no
  `BLOB_READ_WRITE_TOKEN` uploads are off and the page says so. A COI names
  one company: uploading one opens a `COMPLIANCE_REVIEW`; approve / send back
  writes `vendor_coi_requirement` (six checklist ticks + verdict per company)
  and `rollUpCoiApproval` sets `vendor.coi_approved`; a send-back opens a
  `COMPLIANCE_FIX` for the owner, and "fixed" re-opens the review.
- **Calls and emails** (`vendor_call`, `vendor_email`) are a log on the
  record; a call's outcome may set the vendor's status.
- **Alerts** list every insurance date that counts (latest per insurance and
  company), banded by `expiryBand`. **Data quality** lists duplicates by name
  or phone, records missing required fields, and records not on the map.
- **Import** (`/vendors/import`, `vendors/import` create): CSV parsed in the
  browser, columns matched by `autoMapImportColumns`, `POST
  /vendors/imports/analyze` writes nothing, then rows go up in chunks (API cap
  250) to `/vendors/imports/:id/rows`; duplicates follow the picked strategy
  (skip · skip + report · add flagged · fill in the record on file). An
  unreadable cell is reported and left empty, never guessed.
Built since (0059, next paragraph): notifications, advanced filters, the
board, the column picker and vendor cards on dashboards. Still open: the data
transfer from VR - CRM / Tech Locator (`vendor.ext_source` / `ext_id`).
Tests: `tests/vendor-workflow.test.ts`.

**Vendors list extras and in-app notices** (migration 0059). The vocabulary
is `packages/shared/src/vendorFilters.ts`.
- **Advanced filters**: rules joined by AND or OR travel as JSON in the
  `filter` query parameter (`parseVendorFilter` / `cleanVendorFilter` drop
  anything that is not a known field + operator with a usable value).
  `compileVendorFilter` in `services/vendors.ts` turns them into one
  predicate inside `vendorListWhere`, so the list, the board, export, "select
  all that match" and saved lists (`filter` is a `SAVED_VIEW_KEYS` entry) all
  mean the same rows. Field names come from the `FILTER_SQL` map only; values
  are always bound. A phone rule compares digits.
- **Column picker**: `VENDOR_COLUMNS` is every column the list can draw; the
  person's choice is the per-account pref `vendors.columns` (routes/prefs.ts).
  `VendorRow` carries the extra fields (zip, contact, rate, trip charge, COI
  approved, last contact, last changed) and `SORTS` the extra sort keys.
- **Board** (`?view=board`, `GET /vendors/board`): the list's rows stacked by
  status, each column with its true count and its 40 most recently changed
  cards. Dragging a card or its "Move to…" menu is an ordinary
  `PATCH /vendors/:id {status}`, so it is logged and gated like any edit.
- **Vendors as a dashboard source**: `WIDGET_SOURCES` gained `vendors`
  (`SOURCE_FIELDS.vendors`, model in `woMetrics.ts` with `standalone` — it is
  not hung on a work order, so a card follows the viewer's VENDOR scope
  (`vendorScopeSql`) rather than the work-order one). The prebuilt **Vendors**
  board is upserted like the others.
- **Notices** — NOT the Pulse's `notification` table / `/notifications`
  routes (0004), which are untouched. `app_notice` + `/notices`
  (`services/notices.ts`): one row per person per thing that happened to
  them. `notify()` runs after the act committed, never throws, and skips the
  person who did it. Raised by: a task given to you, a review opened (to
  everyone whose ROLE grants `vendors/review` approve, plus super admins —
  per-person overrides are not read), a decision on a task you raised, a
  vendor handed to you, your vendor blacklisted, and an insurance date on a
  vendor you own coming within 30 days, within 14, and expiring
  (`raiseExpiryNotifications`: lazy, on the bell's read, deduped by
  `dedupe_key`). (The top-bar bell, gone since 2026-11-04 — see Notifications in the sidebar — showed them as a "For you"
  block above the Pulse rows.) No email is sent.
Tests: `tests/vendor-filters.test.ts`. Still open for CRM parity: the data
transfer from VR - CRM / Tech Locator, and email (held).

**Portfolio: sites, buildings / floors / spaces, assets** (migration 0060,
Facilio parity batch 2; `packages/shared/src/portfolio.ts`,
`services/portfolio.ts`, `routes/portfolio.ts`). `site` and `asset` have
existed since 0008 but only the Ecotrak sync wrote them and nothing showed
them. Now they are records: `/sites` (list + map, counts strip),
`/sites/:id`, `/assets`, `/assets/:id`, and a "Site record" block under the
Site card of a work order (`components/portfolio/WoPlaceBlock.tsx`).
- **Three sources** (`external_source`): `ecotrak` (the sync), `manual`
  (made here; its own id is the `external_id`), `work_orders` (made from work
  orders that only carry their site as text). The sync file is not imported
  or edited. It rewrites client / name / store number / address on every
  sighting of ITS sites, so `updateSite` refuses those columns
  (`SITE_SYNCED_FIELDS`, 409) on an `ecotrak` site; every 0060 column is ours.
- **No FK to `principal` or `task` from the new columns and tables**
  (`managed_by`, `created_by`, `asset_condition_log.task_id` are plain uuids):
  the seed TRUNCATEs both … CASCADE and sites / assets must survive a re-seed.
- **Site**: type, ownership, managed by, billing entity, contact, hours,
  access notes, geofence (`boundary_radius_ft`), and a pin — placed from the
  ZIP, else the city (`geoLookup`, 0056), or typed by hand (`geo_source =
  'manual'`, which an address change does not move). Delete is soft.
- **Locations** are one table, `site_location`, three kinds nested by
  parent; `canNestUnder` is the rule (building on the site, floor in a
  building, space on a floor / in a building / on the site). Removing one
  cascades to what is inside; assets there stay at the site, unplaced.
- **Asset**: category, manufacturer, serial, tag, install date, warranty
  (`warrantyState`: none / expired / expiring within 60 days / active, on a
  Chicago day), status, parent asset (loops refused), the place it stands
  (must be at its own site), and `asset_condition_log` — every reading, with
  the work order it was taken on; `asset.condition` is the latest.
- **On a work order**: `GET/PUT /work-orders/:id/place` reads and sets
  `task.site_id` / `task.asset_id` (needs `work_orders` edit + `sites` edit;
  logged through `logTaskChanges` as fields "Site" and "Asset"). The Site
  card's address is still the work order's own `17. Address` text.
- **Sites from work orders** (`/sites/from-work-orders`, preview + run): a
  place is client + the first of store number, street, store name, city;
  "Store" counts as a number only when it has a digit and is not the client's
  own name. Idempotent (the place key is the `external_id`).
- **Scope**: every work-order list and count inside a site or an asset goes
  through `woScopeSql`, so a scoped dispatcher sees their own work orders
  there and no others. Sites and assets themselves are not scoped.
- Permissions `sites` and `assets` (view / create / edit / delete): 0060
  gives everyone view; OM tiers, Ops Coordinator and OP Admin create / edit;
  admin, TL, ATL, AM also delete. Audit entities `site`, `asset`.
Built next, in 0062 (below): clients, site access, dashboard sources, asset
requests and the admin screen for the two lists (the tables `site_type`,
`asset_category` feed the suggestions).
Tests: `tests/portfolio.test.ts`.

**Clients, site access, asset requests, Admin › Sites & assets** (migration
0062, the rest of Facilio batch 2; `services/portfolioExtras.ts`, routes in
`routes/portfolio.ts`, shared types at the foot of `shared/portfolio.ts`).
- **Clients are records, not owners.** `client` describes a name (contact,
  billing, account manager, portal). Which client a work order belongs to is
  still `task.client` / `site.client` text, joined by `lower(btrim(name))` —
  no FK was added and the Ecotrak sync is untouched. So: a client in use
  cannot be renamed (only re-capitalised) or removed (mark it inactive), and
  `adoptNewClients` inserts a record for any new name each time the list is
  read. `/clients`, `/clients/:id`; permission `clients`.
- **A person restricted to a list of sites** (`principal_site`; since 0084 the
  switch is `principal.site_restricted` — on with nobody listed = no sites,
  off = no restriction; super admins never). The session loader sets
  `siteRestricted` (auth.ts → `ActingPrincipal`), and `woScopeSql` ANDs
  `t.site_id IN (their sites)` onto whatever the role scope says — so the
  list, the queues, the badge and every per-work-order route follow it, and a
  work order with no site record is outside every list. Sites, assets, client
  counts and the sites / assets dashboard sources go through `siteAccessSql` /
  `assertSiteAccess` in `services/portfolio.ts`. Set from Admin › Sites &
  assets by super admins only (`PUT /admin/portfolio/site-access/:id`, logged
  `user_site_access_changed`). A dashboard board set to "Everything" (0050)
  can still count past it, as it can past the work-order scope.
- **Asset management requests** (`asset_request`: add / replace / retire /
  move). `assets/requests` create = ask, approve = decide. Approving MAKES the
  change through `createAsset` / `updateAsset` as the approver (so it is
  validated and logged like any edit, and the approver needs the asset rights
  too); a replace creates the new asset in the old one's place and marks the
  old one retired. Rejecting needs a reason. Deciders and the requester are
  told through notices (0059). Queue at `/assets?view=requests`; replace /
  retire / move start from the asset's own page.
- **Admin › Sites & assets** (`/admin/portfolio`, grant `admin/portfolio`):
  the `site_type` and `asset_category` lists — add, rename (carries every
  record holding the old value), switch off (no longer suggested) — and the
  site-access card.
- **Dashboards**: `sites` and `assets` are widget sources (models in
  `woMetrics.ts`, `standalone.scope = 'site'`), with a prebuilt "Sites &
  assets" board. Their work-order counts are of all work orders at the site /
  on the asset, narrowed by the viewer's site list, not their work-order scope.

**"Add work order", the rest of the form** (migration 0063, Facilio parity
batch 3). The form has existed since 0041 (`services/woCreate.ts`,
`components/wo/list/CreateWorkOrderDialog.tsx`; which fields it shows is
`field_def.create_mode`, Admin › Custom fields). 0063 adds:
- **Site and asset** on the form (shown to anyone with `sites` view):
  `POST /work-orders` takes `site_id` / `asset_id`, checks them
  (`resolveCreatePlace`: the site is one the person may see, the asset stands
  at it) and sets `task.site_id` / `task.asset_id`. In the browser a picked
  site fills `WO_SITE_AUTOFILL` (client, store, address, city, state, ZIP) —
  each field only while it is empty or still holds what the last site put
  there, so typing is never overwritten. **Hidden since 2026-11-03** (Elise):
  `SHOW_SITE_ON_CREATE = false` in `CreateWorkOrderDialog.tsx` drops the step
  (and a template's site); the code and the API stay — flip it to bring it back.
- **Four fields**, on the form by default, in the Overview section of the
  record: `Problem Type` (dropdown), `Sub Category` (text), `Supplier Type`
  (External supplier / Internal), `Work Permit Needed` (checkbox). Seed and
  migration carry the same rows — KEEP IN STEP. (The last two were retired
  by 0121, below.) A trade IS the category;
  `wo_subcategory` (trade → names, Admin › Settings card, grant
  `admin/settings`) feeds the Sub Category suggestions through
  `subcategoriesFor`; the field still takes anything typed.
- **Possible duplicates**: `checkWoNumber` also offers open work on the same
  asset (any age) and at the same site (same trade, 30 days); each hit says
  `why`. Still a warning, never a block.
- **Templates** (`wo_create_template`, `/work-orders/new/templates`): a saved
  set of values (and a site) that pre-fills the form; private unless shared,
  and sharing needs `admin/fields` edit. The WO # and the asset are never
  saved.
Tests: `tests/wo-create-extras.test.ts`.

**The work-order record** (migration 0064, Facilio parity; `shared/woRecord.ts`,
`services/woRecord.ts`, `routes/woRecord.ts`, `components/wo/record/`). One
read, `GET /work-orders/:id/record`, feeds everything new on the page: the
state chips under the header (`RecordBar`; since 2026-10-20 its buttons
moved: Pause / Tag / Complete service / Cancel / Reopen into the header's
**More** menu and Save as PDF beside it, both `RecordActions` passed to
`WoHeader` as its `actions` slot; Assign vendor to Tech Hub (was People › Technicians),
`ResponsibleVendorCard`; Add ETA to CICO, `EtaCard`; Increase NTE was
removed, open `wo_nte_request` rows are still decided), the right rail (`RecordRail`:
Responsibility, Location, Time with a live timer, Cost; drawn only on
Overview and the four new tabs, `RAIL_TABS`) and the tabs Checklist (`tasks`),
Cost breakdown (`costs`), Timelog & metrics (`timelog`) and Related. Since
2026-10-20 the strip in `WorkOrderDetailPage.tsx` groups tabs (`FINANCE_TABS`: Finances is ONE panel again since later on 2026-10-27 — the money and invoice cards, then Payables, then the Cost breakdown, each part behind its own tab permission, ?tab=payables / ?tab=costs scroll to their part; the money part holds the money card (with Profitability exception + Manager notes, an open box, `NoteField`), and the invoice card; the **Penalties** card, `components/wo/ManagerFlags.tsx`, is its own **Penalties** tab after Tech Hub, `work_orders/tabs/penalties` view + `work_orders/fields/penalties` view; since 2026-10-27 the **Quotes** tab beside it IS the quote builder, `QuoteBuilder` from `QuoteBuilderPage.tsx` with `embedded` (no shell, flushes a pending autosave on unmount; the Client quote card is gone), `work_orders/tabs/quotes` view + `quotes` view):
People is one tab again since 0095 (Our team, with Assignment history;
Technicians became the Tech Hub tab, below), and `TAB_GROUPS` is gone. Flags is gone (checkboxes in All fields); Checklist and
Related have no button but a link still opens them; Timelog is no tab, its
two cards (Technician time, Timelog and metrics) sit on CICO under the visits
behind the Timelog permission and ?tab=timelog opens CICO; the header always
opens unfolded. Since 2026-10-21 the Quo **Call** button is on the Messages
tab's Calls card only (`CallsCard` renders `CallButton`), not in the header. The new
state is plain columns on `task`: `vendor_id` (ONE responsible vendor;
assigning a blacklisted one is refused), `paused_*` with a `wo_pause` history
(a pause is a **marker only** — rule 2.4.4 stands, no timer stops), `eta_*`,
`cancelled_*` (cancel needs a reason and moves the work order to a status
named Cancel… when one exists; reopen undoes it), and the Complete Service
set (`completion_note`, `fault_code`, `action_code`, `temporary_fix`,
`service_completed_*` — it records the completion and does **not** move the
status). Tables: `wo_checklist_item`, `wo_tag` (a tag carries a reason),
`wo_nte_request` (the manual "Increase NTE": its own table, **not** an
`approval_task`; deciders hold `approvals/nte` approve, an approval writes the
NTE through `updateWorkOrderFields`, both sides get a notice), `wo_code`
(fault and action codes, Admin › Settings; a code's letters never change).
Every write is gated on `work_orders` edit, logged with `logTaskChanges`, and
resolves through `resolveTaskId(id, actor)` so the scope 403 applies.
**Form layouts** (`wo_form_layout`, Admin › Settings): per client and / or
trade, a layout turns create-form fields off or required; `pickFormLayout`
(client+trade, then client, then trade) and `applyFormLayout` run in the
dialog and again in `createWorkOrder`, and can never hide Client or Trade.
Files chosen on the create form upload after the work order exists
(`prepareFile` + `uploadAttachment`); the section shows only when
`storage_ready` is true. **Geofence**: technicians have no app, so a visit's
location is recorded by hand on the CICO row (`VisitLocation`: this device's
location or typed coordinates, `POST …/visits/:visitId/location`, gate
`work_orders/fields/cico` edit) and `geofenceCheck` compares it with the
site's pin and `boundary_radius_ft`; the result is stored on `wo_visit`.
**Site events** (`site_event`: closure, restricted access, remodel, …, dated,
`siteEventPhase`) are added on the site page, listed at `/sites?view=events`
and shown as a chip on that site's work orders while running. **Space
viewer** (site page) is the place tree with the assets and open work orders
of the picked place — no floor plans. Tests: `tests/wo-record.test.ts`.

**Maintenance modules** (migration 0065, Facilio parity; `shared/maintenance.ts`,
`services/maintenance.ts`, `routes/maintenance.ts`, `/maintenance` in the
sidebar, one tab each). **Services** (`service_item`: unit, price, cost) and
**job plans** (`job_plan` + steps + services) are configuration with no FK to
principal / task / vendor. Applying a plan (`applyPlanToTask`, once per work
order, `wo_job_plan`) adds its steps to the 0064 checklist and its services to
`wo_service`; a planned-maintenance schedule may name one
(`pm_schedule.job_plan_id`, set by `setJobPlan` outside the positional VALUES
list) and it is applied to every work order the schedule raises. **Technician
time** (`wo_time_entry`; no end = a running timer, one per technician) shows
on the Timelog tab and across work orders in the Time tracker. **Work
permits** (`work_permit`, PTW-n): draft → requested → approved → closed, or
rejected; "active" / "expired" are read from the dates (`permitState`), never
stored; once requested only the precaution ticks move. The **Assignment
Manager** has no table: it reads the Assignee field the scope rule keys on and
assigns through `updateWorkOrderFields`, so the audit trail, gates and
automations all see it. Services and time entries do NOT feed `34. Cost`.
Permission paths `maintenance/job_plans|services|time|permits|assignment`
(unset inherits `maintenance`); dispatchers have no Assignment Manager and do
not approve permits. `components/ui/Sheet.tsx` (`Sheet`, `F`, `PageTabs`) is
the dialog / tab kit every module from 0065 on uses; their styles are in
`styles/maintenance.css`. Tests: `tests/maintenance.test.ts`.

**Vendors, the rest** (migration 0066; `shared/vendorExtras.ts`,
`services/vendorExtras.ts`, `services/vendorPortal.ts`,
`routes/vendorExtras.ts`). Three things are soft on purpose. (1) **Invoicing
rules** only WARN: `billExtrasFor` decorates a vendor bill as it is read
(`warnings`, `credit_notes`, `credited`, `net_total`), inside a try/catch in
`vendorBills.hydrate` so a failure never takes the bills down; approving and
paying are untouched. The rules are the `bill_rules` row of `vendor_setting`.
(2) **Credit notes** (`vendor_credit_note`, CN-n) change no stored total; at or
under `credit_approval_over` they are approved as written, above it they wait
for `payments` approve. (3) The **dispatch cascade** is OFF by default
(`dispatch_cascade` in `vendor_setting`: enabled, auto_start, hours). On, it
offers a work order to the PREFERRED vendors of its client / trade / state in
turn (`wo_dispatch_offer`, one live offer per work order); a decline or a
lapsed clock moves it on (`advance` on every read, and the hourly cron);
accepting sets `task.vendor_id`. A client or trade with no preferred vendors
is never touched — unless Admin switched `cascade_auto` on (0069, below), when
the automatic picks follow the hand-picked ones (`dispatchCandidates`). `maybeAutoStartDispatch` is called from `createWorkOrder`
and is a no-op unless both switches are on. Also: skills, inductions
(`inductionState`), consumables (catalogue + `wo_consumable`), and
`/vendors?view=performance` (jobs, SLA met / missed, recalls = the Recall tag,
offers taken, billed, bill checks). **Vendor portal**: a link per vendor with
no account behind it — read the SECURITY block at the top of
`services/vendorPortal.ts` before touching it. The token is 32 url-safe
characters shown once and stored only as a SHA-256; `/api/public/vendor-portal/…`
is on the auth guard's pattern allowlist; every read and write is pinned to the
link's vendor; a job is the fixed `PortalJob` shape (no money, no internal
notes); an onboarding form waits in `vendor_onboarding` until one of us accepts
it and only the keys of `OnboardingPayload` are read. No email is sent: a
person copies the link. `scripts/export-vr-crm.mjs` exports VR - CRM vendors
and Tech Locator technicians to CSV for the existing import wizard, in READ
ONLY sessions (it cannot write to either database). Paths `vendors/portal`,
`vendors/dispatch`. Tests: `tests/vendor-extras.test.ts`.

**Purchasing, tax rates, templates, budgets** (migration 0067;
`shared/purchasing.ts`, `services/purchasing.ts`, `routes/purchasing.ts`,
`/purchasing`). Purchase request (PR-n: draft → submitted → approved →
ordered) → request for quotation (RFQ-n; "sent" is a status somebody sets,
nothing is emailed; vendor quotes are recorded by staff and compared with
`compareQuotes`; Award drafts a purchase order from the winning quote) →
purchase order (PO-n: draft → issued → partly / fully received → closed).
A document tied to a work order follows that work order's scope (`scopeOr`).
**A purchase order never writes `34. Cost`.** Budgets and AFEs count a work
order's Cost plus the purchase orders NOT tied to a work order, so nothing is
counted twice; going over one is a warning on the order, never a block.
`tax_rate` is a list to pick from: nothing on file is recomputed (a purchase
order snapshots the name and percent; the quote builder's `TaxRatePicker`
writes an amount into the hand-typed Sales Tax field). `doc_template` (one
default per kind) adds a letterhead, terms and a footer to the PRINTED quote,
invoice (`/invoices/:id/print`, new) and purchase order; with none, the quote
prints exactly as before. Tax rates and templates are edited in Admin ›
Settings (`admin/settings`). Paths `purchasing/requests|rfqs|orders|budgets`.
Tests: `tests/purchasing.test.ts`.

**Dashboard tabs, groups and five more boards** (no migration). A card's tab
and group are two names inside its `config` (`tab`, `section`);
`dashboardTabs` / `widgetsByGroup` in `shared/dashboards.ts` lay them out. A
dashboard whose cards name no tab has no tab strip, so every board that
existed is unchanged. Shipped through `ensureSystemDashboards` as usual:
Maintenance Supervisor, Vendor Performance, Technician, Store Manager,
Unified Ops. Tests: `tests/dashboard-tabs.test.ts`.

**Cost and Total Invoiced follow the money records** (no migration;
`shared/moneyRules.ts`, `services/moneySync.ts`, `tests/money-rules.test.ts`).
Two rules Elise set on 2026-10-05, encoded on purpose (not editable from
Admin yet): **`34. Cost` moves with the money that went out** (since 0076 —
Jeff's Yoda rules, Elise 2026-10-13: Pay adds the amount to whatever Cost
holds, deleting a paid request subtracts it, `moneySync.addToCost`, inside
the payment's transaction; before 0076 Cost was re-derived as the sum of
"accepted" requests, `syncCostFromPayments`, now unused); and
**`Total Invoiced` = the total of the INVOICE, set when it is sent**
(since 0083, UAT #10: `setInvoicedFromInvoice` inside the send's
transaction, `via: 'invoice'`; before 0083 it was the quote's total stamped on
a move to Invoiced, `syncInvoicedFromQuote`, now unused). This is the
automation BRD rule 11.3.2 promised for the final vendor cost. A system write
is an ordinary `field_updated` row stamped `via: 'payment'` / `via: 'invoice'`, re-derives
Profit, and is dispatched to the automations after the commit — so an
paid request that takes Cost past the NTE raises the `nte_override` task
(1.5.2), which then holds Approve and Pay, and deleting it clears the task.
Edge cases: a typed Cost is the starting point a payment adds to; Cost never
goes below zero. **The lock** (`assertMoneyNotLocked`, called by the field
editor and bulk edit beside the visit-owned guard; a 400 that names the work
orders): Total Invoiced is ALWAYS refused (0083, `SYSTEM_MONEY_KEYS`); a
Cost edit is refused only while the field's LATEST audit row is a system
write with a value. So a work order with no paid payment still takes a typed Cost (or
11.3.2 would keep it out of Done), and figures typed before these rules stay
correctable until the system first writes them. Not covered on purpose:
vendor bills do not feed Cost, CSV import is not guarded, nothing was
back-filled.

**Quotes & payments at Yoda parity** (migration 0076, Jeff Soren's port of
the standalone Yoda tool, D1–D16; Elise 2026-10-13: **his rules are the
source of truth** where they clash with ours). Quotes: option-level client
decision (`client_approved` / `client_declined`, `POST …/quote/client-approve
{section_id, on_site?}` / `client-decline`), rounds (`quote_section.round`,
`…/quote/new-round` after a decision; an earlier round's approved option
prices as incurred, the incurred section locks from round 2), withdraw
(`cancel-submission`, sent → approved), revision snapshots
(`quote_revision_snapshot`), and the **Yoda total rule**: each option is
`(incurred + option) × (1 + sales_tax_pct)` plus the per-line taxes (0048),
Grand Total = the approved option's, else the first included one's;
`total_rule = 'options_only'` keeps the old RULE B. Sales tax is a PERCENT
(`sales_tax_pct`, derived from `labor_rate` + ZIP via `services/salesTax.ts`,
cache → RapidAPI → state fallback); the old `$ sales_tax` column is unread.
fee / discount line types (discount is negative by type), integer `day`.
Our 0046/0048 work rides inside it: per-line markup / tax / UOM, the contract
OT multiplier, quote numbers, document type, bill/ship-to, Print / PDF.
**WO-status gating** (`allowedWoActions` in shared, `services/woPolicy.ts`,
403 `WO_STATUS_BLOCKED`, served as `WorkOrderDetail.actions` and
`Quote.wo_actions`): quoting closes from Done, the client decision still
records at Done, payment requests run until Invoiced / Cancelled, AP
processing is never gated; a status the phase map does not know stays live.
Payments: requested → approved → **paid** (since 0083 Pay only from
approved, never by the requester — "UAT round 1, Wave A" below);
**`sent_to_yoda` is retired** (0076 folded those rows to approved,
the value stays legal in the CHECK). Method codes `zelle|ach|credit|check|
cashapp` (CHECK) with a per-method `payment_address` (ACH masked unless
`payments/process:edit`; the form stopped asking checking / savings on
2026-12-27, the API still takes `account_type`); purpose J / M / A numbered J, J1, J2… per work
order (0083; the duplicate-purpose 409 is gone); blacklisted vendor 409
(admin override); W9 running total > $599 per vendor + billing entity + year,
non-credit, alternate recipients excluded (`needs_w9`); soft delete with
reason, processed rows → `pending_delete` until `payments/process:delete`
(admin, granted by 0076) confirms or keeps. **Payment requests are NOT
tier-gated any more** (6.2.3 bands still gate vendor bills and invoices).
The payee typeahead is `/api/payment-vendors` (`services/paymentVendors.ts`)
and reads OUR vendor record (0057: `w9_received = 'YES'`, `blacklisted`,
earliest `vendor_expiry`); Jeff's duplicate vendor columns and his
`/vendors` routes were NOT brought (they collided with the Vendors module).
A manual payee creates a `kind = 'tech'` vendor + `vendor_phone` row. Every
ClickUp / Teams push Yoda made is an `outbox` row (nothing drains it yet;
distinct from 0052's `comment_delivery`). Soft-deleted payments are excluded
by every reader (`deleted_at IS NULL`). Smoke script:
`scripts/smoke-quotes-payments.ps1` (needs a running API). The demo AP user
"Dana Reyes" is seeded locally only, never inserted by the migration.

**The assistant** (migration 0068; `shared/assistant.ts`,
`services/assistant.ts`, `lib/assistantPrompt.ts`, `lib/assistantTools.ts`,
`components/assistant/AssistantPanel.tsx`, the sparkle button in the top
bar). Ask anything about the data; Claude answers from look-ups made at that
moment. **It only reads, and it has no access path of its own**: every
look-up is one of the app's existing GET routes, fetched with `app.inject`
and the asker's own session cookie, so the route's permission checks, the
work-order scope (0026), the site restriction (0062) and field redaction
(0015) decide what comes back — viewing-as included. Three tools:
`search_work_orders` (the saved-view filter set, `group_by`, `count_only`),
`get_work_order` (named parts: details, updates, visits, quote, payments…)
and `lookup` (a named resource from the `RESOURCES` table: quotes, payments,
approvals, invoices, vendors, sites, assets…). The model names a resource,
never a path; **to let it read something new, add a row to `RESOURCES` or
`WO_PARTS`** — no exports, nothing that writes. The Admin console's lists
are rows there too (`admin_users`, `admin_roles`, `audit_log`,
`automations` and their run logs, `custom_fields`, `status_setup`, `trash`,
`holidays`, `approval_tiers`); those routes check the SIGNED-IN person's
`admin/<section>` grant themselves, so a non-admin's look-up comes back
"not available" and the assistant says so.
`shapeResult` trims what comes back (`compactForModel`, 60k characters per
look-up, a cut result says so). The prompt is three layers, most stable
first, for the prompt cache: `BRIEFING` (vocabulary and how to answer;
static), the reference block (statuses, the fields THIS person may see,
taught notes), and the date / asker / current page inside the question.
Earlier turns are replayed as text only, so a follow-up re-reads what it
needs. One question = one request (non-streaming, up to 12 model steps,
240 s); a refusal falls back server-side (`fallbacks: 'default'`, and
`echoable` drops the pre-fallback thinking and tool calls as the API asks).
Conversations (`assistant_conversation` / `assistant_message`) belong to
the person signed in, not who they view as. **How it improves**: a thumb on
every answer; `assistant_note` rows ("Taught" tab) that are read before
every answer; the "Marked answers" tab where a reviewer reads the wrong ones
(with the look-ups behind them) and teaches a note from one. Permission
path `assistant`: view = ask (every role), edit = teach and review (super admins only since 0233, Elise 2026-12-11).
Env: shares `ANTHROPIC_API_KEY` with the quote draft (unset = the panel says
it is not switched on), `ASSISTANT_AI_MODEL` (default `claude-opus-5-5`),
`ASSISTANT_AI_EFFORT` (medium), `ASSISTANT_DAILY_LIMIT` (100 questions per
person per Chicago day; over it is a 409). Audit: `assistant_asked` (entity
`assistant`, entity_id = the conversation; carries the look-up summaries,
not the question or answer) and `assistant_note_created|updated|deleted`.
Replies are drawn from a fixed subset (paragraphs, "- " lists, bold, code,
links) and a link is only followed when `assistantLinkOk` says it is a path
inside the app. Deferred: actions (it changes nothing), search by meaning
over comments and transcripts (pgvector), a stored test set of questions,
streaming. The live Claude call was exercised against a local stand-in, not
the real API (no key on the build machine). Tests: `tests/assistant.test.ts`.

**The assistant also explains how to use the app, and only the app** (no
migration). `lib/assistantGuide.ts` (+ `assistantGuideWorkOrders.ts`,
`assistantGuideModules.ts`) is a guide to every screen: the steps of each
task with the labels as they are on screen, and the permission the API checks
for it. **It is written by hand from the JSX — when a screen, a button label
or a gate changes, change its entry there**, or the assistant will repeat the
old name to people; it is told to say it is not sure about anything the guide
does not cover. `tests/assistant-guide.test.ts` is the guide's drift guard:
every **bold label** in it must occur verbatim somewhere in
`apps/web/src/**/*.{ts,tsx}` (comments stripped, JSX entities decoded) or sit
in its `ALLOWLIST` / `TEMPLATES` / `FROM_SHARED` with a reason (a stale-entry
test keeps those lists honest); the API sentences it quotes are checked
against `services/users.ts`, `plugins/authGuard.ts`, `services/woBulk.ts` and
`services/woScope.ts`, the screen sentences against their pages, and the
Payments lanes against `PaymentsPage`'s `LANE_LABEL`. Rename one and the test
fails until the guide follows. The guide rides in the cached static block
(`STATIC_INSTRUCTIONS` = briefing + guide, about 10k tokens). Every question
carries "What this person may do": `describeAbilities` resolves the
permission tree (`buildPermissionTree([])`, two levels) for the asker, one row
per line, every row — the `admin/*` ones included since Wave B (D6) — read
from who they act as, as `requireAdmin` reads it. So "how do I add
an automation" gets the steps for someone with `admin/automations` edit and
"you are not allowed to add automations" for anyone else. Anything outside The
One (general knowledge, other software, writing unrelated to a record) is
declined in one sentence; that is a rule in `BRIEFING` ("What you answer"),
not a filter in code. Replies may now carry numbered steps (`<ol>`), and on a
screen 1200px or wider the page makes room for the open panel
(`body.asst-open`) so the button an answer points at is not underneath it.

**Client Updates** (migration 0055, `services/clientUpdates.ts`,
`pages/ClientUpdatesPage.tsx`, sidebar "Client Updates"). Replaces the
per-client tracking spreadsheets (e.g. "SUN Holdings Tracking"). A
**tracker** (`client_update`) is a saved question, never a copy of rows: a
client (`task.client`), a filter set (saved-view shape), ordered **columns**
— each `{key, label, shared}`, `shared=false` = team only — charts
`{field, kind: bar|donut, shared}`, sections (`group_by`, default status),
sort, and the **client-note column** (`note_field`, default `fields.20. Last
Update`) typed straight into the row via `PATCH /work-orders/:id/fields`.
The page: headline tiles (`SUMMARY_TILES` in `packages/shared/src/
clientUpdates.ts`, each carrying the rules that drill to what it counted),
clickable charts (each drilled chart is recounted without its own pick, so
every bar stays visible), drill chips, "Client view" (shared columns and
charts only), and the list from the ordinary `/work-orders` endpoint with
`trackerFilters()` — `andFilters()` distributes a drill over an "any of"
filter's OR groups. Our page follows the viewer's rule-8.5 scope; everything
the CLIENT gets (link, email, client CSV) is built by `buildView` as the
tracker's OWNER sees it since Wave B (#17): the owner's scope ∩ the client,
shared columns that are client-safe and visible to the owner. Five **computed columns**
joined the field catalogue for every list (`COMPUTED_WO_COLUMNS`; SQL in
`woFields.ts`, projected into a row's `custom` map only when asked):
`location` (City, ST), `completed_on` (first move into done/closed after the
last move out, Chicago day; NULL for rows imported already closed),
`age_band`, `last_client_message(_at)`, `last_sent_to_client`.
**Sharing** needs `client_updates/share` (edit): a read-only public link
`/share/client-updates/<32-char token>` (`pages/ClientSharePage.tsx`, no
AppShell, no session; `authGuard` allows exactly
`/api/public/client-updates/<token>(/csv)` by pattern; revocable,
regenerable, optional expiry, `share_origin` remembers the site so cron
emails carry the right link), and **email** from `MAIL_FROM` (default
contact@seamlessfm.com) through `services/mailer.ts` — **`MAIL_PROVIDER=gmail`**
(the mailbox is on Google Workspace, not Microsoft 365 — Elise 2026-10-13;
`lib/gmail.ts`: a Google service account signs an RS256 JWT with `sub` =
the mailbox and the `gmail.send` scope, which needs Domain-wide delegation
for its client id in the Workspace admin console; key in
`GMAIL_SERVICE_ACCOUNT_JSON` or `GMAIL_SERVICE_ACCOUNT_EMAIL` +
`GMAIL_PRIVATE_KEY`; one base64url MIME message to `users/me/messages/send`;
unset MAIL_PROVIDER picks Gmail when its key is present), or `graph`
(Graph sendMail as that mailbox; the app registration needs the **Mail.Send
application permission** with admin consent; creds `MAIL_GRAPH_*` fall back
to `ENTRA_*`) or `resend` (`RESEND_API_KEY`); unset = not configured, the
UI says so and a send records a failed delivery. The body is
`lib/clientUpdateEmail.ts` (pure, inline styles, tested); CSV attached
optionally. **Schedules** (daily / weekdays / weekly / monthly at HH:MM
America/Chicago, `nextRunAt` DST-correct) are sent by the hourly Vercel cron
`/api/webhooks/client-updates-run` (`CRON_SECRET`), each tracker claimed by
compare-and-set on `next_run_at` so overlapping runs never double-send;
signed by the "Client updates" service principal. Every send is a
`client_update_delivery` row (sent / failed + error) and an admin audit row
(`client_update_sent|test_sent|send_failed`, plus `_created|_updated|
_deleted|_link_*|_exported`, token never logged); a real send also writes
`client_update_sent` on each work order in it, which the approval follow-up
obligation counts as a chase. Grants (0055): admin/tl/atl/am full + share;
om tiers and ops_coord view.

**The Green Thumb dashboard, `/green-thumb`** (migration 0256, Elise 2026-12-23;
shared `clientReport.ts` pure, `services/clientReport.ts`,
`routes/clientReport.ts`, `pages/ClientReportPage.tsx`,
`styles/client-report.css`, `scripts/load-client-report.mts`,
`tests/client-report.test.ts`). A page on its own (no AppShell, its own chunk)
about one client, `CLIENT_REPORTS` (code = the address, Ecotrak's customer id;
a second client = a row there and its people in `client_report_access`).
**Access is a list of named people** (Elise, Jordan, Ashley Reitzer, Michael, Bernard,
Steven, Peter), not a permission: `assertReportAccess` wants the person signed
in AND the person viewed as on it, super admins included; 0256 and seed.ts carry
the same names (keep in step; a name matching no account, or several, is skipped
with a NOTICE). `/auth/me` `reports` draws the link in the account menu.
The dashboard is titled **GTI**. Its filter row shows `MAIN_FILTERS` (Any time,
Location, State, Trade, Priority, Accepted, Progress, Ecotrak status); the rest
open with **More filters (n)**, and one that is on always shows (Elise, 2026-12-25).
Signing in from the link opens it (`/sign-in?report=`), the one exception to
"every sign-in lands on Work Orders". **Data:** `client_report_wo` keeps every
Ecotrak work order of the client, accepted or not, with the whole payload and
the whole history (`GET /api/workorders/:id/history`, read only, undocumented),
so a new metric is a calculation over what is kept. `processOrders` files what
each webhook or poll reads (`captureReportWorkOrders`, never throws), histories
are read when the payload changed (20 a pass), and every poll re-checks 10 rows
not looked at for a day (open) or a week (finished); a work order Ecotrak stops
showing keeps its row (`gone_at`). The page never contacts Ecotrak. Received =
handed to us (`reportMoments`), Eastern; accepted = our own Accepted after that;
the OBI status is the live work order's (sync link, else Client WO # / Ecotrak
ID). The browser holds every row: one click filters the page, Ctrl / Cmd + click adds another value of the same chart (`addReport`; a filter holds several joined by `|`, read with `reportPicks` / `reportPicked`, never `===`) (a chart leaves out
its own filter and fades the rest), a double click opens the records, a click on an
empty space takes off what charts were clicked for (never a filter box's pick;
`clicked` in the history state), the selection is in the URL. **Labels:** Hide /
Show labels beside the filters turns the names and numbers on every chart off or
on, the tag button on a card only that chart's (localStorage
`theone.report.labels`; a new chart card needs a `chart` name). The past is loaded once with the script (rows already
kept are left alone). **Sections** are the tabs, stacked on one page: Work
orders, Cost and profit, Proposals, Speed, First time fix, Repeat issues, Store feedback, Follow-ups, IVR compliance, Invoicing, All work orders. User
help is last (`HELP`: a new feature on the page adds its line; `MEASURED` in
`lib/clientReportMeasures.ts` says where each number comes from and its rule: change a rule in shared
and its line there, and a card with no line fails the test). A click scrolls there; the tabs are links
(`#<section>`, the filters kept), so one opens in a new browser tab on its part; a
drag (or Alt + arrow) moves the section for that person only (user_pref
`report.<code>.order`, `useNavOrder`). State and trade are Ecotrak's own.
**Cards** (Elise 2026-12-25): the big figure follows the filters, and while any is on `Kpi` `whole` (`MoneyCard` `wholeRows`) adds "Without filters: …".
**Outliers** (Speed, Elise 2026-12-25; `reportOutliers` in shared, `OutliersPart`): time to
accept only. The limit is the third quartile plus 3 × the interquartile range, from
every job of the client (page filters change what is shown, never the limit), one limit
per view: All, Normal hours, After hours, by when the job was assigned to us. Normal
hours are `REPORT_WORKDAY`, 9 AM to 6 PM Eastern all year (4 PM to 1 AM in Lebanon),
weekends included. The list shows the slowest 3 until **View more** (`RowsTable` `first`).
**First time fix** (migration 0265, Elise 2026-12-25; `reportFirstFix` in shared, `FixCard`):
completed with one check-in and no sign of a second visit, out of the completed jobs. A second
visit = two Arrived on Ecotrak, two checked-in `wo_visit` rows, Not Fixed, Return Visit
Required, or on ClickUp Return Trip Needed / Waiting for Parts after the first check-in. Jobs with
ClickUp's **Bill For Incurred** box are left out of both numbers (`client_report_clickup.bfi`:
NULL = the account reading ClickUp cannot see the box, and the last answer is kept; 0265 loaded
the ones ticked that day). `statuses` holds every ClickUp status a task has been in, read by
`fillReportStatuses` a hundred tasks a call from the ClickUp monitor.
**Store feedback** (migration 0266, Elise 2026-12-25; `reportStore` in shared): what the store
manager said when our team called after a completed job, off ClickUp's MoD Call, MoD Call Notes
and MOD date (`reportClickUpMod`: '' = left blank, NULL = the account cannot see the field, the
last answer stays). Both fields count: MoD Call decides, and without a result the note does when it
says what the manager told us. Happy % counts only the stores that answered; Dismissed by TL and Out of
Scope read "Not part of our work"; phone numbers are taken out of the notes on the way out.
The cards are percentages: problems of the stores that answered, resolved of the problems, no answer of the
completed jobs that needed a call; the problem list shows 3, then View more. The monitor reads the notes 25 tasks a run on their own allowance (`REPORT_READS`).
MGR-Rating is left out on purpose (nearly all 5 stars, some on jobs the store complained about).
**Follow-ups** (migration 0267, Elise 2026-12-25; `FollowUpsPart`, `filterFollowUps` in shared,
`services/reportFollowUps.ts`): the times the client had to come back to us, decided by the
escalation bot (its rules, its AI, its database: OBI never writes there). The sharepoint-run cron
(every 10 min) GETs what changed from its `/api/export/follow-ups` with `FOLLOW_UPS_EXPORT_SECRET`
into `client_report_follow_up`; `asks_us` false = corrected, kept and not counted. Email and CMMS
only: the bot reads no texts. The period filter goes by when they wrote, every other filter by
the job; a message naming no job of the dashboard is counted only while no such filter is on.
**Repeat issues** (Elise 2026-12-25, no migration; `reportRepeats` / `reportRecurring` in shared):
a repeat call = reopened (an Arrived after a Completed) or a new work order for the same asset
(`payload.asset.name`) at the same store within 30 days; both = once, as reopened. Worked out on
the server over all the client's jobs, so page filters never change it. Recurring = the same
store and asset 3 times or more, a reopening counting as one, over the filtered jobs. The
Handyman asset is a catch-all: only a reopening counts there. Cancelled jobs are out.
The cards give their share of the jobs not cancelled. A switch,
**All repeats · Same work order · New work order, same store and asset** (`reportRecurringOf`),
narrows the list (3 lines, then View more), the by-asset chart and the rate, never the cards.
**Quote turnaround and the NTE** (Proposals, Elise 2026-12-25, no migration; `reportQuote` in
shared): first check-in → first Proposal Submitted; the client's approval time is the last
sending before the approval → the approval. A proposal is needed when the work costs more than
the NTE; Ecotrak raises the NTE to the quote on approval, so a quote is compared with the NTE of
the moment it was sent, read back from the history's `nte` changes (`STORED_SQL` `visits` keeps
them: a new thing read from the history must be let through there).
**Why we sent a proposal** (Proposals, Elise 2026-12-25, no migration; `ReportQuote.ask`, `REPORT_ASKS`):
read off the first Proposal Submitted's own `from` on Ecotrak. From Arrived within
`REPORT_ON_SITE_HOURS` (4, a safety limit for a forgotten check-out) of the check-in = Work exceeded the NTE; any other status before it =
Required quote approval; from an Arrived left open longer = Not clear, listed apart. A page
filter (`ask`) like any other, set by the switch at the top of Proposals; the two cards always
show both kinds, out of all proposals sent.
**Priority** (Elise 2026-12-25, no migration; `reportLevel` in shared): P1 / P2 / P3 = Ecotrak's
L1 / L2 / L3, every other level Other. **By priority** is a grouping on every month / state /
trade chart; the Priority filter takes a group or one Ecotrak level. **P1 emergencies** (Speed): assigned to us → first
Arrived, and the share within `REPORT_P1_HOURS` (4) of those with a check-in; cancelled ones
are said apart from a missing check-in.
**Money:** invoiced is the amount of the invoice on Ecotrak (`reportInvoiced`, Elise 2026-12-25;
ClickUp's before: it missed jobs and kept amounts later corrected on Ecotrak; the work order
names only the invoice's id and status, so `fetchInvoice` asks `/v1/invoices/:id` for
`total_amount`; an invoice filed before that shows ClickUp's amount until the sync has read it), rejected invoices
included, "Invoice not required" not. $10,000 or more is a project, under it a work order
(`REPORT_PROJECT_FROM`, `reportOfSize`): an average and a median card each on Cost and profit, and a switch for the section.
Cost comes from ClickUp (`client_report_clickup`,
filed by the ClickUp monitor's reads, `captureReportTasks`, and
`fillReportTasks`, so nothing moves while the monitor is off); the API does not
return Total Invoiced, so it is `Profit` + `34. Cost`. A cost of 0 or blank is
not recorded and is left out of cost and profit, never counted as zero; a split
job's tasks ("7978246.01") add up on one work order. The quote total is the
proposal's `total_amount` on Ecotrak, rejected ones included. Completed and
invoiced (the default) = Completed AND an invoice, both on Ecotrak
(`reportFinished`). Months are the month received; per-month averages and
medians take finished months only. **Proposals:** a work order needed one when
Ecotrak holds a proposal or its history went through a proposal status
(`reportProposal`); "Not sent yet" is the second without the first. A revision (`reportRevisions`)
is a proposal sent again after a rejection, counted per job; edits before one
sending are one, and one sent again after an approval is none. **Time to
invoice** (migration 0257, Elise 2026-12-23): days, weekends included, from
Completed to our "Add Invoice" on Ecotrak (`reportInvoiceTimes`: the last
completion before the first submission; a rejected invoice sent again keeps its
first time). `fetchInvoice` takes the invoice from the single work-order read
and its times from `/api/invoices/:id/history` (undocumented, read only); never
from `/api/invoices?workOrderId=`, which misses invoices that exist, nor from
the search, whose `invoice` is always null. **Rejected invoices** (Elise 2026-12-25, no migration;
`reportInvoiceRejects` in shared, off the stored `invoice_history`): a round = Rejected to our next
Pending Approval, each on its own and never part of the time to invoice; Ecotrak writes some
rejections twice, so one opens only after the last was settled; still open = waiting for us.
The client can reject an approved invoice, so one submitted in the last 30 days is re-read daily. Ecotrak announces no invoice, so
`readReportInvoices` asks for 6 work orders each sync (finished without one:
hourly for a month, then daily). "Not invoiced yet" = completed, asked, none.
**Filters** (Elise, same day): beside the dropdowns, a work order / location box
(`text`), `REPORT_RANGES` (total invoiced, cost, quote, profit, completion time,
time to invoice; "low..high" in the URL, an amount not recorded matches none)
and, under the period list, one day or two dates (`SearchSelect` `footer`). The
first card is the whole client whatever the filters. Completion time = received
to the last completion; start to finish = received to invoice submitted. **Speed**
(same day): time to accept (`accept_days`; its filter is in hours) and time to
finish, average or median per month, state or trade (`TimeCard`, Invoicing too).
**IVR compliance** (same day; `reportArrival` / `reportChecks`, no migration: read off
the stored history on each load): was our first Arrived on the day we scheduled?
Scheduled = Ecotrak's `eta` (UTC text in the history) in force at that check-in,
and only when one of us had set it (Ecotrak fills it from the priority); days are
the store's own (`intakeTimeZone`). Due date = what our first `eta`
change replaced (Ecotrak's own, from the priority), else `current_eta`. Three
comparisons (`REPORT_CHECKS`), each on time / early / late as a percentage of the
jobs `reportJudged` counts: check-in vs scheduled, check-in vs due, scheduled vs due;
three cards at the top always show each one's on time or early share, and the one picked
(`check`, by the switch under them or a click on the card) is what the cards and charts under them show.
Ecotrak's history never says IVR: `Arrived` by phone and by website look alike.

`packages/db/migrations/000N_*.sql` run once each (ledger table). `seed.ts`
truncates and rebuilds the sample data. Because `setup` runs migrate **then**
seed, any *data* a migration inserts (super admins in 0004, roles in 0005) is
wiped by the seed unless the seed re-creates it. Both files carry the same
statements on purpose — **if you change one, change the other** (0003/roles,
0004/super admins). The seed prints `super admins : 4 (…)` so drift is visible.

**Suggested vendors** (migration 0069, `services/vendorSuggest.ts`,
`components/wo/tech/SuggestedVendorsCard.tsx` on the Tech Hub tab): the top few
vendors for a work order by its trade, location and client. Two layers, one
list: the hand-picked `preferred_vendor` rules first (most specific rule, then
rank; a rule may now name a **city** of its state, scored client 8 · trade 4 ·
city 2 · state 1 so the old order holds), then an **automatic fill** of the
places left: vendors that pass the hard filters (filed under the work order's
trade, cover its location — map radius, statewide there, nationwide — and, on
an Emergency work order when asked, take same-day emergencies), sorted by a
fixed order of tie-breakers (`client_history`, `distance`, `compliance`,
`jobs`, `rate`), never a weighted score. The ranking is the pure
`rankSuggestions` in `packages/shared/src/vendorSuggest.ts`
(`tests/vendor-suggest.test.ts`). Everything is one `vendor_setting` row,
`suggest` (`SuggestSettings`: size, auto_fill, order, off, match_trade,
in_coverage, require_compliance, emergency_availability, cascade_auto), edited
in Admin › Vendors & map › Suggested vendors (`PUT /admin/vendors/suggest`,
grant `admin/vendors` edit, audited as `vendor_settings_updated` on entity id
`suggest`). Fixed in code: a blacklisted vendor is never suggested.
`GET /work-orders/:id/suggested-vendors` needs `vendor_map` view and shows
only the kinds of vendor the viewer's `vendor_map/*` grants allow, as the map
does; Hire is the map's own hire. A hand-picked vendor is listed however far
away it is. The map itself still sorts by distance. Not built: a rule per
site, and any rating signal (there is no rating field).

**SharePoint folders** (migration 0071, `shared/sharepoint.ts` pure +
`tests/sharepoint-folders.test.ts`, `apps/api/src/lib/graphDrive.ts` Graph
calls, `services/sharepoint.ts` the queue, `pages/admin/SharePointCard.tsx`,
`components/SharePointFolderChip.tsx`). The team files every work order in
its SharePoint library as `Documents / General / Work Orders - {year} /
{year} - {Comp} / {Client} / WO#{number}, {City}, {ST}`; the app now makes
those folders itself. Three switches in Admin › Settings › SharePoint
folders (`sharepoint_setting` row `config`, `PUT /admin/sharepoint`, grant
`admin/settings` edit, audited `sharepoint_settings_updated`): a folder per
**new client** (under its `billing_entity`; none = `skipped`), a folder per
**new work order** (under the client, whichever path created it), and
**approved files copied** into the work-order folder (never quarantined
ones). Each switch stamps `*_since` when turned on and files only records
created after it — turning one on never backfills. The site URL, library and
the three path templates are editable in the same card; credentials are env
(`SHAREPOINT_TENANT_ID/CLIENT_ID/CLIENT_SECRET`, falling back to
`MAIL_GRAPH_*` then `ENTRA_*`; needs `Sites.Selected` or
`Files.ReadWrite.All` as an application permission). One `sharepoint_folder`
row per (kind, entity_id) with `path`, `web_url`, `status` pending / created /
failed / skipped, `error`, `attempts`; one `sharepoint_file` row per copied
attachment. `fileWorkOrder` / `fileClient` / `fileAttachment` run AFTER the
creating commit (woCreate, intake, plannedMaintenance, woBulk;
portfolioExtras.createClient; attachments.reviewAttachment on approve), are
bounded (20 s per Graph call) and never throw; the hourly client-updates
cron also runs `sweepSharePoint`, which retries failures (6 tries), files
work orders created by paths that do not call us (the Ecotrak sync — that
module is untouched) and re-plans a row that failed for want of a client on
file. The **client must exist under Clients** (matched by name,
case-insensitive; its spelling names the folder) so a typo never forks the
live tree; `WO#` takes `ext_name` for `ECO-` numbers and strips a `WO-`
prefix otherwise; the year is `date_received`'s, else `created_at`'s.
Folders along the way are created when missing; an existing folder is
reused; nothing is renamed in SharePoint, and only a removed file's copy is deleted (0244, below). Header chip on
the work order and on the client record (`GET/POST …/sharepoint-folder`,
POST = make it now, whatever the switch says; `work_orders/attachments`
create / `clients` edit). The work order's header draws only the link,
once the folder exists (`linkOnly`, Elise 2026-12-01): no failure text,
no pending state, no Retry there — Admin › Settings lists failures; the
client record no longer draws one (Elise 2026-12-08: its folder name is in the details). Audit: `sharepoint_folder_created` (entity task
or client), `sharepoint_file_copied`. Not built: deleting or renaming
folders, backfilling old records, per-Comp site overrides.
**A removed file leaves SharePoint too** (migration 0244, Elise 2026-12-16;
`recycleFiledCopy` in `services/sharepoint.ts`, `recycleItem` in
`lib/graphDrive.ts`, `tests/sharepoint-file-removal.test.ts`): Remove on the
Drive tab (`removeAttachment`) stamps `sharepoint_file.removal_requested_at/_by`
in the same transaction as the delete, then Graph's DELETE sends the copy OBI
made (`item_id`, written only by our upload) to SharePoint's recycle bin.
Failures stay on the row (`removal_attempts`, `error`) and the 10-minute run
retries them, whatever the three filing switches say; the Integrations switch
off = waits until it is on. A file removed while its copy is going up is
recycled right after (`recycleIfRemovedMeanwhile`). Logged
`sharepoint_file_removed`. Not touched: files removed before 0244, files people
put in the folder, and a work order deleted from Trash (its folder stays).

**Sales: one dashboard, counted over their clients** (migration 0072,
`services/woScope.ts`, `services/users.ts`, the `sales` board in
`shared/dashboards.ts`, `tests/sales-scope.test.ts`). The sales team does
not work the work orders; they want to know how many came in for THEIR
clients. Nothing new in mechanism:
- **Role `sales`** (0072, is_system): `dashboard` view, `dashboard/boards`
  no, `dashboard/boards/sales` yes, `work_orders/scope` Only theirs — and no
  other section, so the sidebar is the Dashboard item alone. Which sections
  and sub-sections a salesperson sees is decided like every other role's:
  Admin › Roles (and per person, Adjust). A role with no `work_orders` lands
  on `/dashboard` from `/` (`HomeRoute` in `App.tsx`), the topbar search and
  the Pulse / Receivables nav items need their sections, and a card's
  drill-through is drawn as plain text when the list behind it is closed
  (`Drill` in `WidgetCard.tsx`).
- **`principal_client`** — the clients assigned to a person. Admin › Users
  has a **Clients** column per row (chips + Assign / Edit, opening a tickable
  list of the client records, anyone with `admin/users` edit, logged
  `user_clients_changed`; `GET|PUT /admin/users/:id/clients`). Not held back
  for super admins the way Adjust is: it is an assignment, not an override. A
  super admin cannot be given a list (they see everything).
- **The scope**: `woScopeSql` gains a third OR under "Only theirs" — the
  work order's `client` text matches one of the person's clients by
  `lower(btrim())`, the 0062 join — so the Sales board, and anywhere else the
  role lets them look, count exactly those. The session carries
  `clients: string[]` (`SessionPrincipal`, `/auth/me`) and the request actor
  `hasClients`; the list header chip reads "Yours + Walmart" like it reads
  "Yours + SFM" for an entity. A dispatcher given clients sees those clients'
  work orders in full, like an entity tick — by design, it is the same widening.
- **The Sales board** (`system_key = sales`, folder Sales, shared with sales
  / admin / am / tl): received, open, emergencies, completed; by client, per
  month, by status, by trade, by city. Every card is a plain work-order
  count over the viewer's scope; the board period is date received like
  every board. Inserted by `ensureSystemDashboards` on the first read; the
  migration grants it to the role ahead of time.

**Sales: their clients, by entity; received only** (migration 0224, Elise
2026-12-09; `WO_SCOPE_CLIENTS_ONLY_PERM_KEY` in shared `permissions.ts`,
`SALES_WIDGETS` / `SALES_RECEIVED` in shared `dashboards.ts`,
`tests/sales-scope.test.ts`). Which work orders has a new tick, **Only their
clients** (`work_orders/scope/clients_only` view, first child, before the
entities; Roles and Adjust): the work orders of the person's assigned clients
AND, when any entity is ticked beside it, of those entities — not the jobs
they are on, not a whole entity; no clients = nothing (`WoScope.clientsOnly`,
the `clientsOnly` branch of `woScopeBaseSql`). So for a salesperson: tick the
entity, then Only their clients, or By entity for every client of it. A
dashboard set to Everything does not lift it (`withDashboardScope`); the list
chip reads "PH only · SFM". The Sales board is now four cards, all
`status_group not_in closed` (Cancelled / Postponed is the one closed status):
Work orders received, Received per day / per month by client (stacked, every
client named), Received by client. 0224 rewrites the board already on file
(shipped boards are inserted once) — keep it and `SALES_WIDGETS` in step; the
test compares them. **Sales opens the Sales board only** (migration 0225, Elise 2026-12-09):
0206 had left the role the Main Dashboard alone, and with no work-order field in view every card
read "not available" (`widgetFieldsVisible`). 0225 sets `dashboard/boards/sales` on, `main` off,
and view on the three fields the board reads (`work_orders/fields/header/date_received|client|
status_group`); `work_orders` view stays off, so no list or work order opens. **Their clients include their Sales
seat** (same day, no migration; `lib/personClients.ts`): a person's clients are those assigned in
Admin › Users PLUS, for role `sales`, every client whose account team names them as Sales
(`client_team.sales`, matched ignoring case, punctuation and doubled letters, against the display
name or its first word; House and blank name nobody). The session's `clients`, `woScopeSql`,
`clientInEntitySql` and the notices read `personClientIdsSql` / `personClientNamesSql`; the Admin ›
Users Clients column still lists and edits the assigned ones only.

**Save as PDF was removed** (Elise, 2026-11-02, no migration): the work-order
PDF button, its route, renderer, permission row (`work_orders/pdf`) and the
Admin › Settings › Work-order PDFs card are gone. Migration 0073 stays applied,
so the `wo_pdf_layout` table is still on file, unread. `signoffPdf.ts` still
exports `embedAsset` / `assetBytes` (the copy-into-a-fresh-`Uint8Array` fix
for the JPEG embedder stays); `BRANDS` went with the 2026-11-17 redesign. Browser "Print / Save as PDF" on
quotes, invoices and the docs page is a different thing and stays.

**"Time between" cards and per-person sharing** (no migration; the "0073"
tags in this code name the batch and have nothing to do with migration 0073,
the since-removed Save as PDF, which landed the same day; `tests/dashboard-duration.test.ts`).
Management wants to measure any gap the records hold —
accepted → assigned, assigned → technician found, accepted → checked in,
payment requested → approved — from the dashboard builder.
- **A fourth measure**, `metric: 'duration'` (editor: "Time between two
  moments"), with `config.from` / `config.to` as `DurationLeg`s and
  `config.stat` avg (default) or median. A leg is `{kind: 'event', field,
  value?}` — the FIRST moment the audit trail says the field changed (to the
  value, or at all; `eventMatch` in `woMetrics.ts`, so status / Assignee /
  Tech Name / the check-in stamps all work) — or `{kind: 'date', field}`, the
  field's own date value (`compileTimestampExpr` in `woFields.ts`). The "to"
  event is the first one AFTER from_at. Work orders mix both kinds; another
  source (payments, invoices, …) takes two of its date columns, event legs
  are refused. `spanAnswer` reduces the spans: total = the statistic over
  every complete span, `count` = how many records had one (the card prints
  it), cut by any field like a count, or as a line along **when the span
  ended** (`time_field = SPAN_END_FIELD`, the editor hides the date pick).
  Records with no complete span drop out — never counted as zero. The same
  scope / filters / period as every other card apply. The card formats
  seconds with `formatDuration` ("3d 4h").
- **Sharing to people** (Share… on the board, `ShareDialog`): everyone /
  roles write role grants as before (0050); a ticked person gets
  `dashboard/boards/<ref>` view = true as their own override
  (`setUserOverrideView` in `services/users.ts`, logged
  `user_permissions_set`); unticking removes the entry so the role decides
  again. `Dashboard.shared_people`, `PATCH /dashboards/:id {shared_people}`,
  `GET /dashboards/share-options` (roles that open the section + active
  non-super-admin people; needs `dashboard` create). The Users page's
  Adjust shows the same tick under Dashboard › Which dashboards.
- Who may build: `dashboard` create (admin / TL / ATL / AM by default, Roles
  screen decides). Super admins open everything regardless.

**Admin › Integrations** (migration 0074, `shared/integrations.ts`,
`services/integrations.ts`, `routes/adminIntegrations.ts`,
`pages/admin/AdminIntegrationsPage.tsx`, logos in `public/brand/
integrations/`, `tests/integrations.test.ts`). Every connector on one page,
each with the tool's mark, what it does, whether it is set up on the server
and **one switch**: Ecotrak, ServiceChannel, Corrigo (client systems); Quo,
outgoing email, the escalation-mailbox webhook (communications); Claude
(AI); SharePoint, file storage / Vercel Blob (files); Microsoft sign-in
(platform, **locked** — always on). The list is code (`INTEGRATIONS`; a
connector is code), the switch is a row per key in `integration_setting`;
**no row = on**, so a connector added later is on until someone turns it
off. Its own admin section `admin/integrations` (view / edit; 0074 grants
it to the admin role; since Wave B (D6) the routes answer from the person
being viewed while viewing as them, like `routes/admin.ts`).
`integrationOn(key)` is **synchronous** — `storageReady` and `quoApiReady`
are called inside handlers that never awaited for it — answering from an
in-memory copy refreshed in the background every 20 s and at once after a
flip on that instance (other Vercel instances catch up within the window;
the page always reads the table). `requireIntegration(key)` throws the 409
`INTEGRATION_OFF` every gated path raises. **What off stops:** Quo —
`quoApiReady` false, `sendQuoText` and `POST /webhooks/quo` refuse (so Quo's
retries deliver once it is back on); Ecotrak — `ingestEcotrak` refuses
(manual trigger and any poll; the 2.6.3 transition checks still read the
bag); SharePoint — `fileWorkOrder` / `fileAttachment` / the sweep return
early whatever the three Settings switches say; Claude — `assistantStatus.
configured` false, `ask` and `generateDraft` refuse, `ai_configured` false;
outgoing email — `mailStatus().configured` false and `sendEmail` throws
`MailNotConfiguredError('off')`; escalation emails — the webhook answers
409; file storage — `storageReady()` false and `requireStorage` refuses
(files already stored still open). ServiceChannel / Corrigo have no
connector yet (`built: false`): the switch is remembered for the outbox
adapters when they exist. `configured` is computed from config / env / the
settings tables directly (the service imports none of the connectors — they
import it), with a one-line note of what is set or missing. Each flip is
logged `integration_turned_on|off` (entity `integration`, id = key). The
marks are the tools' favicons fetched once at build time (Corrigo's from
corrigopro.com, SharePoint shown as the Microsoft mark); a missing image
falls back to a monogram tile.

**Ecotrak, two switches** (migration 0079, `services/ecotrakAdmin.ts`,
`pages/admin/EcotrakPanel.tsx`). Elise, 2026-10-13: nothing may contact
Ecotrak unless it is switched on in Admin › Integrations, and nothing may
change what clients see there. Key `ecotrak` is now **"Ecotrak → OBI"**
(read only) and `ecotrak_outbound` **"OBI → Ecotrak"** is listed with
`locked_off` (cannot be turned on; `setIntegration` 409s) — no write method
exists in `ecotrak/client.ts` and a test asserts the only POST is the token.
Both carry `default_on: false`: unset or unreadable = OFF (every other key
keeps the 0074 "no row = on"); 0079 turns `ecotrak` off on existing
databases. Gates, three deep: `integrationOnNow('ecotrak')` reads the table
before every run (fail closed), `requireIntegration`, and the client refuses
even the token while `integrationOn('ecotrak')` is false. Vercel's cron hits
`/api/webhooks/ecotrak-sync` every minute (CRON_SECRET) and returns at
once while off. A run takes a 5-minute lease on `cmms_connection.run_started_at`,
re-reads today + yesterday page by page, skips a payload whose sha256 matches
`cmms_wo_link.last_payload_hash`, MERGES Ecotrak's bag keys over the stored
bag (before 0079 a refresh replaced the whole bag — Assignee, FM, Comp were
wiped), logs a `created` row (source ecotrak) or field / status rows `via:
'ecotrak'` signed "Ecotrak sync", and stores the outcome in
`cmms_connection.last_run` for the panel (Sync now, last look, errors). Ingest
still does not dispatch automations. The old `POST /integrations/ecotrak/sync`
now needs admin/integrations edit (it was any signed-in user).

**A work order comes in when it is accepted on Ecotrak** (Elise, 2026-12-01,
no migration; `ecotrakBringsIn` in `ecotrak/ingest.ts`,
`tests/ecotrak-mapping.test.ts`). `upsertOne` skips a work order with no
`cmms_wo_link` whose Ecotrak status is still waiting (PENDING_SP_ACCEPTANCE /
UNASSIGNED / REASSIGN) or declined (REJECTED / CANCELLED) before anything is
written (no raw row, site or task; `IngestResult.notAccepted`, "N not accepted
on Ecotrak yet, left there" in the run's note); the read after the acceptance
(webhook, or the poll's today + yesterday window) creates it. So a new Ecotrak
work order raises no `wo_acceptance` task and shows under Incoming ›
Unassigned. **Only acceptances after the switch last went on**
(`ecotrakAcceptedSinceOn`, `integrationOnSince('ecotrak')`): Ecotrak gives no
acceptance time, so an unlinked accepted work order is created only if a
`cmms_event_raw` row shows we saw it waiting since `on_since` (one such row is
written per waiting work order per switch-on) or its `date_created`
(`ecotrakInstant`, zone-less = UTC, which can only err older) is after it;
otherwise `IngestResult.beforeOn`. No `on_since` = nothing is brought in.
A work order already linked is refreshed whatever its status, and
the paragraph below still settles acceptance tasks raised before this rule.

**Ecotrak never moves the status** (Elise, 2026-12-02, no migration; `ECOTRAK_START_STATUS_NAME` in `ecotrak/ingest.ts`, `tests/ecotrak-no-status-sync.test.ts`): a work order created from Ecotrak starts **Open** (the mapped status only when no Open exists), and a refresh never writes `status_id` nor logs a status change. Everything else is as before: an unknown Ecotrak status is still parked, `Ecotrak Status` in the bag still follows Ecotrak, and a change of Ecotrak's status still settles an open acceptance. **Parked means no status is taken, nothing more** (Elise, 2026-12-14; `statusKnown` in `upsertOne`, `tests/ecotrak-mapping.test.ts`): a work order already linked is refreshed whatever status Ecotrak reports (its NTE and every mapped field follow), only a NEW one waits for a known status; before, an unknown status skipped the whole refresh, and 8069599's raised NTE (in `PENDING_COMPLETION_REVIEW`, now mapped like SOFT_COMPLETED) never came over. A refused **Register webhooks** now shows Ecotrak's reason (key masked) and, when Ecotrak already holds a webhook for that action (one per action), its name and address; `retryCount` is 3, Ecotrak's maximum.

**A switch per Ecotrak field** (migration 0223, Elise 2026-12-09; shared `ecotrakFieldSwitches.ts` pure, `services/ecotrakFieldSwitches.ts`, `PUT /admin/integrations/ecotrak/fields/:key {enabled}` (`admin/integrations` edit, logged `ecotrak_field_turned_on|off`), the **Fields from Ecotrak** table in the Ecotrak panel, `tests/ecotrak-field-switches.test.ts`). `ECOTRAK_FIELDS` lists, under **Work orders, comments and files**, New work orders (off = nothing new is created, `IngestResult.newOff`), Comments (`syncEcotrakNotes` returns before asking Ecotrak), the Ecotrak sheet (PDF) and Photos and files (`fileEcotrakDocuments`, each alone), Site and asset records (no upsert, the work order keeps its own) and Acceptance in Incoming (no settle); then, under **Fields**, every field the sync writes (Status, Client Portal Type, Client, Store, Title, WO Description, Address + City / State / Zip Code, Client NTE, Priority, Asset, Category, Requested By, PO, Subtrade, Date Created, and the fill-when-empty Trade, Comp, Received on, Due Date, AM / TL / ATL); `ecotrak_field_setting` holds the flipped ones (no row = default: all on, **Status off**; Ecotrak ID and Ecotrak Status are locked on). Off = the ingest neither writes the bag key nor its mirror column, on create or refresh (`ecotrakSwitchedBag`, `ECOTRAK_BAG_KEY_SWITCH`); NTE off also lifts the `NTE_SYNCED` lock (`nteSync.ts`) and stops the re-read while NTEs differ. **Status on** restores the old rule: a new work order starts in the mapped status, and a refresh moves ours (`status_id` row, `via: 'ecotrak'`) only when Ecotrak's status changed since the last look. A flip applies from the next payload Ecotrak sends or changes; unchanged work orders are not re-read. A new bag key the ingest writes needs an `ECOTRAK_BAG_KEY_SWITCH` entry (the test reads the ingest for them).

**Ecotrak dates** (Elise, 2026-12-23, no migration; `newWorkOrderMoments` in
`ecotrak/ingest.ts`, `tests/ecotrak-fields.test.ts`): on a work order the sync
creates, **Received on** is when the client assigned it to us and **Date
Created** when we accepted it on Ecotrak, both read once off Ecotrak's history
(`reportMoments`, the Green Thumb dashboard's rule). History unreadable (10 s)
= the first time we saw it waiting, and now. A refresh never writes Date
Created; Ecotrak's own creation date is no longer stored in it.

**What Ecotrak fills** (Elise, 2026-12-01, no migration; `ecotrak/ecotrakFields.ts`
pure, `tests/ecotrak-fields.test.ts`; mapped from `C:\Ecotrak-Automation`
`lib/map.js`, the old Ecotrak → ClickUp automation). Ecotrak's own, written on
create and on every refresh: `Client` (bag + column) under OUR record's name
(`resolveEcotrakClient`: `ECOTRAK_CLIENT_ALIASES` first, then exact /
punctuation-free / ClickUp alias; no record = Ecotrak's trimmed name, adopted
as before), `Store` = the location's NAME (store number only without one),
`35. WO Description` (+ the description column) = "Problem: / Type: / Asset:".
Filled only while EMPTY (`ecotrakFillWhenEmpty`, each checked by
`validateBagValues`; on create always, on a refresh only while `Assignee` is
blank): `Trade` (the general trade — the sync used to write only the column,
so the 11.1.1 gate kept asking), `21. Comp` = SFM (+ `billing_entity`),
`Date-Time Received` and `Due Date` = `current_eta` (Eastern wall time; left
out when before the received day; **Date-Time Received is when the work order
was ASSIGNED to us**, Elise 2026-12-08: Ecotrak's `date_updated` on the first
`cmms_event_raw` row that saw it waiting (PENDING_SP_ACCEPTANCE / UNASSIGNED /
REASSIGN), else that row's `received_at`; Ecotrak's `date_created` only when it
was never seen waiting — it matched the Teams posts to the minute), then AM / TL / ATL through
`fillFromClientTeam`. A Trade a person set is what the trade column mirrors.
`backfillFields` (each ingest run, 20 GETs): linked, live-group, unassigned
work orders whose Comp is empty are read again and run through the refresh
with `force` (an empty Comp is the mark; `fillCompOnly` when Ecotrak no longer
answers). Still not dispatched to the automations.

**Ecotrak's sheet and files on Drive; Handyman when unknown** (Elise,
2026-12-01, no migration; `ecotrak/ecotrakPdf.ts`,
`services/ecotrakDocuments.ts`, three read-only client methods
`fetchDocuments` / `fetchAssetAttachments` / `downloadDocument`). The old
automation's WO PDF, ported: `buildEcotrakWoPdf` (pdf-lib, standard fonts,
details + up to `ECOTRAK_PDF_MAX_PHOTOS` 4 pictures from the work order's
documents then the asset's attachments) is filed by `fileEcotrakDocuments` as
a `client` attachment approved as it lands ("Ecotrak WO <id>.pdf", then named
C1…), followed by each of the work order's own photos / PDFs (first
`ECOTRAK_MAX_FILES` 8, each up to `ECOTRAK_FILE_MAX_BYTES` 30 MB through
`addSystemAttachment`'s `maxBytes` (the 4 MB limit is a browser upload's; a
picture over 6 MB is filed but not drawn on the sheet), type read off the
first bytes). Once per work order: the mark is any attachment uploaded by the
"Ecotrak sync" principal. Called after the commits for a created work order
(10 per pass) and by `backfillDocuments` (4 random live-group linked work
orders per ingest run with no such attachment). A presigned link never gets
our bearer token (only a link on Ecotrak's own base URL does). An Ecotrak
trade the map does not know is **Handyman** (`ecotrakGeneralTrade`; no trade
on Ecotrak = empty), still listed in `unmappedTrade`.

Acceptance follows Ecotrak (Elise, 2026-10-13, no migration):
`ecotrakAcceptance(status)` in ingest says waiting (PENDING_SP_ACCEPTANCE /
UNASSIGNED / REASSIGN), declined (REJECTED / CANCELLED) or accepted
(anything else). Only a work order created while still waiting raises the
`wo_acceptance` task; when Ecotrak's status changes, the sync calls
`settleAcceptanceFromClient` (approvals.ts) after its commit — approved
"Accepted on Ecotrak" with NO assignee (rule 7.1.3 and the 11.1.1 gate are
skipped on purpose: the acceptance happened on Ecotrak and cannot be refused
here) or cancelled "Rejected or cancelled on Ecotrak". The ClickUp runner's
queue query holds a link with no ClickUp task while the work order's
acceptance is open, and an Ecotrak work order for `ACCEPT_GRACE` (1 min since 0165, was 10)
after its acceptance was decided or after it arrived already accepted, so the
old Ecotrak → ClickUp integration (fires on the Ecotrak accept, creates the
task with few details, sends no updates) has made its task before the 0081
lookup links to it. Updates to an already-linked task are never held.

**Ecotrak webhooks, comments and the address** (migration 0114, Elise
2026-11-02; `packages/shared/src/ecotrakInbound.ts` pure,
`services/ecotrakWebhooks.ts`, `services/ecotrakNotes.ts`,
`tests/ecotrak-inbound.test.ts`; API reference: api-docs.ecotrak.com, a
Postman collection). **Still read only for anything a client sees.** The one
write outside the OAuth token is **Register webhooks** on the Ecotrak panel:
super admins only, never while viewing as, logged
`ecotrak_webhooks_registered`; it sends `POST /api/webhook` for
`WEBHOOK_WORKORDER_ACTIVITY` and `WEBHOOK_WORKORDER_COMMENT` to our own
integration settings, never PATCH / DELETE, and skips an action Ecotrak
already holds for our URL; the test pins that file to one POST and that no
`registerClientMessageAdapter` call exists. Ecotrak calls `POST
/api/webhooks/ecotrak?key=…` (allowlisted; the key's sha256 is in
`ecotrak_webhook`; https `WEB_ORIGIN` required). A delivery is only a
signal: it is kept verbatim in `ecotrak_webhook_delivery` (30 days — the
payload is undocumented, that table is how we learn it), the work-order ids
it names are read back with `GET /v1/workorders/:id` (`refreshEcotrakWorkOrders`,
the poll's own `processOrders` pass), else an ordinary sync runs. Once both
webhooks are registered the minute cron reads Ecotrak only every
`ECOTRAK_SAFETY_NET_MINUTES` (15) — Ecotrak retries at most 5 times and no
event announces a new work order. **Comments:** every created / changed work
order's notes are read (`GET /v1/workorders/:id/note`, 40 per pass, the rest
marked for later) and filed by `receiveClientMessage` as client-sourced,
client-visible messages keyed by Ecotrak's note id; an edit there updates the
body (`client_message_updated`); `cmms_wo_link.notes_synced_at` NULL = never
read, backfilled 15 per run. Authors read "Person · Company"; our own staff's
notes written on Ecotrak land the same way. **Address:** the ingest writes
`17. Address` ("street, suite, City, ST ZIP"), City, State and Zip Code when
Ecotrak sends them (a blank there never empties ours). Due date / SLA are not
in Ecotrak's payload. **The NTE follows Ecotrak** (migration 0119, Elise
2026-11-03, `tests/ecotrak-nte.test.ts`): the Client NTE field is the one
NTE (`task.nte` its mirror). The ingest writes the field and the mirror
together, signed "Ecotrak sync" `via: 'ecotrak'`, then dispatches the change
to the automations after the commit. **Since 2026-11-16 (Elise) the NTE is
the sync's alone** (`packages/shared/src/nteSync.ts`, `services/nteSync.ts`,
`tests/nte-sync-only.test.ts`): while "Ecotrak → OBI" is on
(`integrationOnNow`), a work order with an Ecotrak `cmms_wo_link` refuses
every other NTE write with 409 `NTE_SYNCED` — the field editor and
automations (`updateWorkOrderFields`), bulk edit (bag key or the `nte`
column), an NTE increase request and its approval — and the client's
approval of a quote no longer sets it (`setNteFromApproval` skips). The
detail carries `nte_synced`, which draws the field read-only (InlineField,
All fields) and hides Request NTE increase. The ingest writes Ecotrak's
figure whenever ours differs (0119's "last change wins" and first-sighting
record are gone), and re-reads an unchanged payload while the two disagree;
a blank on Ecotrak never empties ours. Not asked: the CSV import, and work
orders with no Ecotrak link (or with the switch off), which keep every rule. **Messages** has two tabs, Internal and Client visible
(`MessagesPanel`); the tab decides how the composer posts (the visibility
segment is gone), Internal is the default, a `?msg=` link opens the tab that
holds the message.

**ClickUp sync** (migrations 0078 + 0080 + 0081, `services/clickup.ts`, `lib/clickupApi.ts`,
`lib/clickupValues.ts`, `pages/admin/ClickUpPanel.tsx`, `tests/clickup.test.ts`).
Every work order created after the ClickUp switch was turned on becomes a
task in the List pasted on the ClickUp panel under its row in Admin ›
Integrations, and every change made in The One follows it. **Every work
order, not only new ones** (0165, Elise 2026-11-30): turning the switch on
stamps `resumed_at` and runs `clickUpSwitchedOn` → `baselineWorkOrders('all')`
— every work order created before that moment (and every link) gets
`pushed` = `baseline` = its current values, with no ClickUp call, so
**nothing changed while the switch was off is ever sent** (0080's rule; the
cursor jumps to the newest activity row; `needs_baseline` makes the runner
redo it if the call from the switch failed). A work order with no ClickUp
task yet is `legacy`: on its first change the runner finds its task in
`clickup_recent_task`, now a copy of EVERY task in the space (`refreshIndex`:
`getTasksCreatedPage` with the cursor held still during a pass, a few pages a
run in the background, never pruned; `index_complete`), matched by our WO # =
ClickUp's Task Custom ID (the import maps them so), else Client WO # = task
name, else "Ecotrak ID", any age and not held by another link
(`findLegacyTask`; until the copy is complete the work order waits) — and
sends only the fields that changed since the baseline (a field mapped since
counts as already there; `saveClickUpMap` no longer marks legacy links dirty).
No task found = it is created with every mapped field (Elise's call). No
`skipped` link is made any more; 0165's `legacy_pending` gives a database
where ClickUp was already on its baselines once (`baselineWorkOrders
('unlinked')`). A task deleted in ClickUp is dropped from the copy. **Look before creating** (0081; since 2026-11-30, Elise: "we should not be
creating work orders on ClickUp if they are already there"): before ANY
create, new work order or older, `findExisting` looks in the copy of every
task in the space (`clickup_recent_task`, `refreshIndex`, any age) for one no
other link holds whose Task Custom ID = our WO #, else whose name or "Ecotrak
ID" = the Client WO # (`ext_name`), our WO # or the Ecotrak ID (`idKey`:
case, spaces, dashes ignored, 4+ chars); found = linked (`matched_existing`)
and every mapped value pushed onto it. Until that copy is complete and
topped up this run, creations wait (`DedupeNotReady`) rather than risk a
duplicate. The 30-day window and its separate top-up are gone; the panel's
checkbox (`dedupe_days` > 0, logged `clickup_dedupe_changed`) now only
decides the wait: a new work order is created once it is
`CREATE_WAIT_SECONDS` (60; env `CLICKUP_CREATE_WAIT_SECONDS` for tests) old,
so a task the old Ecotrak → ClickUp integration makes in that minute is found;
updates never wait. **One-way** (Elise 2026-10-13:
"The One is the source of truth"): nothing is read back but the List's
vocabulary (fields + options, statuses, workspace members), so an edit made
in ClickUp is overwritten by the next change here. This lifts the July
"ClickUp is read-only" house rule in `clickup-map-handoff.md` for task
writes only. **The queue is the activity log** — no write path is hooked:
the runner links work orders created since `sync_from`, marks dirty every
link with an `activity_log` row past `cursor_log_id` (plus a 10-minute
look-back for late commits; a re-seed that restarts the ids resets the
cursor), then per dirty link creates the task (POST to the List, custom
fields inline; one bad custom value → bare create, then field by field) or
sends only what differs from `clickup_link.pushed` (one PUT for name /
description / status / priority / dates / assignees {add, rem}, one call per
custom field; null = DELETE the field). A value ClickUp refuses or cannot
take (no matching status / option, no ClickUp member by email, field absent
from the List the task was moved to) is remembered under `pushed.__errors`
by its signature and not retried until it changes; network / 5xx / 429 back
off 1-2-5-15-60 min; 401 stops the run; a 404 on the task re-creates it
next run; trashed work orders are left alone. Runs straight after every
non-GET request (`onResponse` hook in `app.ts`, kept alive with Vercel's
`waitUntil` via the request-context symbol) and from the every-minute
cron `/api/webhooks/clickup-sync` (CRON_SECRET; local dev: a 60 s timer in
`index.ts`); a lease on `clickup_config` stops two runs overlapping; a
run stops at 80 calls / 45 s (ClickUp allows 100 a minute). **The switch is
read from `integration_setting` directly**, not `integrationOn()` (its
cache answers "on" before its first refresh and ClickUp ships off; no row =
off here). Field map: our sources are title / wo_number / ext_name /
description / status / priority + every field_def; with no saved row a
source takes the automatic match by name (`matchName` drops case,
punctuation and emoji — our keys are the old ClickUp names; key before
label, then without ClickUp's "32." prefix, which dropdown options get too),
Client WO # (`ext_name`) → task name (in the team's ClickUp the task name IS
the client's WO number; "WO-41017" there is ClickUp's own custom task id,
which the API cannot set), title not sent, Assignee → assignees (people
matched by email, then by full name — their ClickUp emails are the short
form), a 403 stops the run (view-only token), Due Date → a custom "Due Date" or else the
native due date. Statuses go through `CLICKUP_STATUS_ALIASES` (the seed's
STATUS_ALIAS — keep the two in step: "!! approved", "assessment ongoing",
"done/incurred"…). Dates are Chicago wall time (`wallToInstant` in
`businessDays.ts`). In the Vista space every List shares the same 96
custom fields (Space-level), so values follow a task the ClickUp
automations move out of Incoming WOs (`900501628245`). Needs
CLICKUP_API_TOKEN (raw `pk_…` token, sent with no "Bearer");
CLICKUP_API_BASE points it at a stand-in server for testing. Audit:
`integration_turned_on|off`, `clickup_list_set`, `clickup_map_updated`
(entity `integration`, id `clickup`); pushes themselves are not logged
(they change no record) — the panel shows linked / waiting / failing and a
Retry per work order.

**ClickUp: Client fills FM, the address goes on the map** (migration 0132,
Elise 2026-11-10; `tests/clickup-client-fm.test.ts`,
`tests/clickup-address-location.test.ts`). In OBI the Client and the FM are
the same company, so the automatic map sends our `Client` to ClickUp's
`22. FM` (`CUSTOM_AUTO` in `services/clickup.ts`) and our `22. FM` nowhere
(`NOT_SENT_AUTO`); ClickUp's own `Client` (the store brand) is filled by a
ClickUp automation. Dropdown values match ignoring case, punctuation and
spacing, then through `CLICKUP_OPTION_ALIASES` (`lib/clickupValues.ts`,
`findOptionFor`: PH → Powerhouse, FSFS / SFS → FrontStreet, RSM LEO →
RSM365, Rocio → Ro…) — add a row there when ClickUp spells a client
differently. The CSV import reads the same table backwards
(`clickUpClientAlias`, 2026-11-30): an export's "7-Eleven" finds our "7-11". ClickUp's `17. Address` is a `location` field (now in
`CLICKUP_WRITABLE_TYPES`; only a text source fits it): `placesFor` places the
address before `wants` runs — `placeAddress` (`services/addressGeo.ts`) asks
Google (`lib/googleGeocode.ts`, `GOOGLE_MAPS_API_KEY`, the key the team's n8n
workflows use; a `partial_match` is trusted only in the address's own state),
else the ZIP centre from `geo_zip`, and keeps every answer in `geocode_cache`
(one lookup per address; an unplaceable one is asked again after 30 days; the
seed does not truncate it). The value sent is the point plus our address as
written. Google unreachable or the key unset = nothing sent that run, tried
again next run. `GOOGLE_MAPS_API_KEY` is the fifteenth `DEMO_MODE_SECRET_VARS`
entry. This is the first lookup that sends addresses outside OBI; the
technician map still uses only our own tables.

**The four rules of the ClickUp sync** (migration 0181, Elise 2026-12-01, after
launch day; written out in `lib/clickupValues.ts`, enforced in
`services/clickup.ts`, pinned by `tests/clickup-sync-rules.test.ts`). They
override anything above that says otherwise. **(1) The flag is never sent:**
`wants()` produces nothing for the priority target, on a create or an update,
whatever the map says. **(2) A due date is never removed:** an empty Due Date
(or start date) sends nothing, native or a custom "Due Date" field
(`CLICKUP_NEVER_CLEARED_SOURCES`); a real date is still sent. **(3) Never a
duplicate:** `findExisting` looks at every task answering to the work order
(custom id = WO #, name or Ecotrak ID = Client WO # / WO # / Ecotrak ID),
held by another work order or not; a free one is linked, and when every match
belongs to another live (not trashed) work order nothing is created
(`CreateBlocked`, reason in `clickup_link.create_blocked` and on the panel);
a task deleted in ClickUp is not created again (it used to be); only **Retry**
lifts a block. 0181 adds the column and blocks the 86 launch-day duplicates
deleted in ClickUp. **(4) Only what people do in OBI after the switch went
on:** a work order linked to a task that already existed starts from
"everything is already there" (nothing is written at link time; a legacy
work order keeps its switch-on baseline), and before each update
`quietSources` reads the audit rows since the last push: a field whose latest
change is stamped `via` ecotrak / clickup / migration (`backgroundSources`)
is taken as already in ClickUp, never sent. A task OBI itself creates still
gets every mapped field except the flag.
**Rule 5: ClickUp is never emptied on OBI's own account** (Elise, 2026-12-04,
no migration; `emptiedByPeople` in `lib/clickupValues.ts`, `leaveAsItIs` in
`services/clickup.ts`, `tests/clickup-sync-rules.test.ts`). A restore from
Trash on 2026-12-03 sent OBI's blanks and deleted Client Quote and Cost on two
tasks. An empty OBI field now clears ClickUp's only when the audit trail since
the last push says a person emptied it (not a sync, rule, import or
migration), and a work order back from the Trash sends only fields changed
around then, never its old values.
**An assignee goes on link when the task has none** (migration 0241, Elise
2026-12-15; `assigneeOnLink` in `pushOne`, `tests/clickup-sync-rules.test.ts`):
rule 4 took every value as already there when OBI linked to an existing task,
so a dispatcher assigned just before the link never reached ClickUp. The task
is now read first (before the link is saved) and OBI's assignee is sent when
it has nobody; a task with people keeps them. 0241 resends the assignee of the
12 open work orders that missed it.
**OBI's assignee replaces ClickUp's on new work orders** (Elise, 2026-12-15, no
migration; `CLICKUP_ASSIGNEE_WINS_FROM` / `assigneeChange` in
`lib/clickupValues.ts`, `assigneeWins` / `peopleOnTask` in `services/clickup.ts`):
for a work order created from that moment, when OBI sends the assignee (on link
and on every change in OBI) the people on the task are read and anyone else
comes off. Only when every OBI name has a ClickUp account and the field is not
empty. Older work orders keep the rule above; an assignee changed in ClickUp
afterwards stays until OBI's next assignee change.
**The task is named by the client's number** (migration 0186, Elise
2026-12-01; `tests/client-wo-number-on-create.test.ts`): the name is the
Client WO # (`ext_name`), else our WO #, never the title. Add work order and a
draft's Submit now store the WO # typed as the Client WO # too (it IS the
client's number, as the email intake files it); 0186 filled it on the work
orders made that way before (`created` source manual / intake), each an audit
row `via: 'client_wo_number'` — not `migration`, so the sync forwards it and
renames the task (SUN-113-766 had gone up as "Fry Standup Not keeping temp").
**The assignee goes a minute after the create** (Elise, 2026-12-02, no
migration; `ASSIGN_AFTER_CREATE_SECONDS` in `services/clickup.ts`, env
`CLICKUP_ASSIGN_AFTER_CREATE_SECONDS`, `tests/clickup-assign-after-create.test.ts`):
a task OBI creates carries no assignee; the runner requeues the link
(`next_try_at` 60 s on) and the update pass sends the assignee as a change.
A task born assigned never fired ClickUp's "assignee added" automations
(move to the dispatcher's List, Previous Assignees, the follower): OBI's
tasks of 1–2 December sat in Incoming WOs, and were re-assigned by hand on
2026-12-02.
**The ClickUp status always follows OBI** (Elise, 2026-12-14, no migration;
`leaveAsItIs` in `services/clickup.ts`, `tests/clickup-sync-rules.test.ts`): rule 4
no longer applies to the status, so a status change made in OBI — a cancel above
all — is sent whatever background write (a cleanup migration, Ecotrak, the ClickUp
read-back) touched the status after it. 166548 was cancelled in OBI, then the
Cancelled → Cancelled / Postponed cleanup (`via: 'migration'`) made the sync take
the cancel as already in ClickUp; it was never sent.

**The Trash cancels the ClickUp task** (Elise, 2026-12-10, no migration;
`trashCancelDue` / `CLICKUP_TRASH_*` in `lib/clickupValues.ts`, `cancelTrashedTask`
in `services/clickup.ts`, `tests/clickup-sync-rules.test.ts`). A work order moved
to the Trash in OBI (its `deleted` audit row marks the link dirty) has its ClickUp
task set to the List's spelling of Cancelled / Postponed ("!! canceled/postponed")
and a comment "Moved to trash in OBI", once per trashing (`pushed.__trashed` = the
`deleted_at`; `pushed.status` = the cancelled status, so a restore sends OBI's
status back as an ordinary change). Only work orders trashed from
`CLICKUP_TRASH_CANCEL_SINCE` (2026-12-10 12:00 UTC) on; one trashed before is left
alone. A task already gone in ClickUp counts as done; any other failure backs off
like a push. Emptying the Trash (purge) removes the link and does nothing in ClickUp.

**The received time goes on link** (Elise, 2026-12-08, no migration;
`CLICKUP_SENT_ON_LINK_SOURCES` in `lib/clickupValues.ts`, `sentOnLink` in
`services/clickup.ts`, `tests/clickup-sync-rules.test.ts`). The one exception to
rule 4's "a task that already existed is taken as holding everything": when OBI
links to such a task, `Date-Time Received` (when it holds a value) is sent in the
same run, past the baseline rule and `leaveAsItIs`. The Ecotrak → ClickUp
integration writes its own received time, with seconds, and the ClickUp dashboard's
day cards leave such a task out; OBI's time (the Teams / assigned one) replaces it.
Links made before this were put right by hand for 30 Nov to 8 Dec (the field re-saved,
its `pushed` entry dropped).

**Rule 3's three extra layers** (migration 0182, same day, found by a dry run
against production): (a) **the copy of the space was incomplete** — ClickUp
answers pages short of 100 mid-listing, `tasks.length < 100` was read as the
end, and the copy stopped at page 53 (2026-08-23), 25,000 older tasks unread,
so 49 imported work orders "had no task"; `listIsLast` (`lib/clickupApi.ts`)
ends a listing only on `last_page` or an empty page, list calls wait 90 s,
`refreshIndex` saves its page after every page and stops after 35 s a run, and
0182 marks the copy incomplete so it is read again from the start (no task is
created until it is complete). (b) **ClickUp itself is asked first:**
`findLive` → `getTaskByCustomId` (`GET /task/<WO #>?custom_task_ids=true`; an
unknown id answers 401 `OAUTH_027`, a deleted one 404 — both "no task", never
"token refused"). (c) **Who is never created on their own**
(`createRefusal`): a work order that was in OBI before the switch went on
(`legacy`), and an Ecotrak one (`cmms_wo_link`; the Ecotrak → ClickUp
integration makes that task and OBI links to it when it appears). **Retry**
sets `clickup_link.retry_create`, the one way such a task is made — after
the duplicate checks. A new work order now waits 2 minutes (was 5 until 2026-12-03) before OBI
makes its task. A link with a baseline, legacy or not, counts a key the
baseline lacks as already in ClickUp.

**ClickUp sync monitor** (migration 0164, Elise 2026-11-30;
`lib/clickupCheck.ts` pure, `services/clickupMonitor.ts`,
`pages/admin/ClickUpMonitorPage.tsx` at `/admin/integrations/clickup-monitor`,
linked from the ClickUp panel; `tests/clickup-monitor.test.ts`). Did every
value OBI holds for a field mapped to ClickUp reach the task? Scope: work
orders created in the last month or still open (status group not done /
closed), not trashed (`SCOPE_FROM`). Since 0165 a field whose value is still
its switch-on `baseline` is not checked, and a legacy work order not changed
since reads Held on purpose. The
minute cron (and the dev timer) runs it after the sync, at most every 270 s
unless **Check now**: it reads ClickUp back (the space's tasks updated since a
cursor, 100 a page, `cu_page` / `cu_pass_max_ms` keep a pass going across
runs; the first pass goes back 31 days; then single tasks not read for a day),
15 calls a run, READ ONLY (the test pins that it never calls a write). It
checks the work orders that changed in OBI (activity cursor), were read, have
a row not ok, or were never checked (400 a run), comparing the sync's own
`wants()` value with ClickUp's answer in one form (`expectedNorm` /
`actualOf`: a drop-down's orderindex to its id, people by id, a date-only by
the Chicago day, location by address text). One `clickup_field_check` row per
(work order, target) plus a `__task` row: ok · waiting (wrong for less than
`alert_after_minutes`, default 15) · not_sent (OBI never sent the current
value) · refused (`pushed.__errors`, or a value that cannot go, people with no
ClickUp account included) · differs (sent, ClickUp shows other) · not_read ·
no_task · held (open acceptance). A wrong row is read once more, then ONE Teams
message per value (`alerted_norm`) goes to the incoming-webhook link pasted on
the page (`clickup_monitor_setting`, Microsoft hosts only —
`teamsWebhookProblem`; masked on the page and in the audit row; no link = page
only; never from DEMO_MODE); differs alerts are a switch. Sends are logged in
`clickup_monitor_alert`. **Send again** forgets what the sync sent for that
work order and marks it dirty. Audit: `clickup_monitor_settings_updated`,
`clickup_monitor_test_sent`, `clickup_monitor_check_requested`,
`clickup_task_resent`. Gate `admin/integrations` view / edit. Ecotrak gets the
same later.

**Work orders by email** (migration 0171, Elise 2026-11-30;
`packages/shared/src/emailIntake.ts` pure, `lib/gmailApi.ts`, `lib/emailPdf.ts`,
`services/emailIntake.ts`, `pages/admin/EmailIntakePanel.tsx`,
`tests/email-intake.test.ts`). What the n8n "Entramos" workflows did for
ClickUp, into Incoming Work Orders. Six sources, each its own integration key
(`email_intake_7eleven|servicechannel|openwrench|trulieve|corrigo|seamgo`, group
"Work orders by email", `default_on: false`) with the n8n rules kept
(`EMAIL_INTAKE`): 7-Eleven reads 7-eleven@ with no label (only mail after the
switch went on, `integrationOnSince`; WO Created added and marked read); the
other five read contact@ mail carrying **Entramos**, take it off, and add
**Done** (made or already there) or **Error**, plus INBOX. **Only Entramos
brings an email in** (Elise, 2026-12-02): the Test label of 2026-11-30 is no
longer read (a Corrigo "new message … concerning the work order" notice
carrying it or Entramos created R009-000267 with no description or NTE, and
the real work order email was then skipped as a duplicate), and Corrigo files
only a subject reading "work order #… received from …"
(`corrigoIsWorkOrderSubject`; a space beside the number's dash, "#6107 -0075", is
dropped from the WO # and kept in the Client WO # (`clientWoNumber`), so a search finds both; a message or update about a work order is
`skipped`, Entramos taken off, no Done / Error). The searches are the n8n
flows' own (sender, the subject filters of OpenWrench, Trulieve and 7-Eleven,
Entramos). Labels are found by
n8n's ids, else by name. The parsers are ports of the n8n code nodes — change
one there and in the test together; the client tables
(`SERVICECHANNEL_CLIENTS`, `OPENWRENCH_CLIENTS`, `CORRIGO_CLIENTS`) list our
record names, matched by `resolveIntakeClient` (exact, punctuation-free, then
the ClickUp alias). An email naming a client with no active record is NOT
filed (Error, reason on the panel). **SeamGo** (migration 0180, Elise 2026-12-01; `parseSeamGo`, `SEAMGO_CLIENTS`, `SEAMGO_PRIORITY_DAYS`): emails from alerts@seamgofm.com; the client is the WO number's prefix (SUN = Sun Holdings, RFT = Riser Fitness with Store Club Pilates, PLG = Portland Leather), the due date is the arrival day + P1 0 / P2 1 / P3 3 / P4 7 days at noon in the store's zone; a Location with no commas takes its last word as the city (n8n corrected that from Google, OBI does not); 0180 only widens the `email_intake_setting.source` CHECK. **Mailboxes:** Connect mailbox is Google
OAuth as the mailbox (`GMAIL_OAUTH_CLIENT_ID` / `GMAIL_OAUTH_CLIENT_SECRET`,
the "OBI" Cloud project, Internal; scope `gmail.modify`; redirect
`/api/integrations/gmail/callback`, an ordinary signed-in route, registered in
Google for each web address); the refresh token is sealed in `gmail_mailbox`
(AES-GCM, key from the client secret: rotate the secret = reconnect). No send,
draft or delete call exists (the test pins it). **The run:** minute cron
`/api/webhooks/email-intake-run` (CRON_SECRET, allowlisted; dev timer in
`index.ts`), a 5-minute lease per source (`email_intake_setting`), 10 emails a
source a run, each email once (`email_intake_message`, unique mailbox + Gmail
id; a failed one still in the queue is retried after 10 minutes; Retry on the
panel forgets it and puts Entramos back). **The write** (not `createWorkOrder`:
the form's required fields do not apply): WO # = Client WO # = the client's
number (a number already on file = "Already in OBI", Done), Comp SFM, the
fields the email gives (`intakeBag`; Corrigo's On-Site By is Due Date AND SLA
Due Date; 7-Eleven's incident is Portal ID), each checked like the editor
(`validateBagValues` one at a time: a value that does not fit is left out with
a note), the account team and portal type filled, status Open, signed "Email
intake", `created` with `source: 'email'`, then the create rules, the
SharePoint folder, the email as a "From client" pdf approved as it lands
(Trulieve's own pdf too), and `raiseAcceptanceTasks(…, 'email')`
(`ACCEPTANCE_SOURCE_LABEL.email`). Audit: `gmail_mailbox_connected|
disconnected`, `email_intake_mailbox_set`, `email_intake_retried` (entity
`integration`). Turn off the n8n flow the day its source goes on: both read the
same label.

**Guided tour** (migration 0172, Elise 2026-11-30; `packages/shared/src/tour.ts`
pure, `services/tour.ts`, `routes/tour.ts`, `components/GuidedTour.tsx`,
`lib/tourSteps.ts`, `lib/tourStore.ts`, `pages/admin/GuidedTourCard.tsx`,
`tests/guided-tour.test.ts`). One switch in **Admin › Settings › Guided tour**
(`tour_setting` row `config` {enabled, since}; `GET|PUT /admin/tour`,
`admin/settings`; logged `tour_settings_updated`). While on, a person whose role
is in `TOUR_ROLE_CODES` (the three dispatcher tiers, ATL, TL, AM; never a super
admin) and who has no `principal_tour` row since `since` (`tourDue`) is walked
through OBI the next time a page opens: each step opens its page, lights up one
thing (`data-tour` markers on the top-bar tabs, search, bell, account button,
the work-order tabs and Pin; `.viewbar`, `.wo-list`, `.wohead`, the status
menu) and explains it; **Next** / **Back** / **Skip tour**, the arrow keys too.
The steps are built per person (`buildTourSteps`): only top-bar pages
`navAllows` (the `NAV_PERM` map moved to `lib/navPerm.ts` for this) and
work-order tabs the role can see, on the first work order in their list (none
= no tab steps); a step whose thing is not on screen is drawn centred. Finish
or skip → `POST /tour/done` (`tour_finished` / `tour_skipped`, entity
principal). Turning the switch off and on shows it to everyone again; **Take a tour**
beside the search box (`.topbar-tour`) runs it again. `/tour` reads `req.auth.user`: never
due and nothing recorded while viewing as. The step texts quote on-screen
labels — rename a button and change its line in `tourSteps.ts`. The Admin card
lists each eligible person as Finished / Skipped / Not yet.

**Start fresh** (migration 0173, Elise 2026-11-30; `apps/api/src/lib/historyStart.ts`,
`tests/history-start.test.ts`). Nothing was deleted: `app_meta` row `history_start` {at}
is the moment the screens start from, and every reader that SHOWS history or
notifications ANDs `created_at >= ${HISTORY_START_SQL}` — the Logs tab, per-field
history, the Updates feed's status rows, site / asset / client / vendor histories,
Admin › Audit and its CSV, the notifications inbox and badge, the work order's
Notifications tab and the old `/notices` / `/notifications` lists. 0173 also marked
every notice read. Admin › Audit has **Include history before …** for super admins
(`all_history`, dropped by the route for anyone else), so sign-ins and who did what
can still be read. Logic that READS the log (status clocks, Late Quote, created by,
phases visited, completed on, ClickUp's cursor, cool-downs) is not cut. A new screen
that lists activity_log or notices must ask the same cut-off.

**ClickUp → OBI and the PPR link** (migration 0169, Elise 2026-11-30;
`packages/shared/src/clickupInbound.ts` pure, `services/clickupInbound.ts`,
`lib/clickupSignature.ts`, `pages/admin/ClickUpInboundPanel.tsx`,
`tests/clickup-inbound.test.ts`). Payments are made in Yoda for now, not
requested in OBI. **PPR link** (was the YODA quote link until later the same
day, Elise): the Finances card's first row (before the Client NTE), read only —
`https://alphafixers.azurewebsites.net/payment?customTaskId=<custom id>`
(`pprLink`), the ClickUp task's own "WO-48863" id (`WorkOrderDetail.ppr_link`,
`pprLinkFor`: `clickup_link.clickup_custom_id`, set from the create response
or the space copy, else `clickup_recent_task.custom_id`, else a task whose
custom id is our WO #, else the imported `26. PPR Link` bag value; every work
order with a ClickUp task gets one, `fillCustomIds` back-fills old links from
the space copy, then 30 GETs a run). `yodaLink` (the quote page) stays in
shared, undrawn.
**ClickUp → OBI** is a second switch (`clickup_inbound`, `default_on: false`,
0169 inserts it off). ClickUp calls `POST /api/webhooks/clickup` (allowlisted),
signed X-Signature = HMAC-SHA256 of the raw body with the secret ClickUp gave
when OBI registered the webhook (`clickup_webhook`, one row; **Register
webhook** on the panel, super admins, never while viewing as, logged
`clickup_webhook_registered`; events `taskUpdated`, `taskCommentPosted`). A
delivery is a signal: `taskUpdated` whose history names `34. Cost` → the task is
read and Cost takes ClickUp's figure (`setCostFromClickUp`, `via: 'clickup'`,
signed "ClickUp sync"; `clickup_link.pushed` is set to it so the outbound sync
never sends an older figure back) — ClickUp wins while the switch is on;
`taskCommentPosted` → the task's newest comments are read and every "PPR: …"
comment by Yoda's bot (`CLICKUP_PAYMENT_POSTER_IDS`, Ion 81917863) posted since
the switch went on is filed by `fileClickUpPayment` as a PAID payment request
(`source 'clickup'`, unique `clickup_comment_id`, recipient / method / purpose
numbered J, J1… / amount / the comment's date only — never the phone or bank
numbers; logged `payment_from_clickup`, in Payment history). It never touches
Cost (ClickUp's cost carries it), and deleting one takes nothing off Cost.
Every delivery is kept 30 days in `clickup_inbound_event` (the panel lists the
last 15). **Nothing in ClickUp is changed**: the only write added is creating
the webhook; the test pins the service's imports and the new API calls.

**The SharePoint Link, from ClickUp** (migration 0176, Elise 2026-11-30;
`SHAREPOINT_LINK_FIELD_KEY` / `CLICKUP_OWNED_FIELD_KEYS` / `isClickUpSharePointField`
/ `clickUpLinkValue` in shared `clickupInbound.ts`, `takeSharePoint` /
`fillSharePointLinks` in `services/clickupInbound.ts`,
`components/wo/SharePointLinkCard.tsx`, `tests/clickup-inbound.test.ts`).
`28. Sharepoint Link` is no longer retired (0176 clears `retired_at`, labels it
SharePoint Link, type url, not client-safe; seed.ts in step) and heads the
Drive tab, read only. It is ClickUp's: the field editor, bulk edit, rules and
the create paths refuse it (`assertNotHistoryField`), the web draws it
read-only, and the outbound sync never sends it (`NOT_SENT_AUTO`). While
"ClickUp → OBI" is on, a `taskUpdated` naming the field and the ClickUp
automation's call read the task and write the value (`via: 'clickup'`, signed
"ClickUp sync"; a blank on ClickUp clears ours), and the minute cron
back-fills every work order with a ClickUp task (its link, else a task in the
space copy whose custom id is our WO #), 15 GETs a run, never-read first, one
ClickUp had no link for re-read a day later (`clickup_sharepoint_read`).
**The folder OBI makes fills it too** (Elise, 2026-12-01, no migration):
when `fileWorkOrder` makes (or finds made) the work order's folder,
`writeFolderLink` (`services/sharepoint.ts`) writes its `web_url` into the
field while it is EMPTY (row lock, `via: 'sharepoint'`, signed by the actor
or the "SharePoint" service principal, no automations); the sweep back-fills
folders made earlier. A ClickUp link still wins, but a blank on ClickUp falls
back to OBI's folder instead of clearing the field. The Drive card is one
line, label and link side by side (`.splink`), with no "From ClickUp" note.
**OBI's folder goes to ClickUp; synced work orders take ClickUp's** (Elise,
2026-12-01, no migration). The outbound sync sends the SharePoint Link again
(`NOT_SENT_AUTO` lost it): the folder OBI wrote (`via: 'sharepoint'`) reaches
ClickUp's `28. Sharepoint Link` on the task's create or the next update; a
link that came from ClickUp is a background write (rule 4) and never goes
back, and a blank never clears ClickUp's (`CLICKUP_NEVER_CLEARED_SOURCES`).
The sweep no longer makes folders for Ecotrak-synced work orders
(`cmms_wo_link`): those, like imported ones, take their link from ClickUp.

**"ClickUp → OBI" takes no SharePoint Links** (Elise, 2026-12-03, no migration;
`tests/clickup-inbound.test.ts`). This replaces the reads above: neither a
`taskUpdated` naming the field, nor the automation's call, nor a reopened task
already in OBI brings the link (since 2026-12-04, Elise, a work order CREATED
from a reopened task does, `createFromTask`), and `fillSharePointLinks` (the every-work-order back-fill) is
gone. The switch takes Cost, Yoda's payments (with their technician) and
reopened tasks. Still reading ClickUp's link: the SharePoint switch, for Ecotrak
work orders (`fillEcotrakSharePointLinks`), and Import from ClickUp.

**Never a second folder for a client** (migration 0192, Elise 2026-12-02;
`matchClientFolder` / `matchWoFolder` in shared `sharepoint.ts`,
`resolveClientFolder` in `services/sharepoint.ts`, `listFolderNames` in
`lib/graphDrive.ts`, `tests/sharepoint-client-folder.test.ts`). The library
already holds a folder per client under `{year} - {Comp}`, often spelled
otherwise than the record ("Flynn" for Flynn Group, "7-Eleven" for 7-11). A
client record has a **SharePoint folder** (`client.sharepoint_folder`, Clients ›
Edit; 0192 filled the thirteen the work orders' links proved). Before a folder
is made, OBI reads the folders under the entity folder: the record's folder
when set; else a folder of the same name (case and punctuation ignored), which
is then written on the record (`client_updated`, `via: 'sharepoint'`); a close
one (one name inside the other, two letters apart) or none at all stops the
filing with a sentence naming what to set — **OBI never makes a client folder
under a name nobody wrote on the record**. Inside the client folder an existing
`WO#<number>…` folder, however the rest is spelled, is used instead of a new
one. seed.ts needs nothing (the column is nullable, client is not truncated).
**A work order's folder is named by the client's WO number** (`WO#Flynn-27241-012`,
`WO#WOT2079199`; `sharePointWoNumber` takes `ext_name` first and drops only a
real "WO-" prefix). **A work order that already holds a SharePoint Link is
filed in that folder** (`adoptLinkedFolder`: `itemFromLink` reads a plain
address by its path, a sharing link through Graph `/shares`; logged
`sharepoint_folder_linked`), and **an Ecotrak work order never gets a folder
from OBI** (Elise 2026-12-02): ClickUp's automation makes it, and while
SharePoint is on, `fillEcotrakSharePointLinks` (the ClickUp minute cron,
whatever "ClickUp → OBI" says) reads the task's SharePoint Link once the work
order is a minute old, every 2 minutes for a day, then daily; when it lands,
`fileFromClickUpLink` files the work order there and copies the approved
files that waited (`WAITING_FOR_CLICKUP_FOLDER` on their rows). **Only work
orders created after the switch went on** (Elise, 2026-12-02): an unforced
`fileWorkOrder` (create paths, sweep retries) and `fileAttachment` act only on
a work order created since the later of the Integrations switch's `on_since`
and the setting's `*_since` (`woStart` / `filesStart` + `createdSince`) — an
older work order holding a folder no longer has its files copied — and the
sweep's link back-fill reads the same window. Only "Create folder now" (force)
reaches an older one. **A file added from 2026-12-03 on is copied whatever its work order's
age** (migration 0196, Elise; `fileIsCovered` / `filesAddedFrom`): 0196 stamps
`sharepoint_setting` row `files_from`, and an approved file whose attachment was
created since then goes to the work order's folder. `sharepoint_file.requested`
marks older files asked for by name (0196: 1903-88 and 372070756), copied by the
next hourly sweep or Run now.

**Each client names its ClickUp spelling and its SharePoint folder** (migration 0216, Elise
2026-12-08; `setClientClickUpNames` / `clickUpNameForClient` in `lib/clickupValues.ts`,
`tests/client-clickup-name.test.ts`). `client.clickup_name` is the client's option in ClickUp's
`22. FM`: `getConfig()` (services/clickup.ts) reloads every record's value, `findOptionFor('22. FM')`
asks it before `CLICKUP_OPTION_ALIASES` (now only the fallback), and `clickUpClientAlias` reads
ClickUp's value back as the record that names it (a record with its own name is never found by the
table's). Clients › Edit has **ClickUp FM name** (Elise 2026-12-08: the label says it is the FM field) (suggestions = the `22. FM` options the sync last read,
`ClientsListResponse.clickup_names`) beside SharePoint folder; a new client needs both
(`CLIENT_REQUIRED_ON_CREATE`). 0216 filled, only where empty, the `22. FM` option the sync already
matched (55 clients, so nothing it sends changes) and the folders found under `2026 - SFM` (25 more).
No seed twin: the seed truncates neither table.
**The options are re-read; a new name is sent** (Elise, 2026-12-08, no migration;
`refreshVocabularyIfStale` / `requeueRefusedOptions` / `requeueClientWorkOrders` in
`services/clickup.ts`, `tests/clickup-vocabulary-refresh.test.ts`). The List’s fields, statuses
and members used to be read only by the panel’s refresh button (the copy dated from 2026-11-30, so
16 tasks for Baseline Fitness, CAVA, Corner Bakery Cafe and Love’s Travel went without their FM after
those options were added). Each run now reads them again once the copy is
`VOCABULARY_REFRESH_MINUTES` (15) old; when a dropdown’s options changed, every link whose
`pushed.__errors` holds a "not an option" refusal is queued again. Saving a client’s ClickUp FM name
queues its work orders that have a task, so the FM goes out under the new name.

**The client records decide an email's client** (migrations 0217 + 0218,
Elise 2026-12-08; `pickIntakeClient` / `intakeClientProblem` /
`intakeSourceForPortal` / `intakeMatchKey` in shared `emailIntake.ts`,
`intakeClientRules` in `services/emailIntake.ts`, `emailIntakeInput` in
`services/portfolioExtras.ts`, `tests/email-intake.test.ts`). ServiceChannel,
Corrigo and SeamGo send every client the same email, and NO client list is in
code any more: the parser reads the value the subject gives — ServiceChannel
the customer segment, Corrigo the name after "received from" (else the body's
Customer Name line), SeamGo the work order prefix — and matches it against the
active clients of that source (`client.email_intake_source`, else the Client
portal): their **name in the email** (`email_intake_match`) first, then their
own name; case, punctuation and spaces ignored, an apostrophe joins
("Macy's" = "MACYS"), the name found as whole words inside the value, longest
wins, a tie = an Error naming both; SeamGo is the exact prefix, field only.
No match = Error "No client has "X" for ServiceChannel…" (fix the profile,
Retry). Clients › Edit draws the box when the Client portal is one of the
three (SeamGo joined `CLIENT_PORTAL_TYPES`) or the record already has a
source; the label and an example per source (`EMAIL_INTAKE_MATCH_LABEL` /
`_HINT`). 0218 filled the 25 clients the code listed (from the subjects
received to date, else the old keyword), never touching their Client portal
(setting it would turn on the portal's status order and message outbox for
their work orders). Only the Store stays in code, keyed by the client
(`SERVICECHANNEL_STORE`, `SERVICECHANNEL_NO_AFM`, `CORRIGO_STORE` +
`corrigoStore` for WKS / AMC, `SEAMGO_STORE`). One client per source + name
(unique index, 409). Not for 7-Eleven, OpenWrench or Trulieve.

**Import from ClickUp** (Elise, 2026-12-02, no migration; shared `clickupImport.ts`, `services/clickupImport.ts`, `POST /work-orders/import-clickup`, `components/wo/list/ImportFromClickUpButton.tsx`, `tests/clickup-import.test.ts`). Beside Add work order on Incoming Work Orders (both tabs), for `CLICKUP_IMPORT_ROLES` (oa, atl, tl, am, admin) and super admins (`mayImportFromClickUp`, 403 otherwise; code, not a Roles row): type the work order as ClickUp has it (task name = Client WO #, or the WO-… custom id) and **Sync**. READ ONLY against ClickUp: `getTaskByCustomId`, then the space copy by name / custom key; several tasks = the dialog lists them to pick. Refused (409 `CLICKUP_ALREADY_IN_OBI`) when a link holds the task or a work order (Trash too) has its number, name or Ecotrak ID. WO # = custom id, else name; Client WO # = name; status = ClickUp's through `CLICKUP_STATUS_ALIASES`, else Open; `created` source `clickup` by the person. Fields: `fillEmptyFromClickUp` (the one-time fill's rules, misfits listed back), the SharePoint Link (folder row skipped when it came), then AM / TL / ATL, portal type, Date Created as Add work order fills them, the create rules, and ClickUp's assignee as Assignee when an active dispatcher (`accountForClickUpPerson`: by email, else by name, "Trainee" beside our name ignored; `updateWorkOrderFields` as the importer). The `clickup_link` row is written with the task, held 10 minutes (`next_try_at`), then given `pushed` = `baseline` = its values, so the sync sends nothing back and never creates a second task.

**Import from ClickUp** (Elise, 2026-12-02, no migration; shared `clickupImport.ts`, `services/clickupImport.ts`, `POST /work-orders/import-clickup`, `components/wo/list/ImportFromClickUpButton.tsx`, `tests/clickup-import.test.ts`). Beside Add work order on Incoming Work Orders (both tabs), for `CLICKUP_IMPORT_ROLES` (oa, atl, tl, am, admin) and super admins (`mayImportFromClickUp`, 403 otherwise; code, not a Roles row): type the work order as ClickUp has it (task name = Client WO #, or the WO-… custom id) and **Sync**. READ ONLY against ClickUp: `getTaskByCustomId`, then the space copy by name / custom key; several tasks = the dialog lists them to pick. Refused (409 `CLICKUP_ALREADY_IN_OBI`) when a link holds the task or a work order (Trash too) has its number, name or Ecotrak ID. WO # = custom id, else name; Client WO # = name; status = ClickUp's through `CLICKUP_STATUS_ALIASES`, else Open; `created` source `clickup` by the person. Fields: `fillEmptyFromClickUp` (the one-time fill's rules, misfits listed back), the SharePoint Link (folder row skipped when it came), then AM / TL / ATL, portal type, Date Created as Add work order fills them, the create rules, and ClickUp's assignee as Assignee when an active dispatcher (`accountForClickUpPerson`: by email, else by name, "Trainee" beside our name ignored; `updateWorkOrderFields` as the importer). The `clickup_link` row is written with the task, held 10 minutes (`next_try_at`), then given `pushed` = `baseline` = its values, so the sync sends nothing back and never creates a second task.

**Sync from ClickUp** (Elise, 2026-12-03, no migration; `services/clickupSync.ts`, `POST /work-orders/sync-clickup`, the same button file and roles as Import, `tests/clickup-sync-from.test.ts`). Beside Import from ClickUp, for a work order ALREADY in OBI: the typed number finds its task (the link first) and OBI takes its values. READ ONLY against ClickUp. `fillEmptyFromClickUp` with `overwrite`: ClickUp's value replaces a different one, a blank there clears nothing, the SharePoint Link only fills an empty one, an Ecotrak NTE stays Ecotrak's; logged `via: 'clickup'` (never sent back), rules dispatched. Then the dispatcher, Cost and payments (`takeMoneyNow`, only while "ClickUp → OBI" is on), and the status last (`moveStatus`, no gates) unless OBI's already reads as ClickUp's (`statusInStep`: Ops Completed = done/incurred, Invoiced is never moved). The person's scope applies; several matches, another task's work order or one in Trash are refused.

**Empty fields filled from ClickUp, once** (Elise 2026-11-30, no migration;
`services/clickupFill.ts`, `scripts/clickup-fill-once.mts`, `fromCuFieldValue`
/ `fromCuDate` in `lib/clickupValues.ts`, `tests/clickup-fill.test.ts`). A
one-time run, never on a schedule: `npx tsx scripts/clickup-fill-once.mts`
from `app/` (a dry run; `--prod` targets Production, `--yes` writes, `--limit
N`). It reads every task of the ClickUp space (read only), finds each work
order's task (the sync's link, else custom id = our WO #, else the one task
named by our Client WO # that no other work order holds) and hands it to
`fillEmptyFromClickUp`: every field the sync's map (`resolveMap`) sends to
ClickUp that is EMPTY in OBI (bag and mirror column) takes ClickUp's value —
WO Description (the task's text), Client NTE, dates (Chicago wall time),
dropdowns by option name, Client through the `22. FM` alias, … — plus the
`extras` the run passes (the SharePoint Link, the PPR link). A value OBI
holds is never overwritten. Never filled: people fields, `CLICKUP_FILL_NEVER`
(Cost, Total Invoiced, visit mirrors, computed and history fields, Parts
Required, Profit), status, priority, the task name; an Ecotrak-synced NTE; a
Received on / Due date pair the wrong way round. Each value goes through
`normalizeFieldValue` (the field editor's checks; a misfit is left out and
noted in the run's CSV report), written under the row lock, logged `via:
'clickup'` signed "ClickUp sync", mirrors kept, City / State / Zip read off a
filled Address; **no automations are dispatched** (nothing new happened), and
`clickup_link.pushed` is told the values are already on ClickUp. There is no
migration 0177.

**Move to Trash from the work order** (Elise, 2026-12-01, no migration;
`components/wo/TrashWoButton.tsx`, in `WoHeader` after the copy buttons): the
list's bulk soft delete with one id, drawn only with `work_orders` delete; a
confirm, then it unpins the work order and goes back to Work Orders.

**Emptying the Trash** (Elise, 2026-11-30, no migration; `restoreTasks` /
`purgeTasks` in `services/adminMeta.ts`, `AdminTrashPage` in
`AdminSections.tsx`, `tests/trash-purge.test.ts`). Admin › Trash ticks rows (or
**Select all**) and **Restore**s them (`POST /admin/trash/restore {ids}`, the
same `mayRestoreFromTrash` gate as one Restore) or **Delete permanently**
(`POST /admin/trash/delete {ids}`, super admins only — the viewed person while
viewing as — 403 `TRASH_PURGE_FORBIDDEN`; a confirm first). This replaces
"nothing is removed permanently". Each work order is one transaction:
`DELETE FROM task` takes everything that references it ON DELETE CASCADE —
money records included (payment requests, invoices, vendor bills; Elise's
call) — the SET NULL tables keep their rows unlinked, the legacy `payable` stub
(NO ACTION) is deleted first and `parent_task_id` cleared. The audit trail
stays (activity_log has no FK) and gains a `deleted_permanently` row with the
work order's snapshot and counts of what went. After the commit the stored
files (attachments, sign-off sheets) are removed from Blob storage, best
effort (`deleteStoredFiles`). Not touched: the ClickUp task, the SharePoint
folder; an Ecotrak work order that Ecotrak sends again is created again (its
`cmms_wo_link` went with it). A new table referencing `task` with NO ACTION
must be handled in `purgeTasks`, or the delete of a work order holding such a
row fails (and is reported per work order).

**Address suggestions from Google Maps** (migration 0140, Elise 2026-11-15;
`packages/shared/src/addressSuggest.ts` pure, `lib/googlePlaces.ts`,
`services/addressSuggest.ts`, `routes/address.ts`,
`components/AddressInput.tsx`, `pages/admin/GoogleMapsPanel.tsx`,
`tests/address-suggest.test.ts`). The Address box on Add work order, on a
draft (`IntakePage`) and in the field editor (`FieldEditor`, so Overview's Job
details and All fields) is `AddressInput`: a text box that lists Google Maps'
addresses under it as it is typed (US only, from 4 characters, 300 ms after
the last key) and, on a pick, writes Google's formatted address with its ZIP —
which the forms' own `set` then reads into Street Address / City / State / Zip
Code. **Typing is always accepted**; the line under the box ("Address from
Google Maps" / "Not checked against Google Maps") is a hint, not stored. The
browser asks OUR API — `GET /address/suggest?q=&session=` and `GET
/address/place?place_id=&session=` (`work_orders` view or `intake` view) —
which asks the Places API (New) with `GOOGLE_MAPS_API_KEY` (the 0132 key; the
API must be enabled for it in Google Cloud, else Google answers 403 and the
box is plain typing). One session token per typing session, ended by the
pick, is how Google bills a session. **The switch** is a new integration key,
`google_maps` (Admin › Integrations, on by default): off = neither the
suggestions nor the 0132 ClickUp geocode (`placeAddress` answers `later`)
contact Google. `available: false` (`switched_off | not_set_up | daily_cap |
unreachable`) makes every Address box in the tab stop asking for 5 minutes.
**Use is counted**: `google_usage` (day, kind `autocomplete | place_details |
geocode`, uses; Chicago day; no FK, not truncated by the seed) is bumped by
`countGoogleUse` as each request is made; the Integrations row's note and the
panel under it (`GET /admin/integrations/google-maps`, `admin/integrations`
view) show today, this month and last month — counts, the dollars are on
Google's billing page. **The daily limit** on suggestion requests (the whole
team, 0 = none) is asked of that table before Google is, and is typed under
the row (migration 0141: `google_setting` row `daily_cap`, `PUT
/admin/integrations/google-maps/limit {daily_cap}`, `admin/integrations`
edit, 0 to 100,000, logged `google_maps_limit_changed`; `dailyCapInForce`:
that row, else `GOOGLE_PLACES_DAILY_CAP`, else 3,000; no FK, not truncated
by the seed). Not covered: the Ecotrak ingest, the CSV import and bulk edit do
not go through the box.

**Admin › Documentation** (migration 0075, `packages/shared/src/docs/`,
`services/docsSnapshot.ts`, `routes/adminDocs.ts`, `pages/admin/AdminDocsPage.tsx`,
`components/docs/`, `styles/docs.css`, `tests/docs.test.ts` +
`tests/docs-render.test.ts`). Three living documents on one page, tabs
**BRD · SOP · Lifecycle**, each with Print / Save as PDF (the print
stylesheet at the foot of `docs.css`, `body.docs-printing`), Download
Markdown (`brdMarkdown` / `sopMarkdown` / `lifecycleMarkdown`, pure, in
shared) and Download Word (the rendered HTML wrapped as a `.doc`) or
Download SVG for the chart. **The prose is a registry in code**: `brd.ts` assembles one file per part
under `docs/brd/` (platform, workOrders + woList, money, field, portfolio +
maintenance, communication, insight, admin + automation)
(`BRD_PARTS` → modules → features with what / value / controls (labels as
on screen) / rules / permissions / audit / BRD rule ids / since / deferred;
reviewed against the code by eight area audits on 2026-10-06 — the
registry says so where a screen is a prototype, API-only or unscoped),
`rules.ts` (`BUSINESS_RULES`, the numbered register with where each is
enforced and built / partial / deferred), `sop.ts` (`SOP`: the Tech Locator
SOP format — document control, role purpose, scope, who can use it,
definitions, SOP 1–20 as typed blocks, who-does-what matrix, success
metric), `lifecycle.ts` (`LIFECYCLE`: stages, one node per
`PHASE_BY_STATUS_NAME` status, edges by kind, gated statuses, side
processes). **The live half** is `GET /admin/docs/snapshot` (gate
`admin/docs` view on `actingAs` — the viewed person while viewing as, D6; 0075 grants it to admin / tl / atl /
am): statuses with counts, fields with section / options / create_mode,
roles with their level-one grants + scope + status mode, automations,
integrations (read with a super-admin bearer on purpose — the page is
already gated), approval tiers, holidays, dashboards, counts and the
`_migrations` ledger, which is the documents' revision history. **WHEN A
SCREEN, A BUTTON LABEL OR A RULE CHANGES, CHANGE ITS ENTRY IN THE REGISTRY
and bump `DOCS_REVIEWED_ON`** — `tests/docs.test.ts` fails when a sidebar
item (read from `AppShell.tsx`), an admin section, a work-order tab, an
integration or a status exists that the registry never names, when an
edge joins a status that is not a node, or when a feature cites a rule the
register lacks. The lifecycle chart (`LifecycleChart.tsx`) is one SVG:
columns = `PHASE_ORDER` + Off-ramp, node colours from the live statuses,
lock badge on gated nodes, Ecotrak push from `ECOTRAK_PUSH_BY_STATUS_NAME`,
click a node for its card; stages and side-process cards under it. The
test suite opens no database: `docs-render.test.ts` renders the three
documents to static markup with and without a snapshot instead.

**Guards added 2026-10-14** (the audit batch, AUDIT.md Must-fix 1 to 12; the
operator half, secrets, Neon branches, the repository and `main`, is
FIX-RUNBOOK.md at the repo root). (The batch's "Viewing as is read-only"
rule, IMPERSONATION_READ_ONLY and its allow / deny lists, was replaced on
2026-10-20 by migration 0088: viewing as can write and the audit row names
the real person — see "Viewing as writes" below.) **DEMO_MODE guards**
(`config.ts`, `services/auth.ts`, `routes/auth.ts`, migration 0082): the API
refuses to boot while `DEMO_MODE=true` if any of the 19 credentials in
`DEMO_MODE_SECRET_VARS` is set (`demoModeConflict`, pure; `SALES_TAX_API_KEY`
is the fourteenth, `GOOGLE_MAPS_API_KEY` (0132) the fifteenth, `GOOGLE_AUTH_CLIENT_SECRET` (Sign in with Google) the sixteenth,
`GMAIL_OAUTH_CLIENT_SECRET` (0171) the seventeenth, `FOLLOW_UPS_EXPORT_SECRET` (0267) the eighteenth, `TEAMS_CHECK_CLIENT_SECRET` (0275) the nineteenth). `CRON_SECRET` is left out on purpose: it authenticates
Vercel's cron to us, reaches nothing outside, and is inert in the demo, where
every cron route answers 403 before it reads it. The list is not exhaustive
by construction: `DATABASE_URL` (`user:pass@host`, no credential suffix) is
not boot-checked, and the seed marker is what refuses a demo pointed at a real
database, which was never seeded: `devBypassSignIn` and
`GET /auth/dev-candidates` answer 403 `DEMO_NOT_SEEDED` until the `app_meta`
row `seeded` exists (`assertDemoSeeded`: a missing table counts as not seeded,
any other database error is rethrown); 0082 creates `app_meta`, `seed.ts`
writes the marker as its last step and never truncates the table
(`tests/config-guards.test.ts`; it also fails when the API reads a
`*_SECRET` / `*_KEY` / `*_TOKEN` / `*_JSON` / `*_PASSWORD` name that is in
neither the list nor its allowlist with a reason, and pins the four files that
read `process.env` by computed name — `config.ts`, `ecotrak/client.ts`,
`ecotrakAdmin.ts`, `integrations.ts` — so a new computed read fails until its
author pins the credentials it reaches, as `ECOTRAK_CLIENT_SECRET` is, or
reads them by literal name; its `CRON_SECRET` tripwire reads
`routes/webhooks.ts` by meaning, so only presenting the secret outward,
comparing it by hand or dropping the demo guard trips it). **Seed host guard**
(`packages/db/src/seedGuard.ts`, `tests/seed-guard.test.ts`): before any pool
exists `seed.ts` resolves the host the way pg-connection-string does (a
`?host=` parameter wins, the last one given) and refuses unless it is
localhost / 127.0.0.1 / ::1 or `ALLOW_SEED` spells its `<host>/<database>`
(the host case-insensitively, the database exactly; the name alone is refused
because every Neon branch's database is `neondb`, and the refusal prints the
exact value to set). **Bag
writes lock the row**, and this is THE rule for `task.fields`: a whole-bag
`UPDATE task SET fields` runs inside the same `withTransaction` as a
`SELECT fields FROM task WHERE id = $1 ... FOR NO KEY UPDATE` and merges from
that read, never from a pool read; a transaction that also inserts a child row
(a visit, a sign-off sheet) locks the task row FIRST; bulk edit and the import
lock rows in id order; `assertMoneyNotLocked` takes a `Queryable` so the money
lock is checked on the transaction (`woFieldValues.ts`, `woBulk.ts` per row
and in the import's update branch, `visits.ts` `syncMirrors` and
`createVisit`, both `signoff.ts` writes, `assigneeHistory.ts`, `moneySync.ts`;
`tests/bag-lock.test.ts`). NO KEY, not plain `FOR UPDATE`, in all six: no bag
write changes `id` or `wo_number` (the only unique-indexed columns of `task`),
so it serialises bag writers just as `FOR UPDATE` would but neither blocks the
KEY SHARE a child INSERT (a comment, an attachment, a visit, an approval task,
a payment request) takes through its foreign key nor deadlocks two of them
upgrading it. The reason is written once, in `updateWorkOrderFields`
(`woFieldValues.ts:127-140`), and the other five point at it; the test reads
the unique columns of `task` off the migrations and fails when a new unique
index on `task`, or a bag-writer SET naming `id` / `wo_number`, would break
that premise (that writer then needs plain `FOR UPDATE` back). Other row locks
keep their own strength: purchasing (`rfq`, `purchase_order`) `FOR UPDATE`,
`users.ts` (`principal`) `FOR NO KEY UPDATE`, the Ecotrak ingest
(`ingest.ts:449`) `FOR UPDATE OF t`. **Purchasing and maintenance write in
transactions** (`services/purchasing.ts`, `services/maintenance.ts`,
`tests/purchasing-tx.test.ts`): `awardQuote`, `saveRfq`, `saveVendorQuote`,
`deleteVendorQuote` and `receiveOrder` lock the RFQ or the purchase order
`FOR UPDATE` and re-check its status under the lock (`awardQuote` reads the
vendor's blacklist flag under it too), and the delete-then-insert line
rewrites (requests, orders, job plans) commit as one. Every status move in
`actOnRequest` (submit, approve, reject, cancel, back to draft), `actOnRfq`
(send, close, reopen, cancel) and `actOnOrder` (close, reopen) is ONE
conditional `UPDATE … WHERE id = $1 AND status … RETURNING id` on the status
it moves from (the one it was read in; a purchase-order close from issued,
partly or fully received; the RFQ cancel from anything but awarded), refused
with the pre-check's own 409 when no row comes back; `actOnOrder` issue and
cancel lock the order `FOR UPDATE` and re-check under the lock (cancel also
its grant and the value received) before writing, the request freed in the
same commit; `saveRequest` / `saveOrder` rewrite only a record still in the
status they expect (`saveOrder` moves its request
`AND status IN ('approved','ordered')`); `saveDocTemplate`'s default flip is
one transaction, and a template saved as not the default clears that template
only (it used to clear the kind's default on every edit of another template);
every move logs after its statement (request back to draft, RFQ close /
reopen and purchase-order reopen gained their rows on 2026-10-14);
`vendorWork.ts` holds no delete-then-insert rewrite
(`tests/vendor-workflow.test.ts`). **The Pulse works and is gated**
(`services/obligations.ts`, `routes/obligations.ts`,
`tests/obligations-sql.test.ts`): the four `activity_log` joins cast
`t.id::text` (they had compared text with uuid since 0023, the error was
swallowed and the engine returned nothing), `/pulse`, `/obligations`,
`/notifications` and the snooze need `work_orders` view — **since 2026-10-27
the Pulse has its own Roles row**, `work_orders/pulse` view (`PULSE_PERM_KEY`
in `shared/permissions.ts`, a child of Work orders, so unset follows
`work_orders` view and nobody changed when it appeared): `/pulse`,
`/obligations` without `?wo=`, `/notifications` and its two read routes, the
sidebar item (`NAV_PERM.Pulse`), the route's `RequireCan` and the bell ask
it; one work order's clocks (`/obligations?wo=`) and the snooze stay on
`work_orders` view (`NAV_PERM.Pulse`,
`RequireCan` on the route; the top-bar bell polls `/notifications` only with
that grant, `useNotifications(enabled)`, so a role without it, sales, sees
its app notices alone), the list and the snooze append `woScopeSql` (an
out-of-book snooze is the 403 `outOfScope`), `?wo=` resolves through
`resolveTaskId`, the reconcile INSERT is `ON CONFLICT ... DO NOTHING` on the
0004 partial index, and a swallowed error logs `code`, `message` and
`task_id`. **The CSV import is scoped** (`services/woBulk.ts`,
`importWorkOrders(rows, opts, actor)`, `tests/import-scope.test.ts`): a WO
number outside the actor's rule-8.5 scope refuses the whole file with 403
`IMPORT_SCOPE` (`details.wo_numbers`); a non-blank status cell, or a home-list
cell on a new row, without `work_orders/status` edit refuses with 403
`IMPORT_STATUS_PERMISSION`; dry runs included, super admins never refused; a
number in Trash is skipped ("In trash"), and the update branch diffs against
the locked row and writes a status only when the file named one
(`importRefusal`, pure); the import dialog lists `details.wo_numbers` under
the API's sentence (the first 20, then "…and N more."). **Only a super admin
changes super admins** (`services/users.ts`, `routes/admin.ts`,
`services/dashboards.ts`, `tests/admin-super-admin.test.ts`):
`is_super_admin` in POST or PATCH `/admin/users` needs
`req.auth.user.isSuperAdmin` (the REAL user, never the acting one) or 403
`SUPER_ADMIN_ONLY` (`assertMaySetSuperAdmin`); a super admin's row (role,
name, status), client list (`PUT /admin/users/:id/clients`, clearing
included; a non-empty list on them stays the 400 "A super admin sees every
client already") and per-person dashboard overrides (`setUserOverrideView`,
the Share dialog's write) are changed by super admins only
(`assertMayEditSuperAdmin`). `actorIsSuperAdmin` is a required parameter of
all five writers (`inviteUser`, `updateUser`, `disableUser`,
`setUserClients`, `setUserOverrideView`): the admin routes pass the real
user's flag, the Share dialog the acting identity's, which is never wider.
The ring check runs again where the write happens: on the principal row
locked `FOR NO KEY UPDATE` in `updateUser` and in `setUserClients` (whose
DELETE + INSERT now run under that lock, so two replacements of one person's
list serialise), and in `setUserOverrideView`'s conditional UPDATE (409 "The
account changed while it was being edited — try again" when the row was
promoted in between). The last-super-admin count and the UPDATE run in one
transaction under `pg_advisory_xact_lock(ADVISORY_LOCKS.superAdminRing)`
(7262027), and `user_updated` / `user_disabled` log the row as locked
(before) and the UPDATE's RETURNING (after). The Users page locks the switch
and a super admin's Role / Disable controls with the API's sentence.
**Receivables is
gated and honest** (`App.tsx`, `pages/ReceivablesPage.tsx`,
`lib/receivables.ts`, `tests/receivables-no-fake.test.ts`): `/receivables`
needs `invoicing` view (`RequireCan`), the Audit tab (hidden since UAT Wave D,
M23) carries a prototype
banner, every fact is read from the list payload (Assignee, CICO status, BFI
through `columns=`, the quote through `/quotes`) or drawn as "not tracked
yet" and never counted as a finding, and the three list windows are the
pinned constants `WO_LIST_CAP` (500), `QUOTES_LIST_CAP` (200) and
`INVOICES_LIST_CAP` (500), the page saying when one is hit. **The migration
ledger is checksummed and locked** (`packages/db/src/migrate.ts`,
`migrateLedger.ts`, `tests/migrate-ledger.test.ts`): `_migrations.checksum`
is the sha256 of the file with CRLF folded to LF, each file and its ledger row
commit in one explicit transaction, the run holds
`pg_advisory_lock(ADVISORY_LOCKS.migrate)` (7262026) on a DIRECT connection
(it prefers `DATABASE_URL_UNPOOLED` and refuses a `-pooler` host before
connecting), waits at most 120 s for another run, refuses an applied file
whose checksum changed unless `MIGRATE_ALLOW_CHECKSUM_MISMATCH=1`, backfills
NULL checksums from the files on disk, and writes nothing when refused. Also
refused before anything is written, exit 1, with no override: a file to apply
that, outside comments, strings, quoted identifiers and `$$` bodies, manages
its own transaction (BEGIN / START TRANSACTION / COMMIT / ROLLBACK at a
statement start) or says CONCURRENTLY anywhere (`migrationFileProblems`,
named with its file and line); and a `DATABASE_URL_UNPOOLED` the guard cannot
read as a URL (`u:p@/db`, which pg would open as PGHOST or localhost),
whatever `DATABASE_URL` or `ALLOW_MIGRATE` say. `ALLOW_MIGRATE` is compared
as `ALLOW_SEED` is (`seedConfirmed`: the host case-insensitively, the
database exactly, a target with no host or no database refused outright).
**Advisory locks have one registry** (`packages/shared/src/advisoryLocks.ts`,
`tests/advisory-locks.test.ts`): `ADVISORY_LOCKS` names every key (`migrate`
7262026, `superAdminRing` 7262027); the test pins the values, that they
differ, and that every `pg_advisory*` call site in the tree (today
`services/users.ts` and `packages/db/src/migrate.ts`) reads its key from
there, so a new advisory lock is a key there and a path in the test, never a
literal. **The tests are hermetic**
(`vitest.config.mts` `setupFiles: ['tests/setup.ts']`; `config.ts` skips
`loadEnvFile` under `VITEST`): the suite sets its own auth, origin and
database variables, opens no database, and passes under
`env -i PATH SYSTEMROOT npx vitest run`, which is what CI gets. Error codes
the batch added, all under the house `details.code`: `IMPERSONATION_READ_ONLY`,
`DEMO_NOT_SEEDED`, `SUPER_ADMIN_ONLY`, `IMPORT_SCOPE`,
`IMPORT_STATUS_PERMISSION`. The dependency update (fastify 5.12.7, fast-uri
3.1.8 / 4.2.2, react-router and react-router-dom 6.30.6) changed only
`package-lock.json`.

**UAT round 1, Wave A — money integrity** (migration 0083,
`docs/specs/uat-round-1.md`, `packages/shared/src/moneyGuards.ts`,
`tests/uat-wave-a.test.ts`). House rule D1: an integrity fault is a hard
refusal (409 + `details.code`); a business-judgment overage raises an
`approval_task` that holds the money step until a manager approves it (the
approval stores `detail.covers`, the figure it lets through, so the same
click then goes through — `raiseMoneyHold` / `approvedCover` in
`services/approvals.ts`); the rest warns. **Maker ≠ checker (D2):**
`selfApprovalVerdict` in shared; 403 `SELF_APPROVAL` when the requester
approves or pays their own payment request, the recorder approves their
vendor bill, the submitter (`quote.submitted_by`, else `created_by`)
approves or sends their quote, the raiser of ANY approval task approves it in
`decide` (status requests, money holds), the requester approves their
purchase request, the drafter approves their PO over the limit, the raiser
sends their invoice; a super admin may, and the decision's audit row carries
`self_approved: true`; the web locks each button with "(maker ≠ checker)".
**Payments (#4/#5/#7/#24/#25):** Pay only from `approved` (409
`PAYMENT_NOT_APPROVED`); every status move — and quote `transition`,
approvals `decide`, invoice and vendor-bill `move` — is ONE conditional
`UPDATE … WHERE id = $1 AND status = <read> RETURNING`, the loser gets a 409
(`PAYMENT_MOVED`, `QUOTE_MOVED`, `ALREADY_DECIDED`, `INVOICE_MOVED`,
`VENDOR_BILL_MOVED`), so Cost is added once. Before approve AND pay,
`assertPaymentNotHeld`: Cost + amount past the NTE with no approved override
covering it raises / refreshes the `nte_override` (detail `projected: true`,
`payment_request_id`; 409 `NTE_OVERRIDE_REQUIRED`), past the approved
quote's price or cost side raises `over_quote` (409 `OVER_QUOTE`); a rule
re-raising an NTE override for a cost already covered raises nothing, and
reconcile keeps a projected hold while its payment waits. Each payment row
carries `money_hold` (the lock reason). Purpose is J / M / A, numbered per
work order under the task lock (`nextPurpose`), free-text rows untouched.
**Vendor bills (#20):** total > 0, a vendor's bill number once (409
`VENDOR_BILL_DUPLICATE`, partial unique index), a bill above what is still
owed (approved quote `total_cost` − paid requests − other approved / paid
bills) raises `bill_over_owed` (409 `BILL_OVER_OWED`); since 2026-11-02
("paying twice", `tests/paying-twice.test.ts`) a bill with no approved
quote cost raises it too when vendor money already went out on the work
order (`billNeedsHoldWithoutQuote`), and the payment holds (request time,
Approve / Pay, the row's `money_hold`) measure Cost PLUS the approved / paid
vendor bills (`vendorMoneyOut`; bills still never write Cost). The two new task
types live in the inbox section **Money holds** (`approvals/money`, unset
inherits `approvals`). **Purchasing (#21):** a vendor is a record
(409 `VENDOR_REQUIRED`, a typed name is refused on requests and orders), one
live PO per purchase request (409 `PO_EXISTS`, partial unique index, the
request row locked), a PO with no request above the PO limit
(`purchasing_setting` key `po_limit`, default `PO_LIMIT_DEFAULT` $5,000, no
row inserted; Admin › Settings › Purchase order limit, `PUT
/purchasing/settings`, `admin/settings` edit, logged
`purchasing_setting_updated`) needs **Approve over limit**
(`approvePoOverLimit`, `purchase_order.limit_approved_by/_at`, cleared when
the draft is saved again) before Issue (409 `PO_OVER_LIMIT`). **Quotes
(#8/#23):** editing a `pending_approval` quote sends it back to draft
(`quote_returned_to_draft`); a quote above the NTE is not sent (409
`QUOTE_OVER_NTE`); `Quote.permissions` carries `self_approval` and
`over_nte`. **Invoices (#2/#10/#26/M7):** raised only in the done group or
later (`invoiceAllowedForStatus`, 409 `INVOICE_NOT_DONE`), checked again
under the task lock and backed by `invoice_one_live_per_task` — a repeat
returns the live one; Send writes Total Invoiced; Mark paid needs
`{reference, paid_on}` (400 `INVOICE_PAYMENT_DETAILS`, `invoicing` edit).
**Bounds (M1):** `MONEY_MAX` 9,999,999.99 and `PERCENT_MAX` 999.99 on the
route schemas, `MONEY_RE` seven whole digits, money custom fields checked in
`coerceValue`, and the error handler maps Postgres 22003 / 22P02 to 400 with
`details.code = VALIDATION`. The three 0083 unique indexes are created in DO
blocks only when the rows on file already satisfy them (a NOTICE otherwise).

**UAT round 1, Wave B — access and scope** (migration 0084,
`docs/specs/uat-round-1.md`, `packages/shared/src/access.ts`,
`services/recordScope.ts`, `tests/uat-wave-b.test.ts`). **D3:** the
dispatchers are ONE list, `DISPATCHER_ROLE_CODES` / `isDispatcherRole` /
`dispatcherTier` in shared `access.ts` (om_probation = probation — ops_coord
was the same position and 0088 merged it in —, om, senior_om = senior; `assigneeAvailability.ts` no longer keeps
its own copy). **D4 / #12 / #14 / M13 / M20 — the role matrix is 0084**
(a session-only `pg_temp.wb_grant(code, path, grant)` merges a grant into one
path; role is not truncated by the seed, so only the field_def flags have a
seed twin): invoicing full for admin and ar, view for tl / atl / am (0021's
blanket view had made 0045 skip them); every system role but
`MONEY_ROLE_CODES` (admin, tl, atl, am, ar, ap) and service loses view and
edit on Cost, Profit, Total Invoiced and Discount
(`MONEY_HIDDEN_FIELD_KEYS`) and invoicing altogether; the Margin % stays — the
new computed column `margin_pct` (`MARGIN_PCT_SQL` in `woFields.ts`, a header
path nobody narrows), `money.marginPct` on the detail (`redactWorkOrder` now
nulls cost / invoiced / profit one by one) and `margin_pct` in the record's
Cost card (`redactRecordMoney` in `woRecord.ts`). exec_guest and ops_coord
are copies of om_probation (after the M13 pass); ops_coord then loses
vendors, vendor_map, clients and contracts, and is on Only theirs in request
mode (ops_coord no longer exists: 0088 moved its people to om_probation,
whose grants stand); vr_officer and oa are request mode with `work_orders/scope` view true
(they source / intake for every work order and are never its Assignee); new
system role `hr` holds `admin/users` + `admin/roles` view / edit only.
**#13 — a record opened by its own id follows its work order:**
`assertRecordInScope(kind, id, actor)` (`RECORD_TASK_SQL`: payment_request,
invoice, vendor_bill, billing_proposal, vendor_credit_note, approval_task,
wo_visit) runs at the top of every `/payment-requests/:pid…`,
`/invoices/:id…` (the print page reads it), `/vendor-bills/:id…`, billing
proposal confirm / dismiss, credit notes, approval-task approve / reject /
claim (acknowledge / withdraw are the requester's own) and `/visits/:id…`
route; POST `/invoices` and `/vendor-bills` run `assertTaskInScope` on the
body's `task_id`; a trashed work order is still checked. Quotes (and the
quote print page), attachments, calls, AI drafts and purchasing were already
scoped (`resolveTaskId` + `task_id = $2`, `scopeOr`); the test pins all of it.
**#17 — client-safe:** `field_def.client_safe` (0084; off for the Finances,
Payments, Invoicing and AR sections and the money figures,
`clientUnsafeDefaultBagKeys()`, which seed.ts re-applies — keep in step; the
core columns follow `defaultClientSafe`, Margin % off), a **Client-safe**
column in Admin › Custom fields (audited in `field_def_updated`), carried on
the catalogue and `resolveField`. A tracker's link, email and client CSV are
built AS ITS OWNER (`trackerOwner`: `created_by` through
`loadPrincipalById`; a disabled owner shares nothing): rows =
`listWorkOrders(…, owner)` ∩ `trackerFilters` (the client), columns and
charts = ticked shared AND client-safe AND `canViewField` for the owner;
saving a shared non-client-safe column or chart is 400
`CLIENT_UNSAFE_COLUMNS` naming them (the Tracker dialog locks the switch).
**#18 — nobody raises their own rights:** `assertNotSelfEdit` /
`assertNoSelfRightsChange` (403 `SELF_EDIT`, super admins included, on the
pool read and again on the locked row) cover role, status, super-admin flag,
client list and overrides (Adjust and the Share dialog's per-person tick) —
they replace the two old 400s for removing one's own super admin and
disabling oneself; a name change passes. `grantsExceeding` (shared, pure) +
`assertGrantWithinOwn` / `assertRoleGrantWithinOwn` refuse a non-super-admin
handing out, by invite, role change or role edit, an action they do not
hold — including a grant above their own explicit refusal (403
`GRANT_EXCEEDS_OWN`, `details.exceeds`; a role edit is compared with what
the role already granted). Role DEFINITIONS (POST / PATCH / DELETE
`/admin/roles`) also need `mayEditRoleDefinitions`: a super admin or the
Admin role, or since 2026-11-30 (Elise) the Account Manager role
(`ROLE_EDITOR_ROLE_CODES` = admin, am; 403 `ROLE_EDIT_RESTRICTED`; the Roles page reads it and says
"Only a super admin or someone in the Admin or Account Manager role can change roles."). **The AM gives anyone any role** (migration 0178, Elise 2026-11-30;
`ROLE_ASSIGNER_ROLE_CODES` / `mayAssignAnyRole` in shared `access.ts`): 0178
opens `admin/users` view / edit to role `am`, and inviting or changing a
person's role skips `assertGrantWithinOwn` for them (the Users page draws no
role locked); their own role (SELF_EDIT), a super admin's account and the flag
(SUPER_ADMIN_ONLY) and Adjust stay refused. The
dashboards Share dialog calls `updateRole` without an editor (it writes only
the sharer's own board). As specified, `hr` can therefore invite people only
into roles within its own grants and cannot edit role definitions — see the
spec's open question. **D6 / M12 — viewing as = their rights everywhere:**
`permissionSubject(req)` (`services/activity.ts`, `actingAs`, which is the
user when not viewing as) is what `requireAdmin`, `requireSuperAdmin`, GET
`/admin/roles`, `/admin/permission-fields`, `routes/adminDocs.ts`,
`routes/adminIntegrations.ts` and `routes/integrations.ts` check; the ids they
return are the viewed person's since 0088 (the audit row is re-signed to
the real user), and the user-writing routes read `isActingSuperAdmin` /
`writer` — the viewed person too, never wider than the super admin signed
in. Starting and stopping a view reads `req.auth.user`
(routes/auth.ts) and the ActorSwitcher keys on `user`, so a super admin can
always stop. The audit export is gated on the viewed person and logged under
the real user with `viewing_as`. The web reads `actingAs` throughout
(AdminUsersPage's ring now too). **M28:** `activityFieldKey` (shared) names
the catalogue field an audit row is about; `redactActivityValues` keeps an
Admin › Audit row (and its CSV line) on a field the reader cannot see but
nulls before / after (`redacted: true`); `/activity` and the detail's
`recent_activity` drop such rows; `widgetFieldsVisible` (dashboards.ts)
answers a card or a preview whose `widgetNamedFields` (value, group, time,
filter and duration-leg fields) include one the VIEWER cannot see with
`{error: 'not available'}`. Free-text audit search over before / after
skips rows on a field the reader cannot see (UAT T6, below).
**M29:** `principal.site_restricted` (0084, backfilled from principal_site)
is what the session reads; on with an empty list = no sites and no work
orders; `setSiteAccess(id, sites, actor, restricted)` writes the flag and the
list under the person's row lock (`FOR NO KEY UPDATE`), PUT takes
`restricted` (omitted = list non-empty), Admin › Sites & assets lists every
flagged person with a **Restrict to sites** switch. New error codes:
`SELF_EDIT`, `GRANT_EXCEEDS_OWN`, `ROLE_EDIT_RESTRICTED`,
`CLIENT_UNSAFE_COLUMNS`.

**UAT round 1, Wave C — workflow** (migration 0085,
`docs/specs/uat-round-1.md`, `packages/shared/src/workflow.ts` + the gate half
in `statusGates.ts`, `tests/uat-wave-c.test.ts`). **#2 — the billing
statuses ask the Done gate:** `statusGateFor(target, current)` answers
`done` for Ready to Invoice, Invoiced Not Paid and Invoiced
(`INVOICING_GATED_STATUS_NAMES`) unless the work order is already done or
later (`DONE_OR_LATER_STATUS_NAMES` = the Done and Invoiced phases, pinned to
`PHASE_BY_STATUS_NAME` by the test) — it passed the gate on the way in, or was
loaded there before the gate existed. `statusGateBlocker` reads the current
status itself when a caller does not pass it, so changeStatus (passes it),
bulkUpdate (asks per row), requestStatusChange and decide are all covered; the
status menu passes `current.name`. The lifecycle marks the three nodes gated.
**M3 — a gated status holds its field:** `gateHoldingField` /
`assertGateHoldsFields` (409 `STATUS_GATE`, `details.held = true`,
`details.field`) refuse emptying Parts Required in the two parts statuses and
the Cost from Done / Incurred on, in `updateWorkOrderFields` (status read
after the `FOR NO KEY UPDATE`) and in `bulkUpdate` (whole selection, against
the status the row will have; again under the row lock); `assertQuoteHeld`
runs on `updateQuote`'s transaction when sections are rewritten and rolls the
rewrite back while the work order is in Quote Ready or done or later
(`statusHoldsQuote`) — the builder's autosave then shows the 409.
**#15 / #16 — no side doors:** 0085 sets `work_orders/status` to request
(edit false, create true) outright for the four dispatchers
(`REQUEST_MODE_DISPATCHER_ROLES`, = D3's list); a new permission path
**`work_orders/lifecycle`** (edit; "Cancel, pause and complete" under Work
orders in Roles; unset follows `work_orders` edit) gates Cancel, Reopen,
Pause, Resume, Complete service and clearing the completion
(`requireLifecycle` in `woRecord.ts`, 403), and 0085 turns it off for every
request-mode system role (`LIFECYCLE_LOCKED_ROLES`: the dispatchers,
vr_officer, oa); the record's `can.lifecycle` hides the buttons. The NTE (the
header `nte` path and `16. Client NTE 🔴`), the SLA dates (Due Date, SLA Due
Date, SLA Requested, SLA Updated) and the AR section are edit false for the
dispatchers and vr_officer (`DISPATCHER_LOCKED_FIELD_PATHS`,
`FIELD_LOCKED_ROLES`; oa keeps them, it types them at intake and on Add work
order; Cost was already hidden by 0084). Check-ins: see "Check-in moves On
Site". An approved status request still moves the status at once and pushes
nothing (D5). **M5 — the status follows the quote:** after Send, the client's
approval and the client's decline commit, `followQuoteEvent` (quotes.ts)
moves the work order through `changeStatus` with source `'quote'` to
`QUOTE_EVENT_STATUS_NAME` — Waiting for Approval, Approved, Waiting for Quote
(Yoda: a decline is re-quoted in a new round) — only from the statuses before
it (`quoteEventStatusName`; a work order further along, or a status that does
not exist, is left alone); a refusal never undoes the quote act and rides on
the reply as `Quote.status_move`, which the builder prints. **M6:**
`clientApproveQuote` needs a note or an `attachment_id` (a file on the work
order, not declined; 400 `CLIENT_APPROVAL_EVIDENCE`), stored in
`quote.client_decision_attachment_id` (0085) and named in the client-visible
comment; the builder's sheet has a "Client’s approval on file" select.
**M4:** the ONE client-visible quote message is Send's ("Quote for $X sent to
the client for approval — …"); submit and approve post nothing for the
client, and the builder's and the list's chained "Approve & Send" became
**Approve** — **Send to client** is its own click. **M8:**
`nextVisitStamps` (shared) is how createVisit / updateVisit build a visit:
typed stamps first, a status move fills only an EMPTY stamp (moving back to
checked in keeps the typed check-in and clears the check-out; planned clears
both), and the status is read off the stamps; `checked_in_by/out_by` follow
the stamp. **M9:** `WorkOrderDetail.phases_visited` (every phase the status
history and the current status name) feeds the PhaseBar: a phase before the
current one that was never visited draws `is-skipped` (dashed, no tick).
Cancel is refused (409 `CANCEL_BILLED`, `cancelBlockedReason`) and not drawn
(`can.cancel_blocked`) once an invoice is sent or paid or a payment request
is paid. **M31:** Cancel stores `task.cancelled_from_status_id` (0085,
backfilled from the cancel's `status_changed` row) and is conditional on
`cancelled_at IS NULL`; Reopen needs a reason (400; logged as a `Reopened`
field row beside `Cancelled`) and, while the work order still sits in a
Cancel… status, moves it back through `changeStatus` (the reply's
`status_move` says where, or why not — shown on the record bar; Cancel's
own move is reported the same way now instead of being swallowed). **Since 2026-10-29 (Elise) Reopen goes to Open** (`REOPEN_STATUS_NAME`), not the status before the cancel, and is offered (`can.reopen`) for any work order in a Cancel… status (`isCancelStatusName`), stamped or not — the status menu, a rejected acceptance or an approved request leave no stamp; a direct `PATCH …/status` out of a Cancel… status is 409 `REOPEN_REQUIRED` and the status menu greys those picks (a status request still goes to a manager); `tests/reopen-to-open.test.ts`. **M18:**
no migration, seed or code creates a check-in automation — `moveOnSite` is
the one source; the two on the UAT database are an ops item (spec's
checklist). New error codes: `CANCEL_BILLED`, `CLIENT_APPROVAL_EVIDENCE`.

**UAT round 1, Wave D — data quality and UI** (migration 0086,
`docs/specs/uat-round-1.md`, `packages/shared/src/dataQuality.ts` (pure),
`apps/api/src/services/dataRules.ts` (the database half),
`tests/uat-wave-d.test.ts`). **#11 — one client list:** 0086 (and `seed.ts`
after it writes its work orders — keep in step) gives every client named on a
work order, a site or a PM schedule a `client` record (`lower(btrim(name))`,
the 0062 join), and the Ecotrak ingest calls `adoptClientsFromRecords` after
its commits (our database only). The Client on a work order is now the name
of an ACTIVE client record, matched case-insensitively and stored in the
record's spelling (`canonicalClient` / `checkFieldValue`, 400
`CLIENT_NOT_ON_FILE`): the field editor, bulk edit (bag key and the core
`client` column), Add work order and a draft's Submit (`validateBagValues` in
`woFieldValues.ts`), PM schedules; the CSV import refuses the whole file
naming the rows and clients (400 `IMPORT_UNKNOWN_CLIENT`, it never creates a
client). The `fields.Client` catalogue options and the Add work order form's
Client dropdown read the client records. **#22 / M22 — dispatchers:** a draft
needs its Client (`INTAKE_DRAFT_EXTRA_REQUIRED`; 11.1.1 itself is unchanged);
a name ADDED to the Assignee seat (`addedAssignees`) by a person is an active
human whose role `isDispatcherRole` (`assertDispatchers`, 400
`ASSIGNEE_NOT_DISPATCHER`) — field editor, bulk edit, Add work order, a
draft's Submit, Accept, the Assignment Manager, a PM schedule's save. A
rule's own write (`auto`) and the PM raise (`opts.system`, the schedule was
checked when saved) are not asked. `/principals/availability`, the
`fields.Assignee` options and the Add work order / draft / Accept pickers list
dispatchers only. **M2 — values fit their field:** `checkFieldValue` on every
written custom value (money not negative, a dropdown one of its options in the
option's spelling, a State a US code upper-cased, no date before 2000) and
`assertDateOrder` (Received on ≤ Due date, asked only when the patch touches
one of them, against the bag as the save leaves it, under the row lock); a new
WO # is required, its format not checked since 2026-10-30, Elise (`woNumberProblem`, Add work order and
a draft's Submit). 400 with `details.code = VALIDATION` and `details.field`.
Stored values are never re-checked. **M10:** `raiseNext` refuses (409
`PM_ALREADY_RAISED`) while an occurrence on or after today already has its
work order — `next_due_on` is "the date after the last one claimed", which is
why every press used to raise another future date. **M11:** "No visit
logged" counts open / active / pending work outside Invoiced Not Paid
(`NO_VISIT_*`; future work is read off the Scheduled Date since T9, below). **M14:** Approve / Decline live only in
`PhotoReviewViewer` (full size, ← / → step, Esc closes); the review POST
needs `viewed: true` (400 `ATTACHMENT_NOT_VIEWED`); the uploader may approve
their own photo (no D2 on photos); approved photos show on the Client invoice
card (`ApprovedPhotosStrip`). **M15:** `integrationState` — On · set up /
On · not set up / Off. **M16:** Settings › Access reads `config.signIn`
(`enrolmentSentence`). **M17:** Restore from Trash needs `work_orders` delete
or `admin/trash` edit (`mayRestoreFromTrash`, 403
`TRASH_RESTORE_FORBIDDEN`); the empty-state copy no longer says there is no
delete. **M21:** the header draws Cost only with the Cost field's view, the
Comp chip with Comp's, the Ecotrak chip for direct status movers, the
SharePoint chip for attachment creators. **M23:** Receivables opens on
Invoicing; the Audit tab is hidden (`AUDIT_TAB_ENABLED = false`) and the
per-person "Elise" tick column is gone. **M25:** Approvals has "NTE override
(cost over NTE)" (the 1.5.2 task) and "NTE increase requests" (the 0064
`wo_nte_request` asks across work orders, `GET /api/nte-requests`, scoped by
`woScopeSql`, `approvals/nte` view; decided through the work order's own
route). **M26:** Generate sheet needs `work_orders/fields/cico` edit only
and shows disabled with the reason when storage or the Comp layout is
missing. **M27:** the printed quote has no Markup column; its unit price is
the marked-up one. **M30:** `contract_rate_version` (0086, backfilled with
each card's rates at `-infinity`; an edit that changes the rates adds one at
now()); `contractForTask` picks the card in force on the work order's
received day (else its created day, Chicago) and reads the rates version in
force then, so invoice prefill, completion proposals and the AI draft never
re-price old work; `getQuote` reads the quote's snapshotted `contract_id`.
**M32:** `contractsOverlap` — two active cards with the same party / vendor,
client, entity, the same specificity of trades and sites sharing a value, and
overlapping dates — 409 `CONTRACT_OVERLAP` on create and edit. **#9:**
`quoteTotalTerms` lists incurred + the priced option + sales tax at its % +
line tax (RULE B: the included options + line tax) under the rail and on the
Client quote card, so the visible terms add to the Grand Total (formula
unchanged, D7). **L1:** `reportedSentence` drops the "Tech reported that"
prefix when the narrative already says who reported it. **L2:** Admin › Audit
times are America/New_York, labelled ET (`auditTimeET`); the CSV has Time
(ET) before Time (UTC). **L3:** `HISTORY_FIELD_KEYS` (Previous Assignees) is
refused for everyone by the field editor, bulk edit and the create paths, and
drawn read-only. **L4:** the locked admin page names the super admins from
`GET /principals/super-admins`; the docs registry no longer lists them. **L5:**
the BRD / SOP / lifecycle registry is served by `GET /admin/docs/content`
(and `/admin/docs/markdown?doc=`) behind `admin/docs` view; the components
take it as a `content` prop, `AdminDocsPage` is `React.lazy`, and
`packages/shared/package.json` declares `"sideEffects": false` so Rollup
drops the registry modules from the main chunk (the test greps a built
`dist/` when one exists). **L6:** the quote acts read Approve · Send to
client · Record client decision (— approved / — declined). **Margin:** the
list's `margin_pct` is the record's own figure (`recordMarginPct`: invoices
sent, else the quote, over Cost / bills / payment requests), computed for the
page's rows; a Margin % sort uses the same figure since T4 (below). New error codes:
`CLIENT_NOT_ON_FILE`, `IMPORT_UNKNOWN_CLIENT`, `ASSIGNEE_NOT_DISPATCHER`,
`PM_ALREADY_RAISED`, `ATTACHMENT_NOT_VIEWED`, `TRASH_RESTORE_FORBIDDEN`,
`CONTRACT_OVERLAP`.

**UAT follow-ups (T1, T4–T6, T9)** (migration 0087, `docs/specs/uat-round-1.md`
"Follow-up tickets", `tests/uat-followups.test.ts`). **T1 — test sign-in
accounts per role:** env `TEST_ACCOUNTS_ENABLED=true` AND a non-blank
`TEST_ACCOUNTS_PASSWORD` (never in the repo; `testAccountsFromEnv` in
`config.ts`, `config.testAccounts`) switch on `POST /api/auth/test-login
{username, password}` (public in `authGuard`) and `/auth/me`'s
`test_accounts: true`, which draws a small **Sign in with a username** form under Sign in
with Microsoft (`TestAccountForm` in `SignInPage.tsx`); either unset = no form
and a 404. Works in entra and bypass alike, independent of DEMO_MODE
(`TEST_ACCOUNTS_PASSWORD` sits in config-guards' `PUBLIC_OR_INTERNAL` with its
reason, not in `DEMO_MODE_SECRET_VARS`). Username = a role code: every `role`
row except `admin` (unless `TEST_ACCOUNTS_INCLUDE_ADMIN=true`) and `service`
(`testAccountRoleAllowed`, shared `testAccounts.ts`). The password is compared
in constant time over a sha256 of each side (`lib/testAccountAuth.ts`). In
DEMO_MODE `assertDemoSeeded` is asked first, as the dev sign-in does. The FIRST
success creates the principal (INSERT … ON CONFLICT DO NOTHING by email
`test+<code>@test.theone.local` — `TEST_ACCOUNT_EMAIL_DOMAIN`, the address IS
the marker, no principal column, no seed row), display name "Test <role
label>", that role, active, `is_super_admin = false`, audited
`test_account_created` (entity principal); after that the row is the admins'
like any other — a later sign-in touches only `last_login_at`, never role or
status, and a disabled one is refused with the same sentence
(`test_sign_in_failed`, reason `disabled`). Then the ordinary `session` row +
httpOnly cookie (`services/testAccounts.ts`), with **0087's
`session.test_password_fp`** = `testPasswordFingerprint` (16 hex of a sha256)
of the password it was issued under: `loadSession` signs a test account's
session out (`testSessionAllowed`) when the feature is off, when the
password has been rotated, or when the session has no fingerprint (the dev
picker no longer lists test accounts for that reason). Guards: `toPrincipal` (services/auth.ts) reads
`isTestAccount` off the email and forces `isSuperAdmin` false whatever the row
says; `testAccountAdminWriteBlocked` in `authGuard` refuses every non-GET
under `/api/admin/users`, `/api/admin/roles` and `/api/admin/portfolio/
site-access` for a signed-in test account (`req.auth.user`) with 403
`TEST_ACCOUNT_READ_ONLY_ADMIN` (`testAccountAdminRefusal()`, the one
builder of that 403), and `applySharing` (dashboards Share dialog:
role grants + per-person overrides) does the same; five failed tries per
minute per IP (`AttemptLimiter`, in memory — per Vercel instance, the comment
says so; the IP is the first x-forwarded-for on Vercel, `config.onVercel`,
else the socket) then 429 `TOO_MANY_REQUESTS` (new `ApiErrorCode`,
`details.code = TEST_LOGIN_RATE_LIMITED`); one refusal sentence for every
wrong part ("Wrong test username or password", 401); every success logged
`test_sign_in` (by the test principal, entity principal) and every failure
`test_sign_in_failed` (by the 'Test sign-in' service principal, entity
`test_sign_in`, keyed by the username as typed, with the reason) — no password
anywhere. `/auth/me` carries `is_test_account`; the top bar draws an amber
**Test account** chip (`.chip-test-account`, `--warn` tokens). The
impersonation rules are untouched (a test account is never a super admin, so
it cannot view as anyone). Caveats, on purpose: test principals are real
principals, so they appear in the assignee pickers (OM and the other
dispatcher tiers are dispatchers) and in notice fan-outs — that is how UAT
exercises scope; their names start "Test ". The attempt limit is per server
instance and per IP (on Vercel each warm instance counts alone), so on a
public deployment the shared password must not be a dictionary word.
**T4:** the record's margin is ONE formula, `recordMarginFrom` (shared
`woRecord.ts`: revenue = invoices sent, else the quote; cost = Cost, else
vendor bills, else payment requests), used by the Cost card (`loadMoney`)
and by `recordMarginPct`, now batched — one read each of tasks, quotes
(`quotes.quoteTotalsFor`, which prices like `getQuote`, contract multiplier
included), payment requests, vendor bills and invoices for all the ids,
gated by the viewer's grants as the record is. A sort on `margin_pct` up to
`MARGIN_SORT_MAX` (500) rows runs on that figure (`marginOrderedIds`: the
SQL ranks the leaders — group, breach — with `dense_rank()`,
`orderByMargin` orders, NULLs last, ties by WO #; the page is read by id)
and the reply says `margin_sort: 'record'`; past it the sort falls back to
`MARGIN_PCT_SQL` and says `margin_sort: 'sql'`, which the Work Orders page
shows as a "Margin % sort approximate" chip. `listMatchingIds` (select all,
bulk) now orders exactly as the list (`listOrderSql` / `marginOrderedIds`;
it used to be created-at), and the export goes through `listWorkOrders`.
Filters, group-by and dashboard cards on Margin % still read
`MARGIN_PCT_SQL`. **T5:** each
payment row's `money_hold` is `paymentLockReason` (shared `moneyGuards.ts`):
an open hold, the NTE projection, and now the over-quote projection against
the approved quote's price and cost side less an approved over-quote
`covers` (`quote_covers` in the row SQL); the queue and the work order's
Payables read the quotes in one batch (`bindableQuoteFiguresFor` →
`loadSectionsFor`, three queries per page; `listQuotes` uses the same batch
now), and so does every single request the API returns — read, created,
edited, approved, paid (`mapOne`). The quote SELECT is `QUOTE_BASE_SQL` +
`quoteSql(where, tail)`; nothing edits the SQL text any more. `QuoteListItem.submitted_by` (the maker, `COALESCE(submitted_by,
created_by)`) lets the Quotes list (`quoteSelfApprovalLock`) and the
Approvals Quotes lane draw Approve locked for the submitter. **T6:**
`buildAuditWhere(f, visibleFields)` (pure) matches the search text against
before / after only on a row with no field, a non-catalogue field, or a field
on the reader's ALLOW-list (`visibleAuditFields` over every `field_def` key
and `REDACTABLE_CORE_KEYS`, `activityValuesVisible`) — a `fields.*` key with
no field_def is never on it; WO #, field name and entity still match. **T9:**
"No visit logged" is `noVisitLoggedFilter()` (shared `dataQuality.ts`): live
groups, not Invoiced Not Paid (`NO_VISIT_EXCLUDED_STATUSES` lost the three
Sched statuses), no Visit Type, and Scheduled Date empty OR on / before
`today` — written distributed, (A ∧ empty) ∨ (A ∧ ≤ today), because the
filter language has no brackets; no new operator. `is_not_set` on a custom
field of any type now also counts `''` as blank (`compileRule`).

**Viewing as writes, Keep me signed in, one probation role** (migration
0088, Jordan 2026-10-20; `tests/viewing-as.test.ts`). **Viewing as can make
changes**: the app acts as the viewed person (their rights, scope and name on
the records they create — a payment request, a quote, a comment carry THEM as
author) and the audit log names the super admin. Mechanism, so none of the
~60 `INSERT INTO activity_log` sites changed: `plugins/authGuard.ts` wraps
every route handler (`onRoute`) in `runWithAuditContext({realActorId,
viewingAsId})` while `req.auth.isImpersonating`; `packages/db/src/client.ts`
sets the transaction-local settings `theone.real_actor_id` /
`theone.viewing_as_id` right after BEGIN in every `withTransaction`, and runs
a pool `query` whose SQL names activity_log (`ACTIVITY_LOG_RE`) inside its
own transaction so it gets them too; the BEFORE INSERT trigger
`activity_log_viewing_as` re-signs a row whose actor is the viewed person to
the real one and sets the new `activity_log.viewing_as_id` (a row the real
person signed only gains `viewing_as_id`; a service principal's row is left
alone; no settings = untouched, so the worker, the seed and every ordinary
request are as before). Work started after the response (the ClickUp
`onResponse` kick) is outside the context. Read side: `lib/actorName.ts`
`ACTOR_NAME_SQL` prints "Name (viewing as Other)" in the audit trail, the
Updates feed, field and visit history and the site / asset / client / vendor
histories; Admin › Audit carries `viewing_as` (drawn under the name) and a
"Viewing as" CSV column. Not re-signed: per-person counters outside
activity_log (`vendor_map_log.principal_id` counts the map open against the
viewed person). The read-only lists, `downloadLinkProps` and
`READ_ONLY_HINT` are gone; the switcher's chip reads **Changes logged as
you** (`VIEWING_AS_HINT`). Starting or stopping a view resets the browser's
query cache (`impersonate` / `stopImpersonating` in `AuthProvider.tsx`, Elise
2026-12-08, `tests/view-as-reset-cache.test.ts`): the field catalogue behind
every Client / Comp / FM filter was kept 5 minutes, so a By-entity person
viewed as showed the super admin's clients. **Keep me signed in**: `session.remember`,
`auth_transaction.remember` (carries the tick through the Microsoft round
trip; `/auth/login?remember=1`, `remember: true` on dev-login and
test-login); `createSession` / `sessionLifetimeMs` / `setSessionCookie` in
`services/auth.ts`; `loadSession` pushes a remembered session out to a full
`REMEMBER_ME_DAYS` once it is a day short (`rememberDue`) and the guard
re-sends the cookie (`renewedExpiresAt`); the choice is remembered per
browser (`theone.signin.remember` in localStorage). **OM Under Probation =
Ops Coordinator**: 0088 moves every ops_coord principal to om_probation
(whose grants stand — the ex-Ops Coordinators gain its technician list,
map, Clients and contracts view), disables the `test+ops_coord` test
account, retargets open approval tasks, automation `assign_role`s and
approval-tier role lists, drops the code from dashboards' `shared_roles`,
and deletes the role. `DISPATCHER_ROLE_CODES` / `REQUEST_MODE_DISPATCHER_ROLES`
are the three codes; `canClientDecide` (quotes.ts) uses `isDispatcherRole`.

**Payment approval by requester and amount, Quote Ready without a request,
no Markup column** (migration 0090, Elise 2026-10-22; `packages/shared/src/
paymentApproval.ts` pure, `tests/payment-approval.test.ts`). **Who has to
ask:** `paymentApprovalVerdict(requesterRole, amount)` runs once in
`createPaymentRequest` — an OM Under Probation's request always lands
`requested`; an OM / Senior OM's under `PAYMENT_AUTO_APPROVE_UNDER` ($500)
lands `approved` as it is raised (`payment_request.auto_approved`,
`approved_at = now()`, `approved_by` NULL, the `payment_requested` row says
`auto_approved: true` + `approval_reason`); everyone else's waits as before.
Pay is untouched (approved, a second person, the NTE / quote holds asked
again), so auto-approved means cleared for AP, not paid. **Who may say
yes:** `approvePaymentRequest` asks the 6.2.3 amount band again
(`assertTierAllows('payment', …)`, 403 `APPROVAL_TIER`; 0076 had stopped
asking for payments) and 0090 rewrites the payment bands: under $500 anyone
with `payments` approve · $500–3,000 tl / atl / admin · $3,000 and over am /
admin (still editable in Admin › Settings › Approval tiers; vendor-bill and
invoice bands untouched). Every payment row read with a viewer carries
`tier: {label, allowed}` (`MapOpts.viewer`, the bands read once per call by
`withTiers`), so Approve locks with the band on the Payments page, the
Payables card and the Approvals inbox; Reject is never banded. The Approvals
inbox approves a payment **in one click** — the "Approve this payment?"
confirm dialog is gone (the quote one stays). **Quote Ready needs no
approval:** `NO_APPROVAL_STATUS_NAMES` / `statusMoveNeedsNoApproval` in
shared `workflow.ts`; `PATCH /work-orders/:id/status` lets a request-mode
actor (`work_orders/status` create without edit) move DIRECTLY to one of
those (the status name is read by id; anyone else without edit is still
403), the status menu calls `patchStatus` instead of `requestStatusChange`
for them and tags the pick "No approval" (`.status-menu-direct`). The
11.2.1 quote gate and the Ecotrak check still run in `changeStatus`.
**Markup:** the quote builder's per-line Markup % column is gone
(`LineItemsTable`, `DraftLine` has no `markup_pct`); a line saved with a
markup loads with the marked-up unit price (`foldMarkup` in `quoteDraft.ts`,
the M27 figure) and saves back `markup_pct: 0`, so amounts do not move; the
API column, `computeLineAmount` and the AI draft's `markup_pct` are
unchanged (the fold shows the AI's marked-up rate). **Labor:** picking the
Labor type on a line with a blank description fills "Labor tech N"
(`nextLaborDescription`: the section's other labor lines + 1).

**One set of approval bands for payments and purchase requests** (migration
0115, Elise 2026-11-02; `tests/approval-bands-0115.test.ts`). Under $500 needs
no approval: `paymentApprovalVerdict` now reads the amount alone, so a payment
request under `APPROVAL_NOT_NEEDED_UNDER` lands `approved` whoever raises it
(OM Under Probation included; an overage still waits), and a purchase request
under $500 with every item priced (`purchaseRequestNeedsNoApproval`) is approved
on Submit (`decided_by` NULL, logged `auto_approved`). Above it the approval
tiers decide, `purchase_request` being a fourth `APPROVAL_TIER_KINDS` entry:
$500 to $3,000 TL / ATL, $3,000 and over AM, for both kinds (0115 rewrites the
payment bands too and drops Admin from them; a super admin always may).
`actOnRequest` approve asks `assertTierAllows` (403 `APPROVAL_TIER`), each
`PurchaseRequest` carries `tier` and the dialog locks Approve with the band.
Still editable in Admin › Settings › Approval tiers. **The AM covers the
bands below theirs** (migration 0162, Elise 2026-11-25,
`tests/purchase-bands-am-0162.test.ts`): every purchase_request band that
names roles and sits under the AM's band gains `am`, so $500 to $3,000 is
TL / ATL / AM (payments already name the AM in every band to $50,000).

**A payment that goes over asks for a reason** (migration 0107, Elise
2026-10-28; `paymentOverage` / `paymentOverageSentence` /
`mayDecideOverQuote` in shared `moneyGuards.ts`, `tests/payment-overage.test.ts`).
Before 0107 a request that took Cost past the NTE or the approved quote was
filed (an OM's under $500 even auto-approved) and the hold appeared only at
the first Approve / Pay. Now `createPaymentRequest` (and `updatePaymentRequest`
on a new amount) asks `overageFor` — Cost + this amount against the NTE less an
approved override's `covers`, and against the approved quote's price / cost
side less an approved over-quote's — and, when over, refuses with **409
`PAYMENT_OVERAGE_REASON`** (`details.over_nte`, `over_quote`, `projected`)
until `overage_reason` (≥ `OVERAGE_REASON_MIN` 5 chars) is sent. The Request
payment form catches it and opens `OverageReasonDialog`; submitting resends
with the reason. With it the request is filed `requested` (never
auto-approved), the reason is stored on `payment_request.overage_reason`
(Payables row, Payments queue) and, after the commit, `raiseOverageHolds`
raises / refreshes the `nte_override` and / or `over_quote` task with
`detail.reason` + `requested_by` — the Approvals inbox prints them on the row
and in the decision dialog (AM and the other `approvals/nte` deciders see the
NTE one). `assertPaymentNotHeld` at Approve / Pay is unchanged and is the
backstop (it copies the row's reason onto a hold it raises). **Over-the-quote
holds are decided by ATL, TL, AM, Admin** (`OVER_QUOTE_DECIDER_ROLES`, a super
admin always) — `requireOverQuoteLevel` refuses approve / reject / claim to
anyone else with 403 `OVER_QUOTE_DECIDER_LEVEL` whatever their Money holds
grant (so never OP Admin), and the inbox draws no decision for them. Rejecting
or deleting a payment now runs `reconcileApprovalTasks`, so its hold is
cancelled ("The payment it was raised for is no longer waiting") instead of
holding every other payment on the work order.

**A payment above the NTE is the AM's, with a reason** (Elise, 2026-11-03,
no migration; `mayApproveOverNtePayment` / `paymentAboveNte` /
`NTE_PAYMENT_APPROVER_ROLES` in shared `moneyGuards.ts`, `approveOverNte` in
`services/payments.ts`, `tests/payment-above-nte.test.ts`). Before, an
over-NTE request sat behind the open NTE override (decide it in Approvals
first) and then the amount band (TL / ATL for $500–3,000) refused the AM.
Now a `requested` payment whose Cost + vendor bills + amount pass the NTE
(`above_nte` on the row, covers ignored) is approved on the payment by role
`am` or a super admin (403 `NTE_PAYMENT_APPROVER` for anyone else), the band
is not asked, and the approver must give a reason (`POST …/approve
{nte_reason}`, 409 `NTE_APPROVAL_REASON` under `OVERAGE_REASON_MIN`). In the
payment's own transaction the open `nte_override` is approved with that
reason (covers raised to the projected cost), or one is filed approved, with
the usual `approval_task_approved` row and internal comment; the
`payment_approved` row carries `above_nte`, `reason` (Payment history shows
it). The over-quote hold still applies (`approve_hold` on the row =
`paymentLockReason` with `ignoreNte`). Payables / Payments open a reason
sheet on Approve, the Approvals inbox a "Approve this payment above the
NTE?" dialog showing the requester's reason. **Approving the hold in the
NTE override lane approves its payment too** (same day): an open
`nte_override` whose `detail.payment_request_id` names a payment still
`requested` is routed by `approveApprovalTask` to `approvePaymentRequest`
(AM level, the reason, both in one transaction) — before, the hold cleared and
the payment sat at Requested; the inbox asks the reason for such a hold
(`nteHoldForPayment`). A hold with no payment, or whose payment has moved on,
is decided as before. Approving never touches Cost: Pay adds it (0076).

**Dispatchers see payments only inside the work order** (migration 0108, Elise 2026-10-29; `PAYMENTS_PAGE_PERM_KEY` in shared `permissions.ts`, `tests/payments-page.test.ts`). The Payments page has its own path, `payments/page` view ("Payments page" under Payments in Roles; unset follows `payments` view, so no other role changed); `payments` view still opens a work order's Payables. Reads across work orders need the page: `GET /payments` and `GET /payment-requests/:pid` (`requirePaymentsOutsideWo`, which also lets `approvals/payments` view through, since the inbox's Payments lane reads the queue), `GET /vendor-bills` and `GET /vendor-bills/:id`; the sidebar item (`NAV_PERM.Payments`), the `/payments` route and Request payment's **Open Payments** link ask it too. 0108 sets OM, Senior OM and OM Under Probation to `payments` view + create (Elise had switched Payments off for them in Admin › Roles on 2026-10-20/22 as a stopgap), `payments/page` off and `approvals/payments` off. Invoices were already closed to them (0084).

**Payment history on the work order** (Elise, 2026-11-02, no migration;
`listPaymentHistory` in `services/payments.ts`, `GET
/work-orders/:id/payment-history` (`payments` view + the scope through
`resolveTaskId`), `tests/payment-history.test.ts`). The endpoint lists
every step of every request — requested (auto-approved said so),
edited (which fields), approved, paid, rejected (the note), method changed,
delete asked / refused / done (the reason) — with who and when, newest
first, eight then **Show all**. It reads the `activity_log` rows
`logPayment` writes (field `payment_request.status`), so a deleted request
keeps its history and nothing new is stored; a new payment action must join
`HISTORY_ACTIONS` (the test fails until it does). **The card is gone**
(Elise, 2026-11-03, again 2026-11-05: "history" means the payments and their
status — Payments on this work order); the route stays, unread by the web.

**Finances opens on the payment request form** (Elise, 2026-11-05, no
migration; `RequestPayment` in `pages/RequestPaymentPage.tsx`,
`tests/payment-history.test.ts`). Like the Quote tab and the builder, the
Finances tab draws the Request payment form in place (`embedded`: no
AppShell, breadcrumb or page header; the work order's own blocked callout
stays); its rail is the Finances card (`MoneyCard`, passed as `railTop`,
with the `money` tab grant), Money on this WO and **Payments on this work
order** (`PaymentsTable`, moved up from under the form). The Request status
and "processed by the AP team" cards are gone (on its own page too). Without
`payments` create the tab draws the Payment requests list instead. The
**Client invoice** card and the **Cost breakdown** left the work order
(`InvoiceCard.tsx` and `CostBreakdownTab` stay in the tree, undrawn); invoices
are raised in Receivables › Invoicing, and open NTE increase requests are
decided in Approvals › NTE increase requests. `?tab=payables` and
`?tab=costs` still open Finances.

**Notifications in the sidebar; no bell** (Elise, 2026-11-04, no migration;
`packages/shared/src/notices.ts` pure, `listInbox` / `markInbox` /
`inboxUnread` in `services/notices.ts`, `routes/notices.ts`,
`pages/NotificationsPage.tsx`, `styles/notifications.css`,
`tests/notifications-page.test.ts`). The top-bar bell (`PulseBell`) is gone;
**Notifications** (`/notifications`, everyone's own, no permission) is a
sidebar item whose badge is `GET /notices/count`. `GET /notices/inbox`
merges the person's `app_notice` rows with, for whoever holds
`work_orders/pulse` view, their Pulse pings (`notification`, kind
`pulse.<rule_key>`), filtered by `show` (all / unread / read), `kinds`,
`q`, paged 50 by a `before` cursor (microsecond time + source:id), with
per-type `{total, unread}` counts. `POST /notices/mark {read, items?|kinds?}`
marks rows, a type or everything read OR unread (unread = `read_at` NULL).
`NOTICE_TYPES` names and groups every kind `notify()` raises (Work orders ·
Approvals & requests · Vendors · Pulse escalations · Other); the test fails
when a new `notify()` kind has no entry — add it there. The page: a types
rail (group or one type), All · Unread · Read, search, Mark all read / Mark
all unread (on the type picked), tick rows to mark several, a toggle per row,
day bands; the filter rides in the URL. The 0059 routes stay.

**UAT list of 2026-11-09** (migration 0127, Elise;
`tests/uat-locks-2026-11-09.test.ts`). **Declining follows the approval
rules:** `rejectPaymentRequest` asks the amount band, or above the NTE the
Account Manager (`nteFacts`, shared with Approve), and a purchase request's
Reject asks its band; both buttons lock first (this replaces "Reject is never
banded"; rejecting an NTE hold in Approvals is still never blocked). **0127:**
OP Admin is view-only on the AR, QC, Payments and Invoicing sections and Not
fully paid, and has `payments` create / edit / delete / approve off
(dispatchers request payments; view stays); OM, Senior OM and OM Under
Probation are view-only on QC, Invoicing and Integrations, keeping Payments and
Not fully paid. `Client Portal Type` joined `CREATE_FILLABLE_FIELD_KEYS` so
Add work order can still fill it. **Dates:** an ETA is the current minute or
later (`etaInPast`, staff and vendor portal), a purchase request's Needed by is
the Chicago day or later (`neededByInPast`); both ask only of a changed value.
**On Site requests:** `assertRequestHasCheckIn` (`statusGates.ts`, 409
`CHECK_IN_REQUIRED`) runs in `requestStatusChange` and `decide`: On Site (Job)
needs a Job or Return trip visit with a check-in stamp, On Site (Assessment) an
Assessment one; a manager's direct move is not asked. **Materials orders:** at
Issue, `poIssueNeedsBand` applies the `purchase_request` bands to the order's
total unless an approved request's estimate covers its subtotal or Approve over
limit was given (which asks the band itself); `PurchaseOrder.tier` locks the
buttons. **Purchases in the inbox:** a submitted purchase request is a
**Purchases** section of `/approvals` (`purchaseRow`, data kind `purchase`,
permission `approvals/purchases`, unset inherits `approvals`; shown only with
`purchasing/requests` approve) and counts in the badge (`approvalCounts`);
Approve is one click, Reject asks the reason, both through the Purchasing
route so the bands and maker ≠ checker hold. Raising one of any amount needs
only `purchasing/requests` create. **Quote summary:** each section prints its own "Required is to" list,
Incurred's under INCURRED unless only the default texts are left
(`incurredScopeToPrint`).

**Live sync between accounts** (migration 0126, Elise 2026-11-05;
`plugins/liveChange.ts`, `hooks/useAppLiveUpdates.ts` mounted by `AppShell`,
`GET /activity/since?after=` → `getAppLatestChange` in `services/activity.ts`,
`tests/app-live-updates.test.ts`). The 2026-11-02 poll (`useWoLiveUpdates`,
`GET /activity/latest?wo=`, 4 s) watches one open work order and draws the
"Updated by …" note; lists, queues and badges re-read only on focus. Now every
successful non-GET `/api/*` request (minus `QUIET_PREFIXES`: auth, prefs,
notices, assistant) inserts a `live_change` row in `onSend` with the browser
tab that made it (`x-obi-tab` = `TAB_ID`, sent by `request()` on every call;
NULL for a webhook) — whether or not the write logs an audit row. Every
signed-in screen polls every 3 s with an opaque cursor ("<live id>:<audit id>")
and re-reads every active query (`invalidateQueries`) when a row came from
another tab (another account or the same person's other tab) or a service
principal wrote an audit row (Ecotrak sync, PM raise, Quo, rules — work no tab
asked for). No names or records come back, so no permission is asked. The
table is UNLOGGED, no FK, pruned to the last hour.

**Notifications tab on the work order** (Elise, 2026-11-02, no migration;
`listWorkOrderNotices` in `services/notices.ts`, `GET
/work-orders/:id/notifications`, `components/wo/NotificationsTab.tsx`). Every
`app_notice` whose link is `/work-orders/<WO #>` (with or without `?tab=` /
`#`) plus every Pulse `notification` whose obligation is on the work order, to
whoever got it, newest first (300 max), with read / unread; an **Everyone /
Only mine** switch. Permission row `work_orders/tabs/notifications` (unset
follows the other tabs); the scope applies through `resolveTaskId`, and a
notice whose link points at a tab the viewer may not open is left out. A new
work-order notice shows up here only if its `link` starts with that path.

**The Quotes tab stays for the dispatchers** (migration 0111, Elise 2026-10-29; `QUOTES_PAGE_PERM_KEY` in shared `permissions.ts`, `tests/quotes-page.test.ts`). The Quotes page in the sidebar has its own path, `quotes/page` view ("Quotes page" under Quotes in Roles; unset follows `quotes` view); `quotes` view still opens a work order's Quotes tab (the builder). The sidebar item (`NAV_PERM.Quotes`) and the `/quotes` route ask the page; `GET /quotes` still asks `quotes` view (the Approvals lane, Receivables and the search read it). 0111 copies each dispatcher role's old `quotes` view onto `quotes/page` (so their sidebar is as it was), then turns `quotes` view and `work_orders/tabs/quotes` view on for OM, Senior OM and OM Under Probation, and does the same for a dispatcher whose own overrides had Quotes view off.

**Statuses a dispatcher may not even request** (migration 0091, Elise
2026-10-22; `REQUEST_HIDDEN_STATUS_NAMES` / `requestableStatuses` /
`STATUS_REQUEST_HIDDEN_CODE` in `packages/shared/src/workflow.ts`,
`tests/status-request-hidden.test.ts`). The "!!" statuses in ClickUp —
Approved, Waiting for Advice, Waiting for Approval, Ready to Invoice,
Cancelled / Postponed — are a manager's call. `status.request_hidden` (0091)
is the flag per status, drawn as a **Managers only** tick in Admin › Custom
fields › Statuses (`PATCH /admin/workflow/statuses/:id {request_hidden}`,
`admin/fields` edit, in the `status_updated` snapshot); 0091 and `seed.ts`
tick the same five names — keep the three in step. `GET /statuses` carries
`request_hidden`; the status menu in request mode (`work_orders/status`
create without edit) drops them (`requestableStatuses`: the current status
stays, drawn as current) and `requestStatusChange` refuses one with a **409
`STATUS_REQUEST_HIDDEN`** before the gate and the Ecotrak check, so the bulk
bar or a typed call cannot slip one through. Untouched: a manager's direct
move, Send to client (→ Waiting for Approval), the client's approval
(→ Approved) and Cancel on the record bar, which never ask. `moveOnSite`'s
check-in request targets the On Site statuses, which are not hidden; an
admin who hides one gets the 409 printed on the CICO card like any refusal.

**A dispatcher's quote is corrected before it is approved** (migration 0092,
Elise 2026-10-22; `packages/shared/src/quoteSubmit.ts` pure,
`tests/quote-correction.test.ts`). New quote status **`pending_correction`**
between draft and pending approval. `quoteSubmitTarget(role, from)` decides
where Submit goes: a dispatcher's (`isDispatcherRole`) draft → `pending_correction`
and the button reads **Submit for correction**; a manager's draft, or a quote
a manager corrected → `pending_approval` (**Submit for approval**); a
dispatcher cannot submit while the quote waits for correction (403
`QUOTE_CORRECTION_PENDING`). `submitQuote` is the one route for both, stamps
`submitted_by` each time, so the manager who submits for approval is the
maker and D2 asks a second manager to approve; approve is from
`pending_approval` only, reject (back to draft, rev++) also from
`pending_correction`. A quote in `pending_correction` is **edited in place**
(`EDITABLE_STATUSES`; the 0083 #23 return-to-draft stays for
`pending_approval` alone). `Quote.permissions.submit_target` is what the
builder draws the label from (null = locked with the sentence); the pipeline
draws the correction step only while the quote sits in it (`pipelineFor`).
The Quotes page has a **Pending correction** lane; the Approvals › Quotes
lane shows such a row open with **Correct and submit** (a link to the
builder) beside Reject, and the badge counts it. Audit:
`quote_submitted_for_correction`; `quote_submitted` is still the approval
submit, so the `quote_review_owed` clock is unchanged. The AI draft replaces
a quote in this status like a draft.

**One manager approves a quote; the builder's 2026-10-27 trims** (no
migration, Elise 2026-10-27). "1 dispatcher, then 1 manager, then the
client": quotes have NO maker ≠ checker any more. `approveQuote` moves a
quote from draft, pending correction or pending approval
(`QUOTE_APPROVABLE_FROM`; a quote approved from draft takes the approver as
submitter), `assertNotOwnQuote` is gone from approve and send,
`Quote.permissions.self_approval` is always false, and the Quotes list /
Approvals Quotes lane no longer lock on `submitted_by`. In the builder a
person with `quotes` approve sees **Approve** on a draft and on a quote
pending correction (with Reject with note); **Submit for approval** remains
only for a non-dispatcher without the approve grant. The inbox link reads
**Correct and approve**. D2 still holds for payments, vendor bills,
invoices, purchasing and approval tasks. Also: a line added by hand opens
with an EMPTY Type (`DraftLine.line_type` may be `''`; "Type is required"
in `lineErrors`; such a row waits locally like an unnamed one); a proposed
option has its own optional **Tech reported that…** line (its `narrative`,
printed through `reportedSentence` under PROPOSED); the Work Orders and
Vendors **Import** buttons use the new `import` icon (a document with an
arrow going in), `upload` stays for file uploads.

**Submitted = locked, over the NTE = not sent, status Approved = the
client's yes** (no migration, Elise 2026-11-04, UAT "quote edited after
submission"; `tests/quote-approved-move.test.ts`). These replace the
2026-10-27 / 0092 rules where they clash. (1) `quoteEditableBy` is draft
(`quotes` edit) — and since 2026-11-15 (Elise) also pending correction for a
quote APPROVER (`quotes` approve, edit grant not needed;
`QUOTE_APPROVER_EDITABLE_STATUSES`, `EDITABLE_STATUSES = ['draft',
'pending_correction']`, `tests/quote-submitted-lock.test.ts`): they correct
the dispatcher's quote, then click **Send back to dispatcher** (the reject
route, note required, back to draft rev++; the builder flushes the edits
first) or **Send to client**. Pending approval stays locked for everyone,
managers and super admins included (409 `QUOTE_SUBMITTED_LOCKED`, the AI
draft replaces only a draft); a change there is **Reject with note** back to
draft. The 0083 #23 return-to-draft
is gone (nothing can edit a pending quote). The inbox link reads **Review
and send**. (2) `sendQuote` refuses 409 `QUOTE_OVER_NTE` before approving
when the dearest option (`quoteTotalForNte`) is above `totals.nte`; the
builder locks **Send to client** with `quoteOverNteSentence` and draws
**Request NTE increase** (`components/quote/NteIncreaseButton.tsx`, the 0064
`wo_nte_request` POST, `work_orders` edit; an open request shows as a chip).
(3) `PATCH /work-orders/:id/status {status_id, note?, section_id?}` into a
status of `APPROVAL_NOTE_STATUS_NAMES` runs `planApprovedMove`
(`services/quotes.ts`, plan = shared `approvedMovePlan`) BEFORE the move:
no quote or a decided one = just move; a quote not sent = 409
`QUOTE_NOT_SENT`; a sent one needs the note (400
`STATUS_APPROVAL_NOTE_REQUIRED`) and, with several current-round options,
`section_id` (400 `QUOTE_OPTION_REQUIRED`), plus the client-decide grant and
no open NTE override. After `changeStatus` the route calls
`clientApproveQuote` (option locked, incurred for later rounds, NTE set). OA
(`mayMoveToApprovedDirectly`, = `QUOTE_CLIENT_DECISION_ROLES`) moves to
Approved directly although request-mode; the status menu offers it and opens
`ApprovedMoveDialog` for every direct move into Approved. Not covered: bulk
edit, the import, automations and an approved status request still move to
Approved without touching the quote.

**The client may approve several options** (Elise, 2026-12-16, no migration;
`mergePickedOptions` / `joinOptionLabels` in shared `quoteFold.ts`,
`approvedOptionsTotal` in `services/quotes.ts`,
`tests/quote-approve-several.test.ts`). Record client decision — approved and
the move to Approved take `section_ids` (`section_id` still means one): the
options are ticked, the one whose card was clicked first; each approved one is
folded into Incurred in the quote's order, the rest of the round is removed, and
the amount (message, NTE) is incurred + all of them, taxed once.
`quote.approved_section_id` holds the first. Mark as correct under the NTE still
takes one option.

**The client's decline: Challenged or Bill for incurred only** (migration
0109, Elise 2026-10-29; `QuoteDeclineKind` / `quoteDeclineEvent` in shared
`workflow.ts`, `clientDeclineQuote` + `restoreBfiOptions` in
`services/quotes.ts`, `tests/quote-decline-kind.test.ts`). **Record client
decision — declined** asks which. `challenged` is the old decline: work order
→ Waiting for Quote, re-quote in a new round. `bfi` (whole quote only, 400 on
one option) snapshots the quote to `quote_revision_snapshot`, soft-deletes the
round's unapproved options with `quote_section.bfi_removed_at`, so the total
and the invoice prefill are the incurred work. After the commit it ticks
`Bill For Incurred` (before the move, so the Done gate asks for the BFI proof)
and moves the work order to **Done / Incurred** (`client_declined_bfi` event;
a gate refusal rides on `status_move`, the decline stands).
`quote.client_decline_kind` is on `Quote` and `QuoteListItem`; a BFI decline
is in Receivables' Ready lane. **Restore removed options** (`POST
…/quote/restore-options`, `quotes` edit, closed like a new round once the work
order is Done) brings exactly those options back as the next round's draft and
unticks BFI (`quote_bfi_options_restored`).

**Send to client is one click; the client's yes sets the NTE; required
create fields; Received on pre-filled; no Continue** (migration 0102, Elise
2026-10-27). `sendQuote` approves on the way when the quote is still in
draft / pending correction / pending approval (`approveQuote`, its own
`quote_approved` row), then sends; the builder, the Quotes list
(`QuoteDecision`) and Approvals › Quotes draw **Send to client** where they
drew Approve, and the inbox link reads **Correct and send**. The 0083 #23
refusal is gone: a quote above the NTE is sent (`over_nte` stays on the
payload, informational). `clientApproveQuote` then writes the approved
option's grand total into `16. Client NTE 🔴` through
`updateWorkOrderFields` as the recorder (`setNteFromApproval`, after the
commit, never undoes the approval). The client decision may also be recorded
by `QUOTE_CLIENT_DECISION_ROLES` (`oa`) at any time, beside quote approvers
and the dispatchers' Approval-phase rule. **Add work order:** 0102 and
`seed.ts` set `create_mode = 'required'` on `WO_CREATE_REQUIRED_KEYS`
(Comp, Client, FM, Store, Address, City, State, Zip Code, Trade, WO
Description, Date-Time Received, Client NTE — keep the three in step; Admin ›
Custom fields still changes any of them), and the form pre-fills Received on
with the browser's now, editable. **Status requests:** `decide` stamps an
approved `status_change` acknowledged (by its requester) as it approves, so
no Continue; 0102 back-fills the approved ones on file; the header chip draws
nothing for an approval. Rejections still wait for Understood.
**Deciding (same day, no migration):** an open request's header chip offers
**Approve** / **Reject** to a manager (`approvals/status` approve, not their
own ask) and **Withdraw** to the requester; the inbox has no **Claim**
button (the route stays); approving any task is one click with no note,
except a status change INTO a status in `APPROVAL_NOTE_STATUS_NAMES`
(Approved — `statusApprovalNeedsNote` in shared `workflow.ts`), which asks
"How did the client approve?" and the API refuses without
(400 `STATUS_APPROVAL_NOTE_REQUIRED`); Accept asks only the dispatcher.

**What a quote opens with, and the builder's trims** (no migration, Elise
2026-10-22; `packages/shared/src/quoteDefaults.ts` pure,
`tests/quote-defaults.test.ts`). `createQuote` inserts the Incurred section
AND one option (position 1) — one option is already open, the button reads
**Add another option** once one exists — each with the five default
"Required is to…" lines (`defaultScopeLines`: "Full inspection of the
working area", three blanks, "Clean the working area") and a **Trip**
service line (`QUOTE_DEFAULT_TRIP_DESCRIPTION`) at the labor-rate card's
trip rate (`findLaborRate`, same card as `labor_rate`; 0 = blank in the
builder). The builder's `blankOption(round, tripRate)` opens the next option
the same. **Blank scope lines are stored** (the route schema allows `''`,
the web sends them trimmed) so a reload shows the list as it was left;
`buildAutoSummary` and the print page read `scopeRowsForClient` (gaps kept,
2026-12-31, below); the gates (`quoteSectionsHaveData`) already
counted non-blank lines only, so a fresh quote now passes "has data" (a
Trip line is a real charge — accepted). `insertScopeLine` is **Add scope
line**: above the last line, so the closing line stays last. The AI
draft's "quote already holds content" test (`quoteState` in `aiQuote.ts`)
ignores the two default texts and a line named Trip. **A lone option has
no letter and no name** (`optionDisplayLabel(label, count)` → "Proposed";
`sole` on `OptionCard`, `quoteProblems` asks for a name only with two or
more, the summary prints "PROPOSED" / "Grand total" / "GRAND TOTAL" with
no letter, the print page "Proposed work"). The option's narrative box is
gone: its "required is to…" is the same `ScopeList` as Incurred on
`scope_lines` (a narrative on file — older quote, AI draft — shows
read-only). **Tech reported that…** is one line that grows (`fld-grow`,
`reportRef`). **Required fields paint red only after a Submit attempt**
(`focusFirstProblem` sets `showErrors`; the `onBlur` is gone). **No UOM
column** (the value still rides on the line and saves back unchanged) and
**no Day column** unless a section's **Multi-day job** link is pressed or
a line already sits past Day 1 (`linesSpanDays`); every line saves `day =
1` (`QUOTE_DEFAULT_DAY`; the summary groups "Day N" only past day 1, as
before). The Summary card has **no Edit text**: the text is always the
generated one; a quote pinned earlier keeps its refresh control.
**Reset quote** (2026-10-27, Elise; builder header while editable, behind
a confirm): `resetDraft` in `lib/quoteDraft.ts` puts the form back to a new
quote (Incurred + one option, default scope lines, Trip line; specs, note,
pinned summary, Cost TBD cleared), keeping locked sections, sales tax, total
rule and the document fields. Client-side only — the autosave saves it, so it
is an ordinary `quote_updated` row.

**Probation cannot change the Client or the FM** (migration 0093, Elise
2026-10-22; `PROBATION_LOCKED_FIELD_PATHS` / `PROBATION_FIELD_LOCKED_ROLES`
in `packages/shared/src/workflow.ts`, `tests/snooze-requests.test.ts`). A
permission, not code, like the 0039 Assignee lock: 0093 sets `fields.Client`
and `fields.22. FM` (section `client`) to edit false for `om_probation`
only, so `assertFieldWrites` refuses the write and the editor draws them
read-only; OM and Senior OM keep the edit. Its own list because the wave-c
test pins `DISPATCHER_LOCKED_FIELD_PATHS` to 0085's file. Loosen it in
Admin › Roles or per person with Adjust. **Since 0097 (Elise, 2026-10-27)
no dispatcher changes them:** OM and Senior OM get the same two paths
(`CLIENT_FM_LOCKED_ROLES` = the three dispatcher tiers). Raising a work
order is not changing it, so `POST /work-orders` skips the edit check for
`CREATE_FILLABLE_FIELD_KEYS` (Client, FM) when the person can SEE the field
(`fillableOnCreate` + `canViewField`) — before that, probation's Add work
order was refused on a Client. The field editor, bulk edit and the import
still refuse.

**Snooze as a request** (no migration, Elise 2026-10-22; shared
`snoozeMode` / `SNOOZE_PERM_KEY` / `SnoozeRequestDetail` /
`ObligationSnoozeRequest` in `index.ts`, `services/obligations.ts`
`requestSnooze` / `applySnoozeFromRequest` / `snoozeRequestStale`,
`tests/snooze-requests.test.ts`). The fifth kind riding the approval-task
table: a Pulse snooze by someone without **`approvals/snooze` approve**
(a new inbox section, unset inherits `approvals`, so the managers who
decide the inbox snooze directly and the dispatcher tiers, VR Officer and OP
Admin ask) raises a `snooze_request` task on the clock's work order (same
bounds, reason and rule-8.5 scope as a direct snooze; a clock with no work
order is refused — nowhere to raise it; the tier-3 leadership rule is not
asked, the approver is the leadership). `POST /obligations/:id/snooze`
answers `{obligation, requested: true, approval_task_id}` and nothing
moves: the obligation carries `snooze_request` (hours, reason, who, when;
a correlated subselect in `OBLIGATION_SELECT`) and the Pulse card, the
Watching row and the work order's Obligations card read "Snooze requested"
with the button disabled; the dialog's button reads **Request snooze**.
`decide` approves it in the **Snooze requests** lane (`approvals/snooze`
approve; maker ≠ checker as every task), refusing one whose clock has
since been resolved or snoozed directly (409 `SNOOZE_REQUEST_STALE`) and,
after the commit, applying the snooze as the manager's act (`snoozed_by` =
the approver, the requester's reason; the `obligation_snoozed` row carries
`via: 'approval_task'`, the task id and the requester) and re-running the
evaluator. `reconcileApprovalTasks` cancels a stale one with the reason.
One open request per work order (`createApprovalTask`'s one-open-per-type,
a repeat replaces it and becomes the asker's, as a status request does).
The audit rows are the task's own (`approval_task_*`) plus
`obligation_snoozed`.

**Profitability exception, Penalties, Unassigned, reassign from the top,
one-click status approval** (migration 0094, Elise 2026-10-22;
`packages/shared/src/managerFlags.ts` + `unassigned.ts` pure,
`tests/manager-flags.test.ts`). **Finances** gains two custom fields,
`Profitability Exception` (checkbox) and `Profitability Exception Notes`
(long text, drawn as "Manager notes"), as rows on the Finances card
(`MoneyCard`) under Discount. **Penalties** is a new `FIELD_SECTIONS` section
(slug `penalties`, permission path `work_orders/fields/penalties`): `12. Bad
quote` MOVED there from AR (its permission path changed), beside the new
`Penalty`, `Late Quote`, `Missed ETA`, `Recall` (checkboxes) and `Penalty
Description` ("Manager description"); `CLIENT_UNSAFE_SECTION_SLUGS` lists it.
0094 inserts the seven rows (seed.ts carries the same — keep in step) and sets
edit false for `MANAGER_FLAG_LOCKED_ROLES` (the dispatcher tiers, vr_officer,
oa) on the section and the two Finances paths. **Incoming › Unassigned**
(`components/UnassignedSection.tsx`, `approvals/intake` view; since
2026-10-27 a section under the To accept queue on `/incoming` itself, not a
tab — `/incoming/unassigned` redirects there and `IncomingTabs` is back to
To accept · Drafts): the ordinary `/work-orders` list under `unassignedWorkFilter()`
(`fields.Assignee` is_not_set AND status_group in open / active / pending,
oldest received first, `UNASSIGNED_LIST_CAP` 500), scoped like any list, with
**Assign** per row for whoever may edit the Assignee field. **Reassign /
unassign from the header**: the assignee chip in `WoHeader` is a button for
the same people and opens `components/wo/AssignDialog.tsx` (the Accept
flow's dispatcher picker, no note) with **Reassign** and **Unassign**; both
are a plain `fields.Assignee` save through `useWoFieldSave` (null clears),
so the audit row, the mirror columns, `assertDispatchers`, the 11.1.1 gate
and the scope apply as on the People tab. Nothing raises an acceptance task
on unassign: the Unassigned tab is where such a work order shows.
**Approving a status change in the inbox is one click** — the row already
says from and to; the confirm dialog and the note are gone for
`status_change` (like a payment since 0090); Reject still asks the reason.

**Account team per client and Comp; the Add work order form regrouped**
(migration 0096, Elise 2026-10-27; `packages/shared/src/clientTeams.ts` pure,
`services/clientTeams.ts`, `routes/clientTeams.ts`,
`components/portfolio/ClientTeamCard.tsx`, `tests/client-teams.test.ts`).
Who leads a client depends on which of our companies bills it (PH had a team
under BKR, AF, TPM and RF; only SFM and BKR remain since 0134 / 0137), so `client_team` is one row per (client, Comp):
Team Lead, Assistant Team Lead, salesperson, Account Manager, edited on
**Clients › a client › Account team** (`clients` view / edit; one team per
Comp, 409 on a second; logged on the client as `client_team_added|updated|
removed`). No FK to principal (`updated_by` plain uuid) and the seed truncates
neither `client` nor `client_team`, so the teams survive a re-seed; 0096 also
creates a client record for every client on Elise's sheet and loads the sheet
(TPM / PRS appeared twice, the first row kept). Names are stored as typed
(first names; "House" = no salesperson); `resolvePersonName` turns one into an
active account's display name only when exactly one person answers to it; a
name nobody matches is written on the work order as typed (Elise, 2026-10-27:
the leads show before they have accounts) and flagged on the card, never
guessed into someone else's account. The Clients list draws the teams as
Comp, AM, TL and ATL columns, one line per Comp (`GET /client-teams`; the
old Account manager column, the client record's own field, left the list).
Since 2026-10-27 those cells (Sales included) edit in place for `clients`
edit (`components/portfolio/ClientTeamCells.tsx`: click a name, or **+ Comp**;
the overview also returns `billing_entities`, `people`, `people_by_seat` and
`can_edit` for it) and **Add client** takes the first team, saved by the same
POST right after the client (a refused team keeps the dialog open with
**Open the client**). **The form:** the first section is Client (`21. Comp`,
`Client`, `Client Portal Type`, `22. FM`, drawn in that order); Money is the
NTE alone; People is AM, TL, ATL and the Assignee seat drawn as
**Dispatcher** (always picked by hand, with Who's available?). AM / TL / ATL
fill from `pickClientTeam` (the team for the Comp, or a client's only team,
which also fills an empty Comp) while empty or still holding what the team
put there, and `createWorkOrder` fills the three again when the form left
them empty (`fillFromClientTeam`, after `validateBagValues`). 0096 adds the
`ATL` field (users, People section) and declares `TL`, both on the form —
seed.ts and `WO_CREATE_DEFAULT_KEYS` carry the same, keep in step. Sales is
stored but writes no work-order field (the `Sales Owner` dropdown is
separate). A draft’s Submit fills them the same way (Elise, 2026-12-14,
`tests/intake-submit-team.test.ts`), as do the email intake, the Ecotrak sync
and the ClickUp import; the CSV import does not.
**Operations Admins** (migration 0243, Elise 2026-12-16;
`tests/client-ops-admins.test.ts`): a team also has `client_team.ops_admins`
(text[], one or more active `oa` accounts, `cleanOpsAdmins`; left out of a save
= unchanged; optional on Add client), drawn as Operations Admin in the Clients
list, its filter, the Account team card and Add client with
`components/ui/PeopleMulti.tsx`. It fills the work order's `OP Admin` (0161)
wherever the team fills AM / TL / ATL, comma-joined (`opsAdminSeat`: only names
that are active OP Admins, so a create is never refused for one who left). The
work order's own editor ticks several and saves on Done; a filter on OP Admin
matches any of the names. 0243 set Dean Benson on the Josh + Fady clients and
Tom Riley on the Charles + Lucas ones and filled the empty OP Admin of their
work orders (`via: 'migration'`). Changing a client's later does not change
work orders on file, as for TL and ATL.

**AM / TL / ATL list only their role; check-in method per client and Comp**
(migration 0100, Elise 2026-10-27; `packages/shared/src/clientCico.ts`,
`services/clientCico.ts`, `components/portfolio/ClientCicoCard.tsx`,
`tests/client-cico.test.ts`). **Seats:** `CLIENT_TEAM_SEAT_ROLE` /
`seatRoleForField` / `seatNames` in shared `clientTeams.ts` — the AM picker
offers only role `am`, TL only `tl`, ATL only `atl`: the catalogue options of
`fields.AM|TL|ATL` (`customDistinctOptions`; a name on a work order that is no
active account stays reachable, an account in another role does not), the Add
work order selects, the Account team card's suggestions
(`people_by_seat`) and the client record's Account manager
(`ClientsListResponse.account_managers`). A team name now resolves among that
seat's role only (`clientTeamValues` takes `TeamNames`). UI only: the API
still accepts any name in those fields, because the team sheet's names are
written as typed before the leads have accounts. **Check-in method:**
`client_cico_method` is one row per (client, Comp) — method, portal (Portal
only), detail, email — loaded by 0100 from the operation's "CICO methods"
sheet (79 rows; for a non-Portal method the sheet's portal column is put in
front of the detail, "Service Channel · (516) 500-7776"; EcoTrack → Ecotrak)
and edited on **Clients › a client › Check-in method** (`clients` view /
edit, `/clients/:id/cico`, logged `client_cico_added|updated|removed` on the
client). `methodForTask` in `visits.ts` reads the row for the work order's
Client + Comp first (`cicoForClient`, `pickClientTeam`'s matching: a client
with one row uses it while the Comp is blank), else the FM table as before;
an Email row with no detail shows its mailbox. `WoVisitsResponse` carries
`default_method_from` ("PH · BKR" / "FM Powerhouse") and `client`, which the
CICO composer prints. The seed truncates neither `client` nor the new table.
Where the sheet and 0099 disagree (the Service Channel clients: IVR on the
sheet, Portal in 0099's FM rows) the client row wins.

**Client Portal Type follows the client; 7-Eleven** (migration 0113, Elise
2026-10-30; `portalTypeFromCico` / `portalTypeOption` in shared
`clientCico.ts`, `tests/client-portal-type.test.ts`). The dropdown gains
`7-Eleven` (seed.ts in step). The field fills from the client's check-in row
for the Client + Comp (`pickClientTeam`'s matching): a Portal row's portal,
else the portal in front of an IVR detail ("Service Channel · …"), written
only when it names an option of the dropdown (aliases: 7-11 / 7 Eleven,
EcoTrack, Service Channel) — so adding "Metryx" to the list in Admin › Custom
fields is enough for PH to fill. On Add work order (`client_portal_types` on
the form payload; only while empty or still the fill's own value), on create
(`fillPortalType`, when empty) and when an edit changes the Client or the
Comp (`refillPortalTypeOnEdit`: empty or still the old client's value, never
one the same save set; logged with the team fills, `via: 'client_team'`).
Nothing back-filled; bulk edit, the import and the Ecotrak ingest do not fill.
**The client record's Portal type comes first** (migration 0193, Elise
2026-12-02; `pickClientPortalType` in shared `clientCico.ts`,
`tests/client-portal-type.test.ts`): Clients › Edit's Portal type, when it
names a dropdown option, fills the field whatever the Comp, ahead of the
check-in row (entries with `billing_entity` '' in `portalEntries`); every fill
above uses it, the email intake too. 0193 appends **Email** to the dropdown
(seed.ts in step). Lids (Email, no check-in row) filled nothing before.

**Client follows the Comp; the team follows an edit; FM off the form; a
closed form is a draft; Pulse and Dashboard parked for Version 2** (migration
0103, Elise 2026-10-27; `tests/client-comp-team-edit.test.ts`). **FM = the
Client** under ClickUp's spelling ("Powerhouse" for PH), so 0103 sets `22. FM`
`create_mode` off (`WO_CREATE_DEFAULT_KEYS` / `WO_CREATE_REQUIRED_KEYS` /
the identity section no longer list it — seed in step) and
`INTAKE_REQUIRED_FIELDS` asks for `Client` in FM's place (`intakeMissing`
accepts `task.client`; `INTAKE_DRAFT_EXTRA_REQUIRED` is now empty). FM stays
on the record for ClickUp and the check-in fallback; since 2026-10-30 the work
order page no longer draws it (All fields skips `fields.22. FM`, the Site card
lost its "FM company" line; the key keeps its permission path in
`FIELD_SECTIONS`). **Client options carry
`comps`** (`WoFieldOption.comps`, `clientCompsByName` in `woFields.ts`: every
billing entity the client has a `client_team` or `client_cico_method` row
under) and `clientOptionsForComp` narrows the Client picker on Add work order
and in the field editor (`FieldEditContext.comp`, from `woCompForPicker`: the `21. Comp` field,
else `billing_entity`) to the chosen Comp; no Comp,
or a Comp nobody is filed under, offers everyone, the current value always
stays; UI only, the API takes any client on file. **Editing Client or Comp**
in `updateWorkOrderFields` runs `refillTeamOnEdit` → `refillFromClientTeam`
(shared, pure): AM / TL / ATL that are empty or still hold the OLD team's
name take the new team's (a seat the new team leaves blank is cleared, a
hand-picked name and a seat the same save set are kept), an empty Comp is
filled from a one-team client; logged `via: 'client_team'`. Since 2026-10-28 (Elise: "FM and
Client are the same thing") Sales Owner follows too (`salesOwnerFromTeam`,
the dropdown's options), and an FM edit that names an active client record
(`clientForFm`, `lower(btrim())`) sets the Client in the same save, then
refills; an FM spelled the ClickUp way ("Powerhouse") names no record and
moves nothing. Bulk edit does not refill. **Add work order** closed by the ✕ or the scrim files what was
typed as an intake draft (`dismiss`, needs `intake` create; an untouched form
just closes); **Cancel** discards. **Version 2**: `apps/web/src/lib/
versionTwo.ts` `VERSION_TWO_SECTIONS` (Dashboard, Pulse) dims the sidebar item
(`.is-v2`, a V2 tag) and `VersionTwo` in `App.tsx` answers its route with a
"coming in Version 2" screen; pages, API and permissions are untouched —
remove a name from the list to reopen it. The bell still shows Pulse notices,
and the Sales role (Dashboard only) sees just the V2 screen.

**"Assigned to you" in the bell** (Elise, 2026-10-30, no migration;
`services/assignmentNotices.ts`, `WO_ASSIGNED_NOTICE_KIND` /
`assignedNoticeTitle` in shared `dataQuality.ts`,
`tests/assignment-notice.test.ts`). `dispatchAutomations` (every write path
reports there after its commit) calls `notifyAssignment`: each name ADDED to
the Assignee seat (`addedAssignees`; on a `created` event every name) that is
an active human gets an `app_notice` of kind `wo_assigned` — "<who> assigned
you <WO #>" (a rule or a service: "<WO #> was assigned to you"), body = the
title, link `/work-orders/<WO #>`. The assigner is skipped (`notify`'s
actorId, read off the newest audit row that set the seat), and `notify` now
takes a `dedupeKey` (0059's unique index) — keyed by that audit row, so one
assignment is one notice. Never throws.

**Pop-up notifications, and Settings** (migration 0248, Elise 2026-12-20;
shared `popupNotices.ts` pure, `lib/webPush.ts`, `services/popupNotices.ts`,
`routes/popups.ts`, `apps/web/public/sw.js`, web `lib/popups.ts`,
`pages/SettingsPage.tsx`, `tests/popup-notifications.test.ts`). **Settings**
in the initials menu (`/settings`, no permission) has one section, **Pop-up
notifications**: Windows shows OBI's notices at the bottom of the screen like
Teams, even with the OBI tab closed (Web Push through Chrome / Edge). The bell
is unchanged; these settings only pick which notices ALSO pop up. `notify()`
now INSERTs … `RETURNING` and hands the rows to the hook `onNoticesRaised`
(registered by `services/popupNotices.ts`, imported by the routes), which for
each recipient with a browser on file pushes a notice only when its kind is
ticked, they are not paused or in quiet hours (`popupVerdict`), and the bell
shows it (`noticesInInbox` = the inbox's own `INBOX_CTE`, with After hours and
By entity read as the inbox reads them); the title takes the Client WO #
(`noticeWithClientWo`), the click opens `noticeOpenLink`. Settings are the
user_pref `notify.popup` of the REAL person (`req.auth.user`): kinds (default
`POPUP_DEFAULT_KINDS` = every Approvals & requests kind + `wo_mention`), sound
(`windows` | `none` | chime / bell / pop / ping, synthesised by an open OBI
tab — a page cannot pick Windows' sound, so with no tab open Windows plays its
own), `paused_until` (an instant or `forever`) and quiet hours (the browser's
zone). `push_subscription` (0248; one row per browser endpoint, the last
person to turn it on owns it, ON DELETE CASCADE from principal) is filled by
**Turn on pop-ups**; a 404 / 410 deletes the row, 5 failures in a row too.
The push is encrypted (RFC 8291 aes128gcm) and signed (VAPID, RFC 8292) with
Node's crypto, no package; the VAPID key pair is generated on first use and
kept in `app_meta` `web_push_vapid` (never change it: every browser subscribed
against it); endpoints must be a browser push service
(`PUSH_SERVICE_HOST_SUFFIXES`, so the server never POSTs elsewhere). The
service worker shows the card (icon `/brand/app/obi-192.png`), asks an open
tab to play the sound, and on click marks the notice read (`/notices/mark`)
and routes an open tab (`obi-popup-open` → `navigate`) or opens a window. The
browser keeps who turned it on (`obi.popups.owner`): another person signing in
there turns it off (`syncPopupsForUser`), and Sign out turns it off. Nothing
is logged (a pref, changes no record); the public demo sends nothing. The
Pulse's pings do not pop up. **Which notifications pop up** lists only the
types the person can receive (`POPUP_KIND_NEEDS` / `popupKindRelevant` in
shared, read with `useCan` and the role of the person acting: a grant the API
asks before sending that notice — deciders' approve, requesters' create,
`vendors` view — or, for notices sent to a seat, the seat's roles: Assignee =
the dispatcher tiers, TL / ATL / AM = those roles; a kind not in the table
needs `work_orders` view; super admins see all; a group left empty is not
drawn); a new notice kind that is not for every work-order person needs a
row there. **Their own sound** (migration 0249, same day):
**Add your own sound** uploads one MP3 or WAV per person (`PUT /popups/sound`
{file_name, data base64}; the type is read off the bytes by
`popupSoundTypeOf`, 1 MB `POPUP_SOUND_MAX_BYTES`, the browser also refuses
over `POPUP_SOUND_MAX_SECONDS` 10) into `popup_sound` (one row per person,
bytea, ON DELETE CASCADE) and picks sound `custom` ("My sound"); `GET
/popups/sound` returns the file to its owner only, `DELETE` removes it and
falls back to `windows`. A pop-up with `custom` carries `sound_v` (the file's
`updated_at`), the worker passes it to the tab, which fetches and decodes the
file once per version (WebAudio, cut at 10 s) and plays the chime when it is
gone or unreadable.

**Request decisions in Notifications** (Elise, 2026-11-14, no migration;
`services/requestNotices.ts`, `REQUEST_DECIDED_NOTICE_KIND` /
`requestDecidedNoticeTitle` in shared `notices.ts`,
`tests/request-decided-notice.test.ts`). When `decide` (approvals.ts)
approves or rejects an approval task, after the commit `notifyRequestDecided`
raises an `app_notice` of kind `request_decided` ("Status change approved on
WO-12 by Jordan", body = the task title + the note, link to the work order)
for the requester and every active person in the work order's Assignee seat,
minus the decider; one per person per decision (dedupe key = the task id).
`wo_acceptance` is skipped (an accept already raises "Assigned to you"). An NTE
hold approved through its payment (`approvePaymentRequest`) does not go
through `decide` and raises nothing. Never throws.
**Requests are announced too** (Elise, 2026-12-01, no migration;
`notifyStatusRequested` in the same file, `STATUS_REQUESTED_*` in shared
`notices.ts`, `tests/status-requested-notice.test.ts`): raising or
re-targeting a status change request (`requestStatusChange`) or a check-in /
check-out request (`raiseVisitRequest`) raises a `status_requested` notice
("Jordan requested a status change on WO-12", body = the task title, link to
the work order) for the active people in the work order's TL, ATL and AM
seats, minus the requester; dedupe = task id + `updated_at`. Never throws.

**Notifications and approvals follow the people on the job; After hours;
quotes due** (migration 0144, Elise 2026-11-16; `ASSIGNED_SEAT_KEYS` /
`isAssignedTo` / `NOTICE_KINDS_ALWAYS_SHOWN` / `quoteDueState` in shared
`notices.ts`, `assignedToSql` in `services/woScope.ts`,
`services/afterHours.ts`, `components/AfterHoursToggle.tsx`,
`tests/notifications-assigned.test.ts`). "On the job" = the person's display
name in Assignee, Support Trainee, TL, ATL, AM or Completion Assignee (Assignee
Name TXT while the Assignee is blank). **Notifications:** 0144 adds
`app_notice.task_id` (no FK; back-filled from the link; `notify()` fills it from
a `/work-orders/<WO #>` link or `taskId`), and the inbox (`INBOX_CTE`, both
halves — Pulse pings through their obligation) shows a notice about a work
order only to someone on it; a mention and `request_decided` always show; the
badge always counts the default view. Reassigning moves the old notices with
the job. **Approvals:** `listApprovalTasks` and `approvalCounts` keep a task
when it is a `wo_acceptance` (Incoming is never narrowed), the viewer's own
request, or on a work order they are on; the quotes, payments, purchases and
NTE-increase lanes ask `?assigned=1` (`withAssignedOnly` → `actor.assignedOnly`,
which `woScopeSql` ANDs in); their own pages are unchanged. Super admins are
narrowed too. **Approvals › Which work orders** (migration 0237, Elise
2026-12-14; `APPROVALS_SCOPE_*` / `resolveApprovalsScope` in shared
`permissions.ts`, `approvalsJobSql` / `seesAllApprovals` in `woScope.ts`,
`tests/oa-approvals-scope.test.ts`) is a Roles row (and Adjust) that sets this
narrowing: Only theirs (unset, the rule above), Every work order (view), or By
entity (approve, the Comps ticked underneath; none = nothing) — read at its
exact path, always inside Work orders › Which work orders; acceptances and
their own requests always show; notifications are not widened. 0237 puts OP
Admin on Every work order; their **For me** lane and badge are what waits on the
work orders whose OP Admin field names them, decided by them or not (Elise,
2026-12-16; `inForMeLane` in shared `dataQuality.ts`, `opAdminWaiting`,
`tests/oa-for-me-lane.test.ts`). **After hours** is the on-call person's header button since 0155
(next paragraph); the per-page switch and `?after_hours=1` are gone. **Quotes due:** `raiseQuoteDueNotifications` (on inbox reads
every 5 min, and the hourly client-updates cron) finds work orders in Waiting
for Quote with no quote on its way (none, a draft or a declined one), due =
entry into the status (`STATUS_SINCE_SQL`) + 48 working hours
(`addWorkingHours`, weekends and holidays skipped), and from that Chicago day
gives one `quote_due` notice a day ("Quote due today on …" /
"Quote overdue on … (was due …)"; dedupe = task + entry time + day) to the
people in its Assignee, TL and ATL seats and to every active OP Admin
(`QUOTE_DUE_SEAT_KEYS` / `QUOTE_DUE_ROLE_CODES`, Elise 2026-11-16); since OP
Admin sits on no seat, `quote_due` is in `NOTICE_KINDS_ALWAYS_SHOWN`.
Notifications lists them under Work orders › **Quotes due**.

**On call and After hours in the header** (migration 0155, Elise 2026-11-17;
`packages/shared/src/onCall.ts` pure, `services/afterHours.ts`,
`lib/googleSheets.ts`, `components/AfterHoursToggle.tsx` (`AfterHoursButton`),
`pages/admin/OnCallCard.tsx`, `tests/on-call.test.ts`). Who is on call is a
Google Sheet set in **Admin › Settings › On call** (`GET|PUT /admin/on-call`,
`POST /admin/on-call/sync`, `admin/settings`; logged `on_call_settings_updated`
/ `on_call_synced`, entity `on_call`). The Gmail service account reads it
WITHOUT `sub` (the sheet is shared with its email as a Viewer) into
`on_call_shift` (day, principal_id; no FK, not truncated by the seed), from
yesterday on, when someone asks and the last read is over
`ON_CALL_SYNC_MINUTES` (15) old, hourly from the client-updates cron, and on
Sync now. `parseOnCallSheet` reads the layout loosely: a row with one date is
that day, with two dates every day between; every other cell is split into
names matched to an active AM / TL / ATL / OP Admin (`ON_CALL_ROLE_CODES`) by
display name, email, first name or first name + last initial, only when one
person answers; unmatched names show on the card. A shift on day D runs
`start_hour` → `end_hour` Lebanon time (default **12 AM → 3 PM**, an end at or
before the start runs overnight; a date is the NIGHT of that date, so a start
before noon falls on D + 1, Elise 2026-12-04; `onCallShiftNow`). During it the header shows
**After hours** and the wide view is ON by default; a press (`POST
/after-hours {on}`, 409 `NOT_ON_CALL` outside a shift) logs
`after_hours_opened|closed` with `after.shift`, and only presses made during
the running shift count, so every shift starts wide. **The server decides:**
`loadSession` stamps `afterHoursWide` on the acting principal
(`afterHoursWideFor`, a 15 s memo cleared by a press or a sync), and
`woScopeSql` then drops "Only theirs" and `assignedOnly` (the site restriction
stays), `onTheJobSql` drops the "on the job" filter on approvals and the badge,
and the notices inbox and badge read every work order — so the lists, queues,
counts and per-work-order routes all widen together, and what the person may
DO is still their role's. The Work Orders "Yours only" chip hides while wide.
"Who switched After hours" (`GET /after-hours/log`, `admin/audit` view) is on
the On call card. **The Vista calendar** (Elise, 2026-11-23, no migration;
`ON_CALL_DUTIES`, `parseOnCallGrid` in shared `onCall.ts`,
`tests/on-call.test.ts`): when a row holds 3+ dates it is the date row and
each column is a day; only the duty rows labelled in the first column are
read — Night Manager, Night Dispatcher 1–4, Night Admin (Night Payer and the
staff grid below are skipped). A person counts on whichever duty row they are
on, their OBI role unchanged (2026-12-04); the duty's usual roles are only
looked at first, for a first name two people share. The date row's years are
read in order (`calendarColumns`, 2026-12-08): the year goes up at each Dec → Jan,
and the row starts in the year that puts today inside it, so last December's
"8 Dec" is never read as this year's; names that match nobody are reported from yesterday on.
**Managers only** (2026-12-04): `ON_CALL_ROLE_CODES` = am / tl / atl / admin;
dispatchers and OP Admins are read for name matching alone
(`ON_CALL_SHEET_ROLE_CODES`), and only unmatched Night Manager names are reported. `readSheetRows` reads the whole
tab (the calendar runs far past column Z).

**The AM approves a payment far over the NTE** (#35, Elise 2026-11-17, no
migration; `tests/on-call.test.ts`). A payment far enough over the NTE is also
past the approved quote (a negative margin), so an `over_quote` hold kept the
AM's above-NTE Approve locked. Now whoever may decide over-quote holds
(`mayDecideOverQuote`: ATL / TL / AM / Admin, a super admin) settles it in the
same act: `approvePaymentRequest` approves the open over-quote hold (or files an
approved one) with the same reason in the payment's transaction
(`approveOverQuote`, covers = the projected cost, internal comment), and the
row's `approve_hold` is null for such a viewer.

**Hold on a payment request** (migration 0159, Elise 2026-11-19;
`holdPaymentRequest` / `releasePaymentRequest` / `assertMayDecide` in
`services/payments.ts`, `POST /payment-requests/:pid/hold {note?}` and
`…/release`, `tests/payment-hold.test.ts`). The 0123 status-request hold for
payments: a waiting (`requested`) request can be put on hold by exactly the
people who may reject it — `assertMayDecide`, which Reject now calls too
(`payments` approve, the amount band, a TL / ATL / AM for Zelle / Cash App,
above the NTE `mayApproveOverNtePayment`). `payment_request.held_by / held_at
/ hold_note`; the status stays `requested`, so it stays in Approvals ›
Payments in its oldest-first place, reads On hold with who and why
(`PaymentRequest.hold`, null unless requested), and can still be approved,
rejected or paid. Release lifts it; every status move (`setStatus`) clears
it. Both are one conditional UPDATE (409 `PAYMENT_MOVED` on a double click),
logged `payment_held` / `payment_released` (in `HISTORY_ACTIONS`). The
Payments page and the work order's payment list print "On hold"; the buttons
are in the Approvals inbox only.

**No work order goes to a disabled account** (Elise, 2026-10-23, no
migration; `tests/assignee-disabled.test.ts`). The person paths already
refused one through `assertDispatchers` (`status <> 'disabled'`). The paths
that skip the dispatcher check now ask `assertNoDisabledAssignees` /
`disabledAssigneeKeys` (`services/dataRules.ts`; a name is disabled when
every account of that display name is), 400 `ASSIGNEE_DISABLED`: a rule's own
write and the PM raise in `updateWorkOrderFields` (the engine records the
errored run; the PM raise catches it and leaves the work order unassigned,
for Incoming › Unassigned). Only a name ADDED to the seat is asked, so work orders
already held by someone who is then disabled stay as they are. **The CSV
import is not asked** (Elise, 2026-11-30: an import carries history, and the
people on those work orders may have left since): a disabled account in the
Assignee column is written as it stands.

**Completion Assignee is AR only** (Elise, 2026-10-30, no migration;
`COMPLETION_ASSIGNEE_*` / `ROLE_LIMITED_PERSON_FIELDS` in shared
`dataQuality.ts`, `tests/completion-assignee-ar.test.ts`). The field's
options (field editor, bulk edit, filters, Add work order) list only active
users with role `ar` (`customDistinctOptions`, like the AM / TL / ATL seats; a
name on a work order that is no account stays reachable). A name ADDED to it
by a person is checked by `assertCompletionAssignees` (`dataRules.ts`, 400
`COMPLETION_ASSIGNEE_NOT_AR`) in the field editor, bulk edit and Add work
order; a rule's own write is asked only that the account is not disabled.
Values already on file are not re-checked; the CSV import is not asked.

**Support Trainee, QC Notes, Portal ID** (migration 0124, Elise 2026-11-04;
seed.ts carries the three rows — keep in step). `Support Trainee` (users,
People section) is Completion Assignee's pattern for role `om_probation`
(`SUPPORT_TRAINEE_*` in shared `dataQuality.ts`, a `ROLE_LIMITED_PERSON_FIELDS`
entry, `assertSupportTrainees`, 400 `SUPPORT_TRAINEE_NOT_PROBATION`). `QC
Notes` (long text, QC section) is admins only for now: 0124 sets view / edit
false on `work_orders/fields/qc/fields.QC Notes` for every role but `admin`
and `service` (super admins always see it), never client-safe. `Portal ID`
(short text, Integrations section) is open to whoever sees the section.
**INV/COLL** (migration 0125, Elise 2026-11-05, `tests/inv-coll.test.ts`):
ClickUp's checkbox, under its ClickUp key so the values on file show, in the
AR section of All fields; admins only like QC Notes (0125 sets view / edit
false on `work_orders/fields/ar/fields.INV/COLL` for every role but `admin`
and `service`), never client-safe. seed.ts carries the row — keep in step.

**Tech Hub: technicians off the client conversation** (migration 0095,
Elise 2026-10-27; `callSide` / `TECH_HUB_TAB` in `packages/shared/src/
calls.ts`, `components/wo/tech/TechTextsCard.tsx`, `tests/tech-hub.test.ts`).
People › Technicians became the **Tech Hub** tab (id still `technicians`, so
old `?tab=technicians` links open it): Responsible vendor, Suggested vendors,
Technicians (map, Hire), **Technician calls** (`CallsCard side="tech"`: Call
technician, Just call / Call and draft a quote, the AI draft link), the Quo
**Technician texts** with the technician rail (`MessagesRail`, the
`is-messages` grid class moved with it) and Dispatch offers. Messages keeps
the team / client thread and **Client calls** (`side="client"`: Call client,
a typed name and number — the client's IVR is NOT offered, Elise's call for
now — always purpose `call`, no AI draft). One `wo_call` list feeds both;
`callSide` puts a call on Messages only when `contact_role = 'client'` AND
`purpose = 'call'` (a quote call or an imported transcript is Tech Hub's,
where its draft lives). Nothing on the API refuses a client quote call: the
split is the UI's. Tech Hub has its own permission row
`work_orders/tabs/technicians` (`WO_TABS`, Admin › Roles); 0095 copies each
role's and each person's People row onto it where set, so nobody gained or
lost the tab. `GET|POST /work-orders/:id/messages/quo` now need the Tech Hub
tab (they needed Messages); the page reads the thread through
`getWorkOrderQuoMessages` under `['wo-quo', id]` (the TextComposer's
optimistic write targets that shape). `GET /messages` still carries `quo`,
unread by the web. The AI review page's back links go to Tech Hub.

**A $0 trip in Prices = never charged for a trip** (Elise, 2026-12-27, no
migration; `cardChargesNoTrip` / `isTripChargeLine` in shared
`quoteDefaults.ts`, `tests/no-trip-clients.test.ts`). Sun Holdings and RMH:
`trip_rate` 0 is a price, null is a blank still typed by hand. Such a quote
opens (and resets) with no Trip line, the Type list has no Trip, a template's
trip is dropped, and `updateQuote` refuses a trip charge from anyone (400
`QUOTE_NO_TRIP`; one already on the quote does not stop the autosave). Submit,
Mark as correct and Send refuse one still there (409).

**Prices** (migration 0101, Elise 2026-10-27; `packages/shared/src/prices.ts`
pure, `services/prices.ts`, `routes/prices.ts`, `pages/PricesPage.tsx`,
`styles/prices.css`, `tests/prices.test.ts`). The "Prices & quotes library"
sheet's five Price List tabs as records (its Quote Library / Quote Archive
tabs were not loaded): one `price_card` per (billing entity, client) — the
entity's **Standard** card has no client — with trip, materials markup (the
multiplier, "Up to ×1.3"), a note, its `price_rate` rows (a label as the sheet
wrote it plus the work-order Trade values it prices; tech / helper /
after-hours / holiday, and a trip of its own where the sheet gave one per
trade) and its `price_fee` rows (an amount, or the price as written:
"$350-550"). A client card states only what differs: `resolvePrice` takes a
trade it does not list, and a blank trip / markup, from the Standard card; a
row's own trip wins. One card per entity + client (409 `PRICE_CARD_EXISTS`),
a trade on one row per card, a fee needs an amount or a note
(`priceCardProblems`, 400). Clients are text matched by `lower(btrim())`, no
FK; a card for a name with no client record is kept and drawn **No client
record** (13 of the sheet's: BW, TCG, JDE, BrandPoint, Front Street, DWM,
TFG, Addilan, KBS, Ed Shelman, Pet Supermarket, GRM, MaintainX). Sheet names
were mapped to the records' spelling (Powerhouse = PH, RSM = RSM LEO,
Outback Steakhouse = the record's "Outback Staekhouse", SUN HOLDING / RMH =
two cards). Page: one tab per Comp, Search client, Every trade (a client card
with no row for the picked trade shows the Standard one). Permission path
`prices` (view / create / edit / delete): 0101 gives all four to the admin
role and view to every role that views quotes. 0110 adds view / create / edit
for oa, atl, tl and am (delete stays admin's). Audit `price_card_created|
updated|deleted` (entity `price_card`, whole snapshots). **The quote builder
reads it**: `findLaborRate` (services/rates.ts) asks `priceFor` first and a
figure the list gives wins, so a new quote's Trip line opens at the card's
trip; the Yoda `labor_rate` row fills the rest and still decides "sales tax
required". The assistant can read it (`prices` in `RESOURCES`). No FK to
principal and the seed truncates none of the three tables, so the list
survives a re-seed; no seed twin. The migration's INSERTs were generated from
the workbook (stable uuid5 ids); a re-import is a new migration.

**Sales on Add work order, the two flags at intake, Mark as Emergency**
(migration 0104, Elise 2026-10-27). `Sales Owner` offers Kevin and House
(appended to the dropdown's options when missing; seed.ts's CURATED_FIELDS
carries the same list — keep in step). Add work order shows `Sales Owner` in
People (after ATL) and a **Flags** section with the `Emergency` and
`Escalated` ticks (`WO_CREATE_DEFAULT_KEYS` / `WO_CREATE_SECTIONS`, 0104 sets
the three `optional`). The form fills Sales Owner from the account team's
salesperson when the dropdown offers that name (`salesOwnerFromTeam` in shared
`clientTeams.ts`; browser only — the API's `fillFromClientTeam` still fills
AM / TL / ATL alone). A tick the person may not set (Escalated for the
dispatchers, 0038) is drawn locked, since `assertFieldWrites` would refuse it.
The header has **Emergency** (was Mark as Emergency) beside **Escalation** (`WoHeader`,
the field's edit permission, red `.btn.is-emergency`). **Both buttons are
everyone's** (migration 0120, Elise 2026-11-03; `onlyHeaderFlags` /
`mayClearEscalation` / `flagTicked` in shared `managerFlags.ts`,
`tests/header-flags.test.ts`): 0120 grants view + edit on
`fields.Emergency` and `fields.Escalated` to every role but `service` (0038's
dispatcher lock included; per-person overrides untouched), and
`PATCH /work-orders/:id/fields` takes a save of only those two on
`work_orders` view. Clearing an escalation is `ESCALATION_CLEAR_ROLES` (tl,
atl, am, admin) or a super admin: `assertMayClearEscalation` in the field
editor (not a rule's or the system's own write) and bulk edit, 403
`ESCALATION_CLEAR_FORBIDDEN`; the header draws a raised one as a locked
**Escalated** for everyone else. The CSV import is not asked.

**Sales is a dropdown of the salespeople** (migration 0105, Elise
2026-10-28). The Sales seat of an account team (Clients list cell, the
client's Account team card, Add client) is `SalesSelect`
(`components/portfolio/ClientTeamCells.tsx`), whose names are the `Sales
Owner` field's options (`salespeople` on `ClientTeamsResponse` /
`ClientTeamsOverview`; House always among them). 0105 renames ClickUp's "Ro"
to "Rocio" in place and appends Teresa / Kevin / House when missing (seed.ts
and `SALES_OWNER_DEFAULT_OPTIONS` carry the same — keep in step); work orders
already holding "Ro" keep it. Migration 0187 (Elise, 2026-12-01) took
Kevin off the list and off the account teams' Sales (work orders keep the
value). **+ Add someone…** turns the dropdown into a
box; saving a team with a name the list lacks appends it to the Sales Owner
options (`addSalesperson` in `services/clientTeams.ts`, logged
`field_def_updated` with `via: 'client_team'`), so the list grows from there
or from Admin › Custom fields. ClickUp has no "Rocio" option: a pushed Rocio
is a remembered value error until ClickUp's list is renamed too.

**From client on the Drive tab; Zip Code digits only** (migration 0106,
Elise 2026-10-28; `tests/zip-and-client-files.test.ts`). A fifth attachment
kind, `client` ("From client", `ATTACHMENT_KINDS`): what the client shared
with us, picked in the viewer's **What is it?** like the others and drawn as
a fourth Drive column after Before · After · Sign-off (any file type, like a
sign-off). It is not proof of work: the Done gate never reads it. 0106
replaces the 0061 CHECK with a named `attachment_kind_check`; the review
route's zod enum carries the same list — keep the three in step. **Zip
Code** takes 5 digits or ZIP+4: `normalizeZip` (shared `addressParts.ts`) in
`checkFieldValue` refuses anything else (400 `VALIDATION`, nine bare digits
get their dash), and the Add work order, draft, inline-editor and (since
2026-10-30) bulk-edit and site ZIP boxes run `zipInputValue` on every
keystroke so letters never get in; a site's ZIP is checked by `normalizeZip`
in `checkSiteInput` too. Stored values are not re-checked.

**Twelve fields retired; Ecotrak ID off the screens** (migration 0121, Elise
2026-11-03; `RETIRED_FIELD_LABELS` / `SCREEN_HIDDEN_FIELD_KEYS` in shared
`woCreate.ts`, `tests/retired-fields.test.ts`). Today, Yoda Link, GTG, MOD
Date, Show in CA, Sharepoint Link, MoD Call, MoD Call Notes, Tech Quote, Tech
Map, Work Permit Needed, Supplier Type and, since 0128 (Elise 2026-11-09), PPR
Link carry `field_def.retired_at` (matched by key or label; `create_mode` off). There is no field delete in the
app, and a deleted `field_def` would make every saved view, tracker or
automation naming it fail with "Unknown field", so retired is the delete:
`listCustomFields()` leaves them out (catalogue, All fields, column picker,
filters, bulk edit, CSV import, ClickUp push), Admin › Custom fields, the
Add work order form and the field counts skip them, and only `resolveField`
(`includeRetired: true`) still knows them. Values in `task.fields` stay.
seed.ts no longer creates them — keep in step. The soft-close checklist lost
its GTG step (n / 4). **Ecotrak ID** is not retired: `getFieldCatalogue`
drops `SCREEN_HIDDEN_FIELD_KEYS`, while the Ecotrak sync still writes it and
ClickUp still matches and pushes it. Parts Required and Total Invoiced stay.

**Quotes, 2026-11-16: the NTE override no longer holds the quote; Trip on
Incurred only; labor hours in the text; templates** (migration 0145, Elise;
`tests/quote-fixes-2026-11-16.test.ts`). **NTE:** `assertNoOpenNteOverride`
is gone from `approveQuote`, `sendQuote`, `clientApproveQuote` and
`planApprovedMove` (it stays on payment approve / pay): the quote is how the
NTE gets raised. The builder, `QuoteDecision` and the Approvals › Quotes lane
no longer lock on `nte_override_open` (the payload still carries it).
`setNteFromApproval` sets the NTE to the approved amount (as before;
on an Ecotrak-linked work order it still leaves the NTE to Ecotrak — Elise
chose that on 2026-11-16, "option A" — and settles nothing), which
reconciles the override away once Cost is under it, then calls
`settleNteRequestsFromApproval` (`woRecord.ts`): every open `wo_nte_request`
on the work order is closed — approved when the new NTE covers it, else
withdrawn — with a note, a `NTE increase …` field row and an
`nte_increase_decided` notice to the requester; never throws. **Trip:**
`createQuote` puts the Trip line on the Incurred section only and
`blankOption(round)` opens an option with no lines (the proposal used to
charge the trip again); Reset quote follows; quotes on file are untouched.
**Labor hours:** `summaryLineLabel` (shared `quoteDefaults.ts`) — a Labor line
of qty ≠ 1 prints "3 labor hours tech 1" (a description not starting with
Labor: "3 labor hours — Helper"), read by `lineRows` in the client text; the
printed document already had a Qty column. **Templates** (0145
`quote_template`: name, description, trade, `content` = `QuoteDraftBody`,
`shared`, `created_by` with no FK, not truncated by the seed;
`services/quoteTemplates.ts`, routes `GET|POST /quote-templates`, `PATCH|DELETE
/quote-templates/:templateId`, shared `quoteTemplates.ts`,
`components/quote/QuoteTemplatesButton.tsx`): **Templates** in the builder's
header while editable opens **Use a template** (own + shared, the work order's
trade first; **Use** → `applyTemplate`, asked first when the quote has lines;
locked sections and earlier rounds stay) and **Save this quote**
(`templateContentFrom`: the open sections, specs, note). List / save / use need
`quotes` edit; sharing (and managing a shared one) needs `quotes` approve;
`mayManageQuoteTemplate` = owner, approver for a shared one, super admin.
Audit `quote_template_created|updated|deleted` (entity `quote_template`).
**On a quote that can no longer be edited** (Elise, 2026-12-15) the button reads
**Save as template** (`saveOnly`, still `quotes` edit) and only saves:
`lockedTemplateContentFrom`, the Incurred and the latest round's options, locked
or not.

**Send to client fills Client Quote** (Elise, 2026-12-02, no migration;
`setClientQuoteFromSend` in `services/quotes.ts`, `tests/client-quote-on-send.test.ts`):
after `sendQuote` commits, the text the client got (`summary.pinned ?? summary.auto`)
is written into the `Client Quote` field through `updateWorkOrderFields` as the
sender, so All fields shows it and the ClickUp sync sends it to ClickUp's Client
Quote (matched by name). Each send overwrites it; a failure never undoes the send.

**Only SFM quotes carry tax** (Elise, 2026-11-04, no migration; `quoteTaxApplies` /
`QUOTE_TAX_ENTITY` in `packages/shared/src/quoteTax.ts`, `tests/quote-tax-sfm.test.ts`).
A quote on a work order whose billing entity (`21. Comp`, mirrored to
`task.billing_entity`) is not SFM has no sales tax and no per-line tax:
`computeQuoteTotals` takes `tax_applies` (API `totalsFor`, the snapshot; web
4th parameter, `sumLines` too), `getQuote` zeroes each line's `tax` and sends
`Quote.tax_applies`, the invoice prefill skips both taxes, and
`/quote/sales-tax` answers `source: 'entity_not_taxed'`. The builder hides the
Sales tax rows, the Tax % column and the option's tax sub-line; the print page
and the text summary already draw tax only when it is above zero. The stored
`sales_tax_pct` / `tax_pct` are kept, so a Comp changed to SFM taxes again.
The test reads the `task.billing_entity` COLUMN: the CSV import used to write
an export's `21. Comp` to the bag only, so imported SFM work orders carried no
tax (PPH-825-064, 2026-12-01). The import now fills every `MIRROR_BY_JSON_KEY`
column the file did not name, and migration 0183 filled the empty columns on
file from their fields (`tests/import-mirror-columns.test.ts`).

**Tax on material only, per client** (migration 0245, Elise 2026-12-16;
`QuoteTaxBasis` / `lineIsTaxed` / `taxableAmount` / `salesTaxLabel` in shared
`quoteTax.ts`, `tests/quote-tax-material.test.ts`). Clients › Edit has **Tax
material and equipment only** (`client.tax_materials_only`, 0245 ticks 7-Eleven
alone). Ticked, the quote's sales tax % (and a line's own tax) is charged on
Material lines only (`part` counts as Material). There is no Equipment type:
equipment is entered as Material (Elise's call); a Discount does not lower the
taxed amount. `quote.tax_basis` (`all` | `material`) holds a quote to a rule;
NULL = the client's box, read live (`quoteTaxBasisSql` in `quotes.ts`, every
reader and the invoice prefill). The first Send to client stamps it for good, so
a new round or a correction of a shared quote never changes its tax. 0245 stamped
`all` on EVERY quote then on file (Elise: live for new quotes only; she names
later which older ones follow the box, by setting their `tax_basis` to NULL).
Flipping the box first stamps the unshared quotes on jobs Ops Completed or later
(`OPS_OR_LATER_STATUS_NAMES`) with the rule they had. The tax reads "Sales tax (8.25% on material)" in the builder, the client
text and the printed quote. Snapshots carry `tax_basis`; one without it = `all`.
**Don't charge sales tax** (migration 0254, Elise 2026-12-21; `quoteCarriesTax` in
shared `quoteTax.ts`, `tests/quote-no-sales-tax.test.ts`): a second box above it
(`client.no_sales_tax`, ticked for nobody; it wins over the material box, which the
form greys). Ticked, `quoteTaxBasisSql` answers `none` (a third `tax_basis` value,
stamped by Send like the others) and `quoteCarriesTax` makes `tax_applies` false, so
the quote behaves as a non-SFM one: no Sales tax bar at the top of the builder (the
No incurred charges tick keeps its bar), no tax in the totals, client text, print or
invoice prefill. Flipping it moves the same quotes as the material box.

**The quote at the top of the builder** (no migration, Elise 2026-10-28). The
quote builder (its page and the work order's Quotes tab) opens with a **Quote**
card drawn from the SAVED quote, so it follows each autosave ("Updating after
the save…" while one is pending). It reads as plain text by default — the
summary the client gets (`summary.pinned ?? summary.auto`, with a copy
button) — and a **Text** / **Client view** switch shows the client's document
instead (`QuoteDocument`, exported from `QuotePrintPage.tsx`, which renders it
under its print bar); the choice is remembered per browser
(`theone.quote.preview`). **PDF** saves the client's document straight to a
.pdf file (2026-11-19, `QuotePdfButton` + `lib/pdfDownload.ts`: drawn off screen
in paper colours, captured by html-to-image, cut into Letter pages at row /
section bottoms by jsPDF, both loaded on click; the text is an image); the print
page has the same **Download PDF** beside **Print**, and `?pdf=1` downloads. **Share
with client** is drawn locked ("not decided yet") until Elise picks how quotes
reach clients. The body scrolls inside the card (`.qpreview-body`, max 70vh)
and the card is hidden in print. **On the work order's Quotes tab** (`embedded`,
Elise 2026-11-03) that card, the header's id line (WO #, Rev, number, Print /
PDF, status) and the Work order context card are not drawn — the standalone
page keeps them; the pipeline and the action buttons share one row
(`.qpipe-row`); the actor note shows only when the PERSON may not edit (a
quote locked by its status says nothing — the pipeline already shows it), and
the header has no status pill (both pages).
The summary's incurred line reads "Total incurred". **The header band is pinned**
(Elise, 2026-11-09, `.qb .qhead` in `quote.css`): sticky under `--wo-pin-h`, on
screens at least 900 × 700 and not while a reject or decision form is open in it
(`is-unpinned`). A sticky band is a stacking context, so a dialog rendered inside
it must portal to the body (`NteIncreaseButton`, `ImportTranscriptButton`).

**UAT list of 2026-11-10** (migrations 0129 + 0130, Elise;
`tests/uat-fixes-2026-11-10.test.ts`). **Quotes:** the section's **Multi-day
job** is a toggle (**One-day job** puts every line back on Day 1), its state
keyed by the saved section id so a re-seed after a save no longer drops it;
Incurred offers no Multi-day (only One-day job for an older quote past Day 1),
and the summary groups only an option's LABOR lines by day — trip, parts and
the rest follow ungrouped, and INCURRED is never split (`lineRows` /
`laborSpansDays` in `services/quotes.ts`). Pasting several lines into
"Required is to…" fills one scope line per line (`splitPastedScope` /
`pasteScopeLines`, shared `quoteDefaults.ts`: numbers and bullets dropped, the
blank lines after the caret filled first, the closing line stays last).
**Take back to edit** (`POST …/quote/retract`, `retractQuote`): the submitter
(`submitted_by`; a super admin always) moves a quote in pending correction or
pending approval back to draft, rev unchanged, internal comment, logged
`quote_retracted`; `Quote.permissions.can_retract`. Since 2026-12-27 (Elise) it
moves the work order back to Waiting for Quote like a manager's send-back
(`manager_rejected` event: only from Quote Ready / Waiting for Advice / Waiting
for Approval, never while a visit is checked in). **Messages:** Enter sends,
Shift+Enter is a new line (the @ list keeps Enter while open); a client-visible
post asks "Are you sure you want to send this message to the client?" first.
**Visits:** the check-in method is never typed on a visit — `createVisit`
always takes `methodForTask` (client row for the Comp, else the FM) and
`updateVisit` refuses a method change (400 `VISIT_METHOD_LOCKED`); the CICO
card draws it read-only. **One check-in at a time:** a visit cannot move into
checked in while another visit on the work order is still checked in (409
`VISIT_STILL_CHECKED_IN`, asked under the task lock; New visit and the row's
Checked in option are locked with the reason). **0129:** OM, Senior OM and OM
Under Probation are view-only on WO Description, Client AFM, Store, Address +
Street Address / City / State / Zip Code, Comp, IVR Link and IVR Pin
(`DISPATCHER_INTAKE_LOCKED_FIELD_KEYS`); all of them joined
`CREATE_FILLABLE_FIELD_KEYS`, so Add work order still takes them. **0130:**
Add work order asks **Is this WO a recall?** (`Is Recall`, checkbox); ticked,
**Original WO** appears and is required (`applyRecallRule`), picked from the
work orders on file and checked by the API (400 `ORIGINAL_WO_NOT_FOUND`,
stored in the record's spelling). Not the manager's `Recall` penalty tick
(0094). seed.ts and `WO_CREATE_DEFAULT_KEYS` carry both — keep in step.
**QC Date is the QC person's** (migration 0133, Elise 2026-11-13,
`tests/qc-date-role.test.ts`): role `qc` sees every work order (`work_orders`
view only; the money sections hidden, no status moves, no other section) and
edits QC Date; 0133 sets QC Date edit false for every other role (super admins
always may). A save of only QC Date needs `work_orders` view
(`onlyViewLevelFields` / `isViewLevelField` in shared `managerFlags.ts`, the
0120 header-flag pattern, mirrored by `useCanEditField` and All fields).

**Overview, the header fold, Emergency, message notices** (Elise,
2026-11-12, no migration; `tests/wo-overview-notices-2026-11-12.test.ts`).
Overview leads with **Job details** (`components/wo/OverviewDetailsCard.tsx`:
Address, Store, WO Description, Sign-Off Link, each an `InlineField`) beside
the Dates card, then Obligations, a short scrolling Updates & activity
(`.ov-feed-body`, 320px) and Assignment history; its rail is People
(`RecordRail` `top`), Time, Location, Cost — no Responsibility
(`responsibility={false}`, the record tabs keep it) and no Soft-close checklist
(`SoftCloseChecklist.tsx` stays in the tree, undrawn). `WoHeader` takes
`folded`: folded on every tab but Overview, open on it; the fold button
overrides until the next tab change. **Emergency:** the dispatchers (OM,
Senior OM, OM Under Probation) tick it but never untick it
(`mayClearEmergency` in shared `managerFlags.ts`, `assertMayClearEmergency`
in `dataRules.ts`, 403 `EMERGENCY_CLEAR_FORBIDDEN`, field editor and bulk
edit; the header draws a raised one locked for them). **Message notices:**
every staff message (internal or client-visible) raises an `app_notice` of
kind `wo_message` for the people in the work order's Assignee, TL and ATL
seats (`MESSAGE_WATCHER_KEYS`, `messageWatcherNames`), matched by display
name among the mention candidates (so only people who can open it), minus
the author and those @mentioned (they get the mention notice); the AM hears
only when mentioned. Client notes synced from a portal raise nothing; edits
raise nothing new.

**UAT list of 2026-11-13** (migration 0134, Elise; `tests/uat-2026-11-13.test.ts`).
**Notifications** opens on **Unread**; the read-state switch is Unread · All
(no Read view) and the Mark all read / unread buttons are gone (per-row and
ticked-row marking stay). **Add work order:** changing the Trade drops a Sub
Category the new trade does not offer, so its own suggestions show; **Due
Date** is required (`WO_CREATE_REQUIRED_KEYS`, 0134 — seed in step).
**Senior OM** sees the Client visible messages but cannot post them (0134:
`work_orders/comments/client` create false). **Zelle / Cash App**
(`MANAGER_APPROVAL_METHODS` in shared `paymentApproval.ts`): never
auto-approved, and only a TL, ATL or AM (or a super admin) approves or
declines one (`assertManagerForMethod`, 403 `APPROVAL_TIER`, the row's `tier`
locks the button; the amount bands still apply on top); a processor switching
an approved request to one of them sends it back to `requested` unless a
manager approved it. **A manager's Reject with note** on a quote moves the
work order to Waiting for Quote (`QuoteEvent` `manager_rejected`, from Quote
Ready / Waiting for Advice / Waiting for Approval; reply's `status_move`).
**A ticked penalty needs its explanation** (`penaltyDescriptionProblem` in
shared `managerFlags.ts`, `assertPenaltyDescription`, 400 `VALIDATION` on
Penalty Description): any Penalties checkbox ticked with a blank Manager
description is refused by the field editor (not a rule's write), bulk edit
and the create paths; the Penalties card drafts the ticks and the description
together with **Save penalties**. **AF, TPM and EDS are closed** (Comp = SFM,
BKR, RF): 0134 drops them from the `21. Comp` options (seed in step), deletes
their `client_team`, `client_cico_method` and `price_card` rows, switches off
their contracts, clears them from `client.billing_entity` and marks inactive
the clients that had no other entity (24 on the local database: Vixxo, RSM
LEO, …); the AF / TPM / EDS sign-off sheets and forms left the code
(`SIGNOFF_LAYOUTS` = sfm, rf, bkr, bkr_emcor). History stays: work orders,
quotes, invoices and payments carrying those Comps are untouched.

**UAT list of 2026-11-14** (Elise, no migration; `tests/uat-2026-11-14.test.ts`).
**SLA is a Corrigo client's only:** `IntakeField.portal` (shared
`intakeGate.ts`) — the SLA row names `corrigo`, and `intakeFieldAsked` asks it
only when `Client Portal Type` reads Corrigo (`clientMessageTarget`), so the
Ready to Assign gate, Incoming's "Fill before assigning" (the row SQL carries
the portal type) and a draft's Submit skip it for everyone else. Add work order raises no acceptance, so the gate never runs there: `applyCorrigoSlaRule` (shared `woCreate.ts`, laid over the form in the dialog and again in `createWorkOrder`) makes SLA Due Date required while the portal type is Corrigo, Dispatcher picked or not, and optional for every other client even when Admin › Custom fields or a form layout says Required (2026-11-16; only while the field is on the form).
**A quote above the NTE is sent** (reversing 2026-11-04): `sendQuote` no
longer refuses; the builder draws an **Above NTE** warning chip
(`quoteOverNteWarning`) beside an unlocked Send to client, Request NTE
increase stays as an option (since 2026-11-19 only while a visit is checked in
and not checked out: the button locks with `NTE_INCREASE_CHECK_IN_MESSAGE` and
`requestNteIncrease` refuses 409 `NTE_INCREASE_CHECK_IN`; since 2026-11-25 the request also needs the **Estimated cost** of the work, `wo_nte_request.estimated_cost` (migration 0163), 400 `NTE_INCREASE_ESTIMATE_MESSAGE` without it, shown in Approvals › NTE increase requests and in the notice; `tests/nte-increase-estimate.test.ts`), and the client's approval still sets the NTE.
`QUOTE_OVER_NTE_CODE` is no longer raised. **A message seen is a notice
read:** the Messages tab posts the ids it shows to `POST
/notices/seen-messages` (`markMessageNoticesSeen`, quiet for live sync: under
`/api/notices/`), which reads the person's notices whose link is
`/work-orders/<WO #>?tab=messages&msg=<id>`. **A loss-making payment under
$500:** Cost + vendor bills + the payment above the NTE (`aboveNteFor`,
overrides ignored) is never auto-approved, and
`mayApproveOverNtePayment(role, super, amount)` lets TL / ATL / AM approve or
decline one under `SMALL_NTE_PAYMENT_UNDER` ($500); $500 and over above the NTE
stays the AM's (`overNteApproverLabel` words the lock). **An exit by mistake keeps the form:** besides ✕ / the scrim, Add work order files what was typed as an intake draft when the page goes away (the browser's "Leave site?" first, then a `keepalive` POST on `pagehide`, `createIntakeDraftOnExit`) or the form unmounts inside the app (Back, a link); Create, Save as draft and Cancel set `finished` and file nothing extra. Needs `intake` create, which migration 0136 grants (view / create / edit) to TL, ATL and AM too — rule 14.1.2 had kept drafts to OP Admin and Admin, from before drafts lived on Add work order. **RF closed too** (migration 0137, Elise 2026-11-14): the 0134 treatment for RF — Comp = SFM, BKR; RF's teams, check-in rows and price cards deleted, its contracts off, RF-only clients inactive, the RF sign-off sheet and form gone (`SIGNOFF_LAYOUTS` = sfm, bkr, bkr_emcor); history untouched; seed.ts in step. **Files attached on Add work order are the client’s:** the form uploads them with `from_client: true`; `addAttachment` files them as kind `client`, approved as they land (reviewed by the uploader, copied to SharePoint), honoured only for the person who created the work order within 60 minutes (`FROM_CLIENT_WINDOW_MIN`, else 400). The same day fixed every upload answering 500 after storing the file (a WITH-INSERT read back by its own statement saw no row). **Production migrations:** `npm run db:migrate:prod` (`app/scripts/migrate-production.mjs`) pulls the Vercel Production env to a temp file, picks the direct Neon URL, lists what is pending and asks before running `db:migrate` (`--check` lists only, `--yes` skips the question).

**Who reads and who writes the client conversation** (migration 0142, Elise
2026-11-15; `mayViewClientMessages` / `mayMessageClient` /
`CLIENT_MESSAGE_COLUMN_KEYS` in shared `messaging.ts`,
`tests/client-messages-view.test.ts`). `work_orders/comments/client` ("Message
the client") gained a **view** action: without it the Messages tab draws no
Client visible tab and the API sends none of that conversation — `listMessages`
and `loadMessage` drop client-visible rows, the Overview feed (`getFeed(taskId,
withClient)`) leaves them out, the Last client message / … on columns follow it
(`canViewField`), and neither the watcher notice nor an @mention on a
client-visible message reaches a person without it (`mentionCandidates(…,
clientVisible)`, `?client=1` on the candidates route). Posting, Improve and an
edit to client-visible ask view before create (403 "You cannot see the client
messages"). 0142: OM and OM Under Probation view false / create false, Senior
OM view only, TL / ATL / Admin / OP Admin both; every other role unset (inherits
Messages, then Work orders view), per-person overrides untouched. Not filtered:
the Logs tab's `message_edited` body, Client Updates (built as the tracker's
owner), notices raised before 0142.

**The AI connector (MCP): Claude and ChatGPT read OBI** (migration 0258, Elise
2026-12-23; `packages/shared/src/aiConnector.ts` pure, `services/aiConnector.ts`
access and tokens, `services/aiConnectorTools.ts` the tools,
`routes/aiConnector.ts`, `lib/mcpProtocol.ts`, `lib/aiOauth.ts`,
`lib/aiInternal.ts`, `components/AiAccessDialog.tsx`, `MyAiAccess.tsx`,
`pages/ConnectAiPage.tsx`, `tests/ai-connector.test.ts`). **READ ONLY for
everyone; never add a writing tool.** Three locks: the tools only GET, the auth
guard refuses any other method for a parked identity, and the handler runs in
`runReadOnly` (`packages/db/src/client.ts`: `BEGIN READ ONLY`), so a page whose
GET writes fails here (such pages are left out of `AI_RESOURCE_AREA`: Planned
Maintenance, the Pulse; `adoptNewClients` and `ensureSystemDashboards` step
aside with `isReadOnly()`). **Who and what** is Admin › Users › AI access
(`ai_access`: enabled, areas; super admins as themselves, `assertMayGrantAi`):
an area only NARROWS (`narrowPermsForAi` closes paths in the person's own
permission tree; a super admin's is written out view-only and the flag dropped;
`admin`, `assistant`, `intake`, `client_updates` always closed). A new assistant
resource or work-order part is NOT offered until it has a row in
`AI_RESOURCE_AREA` / `AI_PART_AREA` (or `AI_WITHHELD` with the reason), and a new
top-level section is closed until `AREA_PATHS` or `AI_ALWAYS_CLOSED` names it:
the test fails on either. A figure another area's page carries (a quote's cost)
is taken out by `withoutClosedAreas` (key names: a new money key on a shared
payload must match its pattern). **Endpoint** `POST /api/mcp`, stateless,
both protocol generations; tools `obi_guide`, `search_work_orders`,
`get_work_order`, `lookup` (the assistant's look-ups, `lookupTools`),
`list_dashboards`, `read_dashboard`, `measure` (`previewWidget`). **Sign-in** is
OAuth with PKCE: the documents under `/.well-known/oauth-*` (`vercel.json`
rewrite, Vite proxy), `/api/oauth/register` and `/token`, the Allow page
`/connect-ai` (sign-in carries `?connect=`). Only `AI_PLATFORMS`' return
addresses may connect: a new app is a row there. Everything is spelled from
`PUBLIC_LINK_ORIGIN` (`linkOrigin`), never WEB_ORIGIN, whose host redirects. Tokens are SHA-256 at rest (access 1 h, refresh 30 days, rotated; a connection lives 30 days, then the person connects again; their AI access stays on);
each request re-reads the switch (`mcp` in Integrations, `default_on: false`), the access, the person
and the connection. `ai_use` logs each look-up, its row taken first (`takePlace`: 500 a day a person,
`AI_CONNECTOR_DAILY_LIMIT`, 60 a minute, 4 at once). Disabling a person ends
their connections; connecting raises an `ai_connected` notice. Audit `ai_access_changed`, `ai_app_connected|
disconnected` (entity principal). No seed twin: the seed's TRUNCATE of principal
cascades.

**AI usage › By client** (migration 0280, Elise 2026-12-30; `aiClientLines` in shared `aiUsage.ts`, `ClientsCard` in `AiUsagePanel.tsx`, `tests/ai-usage.test.ts`). `ai_usage.client_name` is kept with each use: `clientName` on `recordAiUse` (the Client Alerts summary), else the work order's client; a name, so a deleted work order keeps its cost. Every use is on one line and the lines add up to the total: clients, **Not about one client** (`AI_GENERAL_FEATURES`: assistant, Komobi), **Client not recorded** (summaries before 0280, work orders with no client). A new AI feature about a client passes `taskId` or `clientName`; one that never is joins `AI_GENERAL_FEATURES`.

**AI usage, models and limits; Improve message; the assistant keeps
confidences** (migration 0138, Elise 2026-11-14; `packages/shared/src/aiUsage.ts`
pure, `services/aiUsage.ts`, `services/aiImprove.ts`, `routes/ai.ts`,
`components/dash/AiUsagePanel.tsx`, `components/wo/messages/ImproveMessage.tsx`,
`tests/ai-usage.test.ts`). Every Claude call belongs to a FEATURE
(`AI_FEATURES`: `assistant`, `quote_draft`, `message_improve`). **Dashboard ›
AI usage** is a Dashboard tab drawn for **super admins only** (Elise: nobody else
sees it until it is finished; `GET /ai/usage?period=today|month|last_month|30d`
and `PUT /ai/settings/:feature` answer 403 to anyone else, read from the person
whose view it is; no permission path, no role grant; `/admin/ai` redirects to
`/dashboard?tab=ai`). It sets per feature the model (`AI_MODELS`: Haiku 5.5,
Haiku 4.5, Sonnet 5.5, Opus 5.5 with their prices per million tokens), the daily
limit per person (null = none, 0 = off for everyone) and the monthly budget in
US$ (row in `ai_setting`, logged `ai_setting_updated`). A feature with no row
keeps its env default (ASSISTANT_AI_MODEL / ASSISTANT_DAILY_LIMIT,
QUOTE_AI_MODEL with 30 a day; Improve on Haiku 5.5, 100 a day). **`aiGate(feature,
userId)`** runs before every call: Claude switch, key, today's count (Chicago
day) and the month's spend, else 409 with `details.code` `AI_OFF` /
`AI_DAILY_LIMIT` / `AI_MONTHLY_BUDGET`; the allowance is the signed-in user's
(`req.auth.user`), never the viewed person's. **`recordAiUse`** writes one
`ai_usage` row per use (tokens, cost summed response by response through
`aiCostUsd` at the price on file, `status` ok / error, `task_id`); a refused use
writes nothing; it never throws. Both tables have no FK and the seed truncates
neither. The assistant's count moved from `assistant_message` to `ai_usage`
(`AssistantStatus.daily_limit` / `remaining_today` may be null = no limit); the
effort and the server-side fallback are sent only to a model that takes them
(`aiModelInfo().effort` / `.fallback`: Haiku 4.5 refuses effort, neither Haiku
takes the fallback). The tab shows tiles, By feature (settings + month spend
against the budget), By person (cost and uses per feature, today against each
limit, `aiHeavyUseReason`: reached a daily limit, or three times the team's
median) and By day. **The Dashboard is open to super admins in this version**
(`VERSION_TWO_OPEN_TO_SUPER_ADMINS` in `lib/versionTwo.ts`, `isVersionTwo(nav,
superAdmin)` in the route guard and the sidebar); everyone else keeps the
Version 2 screen, and `/` still lands on Work Orders for anyone who may open
them. **A new AI feature** = an `AI_FEATURES` entry, its labels and defaults,
the 0138 CHECK on `ai_setting.feature` widened by a migration, and `aiGate` +
`recordAiUse` around its call. **Improve** on the Messages composer (`POST
/work-orders/:id/messages/improve {body, mode, instruction?, client_visible}`,
the posting grants, `resolveTaskId`): Polish · More formal · Shorter ·
Friendlier · Custom…; the suggestion shows above the box with Replace · Try
again · Dismiss and nothing is posted; the button is hidden while `GET
/ai/status` says AI_OFF and locked with the reason at a limit or the budget.
**The assistant's BRIEFING** gained "What you keep confidential": employment
(pay, benefits, HR), people as people, secrets and internals, and figures the
asker's role does not show (never inferred from other figures); who the asker is
comes only from the session, never from what they type.

**UAT list of 2026-11-16** (migrations 0146, 0147, 0148, Elise;
`tests/uat-2026-11-16.test.ts`). **OP Admin clears an escalation**
(`ESCALATION_CLEAR_ROLES` gained `oa`; it already cleared Emergency, not
being a dispatcher). **Submit for correction moves the work order to Quote
Ready** (`QuoteEvent` `submitted_for_correction`, from Open / Assessment
Sched / On Site (Assessment) / Return Trip Needed / Waiting for Quote,
`withStatusMove` after `submitQuote`, source `quote`, so no status request;
the Quote Ready gate still runs and a refusal rides on `status_move`); a
manager's Reject with note already moved it to Waiting for Quote (2026-11-13).
**Specs and the note to the customer are per section** (0146:
`quote_section.specs` / `note_to_customer`; the quote's own two columns were
moved onto its Incurred section and cleared, and stay as legacy for a quote
with none, printed at the foot): every section — Incurred and each option of
every round — draws them (`components/quote/SectionNotes.tsx`, in
`OptionCard` and the Incurred card; the two rail cards are gone, on the AI
draft page too); the PUT section schema carries them, `updateQuote` writes
them with the section, `snapshotQuote` and the summary read them (each
section's note prints under it, specs never); `foldQuoteLevelNotes` (shared
`quoteDefaults.ts`) puts quote-wide values (an older quote, an AI draft body)
on the Incurred section. **Only TL / ATL change TL and ATL** (0147: edit false
on `work_orders/fields/people/fields.TL|ATL` for every role but `tl`, `atl`
and `service` — Admin included; super admins always may) and **OM Under
Probation is view-only on People** (0147, `work_orders/fields/people` edit
false); since 0154 OM and Senior OM too, `PEOPLE_LOCKED_ROLES`,
explicit child edit grants on those three roles set false as well). AM / TL / ATL / Sales Owner joined `CREATE_FILLABLE_FIELD_KEYS`, so
Add work order still fills them from the account team. **The Emergency status
is gone** (0148: its work orders move to Open with a `status_changed` row and
the Emergency box ticked, `via: 'migration'`, signed "Status cleanup"; an
Ecotrak status map row pointing at it points at Open; the status is deleted;
seed.ts skips it and maps "emergency" to Open — keep in step; the emergency is
the checkbox). **No Tag action** in the header's More menu (tags on file
still show and can be removed). **A visit's phone is a US number**
(`techPhone` in `services/visits.ts`: `usPhoneProblem` → 400 `VALIDATION`
`field: tech_phone`, stored as `formatUsPhone`; the CICO boxes shape it as
typed, `PhoneInput` in `CicoCard.tsx`). **No "Use this device's location"**
on a visit — Type coordinates only.

**UAT list of 2026-11-16, second batch** (migrations 0149, 0150, 0151, Elise;
`tests/uat-2026-11-16-b.test.ts`). **Payment bands are one ladder** (0149,
payments only — purchase requests keep 0115's): under $500 approved as raised ·
$500–3,000 ATL / TL / AM · $3,000–5,000 TL / AM · $5,000–50,000 AM · $50,000
and over a super admin only — the band's roles hold `TIER_SUPER_ADMIN_ONLY`
(`'super_admin'`, no role has that code; Admin › Settings › Approval tiers
draws it as "super admins only"; `tierRolesText` words the 403). **A rejected
payment**: rejecting an `nte_override` / `over_quote` hold whose payment is still
requested rejects the payment too (`rejectApprovalTask` → `rejectPaymentRequest(…,
{fromHold: true})`, the bands not asked — rejecting a hold is never blocked),
and every rejection raises a `payment_rejected` notice for the requester
(`NOTICE_KINDS_ALWAYS_SHOWN`). **Quote line types** (0150): the builder offers
Labor · Material · Trip · Fee · Discount (`LINE_TYPES`; a line still holding
Service or Part shows it, `LEGACY_LINE_TYPES`); 0150 adds `'trip'` to the CHECK,
moves Service lines named Trip… to Trip and Part to Material; the default Trip
line, seed.ts and the AI draft (`toDraftBody` maps part / service) follow — keep
in step. **The price list's rates are not the dispatchers'**
(`cardRatesLockedFor` / `quoteCardRate` in shared `quoteDefaults.ts`): on a
Labor or Trip line the card prices, the unit price is read-only for OM Under
Probation / OM / Senior OM (`Quote.permissions.card_rates_locked`,
`lockCardRates` on `LineItemsTable`) and `updateQuote` refuses another rate
(400 `QUOTE_RATE_LOCKED`) unless that exact line is already on the quote.
**Sales tax bar** (`components/quote/QuoteTaxBar.tsx`): the % is typed at the
top of the builder (derived hint, Apply a rate…); Incurred and each option show
"Sales tax (n%) $x" at their foot (`sectionTax`), and so does the printed quote
under each section's subtotal; the Money rail only totals it; the per-line Tax %
column shows only on a section whose lines carry one (`linesCarryTax`). **A
quote leaving draft is kept whole**: `transition()` puts `snapshotQuote` under
`after.quote` on the submit / submit-for-correction / approve / send rows; Logs
draws the total and a "Quote as it stood" fold (`QuoteKept` in `AuditTrail.tsx`).
**A new client is complete**: every field but Notes plus the first account team
(Comp, AM, TL, ATL, Sales) in the form; `createClient` refuses a missing record
field (400 `VALIDATION`, `details.missing`). **Price cards for new clients**: an
empty card (the one `ensureClientPriceCard` opens) no longer hides its client
from New price card, a client filed under no Comp is offered under every Comp
(`priceCardClientChoices`), and saving fills that empty card (`emptyCardFor`);
Prices is refetched after a client is added. **Trades are picked**: a rate has
no Name box (named by its trades), and the trade list is the Trade field's
options plus the trades on work orders and rates (`tradeChoices`). **The clock
starts at Received on**: `receivedStart` in `woRecord.ts` (the Date-Time
Received stamp, else created_at, else the received day's Chicago midnight) feeds
the rail's Open for (`time.received_at`) and the timelog — it used to be the
received day at midnight UTC, hours before the work order existed. **OM Under
Probation is view-only on the Dates** (0151; Add work order still takes
Received on, Due Date and SLA Due Date — `CREATE_FILLABLE_FIELD_KEYS`).
**Since 0160 (Elise, 2026-11-19) OM and Senior OM are too**: the whole
`work_orders/fields/dates` section edit false, explicit edit grants under it
cleared (0085's four SLA rows included), so Overview › Dates and All fields
draw every date read-only for all three OM tiers and the field editor / bulk
edit refuse them; Add work order is unchanged
(`tests/om-dates-view-only.test.ts`).

**Approved work reads as Incurred Day N; latest messages on Overview;
Requested by first** (Elise, 2026-11-16, no migration; UAT #50, #43, #28).
An option the client approved (`approved_at`, any round) is drawn INSIDE the
Incurred card as Day 1, Day 2… in round order, the original incurred work as
Day 0 (`approvedWork` in `QuoteBuilderPage.tsx`); it leaves the options list
and the earlier-rounds cards. The text summary (`buildAutoSummary`: INCURRED,
Day 0, Day N — name, Total incurred = every incurred-like section) and the
printed quote (`QuoteDocument`: Work performed — Day 0, Day N — name, Work
performed total adds an approval of this round) read the same. Display only:
sections, totals and the NTE are unchanged, and an NTE increase request's
approval moves nothing. Overview gains **Latest messages** (the last 3, from
the page's Messages query) and **Latest notification** (the newest of
`/work-orders/:id/notifications`), each behind its tab's permission
(`components/wo/OverviewLatestCards.tsx`). Approvals: **Requested by** is the
first column after WO #, in bold (a saved column choice gets it moved to the
front once), and quote rows carry the submitter (`QuoteListItem.
submitted_by_name`).

**UAT list of 2026-11-16, third batch** (migration 0152, Elise;
`tests/uat-2026-11-16-c.test.ts`). **Cost is never typed** (#24 / #45):
`COST_FIELD_KEY` joined `SYSTEM_MONEY_KEYS`, so `assertMoneyNotLocked`
refuses it unconditionally (field editor, bulk edit, an automation's
action) and `validateBagValues` refuses a non-blank Cost on Add work order
and a draft's Submit; only Pay (`addToCost`, +amount) and deleting a paid
request (−amount) write it. This replaces the 0076 "a typed Cost stands
until the system first writes one". **The Done gate no longer asks for
Cost** (Jack / Elise, same day, "for now": `'cost'` left `DONE_GATE_CHECKS`
and `doneGateMissing`; the type keeps it, and M3's hold on clearing Cost in
Done or later stays). The
expected figure is **Projected Cost** (0152, currency, Finances section, not
client-safe; seed.ts in step), drawn above Cost on the Finances card.
Payment actions also refresh the right rail's Cost (`['wo-record']`).
**Statuses** (#42): 0152 orders Open · Assessment Sched · On Site
(Assessment) · Job Sched · On Site (Job) · PM Sched · Return Trip Needed…
(`status.position`; seed.ts `STATUS_POSITION` in step). **POP request**
(#44, shared `popRequest.ts` pure, `components/wo/PopRequestBlock.tsx`):
the Parts tab draws `Parts Required` as the team's ten numbered lines
(Part Name — POP until 2026-12-01, still read —, Link, QTY, Estimated
Total Cost, Specs if Applicable, Delivery
Address, Store or Tech's name, Phone Number, Full Address, Screenshot
reference), stored as that numbered text in the one field so the parts gate
and ClickUp read it as before; an empty form stores null; text that is not
one of the lines is kept as "Also on this list"; **Upload screenshot**
files the picture on Drive (pending review) and writes its name on line 10.
**Add work order** (#5): no example placeholders, `autoComplete="off"` on
its text boxes (the browser's remembered entries); the sub-category list,
Google's address suggestions and the pre-filled Received on stay.

**UAT list of 2026-11-16, fourth batch** (Elise, no migration;
`tests/approval-reminders.test.ts`, `tests/wo-copy.test.ts`). **Send
reminder** (#48, shared `approvalReminders.ts` pure,
`services/approvalReminders.ts`, `components/wo/ApprovalReminderButton.tsx`):
a header button for `APPROVAL_REMINDER_ROLES` (the three dispatcher tiers +
`oa`; a super admin always — `mayRemindApprovals`, code not a Roles row),
drawn only while `GET /work-orders/:id/pending-approvals` (`work_orders` view,
`resolveTaskId`) lists something waiting for a manager: open approval tasks
but `wo_acceptance`, a quote in pending correction / approval, a `requested`
payment request, an open `wo_nte_request`, a `submitted` purchase request.
`POST /work-orders/:id/approval-reminders {kind, id, note?}` re-reads the item
(404 when decided), asks the cool-down (`APPROVAL_REMINDER_COOLDOWN_MINUTES`
60 per approval, whoever sends — 409 `REMINDER_TOO_SOON`), logs
`approval_reminder_sent` (entity task, field `reminder:<id>`, which IS the
cool-down's record) and raises an `approval_reminder` notice (in
`NOTICE_KINDS_ALWAYS_SHOWN`) to the deciders: people whose ROLE grants
`approve` on the kind's path (the task's section, `quotes`, `payments`,
`approvals/nte`, `purchasing/requests`, each falling back to its parent;
over-quote holds `OVER_QUOTE_DECIDER_ROLES`), narrowed to those on the work
order (`isAssignedTo`) when any are, else the non-super-admins, else the super
admins (409 `REMINDER_NO_DECIDER` when nobody). Per-person overrides are not
read. **NTE increase notice** (#6): `nte_increase` links to
`nteRequestsLink` (`/approvals?view=nte-requests&wo=<WO #>`, the Approvals
page opens the lane and `NteRequestsPanel` outlines the row) with `taskId`
set; old `?tab=costs` notices are redirected by `noticeOpenLink` on the
Notifications page, and `listWorkOrderNotices` also takes `nte_increase` rows
by `task_id`. The decision notice links to the work order. **Copy full**
(#41) ends with the sign-off link (`woSignoffLink`: `signoffFormLink` for the
Comp's layout with the client's WO #, else `24. Sign-Off Link`). **Add work
order** (#39): Create is disabled only while the WO # is taken or a save runs;
with fields missing a click sets `triedCreate` (every missing field `is-missing`,
clearing as it fills, focus on the first) and hovering lists them
(`.cwo-missing-tip`). **Quote rail** (#29): Money · Labor rate card · Document.
Two tests (`assignment-notice`, `uat-2026-11-13`) fail only on a Windows
checkout: they look for `\n` in files git writes CRLF; CI (LF) passes them.

**Payments: under $500 needs nobody; a manager in band approves or pays**
(Elise, 2026-11-17, no migration; UAT #36 restated, replaces 0153's maker ≠
checker for payments; `paymentApprovalVerdict` in shared `paymentApproval.ts`,
`mayPayDirectly` / `ownRequest` in `services/payments.ts`,
`tests/payment-approval.test.ts`). Under `APPROVAL_NOT_NEEDED_UNDER` ($500) a
request is approved as raised, whoever raises it — except Zelle / Cash App (a
TL / ATL / AM unless the requester is one) and a payment over the NTE or the
approved quote. From $500 the 0149 bands decide (ATL to $3,000, TL to $5,000,
AM to $50,000, a super admin above; each level covers the ones below). A
manager whose band covers the amount (`requesterMayApprove`: `payments`
approve + the band + the Zelle / Cash App rule) approves it — their own
included, logged `self_approved` — or **pays it straight from requested**
without `payments/process` edit (the pay is the approval, `approved_by =
COALESCE(…, payer)`, logged `approved_and_paid`). Above the NTE a requested
payment is approved first (the AM's reason, unchanged), then paid. AP still
pays only approved requests and never their own (D2). The under-$500 band
keeps `{atl,tl,am}`: it names who may pay those directly.

**Approve payment** (Elise, 2026-11-19, no migration;
`paymentApprovalPreview` in `services/payments.ts`, `GET
/work-orders/:id/payment-requests/preview?amount=&method=` (`payments`
create)). When the person filling in Request payment could approve that
request themselves (`requesterMayApprove`: their band, Zelle / Cash App) and it
is not past the NTE or the approved quote (`overageFor`, `aboveNteFor`), the
form's button reads **Approve payment** (asked 350 ms after the amount stops
changing) — the request lands approved by them, as it already did; the
confirmation reads "Payment approved by you · with AP to pay". Otherwise it
stays **Submit payment request**. Under $500 for anyone else is still
"approved as requested", not their approval.

**No More menu in the work-order header** (Elise, 2026-11-17, no migration):
`WorkOrderDetailPage` no longer passes `RecordActions` to `WoHeader`, so
Pause / Resume, Complete service, Cancel work order and Reopen are offered
to nobody (`RecordActions` stays in `RecordParts.tsx`, undrawn; the API
routes are untouched). **Reopen** is its own header button (`ReopenButton` in
`RecordParts.tsx`, the `actions` slot), drawn only on a cancelled work order
(`can.reopen`) and only for `REOPEN_ROLES` (oa, tl, atl, am, admin) or a super
admin (`mayReopenWorkOrder` in shared `managerFlags.ts`, `can.may_reopen`);
`reopenWo` asks the same role check (403) in place of the lifecycle grant.
Same day: it is also drawn (and accepted) on a work order in **Done /
Incurred** (`REOPEN_DONE_STATUS_NAMES` / `isReopenableStatusName` in shared
`workflow.ts`); Reopen still goes to Open with a reason, and its move
(`changeStatus` source `'reopen'`, audit `via: 'reopen'`) skips the portal
step order, which never leads back to Open.

**A tab older than the deploy reloads** (Elise, 2026-12-01, no migration;
`apps/web/src/lib/staleChunkReload.ts`, started in `main.tsx`,
`tests/stale-chunk-reload.test.ts`). A lazy chunk the new build no longer
serves ("Failed to fetch dynamically imported module") raises Vite's
`vite:preloadError`; the page reloads once to pick up the new build. A second
failure within 30 s (`RELOAD_GUARD_MS`, sessionStorage) is left to show, so a
chunk that is really missing never loops the page.

**No browser suggestions in any box** (Elise, 2026-11-17, no migration;
`apps/web/src/lib/noAutofill.ts`, called from `main.tsx`,
`tests/no-autofill.test.ts`). The browser's remembered entries ("test",
"AMC" under Store) are never offered: every input and textarea that does not
set its own `autocomplete` gets `autocomplete="off"`, on the page and on every
one that appears later (a MutationObserver plus a focusin catch) — Add work
order, drafts, the inline editors, everything. Boxes that ask for something
specific (sign-in's username / password, `tel-national`) keep it; the app's
own lists (datalists, Google addresses, pickers) are unaffected.

**Markup on the Finances card** (Elise, 2026-11-16, no migration;
`markupPct` in shared `moneyRules.ts`, `tests/finances-markup.test.ts`). The
Finances card (`MoneyCard`) lost its NTE meter (the quote / invoiced against
the NTE) and gained a **Markup** row above the Margin: (Total Invoiced − Cost)
÷ Cost × 100, a percentage only; a dash when either figure is missing or
hidden from the viewer (0084 redaction) or the cost is 0. The Margin is
unchanged (profit ÷ invoiced). The quote builder's own NTE meter (`MoneyRail`)
stays.

**UAT list of 2026-11-16, fifth batch** (migration 0153, Elise;
`tests/uat-2026-11-16-e.test.ts`, `tests/payment-approval.test.ts`). **Maker ≠
checker on every payment (#33):** a payment request waits for a second person
at any amount unless its requester could approve it themselves —
`requesterMayApprove` in `services/payments.ts` (`payments` approve, the
amount's band, a TL / ATL / AM for Zelle / Cash App; a super admin always);
then it lands approved with `approved_by` = the requester. 0153 gives the
under-$500 payment band to ATL / TL / AM (it was empty = approved as raised);
`paymentApprovalVerdict` takes `requesterClears`. Purchase requests keep
`APPROVAL_NOT_NEEDED_UNDER`. An NTE / quote overage still forces `requested`.
**Approvals, one table per type (#31):** `SECTION_DEFAULT_COLUMNS` in
`ApprovalsPage.tsx` — each section has its own columns (the Columns menu is
per type, `theone.approvals.columns.<section>`); under All the page's rows are
split into one table per type (`SECTION_ORDER`). New columns: Paid so far
(`wo_paid` on approvals, payments and quotes rows = paid payment requests +
paid vendor bills; quotes read it batched, `paidSoFarFor`, because
`QUOTE_BASE_SQL` takes no WHERE), Amount, Payee, Status change, Reason, Over
NTE by. **Quote specs print (#25):** (since 2026-12-17, Elise, in the order report · Required is to ·
note to customer · specs · priced lines, in the text and the printed quote;
the text's GRAND TOTAL prints once, at the end, one line per other option)
(**Day notes**, migration 0246, Elise 2026-12-17, `tests/quote-day-notes.test.ts`:
a multi-day option has one optional client-visible box per day under its lines,
`components/quote/DayNotes.tsx`, stored in `quote_section.day_notes` (item 0 =
Day 1, only for the days in use; a renumbered day takes its note along,
`moveDayNotes`); `quoteDayGroups` in shared `quoteDefaults.ts` prints it beside
"Day N" in the text and on the printed quote, which now groups labor by day.)
a section's specs print under it in the
text summary (`pushSpecs`, "Specs:") and on the printed quote (internal since
0146 until now); leaving any text box in the builder saves at once
(`saveOnLeave` on `onBlurCapture`) instead of waiting for the autosave pause.
**Fold a quote section (#9):** `components/quote/SectionFold.tsx` — a button at
the top right of the Incurred card and each option folds the nearest
`[data-fold]` to its head (an option keeps its totals), remembered per browser
(`theone.quote.folded`); a Submit with problems opens them again. **New
technicians on Request payment (#7):** an empty vendor search offers "Add …
as a new technician" with the typed phone or name carried over
(`prefillFromSearch`); while a phone is typed, a vendor already on file under
it is offered (`ManualPayeeHint`). The API already created the `kind = 'tech'`
vendor on submit. **Late Quote ticks itself:** `sweepLateQuotes`
(`services/lateQuote.ts`, the rule in shared `lateQuote.ts`) runs on the hourly
cron (every 15 min under `npm run dev`) and ticks `Late Quote` on a work order
that has sat in Waiting for Quote for `QUOTE_DUE_AFTER_HOURS` (48) working
hours (`STATUS_SINCE_SQL` + `addWorkingHours`, weekends and holidays skipped)
with no quote submitted (`QUOTE_ON_ITS_WAY_STATUSES`: none, a draft or a
declined one still owes it) — since 2026-11-19 (Elise) the very clock and test
of the Quote due notices, which now share that list; before, it keyed off the
Quote Due Date, which only an Assessment check-out sets, so a work order moved
to Waiting for Quote another way was never marked. Signed "Late quotes", an
empty Manager Description gets the reason. A Late Quote field written (by the
sweep or a person) since the work order last entered Waiting for Quote is left
alone, so a manager's removal sticks; a work order sent back to Waiting for
Quote starts a new clock.

**Request rate change** (Elise, 2026-11-19, no migration;
`services/quoteRateChange.ts`, `POST /work-orders/:id/quote/rate-change`
(`quotes` edit), `RateChangeRequestDetail` / `RATE_CHANGE_HINT` in shared
`quoteDefaults.ts`, `components/quote/RateChangeButton.tsx`). The way out of the
2026-11-16 price-list lock: a dispatcher (`card_rates_locked`) on a quote still
being written (draft / pending correction) asks for another rate on the lines
the card prices, with a reason (≥ 5). It is an `approval_task` of type
`rate_change` (one open per work order; a repeat replaces it), in Approvals ›
**Manager reviews** (`approvals/reviews` approve — admin, TL, ATL, AM by
default; on the job like every inbox row since 0144; maker ≠ checker).
`decide` asks `rateChangeStale` before the approval commits (409
`RATE_CHANGE_STALE`: the quote moved on, a line was removed), then
`applyRateChange` writes the rates under the task + quote locks, bumps
`quote.rev` (an open builder re-seeds instead of saving the card rate back;
`assertCardRates` then keeps the approved rate as a line on file) and logs
`quote_rate_changed` (lines from → to, requester, reason). The builder shows
**Request rate change** as a link at the foot of each section whose lines the
card prices, beside Add line (that section's lines only; moved out of the
header the same day), or a "Rate change waiting for a manager" chip there
(`Quote.rate_change_request`). The price card is not changed —
a wrong card is fixed in Prices.

**Quote history** (Elise, 2026-11-19, no migration; `getQuoteHistory` in
`services/quotes.ts`, `GET /work-orders/:id/quote/history` (`quotes` view),
`QuoteHistoryEntry` in shared `index.ts`,
`components/quote/QuoteHistoryButton.tsx`). **History** in the builder's
header tools (the page and the Quote tab) lists every saved version of the
work order's quote, newest first: date (Chicago), what happened, who, total.
Nothing new is stored: the versions are the `after.quote` snapshots on the
submit / submit-for-correction / approve / send activity rows (2026-11-16)
and the `quote_revision_snapshot` rows (send, client approved, client
declined; a `sent` row within 2 minutes of a logged send is skipped). Each is
rebuilt as a `Quote` (the live quote's fields, the version's sections, lines
re-priced with the API's own arithmetic, totals recomputed; Date = the
version's day) and a click draws it as the client document (`QuoteDocument`)
with **PDF** (`QuotePdfButton`, the date added to the file name). Read-only.

**Dates must be real days** (Elise, 2026-11-25, no migration;
`isRealCalendarDate` / `notARealDateMessage` in shared `dataQuality.ts`,
`tests/real-calendar-dates.test.ts`). A shape check let "2027-02-30" through:
stored in a bag date it failed every list filtered or sorted on the field for
everyone, and Received on / bulk edit answered 500. Now `coerceValue` (field
editor, Add work order, drafts) refuses a day or time the calendar lacks (400
`VALIDATION`, `details.field`); bulk edit refuses a bad `date_received` and asks
Received on ≤ Due date for that column too; the CSV import refuses a bad date
cell (core `cleanDate`, or an ISO-looking cell in a date / datetime custom
column) as a row error; `exprFor`'s `realDayGuard` (`woFields.ts`) reads a
stored non-day as "not set" instead of failing the query; and `errors.ts` maps
Postgres 22008 / 22007 to 400 for any route that does not check its dates
first. Stored values are not rewritten.

**Wingstop, Trulieve, Pollo Campero** (migration 0168, Elise 2026-11-30): three
clients the ClickUp export named with no record in OBI, added with their SFM
account team and portal (Wingstop Ecotrak, Pollo Campero Corrigo). Data only;
the seed truncates neither `client` nor `client_team`, so no seed twin.
Migration 0184 (Elise 2026-12-01) **merges four duplicate clients**, keeping
7-11 ← 7-Eleven, Flynn Group ← Flynn, Mobettah's ← Mobettahs, Sun Holdings ←
SunHoldings: every name-as-text column and bag Client takes the kept spelling,
teams / check-in rows / people move, the other record is removed, and the moved
live work orders get the team in empty AM / TL / ATL seats (`via: 'migration'`,
signed "Client merge"); a pair is merged only when both records are live.
Migration 0170 adds **Hawkers** the same way (SFM; TL Josh Stone, ATL Fady
Curtis, Sales Teresa). The import window's error lists show 20 lines, then
**Show all N** and **Copy all** (`ImportErrorList` in `ImportDialog.tsx`).

**Updates of 2026-11-30** (migration 0166, Elise; `tests/updates-2026-11-30.test.ts`).
**Pinned work orders:** **Pin** / **Unpin** in the work-order header
(`components/wo/PinWoButton.tsx`) keeps the work order as a tab along the
bottom of every screen (`components/PinnedWoBar.tsx`, a row of the shell under
the page, like a spreadsheet's sheet tabs, no heading): a click opens it on
Overview, × unpins, a tab drags to another place. The Work Orders list pins
a selection too: **Pin** / **Unpin** in the bulk bar beside Edit
(`BulkPinButton`, the ticked rows on the page). The list is the real person's user_pref
`wo.pins` (`lib/woPins.ts`, `{wo, label}`, at most 30), so it follows them to
any machine. **Copy the reason:** `lib/copyReason.ts` (started in `main.tsx`)
draws one floating **Copy** chip over the message under the pointer — any
`role="alert"`, a `MessageLines` block, the error classes (`-err`, `-error`,
`.err`, `.ferr`), or `data-copy-reason` — never a button or a field
(Elise, 2026-12-21: no chip over a control, a locked button's title stays a
tooltip) — and copies its text ("- " bullets kept). Plain DOM
appended to `<body>`, so no screen was edited; a new error paragraph is
covered if it uses one of those. **Created by:** the work order's `created`
activity row read back as `WorkOrderDetail.created_by` (`createdByFor` in
`workOrders.ts`: name, human / service, `after.source`, when), drawn as a
**How it was created** card at the top of All fields, and the computed list
column `created_by` (`CREATED_BY_SQL`, "(automation)" after a service
principal; client-unsafe). Labels in shared `createdBy.ts`. **Quote text:**
the option total reads **Total additional** ("Total additional — Option A"
with several) and the summary no longer says where the total stands against
the NTE. **SharePoint:** the import's preview says whether new work orders are
filed (`ImportResult.sharepoint_folders_offered`) and the dialog offers
**Create SharePoint folders** (on by default); off = each new row gets a
`skipped` folder row (`skipWorkOrderFolders`), which the sweep never revisits
and "Create folder now" still re-arms. A file is copied only for a work order
created since the later of the copy-files switch and the Integrations switch,
or one whose folder already exists (`filesStart` / `workOrderIsSharePoints`,
the live path and the sweep). Uploads still wait for approval (1.3.1) before
they are copied. **Parts request on ClickUp (0166):** `dispatchAutomations`
calls `queuePopRequestComments` (`services/clickupComments.ts`): each POP
request a save added or changed (`changedPopRequests` in shared
`popRequest.ts`) queues one `clickup_comment` row (its ten lines,
`popRequestCommentText`, and the screenshot's attachment ids from the line's
"<name> (on the Drive tab)"), only while the ClickUp switch is on; the sync's
`runOnce` sends the queue after its pushes, within its lease and budget, once
the work order has its task: the screenshot goes up as a task attachment
(`uploadTaskAttachment`), then the comment (`postTaskComment`) naming its
link. Retries back off 1-2-5-15-60 min, six tries; a skipped link skips it.

**Technicians for payment requests** (migration 0179, Elise 2026-12-01;
`services/paymentVendors.ts`, `paymentVendorsOnlyTheirs` in shared `vendors.ts`,
`tests/payment-technicians.test.ts`). The payment team's list ("Technicians
last payment method", 8,847 rows out of Yoda) is loaded into `vendor` by 0179:
name, phone (`vendor_phone`), `vendor.yoda_tech_id` (unique), and
`vendor.last_payment_method` / `last_payment_at`. A technician whose phone was
already on a vendor took that record; the rest are new `kind = 'tech'` rows;
nothing was deleted. The file's dispatchers are kept BY NAME in
`vendor_dispatcher_name` (a name with no account yet still counts the day the
account exists) and, where the name is an account, also in `vendor_dispatcher`
(source `import`). **Search:** `GET /payment-vendors` narrows a dispatcher (the
three OM tiers, never a super admin) to technicians linked to them or filed
under their display name, by name and phone alike (2026-12-03: a whole phone
number no longer finds another dispatcher's; one typed in by hand is matched by
phone on submit and joins their list). Managers, AP and OP Admin search
everything. **A request** (`createPaymentRequest` → `notePaymentTechnician`,
in the payment's transaction) sets the technician's last method to the
request's (not when the money goes to an alternate recipient) and adds the
requester to `vendor_dispatcher` (source `payment`); editing a request's
method, or AP changing it, moves the last method too. `vendorYtd.last_method`
(the form's default) reads the vendor column. **ClickUp comments:**
`parsePprComment` now returns the comment's `phone`; for every PPR comment
read, `recordClickUpTechnician` finds the technician by phone or adds them
(`vendor_created`, `source: 'clickup_payment'`, signed "ClickUp sync"), moves
the last method when the comment is the newest payment known, and adds the
work order's Assignee names as dispatchers. The phone goes on the vendor
record only: the filed payment still carries neither phone nor bank numbers
and no `vendor_id`. A newer file is a new migration. The seed's TRUNCATE of
principal cascades to vendor, so a local re-seed empties the list (0179 is
safe to run again by hand).

**Updates of 2026-12-01** (Elise, no migration). **Client WO # on Incoming:**
every `/approvals` row carries `wo_ext_name` (`task.ext_name`); a new-work-order
row (`wo_acceptance`) draws it IN PLACE of our WO # in the first column (the
link still opens the work order by ours); ours shows only when the client gave
none. The Unassigned section under it does the same (`ext_name` on the list
row), and so do the Accept, Reject and Assign dialogs opened from either
(`shownWo` in `ApprovalsPage.tsx`). **Search as you
type:** the search box of Clients, Sites, Assets and Vendors applies 300 ms
after the last key (`hooks/useSearchAsYouType.ts`); Enter and clicking away
still apply at once. A new list page with a search box should use the hook.
**A refused dropdown pick** (e.g. the Ready to Assign gate on Assignee) is
drawn at the top of the open list (`.combo-err`, `error` on the field editor's
select), where the list would otherwise cover it. **Fields edited from the
lists** (`components/wo/list/CellEdit.tsx`): on the Work Orders table every
column that is a field (`fields.*`, or a mirror column — client, trade, city,
state, nte, billing_entity, `editableFieldKey`) shows a pencil on row hover
that opens the work order's own `FieldEditor` in a fixed panel on the body
and saves through `PATCH /work-orders/:id/fields`, so permissions, gates and
refusals are the editor's; no pencil for a field the person may not edit or
that nobody types (`fieldNeverTyped`). On Incoming, an open new-work-order
row has the pencil on Client, NTE and WO due date, and each name in "Fill
before assigning:" opens that field. The panel's clicks are stopped from
reaching the row's link (a portal's events bubble through React).

**Updates of 2026-12-02** (migration 0191, Elise; `tests/updates-2026-12-02.test.ts`).
**A check-out needs a note:** `wo_visit.checkout_note` (0191), required with
every NEW check-out (`requireNote` in `services/visits.ts`, 400
`VISIT_NOTE_REQUIRED`; `createVisit`, `updateVisit`, and a request carries it
as `VisitRequestDetail.note`, written by `applyVisitRequest`). A visit already
out may have its note corrected, never emptied; visits checked out before keep
none. The CICO card asks for it under the row when a Check out option is
picked (`cv-outnote`) and in the edit form, and prints it on the visit.
**Copy vague has no exact location:** `vagueStreet` (shared `woCopy.ts`) drops
the building number and any suite / unit ("7898 Bradley Long Dr, Ste 4" →
"Bradley Long Dr"); a numbered street keeps its name. **Last Update keeps its
lines:** 0191 makes `20. Last Update` a long text (seed.ts in step), the Work
Orders list draws that column `pre-line` (`.cell-text.is-lines`), and so do the
Client Updates cells, the share page and the email (`<br>`). **Videos upload:**
`ATTACHMENT_ALLOWED_TYPES` gained the video types; `VIDEO_TYPE_BY_EXTENSION`
types a video by its ending (browsers disagree, a DVR's .dav has no type),
`UPLOAD_ACCEPT` (`lib/upload.ts`) is the pickers' accept list, and the review
viewer plays mp4 / mov / webm (`isPlayableVideoType`); other formats open or
download. A video is reviewed like any upload; it is never proof of work (the
gates read `image/*` only). From client files already need no approval
(2026-12-01): the Drive tab's **From client** button or column.

**What the email intake filled is in the Logs** (Elise, 2026-12-02, no migration;
`intakeFilledChanges` in `services/emailIntake.ts`, `tests/email-intake.test.ts`). In the
create's own transaction, after the `created` row, the email intake logs one `field_updated`
row per field its bag holds (the email's values, City / State / Zip read off the address, the
account team, the portal type; not Date Created or Profit), `via: 'email'`, signed "Email
intake" — so Logs and each field's history read "Email intake set Client to … via the email
intake" and the usual field redaction applies. Work orders created before are not back-filled.

**Changes made in ClickUp** (migration 0211, Elise 2026-12-04; shared
`clickupChanges.ts` pure, `services/clickupChanges.ts`,
`pages/admin/ClickUpChangesPage.tsx` at `/admin/integrations/clickup-changes`,
`tests/clickup-changes.test.ts`). Who still works in ClickUp instead of OBI:
`handleClickUpDelivery` files one `clickup_change` row per history item of a
Space-webhook delivery (time, person, type, from → to), keyed by ClickUp's own
item id, kept 180 days, while "ClickUp → OBI" is on. Left out when filed: Ion,
Jordan Brown and IT Admin (`CLICKUP_CHANGE_EXCLUDED_USER_IDS`; OBI writes as Ion),
automations, anything made through the API, followers. ClickUp has no history
API, so **the Space webhook must stay registered**: nothing from before it is
readable. The People table sets each person beside the work orders they changed
in OBI over the same days (email, else name). View is `admin/integrations`;
CSV logged `clickup_changes_exported`.

**Invoicing statuses come from ClickUp** (Elise, 2026-12-15, no migration;
`clickUpBillingMove` in shared `clickupInbound.ts`, `takeBillingStatus` in
`services/clickupReopen.ts`, `tests/clickup-reopen.test.ts`). While "ClickUp →
OBI" is on, a task moved INTO Ready to Invoice, Invoiced Not Paid or Invoiced on
ClickUp moves its work order to the same OBI status (`via: 'clickup'`; no gates,
no reason asked, no FM / Comp list) and nothing else on it changes. **Not in OBI
and moved to Invoiced Not Paid** (only that one): it is created by the reopen
path's `createFromTask`, for the ticked FMs and Comps (`untickedChoice`), with
Cost, Total Invoiced, WKO# as Portal ID and "Ro" as Rocio beside the mapped
fields (`clickUpInvoicedExtras` / `addInvoicedExtras`); in Trash = nothing. A
move OUT of Invoiced Not Paid is not followed, on purpose (Elise): dispatchers
change it in OBI.

**Reopened in ClickUp** (Elise, 2026-12-02, no migration; `clickUpReopenMove` /
`CLICKUP_FINISHED_STATUS_NAMES` in shared `clickupInbound.ts`,
`services/clickupReopen.ts`, `tests/clickup-reopen.test.ts`). While "ClickUp → OBI"
is on, a Space-webhook `taskUpdated` whose status history says the task LEFT a
finished ClickUp status (!! ready to invoice, done/incurred, paid, done not
invoiced, invoiced, !! canceled/postponed, canceled) for any other is followed;
no other status change is read. `takeReopenedTask` uses the status ClickUp shows
NOW (finished again = nothing), mapped by `obiStatusNameFor` (the sync's alias
table, else the name; emergency = Open; no OBI status = nothing done). The work
order is the sync's link, else custom id = WO #, else WO # / Client WO # equal
to the task's custom id or name (several = nothing; in Trash = nothing). **In
OBI:** the status is written directly (`via: 'clickup'`, signed "ClickUp sync",
cancel stamps cleared) — no gates, step order or request mode, as for a synced
status; a person's own OBI status move in the last `REOPEN_ECHO_MINUTES` (3)
makes ClickUp's an echo, ignored; then the rules and the clocks. **Not in OBI:**
created — WO # = the custom id (else the name), Client WO # = the name, the
status, every field the sync's map sends read back (`bagFromTask`: the fill's
candidates, each checked like the field editor, a misfit left out and noted on
the `created` row; a due date on the day it was received is the end of that day,
`dueOnReceivedDay`), ClickUp's assignees by email (`assigneeNamesFor`), the
account team and portal type, one `field_updated` row per field, `created` with
`source: 'clickup'`, and its `clickup_link` in the same transaction (pushed =
baseline = everything, so the outbound sync makes no second task and sends
nothing), with the task's SharePoint Link in the same insert; then Cost through
the inbound's own writer, a `skipped` SharePoint folder row, the create rules. No acceptance task. The
file never calls ClickUp. Outcomes on the panel: `status_updated`,
`status_same`, `work_order_created`, `reopen_skipped` (with the reason). The
ClickUp automation entry point does not carry a status history and is unchanged.
**Only the FMs and Comps ticked** (migration 0203, Elise 2026-12-03; `CLICKUP_REOPEN_FILTERS` /
`clickUpReopenChoices` / `clickUpTaskChoice` in shared `clickupInbound.ts`): Admin › Integrations ›
ClickUp → OBI lists ClickUp's `22. FM` and `21. Comp` options, each with a "No … on the task", all
ticked; the task's FM AND its Comp must be ticked, else `reopen_skipped`.
`clickup_config.reopen_fms_off` keeps the unticked ids of both, so a new option starts ticked. Cost,
payments and Sync from ClickUp do not ask it. `PUT /admin/integrations/clickup/reopen-filter`.

**Done and Ops Completed** (migration 0194, Elise 2026-12-03; `statusGates.ts` in shared
and the API, `components/wo/OpsPendingLine.tsx`, `tests/done-gate.test.ts`). Replaces the
Done gate described above: Done / Incurred is now **Done** and asks only for a check-out.
**Ops Completed** (new, after Done) asks the rest: quote CORRECTED by a manager (`quoteCorrected`:
approved, sent or decided; not pending correction / approval), approved after photo AND
approved sign-off (Bill For Incurred: before photo + sign-off). Payments are asked again since the next paragraph. Billing statuses are reached from
Ops Completed only. Since 0250 (Elise, 2026-12-20) Ops Completed is Managers only like Dispatcher Completed: both move by themselves (`opsAuto.ts`), so request-mode people are neither offered nor allowed them (`REQUEST_HIDDEN_STATUS_NAMES`; the old direct-move shortcut in `statusMoveNeedsNoApproval` is gone). While Done, the
header shows "Pending…" with what is missing (`GET /work-orders/:id/ops-pending`). Jobs in
Done / Incurred when 0194 ran carry `task.done_before_ops` and may be billed straight from
Done (a trigger clears it on any status change). Quoting stays open in Done and closes at Ops
Completed. **ClickUp:** both are `done/incurred`; entering Ops Completed turns the task's flag
grey (priority 4) and moving back out takes the grey off, whoever set it, once per move back
(`followFlag` / `flagMove`; the move is kept as `cleared:<activity id>` in `pushed.__flag`): the ONE
exception to "the flag is never sent". Entering Ops Completed also writes the quote into
Client Quote (`fillClientQuoteOnOpsCompleted`, as Send to client does), so ClickUp's Client
Quote gets it; no corrected quote in OBI = left as it is. Nothing is sent to the portals. 0194 rewrote the saved
filters naming the old status; seed.ts in step.

**How a quote is corrected** (migration 0197, Elise 2026-12-03; shared `quotePath.ts` pure,
`services/opsAuto.ts`, `tests/quote-path.test.ts`). Replaces the one-click Send to client. A
quote keeps its statuses; `quote.correction_path` says how they read (`quoteStatusLabel`) and
which of the three Approvals sections lists it (`approvals/quotes` opens all three):
`unte` (total at or under the NTE, an empty one too; "Quote check"),
`ios` (above, technician on site: "NTE increase"), `off_site` (above, nobody on site: "Quote
ready"; the three names are Elise's, 2026-12-07). Since the same day the band above the lists (the summary, the sections, the lanes and the filters, `.apq-top.is-pinned` in `approvals.css`) stays pinned at the top of Approvals while the list scrolls. Since 2026-12-15 the Approvals page fills the screen and only its list scrolls (`.apq-page` / `.apq-list`): each type's title and column headers stay pinned until the next type's push them out, and inside one tab the column headers stay pinned; the cards inside must not be scrollers themselves. Incoming does the same on both tabs: To accept scrolls the queue, its pager and Unassigned as one list (Unassigned's heading and headers take over from the queue's), Drafts its own. Every Submit goes to pending correction (the dispatcher's button reads
**Request increase on site** for `ios`); a manager clicks **Mark as correct** (`approveQuote`,
no sending limit, no status move), and **Send to client** is a second click, refused before that
(409 `QUOTE_NOT_CORRECTED`) and for `unte` (409 `QUOTE_UNDER_NTE`). Only `off_site` moves the work
order: Quote Ready on submit, Waiting for Approval on send. After a check-out,
`followIncreaseAfterCheckOut` turns an open `ios` quote into `off_site` and moves the work order the
same way (a Completed check-out stays Done). **Ops Completed** also asks an approved J payment
(`technicianPaid`) and, above the NTE, the client's approval; a work order in Done with nothing
missing moves there by itself (`autoOpsCompleted`: after those acts and every minute, `via:
'ops_auto'`; one moved back by hand, or `done_before_ops`, is left alone). The daily quote reminder
covers Done too. Request NTE increase is no longer offered; its Approvals lane shows only while an
old request is open.

**PDF on the Quote tab** (Elise, 2026-12-03, no migration; `saveBeforePdf` in
`QuoteBuilderPage.tsx`, `tests/quote-pdf-tab.test.ts`). The client's document
downloads from the work order's Quote tab too (`QuotePdfButton` in `headTools`),
for anyone with `quotes` view, whatever the quote's status; unsaved edits are
saved first (`beforeStart`), and a failed save stops the download.

**No cost** (migration 0198, Elise 2026-12-03; `NO_COST_KEY` in shared `statusGates.ts`,
`tests/quote-path.test.ts`). A checkbox on the Finances card under Not fully paid. Ticked, the
Ops Completed gate asks for no payment (`technicianPaid`); everything else is still asked. 0198
gives the edit to the three dispatcher tiers, ATL, TL, AM and Admin only; 0199 adds OP Admin (who
still only reads Not fully paid). seed.ts carries the field — keep in step.

**No Charge** (migration 0228, Elise 2026-12-09; `NO_CHARGE_KEY` / `noChargeClientQuote` in shared
`statusGates.ts`, `noChargeTaskIds` in `services/statusGates.ts`, `tests/no-charge.test.ts`). A
checkbox on the Finances card under No cost: we do not charge the client. Ticked, **no status waits
for a quote**: `quoteFilledTaskIds` / `quoteGateMissingFor` / `opsPendingFor` count the quote as
there, submitted, corrected and not owed to the client (`quoteWaivedTaskIds`, the only
waiver since 2026-12-10), so Quote Ready asks only for the approved picture and Ops Completed nothing
of the quote (the visit, payment, photos and sign-off are still asked); the quote hold (M3) lets the
quote be emptied; the page's status-menu hints follow (`quoteWaived` in `WorkOrderDetailPage`).
Quote-due notices and the Late Quote sweep skip it. **The Client Quote field reads "No Charge"**:
ticking writes it in the same save (`updateWorkOrderFields` and bulk edit, logged `via:
'no_charge'`, not a background via, so the ClickUp sync sends it to ClickUp's Client Quote);
unticking empties it only while it still reads "No Charge"; a Client Quote set in the same save
wins; while ticked `setClientQuoteFromSend` writes nothing (Send to client, the UNTE path, entering
Ops Completed). 0228 gives the edit to ATL, TL, AM and Admin; every other role reads it. Not
covered: Add work order, the CSV import and the Pulse (Version 2). seed.ts carries the field — keep
in step.


**No incurred charges** (migration 0229, Elise 2026-12-09; `quote.no_incurred_charges`,
`NoIncurredChargesToggle` in `components/quote/QuoteTaxBar.tsx`,
`NO_INCURRED_CHARGES_TEXT` in `services/quotes.ts`, `tests/no-incurred-charges.test.ts`).
A tick at the end of the quote builder's Sales tax bar (its own bar when the
Comp carries no tax), editable while the Incurred part is (draft, round 1).
Ticked: `quoteProblems` asks nothing of Incurred (no tech report, no scope
line), the builder clears its lines (confirm first when it had some) and draws
"No Incurred Charges" in the card, and `updateQuote` writes the incurred
section with no lines whatever the body says. The client text keeps INCURRED
(or Day 0) with "No Incurred Charges" under it and no Total incurred; the
printed quote's Work performed reads the same. Carried on `Quote`, the PUT
body and the snapshot (so History and the audit row see it). Not the
work order's No Charge (0228), which waives the whole quote.

**Proposed work becomes incurred work** (Elise, 2026-12-09, no migration; shared
`quoteFold.ts` pure, `foldOptionIntoIncurred` / `optionToFold` in `services/quotes.ts`,
`tests/quote-fold.test.ts`). When a quote under the NTE (`unte`) is marked as correct, or the
client approves one, the option being done is MOVED into the Incurred section in the
decision's transaction, after the activity row kept the quote as decided (`transition`'s
`afterLog`): its lines (after Incurred's, on Day 1), its scope lines (`mergeScopeLines`:
before the closing "Clean the working area", no repeats), specs, note to customer and tech
report (`joinSectionText`); the option is then approved and soft-deleted (still
`approved_section_id`, still in History), the round's other options removed, and No incurred
charges unticked. The quote KEEPS its status (`approved` / `client_approved`), so the Ops
Completed gate is not held up. Under the NTE with several options holding work
(`optionHasContent`), Mark as correct needs `option_index` — the option's place in the round,
not its id, because the autosave rewrites the round's sections (400 `QUOTE_OPTION_REQUIRED`,
`QUOTE_CORRECT_OPTION_REQUIRED_TEXT`); the builder asks "Which option is being done?", the
Quotes list and Approvals answer with that sentence. **Add proposed work** (was Add additional
quote; `ADD_PROPOSED_WORK_LABEL`) is `startNewRound`, now also from `approved` on the `unte`
path (409 `QUOTE_NOT_DECIDED` for one waiting to be sent): a new empty option in the next
round, the quote back in draft to be submitted for correction again; the builder draws it in
the header and in the empty Proposed card. `quote.new_round` now follows `quoting` (open in
Done, BFI and Dispatcher Completed, closed from Ops Completed on). Quotes decided before
keep the old drawing (approved options as Day N inside Incurred).
**Updates of 2026-12-03, second batch** (Elise, no migration;
`tests/updates-2026-12-03-b.test.ts`). **From client folder:** an attachment of
kind `client` is copied into `SHAREPOINT_FROM_CLIENT_FOLDER` ("From client")
inside the work order's SharePoint folder (`attemptFile`), made with the first
such file; files copied before stay where they are. **Dates** read created,
received, due (`FIELD_SECTIONS`, the Add work order "when" section; that form
and a draft show Date Created read only, `components/DateCreatedField.tsx`: the
server stamps it). **Incoming
tables:** both draw `INCOMING_COLUMNS` (shared `unassigned.ts`) through
`components/IncomingCell.tsx`, after the WO #; FM is the Client field; the
queue's values ride on `intake_values` (acceptance rows, fields the viewer may
not see dropped), and "Fill before assigning" sits under the WO description. Its
Columns choice is its own (`theone.approvals.columns.intake`). **A check-in needs
the technician's name and phone** (`requireTech` in `services/visits.ts`, 400
`VISIT_TECH_REQUIRED`, whenever a visit leaves planned; afterwards corrected, not
emptied). **Overview › Job details** adds Trade and Last Update. **Profitability
exception** moved from the Finances card to a subsection of the Penalties card;
its two fields keep their Finances permission paths.

**CICO locks, several technicians, Cancelled, Rate changes** (migrations 0200 to
0202, Elise 2026-12-03; `tests/cico-locks.test.ts`). **Dispatchers** (the three OM
tiers; the rules are pure, in shared `visitStatus.ts`, read by `visits.ts` and the
CICO card): no check-out of a visit never checked in (409 `VISIT_NOT_CHECKED_IN`);
no other type once the check-in is approved, and no edit, status, location or
delete once the check-out is (409 `VISIT_LOCKED`); no check-in on a job already
completed while it sits in Done or later (409 `VISIT_JOB_COMPLETED`, Reopen
first). **Several technicians:** `wo_visit.extra_techs` (0200, `[{name, phone,
vendor_id}]`); `tech_name` / `tech_phone` stay the first one, which is what the
Tech Name mirror and the vendor matching read. **Cancelled** (0201): a status of
its own beside Cancelled / Postponed, Managers only, ClickUp's "canceled"; the
rejected acceptance and Cancel still go to Cancelled / Postponed. **Rate
changes** (0202): its own Approvals section (`approvals/rates`), first under All,
and a `rate_change_requested` notice to the TL, ATL and AM. **Move to Trash** on
the Incoming rows for `INCOMING_TRASH_ROLES` without the delete grant
(`assertAllIncoming`). **Drive tab:** with no SharePoint link, the line says why
and offers to make the folder; an import from ClickUp with no link makes it at once. **Hidden, not greyed** (Jack, 2026-12-27, no migration): on a checked-out visit a dispatcher sees no type or status list, pencil or trash can (`mayChange` in `CicoCard.tsx`), and on a completed job no **New visit** (`newVisitHidden` in shared `completedLock.ts`), only the sentence why. Managers see them all.

**An NTE request keeps its requester** (migration 0204, Elise 2026-12-03;
`refreshPaymentHold` in `services/approvals.ts`, `tests/nte-hold-keeps-requester.test.ts`).
An open `nte_override` that names a payment still waiting was rewritten by the
rule on every Cost change, losing `requested_by`, `reason` and
`payment_request_id` (so Approvals showed no name, and approving it no longer
approved the payment). The refresh now keeps them and moves only the figures;
0204 put them back on the open ones, from their `approval_task_updated` rows.

**Updates of 2026-12-04** (migration 0205, Elise; `tests/updates-2026-12-04.test.ts`).
**Notifications clear themselves:** `settleNotices` (`services/noticeSettle.ts`,
on the inbox and badge reads) marks read the notices whose subject is no longer
waiting (`STILL_WAITING`, one SQL test per kind; a new notice that asks for
something needs its row there) and Pulse pings whose clock is resolved;
`settled_at` = done once, so Mark unread sticks. Clicking a notice anywhere
marks it read (`useReadNotice`). **Internal messages** (`services/woMessages.ts`):
**Delete** (own, internal only) blanks `comment.body` and sets `deleted_at`; the
text and files are in the `message_deleted` row, which Logs and Admin › Audit
print; **React** (`comment_reaction`, one per person, `MESSAGE_REACTIONS`);
photos, videos and files ride in the message (`comment_file`, up to 10, posting
grant only, own upload ticket) and are NOT Drive files; a message with files
cannot become client-visible; the Client visible tab still uploads to Drive.
A query that reads `comment.body` must allow '' . **Due date** reads Yesterday /
Today / Tomorrow (`nearDayWord`) on the work order, the list and Incoming.
**Material ETA** = the `Parts Arrival Date` field, on the Parts tab, editable by
the dispatchers. **POP QTY** is 1 to 9 (`POP_QTY_MAX`), asked of changed requests
only. **Problem Type Other** asks "What is the problem?" on Add work order
(`applyProblemTypeRule`). **Dispatchers** never untick Is Recall
(`mayClearRecall`, 403 `RECALL_CLEAR_FORBIDDEN`) nor edit the Sign-Off Link.
**Payment boxes** take digits only. **AF, TPM, EDS** (and RF) are
`CLOSED_ENTITIES`: never offered in a picker, and `adoptClientsFromRecords` no
longer makes clients from their old work orders; 0205 removes the client cards
that were only theirs. Their work orders, invoices and payments are untouched.

**Eastern time everywhere** (migration 0207, Elise 2026-12-04;
`packages/shared/src/easternTime.ts`, `tests/eastern-time.test.ts`). OBI's one
time zone is `America/New_York`, whatever the computer is set to; every
"Chicago" / "CT" in the paragraphs above now reads Eastern, with the same clock
figures (business hours 8 to 18, on call 12 AM to 3 PM, email schedules). A stored
time with no zone is an Eastern clock reading, one with a zone is that moment:
read both with `easternDate`, never `new Date`, print with `timeZone:
OBI_TIME_ZONE`, fill and read datetime boxes with `easternInput` /
`fromEasternInput`, take "today" from `easternDay()`. 0207 also sets the
database's own time zone, so `CURRENT_DATE` is the Eastern day. Two exceptions:
the email intake reads a store's own clock by its state, and a day with no time
still goes to ClickUp as midnight Central (another moment would resend every
date). The ClickUp sync and monitor wait until 0207 has run.

**The Dashboard for everyone** (migration 0206, Elise 2026-12-04; shared `mainDashboard.ts`,
`dashboardView.ts`, `dashboardStack.ts`, `relativeDates.ts`, all pure;
`tests/main-dashboard.test.ts`). Replaces what 0042 / 0050 and "Version 2" say where they
clash. The section left `VERSION_TWO_SECTIONS` and is the first tab. **Who opens what:** 0206
gives every role `dashboard` view and `dashboard/boards/main`, nothing else; role `admin` every
board we ship (super admins all; AI usage theirs alone). **Main Dashboard** is a shipped board
(`system_key = 'main'`), the team's ClickUp cards on OBI's fields; KpiRow and the old personal
cards are gone (0206 turned those cards into the person's view). **My view:** each person hides,
changes, adds and moves cards and keeps their filters and period, on any board they do not own:
user_pref `dashboard.view.<ref>`, merged over the shared cards by `applyDashboardView` in the
browser AND in `readDashboardData` (each card checked by `configSchema`,
`services/dashboardConfig.ts`); not audited. A super admin's **Everyone's view** edits the
shared cards. **Building** needs only `dashboard` view; **sharing** needs create. Other people's
private boards are listed to nobody. **Card kind `stacked`** (columns split by `stack_field`,
`average_line`; 8 parts + the rest, one colour per value across a board, `stackSlots`); a new
field a card reads must join `widgetNamedFields`. **Dates that move:** a date filter takes
`today±n` or `month±n` (first day of a month), on the Eastern day, offered by the filter menu
everywhere. A card's click carries the board's filters and period to the list.

**SharePoint retries every 10 minutes** (Elise, 2026-12-04, no migration): an
approved file is copied as it is approved; `sweepSharePoint` (missed and failed
files and folders) has its own cron, `/api/webhooks/sharepoint-run`, instead of
riding the hourly client-updates one; `MAX_ATTEMPTS` 36. A cron run leaves files
approved in the last 5 minutes to their own copy, so none is uploaded twice.

**OBI updates** (migration 0209, Elise 2026-12-04; shared `appUpdates.ts`,
`services/appUpdates.ts`, `routes/appUpdates.ts`, `components/AppUpdates.tsx`,
`pages/admin/AppUpdatesCard.tsx`, `scripts/post-update.mts`,
`tests/app-updates.test.ts`). What changed, told to users: the **What's new in
OBI** popup (`AppShell`, every page; only OK closes it, several at once) and
Notifications › **OBI updates** (`?view=updates`), its own table `app_update`,
not `app_notice` rows, so it is never pruned and new people can read it.
`roles` empty = everyone, else those roles and super admins. No popup past 30
days, for an update older than the account, while viewing as, or during the
guided tour. Super admins post / edit / remove in Admin › Settings. **After a
release, ask Elise before posting one** (never post without a yes), once it is
live: `npx tsx scripts/post-update.mts --prod --by <email> --file update.json`
(`--yes` posts; it rings `live_change`, so open screens show it in seconds).

**The on-call sheet is read as a connected Google account** (Elise, 2026-12-04, no
migration; `services/onCallGoogle.ts`, `tests/on-call.test.ts`). **Connect Google
account** on Admin › Settings › On call (`POST|DELETE /admin/on-call/google`,
`admin/settings` edit, never while viewing as) uses the Sign in with Google client
(`GOOGLE_AUTH_*`, the OBI-Locations project, where the Google Sheets API is on) and
its callback: `/auth/google/callback` sees the signed state (`for: 'on_call'`) and
hands over to `GET /admin/on-call/google/callback`. Scope `spreadsheets.readonly`;
the sealed refresh token is the `on_call_setting` row `google`, not connected once
the client id changes. It comes first; the service account (0155) is the fallback.
**The
shift's hours and the sheet's dates are Lebanon time** (`ON_CALL_TIME_ZONE`, same
day), the one exception to Eastern everywhere.
**Night Manager** matches a TL or ATL first, else an AM or Admin (same day).

**Teams messages; the check-in note** (migrations 0210 + 0212, Elise 2026-12-04;
shared `teams.ts`, `lib/teamsApi.ts`, `services/teams.ts`, `routes/teams.ts`,
`pages/admin/TeamsPanel.tsx`,
`tests/teams-messages.test.ts`). A new check-in needs a note
(`wo_visit.checkin_note`, 400 `VISIT_NOTE_REQUIRED`), like a check-out. Every
check-in / check-out, or the REQUEST for one as it is sent (approving posts
nothing more), goes to Teams: "<Client WO #> - CI - Comp - Client" /
"… - CO - Quote - …", an empty line, the note (`cicoTeamsText`). **Which group**
(`teamsGroupsFor`): on, ticks the event, its Comp and its hours (LEBANON time,
16 to 1 runs past midnight) match. A group with `people` is a test group: while
on it takes those people's messages alone and nobody else's (set in SQL; 0212
did Elise and Jordan). **It leaves from the person's own Teams account**: the
refresh token of their Microsoft sign-in to OBI is kept sealed in
`teams_connection` (`connectTeamsAtSignIn`; key from the Entra secret) and
redeemed for `ChatMessage.Send`, which IT approved on that app registration;
the sign-in itself asks nothing new. Google / password sign-ins connect nobody.
Nobody turns their own off (Elise; the `paused` column is unread). Viewing as someone posts from the REAL user. `postVisitToTeams` runs
after the save, never throws, never retries; not connected = nothing posted,
said only in the panel's log (`teams_message`).
Group chats only, no channels. A new message type = a `TEAMS_EVENTS` entry and
its call. **The CICO groups** (migration 0251, Elise 2026-12-20): the message is
`cicoTeamsHtml` — "<Task name> - Comp - Client - CI" / "… - CO - Quote" in bold,
then "Tech name - Tech number" (the visit's), an empty line, the note. A group
may name a **TL** and / or **ATL** (`teams_group.tl` / `atl`, display names,
pickers on the panel listing active `tl` / `atl` people; `seatHolds` reads the
work order's TL / ATL seat, a first name alone matching the full name); such a
group takes those work orders ALONE in its hours — matching groups that name
nobody are dropped (`teamsGroupsFor`). 0251 ships three groups, all OFF: CICO ·
working hours (16 → 1), CICO · Gloria & Sammy (16 → 1, TL Gloria + ATL Sammy),
CICO · after hours (1 → 16). **NTE increase requests** (migration 0252, same
day; `nteTeamsText` / `nteTeamsHtml` / `quoteTextBody` in shared `teams.ts`,
`postNteIncreaseToTeams`, called at the end of `requestNteIncrease` in
`woRecord.ts`): the third event, `nte_increase`, posted as the request is sent
(deciding posts nothing) from the account of whoever clicked Request NTE
increase: "Client - Store - City - State", "<Task name> - Trade", the quote's
text as on the quote page (`summary.pinned ?? auto`) without its own header
block (up to its first empty line), an empty line, "<Task name> - <Total Cost>"
(the quote's, "TBD", or "Total Cost not filled"); runs of spaces go as
`&nbsp;`. 0252 adds the team's group "NTE increase" (all companies, all day,
off; an existing row for that chat only gains the tick). The posting core is
`postToGroups` (routing, the real sender, the log); a new event calls it.
Since 2026-12-23 (Elise) **Request increase on site** posts it: `submitQuote`
calls `postNteIncreaseToTeams` when the path is `ios` (Request NTE increase had
left the screen on 2026-12-03, so nothing was ever posted); a refusal rides on
`Quote.teams_note`, which the builder prints.
**The manager's answer on that message** (migration 0272, Elise 2026-12-27; `nteMessagesToAnswer` / `answerNteInTeams` in
`services/teams.ts`, `reactInTeams` / `replyInTeams` in `lib/teamsApi.ts`, `tests/teams-messages.test.ts`).
`teams_message` keeps the `chat_id` and `message_id` Teams gives (from 0272 on), so Mark as correct puts a thumbs up and
Send back to dispatcher an X on the very message, from the deciding manager's own account, and the note is a reply quoting it
(ChatMessage.Send covers all three; nothing is ever read). The message is found BEFORE the decision (sending back clears
`submitted_at`): the newest per group posted by the submission being decided, or, for a quote unlocked and corrected from
draft above the NTE, its last unanswered ask. A request typed by hand in Teams gets nothing, on purpose. **Mark as correct
takes an optional note on an NTE increase** (`ios` only: builder, Quotes list, Approvals): the dispatcher's notice, an
internal comment "Quote marked as correct — …", the Teams reply. The reaction and the reply
each have their own switch, drawn inside the Microsoft Teams panel (`teams_nte_reaction`, `teams_nte_reply`, `part_of: 'teams'`,
`default_on: false`, no migration), on top of the Teams one; message ids are kept whatever they say. A Teams refusal never
undoes the decision; it rides on `teams_note` and is kept in `teams_message.decision_error`.

**Payment requests from Teams** (migration 0275, Elise 2026-12-27; `packages/shared/src/teamsPayments.ts`
pure, `lib/teamsRead.ts`, `services/teamsPayments.ts`, `pages/admin/TeamsPaymentsPanel.tsx`,
`tests/teams-payments.test.ts`). Payments are requested through the PPR link (Yoda), which posts
"PPR: name / phone / method / details / <client WO#>-<client>-<purpose> / $amount // note" in the
Seamless Teams group. Switch `teams_payments` (own row, `default_on: false`). The minute cron
`email-intake-run` runs `runTeamsPayments` (lease; `teams_payment_setting`: the ONE chat, `started_at` =
the switch's `on_since` at the first run, `read_up_to`): one Graph read of the messages whose
lastModifiedDateTime moved (a reaction moves it) with 2 minutes of overlap. Polling, not Graph change
notifications, on purpose: those expire every 3 days and Microsoft does not say reactions raise one.
Credentials `TEAMS_CHECK_TENANT_ID / CLIENT_ID / CLIENT_SECRET` (the "VR payments" app, application
permission Chat.Read.All, which reaches EVERY chat: `teamsRead.ts` builds one address only and never
writes). One `teams_payment` row per message, never the text, the phone or the bank numbers
(`maskNumbers` on the note). Status = the LAST meaningful reaction, the sender's own ignored
(`teamsPaymentStatus`): thumbs up approved · stop sign / X refused · clocks pending · none requested; a
note "Paid by… / Ordered by…" = `paid_outside`. Work order: `referenceNumbers` (longest cut first, never
one that leaves digits behind) against `ext_name` / `wo_number`; none or several = `problem`, listed in the
panel and looked for again for 14 days. `linkPaid` (each run, and right after `fileClickUpPayment`) ties
the payment ClickUp filed to its request (`requestForPayment`: same reference, or same amount and
kind), so the work order draws one line. Drawn by `PaymentsTable` and `PayablesCard` from
`PaymentRequestsResponse.teams` (empty while the switch is off), with **Not in the cost yet**
(`notInCostYet`) and AP's **Already in the cost** (`PATCH /teams-payments/:id`, `payments/process` edit).
For information: it never writes `payment_request`, the Cost or the queue. Audit `teams_payment`,
`teams_payment_in_cost`, signed "Teams payments".

**BFI and Dispatcher Completed** (migration 0213, Elise 2026-12-07;
`BFI_STATUS_NAME` / `DISPATCHER_COMPLETED_STATUS_NAME` / `isPreOpsStatus` /
`dispatcherCompletedReady` in shared `statusGates.ts`, `services/opsAuto.ts`,
`tests/bfi-dispatcher-completed.test.ts`, `tests/quote-decline-kind.test.ts`).
Two statuses between Done and Ops Completed (positions 16, 17; Ops Completed
and after moved down two — seed.ts in step), Done phase, `done` group,
**Managers only**, not billable (`invoiceAllowedForStatus`, the Ready lane),
the quote still open there (`allowedWoActions`, not `isOpsOrLaterStatus`);
ClickUp shows both as done/incurred. **The client's decline has three kinds**
(`QUOTE_DECLINE_KINDS`: `bfi`, `sent_as_quote`, `challenged` — "BFI", "Send as
quote", "Quote challenged"; 0213 widens the CHECK): BFI moves the work order to
**BFI** (from Waiting for Quote … Approved, or Done), the other two to Waiting
for Quote; in every case the quote is recorded `client_declined` and then
returned to **draft** (`quote_returned_to_dispatcher`, rev + 1, the round
unlocked, a BFI one without its proposed options) for the dispatcher to edit
and submit for correction; Restore removed options works on that draft. A BFI
quote (`client_decline_kind = 'bfi'`, cleared by Send) is always path `unte`
(`livePath`): Approvals › Quote check, never sent, Mark as correct is its last
step. **BFI → Ops Completed** asks what Done does minus the payment
(`technicianPaid`: Bill For Incurred ticked passes) and the after photo (the
BFI proof: before + sign-off). **The automatic mover** (`autoFinishedStatus`,
source `ops_auto`, signed "Ops completed"; after submit / approve / retract /
reject, on entering Done or BFI, every minute): Done or BFI → Ops Completed when
nothing is missing; → **Dispatcher Completed** when only the correction is
missing and the quote is pending correction / approval, or (Elise, 2026-12-27)
when only the client's approval of a corrected quote is missing
(`quote_client_approved`; a client decline puts it back to Done, or to BFI when
declined as BFI); Dispatcher Completed →
Ops Completed on the correction, or back to Done / BFI (the status it entered
from) when the quote is back in draft. A move a PERSON made out of a status is
never undone by the mover (`personLeft`; automatic and quote moves don't count),
except in BFI (Elise, 2026-12-16): a job in BFI moves on once ready, whatever
status it was in before and whoever moved it there.
**The BFI status is enough** (Elise, 2026-12-09, no migration; `isBfiJob` in
shared `statusGates.ts`): `opsPendingFor` treats a work order as BFI when the
Bill For Incurred box is ticked, OR it sits in BFI, OR it sits in Dispatcher
Completed having entered it from BFI — a manager who picks BFI by hand leaves
the box unticked, and the job was being asked for a J payment and an after photo.
**No work order keeps the Done exemption** (migration 0226, Elise 2026-12-09):
0226 clears `task.done_before_ops` everywhere, so the work orders 0194 left in
Done show the "Pending…" line, are moved to Dispatcher Completed / Ops Completed
by the mover, and are billed from Ops Completed like the rest. The column, its
trigger and the readers stay; nothing sets the mark again.
**BFI can be requested** (migration 0227, Elise 2026-12-09): BFI left
`REQUEST_HIDDEN_STATUS_NAMES` and 0227 unticks its Managers only flag, so the
dispatchers see it in the status menu and request it like any status (a
manager approves). Dispatcher Completed stays Managers only.
**A BFI job's quote is corrected, never decided by the client** (Elise,
2026-12-14, no migration; `quoteCorrectedForBfi` / `dispatcherCompletedReady(…,
bfi)` in shared `statusGates.ts`, `QUOTE_BFI_*` in shared `quotePath.ts`,
`lib/bfiJobSql.ts`, `tests/bfi-quote-correction.test.ts`). Every BFI job
(`isBfiJob`: the box, the BFI status, or Dispatcher Completed from BFI; in SQL
`bfiJobSql`, `QuoteRow.wo_bfi`, `Quote.bfi_job` / `QuoteListItem.bfi_job`) takes
path `unte` whatever its amount or what was stored, not only a BFI decline. Ops
Completed never asks the client's approval of one, and a quote SENT before the
job became BFI is not corrected: **Mark as correct** takes it from sent too
(`sent_by` / `sent_at` cleared), and on a BFI job it takes the round's proposed
options off as a BFI decline does (`removeProposedForBfi`, no option picker, no
fold). It reads **Pending BFI correction** (pending, or sent) then **BFI
corrected**, the pipeline stops there, Send to client is refused (409
`QUOTE_BFI_NOT_SENT`) and not drawn, Add proposed work is not drawn, and a sent
one counts in the Approvals badge and opens in Quote check. **Take back to
edit** on a BFI job is any dispatcher's (quotes edit, not only the submitter),
from pending correction / approval, corrected or sent (rev + 1 and Quote Check
unticked once it had been corrected); a manager's Send back to dispatcher also
takes a sent BFI quote. A sent BFI quote with only the correction missing
moves the job to Dispatcher Completed. No after photo: before + sign-off, as
before.
**Entering BFI ticks Bill For Incurred** (Elise, 2026-12-14, no migration;
`services/bfiTick.ts`, `tests/bfi-quote-correction.test.ts`): after any move
into the BFI status commits (`changeStatus`, so a person's move, an approved
request, the client's BFI decline and the automatic moves; and bulk edit), the
box is ticked through `updateWorkOrderFields` as whoever moved it, before the
automations run. Leaving BFI never unticks it; a ticked box is left alone. Migration 0238 ticked it on the work orders already in BFI (signed "BFI status",
`via: 'bfi_status'`, so ClickUp gets it too).

**On call: 11:55 PM to 3 PM, weekends Friday to Monday** (migration 0214, Elise
2026-12-07; `onCallShiftSpan` / `start_minute` in shared `onCall.ts`,
`tests/on-call.test.ts`). The calendar's date D runs D 11:55 PM → D+1 3 PM
Lebanon time by default (`start_minute`, picked to 5 minutes in Admin ›
Settings › On call). A person on Saturday or Sunday is on from Friday's start to
Monday's end, one shift named by its Saturday (so a press holds all weekend);
Friday's own person keeps Friday night too. 0214 moves the saved setting only
while it holds the old 12 AM → 3 PM.

**Super admins see every approval; the Approvals section "Waiting for
correction"** (migrations 0215 + 0219, Elise 2026-12-08;
`tests/super-admin-approvals.test.ts`). The work-order STATUS is **Quote
Ready** — never rename it. 0215 renamed the status to Waiting for Correction
by mistake; Elise had asked for the Approvals SECTION (`quotes_off_site`:
above the NTE, nobody on site) to read **Waiting for correction**
(`SECTION_LABEL` in `ApprovalsPage.tsx`, was "Quote ready"). 0219 puts the
status name back and undoes 0215's rewrites of saved filters, cards, rules
and open requests; the code, seed data and status maps say Quote Ready
again. The Approvals page's "on the job" filter
(0144) no longer applies to super admins (`seesAllApprovals` in `woScope.ts`,
used by `onTheJobSql` and the `assignedOnly` queues and badge); their
notifications are unchanged.

**A dragged status order keeps every status in its place** (Elise, 2026-12-20, no migration; `completeGroupOrder` in shared `groupOrder.ts`, `pickedGroupRankSql` / `statusesInUsualOrder` in `services/workOrders.ts`, `tests/group-order-gaps.test.ts`). A person's dragged order holds only the groups that had work orders at the time; grouped by Status, every status it does not name is now put in its agreed place (`STATUS_GROUPING_ORDER`, then the rest by position) next to its nearest neighbour the order holds, so it no longer drops to the bottom when it fills. The list, the group counts and the Margin % sort all read it. Other groupings are unchanged.

**A manager's change to a dispatcher's quote; Fexa and Woven** (migration 0247, Elise 2026-12-20; `services/quoteEditNotices.ts`, `QUOTE_EDITED_NOTICE_KIND` in shared `notices.ts`, `tests/updates-2026-12-20.test.ts`). When `updateQuote` saves a change (the snapshot differs) by someone who is not a dispatcher, after the commit `notifyQuoteEdited` raises a `quote_edited` notice ("Jordan changed your quote on WO-12", link `?tab=quotes`) for the quote's `created_by` / `submitted_by` when they are dispatchers, minus the editor; one per manager per quote per 30 minutes (dedupe key, the builder autosaves); in `NOTICE_KINDS_ALWAYS_SHOWN`. Never throws. **Approved or rejected** (same day): Mark as correct (`approveQuote`) and Send back to dispatcher (`rejectQuote`) raise a `quote_decided` notice ("Jordan approved / rejected your quote on WO-12", the rejection's note as the body) for the same dispatchers, read by `quoteDispatcherMakers` BEFORE the transition (a rejection clears `submitted_by`); always shown, a dispatcher pop-up type (`POPUP_KIND_NEEDS`). Status change decisions already told the requester (`request_decided`, 2026-11-14). **Fexa** and **Woven** join Client Portal Type (0247 appends them; seed.ts in step), the client record's Portal type (`CLIENT_PORTAL_TYPES`) and the check-in portal suggestions.

**Visit requests in Approvals** (Elise, 2026-12-22, no migration; `visitOf` / `permSection` / `VisitBadge` / `VisitStamps` / `VisitSummary` in `ApprovalsPage.tsx`, `.apq-vr-*` in `styles/approvals.css`). The check-in / check-out requests (0157: `status_change` tasks carrying `detail.visit`) have their own section, **Visit requests**, after Status changes, which no longer lists them; it answers to the Status change grant (`approvals/status` view / approve — `permSection` maps it), so nobody gained or lost a request. Each row draws the request as a badge (Check in · accent; Check out · Completed ok, Quote accent outline, Return / Parts warn), Visit N · type and how long it has waited, the technician (name, phone as a `tel:` link, check-in method), Time on site (In → Out; a stamp the request ASKS for is dashed, an existing one solid; duration on site), the status effect, and the check-out note; a strip above counts check-ins, check-outs, on hold and the oldest wait. The rows carry `ApprovalListItem.visit_now` (`listApprovalTasks` LEFT JOINs `wo_visit` by `detail.visit.visit_id`: tech, phone, method, status, stamps). Approve / Hold / Reject and My requests are unchanged; the dialogs name the visit.

**Site history** (Elise, 2026-12-27, no migration; shared `siteHistory.ts`
pure, `services/siteHistory.ts`, `GET /work-orders/:id/site-history`,
`components/wo/SiteHistoryCard.tsx`, `tests/site-history.test.ts`). The last card
on Overview, under Assignment history (it was a tab for an hour;
`work_orders/tabs/site-history` view shows it, `?tab=site-history` scrolls to
it): every other work order at the
same site, any dispatcher's, with NTE / quote / cost by the viewer's field
rights. Same site = same client, street number + street name (normalized) and
5-digit ZIP; two different suites differ, a missing one matches; never the
Store. **View only:** `resolveTaskId` lets a GET through for a work order
outside "Only theirs" when one of the person's own jobs is at its site
(`mayReadSameSite`; never for By entity, Only their clients or a site list) and
makes that request's actor view only (`perms.view_only`, `role` null,
`viewOnlyTaskId` ORed into `woScopeSql`); the actor is one object per request
(`actingPrincipalFromRequest`), so a GET must resolve the work order before it
reads. Writes keep the 403. `WorkOrderDetail.view_only` wraps the page in
`<ViewOnly>` (AuthProvider), which turns every right but view off below it; a
new button on the work order that asks no permission must ask `useViewOnly()`.

**The open status request beside the Status pill** (Elise, 2026-12-08, no migration; shared `listStatusRequest.ts` pure, `openStatusRequestsByTask` in `services/workOrders.ts`, `tests/list-status-request.test.ts`). Every Work Orders list row (and every list on the same table: Due Today, Escalation Tracker, Incoming › Unassigned) carries `status_request` — the OPEN `status_change` approval task, one query per page like the Clock column; a decided one waiting for its acknowledgement stays on the header only. The Status cell draws a dashed chip after the pill (`.wo-req`, amber = waiting, grey `.is-hold` = on hold since 0123): "→ Assessment Sched", "→ On Site (Job) · check-in", "→ Waiting for Quote · on hold"; its title says who asked and when, and a click opens the work order (its header decides). Grouped, each heading adds "N requests waiting" / "N on hold" for its rows on the page (`groupRequestCounts`). No new permission: whoever sees the row sees the chip.

**Each finished status under one tab** (Elise, 2026-12-18, no migration; `STATUS_FILTER_GROUP` in shared `statusGates.ts`, the `compileRule` wrapper in `woFields.ts`, `tests/closed-tab-statuses.test.ts`). A `status_group` rule `eq` / `in` (the Work Orders tabs, saved views, dashboard cards) files Ops Completed, Ready to Invoice and Invoiced under Closed and Invoiced Not Paid under Done, by status name, and never under their stored group (so Done no longer lists the first three, Active no longer lists Invoiced Not Paid, and the dashboards' open-work cards leave it out). The stored group is unchanged (gates and money rules read it); `not_in` reads the stored group (the Sales board's `not_in closed` still means not cancelled).

**Approving only on their own work orders** (Elise, 2026-12-29, no migration; `approvesWhenAssigned` / `ASSIGNED_APPROVAL_GRANTS` / `mayOpenApprovals` in shared `permissions.ts`, `APPROVER_SEAT_KEYS` in shared `notices.ts`, `services/assignedApprovals.ts`, `tests/approve-when-assigned.test.ts`). Under every kind of approval in Roles and Adjust (all but new work orders) sits the tick **Only on work orders they are assigned to** (`approvals/<kind>/assigned` approve, read at its exact path): instead of Approve, it lets the person decide that kind only where their name is in a people field other than Support Trainee, never on a request of their own. No role has it until an admin ticks it. The services were not taught a second kind of approver: `approverOnJob(actor, taskId, section, makerId)` returns the actor with that ONE approve grant added for that one call, so the amount tiers, Zelle / Cash App, over-the-NTE and over-the-quote role rules still apply (a dispatcher's payment ticks need the role in Admin › Settings › Approval tiers). A new decision route must go through it. Lists mark such rows `can_decide` (`markAssigned`), the detail carries `assigned_approvals` (the header chip), the tick opens the Approvals page (`can('approvals','view')` in `AuthProvider`) and shows only those rows of a kind they have no View on; badge, reminders and the request notices follow (`assignedApproversOf`).

**Every filter can be searched** (Elise, 2026-12-09, no migration; `components/ui/SearchSelect.tsx`, `.ssel*` in `styles/forms.css`). A filter's dropdown is `SearchSelect`, a drop-in for `<select>`: same props and `<option>` / `<optgroup>` children, `onChange` gets `{target: {value}}`, a search box at the top of a fixed panel (↑ / ↓, Enter, Escape; a key typed on the closed button starts the search), the wrapper `display: contents` so toolbar rules on `.fld` still size the button. Used by the filter bars of Vendors (and its advanced filter rules), Sites, Assets, Clients, Prices, Approvals / Incoming, Admin › Audit, the dashboard's filter bar, and a filter rule's value (Work Orders, Client Updates, a dashboard card), "This date:" included; the Work Orders quick-filter chips and "is any of" lists now always show their search box (was past 8 values), and the technician map's Trade list has a search box. A new filter dropdown should be a `SearchSelect`.

**Date received is the day of Date-Time Received** (migration 0220, Elise 2026-12-08; `tests/received-day.test.ts`). The received moment lives in ONE place, the `Date-Time Received` field; `task.date_received` (the "Date received" column dashboards, their period, sorts and filters read) is kept by the database: the trigger `task_received_day` (BEFORE INSERT / UPDATE OF fields, date_received) sets it to the field's day in Eastern time (`obi_received_day`: a stamp with a zone converted, a wall time or a bare date its own day, an unreadable value NULL), clears it when the field is cleared, and leaves it as written only while the field is empty (an Ecotrak work order nobody filled in). Before it the CSV import left the column empty (479 work orders: the OBI card read 48 for 30 November, not 82), a "…Z" field read on a GMT session gave the UTC day, and the Ecotrak refresh wrote Ecotrak's day over the field's. Bulk edit of "Date received" now writes the field (`receivedDayAsField` in `routes/workOrders.ts`, gated as the field); the Ecotrak refresh logs its day only while the field is empty. 0220 filled only the live work orders whose field says 30 November 2026; every other one takes its day the next time it is saved. "Import from ClickUp" already takes ClickUp's Date-Time Received (`fromCuDate`, Eastern; all 26 on production matched on 2026-12-08).

**Hide cancelled on every dashboard** (Elise, 2026-12-08, no migration; `pageFiltersToSet(filters, withoutStatuses)` / `CANCELLED_STATUS_FALLBACK` in shared `dashboards.ts`, `DashboardView.show_cancelled` in `dashboardView.ts`, `tests/dashboard-hide-cancelled.test.ts`). The board's filter bar has a **Hide cancelled** tick, on by default: every card (and the list a card opens) ANDs `status not_in` the statuses named Cancel… (`isCancelStatusName` over the live status options, else the fallback pair). Unticking it is remembered in the person's own view of that board (user_pref `dashboard.view.<ref>`, `show_cancelled: true`); Reset my view turns it back on. Counts only, never scope.

**Dashboards like Power BI** (migration 0230, Elise 2026-12-10; shared `dashboardInsight.ts` pure, `services/dashboardEmails.ts`, `lib/dashboardEmail.ts`, `tests/dashboard-powerbi.test.ts`). **Filters:** the board's filter bar is the Work Orders `QuickFilter` chips (one value = is, several = is any of; `PageFilter.value` is a string or a list, `pageFilterValues`), plus AM, Status, Priority, State and City; periods add **Last 7 days** and **Pick dates** (`custom` with `from` / `to`); **Copy link** carries the filters and period (`?board=&f=&p=`, applied to the opener's own view once). **Click a chart:** one click on a bar, slice, point, table row or matrix cell filters every OTHER card (`cross` on `/dashboards/:id/data`, `toggleSelection` / `selectionFilterSet`; Ctrl / Cmd adds a part; a chip says what and clears it), a double click opens the list, a middle click opens it in a new tab; cards over other records than work orders only drill. **New cards:** `matrix` (rows by a field or a date × `column_field`, one GROUPING SETS query with each row's and column's own total, `foldMatrix`, heat scale), `combo` (bars + a line, `config.second` = a second measure on its own axis), measures `percent` (share of the card's work orders matching `part_filters`) and `ratio` (`value_field` total ÷ `per_field` total, `as_percent`), stacked `stack_mode: 'grouped'` (side by side), `sort: 'name'`; every catalogue field can cut a card (city, state, numbers), picked from a searchable list grouped by section. 0230 widens `dashboard_widget_kind_check` — keep it, `WIDGET_KINDS` and the test in step. **Figures:** `compare` reads the same figure over `previousPeriod` (`prev_from` / `prev_to`), ▲ / ▼ in green / red by `good` (up / down / neutral); `alert_above` / `alert_below` paint the figure. **Sizes:** a card's `config.height` normal (scrolls inside at 340px, the default) / tall (620px) / fit (grows); the card's ⋯ menu sets width and height and **Duplicate**s it (both through the ordinary card save, so a shared card changes only the person's view unless they edit everyone's). **Download** (Numbers CSV, `widgetCsv`; Picture PNG, html-to-image) is drawn for super admins only and `POST /dashboards/:id/exported` refuses anyone else (403) and logs `dashboard_card_exported` (entity `export`). **Email…** (`dashboard` create): `dashboard_email` rows (recipients ≤ 25, subject, the Client Updates schedule shape, Eastern), `GET|POST /dashboards/:id/emails`, `PATCH|DELETE /dashboard-emails/:id`, `POST …/send`; the email is the board AS ITS MAKER SEES IT (their view of the cards, filters, period, scope; a disabled maker sends nothing), rendered by `renderDashboardEmail` with a link `/dashboard?board=<id>`, sent by the hourly client-updates cron (`runDueDashboardEmails`, rows claimed by moving `next_run_at`); only the maker or a super admin changes one. Audit `dashboard_email_created|updated|deleted`, `dashboard_emailed`, `dashboard_email_failed` (entity `dashboard`).

**Updates of 2026-12-10** (migrations 0231 + 0232, Elise; `tests/updates-2026-12-10.test.ts`).
**Invoiced Not Paid asks nothing** (Elise, 2026-12-27; from 2026-12-10 it asked for a reason, which
Logs still prints as `after.reason`): the reason belongs to the Not Fully Paid tick, whose required
Invoices Not Paid Comment goes to ClickUp with it.
**The quote clock** starts only from a check-out marked **Quote** (next section but one: rewritten 2026-12-27). **OT in the summary:**
`summaryLineLabel` ends an overtime Labor line with " OT". **Quote Ready is Pending** (0231,
seed's `PENDING_STATUSES` in step; `task.status_group` follows). **No From client for
dispatchers:** `mayAddFromClient` (shared `attachments.ts`) — 403 on an upload of kind client /
`from_client` and on approving a file into From client; the Drive tab hides the button and the
column's drop target, the viewer the option, and Add work order uploads a dispatcher's files as
ordinary pending ones. **Pictures on drafts** (0232 `intake_draft_file`, `services/intakeFiles.ts`,
`components/DraftFiles.tsx`): direct upload under `intake-drafts/<id>/` (`startDraftFileUpload` /
`claimDraftFile`, ticket signed `draft:<id>`), 10 per draft, logged
`intake_draft_file_added|removed`; Submit files each as From client, approved, C1…
(`fileDraftFilesOnTask`, `files_failed` on the reply); Save as draft on Add work order now
carries the chosen files. **Two decimals:** `numericInputValue` caps every box at 2 decimals,
`coerceValue` stores numbers through `twoDecimals`, number fields display at most 2.
**Every other box too** (Elise, 2026-12-21; `round2` in `apps/api/src/validation.ts`,
`tests/two-decimals-everywhere.test.ts`): Prices, Contracts, Purchasing, Maintenance, Vendors (record,
portal, consumables, credit notes), the PM NTE, Total Cost, NTE increase, rate change, approval tiers,
the quote send limit, the PO limit, site area and dashboard targets run `numericInputValue`, and their
route schemas end in `.transform(round2)` (sent with more decimals = rounded, not refused). Tax-rate
percentages (line Tax %, sales tax %, Admin tax rates) keep more on purpose: 8.875% is a real rate.
**Back to the list where it was left:** `lib/listPosition.ts` keeps the Work Orders page,
page size and scroll per view + query string (sessionStorage) and restores them on mount.

**The quote clock starts only at Check out - Quote** (Elise, 2026-12-27, no migration; `services/quoteClock.ts`, `QUOTE_CLOCK_STOP_ACTIONS` in shared `lateQuote.ts`, `tests/quote-clock.test.ts`). One clock (`quoteClockStartSql`) for the Quote Due Date, the "Quote due" notices, the automatic Late Quote and the Pulse's `quote_owed`; the older paragraphs that count from entering Waiting for Quote (0144, 0153), or from Done (2026-12-03), no longer hold. It runs while the LATEST check-out on the work order (any visit type) is marked Quote; a later Return / Completed / Parts check-out ends it, a status change never starts it, and a visit with no outcome (before 0157) starts nothing. It stops for good once the quote is submitted, corrected or sent since that visit's check-in — a quote sent back, taken back or declined gets no new 48 hours until the next Check out - Quote. `transition` in `quotes.ts` then clears the Quote Due Date (`refreshQuoteDue`, `via: 'quote_clock'`). Notices and Late Quote are raised only in a status that still owes a quote (`isQuoteOwed`), never with No charge ticked. Dates stamped before: `scripts/quote-due-refresh-once.mts` (lists; `--yes` writes, `via: 'migration'`).

**OP Admin sends quotes; managers unlock them** (Elise, 2026-12-10, no migration; `QUOTE_SEND_ROLES` / `maySendQuoteByRole` / `mayUnlockQuote` / `QUOTE_UNLOCKABLE_STATUSES` in shared `quoteSubmit.ts`, `canSendQuote` / `unlockQuote` in `services/quotes.ts`, `tests/quote-oa-send-unlock.test.ts`). **Send to client** asks `canSendQuote` = `maySendQuote`: roles `oa`, `atl`, `tl`, `am`, `admin` or a super admin (code, not a Roles row; Elise 2026-12-11: OA, TL, ATL and above; anyone else 403 `QUOTE_SEND_ONLY_OA`, the builder, Quotes list and Approvals draw it locked or not at all for them); a manager still marks the quote as correct first (409 `QUOTE_NOT_CORRECTED`), and the sending limit applies as before. `QuotePermissions.can_send` drives the builder. **Unlock quote** (`POST /work-orders/:id/quote/unlock`, `QUOTE_UNLOCK_ROLES` = atl, tl, am, admin, a super admin always; 403 `QUOTE_UNLOCK_FORBIDDEN`): a quote in pending approval, approved (corrected) or sent goes back to draft as a new revision, like Send back to dispatcher with no note — Quote Check unticked, the work order to Waiting for Quote (`manager_rejected`); a sent one is withdrawn on the way (client-visible "withdrawn" message, `quote.cancelled` outbox). Logged `quote_unlocked`. `QuotePermissions.can_unlock` draws the button. **Always available** (Elise, 2026-12-16, no migration): `QUOTE_UNLOCKABLE_STATUSES` is every status but draft, the client-approved one included (its decision columns are cleared, the client is not told, the NTE stays; `openWholeQuote` folds every approved option into Incurred, takes an earlier round's undecided or declined options off and puts what is left in round 1, unlocked); a draft whose Incurred part a later round locked is unlocked too (`sectionHeld`; statuses and Quote Check untouched). The work order's status does not hold these roles on an existing quote: `quoteActionsFor` / `QUOTE_UNLOCKER_ACTIONS` (shared `index.ts`) open edit, submit, approve, send and client decision for them in `Quote.wo_actions`, and `assertQuoteAllows` in `quotes.ts` replaces `assertWoAllows` there (Ops Completed, Invoiced, Cancelled); creating a quote and Add proposed work still follow the status, and so does everyone else.

**Material quantity in the quote text** (Elise, 2026-12-11, no migration; `summaryLineLabel` in shared `quoteDefaults.ts`): a Material (or older Part) line prints "QTY 4 - Fan motor" in the client summary, one unit too ("QTY 1 - …"; Jack, 2026-12-27 — it was "4 × Fan motor", only past one unit; a description already starting with QTY is left as typed); the Summary card no longer prints the "syncs to the client's CMMS" caption (only the Pinned note stays).

**Updates of 2026-12-11** (migrations 0234 + 0235, Elise; `tests/updates-2026-12-11.test.ts`).
**Drive:** a click on an approved photo opens `PhotoBrowseViewer` (`PhotoReviewViewer.tsx`, portalled): ← / → step through every approved picture (Before, After, Sign-off, From client, Other), Esc closes, Ctrl / ⌘-click still opens a tab. **Download all** (`mayDownloadAllDrive`: oa, atl, tl, am, admin, super admins; shared `attachments.ts`) fetches every approved file and saves one `<WO #> - Drive.zip`, a folder per column (fflate `zipSync`, lazy-loaded, stored not compressed). **OM Under Probation does not approve pictures** (since 2026-12-30 except on a work order they are the Assignee of; `mayReviewPhotosByRole` ANDed into `canReviewAttachments`, 403 `PHOTO_REVIEW_BLOCKED_MESSAGE` in `reviewAttachment`; 0235 sets `approve` false on the role). **Quotes:** Submit refuses a line of the round being written whose type is not Labor / Material / Trip / Fee / Discount (409 `QUOTE_LINE_TYPE_UNLABELLED`, `assertLineTypesLabelled`; the builder's `quoteProblems` flags an older Service / Part type); an option's "Required is to…" holding only the two default lines prints nothing (`scopeToPrint` = `incurredScopeToPrint`, text summary and printed quote); **Request rate change** lists the card-priced lines of Incurred and the proposed work together (typing a rate fills the same line on the other parts), a second ask keeps the open request's lines, and an approval also writes the rate onto the same line (type, description, old rate) on every unlocked section. **A done job stays done:** ClickUp's "!! approved" coming back through the reopen follower no longer moves a work order in the done or closed group (`takeReopenedTask`); the quote events already left it. **One Cancelled status:** 0234 moves work orders in "Cancelled" (0201) to "Cancelled / Postponed" (`status_changed` rows, `via: 'migration'`, "Status cleanup"), repoints `cancelled_from_status_id` and the Ecotrak map, deletes it; ClickUp's "canceled" maps onto Cancelled / Postponed; seed.ts in step. **Notifications name the Client WO #:** `noticeWithClientWo` (shared `notices.ts`) swaps our WO # for `task.ext_name` in a notice's title and body as it is read (inbox, search, the work order's Notifications tab), whole tokens only.

**Tags on the Parts tab, synced to ClickUp's task tags** (migration 0236, Elise 2026-12-14; shared `partsTags.ts` pure, `PartsTags` in `components/wo/PartsCard.tsx`, `tests/parts-tags.test.ts`). `Tags` (short text, Overview section for permissions, not client-safe; seed.ts in step) holds ClickUp's twelve space tags (`PARTS_TAG_OPTIONS`: ap, ap ordered, client ordered, corporate will order, dispatcher ordered door / part, efs, sourcing parts, tech ordered, tech will order, vendor ordered, vendor will order), several at once, stored ", "-joined in that order; `checkFieldValue` refuses any other name (400 `VALIDATION`). The Parts tab draws them as toggles. The ClickUp sync maps `fields.Tags` to a new native target **`tags`**: a create sends them in the body, an update adds what OBI added and removes what OBI removed since the last push (`partsTagChanges`, `addTaskTag` / `removeTaskTag`, one call each), so a tag OBI never held stays on the task. Nothing is read back from ClickUp; the monitor checks only that OBI's tags are on the task.

**Ecotrak matches by Client WO #** (Elise, 2026-12-14, no migration; `liveMatchesFor` / `linkToLiveWorkOrder` / `relinkTrashedDuplicates` in `ecotrak/ingest.ts`, `tests/ecotrak-client-wo-match.test.ts`). The sync knew a work order only by its `cmms_wo_link`, so one the CSV import filed first got a duplicate `ECO-<id>`; the duplicate went to the Trash with the link, and Ecotrak's later changes (8094703's NTE) landed there. Now `upsertOne`, before the creation gates, links an unlinked Ecotrak id to the ONE live work order with no link whose Client WO #, WO # or Ecotrak ID is that id (case and spaces ignored), and moves a link whose work order is trashed to such a match (hash cleared, so it refreshes: Ecotrak's keys and NTE go in); two matches = nothing created, reported as an error. Logged `ecotrak_linked` on the work order (`matched_by`, `moved_from`). Each run, `relinkTrashedDuplicates` re-reads up to 25 links stuck on a trashed duplicate with one live match. Comments already filed on the trashed copy stay there.

**Rows by Due Date, and in your own order** (Elise, 2026-12-20, no migration; shared `rowOrder.ts` pure, `lib/rowOrder.ts`, `rowOrderedIds` / `defaultableSort` in `services/workOrders.ts`, `tests/wo-row-order.test.ts`). With no column picked, the Work Orders page reads by Due Date soonest first, no date last, then WO # (`DEFAULT_LIST_SORT`), inside each group (the groups keep their agreed or dragged order); a column's name still sorts by it. Only the page asks for it (`manual_order=1` on the list, ids and export; `due_date_default`): Client Updates, its emails and every other reader keep the newest first. A row drags by the grip left of its checkbox within its group (`onRowMove`); the order is the person's own, user_pref `wo.row_order` (ids, `ROW_ORDER_MAX` 700, the pref's 32 KB), read by the route for the signed-in person, not sent. `arrangeRows`: the rows the order names swap among the places they hold in the Due Date order, every other row keeps its place, so a new work order lands by its Due Date and a drag on one page moves nothing on another; past `ROW_ORDER_LIST_MAX` (6,000) rows, or with Sort by breach on, the list reads by Due Date alone. Dragging while a column sorts saves the order as it stood and drops the sort. **Reset order** (toolbar, shown while a column sort, a dragged row order or a dragged group order is on) clears all three.

**Every group on one screen** (Elise, 2026-12-24, no migration; shared `groupedList.ts`, `openGroupRows` / `withEmptyStatuses` in `services/workOrders.ts`, `lib/openGroups.ts`, `tests/wo-group-folds.test.ts`). A grouped Work Orders list has no pages: every group's heading shows, folded, with its true count, and an opened one loads its first `GROUP_ROWS_STEP` (50) rows, **Show more** the next 50. The page sends the open groups as `open_groups` ({group key: rows}, '' = the empty group; `limit` / `offset` are then not read) and the API answers all of them in one read, each row with its `group_key` (dropped when the person may not see the field), and counts each group's waiting / held status requests over the whole group. Grouped by Status, a status with no work orders shows at 0, except one the filter itself leaves out (`statusOnlyFilters`: the status tabs, the Status chip), whose 0 would not be true. Which groups are open is kept per list and grouping in localStorage, how many rows of each in sessionStorage. **Select group** ticks the whole group (`/work-orders/ids?in_group=`), loaded or not. Ungrouped lists keep the pages of 200. Client Updates, the assistant and other readers never send `open_groups` and are unchanged.

**Groups in your own order** (Elise, 2026-12-14, no migration; shared `groupOrder.ts` pure, `lib/groupOrder.ts`, `pickedGroupRankSql` in `services/workOrders.ts`, `tests/wo-group-order.test.ts`). On a grouped Work Orders list (any grouping field, any view or tab) a group's heading drags up or down (`onGroupOrderChange` on `WorkOrdersTable`, the drop line as in the column picker); **Reset order** on the first heading puts the usual order back. The order is the person's own, per grouping field, in user_pref `wo.group_order` ({field: keys}, '' = the empty group), so nobody else's list moves. The list read takes `group_order` (JSON, a client name may hold a comma) and ranks by it ahead of the field's usual order in the list, the group counts, "select all that match", the export and the margin sort, so paging follows it; a group the order does not name comes after, in its usual place.

**Above and Beyond** (migration 0259, Elise 2026-12-23; `ABOVE_AND_BEYOND_KEY` in shared `managerFlags.ts`, `components/wo/AboveBeyondCard.tsx`, `tests/above-and-beyond.test.ts`). One long text for what we pulled off on a difficult work order, an open box on Overview under Job details and Dates (saves on blur, `NoteField`). Never required. Every role but `service` has view + edit on its own path, and the key is in `VIEW_LEVEL_FIELD_KEYS`, so QC and AR fill it with `work_orders` view alone. Internal (client_safe false). To collect it: a list column, the filter "is set", the CSV. seed.ts in step.

**Invoices Not Paid Comment** (migrations 0239 + 0240, Elise 2026-12-15; `tests/invoices-not-paid-comment.test.ts`). ClickUp's long text under the same key, in the AR section of All fields, never client-safe. Edited by OM Under Probation, OM, Senior OM, OP Admin, ATL, TL, AM and Admin (a grant on the field's own path: AR stays view-only for the dispatchers and OP Admin); since 0240 role `ar` too, which only views work orders, so the key is in `VIEW_LEVEL_FIELD_KEYS` (a save of only it needs `work_orders` view); every other role reads it at most. The ClickUp sync matches it by name and sends what OBI changes; nothing is read back. Comments already in ClickUp come over with `clickup-fill-once.mts --only "Invoices Not Paid Comment"` (empty fields only). seed.ts in step. **Not Fully Paid needs it** (same day, no migration; `notFullyPaidProblem` in shared `managerFlags.ts`, `assertNotFullyPaidComment`, `lib/notPaidComment.ts`, `components/wo/NotPaidCommentDialog.tsx`): ticking `1. Not Fully Paid` on any screen opens a popup for the comment and saves both together; Cancel leaves it unticked. The field editor, bulk edit and the create paths refuse the tick without it, and refuse emptying the comment while ticked (400 `VALIDATION`); a rule's write, the import and the ClickUp fill are not asked, and work orders already ticked are not re-checked until one of the two is edited.

**Updates of 2026-12-15** (migration 0242, Elise; `tests/updates-2026-12-15.test.ts`). **Zoom:** pictures in both Drive viewers are `ZoomImage` (`components/wo/ZoomImage.tsx`, arithmetic in `lib/photoZoom.ts`): − / + buttons, wheel, pinch, double-click, + − 0 keys, drag to move; 100% to 800%. **Assessment ongoing → job ongoing is free:** On Site (Assessment) → On Site (Job) joins `NO_APPROVAL_STATUS_MOVES`, and `isFreeOnSiteMove` (shared `visitStatus.ts`) also lifts the "On Site needs a check-in" rule (`onSiteMoveProblem`'s third argument, the status it leaves) and the portal step order (`checkStatusOrder`; the map files are unchanged) for that one pair, for everyone and in bulk edit. The assessment visit stays checked in; its check-out still moves the status. A Job check-in on CICO is still a request for request-mode people. **No cost on ClickUp:** ticking No cost queues "There is no cost on this work order" (`queueNoCostComment`, `clickup_comment.kind` `no_cost`, 0242), one per tick, only while the ClickUp switch is on. **Parts request comments** name the work order by its Client WO # (the ClickUp task's name), ours only when there is none.

**The work order's name is edited in the header** (Elise, 2026-12-15, no migration; shared `woName.ts`, `services/woName.ts`, `PATCH /work-orders/:id/name {name}`, `components/wo/WoName.tsx`, `tests/wo-name-edit.test.ts`). A pencil beside the Client WO # (`task.ext_name`), for `WO_NAME_EDIT_ROLES` (oa, atl, tl, am, admin) and super admins (403 `WO_NAME_FORBIDDEN`; code, not a Roles row). A blank name is 400; one another live work order holds as its Client WO # or WO # is 409 `WO_NAME_TAKEN`. Logged as `ext_name`, so the ClickUp sync renames the task. The CSV import refuses the whole file when it would change the Client WO # of a work order on file for anyone else (`importNameRows`). `wo_number` is still never edited. SharePoint folders already made are not renamed.

**Approvals: who asked, also on a hold a rule raised** (Elise, 2026-12-16, no migration; `lib/holdRequester.ts`, `tests/nte-hold-keeps-requester.test.ts`). The NTE rule raises an `nte_override` itself when Cost goes above the NTE, so it named nobody. `ApprovalListItem.requested_by_name` (and the Send reminder list) is read off the records at read time for the three money holds: the name on the hold, else its payment's requester or its vendor bill's recorder, else, when the Cost change behind an NTE hold was a payment made in OBI, that payment's requester. Cost from ClickUp (Yoda's comment never says who asked), Ecotrak or an import = `wo_dispatcher`, the work order's Assignee, drawn with **Dispatcher** under the name, never as the requester. A manager review a rule raised still shows a dash; every other section already names its requester.

**Scheduled statuses ask when** (Elise, 2026-12-17, no migration; `statusMoveNeedsScheduledDate` in shared `workflow.ts`, `services/scheduledDate.ts`, `components/ScheduledDateDialog.tsx`, `tests/scheduled-date-on-move.test.ts`). Picking Assessment Sched or Job Sched in the status menu (header or list row) or the bulk bar's Set status opens a box for the **Scheduled Date** (date and time, required), pre-filled in the header only while the one on file is still to come. The API refuses the move, the status request and the bulk move without it (400 `SCHEDULED_DATE_REQUIRED`). It comes with the move, so no edit on the Dates is asked (the dispatchers are view-only there): checked before the move, written after it through `updateWorkOrderFields`. A request keeps it in `detail.scheduled_date` (shown in Approvals and on the header chip), written when approved, signed by the approver; a request raised earlier carries none and just moves. Not asked: automations, the CSV import, syncs, PM Sched.

**Sub Category is picked from its trade's list** (Elise, 2026-12-21, no migration; `subcategoriesOfTrade` / `subcategoryCheck` / `SUBCATEGORY_ADMIN_HINT` in shared `woCreate.ts`, `checkSubcategory` / `activeSubcategoryMap` in `services/dataRules.ts`, `GET /wo-subcategories` (`work_orders` view), `tests/subcategory-strict.test.ts`). The Sub Category field takes only an active sub-category of the work order's Trade (Admin › Settings › Sub-categories, `wo_subcategory`), stored in the list's spelling; a trade with none on file, or no Trade, takes no sub-category (400 `VALIDATION`, `field: fields.Sub Category`). Asked only when a save WRITES a value: the field editor (Trade = the bag's as the save leaves it, else the `trade` column), bulk edit (whole selection), Add work order, a draft's Submit and the email intake (`validateBagValues`), and the CSV import (the row is left out with the reason; an unchanged value is not asked). Values already on work orders are never re-checked, and changing the Trade leaves the Sub Category as it is. On screen it is a dropdown: Add work order (locked with "— <trade> has no sub-categories —"), the field editor (`useSubcategoryMap`, `FieldEditContext.trade`), bulk edit (grouped by trade).

**A check-out scheduled ahead** (migration 0253, Elise 2026-12-21; `ScheduledCheckOut` / `scheduledCheckOutProblem` / `checkOutAfter` / `scheduledCheckOutEditable` at the foot of shared `visitStatus.ts`, `setScheduledCheckOut` / `cancelScheduledCheckOut` / `runScheduledCheckOuts` at the foot of `services/visits.ts`, `ScheduleCheckOutForm` in `CicoCard.tsx`, `tests/scheduled-checkout.test.ts`). Instead of remembering to check a visit out later, **Schedule check-out** (Schedule check-out request in request mode) on a checked-in visit with no request waiting takes after N h N min or a date and time (Eastern; at least a minute ahead, at most `SCHEDULED_CHECKOUT_MAX_DAYS` 7, after the check-in), how the visit ends and the check-out note (`PUT /visits/:id/scheduled-checkout {at, outcome, note}`, `DELETE` cancels; CICO edit, the visit's scope, the dispatcher lock). It lives on `wo_visit.scheduled_checkout_*` (no FK on `_by`) and is `WoVisit.scheduled_checkout`; it can be changed or cancelled until its time (409 `SCHEDULED_CHECKOUT` after). Then `runScheduledCheckOuts` — on the `email-intake-run` minute cron (no new Vercel cron) and a 30 s dev timer — claims the due rows in one statement (one conditional UPDATE reading the old values through a self-join, no row lock — `bag-lock.test.ts`) and calls `updateVisit` as the person who scheduled it (`loadPrincipalById`) with the check-out stamped at the scheduled time: a request to a manager in request mode, a check-out otherwise, with every check a hand-made one gets. A refusal puts the schedule back with `scheduled_checkout_error` (not retried until changed) and raises a `scheduled_checkout_failed` notice to that person. The schedule goes when the visit leaves checked in (`writeVisitRow`) or is checked out / requested by hand. Audit: the visit's `visit_updated` rows carry `scheduled_checkout_at|outcome|note`.

**Sales tax before Submit; reset one part of a section; optional check-in note** (migration 0255, Elise 2026-12-22; `tests/updates-2026-12-22.test.ts`). A quote that carries tax (`quoteCarriesTax`) is submitted, or marked as correct, from draft / pending correction only with its sales tax % set, 0 included: `quote.sales_tax_set` (0255; the PUT's `sales_tax_set`, false while the box is empty; a page without the flag counts only a tax above 0), `assertSalesTaxSet` in `services/quotes.ts`, 409 `QUOTE_TAX_REQUIRED`; a new quote's box opens empty. 0255 counts every quote past draft as set and asks the drafts at 0. **Reset scope lines** and **Reset items** (`components/quote/SectionResetButton.tsx`, asked first) on Incurred and on each option put back only that part as a new quote opens with; Reset quote stays. A check-in's note is optional again (the check-out's stays required), may be emptied, and the check-in is posted to Teams with or without one.

**The audit log shows what every row holds** (Elise, 2026-12-23, no migration; `oneSidedDetails` / `leftOutOf` in `lib/auditFormat.ts`, `historyTitle` / `historyLines` in `PortfolioParts.tsx`, `tests/audit-shows-everything.test.ts`). Admin › Audit lists the details of a row saved with one side only (files, SharePoint copies, sign-ins; it drew a dash), old rows included. A client's Change history says what each edit changed (Marked active / Marked inactive). A client OBI adds by itself logs `client_created` signed "Client list" (`logAdoptedClients`). Import and Sync from ClickUp log what they could not take as `clickup_values_left_out` (`logLeftOut`), and Logs draws `left_out` on every row that has it.

**Completed work orders are locked** (migration 0260, Elise 2026-12-24; shared `completedLock.ts` pure, `services/completedLock.ts`, `tests/completed-lock.test.ts`). In Dispatcher Completed, Ops Completed, Ready to Invoice, Invoiced and Invoiced Not Paid the status moves by hand only for whoever holds `work_orders/status/completed` edit ("Move completed work orders" under Status changes in Roles; read at its exact path, never inherited; 0260: am, admin; super admins always). `assertHandMove` (409 `STATUS_LOCKED`, `details.wo_numbers`) runs in `PATCH …/status`, bulk edit (whole selection), `requestStatusChange`, `decide` (an older request stays open; its approver needs the grant) and `cancelWo`; the CSV import refuses the row; the status menu is not drawn. **Automatic only:** nobody picks Dispatcher Completed or Ops Completed (409 `STATUS_AUTOMATIC`), except a grant holder putting back a work order taken out of Ops Completed to Done (`OpsPending.taken_out`), which `opsAuto` leaves alone. **Reopen** is offered to nobody there (`REOPEN_DONE_STATUS_NAMES` = Done, BFI): a completed job is reopened in ClickUp. **No check-in** for anyone; a check-out still owed is stamped and moves nothing; the quote never moves one. Not asked, on purpose: `opsAuto`, the ClickUp writers, automation rules. Only the status is locked. A new path that lets a person move a status must call `assertHandMove`. This replaces every "a manager may pick" Ops / Dispatcher Completed above.

**OP Admin and up cancel from any status** (Elise, 2026-12-27, no migration; `CANCEL_ANY_STATUS_ROLES` / `mayCancelFromAnyStatus` in shared `managerFlags.ts`, `actorMayCancelFromAny` in `services/statusOrder.ts`, `tests/cancel-any-status.test.ts`). For oa, tl, atl, am, admin and super admins a move INTO a Cancel… status skips the portal's step order (`checkStatusOrder`'s `mayCancel`) and the completed lock (`HandMove.mayCancel`): status menu, bulk edit, an approved request, `cancelWo`, the import's lock. The portal tables are unchanged. On a completed work order OP Admin, TL and ATL get the menu with the cancel alone (`cancelOnly`). Still asked: a technician checked in must be checked out first (`onSiteMoveProblem`, 2026-11-30). Cancelling touches no invoice or payment; a cancelled work order reopens to Open as before.

**.3gp videos play** (Elise, 2026-12-27, no migration; `isConvertedVideoType` / `isViewableType` in shared `attachments.ts`, `lib/videoConvert.ts`, `components/wo/ConvertedVideo.tsx`, `tests/video-3gp.test.ts`). Phone clips sent by text hold H.263 video and AMR sound, which no browser plays, so the page converts them to MP4 in the browser when opened (ffmpeg compiled to WebAssembly, `@ffmpeg/core`, a 32 MB file loaded only then and cached; one at a time; kept for the tab). The stored file is never changed and nothing is sent anywhere. In a message it starts on **Play video**. On the Drive tab an approved video now opens in the viewer (`browseList` holds videos too; the file lists take `onOpen`); before, it opened a tab.

**Service Channel check-ins go through the IVR** (Elise, 2026-12-25, no migration; `ivrReminder` / `ivrNumberIn` in shared `clientCico.ts`, `remind` in `CicoCard.tsx`, `tests/ivr-reminder.test.ts`). When `Client Portal Type` is Service Channel, whoever requests check-ins / check-outs (`requestMode`) gets a popup before the request goes: process it through IVR, call this number; a check-out adds that the Admin sends the CO note. The number is read off the client's check-in method detail ("Service Channel · (516) 500-7776", `default_method_detail`); none = ask an admin or a manager. While the Client Portal Type is empty (work orders the CSV import brought in) the check-in method's portal, or the name in front of its detail, decides. Every way in asks it: New visit, the row's status select, a time typed in the edit form, a new scheduled check-out (not a change to one). **Send request** sends, Cancel keeps the form. Web only: the API refuses nothing, and direct movers see no popup.

**The CSV import fills Client Portal Type** (Elise, 2026-12-25, no migration; `fillImportedPortalType` in `woBulk.ts`, `tests/import-portal-type.test.ts`): a row it CREATES with no portal type takes its client's (`pickClientPortalType`), as every other create path did; an update never fills it. The open work orders imported before were filled once by `scripts/portal-type-fill-once.mts` (dry run unless `--yes`; `--prod`), logged `via: 'migration'` (so ClickUp is sent nothing), no automations. A filled portal turns that portal's status steps on (BRD 2.7).

**Komobi** = Komugi + OBI (Elise 2026-12-25), called Holo before: only what people read was renamed; files, tables, audit keys, `?holo=` links and the `holo` AI feature keep the old word, and `tests/holo.test.ts` fails when "Holo" is on a screen again. **Komobi and the Innovation Inbox** (migration 0261, Elise 2026-12-25; shared `holo.ts` pure, `services/holo.ts`, `lib/holoTeams.ts`, `routes/holo.ts`, `components/holo/`, `lib/holoStore.ts`, `lib/screenPicture.ts`, `lib/lastMessage.ts`, `pages/admin/HoloInboxPage.tsx`, `tests/holo.test.ts`). Komobi is the face at the bottom right, mounted by `AppShell` (`HoloHost`): Report a bug, Request a feature, Add a note, Talk to someone, My requests. **Who:** `innovation_team` rows (the **Innovation Team** switch in Admin › Users, super admins only; not a role, not a permission path; seed.ts in step) work the inbox at `/admin/innovation` (their own **Innovation Inbox** tab in the top bar, its badge `HoloState.needs` = the Needs us tab; since 2026-12-31 every super admin has the tab too, and for both it stands where Payments was, Payments last: `inboxForPayments` in `lib/navOrder.ts`, saved orders by migration 0287); a super admin without one reads it; everyone else gets 403. `GET /holo` answers `{visible, inbox, open, pictures}` for the page; `visible` = `holo_setting.everyone` (**Who sees Komobi** › Show Komobi to everyone, super admins), on the team, or in the trial (migration 0264: `holo_trial`, people a super admin picks there, `GET|PUT /holo/shown-to`; they get Komobi, not the inbox). The person's side (`/holo/mine`) is theirs alone, and a reply cannot be answered: Contact the Innovation Team, or Still happening within `HOLO_REOPEN_DAYS`. **Clock:** a bug's `due_at` = `HOLO_FIX_HOURS` (48) working hours (`addWorkingHours`); `/api/webhooks/holo-run` (CRON_SECRET, every 10 min) tells the team at 12 hours left and when late, once each. **Told:** `holo_ticket` notices to the team by each member's own choices, `holo_update` to the person, and one Teams card per event to the group's webhook link (a secret: masked on screen and in the audit row; a failure is kept in `teams_error` and shown on the inbox). Merged requests keep each person's words and get the replies written after the merge. Pictures sit in Blob storage, read through the API. **Add a picture of this screen** (`lib/screenPicture.ts`, 2026-12-30) copies only what is in view: a part above or below the screen keeps its box and loses its content, so a long list no longer runs past the 20 seconds; pinned column titles are drawn where they show; a broken image is left blank and control characters are dropped (`svgSafe`), either of which used to lose the whole picture. When it still fails, the reason goes with the request on its Browser line ("no picture: …"). While Komobi is in its corner `body.holo-corner` leaves room under every page. Next: the switch for everyone.

**One place for help** (Elise 2026-12-25, no migration). Komobi's menu asks what the person needs first: **Chat with Komobi** (the assistant's own `AssistantPanel`, `holo` prop, `assistant` view), **Troubleshoot with Komobi** (the bug form), **Request a feature**; Talk to someone, Add a note and My requests sit below. Whoever has Komobi gets no sparkle button (`AppShell`); everyone else keeps it until Komobi is shown to everyone. The two stay apart underneath: own prompts, models, limits and budgets. Between them: under the last chat answer **Report this to the team** / **Request it as a feature** (`reportFromChat` in `lib/holoStore.ts`, the form with the question on it, sent by the person), and on an answer Komobi gave **Ask a follow-up** (`POST /holo/mine/:id/chat`, `followUpHolo`: their request and Komobi's answer become the first two messages of a chat with the ticket's own id). Only one of the two panels is open at a time. The drawing (`HoloFace`) is a girl robot on her own (white spiky hair, ringed puffs, pastel green suit; the `--holo-*` tokens, five moods), nothing behind her. She is dragged anywhere on the screen, over the top bar and the pinned work orders too (`readHoloSpot`, per browser, null = never moved = the corner in `holo.css`); her words are drawn outside the button's box and change side in the left half. A page with page numbers (`.list-pgn`) keeps no strip free for her: that bar steps aside while she sits on its right end (`holoBesidePages`, `body.holo-beside`), and back once she is elsewhere or hidden; other pages keep 96px under their last line while she is along the bottom. **Hide Komobi** in the menu (`useHoloHidden`, user_pref `holo.hidden`, so per person and not per browser) takes her off the page to `HoloTopButton` in the top bar, whose panel opens under it; **Show Komobi on the page** brings her back. `HoloState.unread` (unread `holo_update` notices, one per request) puts the dot on either.

**Komobi checks each request** (migration 0262, Elise 2026-12-25; `services/holoCheck.ts`, `lib/holoPrompt.ts`, `lib/obiCode.ts`, `HOLO_SAID` / `holoLeak` / `holoTopicFor` in shared `holo.ts`, `tests/holo.test.ts`). A bug or a feature request is saved as `check_state = 'checking'` (not in the inbox yet) and checked after the reply has left: Claude reads the request, the guide, what the role allows, the assistant's look-ups (`runLookup`: our own GET routes with the ASKER's cookie, so the person's access decides) and the running version's code (`search_code` / `read_code`; packed into `api/_code.cjs` by `scripts/bundle-api.mjs`, off disk locally; no migrations or seed, they hold records). It gives one of eight answers (`said`). `HOLO_SAID[said].files` decides the rest: null = `solved` (Solved by Komobi), else a ticket of that type; a bug's 48 hours start then. **What must hold:** the person reads only `answer` {message, steps, page}, never `found` (the team's); `holoLeak` refuses code, field keys and any client or company name they have not seen (one rewrite that names the word, then `unsure` with the word in the team's note; a name that is also a word of the guide is let through, since a client called "test" blocked "a test and a value", 2026-12-30); `unsure` and `no_access` say fixed words; an out-of-scope record reads like a missing one (`evenRefusal`); a check stops if the session starts standing for somebody else; other people's requests never reach the call that writes the answer: whether it is already reported is a second call whose only answer is a number. Anything that goes wrong ends as `unsure`, and `sweepHolo` takes over a check older than `HOLO_CHECK_MAX_MS` (5 min). AI feature `holo` (`aiGate`, 15 a day, $50 a month, Opus 5.5; Dashboard › AI usage); past a limit or with Claude off the request goes straight to the team. **Only what they can open** (Elise 2026-12-30, no migration; `lib/guideAccess.ts` pure, `tests/guide-access.test.ts`): the guide in the chat and in a check is `guideFor(APP_GUIDE, reader)`, the parts the acting person's permissions open (`GUIDE_GATES`, matched by how the part starts; the tabs line of the work-order page is cut tab by tab), then the names of the rest with the one sentence to answer (`NO_ACCESS_SENTENCE`; a check answers `no_access`). A check's answer naming a button only a closed part has (`hiddenLabel`) is written again once, then `unsure`, and a page they cannot open is dropped (`mayOpenPage`). A new `### ` section or Admin screen in the guide needs a gate, or the test fails. **Need help with this?** sits beside Copy on a refusal (`lib/copyReason.ts`) while Komobi is shown. Audit `holo_ticket_checked`, `holo_answer_confirmed`. A new folder of code to read = `CODE_DIRS` and the bundle script together.

**The technician's phone number comes first** (Elise, 2026-12-25, no migration; `TechFields` / `TechPhonePicker` in `components/wo/tech/`, `components/payments/PayeeFields.tsx`, `wholePhoneDigits` / `sameTechName` in shared `vendors.ts`, `tests/technician-number-first.test.ts`). In check-in (New visit, the edit form, each added technician) and on Request payment, Phone is the first box and a WHOLE number on file fills in the name, whoever's technician it is (`phoneIsSql` in `searchTechs` / `searchPaymentVendors`, reversing 2026-12-03); a name or part of a number still finds a dispatcher's own only. Check-in: after the visit is saved, `visitTechnicianId` links a technician typed by hand to the record with that number AND name, saves a number nobody has as a new `kind 'tech'` vendor (on the person's list), and leaves the visit unlinked when the number is on file under another name (nobody is renamed); it never undoes a check-in, and a check-out or a note on an older visit saves nobody. Request payment: a number on file IS its payee (the API pays that record), so the typed-name form is only for a new number. `usPhoneInputValue` drops a leading 1 at once. Later, by Elise's call: suppliers told apart in payments, then companies with several technicians and the one-number rule in the database.

**What the client's quote is called, and its before pictures** (migrations 0268 + 0269,
Elise 2026-12-27; shared `quoteDocument.ts` pure, `lib/quotePictures.ts`,
`components/quote/QuotePictures.tsx`, `tests/quote-document.test.ts`). These
replace the document type, revision, "Total with Option B instead" and client
acceptance block described above. The printed quote is **Onsite Increase N**
(path `ios`: above the NTE, technician on site) or **Proposal N**, in its title
and its file name ("Proposal 1 - WOT1969609.pdf": the client's WO #, never
ours). `quote.doc_kind` is kept at each submit, correction and send, so the
check-out that turns the path into `off_site` does not rename an increase; N is
taken by the send itself, in `transition`'s UPDATE (`proposals_sent` /
`increases_sent`, `doc_number`), and any move back clears `doc_number`, so an
unsent quote shows the number its next send takes. Every kept version carries
its own (`snapshot.document`); older ones are named by `quoteDocRefs`. The
Document type select is gone (the column stays, unread). Several options on
offer each print one equal total, with the tax it includes. The approved
**before** pictures follow as page elements of their own (`.qdoc-pics`, 3 : 4,
six equal frames, `object-fit: contain`), captured one by one and never part of
the long canvas; one the browser cannot draw is named beside the button.

**The quote text: Expand, and Copy without numbers** (Elise, 2026-12-27, no
migration; `summaryWithoutNumbers` in shared `quoteDefaults.ts`,
`QuoteCopyButtons` in `SummaryCard.tsx`, `tests/quote-copy.test.ts`). The Summary
card opens in a large window and copies two ways: as it reads, or with each
"Required is to" step on its own line and no number (steps hard-wrapped in a
pinned text from before 2026-12-08 are joined). What the client gets, the Client
Quote field and ClickUp keep the numbered text.

**The pinned view opens once per browser tab** (Elise, 2026-12-27, no migration; `pinnedViewOpened` / `markPinnedViewOpened` in `apps/web/src/lib/woView.ts`, `tests/wo-view-restore.test.ts`). It used to open every time the Work Orders list did, so coming back from a work order or a refresh dropped the filters set on any other view. Now only the first opening in a tab lands on it (kept per person in sessionStorage; a `/?filter=` link counts as that opening); after that the list is as it was left. The working view is kept per tab (sessionStorage) as well as in localStorage, which a new tab starts from, so two tabs no longer take each other's filters.

**Every list keeps its filters** (Elise, 2026-12-27, no migration; `lib/tabStore.ts`, `hooks/useTabFilters.ts`, `tests/tab-filters.test.ts`). Per browser tab and per person (sessionStorage). `useTabState` is useState remembered under a name (Approvals, Incoming, Payments, Quotes, Receivables, Purchasing, Maintenance, Prices, Contracts, Planned Maintenance, Notifications search, Admin › Audit / Trash / ClickUp changes / monitor); it writes only on a change, so a default such as today's dates is fresh each time, and `linked` = a link chose what to show, nothing is read or written (Approvals `?q=` / `?view=`, Payments `?lane=bills`). `useTabSearchParams` is useSearchParams that puts the last filters back on a bare address (Vendors, Sites, Assets, Clients, Notifications, Prices, Purchasing, Maintenance); an address with its own filters wins, and the page's own Clear filters is not undone. Ticked rows are never remembered. `ListPagination` moves a page past the end to the last one. A new list page uses these two hooks and has a **Clear filters** button.

**The header's progress bar: Waiting for Approval, then Approved** (Elise, 2026-12-27, no migration; shared `progressSteps.ts`, `PhaseBar.tsx`, `tests/progress-steps.test.ts`). The bar draws `PROGRESS_STEPS`: the phases, with Approval split by status name (`progressStepFor`: Approved, else Waiting for Approval, Waiting for Advice included). Display only: `Phase`, `PHASE_ORDER` and every rule that reads the Approval phase are unchanged. `WorkOrderDetail.steps_visited` (every step the status history names) decides the ticks; a job that never sat in one of the two draws it dashed.

**The Trade, the quote's rates, 7-Eleven equipment** (migration 0270, Elise 2026-12-27; shared `tradeRules.ts` pure, `services/tradeChange.ts`, `tests/trade-change.test.ts`). The Trade of a work order on file is changed by `TRADE_EDIT_ROLES` (the three dispatcher tiers since 2026-12-30, oa, atl, tl, am, admin; a super admin always; 403 `TRADE_FORBIDDEN`) whose Trade row in Roles says edit, and only with no quote or a quote in `draft` (409 `TRADE_LOCKED_BY_QUOTE`; sent back, taken back and unlocked are all draft again). Add work order, drafts and the intakes still set it on a new work order; a rule's own write is not asked the role, only the lock. Every writer of an existing Trade (`updateWorkOrderFields`, `bulkUpdate`, the import's update branch, `fillEmptyFromClickUp`) calls `tradeBefore` then `followTradeChange` in its transaction and `notifyTradeRates` after the commit — a new writer must too. A change on a draft moves its Labor and Trip lines (current round, not locked nor approved) from the old trade's price-list rate to the new one's (`tradeRateMoves`): a rate that was not the old list rate (a manager's, an approved Request rate change) stays, a line typed while the list had none takes the new one, no rate for the new trade leaves it; `quote.rev` + 1 so an open builder reloads; logged `quote_rate_changed` with `via: 'trade'`. The dispatchers in Assignee / Support Trainee and the quote's dispatcher makers get a `quote_rate_by_trade` notice (bell and pop-up; 0270 adds the kind to pop-up settings already saved) — only when a rate moved. Bulk edit now writes the Trade field and the `trade` column together. `WorkOrderDetail.trade_locked` draws the field read-only with the reason. **7-Eleven emails** naming Franke, Schaerer / Scharer, Slurpee, Slush(y), Fountain, Bunn, Merrychef or Turbochef anywhere in the category or descriptions are Appliance, before every other keyword (`APPLIANCE_EQUIPMENT_711`); work orders on file were not changed.

**Dispatchers do not change what the problem is** (migration 0271, Elise 2026-12-27; `DISPATCHER_PROBLEM_LOCKED_FIELD_KEYS` in shared `workflow.ts`, `tests/dispatcher-problem-lock.test.ts`). OM, Senior OM and OM Under Probation are view-only on Sub Category, Problem Type, What is the problem?, Is this WO a recall? and Original WO: ordinary role permissions, so Admin › Roles or Adjust loosens them (the Trade is code, `tradeRules.ts`). **Trade and Sub Category open again** (migration 0286, Elise 2026-12-30; `tests/dispatcher-trade-edit.test.ts`): OM and Senior OM edit both, OM Under Probation neither. `TRADE_EDIT_ROLES` names all three tiers, so the Trade row in Admin › Roles or Adjust decides for them; `assertFieldWrites` reads that row for the `trade` column too (bulk edit, import), and `fields.Trade` joined `CREATE_FILLABLE_FIELD_KEYS` so probation's Add work order still takes it. All five joined `CREATE_FILLABLE_FIELD_KEYS`, so Add work order still takes them. This replaces 2026-12-04's "a dispatcher may tick the recall"; `mayClearRecall` stays for whoever is given the edit back.

**Dispatchers do not change a link** (migration 0273, Elise 2026-12-27; `DISPATCHER_LINK_LOCKED_FIELD_KEYS` in shared `workflow.ts`, `tests/dispatcher-link-lock.test.ts`). OM, Senior OM and OM Under Probation are view-only on the PDF Link, as they already were on the Sign-Off Link (0205) and the IVR Link (0129); 0273 writes all three again. Role permissions, so Admin › Roles or Adjust loosens them. The SharePoint Link is typed by nobody and the PPR link is built by OBI. The sign-off sheet still fills its own link.

**One phone number is one technician** (migration 0274, Elise 2026-12-27; `tests/technician-one-number.test.ts`). `vendor_phone.live_tech` is kept by two triggers (the phone row's own, and `vendor` when `kind` or `deleted_at` changes) and the partial unique index `vendor_phone_one_technician (digits) WHERE live_tech` refuses a second live technician with a number; companies (`kind 'vendor'`) and removed records are not asked. `insertVendor` / `updateVendor` ask first (`assertTechPhonesFree`, 409 `TECH_PHONE_TAKEN` naming the technician, never overridable), the error handler words the index's own refusal (`isTechPhoneTaken`), the ClickUp comment reader tries again, and a technicians import skips and reports the row. **An insert into `vendor_phone` says `ON CONFLICT (vendor_id, digits)`, never a bare `ON CONFLICT DO NOTHING`**, which would swallow the refusal and leave a technician with no number. **Total incurred with tax** (same day; `QuoteBuilderPage.tsx`): the foot of the Incurred card adds the incurred lines and their tax, shown when there is tax; "Total incurred" elsewhere stays before tax.

**Finding a work order by its technician** (Elise, 2026-12-27, no migration; `services/techMatch.ts`, `phoneSearchDigits` in shared `vendors.ts`, `tests/tech-match.test.ts`). Tech Name / Tech Phone Number mirror the latest visit; on the work-order lists (`compileFilters(…, {everyTech: true})`, passed by `buildListWhere` alone) a filter on either now asks every technician of the work order: the mirrored field, every `wo_visit`, its `extra_techs`, and `wo_technician` not released (their `vendor_phone`s). Names ignore case; phones compare digits however typed; a "not" test is the opposite of the whole. Automation conditions, dashboard cards and Client Updates still read the latest visit, so a card grouped by Tech Name can open a longer list than it counted. The top-bar search (`search` on `/work-orders`) finds the same: 7 digits or more with no letters = a phone, else part of a name; only for someone who sees the Tech Name field. A search with no sort puts the exact WO # first, then open work before done / closed; each row carries `tech_match` and the palette prints "Tech: name phone".

**The quote bar fits** (Elise, 2026-12-27, no migration; `tests/quote-bar.test.ts`). On the Quote tab the bar was forced onto one line and cut off its last button. **Client’s answer** then **Declined** / **Approved** replaced "Record client decision — declined / approved" (the option card too, when a quote has several options; the sheet's button still reads Record client decision). The PDF is the download icon (`iconOnly` on `QuotePdfButton`, the Quote tab only) and Unlock quote an open padlock (`unlock` icon, still asks first); there is no lock button, a quote locks by itself when it is submitted or marked as correct. The tools in the header band are white (`.btn-sm` is wo-list.css's blue button), so only the next step is solid blue. In a bar up to 1,400 px (`@container qbar`) the finished steps shrink to their tick (`.is-past`, name in the title) and Save as template to its icon (Import transcript and Templates already up to 1,600 px in Pending quote correction, the fullest phase); still too long, the buttons wrap under the pipeline.

**Adjust permissions, a row under Users** (Elise, 2026-12-29, no migration; `USERS_ADJUST_PERM_KEY` in shared `permissions.ts`, `mayAdjustUsers` / `adjustmentExceeds` in shared `access.ts`, `requireAdjuster` in `routes/admin.ts`, `tests/adjust-permission.test.ts`). `admin/users/adjust` edit opens the Adjust button in Admin › Users to someone who is not a super admin (this replaces "super admins only" above). An EXACT row: Users › Edit does not include it, so nobody gained it; it also needs `admin/users` view. Never on themselves (`SELF_EDIT`) nor a super admin (`SUPER_ADMIN_ONLY`), and never more than they have (403 `GRANT_EXCEEDS_OWN`): `adjustmentExceeds` compares the person's ANSWERS before and after, under the row lock, so lifting a "no" counts as giving; the Which work orders rows (work orders, approvals, dashboards) are compared as scopes. A role editor who does not hold it cannot tick it on a role (`grantsExceeding`), so a super admin gives it first. A new exact or scope row in the tree must be taught to `adjustmentExceeds`. Set password, AI access and the Super admin switch stay super admins only.

**Which roles a person may change** (Elise, 2026-12-29, no migration; `mayEditRole` in shared `access.ts`, `rolePermKey` in shared `permissions.ts`, `requireRoleEditor(req, code)` in `routes/admin.ts`, `tests/role-edit-choice.test.ts`). The ticks decide: this replaces "super admins and the Admin / Account Manager roles only" (`ROLE_EDITOR_ROLE_CODES`, `mayEditRoleDefinitions`, gone). `admin/roles` edit = every role, New role and Delete; `admin/roles/<code>` view / edit ("Role · <label>", children of Roles in the tree, from `/admin/permission-fields` `roles`) = that role alone, unset follows Roles › Edit, so Edit on Roles and a "no" on one role leaves that one out. **Which roles they see** (same day; `maySeeRole` / `mayOpenRoles`): the page and its menu item open with Roles › View or any one role's View; `GET /admin/roles` leaves an unseen role out, or for someone with Users view sends its name alone (`hidden`, `grants_more`) for the Role select, and its row is not in their permission tree. A role seen but not theirs to change reads **View only**. `assertRoleGrantWithinOwn` now asks `adjustmentExceeds` (answers before and after), so an editor cannot lift a "no" on a role, their own included, to get what they do not have.

**Client Alerts** (migrations 0276 + 0277, Elise 2026-12-29; shared `clientAlerts.ts` pure, `services/clientAlerts.ts`, `services/clientAlertSummary.ts`, `routes/clientAlerts.ts`, `pages/ClientAlertsPage.tsx`, `styles/clientAlerts.css`, `tests/client-alerts.test.ts`). Its own tab: SFM clients who stopped sending work orders (`none`, red: working days since the last one >= the client's days) or send under half of usual on fewer days (`slow`, amber). Nothing counted is stored: every read counts again, by `date_received`, from `client_wo_history` (0277: ClickUp's daily counts through 2026-11-29, keyed by `lower(btrim(name))`) plus OBI's own work orders from `CLIENT_ALERTS_OBI_FROM`; PM-raised and trashed ones never count, and a client whose account teams are all another Comp's (EMCOR) is not listed. Days off = the `holiday` table plus `client_alert_day_off` (the page's own, so the quote clock is untouched). `syncAlerts` (every read, the hourly client-updates cron) opens, closes and brings back `client_alert` rows (one live per client; each handling is one row, so history is the closed ones) through the pure `alertStep`; all openings are ONE insert, and the first run ever tells nobody. A new alert raises a `client_alert` notice for the SFM team's AM / TL / ATL. Quiet for 15 working days with no alert and no decision = the Stopped list (`client_alert_setting.ended` / `decided_at`; an ended client who sends again comes back). Permission `client_alerts` (view / edit; children `days`, `days_off`, `stopped`): 0276 grants admin / tl / atl / am; who sees which client is `visibleOf` (the work-order scope, or the clients assigned to or led by them). **The AI summary** (AI feature `client_alert`) never writes a figure: Claude gets worded facts (`summaryFacts`) and answers with `{{id}}`s; `summaryDraftProblem` refuses any number, month, direction, cause or advice of its own, one retry, else `plainSummary`; kept per client until its facts change.

**Their own list, and everybody's to read** (migration 0279, Elise 2026-12-29; `resolveWoReadAll` in shared `permissions.ts`, `readingAll` / `mayReadAnyWorkOrder` in `services/woScope.ts`, `lib/allWorkOrders.ts`, `tests/read-all-work-orders.test.ts`). Two ticks under Which work orders, for a person on Only theirs alone (never By entity, Only their clients or a site list): `work_orders/scope/all_tab` (an **All work orders** tab after Escalation Tracker; the first tab then reads **My work orders**) and `work_orders/scope/all_search` (the top search box: theirs first, the rest marked View only). `GET /work-orders?all=tab|search` lists with `actor.readsAll`; nothing else is widened (counts, Due Today, Escalations, ids, export, approvals, notices, dashboards stay theirs). Either tick lets `resolveTaskId` open any work order on a GET, view only like Site history (`view_only.all`); writes keep the 403. The tab's rows are wrapped in `<ViewOnly>`. 0279 turns both on for the three dispatcher roles and puts Senior OM back on Only theirs.

**On hold** (migration 0278, Elise 2026-12-29; `ON_HOLD_KEY` in shared `statusGates.ts`, `components/wo/OnHold.tsx`, `tests/on-hold.test.ts`). A header button with an optional note, for a job that still has things to come. Two fields, `On Hold` and `On Hold Note` (Overview section; edit = the dispatchers, oa, atl, tl, am, admin). Ticked, `opsPendingFor` lists `on_hold` as missing, so `opsAuto` moves nothing on from Done or BFI and takes Dispatcher Completed back to Done / BFI (`via: 'on_hold'`); it holds no other status. Unticked, `dispatchAutomations` runs the mover at once, and a person's earlier move out of Ops / Dispatcher Completed no longer stops it (`person_left`). In Ops Completed only `ON_HOLD_OPS_ROLES` (atl, tl, am, admin) or a super admin ticks it, and the mover takes the job back to Done / BFI too; from the billing statuses on nobody does (`onHoldProblem`, `assertMayPutOnHold`, 409 `ON_HOLD_TOO_LATE`; field editor and bulk edit). Not sent to ClickUp; no reminder. seed.ts in step.

**Updates of 2026-12-30** (migrations 0283 + 0284, Elise; `tests/updates-2026-12-30.test.ts`).
**Share a work order** (0284 `wo_share`: task, person, `viewer` | `editor`; shared `woShare.ts`, `services/woShares.ts`, `components/wo/ShareWork.tsx`, `lib/sharedWorkOrders.ts`): **Share** in the header and in the bulk bar (`POST /work-orders/shares {ids, people, access}`, `assertIdsInScope`; `GET|DELETE /work-orders/:id/shares…`, `GET /work-orders/share-people`), permission `work_orders/share` edit (unset follows `work_orders` edit). An editor's row is ORed into `woScopeBaseSql` (`actor.sharedEdit`, read with the session: `PRINCIPAL_COLUMNS` reads `wo_share`, so 0284 must be applied before the code is deployed), so every list, queue and route follows; a viewer's opens from `resolveTaskId` for a read only (`isSharedWith` → `makeViewOnly`, `view_only.shared`). A list of sites stands above both. **Shared with me** tab (`?shared=true` → `sharedWith(p)`, drawn when `/auth/me` says `has_shared`; `/?view=shared` opens it), rows read only. Notice `wo_shared` (always shown, one per person per share). Audit `work_order_shared|share_changed|unshared`, field `share:<person>`.
**Teams: once clicked or once approved** (0283): two exact-path rows, `work_orders/teams_cico` and `work_orders/teams_increase` (`create` true = clicked, false = approved, unset = clicked; `resolveTeamsTiming`, the person before the role), in Roles, Adjust and the Teams panel (`PUT /admin/integrations/teams/timing`). Approved: a visit REQUEST carries `detail.visit.teams_held_by` and `decide` posts it after the approval from that account; an increase sets `quote.teams_increase_held_by`, posted by `approveQuote` and forgotten on send back / take back (`takeHeldIncrease`). A visit that needs no approval posts at once.
**Photos:** OM Under Probation approves pictures on a work order they are the ASSIGNEE of (`mayReviewPhotosAsAssignee`; Support Trainee does not count), nowhere else — this narrows the 2026-12-11 rule.
**BFI:** ticking Bill For Incurred or moving to BFI asks OK / Cancel first (`lib/bfiConfirm.ts`: field editor, status menu, bulk bar), and `dropProposedOnBfi` (called by `dispatchAutomations`, so every path) removes the quote's unapproved options (`removeProposedOnBfi`, whole quote kept in `before.quote`, `quote_bfi_proposed_removed`). Under the NTE, Mark as correct also drops an empty option (`dropEmptyOptions`).
**Visit requests:** no Technician or Status column; the note shows 3 lines with **See more**, and **Edit** (`POST /approval-tasks/:id/visit-note`, requester or decider, while it waits; `visit_request_note_edited`). **CICO** lists the newest visit first. **Scheduled Date box** opens on today's date (Eastern) with no time.

**The flag emptied in ClickUp** (migration 0281, Elise 2026-12-30; `clickUpFlagRemoved` in shared `clickupInbound.ts`, `services/clickupFlag.ts`, `tests/clickup-flag-removed.test.ts`). While "ClickUp → OBI" is on, a Space-webhook `taskUpdated` saying somebody emptied a task's flag (any color to none; not an integration's or a ClickUp automation's change) puts its work order On hold, only when it is in Ops Completed, the flag is still empty on ClickUp and it was taken off after the job got there. The note reads "Grey flag removed in ClickUp by <name> on <day>"; both fields are logged `via: 'clickup'`, signed "ClickUp sync", and the hold's own mover takes the job back to Done / BFI. The hold taken off, a ready job goes to Ops Completed again and OBI turns the flag grey again (`pushed.__flag` is forgotten). Grey to blue, yellow or red does nothing in OBI. Panel outcome `flag_removed`. 0281 put the 19 emptied before that day on hold.

**Client is searched on Add work order and drafts** (Elise, 2026-12-30, no migration; `tests/client-search-on-create.test.ts`). The Client box on the Add work order form and on a draft is `SearchSelect`; every other dropdown there stays a plain `<select>`.

**Chosen or filled in, in the Logs** (migration 0282, Elise 2026-12-30, PPH-7155-100; shared `createOrigin.ts` pure, `logCreateFields` in `woAudit.ts`, `tests/create-field-origins.test.ts`). A work order added on Add work order or submitted from a draft logs one `field_updated` row per filled field after its `created` row, `via: 'create'` with `how` chosen / template / filled and, for OBI's own, `from` client / address / clock: "Dean set Client Portal Type to Ecotrak · chosen by hand", "OBI set AM to … · filled in automatically from the client" (`createOriginText`; Logs, the field history, Admin › Audit). The form sends `origins` beside the values (`originsOf`: what a person or a template last put in the box and it still holds; anything else is OBI's); what the API fills after that is OBI's; a value with no mark (an old tab or draft) says only "when added". A draft keeps `field_origins` {how, by}, so the row is signed by whoever chose it even when somebody else submits. The Assignee keeps its ordinary row. Not back-filled. `via` client_team and address now read "via the client" / "via the address". The Logs read the last 500 entries (was 50).

**Client Portal Type is automatic only** (migration 0285, Elise 2026-12-30; `CLIENT_FILLED_FIELD_KEYS` in shared `messaging.ts`, `assertNotClientFilled` in `dataRules.ts`, `setPortalTypeFromClient` in `services/clientCico.ts`, `tests/portal-type-automatic.test.ts`). Nobody types it, super admins included: the field editor and bulk edit refuse it (a rule's or the system's write is not asked), every editor draws it read-only, and Add work order and a draft's Submit replace whatever was sent with the client's (its Portal under Clients, else its check-in row), leaving it empty when the client has none; a "required" setting never blocks Create on it. Changing the Client or the Comp now takes the new client's portal whatever the field held; when the new one has none only the old client's own value is cleared; a work order with an Ecotrak ID keeps Ecotrak. The Ecotrak sync, the email intake, ClickUp and the CSV import write it as before (a value in the import file is still kept). 0285 appends SeamGo to the dropdown (seed.ts in step). Changing a client's Portal does not touch work orders on file.

**The Innovation Inbox's head is pinned** (Elise, 2026-12-31, no migration; `.hin-top` in `styles/holo.css`, `HoloInboxPage.tsx`). The title, buttons, tabs, search and the column names stay while the requests scroll; the band's height is measured into `--hin-top-h`, which the column names and the open request pin under. A short or narrow screen scrolls it all, and the column names stay unpinned where the table may not fit beside an open request.

**Empty lines print for the client** (Elise, 2026-12-31, through Komobi, no migration; `scopeRowsForClient` in shared `quoteDefaults.ts`, `tests/quote-pdf-spacing.test.ts`). On the client's document (PDF, print page, Client view) and in the text summary (Text view, Copy, Client Quote field) an empty "Required is to…" line between two steps is a gap with no dash or number. Blanks at either end, and those right above the closing "Clean the working area" (the unfilled ones every list opens with), are not printed. The text keeps a note to the customer's empty lines too (the PDF already did); `summaryWithoutNumbers` reads on past a gap when the next number follows.

## Verify

**The Support Trainee hears what the Assignee hears** (Elise, 2026-12-20, no
migration; `DISPATCHER_SEAT_KEYS` in shared `notices.ts`,
`supportTraineeNoticeTitle` in shared `dataQuality.ts`,
`tests/support-trainee-notices.test.ts`). A dispatcher under probation
usually sits in `Support Trainee` beside the Assignee. A name added there gets
a `wo_assigned` notice ("Josh added you as Support Trainee on WO-12",
`notifyAssignment` now runs per seat, dedupe key `wo_assigned:trainee:…`);
`MESSAGE_WATCHER_KEYS` (Assignee, Support Trainee, TL, ATL),
`QUOTE_DUE_SEAT_KEYS` (= `DISPATCHER_SEAT_KEYS`), `notifyRequestDecided` and
the vendor portal note read both seats. The inbox already showed the
trainee's work orders (`ASSIGNED_SEAT_KEYS`); pop-ups follow the notices.

**Updates of 2026-12-03** (Elise, no migration; `tests/updates-2026-12-03.test.ts`).
**Notifications:** an ATL, TL or AM (`JOBS_ONLY_NOTICE_ROLES`) is notified about
their own jobs only: By entity widens their lists and approvals, not the inbox
(`seesAllNotices` in `woScope.ts`; After hours still does), and an approval
reminder nobody on the job can decide goes to the other deciders. **Quotes due**
go to the dispatcher in the Assignee seat alone (not TL, ATL or OP Admin); the
inbox also hides the ones sent before, and the Pulse's `quote_owed`, from
everyone else (`OWES_THE_QUOTE`). **Copy:** every field value has a copy button
beside its pencil (`CopyValue` / `copyTextOf` in `fieldEdit.tsx`): the cards,
All fields, and the Work Orders list and Incoming (`CellCopy`), editable or not.
**Last Update** shows its first 3 lines in the list. **Approvals** names every row by the Client WO # (the ClickUp task's name; ours
when there is none), as Incoming does (`shownWo`, `tests/approvals-client-wo.test.ts`).
**Search** lists a work
order as Client WO # (else ours), dispatcher · client · status. **Total Cost** is
required on a quote before Submit, Approve or Send from draft / pending
correction (409 `QUOTE_COST_REQUIRED`, `assertTotalCost`): an amount, or **TBD** ticked.

```
npm run typecheck                     # from app/: tsc over shared, db, api, worker and web (tsc -b); 0 errors
npm test                              # vitest over tests/**/*.test.ts, hermetic (tests/setup.ts), opens no database
npm -w @theone/web run build          # tsc -b && vite build: the bundle Vercel deploys
curl -s http://127.0.0.1:5174/api/health                      # {"ok":true,"auth_mode":"bypass"}
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:5174/api/work-orders   # 401 without a session
```

- Every workspace has a `tsconfig.json`; `npm run typecheck` covers all five
  (`packages/shared`, `packages/db`, `apps/api`, `apps/worker`, `apps/web`) and
  passes with 0 errors. CI (`.github/workflows/ci.yml`, job "typecheck + test")
  runs it and `npm test` on every push, as an optional check since 2026-12-21
  (`continue-on-error`: a failure is shown but never fails the run); it is green only because
  `tests/setup.ts` sets the environment and `config.ts` skips `app/.env` under
  `VITEST`, so never let a test depend on a developer's `.env`.
- The vitest suite under `app/tests/` (65 files, 1171 tests, 6 skipped, on 2026-10-20) is
  the regression net: pure functions and source-text pins, no database and no
  network, so a SQL change still needs a seeded local Postgres, curl and
  headless Chromium screenshots of both themes before it is believed.
- Dev-bypass smoke test: `POST /api/auth/dev-login {"principal_id":"<id>"}`
  (ids from `GET /api/auth/dev-candidates`), keep the cookie, then hit
  `/api/auth/me`, `/api/work-orders`, `/api/admin/users` (403 unless super admin).

## Front-end conventions

- **Two themes** via `data-theme="night"|"day"` on `<html>`; every colour is a
  token in `src/theme/tokens.css`. Never hardcode a colour outside that file
  except brand-mandated ones (Microsoft mark) and the sign-in route bubbles.
- **Icons** are a `<symbol>` sprite in `components/Icon.tsx` used via `<use>`.
- **The top bar replaced the sidebar** (Elise, 2026-11-30; `AppShell.tsx`,
  `.topbar` / `.tnav-*` in `styles/app.css`). Row one: logo, search, After
  hours, Viewing as, assistant, theme, the Notifications bell (its unread
  count) and the initials button (name, role, Sign out). Row two: the pages as
  tabs in the old sidebar order (`NAV`, gated by `NAV_PERM` exactly as
  before); a hidden measuring strip sizes each tab and the row takes as many
  as fit before the search box's right edge, the rest (and Pulse,
  `MORE_ONLY`) under **More**, except **Dashboard** (`ALWAYS_IN_ROW`, Elise
  2026-12-27): it is always in the row, last when it does not fit. Since
  2026-12-31 (Elise) every bar shows one more tab past the search box's edge
  (`rowTabs`): the next in the person's order, and for super admins always
  Approvals (`SUPER_ADMIN_LAST`), drawn last, beside More; a saved order is
  kept; **Admin** is its own tab after More. A work
  order adds a tab with its number (`record` prop, × back to the list); other
  detail routes draw their `breadcrumb` at the top of the page
  (`.canvas-crumbs`). Every page has the full width. Gone with it: the
  sidebar, its collapse (Ctrl+B), `NavIcon`, the wave backdrop
  (`CanvasBackdrop`) and the O-knob scrollbar (`lib/oknob.ts`,
  `OKnobScrollbar`): scrollbars are the browser's own, thin, in
  `--border-strong` (the `data-oknob-own` attributes left in the tree do
  nothing).
  **Each person orders the tabs** (Elise, 2026-12-10, no migration;
  `lib/navOrder.ts`, `tests/nav-order.test.ts`): a row tab, or a page under
  More, is dragged to another place; the labels in order are the user_pref
  `nav.order` of the person signed in (any machine, nobody else's bar). A page
  the order does not name keeps its place after its usual neighbour; **Reset
  tab order** in the initials menu clears it.
- **The logo is OBI** (the rebrand from "The One"): `components/ObiLogo.tsx`, an
  `<svg>` whose viewBox frames the hologram art in `public/brand/OBI-hologram-*-transparent.svg`
  (light by day, dark at night; paths in `lib/brand.ts`), sized by CSS — `.signin-logo`
  in `styles/auth.css`. The top bar's logo slot (`.topbar-brand` in `styles/app.css`)
  holds the OBI badge, `public/brand/obi-logo-header.png` (190×41, with `@2x` / `@3x`
  through `srcset`; `OBI_HEADER_LOGO*` in `lib/brand.ts`, Elise 2026-11-03), at the
  sidebar's width so the trail lines up; on the collapsed 64px rail it crossfades to the
  square mark in the badge's colours (`obi-logo-header-mark.svg`, `OBI_HEADER_MARK`, 36px). The badge
  carries its own light tile, so both themes draw it as is. If the hologram art changes, re-measure the viewBox (comment in the
  component). The same component heads the client and vendor share pages
  (`.cu-pub-logo`); the tab icon is `public/brand/OBI-favicon.svg` and the title
  OBI. The old wordmark PNGs stay in `public/brand/`, referenced nowhere.
- **OBI installs as an app** (Elise, 2026-12-04; `public/manifest.webmanifest`,
  icons in `public/brand/app/`, `tests/installable-app.test.ts`): Edge / Chrome
  offer Install, phones Add to Home Screen. No service worker on purpose: the
  installed app always loads the latest deploy. `ThemeProvider` sets the
  `theme-color` meta to `--topbar-bg`, the installed window's title bar. The Work
  Orders shortcut is `/` (`/work-orders` only redirects there).
- **Pop-ups are OBI's own** (Elise, 2026-12-17; `lib/appDialogs.ts`,
  `components/AppDialogs.tsx`, `tests/app-dialogs.test.ts`): never
  `window.confirm` / `prompt` / `alert` (the test fails on one). Use
  `await askConfirm({title, message, confirmLabel, danger?})`,
  `askText({…, label})` (null = cancelled) or `tell({title, message})`. The one
  the browser must draw itself is "Leave site?" on Add work order.
- Motion is always inside `@media (prefers-reduced-motion: no-preference)` or
  disabled under `reduce`.
- Files are CRLF on disk (`core.autocrlf=true`, no `.gitattributes`); the
  LF→CRLF warnings from git are noise.

## Known gaps / deliberate decisions

- Entra mode has not been exercised against a real tenant yet (no app
  registration existed at build time); the code path is complete and typed.
- Vendors is live (0056 to 0059, 0066, 0069: records, map, workflow, portal);
  the VR - CRM parity items still open are listed at the end of its paragraphs
  above. Invoicing is live since 0045 (Receivables › Invoicing); vendor bills
  since 0047 (Payments › Vendor bills). Receivables › Audit is a browser-side
  prototype (W2-1); since UAT Wave D (M23) it is hidden and Receivables opens
  on Invoicing.
- React Router prints v7 future-flag warnings in the console; harmless.
- `public/brand/logo-the-one-2.png` is an unused leftover of the previous
  logo (committed for safekeeping, referenced nowhere) — safe to delete.
- Product roadmap and open decisions: `product/feature-roadmap.md` (§ "Standing
  risks / open decisions").

## Branches

`phase-0-ground` is the line of record: every migration from 0004 on, the move
to node-postgres and the 2026-10-14 audit batch live there. `main` diverged
from it at `3226570` and carries 48 commits of its own, with migrations 0004
to 0027 under different file names, so the two histories do not fast-forward
and the filename-keyed `_migrations` ledger reads differently on each.
`origin/Primary-Updates*` are earlier review batches. FIX-RUNBOOK.md at the
repo root (W3-6, W6-9) has the order: read the production ledger, reset `main`
to `phase-0-ground`, then protect `main` (pull request, CI green, one review).

## Agent skills

### Issue tracker

GitHub issues on `VistaJordan/TheOne`, driven with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels, unchanged: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` at the repo root plus `docs/adr/`, created lazily by `/domain-modeling`. See `docs/agents/domain.md`.
