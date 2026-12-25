// A client's dashboard (migration 0256, /green-thumb): a page on its own, no
// OBI menus. Every row is in the browser (shared/clientReport.ts does the
// counting), so one click filters the whole page at once and a double click
// opens the work orders behind the mark. A chart keeps all its bars when one
// is picked and fades the others. The selection lives in the address bar.
//
// The sections are stacked on one page; the tabs jump to them, and dragging a
// tab moves its section for that person only (user_pref report.<code>.order).

import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  NOT_IN_OBI,
  OBI_TIME_ZONE,
  REPORT_ASKS,
  REPORT_FOLLOW_KINDS,
  filterFollowUps,
  REPORT_DIMS,
  REPORT_ON_SITE_HOURS,
  REPORT_FILTER_KEYS,
  REPORT_INVOICING_COUNTED,
  REPORT_CHECKS,
  REPORT_FIX_JUDGED,
  REPORT_LEVELS,
  REPORT_P1_HOURS,
  isReportP1,
  REPORT_RECURRING,
  REPORT_PROJECT_FROM,
  REPORT_REPEAT_DAYS,
  REPORT_STORE_ANSWERS,
  reportAnswered,
  reportStoreProblem,
  reportToCall,
  reportOneAsset,
  reportRecurring,
  reportOfSize,
  reportRecurringOf,
  type ReportRecurring,
  type ReportRepeatKind,
  type ReportSize,
  reportLevel,
  REPORT_FIX_WHY,
  reportJudged,
  type ReportAsk,
  type ReportFollowChannel,
  type ReportFollowKind,
  type ReportFollowUp,
  type ReportCheck,
  type ReportShare,
  type ReportTiming,
  REPORT_PROPOSALS,
  REPORT_RANGES,
  clientReport,
  countReport,
  filterReport,
  isReportMonth,
  makeReportRange,
  readReportRange,
  reportValue,
  reportAmount,
  reportAverage,
  reportGroups,
  reportHour,
  reportHoursOf,
  reportMedian,
  reportRejectOpen,
  reportResendDays,
  reportOutliers,
  REPORT_WORKDAY,
  reportStats,
  reportMonths,
  reportPace,
  addReport,
  reportPicked,
  reportPicks,
  toggleReport,
  type ClientReportResponse,
  type ClientReportRow,
  type ReportDim,
  type ReportFilters,
  type ReportGroupBy,
  type ReportGroup,
  type ReportHours,
  type ReportMoney,
  type ReportRange,
} from '@theone/shared';
import { ApiRequestError, getClientReport, getClientReportWorkOrder } from '../api/client';
import { Icon, IconSprite } from '../components/Icon';
import { SearchSelect } from '../components/ui/SearchSelect';
import { MEASURED } from '../lib/clientReportMeasures';
import { applyNavOrder, moveNavTab, useNavOrder } from '../lib/navOrder';
import { OBI_HEADER_LOGO, OBI_HEADER_LOGO_SRCSET } from '../lib/brand';
import { useTheme } from '../theme/ThemeProvider';
import '../styles/client-report.css';

const REFRESH_MS = 60_000;
const num = (n: number) => n.toLocaleString('en-US');
const jobs = (n: number) => `${num(n)} work order${n === 1 ? '' : 's'}`;
const pct = (n: number, of: number) => {
  if (!of) return '0%';
  const p = (n / of) * 100;
  return p > 0 && p < 1 ? '<1%' : p > 99 && p < 100 ? '>99%' : `${Math.round(p)}%`;
};
const usd = (n: number | null, cents = false) =>
  n === null ? '–' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
/** For the figure on a bar: $950, $3.4K, $378K. */
const usdShort = (n: number) => (Math.abs(n) < 1000 ? usd(n) : `${n < 0 ? '-' : ''}$${(Math.abs(n) / 1000).toFixed(Math.abs(n) < 10_000 ? 1 : 0)}K`);
/** 32 minutes, 5 hours, 1.1 days. */
const days = (n: number | null) => {
  if (n === null) return '–';
  const m = Math.round(n * 1440);
  if (m < 60) return m < 1 ? 'under 1 minute' : `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.round(n * 24);
  return h < 24 ? `${h} hour${h === 1 ? '' : 's'}` : `${n.toFixed(1)} days`;
};
/** Next to a limit an hour is too coarse: 52 minutes, 3 h 52 min, 1.1 days. */
const took = (n: number | null) => {
  if (n === null) return '–';
  const m = Math.round(n * 1440);
  return m < 60 ? days(n) : m < 1440 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${n.toFixed(1)} days`;
};
const daysShort = (n: number) => (n * 1440 < 59.5 ? `${Math.round(n * 1440)}m` : n < 1 ? `${Math.round(n * 24)}h` : `${n.toFixed(1)}d`);
const utc = (ymd: string) => new Date(`${ymd.length === 7 ? `${ymd}-01` : ymd}T12:00:00Z`);
const monthShort = (m: string) => utc(m).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
const monthLong = (m: string) => utc(m).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayText = (d: string) => utc(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const stamp = (at: string | null) =>
  at ? new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: OBI_TIME_ZONE }) : 'Not recorded';

/** In the store's own time, as the day is judged. */
const stampThere = (at: string | null, zone: string) =>
  at ? new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone, timeZoneName: 'short' }) : null;

const DIM_LABEL: Record<ReportDim, string> = {
  period: 'Any time',
  acceptance: 'Accepted',
  stage: 'Progress',
  eco: 'Ecotrak status',
  obi: 'OBI status',
  state: 'State',
  trade: 'Trade',
  priority: 'Priority',
  place: 'Location',
  proposal: 'Proposal',
  ask: 'Why we sent a proposal',
  invoicing: 'Invoicing',
  city: 'City',
  invoice_status: 'Invoice status',
  ivr: 'Check-in vs scheduled day',
  ivr_due: 'Check-in vs due date',
  sched_due: 'Scheduled day vs due date',
  fix: 'First time fix',
  fix_why: 'Why we went back',
  repeat: 'Repeat call',
  asset: 'What was repaired',
  store: 'Store feedback',
};
/** The filters always on show; the rest wait behind More filters, unless one is on. */
const MAIN_FILTERS: readonly string[] = ['period', 'place', 'state', 'trade', 'priority', 'acceptance', 'stage', 'eco'];
const RANGE_LABEL: Record<ReportRange, string> = {
  invoiced: 'Total invoiced', cost: 'Cost', quote: 'Quote total', profit: 'Profit', accept_hours: 'Time to accept', complete_days: 'Completion time', invoice_days: 'Time to invoice',
};
const rangeUnit = (k: ReportRange) => (k === 'accept_hours' ? 'hour' : k === 'complete_days' || k === 'invoice_days' ? 'day' : null);
const rangeText = (k: ReportRange, v: string) => {
  const { low, high } = readReportRange(v);
  const t = (n: number) => (rangeUnit(k) ? `${num(n)} ${rangeUnit(k)}${n === 1 ? '' : 's'}` : usd(n, n % 1 !== 0));
  return `${RANGE_LABEL[k]}: ${low === null ? `up to ${t(high ?? 0)}` : high === null ? `${t(low)} or more` : `${t(low)} to ${t(high)}`}`;
};
const GROUP_BY: readonly (readonly [ReportGroupBy, string])[] = [['month', 'By month'], ['state', 'By state'], ['trade', 'By trade'], ['priority', 'By priority']];
type ReportTime = 'quote_days' | 'approval_days' | 'accept_days' | 'complete_days' | 'invoice_days' | 'cycle_days';
const PERIODS: [string, string][] = [['last:7', 'Last 7 days'], ['last:30', 'Last 30 days'], ['last:90', 'Last 90 days']];
const periodText = (p: string) => PERIODS.find(([k]) => k === p)?.[1] ??
  (p.includes('..') ? p.split('..').map(dayText).join(' to ') : p.length === 10 ? dayText(p) : isReportMonth(p) ? reportPicks(p).map(monthLong).join(', ') : p);
const pickText = (f: ReportFilters) =>
  REPORT_FILTER_KEYS.filter((d) => f[d])
    .map((d) => (d === 'period' ? periodText(f.period!) : d in RANGE_LABEL ? rangeText(d as ReportRange, f[d]!) : d === 'text' ? `“${f.text!.trim()}”` : reportPicks(f[d]).join(', ')))
    .join(' · ');

const ACCEPT_COLOR: Record<string, string> = { Accepted: 'var(--chart-1)', 'Not accepted': 'var(--chart-2)', 'Waiting for us': 'var(--chart-3)' };
const ACCEPT_ORDER = ['Accepted', 'Waiting for us', 'Not accepted'];

const PROPOSAL_COLOR: Record<string, string> = {
  Approved: 'var(--chart-6)', Rejected: 'var(--chart-4)', 'Waiting for an answer': 'var(--chart-2)', 'Not sent yet': 'var(--chart-5)', 'Not needed': 'var(--chart-other)',
};

const STORE_COLOR: Record<string, string> = { Happy: 'var(--chart-6)', 'Problem resolved': 'var(--chart-3)', 'Problem reported': 'var(--chart-4)', 'Not part of our work': 'var(--chart-other)' };
const FIX_COLOR: Record<string, string> = { 'Fixed first time': 'var(--chart-6)', 'More than one visit': 'var(--chart-4)', 'No check-in recorded': 'var(--chart-other)' };

const TIMINGS: readonly ReportTiming[] = ['on', 'early', 'late'];
const TIMING_COLOR: Record<ReportTiming, string> = { on: 'var(--chart-6)', early: 'var(--chart-1)', late: 'var(--chart-4)' };
const TIMING_LABEL: Record<ReportTiming, string> = { on: 'On time', early: 'Early', late: 'Late' };
/** Inside a column there is room for one or two words; the title says which dates. */
const CHECK_SHORT = new Map<string, string>([['Fixed first time', 'First visit'], ['More than one visit', 'More visits'], ...Object.values(REPORT_CHECKS).flatMap((c) => TIMINGS.map((t) => [c[t], TIMING_LABEL[t]] as const))]);
const checkColor = (c: ReportCheck) => (name: string) =>
  TIMING_COLOR[TIMINGS.find((t) => REPORT_CHECKS[c][t] === name)!] ?? 'var(--chart-7)';

interface Marks {
  /** One click: filter the page. Ctrl (or Cmd) + click: add to what is picked
      in the chart. Double click (or Shift+Enter): the records. */
  on: (pick: ReportFilters, except?: ReportDim[]) => { onClick: (e: MouseEvent) => void };
}

/** The wait tells a click from the first half of a double click, so opening
    the records never flashes the page through a filter. */
const DOUBLE_MS = 230;
function useMarks(toggle: (p: ReportFilters, add?: boolean) => void, open: (p: ReportFilters, except: ReportDim[]) => void): Marks {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const waiting = useRef<ReportFilters | null>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    on: (pick, except = Object.keys(pick) as ReportDim[]) => ({
      onClick: (e) => {
        clearTimeout(timer.current);
        const before = waiting.current;
        waiting.current = null;
        if (e.ctrlKey || e.metaKey) {
          // A click still waiting for its double is a click: it goes first.
          if (before) toggle(before);
          toggle(pick, true);
        } else if (e.shiftKey || e.detail >= 2) open(pick, except);
        else if (e.detail === 0) toggle(pick);
        else {
          waiting.current = pick;
          timer.current = setTimeout(() => { waiting.current = null; toggle(pick); }, DOUBLE_MS);
        }
      },
    }),
  };
}

/** One tooltip for every mark: whatever carries data-tip. */
function Tip() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  useEffect(() => {
    const show = (e: Event) => {
      const el = (e.target as Element | null)?.closest?.('[data-tip]');
      if (!el) return setTip(null);
      const r = el.getBoundingClientRect();
      setTip({ text: el.getAttribute('data-tip')!, x: Math.min(Math.max(r.left + r.width / 2, 110), window.innerWidth - 110), y: r.top });
    };
    const hide = () => setTip(null);
    document.addEventListener('pointerover', show);
    document.addEventListener('focusin', show);
    document.addEventListener('scroll', hide, true);
    return () => {
      document.removeEventListener('pointerover', show);
      document.removeEventListener('focusin', show);
      document.removeEventListener('scroll', hide, true);
    };
  }, []);
  return tip ? <div className="crp-tip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div> : null;
}

/** The names and numbers drawn on the charts: one switch for the page and one
    on each chart. Remembered in this browser. */
interface Labels { all: boolean; except: string[] }
const LABELS_KEY = 'theone.report.labels';
const readLabels = (): Labels => {
  try {
    const v = JSON.parse(localStorage.getItem(LABELS_KEY) ?? '') as Partial<Labels> | null;
    return { all: v?.all !== false, except: Array.isArray(v?.except) ? v.except : [] };
  } catch {
    return { all: true, except: [] };
  }
};
const LabelsContext = createContext<{ on: (chart: string) => boolean; flip: (chart: string) => void }>({ on: () => true, flip: () => undefined });

/** `chart` names a card that draws one, and gives it its own labels button. */
function Card({ title, note, chart, children }: { title: string; note?: ReactNode; chart?: string; children: ReactNode }) {
  const labels = useContext(LabelsContext);
  const on = !chart || labels.on(chart);
  return (
    <section className={`crp-card${on ? '' : ' is-bare'}`}>
      <header>
        <h3>{title}</h3>
        {(note || chart) && (
          <span className="crp-tools">
            {note && <span className="crp-note">{note}</span>}
            {chart && (
              <button type="button" className="crp-icon crp-labels" aria-pressed={on} aria-label={`Labels on ${title}`} data-tip={on ? 'Hide labels' : 'Show labels'} onClick={() => labels.flip(chart)}>
                <Icon name="tag" size={14} />
              </button>
            )}
          </span>
        )}
      </header>
      {children}
    </section>
  );
}

/** `whole` is the same figure without the filters, drawn only while there are some. */
function Kpi({ label, value, note, whole, active, ...mark }: { label: string; value: string; note: string; whole?: string; active?: boolean; onClick?: (e: MouseEvent) => void }) {
  const inner = (
    <>
      <span className="crp-kpi-label">{label}</span>
      <span className="crp-kpi-value">{value}</span>
      <span className="crp-kpi-note">{note}</span>
      {whole !== undefined && <span className="crp-kpi-note is-whole">Without filters: {whole}</span>}
    </>
  );
  return mark.onClick ? (
    <button type="button" className={`crp-kpi${active ? ' is-on' : ''}`} aria-pressed={active} {...mark}>{inner}</button>
  ) : (
    <div className="crp-kpi">{inner}</div>
  );
}

