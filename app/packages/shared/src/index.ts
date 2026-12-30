// @theone/shared — the single source of truth for cross-boundary types.
// Authored by Agent A; consumed READ-ONLY by @theone/api and @theone/web.
// Web imports these as `import type { ... }` (erased at build time) and never
// imports the DB runtime.

import { permAllows, type PermissionSet } from './permissions';

// ── Status groups ────────────────────────────────────────────────────────────
// Since 0013 the phase groups live in the `status_group_def` table (admins can
// add their own), so the type is an open string. The five every install starts
// with are below; code that needs an order or a fallback uses that list.
// 'pending' (between active and done) means we are blocked on a party outside
// dispatch — client decision, supplier delivery — and no dispatcher effort
// advances the WO.
export type StatusGroup = string;

export const DEFAULT_STATUS_GROUPS = ['open', 'active', 'pending', 'done', 'closed'] as const;

/** One row of `status_group_def` — the vocabulary behind tabs and menus. */
export interface StatusGroupDef {
  code: string;
  label: string;
  position: number;
  is_builtin: boolean;
  /** Statuses currently in the group; present on the admin read. */
  status_count?: number;
}

/**
 * Maps a ClickUp status `type` to our `status_group`.
 * ClickUp: open | custom | done | closed  →  our: open | active | done | closed
 * Canonical name per SPRINT1-SPEC §2 layout comment. (Card A's
 * `STATUS_GROUP_BY_CLICKUP_TYPE` is the same constant — aliased below.)
 */
export const STATUS_GROUP_BY_TYPE: Record<string, StatusGroup> = {
  open: 'open',
  custom: 'active',
  done: 'done',
  closed: 'closed',
};

/** Erratum alias — Card A step 2 name for the same map. */
export const STATUS_GROUP_BY_CLICKUP_TYPE = STATUS_GROUP_BY_TYPE;

// ── Phases (S2) ──────────────────────────────────────────────────────────────
/**
 * The nine lifecycle phases rendered by the WO-detail phase bar. A status maps
 * to exactly one phase, or to `null` for off-pipeline terminal states
 * (`Cancelled / Postponed`), which the bar renders as "no phase".
 */
export type Phase =
  | 'Intake'
  | 'Assessment'
  | 'Quote'
  | 'Approval'
  | 'Scheduled'
  | 'In Progress'
  | 'Parts'
  | 'Done'
  | 'Invoiced';

/** Left-to-right order of the phase bar. `Parts` is the conditional branch. */
export const PHASE_ORDER: readonly Phase[] = [
  'Intake',
  'Assessment',
  'Quote',
  'Approval',
  'Scheduled',
  'In Progress',
  'Parts',
  'Done',
  'Invoiced',
];

/**
 * Status name → phase. Keyed by the seeded `status.name` verbatim (the 17
 * pipeline statuses plus the archive `Invoiced`). The API is the authority:
 * it stamps `phase` onto every `Status` it returns, so the web never needs to
 * import this map — it exists here so both sides agree on the vocabulary.
 */
export const PHASE_BY_STATUS_NAME: Record<string, Phase | null> = {
  'Open': 'Intake',
  'Assessment Sched': 'Assessment',
  'On Site (Assessment)': 'Assessment',
  'Return Trip Needed': 'Assessment',
  'Waiting for Quote': 'Quote',
  'Quote Ready': 'Quote',
  'Waiting for Advice': 'Approval',
  'Waiting for Approval': 'Approval',
  'Approved': 'Approval',
  'Job Sched': 'Scheduled',
  'PM Sched': 'Scheduled',
  'On Site (Job)': 'In Progress',
  'Please Order Parts': 'Parts',
  'Waiting for Parts': 'Parts',
  'Ready to Invoice': 'Done',
  'Done': 'Done',
  // 0213 — KEEP IN STEP with DONE_OR_LATER_STATUS_NAMES.
  'BFI': 'Done',
  'Dispatcher Completed': 'Done',
  'Ops Completed': 'Done',
  'Invoiced Not Paid': 'Invoiced',
  'Invoiced': 'Invoiced',
  'Cancelled / Postponed': null,
  'Cancelled': null,
};

// ── Status ───────────────────────────────────────────────────────────────────
export interface Status {
  id: string;
  name: string;
  group: StatusGroup;
  color: string;
  position: number;
  is_archive: boolean;
  /** 0091: a manager's call — a request-mode person is never offered it
      (`REQUEST_HIDDEN_STATUS_NAMES` in workflow.ts; "Managers only" in Admin). */
  request_hidden: boolean;
  /** S2: lifecycle phase for the detail-page phase bar; null = off-pipeline. */
  phase: Phase | null;
}

/** Compact status descriptor embedded in work-order payloads. */
export interface StatusRef {
  id: string;
  name: string;
  group: StatusGroup;
  color: string;
}

export type Priority = 'urgent' | 'high' | 'normal' | 'low' | null;

// ── Work orders ──────────────────────────────────────────────────────────────
export interface WorkOrderListItem {
  id: string;
  wo_number: string;
  ext_name: string | null;
  title: string;
  client: string | null;
  city: string | null;
  state: string | null;
  trade: string | null;
  billing_entity: string | null;
  nte: number | null;
  priority: Priority;
  /** Rule 2.5.1: the `Emergency` checkbox, projected on every row so the red
      indicator needs no bag fetch. */
  emergency: boolean;
  /** Rules 7.3.x: the `Escalated` checkbox, projected the same way. */
  escalated: boolean;
  /** 0194 · in Done since before Ops Completed existed: billed from Done. */
  done_before_ops: boolean;
  date_received: string | null;
  home_list: string | null;
  status: StatusRef;
  age_days: number | null;
  /** ISO-8601 UTC. Selectable as a list column, hence on the list item. */
  created_at?: string | null;
  updated_at?: string | null;
  /**
   * Values for the CUSTOM columns the caller asked for, keyed `fields.<key>`.
   * Projected on demand rather than shipping the whole `fields` bag: a row can
   * carry ~100 custom keys and the table renders the two that were chosen.
   */
  custom?: Record<string, string | null>;
}

/** One bucket of a grouped list, counted across the whole filtered set (not
    just the page). `key === null` is the "(empty)" bucket. */
export interface WorkOrderGroupCount {
  key: string | null;
  count: number;
  /** 2026-12-24 · with `open_groups`: the group's open status requests,
      waiting and on hold, over the whole group. */
  waiting?: number;
  on_hold?: number;
}

export interface WorkOrderListResponse {
  items: WorkOrderListItem[];
  total: number;
  limit: number;
  offset: number;
  /** Present only when the request asked for a `group_by`. */
  groups?: WorkOrderGroupCount[];
}

// ── The list's field catalogue, filters and saved views (S6) ─────────────────
// The list is no longer a fixed table: columns, filters, grouping and sorting
// are chosen by the user, so the set of addressable FIELDS is data the API
// serves rather than a union the client can hardcode. See
// apps/api/src/services/woFields.ts — that module is the authority; these types
// are the wire shapes both sides agree on.

export type WoFieldType = 'text' | 'number' | 'money' | 'date' | 'datetime' | 'select' | 'boolean';

export interface WoFieldOption {
  value: string;
  label: string;
  color?: string;
  /** Client options only (2026-10-27): the Comps (billing entities) the
      client works under — from its account teams and check-in rows. Empty /
      absent = not known. `clientOptionsForComp` filters on it. */
  comps?: string[];
}

export interface WoFieldDescriptor {
  /** A promoted column (`client`) or a custom field (`fields.<key>`). */
  key: string;
  label: string;
  type: WoFieldType;
  /** Section heading in the field picker. */
  group: string;
  options?: WoFieldOption[];
  custom?: boolean;
  sortable: boolean;
  numeric?: boolean;
  /** Custom fields only: the raw field_def type ('short_text', 'long_text',
      'phone', 'url', 'formula', 'attachment', …). `type` says how a value
      COMPARES; the subtype says how it should be EDITED. */
  subtype?: string;
  /** 0055 · derived at read time (location, completed_on, …): never editable,
      and delivered in a list row's `custom` map under its own key. */
  computed?: boolean;
  /** 0084 (#17) · may go out on a shared Client Update (Admin › Custom
      fields' "Client-safe"; the core columns follow `defaultClientSafe`). */
  client_safe?: boolean;
}

export interface WoFieldCatalogue {
  fields: WoFieldDescriptor[];
  default_columns: string[];
}

/** Every test the filter builder offers. `is_set`/`is_not_set` take no value;
    `between` takes two; `in`/`not_in` take a list. */
export type WoFilterOp =
  | 'is_set'
  | 'is_not_set'
  | 'eq'
  | 'neq'
  | 'contains'
  | 'not_contains'
  | 'starts_with'
  | 'ends_with'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'in'
  | 'not_in'
  | 'is_true'
  | 'is_false';

export interface WoFilterRule {
  field: string;
  op: WoFilterOp;
  /** `between` takes a pair, `in`/`not_in` a list, the rest a scalar. */
  value?: string | number | boolean | Array<string | number> | null;
  /** How this rule joins the one before it. Absent on every rule = the set's
      `match` governs the whole list, which is what the saved-view filter UI
      still writes. AND binds tighter than OR, so a run of ANDs is one group
      and OR separates the groups — see compileFilters. Ignored on rule 0. */
  join?: 'and' | 'or';
}

export interface WoFilterSet {
  match: 'all' | 'any';
  rules: WoFilterRule[];
}

export interface WoSort {
  field: string;
  dir: 'asc' | 'desc';
}

/** A saved arrangement of the list: columns, filters, grouping, sorting. */
export interface SavedView {
  id: string;
  name: string;
  entity: string;
  columns: string[];
  filters: WoFilterSet;
  group_by: string | null;
  sort: WoSort | null;
  is_shared: boolean;
  position: number;
  owner: { id: string; name: string };
  /** False when the view is somebody else's shared view — read-only here. */
  can_edit: boolean;
  created_at: string;
  updated_at: string;
}

/** Result of a bulk edit: how many rows actually changed, and what was asked. */
export interface BulkUpdateResult {
  requested: number;
  updated: number;
  /** WO numbers the patch could not be applied to, with the reason. */
  skipped: { wo_number: string; reason: string }[];
}

/** One row's outcome from an import run (including a dry run). */
export interface ImportRowResult {
  row: number;
  wo_number: string | null;
  action: 'create' | 'update' | 'skip' | 'error';
  message?: string;
}

export interface ImportResult {
  dry_run: boolean;
  created: number;
  updated: number;
  skipped: number;
  errored: number;
  rows: ImportRowResult[];
  /** 2026-11-30 · SharePoint files new work orders in folders (the
      Integrations switch and Settings › SharePoint folders › a folder per new
      work order are both on), so the dialog offers the choice for this file. */
  sharepoint_folders_offered?: boolean;
}

// ── Automations (the rules engine) ───────────────────────────────────────────
// A rule is When (trigger) → If (conditions) → Then (actions). Conditions reuse
// the list's WoFilterSet verbatim — one filter vocabulary for the whole app.
// The server (apps/api/src/services/automations.ts) is the authority; these are
// the wire shapes.

/** 'manual' = the rule never fires on its own — operators enroll selected
    records from the list (the HubSpot "trigger manually" model). */
export type AutomationTriggerKind = 'created' | 'changed' | 'manual';

/** What kind of record a rule runs over. Work orders are live; the other three
    are reserved for their modules (Vendors/Invoicing are placeholders today). */
export type AutomationEntity = 'work_order' | 'vendor' | 'quote' | 'invoice';

export interface AutomationTrigger {
  kind: AutomationTriggerKind;
  /** Catalogue key ('status', 'priority', 'fields.<key>', …) for 'changed'.
      Null/absent = ANY field changing fires the rule. */
  field?: string | null;
  /** Only fire when the field changed TO this value (string-compared,
      case-insensitive). Null/absent = any new value. */
  to?: string | null;
  /** How the new value is tested against `to`. 'eq'/absent = exact match; the
      comparisons are for money/number fields ("changed to more than 500"). */
  to_op?: 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | null;
  /** Compare the new value against ANOTHER field's current value instead of
      the constant in `to` ("Cost changed to more than NTE" — rule 1.5.2).
      Both fields must be money/number; `to` is ignored when this is set. */
  to_field?: string | null;
  /** Wait this long after the trigger before acting (0/absent = immediately).
      Conditions are evaluated AFTER the wait — "if the quote is still not
      ready" — and another matching change restarts the clock. Timers are DB
      rows (automation_pending), so they survive an API restart. */
  delay_minutes?: number | null;
}

