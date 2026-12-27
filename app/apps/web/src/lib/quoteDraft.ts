/* The quote builder's LOCAL draft model.
 *
 * The server contract (@theone/shared) carries money as numbers. The builder
 * cannot: the hardened validation rules key off the RAW STRING the operator
 * typed — "-75", "5e3" and "12.34.56" must stay errors instead of silently
 * becoming 75, 53 and 12.34 (lib/quoteTotals.ts). So the form holds strings and
 * this module owns the two conversions, once each:
 *
 *   fromQuote()      wire → draft   (numbers formatted back into inputs)
 *   toUpdateInput()  draft → wire   (parsed, invalid fields sent as 0)
 *
 * `key` is a stable React identity, NOT a database id: PUT replaces the whole
 * section tree, so server ids do not survive a save and a row keyed by one would
 * remount (and lose focus) on every autosave round-trip.
 */

import type {
  Quote,
  QuoteLineType,
  QuoteSection,
  QuoteSectionInput,
  QuoteTotalRule,
  QuoteUpdateInput,
} from '../api/client';
import type { QuoteDocumentType, QuoteDraftBody, QuoteDraftSection } from '@theone/shared';
import { QUOTE_DEFAULT_DAY, QUOTE_DEFAULT_TRIP_DESCRIPTION, dayNotesToSave, defaultScopeLines, foldQuoteLevelNotes, isTripChargeLine, lineBillsOt, quoteCardRate } from '@theone/shared';
import { parseLinePct, parseMoney, parsePct, parseTax } from './quoteTotals';

// ── Vocabulary ────────────────────────────────────────────────────────────────────

/** The Yoda line types (Labor, Materials, Service, Fees, Discount) + part.
    Value is the stored lowercase enum; label is the display text. A discount's
    amount is negative BY TYPE — the operator still types a positive number. */
export const LINE_TYPES: { value: QuoteLineType; label: string }[] = [
  { value: 'labor', label: 'Labor' },
  { value: 'material', label: 'Material' },
  { value: 'trip', label: 'Trip' },
  { value: 'fee', label: 'Fee' },
  { value: 'discount', label: 'Discount' },
];

/** 2026-11-16 (Elise) · Service and Part are no longer offered (a trip is a
    Trip line, a part a Material). A line still holding one (an older quote
    copied back, a snapshot) shows its own type so the select is not blank. */
export const LEGACY_LINE_TYPES: { value: QuoteLineType; label: string }[] = [
  { value: 'service', label: 'Service' },
  { value: 'part', label: 'Part' },
];

/** Picking Trip on a line with no description names it "Trip". */
export const TRIP_LINE_TYPE: QuoteLineType = 'trip';

/** The Day column (Yoda `Day` int). Every line opens on Day 1 and the column
    is drawn only on a multi-day job (2026-10-22). Since 2026-12-08 (Elise)
    there is no last day: the choices run to one past the latest day used
    (`dayChoices`), so a job may go on as many days as it needs. */

/** 'Option A', 'Option B', … derived from position among the option sections —
    the letter is never stored, so deleting A promotes B. */
export function optionLabel(index: number): string {
  return `Option ${String.fromCharCode(65 + index)}`;
}

/** Just the letter, for the comp's round .opt-tag. */
export function optionTag(index: number): string {
  return String.fromCharCode(65 + index);
}

// ── Draft shapes ─────────────────────────────────────────────────────────────

export interface DraftLine {
  key: string;
  /** '' = not picked yet: a line added by hand opens with no type
      (2026-10-27) and blocks Submit until one is chosen. */
  line_type: QuoteLineType | '';
  description: string;
  /** RAW user input — validated as typed, never pre-sanitised. */
  qty: string;
  rate: string;
  /** '' = single day; otherwise the Day number as typed ('2'). */
  day_value: string;
  ot: boolean;
  /** 0048 · unit of measure ('' = none) and the line's own tax percentage
      as a RAW string ('' = 0). The per-line Markup % left the builder on
      2026-10-22 (Elise): a stored markup is folded into `rate` on load and
      the saved line carries markup_pct 0 from then on. */
  uom: string;
  tax_pct: string;
}

