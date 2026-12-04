/* Readers over the task.fields JSONB bag + the small formatters the WO detail
   page shares. The bag is keyed by the VERBATIM ClickUp field name (DDL §3),
   so every key here is a literal from packages/db/seed/clickup-data.json.
   Every reader returns null rather than throwing — most of the 28 seeded WOs
   are archived with a sparse bag and the page must still look intentional. */

export type Fields = Record<string, unknown>;

/** Canonical field keys used by the detail page. */
export const FIELD = {
  nte: '16. Client NTE 🔴',
  cost: '34. Cost',
  invoiced: 'Total Invoiced',
  profit: 'Profit',
  description: '35. WO Description',
  address: '17. Address',
  city: 'City',
  state: 'State',
  zip: 'Zip Code',
  store: 'Store',
  fm: '22. FM',
  comp: '21. Comp',
  am: 'AM',
  /** Stored under its ClickUp short key; the catalogue labels it 'TL' (0112). */
  teamLead: 'TL',
  /** Associate Team Lead (0096, People section); filled from the account team. */
  associateTeamLead: 'ATL',
  /** The dispatcher / operations manager handling the WO (see seed.ts). */
  assignee: 'Assignee',
  salesOwner: 'Sales Owner',
  completionAssignee: 'Completion Assignee',
  /** 0124 · an OM Under Probation on the job (People section). */
  supportTrainee: 'Support Trainee',
  /** 0161 · the OP Admin on the work order (People section). */
  opAdmin: 'OP Admin',
  assigneeName: 'Assignee Name TXT',
  previousAssignees: 'Previous Assignees',
  facilityManager: 'Facility Manager',
  clientQuote: 'Client Quote',
  quoteReadyToSend: '✅ Quote Ready To Send',
  quoteCheck: 'Quote Check',
  adminCheck: 'Admin Check',
  pdf: '37. PDF',
  dateReceived: 'Date-Time Received',
  slaDue: 'SLA Due Date',
  greyFlag: 'Grey Flag Date',
  invoiceDate: 'Invoice Date',
  actEta: 'Act ETA',
  partsOrderDate: '👣 Parts Order Date',
  orderTracking: '👣 Order/Tracking Details',
  checkInOut: '18. Check-in/out Status',
  wko: '38. WKO#',
  quoteCheckoutDate: 'QuoteReqCheckoutDate',
  /** Rule 2.5.1: the Emergency checkbox (0034) — red across every view. */
  emergency: 'Emergency',
  /** Rules 7.3.x: the Escalated checkbox (0038) — amber everywhere, pinned
      to the top of the inbox, on the Escalation Tracker. */
  escalated: 'Escalated',
} as const;

/** The flag checkboxes (edited in All fields): Emergency (rule 2.5.1) first, then
    the four penalty-exposure flags. */
export const FLAG_FIELDS = [
  'Emergency',
  'Escalated',
  '14. Missed ETA',
  '13. Late quote',
  '15. Recall',
  '11. Penalty',
] as const;

// ── Primitive readers ────────────────────────────────────────────────────────

/** Non-empty trimmed string, else null. */
export function str(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim();
    return t.length > 0 ? t : null;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

/** Finite number, tolerating the numeric-string values the bag carries
    (e.g. Profit arrives as "-412"). Returns null for anything else. */
/** The one money rule every surface applies: a Cost above the client NTE is
    shown in red (Finances card, All-fields row, list column). No NTE, or an
    NTE of zero, means "not set" and never fires it. */
export function isCostOverNte(cost: unknown, nte: unknown): boolean {
  const c = num(cost);
  const n = num(nte);
  return c != null && n != null && n > 0 && c > n;
}

export function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const cleaned = v.replace(/[$,\s]/g, '');
    if (cleaned === '') return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function bool(v: unknown): boolean {
  return v === true || v === 'true' || v === 1;
}

/** Rule 2.5.1: is this work order flagged Emergency? (detail pages read the
    bag; list rows carry `emergency` from the API instead). */
export function isEmergency(fields: Fields | null | undefined): boolean {
  return bool(field(fields ?? {}, FIELD.emergency));
}

/** Rules 7.3.x: is this work order flagged Escalated? (list rows carry
    `escalated` from the API instead). */
export function isEscalated(fields: Fields | null | undefined): boolean {
  return bool(field(fields ?? {}, FIELD.escalated));
}

/** A YYYY-MM-DD (or ISO) date string, else null. Rejects placeholders like
    'MM/DD/YYYY' that the real ClickUp export leaves in unset date fields. */
export function dateVal(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  if (Number.isNaN(Date.parse(s))) return null;
  return s;
}

export const field = (fields: Fields | undefined | null, key: string): unknown =>
  fields ? fields[key] : undefined;

// ── Formatters ───────────────────────────────────────────────────────────────

export const DASH = '—';

/** Whole dollars for round amounts, cents when they carry information.
    Seeded NTEs include $0.01 and $724.19 — flat 0-decimal rounding would
    render both as "$0"/"$724" and make the NTE meter look broken. */
export function money(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return DASH;
  const cents = !Number.isInteger(n);
  return n.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  });
}

/** A stored date as a Date. A bare day is read in the browser's own zone: the
    plain parse takes it as UTC midnight, which is the day before in the US. */
export function parseDay(iso: string): Date {
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00` : iso);
}

/** 'Jul 21' — used by the aging cluster and date rows. */
export function shortDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = parseDay(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** 'Jul 21, 2:30 PM' — datetime field values. A date-only value (no time part,
    or exactly midnight from a normalized bare date) shows just the day, so the
    seeded date-only history does not read as "everything at 12:00 AM". */
export function shortDateTime(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = String(raw);
  const hasTime = /T\d{2}:\d{2}/.test(s) && !/T00:00(:00)?$/.test(s);
  // A day with no time is that day here, not midnight UTC (the day before).
  const d = new Date(s.length === 10 ? `${s}T00:00` : s);
  if (Number.isNaN(d.getTime())) return null;
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  if (!hasTime) return day;
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `${day}, ${time}`;
}

/** '07-14' — the compact numeric form the comp uses in notes + date rows. */
export function numericDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = parseDay(iso);
  if (Number.isNaN(d.getTime())) return null;
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

/** 'Jul 21 · 09:40' — the feed timestamp. */
export function feedTime(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return DASH;
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${day} · ${time}`;
}

/** Whole days between an ISO date and now (negative = in the future). */
export function daysSince(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return null;
  const ms = Date.now() - then.getTime();
  return Math.floor(ms / 86_400_000);
}

/** 'Gulf Coast Refrigeration LLC' → 'GC'; 'Peter Hope' → 'PH'. */
export function initials(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '··';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

/** Renders any JSONB leaf for the "All fields" tab. */
export function fieldValueToString(v: unknown): string {
  if (v === null || v === undefined) return DASH;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return v.trim() === '' ? DASH : v;
  return JSON.stringify(v);
}