/** What one action does. Absent = 'set_field' (every rule saved before
    approval tasks existed). */
export type AutomationActionKind = 'set_field' | 'approval_task';

/**
 * One thing the rule does. 'set_field': set `field` to `value` (null clears
 * it). 'approval_task': raise an approval task on the work order — `field` is
 * the literal 'approval_task', `value` the task type (ApprovalTaskType) and
 * `assign_role` the role code whose inbox it lands in (null = any approver).
 * `field`/`value` stay filled in both shapes so run logs and summaries read
 * one way.
 */
export interface AutomationAction {
  kind?: AutomationActionKind;
  field: string;
  value: string | null;
  assign_role?: string | null;
}

/** The sentinel `field` of an 'approval_task' action. */
export const APPROVAL_TASK_ACTION_FIELD = 'approval_task';

export interface AutomationItem {
  id: string;
  name: string;
  enabled: boolean;
  entity: AutomationEntity;
  trigger: AutomationTrigger;
  conditions: WoFilterSet;
  actions: AutomationAction[];
  run_count: number;
  last_run_at: string | null;
  created_at: string;
  updated_at: string;
}

/** What POST /automations/:id/enroll did with the selection. */
export interface AutomationEnrollResult {
  requested: number;
  /** Conditions held; actions were applied now. */
  applied: number;
  /** The rule has a wait — a timer was armed instead of acting now. */
  queued: number;
  /** Conditions did not match, or the work order was gone. */
  skipped: number;
  errored: number;
}

export interface AutomationRunItem {
  id: number;
  automation_id: string;
  wo_number: string | null;
  /** 'skipped' = a delayed rule came due but its conditions no longer held. */
  outcome: 'applied' | 'error' | 'skipped';
  /** What happened, for the run log: fields written, or the error message. */
  detail: Record<string, unknown> | null;
  created_at: string;
}

export interface Membership {
  list_id: string;
  list_name: string;
  is_home: boolean;
}

export interface WorkOrderDetail {
  /** 2026-12-29 · the kinds of approval this viewer decides here because they
      are assigned to it. Set per viewer by GET /work-orders/:id. */
  assigned_approvals?: import('./permissions').AssignedApprovalSection[];
  /** 2026-11-19 · this OP Admin moves the status / checks in directly and
      decides the dispatchers' requests here (OBI → Ecotrak off, named in
      the OP Admin field). Set per viewer by GET /work-orders/:id. */
  oa_interim?: boolean;
  /** 2026-12-27 · opened from Site history, not one of the viewer's own: they
      read it and change nothing. Set per viewer by GET /work-orders/:id. */
  view_only?: import('./siteHistory').WoViewOnly | null;
  id: string;
  wo_number: string;
  ext_name: string | null;
  title: string;
  description: string | null;
  client: string | null;
  city: string | null;
  state: string | null;
  trade: string | null;
  billing_entity: string | null;
  nte: number | null;
  priority: Priority;
  date_received: string | null;
  status: StatusRef;
  fields: Record<string, unknown>;
  memberships: Membership[];
  recent_activity: ActivityEntry[];
  /** S2: the money block powering the NTE meter + financial rows. */
  money: Money;
  /** 0025: a status change requested under rule 2.4.1 — pending, or decided
      and not yet acknowledged by whoever asked. Null when there is none. */
  status_change: StatusChangeState | null;
  /** Rule 7.1.1: the open acceptance task on a new work order — a manager
      has yet to accept and assign it (or reject it). Null once decided. */
  acceptance: AcceptanceState | null;
  /** Which quote / payment actions this WO's status allows (allowedWoActions). */
  actions: WoActionMap;
  /** 2026-11-16: the Client NTE follows Ecotrak (linked, "Ecotrak → OBI" on) —
      drawn read-only, and Request NTE increase is not offered. */
  nte_synced?: boolean;
  /** 2026-12-27: the quote is submitted, so the Trade is held (tradeRules.ts). */
  trade_locked?: boolean;
  /** UAT Wave C (M9): every phase the work order has been in (its status
      history plus now). Absent = unknown. */
  phases_visited?: Phase[];
  /** 2026-12-27 · the same for the header's progress bar, which splits Approval
      into Waiting for Approval and Approved. The bar ticks only these. */
  steps_visited?: import('./progressSteps').ProgressStep[];
  /** 2026-11-30 · who raised it (a person or a system actor) and how, read
      from its `created` activity row. */
  created_by?: import('./createdBy').WoCreatedBy | null;
  /** 0278 · who put it on hold and when, while On Hold is ticked. */
  on_hold?: { name: string | null; at: string } | null;
  /** 0169 · Yoda's payment page (the PPR link) for this work order's ClickUp
      task (`/payment?customTaskId=WO-…`); null until the work order has a
      ClickUp task (or an imported `26. PPR Link`). */
  ppr_link?: string | null;
}

// ── Money (S2) ───────────────────────────────────────────────────────────────
/**
 * Derived financial summary for one work order. Every member is a plain number
 * (never a string) or `null` when the underlying field is absent/non-numeric.
 * `marginPct` is a percentage (44.7 means 44.7%), not a fraction.
 */
export interface Money {
  nte: number | null;
  quote: number | null;
  cost: number | null;
  invoiced: number | null;
  profit: number | null;
  marginPct: number | null;
}

// ── Feed (S2) ────────────────────────────────────────────────────────────────
/** Principal reference as it appears in the feed (`name`, not `display_name`). */
export interface FeedActor {
  id: string;
  name: string;
  kind: 'human' | 'service';
}

/** A comment/update — the client-visibility boundary lives here. Since 0052
 *  a message may have come in FROM the client (`source: 'client'`): then there
 *  is no principal author and `external_author` names who wrote it. */
export interface FeedComment {
  type: 'comment';
  id: string;
  author: FeedActor | null;
  source: 'staff' | 'client';
  external_author: string | null;
  client_visible: boolean;
  body: string;
  created_at: string;
}

/** A status transition replayed from the activity log. */
export interface FeedStatusChanged {
  type: 'status_changed';
  id: string;
  actor: FeedActor;
  before: { status_name: string | null };
  after: { status_name: string | null };
  created_at: string;
}

/** The work order's creation event. `via` = intake channel when recorded. */
export interface FeedCreated {
  type: 'created';
  id: string;
  actor: FeedActor;
  via: string | null;
  created_at: string;
}

export type FeedItem = FeedComment | FeedStatusChanged | FeedCreated;

/** GET /api/work-orders/:id/feed — newest-first. */
export interface FeedResponse {
  items: FeedItem[];
  total: number;
}

/** POST /api/work-orders/:id/comments — 201 response. */
export interface CommentCreatedResponse {
  item: FeedComment;
}

// ── Messages / Quo mirror (S3) ───────────────────────────────────────────────
// The Messages tab mirrors the dispatcher↔technician Quo (OpenPhone) conversation
// for a work order. It is the EXTERNAL tech channel and is never client-visible —
// which is why no member below carries a `client_visible` flag (cf. FeedComment).
// `direction` is always relative to US: 'in' = from the technician,
// 'out' = from the dispatcher.

export type QuoDirection = 'in' | 'out';

/** One line of a call transcript, as delivered by Quo. */
export interface QuoTranscriptLine {
  speaker: string;
  line: string;
}

/** One MMS attachment: `name` is the file name, `label` the thumbnail badge. */
export interface QuoMedia {
  name: string;
  label: string;
}

/** A phone call. The UI renders the first lines of `transcript` and derives its
 *  "N more lines" affordance from `transcript.length`. */
export interface ThreadCall {
  type: 'call';
  id: string;
  direction: QuoDirection;
  duration_seconds: number | null;
  ai_summary: string | null;
  transcript: QuoTranscriptLine[];
  occurred_at: string;
}

/** An SMS/MMS. `media` is empty for a plain text. `pending_sync` marks a message
 *  composed in The One that the real Quo pipe has not sent yet (S3 always). */
export interface ThreadMessage {
  type: 'message';
  id: string;
  direction: QuoDirection;
  body: string;
  media: QuoMedia[];
  delivered: boolean;
  pending_sync: boolean;
  occurred_at: string;
}

/** A job-segment boundary (one tech visit). `occurred_at` mirrors `started_at`
 *  so every ThreadItem sorts on one field. */
export interface ThreadSegment {
  type: 'segment';
  id: string;
  label: string;
  started_at: string;
  occurred_at: string;
}

export type ThreadItem = ThreadCall | ThreadMessage | ThreadSegment;

/** The vendor (technician) on the other end of the line. */
export interface ConversationVendor {
  id: string;
  name: string;
  phone: string | null;
  trades: string[];
}

/** Counts powering the right rail: `texts` excludes MMS, `photos` is the total
 *  number of media attachments across every message. */
export interface ConversationCounts {
  calls: number;
  texts: number;
  photos: number;
}

export interface Conversation {
  id: string;
  vendor: ConversationVendor;
  quo_line_label: string | null;
  claimed_by: string | null;
  counts: ConversationCounts;
  /** Timestamp of the earliest call/message, or null on an empty thread. */
  first_contact: string | null;
  /** Timestamp of the latest call/message, or null on an empty thread. */
  last_activity: string | null;
}

/** GET /api/work-orders/:id/messages — `items` is OLDEST-FIRST (a chat log
 *  reads down the page). `conversation: null` = no Quo line linked to this WO. */
export interface MessagesResponse {
  conversation: Conversation | null;
  items: ThreadItem[];
}

/** POST /api/work-orders/:id/messages/quo — 201 response. */
export interface MessageCreatedResponse {
  item: ThreadMessage;
}

// ── Messages on the work order (0052) ────────────────────────────────────────
// The Messages tab's own thread: internal and client-visible messages on every
// work order (vocabulary and rules in ./messaging), plus the Quo technician
// thread above when one is linked, so the tab is one round trip.

/** GET /api/work-orders/:id/messages — `items` is OLDEST-FIRST. */
export interface WoMessagesResponse {
  items: WoMessage[];
  /** The client CMMS this work order is linked to, or null. */
  client_system: ClientSystem | null;
  quo: MessagesResponse;
  /** 0205 · photos and videos can be sent (file storage is set up and on). */
  storage_ready: boolean;
}

/** POST (201) / PATCH (200) /api/work-orders/:id/messages[/:messageId]. */
export interface WoMessageResponse {
  item: WoMessage;
}

// ── Roles & gates (S4) ───────────────────────────────────────────────────────
// There is no auth until S5. Until then the acting principal (X-Actor-Id, or the
// seeded Jordan Brown admin) carries a free-text `principal.role` and THAT is the
// permission. Both gates below are checked server-side; the web renders a gated
// control LOCKED WITH A TOOLTIP, never hidden (product/quotes-payments.md §3.5).

export type Role = 'om' | 'senior_om' | 'atl' | 'tl' | 'am' | 'admin' | 'ap';

/** Build / edit / submit a quote — Senior OM and above (§4 permission refinement). */
export const QUOTE_EDIT_ROLES: readonly string[] = ['senior_om', 'atl', 'tl', 'am', 'admin'];

/** Approve, reject and send a quote to the client CMMS — ATL and above (§1). */
export const QUOTE_APPROVE_ROLES: readonly string[] = ['atl', 'tl', 'am', 'admin'];

// ── S5 · the role vocabulary ────────────────────────────────────────────────
// Still free text on `principal.role`, but no longer arbitrary: the admin
// console validates every assignment against this list, so a typo cannot
// silently create a role that passes no gate and is impossible to debug.
// A future migration turns this into a table; the codes are the contract.

export const ROLE_CODES: readonly string[] = [
  'om',
  'senior_om',
  'atl',
  'tl',
  'am',
  'admin',
  'ap',
];

export const ROLE_LABELS: Record<string, string> = {
  om: 'OM (dispatcher)',
  senior_om: 'Senior OM',
  atl: 'ATL',
  tl: 'Team Lead',
  am: 'Account Manager',
  admin: 'Admin',
  ap: 'Accounts Payable',
  service: 'Service account',
};

// ── S5 · authentication ─────────────────────────────────────────────────────

export type AuthMode = 'entra' | 'bypass';
export type UserStatus = 'invited' | 'active' | 'disabled';