export interface DraftSection {
  key: string;
  /** Server id when the section came from the wire (needed to approve an option). */
  id: string | null;
  kind: 'incurred' | 'option';
  /** Option title ("Condenser fan motor + start kit replacement"); '' on incurred. */
  name: string;
  /** "Tech reported that…" / the option narrative. */
  narrative: string;
  scope_lines: string[];
  /** 0146 · this section's own "Equipment & part specs" (internal) and note
      to the customer (printed under the section), as typed. */
  specs: string;
  note_to_customer: string;
  /** 0246 · a multi-day job's note per day, as typed (item 0 = Day 1). */
  day_notes: string[];
  include_in_summary: boolean;
  lines: DraftLine[];
  /** Yoda round. Sections of earlier rounds are history and render locked. */
  round: number;
  locked: boolean;
  approved: boolean;
  rejection_note: string | null;
}

export interface DraftQuote {
  /** [0] is always the INCURRED section; the rest are the options in order
      (earlier-round options first, then the current round's). */
  sections: DraftSection[];
  current_round: number;
  /** Sales tax PERCENT as typed (D2). */
  sales_tax_pct: string;
  total_rule: QuoteTotalRule;
  bill_to: string;
  is_cost_tbd: boolean;
  /** 0229 · "No incurred charges": the Incurred part is not required and is
      saved with no lines (Elise, 2026-12-09). */
  no_incurred_charges: boolean;
  /** Our cost as typed in the Money rail (Elise, 2026-12-01). Undefined = not
      touched here, so nothing is sent and the stored figure stands. */
  total_cost?: string;
  /** Non-null = the operator used "Edit text" and pinned a manual summary. */
  summary_pinned: string | null;
  /** 0048 · the document fields (bill_to is above). */
  document_type: QuoteDocumentType;
  ship_to: string;
}

let seq = 0;
export function uid(prefix = 'k'): string {
  seq += 1;
  return `${prefix}${seq}`;
}

// ── Formatting (wire → input) ────────────────────────────────────────────────

/** 1 → "1", 2.5 → "2.5" — a quantity keeps only the decimals it needs. */
function qtyToInput(n: number): string {
  if (!Number.isFinite(n)) return '';
  return String(Math.round(n * 100) / 100);
}

/** 180 → "180.00" — money always carries cents in the builder. */
function rateToInput(n: number): string {
  if (!Number.isFinite(n)) return '';
  return n.toFixed(2);
}

/** rate × (1 + markup %), to the cent — the server's own marked-up unit
    price (M27); a line with no markup comes back unchanged. */
function foldMarkup(rate: number, markupPct: number | null | undefined): number {
  const pct = markupPct ?? 0;
  if (!Number.isFinite(rate) || !(pct > 0)) return rate;
  return Math.round(rate * (1 + pct / 100) * 100) / 100;
}

// ── Constructors ─────────────────────────────────────────────────────────────

export function blankLine(): DraftLine {
  return {
    key: uid('line'),
    line_type: '',
    description: '',
    qty: '1',
    rate: '',
    day_value: String(QUOTE_DEFAULT_DAY),
    ot: false,
    uom: '',
    tax_pct: '',
  };
}

/** The service line every new section opens with: "Trip" at the labor-rate
    card's trip rate, or a blank rate when no card covers the work order. */
export function tripLine(tripRate: number | null | undefined): DraftLine {
  return {
    ...blankLine(),
    line_type: 'trip',
    description: QUOTE_DEFAULT_TRIP_DESCRIPTION,
    rate: tripRate != null && tripRate > 0 ? tripRate.toFixed(2) : '',
  };
}

/** The lines a section opens with: the Trip line, or none for a client whose
    trip is $0 in Prices (Elise, 2026-12-27: never charged for a trip). */
function openingLines(tripRate: number | null | undefined): DraftLine[] {
  return tripRate === 0 ? [] : [tripLine(tripRate)];
}

/** For such a client: the lines without their trip lines. `emptyOnly` takes
    off only those with no price (a quote opened before the rule), so a price
    somebody typed is never removed unseen. Same array when nothing changed. */
export function withoutTrips(lines: DraftLine[], emptyOnly = false): DraftLine[] {
  const out = lines.filter((l) => !isTripChargeLine(l) || (emptyOnly && l.rate.trim() !== '' && Number(l.rate) !== 0));
  return out.length === lines.length ? lines : out;
}

/** The figure on the rate card (Prices, else the Yoda labor rate) that a
    line of this type and description bills at, or null when the card says
    nothing. Labor = the tech hour (helper / after-hours / holiday when the
    description names one); a service line named Trip = the trip charge. */
