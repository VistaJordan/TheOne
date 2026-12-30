// ── Permissions (migration 0015) ─────────────────────────────────────────────
//
// One vocabulary for "who may do what", shared by the API (which enforces it)
// and the web (which hides what the server would refuse).
//
// A permission is addressed by a PATH — 'work_orders', 'work_orders/tabs/money',
// 'work_orders/fields/finances/fields.34. Cost' — and an ACTION. A grant that is
// not set on a path INHERITS from its parent path, so an administrator can
// switch a whole section on with one toggle and then carve out exceptions
// underneath it, field by field.
//
// Two layers are consulted, most specific first:
//   1. the user's own overrides   (principal.permission_overrides)
//   2. the role's grants          (role.permissions)
// Each layer walks up its own path chain; the first explicit answer wins. A
// user-level override therefore beats the role even when the role is more
// specific — "for this person, exactly this" is what the override screen is
// for. Nothing set anywhere means NO.
//
// Super admins skip all of it: every check answers yes.

import { WO_SHARE_PERM_KEY } from './woShare';
import { vendorPermNodes } from './vendors';
import { vendorWorkflowPermNodes } from './vendorWorkflow';
import { portfolioPermNodes } from './portfolio';
import { maintenancePermNodes } from './maintenance';
import { vendorExtraPermNodes } from './vendorExtras';
import { purchasingPermNodes } from './purchasing';
import { assistantPermNodes } from './assistant';

export type PermAction = 'view' | 'create' | 'edit' | 'delete' | 'approve';

export const PERM_ACTIONS: readonly PermAction[] = ['view', 'create', 'edit', 'delete', 'approve'];

export const PERM_ACTION_LABELS: Record<PermAction, string> = {
  view: 'View',
  create: 'Create',
  edit: 'Edit',
  delete: 'Delete',
  approve: 'Approve',
};

/** The explicit grants on one path. An absent action inherits. */
export type PermGrant = Partial<Record<PermAction, boolean>>;

/** path → grants. Stored as JSONB on `role` and on `principal`. */
export type PermMap = Record<string, PermGrant>;

/** What a session carries: the role's map and the person's own overrides. */
export interface PermissionSet {
  role: PermMap;
  overrides: PermMap;
  /** 2026-12-27 · every answer but `view` is no: a work order read through
      Site history. Never stored; set for one request, or one page. */
  view_only?: boolean;
}

export const EMPTY_PERMISSION_SET: PermissionSet = { role: {}, overrides: {} };

export function permParent(key: string): string | null {
  const i = key.lastIndexOf('/');
  return i < 0 ? null : key.slice(0, i);
}

/** Walk one map up the path chain; undefined when nothing on the chain says. */
export function resolvePerm(
  map: PermMap | null | undefined,
  key: string,
  action: PermAction,
): boolean | undefined {
  if (!map) return undefined;
  let k: string | null = key;
  while (k !== null) {
    const v = map[k]?.[action];
    if (typeof v === 'boolean') return v;
    k = permParent(k);
  }
  return undefined;
}

/** The one decision function. Both layers, then the default (no). */
export function permAllows(
  set: PermissionSet | null | undefined,
  key: string,
  action: PermAction,
  superAdmin = false,
): boolean {
  if (superAdmin) return true;
  if (!set) return false;
  if (set.view_only && action !== 'view') return false;
  return resolvePerm(set.overrides, key, action) ?? resolvePerm(set.role, key, action) ?? false;
}

/** Drop empty grant objects and anything that is not a boolean, so the stored
    JSON only ever holds decisions. Unknown paths are kept — a path is data,
    and a field that does not exist yet is not an error. */
export function normalizePermMap(raw: unknown): PermMap {
  const out: PermMap = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, grant] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof key !== 'string' || key.length === 0 || key.length > 400) continue;
    if (!grant || typeof grant !== 'object' || Array.isArray(grant)) continue;
    const g: PermGrant = {};
    for (const action of PERM_ACTIONS) {
      const v = (grant as Record<string, unknown>)[action];
      if (typeof v === 'boolean') g[action] = v;
    }
    if (Object.keys(g).length > 0) out[key] = g;
  }
  return out;
}

// ── The work-order field sections ────────────────────────────────────────────
// The operator's grouping of the custom-field catalogue (2026-08). It is the
// All-fields tab's default layout AND the middle level of every field's
// permission path, so "hide Finances" is one toggle on 'work_orders/fields/finances'.
// Keys are catalogue keys (`fields.<json key>`), stable across label renames.

export interface FieldSectionDef {
  title: string;
  /** Path segment under work_orders/fields/. */
  slug: string;
  keys: string[];
  /** Spans the full width of the All-fields section grid. */
  wide?: boolean;
}

