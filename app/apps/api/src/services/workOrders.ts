// Work-order service: list (filtered), detail, and the S1 status write path.
// All SQL is parameterized and run through @theone/db. Numeric/date columns are
// cast so the JSON matches the §5 contract (numbers not strings, dates as
// 'YYYY-MM-DD', timestamps as ISO-8601 UTC).

import { tickBfiOnEntry } from './bfiTick.js';
import { isNteSynced } from './nteSync.js';
import { isTradeLocked } from './tradeChange.js';
import { query, withTransaction } from '../db.js';
import type {
  WoCreatedBy,
  StatusChangeDetail,
  WorkOrderListItem,
  WorkOrderListResponse,
  WorkOrderDetail,
  ObligationSummary,
  Status,
  StatusRef,
  Phase,
  ProgressStep,
  StatusChangeState,
  AcceptanceState,
  AcceptanceSource,
} from '@theone/shared';
import {
  PHASE_BY_STATUS_NAME,
  ECOTRAK_STATUS_KEY,
  checkEcotrakTransition,
  ecotrakTransitionRefused,
  describeEcotrakRefusal,
  isComputedWoColumn,
  allowedWoActions,
  progressStepFor,
  isDoneStatus,
  isOpsCompletedStatus,
  isBfiStatus,
  isPreOpsStatus,
  statusNameToday,
  orderByMargin,
} from '@theone/shared';
import { ApiError } from '../errors.js';
import { config } from '../config.js';
import { logTaskChanges, type ChangeSource, type TaskChange } from './woAudit.js';
import { dispatchAutomations, type AutoCtx } from './automations.js';
import { UUID_RE, CREATED_AT_SQL, getActivityForTask, type ActingPrincipal } from './activity.js';
import { woScopeSql } from './woScope.js';
import { allowFor, canViewField } from './permissions.js';
import { techMatchesFor, techSearchSql } from './techMatch.js';
import { ON_HOLD_KEY, VISIT_MIRROR_KEYS } from '@theone/shared';
import { ACTOR_NAME_SQL } from '../lib/actorName.js';
import { computeMoney } from './money.js';
import { getBindableQuoteTotal } from './quotes.js';
import { assertOnSiteMove, assertStatusGate } from './statusGates.js';
import { visitRequestLabel } from '@theone/shared';
import { STATUS_GROUPING_ORDER, cleanGroupOrder, completeGroupOrder } from '@theone/shared';
import { DEFAULT_LIST_SORT, ROW_ORDER_LIST_MAX, arrangeRows, cleanRowOrder } from '@theone/shared';
import type { ListStatusRequest } from '@theone/shared';
import { GROUP_ROWS_MAX, statusOnlyFilters, type WorkOrderGroupCount } from '@theone/shared';
import { assertStatusOrder } from './statusOrder.js';
import { intakeMissingFor } from './intakeGate.js';
import { obligationsReady, worstObligationsByTask, evaluateForTask } from './obligations.js';
import { proposeBillingOnCompletion } from './billingProposals.js';
import { pprLinkFor } from './clickupInbound.js';
import {
  Params,
  compileFilters,
  compileGroupExpr,
  groupRankSql,
  compileSort,
  resolveField,
  type FilterSet,
  type SortSpec,
} from './woFields.js';

/**
 * Status name → lifecycle phase (S2 contract item 3). The map is a code-level
 * constant in @theone/shared (no DDL change); unknown names resolve to null so
 * a future status can be seeded without breaking this endpoint.
 */
function phaseFor(statusName: string): Phase | null {
  return PHASE_BY_STATUS_NAME[statusNameToday(statusName)] ?? null;
}

/** UAT T4 · the most rows a Margin % sort prices with the record's figure;
    past it the list falls back to the SQL approximation and says so. */
export const MARGIN_SORT_MAX = 500;

export interface ListFilters {
  status_group?: string;
  status_id?: string;
  search?: string;
  /** The saved-view filter set — any field, any operator (services/woFields.ts). */
  filters?: FilterSet;
  sort?: SortSpec | null;
  /** Bucket the whole filtered set by this field and return per-bucket counts. */
  group_by?: string | null;
  /** The person's own order of the groups (shared groupOrder.ts), first to
      last; '' is the empty group. Groups it does not name follow. */
  group_order?: string[] | null;
  /** Elise, 2026-12-20 · the person's own order of the rows (dragged on the
      list; shared rowOrder.ts), read only when no column sort is picked. */
  row_order?: string[] | null;
  /** Elise, 2026-12-20 · the Work Orders page: with no column sort, Due Date
      soonest first (other readers keep the newest first). */
  due_date_default?: boolean;
  /** Column keys the caller will render. Custom ones are projected onto `custom`. */
  columns?: string[];
  limit: number;
  offset: number;
  /** S5 · worst obligation first (tier desc, then closest to breach), ahead of `sort`. */
  breach?: boolean;
  /** Elise, 2026-12-24 · the groups open on a grouped list (key, '' = the
      empty group → how many of its rows). Present = the rows are those groups'
      first rows, `limit` / `offset` are not read, and `groups` carries every
      group (every status, when grouped by Status) with its request counts. */
  open_groups?: Record<string, number> | null;
  /** Elise, 2026-12-24 · only this group of `group_by` (Select group). */
  in_group?: { key: string } | null;
}

/**
 * S5 · a list row carrying its worst live obligation — the table's Clock column.
 *
 * Declared HERE, not by widening `WorkOrderListItem` in @theone/shared: apps/web
 * already extends that interface (`WorkOrderListItemV2`) with an OPTIONAL member
 * of its own, and adding a required one upstream would make its declaration
 * illegal. The extra key simply rides on the wire.
 */
export interface WorkOrderListItemS5 extends WorkOrderListItem {
  worst_obligation: ObligationSummary | null;
  /** 2026-12-08 · the open status change / check-in / check-out request, drawn
      as a chip beside the Status pill (shared `listStatusRequest.ts`). */
  status_request: ListStatusRequest | null;
  /** 2026-12-24 · with `open_groups`: the group the row was read for ('' = the empty one). */
  group_key?: string;
  /** 2026-12-27 · with `search`: the technician the search found on it. */
  tech_match?: { name: string | null; phone: string | null } | null;
}

/**
 * The open status change request of each work order on the page, one query
 * for the whole page (like the Clock column). Only `open` requests: a decided
 * one waiting for its acknowledgement stays on the work order's header.
 */