export function cardRateFor(
  line: Pick<DraftLine, 'line_type' | 'description'>,
  card: { tech_rate: number | null; helper_rate: number | null; trip_rate: number | null; afterhours_rate: number | null; holiday_rate: number | null } | null | undefined,
): number | null {
  return quoteCardRate(line, card);
}

/** Fill the rate of every line whose rate is still blank (or 0) from the
    card; a typed rate is never touched. Returns the same array when nothing
    changed, so it can run in an effect. */
export function fillCardRates(lines: DraftLine[], card: Parameters<typeof cardRateFor>[1]): DraftLine[] {
  if (!card) return lines;
  let changed = false;
  const out = lines.map((l) => {
    const blank = l.rate.trim() === '' || Number(l.rate) === 0;
    if (!blank) return l;
    const v = cardRateFor(l, card);
    if (v == null) return l;
    changed = true;
    return { ...l, rate: v.toFixed(2) };
  });
  return changed ? out : lines;
}

/** The description a Labor line gets when picked on a blank line: "Labor
    tech N", N counting the section's OTHER labor lines ON THE SAME DAY plus
    one (Elise 2026-11-06: on a multi-day job the same tech goes back each
    day, so each day starts again at "Labor tech 1"). `day` defaults to the
    line's own day. */
export const LABOR_LINE_DESCRIPTION = 'Labor tech';

const dayOf = (l: DraftLine): string => l.day_value || String(QUOTE_DEFAULT_DAY);

export function nextLaborDescription(
  lines: readonly DraftLine[],
  index: number,
  day: string = lines[index] ? dayOf(lines[index]) : String(QUOTE_DEFAULT_DAY),
): string {
  const others = lines.filter(
    (l, i) => i !== index && l.line_type === 'labor' && dayOf(l) === day,
  ).length;
  return `${LABOR_LINE_DESCRIPTION} ${others + 1}`;
}

/** True when a description is blank or still the generated "Labor tech N",
    so moving the line to another day may renumber it. */
export function isAutoLaborDescription(description: string): boolean {
  const d = description.trim();
  return d === '' || new RegExp(`^${LABOR_LINE_DESCRIPTION} \\d+$`).test(d);
}

/** Puts every labor line still named "Labor tech N" back in order within its
    day (1, 2, … top to bottom), so moving, removing or re-dating a line never
    leaves a day reading "Labor tech 2" with no tech 1. A description typed by
    hand, or blank, is left alone. Returns the same array when nothing moved. */
export function renumberLaborLines(input: DraftLine[]): DraftLine[] {
  const lines = closeDayGaps(input);
  const seen = new Map<string, number>();
  let changed = lines !== input;
  const next = lines.map((l) => {
    if (l.line_type !== 'labor') return l;
    const day = dayOf(l);
    const n = (seen.get(day) ?? 0) + 1;
    seen.set(day, n);
    if (l.description.trim() === '' || !isAutoLaborDescription(l.description)) return l;
    const description = `${LABOR_LINE_DESCRIPTION} ${n}`;
    if (description === l.description) return l;
    changed = true;
    return { ...l, description };
  });
  return changed ? next : input;
}

/** The latest day the lines use (1 = a one-day job). */
export function lastDay(lines: readonly DraftLine[]): number {
  return lines.reduce((m, l) => Math.max(m, Number(dayOf(l)) || 1), 1);
}

/** Old day → new day once the gaps are closed; null when there are none. */
export function dayGapMap(lines: readonly DraftLine[]): Map<number, number> | null {
  const used = [...new Set(lines.map((l) => Number(dayOf(l))))].filter((d) => d > 1).sort((a, b) => a - b);
  if (used.every((d, i) => d === i + 2)) return null;
  return new Map<number, number>(used.map((d, i) => [d, i + 2]));
}

/** 0246 · the notes follow their day when the days are renumbered: Day 2
    removed, Day 3 becomes Day 2 and brings its own note. */
export function moveDayNotes(notes: readonly string[], map: ReadonlyMap<number, number>): string[] {
  const out = [notes[0] ?? ''];
  for (const [from, to] of map) out[to - 1] = notes[from - 1] ?? '';
  return out;
}

/** Days run 1, 2, 3 with no gaps (Elise 2026-11-06: "Day 2, Day 5" is a day
    picked wrong). The days the lines use are renumbered in order, Day 1
    always first — Day 1, Day 3, Day 5 become Day 1, Day 2, Day 3, so removing
    or re-dating a line closes the gap it left. Returns the same array when
    the days already run without one. */