export const FIELD_SECTIONS: FieldSectionDef[] = [
  {
    title: 'Overview',
    slug: 'overview',
    wide: true,
    keys: [
      // Rule 2.5.1: the Emergency checkbox leads — it is the one thing to know
      // first, and its permission path is work_orders/fields/overview/….
      'fields.Emergency',
      // Rules 7.3.x: the Escalated flag sits beside it (0038); the dispatcher
      // tiers are view-only on it, so the Escalation button is a manager's.
      'fields.Escalated',
      'fields.35. WO Description',
      // 0130 · a recall, and the work order it recalls.
      'fields.Is Recall',
      'fields.Original WO',
      // Rule 11.2.2's Parts_Required_List (0035): the Parts tab edits it and
      // Waiting for Parts / Please Order Parts are refused while it is empty.
      'fields.Parts Required',
      // 0190 · "Technician buys the materials": Waiting for Parts without a request.
      'fields.Tech Buys Materials',
      // 0236 · ClickUp's task tags, picked on the Parts tab.
      'fields.Tags',
      'fields.20. Last Update',
      'fields.On Hold', // 0278 · the header button; keeps a finished job from moving on
      'fields.On Hold Note',
      'fields.Above and Beyond', // 0259 · everyone fills it in, on Overview
      'fields.29. PDF Link',
      'fields.28. Sharepoint Link',
      'fields.37. PDF',
      'fields.Trade',
      // 0063 · what the create form asks beside the trade.
      'fields.Sub Category',
      'fields.Problem Type',
      'fields.Problem Type Other', // 0205
      'fields.Supplier Type',
      'fields.Work Permit Needed',
    ],
  },
  {
    title: 'Client',
    slug: 'client',
    keys: ['fields.✅ Client AFM', 'fields.22. FM', 'fields.Client', 'fields.Store'],
  },
  {
    title: 'Site',
    slug: 'site',
    keys: ['fields.17. Address', 'fields.Street Address', 'fields.City', 'fields.State', 'fields.Zip Code'],
  },
  {
    title: 'Finances',
    slug: 'finances',
    keys: [
      'fields.1. Not Fully Paid',
      'fields.No Cost', // 0198
      'fields.No Charge', // 0228
      'fields.16. Client NTE 🔴',
      'fields.34. Cost',
      // 2026-11-16 (0152): the expected cost, typed — Cost comes from payments.
      'fields.Projected Cost',
      'fields.Total Invoiced',
      'fields.Profit',
      'fields.Discount',
      'fields.Client Quote',
      // 2026-10-22 (0094): a manager accepts the margin as it is, and says why.
      'fields.Profitability Exception',
      'fields.Profitability Exception Notes',
    ],
  },
  {
    title: 'Dates',
    slug: 'dates',
    keys: [
      'fields.❌Today',
      'fields.🚨 SLA Requested',
      'fields.🚨 SLA Updated',
      // 2026-12-03 (Elise) · created, received, due.
      'fields.Date Created',
      'fields.Date-Time Received',
      'fields.Due Date',
      // 0037 — rule 11.1.1's SLA, a hand-typed datetime the intake gate needs.
      'fields.SLA Due Date',
      // 0024 — the Due Today view's other three dates. Quote Due Date is
      // computed from the assessment check-out (rule 2.3.2), never typed.
      'fields.Scheduled Date',
      'fields.Parts Arrival Date',
      'fields.Quote Due Date',
    ],
  },
  {
    title: 'CICO',
    slug: 'cico',
    // Since 0021 the first five keys are OWNED BY THE VISIT LOG (wo_visit):
    // they mirror the latest visit and the All-fields tab renders the log in
    // their place. They stay here so their permission rides with the section.
    wide: true,
    keys: [
      'fields.Visit Type',
      'fields.18. Check-in/out Status',
      'fields.Checked-in At',
      'fields.Checked-out At',
      'fields.25. IVR Link',
      'fields.30. IVR Pin',
      'fields.CICO Method',
      'fields.24. Sign-Off Link',
    ],
  },
  {
    title: 'People',
    slug: 'people',
    keys: [
      'fields.AM',
      'fields.TL',
      'fields.ATL',
      'fields.Assignee',
      'fields.Completion Assignee',
      'fields.Previous Assignees',
      'fields.Sales Owner',
      // 0124 · an OM Under Probation on the job (SUPPORT_TRAINEE_KEY).
      'fields.Support Trainee',
      // 0161 · the OP Admin on the job (OA_SEAT_KEY).
      'fields.OP Admin',
    ],
  },
  {
    title: 'Technician',
    slug: 'technician',
    keys: ['fields.Tech Name', 'fields.Tech Phone Number', 'fields.Tech Map', 'fields.Tech Quote'],
  },
  {
    title: 'Payments',
    slug: 'payments',
    keys: ['fields.26. PPR Link', 'fields.27. Yoda Link'],
  },
  {
    title: 'Invoicing',
    slug: 'invoicing',
    keys: ['fields.Invoice #', 'fields.Invoice Date', 'fields.Days since Invoiced'],
  },
  {
    title: 'AR',
    slug: 'ar',
    keys: [
      'fields.Admin Comment',
      'fields.Grey Flag Date',
      'fields.Quote Check',
      'fields.Audited',
      'fields.GTG',
      // Rule 11.3.4's BFI_Checkbox (0061): ticked, Ops Completed asks for a
      // before photo and a sign-off instead of an after photo.
      'fields.Bill For Incurred',
      // 0125 · ClickUp's INV/COLL checkbox; admins only for now (view false
      // for every other role).
      'fields.INV/COLL',
      'fields.Invoices Not Paid Comment', // 0239 · the dispatchers and above edit it
    ],
  },
  {
    // 2026-10-22 (0094): what went wrong on the job, a manager's call — Bad
    // quote moved here from AR. Keys in PENALTY_FIELDS (managerFlags.ts).
    title: 'Penalties',
    slug: 'penalties',
    keys: [
      'fields.12. Bad quote',
      'fields.Penalty',
      'fields.Late Quote',
      'fields.Missed ETA',
      'fields.Recall',
      'fields.Penalty Description',
    ],
  },
  {
    title: 'QC',
    slug: 'qc',
    keys: [
      'fields.MoD Call',
      'fields.MoD Call Notes',
      'fields.QC Date',
      'fields.Days Since QC',
      'fields.MOD Date',
      // 0124 · admins only for now (view false for every other role).
      'fields.QC Notes',
    ],
  },
  {
    title: 'Other',
    slug: 'other',
    keys: ['fields.Days since Done', 'fields.Show in CA'],
  },
  {
    title: 'Integrations',
    slug: 'integrations',
    keys: ['fields.Client Portal Type', 'fields.Portal ID', 'fields.Ecotrak ID'],
  },
];

/** Custom fields no section names. */
export const MORE_SECTION_SLUG = 'more';
export const MORE_SECTION_TITLE = 'More fields';
/** The promoted columns (client, city, NTE, …) — the work order's own header. */
export const HEADER_SECTION_SLUG = 'header';
export const HEADER_SECTION_TITLE = 'Work order header';

const SECTION_SLUG_BY_KEY = new Map<string, string>();
FIELD_SECTIONS.forEach((sec) => sec.keys.forEach((k) => SECTION_SLUG_BY_KEY.set(k, sec.slug)));

/** Which section a catalogue key belongs to, as a path segment. */
export function fieldSectionSlug(catalogueKey: string): string {
  if (!catalogueKey.startsWith('fields.')) return HEADER_SECTION_SLUG;
  return SECTION_SLUG_BY_KEY.get(catalogueKey) ?? MORE_SECTION_SLUG;
}

export const WO_FIELDS_PERM_ROOT = 'work_orders/fields';

/** The permission path of one catalogue field. */
export function fieldPermKey(catalogueKey: string): string {
  return `${WO_FIELDS_PERM_ROOT}/${fieldSectionSlug(catalogueKey)}/${catalogueKey}`;
}

/** The permission path of one field SECTION. */
export function fieldSectionPermKey(slug: string): string {
  return `${WO_FIELDS_PERM_ROOT}/${slug}`;
}

// ── The work-order detail tabs ───────────────────────────────────────────────

export const WO_TABS: { id: string; label: string }[] = [
  // 2026-10-22 · Overview leads (and is the landing tab); Drive is the
  // work order's photos and files, which used to sit on Overview.
  // Elise, 2026-11-04 · the order of the work-order tab strip.
  { id: 'overview', label: 'Overview' },
  // 2026-12-27 · no tab: this row decides whether the Site history card (every
  // other job at the same address) shows on Overview.
  { id: 'site-history', label: 'Site history' },
  { id: 'cico', label: 'CICO' },
  // 2026-10-27 · the client quote, moved off Finances onto a tab of its own.
  { id: 'quotes', label: 'Quote' },
  { id: 'money', label: 'Finances' },
  { id: 'payables', label: 'Payables' },
  // 2026-11-09 · no longer tabs: these two rows decide whether the People
  // (with Assignment history) and Dates cards show on Overview.
  { id: 'people', label: 'People' },
  { id: 'dates', label: 'Dates' },
  { id: 'drive', label: 'Drive' },
  { id: 'messages', label: 'Messages' },
  // 2026-10-27 · the Penalties fields (0094) on a tab of their own (they sat
  // on Finances for a day).
  { id: 'penalties', label: 'Penalties' },
  { id: 'parts', label: 'Parts' },
  // 0095 · Tech Hub (was People › Technicians, which rode on People's row):
  // suggested vendors, hiring, technician calls and texts, the AI quote draft.
  { id: 'technicians', label: 'Tech Hub' },
  { id: 'audit', label: 'Logs' },
  { id: 'fields', label: 'All fields' },
  { id: 'site', label: 'Site' },
  // 2026-11-02 · every notice and Pulse ping raised about the work order.
  { id: 'notifications', label: 'Notifications' },
  // 0064 · the record's own tabs. Since 2026-10-20 Checklist and Related have
  // no button on the work-order page (a link to them still opens them);
  // Timelog is no tab of its own, its row decides whether its cards show on
  // CICO.
  { id: 'tasks', label: 'Checklist' },
  { id: 'costs', label: 'Cost breakdown' },
  { id: 'timelog', label: 'Timelog & metrics' },
  { id: 'related', label: 'Related' },
];