/** A principal as the session endpoints describe it. */
export interface SessionUser {
  id: string;
  name: string;
  email: string | null;
  role: string | null;
  is_super_admin: boolean;
  status: UserStatus;
}

export interface MeResponse {
  authenticated: boolean;
  auth_mode: AuthMode;
  user: SessionUser | null;
  acting_as: SessionUser | null;
  is_impersonating?: boolean;
}

/** One row in Admin › Users. */
export interface AdminUserItem extends SessionUser {
  initials: string | null;
  last_login_at: string | null;
  has_signed_in: boolean;
  active_sessions: number;
  /** 0072 · the clients assigned to this person (`principal_client`). Their
      work orders count as theirs wherever "Which work orders" is Only theirs. */
  clients: UserClient[];
}

/** 0072 · one client on a person's list. */
export interface UserClient {
  id: string;
  name: string;
}

/** GET / PUT /admin/users/:id/clients. */
export interface UserClientsResponse {
  user: AdminUserItem;
  clients: UserClient[];
}

export interface RoleInfo {
  code: string;
  label: string;
  capabilities: { quote_edit: boolean; quote_approve: boolean };
}

// ── Work-order action policy (gap analysis G-W01) ────────────────────────────
// ONE table says which quote / payment actions a work order's STATUS allows.
// The API enforces it (403 WO_STATUS_BLOCKED) and serves the result on the WO
// detail as `actions`, so the web renders a blocked control LOCKED WITH THE
// REASON (§3.5) and never re-derives the rule. WHO may do a thing is the
// permission tree (0015); WHEN the work order lets them is this table.

export type WoAction =
  | 'quote.create'
  | 'quote.edit'
  | 'quote.submit'
  | 'quote.approve'
  | 'quote.send'
  | 'quote.client_decide'
  | 'quote.new_round'
  | 'payment.request'
  | 'payment.process';

export const WO_ACTIONS: readonly WoAction[] = [
  'quote.create',
  'quote.edit',
  'quote.submit',
  'quote.approve',
  'quote.send',
  'quote.client_decide',
  'quote.new_round',
  'payment.request',
  'payment.process',
];

export interface WoActionState {
  allowed: boolean;
  /** Human reason when blocked (tooltip text); null when allowed. */
  reason: string | null;
}

export type WoActionMap = Record<WoAction, WoActionState>;

const QUOTE_BUILD_ACTIONS: readonly WoAction[] = [
  'quote.create',
  'quote.edit',
  'quote.submit',
  'quote.approve',
  'quote.send',
];

/**
 * Which actions a WO status allows. Mirrors the lifecycle in
 * product/wo-lifecycle.md and Yoda's "finished WO" guard:
 *   · quoting is open through In Progress / Parts and in Done (the quote is
 *     one of the things Ops Completed waits for), closed from Ops Completed on;
 *   · the client's decision can still be recorded late (Done);
 *   · a new round opens after client approval, while the job is still live;
 *   · payment REQUESTS run through Done (AP pays techs at final soft close) and
 *     stop at Invoiced / Canceled;
 *   · AP PROCESSING of an existing request is never blocked by status.
 */
export function allowedWoActions(statusName: string, phase: Phase | null): WoActionMap {
  const name = statusName.trim().toLowerCase();
  // Both spellings: the ClickUp-era "!! canceled/postponed" and the 18-status
  // vocabulary's "Cancelled / Postponed". A status the phase map does not know
  // (one an admin added or renamed) is NOT a cancellation: it stays live
  // rather than locking every quote and payment action on the work order.
  const canceled = /^\W*cancel+ed(\s*\/\s*postponed)?$/.test(name);
  const invoiced = phase === 'Invoiced';
  const done = phase === 'Done';
  const live = !canceled && !invoiced && !done;
  // 0213: BFI and Dispatcher Completed are still being written and corrected.
  const quoting = live || name === 'done' || name === 'bfi' || name === 'dispatcher completed';
  const label = statusName.trim();

  const map = {} as WoActionMap;
  const set = (a: WoAction, allowed: boolean, reason: string) => {
    map[a] = { allowed, reason: allowed ? null : reason };
  };

  for (const a of QUOTE_BUILD_ACTIONS) {
    set(
      a,
      quoting,
      canceled
        ? `Quotes are closed — the work order is ${label}`
        : `Quotes are closed once a work order reaches ${label}`,
    );
  }
  set(
    'quote.client_decide',
    live || done,
    canceled
      ? `The work order is ${label}`
      : `The client decision cannot be recorded on an ${label} work order`,
  );
  // Elise, 2026-12-09 · proposed work may be added until Ops Completed (it
  // is moved into Incurred once corrected or approved), so the next round
  // opens wherever quoting is open.
  set('quote.new_round', quoting, `Proposed work is closed once a work order reaches ${label}`);
  set(
    'payment.request',
    live || done,
    canceled
      ? `Payments cannot be requested — the work order is ${label}`
      : `Payments cannot be requested on a finished work order (${label})`,
  );
  set('payment.process', true, '');
  return map;
}

/** What a person who may unlock quotes (`mayUnlockQuote`) does on an existing
    quote whatever the work order's status, so an unlocked quote can be edited
    and taken through its steps again (Elise, 2026-12-16). Starting a quote and
    Add proposed work still follow the status. */
export const QUOTE_UNLOCKER_ACTIONS: readonly WoAction[] = [
  'quote.edit',
  'quote.submit',
  'quote.approve',
  'quote.send',
  'quote.client_decide',
];
export function quoteActionsFor(actions: WoActionMap, mayUnlock: boolean): WoActionMap {
  if (!mayUnlock) return actions;
  const map = { ...actions };
  for (const a of QUOTE_UNLOCKER_ACTIONS) map[a] = { allowed: true, reason: null };
  return map;
}

// ── Principals (S4.1 · "Viewing as" switcher) ────────────────────────────────
// GET /api/principals is the pre-auth read surface behind the role switcher:
// until S5 there is nothing to log into, so the client picks the acting
// principal and sends it as X-Actor-Id. `role` is `principal.role` VERBATIM
// (free text in v0), which is why it is a plain string, not `Role`.

/** One principal as the switcher lists it (`name`, not `display_name`). */
export interface PrincipalListItem {
  id: string;
  name: string;
  kind: 'human' | 'service';
  role: string | null;
}

/** GET /api/principals — humans only, ordered by name. */
export interface PrincipalsResponse {
  items: PrincipalListItem[];
}

// ── Quotes (S4 → Yoda parity) ────────────────────────────────────────────────
// Lifecycle:
//   draft → pending_approval → approved → sent → client_approved | client_declined
//   draft → pending_correction → pending_approval   (a dispatcher's quote: a
//                              manager corrects it, then submits it — quoteSubmit.ts)
//   reject (atl+)            : pending_correction | pending_approval | approved → draft (rev++)
//   cancel-submission (atl+) : sent → approved
//   new round (senior_om+)   : client_approved → draft, round++ (previous rounds locked)
export type QuoteStatus =
  | 'draft'
  | 'pending_correction'
  | 'pending_approval'
  | 'approved'
  | 'sent'
  | 'client_approved'
  | 'client_declined';
export type QuoteSectionKind = 'incurred' | 'option';
/** Yoda LineItemType: Labor, Materials, Service, Fees, Discount (+ part). A
    `discount` line's amount is NEGATIVE by type — the input stays positive. */
export type QuoteLineType = 'service' | 'labor' | 'part' | 'material' | 'fee' | 'discount' | 'trip';
/** D1 — Yoda prices each option as (incurred + option) × (1 + tax%); RULE B
    (options only, no incurred, no tax) is kept behind the flag. */
export type QuoteTotalRule = 'incurred_plus_option' | 'options_only';

/**
 * One row of a section's line-item table. `amount` is COMPUTED
 * (qty × rate × (ot ? 1.5 : 1)) and never stored — see computeQuoteTotals().
 * `day_value` is the Day column's selected value verbatim; no math is done on
 * it anywhere (semantics TBD pending the real quote-builder import).
 */
export interface QuoteLine {
  id: string;
  line_type: QuoteLineType;
  description: string;
  qty: number;
  rate: number;
  /** Legacy verbatim Day text (S4). Prefer `day`. */
  day_value: string | null;
  /** Yoda `Day` — groups lines "Day N –" on multi-day jobs. */
  day: number | null;
  ot: boolean;
  /** 0048 · unit of measure ('hr', 'ea', 'trip'); free text, may be null. */
  uom: string | null;
  /** 0048 · per-line tax and markup, as percentages. 0 = none. */
  tax_pct: number;
  markup_pct: number;
  position: number;
  /** qty × rate × (1 + markup) × (ot ? multiplier : 1), computed; signed:
      negative for `discount` lines. */
  amount: number;
  /** amount × tax_pct, computed. */
  tax: number;
}

/** 0048 · what the printed document calls itself. */
export const QUOTE_DOCUMENT_TYPES = ['quote', 'proposal', 'estimate'] as const;
export type QuoteDocumentType = (typeof QUOTE_DOCUMENT_TYPES)[number];
export const QUOTE_DOCUMENT_TYPE_LABELS: Record<QuoteDocumentType, string> = {
  quote: 'Quote',
  proposal: 'Proposal',
  estimate: 'Estimate',
};

/** The units the builder offers; anything else may be typed. */
export const QUOTE_UOMS = ['hr', 'ea', 'trip', 'day', 'lot', 'ft', 'sq ft'] as const;

/** 0048 · the rates a quote was priced with, and where they came from. */
export interface QuoteRates {
  /** Applied to a line flagged OT. From the contract when one covers the
      work order, else the house ×1.5. */
  ot_multiplier: number;
  standard: number | null;
  overtime: number | null;
  trip_charge: number | null;
  markup_pct: number | null;
  contract: { id: string; name: string } | null;
}

/**
 * INCURRED (work already performed) or one PROPOSED option. `label` is the
 * derived option letter ("Option A"), computed from `position` among the option
 * sections — the letter is never stored, so deleting A promotes B.
 * `subtotal` is the sum of the section's computed line amounts.
 */
export interface QuoteSection {
  id: string;
  kind: QuoteSectionKind;
  /** Derived: 'Incurred' for the incurred section, 'Option A' / 'Option B' … */
  label: string;
  name: string | null;
  narrative_reported: string | null;
  scope_lines: string[];
  /** 0146 · the section's own "Equipment & part specs" (internal, never
      printed) and its note to the customer (printed under the section). */
  specs: string | null;
  note_to_customer: string | null;
  /** 0246 · a multi-day job's note per day (item 0 = Day 1). */
  day_notes?: string[];
  include_in_summary: boolean;
  position: number;
  /** Submission round (Yoda: one QuoteSection per round). 1 = the first quote. */
  round: number;
  /** Locked once its round was decided — the builder renders it read-only. */
  locked: boolean;
  /** Set on the option the client approved (Yoda IsAdminApproved). */
  approved_at: string | null;
  approved_by: ActivityActor | null;
  /** Yoda RejectionMessage — why this option was declined, when it was. */
  rejection_note: string | null;
  lines: QuoteLine[];
  subtotal: number;
}

/** One entry of `totals.option_totals` — the money rail's per-option row. */
export interface QuoteOptionTotal {
  section_id: string;
  label: string;
  name: string | null;
  include_in_summary: boolean;
  /** The option's own lines. */
  total: number;
  /** Sales tax on this option's price (0 under options_only). */
  tax: number;
  /** The client price of choosing THIS option: rule-dependent, see QuoteTotalRule. */
  grand_total: number;
}

/**
 * Every number on the quote screen, computed in ONE place (computeQuoteTotals).
 *
 * `grand_total` depends on `total_rule`:
 *   incurred_plus_option (Yoda, default) — the approved option's grand total when
 *     one is approved, else the FIRST included option's: (incurred + option) × (1 + tax%).
 *   options_only (RULE B) — Σ included option totals, incurred is context, no tax.
 */
