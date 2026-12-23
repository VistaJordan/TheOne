// Dashboards (0042) — the records behind Home › Dashboard.
//
// Sharing and scope are different questions, and keeping them apart is the
// whole safety argument of this file:
//
//   sharing   decides who may OPEN a dashboard: its owner, super admins
//             always, and since 0050 every role (or person) granted
//             `dashboard/boards/<ref>` view in the permission tree. The Share
//             button writes those same role grants; shared_roles / shared_all
//             on the row are kept in step for older readers but decide nothing.
//   scope     decides what the numbers on it COUNT, and is applied per viewer
//             by metricWidget → woScopeSql (0026/0032). 0050 lets a role pick
//             it per dashboard (`…/scope`: everything / only theirs); unset,
//             it is the person's own "Which work orders".
//
// So two dispatchers open the same shared "Dispatch Center" and each sees
// their own book in it — unless the Roles screen says that dashboard counts
// everything for them, which is a decision made there on purpose. The list a
// card opens is always scoped by "Which work orders", never by the dashboard.
//
// The three dashboards we ship live in packages/shared/src/dashboards.ts and
// are upserted here by system_key on first read — never in the migration and
// never in seed.ts, which is the pair that has drifted before. The upsert
// only INSERTS what is missing: rename one, reshare it, delete a widget from
// it, and the change sticks.

import {
  applyDashboardView,
  dashboardPermKey,
  dashboardRef,
  dashboardViewPref,
  MAIN_DASHBOARD_KEY,
  stackSeriesMax,
  normalizeDashboardView,
  permAllows,
  withDashboardScope,
  type PermDashboardInfo,
  type PermMap,
  LIVE_MIN_SECONDS,
  PREBUILT_DASHBOARDS,
  SOURCE_FIELDS,
  WIDGET_KINDS,
  WIDGET_SOURCES,
  WIDGET_WIDTHS,
  widgetAsksQuestion,
  widgetIsFigure,
  WO_ONLY_METRICS,
  type WoFilterSet,
  type Dashboard,
  type DashboardFolder,
  type DashboardShareOptions,
  type DashboardWidget,
  type DashboardsResponse,
  type WidgetConfig,
  type WidgetKind,
  type WidgetResult,
  type WidgetWidth,
} from '@theone/shared';
import { isReadOnly, query, withTransaction } from '../db.js';
import { ApiError, badRequest, notFound } from '../errors.js';
import { requirePerm } from './permissions.js';
import type { ActingPrincipal } from './activity.js';
import { metricWidget } from './woMetrics.js';
import { updateRole } from './roles.js';
import { setUserOverrideView } from './users.js';
import { testAccountAdminRefusal } from './testAccounts.js';
import { logAdminEvent, snapshotsDiffer, type Snapshot } from './adminAudit.js';
import { WIDGET_NOT_AVAILABLE, widgetNamedFields } from '@theone/shared';
import { allowFor, canViewField } from './permissions.js';
import { configSchema } from './dashboardConfig.js';
import { getPref } from './prefs.js';

const PERM_KEY = 'dashboard';

export function requireDashboardView(p: ActingPrincipal): void {
  requirePerm(p, PERM_KEY, 'view', 'You cannot view dashboards');
}

/** 0050 · one dashboard page (a built-in ref or a record's ref) must be ticked
    for this person under Dashboard › Which dashboards. */
export function requireBoardView(p: ActingPrincipal, ref: string): void {
  requireDashboardView(p);
  requirePerm(p, dashboardPermKey(ref), 'view', 'You cannot open this dashboard');
}

/** 0050 · the viewer a dashboard's cards are counted as: the same person,
    with "Which work orders" replaced by that dashboard's own choice. */
export function boardViewer(p: ActingPrincipal, ref: string): ActingPrincipal {
  return { ...p, perms: withDashboardScope(p.perms, ref) };
}

/** Anyone who opens the section builds dashboards of their own (Elise,
    2026-12-04); sharing one writes role grants, so it needs the create grant. */
export function requireDashboardCreate(p: ActingPrincipal): void {
  requireDashboardView(p);
  requirePerm(p, PERM_KEY, 'create', 'You cannot share dashboards');
}

// ── Reading ──────────────────────────────────────────────────────────────────

export interface DashRow {
  id: string;
  folder_id: string | null;
  folder_name: string | null;
  name: string;
  description: string | null;
  system_key: string | null;
  owner_id: string | null;
  owner_name: string | null;
  shared_roles: string[] | null;
  shared_all: boolean;
  position: number;
}

interface WidgetRow {
  id: string;
  dashboard_id: string;
  kind: string;
  label: string;
  config: unknown;
  width: string;
  position: number;
}

export const refOf = (row: { id: string; system_key: string | null }) => dashboardRef(row);

/** A super admin, its builder, or anyone ticked for it in the permission
    tree (0050 — their role, or their own Adjust override). */
export function canSee(row: DashRow, viewer: ActingPrincipal): boolean {
  if (viewer.isSuperAdmin) return true;
  if (row.owner_id && row.owner_id === viewer.id) return true;
  return permAllows(viewer.perms, dashboardPermKey(refOf(row)), 'view');
}