export function tabPermKey(tabId: string): string {
  return `work_orders/tabs/${tabId}`;
}

// ── The admin console sections ───────────────────────────────────────────────

export const ADMIN_PERM_SECTIONS: { slug: string; label: string; actions: PermAction[] }[] = [
  { slug: 'users', label: 'Users', actions: ['view', 'edit'] },
  { slug: 'roles', label: 'Roles', actions: ['view', 'edit'] },
  // 'edit' = the holiday table (0024); the rest of Settings is read-only.
  { slug: 'settings', label: 'Settings', actions: ['view', 'edit'] },
  { slug: 'automations', label: 'Automations', actions: ['view', 'edit'] },
  { slug: 'fields', label: 'Custom fields', actions: ['view', 'edit'] },
  { slug: 'themes', label: 'Themes', actions: ['view'] },
  { slug: 'audit', label: 'Audit log', actions: ['view'] },
  { slug: 'trash', label: 'Trash', actions: ['view', 'edit'] },
  // 0057 · map settings, preferred vendors, vendor statuses, the map alerts.
  { slug: 'vendors', label: 'Vendors & map', actions: ['view', 'edit'] },
  // 0062 · the site-type and asset-category lists; who is restricted to which sites.
  { slug: 'portfolio', label: 'Sites & assets', actions: ['view', 'edit'] },
  // 0074 · every connector (Quo, Ecotrak, SharePoint, Claude, …) with its on / off switch.
  { slug: 'integrations', label: 'Integrations', actions: ['view', 'edit'] },
  // 0075 · the living BRD, SOP and work-order lifecycle (read-only: nothing to edit).
  { slug: 'docs', label: 'Documentation', actions: ['view'] },
];

/** 0260 · Work orders › Status changes › Move completed work orders, an exact
    row (completedLock.ts is its rule). */
export const COMPLETED_STATUS_PERM_KEY = 'work_orders/status/completed';

/** Elise, 2026-12-29 · the Adjust button in Admin › Users for someone who is
    not a super admin. Read at its exact path (`mayAdjustUsers`, access.ts):
    were it inherited, everyone with Users › Edit would have gained it. */
export const USERS_ADJUST_PERM_KEY = 'admin/users/adjust';

/** Elise, 2026-12-29 · which roles a person sees and may change in Admin › Roles:
    one path per role under `admin/roles`, unset = what the Roles row says. */
export function rolePermKey(code: string): string {
  return `admin/roles/${encodeURIComponent(code)}`;
}

export function adminPermKey(slug: string): string {
  return `admin/${slug}`;
}

// ── The tree the permission editor renders ───────────────────────────────────

export interface PermNode {
  key: string;
  label: string;
  /** Which actions make sense here; the others render blank. */
  actions: PermAction[];
  note?: string;
  children?: PermNode[];
  /** 0025: drawn as ONE choice across the row instead of a box per action —
      the status-change mode (direct / request / none) is the only one so far.
      Each choice is the grant it stores; "inherit" is no entry at all. */
  choices?: { code: string; label: string; hint?: string; grant: PermGrant }[];
  /** 0050: answered at THIS path only — no walk up the tree. A choice whose
      grant is empty is the "nothing set" answer (the dashboard scope's
      "Same as work orders"), and picking it removes the entry. */
  exact?: boolean;
}

/** The three-way status-change choice as the grants it stores (0025). */
export const STATUS_MODE_CHOICES: NonNullable<PermNode['choices']> = [
  { code: 'direct', label: 'Change directly', hint: 'Moves the status straight away', grant: { edit: true, create: true } },
  { code: 'request', label: 'Must request', hint: 'Asks a manager; the status moves when they approve', grant: { edit: false, create: true } },
  { code: 'none', label: 'Not allowed', hint: 'No status button at all', grant: { edit: false, create: false } },
];

// ── Which work orders a person can see (0026 · rule 8.5, the roadmap's
// "my book / my entity") ─────────────────────────────────────────────────────
// Row-level scope on top of the field-level grants above. `work_orders/scope`
// :view answers "everything?". Unset, it inherits `work_orders`:view, so a
// role that can open the list sees all of it until narrowed; set to false it
// means "only the work orders assigned to them" — plus every billing entity
// (the Comp field) granted underneath as `work_orders/scope/entity/<Comp>`.
// Per person from Adjust, as usual: an override at any of these paths beats
// the role, so "let this OM see everything later" is one click.
export const WO_SCOPE_PERM_KEY = 'work_orders/scope';

/** Elise, 2026-12-30 · when a person's Teams messages go out: as soon as they
    click, or once a manager approves what they asked for. Per role in Roles, per
    person from Adjust, and both in Admin › Integrations › Microsoft Teams. Read
    at the exact path, the person first; unset = once clicked. */
export const TEAMS_TIMING_KINDS = ['cico', 'increase'] as const;
export type TeamsTimingKind = (typeof TEAMS_TIMING_KINDS)[number];
export type TeamsTiming = 'clicked' | 'approved';
export const TEAMS_TIMING_LABEL: Record<TeamsTiming, string> = { clicked: 'Once clicked', approved: 'Once approved' };
export const TEAMS_TIMING_KIND_LABEL: Record<TeamsTimingKind, string> = {
  cico: 'Teams: check-ins and check-outs',
  increase: 'Teams: NTE increases',
};
export function teamsTimingPermKey(kind: TeamsTimingKind): string {
  return `work_orders/teams_${kind}`;
}
export const TEAMS_TIMING_GRANT: Record<TeamsTiming, PermGrant> = { clicked: { create: true }, approved: { create: false } };
export const TEAMS_TIMING_CHOICES: NonNullable<PermNode['choices']> = [
  { code: 'clicked', label: TEAMS_TIMING_LABEL.clicked, hint: 'Posted in the Teams group as soon as they send it', grant: TEAMS_TIMING_GRANT.clicked },
  { code: 'approved', label: TEAMS_TIMING_LABEL.approved, hint: 'Posted in the Teams group when a manager approves it', grant: TEAMS_TIMING_GRANT.approved },
];
/** What one map says, or null when it says nothing. */
export function teamsTimingIn(map: PermMap | null | undefined, kind: TeamsTimingKind): TeamsTiming | null {
  const v = map?.[teamsTimingPermKey(kind)]?.create;
  return typeof v === 'boolean' ? (v ? 'clicked' : 'approved') : null;
}
export function resolveTeamsTiming(set: PermissionSet | null | undefined, kind: TeamsTimingKind): TeamsTiming {
  return teamsTimingIn(set?.overrides, kind) ?? teamsTimingIn(set?.role, kind) ?? 'clicked';
}