export interface QuoteTotals {
  total_rule: QuoteTotalRule;
  incurred_subtotal: number;
  option_totals: QuoteOptionTotal[];
  grand_total: number;
  /** Computed $ amount of sales tax inside `grand_total`. */
  sales_tax: number;
  /** 0048 · the per-line taxes of the included options, added into the
      grand total beside the manual sales tax. 0 until a line carries a rate. */
  line_tax: number;
  sales_tax_pct: number;
  /** 2026-12-16 · what the % is charged on, and the incurred amount it is
      charged on (all of it, or its Material lines). */
  tax_basis: import('./quoteTax').QuoteTaxBasis;
  incurred_taxable: number;
  /** Which option `grand_total` prices (null when there is no option). */
  priced_section_id: string | null;
  nte: number | null;
  total_cost: number | null;
  profit: number | null;
  margin_pct: number | null;
}

/** The client-facing text block. `pinned` non-null = hand-edited, auto-sync off. */
export interface QuoteSummary {
  auto: string;
  pinned: string | null;
}

/** What the ACTING principal may do with this quote right now (role only — the
    WO-status gate rides separately on `wo_actions`). */
export interface QuotePermissions {
  can_edit: boolean;
  can_approve: boolean;
  /** Record the client's approve / decline on a sent quote. */
  can_client_decide: boolean;
  /** 0083 (D2): the viewer submitted this quote and is not a super admin, so
      Approve and Send are theirs to watch, not to press (403 SELF_APPROVAL). */
  self_approval: boolean;
  /** 0083 (#23): the quote's total is above the work order's NTE — Send is
      refused (409 QUOTE_OVER_NTE) until the NTE is raised. */
  over_nte: boolean;
  /** Where this person's Submit takes the quote from its current status
      (`quoteSubmitTarget`): 'pending_correction' for a dispatcher's draft,
      'pending_approval' for a manager's; null when Submit is not theirs to
      press here (a dispatcher while the quote waits for correction, or a
      status with no Submit). Absent on an older API. */
  submit_target?: 'pending_correction' | 'pending_approval' | null;
  /** 2026-11-10 (Elise): the viewer submitted this quote and it still waits
      for correction or approval, so they may take it back to draft to edit
      (POST …/quote/retract). False once it is approved or sent. */
  can_retract?: boolean;
  /** 2026-11-16 (Elise) · the most this person may send to a client on their
      own (`quoteSendLimitFor`), null = no limit. Absent on an older API. */
  send_limit?: number | null;
  /** 2026-11-16 (Elise) · Labor and Trip rates the price list sets are
      read-only for this person (`cardRatesLockedFor`: the dispatchers).
      Absent on an older API. */
  card_rates_locked?: boolean;
  /** The quote's dearest option is above `send_limit`: Approve and Send are
      refused (403 QUOTE_SEND_LIMIT); the person submits it for approval. */
  over_send_limit?: boolean;
  /** 2026-12-10 (Elise) · Send to client: the quote-approve grant, or OP Admin
      (`maySendQuote`: OA, TL, ATL and above). Absent on an older API. */
  can_send?: boolean;
  /** 2026-12-10, 2026-12-16 (Elise) · a TL, ATL or above may unlock the quote
      (POST …/quote/unlock): any status but draft, and a draft whose earlier
      work is locked. */
  can_unlock?: boolean;
}

/** Yoda LaborRate for the WO's (billing entity, FM, trade) combo — null when none. */
export interface LaborRate {
  id: string;
  billing_entity: string | null;
  fm: string | null;
  trade: string | null;
  tech_rate: number | null;
  helper_rate: number | null;
  trip_rate: number | null;
  afterhours_rate: number | null;
  holiday_rate: number | null;
  is_sales_tax_required: boolean;
}

/** GET …/quote/sales-tax — the derived rate (Yoda QuoteSalesTaxEngine). */
export interface SalesTaxLookup {
  required: boolean;
  pct: number;
  zip: string | null;
  source: 'labor_rate_not_required' | 'entity_not_taxed' | 'cache' | 'provider' | 'state_fallback' | 'unavailable';
}

/** Quote history (Elise, 2026-11-19): one saved version of the work order's
    quote — what was submitted, approved, sent, or decided by the client — kept
    whole on the activity log (since 2026-11-16) or in quote_revision_snapshot
    (sent / client decisions, since 0076), rebuilt as a Quote so the client
    document draws it exactly as it stood. Read-only. */
export type QuoteHistoryEvent =
  | 'submitted_for_correction'
  | 'submitted'
  | 'approved'
  | 'sent'
  | 'client_approved'
  | 'client_declined';

export const QUOTE_HISTORY_EVENT_LABELS: Record<QuoteHistoryEvent, string> = {
  submitted_for_correction: 'Submitted for correction',
  submitted: 'Submitted for approval',
  approved: 'Marked as correct',
  sent: 'Sent to the client',
  client_approved: 'Client approved',
  client_declined: 'Client declined',
};

export interface QuoteHistoryEntry {
  /** a:<activity row> or r:<revision snapshot>. */
  id: string;
  at: string;
  event: QuoteHistoryEvent;
  by: string | null;
  grand_total: number;
  /** The version as a Quote (sections, totals, document fields as they stood). */
  quote: Quote;
}

export interface QuoteHistoryResponse {
  items: QuoteHistoryEntry[];
}

export interface Quote {
  id: string;
  task_id: string;
  wo_number: string;
  /** 0048 · Q-SFM-2026-0001: per billing entity per year, never reused. */
  number: string | null;
  /** Legacy: the printed document is named by `document` since 2026-12-27. */
  document_type: QuoteDocumentType;
  /** 0268 · what the client's document is called (quoteDocument.ts). */
  document: import('./quoteDocument').QuoteDocumentRef;
  currency: string;
  bill_to: string | null;
  ship_to: string | null;
  /** 0048 · the multiplier and default rates this quote is priced with. */
  rates: QuoteRates;
  status: QuoteStatus;
  /** 2026-12-03 · how the quote is corrected (quotePath.ts); live while a draft. */
  correction_path: import('./quotePath').QuotePath;
  /** Elise, 2026-12-14 · the work order is a BFI job (isBfiJob): the quote is
      corrected by a manager and never goes to the client. */
  bfi_job: boolean;
  /** A technician is on site now. */
  on_site: boolean;
  rev: number;
  /** The round currently being built / decided. */
  current_round: number;
  total_rule: QuoteTotalRule;
  sales_tax_pct: number;
  /** 0255 · somebody set the % (0 included); false = still to be answered. */
  sales_tax_set: boolean;
  /** 2026-11-04 · only an SFM work order's quote carries tax (quoteTaxApplies);
      false = the sales tax % and line taxes are ignored and not drawn. */
  tax_applies: boolean;
  /** 2026-12-16 · the % is charged on every line, or on Material lines only. */
  tax_basis: import('./quoteTax').QuoteTaxBasis;
  is_cost_tbd: boolean;
  /** 0229 · the Incurred part charges nothing (Elise, 2026-12-09). */
  no_incurred_charges: boolean;
  /** Legacy, quote-wide (before 0146). 0146 moved them onto the Incurred
      section; non-null only on a quote that had no live Incurred section. */
  specs: string | null;
  note_to_customer: string | null;
  created_by: ActivityActor | null;
  approved_by: ActivityActor | null;
  sent_by: ActivityActor | null;
  sent_at: string | null;
  /** The option section the client approved (null until client_approved). */
  approved_section_id: string | null;
  client_decided_at: string | null;
  client_decided_by: ActivityActor | null;
  client_decision_note: string | null;
  client_approved_on_site: boolean;
  /** 0109: which kind of decline (null unless client_declined). */
  client_decline_kind: import('./workflow').QuoteDeclineKind | null;
  /** 0109: proposed options a BFI decline took off the live quote and that
      "Restore removed options" can still bring back (0 = none). */
  bfi_removed_options: number;
  created_at: string;
  updated_at: string;
  /** Live sections only (soft-deleted declined siblings are omitted). */
  sections: QuoteSection[];
  totals: QuoteTotals;
  summary: QuoteSummary;
  permissions: QuotePermissions;
  /** Rule 1.5.2: an NTE override is waiting on a manager for this work
      order, so approving / sending is refused (409) until it is decided. */
  nte_override_open: boolean;
  /** The WO-status gate, same shape as WorkOrderDetail.actions. */
  wo_actions: WoActionMap;
  labor_rate: LaborRate | null;
  /** 2026-11-19 · the open Request rate change on this quote, if any. */
  rate_change_request?: { id: string; created_at: string; lines: number } | null;
  /** UAT Wave C (M5): on the reply to Send / client approve / client
      decline — the work-order status the event moved to, or why it did not
      (the quote action stands either way). Absent on every other read. */
  status_move?: VisitStatusMove | null;
  /** 2026-12-23 · on the reply to Request increase on site: why Teams did not
      take the message, or null. Absent on every other read. */
  teams_note?: string | null;
}

/** GET/POST/PUT /api/work-orders/:id/quote and every lifecycle POST. */
export interface QuoteResponse {
  quote: Quote;
}

// ── Payment requests (S4 → Yoda parity) ──────────────────────────────────────
/**
 * Lifecycle (Yoda PaymentEngine, replacing the 0016 Yoda hand-off):
 *   requested ─approve→ approved ─pay→ paid
 *   requested | approved ─reject→ rejected
 *   delete: a `requested` | `rejected` row deletes at once (owner | AP); a
 *   processed row becomes pending_delete until an admin confirms (reject-delete
 *   restores it); deleting a `paid` row reverses the cost roll-up.
 * `sent_to_yoda` is RETIRED: the value stays legal in the CHECK constraint so
 * rows that reached it before this branch keep their history, but no verb
 * produces it any more and it reads as "approved" in the queue.
 *
 * Two gates, both from the permission tree (0015):
 *   payments:approve        approve / reject            — the quote approvers (atl, tl, am, admin)
 *   payments/process:edit   pay / change method / delete — AP and admin
 *   payments/process:delete confirm or keep a pending delete — admin
 */
export type PaymentRequestStatus = 'requested' | 'approved' | 'sent_to_yoda' | 'paid' | 'rejected';

/** Permission path for the processing half (pay, convert, delete). Its
    `edit` action inherits from `payments` when unset. */
export const PAYMENT_PROCESS_PERM_KEY = 'payments/process';

/** Yoda method CODES (D7). W9 logic excludes `credit`; Teams/QB key on these. */
export type PaymentMethod = 'zelle' | 'ach' | 'credit' | 'check' | 'cashapp';
export const PAYMENT_METHODS: readonly PaymentMethod[] = ['zelle', 'ach', 'credit', 'check', 'cashapp'];
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  zelle: 'Zelle',
  ach: 'ACH',
  credit: 'Credit card',
  check: 'Check',
  cashapp: 'Cash App',
};

/** Method-specific payout details (Yoda PaymentAddress JSON). ACH account
    numbers are MASKED in list responses; the full value is served only to AP
    on the single-row read. */
export type PaymentAddress =
  | { method: 'zelle'; zelle_handle: string }
  | { method: 'ach'; bank_name: string | null; routing_number: string; account_number: string; /** not asked since 2026-12-27; older requests may hold it */ account_type?: 'checking' | 'savings' | null }
  | { method: 'cashapp'; cashtag: string }
  | { method: 'check'; payable_to: string; mailing_address: string }
  | { method: 'credit'; note: string | null };

/** The technician: a vendor record when known, else a manual name + phone. */
export interface PaymentRequestPayee {
  vendor_id: string | null;
  name: string | null;
  phone: string | null;
  /** Vendor compliance, when a vendor record backs the payee. */
  is_w9_present: boolean | null;
  is_blacklisted: boolean | null;
  insurance_expires_on: string | null;
}

