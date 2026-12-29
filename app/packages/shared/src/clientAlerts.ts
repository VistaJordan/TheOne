// Client Alerts (migration 0276, Elise 2026-12-29): which clients have stopped
// sending work orders, and which send far fewer than they usually do.
//
// Pure: the counting rules, shared by the API, the page and the tests. Seamless
// (SFM) work orders only. A client's days are a map "YYYY-MM-DD" → how many
// work orders were received that day (Eastern).
//
//   days counted   through yesterday; a work order received today still counts
//                  as their last one, so it clears a red at once
//   working day    Monday to Friday, less the holidays (Admin › Settings) and
//                  the days off added on the page
//   usual          the last 9 weeks, without days off and without the last 5
//                  working days (a quiet week must not lower its own yardstick)
//   No work orders working days since the last one ≥ the client's "Turn red after"
//   Slow           under half of usual over the shortest of 5, 10 or 20 working
//                  days in which they normally send 5 or more, AND on fewer
//                  days than usual (one old big batch is not a slowdown)
//   suggested days 9 gaps in 10 over the 6 months before their last work order
//                  were this long or shorter, plus 1, never under 3

export const CLIENT_ALERTS_PERM_KEY = 'client_alerts';
export const CLIENT_ALERTS_DAYS_PERM_KEY = 'client_alerts/days';
export const CLIENT_ALERTS_DAYS_OFF_PERM_KEY = 'client_alerts/days_off';
export const CLIENT_ALERTS_STOPPED_PERM_KEY = 'client_alerts/stopped';

/** The billing entity the page counts (Elise, 2026-12-24: Seamless only). */
export const CLIENT_ALERTS_ENTITY = 'SFM';
/** ClickUp's history is used before this day, OBI's own work orders from it. */
export const CLIENT_ALERTS_OBI_FROM = '2026-11-30';
export const CLIENT_ALERTS_WINDOW_DAYS = 63;
export const CLIENT_ALERTS_MAX_DAYS = 60;
export const CLIENT_ALERTS_MIN_SUGGESTED = 3;
/** Quiet this many working days before OBI ever raised an alert: "stopped",
    listed apart until somebody says whether they are still a client. */
export const CLIENT_ALERTS_STOPPED_AFTER = 15;
export const CLIENT_ALERT_NOTICE_KIND = 'client_alert';
export const CLIENT_ALERT_NOTE_MIN = 5;

export type ClientAlertKind = 'none' | 'slow';
export type ClientAlertOutcome = 'positive' | 'negative';
export type DayCounts = Record<string, number>;

const DAY_MS = 86_400_000;
const at = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const addDays = (day: string, n: number): string => new Date(at(day) + n * DAY_MS).toISOString().slice(0, 10);
export const weekdayOf = (day: string): number => new Date(at(day)).getUTCDay();
export const isWeekendDay = (day: string): boolean => weekdayOf(day) % 6 === 0;

/** Every day from `a` to `b`, both included. */
function daysBetween(a: string, b: string): string[] {
  const out: string[] = [];
  for (let d = a; d <= b; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Working days strictly after `a` and up to `b` included. */
export function workingDaysAfter(a: string, b: string, off: ReadonlySet<string>): number {
  let n = 0;
  for (let d = addDays(a, 1); d <= b; d = addDays(d, 1)) if (!isWeekendDay(d) && !off.has(d)) n++;
  return n;
}

/** The day `n` working days after `from`. */
export function workingDayAhead(from: string, n: number, off: ReadonlySet<string>): string {
  let d = from;
  for (let left = n; left > 0; ) {
    d = addDays(d, 1);
    if (!isWeekendDay(d) && !off.has(d)) left--;
  }
  return d;
}

/** Quiet working days between one sending day and the next. */
export function quietGaps(sendingDays: readonly string[], off: ReadonlySet<string>): number[] {
  const out: number[] = [];
  for (let i = 1; i < sendingDays.length; i++) out.push(workingDaysAfter(sendingDays[i - 1], addDays(sendingDays[i], -1), off));
  return out;
}

/** The smallest gap that covers 9 in 10 of them. */
export function gapNineInTen(gaps: readonly number[]): number {
  const s = [...gaps].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(s.length * 0.9) - 1)] ?? 0;
}

