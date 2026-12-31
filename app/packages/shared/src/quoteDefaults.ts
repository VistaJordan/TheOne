// What a quote section opens with, and how a lone option is named (Elise,
// 2026-10-22). Pure: the API seeds a new quote with these rows in
// createQuote, the builder opens a new option with the same, and the summary
// text, the printed quote and the builder all read the option label through
// optionDisplayLabel so one option carries no letter and no name.
//
// The "Required is to…" list opens with FIVE lines: the first and the last
// are filled, the three between are blank for the person to type into. Blank
// lines are STORED (so a reload shows the list as it was left), printed as gaps
// between steps, the unfilled ones not at all (scopeRowsForClient). "Add scope line" inserts
// ABOVE the last line, so "Clean the working area" stays last; any line may
// still be removed by hand.

import { isDispatcherRole } from './access';

export const QUOTE_SCOPE_FIRST_LINE = 'Full inspection of the working area';
export const QUOTE_SCOPE_LAST_LINE = 'Clean the working area';

/** The five lines a new section's "Required is to…" list opens with. */
export function defaultScopeLines(): string[] {
  return [QUOTE_SCOPE_FIRST_LINE, '', '', '', QUOTE_SCOPE_LAST_LINE];
}

/** The service line every new section opens with: a trip at the labor-rate
    card's trip rate (0 — blank in the builder — when no card covers the
    work order). */
export const QUOTE_DEFAULT_TRIP_DESCRIPTION = 'Trip';

/** "Add scope line": a blank line ABOVE the last one, so the closing line
    ("Clean the working area") stays last. An empty list gets its first line. */
export function insertScopeLine(lines: readonly string[]): string[] {
  if (lines.length === 0) return [''];
  const next = [...lines];
  next.splice(next.length - 1, 0, '');
  return next;
}

/** 2026-11-10 (Elise) · a pasted block is one scope line per line of text.
    Splits on line breaks, drops a leading number or bullet ("1.", "2)", "-",
    "•") and the empty lines. One line or none = not a block (null), so an
    ordinary paste stays the browser's. */
export function splitPastedScope(text: string): string[] | null {
  const parts = text
    .split(/\r\n|\r|\n/)
    .map((l) => l.replace(/^\s*(?:\d{1,3}\s*[.)\-:]|[-*•·–—▪●○])\s*/u, '').trim())
    .filter((l) => l !== '');
  return parts.length > 1 ? parts : null;
}

/** Puts a pasted block into the list at `index`: the first piece goes into
    that line (after what is before the caret, `before`; what was after the
    caret, `after`, joins the last piece), the rest fill the BLANK lines that
    follow it, and whatever is left is inserted before the next filled line —
    so the closing "Clean the working area" stays last. Returns the new list
    and the index of the line holding the last piece. */
export function pasteScopeLines(
  lines: readonly string[],
  index: number,
  pieces: readonly string[],
  before = '',
  after = '',
): { lines: string[]; last: number } {
  const next = [...lines];
  if (pieces.length === 0) return { lines: next, last: index };
  const out = [...pieces];
  out[0] = `${before}${out[0]}`;
  out[out.length - 1] = `${out[out.length - 1]}${after}`;
  next[index] = out[0];
  let at = index;
  for (const piece of out.slice(1)) {
    at += 1;
    if (at < next.length && next[at].trim() === '') next[at] = piece;
    else next.splice(at, 0, piece);
  }
  return { lines: next, last: at };
}

/** The lines worth printing: trimmed, blanks dropped. */
export function visibleScopeLines(lines: readonly unknown[] | null | undefined): string[] {
  return (lines ?? []).map((l) => String(l ?? '').trim()).filter((l) => l !== '');
}

/** True when a line is one of the two default texts (the AI draft's
    "does this quote already hold content" test ignores them). */
export function isDefaultScopeLine(line: string): boolean {
  const t = line.trim();
  return t === QUOTE_SCOPE_FIRST_LINE || t === QUOTE_SCOPE_LAST_LINE;
}