async function openStatusRequestsByTask(ids: string[]): Promise<Map<string, ListStatusRequest>> {
  const out = new Map<string, ListStatusRequest>();
  if (ids.length === 0) return out;
  const res = await query<{
    id: string;
    task_id: string;
    detail: { from_status_name?: string; to_status_name?: string; to_status_id?: string; visit?: { action?: string } } | null;
    from_name: string | null;
    to_name: string | null;
    held: boolean;
    rb_name: string | null;
    created_at: string;
  }>(
    `SELECT DISTINCT ON (a.task_id)
            a.id::text AS id, a.task_id::text AS task_id, a.detail,
            fs.name AS from_name, ts.name AS to_name,
            (a.held_at IS NOT NULL) AS held,
            rb.display_name AS rb_name,
            to_char((COALESCE(a.updated_at, a.created_at) AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM approval_task a
       LEFT JOIN status fs    ON fs.id::text = a.detail->>'from_status_id'
       LEFT JOIN status ts    ON ts.id::text = a.detail->>'to_status_id'
       LEFT JOIN principal rb ON rb.id = a.created_by
      WHERE a.task_id = ANY($1::uuid[]) AND a.type = 'status_change' AND a.status = 'open'
      ORDER BY a.task_id, a.updated_at DESC`,
    [ids],
  );
  for (const r of res.rows) {
    const action = r.detail?.visit?.action;
    out.set(r.task_id, {
      approval_task_id: r.id,
      kind: action === 'check_in' ? 'check_in' : action === 'check_out' ? 'check_out' : 'status',
      from_status_name: r.from_name ?? r.detail?.from_status_name ?? '',
      to_status_name: r.to_name ?? r.detail?.to_status_name ?? '',
      on_hold: r.held,
      requested_by: r.rb_name,
      requested_at: r.created_at,
    });
  }
  return out;
}

export interface WorkOrderListResponseS5 extends Omit<WorkOrderListResponse, 'items'> {
  items: WorkOrderListItemS5[];
  /** UAT T4 · on a Margin % sort: 'record' (the record's own figure) or
      'sql' (too many rows — the Total Invoiced − Cost approximation). */
  margin_sort?: 'record' | 'sql';
}

interface WoRow {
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
  priority: string | null;
  emergency: boolean | null;
  escalated: boolean | null;
  done_before_ops: boolean | null;
  date_received: string | null;
  home_list: string | null;
  status_id: string;
  status_name: string;
  status_group: StatusRef['group'];
  status_color: string;
  age_days: number | null;
  created_at: string | null;
  updated_at: string | null;
  /** Aliased custom-field columns (c0, c1, …), present only when requested. */
  [alias: string]: unknown;
}

/** `customByAlias` maps the c0/c1/… aliases back to their field keys. */
function mapListItem(r: WoRow, customByAlias: Map<string, string>): WorkOrderListItem {
  const custom: Record<string, string | null> = {};
  for (const [alias, key] of customByAlias) {
    const v = r[alias];
    custom[key] = v === undefined || v === null ? null : String(v);
  }
  return {
    id: r.id,
    wo_number: r.wo_number,
    ext_name: r.ext_name,
    title: r.title,
    client: r.client,
    city: r.city,
    state: r.state,
    trade: r.trade,
    billing_entity: r.billing_entity,
    nte: r.nte === null ? null : Number(r.nte),
    priority: (r.priority as WorkOrderListItem['priority']) ?? null,
    emergency: Boolean(r.emergency),
    escalated: Boolean(r.escalated),
    done_before_ops: Boolean(r.done_before_ops),
    date_received: r.date_received,
    home_list: r.home_list,
    status: { id: r.status_id, name: r.status_name, group: r.status_group, color: r.status_color },
    age_days: r.age_days === null ? null : Number(r.age_days),
    created_at: r.created_at,
    updated_at: r.updated_at,
    custom: customByAlias.size > 0 ? custom : undefined,
  };
}

// Shared SELECT projection for a work-order row (list + detail base columns).
const WO_SELECT = `
  t.id, t.wo_number, t.ext_name, t.title, t.client, t.city, t.state, t.trade,
  t.billing_entity, t.nte::float8 AS nte, t.priority,
  COALESCE(t.fields->'Emergency' = 'true'::jsonb, false) AS emergency,
  COALESCE(t.fields->'Escalated' = 'true'::jsonb, false) AS escalated,
  t.done_before_ops,
  t.date_received::text AS date_received,
  hl.name AS home_list,
  s.id AS status_id, s.name AS status_name, s.status_group AS status_group, s.color AS status_color,
  (now()::date - t.date_received) AS age_days,
  to_char((t.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
  to_char((t.updated_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
`;

const WO_FROM = `
  FROM task t
  JOIN status s ON s.id = t.status_id
  LEFT JOIN container hl ON hl.id = t.home_list_id
`;

/**
 * The WHERE clause every list-shaped read shares — the list itself, the export,
 * the group counts, and "select every row that matches, not just the page I can
 * see". Built once so those four can never drift apart and show the user a
 * different set than the one they are acting on.
 *
 * Returns the clause plus the parameter accumulator it was built into; the
 * caller keeps appending to that same accumulator for ORDER BY / LIMIT.
 */
/** The search looks through technicians only for someone who sees Tech Name. */
function seesTechs(actor?: ActingPrincipal): boolean {
  return !actor || canViewField(allowFor(actor), `fields.${VISIT_MIRROR_KEYS.techName}`);
}

async function buildListWhere(
  f: Omit<ListFilters, 'limit' | 'offset'>,
  actor?: ActingPrincipal,
): Promise<{ sql: string; p: Params }> {
  const p = new Params();
  const where: string[] = ['t.deleted_at IS NULL'];

  // 0026: the row scope comes first — a dispatcher's list, export, counts and
  // "select all" are all "their" work orders before any filter is applied.
  const scope = actor ? woScopeSql(actor, p) : null;
  if (scope) where.push(scope);

  // The three legacy scalar params still work: the segmented status-group tabs
  // and the topbar search predate the filter builder and are cheaper to express
  // as their own arguments than as a synthesised rule.
  if (f.status_group) where.push(`t.status_group = ${p.add(f.status_group)}`);
  if (f.status_id) where.push(`t.status_id = ${p.add(f.status_id)}`);
  if (f.search) {
    const hole = p.add(`%${f.search}%`);
    // The topbar search is now global, so this is what "find a work order by
    // anything you can see on the row" has to cover — title and trade included.
    // 2026-12-27: and by its technician, on any visit (techMatch.ts).
    const techs = seesTechs(actor) ? techSearchSql(f.search, p) : null;
    where.push(
      `(t.wo_number ILIKE ${hole} OR t.ext_name ILIKE ${hole} OR t.title ILIKE ${hole}
        OR t.client ILIKE ${hole} OR t.city ILIKE ${hole} OR t.state ILIKE ${hole}
        OR t.trade ILIKE ${hole}${techs ? ` OR ${techs}` : ''})`,
    );
  }

  const compiled = await compileFilters(f.filters ?? { match: 'all', rules: [] }, p, { everyTech: true });
  if (compiled) where.push(compiled);

  if (f.in_group && f.group_by) {
    where.push(`COALESCE(${await compileGroupExpr(f.group_by, p)}, '') = ${p.add(f.in_group.key)}`);
  }

  return { sql: `WHERE ${where.join(' AND ')}`, p };
}