export interface SuggestedDays {
  days: number;
  /** 9 times out of 10 they sent again within this many quiet working days. */
  nine_in_ten: number;
  /** How many gaps that is read from. */
  gaps: number;
}

/** Null with too little to go on: under 10 work orders or 5 gaps. */
export function suggestDays(counts: DayCounts, off: ReadonlySet<string>): SuggestedDays | null {
  const all = Object.keys(counts).filter((d) => counts[d] > 0).sort();
  const last = all[all.length - 1];
  if (!last) return null;
  const from = addDays(last, -180);
  const days = all.filter((d) => d >= from);
  const gaps = quietGaps(days, off);
  if (gaps.length < 5 || days.reduce((n, d) => n + counts[d], 0) < 10) return null;
  const p = gapNineInTen(gaps);
  return { days: Math.min(CLIENT_ALERTS_MAX_DAYS, Math.max(CLIENT_ALERTS_MIN_SUGGESTED, p + 1)), nine_in_ten: p, gaps: gaps.length };
}

export interface ClientAlertMath {
  /** The last work order's day, or null when they never sent one. */
  last_day: string | null;
  /** Working days without a work order, through yesterday. */
  quiet: number;
  /** The longest gap before the current one, in working days (12 months). */
  longest_gap: number;
  suggested: SuggestedDays | null;
  /** The limit in force: the one set for the client, else the suggested one. */
  limit: number | null;
  kind: ClientAlertKind | 'ok';
  /** First work order under 4 weeks ago: still learning their pattern. */
  is_new: boolean;
  /** Under 10 work orders in the usual period: no slow alert. */
  rare: boolean;
  /** At least three times their usual in the last 5 working days. */
  busier: boolean;
  /** The comparison "Lately, and usual" prints. */
  lately: { days: number; got: number; usual: number };
  avg_weekday: number;
  avg_weekend_day: number;
  avg_week: number;
  /** Usual per day of the week, Monday first. */
  avg_by_day: number[];
  rhythm: string | null;
  /** 9 blocks of 7 days, oldest first, the last one ending yesterday. */
  weeks: { from: string; days: { day: string; n: number; off: boolean }[]; total: number }[];
  /** The last 12 months, oldest first; the last one is this month so far. */
  months: { month: string; n: number }[];
}

