// Metrics over the audit trail and the live work-order set.
//
// Every field change already lands in activity_log with a timestamp (woAudit.ts
// is the single choke point), so "when did check-in happen" is a query, not a
// new column. This module answers three questions:
//
//   metricBreakdown : the filtered work-order set bucketed by ANY catalogue
//                     field — the engine behind a dashboard breakdown card.
//   metricDuration  : elapsed time between two field-change events, per work
//                     order, aggregated — "Checked-in → Checked-out" and any
//                     other pair the dashboard asks for.
//   getFieldTimes   : one work order's per-field change timestamps, for pages
//                     that need "when did X last change" without the full trail.
//
// Duration semantics (deliberate, documented on the card): per work order we
// take the FIRST time the `from` event was recorded and the NEXT `to` event
// after it. Later cycles (checked in again, out again) are not summed — v1
// measures the first completed span. Only changes made through the app count:
// imported/seeded values carry no change history.

import { query } from '../db.js';
import { ApiError } from '../errors.js';
import {
  LINE_DEFAULT_LIMIT,
  foldStack,
  type StackRow,
  type WidgetStack,
  PERIOD_FIELD,
  WIDGET_DEFAULT_LIMIT,
  WIDGET_MAX_LIMIT,
  type DurationLeg,
  type DurationStat,
  type MetricBreakdown,
  type MetricDuration,
  type MetricDurationSample,
  type MetricEvent,
  type TimeBucket,
  type WidgetBucket,
  type WidgetConfig,
  type WidgetMetric,
  type WidgetMatrix,
  type WidgetSource,
  metricIsAdditive,
  type WoFieldTime,
  type WoFilterSet,
} from '@theone/shared';
import {
  Params,
  compileDateTruncExpr,
  compileFilters,
  compileGroupExpr,
  compileNumericExpr,
  compileTimestampExpr,
  resolveField,
  type FilterSet,
  type ResolvedField,
} from './woFields.js';
import type { ActingPrincipal } from './activity.js';
import { siteAccessSql } from './portfolio.js';
import { vendorScopeSql } from './vendors.js';
import { woScopeSql } from './woScope.js';

// The same FROM the list query uses, so compiled filters (which reference the
// t / s / hl aliases) drop in unchanged.
const WO_FROM = `
  FROM task t
  JOIN status s ON s.id = t.status_id
  LEFT JOIN container hl ON hl.id = t.home_list_id`;