export interface PaymentRequest {
  /** 2026-12-29 · this viewer decides it because they are assigned to the work
      order (Approvals › Payments › Only on work orders they are assigned to). */
  can_decide?: boolean;
  id: string;
  task_id: string;
  wo_number: string;
  /** The client's own number (ClickUp's task name), shown in Approvals. */
  wo_ext_name: string | null;
  billing_entity: string | null;
  payee: PaymentRequestPayee;
  purpose: string;
  amount: number;
  method: PaymentMethod;
  payment_address: PaymentAddress | null;
  note: string | null;
  /** Alternate payee ("send payment to someone other than the technician"). */
  recipient_name: string | null;
  recipient_phone: string | null;
  recipient_is_store: boolean;
  status: PaymentRequestStatus;
  /** Yoda NeedsW9: this payment pushed the tech past $599 YTD (non-credit). */
  needs_w9: boolean;
  pending_delete: boolean;
  delete_reason: string | null;
  attachment_id: string | null;
  requested_by: ActivityActor | null;
  created_at: string;
  /** Last decision on the row (0016). */
  updated_at: string;
  approved_by: ActivityActor | null;
  approved_at: string | null;
  rejected_by: ActivityActor | null;
  rejected_at: string | null;
  rejection_note: string | null;
  /** Retired hand-off stamps (0016) — kept for rows that carry them. */
  sent_to_yoda_by: ActivityActor | null;
  sent_to_yoda_at: string | null;
  yoda_ref: string | null;
  paid_by: ActivityActor | null;
  paid_at: string | null;
  /** Rule 1.5.2: an NTE override is waiting on a manager for this work
      order, so approve / pay are refused (409) until it is decided. */
  nte_override_open: boolean;
  /** 0083 (#5 / #7, D1b): why approving or paying THIS request is held —
      it would take Cost past the NTE with no approved override covering it,
      or an over-the-quote hold waits on a manager. Null = nothing held. */
  money_hold: string | null;
  /** 2026-11-03: a waiting request that takes Cost past the client NTE —
      an Account Manager approves it on the payment with a reason
      (`mayApproveOverNtePayment`), which also decides the NTE override, and
      the amount band does not apply. */
  above_nte: boolean;
  /** What holds Approve when `above_nte` (the NTE left out, since the AM
      decides it in the same click): an over-the-quote hold. */
  approve_hold: string | null;
  /** 0090: the amount's approval band (rule 6.2.3, Admin › Settings) and
      whether the VIEWER's role may approve inside it — so Approve locks with
      the reason before the click. Null when no band covers the amount or the
      row was read without a viewer. */
  tier: { label: string; allowed: boolean } | null;
  /** 0090: approved as it was raised (a dispatcher's request under $500,
      `paymentApprovalVerdict`) — nobody clicked Approve. */
  auto_approved: boolean;
  /** Elise, 2026-10-28: the requester's reason for a request that takes
      Cost past the NTE or the approved quote (asked in a popup at submit,
      `PAYMENT_OVERAGE_REASON`); also on the hold it raised. Null = none. */
  overage_reason: string | null;
  /** 0159: a waiting request someone who may decide it put on hold ("not
      yet"). Still `requested`, still in the Approvals › Payments lane, still
      approvable or rejectable; Release clears it. Null = not held. */
  hold: { by: ActivityActor | null; at: string; note: string | null } | null;
  /** 0169 · 'clickup' = filed from a payment Yoda posted on the ClickUp task. */
  source?: 'obi' | 'clickup';
}

/** One row of GET /api/payments — the request plus the work order it sits on. */
export interface PaymentListItem extends PaymentRequest {
  title: string | null;
  client: string | null;
  /** The work order's own numbers as they stand NOW (the inbox columns). */
  wo_due: string | null;
  wo_nte: number | null;
  wo_cost: number | null;
  /** UAT #31 (2026-11-16): money already paid out on the work order — paid
      payment requests plus paid vendor bills. */
  wo_paid: number | null;
  /** Rule 2.5.1: the work order is flagged Emergency. */
  wo_emergency: boolean;
  /** Rules 7.3.x: the work order is flagged Escalated. */
  wo_escalated: boolean;
  /** Elise, 2026-12-16: who holds the OP Admin field (comma-joined names), so
      an Operations Admin's For me lane lists their own work orders. */
  wo_op_admin: string | null;
}

/** GET /api/payments — every request across work orders, filtered and paged. */
export interface PaymentListResponse {
  items: PaymentListItem[];
  total: number;
  /** Row counts per status (whole queue, before the status filter). */
  counts: Record<PaymentRequestStatus, number>;
  page: number;
  page_size: number;
  /** Processed rows somebody asked to delete, waiting on an admin. */
  pending_delete_count: number;
}

/** POST /api/payment-requests/:id/{approve,reject,pay,convert-method,…}. */
export interface PaymentRequestResponse {
  item: PaymentRequest;
}

/** POST /api/payment-requests/:id/delete — `deleted` false means the row was
    flagged pending_delete instead (a processed row). */
export interface PaymentDeleteResponse {
  item: PaymentRequest | null;
  deleted: boolean;
}

/** GET /api/vendors/:id/ytd — Yoda W9 threshold check. */
export interface VendorYtd {
  vendor_id: string;
  year: number;
  billing_entity: string | null;
  total: number;
  w9_threshold: number;
  /** The method of this technician's latest request (any work order, any
   *  company; rejected, deleted and alternate-recipient ones left out) — the
   *  Request payment form's default. Null = never paid: the form takes credit. */
  last_method: PaymentMethod | null;
}

export interface Vendor {
  id: string;
  name: string;
  trades: string[];
  phone: string | null;
  email: string | null;
  city: string | null;
  state: string | null;
  is_w9_present: boolean;
  is_blacklisted: boolean;
  blacklist_reason: string | null;
  insurance_expires_on: string | null;
}

export interface VendorsResponse {
  items: Vendor[];
  total: number;
}

/** GET /api/work-orders/:id/payment-requests — newest first. */
export interface PaymentRequestsResponse {
  items: PaymentRequest[];
  total: number;
  /** Sum of `paid` rows — the comp's "Total paid on this WO". */
  total_paid: number;
  /** Sum of every non-rejected row — the comp's "Payables total". */
  total_requested: number;
  /** 0275 · the requests read from the Teams group (none while its switch is
      off), and what they add up to that the Cost does not hold yet. */
  teams: { items: import('./teamsPayments').TeamsPaymentRequest[]; not_in_cost: number };
}

/** POST /api/work-orders/:id/payment-requests — 201 response. */
export interface PaymentRequestCreatedResponse {
  item: PaymentRequest;
}

/** One step in a payment request's life, read off the work order's audit log
    (every `logPayment` row, field `payment_request.status`). */
export type PaymentHistoryAction =
  | 'payment_requested'
  | 'payment_updated'
  | 'payment_approved'
  | 'payment_paid'
  | 'payment_rejected'
  | 'payment_method_changed'
  | 'payment_delete_requested'
  | 'payment_delete_rejected'
  | 'payment_deleted'
  | 'payment_held'
  | 'payment_released'
  /** 0169 · a payment Yoda posted on the ClickUp task, filed as paid. */
  | 'payment_from_clickup';

export interface PaymentHistoryEvent {
  id: string;
  action: PaymentHistoryAction;
  at: string;
  actor_name: string;
  payment_request_id: string | null;
  /** The payee as the request names it now (vendor record, else typed name). */
  payee: string | null;
  purpose: string | null;
  /** The amount the row recorded, else the request's current amount. */
  amount: number | null;
  /** Status before → after, for the moves (approve, pay, reject). */
  from_status: PaymentRequestStatus | null;
  to_status: PaymentRequestStatus | null;
  from_method: PaymentMethod | null;
  to_method: PaymentMethod | null;
  /** Rejection note, delete reason or overage reason, whichever the step carries. */
  reason: string | null;
  /** payment_updated: which fields changed. */
  fields: string[];
  auto_approved: boolean;
  self_approved: boolean;
  /** The request was deleted since (its events stay in the history). */
  request_deleted: boolean;
}

/** GET /api/work-orders/:id/payment-history — newest first. */
export interface PaymentHistoryResponse {
  items: PaymentHistoryEvent[];
}

// ── Obligations / notifications (S5) ─────────────────────────────────────────
// An OBLIGATION is who owes what, on which work order, by when — and what
// evidence silences it. Notifications are VIEWS of obligations.
//
// NOTE ON THE CONTRACT SEAM: apps/web declares its OWN, deliberately loose
// versions of these shapes in src/api/client.ts (every field optional, so the
// UI degrades instead of throwing while the engine is being built in parallel).
// The types below are the API's side of the same contract — a strict superset
// of what the web reads. They are ADDITIVE: no existing interface in this file
// changes, in particular `WorkOrderListItem` is untouched, because apps/web
// extends it (`WorkOrderListItemV2`) and widening a member here would break
// that declaration. The list endpoint sends `worst_obligation` as an extra
// member on the wire; the web's V2 type is what names it.

/** 0 ambient (<80% of clock) · 1 due-soon (>=80%) · 2 breached (>100%) · 3 critical (>200% or emergency breached). */
export type ObligationTier = 0 | 1 | 2 | 3;

/** Resolution is EVIDENCE-ONLY: the engine resolves, nobody dismisses. */
export type ObligationState = 'open' | 'snoozed' | 'resolved';

/** Business clocks pause outside Mon–Fri 08:00–18:00 ET; emergencies do not. */
export type ObligationClock = 'business' | '24x7';

/** What the clock is about: the work order, a quote, or a payment request. */
export type ObligationSubjectKind = 'wo' | 'quote' | 'payment';

/** The seven V1 rules. Rules are CONFIG rows, so unknown keys stay legal. */
export type ObligationRuleKey =
  | 'emergency_ack'
  | 'quote_owed'
  | 'schedule_owed'
  | 'approval_followup'
  | 'quote_review_owed'
  | 'payment_processing'
  | 'sla_blown';

/** Who owes it: a principal when the home list resolves to one, else a role. */
export interface ObligationOwner {
  principal_id: string | null;
  display_name: string | null;
  role: string | null;
  /** Ready-to-print: "Matt Hammond" or "Any ATL". */
  label: string;
}

/** The minimum a clock chip needs — also the shape of `worst_obligation`. */
export interface ObligationSummary {
  id: string;
  rule_key: ObligationRuleKey | string;
  /** Short chip label ("Quote owed"); the full sentence is `rule_name`. */
  label: string;
  tier: ObligationTier;
  state: ObligationState;
  due_at: string;
  started_at: string;
  wo_id: string | null;
  wo_number: string | null;
}

/** A full obligation row as the Pulse and the WO rail render it. */
export interface Obligation extends ObligationSummary {
  rule_name: string;
  subject_kind: ObligationSubjectKind;
  subject_id: string;
  clock: ObligationClock;
  wo_title: string | null;
  client: string | null;
  status_name: string | null;
  owed_by: ObligationOwner;
  owed_role: string | null;
  /** True when the acting principal is the one on the hook. */
  owed_by_me: boolean;
  overdue: boolean;
  /** Elapsed ÷ budget on this obligation's clock. 1.0 = exactly at the deadline. */
  progress: number;
  /** "1d 4h" of clock time remaining; null once overdue. */
  time_left: string | null;
  /** "3h 12m" past the deadline; null while still inside the clock. */
  overdue_by: string | null;
  /** "business hours" | "24/7" — what `time_left` is measured in. */
  clock_label: string;
  snooze_reason: string | null;
  snoozed_until: string | null;
  /** An open `snooze_request` task on this clock (Elise, 2026-10-22), or
      null. The Pulse says "Snooze requested" instead of offering another. */
  snooze_request: ObligationSnoozeRequest | null;
  created_at: string;
  updated_at: string;
}

/** GET /api/obligations — `{ items }`; also the WO rail's source. */
export interface ObligationsResponse {
  items: Obligation[];
  total: number;
}

export interface PulseCounts {
  needs_me_now: number;
  due_soon: number;
  watching: number;
  /** Obligations owed to the acting principal, any tier. */
  mine: number;
  breached: number;
  critical: number;
  open_total: number;
  unread_notifications: number;
}

/** GET /api/pulse — the three columns, for the acting principal. */
export interface PulseResponse {
  actor: { id: string; display_name: string; role: string | null };
  /** Tier 2–3 — the danger cards. */
  needs_me_now: Obligation[];
  /** Alias of `needs_me_now` (the brief's name for the same column). */
  needs_me: Obligation[];
  /** Tier 1 — the storm-front strip. */
  due_soon: Obligation[];
  /** Tier 0, plus other people's clocks when the actor is not leadership. */
  watching: Obligation[];
  counts: PulseCounts;
  generated_at: string;
}

/** One bell entry. A notification is a TIER TRANSITION that was pinged once. */
export interface NotificationItem {
  id: string;
  obligation_id: string;
  rule_key: string;
  tier: ObligationTier;
  title: string;
  body: string | null;
  wo_id: string | null;
  wo_number: string | null;
  due_at: string | null;
  created_at: string;
  read_at: string | null;
}

/** GET /api/notifications — newest first. `unread` and `unread_count` are the
 *  same number under both names the web reader accepts. */
export interface NotificationsResponse {
  items: NotificationItem[];
  total: number;
  unread: number;
  unread_count: number;
}