/** 2026-11-09 (Elise) · what the summary prints under INCURRED: the section's
    own list, unless nobody touched it (only the default texts left), so a
    quote with nothing typed there does not print a to-do list for it. */
export function incurredScopeToPrint(lines: readonly unknown[] | null | undefined): string[] {
  const visible = visibleScopeLines(lines);
  return visible.every(isDefaultScopeLine) ? [] : visible;
}

/**
 * How an option is named on screen and in the client text: with ONE option
 * in the round there is no choice to make, so it reads "Proposed" with no
 * letter and no name; with two or more each keeps its letter ("Option A").
 */
export function optionDisplayLabel(label: string, optionCount: number): string {
  return optionCount <= 1 ? 'Proposed' : label;
}

/** Every line's Day defaults to 1 and the column is drawn only when a line
    says otherwise (or the person asks for it). */
export const QUOTE_DEFAULT_DAY = 1;

/** The longest note a day takes. */
export const QUOTE_DAY_NOTE_MAX = 2000;

/** 0246 (Elise, 2026-12-17) · the notes as stored: one per day in use (item 0
    = Day 1), the empty ones at the end dropped. [] = a one-day job. */
export function dayNotesToSave(notes: readonly string[] | null | undefined, days: number): string[] {
  if (days <= 1) return [];
  const out = (notes ?? []).slice(0, days).map((n) => (n ?? '').trim());
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return Array.from(out, (n) => n ?? '');
}

/** A multi-day section as it prints: its LABOR lines under their day, each day
    with its note, then every other line. Null when the labor is all on Day 1
    (the section prints as one list). A day with no labor prints only when it
    has a note. */
export function quoteDayGroups<L extends { line_type?: string | null; day?: number | null }>(
  lines: readonly L[],
  notes: readonly string[] | null | undefined,
): { days: { day: number; note: string; lines: L[] }[]; others: L[] } | null {
  const labor = lines.filter((l) => l.line_type === 'labor');
  const last = labor.reduce((m, l) => Math.max(m, l.day ?? QUOTE_DEFAULT_DAY), QUOTE_DEFAULT_DAY);
  if (last <= 1) return null;
  const used = [...new Set(labor.map((l) => l.day ?? QUOTE_DEFAULT_DAY))];
  (notes ?? []).forEach((n, i) => {
    if ((n ?? '').trim() !== '' && i + 1 <= last && !used.includes(i + 1)) used.push(i + 1);
  });
  return {
    days: used
      .sort((a, b) => a - b)
      .map((day) => ({
        day,
        note: (notes?.[day - 1] ?? '').trim(),
        lines: labor.filter((l) => (l.day ?? QUOTE_DEFAULT_DAY) === day),
      })),
    others: lines.filter((l) => l.line_type !== 'labor'),
  };
}

/** 2026-11-09 (Elise) · overtime is for labor only: a trip, a part, a material,
    a fee or a discount never bills at the OT multiplier. The builder draws the
    OT tick on Labor lines alone, the save stores `ot = false` on any other
    line, and every price (quote totals, the invoice prefill, the summary)
    reads `lineBillsOt`, so a line saved with OT before the rule prices at its
    plain rate. */
export const OT_LINE_TYPE = 'labor';
export function lineTakesOt(lineType: string | null | undefined): boolean {
  return lineType === OT_LINE_TYPE;
}
export function lineBillsOt(line: { line_type?: string | null; ot?: boolean | null }): boolean {
  return line.ot === true && lineTakesOt(line.line_type);
}

/** 0146 (Elise, 2026-11-16) · specs and the note to the customer belong to a
    section. Values that still arrive quote-wide (an older quote, an AI draft
    body) land on the Incurred section when it has none of its own. Pure:
    returns new section objects, never mutates. */
export function foldQuoteLevelNotes<
  S extends { kind: 'incurred' | 'option'; specs?: string | null; note_to_customer?: string | null },