/** Elise, 2026-10-27 · the Pulse (sidebar page, /pulse, the obligations list
    and the bell's Pulse alerts) has its own row in Roles, under Work orders.
    Unset follows `work_orders` view, so nobody gained or lost it when the
    row appeared. The clock chips and the Obligations card on ONE work order
    stay on `work_orders` view: they are part of that work order. */
export const PULSE_PERM_KEY = 'work_orders/pulse';

/** 0108 (Elise, 2026-10-29): the Payments page in the sidebar — every
 *  payment across the person's work orders — apart from `payments` view,
 *  which still opens a work order's Payables. Unset follows `payments` view;
 *  0108 turns it off for the three dispatcher roles, who see payments only
 *  inside the work order. */
export const PAYMENTS_PAGE_PERM_KEY = 'payments/page';

/** 0111 (Elise, 2026-10-29): the Quotes page in the sidebar apart from
 *  `quotes` view, which also opens a work order's Quotes tab (the builder).
 *  Unset follows `quotes` view. 0111 copies each dispatcher role's old Quotes
 *  setting here and turns `quotes` view on, so the tab shows for them whether
 *  or not the page does. */
export const QUOTES_PAGE_PERM_KEY = 'quotes/page';
export const WO_SCOPE_ENTITY_ROOT = `${WO_SCOPE_PERM_KEY}/entity`;

/** Elise, 2026-12-09 · "Only their clients", a tick under Which work orders
    beside the entities: the work orders of the clients assigned to the person
    in Admin › Users and nothing else (not the ones they are on, not a whole
    entity), held to the entities ticked beside it when any is. Made for the
    sales team: pick the entity, then whether they see only their clients or
    every client of it (By entity without this tick). Unset inherits the row
    above, which is off on Only theirs and By entity. */
export const WO_SCOPE_CLIENTS_ONLY_PERM_KEY = `${WO_SCOPE_PERM_KEY}/clients_only`;

/** Path segments cannot hold '/', so the entity code is URI-encoded. */
export function woScopeEntityPermKey(entity: string): string {
  return `${WO_SCOPE_ENTITY_ROOT}/${encodeURIComponent(entity)}`;
}

/** Elise, 2026-12-01 · a third answer, "By entity": the work orders of the
    billing entities ticked underneath, and not the ones they are on elsewhere.
    Stored as `approve` on the same path (view false) so the role editor, the
    per-person Adjust, the audit diff and inheritance need nothing new; unset
    `approve` inherits `work_orders` approve, which no role holds. */
export const WO_SCOPE_CHOICES: NonNullable<PermNode['choices']> = [
  { code: 'all', label: 'Everything', hint: 'Every work order', grant: { view: true, approve: false } },
  {
    code: 'assigned',
    label: 'Only theirs',
    hint: 'Work orders they are on (Assignee, TL, ATL, AM or any other people field), plus every billing entity ticked underneath',
    grant: { view: false, approve: false },
  },
  {
    code: 'entity',
    label: 'By entity',
    hint: 'Only the work orders of the billing entities ticked underneath (not the ones they are on elsewhere)',
    grant: { view: false, approve: true },
  },
];

/** 0279 (Elise, 2026-12-29) · "Only theirs" stays their list; these two let
    them READ everybody's: the All work orders tab, and the search box. A job
    that is not theirs opens view only. */
export const WO_ALL_TAB_PERM_KEY = `${WO_SCOPE_PERM_KEY}/all_tab`;
export const WO_ALL_SEARCH_PERM_KEY = `${WO_SCOPE_PERM_KEY}/all_search`;

export interface WoReadAll {
  tab: boolean;
  search: boolean;
}

/** Which of the two a person has. Only someone on "Only theirs": Everything
    needs neither, and By entity and Only their clients are limits this never
    widens (nor a list of sites: the API still holds a person to theirs). */
export function resolveWoReadAll(set: PermissionSet | null | undefined, superAdmin = false): WoReadAll {
  const s = resolveWoScope(set, superAdmin);
  if (s.all || !s.own || s.clientsOnly) return { tab: false, search: false };
  return { tab: permAllows(set, WO_ALL_TAB_PERM_KEY, 'view'), search: permAllows(set, WO_ALL_SEARCH_PERM_KEY, 'view') };
}

export interface WoScope {
  /** true = no row restriction at all. */
  all: boolean;
  /** Billing entities (Comp) whose work orders they see in full, when not `all`. */
  entities: string[];
  /** The work orders they are on count too ("Only theirs"); false = "By entity". */
  own: boolean;
  /** "Only their clients": their assigned clients alone, inside `entities`
      when any is ticked. Set only when true. */
  clientsOnly?: boolean;
}

/** The row scope a permission set resolves to — the API filters by it and
    the web says so on the list. Super admins see everything. */
export function resolveWoScope(set: PermissionSet | null | undefined, superAdmin = false): WoScope {
  if (superAdmin || permAllows(set, WO_SCOPE_PERM_KEY, 'view')) return { all: true, entities: [], own: true };
  const prefix = `${WO_SCOPE_ENTITY_ROOT}/`;
  const keys = new Set<string>();
  for (const map of [set?.role ?? {}, set?.overrides ?? {}]) {
    for (const k of Object.keys(map)) if (k.startsWith(prefix)) keys.add(k);
  }
  const entities: string[] = [];
  for (const k of keys) {
    if (permAllows(set, k, 'view')) entities.push(decodeURIComponent(k.slice(prefix.length)));
  }
  const out: WoScope = { all: false, entities: entities.sort(), own: !permAllows(set, WO_SCOPE_PERM_KEY, 'approve') };
  if (permAllows(set, WO_SCOPE_CLIENTS_ONLY_PERM_KEY, 'view')) out.clientsOnly = true;
  return out;
}

// ── Which dashboards a role opens, and what each one counts (0050) ───────────
// Every dashboard is a path under `dashboard/boards`: the two built-in pages
// (Needs Attention, Main Dashboard) by a fixed ref, a shipped dashboard by its
// system_key, one somebody built by its id. `view` there = the tab shows up.
// A new dashboard inherits the `dashboard/boards` row, which 0050 sets to
// "no" on every role, so it stays with its builder until it is ticked (from
// Roles, or with the Share button on the dashboard itself, which writes the
// same paths). The builder and super admins always see it.
//
// Under each one, `…/scope` says which work orders its cards count, read at
// that exact path (never inherited from the view tick above it):
//   unset  = the same as the person's "Which work orders" (the default)
//   true   = every work order
//   false  = only the ones assigned to them (+ the entities ticked there)
// It changes what the cards COUNT only. Clicking through to the list lands on
// the list, which is still scoped by "Which work orders".
export const DASH_BOARDS_PERM_ROOT = 'dashboard/boards';

