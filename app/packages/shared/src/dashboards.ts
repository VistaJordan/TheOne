/**
 * Dashboards (0042) — folders of dashboards, each stating which roles may
 * open it, each holding widgets over the work-order set.
 *
 * Two rules worth keeping straight:
 *
 *   sharing ≠ scope.  `shared_roles` / `shared_all` decide who may OPEN a
 *   dashboard. What it counts is still scoped per viewer (0026/0032), so two
 *   dispatchers open the same "Dispatch Center" and each sees their own book.
 *   Sharing a dashboard can never leak a work order.
 *
 *   a widget is a question, not a picture.  `kind` only says how to draw the
 *   answer; `config` says what to ask. The same config drawn as a bar or a
 *   donut is the same numbers, so changing the drawing never changes the
 *   meaning — and every widget can drill through to the list that produced it.
 */

import { easternDay } from './easternTime';
import type { WoFilterRule, WoFilterSet } from './index';
import type { WidgetStack } from './dashboardStack';
import { MAIN_DASHBOARD } from './mainDashboard';

// ── Widgets ──────────────────────────────────────────────────────────────────

export const WIDGET_KINDS = [
  'number',
  'bar',
  'stacked',
  'donut',
  'table',
  'line',
  'matrix',
  'combo',
  'gauge',
  'live',
  'narrative',
  'image',
  'link',
] as const;
export type WidgetKind = (typeof WIDGET_KINDS)[number];

export const WIDGET_KIND_LABELS: Record<WidgetKind, string> = {
  number: 'A single number',
  bar: 'Bars',
  stacked: 'Columns stacked by a second field',
  donut: 'A donut',
  table: 'A table',
  line: 'A line over time',
  matrix: 'A matrix (rows × columns, with totals)',
  combo: 'Bars with a line (two measures)',
  gauge: 'A gauge against a target',
  live: 'A live number (re-reads itself)',
  narrative: 'A block of text',
  image: 'A picture',
  link: 'A button to a page',
};

/** 0049 · the kinds that ASK something of the records. The other three are
    furniture — text, a picture, a button — and never run a query. */
export const QUERY_WIDGET_KINDS: readonly WidgetKind[] = ['number', 'bar', 'stacked', 'donut', 'table', 'line', 'matrix', 'combo', 'gauge', 'live'];
export function widgetAsksQuestion(kind: WidgetKind): boolean {
  return QUERY_WIDGET_KINDS.includes(kind);
}
/** The kinds whose answer is one figure rather than buckets. */
export function widgetIsFigure(kind: WidgetKind): boolean {
  return kind === 'number' || kind === 'gauge' || kind === 'live';
}

/** How often a live card re-reads, when the card does not say. */
export const LIVE_DEFAULT_SECONDS = 30;
export const LIVE_MIN_SECONDS = 5;

// ── Sources (0049) ───────────────────────────────────────────────────────────
//
// A card used to ask its question of the work-order set only. Invoices
// (0045), payment requests and vendor bills (0047) are records now, so a card
// may ask them instead. Each source lists the fields a card can total, cut
// by, or run along; anything else is refused on the way in so a card cannot
// name a column that is not there.

export const WIDGET_SOURCES = ['work_orders', 'invoices', 'payments', 'vendor_bills', 'vendors', 'sites', 'assets'] as const;
export type WidgetSource = (typeof WIDGET_SOURCES)[number];

export const WIDGET_SOURCE_LABELS: Record<WidgetSource, string> = {
  work_orders: 'Work orders',
  invoices: 'Client invoices',
  payments: 'Payment requests',
  vendor_bills: 'Vendor bills',
  vendors: 'Vendors and technicians',
  sites: 'Sites',
  assets: 'Assets',
};

/** What a count of this source is called. */
export const WIDGET_SOURCE_NOUNS: Record<WidgetSource, string> = {
  work_orders: 'Work orders',
  invoices: 'Invoices',
  payments: 'Payment requests',
  vendor_bills: 'Vendor bills',
  vendors: 'Vendors',
  sites: 'Sites',
  assets: 'Assets',
};

export interface SourceField {
  key: string;
  label: string;
  type: 'number' | 'text' | 'date';
}

/** The vocabulary of each non-work-order source. Work orders use the field
    catalogue (any core column or custom field), so they are not listed. */
export const SOURCE_FIELDS: Record<Exclude<WidgetSource, 'work_orders'>, SourceField[]> = {
  invoices: [
    { key: 'total', label: 'Total', type: 'number' },
    { key: 'subtotal', label: 'Subtotal', type: 'number' },
    { key: 'tax', label: 'Tax', type: 'number' },
    { key: 'status', label: 'Status', type: 'text' },
    { key: 'client', label: 'Client', type: 'text' },
    { key: 'billing_entity', label: 'Billing entity', type: 'text' },
    { key: 'created_at', label: 'Raised on', type: 'date' },
    { key: 'issued_at', label: 'Sent on', type: 'date' },
    { key: 'due_at', label: 'Due on', type: 'date' },
    { key: 'paid_at', label: 'Paid on', type: 'date' },
  ],
  payments: [
    { key: 'amount', label: 'Amount', type: 'number' },
    { key: 'status', label: 'Status', type: 'text' },
    { key: 'method', label: 'Method', type: 'text' },
    { key: 'payee', label: 'Payee', type: 'text' },
    { key: 'client', label: 'Client', type: 'text' },
    // 0057 · everything a payment can be cut by: who asked, for which
    // company, trade, state and FM, for what, and the vendor behind the payee.
    { key: 'requested_by', label: 'Dispatcher (requested by)', type: 'text' },
    { key: 'billing_entity', label: 'Company (billing entity)', type: 'text' },
    { key: 'fm', label: 'FM', type: 'text' },
    { key: 'trade', label: 'Trade', type: 'text' },
    { key: 'state', label: 'State', type: 'text' },
    { key: 'purpose', label: 'Purpose', type: 'text' },
    { key: 'wo_number', label: 'Work order', type: 'text' },
    { key: 'vendor_owner', label: 'Vendor owner', type: 'text' },
    { key: 'vendor_trade', label: 'Vendor trade', type: 'text' },
    { key: 'vendor_state', label: 'Vendor state', type: 'text' },
    { key: 'created_at', label: 'Requested on', type: 'date' },
    { key: 'approved_at', label: 'Approved on', type: 'date' },
    { key: 'paid_at', label: 'Paid on', type: 'date' },
  ],
  vendor_bills: [
    { key: 'total', label: 'Total', type: 'number' },
    { key: 'status', label: 'Status', type: 'text' },
    { key: 'vendor_name', label: 'Vendor', type: 'text' },
    { key: 'client', label: 'Client', type: 'text' },
    { key: 'received_on', label: 'Received on', type: 'date' },
    { key: 'due_on', label: 'Due on', type: 'date' },
    { key: 'paid_at', label: 'Paid on', type: 'date' },
  ],
  // 0059 · the Vendors section's own records (0057): what the VR team has
  // recruited and the technicians dispatchers work with. Not joined to a
  // work order — a card over it follows the viewer's VENDOR scope instead.
  vendors: [
    { key: 'status', label: 'Status', type: 'text' },
    { key: 'kind', label: 'Kind (VR vendor / technician)', type: 'text' },
    { key: 'primary_trade', label: 'Primary trade', type: 'text' },
    { key: 'state', label: 'State', type: 'text' },
    { key: 'city', label: 'City', type: 'text' },
    { key: 'owner', label: 'Owner', type: 'text' },
    { key: 'added_by', label: 'Added by', type: 'text' },
    { key: 'brand_source', label: 'Brand source', type: 'text' },
    { key: 'priority', label: 'Priority', type: 'text' },
    { key: 'paperwork', label: 'Paperwork', type: 'text' },
    { key: 'coverage', label: 'Coverage (nationwide / statewide / local)', type: 'text' },
    { key: 'w9_received', label: 'W-9 received', type: 'text' },
    { key: 'msa_signed', label: 'MSA signed', type: 'text' },
    { key: 'coi_received', label: 'COI received', type: 'text' },
    { key: 'coi_approved', label: 'COI approved', type: 'text' },
    { key: 'blacklisted', label: 'Blacklisted', type: 'text' },
    { key: 'on_file_flags', label: 'Flag (duplicate / missing information)', type: 'text' },
    { key: 'work_orders_count', label: 'Jobs', type: 'number' },
    { key: 'regular_hourly_rate', label: 'Regular hourly rate', type: 'number' },
    { key: 'after_hours_rate', label: 'After-hours rate', type: 'number' },
    { key: 'trip_charge', label: 'Trip charge', type: 'number' },
    { key: 'diagnostic_fee', label: 'Diagnostic fee', type: 'number' },
    { key: 'created_at', label: 'Added on', type: 'date' },
    { key: 'updated_at', label: 'Last changed on', type: 'date' },
  ],
  // 0062 · the portfolio (0060). Neither hangs on one work order; a card
  // over them follows the viewer's site list, when they have one.
  sites: [
    { key: 'client', label: 'Client', type: 'text' },
    { key: 'state', label: 'State', type: 'text' },
    { key: 'city', label: 'City', type: 'text' },
    { key: 'site_type', label: 'Site type', type: 'text' },
    { key: 'ownership', label: 'Ownership', type: 'text' },
    { key: 'managed_by', label: 'Managed by', type: 'text' },
    { key: 'billing_entity', label: 'Billing entity', type: 'text' },
    { key: 'source', label: 'Where the record came from', type: 'text' },
    { key: 'active', label: 'Active or closed', type: 'text' },
    { key: 'on_map', label: 'On the map', type: 'text' },
    { key: 'asset_count', label: 'Assets', type: 'number' },
    { key: 'open_work_orders', label: 'Open work orders', type: 'number' },
    { key: 'work_orders', label: 'Work orders', type: 'number' },
    { key: 'created_at', label: 'Added on', type: 'date' },
  ],
  assets: [
    { key: 'status', label: 'Status', type: 'text' },
    { key: 'category', label: 'Category', type: 'text' },
    { key: 'asset_type', label: 'Type', type: 'text' },
    { key: 'manufacturer', label: 'Manufacturer', type: 'text' },
    { key: 'condition', label: 'Condition', type: 'text' },
    { key: 'warranty', label: 'Warranty', type: 'text' },
    { key: 'client', label: 'Client', type: 'text' },
    { key: 'site', label: 'Site', type: 'text' },
    { key: 'state', label: 'State', type: 'text' },
    { key: 'source', label: 'Where the record came from', type: 'text' },
    { key: 'age_years', label: 'Age (years)', type: 'number' },
    { key: 'open_work_orders', label: 'Open work orders', type: 'number' },
    { key: 'work_orders', label: 'Work orders', type: 'number' },
    { key: 'install_date', label: 'Installed on', type: 'date' },
    { key: 'warranty_expires_on', label: 'Warranty ends on', type: 'date' },
    { key: 'created_at', label: 'Added on', type: 'date' },
  ],
};

