// The Power BI / Excel batch of the dashboards (Elise, 2026-12-10), the pure
// half: the change against the period before, the colour a figure wears, the
// heat scale of a table or a matrix, the selection a chart click makes, and a
// card's numbers as a CSV. The browser and the API's email both read it.

import type { WoFilterRule, WoFilterSet } from './index';
import type { ClientUpdateSchedule } from './clientUpdates';
import { formatBucket, metricIsAdditive, type WidgetConfig, type WidgetKind, type WidgetResult } from './dashboards';

// ── Against the period before ────────────────────────────────────────────────

/** The change from `previous` to `now`: the difference and, when the period
    before was not zero, the percent. Null when there is nothing to compare. */
export function changeVsPrevious(now: number, previous: number | null | undefined): { diff: number; pct: number | null } | null {
  if (previous === null || previous === undefined || !Number.isFinite(previous) || !Number.isFinite(now)) return null;
  const diff = now - previous;
  return { diff, pct: previous === 0 ? null : (diff / Math.abs(previous)) * 100 };
}

export type Tone = 'good' | 'bad' | null;

/** Green when the figure moved the good way, red the other way, nothing when
    it did not move or the card says neither way is better. */
export function changeTone(config: Pick<WidgetConfig, 'good'>, diff: number): Tone {
  const good = config.good ?? 'up';
  if (good === 'neutral' || diff === 0) return null;
  return (diff > 0) === (good === 'up') ? 'good' : 'bad';
}

/** Red past the card's alert lines, green inside them when any is set. */
export function alertTone(config: Pick<WidgetConfig, 'alert_above' | 'alert_below'>, total: number): Tone {
  const above = config.alert_above;
  const below = config.alert_below;
  if (above === undefined && below === undefined) return null;
  if (above !== undefined && total > above) return 'bad';
  if (below !== undefined && total < below) return 'bad';
  return 'good';
}

// ── Heat scale ───────────────────────────────────────────────────────────────

/** 0 (lowest) to 4 (highest) for a cell between min and max; null for a
    blank. Five steps read at a glance; more do not. */
export function heatLevel(v: number | null | undefined, min: number, max: number): number | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  if (max <= min) return v > 0 ? 2 : 0;
  return Math.max(0, Math.min(4, Math.floor(((v - min) / (max - min)) * 4.999)));
}

// ── Click a chart, filter the board ──────────────────────────────────────────

/** What a click on one card picks: the card, and per picked part the rules
    that name it (several parts = any of them). */
export interface BoardSelection {
  widget_id: string;
  /** What the chip above the board says. */
  labels: string[];
  picks: WoFilterRule[][];
}

/** The parts picked, as ONE filter set: each part's rules ANDed, the parts
    ORed (AND binds tighter than OR, see compileFilters). */
export function selectionFilterSet(sel: BoardSelection | null | undefined): WoFilterSet | null {
  const picks = (sel?.picks ?? []).filter((p) => p.length > 0);
  if (picks.length === 0) return null;
  if (picks.length === 1) return { match: 'all', rules: picks[0] };
  return {
    match: 'all',
    rules: picks.flatMap((rules, i) =>
      rules.map((r, j) => {
        const { join: _join, ...bare } = r;
        return j === 0 ? (i === 0 ? bare : { ...bare, join: 'or' as const }) : { ...bare, join: 'and' as const };
      }),
    ),
  };
}

/** The selection after a click on one part. A plain click picks that part
    alone (or clears it when it was the only pick); with `add` (Ctrl / Cmd)
    the part joins or leaves the picks. A click on another card starts over. */
export function toggleSelection(
  sel: BoardSelection | null,
  widgetId: string,
  label: string,
  rules: WoFilterRule[],
  add: boolean,
): BoardSelection | null {
  const key = JSON.stringify(rules);
  const same = sel && sel.widget_id === widgetId ? sel : null;
  const at = same ? same.picks.findIndex((p) => JSON.stringify(p) === key) : -1;
  if (!add) {
    if (same && at >= 0 && same.picks.length === 1) return null;
    return { widget_id: widgetId, labels: [label], picks: [rules] };
  }
  if (!same) return { widget_id: widgetId, labels: [label], picks: [rules] };
  if (at >= 0) {
    const picks = same.picks.filter((_, i) => i !== at);
    const labels = same.labels.filter((_, i) => i !== at);
    return picks.length === 0 ? null : { ...same, picks, labels };
  }
  return { ...same, picks: [...same.picks, rules], labels: [...same.labels, label] };
}

