/* One card on a dashboard (0042).
 *
 * A card is a question with a drill-through: the number it shows and the list
 * its click opens are built from the SAME filter, so the two can never
 * disagree — the oldest trap in dashboards is a card that says 41 and a list
 * that shows 38.
 *
 * The drawings, one meaning:
 *   number     the headline figure alone (with the change on the period before)
 *   gauge      the figure against a target (0049)
 *   live       the figure, re-read on a timer (0049)
 *   bar        one row per bucket, biggest first
 *   stacked    one column per day (or value), split by a second field
 *   donut      the same buckets as a share of the whole, with a legend
 *   table      the same buckets as rows — the accessible reading of any chart,
 *              and the better choice when the labels matter more than the shape
 *   line       the figure over time
 *   matrix     rows × columns with their totals, in a heat scale (2026-12-10)
 *   combo      bars with a line: two measures over the same buckets (2026-12-10)
 *   narrative  text; image: a picture; link: a button (0049 — no question asked)
 *
 * Clicking (Elise, 2026-12-10): one click on a part of a work-order chart
 * filters the whole board to it (Ctrl / Cmd adds a part); a double click opens
 * the list of the work orders behind it; a middle click opens that list in a
 * new tab.
 *
 * Recharts is loaded lazily, so a page without a chart on it never downloads
 * the library.
 */

import { Suspense, lazy, useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Link } from 'react-router-dom';
import { useLinkNav } from '../../lib/linkNav';
import type { Clickish } from '../../lib/linkNav';
import type {
  BoardSelection,
  DashboardWidget,
  TimeBucket,
  WidgetConfig,
  WidgetHeight,
  WidgetResult,
  WidgetWidth,
  WoFilterRule,
} from '@theone/shared';
import {
  SOURCE_DRILL_PATH,
  STACK_OTHER_LABEL,
  WIDGET_HEIGHTS,

  WIDGET_SOURCE_NOUNS,
  WIDGET_WIDTHS,
  CARD_HEIGHT_MAX,
  CARD_HEIGHT_MIN,
  alertTone,
  andFilters,
  bucketRule,
  changeTone,
  changeVsPrevious,
  formatBucket,
  heatLevel,
  metricIsAdditive,
  stackSlots,
  widgetCsv,
  widgetSubtitle,
} from '@theone/shared';
import { Icon } from '../Icon';
import { ChartFill } from './chartFill';
import { filterUrl } from '../../lib/woView';
import { formatDuration } from '../../lib/duration';
import { useAuth } from '../../auth/AuthProvider';
import { Popover } from '../wo/list/Popover';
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
  Combo: lazy(() => import('./WidgetCharts').then((m) => ({ default: m.WidgetCombo }))),
};

const WIDTH_LABELS: Record<WidgetWidth, string> = { quarter: 'Quarter', half: 'Half', full: 'Full' };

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
  /** 2026-12-10 · the parts of a chart the board is filtered by. */
  selection?: BoardSelection | null;
  /** A part picked: filter the board by it (`add` = Ctrl / Cmd held). Absent
      on cards that cannot filter the board (other records than work orders). */
  onSelect?: (label: string, rules: WoFilterRule[], add: boolean) => void;
  onEdit: () => void;
  onRemove: () => void;
  removeLabel: string;
  onDuplicate?: () => void;
  onResize?: (size: { width?: WidgetWidth; height?: WidgetHeight; height_px?: number }) => void;
  /** Super admins only: the card downloaded, for the audit log. */
  onExported?: (format: 'csv' | 'png') => void;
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

/** Money reads as money, counts read as counts, a percent as a percent, and an
    average keeps one decimal so "1.0 visits" is not rounded into "1". */