interface RolePerms {
  id: string;
  code: string;
  permissions: PermMap;
}

async function rolePerms(): Promise<RolePerms[]> {
  const res = await query<RolePerms>(
    `SELECT id::text AS id, code, permissions FROM role ORDER BY position, label`,
  );
  return res.rows.map((r) => ({ ...r, permissions: r.permissions ?? {} }));
}

/** 0073 · the people a dashboard can be shared with one by one: active
    humans with their own overrides. Super admins are left out — they open
    every dashboard already, so a share to them would mean nothing. */
interface PersonPerms {
  id: string;
  name: string;
  role_label: string | null;
  overrides: PermMap;
}

async function peoplePerms(): Promise<PersonPerms[]> {
  const res = await query<{ id: string; name: string; role_label: string | null; overrides: PermMap | null }>(
    `SELECT p.id::text AS id, p.display_name AS name, r.label AS role_label, p.permission_overrides AS overrides
       FROM principal p LEFT JOIN role r ON r.code = p.role
      WHERE p.kind = 'human' AND p.status <> 'disabled' AND NOT p.is_super_admin
      ORDER BY lower(p.display_name)`,
  );
  return res.rows.map((r) => ({ ...r, overrides: r.overrides ?? {} }));
}

/** Which roles open this dashboard, read back from their grants ("everyone"
    = every role that can open the Dashboard section at all), and which
    people hold it as a per-person override (0073). */
function sharingOf(
  ref: string,
  roles: RolePerms[],
  people: PersonPerms[],
): { shared_roles: string[]; shared_all: boolean; shared_people: { id: string; name: string }[] } {
  const opens = (r: RolePerms, key: string) => permAllows({ role: r.permissions, overrides: {} }, key, 'view');
  const withSection = roles.filter((r) => opens(r, 'dashboard'));
  const key = dashboardPermKey(ref);
  const shared = withSection.filter((r) => opens(r, key));
  return {
    shared_roles: shared.map((r) => r.code),
    shared_all: withSection.length > 0 && shared.length === withSection.length,
    shared_people: people.filter((p) => p.overrides[key]?.view === true).map((p) => ({ id: p.id, name: p.name })),
  };
}

/** The Share dialog (0050 / 0073): write the dashboard's view grant on every
    role whose answer changes, through updateRole so each change is a
    role_updated row in the audit log, exactly like an edit on the Roles
    screen; and (0073) on every person whose answer changes, as their own
    override — set when they are picked, removed when they are not, so the
    role decides again. */
async function applySharing(
  row: DashRow,
  input: { shared_roles?: string[]; shared_all?: boolean; shared_people?: string[] },
  viewer: ActingPrincipal,
): Promise<void> {
  const rolesAsked = input.shared_roles !== undefined || input.shared_all !== undefined;
  if (!rolesAsked && input.shared_people === undefined) return;
  // UAT T1: sharing writes role grants and per-person overrides — a user /
  // role change a test account never makes, whatever its role grants.
  requireDashboardCreate(viewer);
  if (viewer.isTestAccount) throw testAccountAdminRefusal();
  const ref = refOf(row);
  const key = dashboardPermKey(ref);
  const roles = await rolePerms();
  const people = await peoplePerms();
  const current = sharingOf(ref, roles, people);

  if (rolesAsked) {
    const wanted = new Set(input.shared_roles ?? []);
    for (const r of roles) {
      // Only the roles that can open the section at all are offered; the rest
      // are left exactly as they are.
      if (!permAllows({ role: r.permissions, overrides: {} }, 'dashboard', 'view')) continue;
      const want = input.shared_all === true || wanted.has(r.code);
      if (want === current.shared_roles.includes(r.code)) continue;
      await updateRole(
        r.id,
        { permissions: { ...r.permissions, [key]: { ...r.permissions[key], view: want } } },
        viewer.id,
      );
    }
  }

  if (input.shared_people !== undefined) {
    const wanted = new Set(input.shared_people);
    const has = new Set(current.shared_people.map((p) => p.id));
    for (const person of people) {
      const want = wanted.has(person.id);
      if (want === has.has(person.id)) continue;
      // A person opens the Dashboard section through their role; the share
      // only lifts THIS board into view, it does not open the section. The
      // W4-1 ring flag is the acting identity's — never wider than the real
      // user's (only a super admin can act as someone else, and a write while
      // viewing as someone is refused upstream) — and `peoplePerms` lists no
      // super admin anyway.
      await setUserOverrideView(person.id, key, want ? true : null, viewer.id, viewer.isSuperAdmin);
    }
  }

  const after = sharingOf(ref, await rolePerms(), await peoplePerms());
  await query(`UPDATE dashboard SET shared_roles = $2::text[], shared_all = $3 WHERE id = $1`, [
    row.id,
    after.shared_roles,
    after.shared_all,
  ]);
}