export function closeDayGaps(lines: DraftLine[]): DraftLine[] {
  const map = dayGapMap(lines);
  if (!map) return lines;
  return lines.map((l) => {
    const d = Number(dayOf(l));
    const to = map.get(d);
    return to == null || to === d ? l : { ...l, day_value: String(to) };
  });
}

/** The days a line may pick: Day 1 up to one past the latest day the OTHER
    lines use (so Day 3 only once some line is on Day 2), and the line's own
    day whatever it is. */
export function dayChoices(lines: readonly DraftLine[], index: number): string[] {
  const latest = lines.reduce((m, l, i) => (i === index ? m : Math.max(m, Number(dayOf(l)) || 1)), 1);
  const own = Number(lines[index] ? dayOf(lines[index]) : '1') || 1;
  const top = Math.max(latest + 1, own);
  return Array.from({ length: top }, (_v, i) => String(i + 1));
}

/** A new option opens with the five default "Required is to…" lines
    (2026-10-22) and NO line items: since 2026-11-16 (Elise) the Trip lives in
    the Incurred section only — every option used to open with a Trip of its
    own, so the proposal charged the trip again. A proposed job that really
    needs a return trip adds it with the Trip preset. */
export function blankOption(round = 1): DraftSection {
  return {
    key: uid('opt'),
    id: null,
    kind: 'option',
    name: '',
    narrative: '',
    scope_lines: defaultScopeLines(),
    specs: '',
    note_to_customer: '',
    day_notes: [],
    include_in_summary: true,
    lines: [],
    round,
    locked: false,
    approved: false,
    rejection_note: null,
  };
}

function blankIncurred(tripRate?: number | null): DraftSection {
  return {
    key: uid('inc'),
    id: null,
    kind: 'incurred',
    name: 'Work already performed',
    narrative: '',
    scope_lines: defaultScopeLines(),
    specs: '',
    note_to_customer: '',
    day_notes: [],
    include_in_summary: true,
    lines: openingLines(tripRate),
    round: 1,
    locked: false,
    approved: false,
    rejection_note: null,
  };
}

/** "Reset quote" (Elise, 2026-10-27): the form back to what a new quote opens
    with — the Incurred section and ONE option, each with the default scope
    lines, and (since 2026-11-16, on Incurred only) a Trip line at the card's trip rate; Specs, the note to the
    customer, a pinned summary and Cost TBD cleared. What is history stays:
    a locked section (an earlier round, the incurred work from round 2 on)
    is kept as it is. The sales tax %, the total rule and the document fields
    (type, bill to, ship to) are kept — they describe the job, not the work.
    Nothing is sent here: the autosave saves the reset like any other edit. */
export function resetDraft(draft: DraftQuote, tripRate?: number | null): DraftQuote {
  const [incurred, ...options] = draft.sections;
  const keptOptions = options.filter((s) => s.locked || s.round < draft.current_round);
  return {
    ...draft,
    sections: [
      incurred && incurred.locked ? incurred : blankIncurred(tripRate),
      ...keptOptions,
      blankOption(draft.current_round),
    ],
    is_cost_tbd: false,
    no_incurred_charges: false,
    summary_pinned: null,
  };
}

/** "Reset items" (Elise, 2026-12-22): one section's lines back to a new quote's,
    a Trip line at the card's rate on Incurred and none on an option. */
export function resetSectionItems(section: DraftSection, tripRate?: number | null): DraftSection {
  return { ...section, lines: section.kind === 'incurred' ? openingLines(tripRate) : [], day_notes: [] };
}

// ── wire → draft ─────────────────────────────────────────────────────────────

/** Takes a saved section or an AI draft section (0054) — the draft is the
    builder's PUT body, so it carries the lines but no round, lock or
    decision: it lands in the current round, open for editing. */