export function clientAlertMath(input: {
  counts: DayCounts;
  today: string;
  off: ReadonlySet<string>;
  /** The days somebody set, or null for the suggested ones. */
  set_days: number | null;
}): ClientAlertMath {
  const { counts, today, off } = input;
  const through = addDays(today, -1);
  const start = addDays(through, 1 - CLIENT_ALERTS_WINDOW_DAYS);
  const window = daysBetween(start, through);
  const n = (d: string) => counts[d] ?? 0;
  const isOff = (d: string) => off.has(d);
  const isWork = (d: string) => !isWeekendDay(d) && !isOff(d);

  const sending = Object.keys(counts).filter((d) => counts[d] > 0 && d <= today).sort();
  const first = sending[0] ?? null;
  const last = sending[sending.length - 1] ?? null;
  const quiet = last && last <= through ? workingDaysAfter(last, through, off) : 0;
  const longest = quietGaps(sending, off).reduce((a, b) => Math.max(a, b), 0);

  const work = window.filter(isWork);
  const cut = work[Math.max(0, work.length - 5)] ?? through;
  // Someone who started inside the window is measured from their first day.
  const from = first && first > start ? first : start;
  const span = (w: number) => {
    const st = work[Math.max(0, work.length - w)] ?? start;
    const wd = window.filter((d) => d >= from && d < st && isWork(d));
    const we = window.filter((d) => d >= from && d < st && isWeekendDay(d) && !isOff(d));
    const sum = (ds: string[]) => ds.reduce((t, d) => t + n(d), 0);
    const lately = window.filter((d) => d >= st);
    const laterWe = lately.filter((d) => isWeekendDay(d) && !isOff(d)).length;
    const aw = wd.length ? sum(wd) / wd.length : 0;
    const ae = we.length ? sum(we) / we.length : 0;
    const share = (ds: string[]) => (ds.length ? ds.filter((d) => n(d) > 0).length / ds.length : 0);
    return {
      w, wd, we, aw, ae,
      usual: aw * w + ae * laterWe,
      got: sum(lately),
      usualDays: share(wd) * w + share(we) * laterWe,
      gotDays: lately.filter((d) => n(d) > 0).length,
      shareWd: share(wd),
      shareWe: share(we),
      total: sum(wd) + sum(we),
    };
  };
  const base = span(5);
  const isNew = first !== null && first > addDays(through, -28);
  const rare = !isNew && base.total < 10;
  const s = [base, span(10), span(20)].find((x) => x.usual >= 5 && x.wd.length >= x.w) ?? base;

  const suggested = suggestDays(Object.fromEntries(sending.map((d) => [d, counts[d]])), off);
  const limit = input.set_days ?? suggested?.days ?? null;
  let kind: ClientAlertMath['kind'] = 'ok';
  if (last && limit !== null && quiet >= limit) kind = 'none';
  else if (!isNew && !rare && s.usual >= 5 && s.got + n(today) < s.usual / 2 && s.gotDays + (n(today) ? 1 : 0) < Math.round(s.usualDays)) kind = 'slow';

  const perWeek = Math.round(base.shareWd * 5);
  const rhythm = isNew || base.total === 0
    ? null
    : (base.shareWd >= 0.9 ? 'Every weekday' : base.shareWd >= 0.65 ? 'Most weekdays' : perWeek > 1 ? `${perWeek} days a week` : perWeek === 1 ? 'About once a week' : 'Less than once a week') +
      (base.shareWe >= 0.5 ? ', weekends too' : base.shareWe >= 0.15 ? ', some weekends' : ', rarely weekends');

  const avgByDay = [1, 2, 3, 4, 5, 6, 0].map((dow) => {
    const ds = window.filter((d) => d >= from && d < cut && weekdayOf(d) === dow && !isOff(d));
    return ds.length ? ds.reduce((t, d) => t + n(d), 0) / ds.length : 0;
  });

  const weeks = Array.from({ length: 9 }, (_, i) => {
    const ds = window.slice(i * 7, i * 7 + 7);
    return { from: ds[0], days: ds.map((d) => ({ day: d, n: n(d), off: isOff(d) })), total: ds.reduce((t, d) => t + n(d), 0) };
  });

  const byMonth = new Map<string, number>();
  for (const d of sending) byMonth.set(d.slice(0, 7), (byMonth.get(d.slice(0, 7)) ?? 0) + counts[d]);
  const months: ClientAlertMath['months'] = [];
  const [y, m] = today.split('-').map(Number);
  for (let i = 11; i >= 0; i--) {
    const month = new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7);
    months.push({ month, n: byMonth.get(month) ?? 0 });
  }

  return {
    last_day: last,
    quiet,
    longest_gap: longest,
    suggested,
    limit,
    kind,
    is_new: isNew,
    rare,
    busier: !isNew && base.got >= 10 && base.got >= base.usual * 3,
    lately: { days: s.w, got: s.got, usual: s.usual },
    avg_weekday: base.aw,
    avg_weekend_day: base.ae,
    avg_week: avgByDay.reduce((a, b) => a + b, 0),
    avg_by_day: avgByDay,
    rhythm,
    weeks,
    months,
  };
}

/** What to do with a client's stored alert, given what the counts say now. */
export type AlertStep = 'keep' | 'open' | 'reopen' | 'update' | 'close' | 'stopped';

export interface CurrentAlert {
  kind: ClientAlertKind;
  status: 'open' | 'handled';
  last_day: string | null;
  check_again_on: string | null;
}

/**
 * One alert per client at a time. Handled keeps it off the count until the
 * check-again day, unless it gets worse: handled as Slow and now nothing at
 * all, or a new silence after they had sent again.
 */
export function alertStep(now: Pick<ClientAlertMath, 'kind' | 'quiet' | 'last_day'>, cur: CurrentAlert | null, today: string, decided: boolean): AlertStep {
  if (now.kind === 'ok') return cur ? 'close' : 'keep';
  if (!cur) return now.kind === 'none' && now.quiet >= CLIENT_ALERTS_STOPPED_AFTER && !decided ? 'stopped' : 'open';
  if (cur.status === 'open') return cur.kind === now.kind && cur.last_day === now.last_day ? 'keep' : 'update';
  if (cur.check_again_on && today >= cur.check_again_on) return 'reopen';
  if (now.kind === 'none' && (cur.kind === 'slow' || cur.last_day !== now.last_day)) return 'reopen';
  return 'keep';
}

