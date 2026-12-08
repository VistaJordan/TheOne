/* One card on a dashboard (0042).
 *
 * A card is a question with a drill-through: the number it shows and the list
 * its click opens are built from the SAME filter, so the two can never
 * disagree — the oldest trap in dashboards is a card that says 41 and a list
 * that shows 38.
 *
 * The drawings, one meaning:
 *   number     the headline figure alone
 *   gauge      the figure against a target (0049)
 *   live       the figure, re-read on a timer (0049)
 *   bar        one row per bucket, biggest first
 *   stacked    one column per day (or value), split by a second field
 *   donut      the same buckets as a share of the whole, with a legend
 *   table      the same buckets as rows — the accessible reading of any chart,
 *              and the better choice when the labels matter more than the shape
 *   line       the figure over time
 *   narrative  text; image: a picture; link: a button (0049 — no question asked)
 *
 * Recharts is loaded lazily, so a page without a chart on it never downloads
 * the library.
 */

import { Suspense, lazy, useMemo, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { useLinkNav } from '../../lib/linkNav';
import type { Clickish } from '../../lib/linkNav';
import type { WidgetConfig, WidgetResult, DashboardWidget, TimeBucket, WoFilterRule } from '@theone/shared';
import { SOURCE_DRILL_PATH, STACK_OTHER_LABEL, WIDGET_SOURCE_NOUNS, andFilters, bucketRule, formatBucket, stackSlots, widgetSubtitle } from '@theone/shared';
import { Icon } from '../Icon';
import { filterUrl } from '../../lib/woView';
import { formatDuration } from '../../lib/duration';
import { useAuth } from '../../auth/AuthProvider';
import { CHART_OTHER, EVERYTHING_ELSE, colorAt, colorFor, type ChartDatum, type StackedChart } from './chartPalette';

/** A drill-through, or the same content standing still (0072): a person who
    may not open the list the card leads to — the sales team, who have the
    dashboard and nothing behind it — gets the number without a dead link. */
function Drill({ to, enabled, className, children }: { to: string; enabled: boolean; className?: string; children: React.ReactNode }) {
  if (!enabled) return <span className={className}>{children}</span>;
  return <Link className={className} to={to}>{children}</Link>;
}

const Charts = {
  Bars: lazy(() => import('./WidgetCharts').then((m) => ({ default: m.WidgetBars }))),
  Donut: lazy(() => import('./WidgetCharts').then((m) => ({ default: m.WidgetDonut }))),
  Stacked: lazy(() => import('./WidgetCharts').then((m) => ({ default: m.WidgetStacked }))),
  Line: lazy(() => import('./WidgetCharts').then((m) => ({ default: m.WidgetLine }))),
};

interface WidgetCardProps {
  widget: DashboardWidget;
  result?: WidgetResult;
  loading: boolean;
  /** 0049 · the largest plain figure on the board — a gauge with no target
      of its own reads against it. */
  boardMax?: number;
  /** The board's filters and period, carried onto the list a card opens. */
  narrowing: WoFilterRule[];
  /** The parts of every card split by this one's field, for shared colours. */
  stacks?: (string | null)[][];
  onEdit: () => void;
  onRemove: () => void;
  removeLabel: string;
  /** A shared card this person changed: back to the team's. */
  onPutBack?: () => void;
  moving: {
    onGrab: () => void;
    onLetGo: () => void;
    accepts: boolean;
    onDrop: () => void;
    onStep: (by: -1 | 1) => void;
  };
}

/** The days one point of a timeline covers, as list filters. */
function timeRules(field: string, from: string, bucket: TimeBucket = 'month'): WoFilterRule[] {
  const end = new Date(`${from}T00:00:00Z`);
  if (bucket === 'month') end.setUTCMonth(end.getUTCMonth() + 1);
  else end.setUTCDate(end.getUTCDate() + (bucket === 'week' ? 7 : 1));
  return [
    { field, op: 'gte', value: from },
    { field, op: 'lt', value: end.toISOString().slice(0, 10) },
  ];
}

/** Money reads as money, counts read as counts, and an average keeps one
    decimal so "1.0 visits" is not rounded into "1". */
function formatter(config: WidgetConfig): (n: number) => string {
  // 0073 · a span reads as time: "2d 4h", "35m".
  if (config.metric === 'duration') return (n: number) => formatDuration(n);
  const isMoney =
    config.metric !== 'count' &&
    /nte|cost|invoiced|profit|amount|price|total|subtotal|tax/i.test(config.value_field ?? '');
  return (n: number) => {
    if (!Number.isFinite(n)) return '—';
    if (isMoney) {
      return n >= 1000
        ? `$${Math.round(n).toLocaleString()}`
        : `$${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
    }
    if (config.metric === 'avg') return n.toLocaleString(undefined, { maximumFractionDigits: 1 });
    return Math.round(n).toLocaleString();
  };
}

/** The list this card's rows live in: its own filters, what the board is
    narrowed to, and the part that was clicked. A card over the money records
    opens its queue. */
function drillUrl(config: WidgetConfig, narrowing: WoFilterRule[], clicked: WoFilterRule[]): string {
  if (config.source && config.source !== 'work_orders') return SOURCE_DRILL_PATH[config.source];
  return filterUrl(andFilters(config.filters, [...narrowing, ...clicked]));
}

export function WidgetCard({
  widget, result, loading, boardMax = 0, narrowing, stacks, onEdit, onRemove, removeLabel, onPutBack, moving,
}: WidgetCardProps) {
  const { go } = useLinkNav();
  const { can } = useAuth();
  const fmt = useMemo(() => formatter(widget.config), [widget.config]);
  // 0072 · a work-order card opens the list; without the list there is
  // nowhere to go. Cards over the other records keep their own queues.
  const drillable =
    (widget.config.source && widget.config.source !== 'work_orders') || can('work_orders', 'view');

  const overTime = widget.kind === 'line';
  const figure = widget.kind === 'number' || widget.kind === 'gauge' || widget.kind === 'live';
  const furniture = widget.kind === 'narrative' || widget.kind === 'image' || widget.kind === 'link';

  const data: ChartDatum[] = useMemo(() => {
    const buckets = result?.buckets ?? [];
    const rows: ChartDatum[] = buckets.map((b, i) => ({
      // A line's buckets are points in time, not categories: they keep the
      // order the API sent and share one hue.
      name: overTime ? formatBucket(b.value ?? '', widget.config.bucket) : (b.value ?? 'Not set'),
      value: b.n,
      raw: b.value,
      // Nor are more bars than there are hues: their names say which is which.
      color: overTime || (widget.kind === 'bar' && buckets.length > 8 && b.value !== null) ? 'var(--chart-1)' : colorFor(i, b.value),
    }));
    if (!overTime && (result?.other ?? 0) > 0) {
      rows.push({
        name: EVERYTHING_ELSE,
        value: result?.other ?? 0,
        raw: null,
        color: CHART_OTHER,
      });
    }
    return rows;
  }, [result, overTime, widget.kind, widget.config.bucket]);

  const url = (clicked: WoFilterRule[] = []) => drillUrl(widget.config, narrowing, clicked);
  // "Everything else" has no single value to filter on, so it opens the
  // card's own list rather than pretending to be a bucket.
  const bucketUrl = (d: ChartDatum) => {
    const { time_field, group_field, bucket, metric } = widget.config;
    if (d.name === EVERYTHING_ELSE) return url();
    if (time_field) return d.raw && metric !== 'duration' ? url(timeRules(time_field, d.raw, bucket)) : url();
    return group_field ? url([bucketRule(group_field, d.raw)]) : url();
  };
  const pick = (d: ChartDatum, e?: Clickish) => {
    if (!drillable) return;
    go(bucketUrl(d), e);
  };

  // Columns split by a second field, in the board's shared colours.
  const stack: StackedChart | null = useMemo(() => {
    if (!result?.stack) return null;
    const { series, columns } = result.stack;
    const { time_field, bucket, average_line } = widget.config;
    const slots = stackSlots(series, stacks ?? [series]);
    const parts = series.map((v, i) => ({ name: v ?? 'Not set', raw: v, color: colorAt(slots[i]), rest: false }));
    if (columns.some((c) => c.parts[series.length] > 0)) {
      parts.push({ name: STACK_OTHER_LABEL, raw: null, color: CHART_OTHER, rest: true });
    }
    return {
      parts,
      columns: columns.map((c) => ({
        name: time_field ? formatBucket(c.value ?? '', bucket) : (c.value ?? 'Not set'),
        raw: c.value,
        total: c.n,
        values: c.parts,
      })),
      flat: Boolean(time_field),
      average: average_line && columns.length > 1 ? columns.reduce((n, c) => n + c.n, 0) / columns.length : null,
    };
  }, [result, stacks, widget.config]);
  const pickStack = (column: string | null, part: StackedChart['parts'][number], e?: Clickish) => {
    const { time_field, group_field, stack_field, bucket } = widget.config;
    const rules: WoFilterRule[] = [];
    if (time_field && column) rules.push(...timeRules(time_field, column, bucket));
    else if (group_field) rules.push(bucketRule(group_field, column));
    if (stack_field && !part.rest) rules.push(bucketRule(stack_field, part.raw));
    go(url(rules), e);
  };

  const tools = (
    <span className="dash-widget-tools">
      {onPutBack && (
        <button type="button" className="linkbtn" title="Use the team’s version of this card again" onClick={onPutBack}>
          Put back
        </button>
      )}
      <button type="button" className="linkbtn" onClick={onEdit}>Edit</button>
      <button type="button" className="linkbtn" onClick={onRemove}>{removeLabel}</button>
      <button
        type="button"
        className="dash-grip"
        aria-label={`Move ${widget.label}: drag it, or use the arrow keys`}
        title="Drag to move (or use the arrow keys)"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', widget.label);
          moving.onGrab();
        }}
        onDragEnd={moving.onLetGo}
        onKeyDown={(e) => {
          const by = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : null;
          if (by === null) return;
          e.preventDefault();
          moving.onStep(by);
        }}
      >
        <Icon name="grip" size={14} />
      </button>
    </span>
  );
  // Another card may be dropped on this one, to take its place.
  const [over, setOver] = useState(false);
  const frame = {
    className: `card dash-widget is-${widget.width} is-${widget.kind}${over && moving.accepts ? ' is-drop' : ''}`,
    onDragOver: (e: DragEvent) => {
      if (!moving.accepts) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      setOver(false);
      if (!moving.accepts) return;
      e.preventDefault();
      moving.onDrop();
    },
  };

  // ── Furniture: no question, no result ─────────────────────────────────────
  if (furniture) {
    const url = (widget.config.url ?? '').trim();
    const external = /^https?:\/\//i.test(url);
    return (
      <section {...frame}>
        <div className="card-head">
          <h3 className="card-title">{widget.label}</h3>
          <span className="card-meta">{tools}</span>
        </div>
        {widget.kind === 'narrative' && (
          <div className="dash-narrative">
            {(widget.config.text ?? '')
              .split(/\n{2,}/)
              .filter((p) => p.trim() !== '')
              .map((p, i) => (
                <p key={i}>{p}</p>
              ))}
          </div>
        )}
        {widget.kind === 'image' && url && (
          <img className="dash-image" src={url} alt={widget.label} loading="lazy" />
        )}
        {widget.kind === 'link' && url && (
          external ? (
            <a className="btn btn-primary dash-link" href={url} target="_blank" rel="noreferrer">
              <Icon name="ext" size={14} />
              {widget.config.button_label?.trim() || 'Open'}
            </a>
          ) : (
            <Link className="btn btn-primary dash-link" to={url}>
              <Icon name="arrow-r" size={14} />
              {widget.config.button_label?.trim() || 'Open'}
            </Link>
          )
        )}
      </section>
    );
  }

  const total = result?.total ?? 0;
  // 0073 · a span's subtitle says how many records had one, so "3d 2h" is
  // never read as a law when it rests on four work orders.
  const spanNote =
    widget.config.metric === 'duration' && result && !result.error && result.count !== undefined
      ? ` · ${result.count} ${WIDGET_SOURCE_NOUNS[widget.config.source ?? 'work_orders'].toLowerCase()}`
      : '';
  const target = widget.kind === 'gauge' ? (widget.config.target && widget.config.target > 0 ? widget.config.target : boardMax) : 0;
  const share = target > 0 ? Math.min(100, Math.max(0, (total / target) * 100)) : 0;

  return (
    <section {...frame}>
      <div className="card-head">
        <h3 className="card-title">
          {widget.label}
          {widget.kind === 'live' && (
            <span className="dash-live-dot" title={`Re-reads every ${widget.config.refresh_seconds ?? 30}s`} aria-label="live" />
          )}
        </h3>
        <span className="card-meta">{tools}</span>
      </div>

      {result?.error ? (
        <p className="dash-widget-error">
          <Icon name="alert" size={14} /> {result.error}
        </p>
      ) : loading ? (
        <p className="hint">Working it out…</p>
      ) : !result ? (
        <p className="hint">This card could not be read. Try again in a moment.</p>
      ) : figure ? (
        <Drill className="dash-figure" enabled={drillable} to={url()}>
          <span className="dash-figure-n">{fmt(total)}</span>
          <span className="dash-figure-sub">
            {widgetSubtitle(widget.config)}{spanNote}
            {widget.kind === 'gauge' && target > 0 && ` · of ${fmt(target)}`}
          </span>
          {widget.kind === 'gauge' && (
            <span className="dash-gauge" role="img" aria-label={`${Math.round(share)} percent of target`}>
              <span
                className={`dash-gauge-fill${share >= 100 ? ' is-full' : share >= 80 ? ' is-near' : ''}`}
                style={{ width: `${share}%` }}
              />
              <span className="dash-gauge-pct">{target > 0 ? `${Math.round(share)}%` : 'no target'}</span>
            </span>
          )}
        </Drill>
      ) : data.length === 0 && !stack?.columns.length ? (
        <p className="hint">Nothing matches this card yet.</p>
      ) : widget.kind === 'table' ? (
        <table className="ct dash-table">
          <tbody>
            {data.map((d, i) => (
              <tr key={d.name}>
                <td className="dash-table-rank">{i + 1}</td>
                <td>
                  <Drill enabled={drillable} to={bucketUrl(d)}>
                    {d.name}
                  </Drill>
                </td>
                <td className="num">{fmt(d.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Suspense fallback={<p className="hint">Drawing…</p>}>
          {stack ? (
            <Charts.Stacked chart={stack} fmt={fmt} onPick={drillable ? pickStack : undefined} />
          ) : widget.kind === 'bar' ? (
            <Charts.Bars data={data} fmt={fmt} onPick={pick} />
          ) : widget.kind === 'line' ? (
            <Charts.Line data={data} fmt={fmt} onPick={pick} />
          ) : (
            <Charts.Donut data={data} fmt={fmt} onPick={pick} />
          )}
        </Suspense>
      )}

      {/* The total under a chart is the figure the card would show as a
          number, so the two readings of the same question always agree. */}
      {!figure && !result?.error && (data.length > 0 || Boolean(stack?.columns.length)) && (
        <Drill className="dash-widget-total" enabled={drillable} to={url()}>
          {widgetSubtitle(widget.config)}: <strong>{fmt(total)}</strong>{spanNote}
          {stack && (result?.other ?? 0) > 0 && ` · ${fmt(result?.other ?? 0)} in columns not shown`}
        </Drill>
      )}
    </section>
  );
}