function sectionToDraft(section: QuoteSection | QuoteDraftSection, currentRound: number): DraftSection {
  const saved = 'round' in section ? (section as QuoteSection) : null;
  const round = saved ? saved.round : currentRound;
  const locked = saved ? saved.locked || saved.round < currentRound : false;
  return {
    key: uid(section.kind === 'incurred' ? 'inc' : 'opt'),
    id: saved ? saved.id : null,
    kind: section.kind,
    name: section.name ?? '',
    narrative: section.narrative_reported ?? '',
    scope_lines:
      (section.scope_lines ?? []).length > 0 ? [...(section.scope_lines ?? [])] : locked ? [] : [''],
    specs: section.specs ?? '',
    note_to_customer: section.note_to_customer ?? '',
    day_notes: [...(section.day_notes ?? [])],
    include_in_summary: section.include_in_summary ?? true,
    // An open section's "Labor tech N" names are re-counted per day on load,
    // so a quote saved before the per-day rule (2026-11-06) reads right; a
    // locked section is shown exactly as it was saved.
    lines: (locked ? (x: DraftLine[]) => x : renumberLaborLines)((section.lines ?? []).map((line) => ({
      key: uid('line'),
      line_type: line.line_type,
      description: line.description,
      qty: qtyToInput(line.qty),
      // The builder has no Markup column any more: a line saved with one
      // shows the marked-up unit price (what the client already saw, M27)
      // and is saved back with markup 0 — the amount does not change.
      rate: rateToInput(foldMarkup(line.rate, line.markup_pct)),
      // A saved line carries the Day as a number; an AI draft line (0054) only
      // as text ("Day 2") — the digits are the Day either way. No day = Day 1.
      day_value:
        ('day' in line && line.day != null
          ? String(line.day)
          : (line.day_value ?? '').replace(/\D/g, '')) || String(QUOTE_DEFAULT_DAY),
      ot: line.ot ?? false,
      uom: line.uom ?? '',
      tax_pct: (line.tax_pct ?? 0) > 0 ? String(line.tax_pct) : '',
    }))),
    round,
    locked,
    approved: saved ? saved.approved_at !== null : false,
    rejection_note: saved ? saved.rejection_note : null,
  };
}

function pctToInput(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return String(parseFloat(n.toFixed(3)));
}

/**
 * Build the editable draft from the saved quote. The incurred section is
 * guaranteed to exist and to sit at index 0 even if the server ever answers
 * without one — the comp has no "add incurred" affordance, so the screen would
 * otherwise be unbuildable. Options of earlier rounds come before the current
 * round's so the letters the server derived line up with the cards.
 */
export function fromQuote(quote: Quote): DraftQuote {
  // 0146 · a quote-wide specs / note from before lands on the Incurred card.
  const folded = foldQuoteLevelNotes(quote.sections, quote.specs, quote.note_to_customer);
  const incurred = folded.find((s) => s.kind === 'incurred');
  const options = folded.filter((s) => s.kind === 'option');
  const inc = incurred ? sectionToDraft(incurred, quote.current_round) : blankIncurred(quote.labor_rate?.trip_rate);
  // From round 2 on the incurred work is what the client already approved — locked.
  if (quote.current_round > 1) inc.locked = true;
  return {
    sections: [inc, ...options.map((o) => sectionToDraft(o, quote.current_round))],
    current_round: quote.current_round,
    // 0255 · not set yet = an empty box, never a 0 nobody typed.
    sales_tax_pct: quote.sales_tax_set ? pctToInput(quote.sales_tax_pct) : '',
    total_rule: quote.total_rule,
    bill_to: quote.bill_to ?? '',
    is_cost_tbd: quote.is_cost_tbd,
    no_incurred_charges: quote.no_incurred_charges === true,
    total_cost: quote.totals.total_cost == null ? '' : String(quote.totals.total_cost),
    summary_pinned: quote.summary.pinned,
    document_type: quote.document_type ?? 'quote',
    ship_to: quote.ship_to ?? '',
  };
}

// ── draft → wire ─────────────────────────────────────────────────────────────

/** A half-typed qty/rate saves as 0 rather than failing the autosave. Nothing is
    lost: an invalid line is excluded from every subtotal (with the note saying
    so) and blocks submit until it is fixed — see quoteProblems(). */
function toNumber(raw: string): number {
  const n = parseMoney(raw);
  return Number.isNaN(n) ? 0 : n;
}