/** A `group_by` bucket over the WHOLE filtered set, not just the current page —
    a collapsed group has to be able to say how many rows it is hiding. */
async function groupCounts(
  f: Omit<ListFilters, 'limit' | 'offset'>,
  whereSql: string,
  whereParams: unknown[],
): Promise<WorkOrderGroupCount[]> {
  const p = new Params();
  for (const v of whereParams) p.add(v);
  const expr = await compileGroupExpr(f.group_by as string, p);

  // A folded group's requests are not on the page, so they are counted here.
  const whole = !!f.open_groups;
  const asksSql = whole
    ? `, COUNT(*) FILTER (WHERE rq.held IS FALSE)::int AS waiting, COUNT(*) FILTER (WHERE rq.held)::int AS on_hold`
    : '';
  const asksJoin = whole
    ? `LEFT JOIN (
         SELECT DISTINCT ON (a.task_id) a.task_id, (a.held_at IS NOT NULL) AS held
           FROM approval_task a
          WHERE a.type = 'status_change' AND a.status = 'open'
          ORDER BY a.task_id, a.updated_at DESC
       ) rq ON rq.task_id = t.id`
    : '';

  const res = await query<{ gkey: string | null; n: number | string; waiting?: number; on_hold?: number }>(
    `SELECT ${expr} AS gkey, COUNT(*)::int AS n${asksSql}
       ${WO_FROM} ${asksJoin} ${whereSql}
      GROUP BY 1
      ORDER BY ${[
        ...(await pickedGroupRankSql(f, expr, p)).map((r) => `min(${r})`),
        ...groupRankSql(f.group_by as string).map((r) => `min(${r})`),
        '1 ASC NULLS LAST',
      ].join(', ')}`,
    p.values,
  );
  const out: WorkOrderGroupCount[] = [];
  for (const r of res.rows) {
    // '' and NULL are the same thing to a reader — one "(empty)" bucket.
    const key = r.gkey == null || r.gkey === '' ? null : r.gkey;
    const g: WorkOrderGroupCount = {
      key,
      count: Number(r.n),
      ...(whole ? { waiting: Number(r.waiting ?? 0), on_hold: Number(r.on_hold ?? 0) } : {}),
    };
    const twin = key === null ? out.findIndex((x) => x.key === null) : -1;
    if (twin >= 0) {
      const [t] = out.splice(twin, 1);
      g.count += t.count;
      if (whole) {
        g.waiting = (g.waiting ?? 0) + (t.waiting ?? 0);
        g.on_hold = (g.on_hold ?? 0) + (t.on_hold ?? 0);
      }
    }
    out.push(g);
  }
  return whole && f.group_by === 'status' ? withEmptyStatuses(f, out) : out;
}

/** Elise, 2026-12-24 · grouped by Status, a status with no work orders shows
    too, at 0, in its place in the order. One the filter itself leaves out (the
    status tabs, the Status chip) does not: its 0 would not be true. */
async function withEmptyStatuses(
  f: Omit<ListFilters, 'limit' | 'offset'>,
  groups: WorkOrderGroupCount[],
): Promise<WorkOrderGroupCount[]> {
  const p = new Params();
  const only = statusOnlyFilters(f.filters);
  const where = only ? await compileFilters(only, p) : null;
  // `t` stands in for a work order in the status, so the list's own rules run as they are.
  const allowed = await query<{ name: string }>(
    `SELECT s.name FROM status s
      CROSS JOIN LATERAL (SELECT s.id AS status_id, s.status_group AS status_group) t
      ${where ? `WHERE ${where}` : ''}`,
    p.values,
  );
  const have = new Set(groups.map((g) => g.key));
  const all = [
    ...groups,
    ...allowed.rows.filter((r) => !have.has(r.name)).map((r) => ({ key: r.name, count: 0, waiting: 0, on_hold: 0 })),
  ];
  const order = completeGroupOrder(cleanGroupOrder(f.group_order ?? null), await statusesInUsualOrder());
  const at = (g: WorkOrderGroupCount) => {
    const i = order.indexOf(g.key ?? '');
    return i < 0 ? order.length : i;
  };
  return all.sort((a, b) => at(a) - at(b));
}

/** Elise, 2026-12-24 · the first rows of each open group, in the list's own
    order (`ranked` = the order worked out here: margin or dragged rows). */
async function openGroupRows(
  f: ListFilters,
  whereSql: string,
  whereParams: unknown[],
  breachJoin: string,
  ranked: string[] | null,
): Promise<{ id: string; g: string }[]> {
  const open = Object.entries(f.open_groups ?? {});
  if (!f.group_by || open.length === 0) return [];
  const p = new Params();
  for (const v of whereParams) p.add(v);
  const g = `COALESCE(${await compileGroupExpr(f.group_by, p)}, '')`;
  const rankJoin = ranked
    ? `JOIN unnest(${p.add(ranked)}::uuid[]) WITH ORDINALITY AS rk(id, pos) ON rk.id = t.id`
    : '';
  const orderSql = ranked ? 'rk.pos' : await listOrderSql(f, p, !!breachJoin);
  const res = await query<{ id: string; g: string }>(
    `SELECT x.id, x.g
       FROM (SELECT t.id, ${g} AS g,
                    row_number() OVER (PARTITION BY ${g} ORDER BY ${orderSql}) AS n,
                    row_number() OVER (ORDER BY ${orderSql}) AS pos
               ${WO_FROM} ${rankJoin} ${breachJoin} ${whereSql}) x
       JOIN unnest(${p.add(open.map(([k]) => k))}::text[], ${p.add(open.map(([, n]) => n))}::int[]) AS o(g, lim)
         ON o.g = x.g
      WHERE x.n <= o.lim
      ORDER BY x.pos
      LIMIT ${GROUP_ROWS_MAX}`,
    p.values,
  );
  return res.rows;
}

