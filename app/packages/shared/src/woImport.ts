// The work-order CSV import, reading a ClickUp export without hand work
// (Elise, 2026-11-30). Pure: the import dialog guesses its column mapping
// here, and the API reads each cell through the same rules, so the preview and
// the write agree.
//
// What a ClickUp export looks like, and what is done about it:
//   headers   "21. Comp (drop down)", "Task Custom ID"  → the field they name
//   statuses  "assessment ongoing", "!! waiting for approval" → our names
//   dates     "Monday, November 30th 2026, 3:56:58 am -08:00" → Eastern wall time
//   people    "[Matthew Parker, Nora Allen]" → "Matthew Parker, Nora Allen"
//   blanks    "-", "[]" → empty
//   dropdowns "CHEESECAKE FACTORY  " → the option's own spelling

/** Case, spaces and punctuation dropped — how a header, an option or a client
    name is compared when the file and OBI spell it a little differently. */
export function looseKey(s: string | null | undefined): string {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/** A header as the mapping compares it: ClickUp's "21." number in front and
    its "(drop down)" type label behind are dropped, then `looseKey`. */
export function importHeaderKey(h: string): string {
  return looseKey(
    String(h ?? '')
      .replace(/^\s*\d+[.)]\s*/, '')
      .replace(/\s*\([^)]*\)\s*$/, ''),
  );
}

/** ClickUp's own columns that do not share a name with an OBI field. The
    custom id ("WO-48865") is the team's work-order number; the task name is
    the client's. */
export const IMPORT_HEADER_ALIASES: Readonly<Record<string, string>> = {
  taskcustomid: 'wo_number',
  wonumber: 'wo_number',
  wo: 'wo_number',
  taskname: 'ext_name',
  clientwo: 'ext_name',
  clientwonumber: 'ext_name',
  status: 'status',
};

/** Columns never mapped automatically, whatever they are called: ClickUp's
    internal ids and bookkeeping. */
const NEVER_AUTO = new Set(['taskid', 'parentid', 'parentname', 'parenturl', 'datecreated', 'dateupdated', 'createdby']);

/** The guessed mapping, column index → field key. Each field is taken by the
    first column that names it, so "Assignee" never also lands on a later
    column of the same name. */
export function autoMapImportHeaders(
  headers: readonly string[],
  targets: readonly { key: string; label: string }[],
): Record<number, string> {
  const byKey = new Map<string, string>();
  for (const t of targets) {
    for (const k of [importHeaderKey(t.label), importHeaderKey(t.key.replace(/^fields\./, ''))]) {
      if (k && !byKey.has(k)) byKey.set(k, t.key);
    }
  }
  const known = new Set(targets.map((t) => t.key));
  const taken = new Set<string>();
  const out: Record<number, string> = {};
  headers.forEach((h, i) => {
    const k = importHeaderKey(h);
    if (!k || NEVER_AUTO.has(k)) return;
    const alias = IMPORT_HEADER_ALIASES[k];
    const hit = alias && known.has(alias) ? alias : byKey.get(k);
    if (hit && !taken.has(hit)) {
      out[i] = hit;
      taken.add(hit);
    }
  });
  return out;
}

/** A cell as read: trimmed, and ClickUp's empty markers ("-" for an empty
    formula, "[]" for nobody) made empty. */
export function cleanImportCell(v: string | null | undefined): string {
  const s = String(v ?? '').trim();
  return s === '-' || s === '[]' ? '' : s;
}

/** A people cell: ClickUp writes "[Antonio Cavalli, Fady Curtis]". */
export function importListCell(v: string): string {
  const s = v.trim();
  return /^\[.*\]$/.test(s) ? s.slice(1, -1).trim() : s;
}

/** ClickUp's status names (the Vista space) → ours. The same table the seed
    and the ClickUp sync read (packages/db/src/seed.ts STATUS_ALIAS,
    apps/api/src/lib/clickupValues.ts) — keep the three in step. */