function sectionToInput(section: DraftSection): QuoteSectionInput {
  return {
    kind: section.kind,
    name: section.name.trim() === '' ? null : section.name.trim(),
    narrative_reported: section.narrative.trim() === '' ? null : section.narrative,
    // Blank scope lines go over the wire and are STORED (2026-10-22): the
    // five-line default opens with three blanks for the person to fill, and a
    // reload must show the list as it was left. Everything that prints the
    // list skips blanks (visibleScopeLines).
    scope_lines: section.scope_lines.map((s) => s.trim()),
    specs: section.specs.trim() === '' ? null : section.specs,
    note_to_customer: section.note_to_customer.trim() === '' ? null : section.note_to_customer,
    // Incurred work is one day; an option keeps a note for each day it uses.
    day_notes: section.kind === 'option' ? dayNotesToSave(section.day_notes, lastDay(section.lines)) : [],
    include_in_summary: section.include_in_summary,
    // A line with no description CANNOT be saved: the route's Zod schema demands
    // description.min(1) and rejects the whole body otherwise. Sending the row
    // anyway would 400 the autosave — permanently, for as long as one unfinished
    // row sat on the form — so an unnamed row stays local until it has a
    // description. It is still counted as a blocking problem by quoteProblems(),
    // so it cannot be forgotten: the CTA stays blocked and points at it.
    // Same for a row whose Type is still empty (2026-10-27): the schema takes
    // only a real type, so it waits locally until one is picked.
    lines: section.lines
      .filter((line) => !lineIsUnsent(line))
      .map((line) => ({
        line_type: line.line_type as QuoteLineType,
        description: line.description.trim(),
        qty: toNumber(line.qty),
        rate: toNumber(line.rate),
        day: line.day_value === '' ? QUOTE_DEFAULT_DAY : Number(line.day_value),
        ot: lineBillsOt(line),
        uom: line.uom.trim() === '' ? null : line.uom.trim(),
        tax_pct: Number.isNaN(parseLinePct(line.tax_pct)) ? 0 : parseLinePct(line.tax_pct),
        markup_pct: 0,
      })),
  };
}

/** A row the autosave cannot send yet: no description or no Type. */
export function lineIsUnsent(line: DraftLine): boolean {
  return line.description.trim() === '' || line.line_type === '';
}

/**
 * 2026-11-16 · when somebody else's save re-seeds the form, the rows this
 * person has not finished were never on the server, so the fresh copy lacks
 * them. Carry each one into the section at the same place (same position,
 * kind and round, still editable), at the row index it had, a row just added
 * and still empty included. Only unsent rows are kept; everything the server
 * holds comes from the server.
 */
export function carryUnsavedLines(prev: DraftQuote | null, next: DraftQuote): DraftQuote {
  if (!prev) return next;
  let changed = false;
  const sections = next.sections.map((section, i) => {
    const old = prev.sections[i];
    if (!old || old.kind !== section.kind || old.round !== section.round || section.locked || old.locked) return section;
    const unsent = old.lines
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => lineIsUnsent(line));
    if (unsent.length === 0) return section;
    changed = true;
    const lines = [...section.lines];
    for (const { line, index } of unsent) lines.splice(Math.min(index, lines.length), 0, line);
    return { ...section, lines };
  });
  return changed ? { ...next, sections } : next;
}

/**
 * Only the CURRENT round's unlocked sections go over the wire: earlier rounds
 * are history the server refuses to rewrite, and from round 2 on the incurred
 * section is locked too (409 SECTION_LOCKED if sent).
 */
/** The typed Total Cost, sent only when it reads as money (blank = no cost).
    While TBD it is not sent, so the figure typed before stays on file. */
export function draftTotalCost(draft: DraftQuote): number | null | undefined {
  if (draft.total_cost === undefined) return undefined;
  if (draft.total_cost.trim() === '') return null;
  const n = parseTax(draft.total_cost);
  return Number.isNaN(n) ? undefined : n;
}

/** The Total Cost box, for the error chip. */
export const TOTAL_COST_FIELD_ID = 'quote-total-cost';

/** Elise, 2026-12-03 · no Submit or Send without a Total Cost: an amount, or TBD. */
export function totalCostMissing(draft: DraftQuote): boolean {
  return !draft.is_cost_tbd && typeof draftTotalCost(draft) !== 'number';
}

/** 0255 (Elise, 2026-12-22) · nobody set the sales tax yet; "0" is an answer. */
export function salesTaxMissing(draft: Pick<DraftQuote, 'sales_tax_pct'>): boolean {
  return draft.sales_tax_pct.replace(/[%\s]/g, '') === '';
}

function costInput(draft: DraftQuote): { total_cost?: number | null } {
  if (draft.is_cost_tbd) return {};
  const n = draftTotalCost(draft);
  return n === undefined ? {} : { total_cost: n };
}