export async function listWorkOrders(
  f: ListFilters,
  actor?: ActingPrincipal,
): Promise<WorkOrderListResponseS5> {
  const { sql: whereSql, p } = await buildListWhere(f, actor);
  // Snapshot before ORDER BY / LIMIT append to the same accumulator: the count
  // and the group query need the WHERE parameters and nothing after them.
  const whereParams = [...p.values];

  const totalRes = await query<{ total: number | string }>(
    `SELECT COUNT(*)::int AS total ${WO_FROM} ${whereSql}`,
    whereParams,
  );
  const total = Number(totalRes.rows[0].total);

  // Custom-field columns are projected on demand. Sending the whole `fields`
  // bag would put ~100 keys on every row to render the two the user picked.
  const { selectSql, customByAlias } = await customProjection(f.columns ?? [], p);

  // S5 · `?breach=1`. The ordering has to happen in SQL, not after the fact:
  // sorting the current page would only reorder 50 arbitrary rows, whereas the
  // point of the toggle is to bring the worst work orders in the WHOLE list to
  // the top of page one. The LATERAL join picks each task's worst live
  // obligation; rows with none sort last, then the requested (or default)
  // ordering breaks every remaining tie so the sequence stays deterministic.
  //
  // Guarded by obligationsReady(): before migration 0004 the `obligation` table
  // does not exist, and a running API must keep answering this endpoint.
  const ready = await obligationsReady();
  const breachSort = !!f.breach && ready;
  const breachJoin = breachSort
    ? `LEFT JOIN LATERAL (
         SELECT o.tier, o.due_at
           FROM obligation o
          WHERE o.task_id = t.id AND o.status <> 'resolved'
          ORDER BY o.tier DESC, o.due_at ASC
          LIMIT 1
       ) ob ON true`
    : '';

  // UAT T4: Margin % is the work-order record's own figure (recordMarginPct,
  // the formula the Cost card uses), which SQL cannot compute — so up to
  // MARGIN_SORT_MAX rows a Margin % sort is done HERE over the whole filtered
  // set with that same figure (marginOrderedIds). Past it, the sort falls back
  // to the SQL approximation (MARGIN_PCT_SQL: Total Invoiced − Cost) and the
  // reply says so (`margin_sort: 'sql'`) for the page to show.
  const marginSort = !!actor && f.sort?.field === 'margin_pct';
  let rows: { rows: WoRow[] };
  let pageMargins: Map<string, number | null> | null = null;
  let marginSortMode: 'record' | 'sql' | undefined;
  const ranked = marginSort && total <= MARGIN_SORT_MAX
    ? await marginOrderedIds(f, actor as ActingPrincipal, whereSql, whereParams, breachSort ? breachJoin : null)
    : !breachSort && total <= ROW_ORDER_LIST_MAX
      ? await rowOrderedIds(f, whereSql, whereParams)
      : null;
  const opened = f.group_by && f.open_groups
    ? await openGroupRows(f, whereSql, whereParams, breachJoin, ranked?.ids ?? null)
    : null;
  const groupOf = new Map((opened ?? []).map((r) => [r.id, r.g]));
  if (ranked || opened) {
    if (marginSort) marginSortMode = ranked ? 'record' : 'sql';
    const pageIds = opened ? opened.map((r) => r.id) : (ranked?.ids ?? []).slice(f.offset, f.offset + f.limit);
    const got = await query<WoRow>(
      `SELECT ${WO_SELECT}${selectSql} ${WO_FROM} ${breachJoin} ${whereSql} AND t.id = ANY(${p.add(pageIds)}::uuid[])`,
      p.values,
    );
    const at = new Map(pageIds.map((id, i) => [id, i]));
    rows = { rows: got.rows.sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0)) };
    pageMargins = ranked?.margins ?? null;
  } else {
    if (marginSort) marginSortMode = 'sql';
    const orderSql = await listOrderSql(f, p, breachSort);
    rows = await query<WoRow>(
      `SELECT ${WO_SELECT}${selectSql} ${WO_FROM} ${breachJoin} ${whereSql}
        ORDER BY ${orderSql}
        LIMIT ${p.add(f.limit)} OFFSET ${p.add(f.offset)}`,
      p.values,
    );
  }

  // The Clock column is decorated with a SECOND, small query rather than folded
  // into the projection above: one `IN (…)` over the page's ids is cheaper than
  // a correlated subquery per row, and it keeps the S1 projection untouched.
  const pageIds = rows.rows.map((r) => r.id);
  const [worst, requests, techs] = await Promise.all([
    worstObligationsByTask(pageIds),
    openStatusRequestsByTask(pageIds),
    f.search && seesTechs(actor) ? techMatchesFor(f.search, pageIds) : null,
  ]);
  const items: WorkOrderListItemS5[] = rows.rows.map((r) => {
    const w = worst.get(r.id);
    return {
      ...mapListItem(r, customByAlias),
      status_request: requests.get(r.id) ?? null,
      ...(techs ? { tech_match: techs.get(r.id) ?? null } : {}),
      ...(opened ? { group_key: groupOf.get(r.id) ?? '' } : {}),
      worst_obligation: w
        ? {
            id: w.id,
            rule_key: w.rule_key,
            label: w.label,
            tier: w.tier,
            state: w.state,
            due_at: w.due_at,
            started_at: w.started_at,
            wo_id: r.id,
            wo_number: r.wo_number,
          }
        : null,
    };
  });

  // UAT Wave D (margin): the Margin % column is the work order record's own
  // figure (woRecord.recordMarginPct: revenue = invoices sent, else the
  // quote), not Total Invoiced — so the list and the record agree. A Margin %
  // sort (T4, above) already priced every row; otherwise the page's rows.
  if (actor && (f.columns ?? []).includes('margin_pct') && items.length > 0) {
    const { recordMarginPct } = await import('./woRecord.js');
    const margins = pageMargins ?? (await recordMarginPct(items.map((i) => i.id), actor));
    for (const it of items) {
      const v = margins.get(it.id) ?? null;
      it.custom = { ...(it.custom ?? {}), margin_pct: v === null ? null : String(v) };
    }
  }

  return {
    items,
    total,
    limit: f.limit,
    offset: f.offset,
    groups: f.group_by ? await groupCounts(f, whereSql, whereParams) : undefined,
    // T4: present on a Margin % sort only — 'record' when it ran on the
    // record's figure, 'sql' when the list was too long and it fell back.
    ...(marginSortMode === 'sql' ? { margin_sort: 'sql' as const } : {}),
    ...(marginSortMode === 'record' ? { margin_sort: 'record' as const } : {}),
  };
}

/** Elise, 2026-12-14 · the person's own order of the groups (dragged on the
    list), ahead of the field's usual one: a group the order names takes its
    place there, the rest follow (NULL ranks last, Postgres's default ascending). '' is the empty group. */
async function pickedGroupRankSql(f: Omit<ListFilters, 'limit' | 'offset'>, expr: string, p: Params): Promise<string[]> {
  let order = cleanGroupOrder(f.group_order ?? null);
  if (!f.group_by || order.length === 0) return [];
  // Elise, 2026-12-20 · a status the person's order does not name (it had no
  // work orders when they dragged) takes its agreed place, not the bottom.
  if (f.group_by === 'status') order = completeGroupOrder(order, await statusesInUsualOrder());
  return [`array_position(${p.add(order)}::text[], COALESCE(${expr}, ''))`];
}

/** Every status name in the agreed grouping order (STATUS_GROUPING_ORDER,
    then the rest by position) — what groupRankSql sorts a status list by. */