/** 0073 · what the Share dialog may pick from. */
export async function shareOptions(viewer: ActingPrincipal): Promise<DashboardShareOptions> {
  requireDashboardCreate(viewer);
  const roles = await query<{ code: string; label: string; permissions: PermMap | null }>(
    `SELECT code, label, permissions FROM role ORDER BY position, label`,
  );
  const people = await peoplePerms();
  return {
    roles: roles.rows
      .filter((r) => permAllows({ role: r.permissions ?? {}, overrides: {} }, 'dashboard', 'view'))
      .map((r) => ({ code: r.code, label: r.label })),
    people: people.map((p) => ({ id: p.id, name: p.name, role_label: p.role_label })),
  };
}

/** Dashboard › Which dashboards on the Roles screen: every record, in the
    order the Dashboard page shows them. */
export async function listDashboardPermInfo(): Promise<PermDashboardInfo[]> {
  await ensureSystemDashboards();
  const res = await query<{ id: string; name: string; system_key: string | null; owner_name: string | null }>(
    `SELECT d.id::text AS id, d.name, d.system_key, p.display_name AS owner_name
       FROM dashboard d
       LEFT JOIN dashboard_folder f ON f.id = d.folder_id
       LEFT JOIN principal p ON p.id = d.owner_id
      -- The Main Dashboard has its own row; a private one is nobody else's to tick.
      WHERE d.system_key IS DISTINCT FROM $1
        AND (d.system_key IS NOT NULL
             OR EXISTS (SELECT 1 FROM role r WHERE r.permissions #>> ARRAY['dashboard/boards/' || d.id, 'view'] = 'true')
             OR EXISTS (SELECT 1 FROM principal o WHERE o.permission_overrides ? ('dashboard/boards/' || d.id)))
      ORDER BY f.position NULLS LAST, d.position, d.name`,
    [MAIN_DASHBOARD_KEY],
  );
  return res.rows.map((r) => ({
    ref: refOf(r),
    label: r.name,
    note: r.system_key ? undefined : `Built by ${r.owner_name ?? 'someone no longer here'}`,
  }));
}

/** Its owner or a super admin. A shared dashboard is read-only to everyone
    else: one person edits it, the team reads the same numbers. */
function canEdit(row: DashRow, viewer: ActingPrincipal): boolean {
  if (viewer.isSuperAdmin) return true;
  return Boolean(row.owner_id) && row.owner_id === viewer.id;
}

function widgetOf(r: WidgetRow): DashboardWidget {
  const config = (r.config ?? {}) as WidgetConfig;
  return {
    id: r.id,
    dashboard_id: r.dashboard_id,
    kind: r.kind as WidgetKind,
    label: r.label,
    config,
    width: r.width as WidgetWidth,
    position: r.position,
  };
}

/** `everything`: also other people's private dashboards, for a super admin who
    has just edited one. The page lists only those shared with someone. */
export async function listDashboards(viewer: ActingPrincipal, everything = false): Promise<DashboardsResponse> {
  requireDashboardView(viewer);
  await ensureSystemDashboards();

  const rows = await query<DashRow>(
    `SELECT d.id::text AS id,
            d.folder_id::text AS folder_id,
            f.name AS folder_name,
            d.name, d.description, d.system_key,
            d.owner_id::text AS owner_id,
            p.display_name AS owner_name,
            d.shared_roles, d.shared_all, d.position
       FROM dashboard d
       LEFT JOIN dashboard_folder f ON f.id = d.folder_id
       LEFT JOIN principal p ON p.id = d.owner_id
      ORDER BY f.position NULLS LAST, d.position, d.name`,
  );

  const visible = rows.rows.filter((r) => canSee(r, viewer));
  const widgets = await query<WidgetRow>(
    `SELECT id::text AS id, dashboard_id::text AS dashboard_id, kind, label, config, width, position
       FROM dashboard_widget
      ORDER BY position, created_at`,
  );
  const byDash = new Map<string, DashboardWidget[]>();
  for (const w of widgets.rows) {
    const list = byDash.get(w.dashboard_id) ?? [];
    list.push(widgetOf(w));
    byDash.set(w.dashboard_id, list);
  }

  const folders = await query<DashboardFolder>(
    `SELECT id::text AS id, name, position FROM dashboard_folder ORDER BY position, name`,
  );

  const roles = await rolePerms();
  const people = await peoplePerms();
  const items: Dashboard[] = visible.map((r) => ({
    ...sharingOf(refOf(r), roles, people),
    id: r.id,
    folder_id: r.folder_id,
    folder_name: r.folder_name,
    name: r.name,
    description: r.description,
    system_key: r.system_key,
    owner: r.owner_id ? { id: r.owner_id, display_name: r.owner_name ?? '—' } : null,
    position: r.position,
    can_edit: canEdit(r, viewer),
    widgets: byDash.get(r.id) ?? [],
  }));

  return {
    folders: folders.rows,
    items: items.filter(
      (d) => everything || d.system_key || !d.owner || d.owner.id === viewer.id || d.shared_roles.length > 0 || d.shared_people.length > 0,
    ),
  };
}