/** POST /api/obligations/:id/snooze — `reason` is MANDATORY, `hours` <= 72. */
export interface SnoozeInput {
  hours: number;
  reason: string;
}

export interface SnoozeResponse {
  obligation: Obligation;
}

// ── Approval tasks (0026) — the manager's inbox ──────────────────────────────
/**
 * Something on a work order that needs a person with authority to say yes or
 * no. Rule 1.5.2 (cost over NTE) is the first thing that raises one; the
 * rules engine can raise any type. open → approved | rejected, or cancelled
 * when the reason went away on its own.
 */
export type ApprovalTaskType =
  | 'nte_override'
  | 'manager_review'
  | 'status_change'
  | 'wo_acceptance'
  // UAT round 1, Wave A (0083, D1b): the money holds a payment or a vendor
  // bill raises when it would go past the approved quote / what is owed.
  | 'over_quote'
  | 'bill_over_owed'
  // Elise, 2026-10-22: a Pulse snooze asked for by someone who may not
  // snooze directly (no `approvals/snooze` approve). Applied by the approval.
  | 'snooze_request'
  // Elise, 2026-11-19: a dispatcher asks for another rate on a price-list
  // quote line (Rate changes). Applied by the approval.
  | 'rate_change';

export type ApprovalTaskStatus = 'open' | 'approved' | 'rejected' | 'cancelled';

/** Permission path: `view` = the Approvals page; `approve` covers reject and claim. */
export const APPROVALS_PERM_KEY = 'approvals';

/**
 * The inbox's sections, each its own permission path under `approvals`
 * (0025): `view` shows the section, `approve` lets the person decide in it.
 * An unset action inherits from `approvals`. Quotes and Payments only take
 * `view` here — deciding those stays with `quotes:approve` and the payments
 * grant, so the money rules keep one gate.
 */
export type ApprovalSectionKey = 'intake' | 'nte' | 'money' | 'status' | 'snooze' | 'rates' | 'reviews' | 'quotes' | 'payments' | 'purchases';

export const APPROVAL_SECTIONS: { key: ApprovalSectionKey; label: string; decides: boolean }[] = [
  { key: 'intake', label: 'Pending acceptance', decides: true },
  { key: 'nte', label: 'NTE increases', decides: true },
  { key: 'money', label: 'Money holds', decides: true },
  { key: 'status', label: 'Status changes', decides: true },
  { key: 'snooze', label: 'Snooze requests', decides: true },
  { key: 'rates', label: 'Rate changes', decides: true },
  { key: 'reviews', label: 'Manager reviews', decides: true },
  { key: 'quotes', label: 'Quotes', decides: false },
  { key: 'payments', label: 'Payments', decides: false },
  // Elise, 2026-11-09: purchase requests wait here like payments; deciding
  // stays with `purchasing/requests` approve and the amount bands.
  { key: 'purchases', label: 'Purchases', decides: false },
];

/** `approvals/snooze` (Elise, 2026-10-22): approve = snooze a Pulse clock
    directly; anyone else raises a `snooze_request` a manager decides. Unset
    inherits from `approvals`, so the managers who approve the inbox snooze
    directly and the dispatchers (view only) ask. */
export const SNOOZE_PERM_KEY = 'approvals/snooze';

export type SnoozeMode = 'direct' | 'request';

/** What a snooze does for this person: applies at once, or asks a manager. */
export function snoozeMode(perms: PermissionSet, isSuperAdmin = false): SnoozeMode {
  return permAllows(perms, SNOOZE_PERM_KEY, 'approve', isSuperAdmin) ? 'direct' : 'request';
}

/** What a `snooze_request` task carries (approval_task.detail). */
export interface SnoozeRequestDetail {
  obligation_id: string;
  rule_key: string;
  rule_name: string;
  hours: number;
  reason: string;
  clock: string;
  tier: number;
  /** The deadline as it stood when the request was raised. */
  due_at: string;
}

/** An open snooze request, as the Pulse draws it on the obligation. */
export interface ObligationSnoozeRequest {
  approval_task_id: string;
  hours: number;
  reason: string;
  requested_by: string | null;
  requested_at: string;
}

export function approvalSectionPermKey(section: ApprovalSectionKey): string {
  return `${APPROVALS_PERM_KEY}/${section}`;
}

/** Which section an approval task of this type lives in. */
export function approvalSectionOf(type: ApprovalTaskType): ApprovalSectionKey {
  return type === 'nte_override'
    ? 'nte'
    : type === 'over_quote' || type === 'bill_over_owed'
      ? 'money'
      : type === 'status_change'
      ? 'status'
      : type === 'snooze_request'
        ? 'snooze'
      : type === 'rate_change'
        ? 'rates'
      : type === 'wo_acceptance'
        ? 'intake'
        : 'reviews';
}

/**
 * Permission path for moving a work order's status (0025):
 *   edit    change it directly
 *   create  REQUEST a change — a manager decides (rule 2.4.1)
 * A person with `create` but not `edit` is a Dispatcher for rule 2.4.1. The
 * Roles screen and the per-user Adjust show the pair as one three-way choice
 * (STATUS_CHANGE_MODES) rather than two boxes.
 */
export const STATUS_PERM_KEY = 'work_orders/status';

export type StatusChangeMode = 'direct' | 'request' | 'none';

export const STATUS_CHANGE_MODES: { code: StatusChangeMode; label: string; hint: string }[] = [
  { code: 'direct', label: 'Change directly', hint: 'Moves the status straight away' },
  { code: 'request', label: 'Must request', hint: 'Asks a manager; the status moves when they approve' },
  { code: 'none', label: 'Not allowed', hint: 'No status button at all' },
];

/** How every task type reads, on the inbox and in the audit trail. */
export const APPROVAL_TASK_LABEL: Record<ApprovalTaskType, string> = {
  nte_override: 'NTE override',
  manager_review: 'Manager review',
  status_change: 'Status change',
  wo_acceptance: 'Work order acceptance',
  over_quote: 'Over the approved quote',
  bill_over_owed: 'Vendor bill over what is owed',
  snooze_request: 'Snooze request',
  rate_change: 'Rate change',
};

// ── Pending acceptance (rules 7.1.1 – 7.1.4) ─────────────────────────────────
/**
 * A new work order nobody has accepted yet. The system (the Ecotrak sync, a
 * CSV import) raises a `wo_acceptance` task the moment it creates a work
 * order with no assignee; the task is the manager's Pending Acceptance queue
 * (rule 7.1.1). Accept asks for the assignee and writes it (7.1.3 — the
 * work order then shows in that dispatcher's list, 7.1.4); Reject asks for
 * the reason and moves the work order to ACCEPTANCE_REJECT_STATUS_NAME
 * (7.1.2). The task is cancelled on its own once somebody assigns or cancels
 * the work order by hand.
 */
export type AcceptanceSource = 'ecotrak' | 'import' | 'manual' | 'email';

export const ACCEPTANCE_SOURCE_LABEL: Record<AcceptanceSource, string> = {
  ecotrak: 'Ecotrak',
  import: 'CSV import',
  manual: 'Created by hand',
  email: 'Email',
};

/** Where a rejected work order lands (rule 7.1.2). Looked up by name. */
export const ACCEPTANCE_REJECT_STATUS_NAME = 'Cancelled / Postponed';

/** The `detail` of a wo_acceptance task. */
export interface AcceptanceDetail {
  source: AcceptanceSource;
  /** Set on approval: the assignee the manager picked. */
  assignee?: string;
}

/** The open acceptance on a work order, carried on the detail payload so the
    header can say "awaiting acceptance" before any click. */
export interface AcceptanceState {
  approval_task_id: string;
  source: AcceptanceSource;
  raised_at: string;
  /** Rule 11.1.1: the intake fields still empty (labels). The header chip
      says how many stand between the work order and its dispatcher. */
  missing: string[];
}

/** The `detail` of a status_change task: what was asked (rule 2.4.1). */
export interface StatusChangeDetail {
  from_status_id: string;
  from_status_name: string;
  to_status_id: string;
  to_status_name: string;
  /** 2026-11-18 · set when the request is a check-in / check-out: the visit
      is stamped when it is approved, then the status moves (to_status may
      equal from_status when the work order is already there). */
  visit?: import('./visitStatus').VisitRequestDetail;
  /** 2026-12-17 · the date asked with a move to Assessment Sched / Job Sched;
      fills Scheduled Date when the request is approved. */
  scheduled_date?: string;
}

/**
 * The status change waiting on (or just decided for) a work order, carried on
 * the detail payload so the header can draw it before any click: open =
 * pending a manager; approved / rejected = decided and not yet acknowledged
 * by the requester (2.4.3 — the dispatcher is told, and says they saw it).
 */
export interface StatusChangeState {
  approval_task_id: string;
  status: Extract<ApprovalTaskStatus, 'open' | 'approved' | 'rejected'>;
  to_status: StatusRef;
  requested_by: ActivityActor | null;
  decided_by: ActivityActor | null;
  decided_at: string | null;
  decision_note: string | null;
  /** 0123: a manager put the open request on hold — it stays open and
      waiting; null when it is not held. */
  hold: ApprovalHold | null;
  /** 2026-11-18 · a check-in / check-out request: "Check out - Quote ·
      Visit 2 (Job)"; null for a plain status request. */
  visit_label: string | null;
  /** false when approving it moves no status (the work order is already
      where the visit leads). Always true for a plain status request. */
  moves: boolean;
  /** 2026-12-17 · the Scheduled Date the request carries; null for the rest. */
  scheduled_date: string | null;
}

/** 0123 · Hold on a status change request: who held it, when, and the
    optional note. A held request is still open and still decidable. */
export interface ApprovalHold {
  by: ActivityActor | null;
  at: string;
  note: string | null;
}

/** GET /api/approvals/counts — the sidebar badge, for the acting principal. */
export interface ApprovalCounts {
  /** Open items this person may decide (approvers) — the Approvals badge.
      New work orders waiting to be accepted are NOT in here: they have
      their own queue and badge (`to_accept`). */
  to_decide: number;
  /** New work orders waiting in Incoming for this person to accept and
      assign, or reject (rule 7.1.1) — the Incoming Work Orders badge. */
  to_accept: number;
  /** This person's own decided requests not yet acknowledged (requesters). */
  to_acknowledge: number;
}

/** The task types the automation builder offers, with how each reads.
    (A status change is asked for by a person, never raised by a rule; an
    acceptance is raised by whatever created the work order.) */
export const APPROVAL_TASK_TYPES: {
  code: Exclude<ApprovalTaskType, 'status_change' | 'wo_acceptance' | 'over_quote' | 'bill_over_owed'>;
  label: string;
  hint: string;
}[] = [
  {
    code: 'nte_override',
    label: 'NTE override approval',
    hint: 'The cost is above the client NTE — a manager decides whether to proceed anyway',
  },
  {
    code: 'manager_review',
    label: 'Manager review',
    hint: 'A manager looks at the work order and signs off — the rule name is the reason',
  },
];

export interface ApprovalTaskSource {
  automation_id: string | null;
  name: string | null;
}

export interface ApprovalTask {
  id: string;
  type: ApprovalTaskType;
  task_id: string;
  /** One line saying what is asked, e.g. "Cost $1,200.00 is over the NTE $1,000.00". */
  title: string;
  /** The numbers behind the title at the time it was raised (or last refreshed). */
  detail: Record<string, unknown>;
  /** Role code whose inbox this lands in; null = anyone who may approve. */
  assigned_role: string | null;
  assigned_role_label: string | null;
  /** Whoever claimed it (or was handed it). */
  assigned_to: ActivityActor | null;
  status: ApprovalTaskStatus;
  source: ApprovalTaskSource | null;
  created_by: ActivityActor | null;
  created_at: string;
  updated_at: string;
  decided_by: ActivityActor | null;
  decided_at: string | null;
  decision_note: string | null;
  /** 0025: the requester (or an approver) said they saw the decision. A
      decided status_change stays in the requester's "My requests" until then. */
  acknowledged_by: ActivityActor | null;
  acknowledged_at: string | null;
  /** 0123: an open status change request a manager put on hold. */
  hold: ApprovalHold | null;
}

/** One row of GET /api/approvals — the task plus the work order it sits on,
    with the columns the inbox filters by. */
