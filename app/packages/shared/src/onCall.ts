// On call and After hours (Elise, 2026-11-17).
//
// A Google Sheet says who is on call on which day — an AM, TL, ATL, OP
// Admin, OM or Senior OM (`ON_CALL_ROLE_CODES`; the Vista calendar's duty
// rows, `ON_CALL_DUTIES`). OBI reads it (services/afterHours.ts) into
// `on_call_shift`, one row per (day, person). While a person's shift is
// running — `start_hour`:`start_minute` to `end_hour`, Lebanon time (11:55 PM
// on the calendar's date to 3 PM the next day by default; a Saturday or Sunday
// shift runs from Friday 11:55 PM to Monday 3 PM) — the header shows them an **After hours**
// button. During the shift the wide view is ON by default: every work order
// they may open, every approval their role may see, every notification
// addressed to them, not only the jobs they sit on. A press switches back to
// their own jobs (and another press to everything again); each press is an
// audit row, and the choice ends with the shift.
//
// Pure: no database, no clock of its own (the caller passes `now`).

/** Who can be on call: managers only (Elise, 2026-12-04), whichever duty row
    they are on. Dispatchers and OP Admins never are. */
export const ON_CALL_ROLE_CODES = ['am', 'tl', 'atl', 'admin'] as const;

/** Everyone the calendar names. The others are only recognised, so a
    dispatcher is never taken for a manager with the same first name. */
export const ON_CALL_SHEET_ROLE_CODES = [...ON_CALL_ROLE_CODES, 'oa', 'om', 'senior_om', 'om_probation'] as const;

/**
 * The Vista calendar's duty rows (Elise, 2026-11-23): dates run across one
 * row, each duty is a row labelled in its first column, and the cell under a
 * date names who holds that duty that night. Nobody's role in OBI follows the
 * calendar (Elise, 2026-12-04): a person counts on whichever duty row they are
 * on. The duty's usual roles (`first`, then `roles`) are only looked at first,
 * so a first name shared by two people goes to the likely one. Rows with any
 * other label (Night Payer, the staff list under the duties, notes) are not read.
 */
export const ON_CALL_DUTIES: { match: RegExp; label: string; first?: readonly string[]; roles: readonly string[] }[] = [
  { match: /^night\s*manager\b/i, label: 'Night Manager', first: ['tl', 'atl'], roles: ['tl', 'atl', 'am', 'admin'] },
  { match: /^night\s*dispatcher\b/i, label: 'Night Dispatcher', roles: ['om', 'senior_om'] },
  { match: /^night\s*admin\b/i, label: 'Night Admin', roles: ['oa'] },
];

const isSheetRole = (role: string | null | undefined): boolean =>
  !!role && (ON_CALL_SHEET_ROLE_CODES as readonly string[]).includes(role);

/** A dated row with at least this many dates is the calendar's date row. */
const GRID_MIN_DATES = 3;

export function isOnCallRole(role: string | null | undefined): boolean {
  return !!role && (ON_CALL_ROLE_CODES as readonly string[]).includes(role);
}

/** 2026-12-07 (Elise): 11:55 PM on the calendar's date to 3 PM the next day. */
export const ON_CALL_DEFAULT_START_HOUR = 23;
export const ON_CALL_DEFAULT_START_MINUTE = 55;
export const ON_CALL_DEFAULT_END_HOUR = 15;
/** How often the sheet is read again when somebody asks (minutes). */
export const ON_CALL_SYNC_MINUTES = 15;
/** The longest span one "start – end" row may cover (days). */
export const ON_CALL_MAX_SPAN_DAYS = 62;

export interface OnCallSettings {
  /** The spreadsheet id (the part of its URL after /d/). */
  sheet_id: string | null;
  /** The tab, by its name; null = the first tab (or the URL's gid). */
  tab: string | null;
  /** The tab's gid from a pasted URL, resolved to its name when read. */
  gid: string | null;
  start_hour: number;
  /** 0–59; absent on settings saved before 2026-12-07 = 0. */
  start_minute?: number;
  end_hour: number;
}