export function toUpdateInput(draft: DraftQuote): QuoteUpdateInput {
  const pct = parsePct(draft.sales_tax_pct);
  return {
    sales_tax_pct: Number.isNaN(pct) ? 0 : pct,
    sales_tax_set: !Number.isNaN(pct) && !salesTaxMissing(draft),
    total_rule: draft.total_rule,
    bill_to: draft.bill_to.trim() === '' ? null : draft.bill_to.trim(),
    is_cost_tbd: draft.is_cost_tbd,
    no_incurred_charges: draft.no_incurred_charges,
    ...costInput(draft),
    summary_pinned: draft.summary_pinned,
    sections: draft.sections
      .filter((s) => !s.locked && s.round === draft.current_round)
      .map(sectionToInput),
    document_type: draft.document_type,
    ship_to: draft.ship_to.trim() === '' ? null : draft.ship_to,
  };
}

// ── AI quote draft (0054) ────────────────────────────────────────────────────

/** The AI draft (stored server-side as the builder's PUT body) → the form.
    What a draft does not carry — sales tax, the document fields, a pinned
    summary — takes the builder's defaults and is never sent on Submit quote,
    so the quote keeps its own values for them. */
export function fromDraftBody(body: QuoteDraftBody): DraftQuote {
  const sections = foldQuoteLevelNotes(body.sections, body.specs, body.note_to_customer);
  const incurred = sections.find((s) => s.kind === 'incurred');
  const options = sections.filter((s) => s.kind === 'option');
  return {
    sections: [
      incurred ? sectionToDraft(incurred, 1) : blankIncurred(),
      ...options.map((o) => sectionToDraft(o, 1)),
    ],
    current_round: 1,
    sales_tax_pct: '0',
    total_rule: 'incurred_plus_option',
    bill_to: '',
    is_cost_tbd: false,
    no_incurred_charges: false,
    summary_pinned: null,
    document_type: 'quote',
    ship_to: '',
  };
}

/** The form → the AI draft body: the same conversion the builder saves with,
    trimmed to the three things a draft holds. */
export function toDraftBody(draft: DraftQuote): QuoteDraftBody {
  return {
    // The draft keeps the S4 line shape: the Day as text, every field present.
    sections: draft.sections.map(sectionToInput).map((s) => ({
      kind: s.kind,
      name: s.name ?? null,
      narrative_reported: s.narrative_reported ?? null,
      scope_lines: s.scope_lines ?? [],
      specs: s.specs ?? null,
      note_to_customer: s.note_to_customer ?? null,
      day_notes: s.day_notes,
      include_in_summary: s.include_in_summary ?? true,
      lines: (s.lines ?? []).map((l) => ({
        line_type: l.line_type,
        description: l.description,
        qty: l.qty,
        rate: l.rate,
        day_value: l.day == null ? null : `Day ${l.day}`,
        ot: l.ot ?? false,
        uom: l.uom ?? null,
        tax_pct: l.tax_pct ?? 0,
        markup_pct: l.markup_pct ?? 0,
      })),
    })),
    // 0146 · the notes ride on the sections now.
    specs: null,
    note_to_customer: null,
  };
}

/** The sections the operator can still type into. */
export function editableSections(draft: DraftQuote): DraftSection[] {
  return draft.sections.filter((s) => !s.locked && s.round === draft.current_round);
}

// ── Immutable list helpers (used by every editor in components/quote) ─────────

export function replaceAt<T>(list: T[], index: number, next: T): T[] {
  return list.map((item, i) => (i === index ? next : item));
}

export function removeAt<T>(list: T[], index: number): T[] {
  return list.filter((_, i) => i !== index);
}

/** Move `from` to `to`, clamping — the drag/keyboard reorder of scope lines and
    line items both route through this. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= list.length) return list;
  const target = Math.min(Math.max(to, 0), list.length - 1);
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(target, 0, item);
  return next;
}

// ── Local copy (2026-11-06, Elise) ──────────────────────────────────────────
// The autosave leaves out a line with no description or no Type (the API
// refuses one), so a reload used to lose every unfinished row. The builder
// keeps the whole form in this browser as well, keyed by work order, and
// restores it on reload — but only while it is still the same quote (id,
// status, revision) AND nobody saved it since (`base` = the quote's
// updated_at this form was last in step with). Reset quote starts over; the
// copy follows the form, so a reset is what is kept.

const LOCAL_DRAFT_PREFIX = 'theone.quote.draft.';

export interface LocalDraftCopy {
  identity: string;
  base: string;
  draft: DraftQuote;
}

/** New React keys for a restored form: `uid` counts from 0 on every page
    load, so the stored keys could collide with the next line added. */