>(sections: readonly S[], specs: string | null | undefined, note: string | null | undefined): S[] {
  const s = (specs ?? '').trim() === '' ? null : specs!;
  const n = (note ?? '').trim() === '' ? null : note!;
  if (!s && !n) return [...sections];
  const i = sections.findIndex((x) => x.kind === 'incurred');
  if (i < 0) return [...sections];
  return sections.map((x, k) =>
    k !== i
      ? x
      : {
          ...x,
          specs: (x.specs ?? '').trim() !== '' ? x.specs : s,
          note_to_customer: (x.note_to_customer ?? '').trim() !== '' ? x.note_to_customer : n,
        },
  );
}

// ── Rates from the price list are not the dispatchers' to change ────────────
//
// Elise, 2026-11-16 (UAT #23): a Labor or Trip line bills at the client's
// price list (Prices, else the Yoda labor rate — `Quote.labor_rate`). A
// dispatcher (OM Under Probation, OM, Senior OM) cannot type another rate on
// such a line: the builder draws the unit price read-only with the card's
// figure, and the API refuses a save that carries a different one (400
// QUOTE_RATE_LOCKED) unless that exact line was already on the quote. A rate
// the card does not give is still typed. A wrong card is the admins' to fix.

export interface QuoteRateCard {
  tech_rate: number | null;
  helper_rate: number | null;
  trip_rate: number | null;
  afterhours_rate: number | null;
  holiday_rate: number | null;
}

/** The card's figure for a line of this type and description, or null when
    the card says nothing. Labor = the tech hour (helper / after-hours /
    holiday when the description names one); a Trip line (or one named Trip)
    = the trip charge. */
export function quoteCardRate(
  line: { line_type: string; description: string },
  card: QuoteRateCard | null | undefined,
): number | null {
  if (!card) return null;
  const d = line.description.trim().toLowerCase();
  let v: number | null = null;
  if (line.line_type === 'labor') {
    if (d.includes('helper')) v = card.helper_rate ?? card.tech_rate;
    else if (d.includes('after')) v = card.afterhours_rate ?? card.tech_rate;
    else if (d.includes('holiday')) v = card.holiday_rate ?? card.tech_rate;
    else v = card.tech_rate;
  } else if (line.line_type === 'trip' || /^trip\b/.test(d)) {
    v = card.trip_rate;
  }
  return v != null && v > 0 ? v : null;
}

export const QUOTE_RATE_LOCKED_CODE = 'QUOTE_RATE_LOCKED';

// ── A $0 trip in Prices means the client is never charged for one ───────────
//
// Elise, 2026-12-27: Sun Holdings and RMH have a trip of $0 on their price
// card. That is a price, not a blank: a blank trip (null) is still typed by
// hand, a $0 one takes the Trip line off the quote.

/** True when the price list says this client pays no trip charge. */
export function cardChargesNoTrip(card: Pick<QuoteRateCard, 'trip_rate'> | null | undefined): boolean {
  return card?.trip_rate === 0;
}

/** A trip charge under any line type: a Trip line, or a fee / service / part
    called just "Trip" ("Trip charge", "Trip fee"). "Trip breaker" is a part. */
export function isTripChargeLine(line: { line_type: string; description: string }): boolean {
  if (line.line_type === 'trip') return true;
  return line.line_type !== 'labor' && /^trip(\s+(charge|fee|rate|cost))?s?$/i.test(line.description.trim());
}

export const QUOTE_NO_TRIP_CODE = 'QUOTE_NO_TRIP';

export function quoteNoTripText(client: string | null | undefined): string {
  return `${client?.trim() || 'This client'} is never charged for a trip (the trip is $0 in Prices). Remove the Trip line from the quote.`;
}

/** Elise, 2026-11-19 · a dispatcher asks a manager for a different rate on a
    price-list line: a `rate_change` approval task (Approvals › Manager
    reviews). Approving it writes the asked rates onto the lines. */