/** The two pages every Dashboard section has, whatever records exist. */
export const DASH_BUILTIN_BOARDS: { ref: string; label: string }[] = [
  { ref: 'attention', label: 'Needs Attention' },
  { ref: 'main', label: 'Main Dashboard' },
];

/** A dashboard record's ref: its system_key when we ship it (so the grant
    survives the row being re-created), its id otherwise. */
export function dashboardRef(d: { id: string; system_key: string | null }): string {
  return d.system_key ?? d.id;
}

export function dashboardPermKey(ref: string): string {
  return `${DASH_BOARDS_PERM_ROOT}/${encodeURIComponent(ref)}`;
}

export function dashboardScopePermKey(ref: string): string {
  return `${dashboardPermKey(ref)}/scope`;
}

export const DASH_SCOPE_CHOICES: NonNullable<PermNode['choices']> = [
  { code: 'same', label: 'Same as work orders', hint: 'Counts what their "Which work orders" row allows', grant: {} },
  { code: 'all', label: 'Everything', hint: 'Counts every work order, not just theirs', grant: { view: true } },
  {
    code: 'assigned',
    label: 'Only theirs',
    hint: 'Counts only the work orders they are on (any people field), plus any entity ticked under "Which work orders"',
    grant: { view: false },
  },
];

/** A dashboard's own scope choice: true = everything, false = only theirs,
    undefined = follow the work-order scope. The person's override first,
    then the role, at the exact path. */
export function resolveDashboardScope(
  set: PermissionSet | null | undefined,
  ref: string,
): boolean | undefined {
  const key = dashboardScopePermKey(ref);
  const own = set?.overrides?.[key]?.view;
  if (typeof own === 'boolean') return own;
  const role = set?.role?.[key]?.view;
  return typeof role === 'boolean' ? role : undefined;
}

/** The permission set a dashboard's cards are counted with: the person's own,
    with "Which work orders" replaced by the dashboard's choice when it has
    one. Everything else (field grants, entity ticks) is untouched. */
export function withDashboardScope(set: PermissionSet, ref: string): PermissionSet {
  const all = resolveDashboardScope(set, ref);
  if (all === undefined) return set;
  // Elise, 2026-12-04 · a By-entity person stays inside their entities on
  // every dashboard, whatever the dashboard's own choice says.
  const scope = resolveWoScope(set);
  // 2026-12-09 · …and so does someone on "Only their clients".
  if (!scope.all && (!scope.own || scope.clientsOnly)) return set;
  return {
    role: set.role,
    overrides: { ...set.overrides, [WO_SCOPE_PERM_KEY]: { ...set.overrides[WO_SCOPE_PERM_KEY], view: all } },
  };
}

// ── Which work orders the Approvals section shows (Elise, 2026-12-14) ────────
// Since 2026-11-16 the Approvals inbox, its quote / payment / purchase / NTE
// lanes and the badge show a person only the work orders they are ON (plus
// their own requests and the new work orders waiting for acceptance). This row
// lets a role (or one person, from Adjust) see more, always inside their
// "Which work orders":
//   unset             = Only theirs (the behaviour before the row existed)
//   view true         = Every work order they can see
//   view false + approve true = By entity: the billing entities ticked below
// Read at its exact path (never inherited from `approvals` view, which every
// manager holds), the override first, then the role.
export const APPROVALS_SCOPE_PERM_KEY = 'approvals/scope';
export const APPROVALS_SCOPE_ENTITY_ROOT = `${APPROVALS_SCOPE_PERM_KEY}/entity`;

export function approvalsScopeEntityPermKey(entity: string): string {
  return `${APPROVALS_SCOPE_ENTITY_ROOT}/${encodeURIComponent(entity)}`;
}

export const APPROVALS_SCOPE_CHOICES: NonNullable<PermNode['choices']> = [
  {
    code: 'assigned',
    label: 'Only theirs',
    hint: 'Approvals on the work orders they are on (any people field), plus their own requests',
    grant: {},
  },
  { code: 'all', label: 'Every work order', hint: 'Every approval on the work orders they can see', grant: { view: true } },
  {
    code: 'entity',
    label: 'By entity',
    hint: 'Approvals on the work orders of the billing entities ticked underneath, plus their own requests',
    grant: { view: false, approve: true },
  },
];

export type ApprovalsScopeMode = 'assigned' | 'all' | 'entity';

export interface ApprovalsScope {
  mode: ApprovalsScopeMode;
  /** The ticked billing entities, when `mode` is 'entity'. */
  entities: string[];
}

/** One grant at its exact path: the person's own, else the role's; undefined = unset. */
export const exactGrant = (set: PermissionSet | null | undefined, key: string, action: PermAction): boolean | undefined => {
  const own = set?.overrides?.[key]?.[action];
  if (typeof own === 'boolean') return own;
  const role = set?.role?.[key]?.[action];
  return typeof role === 'boolean' ? role : undefined;
};

/** The Approvals row's answer for a permission set (exact paths only). */
export function resolveApprovalsScope(set: PermissionSet | null | undefined): ApprovalsScope {
  if (exactGrant(set, APPROVALS_SCOPE_PERM_KEY, 'view') === true) return { mode: 'all', entities: [] };
  if (exactGrant(set, APPROVALS_SCOPE_PERM_KEY, 'approve') !== true) return { mode: 'assigned', entities: [] };
  const prefix = `${APPROVALS_SCOPE_ENTITY_ROOT}/`;
  const keys = new Set<string>();
  for (const map of [set?.role ?? {}, set?.overrides ?? {}]) {
    for (const k of Object.keys(map)) if (k.startsWith(prefix)) keys.add(k);
  }
  const entities = [...keys]
    .filter((k) => exactGrant(set, k, 'view') === true)
    .map((k) => decodeURIComponent(k.slice(prefix.length)))
    .sort();
  return { mode: 'entity', entities };
}

// ── Approving on their own work orders only (Elise, 2026-12-29) ──────────────
// Every kind of approval has a second tick beside Approve: `approvals/<kind>/
// assigned` approve. With the kind's Approve they decide on every work order;
// with this tick alone, only on the work orders they are assigned to (any
// people field but Support Trainee), and never on their own request. Read at
// its exact path. The tick also shows them that kind in Approvals; the amount
// limits and the role rules on money apply on top. The API adds the grant for
// one work order at a time (services/assignedApprovals.ts).
export type AssignedApprovalSection = 'nte' | 'money' | 'status' | 'snooze' | 'rates' | 'reviews' | 'quotes' | 'payments' | 'purchases';