/** The day the handle form offers: a week of work after good news, a month
    after bad news. */
export function suggestedCheckAgain(outcome: ClientAlertOutcome, today: string, off: ReadonlySet<string>): string {
  return workingDayAhead(today, outcome === 'positive' ? 5 : 20, off);
}

export function handleProblem(input: { note: string; check_again_on: string }, today: string): string | null {
  if (input.note.trim().length < CLIENT_ALERT_NOTE_MIN) return 'Write what they said';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.check_again_on)) return 'Pick the day to check again';
  if (input.check_again_on <= today) return 'The day to check again must be after today';
  if (input.check_again_on > addDays(today, 366)) return 'The day to check again must be within a year';
  return null;
}

// ── Wording ──────────────────────────────────────────────────────────────────

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthName = (ym: string): string => MONTHS[Number(ym.slice(5, 7)) - 1];
export const shortDay = (day: string): string => `${MONTHS[Number(day.slice(5, 7)) - 1].slice(0, 3)} ${Number(day.slice(8, 10))}`;
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
/** "20", or "1" for anything small: whole work orders. */
export const usualText = (v: number): string => (v < 1.5 ? '1' : String(Math.round(v)));
export const averageText = (v: number): string => (v > 0 && v < 0.1 ? 'under 0.1' : v.toFixed(1));

export function suggestedWhy(s: SuggestedDays | null): string {
  if (!s) return 'There is not enough history to suggest a number yet. You can still set one yourself.';
  const again = s.nine_in_ten === 0
    ? 'the next working day, with no quiet days between'
    : `within ${plural(s.nine_in_ten, 'quiet working day')}`;
  return `In the 6 months before their last work order, 9 times out of 10 they sent again ${again}. ` +
    (s.nine_in_ten + 1 >= CLIENT_ALERTS_MIN_SUGGESTED
      ? `We add 1 day, which gives ${s.days}.`
      : `The lowest we suggest is ${CLIENT_ALERTS_MIN_SUGGESTED}, so a short pause is not an alert.`);
}

// ── The AI summary: the AI chooses the facts, OBI writes the figures ─────────

export interface SummaryFact {
  id: string;
  /** The finished wording, figures and dates included. */
  text: string;
}

export interface AfmCount {
  afm: string | null;
  recent: number;
  last5: number;
  locations: { name: string; recent: number; last5: number }[];
}