async function statusesInUsualOrder(): Promise<string[]> {
  const r = await query<{ name: string }>(
    `SELECT name FROM status
      ORDER BY COALESCE(array_position($1::text[], lower(btrim(name))), 1000), position, name`,
    [STATUS_GROUPING_ORDER.map((n) => n.toLowerCase())],
  );
  return r.rows.map((x) => x.name);
}

/** ORDER BY for a list read: the group key first (or the buckets
    interleave), the breach toggle, then the requested sort. Shared by the
    list and "select every row that matches" so both read in one order. */
async function listOrderSql(f: Omit<ListFilters, 'limit' | 'offset'>, p: Params, breachSort: boolean): Promise<string> {
  let groupOrder = '';
  if (f.group_by) {
    const expr = await compileGroupExpr(f.group_by, p);
    groupOrder = `${[...(await pickedGroupRankSql(f, expr, p)), ...groupRankSql(f.group_by), `${expr} ASC NULLS LAST`].join(', ')}, `;
  }
  const breachOrder = breachSort ? `(ob.tier IS NULL) ASC, ob.tier DESC, ob.due_at ASC, ` : '';
  // 2026-12-27 · a search with no sort of its own: the WO # typed in full
  // first, then the open work before the finished.
  const term = f.search && !f.sort ? p.add(f.search.toLowerCase()) : null;
  const searchOrder = term
    ? `(lower(t.wo_number) = ${term} OR lower(COALESCE(t.ext_name, '')) = ${term}) DESC, (t.status_group IN ('done', 'closed')) ASC, `
    : '';
  return groupOrder + breachOrder + searchOrder + (await defaultableSort(f.sort ?? null, p, !!f.due_date_default));
}

/** Elise, 2026-12-20 · the requested sort, else (on the Work Orders page) Due
    Date soonest first (no date last, then WO #), else — on a database with no Due Date field — the
    newest first as before. */
async function defaultableSort(sort: SortSpec | null, p: Params, dueDate: boolean): Promise<string> {
  if (sort || !dueDate) return compileSort(sort, p);
  try {
    return `${await compileSort(DEFAULT_LIST_SORT, p)}`;
  } catch {
    return compileSort(null, p);
  }
}

/**
 * Elise, 2026-12-20 · every matching id in the person's own dragged order
 * (shared rowOrder.ts `arrangeRows`), when they have one and no column sort is
 * picked: the rows are read in the usual order (group, then Due Date) with
 * their group key, then arranged. Null = the SQL order stands. The caller
 * decides whether the set is small enough (ROW_ORDER_LIST_MAX).
 */
async function rowOrderedIds(
  f: Omit<ListFilters, 'limit' | 'offset'>,
  whereSql: string,
  whereParams: unknown[],
): Promise<{ ids: string[]; margins?: undefined } | null> {
  const order = cleanRowOrder(f.row_order ?? null);
  if (f.sort || order.length === 0) return null;
  const rp = new Params();
  for (const v of whereParams) rp.add(v);
  const groupSql = f.group_by ? await compileGroupExpr(f.group_by, rp) : 'NULL::text';
  const orderSql = await listOrderSql(f, rp, false);
  const res = await query<{ id: string; g: string | null }>(
    `SELECT t.id, ${groupSql} AS g ${WO_FROM} ${whereSql} ORDER BY ${orderSql}`,
    rp.values,
  );
  return { ids: arrangeRows(res.rows.map((r) => ({ id: r.id, group: r.g ?? '' })), order) };
}

/**
 * T4 · every matching id in Margin % order on the record's own figure: the
 * SQL ranks each row by the leaders (group, breach) with dense_rank, the
 * margins come from one batched recordMarginPct, orderByMargin (shared)
 * orders them (empty last, ties by WO #). The caller decides whether the set
 * is small enough (MARGIN_SORT_MAX).
 */
async function marginOrderedIds(
  f: Omit<ListFilters, 'limit' | 'offset'>,
  actor: ActingPrincipal,
  whereSql: string,
  whereParams: unknown[],
  breachJoin: string | null,
): Promise<{ ids: string[]; margins: Map<string, number | null> }> {
  const rp = new Params();
  for (const v of whereParams) rp.add(v);
  const leaders: string[] = [];
  if (f.group_by) {
    const expr = await compileGroupExpr(f.group_by, rp);
    leaders.push(...(await pickedGroupRankSql(f, expr, rp)), ...groupRankSql(f.group_by), `${expr} ASC NULLS LAST`);
  }
  if (breachJoin) leaders.push('(ob.tier IS NULL) ASC', 'ob.tier DESC', 'ob.due_at ASC');
  const rankSql = leaders.length ? `dense_rank() OVER (ORDER BY ${leaders.join(', ')})` : '1';
  const rankRes = await query<{ id: string; rank: number | string }>(
    `SELECT t.id, ${rankSql} AS rank ${WO_FROM} ${breachJoin ?? ''} ${whereSql} ORDER BY t.wo_number ASC`,
    rp.values,
  );
  const ranked = rankRes.rows.map((r) => ({ id: r.id, rank: Number(r.rank) }));
  const { recordMarginPct } = await import('./woRecord.js');
  const margins = await recordMarginPct(ranked.map((r) => r.id), actor);
  const ids = orderByMargin(
    ranked.map((r) => ({ ...r, margin: margins.get(r.id) ?? null })),
    f.sort?.dir === 'asc' ? 'asc' : 'desc',
  );
  return { ids, margins };
}

/** SELECT fragment + alias→key map for the custom fields among `columns`. */
async function customProjection(
  columns: string[],
  p: Params,
): Promise<{ selectSql: string; customByAlias: Map<string, string> }> {
  const customByAlias = new Map<string, string>();
  const parts: string[] = [];
  for (const key of columns) {
    if (!key.startsWith('fields.') && !isComputedWoColumn(key)) continue;
    const f = await resolveField(key);
    const alias = `c${customByAlias.size}`;
    customByAlias.set(alias, key);
    // 0055 · a computed column rides in `custom` too, under its own key, so
    // the base projection (and every list that never asks) pays nothing.
    parts.push(f.custom ? `(t.fields->>${p.add(f.jsonKey)}) AS ${alias}` : `(${f.sql})::text AS ${alias}`);
  }
  return { selectSql: parts.length ? `, ${parts.join(', ')}` : '', customByAlias };
}

/**
 * Every id matching the current filters — what "select all 1,240" and the CSV
 * export both need. Capped: a bulk edit is a deliberate act on a set the user
 * can describe, not a way to rewrite the entire database in one request.
 */
export const BULK_SELECTION_CAP = 5000;