/** The visit behind a check-in / check-out request, as the inbox reads it. */
export interface ApprovalVisitNow {
  tech_name: string | null;
  tech_phone: string | null;
  method: string | null;
  method_portal: string | null;
  /** planned | checked_in | checked_out */
  status: string;
  checked_in_at: string | null;
  checked_out_at: string | null;
}

export interface ApprovalListItem extends ApprovalTask {
  /** 2026-11-19 · this viewer may decide this row though their role may not
      (an OP Admin's interim rights on the work order, or 2026-12-29 because
      they are assigned to it). */
  can_decide?: boolean;
  wo_number: string;
  wo_title: string | null;
  client: string | null;
  billing_entity: string | null;
  trade: string | null;
  /** The work order's own numbers as they stand NOW (the inbox columns). */
  wo_due: string | null;
  wo_nte: number | null;
  wo_cost: number | null;
  /** UAT #31 (2026-11-16): money already paid out on the work order — paid
      payment requests plus paid vendor bills. */
  wo_paid: number | null;
  /** Rule 2.5.1: the work order is flagged Emergency. */
  wo_emergency: boolean;
  /** Rules 7.3.x: the work order is flagged Escalated — the inbox pins it. */
  wo_escalated: boolean;
  /** Elise, 2026-12-16: who holds the OP Admin field (comma-joined names), so
      an Operations Admin's For me lane lists their own work orders. */
  wo_op_admin: string | null;
  /** Rule 2.6.4: the work order's current Ecotrak status (the `Ecotrak
      Status` bag key, null when not linked), so the inbox can tag a status
      request Ecotrak would refuse before the manager approves it. */
  wo_ecotrak_status: string | null;
  /** The client's own number for the work order (`task.ext_name`), drawn
      under our WO # on Incoming Work Orders. */
  wo_ext_name: string | null;
  /** 2026-12-22 · a check-in / check-out request (`detail.visit`): the visit
      as it stands now — who the technician is and the stamps already on it —
      for Approvals › Visit requests. Null on every other row, and when the
      visit was deleted. */
  visit_now?: ApprovalVisitNow | null;
  /** Elise, 2026-12-16 · money holds only: who asked for the money — also
      when the NTE rule raised the hold (lib/holdRequester.ts). */
  requested_by_name: string | null;
  /** A hold the NTE rule raised that nobody in OBI asked for (Cost came from
      ClickUp, Ecotrak or an import): the dispatcher on the work order. */
  wo_dispatcher: string | null;
  /** Rule 11.1.1, wo_acceptance rows only: the intake fields still empty on
      the work order (labels, in the rule's order). Accepting is refused
      until this is empty; the Incoming page locks the verb and lists them.
      Always empty on every other task type. */
  intake_missing: string[];
  /** 2026-12-03 · wo_acceptance rows only: the Incoming columns' values, keyed
      `fields.<bag key>`, without the fields the viewer may not see. */
  intake_values?: Record<string, unknown>;
}

/** GET /api/approvals — every task across live work orders, open first. */
export interface ApprovalListResponse {
  items: ApprovalListItem[];
  total: number;
  counts: Record<ApprovalTaskStatus, number>;
}

/** GET /api/work-orders/:id/approval-tasks — newest first. */
export interface ApprovalTasksResponse {
  items: ApprovalTask[];
  total: number;
}

/** POST /api/approval-tasks/:id/{approve,reject,claim,hold,release}. */
export interface ApprovalTaskResponse {
  item: ApprovalTask;
}

// ── Activity log ─────────────────────────────────────────────────────────────
export interface ActivityActor {
  id: string;
  display_name: string;
  kind?: 'human' | 'service';
}

export interface ActivityEntry {
  id: number;
  action: string;
  field: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  actor: ActivityActor;
  created_at: string;
}

/** GET /activity/latest?wo= — the newest change on a work order the viewer
    may see, polled by an open work order so other people's changes appear
    without a refresh. `id` null = nothing logged yet. */
export interface WoLatestChange {
  id: number | null;
  actor: ActivityActor | null;
  created_at: string | null;
}

/** GET /activity/since?after= — polled by every signed-in screen (0126) so
    every account follows every change without a refresh. `cursor` is opaque:
    send it back as `after`. `others` = since `after`, a write request from
    another browser tab (any account, the same person's other tab included,
    a webhook), or a system write (a service principal's audit row: Ecotrak
    sync, PM raise, rules) happened. */
export interface AppLatestChange {
  cursor: string;
  others: boolean;
}

// ── KPIs ─────────────────────────────────────────────────────────────────────
export interface Kpis {
  active: { count: number };
  waitingApproval: { count: number; oldestAgeDays: number | null };
  readyToInvoice: { count: number; queuedAmount: number };
  margin: { pct: number; avgProfit: number; placeholder: boolean };
}

// ── Metrics ──────────────────────────────────────────────────────────────────
// The audit trail (activity_log) timestamps every field change; these shapes
// turn those timestamps into dashboard numbers. A MetricEvent names a moment in
// a work order's life: "<field> changed", or "<field> became <value>".

export interface MetricEvent {
  /** A catalogue key: 'status', 'priority', 'fields.<custom key>', … */
  field: string;
  /** Match only changes TO this value (compared case-insensitively). Absent or
      null = any change of the field counts. */
  value?: string | null;
}

export interface MetricBreakdownBucket {
  /** Null = the rows where the field is blank. */
  value: string | null;
  count: number;
}

/** GET /api/metrics/breakdown — the filtered set bucketed by one field. */
export interface MetricBreakdown {
  field: string;
  label: string;
  /** Every matching work order — items may cover only the top buckets. */
  total: number;
  /** Rows in buckets beyond the returned items. */
  other: number;
  items: MetricBreakdownBucket[];
}

export interface MetricDurationSample {
  id: string;
  wo_number: string;
  title: string | null;
  from_at: string;
  to_at: string;
  seconds: number;
}

/** GET /api/metrics/duration — for each work order, the FIRST time the `from`
    event was recorded and the NEXT `to` event after it; aggregated. Only
    changes made through the app are measured: imported/seeded values carry no
    change history. */
export interface MetricDuration {
  from: MetricEvent;
  to: MetricEvent;
  /** Work orders where both events were found, in order. */
  count: number;
  avg_seconds: number | null;
  median_seconds: number | null;
  min_seconds: number | null;
  max_seconds: number | null;
  /** Newest pairs first, capped — the drill-in list. */
  samples: MetricDurationSample[];
}

/** GET /api/work-orders/:id/field-times — one row per field ever changed on
    the work order. The timestamps exist whether or not any page displays the
    field; this is how another screen asks "when did X last change". */
export interface WoFieldTime {
  /** Catalogue key ('status', 'home_list', 'priority', 'fields.<key>', …). */
  field: string;
  changes: number;
  first_at: string;
  last_at: string;
  /** Display value the field last changed to (status name, list name, value). */
  last_value: string | null;
}

// ── Error shape ──────────────────────────────────────────────────────────────
// FORBIDDEN (403) is the S4 role gate: the actor exists, the route exists, but
// principal.role is below the bar (QUOTE_EDIT_ROLES / QUOTE_APPROVE_ROLES).
// CONFLICT (409) is a state clash: an NTE override is pending (rule 1.5.2), a
// locked section edited, a duplicate payment purpose on the same WO, a
// blacklisted vendor without an override.
export type ApiErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'   // 401 — no valid session (S5 auth)
  | 'FORBIDDEN'
  | 'CONFLICT'       // 409 — the state refuses the move
  | 'NOT_FOUND'
  | 'TOO_MANY_REQUESTS' // 429 — too many failed tries (UAT T1 test sign-in)
  | 'INTERNAL';

export interface ApiError {
  error: {
    code: ApiErrorCode;
    message: string;
    details: unknown;
  };
}

// ── Permissions (0015) ───────────────────────────────────────────────────────
export * from './permissions';
export * from './permDiff';
export * from './easternTime';
export * from './closedEntities';
export * from './messaging';
export * from './addressParts';
export * from './addressSuggest';
export * from './numericInput';
export * from './woCopy';
export * from './siteHistory';
export * from './approvalReminders';
export * from './lateQuote';
export * from './mentions';
import type { ClientSystem, WoMessage } from './messaging';

// ── Visits (0021) — check-in / check-out as a log ────────────────────────────
// One work order, many visits. Each visit has a type, a tech, a method and its
// own check-in / check-out stamps. The seven legacy bag fields below mirror
// the LATEST visit so columns, filters, exports and automations keep working;
// they are no longer written by hand.

export type VisitStatus = 'planned' | 'checked_in' | 'checked_out';

export const VISIT_STATUSES: { code: VisitStatus; label: string }[] = [
  { code: 'planned', label: 'Not checked in' },
  { code: 'checked_in', label: 'Checked in' },
  { code: 'checked_out', label: 'Checked out' },
];

/** How a tech checks in with the client's system. The FM table
    (fm_cico_method) holds one of these per FM company, plus the instruction
    that goes with it (the IVR number, "Submit request on Teams" …). */
export const VISIT_METHODS = ['IVR', 'Portal', 'Email', 'Operator', 'App', 'Manual'] as const;

/** 0098 · the method a portal is (Elise, 2026-10-27): an FM whose techs
    check in on the client's portal names WHICH portal, so the visit reads
    "Portal: Service Channel". Only this method carries a portal. */
export const CICO_PORTAL_METHOD = 'Portal';

/** The portals offered when one is typed (free text: a new portal needs no
    deploy; the admin card also suggests any portal already on file). */
export const CICO_PORTAL_SUGGESTIONS = ['Service Channel', 'Corrigo', 'Ecotrak', 'Fexa', 'Woven'] as const;

/** "Portal: Service Channel" — the method as a person reads it; the method
    alone when it is not a portal or no portal is named. */
export function cicoMethodLabel(method: string | null, portal?: string | null): string | null {
  if (!method) return null;
  const p = portal?.trim();
  return method === CICO_PORTAL_METHOD && p ? `${method}: ${p}` : method;
}

/** The legacy 'CICO Method' value for a method + detail pair — the shape the
    operation wrote by hand before the log ("IVR - (866) 254-8780"; since
    0098 "Portal: Corrigo - Submit request on Teams"). */
export function cicoMethodText(method: string | null, detail: string | null, portal?: string | null): string | null {
  const label = cicoMethodLabel(method, portal);
  if (!label) return null;
  return detail ? `${label} - ${detail}` : label;
}

/** Fallback vocabulary when the 'Visit Type' dropdown is not in the catalogue. */
export const DEFAULT_VISIT_TYPES = ['Assessment', 'Job', 'Return trip'];

/** Bag keys (task.fields) the visit log writes — the mirror of the latest visit. */
export const VISIT_MIRROR_KEYS = {
  visitType: 'Visit Type',
  status: '18. Check-in/out Status',
  checkedInAt: 'Checked-in At',
  checkedOutAt: 'Checked-out At',
  techName: 'Tech Name',
  techPhone: 'Tech Phone Number',
  method: 'CICO Method',
} as const;

/** Every mirrored bag key: the API refuses a direct write to any of these. */
export const VISIT_OWNED_KEYS: string[] = Object.values(VISIT_MIRROR_KEYS);

/** The mirrored keys the All-fields tab HIDES (the visit log shows them); the
    other two (tech name / phone) stay visible, read-only, in Technician. */
export const VISIT_HIDDEN_KEYS: string[] = [
  VISIT_MIRROR_KEYS.visitType,
  VISIT_MIRROR_KEYS.status,
  VISIT_MIRROR_KEYS.checkedInAt,
  VISIT_MIRROR_KEYS.checkedOutAt,
  VISIT_MIRROR_KEYS.method,
];

/** The field section whose view / edit grant gates the visit log. */
export const CICO_SECTION_SLUG = 'cico';

// ── The quote clock (rules 2.3.1–2.3.3) and the Due Today view (4.1) ────────

/** COMPUTED bag key: the latest check-out, when it is marked Quote, +
    QUOTE_DUE_HOURS, skipping weekends and holidays as whole days; empty when
    no clock runs (services/quoteClock.ts). Re-derived on every visit write
    and when the quote is submitted; the field editor and bulk edit refuse it. */
export const QUOTE_DUE_KEY = 'Quote Due Date';
export const QUOTE_DUE_HOURS = 48;

/** Hand-kept datetime fields the Due Today view reads (0024). */
export const SCHEDULED_DATE_KEY = 'Scheduled Date';
export const PARTS_ARRIVAL_KEY = 'Parts Arrival Date';
export const DUE_DATE_KEY = 'Due Date';