/** Everything the summary may say about a client, already worded. */
export function summaryFacts(m: ClientAlertMath, extra: { afms: AfmCount[]; late_quotes: number; escalations: number }): SummaryFact[] {
  const out: SummaryFact[] = [];
  const add = (id: string, text: string) => out.push({ id, text });
  const sent = (n: number) => (n === 0 ? 'no work orders' : plural(n, 'work order'));
  if (m.last_day) add('last_one', `their last work order came on ${shortDay(m.last_day)}`);
  if (m.quiet > 0) add('quiet_now', `${plural(m.quiet, 'working day')} without a work order`);
  if (m.longest_gap > 0) add('longest_gap', `${plural(m.longest_gap, 'working day')} was their longest gap before this one`);
  if (m.quiet > m.longest_gap && m.longest_gap > 0) add('gap_is_record', 'this is the longest they have gone without sending one in the past 12 months');
  if (m.rhythm) add('rhythm', `their usual rhythm is ${m.rhythm.charAt(0).toLowerCase()}${m.rhythm.slice(1)}`);
  if (!m.is_new && !m.rare) {
    add('lately', `${sent(m.lately.got)} in the last ${m.lately.days} working days, when about ${usualText(m.lately.usual)} is usual`);
    add('usual_week', `about ${averageText(m.avg_week)} a week is usual`);
  }
  if (m.is_new) add('new_client', 'they only started sending in the last 4 weeks, so there is no pattern yet');
  const cur = m.months[m.months.length - 1];
  const full = m.months.slice(0, -1);
  for (const x of full.slice(-6)) if (x.n > 0 || full.some((y) => y.month < x.month && y.n > 0)) add(`month_${x.month.replace('-', '_')}`, `${sent(x.n)} in ${monthName(x.month)}`);
  add('month_now', `${sent(cur.n)} so far in ${monthName(cur.month)}`);
  const peak = full.reduce((a, b) => (b.n > a.n ? b : a), { month: '', n: 0 });
  const prev = full[full.length - 1];
  if (peak.n >= 5) add('peak', `${peak.n} in ${monthName(peak.month)} was their busiest month`);
  if (peak.n >= 10 && prev && peak.month !== prev.month && prev.n <= peak.n / 2) {
    add('down_from_peak', `${monthName(prev.month)} was ${Math.round((1 - prev.n / peak.n) * 100)}% below ${monthName(peak.month)}`);
  }
  const lastWeeks = m.weeks.slice(-4);
  for (const w of lastWeeks) add(`week_${w.from.slice(5).replace('-', '_')}`, `${sent(w.total)} in the week of ${shortDay(w.from)}`);
  if (lastWeeks.every((w, i) => i === 0 || w.total < lastWeeks[i - 1].total)) add('falling', `every one of the last 4 weeks was lower than the one before: ${lastWeeks.map((w) => w.total).join(', ')}`);
  const all = m.weeks.flatMap((w) => w.days);
  const total = all.reduce((t, d) => t + d.n, 0);
  const top = all.reduce((a, b) => (b.n > a.n ? b : a), all[0]);
  if (top && top.n >= 5 && top.n >= total * 0.3) add('batch', `${top.n} of their last ${total} came on one day, ${shortDay(top.day)}`);
  for (const [i, a] of extra.afms.filter((x) => x.afm).slice(0, 2).entries()) {
    add(`afm_${i + 1}`, `${a.afm} sent ${a.recent} in the last 30 days and ${a.last5 === 0 ? 'none' : a.last5} in the last 5 working days`);
  }
  if (extra.late_quotes > 0) add('late_quotes', `${plural(extra.late_quotes, 'late quote')} in the last 30 days`);
  if (extra.escalations > 0) add('escalations', `${plural(extra.escalations, 'work order')} escalated in the last 30 days`);
  return out;
}

const NUMBER_WORDS = /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|twenty|thirty|fifty|hundred|half|third|quarter|double[ds]?|triple[ds]?|twice|percent)\b/i;
const MONTH_WORDS = new RegExp(`\\b(${MONTHS.join('|')})\\b`);
// "may" the verb is not the month; only the capital M counts.
/** A direction or a cause is a claim: it needs the fact that says so. */
const TREND_WORDS = /\b(slid\w*|declin\w*|fall(?:s|ing|en)?|fell|drop\w*|shrink\w*|grow\w*|grew|ris(?:e|es|ing|en)|rose|increas\w*|decreas\w*|sudden\w*|gradual\w*|stead(?:y|ily)|trend\w*)\b/i;
const TREND_FACTS = new Set(['falling', 'down_from_peak']);
const CAUSE_WORDS = /\b(because|due to|caus\w*|reason\w*|probabl[ey]|likely|perhaps|maybe|might|season\w*|holiday\w*|should|recommend\w*|suggest\w*|call them|reach out|contact them)\b/i;

/** Why a draft cannot be shown, or null. Figures, months and number words may
    only come from a fact. */
export function summaryDraftProblem(draft: string, facts: readonly SummaryFact[]): string | null {
  const ids = [...draft.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/g)].map((x) => x[1]);
  if (ids.length === 0) return 'it uses no fact';
  const unknown = ids.find((id) => !facts.some((f) => f.id === id));
  if (unknown) return `there is no fact "${unknown}"`;
  if (new Set(ids).size !== ids.length) return 'a fact is used more than once';
  const rest = draft.replace(/\{\{[^}]*\}\}/g, ' ');
  if (/[{}]/.test(rest)) return 'a fact is not written as {{id}}';
  if (/\d|%/.test(rest)) return 'it has a figure of its own';
  const word = NUMBER_WORDS.exec(rest)?.[0] ?? MONTH_WORDS.exec(rest)?.[0];
  if (word) return `"${word}" must come from a fact`;
  const trend = TREND_WORDS.exec(rest)?.[0];
  if (trend && !ids.some((id) => TREND_FACTS.has(id))) return `"${trend}" needs a fact that says it`;
  const cause = CAUSE_WORDS.exec(rest)?.[0];
  if (cause) return `"${cause}": no causes, guesses or advice`;
  if (rest.length > 500 || ids.length > 6) return 'it is too long';
  return null;
}