export async function listMatchingIds(
  f: Omit<ListFilters, 'limit' | 'offset'>,
  actor?: ActingPrincipal,
): Promise<string[]> {
  const { sql: whereSql, p } = await buildListWhere(f, actor);
  // T4 review: the same order as the list for the same view, so "select all"
  // and what is built from it read the rows the way the table shows them —
  // a Margin % sort on the record's figure while it is small enough, else
  // the SQL order the list itself falls back to.
  if (actor && f.sort?.field === 'margin_pct') {
    const whereParams = [...p.values];
    const n = await query<{ total: number | string }>(`SELECT COUNT(*)::int AS total ${WO_FROM} ${whereSql}`, whereParams);
    if (Number(n.rows[0].total) <= MARGIN_SORT_MAX) {
      return (await marginOrderedIds(f, actor, whereSql, whereParams, null)).ids.slice(0, BULK_SELECTION_CAP);
    }
  }
  // Elise, 2026-12-20 · the person's dragged order, as the list draws it.
  if (!f.sort && (f.row_order?.length ?? 0) > 0) {
    const whereParams = [...p.values];
    const n = await query<{ total: number | string }>(`SELECT COUNT(*)::int AS total ${WO_FROM} ${whereSql}`, whereParams);
    if (Number(n.rows[0].total) <= ROW_ORDER_LIST_MAX) {
      const ranked = await rowOrderedIds(f, whereSql, whereParams);
      if (ranked) return ranked.ids.slice(0, BULK_SELECTION_CAP);
    }
  }
  const orderSql = await listOrderSql(f, p, false);
  const res = await query<{ id: string }>(
    `SELECT t.id ${WO_FROM} ${whereSql} ORDER BY ${orderSql} LIMIT ${p.add(BULK_SELECTION_CAP)}`,
    p.values,
  );
  return res.rows.map((r) => r.id);
}

interface DetailBaseRow extends WoRow {
  description: string | null;
  fields: Record<string, unknown>;
}

/** Full detail object (§5 GET /:id). Returns null when the WO does not exist. */
export async function getWorkOrderDetail(idOrWo: string): Promise<WorkOrderDetail | null> {
  const col = UUID_RE.test(idOrWo) ? 't.id' : 't.wo_number';
  const baseRes = await query<DetailBaseRow>(
    `SELECT ${WO_SELECT}, t.description, t.fields
     ${WO_FROM}
     WHERE ${col} = $1 AND t.deleted_at IS NULL
     LIMIT 1`,
    [idOrWo],
  );
  if (baseRes.rows.length === 0) return null;
  const r = baseRes.rows[0];

  const memRes = await query<{ list_id: string; list_name: string; is_home: boolean }>(
    `SELECT m.list_id, c.name AS list_name, m.is_home
       FROM task_list_membership m
       JOIN container c ON c.id = m.list_id
      WHERE m.task_id = $1
      ORDER BY m.is_home DESC, c.name ASC`,
    [r.id],
  );

  const recent = await getActivityForTask(r.id, 50);

  // UAT Wave C (M9): the phase bar ticks only the phases the work order has
  // really been in — read from every status move (before and after), plus
  // where it is now — so a job moved straight to Invoiced never reads "Done ✓".
  const moves = await query<{ before_name: string | null; after_name: string | null }>(
    `SELECT a.before->>'status_name' AS before_name, a.after->>'status_name' AS after_name
       FROM activity_log a
      WHERE a.entity_type = 'task' AND a.entity_id = $1::text AND a.action = 'status_changed'`,
    [r.id],
  );
  const visited = new Set<Phase>();
  const steps = new Set<ProgressStep>();
  for (const name of [r.status_name, ...moves.rows.flatMap((m) => [m.before_name, m.after_name])]) {
    const ph = name ? phaseFor(name) : null;
    if (ph) visited.add(ph);
    const step = name ? progressStepFor(name, ph) : null;
    if (step) steps.add(step);
  }

  // S4 · a real quote outranks the (absent) ClickUp field. Only an APPROVED or
  // SENT quote counts — a draft is not a price the NTE meter may bind to
  // (product/quotes-payments.md §1) — so `quote` stays null until then.
  const money = computeMoney(r.fields, r.nte === null ? null : Number(r.nte));
  const quoteTotal = await getBindableQuoteTotal(r.id);
  if (quoteTotal !== null) money.quote = quoteTotal;

  // The bag the page sees carries the FORMULA's Profit (invoiced − cost), not
  // whatever snapshot an old export stored — so the All-fields tab and the
  // Finances card can never disagree.
  const fieldsOut: Record<string, unknown> = { ...(r.fields ?? {}) };
  if (money.profit === null) delete fieldsOut['Profit'];
  else fieldsOut['Profit'] = money.profit;

  return {
    id: r.id,
    wo_number: r.wo_number,
    ext_name: r.ext_name,
    title: r.title,
    description: r.description,
    client: r.client,
    city: r.city,
    state: r.state,
    trade: r.trade,
    billing_entity: r.billing_entity,
    nte: r.nte === null ? null : Number(r.nte),
    priority: (r.priority as WorkOrderDetail['priority']) ?? null,
    date_received: r.date_received,
    status: {
      id: r.status_id,
      name: r.status_name,
      group: r.status_group,
      color: r.status_color,
    },
    fields: fieldsOut,
    money,
    actions: allowedWoActions(r.status_name, phaseFor(r.status_name)),
    nte_synced: await isNteSynced(r.id),
    trade_locked: await isTradeLocked(r.id),
    phases_visited: [...visited],
    steps_visited: [...steps],
    memberships: memRes.rows.map((m) => ({
      list_id: m.list_id,
      list_name: m.list_name,
      is_home: m.is_home,
    })),
    recent_activity: recent,
    status_change: await pendingStatusChange(r.id),
    acceptance: await pendingAcceptance(r.id),
    created_by: await createdByFor(r.id),
    on_hold: await onHoldFor(r.id),
    ppr_link: await pprLinkFor(r.id),
  };
}

/**
 * 2026-11-30 (Elise) · who raised the work order and how: the signer of its
 * `created` activity row (a person, or a service principal such as Ecotrak
 * sync), the `source` the creating path recorded, and when. Null when the
 * work order has no such row.
 */
/** 0278 · who put it on hold and when; null while it is not on hold. */
async function onHoldFor(taskId: string): Promise<{ name: string | null; at: string } | null> {
  const res = await query<{ name: string | null; at: string }>(
    `SELECT ${ACTOR_NAME_SQL} AS name,
            to_char((a.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at
       FROM task t
       JOIN activity_log a ON a.entity_type = 'task' AND a.entity_id = t.id::text AND a.field = $2
       LEFT JOIN principal p ON p.id = a.actor_principal_id
      WHERE t.id = $1 AND t.fields ->> '${ON_HOLD_KEY}' = 'true'
      ORDER BY a.id DESC LIMIT 1`,
    [taskId, `fields.${ON_HOLD_KEY}`],
  );
  return res.rows[0] ?? null;
}