/** Stacked columns: one per month, one part per value of `dim`. */
function MonthColumns({ rows, months, today, dim, order, color, filters, marks, average, under }: {
  rows: ClientReportRow[];
  months: string[];
  today: string;
  dim: 'acceptance' | 'eco' | 'obi' | 'state' | 'trade' | 'proposal' | 'fix' | 'store' | ReportCheck;
  order: string[];
  color: (name: string) => string;
  filters: ReportFilters;
  marks: Marks;
  average?: number | null;
  /** A second line under each month's name. */
  under?: (month: string, n: number) => string;
}) {
  const by = new Map<string, Map<string, number>>(months.map((m) => [m, new Map()]));
  for (const r of rows) {
    const m = by.get(r.month);
    m?.set(reportValue(r, dim), (m.get(reportValue(r, dim)) ?? 0) + 1);
  }
  const total = (m: string) => [...by.get(m)!.values()].reduce((a, b) => a + b, 0);
  const max = Math.max(1, average ?? 0, ...months.map(total));
  const month = isReportMonth(filters.period) ? filters.period : undefined;
  return (
    <div className="crp-cols" style={{ '--n': months.length } as CSSProperties}>
      {average ? (
        <div className="crp-avg" style={{ '--at': average / max } as CSSProperties}>
          <span>Average {num(Math.round(average))}</span>
        </div>
      ) : null}
      {months.map((m) => {
        const n = total(m);
        return (
          <div key={m} className={`crp-col${month && !reportPicked(month, m) ? ' is-dim' : ''}`}>
            <div className="crp-col-plot">
              <span className="crp-col-n">{num(n)}</span>
              {/* The stack has the total's exact height; thin parts take their minimum from the thick ones. */}
              <div className="crp-stack" style={{ height: `calc(var(--plot) * ${n / max})` }}>
              {order
                .filter((name) => by.get(m)!.get(name))
                .reverse()
                .map((name) => {
                  const k = by.get(m)!.get(name)!;
                  return (
                    <button
                      key={name}
                      type="button"
                      className={`crp-seg${filters[dim] && !reportPicked(filters[dim], name) ? ' is-dim' : ''}`}
                      style={{ flexGrow: k, background: color(name) }}
                      aria-label={`${monthLong(m)}, ${name}: ${jobs(k)}`}
                      data-tip={`${monthLong(m)} · ${name}: ${jobs(k)} (${pct(k, n)})`}
                      {...marks.on({ period: m, [dim]: name })}
                    >
                      <span className="crp-seg-l"><i>{CHECK_SHORT.get(name) ?? name}</i><b>{num(k)}</b></span>
                    </button>
                  );
                })}
              </div>
            </div>
            <button type="button" className="crp-col-m" aria-pressed={reportPicked(month, m)} data-tip={`${monthLong(m)}: ${jobs(n)}`} {...marks.on({ period: m })}>
              {monthShort(m)}
              {(m.endsWith('-01') || m === months[0]) && <em>{m.slice(0, 4)}</em>}
              {m === today.slice(0, 7) && <em>so far</em>}
              {under && <em className="crp-under">{under(m, n)}</em>}
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** Totals per status. The swatches are the key of the columns beside it. */
function StatusBars({ rows, dim, order, color, plain, limit, filters, marks }: {
  rows: ClientReportRow[];
  dim: 'eco' | 'obi' | 'state' | 'trade' | 'place' | 'proposal' | 'invoicing' | 'fix' | 'fix_why' | 'asset' | 'store' | ReportCheck;
  order: readonly string[];
  color: (name: string) => string;
  /** One color for every bar: no swatches. */
  plain?: boolean;
  /** A long list, in two columns: only the first ones, and the one picked. */
  limit?: number;
  filters: ReportFilters;
  marks: Marks;
}) {
  const n = new Map(countReport(rows, dim).map((c) => [c.name, c.n]));
  const max = Math.max(1, ...n.values());
  const all = order.filter((name) => n.get(name) || reportPicked(filters[dim], name));
  if (plain && dim !== 'invoicing') all.sort((a, b) => (n.get(b) ?? 0) - (n.get(a) ?? 0));
  const shown = limit ? all.filter((name, i) => i < limit || reportPicked(filters[dim], name)) : all;
  if (!shown.length) return <p className="crp-empty">Nothing matches these filters.</p>;
  return (
    <ul className={`crp-bars${plain ? ' is-plain' : ''}${limit ? ' is-two' : ''}`}>
      {shown.map((name) => {
        const k = n.get(name) ?? 0;
        return (
          <li key={name}>
            <button
              type="button"
              className={`crp-bar${filters[dim] && !reportPicked(filters[dim], name) ? ' is-dim' : ''}`}
              aria-pressed={reportPicked(filters[dim], name)}
              data-tip={`${name}: ${jobs(k)} (${pct(k, rows.length)})`}
              {...marks.on({ [dim]: name })}
            >
              {!plain && <i style={{ background: color(name) }} />}
              <span className="crp-bar-name">{name}</span>
              <span className="crp-bar-track"><b style={{ width: `${(k / max) * 100}%`, background: color(name) }} /></span>
              <span className="crp-bar-n">{num(k)}</span>
              <span className="crp-bar-p">{pct(k, rows.length)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

type Col = 'ask' | 'store' | 'store_note' | 'store_on' | 'asset' | 'problem_type' | 'description' | 'reopened' | 'repeat' | 'repeat_of' | 'nte_first' | 'nte_sent' | 'nte' | 'quote_sent_at' | 'quote_days' | 'approval_days' | 'respond_days' | 'visits' | 'fix' | 'fix_why' | 'hours' | 'scheduled_at' | 'due_at' | 'checked_in_at' | ReportCheck | 'revisions' | 'accepted_at' | 'accept_days' | 'completed_at' | 'complete_days' | 'cycle_days' | 'ready_at' | 'submitted_at' | 'invoice_days' | 'invoice_status' | 'inv_rejected_at' | 'resent_at' | 'resend_days' | 'cost' | 'quote' | 'invoiced' | 'profit' | 'proposal' | 'wo' | 'obi_wo' | 'assigned_at' | 'place' | 'state' | 'trade' | 'priority' | 'acceptance' | 'eco' | 'obi';
const COLS: [Col, string][] = [
  ['wo', 'Ecotrak WO #'], ['obi_wo', 'OBI WO #'], ['assigned_at', 'Received'], ['place', 'Location'], ['state', 'State'], ['trade', 'Trade'],
  ['priority', 'Priority'], ['acceptance', 'Accepted'], ['eco', 'Status on Ecotrak'], ['obi', 'Status in OBI'],
  ['proposal', 'Proposal'], ['ask', DIM_LABEL.ask], ['quote_sent_at', 'Quote sent'], ['quote_days', 'Quote turnaround'], ['approval_days', 'Client approval time'], ['revisions', 'Times revised'], ['nte_first', 'NTE at the start'], ['nte_sent', 'NTE when sent'], ['nte', 'NTE now'], ['quote', 'Quote'], ['cost', 'Cost'], ['invoiced', 'Invoiced'], ['profit', 'Profit'],
  ['accepted_at', 'Accepted on'], ['accept_days', 'Time to accept'], ['hours', 'Assigned during'], ['completed_at', 'Completed'], ['complete_days', 'Completion time'], ['ready_at', 'Completed'], ['submitted_at', 'Invoice submitted'], ['invoice_days', 'Time to invoice'], ['cycle_days', 'Received to invoiced'], ['invoice_status', 'Invoice on Ecotrak'],
  ['inv_rejected_at', 'Invoice rejected on'], ['resent_at', 'Sent again on'], ['resend_days', 'Time to send again'],
  ['due_at', 'Due date'], ['scheduled_at', 'Scheduled'], ['checked_in_at', 'First check-in'], ['respond_days', 'Assigned to check-in'],
  ['visits', 'Visits'], ['fix', DIM_LABEL.fix], ['fix_why', DIM_LABEL.fix_why],
  ['asset', DIM_LABEL.asset], ['problem_type', 'Problem'], ['description', 'Request'], ['reopened', 'Times reopened'], ['repeat', DIM_LABEL.repeat], ['repeat_of', 'Repeat of'],
  ['store_on', 'Called on'], ['store', DIM_LABEL.store], ['store_note', 'What the store said'],
  ['ivr', DIM_LABEL.ivr], ['ivr_due', DIM_LABEL.ivr_due], ['sched_due', DIM_LABEL.sched_due],
];
const MONEY_COLS: readonly Col[] = ['nte_first', 'nte_sent', 'nte', 'quote', 'cost', 'invoiced', 'profit'];
/** Figures to the right, and what a list is worth sorting by from the top. */
const NUM_COLS: readonly Col[] = ['reopened', 'quote_days', 'approval_days', 'respond_days', 'visits', 'revisions', ...MONEY_COLS, 'accept_days', 'invoice_days', 'resend_days', 'complete_days', 'cycle_days'];
const DATE_COLS: readonly Col[] = ['quote_sent_at', 'assigned_at', 'accepted_at', 'ready_at', 'completed_at', 'submitted_at', 'inv_rejected_at', 'resent_at', 'due_at', 'scheduled_at', 'checked_in_at'];
type ListKind = ReportCheck | 'ask' | 'store' | 'tocall' | 'repeat' | 'recurring' | 'turnaround' | 'approval' | 'nte' | 'raised' | 'unsent' | 'fix' | 'p1' | 'unvisited' | 'outliers' | 'revised' | 'accept' | 'completion' | 'cycle' | 'volume' | 'money' | 'proposals' | 'invoicing' | 'resend' | 'rejected';
const DRAWER_COLS: Record<ListKind, Col[]> = {
  ivr: ['wo', 'place', 'scheduled_at', 'checked_in_at', 'ivr'],
  ivr_due: ['wo', 'place', 'due_at', 'checked_in_at', 'ivr_due'],
  sched_due: ['wo', 'place', 'due_at', 'scheduled_at', 'sched_due'],
  repeat: ['wo', 'assigned_at', 'place', 'asset', 'description', 'repeat', 'repeat_of'],
  store: ['wo', 'place', 'store_on', 'store', 'store_note'],
  tocall: ['wo', 'place', 'trade', 'completed_at', 'store'],
  recurring: ['wo', 'assigned_at', 'problem_type', 'description', 'reopened', 'invoiced'],
  turnaround: ['wo', 'place', 'trade', 'checked_in_at', 'quote_sent_at', 'quote_days'],
  approval: ['wo', 'place', 'trade', 'quote_sent_at', 'proposal', 'approval_days'],
  ask: ['wo', 'place', 'checked_in_at', 'quote_sent_at', 'nte_sent', 'quote', 'approval_days'],
  nte: ['wo', 'place', 'quote_sent_at', 'nte_sent', 'quote', 'proposal'],
  raised: ['wo', 'place', 'eco', 'nte_first', 'nte'],
  unsent: ['wo', 'place', 'trade', 'assigned_at', 'eco', 'obi'],
  p1: ['wo', 'place', 'trade', 'assigned_at', 'checked_in_at', 'respond_days'],
  unvisited: ['wo', 'place', 'priority', 'assigned_at', 'eco'],
  fix: ['wo', 'place', 'trade', 'completed_at', 'visits', 'fix', 'fix_why'],
  accept: ['wo', 'place', 'trade', 'assigned_at', 'accepted_at', 'accept_days'],
  outliers: ['wo', 'place', 'trade', 'assigned_at', 'accepted_at', 'accept_days', 'hours'],
  completion: ['wo', 'place', 'trade', 'assigned_at', 'completed_at', 'complete_days'],
  cycle: ['wo', 'place', 'assigned_at', 'submitted_at', 'cycle_days'],
  volume: ['wo', 'assigned_at', 'place', 'eco', 'obi'],
  money: ['wo', 'place', 'quote', 'cost', 'invoiced', 'profit'],
  revised: ['wo', 'assigned_at', 'place', 'proposal', 'revisions', 'quote'],
  proposals: ['wo', 'assigned_at', 'place', 'proposal', 'quote'],
  invoicing: ['wo', 'place', 'ready_at', 'submitted_at', 'invoice_days', 'invoice_status'],
  resend: ['wo', 'place', 'invoiced', 'inv_rejected_at', 'resent_at', 'resend_days'],
  rejected: ['wo', 'place', 'eco', 'invoiced', 'inv_rejected_at', 'resend_days'],
};
const HOURS_NAME: Record<ReportHours, string> = { all: 'All', normal: 'Normal hours', after: 'After hours' };
/** The list has one line per job, so it shows the last rejection. */
const lastReject = (r: ClientReportRow) => r.invoice_rejects[r.invoice_rejects.length - 1];
const cell = (r: ClientReportRow, c: Col): string | number | null =>
  c === 'inv_rejected_at' ? lastReject(r)?.rejected_at ?? null : c === 'resent_at' ? lastReject(r)?.resent_at ?? null : c === 'resend_days' ? lastReject(r)?.days ?? null : c === 'hours' ? HOURS_NAME[reportHoursOf(r)] : c === 'profit' || c === 'respond_days' ? reportAmount(r, c) : c === 'invoice_days' ? r.invoice_days ?? r.waiting_days : r[c];
const cellText = (r: ClientReportRow, c: Col, timed?: boolean): ReactNode => {
  if (c === 'assigned_at') return timed ? stamp(r.assigned_at) : dayText(r.day);
  if (c === 'obi_wo') return r.obi_wo ?? NOT_IN_OBI;
  if (MONEY_COLS.includes(c)) return usd(cell(r, c) as number | null, true);
  if (c === 'ready_at' || c === 'completed_at' || c === 'accepted_at' || c === 'quote_sent_at') return r[c] ? stamp(r[c]) : '–';
  if (c === 'inv_rejected_at') return lastReject(r) ? stamp(lastReject(r).rejected_at) : '–';
  if (c === 'resent_at') return !lastReject(r) ? '–' : lastReject(r).open ? 'Not yet' : lastReject(r).resent_at ? stamp(lastReject(r).resent_at) : 'Not recorded';
  if (c === 'resend_days') return lastReject(r)?.open ? `${days(lastReject(r).days)} so far` : days(lastReject(r)?.days ?? null);
  if (c === 'respond_days') return took(cell(r, c) as number | null);
  if (c === 'checked_in_at' && timed) return r.checked_in_at ? stamp(r.checked_in_at) : 'None';
  if (c === 'scheduled_at' || c === 'due_at' || c === 'checked_in_at') return stampThere(r[c], r.zone) ?? (c === 'scheduled_at' ? 'Not set by us' : c === 'due_at' ? 'Not recorded' : 'None');
  if (c === 'accept_days' || c === 'complete_days' || c === 'cycle_days' || c === 'quote_days' || c === 'approval_days') return days(r[c]);
  if (c === 'description') return <span className="crp-text">{r.description || '–'}</span>;
  if (c === 'store_note') return <span className="crp-text">{r.store_note || '–'}</span>;
  if (c === 'store_on') return r.store_on ? dayText(r.store_on) : '–';
  if (c === 'reopened') return r.reopened || '–';
  if (c === 'revisions') return r.rejections ? r.revisions : '–';
  if (c === 'submitted_at') return r.submitted_at ? stamp(r.submitted_at) : 'Not yet';
  if (c === 'invoice_days') return r.waiting_days !== null ? `${days(r.waiting_days)} so far` : days(r.invoice_days);
  return cell(r, c) ?? '–';
};
const PAGE = 25;

function RowsTable({ rows, kind, first, onOpen }: { rows: ClientReportRow[]; kind?: ListKind; /** Rows shown until View more, which brings them all. */ first?: number; onOpen: (wo: string) => void }) {
  const [sort, setSort] = useState<{ col: Col; up: boolean }>({ col: kind === 'invoicing' ? 'invoice_days' : kind === 'resend' || kind === 'rejected' ? 'resend_days' : kind === 'revised' ? 'revisions' : kind === 'accept' || kind === 'outliers' ? 'accept_days' : kind === 'completion' ? 'complete_days' : kind === 'cycle' ? 'cycle_days' : kind === 'p1' ? 'respond_days' : kind === 'turnaround' ? 'quote_days' : kind === 'approval' ? 'approval_days' : 'assigned_at', up: false });
  const [limit, setLimit] = useState(first ?? PAGE);
  const cols = kind ? COLS.filter(([c]) => DRAWER_COLS[kind].includes(c)) : COLS.filter(([c]) => c !== 'ready_at' && c !== 'hours' && c !== 'description' && c !== 'inv_rejected_at' && c !== 'resent_at' && c !== 'resend_days');
  const sorted = useMemo(
    () =>
      [...rows].sort((a, b) => {
        const [x, y] = [cell(a, sort.col), cell(b, sort.col)];
        // Not recorded goes last either way.
        if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
        return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true })) * (sort.up ? 1 : -1);
      }),
    [rows, sort],
  );
  if (!rows.length) return <p className="crp-empty">Nothing matches these filters.</p>;
  return (
    <>
      <div className="crp-tablewrap">
        <table className="crp-table">
          <thead>
            <tr>
              {cols.map(([c, label]) => (
                <th key={c} className={NUM_COLS.includes(c) ? 'is-num' : undefined} aria-sort={sort.col === c ? (sort.up ? 'ascending' : 'descending') : 'none'}>
                  <button type="button" onClick={() => setSort({ col: c, up: sort.col === c ? !sort.up : !DATE_COLS.includes(c) && !NUM_COLS.includes(c) })}>
                    {label}
                    {sort.col === c && <Icon name={sort.up ? 'chev-u' : 'chev-d'} size={12} />}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.slice(0, limit).map((r) => (
              <tr key={r.wo} onClick={() => onOpen(r.wo)}>
                {cols.map(([c]) => (
                  <td key={c} className={NUM_COLS.includes(c) ? 'is-num' : undefined}>
                    {c === 'wo' ? (
                      <button type="button" className="crp-link" onClick={(e) => { e.stopPropagation(); onOpen(r.wo); }}>{r.wo}</button>
                    ) : kind === 'outliers' && c === 'accept_days' ? took(r.accept_days) : cellText(r, c, kind === 'accept' || kind === 'outliers' || kind === 'completion' || kind === 'p1' || kind === 'turnaround' || kind === 'unvisited')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {first ? sorted.length > first && (
        <button type="button" className="crp-btn crp-more" onClick={() => setLimit(limit > first ? first : Infinity)}>{limit > first ? 'View less' : `View more (${num(sorted.length - first)})`}</button>
      ) : sorted.length > limit && (
        <button type="button" className="crp-btn crp-more" onClick={() => setLimit(limit + 100)}>Show more ({num(sorted.length - limit)} left)</button>
      )}
    </>
  );
}

function Detail({ code, wo }: { code: string; wo: string }) {
  const q = useQuery({ queryKey: ['client-report', code, 'wo', wo], queryFn: () => getClientReportWorkOrder(code, wo) });
  if (q.isPending) return <p className="crp-empty">Loading…</p>;
  if (q.isError) return <p className="crp-empty" role="alert">{(q.error as Error).message}</p>;
  const d = q.data;
  const o = d.obi_details;
  const fact = (label: string, value: ReactNode) => (
    <div>
      <dt>{label}</dt>
      <dd>{value || 'Not filled'}</dd>
    </div>
  );
  return (
    <div className="crp-detail">
      <p className="crp-desc">{o?.description || d.problem || 'No description'}</p>
      <dl>
        {fact('Status in OBI', d.obi)}
        {fact('Status on Ecotrak', d.eco)}
        {fact('Location', d.place)}
        {o && fact('Address', o.address)}
        {fact('Trade', d.trade)}
        {fact('Priority', d.priority)}
        {o && fact('Dispatcher', o.assignee)}
        {o && fact('Client NTE', o.nte === null ? '' : o.nte.toLocaleString('en-US', { style: 'currency', currency: 'USD' }))}
        {fact('Received', stamp(d.assigned_at))}
        {fact('Accepted', d.accepted_at ? stamp(d.accepted_at) : 'Not recorded')}
        {d.eco === 'Completed' && fact('Completed', stamp(d.completed_at))}
        {fact('Due date on Ecotrak', stampThere(d.due_at, d.zone) ?? 'Not recorded')}
        {fact('Scheduled by us', stampThere(d.scheduled_at, d.zone) ?? 'No date set')}
        {fact('First check-in', stampThere(d.checked_in_at, d.zone) ?? 'None')}
        {d.assigned_at && d.checked_in_at && fact('Assigned to check-in', took((Date.parse(d.checked_in_at) - Date.parse(d.assigned_at)) / 86_400_000))}
        {(Object.keys(REPORT_CHECKS) as ReportCheck[]).map((c) => fact(DIM_LABEL[c], d[c]))}
        {fact(DIM_LABEL.asset, d.asset)}
        {fact('Visits', num(d.visits))}
        {d.reopened > 0 && fact('Reopened after completion', `${num(d.reopened)} time${d.reopened === 1 ? '' : 's'}`)}
        {fact(DIM_LABEL.fix, d.fix)}
        {d.visits > 1 && fact(DIM_LABEL.fix_why, d.fix_why)}
        {d.eco === 'Completed' && fact(DIM_LABEL.store, d.store)}
        {d.store_on && fact('Store called on', dayText(d.store_on))}
        {d.store_note && fact('What the store said', d.store_note)}
        {(d.submitted_at || d.eco === 'Completed') && fact('Invoice submitted', d.submitted_at ? stamp(d.submitted_at) : 'Not yet')}
        {d.invoice_days !== null && fact('Time to invoice', days(d.invoice_days))}
        {d.invoice_status && fact('Invoice on Ecotrak', d.invoice_status)}
        {d.invoice_rejects.map((x) => fact('Invoice rejected', `${stamp(x.rejected_at)}, ${x.open ? `not sent again, ${days(x.days)} so far` : x.resent_at ? `sent again ${stamp(x.resent_at)}, after ${days(x.days)}` : 'then approved'}`))}
        {fact('Proposal', d.proposal)}
        {d.quote_sent_at && fact(DIM_LABEL.ask, d.ask)}
        {d.quote_sent_at && fact('Quote sent', stamp(d.quote_sent_at))}
        {d.quote_days !== null && fact('Quote turnaround', days(d.quote_days))}
        {d.approval_days !== null && fact('Client approval time', days(d.approval_days))}
        {d.nte_sent !== null && fact('NTE when the quote was sent', usd(d.nte_sent, true))}
        {d.nte !== null && fact('NTE on Ecotrak now', usd(d.nte, true))}
        {fact('Quote on Ecotrak', d.quote === null ? 'None' : usd(d.quote, true))}
        {fact('Cost on ClickUp', d.cost === null ? 'Not recorded' : usd(d.cost, true))}
        {fact('Invoiced on Ecotrak', d.invoiced === null ? 'Not recorded' : usd(d.invoiced, true))}
        {d.cost !== null && d.invoiced !== null && fact('Profit', usd(d.invoiced - d.cost, true))}
      </dl>
      {d.obi_wo ? (
        <a className="crp-btn" href={`/work-orders/${encodeURIComponent(d.obi_wo)}`} target="_blank" rel="noreferrer">
          Open {d.obi_wo} in OBI <Icon name="ext" size={14} />
        </a>
      ) : (
        <p className="crp-note">OBI has no work order with this number, so these details come from Ecotrak.</p>
      )}
      <h3>Status changes on Ecotrak</h3>
      {d.steps.length ? (
        <ol className="crp-steps">
          {d.steps.map((s, i) => <li key={i}><b>{s.status}</b><span>{stamp(s.at)}</span></li>)}
        </ol>
      ) : (
        <p className="crp-note">None read yet.</p>
      )}
    </div>
  );
}

interface Open { kind?: ListKind; title: string; rows: ClientReportRow[] | null; wo: string | null }
function Drawer({ code, open, onChange }: { code: string; open: Open; onChange: (o: Open | null) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => before?.focus?.();
  }, []);
  return (
    <div className="crp-scrim" onClick={() => onChange(null)}>
      <div
        className="crp-drawer" role="dialog" aria-modal="true" aria-label={open.title} tabIndex={-1} ref={ref}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') return onChange(null);
          if (e.key !== 'Tab') return;
          const all = ref.current!.querySelectorAll<HTMLElement>('button, a[href]');
          const [first, last] = [all[0], all[all.length - 1]];
          if (e.shiftKey ? document.activeElement === first || document.activeElement === ref.current : document.activeElement === last) {
            e.preventDefault();
            (e.shiftKey ? last : first).focus();
          }
        }}
      >
        <header>
          {open.wo && open.rows && (
            <button type="button" className="crp-icon" aria-label="Back to the list" onClick={() => onChange({ ...open, wo: null })}><Icon name="arrow-l" size={16} /></button>
          )}
          <h2>{open.wo ? `Work order ${open.wo}` : open.title}</h2>
          {!open.wo && <span className="crp-note">{jobs(open.rows!.length)}</span>}
          <button type="button" className="crp-icon crp-close" aria-label="Close" onClick={() => onChange(null)}><Icon name="x" size={16} /></button>
        </header>
        <div className="crp-drawer-body">
          {open.wo ? <Detail code={code} wo={open.wo} /> : <RowsTable kind={open.kind ?? 'volume'} rows={open.rows!} onOpen={(wo) => onChange({ ...open, wo })} />}
        </div>
      </div>
    </div>
  );
}

function Switch<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <div className="crp-switch" role="group" aria-label={label}>
      {options.map(([k, text]) => (
        <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}>{text}</button>
      ))}
    </div>
  );
}

interface Palette { order: string[]; color: (name: string) => string }
interface ChartProps { months: string[]; today: string; filters: ReportFilters; marks: Marks }

/** Work orders per state or per trade: totals, or the months split by it. */
function BreakdownCard({ dim, rows, monthRows, palette, columns }: { dim: 'state' | 'trade'; rows: ClientReportRow[]; monthRows: ClientReportRow[]; palette: Palette; columns: ChartProps }) {
  const [view, setView] = useState<'total' | 'month'>('total');
  const { filters, marks } = columns;
  return (
    <Card chart={dim} title={`Work orders per ${dim}`} note={<Switch label={`Work orders per ${dim}`} value={view} onChange={setView} options={[['total', 'Total'], ['month', 'By month']]} />}>
      {view === 'total' ? (
        <StatusBars rows={rows} dim={dim} order={palette.order} color={() => 'var(--chart-1)'} plain filters={filters} marks={marks} />
      ) : (
        <>
          <MonthColumns {...columns} rows={monthRows} dim={dim} order={palette.order} color={palette.color} />
          <div className="crp-key is-under">
            {palette.order.map((name) => (
              <button key={name} type="button" aria-pressed={reportPicked(filters[dim], name)} {...marks.on({ [dim]: name })}><i style={{ background: palette.color(name) }} />{name}</button>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

const PLACES_SHOWN = 20;
/** Work orders per location: the name of the store on Ecotrak, busiest first. */
function LocationCard({ rows, order, columns }: { rows: ClientReportRow[]; order: string[]; columns: ChartProps }) {
  const [all, setAll] = useState(false);
  const { filters, marks } = columns;
  const n = countReport(rows, 'place').length;
  return (
    <Card chart="place" title="Work orders per location" note={`${num(n)} location${n === 1 ? '' : 's'}, from Ecotrak`}>
      <StatusBars rows={rows} dim="place" order={order} color={() => 'var(--chart-1)'} plain limit={all ? Infinity : PLACES_SHOWN} filters={filters} marks={marks} />
      {n > PLACES_SHOWN && (
        <button type="button" className="crp-btn crp-more" onClick={() => setAll(!all)}>{all ? `Show the top ${PLACES_SHOWN}` : `Show all ${num(n)}`}</button>
      )}
    </Card>
  );
}

const MEASURES: Record<ReportMoney, { title: string; from: string; color: string }> = {
  invoiced: { title: 'Invoiced', from: 'from Ecotrak', color: 'var(--chart-6)' },
  cost: { title: 'Cost', from: 'from ClickUp', color: 'var(--chart-1)' },
  quote: { title: 'Quote total', from: 'from Ecotrak', color: 'var(--chart-5)' },
  profit: { title: 'Profit', from: 'invoiced on Ecotrak less cost on ClickUp', color: 'var(--chart-3)' },
};
type Show = 'total' | 'average';
const SIZE_NAME = { under: `Work orders under ${usd(REPORT_PROJECT_FROM)}`, project: `Projects of ${usd(REPORT_PROJECT_FROM)} or more` };

type Line = readonly ['Average' | 'Median', number];
const averageAndMedian = (v: number[]): Line[] =>
  ([['Average', reportAverage(v)], ['Median', reportMedian(v)]] as const).filter((l): l is Line => l[1] !== null);

/** A bar per month, state or trade, the average and the median drawn across. */
function GroupBars({ groups, value, lines, per, by, color, text, short, tip, columns }: {
  groups: ReportGroup[];
  value: (g: ReportGroup) => number;
  lines: Line[];
  /** What the lines are an average of: "per job". */
  per: string;
  by: ReportGroupBy;
  color: string;
  text: (v: number) => string;
  /** On the bar. */
  short: (v: number) => string;
  tip: (g: ReportGroup) => string;
  columns: ChartProps;
}) {
  const { filters, marks } = columns;
  const top = Math.max(...groups.map(value), ...lines.map((l) => l[1])) || 1;
  const low = Math.min(0, ...groups.map(value));
  const span = top - low || 1;
  const at = (v: number) => (v - low) / span;
  const dim: ReportDim = by === 'month' ? 'period' : by;
  return (
    <>
      <div className={`crp-val ${by === 'month' ? 'is-cols' : 'is-rows'}`} style={{ '--n': groups.length, '--zero': at(0) } as CSSProperties}>
        {groups.map((g) => {
          const v = value(g);
          const name = by === 'month' ? monthLong(g.name) : g.name;
          return (
            <button
              key={g.name}
              type="button"
              className={`crp-val-item${filters[dim] && !reportPicked(filters[dim], g.name) ? ' is-dim' : ''}`}
              aria-pressed={reportPicked(filters[dim], g.name)}
              data-tip={`${name}: ${g.n ? tip(g) : 'nothing recorded'}`}
              {...marks.on({ [dim]: g.name })}
            >
              <span className="crp-val-name">{by === 'month' ? monthShort(g.name) : g.name}</span>
              <span className="crp-val-plot">
                <b style={{ '--from': at(Math.min(v, 0)), '--size': Math.abs(v) / span, background: v < 0 ? 'var(--chart-4)' : color } as CSSProperties} />
                <em style={{ '--end': at(Math.max(v, 0)) } as CSSProperties}>{g.n ? short(v) : ''}</em>
              </span>
            </button>
          );
        })}
        <div className="crp-lines" aria-hidden="true">
          {lines.map(([k, v]) => <i key={k} className={`is-${k.toLowerCase()}`} style={{ '--at': at(v) } as CSSProperties} />)}
        </div>
      </div>
      <div className="crp-linekey">
        {lines.map(([k, v]) => <span key={k}><i className={`is-${k.toLowerCase()}`} />{k} {per} {text(v)}</span>)}
      </div>
    </>
  );
}

/** One amount: its figures, then a bar per month, state or trade with the
    average and the median drawn across. A loss hangs below the line. */
function MoneyCard({ measure, rows, chartRows, paceRows, wholeRows, wholeMonths, by, show, columns, onOpen }: {
  measure: ReportMoney;
  rows: ClientReportRow[];
  /** Without the filter the chart itself sets. */
  chartRows: ClientReportRow[];
  /** Without the period, for the monthly average. */
  paceRows: ClientReportRow[];
  /** Without any filter; null while there is none. */
  wholeRows: ClientReportRow[] | null;
  wholeMonths: string[];
  by: ReportGroupBy;
  show: Show;
  columns: ChartProps;
  onOpen: (r: ClientReportRow) => void;
}) {
  const { months, today } = columns;
  const { title, from, color } = MEASURES[measure];
  const s = reportStats(rows, measure);
  const finishedMonths = months.filter((m) => m < today.slice(0, 7));
  const perMonth = (of: ClientReportRow[], all: string[]) => reportGroups(of, measure, 'month', all).filter((g) => g.name < today.slice(0, 7)).map((g) => g.total);
  const monthly = perMonth(paceRows, finishedMonths);
  const w = wholeRows && reportStats(wholeRows, measure);
  const wholeMonthly = wholeRows && perMonth(wholeRows, wholeMonths);
  const whole = (v: number | null) => <small>{usd(v)}</small>;
  const groups = reportGroups(chartRows, measure, by, months);
  const jobsIn = chartRows.map((r) => reportAmount(r, measure)).filter((v): v is number => v !== null);
  const base = show === 'average' ? jobsIn : by === 'month' ? groups.filter((g) => finishedMonths.includes(g.name)).map((g) => g.total) : groups.map((g) => g.total);
  const lines = averageAndMedian(base);
  const extreme = (label: string, r: ClientReportRow | null, of: ClientReportRow | null | undefined) => (
    <div>
      <dt>{label}</dt>
      <dd>{r ? <button type="button" className="crp-link" data-tip={`${r.wo} · ${r.place}`} onClick={() => onOpen(r)}>{usd(reportAmount(r, measure))}</button> : '–'}{w && whole(of ? reportAmount(of, measure) : null)}</dd>
    </div>
  );
  return (
    <Card chart={measure} title={title} note={from}>
      <p className="crp-money-total">{usd(s.total)}<span>{s.n ? `total of ${jobs(s.n)}` : 'nothing recorded'}</span></p>
      {w && <p className="crp-note crp-whole">Without filters: {usd(w.total)}, {jobs(w.n)}. The gray figures below are without filters too.</p>}
      <dl className="crp-stats">
        <div><dt>Average per job</dt><dd>{usd(s.average)}{w && whole(w.average)}</dd></div>
        <div><dt>Median per job</dt><dd>{usd(s.median)}{w && whole(w.median)}</dd></div>
        <div><dt>Average per month</dt><dd>{usd(reportAverage(monthly))}{wholeMonthly && whole(reportAverage(wholeMonthly))}</dd></div>
        <div><dt>Median per month</dt><dd>{usd(reportMedian(monthly))}{wholeMonthly && whole(reportMedian(wholeMonthly))}</dd></div>
        {extreme('Lowest', s.low, w?.low)}
        {extreme('Highest', s.high, w?.high)}
      </dl>
      {!jobsIn.length ? (
        <p className="crp-empty">Nothing matches these filters.</p>
      ) : (
        <>
          <GroupBars
            groups={groups} value={(g) => (show === 'total' ? g.total : g.average)} lines={lines} per={show === 'average' ? 'per job' : `per ${by}`} by={by} color={color}
            text={usd} short={usdShort} tip={(g) => `${usd(g.total)} in total, ${usd(g.average)} per job, ${jobs(g.n)}`} columns={columns}
          />
        </>
      )}
    </Card>
  );
}

/** A time: its average or median per month, state or trade. */
function TimeCard({ chart, title, note, measure, per, color, rowsFor, columns }: {
  chart: string;
  title: string;
  note?: string;
  measure: 'accept_days' | 'complete_days' | 'invoice_days' | 'quote_days';
  /** "invoice", "job". */
  per: string;
  color: string;
  rowsFor: (by: ReportGroupBy) => ClientReportRow[];
  columns: ChartProps;
}) {
  const [by, setBy] = useState<ReportGroupBy>('month');
  const [show, setShow] = useState<'average' | 'median'>('average');
  const rows = rowsFor(by);
  const v = rows.flatMap((r) => r[measure] ?? []);
  return (
    <Card
      chart={chart}
      title={title}
      note={
        <span className="crp-switches">
          <Switch label="Group by" value={by} onChange={setBy} options={GROUP_BY} />
          <Switch label="Bars show" value={show} onChange={setShow} options={[['average', 'Average'], ['median', 'Median']]} />
        </span>
      }
    >
      {note && <p className="crp-note crp-time-note">{note}</p>}
      {v.length ? (
        <GroupBars
          groups={reportGroups(rows, measure, by, columns.months)} value={(g) => g[show]} by={by} per={`per ${per}`} color={color}
          lines={averageAndMedian(v)} text={days} short={daysShort}
          tip={(g) => `average ${days(g.average)}, median ${days(g.median)}, ${num(g.n)} ${per}${g.n === 1 ? '' : 's'}`} columns={columns}
        />
      ) : (
        <p className="crp-empty">Nothing matches these filters.</p>
      )}
    </Card>
  );
}

const HOURS: readonly ReportHours[] = ['all', 'normal', 'after'];
const clock = (h: number) => `${h % 12 || 12} ${h % 24 < 12 ? 'AM' : 'PM'}`;
const WORKDAY = `${clock(REPORT_WORKDAY.from)} to ${clock(REPORT_WORKDAY.to)} Eastern`;
/** A job is accepted in a minute or in twenty hours, so each line is about ten times the one below. */
const TICKS: [number, string][] = [[1, '1 min'], [10, '10 min'], [60, '1 hour'], [600, '10 hours']];

/** The slow ones, in the hours picked for this part. Every view has its own
    limit, from all of the client's jobs assigned in those hours. */
function OutliersPart({ every, shown, filtered, onList, onOpen }: {
  every: ClientReportRow[];
  shown: ClientReportRow[];
  filtered: boolean;
  onList: (title: string, rows: ClientReportRow[]) => void;
  onOpen: (wo: string) => void;
}) {
  const [hours, setHours] = useState<ReportHours>('all');
  const views = { all: reportOutliers(every, shown, 'all'), normal: reportOutliers(every, shown, 'normal'), after: reportOutliers(every, shown, 'after') };
  const v = views[hours];
  const w = filtered ? reportOutliers(every, every, hours) : null;
  const slow = new Set(v.outliers);
  const where = hours === 'all' ? '' : hours === 'normal' ? ' in normal hours' : ' after hours';
  const top = Math.log10(Math.max(1440, ...v.accepted.map((r) => r.accept_days! * 1440)));
  const up = (d: number) => Math.log10(Math.max(1, d * 1440)) / top;
  return (
    <>
      <h3 className="crp-part">Outliers in the time to accept</h3>
      <div className="crp-controls">
        <Switch label="Assigned to us during" value={hours} onChange={setHours} options={HOURS.map((h) => [h, HOURS_NAME[h]] as const)} />
        <span className="crp-note">
          Outliers: {views.all.outliers.length} in all, {views.normal.outliers.length} in normal hours, {views.after.outliers.length} after hours.
          Each view has its own limit, so the two do not add up to all. Normal hours are {WORKDAY}, every day.
        </span>
      </div>
      <div className="crp-kpis">
        <Kpi label="Outliers" value={num(v.outliers.length)} note={`${pct(v.outliers.length, v.accepted.length)} of ${num(v.accepted.length)} accepted${where}`} whole={w ? num(w.outliers.length) : undefined}
          onClick={() => onList(`Outliers${where}`, v.outliers)} />
        <Kpi label="Limit" value={took(v.limit)} note={v.limit === null ? 'too few jobs to set one' : 'longer than this is an outlier'} />
        <Kpi label="Median" value={took(v.median)} note="half are faster, half slower" whole={w ? took(w.median) : undefined} />
        <Kpi label="Average with outliers" value={took(v.average)} note={`over ${jobs(v.accepted.length)}`} whole={w ? took(w.average) : undefined} />
        <Kpi label="Average without outliers" value={took(v.averageWithout)} note={`over ${jobs(v.accepted.length - v.outliers.length)}`} whole={w ? took(w.averageWithout) : undefined} />
      </div>
      <Card chart="outliers" title="Time to accept, by the time of day the job was assigned to us" note="Eastern time, one dot per job">
        {v.accepted.length ? (
          <>
            <div className="crp-dots">
              <i className="crp-dots-off" style={{ left: 0, width: `${(REPORT_WORKDAY.from / 24) * 100}%` }} />
              <i className="crp-dots-off" style={{ left: `${(REPORT_WORKDAY.to / 24) * 100}%`, right: 0 }} />
              {TICKS.map(([m, text]) => <span key={m} className="crp-dots-y" style={{ bottom: `${(Math.log10(m) / top) * 100}%` }}><em>{text}</em></span>)}
              {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => <span key={h} className="crp-dots-x" style={{ left: `${(h / 24) * 100}%` }}>{clock(h)}</span>)}
              {v.accepted.map((r) => (
                <button
                  key={r.wo} type="button" tabIndex={-1} className={slow.has(r) ? 'is-out' : undefined}
                  style={{ left: `${(reportHour(r.assigned_at) / 24) * 100}%`, bottom: `${up(r.accept_days!) * 100}%` }}
                  aria-label={`Work order ${r.wo}, ${took(r.accept_days)}`}
                  data-tip={`${r.wo} · ${r.place}: assigned ${stamp(r.assigned_at)}, accepted in ${took(r.accept_days)}`}
                  onClick={() => onOpen(r.wo)}
                />
              ))}
              {v.limit !== null && <span className="crp-dots-limit" style={{ bottom: `${up(v.limit) * 100}%` }}><em>Limit {took(v.limit)}</em></span>}
            </div>
            <div className="crp-linekey crp-dots-key">
              <span><i className="is-dot is-out" />Outlier</span>
              <span><i className="is-dot" />Within the limit</span>
              <span><i className="is-off" />After hours</span>
              <span>The time grows faster going up: from 1 minute at the bottom to over 10 hours at the top</span>
            </div>
          </>
        ) : (
          <p className="crp-empty">Nothing matches these filters.</p>
        )}
      </Card>
      <Card title={`Outliers${where}`} note="slowest first">
        {v.outliers.length ? <RowsTable key={hours} kind="outliers" first={3} rows={v.outliers} onOpen={onOpen} /> : <p className="crp-empty">No outliers here.</p>}
      </Card>
      <p className="crp-note">
        The limit comes from our own times: take the middle half of the jobs, from the fastest quarter to the slowest quarter, and add three times its width to
        its top. All the jobs set it, so the filters at the top of the page change what is shown here, never which jobs are outliers.
      </p>
    </>
  );
}

const BY_NAME: Record<ReportCheck, string> = {
  ivr: 'Arrived on or before the scheduled day', ivr_due: 'Arrived on or before the due date', sched_due: 'Scheduled on or before the due date',
};
const CHECK_TEXT: Record<ReportCheck, { title: string; note: string }> = {
  ivr: { title: 'First check-in against the scheduled date', note: 'Did we check in on the date we scheduled? Only jobs we set a date on.' },
  ivr_due: { title: 'First check-in against the due date', note: "Did we check in by Ecotrak's due date? Every job visited or finished." },
  sched_due: { title: 'Scheduled date against the due date', note: "Was the date we scheduled within Ecotrak's due date? Only jobs we set a date on." },
};
/** The share that was on time, early or late, in the comparison picked for the section. */
function TimingCard({ check, rowsFor, onList, columns }: { check: ReportCheck; onList: (title: string, rows: ClientReportRow[]) => void; rowsFor: (by: ReportGroupBy) => ClientReportRow[]; columns: ChartProps }) {
  const [by, setBy] = useState<ReportGroupBy>('month');
  const [show, setShow] = useState<ReportShare>('on');
  const name = show === 'by' ? BY_NAME[check] : REPORT_CHECKS[check][show];
  const measure = `${check}.${show}` as const;
  const rows = rowsFor(by);
  const missing = rows.filter((r) => !r.checked_in_at);
  const told = (why: string) => missing.filter((r) => r[check] === why).length;
  const all = reportStats(rows, measure);
  const percent = (v: number) => `${Math.round(v)}%`;
  return (
    <Card
      chart="ivr-pct" title={`${name}, % of jobs`}
      note={
        <span className="crp-switches">
          <Switch label="Bars show" value={show} onChange={setShow} options={[['on', TIMING_LABEL.on], ['by', 'On time or early'], ['early', TIMING_LABEL.early], ['late', TIMING_LABEL.late]]} />
          <Switch label="Group by" value={by} onChange={setBy} options={GROUP_BY} />
        </span>
      }
    >
      {all.average !== null ? (
        <GroupBars
          groups={reportGroups(rows, measure, by, columns.months)} value={(g) => g.average ?? 0} by={by} per="over all of them" color={TIMING_COLOR[show === 'by' ? 'on' : show]}
          lines={[['Average', all.average]]} text={percent} short={percent}
          tip={(g) => `${percent(g.average ?? 0)} of ${jobs(g.n)}: ${name.toLowerCase()}`} columns={columns}
        />
      ) : (
        <p className="crp-empty">Nothing matches these filters.</p>
      )}
      {check !== 'sched_due' && missing.length > 0 && (
        <p className="crp-note crp-missing">
          <button type="button" className="crp-link" onClick={() => onList('No check-in on Ecotrak', missing)}>{jobs(missing.length)} with no check-in on Ecotrak</button>
          {by === 'priority' && ` (${REPORT_LEVELS.map((l) => [l.split(' · ')[0], missing.filter((r) => reportLevel(r.priority) === l).length] as const).filter(([, n]) => n).map(([l, n]) => `${l}: ${num(n)}`).join(', ')})`}
          : {[[told('No visit'), 'cancelled before a visit, not counted'], [told('Not checked in yet'), 'not visited yet, not counted'], [told('Completed, no check-in'), 'completed without a check-in, counted as not on time']]
            .filter(([n]) => n).map(([n, text]) => `${num(n as number)} ${text}`).join('; ')}.
        </p>
      )}
    </Card>
  );
}

/** A share of the jobs, per month, state, trade or priority. */
function RateCard({ chart, title, measure, what, color = TIMING_COLOR.on, groupBy = GROUP_BY, rowsFor, columns }: {
  chart: string;
  title: string;
  measure: 'first_fix' | 'p1_window' | 'repeat_rate' | 'store_happy';
  color?: string;
  /** After "72% of 25 work orders". */
  what: string;
  groupBy?: typeof GROUP_BY;
  rowsFor: (by: ReportGroupBy) => ClientReportRow[];
  columns: ChartProps;
}) {
  const [by, setBy] = useState<ReportGroupBy>('month');
  const rows = rowsFor(by);
  const all = reportStats(rows, measure);
  const percent = (v: number) => `${Math.round(v)}%`;
  return (
    <Card chart={chart} title={title} note={<Switch label="Group by" value={by} onChange={setBy} options={groupBy} />}>
      {all.average !== null ? (
        <GroupBars
          groups={reportGroups(rows, measure, by, columns.months)} value={(g) => g.average ?? 0} by={by} per="over all of them" color={color}
          lines={[['Average', all.average]]} text={percent} short={percent} tip={(g) => `${percent(g.average ?? 0)} of ${jobs(g.n)} ${what}`} columns={columns}
        />
      ) : (
        <p className="crp-empty">Nothing matches these filters.</p>
      )}
    </Card>
  );
}

const ISSUES_SHOWN = 3;
/** The same asset at the same store again and again: a line opens its jobs. */
function RecurringTable({ issues, onOpen }: { issues: ReportRecurring[]; onOpen: (x: ReportRecurring) => void }) {
  const [all, setAll] = useState(false);
  if (!issues.length) return <p className="crp-empty">No recurring issues here.</p>;
  return (
    <>
      <div className="crp-tablewrap">
        <table className="crp-table">
          <thead>
            <tr>
              <th className="is-plain">Location</th><th className="is-plain">State</th><th className="is-plain">What was repaired</th><th className="is-plain is-num">Times</th><th className="is-plain is-num">Work orders</th><th className="is-plain is-num">Times reopened</th><th className="is-plain">Last received</th><th className="is-plain is-num">Total invoiced</th>
            </tr>
          </thead>
          <tbody>
            {issues.slice(0, all ? undefined : ISSUES_SHOWN).map((x) => (
              <tr key={x.key} onClick={() => onOpen(x)}>
                <td><button type="button" className="crp-link" onClick={(e) => { e.stopPropagation(); onOpen(x); }}>{x.place}</button></td>
                <td>{x.state}</td>
                <td>{x.asset}</td>
                <td className="is-num"><b>{num(x.times)}</b></td>
                <td className="is-num">{num(x.rows.length)}</td>
                <td className="is-num">{x.reopened || '–'}</td>
                <td>{dayText(x.last)}</td>
                <td className="is-num">{usd(x.invoiced)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {issues.length > ISSUES_SHOWN && (
        <button type="button" className="crp-btn crp-more" onClick={() => setAll(!all)}>{all ? 'View less' : `View more (${num(issues.length - ISSUES_SHOWN)})`}</button>
      )}
    </>
  );
}

/** What the client wrote, newest first: a line opens its work order. */
function FollowUpsTable({ ups, places, onOpen }: { ups: ReportFollowUp[]; places: Map<string, string>; onOpen: (wo: string) => void }) {
  const [all, setAll] = useState(false);
  if (!ups.length) return <p className="crp-empty">No follow-ups here.</p>;
  return (
    <>
      <div className="crp-tablewrap">
        <table className="crp-table">
          <thead>
            <tr>
              <th className="is-plain">Asked on</th><th className="is-plain">Work order</th><th className="is-plain">Location</th><th className="is-plain">Where</th><th className="is-plain">Asked for</th><th className="is-plain">In short</th><th className="is-plain">From</th>
            </tr>
          </thead>
          <tbody>
            {ups.slice(0, all ? undefined : FOLLOW_SHOWN).map((u) => (
              <tr key={u.id} className={u.wo ? undefined : 'is-still'} onClick={u.wo ? () => onOpen(u.wo!) : undefined}>
                <td>{stamp(u.at)}</td>
                <td>{u.wo ? <button type="button" className="crp-link" onClick={(e) => { e.stopPropagation(); onOpen(u.wo!); }}>{u.wo}</button> : 'Not named'}</td>
                <td>{(u.wo && places.get(u.wo)) || '–'}</td>
                <td>{FOLLOW_CHANNEL[u.channel]}</td>
                <td>{u.kind}</td>
                <td><span className="crp-text">{u.summary || '–'}</span></td>
                <td>{u.author || '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {ups.length > FOLLOW_SHOWN && (
        <button type="button" className="crp-btn crp-more" onClick={() => setAll(!all)}>{all ? 'View less' : `View more (${num(ups.length - FOLLOW_SHOWN)})`}</button>
      )}
    </>
  );
}

/** Bars that count follow-ups. */
function FollowBars({ counts, total, picked, onPick }: { counts: [string, number][]; /** What the percentages are of. */ total: number; picked?: (name: string) => boolean; onPick: (name: string, add: boolean) => void }) {
  if (!counts.length) return <p className="crp-empty">No follow-ups here.</p>;
  const max = Math.max(1, ...counts.map(([, n]) => n));
  const any = !!picked && counts.some(([name]) => picked(name));
  return (
    <ul className="crp-bars is-plain">
      {counts.map(([name, n]) => (
        <li key={name}>
          <button type="button" className={`crp-bar${any && !picked!(name) ? ' is-dim' : ''}`} aria-pressed={picked?.(name)} data-tip={`${name}: ${num(n)}, ${pct(n, total)}`} onClick={(e) => onPick(name, e.ctrlKey || e.metaKey)}>
            <span className="crp-bar-name">{name}</span>
            <span className="crp-bar-track"><b style={{ width: `${(n / max) * 100}%`, background: 'var(--chart-1)' }} /></span>
            <span className="crp-bar-n">{num(n)}</span>
            <span className="crp-bar-p">{pct(n, total)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const FOLLOW_SHOWN = 5;
const FOLLOW_CHANNEL: Record<ReportFollowChannel, string> = { Email: 'Email', CMMS: 'Ecotrak' };
type FollowPick = 'all' | ReportFollowChannel;
/** How often the client had to come back to us, where they wrote and what for. */
function FollowUpsPart({ data, filters, active, columns, months, toggle, onOpen }: {
  data: ClientReportResponse; filters: ReportFilters; active: boolean; columns: ChartProps; months: string[];
  toggle: (p: ReportFilters, add?: boolean) => void; onOpen: (wo: string) => void;
}) {
  const { follow_ups: every, rows, today } = data;
  const [channel, setChannel] = useState<FollowPick>('all');
  const [kind, setKind] = useState<ReportFollowKind | null>(null);
  const places = useMemo(() => new Map(rows.map((r) => [r.wo, r.place])), [rows]);
  if (!every.length) return <p className="crp-empty">Nothing read yet.</p>;
  const now = filterFollowUps(every, rows, filters, today);
  const by = (c: ReportFollowChannel) => (of: ReportFollowUp[]) => of.filter((u) => u.channel === c).length;
  const jobsOf = (of: ReportFollowUp[]) => new Set(of.flatMap((u) => u.wo ?? [])).size;
  const whole = (figure: (of: ReportFollowUp[]) => number) => (active ? num(figure(every)) : undefined);
  const inChannel = (u: ReportFollowUp) => channel === 'all' || u.channel === channel;
  const shown = (u: ReportFollowUp) => inChannel(u) && (!kind || u.kind === kind);
  const list = now.filter(shown);
  const named = now.filter((u) => u.wo);
  const unnamed = now.length - named.length;
  const first = every[every.length - 1].day;
  const monthPicked = isReportMonth(filters.period);
  const perMonth = filterFollowUps(every, rows, filters, today, monthPicked ? ['period'] : []).filter(shown);
  const groups = months.filter((m) => m >= first.slice(0, 7) && (!filters.period || monthPicked || perMonth.some((u) => u.month === m))).map((name) => {
    const n = perMonth.filter((u) => u.month === name).length;
    return { name, n, total: n, average: n, median: n };
  });
  const placeCounts = new Map<string, number>();
  for (const u of filterFollowUps(every, rows, filters, today, ['place']).filter(shown)) if (u.wo) placeCounts.set(places.get(u.wo)!, (placeCounts.get(places.get(u.wo)!) ?? 0) + 1);
  const topPlaces = [...placeCounts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).filter(([p], i) => i < 10 || reportPicked(filters.place, p));
  const pick = (c: ReportFollowChannel) => () => setChannel(channel === c ? 'all' : c);
  const about = kind ? `, ${kind.charAt(0).toLowerCase()}${kind.slice(1)}` : '';
  return (
    <>
      <div className="crp-kpis is-four">
        <Kpi label="Follow-ups from the client" value={num(now.length)} note={`since ${dayText(first)}`} whole={whole((of) => of.length)} active={channel === 'all' && !kind} onClick={() => { setChannel('all'); setKind(null); }} />
        <Kpi label="By email" value={num(by('Email')(now))} note={`${pct(by('Email')(now), now.length)} of them`} whole={whole(by('Email'))} active={channel === 'Email'} onClick={pick('Email')} />
        <Kpi label="On Ecotrak" value={num(by('CMMS')(now))} note={`${pct(by('CMMS')(now), now.length)} of them`} whole={whole(by('CMMS'))} active={channel === 'CMMS'} onClick={pick('CMMS')} />
        <Kpi label="Work orders with a follow-up" value={num(jobsOf(now))} note={jobsOf(now) ? `${(named.length / jobsOf(now)).toFixed(1)} times each, on average` : 'none'} whole={whole(jobsOf)} />
      </div>
      <div className="crp-switches">
        <Switch label="Where they wrote" value={channel} onChange={setChannel} options={[['all', 'All follow-ups'], ['Email', 'Email'], ['CMMS', 'Ecotrak']]} />
      </div>
      <div className="crp-pair is-even">
        <Card chart="follow-kind" title="What they asked for">
          <FollowBars counts={REPORT_FOLLOW_KINDS.map((k): [string, number] => [k, now.filter((u) => inChannel(u) && u.kind === k).length]).filter(([, n]) => n)} total={now.filter(inChannel).length} picked={(k) => k === kind} onPick={(k) => setKind(k === kind ? null : (k as ReportFollowKind))} />
        </Card>
        <Card chart="follow-place" title={`Locations that followed up the most${about}`} note="top 10">
          <FollowBars counts={topPlaces} total={[...placeCounts.values()].reduce((a, b) => a + b, 0)} picked={(p) => reportPicked(filters.place, p)} onPick={(place, add) => toggle({ place }, add)} />
        </Card>
      </div>
      <Card chart="follow-month" title={`Follow-ups per month${about}`} note={`by the month they wrote, counted from ${dayText(first)}`}>
        <GroupBars groups={groups} value={(g) => g.n} lines={[]} per="" by="month" color="var(--chart-1)" text={num} short={num} tip={(g) => `${num(g.n)} follow-up${g.n === 1 ? '' : 's'}`}
          columns={{ ...columns, marks: { on: (p) => ({ onClick: (e) => toggle(p, e.ctrlKey || e.metaKey) }) } }} />
      </Card>
      <Card title={`Every follow-up${about}`} note="newest first">
        <FollowUpsTable ups={list} places={places} onOpen={onOpen} />
      </Card>
      <p className="crp-note">
        A follow-up = the client had to come back to us for news we owed them, something late, or a problem still there. Messages on one job within an hour count once. Calls and text messages are not counted.
        {unnamed > 0 && ` ${num(unnamed)} message${unnamed === 1 ? '' : 's'} named no work order: only in the total, the months and the list.`}
      </p>
    </>
  );
}

/** The problems the stores told us about, newest first: a line opens its work order. */
function StoreProblems({ rows, onOpen }: { rows: ClientReportRow[]; onOpen: (wo: string) => void }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return <p className="crp-empty">No problems reported here.</p>;
  return (
    <>
      <div className="crp-tablewrap">
        <table className="crp-table">
          <thead>
            <tr>
              <th className="is-plain">Location</th><th className="is-plain">Work order</th><th className="is-plain">What was repaired</th><th className="is-plain">Called on</th><th className="is-plain">Result</th><th className="is-plain">What the store said</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, all ? undefined : ISSUES_SHOWN).map((r) => (
              <tr key={r.wo} onClick={() => onOpen(r.wo)}>
                <td>{r.place}</td>
                <td><button type="button" className="crp-link" onClick={(e) => { e.stopPropagation(); onOpen(r.wo); }}>{r.wo}</button></td>
                <td>{r.asset}</td>
                <td>{r.store_on ? dayText(r.store_on) : '–'}</td>
                <td><span className="crp-tag"><i style={{ background: STORE_COLOR[r.store] }} />{r.store}</span></td>
                <td><span className="crp-text is-note">{r.store_note || 'No note'}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > ISSUES_SHOWN && (
        <button type="button" className="crp-btn crp-more" onClick={() => setAll(!all)}>{all ? 'View less' : `View more (${num(rows.length - ISSUES_SHOWN)})`}</button>
      )}
    </>
  );
}

const SECTIONS = [['work-orders', 'Work orders'], ['cost', 'Cost and profit'], ['proposals', 'Proposals'], ['speed', 'Speed'], ['fix', 'First time fix'], ['repeat', 'Repeat issues'], ['store', 'Store feedback'], ['follow-ups', 'Follow-ups'], ['ivr', 'IVR compliance'], ['invoicing', 'Invoicing'], ['list', 'All work orders'], ['help', 'User help']] as const;
type SectionKey = (typeof SECTIONS)[number][0];

/** What the page can do, in the order people meet it. A new feature adds its line. */
const HELP: [string, [string, string][]][] = [
  ['Filter the page', [
    ['Click a bar, a month or a color name', 'The whole page shows only those work orders. Click it again to undo it.'],
    ['Ctrl + click', 'Picks several in the same chart: two states, or three months. Ctrl + click one again to take it off. On a Mac, use Cmd.'],
    ['Click in more than one chart', 'The filters add up: a state, then a trade, then a month.'],
    ['Click an empty space', 'Takes off the filters you set by clicking charts. The ones picked in the boxes at the top stay.'],
    ['Boxes at the top', 'Pick a value, or type in the list to find it.'],
    ['More filters', 'Brings the rest of the filters. A filter that is on always stays in view.'],
    ['Work order or location', 'Type part of a work order number, a location or a city.'],
    ['Any time', 'Pick a month, the last 7, 30 or 90 days, one day, or two dates.'],
    ['Cost, Total invoiced, Profit and the times', 'Set the least, the most, or both.'],
    ['Without filters, on a card', 'While a filter is on, the big number counts only what matches it, and this line gives the same figure for everything.'],
    ['Clear filters', 'Takes everything off.'],
  ]],
  ['Open the data', [
    ['Double click a bar or a month', 'Opens the work orders behind it.'],
    ['Click a card', 'Opens the work orders it counts, or filters the page to them. Click again to undo a filter.'],
    ['Click a work order', 'Shows its details, its money and every status change on Ecotrak.'],
    ['Open in OBI', 'Inside a work order: opens it in OBI in a new tab, when OBI has it.'],
    ['Click a column title', 'Sorts the list. Click again to turn the order around.'],
    ['Show more, View more, Show all', 'Under a long list: brings the rest of it.'],
    ['Search in All work orders', 'Looks in every column of the list.'],
    ['Esc', 'Closes the list or the work order.'],
  ]],
  ['Read the charts', [
    ['Point at a bar', 'Shows its exact number and share.'],
    ['Hide labels', 'Beside the filters: takes the names and numbers off every chart. Click again to bring them back.'],
    ['The tag on a chart', 'Shows or hides the labels of that chart only.'],
    ['Buttons above a chart', 'Switch between month, state, trade and priority, and between total, average and median.'],
    ['Priority', 'P1, P2 and P3 are Emergency, Same Day and 24 Hours on Ecotrak. Other is everything with more time: 48 hours, one week, two weeks and 30 days.'],
    ['P1 emergencies, in Speed', 'How long we take to check in to an emergency after it is assigned to us, and how many we reached within four hours.'],
    ['Work orders and projects, in Cost and profit', 'A job invoiced for $10,000 or more is a project. The buttons show that part of the page for all jobs, for work orders under $10,000, or for projects. The amounts invoiced come from the invoices on Ecotrak.'],
    ['Outliers, in Speed', 'The jobs that took far longer to accept than we usually take. The buttons pick all jobs, the ones assigned to us in normal hours, or the ones after hours; each has its own limit. Click a dot to open the work order.'],
    ['Why we sent a proposal, in Proposals', 'Work exceeded the NTE: we sent it while checked in on site. Required quote approval: we sent it after leaving, or before any visit. The buttons show the whole page for one of them; the cards list the jobs.'],
    ['Quote turnaround, in Proposals', 'How long we take to send a quote after our first check-in, and how long the client takes to approve it. It also shows the quotes we still have to send, and how many were above the NTE.'],
    ['First time fix', 'The completed jobs that took one visit. Jobs billed for incurred are left out. Click a bar to see which jobs needed more visits, and why.'],
    ['Repeat issues', 'The jobs that came back after we finished them, and the stores where the same thing keeps needing repair. Click a line in the list to see its jobs and what the store asked for.'],
    ['Store feedback', 'What the store manager said when our team called after the job. Happy stores and problems are out of the stores that answered, problems resolved out of the problems reported. Click a line in the list to open its work order.'],
    ['Follow-ups', 'The times the client had to come back to us for an update, a quote, an invoice or a problem still there. The buttons show all of them, the emails or the messages on Ecotrak. Click what they asked for to see only those, and a line in the list to open its work order.'],
    ['IVR compliance', 'Compares three dates from Ecotrak: the day we scheduled, the due date and our first check-in. The three cards at the top give each percentage. The buttons under them, or a click on a card, pick the one shown in detail below.'],
    ['Lines across a chart', 'The dashed line is the average, the dotted one the median: half are below it, half above.'],
  ]],
  ['Make it yours', [
    ['Click a tab', 'Goes to that part of the page.'],
    ['Open a tab in a new browser tab', 'Right click it and choose Open link in new tab, or Ctrl + click it. The new one opens on that part, with the same filters.'],
    ['Drag a tab', 'Moves that part of the page. The order is saved for you only.'],
    ['Sun or moon, top right', 'Switches between light and dark.'],
    ['Copy the address', 'It keeps your filters, so you can save the view or send it to someone who has access.'],
    ['No need to refresh', 'The page updates by itself every minute. The time of the last update is at the top right.'],
  ]],
];

/** The tabs: a click goes to the section, a drag (or Alt + arrow) moves it. Links, so the browser can open one in a new tab. */
function SectionTabs({ order, current, onGo, onMove }: { order: SectionKey[]; current: SectionKey; onGo: (k: SectionKey) => void; onMove: (from: number, to: number) => void }) {
  const [from, setFrom] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const { pathname, search } = useLocation();
  const end = () => { setFrom(null); setOver(null); };
  return (
    <nav className="crp-tabs" aria-label="Sections">
      {order.map((k, i) => (
        <a
          key={k}
          href={`${pathname}${search}#${k}`}
          draggable
          title="Drag to reorder the page. Right click or Ctrl + click to open in a new tab."
          aria-current={current === k ? 'true' : undefined}
          aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
          className={from === i ? 'is-dragging' : from !== null && over === i ? (from < i ? 'is-after' : 'is-before') : undefined}
          onClick={(e) => {
            if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            onGo(k);
          }}
          onKeyDown={(e: KeyboardEvent) => {
            const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
            if (!e.altKey || !step) return;
            e.preventDefault();
            onMove(i, i + step);
          }}
          onDragStart={(e: DragEvent) => { setFrom(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', k); }}
          onDragOver={(e: DragEvent) => { if (from !== null) { e.preventDefault(); setOver(i); } }}
          onDrop={(e: DragEvent) => { e.preventDefault(); if (from !== null) onMove(from, i); end(); }}
          onDragEnd={end}
        >
          {SECTIONS.find(([x]) => x === k)![1]}
        </a>
      ))}
    </nav>
  );
}

/** Under the period's list: one day, or two dates with everything between. */
function DatePick({ value, today, onPick }: { value: string; today: string; onPick: (v: string) => void }) {
  const typed = /^\d{4}-\d{2}-/.test(value) ? value.split('..') : [];
  const [mode, setMode] = useState<'day' | 'range'>(typed.length === 1 ? 'day' : 'range');
  const [from, setFrom] = useState(typed[0] ?? '');
  const [to, setTo] = useState(typed[1] ?? '');
  const ready = from && (mode === 'day' || to);
  const date = (label: string, v: string, change: (v: string) => void) => (
    <label>{label}<input className="fld" type="date" max={today} value={v} onChange={(e) => change(e.target.value)} /></label>
  );
  return (
    <form className="crp-pick" onSubmit={(e) => { e.preventDefault(); if (ready) onPick(mode === 'day' ? from : makeReportRange(from, to, false)!); }}>
      <Switch label="Specific dates" value={mode} onChange={setMode} options={[['range', 'From – to'], ['day', 'One day']]} />
      <div className="crp-pick-row">
        {date(mode === 'day' ? 'Date' : 'From', from, setFrom)}
        {mode === 'range' && date('To', to, setTo)}
        <button type="submit" className="crp-btn" disabled={!ready}>Apply</button>
      </div>
    </form>
  );
}

/** A filter on a number: at least, at most, or both. */
function RangeFilter({ range, value, onChange }: { range: ReportRange; value: string; onChange: (v: string | null) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const [low, setLow] = useState('');
  const [high, setHigh] = useState('');
  const unit = rangeUnit(range) ? `${rangeUnit(range)}s` : '$';
  const close = () => { setAt(null); button.current?.focus(); };
  const show = () => {
    if (at) return setAt(null);
    const r = button.current!.getBoundingClientRect();
    const now = readReportRange(value);
    setLow(now.low === null ? '' : String(now.low));
    setHigh(now.high === null ? '' : String(now.high));
    setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - 268)), top: r.bottom + 6 });
  };
  useEffect(() => {
    if (!at) return;
    const off = () => setAt(null);
    const down = (e: globalThis.MouseEvent) => { if (!root.current?.contains(e.target as Node)) off(); };
    document.addEventListener('mousedown', down);
    window.addEventListener('resize', off);
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('resize', off); };
  }, [at]);
  const box = (label: string, v: string, change: (v: string) => void, first?: boolean) => (
    <label>{label} ({unit})<input className="fld" type="number" step="any" autoFocus={first} value={v} onChange={(e) => change(e.target.value)} /></label>
  );
  return (
    <div className="crp-range" ref={root} onKeyDown={(e) => { if (e.key === 'Escape' && at) { e.stopPropagation(); close(); } }}>
      <button ref={button} type="button" className={`fld crp-f ssel-btn${value ? ' is-on' : ''}${at ? ' is-open' : ''}`} aria-haspopup="dialog" aria-expanded={!!at} onClick={show}>
        <span className={`fpick-val${value ? '' : ' is-empty'}`}>{value ? rangeText(range, value) : RANGE_LABEL[range]}</span>
        <Icon name="chev-d" size={12} />
      </button>
      {at && (
        <form className="fpick-pop crp-range-pop crp-pick" role="dialog" aria-label={RANGE_LABEL[range]} style={at} onSubmit={(e) => { e.preventDefault(); close(); onChange(makeReportRange(low, high, true)); }}>
          <div className="crp-pick-row">
            {box('At least', low, setLow, true)}
            {box('At most', high, setHigh)}
          </div>
          <div className="crp-pick-foot">
            <button type="button" className="crp-btn" disabled={!value} onClick={() => { close(); onChange(null); }}>Clear</button>
            <button type="submit" className="crp-btn">Apply</button>
          </div>
        </form>
      )}
    </div>
  );
}

function Report({ data }: { data: ClientReportResponse }) {
  const { rows, today } = data;
  const { theme, toggle: toggleTheme } = useTheme();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<Open | null>(null);
  const [search, setSearch] = useState('');
  const [finishedOnly, setFinishedOnly] = useState(true);
  const [check, setCheck] = useState<ReportCheck>('ivr');
  const [by, setBy] = useState<ReportGroupBy>('month');
  const [show, setShow] = useState<Show>('total');
  const [proposalBy, setProposalBy] = useState<'state' | 'trade'>('trade');

  const filters = useMemo(() => {
    const f: ReportFilters = {};
    for (const d of REPORT_FILTER_KEYS) if (params.get(d)) f[d] = params.get(d)!;
    return f;
  }, [params]);
  // Which of the filters came from a click on a chart: a click on an empty
  // space takes those off and leaves what was picked in the filter boxes.
  const clicked = ((useLocation().state as { clicked?: (keyof ReportFilters)[] } | null)?.clicked ?? []).filter((d) => filters[d]);
  // What is picked this instant: quick clicks come before the page redraws.
  const latest = useRef({ filters, clicked });
  latest.current = { filters, clicked };
  const go = (f: ReportFilters, fromCharts: (keyof ReportFilters)[] = clicked) => {
    latest.current = { filters: f, clicked: fromCharts.filter((d) => f[d]) };
    setParams({ ...f }, { replace: true, state: { clicked: latest.current.clicked } });
  };
  const set = (key: keyof ReportFilters, v: string | null) => {
    const next = { ...filters };
    if (v) next[key] = v;
    else delete next[key];
    go(next, clicked.filter((x) => x !== key));
  };
  const active = REPORT_FILTER_KEYS.some((d) => filters[d]);
  const [allFilters, setAllFilters] = useState(false);
  const shownFilter = (k: ReportDim | ReportRange) => allFilters || MAIN_FILTERS.includes(k) || !!filters[k];
  // The everyday ones first, in their own order; the rest follow.
  const filterDims = [...REPORT_DIMS].sort((a, b) => (MAIN_FILTERS.indexOf(a) + 1 || 99) - (MAIN_FILTERS.indexOf(b) + 1 || 99)).filter(shownFilter);
  const hiddenFilters = REPORT_DIMS.length + REPORT_RANGES.length - filterDims.length - REPORT_RANGES.filter(shownFilter).length;

  const [labels, setLabels] = useState(readLabels);
  const saveLabels = (next: Labels) => {
    setLabels(next);
    try { localStorage.setItem(LABELS_KEY, JSON.stringify(next)); } catch { /* kept for this visit only */ }
  };
  const labelled = {
    on: (chart: string) => labels.all !== labels.except.includes(chart),
    flip: (chart: string) => saveLabels({ ...labels, except: labels.except.includes(chart) ? labels.except.filter((c) => c !== chart) : [...labels.except, chart] }),
  };

  const saved = useNavOrder(true, `report.${data.report}.order`);
  const order = applyNavOrder(SECTIONS.map(([k]) => k), saved.order, (k) => k);
  const page = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<SectionKey | null>(null);
  const sections = () => [...(page.current?.querySelectorAll<HTMLElement>('[data-section]') ?? [])];
  const onScroll = () => {
    const el = page.current!;
    const line = el.querySelector('.crp-top')!.getBoundingClientRect().bottom + 60;
    const all = sections();
    const past = all.filter((x) => x.getBoundingClientRect().top <= line);
    const at = el.scrollTop + el.clientHeight >= el.scrollHeight - 2 ? all[all.length - 1] : past[past.length - 1] ?? all[0];
    setCurrent((at?.dataset.section as SectionKey) ?? null);
  };
  const goTo = (k: SectionKey, jump = false) => {
    const el = sections().find((x) => x.dataset.section === k);
    const top = page.current!.querySelector('.crp-top')!.getBoundingClientRect();
    if (el) page.current!.scrollBy({ top: el.getBoundingClientRect().top - top.bottom - 16, behavior: jump || window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };

  // A tab opened in a new browser tab names its section in the address.
  const openAt = useRef(useLocation().hash.slice(1) as SectionKey);
  useEffect(() => {
    if (saved.ready) goTo(openAt.current, true);
  }, [saved.ready]);

  const months = useMemo(() => reportMonths(rows, today), [rows, today]);
  // Fixed by the whole client's totals, so a filter never repaints a status.
  const palettes = useMemo(() => {
    const make = (dim: 'eco' | 'obi' | 'state' | 'trade'): Palette => {
      const names = countReport(rows, dim).map((c) => c.name);
      const slot = new Map(names.map((n, i) => [n, i]));
      return { order: names, color: (name) => ((slot.get(name) ?? 8) < 8 ? `var(--chart-${slot.get(name)! + 1})` : 'var(--chart-other)') };
    };
    return { place: countReport(rows, 'place').map((c) => c.name), asset: countReport(rows, 'asset').map((c) => c.name), eco: make('eco'), obi: make('obi'), state: make('state'), trade: make('trade') };
  }, [rows]);

  const now = filterReport(rows, filters, today);
  // The pace compares months, so a picked period does not narrow it.
  const everyPeriod = filterReport(rows, filters, today, ['period']);
  const pace = reportPace(everyPeriod, months, today);
  const first = rows.length ? rows[rows.length - 1].day : null;

  /** Each section's double click lists only the work orders that section counts. */
  const opener = (kind: ListKind, counted: (r: ClientReportRow) => boolean) => (pick: ReportFilters, except: ReportDim[]) => {
    const f = { ...filters };
    for (const d of except) delete f[d];
    const all = { ...f, ...pick };
    setOpen({ kind, title: pickText(all) || 'All work orders', rows: filterReport(rows, all, today).filter(counted), wo: null });
  };
  const toggle = (pick: ReportFilters, add = false) =>
    go((add ? addReport : toggleReport)(latest.current.filters, pick), [...new Set([...latest.current.clicked, ...(Object.keys(pick) as (keyof ReportFilters)[])])]);
  const onEmptyClick = (e: MouseEvent) => {
    if (!clicked.length || (e.target as Element).closest('button, a, input, select, label, table')) return;
    // Text being selected to copy is not a click on an empty space.
    if (window.getSelection()?.isCollapsed === false) return;
    const next = { ...filters };
    for (const d of clicked) delete next[d];
    go(next, []);
  };
  const [size, setSize] = useState<ReportSize>('all');
  const inMoney = (r: ClientReportRow) => (!finishedOnly || r.finished) && reportOfSize(r, size);
  const needed = (r: ClientReportRow) => r.proposal !== 'Not needed';
  const marks = useMarks(toggle, opener('volume', () => true));
  // Each amount lists the jobs it adds up, so the list and the bar agree.
  const amountIn = (m: ReportMoney) => (r: ClientReportRow) => inMoney(r) && reportAmount(r, m) !== null;
  const moneyMarks: Record<ReportMoney, Marks> = {
    invoiced: useMarks(toggle, opener('money', amountIn('invoiced'))),
    cost: useMarks(toggle, opener('money', amountIn('cost'))),
    quote: useMarks(toggle, opener('money', amountIn('quote'))),
    profit: useMarks(toggle, opener('money', amountIn('profit'))),
  };
  const billing = (r: ClientReportRow) => r.invoice_days !== null || r.waiting_days !== null;
  const invoiceMarks = useMarks(toggle, opener('invoicing', billing));
  const acceptMarks = useMarks(toggle, opener('accept', (r) => r.accept_days !== null));
  const finishMarks = useMarks(toggle, opener('completion', (r) => r.complete_days !== null));
  const timedMarks = useMarks(toggle, opener('invoicing', (r) => r.invoice_days !== null));
  const judgedIn = (c: ReportCheck) => (r: ClientReportRow) => reportJudged(c).includes(r[c]);
  const checkMarks: Record<ReportCheck, Marks> = {
    ivr: useMarks(toggle, opener('ivr', judgedIn('ivr'))),
    ivr_due: useMarks(toggle, opener('ivr_due', judgedIn('ivr_due'))),
    sched_due: useMarks(toggle, opener('sched_due', judgedIn('sched_due'))),
  };
  const isFix = (r: ClientReportRow) => REPORT_FIX_JUDGED.includes(r.fix);
  const wentBack = (r: ClientReportRow) => r.fix === 'More than one visit';
  const fixMarks = useMarks(toggle, opener('fix', isFix));
  const backMarks = useMarks(toggle, opener('fix', wentBack));
  const incurredMarks = useMarks(toggle, opener('fix', () => true));
  const isRepeat = (r: ClientReportRow) => r.repeat === 'Reopened' || r.repeat === 'New work order';
  const live = (r: ClientReportRow) => r.stage !== 'Cancelled';
  const repeatMarks = useMarks(toggle, opener('repeat', isRepeat));
  /** What the list and the charts under the switch on Repeat issues count. */
  const [repeatKind, setRepeatKind] = useState<ReportRepeatKind>('all');
  const inKind = (r: ClientReportRow) => isRepeat(r) && (repeatKind === 'all' || r.repeat === repeatKind);
  const kindMarks = useMarks(toggle, opener('repeat', inKind));
  const busyMarks = useMarks(toggle, opener('repeat', live));
  const storeMarks = useMarks(toggle, opener('store', reportAnswered));
  const answered = (r: ClientReportRow) => isReportP1(r) && r.checked_in_at !== null;
  const p1Marks = useMarks(toggle, opener('p1', answered));
  const undatedMarks = useMarks(toggle, opener('ivr', () => true));
  const quoteMarks = useMarks(toggle, opener('turnaround', (r) => r.quote_days !== null));
  const proposalMarks = useMarks(toggle, opener('proposals', needed));

  // A picked month stays among the others; any other period really narrows.
  const chartExcept = (dim: ReportDim): ReportDim[] => (isReportMonth(filters.period) ? [dim, 'period'] : [dim]);
  const chartMonths = months.filter((m) => !filters.period || isReportMonth(filters.period) || filterReport(rows, { period: filters.period }, today).some((r) => r.month === m));
  const columns: ChartProps = { months: chartMonths, today, filters, marks };

  const found = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length ? now.filter((r) => { const t = COLS.map(([c]) => cell(r, c)).join(' ').toLowerCase(); return words.every((w) => t.includes(w)); }) : now;
  }, [now, search]);

  const years = [...new Set(months.map((m) => m.slice(0, 4)))].reverse();

  const money = now.filter(inMoney);
  const noCost = money.filter((r) => r.finished && r.cost === null);
  const need = now.filter(needed);
  const wasSent = (r: ClientReportRow) => needed(r) && r.proposal !== 'Not sent yet';
  const sent = now.filter(wasSent);
  const rejected = need.filter((r) => r.rejections > 0);
  const revised = rejected.filter((r) => r.revisions > 0);
  const revisionsPer = (of: ClientReportRow[]) => {
    const turned = of.filter((r) => needed(r) && r.rejections > 0);
    return turned.length ? (turned.reduce((n, r) => n + r.revisions, 0) / turned.length).toFixed(1) : '–';
  };
  const approved = need.filter((r) => r.proposal === 'Approved').length;
  const turnaround = reportStats(now, 'quote_days');
  const approval = reportStats(now, 'approval_days');
  const unsent = now.filter((r) => r.proposal === 'Not sent yet');
  const isOwed = (r: ClientReportRow) => r.proposal === 'Not sent yet' && r.stage === 'Open';
  const isOver = (r: ClientReportRow) => reportAmount(r, 'over_nte') === 100;
  const overPct = (all: ClientReportRow[]) => pct(all.filter(isOver).length, reportStats(all, 'over_nte').n);
  const overOf = reportStats(now, 'over_nte').n;
  const sentEarly = now.filter((r) => r.quote_sent_at && r.quote_days === null);
  // Raised by the client with no proposal: work above the NTE that skipped the quote.
  const raised = now.filter((r) => !needed(r) && r.stage !== 'Cancelled' && r.nte !== null && r.nte_first !== null && r.nte > r.nte_first);
  const needPace = reportPace(everyPeriod.filter(needed), months, today);
  // Both kinds stay in view when one is picked, and every share is out of all of them.
  const anyAsk = filterReport(rows, filters, today, ['ask']);
  const asked = (kind: ReportAsk) => (r: ClientReportRow) => r.ask === kind;
  const askSent = anyAsk.filter((r) => r.ask !== 'No proposal sent').length;
  const askNote = (of: ClientReportRow[]) =>
    of.length ? `${pct(of.length, askSent)} of proposals sent · ${pct(of.filter((r) => r.proposal === 'Approved').length, of.length)} approved, half within ${days(reportStats(of, 'approval_days').median)}` : 'none';
  const notClear = anyAsk.filter(asked('Not clear'));
  const pickAsk = (v: string) => {
    const next = { ...filters };
    if (v === 'all') delete next.ask;
    else next.ask = v;
    go(next, [...clicked.filter((x) => x !== 'ask'), 'ask']);
  };
  const proposalMonthRows = filterReport(rows, filters, today, chartExcept('proposal'));
  const monthTotals = new Map(countReport(filterReport(rows, filters, today, [...chartExcept('proposal'), 'ask']), 'month').map((c) => [c.name, c.n]));
  const outcomes = REPORT_PROPOSALS.filter((p) => p !== 'Not needed');

  const timing = reportStats(now, 'invoice_days');
  const isQuick = (r: ClientReportRow) => r.invoicing === 'Within 1 day';
  const quick = now.filter(isQuick).length;
  const unbilled = now.filter((r) => r.waiting_days !== null);
  const isBilled = (r: ClientReportRow) => r.finished;
  const billed = now.filter(isBilled);
  const invoicedJobs = reportStats(billed, 'invoiced');
  const sizeKpi = (of: keyof typeof SIZE_NAME, figure: 'average' | 'median') => {
    const jobs = billed.filter((r) => reportOfSize(r, of));
    const s = reportStats(jobs, 'invoiced');
    const label = `${figure === 'average' ? 'Average' : 'Median'} invoiced, ${SIZE_NAME[of].toLowerCase()}`;
    const count = `${num(s.n)} job${s.n === 1 ? '' : 's'}`;
    return (
      <Kpi label={label} value={usd(s[figure])} note={!s.n ? 'nothing invoiced' : figure === 'average' ? `average of ${count} · ${usd(s.total)} in total` : 'half are lower, half higher'}
        whole={whole((all) => usd(reportStats(all.filter((r) => isBilled(r) && reportOfSize(r, of)), 'invoiced')[figure]))} onClick={list('money', label, jobs)} />
    );
  };
  const completion = reportStats(now, 'complete_days');
  const accepting = reportStats(now, 'accept_days');
  // Every card follows the filters and says under it what it is without them.
  const whole = (figure: (all: ClientReportRow[]) => string) => (active ? figure(rows) : undefined);
  const wholeTime = (m: ReportTime, of: 'average' | 'median') => whole((all) => days(reportStats(all, m)[of]));
  const wholePace = (of: (r: ClientReportRow) => boolean) => whole((all) => {
    const p = reportPace(all.filter(of), months, today).perMonth;
    return p === null ? '–' : num(Math.round(p));
  });
  const slowest = (label: string, r: ClientReportRow | null, m: 'accept_days' | 'complete_days' | 'invoice_days') => (
    <Kpi label={label} value={days(r?.[m] ?? null)} note={r ? `${r.wo} · ${r.place}` : ''} whole={whole((all) => days(reportStats(all, m).high?.[m] ?? null))} onClick={r ? () => setOpen({ title: '', rows: null, wo: r.wo }) : undefined} />
  );
  const cycle = reportStats(now, 'cycle_days');
  const list = (kind: ListKind, title: string, of: ClientReportRow[]) => () => setOpen({ kind, title, rows: of, wo: null });
  const invoicedOnce = (r: ClientReportRow) => r.submitted_at !== null && r.invoicing !== 'No invoice needed';
  const wasRejected = (r: ClientReportRow) => invoicedOnce(r) && r.invoice_rejects.length > 0;
  const rejectedPct = (all: ClientReportRow[]) => pct(all.filter(wasRejected).length, all.filter(invoicedOnce).length);
  const resent = reportResendDays(now.filter(wasRejected));
  const toResend = now.filter((r) => wasRejected(r) && reportRejectOpen(r));
  const longestReject = Math.max(0, ...toResend.map((r) => reportRejectOpen(r)!.days!));
  const longest = Math.max(0, ...unbilled.map((r) => r.waiting_days!));
  /** The rows a chart of this grouping draws: every bar stays when one is picked. */
  const groupRows = (g: ReportGroupBy) => filterReport(rows, filters, today, g !== 'month' ? [g] : isReportMonth(filters.period) ? ['period'] : []);

  const fixJudged = now.filter(isFix);
  const isFirst = (r: ClientReportRow) => r.fix === 'Fixed first time';
  const isIncurred = (r: ClientReportRow) => r.fix === 'Billed for incurred';
  const saidNotFixed = (r: ClientReportRow) => wentBack(r) && r.fix_why === REPORT_FIX_WHY[0];
  const share = (of: (r: ClientReportRow) => boolean) => (all: ClientReportRow[]) => pct(all.filter(of).length, all.filter(isFix).length);
  const visitsPer = (all: ClientReportRow[]) => reportAverage(all.filter((r) => isFix(r) && r.visits).map((r) => r.visits))?.toFixed(1) ?? '–';
  const fixKpi = (label: string) => (
    <Kpi label={label} value={fixJudged.length ? share(isFirst)(now) : '–'} active={reportPicked(filters.fix, 'Fixed first time')} note={`${num(now.filter(isFirst).length)} of ${num(fixJudged.length)} completed`} whole={whole(share(isFirst))} {...fixMarks.on({ fix: 'Fixed first time' })} />
  );

  const repeatPct = (all: ClientReportRow[]) => pct(all.filter(isRepeat).length, all.filter(live).length);
  const repeated = now.filter(isRepeat);
  const nRepeat = (kind: 'Reopened' | 'New work order') => (all: ClientReportRow[]) => num(all.filter((r) => r.repeat === kind).length);
  /** Of the jobs not cancelled, the total Repeat calls is cut from too. */
  const ofLive = (n: number) => `${pct(n, now.filter(live).length)} of ${num(now.filter(live).length)} jobs`;
  const issues = reportRecurring(now);
  const places = palettes.place;
  const catchAll = now.filter((r) => live(r) && !reportOneAsset(r.asset));
  const both = now.filter((r) => r.repeat === 'Reopened' && r.repeat_of).length;
  const heard = now.filter(reportAnswered);
  const toCall = now.filter(reportToCall);
  const isHappy = (r: ClientReportRow) => r.store === 'Happy';
  const happyPct = (all: ClientReportRow[]) => pct(all.filter(isHappy).length, all.filter(reportAnswered).length);
  const heardPct = (all: ClientReportRow[]) => pct(all.filter(reportAnswered).length, all.filter((r) => reportAnswered(r) || reportToCall(r)).length);
  const problemPct = (all: ClientReportRow[]) => pct(all.filter(reportStoreProblem).length, all.filter(reportAnswered).length);
  const resolvedPct = (all: ClientReportRow[]) => pct(all.filter(isResolved).length, all.filter(reportStoreProblem).length);
  const unheardPct = (all: ClientReportRow[]) => pct(all.filter(reportToCall).length, all.filter((r) => reportAnswered(r) || reportToCall(r)).length);
  const isResolved = (r: ClientReportRow) => r.store === 'Problem resolved';
  const storeIssues = now.filter(reportStoreProblem).sort((a, b) => (b.store_on ?? b.day).localeCompare(a.store_on ?? a.day));
  const uncalled = now.filter((r) => r.store === 'No call needed').length;
  const emergencies = now.filter(isReportP1);
  const respond = reportStats(now.filter(answered), 'respond_days');
  const inWindow = (r: ClientReportRow) => reportAmount(r, 'p1_window') === 100;
  const windowPct = (all: ClientReportRow[]) => pct(all.filter(inWindow).length, all.filter(answered).length);
  // A cancelled job never had a visit to record.
  const unrecorded = (r: ClientReportRow) => isReportP1(r) && !r.checked_in_at && r.stage !== 'Cancelled';
  const callOffs = emergencies.filter((r) => !r.checked_in_at && r.stage === 'Cancelled').length;
  const windowKpi = (label: string) => (
    <Kpi label={label} value={respond.n ? windowPct(now) : '–'} note={`${num(now.filter(inWindow).length)} of ${num(respond.n)} with a check-in`} whole={whole(windowPct)} onClick={list('p1', `P1 emergencies within ${REPORT_P1_HOURS} hours`, now.filter(inWindow))} />
  );

  const judged = (c: ReportCheck, of = now) => of.filter(judgedIn(c)).length;
  const isCheck = (c: ReportCheck, t: ReportTiming[]) => (r: ClientReportRow) => t.some((x) => r[c] === REPORT_CHECKS[c][x]);
  const checkCount = (c: ReportCheck, ...t: ReportTiming[]) => now.filter(isCheck(c, t)).length;
  const wholeCheck = (c: ReportCheck, ...t: ReportTiming[]) => whole((all) => pct(all.filter(isCheck(c, t)).length, judged(c, all)));
  const undated = now.filter((r) => r.ivr === 'No date set by us').length;
  const timingKpi = (t: ReportTiming) => {
    const name = REPORT_CHECKS[check][t];
    return <Kpi label={name} value={pct(checkCount(check, t), judged(check))} active={reportPicked(filters[check], name)} note={`${num(checkCount(check, t))} of ${jobs(judged(check))}`} whole={wholeCheck(check, t)} {...checkMarks[check].on({ [check]: name })} />;
  };
  // The filters of the comparison left behind would narrow the new one unseen.
  const pickCheck = (c: ReportCheck) => {
    setCheck(c);
    const next = { ...filters };
    const dims = Object.keys(REPORT_CHECKS) as ReportCheck[];
    for (const d of dims) delete next[d];
    if (dims.some((d) => filters[d])) go(next, clicked.filter((d) => !dims.includes(d as ReportCheck)));
  };

  const body: Record<SectionKey, ReactNode> = {
    fix: (
      <>
        <div className="crp-kpis">
          {fixKpi('First time fix rate')}
          <Kpi label="Needed more than one visit" value={share(wentBack)(now)} active={reportPicked(filters.fix, 'More than one visit')} note={`${num(now.filter(wentBack).length)} of ${num(fixJudged.length)} completed`} whole={whole(share(wentBack))} {...fixMarks.on({ fix: 'More than one visit' })} />
          <Kpi label="Average visits per job" value={visitsPer(now)} note="completed jobs with a check-in" whole={whole(visitsPer)} />
          <Kpi label="Client said it was not fixed" value={num(now.filter(saidNotFixed).length)} note="marked Not Fixed on Ecotrak" whole={whole((all) => num(all.filter(saidNotFixed).length))} onClick={list('fix', 'The client said it was not fixed', now.filter(saidNotFixed))} />
          <Kpi label="Billed for incurred" value={num(now.filter(isIncurred).length)} active={reportPicked(filters.fix, 'Billed for incurred')} note="completed, left out of the rate" whole={whole((all) => num(all.filter(isIncurred).length))} {...incurredMarks.on({ fix: 'Billed for incurred' })} />
        </div>
        <div className="crp-pair">
          <Card chart="fix-total" title="Completed jobs" note="billed for incurred left out">
            <StatusBars rows={filterReport(rows, filters, today, ['fix']).filter(isFix)} dim="fix" order={REPORT_FIX_JUDGED} color={(n) => FIX_COLOR[n]} filters={filters} marks={fixMarks} />
          </Card>
          <Card chart="fix-month" title="Completed jobs, by month received" note="same colors as the totals">
            <MonthColumns {...columns} marks={fixMarks} rows={filterReport(rows, filters, today, chartExcept('fix')).filter(isFix)} dim="fix" order={[...REPORT_FIX_JUDGED]} color={(n) => FIX_COLOR[n]} />
          </Card>
        </div>
        <RateCard chart="fix-pct" title="First time fix rate" measure="first_fix" what="fixed first time" rowsFor={groupRows} columns={{ ...columns, marks: fixMarks }} />
        <Card chart="fix-why" title="Why we needed more than one visit" note="one reason per job">
          <StatusBars rows={filterReport(rows, filters, today, ['fix_why']).filter(wentBack)} dim="fix_why" order={REPORT_FIX_WHY} color={() => 'var(--chart-4)'} plain filters={filters} marks={backMarks} />
        </Card>
        <p className="crp-note">
          Fixed first time = completed with one check-in, and nothing showing that we went back. A second visit is a second check-in on Ecotrak or in OBI, or a
          job marked Not Fixed, Return Visit Required, Return Trip Needed or Waiting for Parts after the first visit. Billed for incurred comes from the box on ClickUp.
        </p>
      </>
    ),
    repeat: (
      <>
        <div className="crp-kpis is-four">
          <Kpi label="Repeat calls" value={repeatPct(now)} note={`${num(repeated.length)} of ${num(now.filter(live).length)} jobs`} whole={whole(repeatPct)} onClick={list('repeat', 'Repeat calls', repeated)} />
          <Kpi label="Reopened after completion" value={nRepeat('Reopened')(now)} active={reportPicked(filters.repeat, 'Reopened')} note={`${ofLive(now.filter((r) => r.repeat === 'Reopened').length)} · same work order, we checked in again`} whole={whole(nRepeat('Reopened'))} {...repeatMarks.on({ repeat: 'Reopened' })} />
          <Kpi label="New work order" value={nRepeat('New work order')(now)} active={reportPicked(filters.repeat, 'New work order')} note={`${ofLive(now.filter((r) => r.repeat === 'New work order').length)} · same store and asset, within ${REPORT_REPEAT_DAYS} days`} whole={whole(nRepeat('New work order'))} {...repeatMarks.on({ repeat: 'New work order' })} />
          <Kpi label="Recurring issues" value={num(issues.length)} note={`${ofLive(issues.reduce((n, x) => n + x.rows.length, 0))} · at ${num(new Set(issues.map((x) => x.place)).size)} location${new Set(issues.map((x) => x.place)).size === 1 ? '' : 's'}, ${REPORT_RECURRING} times or more`} whole={whole((all) => num(reportRecurring(all).length))} />
        </div>
        <div className="crp-switches">
          <Switch label="Came back as" value={repeatKind} onChange={setRepeatKind} options={[['all', 'All repeats'], ['Reopened', 'Same work order'], ['New work order', 'New work order, same store and asset']]} />
        </div>
        <Card title="Permanent repair opportunities" note={repeatKind === 'New work order' ? `same store, same asset, ${REPORT_RECURRING} work orders or more` : `same store, same asset, ${REPORT_RECURRING} times or more${repeatKind === 'Reopened' ? ', with a reopened job' : ''}`}>
          <RecurringTable key={repeatKind} issues={reportRecurringOf(issues, repeatKind)} onOpen={(x) => setOpen({ kind: 'recurring', title: `${x.place} · ${x.asset}`, rows: x.rows, wo: null })} />
        </Card>
        <div className="crp-pair is-even">
          <Card chart="repeat-place" title="Busiest locations" note="all work orders, cancelled left out">
            <StatusBars rows={filterReport(rows, filters, today, ['place']).filter(live)} dim="place" order={places} color={() => 'var(--chart-1)'} plain limit={10} filters={filters} marks={busyMarks} />
          </Card>
          <Card chart="repeat-asset" title="Repeat calls, by what was repaired">
            <StatusBars rows={filterReport(rows, filters, today, ['asset']).filter(inKind)} dim="asset" order={palettes.asset} color={() => 'var(--chart-4)'} plain limit={10} filters={filters} marks={kindMarks} />
          </Card>
        </div>
        <RateCard chart="repeat-pct" title="Repeat call rate" measure="repeat_rate" what={repeatKind === 'all' ? 'were repeat calls' : repeatKind === 'Reopened' ? 'were reopened' : 'were a new work order for the same asset'} color="var(--chart-4)"
          rowsFor={(g) => groupRows(g).map((r) => (isRepeat(r) && !inKind(r) ? { ...r, repeat: 'Not a repeat' } : r))} columns={{ ...columns, marks: kindMarks }} />
        <p className="crp-note">
          A repeat call is a job we had to check in to again after completing it, or a new work order for the same asset at the same store within {REPORT_REPEAT_DAYS} days of the one before.
          {both > 0 && ` ${num(both)} job${both === 1 ? ' is' : 's are'} both and counted once, as reopened.`} Each reopening counts as one more time in the list. Cancelled jobs are left out.
          {catchAll.length > 0 && <> <button type="button" className="crp-link" onClick={list('repeat', 'General handyman jobs', catchAll)}>{jobs(catchAll.length)}</button> are under Handyman on Ecotrak, which covers all kinds of work, so they count as repeats only when reopened.</>}
        </p>
      </>
    ),
    store: (
      <>
        <div className="crp-kpis">
          <Kpi label="Happy stores" value={happyPct(now)} active={reportPicked(filters.store, 'Happy')} note={`${num(heard.filter(isHappy).length)} of ${num(heard.length)} that answered`} whole={whole(happyPct)} {...storeMarks.on({ store: 'Happy' })} />
          <Kpi label="Stores that answered" value={heardPct(now)} note={`${num(heard.length)} of ${num(heard.length + toCall.length)} completed jobs`} whole={whole(heardPct)} onClick={list('store', 'Stores that answered', heard)} />
          <Kpi label="Told us about a problem" value={problemPct(now)} note={`${num(storeIssues.length)} of ${num(heard.length)} that answered`} whole={whole(problemPct)} onClick={list('store', 'Told us about a problem', storeIssues)} />
          <Kpi label="Problems resolved" value={resolvedPct(now)} active={reportPicked(filters.store, 'Problem resolved')} note={`${num(now.filter(isResolved).length)} of ${num(storeIssues.length)} reported`} whole={whole(resolvedPct)} {...storeMarks.on({ store: 'Problem resolved' })} />
          <Kpi label="No answer yet" value={unheardPct(now)} note={`${num(toCall.length)} of ${num(heard.length + toCall.length)} completed jobs`} whole={whole(unheardPct)} onClick={list('tocall', 'No answer from the store yet', toCall)} />
        </div>
        <div className="crp-pair">
          <Card chart="store-total" title="What the stores said">
            <StatusBars rows={filterReport(rows, filters, today, ['store']).filter(reportAnswered)} dim="store" order={REPORT_STORE_ANSWERS} color={(n) => STORE_COLOR[n]} filters={filters} marks={storeMarks} />
          </Card>
          <Card chart="store-month" title="What the stores said, by month received" note="same colors as the totals">
            <MonthColumns {...columns} marks={storeMarks} rows={filterReport(rows, filters, today, chartExcept('store')).filter(reportAnswered)} dim="store" order={[...REPORT_STORE_ANSWERS]} color={(n) => STORE_COLOR[n]} />
          </Card>
        </div>
        <Card title="Problems the stores told us about" note="newest call first">
          <StoreProblems rows={storeIssues} onOpen={(wo) => setOpen({ title: '', rows: null, wo })} />
        </Card>
        <RateCard chart="store-pct" title="Happy stores" measure="store_happy" what="were happy" rowsFor={groupRows} columns={{ ...columns, marks: storeMarks }} />
        <p className="crp-note">
          Our team calls the store manager after a job is completed and notes the answer on ClickUp. Happy stores and problems are out of the stores that answered.
          Not part of our work = we looked into it, and it was outside this work order.
          {uncalled > 0 && ` ${jobs(uncalled)} needed no call, mostly because they were billed for incurred.`}
        </p>
      </>
    ),
    'follow-ups': (
      <FollowUpsPart data={data} filters={filters} active={active} columns={columns} months={months} toggle={toggle} onOpen={(wo) => setOpen({ title: '', rows: null, wo })} />
    ),
    ivr: (
      <>
        <div className="crp-kpis is-three">
          {(Object.keys(REPORT_CHECKS) as ReportCheck[]).map((c) => (
            <Kpi key={c} label={BY_NAME[c]} value={pct(checkCount(c, 'on', 'early'), judged(c))} active={check === c} note={`${num(checkCount(c, 'on', 'early'))} of ${jobs(judged(c))}`} whole={wholeCheck(c, 'on', 'early')} onClick={() => pickCheck(c)} />
          ))}
        </div>
        <div className="crp-controls">
          <Switch label="Compare with" value={check} onChange={pickCheck} options={[['ivr', 'Scheduled date'], ['ivr_due', 'Due date'], ['sched_due', 'Scheduled vs due date']]} />
          <span className="crp-note">{CHECK_TEXT[check].note}</span>
        </div>
        <div className="crp-kpis is-four">
          {timingKpi('on')}
          {timingKpi('early')}
          {timingKpi('late')}
          <Kpi label="No date set by us" value={num(undated)} active={reportPicked(filters.ivr, 'No date set by us')} note="checked in with only Ecotrak's due date" whole={whole((all) => num(all.filter((r) => r.ivr === 'No date set by us').length))} {...undatedMarks.on({ ivr: 'No date set by us' })} />
        </div>
        <div className="crp-pair">
          <Card chart="ivr-total" title={CHECK_TEXT[check].title}>
            <StatusBars rows={filterReport(rows, filters, today, [check]).filter(judgedIn(check))} dim={check} order={reportJudged(check)} color={checkColor(check)} filters={filters} marks={checkMarks[check]} />
          </Card>
          <Card chart="ivr-month" title={`${CHECK_TEXT[check].title}, by month received`} note="same colors as the totals">
            <MonthColumns {...columns} marks={checkMarks[check]} rows={filterReport(rows, filters, today, chartExcept(check)).filter(judgedIn(check))} dim={check} order={[...reportJudged(check)]} color={checkColor(check)} />
          </Card>
        </div>
        <TimingCard check={check} rowsFor={groupRows} onList={(title, of) => setOpen({ kind: 'unvisited', title, rows: of, wo: null })} columns={{ ...columns, marks: checkMarks[check] }} />
        <p className="crp-note">
          All from Ecotrak. Scheduled = the arrival date we set, as it stood at the first check-in. Due date = the date Ecotrak gave from the priority, before we
          changed it. Check-in = the first time we marked the job Arrived; Ecotrak does not say whether that was by phone or on its website. Days are the
          store's own, so a job due in a few hours is on time any time that day. Later visits are not counted.
        </p>
      </>
    ),
    'work-orders': (
      <>
        <div className="crp-kpis is-eight">
          <Kpi label="Work orders received so far" value={num(now.length)} note={active ? `of ${num(rows.length)} in total` : first ? `since ${dayText(first)}` : ''}
            onClick={list('volume', pickText(filters) || 'All work orders', now)} />
          <Kpi label="Average per month" value={pace.perMonth === null ? '–' : num(Math.round(pace.perMonth))}
            note={pace.months ? `over ${pace.months} finished month${pace.months === 1 ? '' : 's'}` : 'after the first full month'} whole={wholePace(() => true)} />
          <Kpi label="Average total invoiced" value={usd(invoicedJobs.average)} note={`per job, over ${num(invoicedJobs.n)} invoiced`} whole={whole((all) => usd(reportStats(all.filter(isBilled), 'invoiced').average))} onClick={list('money', 'Invoiced', billed)} />
          <Kpi label="Average time to invoice" value={days(timing.average)} note="from completed to invoice submitted" whole={wholeTime('invoice_days', 'average')}
            onClick={list('invoicing', 'Time to invoice', now.filter((r) => r.invoice_days !== null))} />
          <Kpi label="Average completion time" value={days(completion.average)} note="from assigned to completed" whole={wholeTime('complete_days', 'average')}
            onClick={list('completion', 'Completion time', now.filter((r) => r.complete_days !== null))} />
          <Kpi label="Average start to finish" value={days(cycle.average)} note="from received to invoice submitted" whole={wholeTime('cycle_days', 'average')}
            onClick={list('cycle', 'Received to invoice submitted', now.filter((r) => r.cycle_days !== null))} />
          {fixKpi('First time fix rate')}
          {windowKpi(`P1 within ${REPORT_P1_HOURS} hours`)}
        </div>

        <Card
          chart="received"
          title="Work orders received per month"
          note={
            <span className="crp-key">
              {ACCEPT_ORDER.filter((a) => rows.some((r) => r.acceptance === a)).map((a) => (
                <button key={a} type="button" aria-pressed={reportPicked(filters.acceptance, a)} {...marks.on({ acceptance: a })}><i style={{ background: ACCEPT_COLOR[a] }} />{a}</button>
              ))}
            </span>
          }
        >
          <MonthColumns {...columns} rows={filterReport(rows, filters, today, chartExcept('acceptance'))} dim="acceptance" order={ACCEPT_ORDER} color={(a) => ACCEPT_COLOR[a]}
            average={filters.acceptance || filters.period ? null : pace.perMonth} />
        </Card>

        {(['eco', 'obi'] as const).map((dim) => {
          const where = dim === 'eco' ? 'on Ecotrak' : 'in OBI';
          return (
            <div className="crp-pair" key={dim}>
              <Card chart={`${dim}-total`} title={`Status ${where}, in total`} note="now">
                <StatusBars rows={filterReport(rows, filters, today, [dim])} dim={dim} {...palettes[dim]} filters={filters} marks={marks} />
              </Card>
              <Card chart={`${dim}-month`} title={`Status ${where}, by month received`} note="same colors as the totals">
                <MonthColumns {...columns} rows={filterReport(rows, filters, today, chartExcept(dim))} dim={dim} {...palettes[dim]} />
              </Card>
            </div>
          );
        })}

        <div className="crp-pair is-even">
          {(['state', 'trade'] as const).map((dim) => (
            <BreakdownCard key={dim} dim={dim} rows={filterReport(rows, filters, today, [dim])} monthRows={filterReport(rows, filters, today, chartExcept(dim))} palette={palettes[dim]} columns={columns} />
          ))}
        </div>
        <LocationCard rows={filterReport(rows, filters, today, ['place'])} order={palettes.place} columns={columns} />
      </>
    ),

    cost: (
      <>
        <div className="crp-kpis is-four">
          {sizeKpi('under', 'average')}
          {sizeKpi('under', 'median')}
          {sizeKpi('project', 'average')}
          {sizeKpi('project', 'median')}
        </div>
        <div className="crp-controls">
          <Switch label="Amount invoiced" value={size} onChange={setSize} options={[['all', 'Any amount'], ['under', SIZE_NAME.under], ['project', SIZE_NAME.project]]} />
          <Switch label="Jobs counted" value={finishedOnly ? 'done' : 'all'} onChange={(v) => setFinishedOnly(v === 'done')} options={[['done', 'Completed and invoiced'], ['all', 'All jobs']]} />
          <Switch label="Group by" value={by} onChange={setBy} options={GROUP_BY} />
          <Switch label="Bars show" value={show} onChange={setShow} options={[['total', 'Total'], ['average', 'Average per job']]} />
          <span className="crp-note">
            Months are when the work order was received.{' '}
            {noCost.length > 0 && (
              <button type="button" className="crp-link" onClick={() => setOpen({ kind: 'money', title: 'Invoiced, no cost on ClickUp', rows: noCost, wo: null })}>
                {num(noCost.length)} invoiced job{noCost.length === 1 ? ' has' : 's have'} no cost on ClickUp and {noCost.length === 1 ? 'is' : 'are'} left out of cost and profit
              </button>
            )}
          </span>
        </div>
        <div className="crp-quad">
          {(['invoiced', 'cost', 'profit', 'quote'] as const).map((m) => (
            <MoneyCard
              key={m} measure={m} by={by} show={show} rows={money}
              chartRows={groupRows(by).filter(inMoney)}
              paceRows={everyPeriod.filter(inMoney)}
              wholeRows={active ? rows.filter(inMoney) : null}
              wholeMonths={months}
              columns={{ ...columns, marks: moneyMarks[m] }}
              onOpen={(r) => setOpen({ title: '', rows: null, wo: r.wo })}
            />
          ))}
        </div>
      </>
    ),

    proposals: (
      <>
        <p className="crp-note">A job needs a proposal when the work costs more than the NTE, so the client has to approve our quote first. We count the ones that went through a proposal on Ecotrak.</p>
        <div className="crp-switches">
          <Switch label={DIM_LABEL.ask} value={filters.ask ?? 'all'} onChange={pickAsk} options={[['all', 'All proposals'], ...REPORT_ASKS.slice(0, 2).map((k) => [k, k] as const)]} />
        </div>
        <div className="crp-kpis is-two">
          {REPORT_ASKS.slice(0, 2).map((k) => {
            const of = anyAsk.filter(asked(k));
            return <Kpi key={k} label={k} value={num(of.length)} active={reportPicked(filters.ask, k)} note={askNote(of)} whole={whole((all) => num(all.filter(asked(k)).length))} onClick={list('ask', k, of)} />;
          })}
        </div>
        <p className="crp-note">
          Work exceeded the NTE: we sent the proposal while still checked in on site. Required quote approval: we sent it after leaving, or before any visit, and waited for the answer.
          {notClear.length > 0 && <>{' '}<button type="button" className="crp-link" onClick={list('ask', 'Not clear: the check-in was left open', notClear)}>{jobs(notClear.length)}</button> {notClear.length === 1 ? 'is' : 'are'} in neither: the check-in was still open more than {REPORT_ON_SITE_HOURS} hours later.</>}
        </p>
        <div className="crp-kpis">
          <Kpi label="Needed a proposal" value={num(need.length)} note={`${pct(need.length, anyAsk.length)} of ${jobs(anyAsk.length)}`} whole={whole((all) => num(all.filter(needed).length))}
            onClick={() => setOpen({ kind: 'proposals', title: 'Needed a proposal', rows: need, wo: null })} />
          <Kpi label="Average per month" value={needPace.perMonth === null ? '–' : num(Math.round(needPace.perMonth))} note="needed a proposal, finished months" whole={wholePace(needed)} />
          <Kpi label="Proposals sent" value={num(sent.length)} note={need.length > sent.length ? `${num(need.length - sent.length)} not sent yet` : 'every one that needed it'} whole={whole((all) => num(all.filter(wasSent).length))}
            onClick={() => setOpen({ kind: 'proposals', title: 'Proposals sent', rows: sent, wo: null })} />
          <Kpi label="Approved" value={pct(approved, sent.length)} active={reportPicked(filters.proposal, 'Approved')} note={`${num(approved)} of ${num(sent.length)} sent`} whole={whole((all) => pct(all.filter((r) => r.proposal === 'Approved').length, all.filter(wasSent).length))} {...proposalMarks.on({ proposal: 'Approved' })} />
          <Kpi label="Revisions per rejected job" value={revisionsPer(now)} whole={whole(revisionsPer)}
            note={rejected.length ? `${num(revised.length)} of ${num(rejected.length)} rejected were revised and sent again` : 'none rejected'}
            onClick={list('revised', 'Rejected at least once', rejected)} />
        </div>
        <div className="crp-pair">
          <Card chart="proposals-total" title="How the proposals ended" note="on Ecotrak">
            <StatusBars rows={filterReport(rows, filters, today, ['proposal']).filter(needed)} dim="proposal" order={outcomes} color={(p) => PROPOSAL_COLOR[p]} filters={filters} marks={proposalMarks} />
          </Card>
          <Card chart="proposals-month" title="Needed a proposal, by month received" note="% of the month's work orders">
            <MonthColumns {...columns} marks={proposalMarks} rows={proposalMonthRows.filter(needed)} dim="proposal" order={outcomes} color={(p) => PROPOSAL_COLOR[p]}
              under={(m, n) => pct(n, monthTotals.get(m) ?? 0)} />
          </Card>
        </div>
        <Card chart="proposals-by" title={`Needed a proposal, per ${proposalBy}`} note={<Switch label="Group by" value={proposalBy} onChange={setProposalBy} options={[['trade', 'Trade'], ['state', 'State']]} />}>
          <StatusBars rows={filterReport(rows, filters, today, [proposalBy]).filter(needed)} dim={proposalBy} order={palettes[proposalBy].order} color={() => 'var(--chart-1)'} plain filters={filters} marks={proposalMarks} />
        </Card>
        <h3 className="crp-part">Quote turnaround and the NTE</h3>
        <div className="crp-kpis">
          <Kpi label="Average quote turnaround" value={days(turnaround.average)} note={`from first check-in to quote sent, ${num(turnaround.n)} quotes`} whole={wholeTime('quote_days', 'average')} onClick={list('turnaround', 'Quote turnaround', now.filter((r) => r.quote_days !== null))} />
          <Kpi label="Median quote turnaround" value={days(turnaround.median)} note="half are faster, half slower" whole={wholeTime('quote_days', 'median')} />
          <Kpi label="Client approval time" value={days(approval.average)} note={`from sent to approved, median ${days(approval.median)}`} whole={wholeTime('approval_days', 'average')} onClick={list('approval', 'Client approval time', now.filter((r) => r.approval_days !== null))} />
          <Kpi label="Quotes still to send" value={num(unsent.filter(isOwed).length)} note={`${num(unsent.length - unsent.filter(isOwed).length)} others ended without one`} whole={whole((all) => num(all.filter(isOwed).length))} onClick={list('unsent', 'Proposal started, not sent', unsent)} />
          <Kpi label="Quotes above the NTE" value={overOf ? overPct(now) : '–'} note={`${num(now.filter(isOver).length)} of ${num(overOf)}, when we sent them`} whole={whole(overPct)} onClick={list('nte', 'Quotes against the NTE when sent', now.filter((r) => reportAmount(r, 'over_nte') !== null))} />
        </div>
        <TimeCard chart="quote-time" title="Quote turnaround" note="From our first check-in to the first proposal sent, on Ecotrak" measure="quote_days" per="quote" color="var(--chart-5)" rowsFor={groupRows} columns={{ ...columns, marks: quoteMarks }} />
        <p className="crp-note">
          Nights and weekends are counted. The NTE goes up when the client approves a quote, so each quote is compared with the NTE at the time we sent it.{' '}
          {sentEarly.length > 0 && <><button type="button" className="crp-link" onClick={list('turnaround', 'Quotes with no turnaround', sentEarly)}>{num(sentEarly.length)} quote{sentEarly.length === 1 ? '' : 's'}</button> had no check-in before being sent and {sentEarly.length === 1 ? 'is' : 'are'} left out of the turnaround. </>}
          {raised.length > 0 && <>On <button type="button" className="crp-link" onClick={list('raised', 'NTE raised without a proposal', raised)}>{jobs(raised.length)}</button> the client raised the NTE without a proposal.</>}
        </p>
      </>
    ),

    speed: (
      <>
        <div className="crp-kpis is-six">
          <Kpi label="Average time to accept" value={days(accepting.average)} note={`over ${jobs(accepting.n)} accepted`} whole={wholeTime('accept_days', 'average')}
            onClick={list('accept', 'Time to accept', now.filter((r) => r.accept_days !== null))} />
          <Kpi label="Median time to accept" value={days(accepting.median)} note="half are faster, half slower" whole={wholeTime('accept_days', 'median')} />
          {slowest('Slowest to accept', accepting.high, 'accept_days')}
          <Kpi label="Average time to finish a job" value={days(completion.average)} note={`over ${jobs(completion.n)} completed`} whole={wholeTime('complete_days', 'average')}
            onClick={list('completion', 'Time to finish a job', now.filter((r) => r.complete_days !== null))} />
          <Kpi label="Median time to finish a job" value={days(completion.median)} note="half are faster, half slower" whole={wholeTime('complete_days', 'median')} />
          {slowest('Slowest to finish', completion.high, 'complete_days')}
        </div>
        <div className="crp-pair is-even">
          <TimeCard chart="accept" title="Time to accept" note="From assigned to us to accepted, on Ecotrak" measure="accept_days" per="job" color="var(--chart-1)" rowsFor={groupRows} columns={{ ...columns, marks: acceptMarks }} />
          <TimeCard chart="finish" title="Time to finish a job" note="From assigned to us to completed, on Ecotrak" measure="complete_days" per="job" color="var(--chart-3)" rowsFor={groupRows} columns={{ ...columns, marks: finishMarks }} />
        </div>
        <p className="crp-note">Nights and weekends are counted. Months are when the work order was received. A job reopened and finished again counts to its last finish.</p>
        <h3 className="crp-part">P1 emergencies</h3>
        <div className="crp-kpis is-four">
          <Kpi label="Average response time" value={took(respond.average)} note="from assigned to us to first check-in" whole={whole((all) => took(reportStats(all.filter(answered), 'respond_days').average))} onClick={list('p1', 'P1 emergencies', now.filter(answered))} />
          <Kpi label="Median response time" value={took(respond.median)} note="half are faster, half slower" whole={whole((all) => took(reportStats(all.filter(answered), 'respond_days').median))} />
          {windowKpi(`Within ${REPORT_P1_HOURS} hours`)}
          <Kpi label="No check-in on Ecotrak" value={num(emergencies.filter(unrecorded).length)} note={callOffs ? `${num(callOffs)} of the ${num(emergencies.length)} were cancelled before a visit` : `of ${num(emergencies.length)}`} whole={whole((all) => num(all.filter(unrecorded).length))}
            onClick={list('unvisited', 'P1 emergencies with no check-in', emergencies.filter((r) => !r.checked_in_at))} />
        </div>
        <RateCard chart="p1-window" title={`P1 emergencies checked in to within ${REPORT_P1_HOURS} hours`} measure="p1_window" what={`within ${REPORT_P1_HOURS} hours`} groupBy={GROUP_BY.slice(0, 3)} rowsFor={groupRows} columns={{ ...columns, marks: p1Marks }} />
        <p className="crp-note">
          P1 = L1 Emergency on Ecotrak, as it stands now. The time runs from when the job was assigned to us to our first Arrived. A job with no check-in has no time, so it is not in the percentage.
        </p>
        <OutliersPart every={rows} shown={now} filtered={active} onList={(title, of) => setOpen({ kind: 'outliers', title, rows: of, wo: null })} onOpen={(wo) => setOpen({ title: '', rows: null, wo })} />
      </>
    ),

    invoicing: (
      <>
        <div className="crp-kpis">
          <Kpi label="Average time to invoice" value={days(timing.average)} note={`over ${num(timing.n)} invoice${timing.n === 1 ? '' : 's'}`} whole={wholeTime('invoice_days', 'average')}
            onClick={() => setOpen({ kind: 'invoicing', title: 'Invoiced', rows: now.filter((r) => r.invoice_days !== null), wo: null })} />
          <Kpi label="Median time to invoice" value={days(timing.median)} note="half are faster, half slower" whole={wholeTime('invoice_days', 'median')} />
          <Kpi label="Invoiced within 1 day" value={pct(quick, timing.n)} active={reportPicked(filters.invoicing, 'Within 1 day')} note={`${num(quick)} of ${num(timing.n)}`} whole={whole((all) => pct(all.filter(isQuick).length, reportStats(all, 'invoice_days').n))} {...invoiceMarks.on({ invoicing: 'Within 1 day' })} />
          {slowest('Slowest', timing.high, 'invoice_days')}
          <Kpi label="Not invoiced yet" value={num(unbilled.length)} note={unbilled.length ? `completed, the longest ${days(longest)} ago` : 'every completed job is invoiced'} whole={whole((all) => num(all.filter((r) => r.waiting_days !== null).length))}
            onClick={() => setOpen({ kind: 'invoicing', title: 'Completed, not invoiced yet', rows: unbilled, wo: null })} />
        </div>
        <div className="crp-pair">
          <Card chart="invoices-took" title="How long invoices took" note="from completed to submitted, on Ecotrak">
            <StatusBars rows={filterReport(rows, filters, today, ['invoicing']).filter(billing)} dim="invoicing" order={REPORT_INVOICING_COUNTED} plain
              color={(k) => (k === 'Not invoiced yet' ? 'var(--chart-2)' : 'var(--chart-1)')} filters={filters} marks={invoiceMarks} />
          </Card>
          <TimeCard chart="invoices-time" title="Time to invoice" measure="invoice_days" per="invoice" color="var(--chart-1)" rowsFor={groupRows} columns={{ ...columns, marks: timedMarks }} />
        </div>
        <p className="crp-note">Weekends are counted. Months are when the work order was received. A job finished again after being reopened counts from the last finish before its invoice.</p>
        <h3 className="crp-part">Rejected invoices</h3>
        <div className="crp-kpis is-four">
          <Kpi label="Invoices rejected" value={rejectedPct(now)} note={`${num(now.filter(wasRejected).length)} of ${num(now.filter(invoicedOnce).length)} invoices`} whole={whole(rejectedPct)} onClick={list('resend', 'Invoices rejected at least once', now.filter(wasRejected))} />
          <Kpi label="Average time to send again" value={days(reportAverage(resent))} note={`from rejected to sent again, ${num(resent.length)} time${resent.length === 1 ? '' : 's'}`} whole={whole((all) => days(reportAverage(reportResendDays(all.filter(wasRejected)))))}
            onClick={list('resend', 'Rejected invoices we sent again', now.filter((r) => wasRejected(r) && r.invoice_rejects.some((x) => x.resent_at)))} />
          <Kpi label="Median time to send again" value={days(reportMedian(resent))} note="half are faster, half slower" whole={whole((all) => days(reportMedian(reportResendDays(all.filter(wasRejected)))))} />
          <Kpi label="Rejected, waiting for us" value={num(toResend.length)} note={toResend.length ? `${usd(toResend.reduce((n, r) => n + (r.invoiced ?? 0), 0))}, the longest for ${days(longestReject)}` : 'nothing to send again'} whole={whole((all) => num(all.filter((r) => wasRejected(r) && reportRejectOpen(r)).length))}
            onClick={list('rejected', 'Rejected, waiting for us', toResend)} />
        </div>
        <Card title="Rejected invoices we still have to send again" note="the longest waiting first">
          {toResend.length ? <RowsTable kind="rejected" first={5} rows={toResend} onOpen={(wo) => setOpen({ title: '', rows: null, wo })} /> : <p className="crp-empty">No rejected invoice is waiting for us here.</p>}
        </Card>
        <p className="crp-note">An invoice that was rejected keeps its first date in the times above. OBI looks at new and rejected invoices once a day, so a change on Ecotrak can take a day to show.</p>
      </>
    ),

    list: (
      <Card
        title={jobs(found.length)}
        note={<input className="fld crp-search" type="search" placeholder="Search" aria-label="Search work orders" value={search} onChange={(e) => setSearch(e.target.value)} />}
      >
        <RowsTable rows={found} onOpen={(wo) => setOpen({ title: '', rows: null, wo })} />
      </Card>
    ),

    help: (
      <>
      <div className="crp-help">
        {HELP.map(([title, lines]) => (
          <section key={title} className="crp-card">
            <h3>{title}</h3>
            <dl>
              {lines.map(([what, does]) => <div key={what}><dt>{what}</dt><dd>{does}</dd></div>)}
            </dl>
          </section>
        ))}
      </div>
      <h3 className="crp-part">How each number is measured</h3>
      <p className="crp-note">Where every number comes from, and the rule behind it. We use Ecotrak whenever it has the information.</p>
      <div className="crp-help">
        {MEASURED.map(([title, lines]) => (
          <section key={title} className="crp-card">
            <h3>{title}</h3>
            <dl>
              {lines.map(([names, from, rule]) => (
                <div key={names[0]}>
                  <dt>{names.map((n) => <span key={n}>{n}</span>)}{from.length > 0 && <small>From {from.join(', ')}</small>}</dt>
                  <dd>{rule}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      </>
    ),
  };

  return (
    <div className="crp" ref={page} onScroll={onScroll}>
      <IconSprite />
      <div className="crp-top">
        <div className="crp-head">
          <img src={OBI_HEADER_LOGO} srcSet={OBI_HEADER_LOGO_SRCSET} width={121} height={26} alt="OBI" />
          <h1>{data.title}</h1>
          {saved.ready && (
            <SectionTabs order={order} current={current && order.includes(current) ? current : order[0]} onGo={goTo} onMove={(from, to) => saved.setOrder(moveNavTab(order, from, to))} />
          )}
          <span className="crp-updated">{data.updated_at ? `Updated ${stamp(data.updated_at)} ET` : 'Not read from Ecotrak yet'}</span>
          <button type="button" className="crp-icon" onClick={toggleTheme} aria-label={theme === 'night' ? 'Switch to day' : 'Switch to night'}>
            <Icon name={theme === 'night' ? 'sun' : 'moon'} size={16} />
          </button>
        </div>
        <div className="crp-filters" role="group" aria-label="Filters">
          <input className={`fld crp-find${filters.text ? ' is-on' : ''}`} type="search" placeholder="Work order or location" aria-label="Work order or location"
            value={filters.text ?? ''} onChange={(e) => set('text', e.target.value)} />
          {filterDims.map((d) => (
            <SearchSelect
              key={d}
              className={`fld crp-f${filters[d] ? ' is-on' : ''}`}
              aria-label={DIM_LABEL[d]}
              emptyLabel={DIM_LABEL[d]}
              value={filters[d] ?? ''}
              onChange={(e) => set(d, e.target.value)}
              footer={d === 'period' ? (close) => <DatePick value={filters.period ?? ''} today={today} onPick={(v) => { close(); set('period', v); }} /> : undefined}
            >
              <option value="">{d === 'period' ? DIM_LABEL[d] : 'All'}</option>
              {d !== 'period' && reportPicks(filters[d]).length > 1 && <option value={filters[d]}>{reportPicks(filters[d]).join(', ')}</option>}
              {d === 'period' ? (
                <>
                  {filters.period && /^\d{4}-\d{2}-|\.\.|\|/.test(filters.period) && <option value={filters.period}>{periodText(filters.period)}</option>}
                  {PERIODS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                  {years.map((y) => <option key={y} value={y}>{y}</option>)}
                  {[...months].reverse().map((m) => <option key={m} value={m}>{monthLong(m)}</option>)}
                </>
              ) : d === 'priority' ? (
                <>
                  <optgroup label="Priority">
                    {REPORT_LEVELS.map((l) => <option key={l} value={l}>{`${l} (${num(filterReport(rows, filters, today, [d]).filter((r) => reportLevel(r.priority) === l).length)})`}</option>)}
                  </optgroup>
                  <optgroup label="Level on Ecotrak">
                    {countReport(filterReport(rows, filters, today, [d]), d).sort((a, b) => (a.name < b.name ? -1 : 1)).map((c) => <option key={c.name} value={c.name}>{`${c.name} (${num(c.n)})`}</option>)}
                  </optgroup>
                </>
              ) : (
                countReport(filterReport(rows, filters, today, [d]), d).map((c) => <option key={c.name} value={c.name}>{`${c.name} (${num(c.n)})`}</option>)
              )}
            </SearchSelect>
          ))}
          {REPORT_RANGES.filter(shownFilter).map((k) => <RangeFilter key={k} range={k} value={filters[k] ?? ''} onChange={(v) => set(k, v)} />)}
          <button type="button" className="crp-btn" aria-expanded={allFilters} onClick={() => setAllFilters(!allFilters)}>
            <Icon name="sliders" size={14} />{allFilters ? 'Fewer filters' : `More filters (${hiddenFilters})`}
          </button>
          <button type="button" className="crp-btn" disabled={!active} onClick={() => go({})}>Clear filters</button>
          <button type="button" className="crp-btn crp-labels-all" onClick={() => saveLabels({ all: !labels.all, except: [] })}>
            <Icon name="tag" size={14} />{labels.all ? 'Hide labels' : 'Show labels'}
          </button>
        </div>
      </div>

      <main className="crp-main" onClick={onEmptyClick}>
        <LabelsContext.Provider value={labelled}>
        {saved.ready && order.map((k) => (
          <section key={k} data-section={k} className="crp-section" aria-label={SECTIONS.find(([x]) => x === k)![1]}>
            <h2 className="crp-section-h">{SECTIONS.find(([x]) => x === k)![1]}</h2>
            {body[k]}
          </section>
        ))}
        </LabelsContext.Provider>
      </main>
      {open && <Drawer code={data.report} open={open} onChange={setOpen} />}
      <Tip />
    </div>
  );
}

export function ClientReportPage({ code }: { code: string }) {
  const q = useQuery({
    queryKey: ['client-report', code],
    queryFn: () => getClientReport(code),
    refetchInterval: REFRESH_MS,
    retry: (n, e) => n < 1 && !(e instanceof ApiRequestError && e.status === 403),
  });
  useEffect(() => {
    const before = document.title;
    if (q.data) document.title = `${clientReport(code)?.title ?? 'Dashboard'} · OBI`;
    return () => { document.title = before; };
  }, [code, q.data]);

  // A refresh that fails keeps the figures on screen, with their own time.
  // A 403 does not: access taken away empties the page.
  const refused = q.error instanceof ApiRequestError && q.error.status === 403;
  if (q.data && !refused) return <Report data={q.data} />;
  return (
    <div className="crp crp-state">
      <IconSprite />
      {q.isPending ? (
        <p>Loading…</p>
      ) : (
        <>
          <Icon name={refused ? 'lock' : 'alert'} size={22} />
          <p role="alert">{refused ? 'This page is not available to you.' : (q.error as Error).message}</p>
          {refused ? <Link className="crp-btn" to="/">Go to OBI</Link> : <button type="button" className="crp-btn" onClick={() => void q.refetch()}>Try again</button>}
        </>
      )}
    </div>
  );
}