/** The draft with every fact written in, a capital at each sentence's start. */
export function fillSummary(draft: string, facts: readonly SummaryFact[]): string {
  const byId = new Map(facts.map((f) => [f.id, f.text]));
  return draft
    .replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (_, id: string) => byId.get(id) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(^|[.!?] )([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());
}

/** The summary when the AI is off or its draft does not pass: facts alone. */
export function plainSummary(facts: readonly SummaryFact[]): string {
  const pick = ['quiet_now', 'last_one', 'gap_is_record', 'lately', 'falling', 'batch', 'down_from_peak', 'new_client', 'month_now'];
  return pick
    .filter((id) => id !== 'month_now' || !facts.some((f) => f.id === 'lately'))
    .map((id) => facts.find((f) => f.id === id)?.text)
    .filter((t): t is string => Boolean(t))
    .slice(0, 4)
    .map((t) => `${t.charAt(0).toUpperCase()}${t.slice(1)}.`)
    .join(' ');
}

// ── The API's shapes ─────────────────────────────────────────────────────────

export interface ClientAlertRow extends ClientAlertMath {
  client_id: string;
  client: string;
  am: string | null;
  tl: string | null;
  atl: string | null;
  set_days: number | null;
  /** The alert on file: open counts on the badge, handled does not. */
  alert: {
    id: string;
    kind: ClientAlertKind;
    status: 'open' | 'handled';
    opened_on: string;
    outcome: ClientAlertOutcome | null;
    check_again_on: string | null;
  } | null;
}

export interface StoppedClient {
  client_id: string;
  client: string;
  last_day: string;
  /** Their busiest month in the past 12. */
  peak: { month: string; n: number };
}

export interface ClientAlertsResponse {
  today: string;
  through: string;
  clients: ClientAlertRow[];
  /** Quiet since before OBI watched them, and nobody has said yet whether
      they are still a client. */
  stopped: StoppedClient[];
  ended: { client_id: string; client: string }[];
  days_off: { day: string; name: string; holiday: boolean }[];
  can: { handle: boolean; days: boolean; days_off: boolean; stopped: boolean };
}

export interface ClientAlertHistoryItem {
  id: string;
  kind: ClientAlertKind;
  status: 'open' | 'handled' | 'closed';
  opened_on: string;
  closed_on: string | null;
  outcome: ClientAlertOutcome | null;
  spoke_to: string | null;
  note: string | null;
  check_again_on: string | null;
  handled_by: string | null;
  handled_on: string | null;
}

export interface ClientAlertDetail {
  afms: AfmCount[];
  /** Work orders in the last 30 days, and how many name an AFM. */
  recent_total: number;
  recent_with_afm: number;
  reasons: {
    late_quotes: number;
    escalations: number;
    low_ratings: number;
    ratings: number;
    /** How most of their recent work orders arrive, and the last day any
        client's work order arrived the same way. */
    arrives_by: string | null;
    arrives_by_last: string | null;
  };
  history: ClientAlertHistoryItem[];
}

export interface ClientAlertSummary {
  text: string;
  /** 'ai' = Claude chose and joined the facts; 'facts' = the facts alone. */
  source: 'ai' | 'facts';
}

/** What the open row prints under "What changed". */
export function changedSentence(r: ClientAlertMath): { strong: string; rest: string } {
  if (r.kind === 'none') return { strong: plural(r.quiet, 'working day'), rest: 'without a work order' };
  if (r.kind === 'slow') return { strong: String(r.lately.got), rest: `in the last ${r.lately.days} working days, usually about ${usualText(r.lately.usual)}` };
  if (r.quiet === 0) return { strong: '', rest: r.last_day ? `Last one ${shortDay(r.last_day)}` : '' };
  return { strong: '', rest: `${plural(r.quiet, 'working day')} since the last one, ${shortDay(r.last_day!)}` };
}