export function formatter(config: Pick<WidgetConfig, 'metric' | 'value_field' | 'as_percent'>): (n: number) => string {
  // 0073 · a span reads as time: "2d 4h", "35m".
  if (config.metric === 'duration') return (n: number) => formatDuration(n);
  if (config.metric === 'percent' || (config.metric === 'ratio' && config.as_percent)) {
    return (n: number) => (Number.isFinite(n) ? `${n.toLocaleString(undefined, { maximumFractionDigits: 1 })}%` : '—');
  }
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
    if (config.metric === 'ratio') return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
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

const keyOf = (rules: WoFilterRule[]) => JSON.stringify(rules);

export function WidgetCard({
  widget, result, loading, boardMax = 0, narrowing, stacks, selection, onSelect, onEdit, onRemove, removeLabel,
  onDuplicate, onResize, onExported, onPutBack, moving,
}: WidgetCardProps) {
  const { go } = useLinkNav();
  const { can, actingAs } = useAuth();
  const { config } = widget;
  const fmt = useMemo(() => formatter(config), [config]);
  const fmt2 = useMemo(() => formatter({ ...config, ...(config.second ?? {}) }), [config]);
  // 0072 · a work-order card opens the list; without the list there is
  // nowhere to go. Cards over the other records keep their own queues.
  const drillable = (config.source && config.source !== 'work_orders') || can('work_orders', 'view');

  const timeline = Boolean(config.time_field);
  const overTime = widget.kind === 'line' || (widget.kind === 'combo' && timeline);
  const figure = widget.kind === 'number' || widget.kind === 'gauge' || widget.kind === 'live';
  const furniture = widget.kind === 'narrative' || widget.kind === 'image' || widget.kind === 'link';
  const bodyRef = useRef<HTMLElement>(null);

  // ── What a click on a part means ──────────────────────────────────────────
  const picked = selection && selection.widget_id === widget.id ? new Set(selection.picks.map(keyOf)) : null;
  const isDim = (rules: WoFilterRule[] | null) => Boolean(picked && (!rules || !picked.has(keyOf(rules))));
  const url = (clicked: WoFilterRule[] = []) => drillUrl(config, narrowing, clicked);
  const lastClick = useRef<{ key: string; at: number } | null>(null);
  /** One click filters the board, two open the list, a middle click opens it
      in a new tab. A part with no rules of its own ("Everything else") opens
      the card's list. */
  const choose = (label: string, rules: WoFilterRule[] | null, e?: Clickish) => {
    const open = url(rules ?? []);
    if (e?.button === 1) {
      if (drillable) go(open, e);
      return;
    }
    const key = keyOf(rules ?? []);
    const now = Date.now();
    const twice = lastClick.current?.key === key && now - lastClick.current.at < 450;
    lastClick.current = { key, at: now };
    if (!onSelect || !rules) {
      if (drillable) go(open, e);
      return;
    }
    if (twice) {
      if (drillable) go(open);
      return;
    }
    onSelect(label, rules, Boolean(e?.ctrlKey || e?.metaKey));
  };

  const bucketRules = (raw: string | null, name: string): WoFilterRule[] | null => {
    const { time_field, group_field, bucket, metric } = config;
    if (name === EVERYTHING_ELSE) return null;
    if (time_field) return raw && metric !== 'duration' ? timeRules(time_field, raw, bucket) : null;
    return group_field ? [bucketRule(group_field, raw)] : null;
  };

  const data: ChartDatum[] = useMemo(() => {
    const buckets = result?.buckets ?? [];
    const two = result?.buckets2 && result.buckets2.length === buckets.length ? result.buckets2 : null;
    const rows: ChartDatum[] = buckets.map((b, i) => ({
      // A line's buckets are points in time, not categories: they keep the
      // order the API sent and share one hue.
      name: overTime || timeline ? formatBucket(b.value ?? '', config.bucket) : (b.value ?? 'Not set'),
      value: b.n,
      raw: b.value,
      value2: two ? two[i].n : undefined,
      // Nor are more bars than there are hues: their names say which is which.
      color: overTime || (widget.kind === 'bar' && buckets.length > 8 && b.value !== null) ? 'var(--chart-1)' : colorFor(i, b.value),
    }));
    if (!overTime && (result?.other ?? 0) > 0 && metricIsAdditive(config.metric)) {
      rows.push({ name: EVERYTHING_ELSE, value: result?.other ?? 0, raw: null, color: CHART_OTHER });
    }
    return rows;
  }, [result, overTime, timeline, widget.kind, config.bucket, config.metric]);
  const drawn = useMemo(
    () => (picked ? data.map((d) => ({ ...d, dim: isDim(bucketRules(d.raw, d.name)) })) : data),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, selection],
  );
  const pick = (d: ChartDatum, e?: Clickish) => choose(d.name, bucketRules(d.raw, d.name), e);

  // Columns split by a second field, in the board's shared colours.
  const stackRules = (column: string | null, part: { raw: string | null; rest: boolean }): WoFilterRule[] => {
    const { time_field, group_field, stack_field, bucket } = config;
    const rules: WoFilterRule[] = [];
    if (time_field && column) rules.push(...timeRules(time_field, column, bucket));
    else if (group_field) rules.push(bucketRule(group_field, column));
    if (stack_field && !part.rest) rules.push(bucketRule(stack_field, part.raw));
    return rules;
  };
  const stack: StackedChart | null = useMemo(() => {
    if (!result?.stack) return null;
    const { series, columns } = result.stack;
    const { time_field, bucket, average_line } = config;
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
      grouped: config.stack_mode === 'grouped',
      average: average_line && columns.length > 1 ? columns.reduce((n, c) => n + c.n, 0) / columns.length : null,
      dim: picked ? (column, part) => isDim(stackRules(column, parts[part])) : undefined,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, stacks, config, selection]);
  const pickStack = (column: string | null, part: StackedChart['parts'][number], e?: Clickish) => {
    const name = column === null ? 'Not set' : config.time_field ? formatBucket(column, config.bucket) : column;
    choose(part.rest ? name : `${name} · ${part.name}`, part.rest ? null : stackRules(column, part), e);
  };

  // ── Downloads (super admins only) ─────────────────────────────────────────
  const mayExport = Boolean(actingAs?.is_super_admin && onExported);
  const fileName = (ext: string) => `${widget.label.replace(/[^\w .-]+/g, '').trim() || 'card'}.${ext}`;
  const downloadCsv = () => {
    if (!result) return;
    const blob = new Blob([`﻿${widgetCsv(widget, result)}`], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName('csv');
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    onExported?.('csv');
  };
  const downloadPng = async () => {
    const node = bodyRef.current;
    if (!node) return;
    const { toPng } = await import('html-to-image');
    const bg = getComputedStyle(document.body).getPropertyValue('--surface').trim() || undefined;
    const dataUrl = await toPng(node, { backgroundColor: bg, pixelRatio: 2, filter: (n) => !(n as HTMLElement).classList?.contains('dash-widget-tools') });
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = fileName('png');
    a.click();
    onExported?.('png');
  };

  const height: WidgetHeight = config.height ?? 'normal';

  // Elise, 2026-12-10: drag a card's right edge to make it wider or narrower
  // (it snaps to a quarter, a half or the whole row), its bottom edge to make
  // it taller or shorter, or the corner for both. What is shown while dragging
  // is `live`; on letting go the size is saved like the menu's sizes.
  const [live, setLive] = useState<{ span?: number; px?: number } | null>(null);
  useEffect(() => setLive(null), [widget.width, config.height_px, config.height]);
  const startResize = (e: ReactPointerEvent, axis: 'x' | 'y' | 'xy') => {
    const card = bodyRef.current;
    const grid = card?.parentElement;
    if (!card || !grid || !onResize || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const gs = getComputedStyle(grid);
    const cols = gs.gridTemplateColumns.split(' ').filter(Boolean).length || 1;
    const gap = parseFloat(gs.columnGap) || 0;
    const colW = (grid.clientWidth - gap * (cols - 1)) / cols;
    const body = card.querySelector<HTMLElement>('.dash-widget-body, .dash-figure, .hint');
    const x0 = e.clientX;
    const y0 = e.clientY;
    const w0 = card.getBoundingClientRect().width;
    const h0 = body?.getBoundingClientRect().height ?? 200;
    let next: { span?: number; px?: number } = {};
    const onMove = (ev: PointerEvent) => {
      next = {};
      if (axis !== 'y' && cols > 1) {
        // How many columns the edge is over, snapped to a size a card can have:
        // a quarter (1), a half (2) or the whole row.
        const over = (w0 + ev.clientX - x0 + gap) / (colW + gap);
        next.span = over < 1.5 ? 1 : over < 3 || cols < 4 ? Math.min(2, cols) : cols;
      }
      if (axis !== 'x') next.px = Math.round(Math.max(CARD_HEIGHT_MIN, Math.min(CARD_HEIGHT_MAX, h0 + ev.clientY - y0)));
      setLive({ ...next });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.classList.remove('is-resizing-card');
      const size: { width?: WidgetWidth; height_px?: number } = {};
      if (next.span !== undefined) {
        const w: WidgetWidth = next.span <= 1 ? 'quarter' : next.span === 2 && cols >= 4 ? 'half' : cols >= 4 ? 'full' : 'half';
        if (w !== widget.width) size.width = w;
      }
      if (next.px !== undefined && next.px !== config.height_px) size.height_px = next.px;
      if (size.width || size.height_px) onResize(size);
      else setLive(null);
    };
    document.body.classList.add('is-resizing-card');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const heightPx = live?.px ?? config.height_px;
  const handles = onResize ? (
    <>
      <span className="dash-resize is-x" aria-hidden="true" title="Drag to make the card wider or narrower" onPointerDown={(e) => startResize(e, 'x')} />
      <span className="dash-resize is-y" aria-hidden="true" title="Drag to make the card taller or shorter" onPointerDown={(e) => startResize(e, 'y')} />
      <span className="dash-resize is-xy" aria-hidden="true" title="Drag to resize the card" onPointerDown={(e) => startResize(e, 'xy')} />
    </>
  ) : null;
  const tools = (
    <span className="dash-widget-tools">
      {onPutBack && (
        <button type="button" className="linkbtn" title="Use the team’s version of this card again" onClick={onPutBack}>
          Put back
        </button>
      )}
      <button type="button" className="linkbtn" onClick={onEdit}>Edit</button>
      <Popover
        align="right"
        panelClassName="pop-options"
        trigger={({ toggle, open }) => (
          <button type="button" className="icon-btn dash-card-more" aria-label={`More for ${widget.label}`} aria-expanded={open} onClick={toggle}>
            <Icon name="dots" size={14} />
          </button>
        )}
      >
        {({ close }) => (
          <div className="opt-list dash-card-menu">
            {onDuplicate && (
              <button type="button" className="opt" onClick={() => { close(); onDuplicate(); }}>
                <Icon name="copy" size={14} /> Duplicate
              </button>
            )}
            {onResize && (
              <>
                <span className="dash-card-menu-h">Width</span>
                <div className="seg dash-card-menu-seg" role="group" aria-label="Width">
                  {WIDGET_WIDTHS.map((w) => (
                    <button key={w} type="button" className={`seg-btn${widget.width === w ? ' is-on' : ''}`} aria-pressed={widget.width === w} onClick={() => { close(); onResize({ width: w }); }}>
                      {WIDTH_LABELS[w]}
                    </button>
                  ))}
                </div>
                {!figure && (
                  <>
                    <span className="dash-card-menu-h">Height</span>
                    <div className="seg dash-card-menu-seg" role="group" aria-label="Height">
                      {WIDGET_HEIGHTS.map((h) => (
                        <button key={h} type="button" className={`seg-btn${height === h && !config.height_px ? ' is-on' : ''}`} aria-pressed={height === h && !config.height_px} onClick={() => { close(); onResize({ height: h }); }}>
                          {h === 'normal' ? 'Normal' : h === 'tall' ? 'Tall' : 'Fit all'}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
            {mayExport && !furniture && (
              <>
                <span className="dash-card-menu-h">Download</span>
                <button type="button" className="opt" disabled={!result || Boolean(result.error)} onClick={() => { close(); downloadCsv(); }}>
                  <Icon name="download" size={14} /> Numbers (CSV)
                </button>
                <button type="button" className="opt" disabled={!result || Boolean(result.error)} onClick={() => { close(); void downloadPng(); }}>
                  <Icon name="image" size={14} /> Picture (PNG)
                </button>
              </>
            )}
            <button type="button" className="opt" onClick={() => { close(); onRemove(); }}>
              <Icon name="trash" size={14} /> {removeLabel}
            </button>
          </div>
        )}
      </Popover>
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
    ref: bodyRef,
    className: `card dash-widget is-${widget.width} is-${widget.kind} is-h-${heightPx ? 'px' : figure ? 'normal' : height}${live ? ' is-resizing' : ''}${over && moving.accepts ? ' is-drop' : ''}${picked ? ' is-selecting' : ''}`,
    style: {
      ...(live?.span ? { gridColumn: `span ${live.span}` } : {}),
      ...(heightPx ? { ['--card-h' as string]: `${heightPx}px` } : {}),
    },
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
    const link = (config.url ?? '').trim();
    const external = /^https?:\/\//i.test(link);
    return (
      <section {...frame}>
        <div className="card-head">
          <h3 className="card-title">{widget.label}</h3>
          <span className="card-meta">{tools}</span>
        </div>
        {widget.kind === 'narrative' && (
          <div className="dash-narrative dash-widget-body">
            {(config.text ?? '')
              .split(/\n{2,}/)
              .filter((p) => p.trim() !== '')
              .map((p, i) => (
                <p key={i}>{p}</p>
              ))}
          </div>
        )}
        {widget.kind === 'image' && link && (
          <img className="dash-image" src={link} alt={widget.label} loading="lazy" />
        )}
        {widget.kind === 'link' && link && (
          external ? (
            <a className="btn btn-primary dash-link" href={link} target="_blank" rel="noreferrer">
              <Icon name="ext" size={14} />
              {config.button_label?.trim() || 'Open'}
            </a>
          ) : (
            <Link className="btn btn-primary dash-link" to={link}>
              <Icon name="arrow-r" size={14} />
              {config.button_label?.trim() || 'Open'}
            </Link>
          )
        )}
        {handles}
      </section>
    );
  }

  const total = result?.total ?? 0;
  // 0073 · a span's subtitle says how many records had one, so "3d 2h" is
  // never read as a law when it rests on four work orders.
  const spanNote =
    config.metric === 'duration' && result && !result.error && result.count !== undefined
      ? ` · ${result.count} ${WIDGET_SOURCE_NOUNS[config.source ?? 'work_orders'].toLowerCase()}`
      : '';
  const target = widget.kind === 'gauge' ? (config.target && config.target > 0 ? config.target : boardMax) : 0;
  const share = target > 0 ? Math.min(100, Math.max(0, (total / target) * 100)) : 0;

  // 2026-12-10 · the figure against the period before, and its alert lines.
  const change = figure && config.compare ? changeVsPrevious(total, result?.previous) : null;
  const changeT = change ? changeTone(config, change.diff) : null;
  const alarm = figure && result && !result.error ? alertTone(config, total) : null;

  const matrix = result?.matrix ?? null;
  const tableHeat = useMemo(() => {
    const vals = data.filter((d) => d.name !== EVERYTHING_ELSE).map((d) => d.value);
    return vals.length > 1 ? { min: Math.min(...vals), max: Math.max(...vals) } : null;
  }, [data]);
  const hasRows = data.length > 0 || Boolean(stack?.columns.length) || Boolean(matrix?.rows.length);

  return (
    <section {...frame}>
      <div className="card-head">
        <h3 className="card-title">
          {widget.label}
          {widget.kind === 'live' && (
            <span className="dash-live-dot" title={`Re-reads every ${config.refresh_seconds ?? 30}s`} aria-label="live" />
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
          <span className={`dash-figure-n${alarm ? ` is-${alarm}` : ''}`}>{fmt(total)}</span>
          <span className="dash-figure-sub">
            {widgetSubtitle(config)}{spanNote}
            {widget.kind === 'gauge' && target > 0 && ` · of ${fmt(target)}`}
          </span>
          {config.compare && (
            <span className={`dash-change${changeT ? ` is-${changeT}` : ''}`}>
              {change ? (
                <>
                  <span aria-hidden="true">{change.diff > 0 ? '▲' : change.diff < 0 ? '▼' : '▶'}</span>{' '}
                  {change.pct !== null ? `${Math.abs(change.pct).toFixed(0)}%` : `${change.diff >= 0 ? '+' : '−'}${fmt(Math.abs(change.diff))}`}
                  {' '}vs the period before ({fmt(result.previous ?? 0)})
                </>
              ) : (
                'No period before to compare with'
              )}
            </span>
          )}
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
      ) : !hasRows ? (
        <p className="hint">Nothing matches this card yet.</p>
      ) : (
        <div className="dash-widget-body">
          {matrix ? (
            <MatrixTable
              widget={widget}
              matrix={matrix}
              total={total}
              fmt={fmt}
              isDim={picked ? isDim : null}
              choose={choose}
            />
          ) : widget.kind === 'table' ? (
            <table className="ct dash-table">
              <tbody>
                {drawn.map((d, i) => {
                  const rules = bucketRules(d.raw, d.name);
                  const lvl = tableHeat && d.name !== EVERYTHING_ELSE ? heatLevel(d.value, tableHeat.min, tableHeat.max) : null;
                  return (
                    <tr key={d.name} className={d.dim ? 'is-dim' : undefined}>
                      <td className="dash-table-rank">{i + 1}</td>
                      <td>
                        <button
                          type="button"
                          className="dash-pick"
                          title="Click to filter the dashboard, double-click to open the list"
                          onClick={(e) => choose(d.name, rules, e)}
                          onMouseUp={(e) => e.button === 1 && choose(d.name, rules, e)}
                        >
                          {d.name}
                        </button>
                      </td>
                      <td className={`num${lvl !== null ? ` dash-heat-${lvl}` : ''}`}>{fmt(d.value)}</td>
                      {d.value2 !== undefined && <td className="num">{fmt2(d.value2)}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <ChartFill.Provider value={Boolean(heightPx)}>
            <Suspense fallback={<p className="hint">Drawing…</p>}>
              {stack ? (
                <Charts.Stacked chart={stack} fmt={fmt} onPick={drillable || onSelect ? pickStack : undefined} />
              ) : widget.kind === 'combo' ? (
                <Charts.Combo
                  data={drawn}
                  fmt={fmt}
                  fmt2={fmt2}
                  barLabel={widgetSubtitle(config)}
                  lineLabel={config.second?.label?.trim() || widgetSubtitle({ ...config, ...(config.second ?? {}) } as WidgetConfig)}
                  onPick={pick}
                />
              ) : widget.kind === 'bar' ? (
                <Charts.Bars data={drawn} fmt={fmt} onPick={pick} />
              ) : widget.kind === 'line' ? (
                <Charts.Line data={drawn} fmt={fmt} onPick={pick} />
              ) : (
                <Charts.Donut data={drawn} fmt={fmt} onPick={pick} />
              )}
            </Suspense>
            </ChartFill.Provider>
          )}
        </div>
      )}

      {/* The total under a chart is the figure the card would show as a
          number, so the two readings of the same question always agree. */}
      {!figure && !result?.error && hasRows && (
        <Drill className="dash-widget-total" enabled={drillable} to={url()}>
          {widgetSubtitle(config)}: <strong>{fmt(total)}</strong>{spanNote}
          {widget.kind === 'combo' && result?.total2 !== undefined && (
            <> · {config.second?.label?.trim() || 'line'}: <strong>{fmt2(result.total2)}</strong></>
          )}
          {stack && (result?.other ?? 0) > 0 && ` · ${fmt(result?.other ?? 0)} in columns not shown`}
        </Drill>
      )}
      {handles}
    </section>
  );
}

/** Rows × columns with each row's and column's total, the cells in a heat
    scale (darker = more). A cell, a row name or a column name is a part to
    pick like a bar. */
function MatrixTable({
  widget,
  matrix: m,
  total,
  fmt,
  isDim,
  choose,
}: {
  widget: DashboardWidget;
  matrix: NonNullable<WidgetResult['matrix']>;
  total: number;
  fmt: (n: number) => string;
  isDim: ((rules: WoFilterRule[] | null) => boolean) | null;
  choose: (label: string, rules: WoFilterRule[] | null, e?: Clickish) => void;
}) {
  const { config } = widget;
  const rowLabel = (v: string | null) => (v === null ? 'Not set' : m.row_time ? formatBucket(v, config.bucket) : v);
  const colLabel = (v: string | null) => v ?? 'Not set';
  const rowRules = (v: string | null): WoFilterRule[] | null =>
    m.row_time ? (v && config.time_field && config.metric !== 'duration' ? timeRules(config.time_field, v, config.bucket) : null) : config.group_field ? [bucketRule(config.group_field, v)] : null;
  const colRules = (v: string | null): WoFilterRule[] => (config.column_field ? [bucketRule(config.column_field, v)] : []);
  const cellRules = (r: string | null, c: string | null): WoFilterRule[] | null => {
    const rr = rowRules(r);
    return rr ? [...rr, ...colRules(c)] : null;
  };
  const values = m.cells.flat().filter((v): v is number => v !== null);
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 0;
  const pickProps = (label: string, rules: WoFilterRule[] | null) => ({
    onClick: (e: React.MouseEvent) => choose(label, rules, e),
    onMouseUp: (e: React.MouseEvent) => e.button === 1 && choose(label, rules, e),
  });

  return (
    <>
      <table className="ct dash-matrix">
        <thead>
          <tr>
            <th scope="col" />
            {m.cols.map((c) => (
              <th key={String(c)} scope="col" className="num">
                <button type="button" className={`dash-pick${isDim?.(colRules(c)) ? ' is-dim' : ''}`} {...pickProps(colLabel(c), colRules(c))}>
                  {colLabel(c)}
                </button>
              </th>
            ))}
            <th scope="col" className="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {m.rows.map((r, i) => (
            <tr key={String(r)}>
              <th scope="row">
                <button type="button" className={`dash-pick${isDim?.(rowRules(r)) ? ' is-dim' : ''}`} {...pickProps(rowLabel(r), rowRules(r))}>
                  {rowLabel(r)}
                </button>
              </th>
              {m.cells[i].map((v, j) => {
                const lvl = heatLevel(v, min, max);
                const rules = cellRules(r, m.cols[j]);
                return (
                  <td
                    key={j}
                    className={`num dash-mx-cell${lvl !== null ? ` dash-heat-${lvl}` : ''}${isDim?.(rules) ? ' is-dim' : ''}`}
                    title={`${rowLabel(r)} · ${colLabel(m.cols[j])}`}
                    {...(v !== null ? pickProps(`${rowLabel(r)} · ${colLabel(m.cols[j])}`, rules) : {})}
                  >
                    {v === null ? '' : fmt(v)}
                  </td>
                );
              })}
              <td className="num is-total">{fmt(m.row_totals[i])}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            {m.col_totals.map((v, j) => (
              <td key={j} className="num is-total">{fmt(v)}</td>
            ))}
            <td className="num is-total is-grand">{fmt(total)}</td>
          </tr>
        </tfoot>
      </table>
      {(m.more_rows > 0 || m.more_cols > 0) && (
        <p className="card-meta dash-matrix-more">
          {m.more_rows > 0 && `${m.more_rows} more row${m.more_rows === 1 ? '' : 's'}`}
          {m.more_rows > 0 && m.more_cols > 0 && ' and '}
          {m.more_cols > 0 && `${m.more_cols} more column${m.more_cols === 1 ? '' : 's'}`} not shown; the totals count them.
        </p>
      )}
    </>
  );
}