/** The statuses each source may be narrowed to. */
export const SOURCE_STATUSES: Record<Exclude<WidgetSource, 'work_orders'>, string[]> = {
  invoices: ['draft', 'sent', 'paid', 'void'],
  payments: ['requested', 'approved', 'sent_to_yoda', 'paid', 'rejected'],
  vendor_bills: ['received', 'approved', 'paid', 'disputed', 'void'],
  // The six statuses 0057 ships. One added in Admin › Vendors & map still
  // shows as a slice of any "by status" card; it just cannot be ticked here.
  vendors: ['NEW', 'INTERESTED', 'READY', 'ACTIVE', 'DISQUALIFIED', 'INACTIVE'],
  // A site has no status of its own (active / closed is a field to cut by).
  sites: [],
  assets: ['in_service', 'out_of_service', 'retired'],
};

/** Where a card over this source drills through to. */
export const SOURCE_DRILL_PATH: Record<WidgetSource, string> = {
  work_orders: '/',
  invoices: '/receivables/invoicing',
  payments: '/payments',
  vendor_bills: '/payments?lane=bills',
  vendors: '/vendors',
  sites: '/sites',
  assets: '/assets',
};

// ── Page filters (0049) ──────────────────────────────────────────────────────
//
// Facilio's boards carry a filter bar (vendor, site) that narrows every card
// at once. Ours narrows on the fields a dispatcher actually reaches for; the
// values come from the field catalogue's option lists, or are typed. They
// AND into every card on the board, like the period does.

export interface PageFilterField {
  key: string;
  label: string;
}

export const PAGE_FILTER_FIELDS: readonly PageFilterField[] = [
  { key: 'client', label: 'Client' },
  { key: 'billing_entity', label: 'Billing entity' },
  { key: 'trade', label: 'Trade' },
  { key: 'fields.Store', label: 'Store' },
  { key: 'fields.Assignee', label: 'Dispatcher' },
  { key: 'fields.TL', label: 'Team Lead' },
  { key: 'fields.ATL', label: 'ATL' },
  // Elise, 2026-12-10: more ways to narrow the whole board.
  { key: 'fields.AM', label: 'AM' },
  { key: 'status', label: 'Status' },
  { key: 'priority', label: 'Priority' },
  { key: 'state', label: 'State' },
  { key: 'city', label: 'City' },
];

export interface PageFilter {
  field: string;
  /** One value, or several (Elise, 2026-12-10: "is any of", like the Work
      Orders chips). A view saved before then holds a plain string. */
  value: string | string[];
}

/** A page filter's values, trimmed, blanks dropped. */
export function pageFilterValues(f: PageFilter): string[] {
  return (Array.isArray(f.value) ? f.value : [f.value])
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter((v) => v !== '');
}

/** The filters that apply to the person looking (Elise, 2026-12-04): a saved
    value their dropdown does not offer is left out. The filters are the
    signed-in person's, so a super admin viewing as someone held to SFM brought
    their own BKR along: the box read Any and every card counted 0. A field with
    no options (typed, or not loaded yet) keeps its value. */
export function offeredPageFilters(
  filters: PageFilter[],
  optionsOf: (field: string) => readonly { value: string }[] | null | undefined,
): PageFilter[] {
  const out: PageFilter[] = [];
  for (const f of filters) {
    const options = optionsOf(f.field) ?? [];
    if (options.length === 0) {
      out.push(f);
      continue;
    }
    const kept = pageFilterValues(f).filter((v) => options.some((o) => o.value === v));
    if (kept.length > 0) out.push({ field: f.field, value: Array.isArray(f.value) ? kept : kept[0] });
  }
  return out;
}

/** The statuses that mean cancelled, when the status list has not loaded yet. */
export const CANCELLED_STATUS_FALLBACK: readonly string[] = ['Cancelled / Postponed', 'Cancelled'];

/** The board's filter bar as filter rules, ANDed into every card. With
    `withoutStatuses` (Elise, 2026-12-08: the cancelled ones, on by default)
    the cards also leave out the work orders in those statuses. */
export function pageFiltersToSet(filters: PageFilter[], withoutStatuses: readonly string[] = []): WoFilterSet | null {
  const rules: WoFilterSet['rules'] = filters.flatMap((f): WoFilterRule[] => {
    const values = pageFilterValues(f);
    if (!f.field || values.length === 0) return [];
    return [values.length === 1 ? { field: f.field, op: 'eq', value: values[0] } : { field: f.field, op: 'in', value: values }];
  });
  if (withoutStatuses.length > 0) rules.push({ field: 'status', op: 'not_in', value: [...withoutStatuses] });
  return rules.length === 0 ? null : { match: 'all', rules };
}

/** How a line buckets time. A line is the only card that does not group by a
    category — it groups by WHEN, and draws in date order rather than by size,
    because a trend read biggest-first is not a trend. */
export const TIME_BUCKETS = ['day', 'week', 'month'] as const;
export type TimeBucket = (typeof TIME_BUCKETS)[number];

export const TIME_BUCKET_LABELS: Record<TimeBucket, string> = {
  day: 'By day',
  week: 'By week',
  month: 'By month',
};

/** Most lines want more points than a bar chart wants bars. */
export const LINE_DEFAULT_LIMIT = 24;

/** How the rows are reduced to a number. */
export const WIDGET_METRICS = ['count', 'sum', 'avg', 'percent', 'ratio', 'duration'] as const;
export type WidgetMetric = (typeof WIDGET_METRICS)[number];

export const WIDGET_METRIC_LABELS: Record<WidgetMetric, string> = {
  count: 'How many work orders',
  sum: 'Total of',
  avg: 'Average of',
  percent: 'Percent of work orders that match',
  ratio: 'One total divided by another',
  duration: 'Time between two moments',
};

/** Elise, 2026-12-10 · the measures that are not a plain sum of rows: their
    buckets cannot be added up, so no "everything else" and no column totals
    by addition. */
export function metricIsAdditive(metric: WidgetMetric | undefined): boolean {
  return (metric ?? 'count') === 'count' || metric === 'sum';
}

/** The measures that only work orders can answer (they need filters or two
    fields of the catalogue). */
export const WO_ONLY_METRICS: readonly WidgetMetric[] = ['percent', 'ratio'];

/** A combo card's line: a second measure over the same rows. */
export interface SecondMeasure {
  metric: Exclude<WidgetMetric, 'duration'>;
  value_field?: string;
  per_field?: string;
  as_percent?: boolean;
  part_filters?: WoFilterSet;
  /** What the line is called in the legend. */
  label?: string;
}

/** How tall a card stands: a long card scrolls inside its frame unless it is
    told to grow (Elise, 2026-12-10). */
export const WIDGET_HEIGHTS = ['normal', 'tall', 'fit'] as const;
export type WidgetHeight = (typeof WIDGET_HEIGHTS)[number];
export const WIDGET_HEIGHT_LABELS: Record<WidgetHeight, string> = {
  normal: 'Normal (scrolls inside)',
  tall: 'Tall (scrolls inside)',
  fit: 'Show everything',
};
/** A card's height dragged by hand (Elise, 2026-12-10): pixels of its body,
    within these bounds. Set, it wins over `height`. */
export const CARD_HEIGHT_MIN = 120;
export const CARD_HEIGHT_MAX = 1600;

/** Which way is good for a figure: it colours the change against the period
    before and the alert lines. */
export const WIDGET_GOOD = ['up', 'down', 'neutral'] as const;
export type WidgetGood = (typeof WIDGET_GOOD)[number];
export const WIDGET_GOOD_LABELS: Record<WidgetGood, string> = {
  up: 'Higher is better',
  down: 'Lower is better',
  neutral: 'Neither (no colour)',
};

// ── 0073 · "time between": one span per record, reduced ──────────────────────
// Accepted → assigned, assigned → technician found, accepted → checked in,
// payment requested → approved: every one of these is the gap between two
// MOMENTS on a record. A moment is either the instant a field CHANGED (read
// from the audit trail, so it works for status, Assignee, Tech Name, the
// check-in stamps — anything the app writes), or a date field's own value.
// Per record we take the first "from" moment and the first "to" moment after
// it; the card then averages (or takes the median of) those spans, and can
// still be cut by any field or run along the month the span ended.