export const IMPORT_STATUS_ALIASES: Readonly<Record<string, string>> = {
  emergency: 'Open',
  'assessment scheduled': 'Assessment Sched',
  'job scheduled': 'Job Sched',
  'pm scheduled': 'PM Sched',
  'assessment ongoing': 'On Site (Assessment)',
  'job ongoing': 'On Site (Job)',
  'return trip needed': 'Return Trip Needed',
  'waiting for quote': 'Waiting for Quote',
  'quote ready': 'Quote Ready',
  'waiting for parts': 'Waiting for Parts',
  'please order parts': 'Please Order Parts',
  '!! waiting for advice': 'Waiting for Advice',
  '!! waiting for approval': 'Waiting for Approval',
  approved: 'Approved',
  '!! approved': 'Approved',
  '!! ready to invoice': 'Ready to Invoice',
  'done/incurred': 'Done',
  'done / incurred': 'Done',
  '<< invoiced not paid >>': 'Invoiced Not Paid',
  invoiced: 'Invoiced',
  '!! canceled/postponed': 'Cancelled / Postponed',
  'canceled': 'Cancelled / Postponed',
};

/** Our status for a cell: the exact name, ClickUp's spelling through the
    alias table, else the same name give or take case and punctuation. */
export function resolveImportStatus(cell: string, ours: readonly string[]): string | null {
  const s = cell.trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  const exact = ours.find((n) => n.toLowerCase() === lower);
  if (exact) return exact;
  const alias = IMPORT_STATUS_ALIASES[lower];
  if (alias) {
    const hit = ours.find((n) => n.toLowerCase() === alias.toLowerCase());
    if (hit) return hit;
  }
  const k = looseKey(s);
  return ours.find((n) => looseKey(n) === k) ?? null;
}

/** A dropdown option for a cell, in the option's own spelling. */
export function matchImportOption(cell: string, options: readonly string[]): string | null {
  const k = looseKey(cell);
  if (!k) return null;
  return options.find((o) => o === cell) ?? options.find((o) => looseKey(o) === k) ?? null;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const pad = (n: number) => String(n).padStart(2, '0');

function realDay(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function to24(h: number, ampm: string | undefined): number {
  if (!ampm) return h;
  const pm = ampm.toLowerCase() === 'pm';
  if (h === 12) return pm ? 12 : 0;
  return pm ? h + 12 : h;
}

/** The wall time in America/New_York for an instant. */
function easternWall(ms: number): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** A date cell in any of the shapes an export writes: ISO ("2026-11-30",
    "2026-11-30T15:56"), M/D/YYYY ("11/30/2026 3:56 PM"), or ClickUp's
    "Monday, November 30th 2026, 3:56:58 am -08:00". A time with an offset is
    turned into Eastern wall time (how OBI stores a time); one without is kept
    as written. Null for anything else, or a day the calendar lacks. */
export function parseImportDate(cell: string): { date: string; time: string | null } | null {
  const s = cell.trim();
  if (!s) return null;
  let y: number, m: number, d: number;
  let hh: number | null = null;
  let mm = 0;
  let offset: string | undefined;

  let r = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(s);
  if (r) {
    [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
    if (r[4] !== undefined) [hh, mm] = [Number(r[4]), Number(r[5])];
  } else if ((r = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?)?$/i.exec(s))) {
    [m, d, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
    if (r[4] !== undefined) [hh, mm] = [to24(Number(r[4]), r[6]), Number(r[5])];
  } else if (
    (r =
      /^(?:[a-z]+,\s*)?([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?\s*([+-]\d{2}:?\d{2})?)?$/i.exec(
        s,
      ))
  ) {
    const month = MONTHS.findIndex((n) => n.startsWith(r![1].toLowerCase()) && r![1].length >= 3);
    if (month < 0) return null;
    [y, m, d] = [Number(r[3]), month + 1, Number(r[2])];
    if (r[4] !== undefined) [hh, mm] = [to24(Number(r[4]), r[6]), Number(r[5])];
    offset = r[7];
  } else {
    return null;
  }
  if (!realDay(y, m, d)) return null;
  if (hh === null) return { date: `${y}-${pad(m)}-${pad(d)}`, time: null };
  if (hh > 23 || mm > 59) return null;
  if (offset) {
    const sign = offset.startsWith('-') ? -1 : 1;
    const digits = offset.replace(/[^0-9]/g, '');
    const offMin = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)));
    const ms = Date.UTC(y, m - 1, d, hh, mm) - offMin * 60_000;
    return easternWall(ms);
  }
  return { date: `${y}-${pad(m)}-${pad(d)}`, time: `${pad(hh)}:${pad(mm)}` };
}