export const ON_CALL_DEFAULT_SETTINGS: OnCallSettings = {
  sheet_id: null,
  tab: null,
  gid: null,
  start_hour: ON_CALL_DEFAULT_START_HOUR,
  start_minute: ON_CALL_DEFAULT_START_MINUTE,
  end_hour: ON_CALL_DEFAULT_END_HOUR,
};

/** A pasted Google Sheets URL (or a bare id) → id + gid. */
export function parseSheetRef(input: string): { sheet_id: string | null; gid: string | null } {
  const s = input.trim();
  if (!s) return { sheet_id: null, gid: null };
  const m = /\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/.exec(s);
  const gid = /[#?&]gid=(\d+)/.exec(s)?.[1] ?? null;
  if (m) return { sheet_id: m[1], gid };
  return /^[A-Za-z0-9_-]{20,}$/.test(s) ? { sheet_id: s, gid: null } : { sheet_id: null, gid: null };
}

// ── Dates ───────────────────────────────────────────────────────────────────

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const pad = (n: number) => String(n).padStart(2, '0');

function validDay(y: number, m: number, d: number): string | null {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * A sheet cell as a day (YYYY-MM-DD), or null. Reads 2026-11-17, 11/17/2026,
 * 11/17/26, "Nov 17, 2026", "Monday, November 17, 2026", "17 Nov 2026", and a
 * date with a time after it. `defaultYear` fills "11/17" / "Nov 17".
 */
export function parseSheetDate(cell: string, defaultYear?: number): string | null {
  const s = cell.trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1');
  if (!s || s.length > 60) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[t\s].*)?$/.exec(s);
  if (m) return validDay(+m[1], +m[2], +m[3]);
  m = /^(?:[a-z]+,?\s+)?(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?(?:\s.*)?$/.exec(s);
  if (m) {
    const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : defaultYear;
    return y ? validDay(y, +m[1], +m[2]) : null;
  }
  m = /^(?:[a-z]+,?\s+)?([a-z]{3,9})\.?\s+(\d{1,2}),?(?:\s+(\d{4}))?(?:\s.*)?$/.exec(s);
  if (m && MONTHS[m[1].slice(0, 4) === 'sept' ? 'sept' : m[1].slice(0, 3)]) {
    const y = m[3] ? +m[3] : defaultYear;
    return y ? validDay(y, MONTHS[m[1].slice(0, 3)], +m[2]) : null;
  }
  m = /^(?:[a-z]+,?\s+)?(\d{1,2})\s+([a-z]{3,9})\.?,?(?:\s+(\d{4}))?$/.exec(s);
  if (m && MONTHS[m[2].slice(0, 3)]) {
    const y = m[3] ? +m[3] : defaultYear;
    return y ? validDay(y, MONTHS[m[2].slice(0, 3)], +m[1]) : null;
  }
  return null;
}

function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

// ── Reading the sheet ───────────────────────────────────────────────────────

export interface OnCallPerson {
  id: string;
  name: string;
  email: string | null;
  role: string | null;
}

export interface OnCallShiftRow {
  day: string;
  principal_id: string;
  name: string;
  /** 1-based row of the sheet it came from. */
  row: number;
}

export interface OnCallParseResult {
  shifts: OnCallShiftRow[];
  /** Names on a dated row that match no AM / TL / ATL / OP Admin on file. */
  unmatched: { row: number; text: string }[];
}

/** The unmatched cells by name, each name once with where it stands, most
    often first: one person missing from OBI fills dozens of nights. */
export function unmatchedByName(unmatched: OnCallParseResult['unmatched']): { name: string; places: string[] }[] {
  const by = new Map<string, { name: string; places: string[] }>();
  for (const u of unmatched) {
    // The calendar's entries read "Night Dispatcher 1 · 2026-12-08: Elio".
    const m = /^(.*\d{4}-\d{2}-\d{2}): (.+)$/.exec(u.text);
    const name = m ? m[2] : u.text;
    const key = name.trim().toLowerCase();
    const g = by.get(key) ?? { name, places: [] };
    g.places.push(m ? m[1] : `row ${u.row}`);
    by.set(key, g);
  }
  return [...by.values()].sort((a, b) => b.places.length - a.places.length);
}

/** Lower case, punctuation to spaces — dots kept only inside an email. */
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(s.includes('@') ? /[^a-z0-9@.]+/g : /[^a-z0-9]+/g, ' ')
    .trim();

/** Role words a header-ish cell may hold on a dated row ("AM", "On call"). */
const IGNORED_WORDS = new Set(['am', 'tl', 'atl', 'oa', 'op admin', 'on call', 'oncall', 'none', 'n a', 'tbd', 'off', 'x']);

/**
 * Who is on call, from the sheet's rows (the cells as text). The layout is
 * read loosely so the team's sheet works as it is: a row with one date is
 * that day, a row with two dates is every day from the first to the second;
 * every other cell on the row is split on commas, slashes, "&", "and" and new
 * lines, and each piece is matched to an on-call person by display name, by
 * email, by first name or by first name + last initial (only when exactly one
 * person answers to it). Rows with no date (headers, notes) are skipped.
 */
export function parseOnCallSheet(
  rows: string[][],
  people: OnCallPerson[],
  defaultYear?: number,
  /** Today (YYYY-MM-DD): a calendar's "23 Nov" takes the year nearest to it,
      and names that match nobody are reported only from yesterday on. */
  refDay?: string,
): OnCallParseResult {
  const grid = rows.findIndex((cells) => cells.filter((c) => sheetDateNear(String(c ?? ''), defaultYear, refDay)).length >= GRID_MIN_DATES);
  if (grid >= 0) return parseOnCallGrid(rows, grid, people, defaultYear, refDay);
  const match = makeMatcher(people.filter((p) => isSheetRole(p.role)));

  const shifts: OnCallShiftRow[] = [];
  const unmatched: OnCallParseResult['unmatched'] = [];
  const seen = new Set<string>();
  rows.forEach((cells, i) => {
    const row = i + 1;
    const dates: string[] = [];
    const others: string[] = [];
    for (const raw of cells) {
      const c = String(raw ?? '').trim();
      if (!c) continue;
      const d = parseSheetDate(c, defaultYear);
      if (d) dates.push(d);
      else others.push(c);
    }
    if (dates.length === 0) return;
    let days: string[] = [dates[0]];
    if (dates.length >= 2 && dates[1] > dates[0]) {
      days = [];
      for (let d = dates[0]; d <= dates[1] && days.length < ON_CALL_MAX_SPAN_DAYS; d = addDays(d, 1)) days.push(d);
    }
    for (const cell of others) {
      for (const text of namePieces(cell)) {
        const p = match(text);
        if (!p) {
          unmatched.push({ row, text });
          continue;
        }
        if (!isOnCallRole(p.role)) continue;
        for (const day of days) {
          const key = `${day}|${p.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          shifts.push({ day, principal_id: p.id, name: p.name, row });
        }
      }
    }
  });
  return { shifts, unmatched };
}

/** A date cell; a date with no year takes the year nearest to `refDay`. */
function sheetDateNear(cell: string, defaultYear?: number, refDay?: string): string | null {
  const exact = parseSheetDate(cell);
  if (exact || !refDay) return exact ?? parseSheetDate(cell, defaultYear);
  const y = Number(refDay.slice(0, 4));
  const ref = Date.parse(`${refDay}T00:00:00Z`);
  let best: string | null = null;
  for (const cand of [y - 1, y, y + 1]) {
    const d = parseSheetDate(cell, cand);
    if (d && (!best || Math.abs(Date.parse(`${d}T00:00:00Z`) - ref) < Math.abs(Date.parse(`${best}T00:00:00Z`) - ref))) best = d;
  }
  return best;
}

/**
 * The calendar's date row → column → day (Elise, 2026-12-08). Its dates carry
 * no year ("8 Dec") and the row runs for more than a year, so last December's
 * "8 Dec" must not be read as this year's (it put last year's managers on this
 * year's nights). The years are read in order across the row: the year goes up
 * each time the dates go back in the year (Dec → Jan), and the whole row takes
 * the starting year that puts today inside it (else nearest to it). A cell
 * that writes its year keeps it.
 */
function calendarColumns(cells: readonly unknown[], defaultYear?: number, refDay?: string): Map<number, string> {
  const cols = new Map<number, string>();
  if (!refDay) {
    cells.forEach((c, j) => {
      const d = sheetDateNear(String(c ?? ''), defaultYear, refDay);
      if (d) cols.set(j, d);
    });
    return cols;
  }
  // Month and day of each yearless cell (2000 is a leap year: 29 Feb reads).
  const yearless: { j: number; md: string; offset: number }[] = [];
  let offset = 0;
  let prev = '';
  cells.forEach((c, j) => {
    const text = String(c ?? '');
    const exact = parseSheetDate(text);
    if (exact) {
      cols.set(j, exact);
      return;
    }
    const d = parseSheetDate(text, 2000);
    if (!d) return;
    const md = d.slice(5);
    if (prev && md < prev) offset += 1;
    prev = md;
    yearless.push({ j, md, offset });
  });
  if (yearless.length === 0) return cols;
  const ref = Date.parse(`${refDay}T00:00:00Z`);
  const refYear = Number(refDay.slice(0, 4));
  const last = yearless[yearless.length - 1].offset;
  let best: { base: number; miss: number } | null = null;
  for (let base = refYear - last - 1; base <= refYear + 1; base += 1) {
    let miss = Infinity;
    for (const y of yearless) {
      const day = validDay(base + y.offset, Number(y.md.slice(0, 2)), Number(y.md.slice(3)));
      if (day) miss = Math.min(miss, Math.abs(Date.parse(`${day}T00:00:00Z`) - ref));
    }
    if (!best || miss < best.miss) best = { base, miss };
  }
  for (const y of yearless) {
    const day = validDay(best!.base + y.offset, Number(y.md.slice(0, 2)), Number(y.md.slice(3)));
    if (day) cols.set(y.j, day);
  }
  return cols;
}

/** A cell split into the names it holds; role words and weekdays dropped. */
function namePieces(cell: string): string[] {
  const out: string[] = [];
  for (const piece of cell.split(/[,/&\n;+]|\band\b/i)) {
    const text = piece.trim();
    if (!/[a-z]/i.test(text) || IGNORED_WORDS.has(norm(text))) continue;
    // Weekday names next to the date ("Monday") are not people.
    if (/^(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(day|nesday|rsday|urday)?\.?$/i.test(text)) continue;
    out.push(text);
  }
  return out;
}

/**
 * The Vista calendar: row `dateRow` holds the dates across, each duty row
 * (ON_CALL_DUTIES, by the label in its first cells) names one person per
 * date. A name is looked for among the duty's usual roles, then everyone.
 */
function parseOnCallGrid(
  rows: string[][],
  dateRow: number,
  people: OnCallPerson[],
  defaultYear?: number,
  refDay?: string,
): OnCallParseResult {
  const cols = calendarColumns(rows[dateRow], defaultYear, refDay);
  const firstDateCol = Math.min(...cols.keys());
  const reportFrom = refDay ? addDays(refDay, -1) : '';
  const anyone = makeMatcher(people.filter((p) => isSheetRole(p.role)));
  const matchers = ON_CALL_DUTIES.map((d) => {
    const first = makeMatcher(people.filter((p) => !!p.role && !!d.first?.includes(p.role)));
    const usual = makeMatcher(people.filter((p) => !!p.role && d.roles.includes(p.role)));
    return (text: string) => first(text) ?? usual(text) ?? anyone(text);
  });
  const shifts: OnCallShiftRow[] = [];
  const unmatched: OnCallParseResult['unmatched'] = [];
  const seen = new Set<string>();
  rows.forEach((cells, i) => {
    if (i === dateRow) return;
    const label = cells.slice(0, firstDateCol).map((c) => String(c ?? '').trim()).find(Boolean) ?? '';
    const duty = ON_CALL_DUTIES.findIndex((d) => d.match.test(label));
    if (duty < 0) return;
    const row = i + 1;
    for (const [j, day] of cols) {
      const cell = String(cells[j] ?? '').trim();
      if (!cell) continue;
      for (const text of namePieces(cell)) {
        const p = matchers[duty](text);
        if (!p) {
          // Only managers are on call, so only their row is worth a warning.
          if (duty === 0 && day >= reportFrom) unmatched.push({ row, text: `${label} · ${day}: ${text}` });
          continue;
        }
        if (!isOnCallRole(p.role)) continue;
        const key = `${day}|${p.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        shifts.push({ day, principal_id: p.id, name: p.name, row });
      }
    }
  });
  return { shifts, unmatched };
}

/** Name → person among `pool`: display name, email, first name, first name +
    last initial; only when exactly one person answers to it. */
function makeMatcher(pool: OnCallPerson[]): (text: string) => OnCallPerson | null {
  const byName = new Map<string, OnCallPerson[]>();
  const add = (k: string, p: OnCallPerson) => {
    if (!k) return;
    const list = byName.get(k) ?? [];
    if (!list.includes(p)) list.push(p);
    byName.set(k, list);
  };
  for (const p of pool) {
    const full = norm(p.name);
    add(full, p);
    if (p.email) {
      add(norm(p.email), p);
      add(norm(p.email.split('@')[0]), p);
    }
    const parts = full.split(' ').filter(Boolean);
    if (parts.length > 0) add(parts[0], p);
    if (parts.length > 1) {
      add(`${parts[0]} ${parts[parts.length - 1][0]}`, p);
      add(`${parts[0]} ${parts[parts.length - 1]}`, p);
    }
  }
  return (text: string): OnCallPerson | null => {
    const k = norm(text);
    const exact = byName.get(k);
    if (exact?.length === 1) return exact[0];
    // "Jordan B." / "Jordan Brown (AM)" → drop the bracket and the dot.
    const k2 = norm(text.replace(/\(.*?\)/g, ' '));
    const hit = byName.get(k2);
    return hit?.length === 1 ? hit[0] : null;
  };
}

// ── The shift's window ──────────────────────────────────────────────────────

/** The calendar's dates and the shift's hours are Lebanon time (Elise,
    2026-12-04): the night team works from there. */
export const ON_CALL_TIME_ZONE = 'Asia/Beirut';

/** The Lebanon wall clock of an instant. */
export function lebanonWall(now: Date): { day: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: ON_CALL_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { day: `${get('year')}-${pad(get('month'))}-${pad(get('day'))}`, minutes: (get('hour') % 24) * 60 + get('minute') };
}

/** The instant a Lebanon wall time names (DST handled by two corrections). */
export function lebanonInstant(day: string, hour: number, minute = 0): Date {
  const [y, m, d] = day.split('-').map(Number);
  const target = Date.UTC(y, m - 1, d, hour, minute);
  let t = target;
  for (let i = 0; i < 2; i++) {
    const w = lebanonWall(new Date(t));
    const [wy, wm, wd] = w.day.split('-').map(Number);
    const seen = Date.UTC(wy, wm - 1, wd) + w.minutes * 60_000;
    t += target - seen;
  }
  return new Date(t);
}

export interface OnCallNow {
  /** The day of the shift running now, or null. */
  day: string | null;
  starts_at: string | null;
  ends_at: string | null;
}

/** 0 = Sunday … 6 = Saturday, of a YYYY-MM-DD date. */
function weekdayOf(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * The calendar dates one shift day covers (Elise, 2026-12-07): a weekday is
 * its own night; a Saturday or Sunday is the whole weekend, Friday's night to
 * Sunday's (so Friday 11:55 PM to Monday 3 PM by default), and is named by its
 * Saturday whichever of the two days the calendar put the person on.
 */
export function onCallShiftSpan(day: string): { key: string; first: string; last: string } {
  const wd = weekdayOf(day);
  if (wd === 6) return { key: day, first: addDays(day, -1), last: addDays(day, 1) };
  if (wd === 0) return { key: addDays(day, -1), first: addDays(day, -2), last: day };
  return { key: day, first: day, last: day };
}

/** When the shift of the calendar dates first…last starts and ends. */
function shiftWindow(first: string, last: string, s: Pick<OnCallSettings, 'start_hour' | 'start_minute' | 'end_hour'>): { start: Date; end: Date } {
  const startMinute = s.start_minute ?? 0;
  const overnight = s.end_hour * 60 <= s.start_hour * 60 + startMinute;
  // A date on the calendar is the NIGHT of that date (2026-12-04): a shift
  // starting before noon starts after that date's midnight.
  const startDay = s.start_hour < 12 ? addDays(first, 1) : first;
  const endBase = s.start_hour < 12 ? addDays(last, 1) : last;
  const start = lebanonInstant(startDay, s.start_hour, startMinute);
  // end_hour 24 = midnight at the end of the day (Date.UTC rolls it over).
  const end = lebanonInstant(overnight ? addDays(endBase, 1) : endBase, s.end_hour);
  return { start, end };
}

/**
 * Which of the person's shift days is running at `now`. A date on the calendar
 * is the NIGHT of that date (Elise, 2026-12-04): by default 7 Dec runs from
 * 7 Dec 11:55 PM to 8 Dec 3 PM, Lebanon time. A shift starting before noon
 * starts after that date's midnight. An end at or before the start runs into
 * the next day. A Saturday or Sunday shift covers the whole weekend
 * (`onCallShiftSpan`) and is reported by its Saturday.
 */
export function onCallShiftNow(
  days: readonly string[],
  now: Date,
  s: Pick<OnCallSettings, 'start_hour' | 'start_minute' | 'end_hour'>,
): OnCallNow {
  const t = now.getTime();
  const today = lebanonWall(now).day;
  for (const offset of [0, -1, 1, -2, 2, -3]) {
    const day = addDays(today, offset);
    if (!days.includes(day)) continue;
    const span = onCallShiftSpan(day);
    const { start, end } = shiftWindow(span.first, span.last, s);
    if (t >= start.getTime() && t < end.getTime()) {
      return { day: span.key, starts_at: start.toISOString(), ends_at: end.toISOString() };
    }
  }
  return { day: null, starts_at: null, ends_at: null };
}

/** What the header button reads. */
export interface AfterHoursState {
  /** A shift is running for this person now: the button shows. */
  on_call: boolean;
  /** The day of that shift (YYYY-MM-DD), else null. */
  shift_day: string | null;
  /** When the shift ends (the button goes away), else null. */
  ends_at: string | null;
  /** The wide view is on: every work order they may open. On by default
      during a shift; a press turns it off until the next press. */
  wide: boolean;
}

export const AFTER_HOURS_OFF: AfterHoursState = { on_call: false, shift_day: null, ends_at: null, wide: false };

/**
 * The wide view during a shift: on, unless the person's latest press made
 * during THIS shift turned it off. `lastPress` is that press (null = none).
 */
export function afterHoursWide(onCall: boolean, lastPress: 'opened' | 'closed' | null): boolean {
  return onCall && lastPress !== 'closed';
}

/** "12 AM to 3 PM" for the settings card. */
export function hourLabel(h: number): string {
  const x = ((h % 24) + 24) % 24;
  if (x === 0) return '12 AM';
  if (x === 12) return '12 PM';
  return x < 12 ? `${x} AM` : `${x - 12} PM`;
}

/** "11:55 PM" (a whole hour reads as hourLabel does). */
export function timeLabel(h: number, minute = 0): string {
  if (!minute) return hourLabel(h);
  const base = hourLabel(h);
  return base.replace(/^(\d+)/, (n) => `${n}:${String(minute).padStart(2, '0')}`);
}