export async function rowById(id: string): Promise<DashRow> {
  const res = await query<DashRow>(
    `SELECT d.id::text AS id, d.folder_id::text AS folder_id, f.name AS folder_name,
            d.name, d.description, d.system_key, d.owner_id::text AS owner_id,
            p.display_name AS owner_name, d.shared_roles, d.shared_all, d.position
       FROM dashboard d
       LEFT JOIN dashboard_folder f ON f.id = d.folder_id
       LEFT JOIN principal p ON p.id = d.owner_id
      WHERE d.id = $1`,
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound('No such dashboard');
  return row;
}

/** M28 (UAT round 1, Wave B) · every work-order field a card's question
    reads must be one the VIEWER may see (their own grants, not the board's
    scope swap): a card on Cost is "not available" to a role that hides Cost,
    rather than a total of figures the rest of the app keeps from them. */
export function widgetFieldsVisible(config: WidgetConfig, viewer: ActingPrincipal): boolean {
  const allow = allowFor(viewer);
  return widgetNamedFields(config).every((k) => canViewField(allow, k));
}

/** A person's own view of a board (their filters, period, cards), read the
    way the API reads it: each card checked by the route's schema. */
export async function boardViewOf(row: DashRow, personId: string) {
  return normalizeDashboardView(await getPref(personId, dashboardViewPref(refOf(row))), (c) => configSchema.safeParse(c).success);
}

/** The cards of a board: the shared ones, or as one person has them. */
export async function boardCards(row: DashRow, viewOf: string | null): Promise<DashboardWidget[]> {
  const widgets = await query<WidgetRow>(
    `SELECT id::text AS id, dashboard_id::text AS dashboard_id, kind, label, config, width, position
       FROM dashboard_widget WHERE dashboard_id = $1 ORDER BY position, created_at`,
    [row.id],
  );
  const shared = widgets.rows.map(widgetOf);
  return viewOf ? applyDashboardView(row.id, shared, await boardViewOf(row, viewOf)) : shared;
}

/** Every widget's answer for one dashboard, each evaluated for THIS viewer. */
export async function readDashboardData(
  id: string,
  viewer: ActingPrincipal,
  /** 0044 · the board's period: one window, applied to every card on it. */
  period?: { from?: string | null; to?: string | null },
  /** 0049 · the board's filter bar, applied to every work-order card. */
  page?: WoFilterSet | null,
  /** Whose own view of the cards to answer; null = the shared cards. */
  viewOf?: string | null,
  /** 2026-12-10 · a click on one card's chart narrows every OTHER work-order
      card; and the period before, for the figures that compare with it. */
  extra?: {
    cross?: { widget_id: string; filters: WoFilterSet } | null;
    previous?: { from: string; to: string } | null;
  },
): Promise<{ results: WidgetResult[] }> {
  requireDashboardView(viewer);
  const row = await rowById(id);
  if (!canSee(row, viewer)) throw notFound('No such dashboard');
  // 0050 · the cards count what this dashboard's scope choice says.
  const counted = boardViewer(viewer, refOf(row));

  const cards = await boardCards(row, viewOf ?? null);

  // One bad widget must not take the page down: a card whose field was since
  // deleted reports its own error and the rest still draw.
  const results = await Promise.all(
    cards.map(async (widget): Promise<WidgetResult> => {
      // 0049 · text, a picture or a button asks nothing of the records.
      if (!widgetAsksQuestion(widget.kind)) {
        return { widget_id: widget.id, total: 0, buckets: [], other: 0 };
      }
      // M28 · a card on a field this viewer cannot see answers nothing.
      if (!widgetFieldsVisible(widget.config, viewer)) {
        return { widget_id: widget.id, total: 0, buckets: [], other: 0, error: WIDGET_NOT_AVAILABLE };
      }
      try {
        const cross = extra?.cross && extra.cross.widget_id !== widget.id ? extra.cross.filters : null;
        const pages = [page ?? null, cross];
        const out = await metricWidget(widget.config, counted, period, pages, stackSeriesMax(widget.config));
        // The same figure over the period before, for a card that compares.
        let previous: number | null | undefined;
        if (widget.config.compare && widgetIsFigure(widget.kind)) {
          previous = extra?.previous ? (await metricWidget(widget.config, counted, extra.previous, pages)).total : null;
        }
        return { widget_id: widget.id, ...out, ...(previous !== undefined ? { previous } : {}) };
      } catch (err) {
        return {
          widget_id: widget.id,
          total: 0,
          buckets: [],
          other: 0,
          error: err instanceof ApiError ? err.message : 'This card could not be worked out',
        };
      }
    }),
  );

  return { results };
}

/** The editor's live preview: an unsaved config, answered for this viewer. */
export async function previewWidget(
  config: WidgetConfig,
  viewer: ActingPrincipal,
  period?: { from?: string | null; to?: string | null },
  page?: WoFilterSet | null,
  /** 0050 · the dashboard being edited, so the preview counts what it will. */
  dashboardId?: string | null,
): Promise<WidgetResult> {
  requireDashboardView(viewer);
  let counted = viewer;
  if (dashboardId) {
    const row = await rowById(dashboardId);
    if (!canSee(row, viewer)) throw notFound('No such dashboard');
    counted = boardViewer(viewer, refOf(row));
  }
  if (!widgetFieldsVisible(config, viewer)) {
    return { widget_id: 'preview', total: 0, buckets: [], other: 0, error: WIDGET_NOT_AVAILABLE };
  }
  const out = await metricWidget(config, counted, period, page, stackSeriesMax(config));
  return { widget_id: 'preview', ...out };
}

/** 2026-12-10 · a card's numbers downloaded (CSV or a picture). Super admins
    only (Elise); logged like every other export (rule 1.2.1): entity
    'export', keyed by the person who downloaded it. */
export async function logCardExport(
  dashboardId: string,
  input: { widget_id: string; label: string; format: 'csv' | 'png' },
  viewer: ActingPrincipal,
): Promise<void> {
  if (!viewer.isSuperAdmin) throw new ApiError('FORBIDDEN', 'Only a super admin can download a card');
  const row = await rowById(dashboardId);
  if (!canSee(row, viewer)) throw notFound('No such dashboard');
  await logAdminEvent({
    actorId: viewer.id,
    entity: 'export',
    entityId: viewer.id,
    action: 'dashboard_card_exported',
    after: { name: input.label, dashboard: row.name, dashboard_id: dashboardId, widget_id: input.widget_id, format: input.format },
  });
}

// ── Writing ──────────────────────────────────────────────────────────────────

// Audit (rule 1.2.1, gap closed 2026-10-20). A dashboard and its cards are
// admin rows on entity 'dashboard', keyed by the DASHBOARD id, so Admin ›
// Audit lists a board's whole history in one place; a card's rows carry
// field `widget:<id>`. Sharing is not in the snapshot: it is already logged
// as role grants (updateRole) and per-person overrides (setUserOverrideView).
// ensureSystemDashboards is a system act and logs nothing.
function dashSnapshot(r: DashRow): Snapshot {
  return {
    name: r.name,
    description: r.description ?? null,
    folder_id: r.folder_id ?? null,
    folder: r.folder_name ?? null,
    system_key: r.system_key ?? null,
    position: r.position,
  };
}

const WIDGET_COLUMNS =
  `id::text AS id, dashboard_id::text AS dashboard_id, kind, label, config, width, position`;

async function widgetById(id: string): Promise<WidgetRow | null> {
  const res = await query<WidgetRow>(
    `SELECT ${WIDGET_COLUMNS} FROM dashboard_widget WHERE id = $1`,
    [id],
  );
  return res.rows[0] ?? null;
}

/** A card as the log keeps it: its title (else its kind) is the `name`. */
function widgetSnapshot(w: WidgetRow): Snapshot {
  return {
    name: w.label || w.kind,
    kind: w.kind,
    config: w.config,
    width: w.width,
    position: w.position,
  };
}

export interface DashboardInput {
  name?: string;
  description?: string | null;
  folder_id?: string | null;
  shared_roles?: string[];
  shared_all?: boolean;
  /** 0073 · principal ids. */
  shared_people?: string[];
  position?: number;
}

export async function createDashboard(
  input: DashboardInput,
  viewer: ActingPrincipal,
): Promise<Dashboard> {
  requireDashboardView(viewer);
  const name = (input.name ?? '').trim();
  if (name.length === 0) throw badRequest('A dashboard needs a name');

  const res = await query<{ id: string }>(
    `INSERT INTO dashboard (name, description, folder_id, owner_id, shared_roles, shared_all, position)
     VALUES ($1, $2, $3::uuid, $4, $5::text[], $6, $7)
     RETURNING id::text AS id`,
    [
      name,
      input.description ?? null,
      input.folder_id ?? null,
      viewer.id,
      [],
      false,
      input.position ?? 0,
    ],
  );
  const id = res.rows[0].id;
  const created = await rowById(id);
  await logAdminEvent({
    actorId: viewer.id, entity: 'dashboard', entityId: id, action: 'dashboard_created',
    after: dashSnapshot(created),
  });
  // 0050 · sharing is a role grant; a new dashboard starts with its builder.
  await applySharing(created, input, viewer);
  return getOne(id, viewer);
}

export async function updateDashboard(
  id: string,
  input: DashboardInput,
  viewer: ActingPrincipal,
): Promise<Dashboard> {
  requireDashboardView(viewer);
  const row = await rowById(id);
  if (!canEdit(row, viewer)) {
    throw new ApiError('FORBIDDEN', 'This dashboard belongs to someone else');
  }
  const name = input.name?.trim();
  if (name !== undefined && name.length === 0) throw badRequest('A dashboard needs a name');

  await query(
    `UPDATE dashboard
        SET name = COALESCE($2, name),
            description = COALESCE($3, description),
            folder_id = COALESCE($4::uuid, folder_id),
            position = COALESCE($5, position)
      WHERE id = $1`,
    [id, name ?? null, input.description ?? null, input.folder_id ?? null, input.position ?? null],
  );
  // A PATCH that only shares (or saves what was there) logs no update row;
  // the sharing half logs itself through applySharing.
  const before = dashSnapshot(row);
  const after = dashSnapshot(await rowById(id));
  if (snapshotsDiffer(before, after)) {
    await logAdminEvent({
      actorId: viewer.id, entity: 'dashboard', entityId: id, action: 'dashboard_updated',
      before, after,
    });
  }
  await applySharing(row, input, viewer);
  return getOne(id, viewer);
}

export async function deleteDashboard(id: string, viewer: ActingPrincipal): Promise<void> {
  requireDashboardView(viewer);
  const row = await rowById(id);
  if (!canEdit(row, viewer)) {
    throw new ApiError('FORBIDDEN', 'This dashboard belongs to someone else');
  }
  // Widgets go with it (ON DELETE CASCADE). A shipped dashboard can be
  // deleted too — it simply comes back on the next read, which is the least
  // surprising behaviour for something the app provides.
  await query(`DELETE FROM dashboard WHERE id = $1`, [id]);
  // Its cards go by cascade; this one row names the board they were on.
  await logAdminEvent({
    actorId: viewer.id, entity: 'dashboard', entityId: id, action: 'dashboard_deleted',
    before: dashSnapshot(row), after: null,
  });
}

export interface WidgetInput {
  kind?: string;
  label?: string;
  config?: WidgetConfig;
  width?: string;
  position?: number;
}

function assertWidget(input: WidgetInput): void {
  if (input.kind !== undefined && !(WIDGET_KINDS as readonly string[]).includes(input.kind)) {
    throw badRequest(`Unknown card type "${input.kind}"`);
  }
  if (input.width !== undefined && !(WIDGET_WIDTHS as readonly string[]).includes(input.width)) {
    throw badRequest(`Unknown card width "${input.width}"`);
  }
  const cfg = input.config;
  const kind = input.kind as (typeof WIDGET_KINDS)[number] | undefined;

  // 0049 · the furniture: no question, so no field rules — just its own bit.
  if (kind === 'narrative') {
    if (cfg && !(cfg.text ?? '').trim()) throw badRequest('A text card needs some text');
    return;
  }
  if (kind === 'image' || kind === 'link') {
    const url = (cfg?.url ?? '').trim();
    if (cfg && !url) throw badRequest(kind === 'image' ? 'A picture needs a URL' : 'A button needs somewhere to go');
    if (url && !/^(https?:\/\/|\/)/.test(url)) throw badRequest('The URL must start with http(s):// or /');
    return;
  }

  if (cfg && cfg.source !== undefined && !(WIDGET_SOURCES as readonly string[]).includes(cfg.source)) {
    throw badRequest(`Unknown source "${cfg.source}"`);
  }
  if (cfg && (cfg.metric === 'sum' || cfg.metric === 'avg') && !cfg.value_field) {
    throw badRequest('Totalling and averaging both need a field to work on');
  }
  // 2026-12-10 · the two calculated measures.
  if (cfg && cfg.metric === 'percent' && !(cfg.part_filters?.rules?.length)) {
    throw badRequest('A percent card needs the filters of the work orders it counts');
  }
  if (cfg && cfg.metric === 'ratio' && (!cfg.value_field || !cfg.per_field)) {
    throw badRequest('A ratio card needs a field to total and a field to divide by');
  }
  if (cfg && cfg.source && cfg.source !== 'work_orders' && WO_ONLY_METRICS.includes(cfg.metric)) {
    throw badRequest('Percents and ratios are asked of work orders');
  }
  // A card over the money records may only name the columns the source has.
  if (cfg && cfg.source && cfg.source !== 'work_orders') {
    const allowed = SOURCE_FIELDS[cfg.source];
    for (const [what, key] of [
      ['number', cfg.value_field],
      ['field', cfg.group_field],
      ['date', cfg.time_field],
    ] as const) {
      if (key && !allowed.some((f) => f.key === key)) {
        throw badRequest(`"${key}" is not a ${what} the ${cfg.source} source has`);
      }
    }
  }
  // A line cuts by time; bar / donut / table cut by a category. Either way a
  // per-bucket drawing with nothing to cut by has nothing to draw.
  if (cfg && kind === 'line' && !cfg.time_field) {
    throw badRequest('A line needs a date field to run along');
  }
  if (cfg && kind === 'matrix') {
    if (!cfg.column_field) throw badRequest('A matrix needs a field for its columns');
    if (!cfg.time_field && !cfg.group_field) throw badRequest('A matrix needs a field (or a date) for its rows');
    if (cfg.source && cfg.source !== 'work_orders') throw badRequest('A matrix counts work orders');
    if (cfg.metric === 'duration') throw badRequest('A matrix measures a count, a total, an average, a percent or a ratio');
    return;
  }
  if (cfg && kind === 'combo') {
    if (!cfg.second) throw badRequest('Bars with a line need the line’s measure');
    if (!cfg.time_field && !cfg.group_field) throw badRequest('Bars with a line need a date or a field to run along');
    if (cfg.source && cfg.source !== 'work_orders') throw badRequest('Bars with a line count work orders');
    if (cfg.metric === 'duration') throw badRequest('Bars with a line measure a count, a total, an average, a percent or a ratio');
    if ((cfg.second.metric === 'sum' || cfg.second.metric === 'avg') && !cfg.second.value_field) throw badRequest('The line needs a field to total');
    if (cfg.second.metric === 'ratio' && (!cfg.second.value_field || !cfg.second.per_field)) throw badRequest('The line’s ratio needs two fields');
    if (cfg.second.metric === 'percent' && !(cfg.second.part_filters?.rules?.length)) throw badRequest('The line’s percent needs its filters');
    return;
  }
  if (cfg && kind === 'stacked') {
    if (!cfg.stack_field) throw badRequest('Stacked columns need a field to split them by');
    if (!cfg.time_field && !cfg.group_field) throw badRequest('Stacked columns need a date or a field to run along');
    if (cfg.source && cfg.source !== 'work_orders') throw badRequest('Stacked columns count work orders');
    if (cfg.metric !== 'count' && cfg.metric !== 'sum') throw badRequest('Stacked columns need a count or a total');
    if (cfg.column_field) throw badRequest('Stacked columns have no column field; that is a matrix');
    return;
  }
  const figure = kind === 'number' || kind === 'gauge' || kind === 'live';
  if (cfg && kind && !figure && kind !== 'line' && !cfg.group_field) {
    throw badRequest('This card needs a field to group by');
  }
  if (cfg && kind === 'gauge' && cfg.target !== undefined && !(cfg.target > 0)) {
    throw badRequest('A gauge reads against a target above zero');
  }
  if (cfg && kind === 'live' && cfg.refresh_seconds !== undefined && cfg.refresh_seconds < LIVE_MIN_SECONDS) {
    throw badRequest(`A live card re-reads no faster than every ${LIVE_MIN_SECONDS} seconds`);
  }
}

export async function addWidget(
  dashboardId: string,
  input: WidgetInput,
  viewer: ActingPrincipal,
): Promise<Dashboard> {
  requireDashboardView(viewer);
  const row = await rowById(dashboardId);
  if (!canEdit(row, viewer)) {
    throw new ApiError('FORBIDDEN', 'This dashboard belongs to someone else');
  }
  assertWidget(input);
  const label = (input.label ?? '').trim();
  if (label.length === 0) throw badRequest('A card needs a name');

  const ins = await query<WidgetRow>(
    `INSERT INTO dashboard_widget (dashboard_id, kind, label, config, width, position)
     VALUES ($1, $2, $3, $4::jsonb, $5,
             COALESCE($6, (SELECT COALESCE(MAX(position), -1) + 1 FROM dashboard_widget WHERE dashboard_id = $1)))
     RETURNING ${WIDGET_COLUMNS}`,
    [
      dashboardId,
      input.kind ?? 'number',
      label,
      JSON.stringify(input.config ?? { metric: 'count' }),
      input.width ?? 'half',
      input.position ?? null,
    ],
  );
  const added = ins.rows[0];
  await logAdminEvent({
    actorId: viewer.id, entity: 'dashboard', entityId: dashboardId,
    action: 'dashboard_widget_added', field: `widget:${added.id}`,
    after: widgetSnapshot(added),
  });
  return getOne(dashboardId, viewer);
}

export async function updateWidget(
  widgetId: string,
  input: WidgetInput,
  viewer: ActingPrincipal,
): Promise<Dashboard> {
  requireDashboardView(viewer);
  const owner = await query<{ dashboard_id: string }>(
    `SELECT dashboard_id::text AS dashboard_id FROM dashboard_widget WHERE id = $1`,
    [widgetId],
  );
  if (!owner.rows[0]) throw notFound('No such card');
  const row = await rowById(owner.rows[0].dashboard_id);
  if (!canEdit(row, viewer)) {
    throw new ApiError('FORBIDDEN', 'This dashboard belongs to someone else');
  }
  assertWidget(input);
  const prior = await widgetById(widgetId);

  await query(
    `UPDATE dashboard_widget
        SET kind = COALESCE($2, kind),
            label = COALESCE($3, label),
            config = COALESCE($4::jsonb, config),
            width = COALESCE($5, width),
            position = COALESCE($6, position)
      WHERE id = $1`,
    [
      widgetId,
      input.kind ?? null,
      input.label?.trim() || null,
      input.config ? JSON.stringify(input.config) : null,
      input.width ?? null,
      input.position ?? null,
    ],
  );
  // A drag that lands a card where it was, or a save with nothing changed,
  // logs nothing.
  const now = await widgetById(widgetId);
  const before = prior ? widgetSnapshot(prior) : null;
  const after = now ? widgetSnapshot(now) : null;
  if (snapshotsDiffer(before, after)) {
    await logAdminEvent({
      actorId: viewer.id, entity: 'dashboard', entityId: row.id,
      action: 'dashboard_widget_updated', field: `widget:${widgetId}`,
      before, after,
    });
  }
  return getOne(row.id, viewer);
}

export async function deleteWidget(widgetId: string, viewer: ActingPrincipal): Promise<void> {
  requireDashboardView(viewer);
  const owner = await query<{ dashboard_id: string }>(
    `SELECT dashboard_id::text AS dashboard_id FROM dashboard_widget WHERE id = $1`,
    [widgetId],
  );
  if (!owner.rows[0]) throw notFound('No such card');
  const row = await rowById(owner.rows[0].dashboard_id);
  if (!canEdit(row, viewer)) {
    throw new ApiError('FORBIDDEN', 'This dashboard belongs to someone else');
  }
  const prior = await widgetById(widgetId);
  await query(`DELETE FROM dashboard_widget WHERE id = $1`, [widgetId]);
  if (prior) {
    await logAdminEvent({
      actorId: viewer.id, entity: 'dashboard', entityId: row.id,
      action: 'dashboard_widget_removed', field: `widget:${widgetId}`,
      before: widgetSnapshot(prior), after: null,
    });
  }
}

/** Put a dashboard's cards in another order, as one act and one audit row. */
export async function reorderWidgets(dashboardId: string, ids: string[], viewer: ActingPrincipal): Promise<Dashboard> {
  requireDashboardView(viewer);
  const row = await rowById(dashboardId);
  if (!canEdit(row, viewer)) throw new ApiError('FORBIDDEN', 'This dashboard belongs to someone else');
  await query(
    `UPDATE dashboard_widget w SET position = o.at::int
       FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id, at)
      WHERE w.id = o.id AND w.dashboard_id = $1`,
    [dashboardId, ids],
  );
  await logAdminEvent({
    actorId: viewer.id, entity: 'dashboard', entityId: dashboardId, action: 'dashboard_cards_reordered',
    after: { name: row.name, cards: ids.length },
  });
  return getOne(dashboardId, viewer);
}

async function getOne(id: string, viewer: ActingPrincipal): Promise<Dashboard> {
  const all = await listDashboards(viewer, true);
  const found = all.items.find((d) => d.id === id);
  if (!found) throw notFound('No such dashboard');
  return found;
}

// ── The dashboards we ship ───────────────────────────────────────────────────

let ensured = false;

/**
 * Upsert the prebuilt dashboards by system_key. Runs once per process, on the
 * first read — a seeded laptop and production get them by the same path, so
 * neither the migration nor seed.ts carries a copy to drift.
 *
 * INSERT only. If someone renames "Money", reshares it or deletes a card from
 * it, that is their dashboard now and this leaves it alone.
 */
export async function ensureSystemDashboards(): Promise<void> {
  // 0258 · a connected AI app may not write; the next person's visit inserts them.
  if (ensured || isReadOnly()) return;
  ensured = true;

  const existing = await query<{ system_key: string }>(
    `SELECT system_key FROM dashboard WHERE system_key IS NOT NULL`,
  );
  const have = new Set(existing.rows.map((r) => r.system_key));
  const missing = PREBUILT_DASHBOARDS.filter((d) => !have.has(d.key));
  if (missing.length === 0) return;

  await withTransaction(async (tx) => {
    for (const d of missing) {
      const folder = await tx.query<{ id: string }>(
        `INSERT INTO dashboard_folder (name, position)
         SELECT $1, (SELECT COALESCE(MAX(position), -1) + 1 FROM dashboard_folder)
          WHERE NOT EXISTS (SELECT 1 FROM dashboard_folder WHERE name = $1)
         RETURNING id::text AS id`,
        [d.folder],
      );
      const folderId =
        folder.rows[0]?.id ??
        (
          await tx.query<{ id: string }>(
            `SELECT id::text AS id FROM dashboard_folder WHERE name = $1 LIMIT 1`,
            [d.folder],
          )
        ).rows[0]?.id ??
        null;

      const ins = await tx.query<{ id: string }>(
        `INSERT INTO dashboard (name, description, system_key, folder_id, shared_roles, shared_all, position)
         VALUES ($1, $2, $3, $4::uuid, $5::text[], $6,
                 (SELECT COALESCE(MAX(position), -1) + 1 FROM dashboard))
         ON CONFLICT (system_key) DO NOTHING
         RETURNING id::text AS id`,
        [d.name, d.description, d.key, folderId, d.shared_roles, d.shared_all],
      );
      const dashId = ins.rows[0]?.id;
      if (!dashId) continue; // another process won the race; its widgets are in

      // 0050 · who opens it is a role grant now. Its shipped sharing becomes
      // the grant on every role that has not decided yet, so a re-created
      // dashboard keeps whatever the Roles screen already says about it.
      await tx.query(
        `UPDATE role
            SET permissions = permissions
              || jsonb_build_object($1::text, jsonb_build_object('view', $2::boolean OR code = ANY($3::text[])))
          WHERE NOT (permissions ? $1::text)`,
        [dashboardPermKey(d.key), d.shared_all, d.shared_roles],
      );

      let position = 0;
      for (const w of d.widgets) {
        await tx.query(
          `INSERT INTO dashboard_widget (dashboard_id, kind, label, config, width, position)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6)`,
          [dashId, w.kind, w.label, JSON.stringify(w.config), w.width, position++],
        );
      }
    }
  });
}