export interface DurationLeg {
  /** event = when the field changed (to `value`, or at all) — work orders
      only, since only they keep a change history; date = the field's own
      date value, on a work order or any other source. */
  kind: 'event' | 'date';
  /** A catalogue key (work orders) or a source field key (other sources). */
  field: string;
  /** event only: count only changes TO this value (case-insensitive). Absent
      or empty = any change of the field. */
  value?: string | null;
}

export const DURATION_STATS = ['avg', 'median'] as const;
export type DurationStat = (typeof DURATION_STATS)[number];

export const DURATION_STAT_LABELS: Record<DurationStat, string> = {
  avg: 'Average',
  median: 'Median (typical)',
};

/** A line over a "time between" card runs along WHEN THE SPAN ENDED, not a
    field of the editor's choosing; this is the time_field it stores. */
export const SPAN_END_FIELD = 'span_end';

export const WIDGET_WIDTHS = ['quarter', 'half', 'full'] as const;
export type WidgetWidth = (typeof WIDGET_WIDTHS)[number];

/** How many buckets a chart draws before the rest collapse into "other". */
export const WIDGET_DEFAULT_LIMIT = 8;
export const WIDGET_MAX_LIMIT = 50;

export interface WidgetConfig {
  metric: WidgetMetric;
  /** The numeric field summed or averaged. Required unless metric = 'count'. */
  value_field?: string;
  /** The field the rows are cut by. Required for bar / donut / table. */
  group_field?: string;
  /** A line's date field — what "over time" means for this card. Required
      for kind = 'line', and it replaces group_field rather than joining it:
      a card answers one question, cut one way. */
  time_field?: string;
  bucket?: TimeBucket;
  /** kind = 'stacked': the field each column is split by. The columns are
      time_field's buckets when it is set, else group_field's values. */
  stack_field?: string;
  /** kind = 'stacked': draw the columns' average as a dashed line. */
  average_line?: boolean;
  /** kind = 'stacked' (2026-12-08): name every part, in a taller chart, the
      first STACK_MAX_SERIES_FULL each its own colour, the rest reusing them
      (2026-12-11: no Other). Unset = the biggest 8, the rest as Other. */
  stack_all?: boolean;
  /** 0073 · metric = 'duration': the two ends of the span, and how the spans
      are reduced (average by default). */
  from?: DurationLeg;
  to?: DurationLeg;
  stat?: DurationStat;
  /** Which work orders are in scope for this widget at all. */
  filters?: WoFilterSet;
  limit?: number;
  // ── Elise, 2026-12-10 · Power BI / Excel batch ─────────────────────────────
  /** metric = 'percent': the rows that count towards the share. */
  part_filters?: WoFilterSet;
  /** metric = 'ratio': SUM(value_field) / SUM(per_field). */
  per_field?: string;
  /** metric = 'ratio': times 100 and read as a percent. */
  as_percent?: boolean;
  /** kind = 'matrix': the field its columns are (rows are group_field, or
      time_field's buckets). */
  column_field?: string;
  /** kind = 'combo': the line drawn over the bars. */
  second?: SecondMeasure;
  /** kind = 'stacked': side by side instead of on top of each other. */
  stack_mode?: 'stacked' | 'grouped';
  /** Bars, donut, table: biggest first (default) or by name. */
  sort?: 'value' | 'name';
  /** Figures: show the change against the period before. */
  compare?: boolean;
  /** Which way is good, for the colours. */
  good?: WidgetGood;
  /** Figures: red past these lines (with good = up, under `alert_below`). */
  alert_above?: number;
  alert_below?: number;
  /** How tall the card stands. */
  height?: WidgetHeight;
  /** The body's height in pixels, dragged by hand; wins over `height`. */
  height_px?: number;
  /** 0049 · which records the question is asked of. Absent = work orders. */
  source?: WidgetSource;
  /** 0049 · for a non-work-order source: only these statuses. */
  source_status?: string[];
  /** 0049 · for invoices / vendor bills: only rows past their due date and unpaid. */
  source_overdue?: boolean;
  /** 0049 · gauge: the figure the total is read against. */
  target?: number;
  /** 0049 · live: seconds between re-reads. */
  refresh_seconds?: number;
  /** 0049 · narrative: the text. Plain text with blank lines as paragraphs. */
  text?: string;
  /** 0049 · image: what to show; link: where the button goes. */
  url?: string;
  /** 0049 · link: what the button says. */
  button_label?: string;
  /** 0068 · where the card sits inside its dashboard: the tab it is on and
      the group it is drawn under. Both are plain names; a dashboard whose
      cards name no tab has no tab strip and reads exactly as before. */
  tab?: string;
  section?: string;
}

/** The name the cards with no tab are filed under, once a dashboard has tabs. */
export const DASH_DEFAULT_TAB = 'Overview';

/** A dashboard's tabs, in the order its cards first name them. Empty = the
    dashboard has no tabs (one page, as before). Cards with no tab are on
    "Overview", which comes first when it is needed. */
export function dashboardTabs(widgets: { config: { tab?: string } }[]): string[] {
  const named: string[] = [];
  let loose = false;
  for (const w of widgets) {
    const t = (w.config.tab ?? '').trim();
    if (t === '') loose = true;
    else if (!named.some((n) => n.toLowerCase() === t.toLowerCase())) named.push(t);
  }
  if (named.length === 0) return [];
  const hasOverview = named.some((n) => n.toLowerCase() === DASH_DEFAULT_TAB.toLowerCase());
  return loose && !hasOverview ? [DASH_DEFAULT_TAB, ...named] : named;
}

/** The cards of one tab, cut into groups in the order the groups first
    appear. Cards with no group come first, under no heading. */
export function widgetsByGroup<T extends { config: { tab?: string; section?: string } }>(widgets: T[], tab: string | null): { section: string | null; widgets: T[] }[] {
  const on = tab === null ? widgets : widgets.filter((w) => ((w.config.tab ?? '').trim() || DASH_DEFAULT_TAB).toLowerCase() === tab.toLowerCase());
  const out: { section: string | null; widgets: T[] }[] = [];
  for (const w of on) {
    const s = (w.config.section ?? '').trim() || null;
    const slot = out.find((g) => (g.section ?? '').toLowerCase() === (s ?? '').toLowerCase());
    if (slot) slot.widgets.push(w);
    else if (s === null) out.unshift({ section: null, widgets: [w] });
    else out.push({ section: s, widgets: [w] });
  }
  return out;
}

export interface DashboardWidget {
  id: string;
  dashboard_id: string;
  kind: WidgetKind;
  label: string;
  config: WidgetConfig;
  width: WidgetWidth;
  position: number;
}

// ── Dashboards ───────────────────────────────────────────────────────────────

export interface DashboardFolder {
  id: string;
  name: string;
  position: number;
}

export interface Dashboard {
  id: string;
  folder_id: string | null;
  folder_name: string | null;
  name: string;
  description: string | null;
  /** Set on the ones we ship; null for anything a person built. */
  system_key: string | null;
  owner: { id: string; display_name: string } | null;
  shared_roles: string[];
  shared_all: boolean;
  /** 0073 · people it is shared with one by one (a per-person override on
      `dashboard/boards/<ref>`), on top of whatever their role says. */
  shared_people: { id: string; name: string }[];
  position: number;
  /** True when the viewer may edit it (owner, or a super admin). */
  can_edit: boolean;
  widgets: DashboardWidget[];
}

export interface DashboardsResponse {
  folders: DashboardFolder[];
  items: Dashboard[];
}

/** 0073 · what the Share dialog may pick from. */
export interface DashboardShareOptions {
  /** Roles that can open the Dashboard section at all. */
  roles: { code: string; label: string }[];
  /** Active people, super admins left out (they see every dashboard). */
  people: { id: string; name: string; role_label: string | null }[];
}

/** One bucket of a widget's answer. `value` is null for the blank bucket. */
export interface WidgetBucket {
  value: string | null;
  /** The reduced number — a count, a total or an average. */
  n: number;
}

/** kind = 'matrix' (Elise, 2026-12-10): rows × columns with true totals. */
export interface WidgetMatrix {
  rows: (string | null)[];
  cols: (string | null)[];
  /** cells[row][col]; null = no rows there. */
  cells: (number | null)[][];
  /** Every row's and column's own total (its own query: right for averages
      and percents too, and counting rows and columns not drawn). */
  row_totals: number[];
  col_totals: number[];
  /** Rows and columns left off the drawing. */
  more_rows: number;
  more_cols: number;
  /** The rows are dates (time_field), read in date order. */
  row_time: boolean;
}

export interface WidgetResult {
  widget_id: string;
  /** A single number for 'number'; one per bucket otherwise. */
  total: number;
  buckets: WidgetBucket[];
  /** Rows in buckets past `limit`, already reduced. */
  other: number;
  /** kind = 'stacked': the columns and what each is made of. */
  stack?: WidgetStack;
  /** Set when the widget cannot be answered — a field that no longer exists,
      say. The card says so instead of the page failing. */
  error?: string;
  /** 0073 · metric = 'duration': how many records had a complete span. */
  count?: number;
  /** compare: the same figure over the period before (null = none). */
  previous?: number | null;
  /** kind = 'matrix'. */
  matrix?: WidgetMatrix;
  /** kind = 'combo': the line, one figure per bucket, and its total. */
  buckets2?: WidgetBucket[];
  total2?: number;
}