const ISO = (col: string) =>
  `to_char((${col} AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

// ── Breakdown ────────────────────────────────────────────────────────────────

export async function metricBreakdown(
  fieldKey: string,
  filters: FilterSet | undefined,
  limit: number,
  viewer?: ActingPrincipal,
): Promise<MetricBreakdown> {
  const f = await resolveField(fieldKey); // validates the key (throws on unknown)
  const p = new Params();
  const expr = await compileGroupExpr(fieldKey, p);
  const where = ['t.deleted_at IS NULL'];
  const scope = viewer ? woScopeSql(viewer, p) : null; // 0026
  if (scope) where.push(scope);
  if (filters) {
    const w = await compileFilters(filters, p);
    if (w) where.push(w);
  }

  const res = await query<{ v: string | null; count: number | string }>(
    `SELECT ${expr} AS v, COUNT(*)::int AS count
       ${WO_FROM}
      WHERE ${where.join(' AND ')}
      GROUP BY 1`,
    p.values,
  );

  // '' and NULL are the same bucket to a reader ("not set"), so merge in JS —
  // simpler than teaching the group expression about blank semantics.
  const byValue = new Map<string | null, number>();
  for (const r of res.rows) {
    const v = r.v === '' ? null : r.v;
    byValue.set(v, (byValue.get(v) ?? 0) + Number(r.count));
  }
  const buckets = [...byValue.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || String(a.value ?? '').localeCompare(String(b.value ?? '')));

  const total = buckets.reduce((n, b) => n + b.count, 0);
  const items = buckets.slice(0, limit);
  const other = total - items.reduce((n, b) => n + b.count, 0);
  return { field: f.key, label: f.label, total, other, items };
}

// ── Widgets (0042) ───────────────────────────────────────────────────────────

// ── Other sources (0049) ─────────────────────────────────────────────────────
//
// A card may ask its question of the invoices, the payment requests or the
// vendor bills instead of the work orders. Each source is a small fixed
// model: the table, its join to `task` (for the viewer's scope — money is
// not an exception to 0026), and the columns a card may name. Nothing here
// interpolates a field name the model does not list.

interface SourceModel {
  from: string;
  /** SQL for each allowed field key, aliased as it should be read. */
  fields: Record<string, string>;
  /** The date the board's period narrows on. */
  periodField: string;
  /** The predicate for "past due and unpaid", when the source has one. */
  overdue?: string;
  /** 0059 · a source that is not hung on a work order: its own "not removed"
      predicate, and the VENDOR scope (0057) in place of the work-order one. */
  standalone?: { live: string; scope: 'vendor' | 'site'; siteColumn?: string };
}

const SOURCE_MODELS: Record<Exclude<WidgetSource, 'work_orders'>, SourceModel> = {
  invoices: {
    from: `FROM invoice x JOIN task t ON t.id = x.task_id`,
    fields: {
      total: 'x.total',
      subtotal: 'x.subtotal',
      tax: 'x.tax',
      status: 'x.status',
      client: 'x.client',
      billing_entity: 'x.billing_entity',
      created_at: 'x.created_at',
      issued_at: 'x.issued_at',
      due_at: 'x.due_at',
      paid_at: 'x.paid_at',
    },
    periodField: 'x.created_at',
    overdue: `x.status = 'sent' AND x.due_at IS NOT NULL AND x.due_at < CURRENT_DATE`,
  },
  payments: {
    // 0057 · the two principal joins are on primary keys, so no row is
    // ever counted twice; they only add names a card may group by.
    from: `FROM payment_request x JOIN task t ON t.id = x.task_id AND x.deleted_at IS NULL LEFT JOIN vendor v ON v.id = x.vendor_id
           LEFT JOIN principal rq ON rq.id = x.requested_by LEFT JOIN principal vo ON vo.id = v.owner_id`,
    fields: {
      amount: 'x.amount',
      status: 'x.status',
      method: 'x.method',
      payee: 'COALESCE(v.name, x.payee_name)',
      client: 't.client',
      requested_by: 'rq.display_name',
      billing_entity: 't.billing_entity',
      fm: `t.fields->>'22. FM'`,
      trade: 't.trade',
      state: 't.state',
      purpose: 'x.purpose',
      wo_number: 't.wo_number',
      vendor_owner: 'vo.display_name',
      vendor_trade: 'v.primary_trade',
      vendor_state: 'v.state',
      created_at: 'x.created_at',
      approved_at: 'x.approved_at',
      paid_at: 'x.paid_at',
    },
    periodField: 'x.created_at',
  },
  vendor_bills: {
    from: `FROM vendor_bill x JOIN task t ON t.id = x.task_id`,
    fields: {
      total: 'x.total',
      status: 'x.status',
      vendor_name: 'x.vendor_name',
      client: 't.client',
      received_on: 'x.received_on',
      due_on: 'x.due_on',
      paid_at: 'x.paid_at',
    },
    periodField: 'x.received_on',
    overdue: `x.status IN ('received', 'approved', 'disputed') AND x.due_on IS NOT NULL AND x.due_on < CURRENT_DATE`,
  },
  vendors: {
    // Both joins are on primary keys: one row per vendor, always.
    from: `FROM vendor x LEFT JOIN principal ow ON ow.id = x.owner_id LEFT JOIN principal cb ON cb.id = x.created_by
           LEFT JOIN vendor_status vs ON vs.key = x.status LEFT JOIN vendor_brand_source bs ON bs.key = x.brand_source`,
    fields: {
      status: 'COALESCE(vs.label, x.status)',
      kind: `CASE x.kind WHEN 'tech' THEN 'Technician' ELSE 'VR vendor' END`,
      primary_trade: 'x.primary_trade',
      state: 'upper(x.state)',
      city: 'x.city',
      owner: 'ow.display_name',
      added_by: 'cb.display_name',
      brand_source: 'COALESCE(bs.label, x.brand_source)',
      priority: 'initcap(x.priority)',
      paperwork: `initcap(replace(x.compliance_status, '_', ' '))`,
      coverage: `CASE WHEN x.nationwide THEN 'Nationwide' WHEN x.statewide THEN 'Statewide' ELSE 'Local' END`,
      w9_received: 'initcap(x.w9_received)',
      msa_signed: 'initcap(x.msa_signed)',
      coi_received: 'initcap(x.coi_received)',
      coi_approved: 'initcap(x.coi_approved)',
      blacklisted: `CASE WHEN x.blacklisted THEN 'Blacklisted' ELSE 'In good standing' END`,
      on_file_flags: `CASE WHEN x.flagged_duplicate AND x.flagged_missing THEN 'Duplicate + missing information'
                           WHEN x.flagged_duplicate THEN 'Possible duplicate'
                           WHEN x.flagged_missing THEN 'Missing information' ELSE 'No flag' END`,
      work_orders_count: 'x.work_orders_count',
      regular_hourly_rate: 'x.regular_hourly_rate',
      after_hours_rate: 'x.after_hours_rate',
      trip_charge: 'x.trip_charge',
      diagnostic_fee: 'x.diagnostic_fee',
      created_at: 'x.created_at',
      updated_at: 'x.updated_at',
    },
    periodField: 'x.created_at',
    standalone: { live: 'x.deleted_at IS NULL', scope: 'vendor' },
  },
  // 0062 · the portfolio. Counts of work orders here are of ALL work orders
  // at the site / on the asset — a board is a manager's picture, and the
  // viewer's site list (not their work-order scope) is what narrows it.
  sites: {
    from: `FROM site x LEFT JOIN principal mg ON mg.id = x.managed_by`,
    fields: {
      client: 'x.client',
      state: 'upper(x.state)',
      city: 'initcap(x.city)',
      site_type: 'x.site_type',
      ownership: 'x.ownership_status',
      managed_by: 'mg.display_name',
      billing_entity: 'x.billing_entity',
      source: `CASE x.external_source WHEN 'ecotrak' THEN 'Ecotrak' WHEN 'manual' THEN 'Added by hand' WHEN 'work_orders' THEN 'From work orders' ELSE x.external_source END`,
      active: `CASE WHEN x.is_active THEN 'Active' ELSE 'Closed' END`,
      on_map: `CASE WHEN x.lat IS NOT NULL THEN 'On the map' ELSE 'Not placed' END`,
      asset_count: '(SELECT count(*) FROM asset a WHERE a.site_id = x.id AND a.deleted_at IS NULL)',
      open_work_orders: `(SELECT count(*) FROM task w WHERE w.site_id = x.id AND w.deleted_at IS NULL AND w.status_group::text NOT IN ('done', 'closed'))`,
      work_orders: '(SELECT count(*) FROM task w WHERE w.site_id = x.id AND w.deleted_at IS NULL)',
      created_at: 'x.created_at',
    },
    periodField: 'x.created_at',
    standalone: { live: 'x.deleted_at IS NULL', scope: 'site', siteColumn: 'x.id' },
  },
  assets: {
    from: `FROM asset x LEFT JOIN site st ON st.id = x.site_id`,
    fields: {
      status: `initcap(replace(x.status, '_', ' '))`,
      category: 'x.category',
      asset_type: 'x.asset_type',
      manufacturer: 'x.manufacturer',
      condition: `COALESCE(initcap(x.condition), 'Not recorded')`,
      warranty: `CASE WHEN x.warranty_expires_on IS NULL THEN 'None on file'
                      WHEN x.warranty_expires_on < CURRENT_DATE THEN 'Expired'
                      WHEN x.warranty_expires_on <= CURRENT_DATE + 60 THEN 'Ends within 60 days'
                      ELSE 'Under warranty' END`,
      client: 'st.client',
      site: 'COALESCE(st.name, st.client)',
      state: 'upper(st.state)',
      source: `CASE x.external_source WHEN 'ecotrak' THEN 'Ecotrak' WHEN 'manual' THEN 'Added by hand' ELSE x.external_source END`,
      age_years: `(EXTRACT(EPOCH FROM (now() - x.install_date::timestamptz)) / 31557600.0)`,
      open_work_orders: `(SELECT count(*) FROM task w WHERE w.asset_id = x.id AND w.deleted_at IS NULL AND w.status_group::text NOT IN ('done', 'closed'))`,
      work_orders: '(SELECT count(*) FROM task w WHERE w.asset_id = x.id AND w.deleted_at IS NULL)',
      install_date: 'x.install_date',
      warranty_expires_on: 'x.warranty_expires_on',
      created_at: 'x.created_at',
    },
    periodField: 'x.created_at',
    standalone: { live: 'x.deleted_at IS NULL', scope: 'site', siteColumn: 'x.site_id' },
  },
};

function sourceField(model: SourceModel, key: string | undefined, what: string): string {
  const expr = key ? model.fields[key] : undefined;
  if (!expr) throw new ApiError('BAD_REQUEST', `This card names a ${what} the source does not have`);
  return expr;
}

export interface WidgetAnswer {
  total: number;
  buckets: WidgetBucket[];
  other: number;
  stack?: WidgetStack;
  /** 0073 · duration only: how many records had a complete span. */
  count?: number;
  /** 2026-12-10 · kind = 'matrix'. */
  matrix?: WidgetMatrix;
  /** 2026-12-10 · kind = 'combo': the line's figures, per bucket. */
  buckets2?: WidgetBucket[];
  total2?: number;
}

/** A matrix draws at most this many columns; the rest are counted, not drawn. */
export const MATRIX_MAX_COLS = 20;
/** And this many rows when the card does not say. */
export const MATRIX_DEFAULT_ROWS = 15;

/** What a measure is made of: the card's own, or a combo's line. */
interface AggSpec {
  metric?: WidgetMetric;
  value_field?: string;
  per_field?: string;
  as_percent?: boolean;
  part_filters?: WoFilterSet;
}

// ── 0073 · "time between": one span per record, reduced ──────────────────────
//
// A span is (from_at, to_at) per record. Each end is either a date field's
// own value or — on a work order — the FIRST moment the audit trail says a
// field changed (to a value, or at all); a "to" event is the first such
// change AFTER from_at, so "assigned → checked in" cannot pair a check-in from
// an earlier visit with a later reassignment. Records with no complete span
// drop out rather than counting as zero: an average that includes "never
// happened" as "took no time" is a lie.
//
// The reduction is the average or the median of the seconds, and the same
// scope / filters / period as every other card narrow which records are in.

const requireLegs = (config: WidgetConfig): { from: DurationLeg; to: DurationLeg } => {
  if (!config.from?.field || !config.to?.field) {
    throw new ApiError('BAD_REQUEST', 'A "time between" card needs both ends of the span');
  }
  return { from: config.from, to: config.to };
};

const statSql = (stat: DurationStat | undefined, col: string) =>
  stat === 'median'
    ? `(percentile_cont(0.5) WITHIN GROUP (ORDER BY ${col}))::float8`
    : `AVG(${col})::float8`;

/** The audit-trail moment a leg names, as a scalar subquery over the row's
    alias `t`: the first change (to the value), or the first one after `after`. */
function eventLegSql(f: ResolvedField, leg: DurationLeg, p: Params, after: string | null): string {
  const match = eventMatch('ev', f, leg.value, p);
  return `(SELECT MIN(ev.created_at) FROM activity_log ev
            WHERE ev.entity_id = t.id::text AND ${match}${after ? ` AND ev.created_at > ${after}` : ''})`;
}

/** Both ends of a work-order span, as SQL over alias `t`. */
async function woSpanExprs(config: WidgetConfig, p: Params): Promise<{ from: string; to: string }> {
  const { from, to } = requireLegs(config);
  const fromExpr =
    from.kind === 'event'
      ? eventLegSql(await resolveField(from.field), from, p, null)
      : await compileTimestampExpr(from.field, p);
  const toExpr =
    to.kind === 'event'
      ? eventLegSql(await resolveField(to.field), to, p, fromExpr)
      : await compileTimestampExpr(to.field, p);
  return { from: fromExpr, to: toExpr };
}

/** Both ends of a span over another source: two of its date columns. */
function sourceSpanExprs(model: SourceModel, config: WidgetConfig): { from: string; to: string } {
  const { from, to } = requireLegs(config);
  if (from.kind === 'event' || to.kind === 'event') {
    throw new ApiError('BAD_REQUEST', 'Only work orders keep a change history — pick two dates of this source instead');
  }
  return {
    from: `(${sourceField(model, from.field, 'date')})::timestamptz`,
    to: `(${sourceField(model, to.field, 'date')})::timestamptz`,
  };
}

/**
 * Reduce the spans. One Params for every query here: the inner SELECT (which
 * carries the compiled filters and legs) is embedded in each of them.
 */
async function spanAnswer(args: {
  p: Params;
  fromClause: string;
  where: string;
  span: { from: string; to: string };
  /** A compiled `::text` expression to cut by, or null. */
  groupExpr: string | null;
  /** A line: cut by when the span ended, at this grain. */
  bucket: TimeBucket | null;
  stat: DurationStat | undefined;
  limit: number;
}): Promise<WidgetAnswer> {
  const { p } = args;
  const inner = `SELECT ${args.groupExpr ?? 'NULL::text'} AS g, (${args.span.from}) AS from_at, (${args.span.to}) AS to_at
                   ${args.fromClause} WHERE ${args.where}`;
  const spans = `SELECT g, to_at, EXTRACT(EPOCH FROM (to_at - from_at))::float8 AS secs
                   FROM (${inner}) sp
                  WHERE from_at IS NOT NULL AND to_at IS NOT NULL AND to_at >= from_at`;
  const reduce = statSql(args.stat, 'secs');

  const totalRes = await query<{ n: number | string | null; c: number | string }>(
    `SELECT ${reduce} AS n, COUNT(*)::int AS c FROM (${spans}) x`,
    p.values,
  );
  const total = Number(totalRes.rows[0]?.n ?? 0);
  const count = Number(totalRes.rows[0]?.c ?? 0);

  if (args.bucket) {
    const unit = p.add(args.bucket);
    const res = await query<{ v: string | null; n: number | string | null }>(
      `SELECT to_char(date_trunc(${unit}, to_at), 'YYYY-MM-DD') AS v, ${reduce} AS n
         FROM (${spans}) x GROUP BY 1 ORDER BY 1 DESC LIMIT ${args.limit}`,
      p.values,
    );
    return { total, count, other: 0, buckets: res.rows.map((r) => ({ value: r.v, n: Number(r.n ?? 0) })).reverse() };
  }

  if (!args.groupExpr) return { total, count, buckets: [], other: 0 };
  const res = await query<{ v: string | null; n: number | string | null }>(
    `SELECT g AS v, ${reduce} AS n FROM (${spans}) x GROUP BY 1`,
    p.values,
  );
  // Longest first; '' and NULL read as one "not set" bucket, as everywhere.
  const byValue = new Map<string | null, number>();
  for (const r of res.rows) {
    const v = r.v === '' ? null : r.v;
    byValue.set(v, Math.max(byValue.get(v) ?? 0, Number(r.n ?? 0)));
  }
  const all = [...byValue.entries()]
    .map(([value, n]) => ({ value, n }))
    .sort((a, b) => b.n - a.n || String(a.value ?? '').localeCompare(String(b.value ?? '')));
  // "Other" has no meaning for an average of spans, so it is not reported.
  return { total, count, buckets: all.slice(0, args.limit), other: 0 };
}

async function metricSourceWidget(
  source: Exclude<WidgetSource, 'work_orders'>,
  config: WidgetConfig,
  viewer?: ActingPrincipal,
  period?: { from?: string | null; to?: string | null },
): Promise<WidgetAnswer> {
  const model = SOURCE_MODELS[source];
  const metric: WidgetMetric = config.metric ?? 'count';
  const overTime = Boolean(config.time_field);
  const limit = Math.min(
    Math.max(config.limit ?? (overTime ? LINE_DEFAULT_LIMIT : WIDGET_DEFAULT_LIMIT), 1),
    WIDGET_MAX_LIMIT,
  );

  const whereFor = (p: Params) => {
    const where = [model.standalone ? model.standalone.live : 't.deleted_at IS NULL'];
    const scope = !viewer
      ? null
      : !model.standalone
        ? woScopeSql(viewer, p)
        : model.standalone.scope === 'vendor'
          ? vendorScopeSql(viewer, (v) => p.add(v), 'x')
          : siteAccessSql(viewer, p, model.standalone.siteColumn ?? 'x.id');
    if (scope) where.push(scope);
    if (config.source_status && config.source_status.length > 0) {
      where.push(`x.status IN (${config.source_status.map((s) => p.add(s)).join(', ')})`);
    }
    if (config.source_overdue && model.overdue) where.push(`(${model.overdue})`);
    if (period?.from) where.push(`${model.periodField} >= ${p.add(period.from)}::date`);
    if (period?.to) where.push(`${model.periodField} <= ${p.add(period.to)}::date`);
    return where.join(' AND ');
  };
  // 0073 · a span between two of the source's dates.
  if (metric === 'duration') {
    const p = new Params();
    return spanAnswer({
      p,
      fromClause: model.from,
      where: whereFor(p),
      span: sourceSpanExprs(model, config),
      groupExpr: !overTime && config.group_field ? `(${sourceField(model, config.group_field, 'field')})::text` : null,
      bucket: overTime ? (config.bucket ?? 'month') : null,
      stat: config.stat,
      limit,
    });
  }

  const aggFor = () => {
    if (metric === 'count') return 'COUNT(*)::float8';
    const expr = sourceField(model, config.value_field, 'number');
    return metric === 'sum' ? `COALESCE(SUM(${expr}), 0)::float8` : `AVG(${expr})::float8`;
  };

  const tp = new Params();
  const totalRes = await query<{ n: number | string | null }>(
    `SELECT ${aggFor()} AS n ${model.from} WHERE ${whereFor(tp)}`,
    tp.values,
  );
  const total = Number(totalRes.rows[0]?.n ?? 0);

  if (overTime) {
    const p = new Params();
    const col = sourceField(model, config.time_field, 'date');
    const bucket = config.bucket ?? 'month';
    const expr = `to_char(date_trunc(${p.add(bucket)}, ${col}::timestamptz), 'YYYY-MM-DD')`;
    const res = await query<{ v: string | null; n: number | string | null }>(
      `SELECT ${expr} AS v, ${aggFor()} AS n ${model.from}
        WHERE ${whereFor(p)} AND ${col} IS NOT NULL
        GROUP BY 1 ORDER BY 1 DESC LIMIT ${limit}`,
      p.values,
    );
    return { total, buckets: res.rows.map((r) => ({ value: r.v, n: Number(r.n ?? 0) })).reverse(), other: 0 };
  }

  if (!config.group_field) return { total, buckets: [], other: 0 };
  const p = new Params();
  const expr = `(${sourceField(model, config.group_field, 'field')})::text`;
  const res = await query<{ v: string | null; n: number | string | null }>(
    `SELECT ${expr} AS v, ${aggFor()} AS n ${model.from} WHERE ${whereFor(p)} GROUP BY 1`,
    p.values,
  );
  const all = res.rows
    .map((r) => ({ value: r.v === '' ? null : r.v, n: Number(r.n ?? 0) }))
    .sort((a, b) => b.n - a.n || String(a.value ?? '').localeCompare(String(b.value ?? '')));
  const buckets = all.slice(0, limit);
  const other = metric === 'avg' ? 0 : all.slice(limit).reduce((n, b) => n + b.n, 0);
  return { total, buckets, other };
}

/**
 * One dashboard widget's answer: a number, or a number per bucket.
 *
 * Three things this deliberately does NOT do:
 *   it does not assume the widget's field still exists — `resolveField`
 *   throws, and the route turns that into a card that says so rather than a
 *   page that fails;
 *   it does not bypass the viewer's scope — `woScopeSql` applies exactly as
 *   the list applies it, so sharing a dashboard widens which QUESTIONS people
 *   see asked, never which work orders they see;
 *   it does not add the buckets up to get the total — an average of averages
 *   is not an average, so the headline number is its own query.
 */
export async function metricWidget(
  config: WidgetConfig,
  viewer?: ActingPrincipal,
  /** 0044 · the board's period, ANDed into every card on it. */
  period?: { from?: string | null; to?: string | null },
  /** 0049 · the board's filter bar (client, store, …), ANDed into every
      work-order card. Other sources ignore it: an invoice has no trade.
      2026-12-10: several sets (the bar, a chart click), each ANDed whole. */
  page?: WoFilterSet | (WoFilterSet | null)[] | null,
  /** 2026-12-08 · how many named parts a stacked card draws
      (stackSeriesMax: every part with `stack_all`, else 8); the rest fold into Other. */
  maxSeries?: number,
): Promise<WidgetAnswer> {
  // 0049 · a card over the money records takes its own path.
  if (config.source && config.source !== 'work_orders') {
    return metricSourceWidget(config.source, config, viewer, period);
  }

  const metric: WidgetMetric = config.metric ?? 'count';
  const overTime = Boolean(config.time_field);
  const limit = Math.min(
    Math.max(config.limit ?? (overTime ? LINE_DEFAULT_LIMIT : WIDGET_DEFAULT_LIMIT), 1),
    WIDGET_MAX_LIMIT,
  );

  /** The same WHERE for both queries, rebuilt so the two share no params. */
  const whereFor = async (p: Params) => {
    const where = ['t.deleted_at IS NULL'];
    const scope = viewer ? woScopeSql(viewer, p) : null; // 0026
    if (scope) where.push(scope);
    if (config.filters) {
      const w = await compileFilters(config.filters as FilterSet, p);
      if (w) where.push(w);
    }
    for (const set of Array.isArray(page) ? page : [page]) {
      if (!set || set.rules.length === 0) continue;
      const w = await compileFilters(set as FilterSet, p);
      if (w) where.push(w);
    }
    // The board's period, on the one date every work order has. It ANDs with
    // the card's own filters rather than replacing them, so a card that asks
    // about open work still asks about open work — just inside the window.
    if (period?.from) where.push(`t.${PERIOD_FIELD} >= ${p.add(period.from)}::date`);
    if (period?.to) where.push(`t.${PERIOD_FIELD} <= ${p.add(period.to)}::date`);
    return where.join(' AND ');
  };

  // 0073 · a span between two moments on each work order.
  if (metric === 'duration') {
    const p = new Params();
    const where = await whereFor(p);
    const span = await woSpanExprs(config, p);
    return spanAnswer({
      p,
      fromClause: WO_FROM,
      where,
      span,
      groupExpr: !overTime && config.group_field ? await compileGroupExpr(config.group_field, p) : null,
      bucket: overTime ? (config.bucket ?? 'month') : null,
      stat: config.stat,
      limit,
    });
  }

  /** The reduction itself: COUNT(*), SUM(x), AVG(x), or (2026-12-10) the
      percent of rows a filter matches, or one total over another. */
  const aggOf = async (spec: AggSpec, p: Params) => {
    const m = spec.metric ?? 'count';
    if (m === 'count') return 'COUNT(*)::float8';
    if (m === 'percent') {
      const part = spec.part_filters && spec.part_filters.rules.length > 0 ? await compileFilters(spec.part_filters as FilterSet, p) : null;
      if (!part) throw new ApiError('BAD_REQUEST', 'A percent card needs the filters of the work orders it counts');
      return `(100.0 * COUNT(*) FILTER (WHERE ${part}) / NULLIF(COUNT(*), 0))::float8`;
    }
    if (!spec.value_field) {
      throw new ApiError('BAD_REQUEST', 'This card needs a field to total');
    }
    const expr = await compileNumericExpr(spec.value_field, p);
    if (m === 'sum') return `COALESCE(SUM(${expr}), 0)::float8`;
    if (m === 'avg') return `AVG(${expr})::float8`;
    if (m === 'ratio') {
      if (!spec.per_field) throw new ApiError('BAD_REQUEST', 'A ratio card needs the field to divide by');
      const den = await compileNumericExpr(spec.per_field, p);
      return `(SUM(${expr}) / NULLIF(SUM(${den}), 0) * ${spec.as_percent ? 100 : 1})::float8`;
    }
    throw new ApiError('BAD_REQUEST', 'This card measures something work orders cannot answer');
  };
  const aggFor = (p: Params) => aggOf(config, p);
  const additive = metricIsAdditive(metric);

  // The headline number, over everything that matched.
  const totalOf = async (spec: AggSpec) => {
    const tp = new Params();
    const tAgg = await aggOf(spec, tp);
    const tWhere = await whereFor(tp);
    const res = await query<{ n: number | string | null }>(`SELECT ${tAgg} AS n ${WO_FROM} WHERE ${tWhere}`, tp.values);
    return Number(res.rows[0]?.n ?? 0);
  };
  const total = await totalOf(config);

  // 2026-12-10 · a matrix: rows by one field (or a date), columns by
  // another, every row's, column's and the whole's own figure from ONE
  // query (GROUPING SETS), so an average or a percent totals correctly.
  if (config.column_field) {
    const p = new Params();
    const agg = await aggFor(p);
    const rowTime = overTime;
    const r = rowTime
      ? await compileDateTruncExpr(config.time_field as string, config.bucket ?? 'month', p)
      : `NULLIF(${await compileGroupExpr(config.group_field ?? 'status', p)}, '')`;
    const c = `NULLIF(${await compileGroupExpr(config.column_field, p)}, '')`;
    const where = await whereFor(p);
    const res = await query<{ r: string | null; c: string | null; g: number | string; n: number | string | null }>(
      `SELECT ${r} AS r, ${c} AS c, GROUPING(${r}, ${c}) AS g, ${agg} AS n
         ${WO_FROM}
        WHERE ${where}${rowTime ? ` AND ${r} IS NOT NULL` : ''}
        GROUP BY GROUPING SETS ((${r}, ${c}), (${r}), (${c}), ())`,
      p.values,
    );
    return { total, buckets: [], other: 0, matrix: foldMatrix(res.rows, { rowTime, rows: config.limit ?? MATRIX_DEFAULT_ROWS, byName: config.sort === 'name' }) };
  }

  // Columns split by a second field: one row per (column, part), folded in
  // shared so a column always adds up whatever is not drawn.
  if (config.stack_field) {
    if (!additive) throw new ApiError('BAD_REQUEST', 'Stacked columns need a count or a total');
    const p = new Params();
    const agg = await aggFor(p);
    const x = overTime
      ? await compileDateTruncExpr(config.time_field as string, config.bucket ?? 'month', p)
      : await compileGroupExpr(config.group_field ?? 'status', p);
    const s = await compileGroupExpr(config.stack_field, p);
    const where = await whereFor(p);
    const res = await query<StackRow>(
      `SELECT ${x} AS x, ${s} AS s, ${agg} AS n ${WO_FROM} WHERE ${where}${overTime ? ` AND ${x} IS NOT NULL` : ''} GROUP BY 1, 2`,
      p.values,
    );
    const { other, ...stack } = foldStack(res.rows.map((r) => ({ ...r, n: Number(r.n ?? 0) })), { limit, overTime, maxSeries });
    return { total, buckets: [], other, stack };
  }

  /** One figure per bucket for a measure: a date's buckets (newest `limit`,
      oldest first) or every value of the group field ('' and NULL as one). */
  const bucketRows = async (spec: AggSpec): Promise<WidgetBucket[]> => {
    const p = new Params();
    const agg = await aggOf(spec, p);
    if (overTime) {
      const expr = await compileDateTruncExpr(config.time_field as string, config.bucket ?? 'month', p);
      const where = await whereFor(p);
      const res = await query<{ v: string | null; n: number | string | null }>(
        `SELECT ${expr} AS v, ${agg} AS n
           ${WO_FROM}
          WHERE ${where} AND ${expr} IS NOT NULL
          GROUP BY 1
          ORDER BY 1 DESC
          LIMIT ${limit}`,
        p.values,
      );
      // Newest first out of SQL (so the limit keeps the RECENT points, not the
      // oldest), oldest first on the way out (so the line reads left to right).
      return res.rows.map((r) => ({ value: r.v, n: Number(r.n ?? 0) })).reverse();
    }
    const expr = await compileGroupExpr(config.group_field as string, p);
    const where = await whereFor(p);
    const res = await query<{ v: string | null; n: number | string | null }>(
      `SELECT ${expr} AS v, ${agg} AS n
         ${WO_FROM}
        WHERE ${where}
        GROUP BY 1`,
      p.values,
    );
    // '' and NULL read as one bucket ("not set"), as in metricBreakdown.
    // Averages, percents and ratios cannot be merged by adding; the blank and
    // empty-string buckets are the only pair that ever merges, so taking the
    // larger side is honest and never double-counts.
    const sums = metricIsAdditive(spec.metric);
    const byValue = new Map<string | null, number>();
    for (const r of res.rows) {
      const v = r.v === '' ? null : r.v;
      const n = Number(r.n ?? 0);
      byValue.set(v, sums ? (byValue.get(v) ?? 0) + n : Math.max(byValue.get(v) ?? 0, n));
    }
    return [...byValue.entries()].map(([value, n]) => ({ value, n }));
  };

  let buckets: WidgetBucket[];
  let other = 0;
  if (overTime) {
    // A line cuts by WHEN, and reads in date order — a trend sorted biggest
    // first is not a trend.
    buckets = await bucketRows(config);
  } else {
    if (!config.group_field) return { total, buckets: [], other: 0 };
    const all = (await bucketRows(config)).sort((a, b) =>
      config.sort === 'name'
        ? (a.value === null ? 1 : 0) - (b.value === null ? 1 : 0) || String(a.value ?? '').localeCompare(String(b.value ?? ''), undefined, { numeric: true })
        : b.n - a.n || String(a.value ?? '').localeCompare(String(b.value ?? '')),
    );
    buckets = all.slice(0, limit);
    // What the chart is not drawing. Meaningless for an average, so it is only
    // reported where adding up is the right thing to do.
    other = additive ? all.slice(limit).reduce((n, b) => n + b.n, 0) : 0;
  }

  // 2026-12-10 · a combo's line: the second measure over the same buckets.
  if (config.second) {
    const [total2, rows2] = await Promise.all([totalOf(config.second), bucketRows(config.second)]);
    const at = new Map(rows2.map((b) => [b.value, b.n]));
    return { total, buckets, other, total2, buckets2: buckets.map((b) => ({ value: b.value, n: at.get(b.value) ?? 0 })) };
  }

  return { total, buckets, other };
}

/** GROUPING SETS rows into a matrix. g = GROUPING(r, c): 0 a cell, 1 a row's
    total, 2 a column's total, 3 the whole. Rows biggest first (or newest
    `rows` dates, oldest first; or by name), columns biggest first. */
export function foldMatrix(
  raw: { r: string | null; c: string | null; g: number | string; n: number | string | null }[],
  opts: { rowTime: boolean; rows: number; byName?: boolean; cols?: number },
): WidgetMatrix {
  const cell = new Map<string, number>();
  const rowTotal = new Map<string | null, number>();
  const colTotal = new Map<string | null, number>();
  const k = (r: string | null, c: string | null) => JSON.stringify([r, c]);
  for (const x of raw) {
    const g = Number(x.g);
    const n = Number(x.n ?? 0);
    if (g === 0) cell.set(k(x.r, x.c), n);
    else if (g === 1) rowTotal.set(x.r, n);
    else if (g === 2) colTotal.set(x.c, n);
  }
  const byName = (a: string | null, b: string | null) =>
    (a === null ? 1 : 0) - (b === null ? 1 : 0) || String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true });
  let rows = [...rowTotal.keys()];
  if (opts.rowTime) rows = rows.sort((a, b) => String(b).localeCompare(String(a))).slice(0, opts.rows).reverse();
  else rows = rows.sort((a, b) => (opts.byName ? byName(a, b) : (rowTotal.get(b) ?? 0) - (rowTotal.get(a) ?? 0) || byName(a, b))).slice(0, opts.rows);
  const maxCols = opts.cols ?? MATRIX_MAX_COLS;
  const cols = [...colTotal.keys()]
    .sort((a, b) => (opts.byName ? byName(a, b) : (colTotal.get(b) ?? 0) - (colTotal.get(a) ?? 0) || byName(a, b)))
    .slice(0, maxCols);
  return {
    rows,
    cols,
    cells: rows.map((r) => cols.map((c) => cell.get(k(r, c)) ?? null)),
    row_totals: rows.map((r) => rowTotal.get(r) ?? 0),
    col_totals: cols.map((c) => colTotal.get(c) ?? 0),
    more_rows: Math.max(0, rowTotal.size - rows.length),
    more_cols: Math.max(0, colTotal.size - cols.length),
    row_time: opts.rowTime,
  };
}

// ── Duration between two events ──────────────────────────────────────────────

/**
 * The activity_log predicate for "this field changed (to this value)", built
 * from the row shapes woAudit.ts documents:
 *   status  → action 'status_changed', new name in after->>'status_name'
 *   routing → action 'routed',         new name in after->>'list_name'
 *   others  → action 'field_updated',  field = catalogue key, after->>'value'
 * Values compare trimmed and case-insensitively: dropdown vocabularies drift
 * in case across imports, and "checked-in" should mean "Checked-in".
 */
function eventMatch(alias: string, f: ResolvedField, value: string | null | undefined, p: Params): string {
  const parts = [`${alias}.entity_type = 'task'`];
  const want = value == null || value === '' ? null : value;
  if (f.key === 'status' || f.key === 'status_id') {
    parts.push(`${alias}.action = 'status_changed'`);
    if (want) parts.push(`lower(btrim(${alias}.after->>'status_name')) = lower(btrim(${p.add(want)}))`);
  } else if (f.key === 'home_list' || f.key === 'home_list_id') {
    parts.push(`${alias}.action = 'routed'`);
    if (want) parts.push(`lower(btrim(${alias}.after->>'list_name')) = lower(btrim(${p.add(want)}))`);
  } else {
    parts.push(`${alias}.action = 'field_updated'`);
    parts.push(`${alias}.field = ${p.add(f.key)}`);
    if (want) parts.push(`lower(btrim(coalesce(${alias}.after->>'value',''))) = lower(btrim(${p.add(want)}))`);
  }
  return parts.join(' AND ');
}

const SAMPLE_CAP = 25;

export async function metricDuration(
  from: MetricEvent,
  to: MetricEvent,
  filters: FilterSet | undefined,
  viewer?: ActingPrincipal,
): Promise<MetricDuration> {
  const fromField = await resolveField(from.field);
  const toField = await resolveField(to.field);
  const p = new Params();
  const fromSql = eventMatch('a', fromField, from.value, p);
  const toSql = eventMatch('b', toField, to.value, p);
  const where = ['t.deleted_at IS NULL'];
  const scope = viewer ? woScopeSql(viewer, p) : null; // 0026
  if (scope) where.push(scope);
  if (filters) {
    const w = await compileFilters(filters, p);
    if (w) where.push(w);
  }

  // `b.id > f.from_id` rather than a timestamp comparison: activity_log.id is a
  // monotonic identity, so two events written in the same millisecond still
  // order correctly, and the from-event can never pair with itself.
  const res = await query<{
    id: string;
    wo_number: string;
    title: string | null;
    from_at: string;
    to_at: string;
    seconds: number | string;
  }>(
    `WITH f AS (
       SELECT DISTINCT ON (a.entity_id) a.entity_id, a.id AS from_id, a.created_at AS from_at
         FROM activity_log a
        WHERE ${fromSql}
        ORDER BY a.entity_id, a.id ASC
     ),
     pair AS (
       SELECT f.entity_id, f.from_at, MIN(b.created_at) AS to_at
         FROM f
         JOIN activity_log b ON b.entity_id = f.entity_id AND b.id > f.from_id AND ${toSql}
        GROUP BY f.entity_id, f.from_at
     )
     SELECT t.id, t.wo_number, t.title,
            ${ISO('pair.from_at')} AS from_at,
            ${ISO('pair.to_at')} AS to_at,
            EXTRACT(EPOCH FROM (pair.to_at - pair.from_at))::float8 AS seconds
       FROM pair
       JOIN task t ON t.id::text = pair.entity_id
       JOIN status s ON s.id = t.status_id
       LEFT JOIN container hl ON hl.id = t.home_list_id
      WHERE ${where.join(' AND ')}
      ORDER BY pair.to_at DESC`,
    p.values,
  );

  const samples: MetricDurationSample[] = res.rows.map((r) => ({
    id: r.id,
    wo_number: r.wo_number,
    title: r.title,
    from_at: r.from_at,
    to_at: r.to_at,
    seconds: Number(r.seconds),
  }));

  const secs = samples.map((s) => s.seconds).sort((a, b) => a - b);
  const n = secs.length;
  const median =
    n === 0 ? null : n % 2 === 1 ? secs[(n - 1) / 2] : (secs[n / 2 - 1] + secs[n / 2]) / 2;

  return {
    from: { field: fromField.key, value: from.value ?? null },
    to: { field: toField.key, value: to.value ?? null },
    count: n,
    avg_seconds: n === 0 ? null : secs.reduce((a, b) => a + b, 0) / n,
    median_seconds: median,
    min_seconds: n === 0 ? null : secs[0],
    max_seconds: n === 0 ? null : secs[n - 1],
    samples: samples.slice(0, SAMPLE_CAP),
  };
}

// ── Per-work-order field times ───────────────────────────────────────────────

/** The audit rows' field names, normalised to catalogue keys so consumers can
    join against the field catalogue without knowing the log's column names. */
function catalogueKeyOf(logField: string): string {
  if (logField === 'status_id') return 'status';
  if (logField === 'home_list_id') return 'home_list';
  return logField;
}

function lastValueOf(action: string, after: Record<string, unknown> | null): string | null {
  if (!after) return null;
  const v =
    action === 'status_changed' ? after.status_name
    : action === 'routed' ? after.list_name
    : after.value;
  return v === null || v === undefined ? null : String(v);
}

export async function getFieldTimes(taskId: string): Promise<WoFieldTime[]> {
  // Two cheap queries, side by side on the pool, instead of one with window
  // functions: the latest event per field (DISTINCT ON), and count+first per
  // field.
  const [latest, spans] = await Promise.all([
    query<{ field: string; action: string; after: Record<string, unknown> | null; last_at: string }>(
      `SELECT DISTINCT ON (a.field) a.field, a.action, a.after, ${ISO('a.created_at')} AS last_at
         FROM activity_log a
        WHERE a.entity_type = 'task' AND a.entity_id = $1::text AND a.field IS NOT NULL
        ORDER BY a.field, a.id DESC`,
      [taskId],
    ),
    query<{ field: string; changes: number | string; first_at: string }>(
      `SELECT a.field, COUNT(*)::int AS changes, ${ISO('MIN(a.created_at)')} AS first_at
         FROM activity_log a
        WHERE a.entity_type = 'task' AND a.entity_id = $1::text AND a.field IS NOT NULL
        GROUP BY a.field`,
      [taskId],
    ),
  ]);

  const spanByField = new Map(spans.rows.map((r) => [r.field, r]));
  return latest.rows
    .map((r) => {
      const span = spanByField.get(r.field);
      return {
        field: catalogueKeyOf(r.field),
        changes: span ? Number(span.changes) : 1,
        first_at: span?.first_at ?? r.last_at,
        last_at: r.last_at,
        last_value: lastValueOf(r.action, r.after),
      };
    })
    .sort((a, b) => (a.last_at < b.last_at ? 1 : a.last_at > b.last_at ? -1 : 0));
}