function rekey(draft: DraftQuote): DraftQuote {
  return {
    ...draft,
    sections: draft.sections.map((s) => ({
      ...s,
      key: uid(s.kind === 'incurred' ? 'inc' : 'opt'),
      day_notes: s.day_notes ?? [],
      lines: s.lines.map((l) => ({ ...l, key: uid('line') })),
    })),
  };
}

export function readLocalDraft(woNumber: string, identity: string, base: string): DraftQuote | null {
  try {
    const raw = window.localStorage.getItem(LOCAL_DRAFT_PREFIX + woNumber);
    if (!raw) return null;
    const copy = JSON.parse(raw) as LocalDraftCopy;
    if (copy.identity !== identity || copy.base !== base || !Array.isArray(copy.draft?.sections)) {
      window.localStorage.removeItem(LOCAL_DRAFT_PREFIX + woNumber);
      return null;
    }
    return rekey(copy.draft);
  } catch {
    return null;
  }
}

export function writeLocalDraft(woNumber: string, copy: LocalDraftCopy): void {
  try {
    window.localStorage.setItem(LOCAL_DRAFT_PREFIX + woNumber, JSON.stringify(copy));
  } catch {
    /* storage full or blocked: the autosave still keeps the complete lines */
  }
}

export function clearLocalDraft(woNumber: string): void {
  try {
    window.localStorage.removeItem(LOCAL_DRAFT_PREFIX + woNumber);
  } catch {
    /* nothing to clear */
  }
}

// ── Quote templates (0145, Elise 2026-11-16) ─────────────────────────────────

/** What "Save as template" keeps: the sections the person can still type in
    (never an earlier round or approved incurred work — that is one job's
    history), in the builder's save shape, plus the specs and the note. */
export function templateContentFrom(draft: DraftQuote): QuoteDraftBody {
  return toDraftBody({ ...draft, sections: editableSections(draft) });
}

/** "Save as template" on a quote that can no longer be edited (Elise,
    2026-12-15): the Incurred and the latest round's options, locked or not —
    a sent or approved quote has no open section left to take. */
export function lockedTemplateContentFrom(draft: DraftQuote): QuoteDraftBody {
  return toDraftBody({
    ...draft,
    sections: draft.sections.filter((s) => s.kind === 'incurred' || s.round === draft.current_round),
  });
}

/** "Use a template": the template's Incurred and options replace the ones
    being typed — like Reset quote, what is history stays (a locked section, an
    earlier round). A template with no Incurred keeps the quote's own; one with
    no option opens a blank one. The specs and the note to the customer come
    from the template when it has them; a pinned summary is cleared so the
    text follows the new lines. Sales tax, the total rule and the document
    fields are the job's and are kept. Nothing is sent here: the autosave
    saves it like any other edit. */
export function applyTemplate(draft: DraftQuote, body: QuoteDraftBody, tripRate?: number | null): DraftQuote {
  // A template's trip does not follow it onto a client who pays none.
  const fromTemplate = (s: Parameters<typeof sectionToDraft>[0]): DraftSection => {
    const d = sectionToDraft(s, draft.current_round);
    return tripRate === 0 ? { ...d, lines: withoutTrips(d.lines) } : d;
  };
  const [incurred, ...options] = draft.sections;
  const keptOptions = options.filter((s) => s.locked || s.round < draft.current_round);
  // 0146 · a template's quote-wide specs / note land on its Incurred section.
  const tSections = foldQuoteLevelNotes(body.sections, body.specs, body.note_to_customer);
  const tIncurred = tSections.find((s) => s.kind === 'incurred');
  const tOptions = tSections.filter((s) => s.kind === 'option');
  const inc =
    incurred && incurred.locked
      ? incurred
      : tIncurred
        ? fromTemplate(tIncurred)
        : (incurred ?? blankIncurred(tripRate));
  return {
    ...draft,
    sections: [
      inc,
      ...keptOptions,
      ...(tOptions.length > 0
        ? tOptions.map((o) => fromTemplate(o))
        : [blankOption(draft.current_round)]),
    ],
    summary_pinned: null,
  };
}