/** How a widget's numbers are worded, for the drill-through link's title. */
/** A field key as words: "fields.34. Cost" reads "cost", "nte" reads "nte". */
function fieldWords(key: string | undefined): string | undefined {
  if (!key) return undefined;
  return key.replace(/^fields\./, '').replace(/^\d+\.\s*/, '').replace(/[_🔴]/gu, ' ').trim().toLowerCase() || undefined;
}

export function widgetSubtitle(config: WidgetConfig, fieldLabel?: string): string {
  if (config.metric === 'count') return WIDGET_SOURCE_NOUNS[config.source ?? 'work_orders'];
  if (config.metric === 'duration') return config.stat === 'median' ? 'Median time between' : 'Average time between';
  // 2026-12-10 · a share and a ratio name what they are.
  if (config.metric === 'percent') return 'Share of work orders';
  // A card over another source names its field by the source's own label.
  const src = config.source && config.source !== 'work_orders' ? SOURCE_FIELDS[config.source] : undefined;
  const own = src?.find((f) => f.key === config.value_field)?.label.toLowerCase();
  const what = fieldLabel ?? own ?? config.value_field ?? 'value';
  if (config.metric === 'ratio') return `${fieldLabel ?? own ?? fieldWords(config.value_field) ?? 'value'} per ${fieldWords(config.per_field) ?? 'value'}`;
  return config.metric === 'sum' ? `Total ${what}` : `Average ${what}`;
}

// ── The dashboards we ship ───────────────────────────────────────────────────
//
// Upserted by ensureSystemDashboards() on the first read, keyed by
// system_key, so a seeded laptop and production get them the same way and
// neither the migration nor seed.ts carries a copy. An admin may rename,
// reshare or re-widget them afterwards: the upsert only INSERTS what is
// missing, it never overwrites what someone has changed.
//
// Every widget below is answerable with the data that exists today. Vendor,
// site and invoice cards are deliberately absent until those modules land —
// a dashboard with blanks on it reads as broken.

export interface PrebuiltWidget {
  kind: WidgetKind;
  label: string;
  width: WidgetWidth;
  config: WidgetConfig;
}

export interface PrebuiltDashboard {
  key: string;
  name: string;
  description: string;
  folder: string;
  /** Empty + shared_all true = everyone who can see dashboards at all. */
  shared_all: boolean;
  shared_roles: string[];
  widgets: PrebuiltWidget[];
}

const OPEN_WORK: WoFilterSet = {
  match: 'all',
  rules: [{ field: 'status_group', op: 'in', value: ['open', 'active'] }],
};

/** Elise, 2026-12-09 · the Sales board counts work orders received, never
    the cancelled ones (Cancelled / Postponed is the one status in the closed
    group). */
export const SALES_RECEIVED: WoFilterSet = {
  match: 'all',
  rules: [{ field: 'status_group', op: 'not_in', value: ['closed'] }],
};

/** The Sales board's cards; migration 0224 writes the same list. Per day and
    per month, each column split by client (every client named, `stack_all`). */
export const SALES_WIDGETS: PrebuiltWidget[] = [
  { kind: 'number', label: 'Work orders received', width: 'quarter', config: { metric: 'count', filters: SALES_RECEIVED } },
  { kind: 'stacked', label: 'Received per day, by client', width: 'full', config: { metric: 'count', time_field: 'date_received', bucket: 'day', stack_field: 'client', stack_all: true, average_line: true, filters: SALES_RECEIVED, limit: 31 } },
  { kind: 'stacked', label: 'Received per month, by client', width: 'full', config: { metric: 'count', time_field: 'date_received', bucket: 'month', stack_field: 'client', stack_all: true, average_line: true, filters: SALES_RECEIVED, limit: 12 } },
  { kind: 'bar', label: 'Received by client', width: 'full', config: { metric: 'count', group_field: 'client', filters: SALES_RECEIVED, limit: 30 } },
];