/** Each kind, and the permission whose `approve` decides it. */
export const ASSIGNED_APPROVAL_GRANTS: Record<AssignedApprovalSection, string> = {
  nte: 'approvals/nte',
  money: 'approvals/money',
  status: 'approvals/status',
  snooze: 'approvals/snooze',
  rates: 'approvals/rates',
  reviews: 'approvals/reviews',
  quotes: 'quotes',
  payments: 'payments',
  purchases: 'purchasing/requests',
};
export const ASSIGNED_APPROVAL_SECTIONS = Object.keys(ASSIGNED_APPROVAL_GRANTS) as AssignedApprovalSection[];

export function assignedApprovalPermKey(section: AssignedApprovalSection): string {
  return `approvals/${section}/assigned`;
}

/** The tick is on: they decide this kind on the work orders they are assigned
    to. (View switched off above it switches it off too.) */
export function approvesWhenAssigned(set: PermissionSet, section: AssignedApprovalSection): boolean {
  const key = assignedApprovalPermKey(section);
  return exactGrant(set, key, 'approve') === true && permAllows(set, key, 'view');
}

/** Someone may open the Approvals page: its View, or any of those ticks. */
export function mayOpenApprovals(set: PermissionSet, isSuperAdmin = false): boolean {
  return permAllows(set, 'approvals', 'view', isSuperAdmin) || ASSIGNED_APPROVAL_SECTIONS.some((s) => approvesWhenAssigned(set, s));
}

const assignedApprovalNode = (section: AssignedApprovalSection, extra = ''): PermNode => ({
  key: assignedApprovalPermKey(section),
  label: 'Only on work orders they are assigned to',
  actions: ['approve'],
  exact: true,
  note: `Tick this instead of Approve to let them decide only on the work orders they are assigned to, never on their own requests.${extra}`,
});

export interface PermFieldInfo {
  key: string;
  label: string;
  custom?: boolean;
}

export interface PermDashboardInfo {
  ref: string;
  label: string;
  note?: string;
}

export interface PermissionTreeOptions {
  /** Billing-entity codes (Comp) to offer under "Which work orders". */
  entities?: string[];
  /** 0050 · the dashboard records, listed under Dashboard › Which dashboards
      after the two built-in pages. */
  dashboards?: PermDashboardInfo[];
  /** The roles, listed under Admin console › Roles. */
  roles?: { code: string; label: string }[];
}

/**
 * Every permission the product has, as a tree — sections at the top, then
 * tabs, field sections and fields under Work orders, and the admin sections
 * under Admin. Built from the live field catalogue so an admin-added field
 * shows up (under "More fields") without a deploy.
 */