async function createdByFor(taskId: string): Promise<WoCreatedBy | null> {
  const res = await query<{ name: string | null; kind: 'human' | 'service' | null; source: string | null; at: string }>(
    `SELECT p.display_name AS name, p.kind::text AS kind, a.after->>'source' AS source,
            to_char((t.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at
       FROM task t
       LEFT JOIN LATERAL (
         SELECT a.actor_principal_id, a.after FROM activity_log a
          WHERE a.entity_type = 'task' AND a.entity_id = t.id::text AND a.action = 'created'
          ORDER BY a.id LIMIT 1
       ) a ON true
       LEFT JOIN principal p ON p.id = a.actor_principal_id
      WHERE t.id = $1`,
    [taskId],
  );
  const r = res.rows[0];
  if (!r) return null;
  return { name: r.name, kind: r.kind, source: r.source, at: r.at };
}

/**
 * 0036 · the open acceptance on a new work order (rule 7.1.1), so the header
 * can say "awaiting acceptance" and point at the inbox. Read straight from
 * approval_task for the same import-cycle reason as pendingStatusChange.
 */
async function pendingAcceptance(taskId: string): Promise<AcceptanceState | null> {
  const res = await query<{ id: string; source: string | null; created_at: string }>(
    `SELECT a.id::text AS id, a.detail->>'source' AS source,
            to_char((a.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM approval_task a
      WHERE a.task_id = $1 AND a.type = 'wo_acceptance' AND a.status = 'open'
      ORDER BY a.created_at DESC LIMIT 1`,
    [taskId],
  );
  const r = res.rows[0];
  if (!r) return null;
  const source: AcceptanceSource =
    r.source === 'ecotrak' || r.source === 'import' ? r.source : 'manual';
  return {
    approval_task_id: r.id,
    source,
    raised_at: r.created_at,
    missing: await intakeMissingFor({ query }, taskId),
  };
}

/**
 * 0025 · the status-change request the header should show: the open one, or
 * the newest decided one nobody has acknowledged yet (rule 2.4.3 — the
 * dispatcher is told, and says they saw it). Read straight from approval_task
 * so this module does not import the approvals service (which imports the
 * automations dispatcher, which imports this).
 */
async function pendingStatusChange(taskId: string): Promise<StatusChangeState | null> {
  const res = await query<{
    id: string;
    status: 'open' | 'approved' | 'rejected';
    detail: Partial<StatusChangeDetail> | null;
    to_id: string | null;
    to_name: string | null;
    to_group: StatusRef['group'] | null;
    to_color: string | null;
    rb_id: string | null;
    rb_name: string | null;
    db_id: string | null;
    db_name: string | null;
    decided_at: string | null;
    decision_note: string | null;
    hb_id: string | null;
    hb_name: string | null;
    held_at: string | null;
    hold_note: string | null;
  }>(
    `SELECT a.id::text AS id, a.status, a.detail,
            s.id::text AS to_id, s.name AS to_name, s.status_group AS to_group, s.color AS to_color,
            rb.id::text AS rb_id, rb.display_name AS rb_name,
            db.id::text AS db_id, db.display_name AS db_name,
            to_char((a.decided_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS decided_at,
            a.decision_note,
            hb.id::text AS hb_id, hb.display_name AS hb_name,
            to_char((a.held_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS held_at,
            a.hold_note
       FROM approval_task a
       LEFT JOIN status s     ON s.id::text = a.detail->>'to_status_id'
       LEFT JOIN principal rb ON rb.id = a.created_by
       LEFT JOIN principal db ON db.id = a.decided_by
       LEFT JOIN principal hb ON hb.id = a.held_by
      WHERE a.task_id = $1 AND a.type = 'status_change'
        AND (a.status = 'open' OR (a.status IN ('approved', 'rejected') AND a.acknowledged_at IS NULL))
      ORDER BY CASE a.status WHEN 'open' THEN 0 ELSE 1 END, a.updated_at DESC
      LIMIT 1`,
    [taskId],
  );
  const r = res.rows[0];
  if (!r) return null;
  const visitAsk = r.detail?.visit;
  return {
    approval_task_id: r.id,
    status: r.status,
    to_status: {
      id: r.to_id ?? r.detail?.to_status_id ?? '',
      name: r.to_name ?? r.detail?.to_status_name ?? '',
      group: r.to_group ?? 'open',
      color: r.to_color ?? '',
    },
    requested_by: r.rb_id ? { id: r.rb_id, display_name: r.rb_name ?? '' } : null,
    decided_by: r.db_id ? { id: r.db_id, display_name: r.db_name ?? '' } : null,
    decided_at: r.decided_at,
    decision_note: r.decision_note,
    // 0123: on hold = still open, a manager said "not yet".
    hold:
      r.status === 'open' && r.held_at
        ? { by: r.hb_id ? { id: r.hb_id, display_name: r.hb_name ?? '' } : null, at: r.held_at, note: r.hold_note }
        : null,
    visit_label: visitAsk ? visitRequestLabel(visitAsk) : null,
    moves: !visitAsk || r.detail?.to_status_id !== r.detail?.from_status_id,
    scheduled_date: r.detail?.scheduled_date ?? null,
  };
}

export async function listStatuses(): Promise<Status[]> {
  const res = await query<{
    id: string;
    name: string;
    group: StatusRef['group'];
    color: string;
    position: number | string;
    is_archive: boolean;
    request_hidden: boolean;
  }>(
    `SELECT id, name, status_group AS "group", color, position, is_archive, request_hidden
       FROM status ORDER BY position ASC`,
  );
  return res.rows.map((s) => ({
    id: s.id,
    name: s.name,
    group: s.group,
    color: s.color,
    position: Number(s.position),
    is_archive: s.is_archive,
    request_hidden: s.request_hidden,
    phase: phaseFor(s.name),
  }));
}

/**
 * The S1 write path (§5 PATCH /:id/status). In one transaction: read current
 * status; if changed, UPDATE task + INSERT a 'status_changed' activity row.
 * No-op change writes nothing. Returns the updated detail object.
 * Throws ApiError NOT_FOUND (missing WO) / BAD_REQUEST (unknown status_id).
 */