export interface RateChangeLine {
  line_id: string;
  line_type: string;
  description: string;
  /** Incurred or Proposed. */
  section: string;
  current_rate: number;
  requested_rate: number;
  /** 2026-12-01 · where the line stood when it was asked: every save of the
      quote rewrites its lines under new ids, so the approval finds the line
      by these (and its type, description and rate), not by `line_id` alone.
      Absent on requests raised before. */
  section_round?: number;
  section_position?: number;
  line_position?: number;
}

/** A line of the quote as it is on file, for finding a requested line. */
export interface RateChangeCandidate {
  id: string;
  line_type: string;
  description: string;
  rate: number;
  section_kind: string;
  section_round: number;
  section_position: number;
  line_position: number;
}

/**
 * 2026-12-01 · which line on the quote a rate-change line means, or null when
 * none (or more than one, and nothing tells them apart). The saved id first;
 * else the same type and description, narrowed by the section it was in, its
 * place in the section and the rate it had when asked. Pure.
 */
export function findRateChangeLine(asked: RateChangeLine, onFile: readonly RateChangeCandidate[]): RateChangeCandidate | null {
  const byId = onFile.find((c) => c.id === asked.line_id);
  if (byId) return byId;
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  let pool = onFile.filter((c) => c.line_type === asked.line_type && norm(c.description) === norm(asked.description));
  const narrow = (keep: (c: RateChangeCandidate) => boolean) => {
    const next = pool.filter(keep);
    if (next.length > 0) pool = next;
  };
  if (asked.section_round !== undefined && asked.section_position !== undefined) {
    narrow((c) => c.section_round === asked.section_round && c.section_position === asked.section_position);
  } else {
    narrow((c) => (asked.section === 'Incurred' ? c.section_kind === 'incurred' : c.section_kind !== 'incurred'));
  }
  if (asked.line_position !== undefined) narrow((c) => c.line_position === asked.line_position);
  narrow((c) => Math.round(c.rate * 100) === Math.round(asked.current_rate * 100));
  return pool.length === 1 ? pool[0] : null;
}

export interface RateChangeRequestDetail {
  quote_id: string;
  quote_number: string | null;
  lines: RateChangeLine[];
  reason: string;
}

export const RATE_CHANGE_STALE_CODE = 'RATE_CHANGE_STALE';

/** The locked price's hint, and the refusal's last sentence. */
export const RATE_CHANGE_HINT = 'Set by the price list — use Request rate change to ask a manager';

/** True when this person may not change a rate the price list sets. */
export function cardRatesLockedFor(role: string | null | undefined, isSuperAdmin: boolean): boolean {
  return !isSuperAdmin && isDispatcherRole(role);
}

/** 2026-11-16 (Elise) · how a line reads in the client text. A Labor line of
    more than one hour says how many: "Labor tech 1" × 3 prints "3 labor hours
    tech 1" (the hours used to be in the amount only, so the client could not
    see them). A description that does not start with "Labor" keeps its own
    words after a dash ("3 labor hours — Helper"). A Material line prints its
    quantity first, one unit too: "QTY 3 - glass panels" (2026-12-27). A one-hour
    Labor line, or any other line type, prints its description as typed. */
export function summaryLineLabel(line: { line_type?: string | null; description: string; qty: number; ot?: boolean | null }): string {
  const label = summaryLineLabelBase(line);
  // 2026-12-10 (Elise) · a Labor line priced at overtime says so: "1.5 labor
  // hours tech 1 OT".
  return line.line_type === 'labor' && line.ot && label ? `${label} OT` : label;
}