export function buildPermissionTree(
  fields: PermFieldInfo[],
  opts: PermissionTreeOptions = {},
): PermNode[] {
  const bySection = new Map<string, PermFieldInfo[]>();
  for (const f of fields) {
    const slug = fieldSectionSlug(f.key);
    const list = bySection.get(slug) ?? [];
    list.push(f);
    bySection.set(slug, list);
  }
  // Curated sections in their order, then the header columns, then the rest.
  const orderIndex = new Map<string, number>();
  FIELD_SECTIONS.forEach((s, i) => orderIndex.set(s.slug, i));
  const sectionNodes: PermNode[] = [];
  const sectionTitle = (slug: string) =>
    slug === HEADER_SECTION_SLUG
      ? HEADER_SECTION_TITLE
      : slug === MORE_SECTION_SLUG
        ? MORE_SECTION_TITLE
        : (FIELD_SECTIONS.find((s) => s.slug === slug)?.title ?? slug);
  const sectionOrder = (slug: string) =>
    slug === HEADER_SECTION_SLUG ? -1 : (orderIndex.get(slug) ?? FIELD_SECTIONS.length);
  for (const slug of [...bySection.keys()].sort((a, b) => sectionOrder(a) - sectionOrder(b))) {
    const members = bySection.get(slug) ?? [];
    const keyOrder =
      slug === HEADER_SECTION_SLUG || slug === MORE_SECTION_SLUG
        ? null
        : (FIELD_SECTIONS.find((s) => s.slug === slug)?.keys ?? null);
    const sorted = keyOrder
      ? [...members].sort((a, b) => keyOrder.indexOf(a.key) - keyOrder.indexOf(b.key))
      : members;
    sectionNodes.push({
      key: fieldSectionPermKey(slug),
      label: sectionTitle(slug),
      actions: ['view', 'edit'],
      children: sorted.map((f) => ({
        key: fieldPermKey(f.key),
        label: f.label,
        actions: ['view', 'edit'],
      })),
    });
  }

  return [
    {
      key: 'dashboard',
      label: 'Dashboard',
      // 0042 · create = build a dashboard and share it. Opening a shared one
      // never widens what its cards count: they are scoped to the viewer like
      // every other query, so sharing spreads the QUESTION, not the rows.
      actions: ['view', 'create'],
      note: 'View = open the section and build dashboards of their own. Create = share them with other roles and people.',
      children: [
        {
          key: DASH_BOARDS_PERM_ROOT,
          label: 'Which dashboards',
          actions: ['view'],
          note: 'Tick the dashboards this role can open. A new dashboard follows this row until it is ticked on its own; whoever built it always sees it.',
          children: [...DASH_BUILTIN_BOARDS, ...(opts.dashboards ?? [])].map((b: PermDashboardInfo) => ({
            key: dashboardPermKey(b.ref),
            label: b.label,
            actions: ['view'] as PermAction[],
            note: b.note,
            children: [
              {
                key: dashboardScopePermKey(b.ref),
                label: 'Which work orders it counts',
                actions: ['view'] as PermAction[],
                note: 'Changes what the cards count, not the list they open.',
                choices: DASH_SCOPE_CHOICES,
                exact: true,
              },
            ],
          })),
        },
      ],
    },
    {
      key: 'work_orders',
      label: 'Work orders',
      actions: ['view', 'create', 'edit', 'delete'],
      note: 'Create = import and Add work order; edit = field values and status; delete = bulk delete to Trash.',
      children: [
        {
          key: WO_SCOPE_PERM_KEY,
          label: 'Which work orders',
          actions: ['view', 'approve'],
          note: 'Everything; only the ones they are on; or by entity — only the billing entities ticked below. With Only theirs, a ticked entity is added to theirs. The clients assigned to a person in Admin › Users count as theirs as well. Only their clients: just those clients, inside the entities ticked below when any is.',
          choices: WO_SCOPE_CHOICES,
          children: [
            {
              key: WO_ALL_TAB_PERM_KEY,
              label: 'All work orders tab',
              actions: ['view'],
              note: 'With Only theirs: a second tab on Work Orders lists everybody’s. A job that is not theirs opens view only.',
            },
            {
              key: WO_ALL_SEARCH_PERM_KEY,
              label: 'Search finds every work order',
              actions: ['view'],
              note: 'With Only theirs: the search box at the top also finds jobs that are not theirs, and opens them view only.',
            },
            {
              key: WO_SCOPE_CLIENTS_ONLY_PERM_KEY,
              label: 'Only their clients',
              actions: ['view'],
              note: 'Only the work orders of the clients assigned to them in Admin › Users (not the ones they are on, not a whole entity), inside the entities ticked below when any is.',
            },
            ...(opts.entities ?? []).map((e): PermNode => ({
              key: woScopeEntityPermKey(e),
              label: `Entity · ${e}`,
              actions: ['view'],
            })),
          ],
        },
        {
          key: 'work_orders/status',
          label: 'Status changes',
          actions: ['create', 'edit'],
          note: 'Change directly, or must ask a manager. Set per role here; per person from Adjust.',
          choices: STATUS_MODE_CHOICES,
          children: [
            {
              // 0260 · COMPLETED_STATUS_PERM_KEY (completedLock.ts).
              key: 'work_orders/status/completed',
              label: 'Move completed work orders',
              actions: ['edit'],
              exact: true,
              note: 'Change the status of a work order that is Dispatcher Completed, Ops Completed, Ready to Invoice, Invoiced or Invoiced Not Paid. Not inherited from the row above. Unticked, the status is locked there, except that OP Admin, TL and ATL can cancel; it still moves by itself and from ClickUp.',
            },
          ],
        },
        {
          // 2026-10-27 · the Pulse page and the bell's Pulse alerts. Unset
          // follows work_orders view.
          key: PULSE_PERM_KEY,
          label: 'Pulse',
          actions: ['view'],
          note: 'The Pulse page in the sidebar and the Pulse alerts in the bell. Unticked, both are hidden and refused; the clocks on a work order still show.',
        },
        {
          // 0085 (#15) · the record bar's Cancel / Reopen, Pause / Resume and
          // Complete service. Unset follows work_orders edit; 0085 turns it
          // off for the roles that must request status changes.
          key: 'work_orders/lifecycle',
          label: 'Cancel, pause and complete',
          actions: ['edit'],
          note: 'Cancel or reopen a work order, pause or resume it, mark the service complete. Off for people who must request status changes, so these are not a side door around the request.',
        },
        {
          // 0052 · the Messages tab. Create = post at all; edit = change one's
          // own message while no client system has accepted it. The child is
          // whether a client-visible message may be posted (unset inherits).
          key: 'work_orders/comments',
          label: 'Messages',
          actions: ['create', 'edit'],
          note: 'Create = post a message; edit = change their own message before it is sent.',
          children: [
            {
              key: 'work_orders/comments/client',
              label: 'Message the client',
              // 0142 · view = read the client conversation at all.
              actions: ['view', 'create'],
              note: 'View = read the client-visible messages (the Client visible tab, the feed, the Last client message columns); create = post them — the ones the client CMMS receives. Posting needs view too.',
            },
          ],
        },
        {
          // 0054 · the Call button (through the Quo app) and the call log with
          // its transcripts. Drafting a quote from a call needs quotes too.
          key: 'work_orders/calls',
          label: 'Calls (Quo)',
          actions: ['view', 'create'],
          note: 'View = the call log and transcripts on a work order; create = place a call or paste a transcript.',
        },
        {
          // 0043 · seeing a file is seeing the work order (the read is scoped
          // like any other), so only adding and removing are granted here.
          // 0061 · approve = review uploads (rules 1.3.3 / 1.3.4); without
          // it a person sees approved files and their own uploads only.
          key: 'work_orders/attachments',
          label: 'Photos and files',
          actions: ['create', 'delete', 'approve'],
          note: 'Create = upload a photo or file; delete = remove one; approve = approve or decline uploads, which are hidden from everyone else until approved.',
        },
        ...TEAMS_TIMING_KINDS.map((k): PermNode => ({
          key: teamsTimingPermKey(k),
          label: TEAMS_TIMING_KIND_LABEL[k],
          actions: ['create'],
          exact: true,
          note:
            k === 'cico'
              ? 'When their check-in and check-out messages go to the Teams group. One that needs no approval is posted right away.'
              : 'When their NTE increase request goes to the Teams group: as they send it, or when a manager marks it as correct.',
          choices: TEAMS_TIMING_CHOICES,
        })),
        {
          key: WO_SHARE_PERM_KEY,
          label: 'Share work orders',
          actions: ['edit'],
          note: 'Give other people a work order they do not have, as a viewer or an editor. Unset follows Work orders edit.',
        },
        { key: 'work_orders/export', label: 'Export to CSV', actions: ['view'] },
        { key: 'work_orders/history', label: 'Field history', actions: ['view'] },
        {
          key: 'work_orders/tabs',
          label: 'Detail tabs',
          actions: ['view'],
          children: WO_TABS.map((t) => ({ key: tabPermKey(t.id), label: t.label, actions: ['view'] })),
        },
        {
          key: WO_FIELDS_PERM_ROOT,
          label: 'Fields',
          actions: ['view', 'edit'],
          note: 'A hidden field is left out of the detail page, the list columns, filters and exports.',
          children: sectionNodes,
        },
      ],
    },
    {
      key: 'quotes',
      label: 'Quotes',
      actions: ['view', 'create', 'edit', 'approve'],
      note: 'View = the Quotes tab on a work order; approve also covers reject and send to the client CMMS.',
      children: [
        {
          key: QUOTES_PAGE_PERM_KEY,
          label: 'Quotes page',
          actions: ['view'],
          note: 'The Quotes page in the sidebar: every quote across the work orders the person sees. Off = quotes only on the Quotes tab of a work order.',
        },
      ],
    },
    {
      key: 'payments',
      label: 'Payments',
      actions: ['view', 'create', 'approve'],
      note: 'View = the Payments tab and the ledger on a work order; create = raise a request; approve also covers reject.',
      children: [
        {
          key: PAYMENTS_PAGE_PERM_KEY,
          label: 'Payments page',
          actions: ['view'],
          note: 'The Payments page in the sidebar: every payment across the work orders the person sees. Off = payments only on the Payables tab of a work order.',
        },
        {
          key: 'payments/process',
          label: 'Process (send to Yoda, mark paid)',
          actions: ['edit'],
        },
      ],
    },
    {
      key: 'approvals',
      label: 'Approvals',
      actions: ['view', 'approve'],
      note: 'View = the Approvals inbox and the tasks on a work order; approve also covers reject and claim. Each section below can differ.',
      children: [
        {
          key: APPROVALS_SCOPE_PERM_KEY,
          label: 'Which work orders',
          actions: ['view', 'approve'],
          note: 'Which approvals they see: only those on the work orders they are on; every work order they can see; or by entity — the billing entities ticked below. Always inside their Work orders › Which work orders. New work orders waiting for acceptance and their own requests always show.',
          choices: APPROVALS_SCOPE_CHOICES,
          exact: true,
          children: (opts.entities ?? []).map((e): PermNode => ({
            key: approvalsScopeEntityPermKey(e),
            label: `Entity · ${e}`,
            actions: ['view'],
            exact: true,
          })),
        },
        { key: 'approvals/intake', label: 'Pending acceptance', actions: ['view', 'approve'], note: 'New work orders waiting for a manager to accept and assign, or reject.' },
        { key: 'approvals/nte', label: 'NTE increases', actions: ['view', 'approve'], children: [assignedApprovalNode('nte')] },
        { key: 'approvals/money', label: 'Money holds', actions: ['view', 'approve'], note: 'A payment or a vendor bill past the approved quote or what is owed. Paying more than the approved quote is decided by ATL and above.', children: [assignedApprovalNode('money')] },
        { key: 'approvals/status', label: 'Status changes', actions: ['view', 'approve'], note: 'Requests to change a status, check in or check out. A person always sees their own.', children: [assignedApprovalNode('status')] },
        { key: 'approvals/snooze', label: 'Snooze requests', actions: ['view', 'approve'], note: 'Approve = snooze a Pulse clock directly. Without it a snooze is a request a manager decides here. A person always sees their own.', children: [assignedApprovalNode('snooze')] },
        { key: 'approvals/rates', label: 'Rate changes', actions: ['view', 'approve'], note: 'Requests for another rate on a quote line the price list prices.', children: [assignedApprovalNode('rates')] },
        { key: 'approvals/reviews', label: 'Manager reviews', actions: ['view', 'approve'], children: [assignedApprovalNode('reviews')] },
        { key: 'approvals/quotes', label: 'Quotes', actions: ['view'], note: 'Deciding every quote stays with Quotes › Approve.', children: [assignedApprovalNode('quotes', ' Sending to the client stays with the OP Admin.')] },
        { key: 'approvals/payments', label: 'Payments', actions: ['view'], note: 'Deciding every payment stays with Payments › Approve.', children: [assignedApprovalNode('payments', ' Their role must also be in the approval tiers for the amount (Settings).')] },
        { key: 'approvals/purchases', label: 'Purchases', actions: ['view'], note: 'Deciding every purchase request stays with Purchasing › Purchase requests › Approve.', children: [assignedApprovalNode('purchases', ' Their role must also be in the approval tiers for the amount (Settings).')] },
      ],
    },
    {
      key: 'intake',
      label: 'WO Intake',
      actions: ['view', 'create', 'edit'],
      note: 'The OP Admin staging area (section 14): view = the drafts list; create = start a draft; edit = fill, submit or discard one. Operations Admin and Admin by default.',
    },
    // 0057 · the Vendors section and the technician map on a work order.
    // 0058 · the workflow rows (review queue, documents, import, export,
    // saved lists) sit under Vendors.
    ...vendorPermNodes().map((n) =>
      n.key === 'vendors' ? { ...n, children: [...(n.children ?? []), ...vendorWorkflowPermNodes(), ...vendorExtraPermNodes()] } : n,
    ),
    // 0060 · the portfolio: sites (with their buildings, floors and spaces)
    // and the assets that stand in them.
    ...portfolioPermNodes(),
    // 0065 · job plans, services, technician time, work permits, assignment.
    ...maintenancePermNodes(),
    // 0067 · purchase requests, RFQs, purchase orders, budgets.
    ...purchasingPermNodes(),
    // 0068 · who may ask the assistant, and who teaches it.
    ...assistantPermNodes(),
    {
      // 0045 · live. Approve is the act of SENDING a bill to the client, not
      // a separate sign-off step: once it has gone out it is what they hold.
      key: 'invoicing',
      label: 'Invoicing',
      actions: ['view', 'create', 'edit', 'approve'],
      note: 'Create = raise a draft; edit = change a draft; approve = send it to the client (the approval tiers apply by amount).',
    },
    {
      // 0046 · the rate cards a quote and an invoice price against.
      key: 'contracts',
      label: 'Contracts and rates',
      actions: ['view', 'create', 'edit', 'delete'],
      note: 'The client rate cards: hourly, overtime, trip charge, markup. View = read them and see which one a quote used; edit = change the terms.',
    },
    {
      // 0101 · the price list: per entity, client and trade (the old "Prices
      // & quotes library" sheet). 0101 gives create / edit / delete to admin.
      key: 'prices',
      label: 'Prices',
      actions: ['view', 'create', 'edit', 'delete'],
      note: 'The price list per entity, client and trade: trip, markup, labor rates and special fees. View = read it; create / edit / delete = change it (admin only by default).',
    },
    {
      // 0051 · schedules that raise work orders by the calendar.
      key: 'planned_maintenance',
      label: 'Planned maintenance',
      actions: ['view', 'create', 'edit', 'delete'],
      note: 'The recurring jobs: view = the schedules and their history; edit = change one, raise or skip its next date.',
    },
    {
      // 0055 · per-client trackers (the old tracking spreadsheets).
      key: 'client_updates',
      label: 'Client updates',
      actions: ['view', 'create', 'edit', 'delete'],
      note: 'The per-client trackers: view = open them (the list is still limited to the work orders the person may see); edit = change the columns, charts and filters.',
      children: [
        {
          key: 'client_updates/share',
          label: 'Share with clients',
          actions: ['edit'],
          note: 'Email a tracker from the company address, schedule it, and turn its read-only client link on or off. What is shared is the whole tracker, not only the person’s own work orders.',
        },
      ],
    },
    {
      // 0276 · which clients stopped sending work orders, or slowed down.
      key: 'client_alerts',
      label: 'Client alerts',
      actions: ['view', 'edit'],
      note: 'View = open the tab (Seamless clients the person may see); edit = mark a client handled, or reopen one. ATL, TL, AM and Admin by default.',
      children: [
        { key: 'client_alerts/days', label: 'Turn red after', actions: ['edit'], note: 'Change after how many days without a work order a client turns red.' },
        { key: 'client_alerts/days_off', label: 'Days off', actions: ['edit'], note: 'Add or remove a day that never counts.' },
        { key: 'client_alerts/stopped', label: 'End a client', actions: ['edit'], note: 'Say whether a client who stopped is still a client.' },
      ],
    },
    {
      key: 'admin',
      label: 'Admin console',
      actions: ['view', 'edit'],
      note: 'Super admins always have every permission; this is for everyone else.',
      children: ADMIN_PERM_SECTIONS.map((s): PermNode => ({
        key: adminPermKey(s.slug),
        label: s.label,
        actions: s.actions,
        ...(s.slug === 'users'
          ? {
              children: [
                {
                  key: USERS_ADJUST_PERM_KEY,
                  label: 'Adjust permissions',
                  actions: ['edit'] as PermAction[],
                  exact: true,
                  note: 'The Adjust button in Admin › Users: change what one person can do, on top of their role. Needs Users › View. Not inherited from the row above. They cannot adjust themselves or a super admin, or give anything they do not have.',
                },
              ],
            }
          : {}),
        ...(s.slug === 'roles'
          ? {
              note: 'View = see every role; Edit = change every role, and create or delete them. For only some roles, leave the tick off here and tick those roles below. They can never add a permission they do not have themselves.',
              children: (opts.roles ?? []).map((r): PermNode => ({
                key: rolePermKey(r.code),
                label: `Role · ${r.label}`,
                actions: ['view', 'edit'] as PermAction[],
              })),
            }
          : {}),
      })),
    },
  ];
}