export async function changeStatus(
  idOrWo: string,
  statusId: string,
  actorId: string,
  auto?: AutoCtx,
  /** 0025: the approved status-change request behind this move, stamped on
      the audit row as `via: 'approval_task'` (rule 2.4.3). */
  source?: ChangeSource,
): Promise<WorkOrderDetail> {
  const col = UUID_RE.test(idOrWo) ? 'id' : 'wo_number';

  // Reads that need no lock (the actor, the target status) run on the pool first.

  // Captured for the automations engine, which runs AFTER the commit.
  let fired: { taskId: string; change: TaskChange; fromGroup: string | null; toGroup: string; toName: string } | null = null;

  await withTransaction(async (tx) => {
    // Current task + status.
    const cur = await tx.query<{ task_id: string; status_id: string; status_name: string; status_group: string | null; ecotrak_status: string | null }>(
      `SELECT t.id AS task_id, t.status_id, s.name AS status_name, t.status_group,
              t.fields ->> '${ECOTRAK_STATUS_KEY}' AS ecotrak_status
         FROM task t JOIN status s ON s.id = t.status_id
        WHERE t.${col} = $1 AND t.deleted_at IS NULL
        LIMIT 1`,
      [idOrWo],
    );
    if (cur.rows.length === 0) {
      throw new ApiError('NOT_FOUND', 'Work order not found');
    }
    const { task_id, status_id: currentStatusId, status_name: currentStatusName, status_group: currentGroup, ecotrak_status } = cur.rows[0];

    // Target status must exist.
    const target = await tx.query<{ id: string; name: string; status_group: string }>(
      `SELECT id, name, status_group FROM status WHERE id = $1 LIMIT 1`,
      [statusId],
    );
    if (target.rows.length === 0) {
      throw new ApiError('BAD_REQUEST', 'Unknown status_id', { status_id: statusId });
    }
    const { name: newStatusName, status_group: newGroup } = target.rows[0];

    // No-op change: return without writing a log row.
    if (currentStatusId === statusId) return;

    // Rules 11.2.1 / 11.2.2: Quote Ready needs a quote with data; Waiting for
    // Parts / Please Order Parts need the Parts Required list. A 409 here
    // covers the single move, an approved request and an automation's status
    // action alike (the engine records the refusal as an errored run).
    // #2 (Wave C): the billing statuses open from Ops Completed, so the
    // work order is already done or later — hence the current status.
    // A hold only takes a job back (0278): Done's own step is not asked again.
    if (source !== 'on_hold') await assertStatusGate(tx, task_id, newStatusName, undefined, currentStatusName);

    // Elise, 2026-11-30: On Site only while a technician is checked in — in
    // needs a check-in, out a check-out. Everyone's own move and an approved
    // request are asked; the automatic moves are not: a check-in / check-out's
    // own move ('visit'), the quote's, an automation's, Reopen, a sync.
    const personMove = !auto && (source === undefined || (typeof source === 'object' && source.kind === 'approval_task'));
    if (personMove) await assertOnSiteMove(tx, task_id, newStatusName);

    // BRD 2.7 (2026-11-04): the client's portal decides which status may
    // follow which. A person's move, a check-in, an approved request and
    // Cancel are asked; an automation, the quote's own moves (Send, the
    // client's decision — the portal's acts) and Reopen (a manager's way back
    // to Open, with a reason — 2026-11-17) are not.
    if (!auto && source !== 'quote' && source !== 'reopen' && source !== 'ops_auto' && source !== 'on_hold') {
      await assertStatusOrder(tx, task_id, newStatusName, currentStatusName, actorId);
    }

    // Rules 2.6.3 / 2.7: would Ecotrak accept the transition this move implies?
    // Only a work order the adapter has stamped with an Ecotrak status is
    // checked. Nothing is pushed here — the adapter is inbound-only until
    // go-live — so in 'warn' mode the move goes through and the audit row
    // carries the verdict; 'block' mode refuses it (ECOTRAK_TRANSITION_MODE).
    const verdict = checkEcotrakTransition(ecotrak_status, newStatusName);
    const refused = ecotrakTransitionRefused(verdict);
    if (refused && config.ecotrakTransitionMode === 'block') {
      throw new ApiError('CONFLICT', describeEcotrakRefusal(verdict), {
        code: 'ECOTRAK_TRANSITION',
        ecotrak: verdict,
      });
    }

    await tx.query(
      `UPDATE task SET status_id = $1, status_group = $2, updated_at = now() WHERE id = $3`,
      [statusId, newGroup, task_id],
    );

    const change: TaskChange = {
      field: 'status_id',
      before: { status_id: currentStatusId, status_name: currentStatusName },
      after: {
        status_id: statusId,
        status_name: newStatusName,
        // The refusal rides on the status_changed row itself (one row per
        // change), so the trail reads "… Ecotrak would refuse Accepted → Arrived".
        ...(refused ? { ecotrak: verdict } : {}),
      },
    };
    await logTaskChanges(tx, actorId, task_id, [change], auto?.by ?? source);
    fired = { taskId: task_id, change, fromGroup: currentGroup, toGroup: newGroup, toName: newStatusName };
  });

  // Automations react after the commit and before the detail is re-read, so the
  // caller sees the rule's effect (e.g. an auto-assign) in the response.
  if (fired !== null) {
    const f: { taskId: string; change: TaskChange; toName: string } = fired;
    // Elise, 2026-12-14 · BFI ticks Bill For Incurred (bfiTick.ts).
    await tickBfiOnEntry(f.taskId, f.toName, actorId);
    await dispatchAutomations({ taskId: f.taskId, kind: 'changed', changes: [f.change] }, auto);
    // 0083 (#10): a move to Invoiced no longer stamps Total Invoiced from the
    // quote — the figure comes from the invoice when it is sent (invoices.ts).
  }

  // Return the fresh detail object (same shape as GET /:id).
  const detail = await getWorkOrderDetail(idOrWo);
  if (!detail) throw new ApiError('NOT_FOUND', 'Work order not found');

  // S5 · a status change is the single biggest silencer in the engine — it ends
  // schedule_owed, approval_followup, quote_owed and sla_blown, and starts
  // whatever the new status owes. Re-evaluate this work order inline, AFTER the
  // transaction has committed, so its pool reads see the new status. evaluateForTask
  // never throws, so the status change cannot fail because of a clock.
  await evaluateForTask(detail.id);

  // 0053 · BRD §6.4: the work order is done — a contract with "bill
  // automatically on completion" proposes the invoice or the vendor bill for
  // a person to confirm. After the commit, and it never throws.
  if (fired !== null) {
    const f: { toGroup: string; fromGroup: string | null; taskId: string; toName: string } = fired;
    // 2026-12-03: finished means Ops Completed; Done still has things to fill.
    if (isOpsCompletedStatus(f.toName) || (f.toGroup === 'done' && f.fromGroup !== 'done' && !isPreOpsStatus(f.toName))) {
      await proposeBillingOnCompletion(f.taskId, actorId);
    }
    // 2026-12-03: everything was already filled, so Done is not the last stop.
    // 0213: BFI too (Dispatcher Completed or Ops Completed may follow).
    if (isDoneStatus(f.toName) || isBfiStatus(f.toName)) {
      const { autoOpsCompleted } = await import('./opsAuto.js');
      if ((await autoOpsCompleted(f.taskId)) > 0) return (await getWorkOrderDetail(idOrWo)) ?? detail;
    }
  }
  return detail;
}