function summaryLineLabelBase(line: { line_type?: string | null; description: string; qty: number }): string {
  const desc = line.description.trim();
  const qty = Number(line.qty);
  // 2026-12-27 (Jack) · a Material line says how many, in these words: "QTY 3 -
  // glass panels" (a Part line on an older quote too). A description that
  // already starts with its QTY is left as typed.
  if ((line.line_type === 'material' || line.line_type === 'part') && desc && Number.isFinite(qty) && qty > 0) {
    return /^qty\b/i.test(desc) ? desc : `QTY ${parseFloat(qty.toFixed(2))} - ${desc}`;
  }
  if (line.line_type !== 'labor' || !Number.isFinite(qty) || qty <= 0 || qty === 1) return desc;
  const hours = `${parseFloat(qty.toFixed(2))} labor hour${qty === 1 ? '' : 's'}`;
  const m = /^labor\b[\s:·-]*/i.exec(desc);
  if (m) {
    const rest = desc.slice(m[0].length).trim();
    return rest ? `${hours} ${rest}` : hours;
  }
  return desc ? `${hours} — ${desc}` : hours;
}

/** Elise, 2026-12-11 · the five line types a quote is written with. A line
    still holding no type, or an older one (Service, Part), is not labelled:
    the quote is not submitted for correction until every line of the round
    being written says which of these it is. */
export const QUOTE_LABELLED_LINE_TYPES = ['labor', 'material', 'trip', 'fee', 'discount'] as const;
export const QUOTE_LINE_TYPE_UNLABELLED_CODE = 'QUOTE_LINE_TYPE_UNLABELLED';
export const QUOTE_LINE_TYPE_UNLABELLED_TEXT =
  'Every line needs its type — Labor, Material, Trip, Fee or Discount — before the quote is submitted';
export function isLabelledLineType(type: string | null | undefined): boolean {
  return (QUOTE_LABELLED_LINE_TYPES as readonly string[]).includes(type ?? '');
}

/** Elise, 2026-12-11 · the same rule for a proposed option's "Required is
    to…": only the two default lines left = nothing printed, in the client
    text and on the printed quote alike. */
export const scopeToPrint = incurredScopeToPrint;

/** Elise, 2026-12-31 · the same steps as the client reads them (PDF and text), with the empty
    lines left BETWEEN steps kept ('' = a gap). Not kept: empty lines at either
    end, and the ones right above the closing "Clean the working area", which
    are the blanks every list opens with that nobody filled in. */
export function scopeRowsForClient(lines: readonly unknown[] | null | undefined): string[] {
  if (scopeToPrint(lines).length === 0) return [];
  const rows = (lines ?? []).map((l) => String(l ?? '').trim());
  while (rows[0] === '') rows.shift();
  while (rows[rows.length - 1] === '') rows.pop();
  if (rows[rows.length - 1] === QUOTE_SCOPE_LAST_LINE) {
    while (rows[rows.length - 2] === '') rows.splice(rows.length - 2, 1);
  }
  return rows;
}

/** The quote text with no numbers in front of the "Required is to" steps
    (Elise, 2026-12-27): each step keeps a line of its own. A text pinned before
    2026-12-08 broke long steps over several lines; those are joined again. */
export function summaryWithoutNumbers(text: string): string {
  const out: string[] = [];
  let inSteps = false;
  let stepOpen = false;
  let last = 0;
  const lines = text.split('\n');
  for (const [i, line] of lines.entries()) {
    if (/^Required is to:?\s*$/.test(line)) {
      inSteps = true;
      stepOpen = false;
      last = 0;
      out.push(line);
      continue;
    }
    if (inSteps && line.trim() === '') {
      // A gap between two steps, or the end of the list: the next line with
      // text says which (the next number, written as pushScope writes it).
      const next = lines.slice(i + 1).find((l) => l.trim() !== '') ?? '';
      inSteps = Number(/^(?: \d|\d{2,})(?=\. )/.exec(next)?.[0]) === last + 1;
      stepOpen = false;
      out.push(line);
      continue;
    }
    const step = inSteps ? /^\s*(\d+)\.\s+(.*)$/.exec(line) : null;
    if (step) {
      last = Number(step[1]);
      out.push(step[2]);
      stepOpen = true;
    } else if (inSteps && stepOpen) out[out.length - 1] += ` ${line.trim()}`;
    else out.push(line);
  }
  return out.join('\n');
}