// ── A card as a CSV ──────────────────────────────────────────────────────────

const cell = (v: unknown): string => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const line = (vals: unknown[]) => vals.map(cell).join(',');
const name = (v: string | null, config: WidgetConfig, time: boolean) =>
  v === null ? 'Not set' : time ? formatBucket(v, config.bucket) : v;

/** The card's numbers as the card draws them, one CSV (super admins only on
    the screen, Elise 2026-12-10). */
export function widgetCsv(widget: { label: string; kind: WidgetKind; config: WidgetConfig }, r: WidgetResult): string {
  const { config } = widget;
  const time = Boolean(config.time_field);
  const out: string[] = [];
  if (r.matrix) {
    const m = r.matrix;
    out.push(line(['', ...m.cols.map((c) => name(c, config, false)), 'Total']));
    m.rows.forEach((row, i) => out.push(line([name(row, config, m.row_time), ...m.cells[i].map((v) => v ?? ''), m.row_totals[i]])));
    out.push(line(['Total', ...m.col_totals, r.total]));
    return out.join('\r\n');
  }
  if (r.stack) {
    const parts = [...r.stack.series.map((s) => s ?? 'Not set'), 'Other'];
    out.push(line(['', ...parts, 'Total']));
    for (const c of r.stack.columns) out.push(line([name(c.value, config, time), ...c.parts, c.n]));
    return out.join('\r\n');
  }
  if (r.buckets.length === 0) {
    out.push(line([widget.label]));
    out.push(line([r.total]));
    if (r.previous !== undefined && r.previous !== null) out.push(line(['Period before', r.previous]));
    return out.join('\r\n');
  }
  const two = r.buckets2 && r.buckets2.length === r.buckets.length;
  out.push(line(['', widget.label, ...(two ? [config.second?.label || 'Line'] : [])]));
  r.buckets.forEach((b, i) => out.push(line([name(b.value, config, time), b.n, ...(two ? [r.buckets2![i].n] : [])])));
  if (r.other > 0 && metricIsAdditive(config.metric)) out.push(line(['Everything else', r.other]));
  out.push(line(['Total', r.total, ...(two ? [r.total2 ?? ''] : [])]));
  return out.join('\r\n');
}

// ── A dashboard by email (migration 0230) ────────────────────────────────────

/** One schedule: the board, emailed as the person who set it up sees it. */
export interface DashboardEmail {
  id: string;
  dashboard_id: string;
  created_by: { id: string; name: string };
  recipients: string[];
  /** null = "<Board> · <date>". */
  subject: string | null;
  schedule: ClientUpdateSchedule;
  next_run_at: string | null;
  last_sent_at: string | null;
  last_status: 'sent' | 'failed' | null;
  last_error: string | null;
  /** The person looking may change or remove it (theirs, or a super admin). */
  can_edit: boolean;
}

/** Most recipients one schedule may name. */
export const DASHBOARD_EMAIL_MAX_RECIPIENTS = 25;

/** The selection as rules that can be ANDed onto a list's own filters, for the
    list another card opens: one pick as it is; several picks of one field by
    "is" as one "is any of"; anything else cannot be written that way (null),
    and the list opens without it. */
export function selectionRules(sel: BoardSelection | null | undefined): WoFilterRule[] | null {
  const picks = (sel?.picks ?? []).filter((p) => p.length > 0);
  if (picks.length === 0) return [];
  if (picks.length === 1) return picks[0];
  const field = picks[0][0].field;
  const plain = picks.every((p) => p.length === 1 && p[0].field === field && p[0].op === 'eq' && typeof p[0].value === 'string');
  if (!plain) return null;
  return [{ field, op: 'in', value: picks.map((p) => String(p[0].value)) }];
}