export const PREBUILT_DASHBOARDS: readonly PrebuiltDashboard[] = [
  MAIN_DASHBOARD,
  {
    key: 'dispatch-center',
    name: 'Dispatch Center',
    description: 'What is on the floor right now, and what is about to go wrong.',
    folder: 'Operations',
    shared_all: true,
    shared_roles: [],
    widgets: [
      {
        kind: 'number',
        label: 'Open work orders',
        width: 'quarter',
        config: { metric: 'count', filters: OPEN_WORK },
      },
      {
        kind: 'number',
        label: 'Emergencies',
        width: 'quarter',
        config: {
          metric: 'count',
          filters: {
            match: 'all',
            rules: [
              // The flag is a checkbox field (0034), so the operator is the
              // boolean one — `eq true` is not in a checkbox's vocabulary.
              { field: 'fields.Emergency', op: 'is_true' },
              { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' },
            ],
          },
        },
      },
      {
        kind: 'number',
        label: 'Escalated',
        width: 'quarter',
        config: {
          metric: 'count',
          filters: {
            match: 'all',
            rules: [
              { field: 'fields.Escalated', op: 'is_true' },
              { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' },
            ],
          },
        },
      },
      {
        kind: 'number',
        label: 'Nobody assigned',
        width: 'quarter',
        config: {
          metric: 'count',
          filters: {
            match: 'all',
            rules: [
              { field: 'fields.Assignee', op: 'is_not_set' },
              { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' },
            ],
          },
        },
      },
      {
        kind: 'bar',
        label: 'Open work by trade',
        width: 'half',
        config: { metric: 'count', group_field: 'trade', filters: OPEN_WORK, limit: 10 },
      },
      {
        kind: 'donut',
        label: 'Where the work sits',
        width: 'half',
        config: { metric: 'count', group_field: 'status', filters: OPEN_WORK, limit: 8 },
      },
      {
        kind: 'bar',
        label: 'Open work by client',
        width: 'half',
        config: { metric: 'count', group_field: 'client', filters: OPEN_WORK, limit: 10 },
      },
      {
        kind: 'table',
        label: 'Open work by dispatcher',
        width: 'half',
        config: { metric: 'count', group_field: 'fields.Assignee', filters: OPEN_WORK, limit: 12 },
      },
      {
        // 0044 · the one card that answers "and is it getting worse". Every
        // work order, not just the open ones: a trend of what is still open
        // says more about today than about the months it runs across.
        kind: 'line',
        label: 'Work orders received',
        width: 'full',
        config: { metric: 'count', time_field: 'date_received', bucket: 'month', limit: 18 },
      },
    ],
  },
  {
    key: 'bottlenecks',
    name: 'Approvals & bottlenecks',
    description: 'What is waiting on a person, and how long it has been waiting.',
    folder: 'Operations',
    shared_all: true,
    shared_roles: [],
    widgets: [
      {
        kind: 'number',
        label: 'Nobody assigned',
        width: 'quarter',
        config: {
          metric: 'count',
          filters: {
            match: 'all',
            rules: [
              { field: 'fields.Assignee', op: 'is_not_set' },
              { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' },
            ],
          },
        },
      },
      {
        kind: 'number',
        label: 'Quote clock running',
        width: 'quarter',
        config: {
          metric: 'count',
          filters: {
            match: 'all',
            rules: [
              // The quote clock only carries a date while one is owed (0030),
              // so "is set" IS the queue.
              { field: 'fields.Quote Due Date', op: 'is_set' },
              { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' },
            ],
          },
        },
      },
      {
        kind: 'bar',
        label: 'Open work by phase',
        width: 'half',
        config: { metric: 'count', group_field: 'status_group', filters: OPEN_WORK },
      },
      {
        kind: 'table',
        label: 'Open work by account manager',
        width: 'half',
        config: { metric: 'count', group_field: 'fields.AM', filters: OPEN_WORK, limit: 12 },
      },
      {
        kind: 'bar',
        label: 'Open work by problem type',
        width: 'half',
        config: { metric: 'count', group_field: 'fields.Problem Type', filters: OPEN_WORK, limit: 10 },
      },
    ],
  },
  {
    key: 'money',
    name: 'Money',
    description: 'What the work is worth, what it cost, and what is still owed.',
    folder: 'Finance',
    shared_all: false,
    shared_roles: ['admin', 'am', 'tl'],
    widgets: [
      {
        kind: 'number',
        label: 'Client NTE on open work',
        width: 'quarter',
        config: { metric: 'sum', value_field: 'nte', filters: OPEN_WORK },
      },
      {
        kind: 'number',
        label: 'Cost on open work',
        width: 'quarter',
        config: { metric: 'sum', value_field: 'fields.34. Cost', filters: OPEN_WORK },
      },
      {
        kind: 'number',
        label: 'Average NTE',
        width: 'quarter',
        config: { metric: 'avg', value_field: 'nte', filters: OPEN_WORK },
      },
      {
        kind: 'number',
        label: 'Total invoiced',
        width: 'quarter',
        config: { metric: 'sum', value_field: 'fields.Total Invoiced' },
      },
      {
        kind: 'bar',
        label: 'Cost by trade',
        width: 'half',
        config: { metric: 'sum', value_field: 'fields.34. Cost', group_field: 'trade', limit: 10 },
      },
      {
        kind: 'bar',
        label: 'Cost by billing entity',
        width: 'half',
        config: { metric: 'sum', value_field: 'fields.34. Cost', group_field: 'billing_entity', limit: 10 },
      },
      {
        kind: 'table',
        label: 'Profit by client',
        width: 'full',
        config: { metric: 'sum', value_field: 'fields.Profit', group_field: 'client', limit: 15 },
      },
    ],
  },
  {
    // 0049 · built from the money records that exist now: invoices (0045),
    // payment requests, vendor bills (0047). Every card names its source.
    key: 'accounting',
    name: 'Accounting',
    description: 'Cash in and cash out: what is billed, what is owed to us, what we owe.',
    folder: 'Finance',
    shared_all: false,
    shared_roles: ['admin', 'ar', 'ap', 'tl', 'am'],
    widgets: [
      {
        kind: 'number',
        label: 'Outstanding (sent, unpaid)',
        width: 'quarter',
        config: { metric: 'sum', value_field: 'total', source: 'invoices', source_status: ['sent'] },
      },
      {
        kind: 'number',
        label: 'Overdue',
        width: 'quarter',
        config: {
          metric: 'sum',
          value_field: 'total',
          source: 'invoices',
          source_status: ['sent'],
          source_overdue: true,
        },
      },
      {
        kind: 'number',
        label: 'Payments awaiting approval',
        width: 'quarter',
        config: { metric: 'sum', value_field: 'amount', source: 'payments', source_status: ['requested'] },
      },
      {
        kind: 'number',
        label: 'Vendor bills on file, unpaid',
        width: 'quarter',
        config: {
          metric: 'sum',
          value_field: 'total',
          source: 'vendor_bills',
          source_status: ['received', 'approved', 'disputed'],
        },
      },
      {
        kind: 'donut',
        label: 'Invoices by status',
        width: 'half',
        config: { metric: 'sum', value_field: 'total', group_field: 'status', source: 'invoices' },
      },
      {
        kind: 'bar',
        label: 'Billed by client',
        width: 'half',
        config: {
          metric: 'sum',
          value_field: 'total',
          group_field: 'client',
          source: 'invoices',
          source_status: ['sent', 'paid'],
          limit: 10,
        },
      },
      {
        kind: 'line',
        label: 'Invoiced per month',
        width: 'half',
        config: {
          metric: 'sum',
          value_field: 'total',
          source: 'invoices',
          source_status: ['sent', 'paid'],
          time_field: 'issued_at',
          bucket: 'month',
          limit: 12,
        },
      },
      {
        kind: 'bar',
        label: 'Paid to vendors, by vendor',
        width: 'half',
        config: {
          metric: 'sum',
          value_field: 'total',
          group_field: 'vendor_name',
          source: 'vendor_bills',
          source_status: ['paid'],
          limit: 10,
        },
      },
      {
        kind: 'narrative',
        label: 'How to read this board',
        width: 'full',
        config: {
          metric: 'count',
          text:
            'Outstanding is every invoice that has been sent and not yet paid; Overdue is the part of it past its due date. Payments awaiting approval is money technicians have asked for and a manager has not yet decided on. Each card opens the queue behind it.',
        },
      },
    ],
  },
  {
    // 0057 · the Payments dashboard: every technician / vendor payment
    // request raised in OBI, cut the ways the old payments dashboard cut
    // the Teams chat — by vendor, company, client, dispatcher — plus trade,
    // state, method and status. It starts empty and fills as payments are
    // requested here; every card can be edited and more can be added.
    key: 'payments',
    name: 'Payments',
    description: 'Technician and vendor payments: what was asked for, approved and paid, and to whom.',
    folder: 'Finance',
    shared_all: false,
    shared_roles: ['admin', 'ap', 'tl', 'am'],
    widgets: [
      {
        kind: 'number',
        label: 'Paid',
        width: 'quarter',
        config: { metric: 'sum', value_field: 'amount', source: 'payments', source_status: ['paid'] },
      },
      {
        kind: 'number',
        label: 'Approved, not yet paid',
        width: 'quarter',
        config: { metric: 'sum', value_field: 'amount', source: 'payments', source_status: ['approved', 'sent_to_yoda'] },
      },
      {
        kind: 'number',
        label: 'Awaiting approval',
        width: 'quarter',
        config: { metric: 'sum', value_field: 'amount', source: 'payments', source_status: ['requested'] },
      },
      {
        kind: 'number',
        label: 'Average payment',
        width: 'quarter',
        config: { metric: 'avg', value_field: 'amount', source: 'payments', source_status: ['approved', 'sent_to_yoda', 'paid'] },
      },
      {
        kind: 'line',
        label: 'Requested per month',
        width: 'half',
        config: { metric: 'sum', value_field: 'amount', source: 'payments', time_field: 'created_at', bucket: 'month', limit: 12 },
      },
      {
        kind: 'donut',
        label: 'Requests by status',
        width: 'half',
        config: { metric: 'count', group_field: 'status', source: 'payments' },
      },
      {
        kind: 'bar',
        label: 'Top vendors by amount',
        width: 'half',
        config: { metric: 'sum', value_field: 'amount', group_field: 'payee', source: 'payments', source_status: ['approved', 'sent_to_yoda', 'paid'], limit: 10 },
      },
      {
        kind: 'bar',
        label: 'Top vendors by number of payments',
        width: 'half',
        config: { metric: 'count', group_field: 'payee', source: 'payments', source_status: ['approved', 'sent_to_yoda', 'paid'], limit: 10 },
      },
      {
        kind: 'bar',
        label: 'By dispatcher',
        width: 'half',
        config: { metric: 'sum', value_field: 'amount', group_field: 'requested_by', source: 'payments', limit: 12 },
      },
      {
        kind: 'bar',
        label: 'By client',
        width: 'half',
        config: { metric: 'sum', value_field: 'amount', group_field: 'client', source: 'payments', limit: 12 },
      },
      {
        kind: 'donut',
        label: 'By company',
        width: 'half',
        config: { metric: 'sum', value_field: 'amount', group_field: 'billing_entity', source: 'payments' },
      },
      {
        kind: 'donut',
        label: 'By method',
        width: 'half',
        config: { metric: 'sum', value_field: 'amount', group_field: 'method', source: 'payments' },
      },
      {
        kind: 'donut',
        label: 'By trade',
        width: 'half',
        config: { metric: 'sum', value_field: 'amount', group_field: 'trade', source: 'payments' },
      },
      {
        kind: 'bar',
        label: 'By state',
        width: 'half',
        config: { metric: 'sum', value_field: 'amount', group_field: 'state', source: 'payments', limit: 15 },
      },
      {
        kind: 'table',
        label: 'Average paid per vendor',
        width: 'half',
        config: { metric: 'avg', value_field: 'amount', group_field: 'payee', source: 'payments', source_status: ['approved', 'sent_to_yoda', 'paid'], limit: 15 },
      },
      {
        kind: 'narrative',
        label: 'How to read this board',
        width: 'full',
        config: {
          metric: 'count',
          text:
            'Every payment request raised on a work order in OBI. Paid is money that has gone out; Approved, not yet paid is decided and waiting on the payment run; Awaiting approval is what a manager still has to decide. Add a card to cut payments any other way — by FM, purpose, vendor owner, vendor state — from the card editor.',
        },
      },
    ],
  },
  {
    // 0062 · the portfolio: sites and the assets standing in them (0060).
    key: 'portfolio',
    name: 'Sites & assets',
    description: 'The portfolio: how many sites and where, and the equipment in them — its condition and its warranties.',
    folder: 'Operations',
    shared_all: false,
    shared_roles: ['admin', 'tl', 'atl', 'am', 'senior_om'],
    widgets: [
      { kind: 'number', label: 'Sites', width: 'quarter', config: { metric: 'count', source: 'sites' } },
      { kind: 'number', label: 'Assets', width: 'quarter', config: { metric: 'count', source: 'assets' } },
      { kind: 'number', label: 'Assets out of service', width: 'quarter', config: { metric: 'count', source: 'assets', source_status: ['out_of_service'] } },
      { kind: 'number', label: 'Open work orders at sites', width: 'quarter', config: { metric: 'sum', value_field: 'open_work_orders', source: 'sites' } },
      { kind: 'bar', label: 'Sites by client', width: 'half', config: { metric: 'count', group_field: 'client', source: 'sites', limit: 15 } },
      { kind: 'bar', label: 'Sites by state', width: 'half', config: { metric: 'count', group_field: 'state', source: 'sites', limit: 20 } },
      { kind: 'donut', label: 'Sites by type', width: 'half', config: { metric: 'count', group_field: 'site_type', source: 'sites' } },
      { kind: 'table', label: 'Open work orders by client', width: 'half', config: { metric: 'sum', value_field: 'open_work_orders', group_field: 'client', source: 'sites', limit: 15 } },
      { kind: 'donut', label: 'Asset condition', width: 'half', config: { metric: 'count', group_field: 'condition', source: 'assets' } },
      { kind: 'donut', label: 'Warranty', width: 'half', config: { metric: 'count', group_field: 'warranty', source: 'assets' } },
      { kind: 'bar', label: 'Assets by category', width: 'half', config: { metric: 'count', group_field: 'category', source: 'assets', limit: 15 } },
      { kind: 'bar', label: 'Assets by client', width: 'half', config: { metric: 'count', group_field: 'client', source: 'assets', limit: 15 } },
      { kind: 'table', label: 'Work orders by asset category', width: 'half', config: { metric: 'sum', value_field: 'work_orders', group_field: 'category', source: 'assets', limit: 15 } },
      { kind: 'table', label: 'Average age by category (years)', width: 'half', config: { metric: 'avg', value_field: 'age_years', group_field: 'category', source: 'assets', limit: 15 } },
      { kind: 'line', label: 'Warranties ending, by month', width: 'full', config: { metric: 'count', source: 'assets', time_field: 'warranty_expires_on', bucket: 'month', limit: 18 } },
    ],
  },
  {
    // 0059 · the vendor network, over the Vendors section's own records.
    key: 'vendors',
    name: 'Vendors',
    description: 'The vendor network: how many, where, which trades, who owns them and where the paperwork stands.',
    folder: 'Operations',
    shared_all: false,
    shared_roles: ['admin', 'vr_officer', 'tl', 'atl', 'am'],
    widgets: [
      { kind: 'number', label: 'Vendors and technicians', width: 'quarter', config: { metric: 'count', source: 'vendors' } },
      { kind: 'number', label: 'Active', width: 'quarter', config: { metric: 'count', source: 'vendors', source_status: ['ACTIVE'] } },
      { kind: 'number', label: 'In the pipeline', width: 'quarter', config: { metric: 'count', source: 'vendors', source_status: ['NEW', 'INTERESTED', 'READY'] } },
      { kind: 'number', label: 'Average hourly rate', width: 'quarter', config: { metric: 'avg', value_field: 'regular_hourly_rate', source: 'vendors' } },
      { kind: 'donut', label: 'By status', width: 'half', config: { metric: 'count', group_field: 'status', source: 'vendors' } },
      { kind: 'donut', label: 'Paperwork', width: 'half', config: { metric: 'count', group_field: 'paperwork', source: 'vendors' } },
      { kind: 'bar', label: 'By trade', width: 'half', config: { metric: 'count', group_field: 'primary_trade', source: 'vendors', limit: 15 } },
      { kind: 'bar', label: 'By state', width: 'half', config: { metric: 'count', group_field: 'state', source: 'vendors', limit: 20 } },
      { kind: 'line', label: 'Added per month', width: 'full', config: { metric: 'count', source: 'vendors', time_field: 'created_at', bucket: 'month', limit: 12 } },
      { kind: 'bar', label: 'By owner', width: 'half', config: { metric: 'count', group_field: 'owner', source: 'vendors', limit: 12 } },
      { kind: 'bar', label: 'Added by', width: 'half', config: { metric: 'count', group_field: 'added_by', source: 'vendors', limit: 12 } },
      { kind: 'donut', label: 'Coverage', width: 'half', config: { metric: 'count', group_field: 'coverage', source: 'vendors' } },
      { kind: 'donut', label: 'VR vendors and technicians', width: 'half', config: { metric: 'count', group_field: 'kind', source: 'vendors' } },
      { kind: 'table', label: 'Jobs by trade', width: 'half', config: { metric: 'sum', value_field: 'work_orders_count', group_field: 'primary_trade', source: 'vendors', limit: 15 } },
      { kind: 'table', label: 'Average hourly rate by trade', width: 'half', config: { metric: 'avg', value_field: 'regular_hourly_rate', group_field: 'primary_trade', source: 'vendors', limit: 15 } },
    ],
  },
  {
    // 0049 · service levels, on the SLA Due Date the intake gate stamps
    // (0037). "today" is resolved by the API on the day the card is read.
    key: 'service-levels',
    name: 'Service levels',
    description: 'Which work orders are past, at, or near their SLA.',
    folder: 'Operations',
    shared_all: true,
    shared_roles: [],
    widgets: [
      {
        kind: 'number',
        label: 'Past SLA',
        width: 'quarter',
        config: {
          metric: 'count',
          filters: {
            match: 'all',
            rules: [
              { field: 'fields.SLA Due Date', op: 'lt', value: 'today' },
              { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' },
            ],
          },
        },
      },
      {
        kind: 'number',
        label: 'SLA due today',
        width: 'quarter',
        config: {
          metric: 'count',
          filters: {
            match: 'all',
            rules: [
              { field: 'fields.SLA Due Date', op: 'gte', value: 'today' },
              { field: 'fields.SLA Due Date', op: 'lt', value: 'today+1', join: 'and' },
              { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' },
            ],
          },
        },
      },
      {
        kind: 'number',
        label: 'SLA due within 7 days',
        width: 'quarter',
        config: {
          metric: 'count',
          filters: {
            match: 'all',
            rules: [
              { field: 'fields.SLA Due Date', op: 'gte', value: 'today' },
              { field: 'fields.SLA Due Date', op: 'lt', value: 'today+7', join: 'and' },
              { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' },
            ],
          },
        },
      },
      {
        kind: 'gauge',
        label: 'Open work inside SLA',
        width: 'quarter',
        config: {
          metric: 'count',
          // Read against the open total: the gauge's target is filled in by
          // the board from the "Open work orders" figure when none is set.
          filters: {
            match: 'all',
            rules: [
              { field: 'fields.SLA Due Date', op: 'gte', value: 'today' },
              { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' },
            ],
          },
        },
      },
      {
        kind: 'bar',
        label: 'Past SLA by client',
        width: 'half',
        config: {
          metric: 'count',
          group_field: 'client',
          filters: {
            match: 'all',
            rules: [
              { field: 'fields.SLA Due Date', op: 'lt', value: 'today' },
              { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' },
            ],
          },
          limit: 10,
        },
      },
      {
        kind: 'table',
        label: 'Past SLA by dispatcher',
        width: 'half',
        config: {
          metric: 'count',
          group_field: 'fields.Assignee',
          filters: {
            match: 'all',
            rules: [
              { field: 'fields.SLA Due Date', op: 'lt', value: 'today' },
              { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' },
            ],
          },
          limit: 12,
        },
      },
      {
        kind: 'line',
        label: 'SLA deadlines by week',
        width: 'full',
        config: { metric: 'count', time_field: 'fields.SLA Due Date', bucket: 'week', filters: OPEN_WORK, limit: 16 },
      },
    ],
  },
  // ── 0068 · five more boards, each laid out in tabs and groups ─────────────
  {
    key: 'maintenance-supervisor',
    name: 'Maintenance Supervisor',
    description: 'The day of a supervisor: what is open, what is late, who carries it and where it keeps breaking.',
    folder: 'Operations',
    shared_all: false,
    shared_roles: ['admin', 'tl', 'atl', 'am', 'senior_om'],
    widgets: [
      { kind: 'number', label: 'Open work orders', width: 'quarter', config: { metric: 'count', filters: OPEN_WORK, tab: 'Today', section: 'Right now' } },
      { kind: 'number', label: 'Emergencies', width: 'quarter', config: { metric: 'count', tab: 'Today', section: 'Right now', filters: { match: 'all', rules: [{ field: 'fields.Emergency', op: 'is_true' }, { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' }] } } },
      { kind: 'number', label: 'Escalated', width: 'quarter', config: { metric: 'count', tab: 'Today', section: 'Right now', filters: { match: 'all', rules: [{ field: 'fields.Escalated', op: 'is_true' }, { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' }] } } },
      { kind: 'number', label: 'Past SLA', width: 'quarter', config: { metric: 'count', tab: 'Today', section: 'Right now', filters: { match: 'all', rules: [{ field: 'fields.SLA Due Date', op: 'lt', value: 'today' }, { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' }] } } },
      { kind: 'bar', label: 'Open work by status', width: 'half', config: { metric: 'count', group_field: 'status', filters: OPEN_WORK, limit: 15, tab: 'Today', section: 'Where it stands' } },
      { kind: 'bar', label: 'Open work by trade', width: 'half', config: { metric: 'count', group_field: 'trade', filters: OPEN_WORK, limit: 12, tab: 'Today', section: 'Where it stands' } },
      { kind: 'bar', label: 'Open work by dispatcher', width: 'half', config: { metric: 'count', group_field: 'fields.Assignee', filters: OPEN_WORK, limit: 20, tab: 'Team', section: 'Workload' } },
      { kind: 'table', label: 'NTE carried by dispatcher', width: 'half', config: { metric: 'sum', value_field: 'nte', group_field: 'fields.Assignee', filters: OPEN_WORK, limit: 20, tab: 'Team', section: 'Workload' } },
      { kind: 'bar', label: 'Past SLA by dispatcher', width: 'half', config: { metric: 'count', group_field: 'fields.Assignee', limit: 20, tab: 'Team', section: 'Falling behind', filters: { match: 'all', rules: [{ field: 'fields.SLA Due Date', op: 'lt', value: 'today' }, { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' }] } } },
      { kind: 'bar', label: 'Emergencies by dispatcher', width: 'half', config: { metric: 'count', group_field: 'fields.Assignee', limit: 20, tab: 'Team', section: 'Falling behind', filters: { match: 'all', rules: [{ field: 'fields.Emergency', op: 'is_true' }, { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' }] } } },
      { kind: 'line', label: 'Work orders received, by week', width: 'full', config: { metric: 'count', time_field: 'date_received', bucket: 'week', limit: 16, tab: 'Trends' } },
      { kind: 'bar', label: 'By problem type', width: 'half', config: { metric: 'count', group_field: 'fields.Problem Type', limit: 12, tab: 'Trends' } },
      { kind: 'bar', label: 'By client', width: 'half', config: { metric: 'count', group_field: 'client', limit: 12, tab: 'Trends' } },
      { kind: 'bar', label: 'Assets by condition', width: 'half', config: { metric: 'count', group_field: 'condition', source: 'assets', tab: 'Equipment' } },
      { kind: 'table', label: 'Work orders by asset category', width: 'half', config: { metric: 'sum', value_field: 'work_orders', group_field: 'category', source: 'assets', limit: 15, tab: 'Equipment' } },
    ],
  },
  {
    key: 'vendor-performance',
    name: 'Vendor Performance',
    description: 'The vendor network at work: who is ready, what they bill, and where bills are stuck. Per-vendor SLA and recalls are on Vendors › Performance.',
    folder: 'Operations',
    shared_all: false,
    shared_roles: ['admin', 'vr_officer', 'tl', 'atl', 'am'],
    widgets: [
      { kind: 'number', label: 'Active vendors', width: 'quarter', config: { metric: 'count', source: 'vendors', source_status: ['ACTIVE'], tab: 'Network' } },
      { kind: 'number', label: 'In the pipeline', width: 'quarter', config: { metric: 'count', source: 'vendors', source_status: ['NEW', 'INTERESTED', 'READY'], tab: 'Network' } },
      { kind: 'number', label: 'Jobs done', width: 'quarter', config: { metric: 'sum', value_field: 'work_orders_count', source: 'vendors', tab: 'Network' } },
      { kind: 'number', label: 'Average hourly rate', width: 'quarter', config: { metric: 'avg', value_field: 'regular_hourly_rate', source: 'vendors', tab: 'Network' } },
      { kind: 'table', label: 'Jobs by trade', width: 'half', config: { metric: 'sum', value_field: 'work_orders_count', group_field: 'primary_trade', source: 'vendors', limit: 15, tab: 'Network', section: 'Who does the work' } },
      { kind: 'bar', label: 'Vendors by state', width: 'half', config: { metric: 'count', group_field: 'state', source: 'vendors', limit: 20, tab: 'Network', section: 'Who does the work' } },
      { kind: 'donut', label: 'Paperwork', width: 'half', config: { metric: 'count', group_field: 'paperwork', source: 'vendors', tab: 'Compliance' } },
      { kind: 'donut', label: 'COI approved', width: 'half', config: { metric: 'count', group_field: 'coi_approved', source: 'vendors', tab: 'Compliance' } },
      { kind: 'donut', label: 'Blacklisted', width: 'half', config: { metric: 'count', group_field: 'blacklisted', source: 'vendors', tab: 'Compliance' } },
      { kind: 'bar', label: 'Compliance by owner', width: 'half', config: { metric: 'count', group_field: 'owner', source: 'vendors', limit: 12, tab: 'Compliance' } },
      { kind: 'number', label: 'Bills waiting', width: 'quarter', config: { metric: 'sum', value_field: 'total', source: 'vendor_bills', source_status: ['received'], tab: 'Billing' } },
      { kind: 'number', label: 'Bills disputed', width: 'quarter', config: { metric: 'count', source: 'vendor_bills', source_status: ['disputed'], tab: 'Billing' } },
      { kind: 'number', label: 'Bills past due', width: 'quarter', config: { metric: 'sum', value_field: 'total', source: 'vendor_bills', source_overdue: true, tab: 'Billing' } },
      { kind: 'number', label: 'Paid', width: 'quarter', config: { metric: 'sum', value_field: 'total', source: 'vendor_bills', source_status: ['paid'], tab: 'Billing' } },
      { kind: 'table', label: 'Billed by vendor', width: 'half', config: { metric: 'sum', value_field: 'total', group_field: 'vendor_name', source: 'vendor_bills', limit: 15, tab: 'Billing' } },
      { kind: 'line', label: 'Bills received, by month', width: 'half', config: { metric: 'sum', value_field: 'total', source: 'vendor_bills', time_field: 'received_on', bucket: 'month', limit: 12, tab: 'Billing' } },
    ],
  },
  {
    key: 'technician',
    name: 'Technician',
    description: 'The technicians on the jobs: who is out, how much they carry, and what they are paid.',
    folder: 'Operations',
    shared_all: false,
    shared_roles: ['admin', 'tl', 'atl', 'am', 'senior_om', 'vr_officer'],
    widgets: [
      { kind: 'bar', label: 'Open work orders by technician', width: 'half', config: { metric: 'count', group_field: 'fields.Tech Name', filters: OPEN_WORK, limit: 20, tab: 'Jobs' } },
      { kind: 'bar', label: 'All work orders by technician', width: 'half', config: { metric: 'count', group_field: 'fields.Tech Name', limit: 20, tab: 'Jobs' } },
      { kind: 'bar', label: 'Check-in status of open work', width: 'half', config: { metric: 'count', group_field: 'fields.18. Check-in/out Status', filters: OPEN_WORK, tab: 'Jobs' } },
      { kind: 'donut', label: 'Visit type of open work', width: 'half', config: { metric: 'count', group_field: 'fields.Visit Type', filters: OPEN_WORK, tab: 'Jobs' } },
      { kind: 'number', label: 'Technicians on file', width: 'quarter', config: { metric: 'count', source: 'vendors', tab: 'Roster' } },
      { kind: 'donut', label: 'Vendors and technicians', width: 'half', config: { metric: 'count', group_field: 'kind', source: 'vendors', tab: 'Roster' } },
      { kind: 'bar', label: 'By trade', width: 'half', config: { metric: 'count', group_field: 'primary_trade', source: 'vendors', limit: 15, tab: 'Roster' } },
      { kind: 'bar', label: 'By state', width: 'half', config: { metric: 'count', group_field: 'state', source: 'vendors', limit: 20, tab: 'Roster' } },
      { kind: 'table', label: 'Paid, by payee', width: 'half', config: { metric: 'sum', value_field: 'amount', group_field: 'payee', source: 'payments', source_status: ['paid'], limit: 20, tab: 'Pay' } },
      { kind: 'table', label: 'Waiting to be paid, by payee', width: 'half', config: { metric: 'sum', value_field: 'amount', group_field: 'payee', source: 'payments', source_status: ['requested', 'approved', 'sent_to_yoda'], limit: 20, tab: 'Pay' } },
      { kind: 'bar', label: 'Payments by method', width: 'half', config: { metric: 'sum', value_field: 'amount', group_field: 'method', source: 'payments', tab: 'Pay' } },
    ],
  },
  {
    key: 'store-manager',
    name: 'Store Manager',
    description: 'One store’s view: pick a client and a store in the filter bar above to narrow every card to it.',
    folder: 'Clients',
    shared_all: false,
    shared_roles: ['admin', 'tl', 'atl', 'am', 'senior_om'],
    widgets: [
      { kind: 'narrative', label: 'How to read this', width: 'full', config: { metric: 'count', text: 'Use the filter bar above to pick a client and a store: every card on this dashboard then counts that store only. Without a pick it shows every store.' } },
      { kind: 'number', label: 'Open work orders', width: 'quarter', config: { metric: 'count', filters: OPEN_WORK, section: 'Open now' } },
      { kind: 'number', label: 'Emergencies', width: 'quarter', config: { metric: 'count', section: 'Open now', filters: { match: 'all', rules: [{ field: 'fields.Emergency', op: 'is_true' }, { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' }] } } },
      { kind: 'number', label: 'Past SLA', width: 'quarter', config: { metric: 'count', section: 'Open now', filters: { match: 'all', rules: [{ field: 'fields.SLA Due Date', op: 'lt', value: 'today' }, { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' }] } } },
      { kind: 'number', label: 'NTE on open work', width: 'quarter', config: { metric: 'sum', value_field: 'nte', filters: OPEN_WORK, section: 'Open now' } },
      { kind: 'bar', label: 'Open work by status', width: 'half', config: { metric: 'count', group_field: 'status', filters: OPEN_WORK, limit: 15, section: 'Open now' } },
      { kind: 'bar', label: 'Open work by store', width: 'half', config: { metric: 'count', group_field: 'fields.Store', filters: OPEN_WORK, limit: 20, section: 'Open now' } },
      { kind: 'bar', label: 'Work orders by trade', width: 'half', config: { metric: 'count', group_field: 'trade', limit: 12, section: 'History' } },
      { kind: 'bar', label: 'Work orders by problem type', width: 'half', config: { metric: 'count', group_field: 'fields.Problem Type', limit: 12, section: 'History' } },
      { kind: 'line', label: 'Work orders received, by month', width: 'full', config: { metric: 'count', time_field: 'date_received', bucket: 'month', limit: 18, section: 'History' } },
    ],
  },
  {
    key: 'unified-ops',
    name: 'Unified Ops',
    description: 'Everything on one board: the work, the money in, the money out, the vendors and the portfolio — one tab each.',
    folder: 'Operations',
    shared_all: false,
    shared_roles: ['admin', 'tl', 'atl', 'am'],
    widgets: [
      { kind: 'number', label: 'Open work orders', width: 'quarter', config: { metric: 'count', filters: OPEN_WORK, tab: 'Work' } },
      { kind: 'number', label: 'Emergencies', width: 'quarter', config: { metric: 'count', tab: 'Work', filters: { match: 'all', rules: [{ field: 'fields.Emergency', op: 'is_true' }, { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' }] } } },
      { kind: 'number', label: 'Past SLA', width: 'quarter', config: { metric: 'count', tab: 'Work', filters: { match: 'all', rules: [{ field: 'fields.SLA Due Date', op: 'lt', value: 'today' }, { field: 'status_group', op: 'in', value: ['open', 'active'], join: 'and' }] } } },
      { kind: 'number', label: 'NTE on open work', width: 'quarter', config: { metric: 'sum', value_field: 'nte', filters: OPEN_WORK, tab: 'Work' } },
      { kind: 'bar', label: 'Open work by status', width: 'half', config: { metric: 'count', group_field: 'status', filters: OPEN_WORK, limit: 15, tab: 'Work' } },
      { kind: 'bar', label: 'Open work by client', width: 'half', config: { metric: 'count', group_field: 'client', filters: OPEN_WORK, limit: 12, tab: 'Work' } },
      { kind: 'line', label: 'Work orders received, by week', width: 'full', config: { metric: 'count', time_field: 'date_received', bucket: 'week', limit: 16, tab: 'Work' } },
      { kind: 'number', label: 'Invoiced, not paid', width: 'quarter', config: { metric: 'sum', value_field: 'total', source: 'invoices', source_status: ['sent'], tab: 'Money in' } },
      { kind: 'number', label: 'Invoices past due', width: 'quarter', config: { metric: 'sum', value_field: 'total', source: 'invoices', source_overdue: true, tab: 'Money in' } },
      { kind: 'number', label: 'Collected', width: 'quarter', config: { metric: 'sum', value_field: 'total', source: 'invoices', source_status: ['paid'], tab: 'Money in' } },
      { kind: 'number', label: 'Drafts to send', width: 'quarter', config: { metric: 'count', source: 'invoices', source_status: ['draft'], tab: 'Money in' } },
      { kind: 'bar', label: 'Invoiced by client', width: 'half', config: { metric: 'sum', value_field: 'total', group_field: 'client', source: 'invoices', limit: 12, tab: 'Money in' } },
      { kind: 'line', label: 'Invoiced, by month', width: 'half', config: { metric: 'sum', value_field: 'total', source: 'invoices', time_field: 'created_at', bucket: 'month', limit: 12, tab: 'Money in' } },
      { kind: 'number', label: 'Payments awaiting approval', width: 'quarter', config: { metric: 'sum', value_field: 'amount', source: 'payments', source_status: ['requested'], tab: 'Money out' } },
      { kind: 'number', label: 'Approved, not yet paid', width: 'quarter', config: { metric: 'sum', value_field: 'amount', source: 'payments', source_status: ['approved', 'sent_to_yoda'], tab: 'Money out' } },
      { kind: 'number', label: 'Vendor bills waiting', width: 'quarter', config: { metric: 'sum', value_field: 'total', source: 'vendor_bills', source_status: ['received'], tab: 'Money out' } },
      { kind: 'number', label: 'Vendor bills past due', width: 'quarter', config: { metric: 'sum', value_field: 'total', source: 'vendor_bills', source_overdue: true, tab: 'Money out' } },
      { kind: 'bar', label: 'Paid out by client', width: 'half', config: { metric: 'sum', value_field: 'amount', group_field: 'client', source: 'payments', source_status: ['paid'], limit: 12, tab: 'Money out' } },
      { kind: 'line', label: 'Paid out, by month', width: 'half', config: { metric: 'sum', value_field: 'amount', source: 'payments', source_status: ['paid'], time_field: 'paid_at', bucket: 'month', limit: 12, tab: 'Money out' } },
      { kind: 'number', label: 'Active vendors', width: 'quarter', config: { metric: 'count', source: 'vendors', source_status: ['ACTIVE'], tab: 'Vendors' } },
      { kind: 'donut', label: 'Vendors by status', width: 'half', config: { metric: 'count', group_field: 'status', source: 'vendors', tab: 'Vendors' } },
      { kind: 'bar', label: 'Vendors by trade', width: 'half', config: { metric: 'count', group_field: 'primary_trade', source: 'vendors', limit: 15, tab: 'Vendors' } },
      { kind: 'number', label: 'Sites', width: 'quarter', config: { metric: 'count', source: 'sites', tab: 'Portfolio' } },
      { kind: 'number', label: 'Assets', width: 'quarter', config: { metric: 'count', source: 'assets', tab: 'Portfolio' } },
      { kind: 'bar', label: 'Sites by client', width: 'half', config: { metric: 'count', group_field: 'client', source: 'sites', limit: 15, tab: 'Portfolio' } },
      { kind: 'donut', label: 'Asset condition', width: 'half', config: { metric: 'count', group_field: 'condition', source: 'assets', tab: 'Portfolio' } },
    ],
  },
  {
    // 0072 · the sales team's one page: how much work came in for their
    // clients. Every card is a plain work-order count, and what it counts is
    // the viewer's own scope (0032): for a salesperson, the clients assigned
    // to them in Admin › Users — with "Only their clients" (2026-12-09) just
    // those, inside the entities ticked on their role or Adjust; with By
    // entity, every client of the entity. Period = date received.
    // Elise, 2026-12-09 · only work orders received, per day and per month,
    // per client — and never the cancelled ones (SALES_RECEIVED). A change to
    // these cards needs a migration too (0224): a shipped board is inserted
    // once and not rewritten.
    key: 'sales',
    name: 'Sales',
    description: 'Work orders received for your clients, per day and per month, cancelled ones left out.',
    folder: 'Sales',
    shared_all: false,
    shared_roles: ['sales', 'admin', 'am', 'tl'],
    widgets: SALES_WIDGETS,
  },
];

/** The permission path the dashboard section is gated on (0015). */
export const DASHBOARD_PERM_KEY = 'dashboard';

// ── The period a whole dashboard is read over ────────────────────────────────
//
// One control at the top of the board, applied to every card on it, rather
// than a date setting hidden inside each one: a dashboard whose cards each
// cover a different stretch of time cannot be read as a whole.
//
// It filters on when the work order was RECEIVED — the one date every work
// order has, whatever became of it afterwards. "All time" is the default, so
// a board means what it meant before anybody touched the control.

export const PERIOD_PRESETS = ['all', 'month', 'quarter', 'year', 'last_7', 'last_30', 'custom'] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export const PERIOD_LABELS: Record<PeriodPreset, string> = {
  all: 'All time',
  month: 'By month',
  quarter: 'By quarter',
  year: 'By year',
  last_7: 'Last 7 days',
  last_30: 'Last 30 days',
  custom: 'Pick dates',
};

/** The field the period filters on. */
export const PERIOD_FIELD = 'date_received';

export interface DashboardPeriod {
  preset: PeriodPreset;
  /** 0 = the current one, -1 = the one before it. Only month/quarter/year
      step; 'all' and 'last_30' ignore it. */
  offset: number;
  /** 'custom' only: the first and last day, both included (YYYY-MM-DD). */
  from?: string;
  to?: string;
}

export const DEFAULT_PERIOD: DashboardPeriod = { preset: 'all', offset: 0 };

/** Only the stepping presets get ‹ › arrows. */
export function periodSteps(preset: PeriodPreset): boolean {
  return preset === 'month' || preset === 'quarter' || preset === 'year';
}

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * The period as dates and as a sentence. The current month is the Eastern
 * one, so the browser and the API agree wherever the reader sits.
 */
export function resolvePeriod(
  period: DashboardPeriod,
  now: Date = new Date(),
): { from: string | null; to: string | null; label: string } {
  const { preset, offset } = period;
  // Today's Eastern day, held as a UTC date so the arithmetic below is whole days.
  now = new Date(`${easternDay(now)}T00:00:00Z`);
  if (preset === 'all') return { from: null, to: null, label: 'All time' };

  if (preset === 'last_30' || preset === 'last_7') {
    const days = preset === 'last_7' ? 7 : 30;
    const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const from = new Date(to);
    from.setUTCDate(from.getUTCDate() - (days - 1));
    return { from: ymd(from), to: ymd(to), label: `Last ${days} days` };
  }

  // Elise, 2026-12-10 · a range of the person's own. Either end may be open.
  if (preset === 'custom') {
    const ok = (d: string | undefined) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);
    let from = ok(period.from);
    let to = ok(period.to);
    if (from && to && from > to) [from, to] = [to, from];
    const word = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    const label = from && to ? `${word(from)} – ${word(to)}` : from ? `From ${word(from)}` : to ? `Until ${word(to)}` : 'Pick dates';
    return { from, to, label };
  }

  if (preset === 'month') {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
    const label = start.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    return { from: ymd(start), to: ymd(end), label };
  }

  if (preset === 'quarter') {
    const q = Math.floor(now.getUTCMonth() / 3) + offset;
    const start = new Date(Date.UTC(now.getUTCFullYear(), q * 3, 1));
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 3, 0));
    return {
      from: ymd(start),
      to: ymd(end),
      label: `Q${Math.floor(start.getUTCMonth() / 3) + 1} ${start.getUTCFullYear()}`,
    };
  }

  const start = new Date(Date.UTC(now.getUTCFullYear() + offset, 0, 1));
  const end = new Date(Date.UTC(start.getUTCFullYear(), 11, 31));
  return { from: ymd(start), to: ymd(end), label: String(start.getUTCFullYear()) };
}

/**
 * The window just before the board's period, for "vs the period before"
 * (Elise, 2026-12-10). A month, quarter or year steps back one; any other
 * closed range moves back by its own length. All time, or an open-ended
 * range, has no "before": null.
 */
export function previousPeriod(
  period: DashboardPeriod,
  now: Date = new Date(),
): { from: string; to: string; label: string } | null {
  if (periodSteps(period.preset)) {
    const prev = resolvePeriod({ ...period, offset: period.offset - 1 }, now);
    return prev.from && prev.to ? { from: prev.from, to: prev.to, label: prev.label } : null;
  }
  const cur = resolvePeriod(period, now);
  if (!cur.from || !cur.to) return null;
  const a = new Date(`${cur.from}T00:00:00Z`);
  const b = new Date(`${cur.to}T00:00:00Z`);
  const days = Math.round((b.getTime() - a.getTime()) / 86_400_000) + 1;
  const to = new Date(a);
  to.setUTCDate(to.getUTCDate() - 1);
  const from = new Date(to);
  from.setUTCDate(from.getUTCDate() - (days - 1));
  return { from: ymd(from), to: ymd(to), label: `the ${days} days before` };
}

/** A bucket key ('2026-09-01') as the axis should read it. */
export function formatBucket(iso: string, bucket: TimeBucket | undefined): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  if (bucket === 'month') {
    return d.toLocaleString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
  }
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}