/** Bag keys the API derives and refuses to take from a hand edit. */
export const COMPUTED_KEYS: string[] = [QUOTE_DUE_KEY];

/** True while a quote is still owed on a work order in this status — before
    "Quote Ready" or anything after it in the pipeline (rule 2.3.3's "Quote
    Ready or equivalent submitted status"). Cancelled (phase null) owes
    nothing. An unknown status (phase unknown) owes nothing either, so the
    Due Today view never shouts about a status it cannot place. */
export function isQuoteOwed(statusName: string | null | undefined, phase: Phase | null | undefined): boolean {
  if (!statusName || !phase) return false;
  if (statusName === 'Quote Ready') return false;
  return phase === 'Intake' || phase === 'Assessment' || phase === 'Quote';
}

/** Business time zone for "today" and the quote clock (rule 2.3.2). */
export const BUSINESS_TIME_ZONE = 'America/New_York';

/** 'YYYY-MM-DD' of `now` in the business time zone. */
export function businessDay(now: Date = new Date()): string {
  // en-CA prints ISO order; Intl handles DST for the zone.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Elise, 2026-12-04 · a due date reads as its day's name when it is yesterday,
    today or tomorrow (business day); null for any other date. */
export function nearDayWord(value: unknown, today: string = businessDay()): 'Yesterday' | 'Today' | 'Tomorrow' | null {
  const day = String(value ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const apart = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  return apart === 0 ? 'Today' : apart === -1 ? 'Yesterday' : apart === 1 ? 'Tomorrow' : null;
}

/** One row of the System_Holiday_Table (rule 2.3.2), Admin › Settings. */
export interface Holiday {
  /** 'YYYY-MM-DD' */
  day: string;
  name: string;
}

export interface WoVisit {
  id: string;
  task_id: string;
  /** Visit 1, 2, 3… on this work order. Stable once assigned. */
  seq: number;
  visit_type: string;
  status: VisitStatus;
  /** The old 'Checked-out - RTN': this visit ended, another is needed. */
  return_trip_needed: boolean;
  tech_name: string | null;
  tech_phone: string | null;
  /** 0200 · the technicians beside the first one. */
  extra_techs: import('./visitStatus').VisitTech[];
  method: string | null;
  /** 0098 · which portal, when the method is Portal ("Service Channel",
      "Corrigo"); copied from the FM table with the method; null otherwise. */
  method_portal: string | null;
  /** The instruction for this method — the IVR number, "Service Channel",
      "Submit request on Teams (must add photos)". Copied from the FM table
      when the visit is logged; editable on the visit. */
  method_detail: string | null;
  /** UTC ISO to the second, or null until the status moves. */
  checked_in_at: string | null;
  checked_out_at: string | null;
  checked_in_by: ActivityActor | null;
  checked_out_by: ActivityActor | null;
  created_by: ActivityActor | null;
  created_at: string;
  updated_at: string;
  /** 0157 · how the visit ended (Check out - Completed / Quote / Return /
      Parts); null before it checks out, and on visits checked out before 0157
      that needed no return trip. */
  checkout_outcome: import('./visitStatus').CheckOutOutcome | null;
  /** 0210 · typed at check-in (required since 2026-12-04; null before). */
  checkin_note: string | null;
  /** 0191 · what was done on the visit, typed at check-out (required since
      2026-12-02; null on visits checked out before). */
  checkout_note: string | null;
  /** 2026-11-18 · the check-in / check-out waiting for a manager on this
      visit, or null. */
  pending_request: import('./visitStatus').VisitPendingRequest | null;
  /** 0253 · the check-out scheduled ahead on this checked-in visit, or null. */
  scheduled_checkout: import('./visitStatus').ScheduledCheckOut | null;
}

/** POST /api/work-orders/:id/visits and PATCH /api/visits/:id. Every key is
    optional on PATCH; POST needs `visit_type`. Stamps are ISO datetimes and
    override the automatic "now" when sent alongside a status change. */
export interface VisitInput {
  visit_type?: string;
  status?: VisitStatus;
  return_trip_needed?: boolean;
  tech_name?: string | null;
  tech_phone?: string | null;
  /** 0200 · the whole list of the other technicians. */
  extra_techs?: import('./visitStatus').VisitTech[];
  method?: string | null;
  method_detail?: string | null;
  /** 0098 · kept only while the method is Portal. */
  method_portal?: string | null;
  checked_in_at?: string | null;
  checked_out_at?: string | null;
  /** 0157 · required with a new check-out: decides where the status goes. */
  checkout_outcome?: import('./visitStatus').CheckOutOutcome | null;
  /** 0210 · required with a new check-in. */
  checkin_note?: string | null;
  /** 0191 · required with a new check-out: what was done on the visit. */
  checkout_note?: string | null;
  /** 0057 · the vendor record the technician was picked from (null = typed by
      hand). The name and phone still travel as text. */
  vendor_id?: string | null;
}

/** GET /api/work-orders/:id/visits — oldest first. `default_method` and its
    detail are what the FM table says for this work order's FM (null when
    there is no entry), so a new visit can be pre-filled. */
export interface WoVisitsResponse {
  items: WoVisit[];
  fm: string | null;
  default_method: string | null;
  default_method_detail: string | null;
  /** 0098 · the FM's portal, when its method is Portal. */
  default_method_portal: string | null;
  /** 0100 · where the default came from: "PH · BKR" (the client's row for
      the work order's Comp) or "FM Powerhouse" (the FM table); null = none. */
  default_method_from: string | null;
  /** 0100 · the work order's Client, so the card can say which client has no
      check-in method on file. */
  client: string | null;
}

/** Rule 2.2.2: what a check-in did to the work order's status. `moved`
    false with a reason = the move was refused (a status gate, Ecotrak in
    block mode) and the check-in itself stood; false with no reason = the
    work order was already there. */
export interface VisitStatusMove {
  status: string;
  moved: boolean;
  reason: string | null;
  /** UAT Wave C (#15): the person who checked in must request status
      changes, so a request to this status was raised instead of the move. */
  requested?: boolean;
  approval_task_id?: string;
}

/** POST / PATCH replies: the visit touched plus the fresh list. `status_move`
    rides on a check-in (rule 2.2.2), null or absent on every other write. */
export interface WoVisitResponse {
  item: WoVisit;
  items: WoVisit[];
  status_move?: VisitStatusMove | null;
  /** 0210 · why Teams did not take this person's message, or null. */
  teams_note?: string | null;
}

/** One row of the FM → check-in method table (Admin › Custom fields). */
export interface FmCicoMethod {
  fm: string;
  method: string;
  /** The instruction: phone number, portal, "Submit request on Teams" … */
  detail: string | null;
  /** 0098 · which portal ("Service Channel", "Corrigo") — only when the
      method is Portal, null otherwise. */
  portal: string | null;
  updated_at: string;
}

// Rules 2.6.3 / 2.7: Ecotrak allowed transitions (pure table + verdict).
export * from './ecotrak';
export * from './ecotrakInbound';
export * from './ecotrakFieldSwitches';
// Rules 11.2.1 / 11.2.2: the Quoting & Parts gate (vocabulary + "filled").
export * from './statusGates';
export * from './popRequest';
export * from './partsTags';
export * from './createdBy';
export * from './intakeGate';
export * from './intakeDrafts';
export * from './visitStatus';
// 0041: the manual create form — which fields it offers is configuration.
export * from './woCreate';
export * from './createOrigin';
export * from './clientTeams';
export * from './prices';
// 0100: the check-in method per client and Comp.
export * from './clientCico';
export * from './clientAlerts';
// 0045: invoices — the bill to the client.
export * from './invoices';
// 0043: attachments — the photos and files a work order carries.
export * from './attachments';
// 0042: dashboards as records — widgets, sharing, and the ones we ship.
export * from './dashboards';
export * from './dashboardStack';
export * from './dashboardView';
export * from './dashboardInsight';
export * from './mainDashboard';
export * from './relativeDates';
// 0046: contracts and labor rates — what a client has agreed the work costs.
export * from './contracts';
// 0051: planned maintenance — schedules that raise work orders by the calendar.
export * from './plannedMaintenance';
// 0047: vendor bills (the AP half of invoicing) and approval tiers (6.2.3).
export * from './vendorBills';
export * from './approvalTiers';
// 0053: billing proposals — what a contract proposes to bill on completion.
export * from './billing';
// 0054: calls placed from a work order through Quo, and AI quote drafts.
export * from './calls';
// 0057: vendors and technicians, the technician map, hiring onto a work order.
export * from './vendors';
// 0058: the vendor relations workflow — documents, tasks, import, lists.
export * from './vendorWorkflow';
// 0059: advanced filters, the column picker and the board of the Vendors list.
export * from './vendorFilters';
// 0060: sites, their buildings / floors / spaces, and assets.
export * from './portfolio';
// 0064: the work-order record (rail, checklist, timelog, costs), form
// layouts, the geofence check, site events, the space viewer.
export * from './woRecord';
// 0055: client updates — per-client trackers, shared by link or email.
export * from './clientUpdates';
// 0065: job plans, services, technician time, work permits, assignment.
export * from './maintenance';
// 0066: invoicing rules, credit notes, dispatch offers, skills, inductions,
// consumables, vendor performance and the vendor portal.
export * from './vendorExtras';
// 0069: suggested vendors for a work order (trade, location, client).
export * from './vendorSuggest';
// 0067: purchase requests, RFQs and vendor quotes, purchase orders, tax
// rates, document templates, cost centers, AFEs and budgets.
export * from './purchasing';
// 0068: the assistant — ask anything, answered from live look-ups.
export * from './assistant';
// 0138: AI usage — the model, daily limit and monthly budget per AI feature, and what each costs.
export * from './aiUsage';
// Cost follows accepted payment requests; Total Invoiced follows the quote.
export * from './moneyRules';
// 0070: sign-off sheets — branded blank per entity, shared by text, signed copy filed.
export * from './signoff';

// 0071: SharePoint folders per client and work order, files copied in.
export * from './sharepoint';

// 0073: a work order saved as a PDF — the full layout and the request layout.

// Who is free to take a work order: the availability view behind the Assignee pickers.
export * from './assigneeAvailability';

// 0074: Admin › Integrations — every connector, each with one switch.
export * from './integrations';
export * from './emailIntake';
// 0075 · Admin › Documentation: the living BRD, SOP and lifecycle registry.
export * from './docs';
// Advisory lock keys: the one registry, so no two purposes can ever share an int4.
export * from './advisoryLocks';
// UAT round 1, Wave A (0083): maker ≠ checker, bounds, purpose codes, money holds.
export * from './moneyGuards';
// 2026-11-16: the Client NTE follows the portal once its sync is on.
export * from './nteSync';
// UAT round 1, Wave B (0084): dispatchers, money roles, client-safe columns, rights.
export * from './access';
// UAT round 1, Wave C (0085): request mode, quote-driven status, visit stamps, cancel / reopen.
export * from './workflow';
export * from './completedLock';
export * from './statusOrder';
export * from './quoteSubmit';
export * from './quotePath';
export * from './quoteDocument';
// 2026-11-16 · how much a person may send to a client on their own (ATL $5,000).
export * from './quoteSendLimit';
export * from './unassigned';
export * from './managerFlags';
export * from './paymentApproval';
// UAT round 1, Wave D (0086): one client list, dispatcher assignees, field validation, history fields.
export * from './dataQuality';
// UAT follow-up T1: test sign-in accounts, one per role.
export * from './testAccounts';
export * from './passwordAccounts';
export * from './quoteDefaults';
export * from './quoteFold';
// 0145 (2026-11-16): quote templates — saved quote content to start a quote from.
export * from './quoteTemplates';
export * from './quoteTax';
export * from './notices';
export * from './popupNotices';
export * from './onCall';
export * from './tour';
export * from './appUpdates';
export * from './woImport';
export * from './clickupInbound';
export * from './clickupChanges';
export * from './clickupImport';
export * from './woName';
export * from './tradeRules';
export * from './listStatusRequest';
export * from './teams';
export * from './teamsPayments';
export * from './groupOrder';
export * from './groupedList';
export * from './rowOrder';
export * from './clientReport';
export * from './aiConnector';
export * from './holo';
export * from './progressSteps';
export * from './woShare';
