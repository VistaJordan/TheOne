// Quote service (S4) — the Yoda replacement.
//
// THREE responsibilities, in this order of importance:
//
//  1. computeQuoteTotals() — the ONE place quote arithmetic happens. Amounts are
//     never stored (migration 0003 header); every number the screen shows comes
//     out of this function.
//  2. buildAutoSummary() — the client-facing text block, generated server-side
//     from the narratives + included lines + totals on the comp's fixed
//     38-column monospace grid. `quote.summary_pinned` overrides it.
//  3. The lifecycle: draft → pending_approval → approved → sent (+ reject back
//     to draft), each transition role-gated and written to activity_log.
//
// Ordering: the acting principal and the pre-checks are reads that need no
// lock, so they run on the pool BEFORE withTransaction() opens and the
// transaction holds its connection for the writes alone. A write that depends
// on a row it read must re-read that row under a lock inside the transaction;
// transition() and updateQuote() do not yet: they check the quote's status on
// a pool read and their writes do not repeat the check.

import { bfiJobSql } from '../lib/bfiJobSql.js';
import { QUOTE_WAITING_SQL } from '../lib/quoteWaitingSql.js';
import { query, withTransaction } from '../db.js';
import { assertQuoteHeld } from './statusGates.js';
import { refreshQuoteDue } from './quoteClock.js';
import {
  CLIENT_APPROVAL_EVIDENCE_CODE,
  isDispatcherRole,
  cardRatesLockedFor,
  quoteCardRate,
  cardChargesNoTrip,
  isTripChargeLine,
  quoteNoTripText,
  QUOTE_NO_TRIP_CODE,
  QUOTE_RATE_LOCKED_CODE,
  QUOTE_CLIENT_DECISION_ROLES,
  quoteEventStatusName,
  QUOTE_MOVE_WHILE_ON_SITE_REASON,
  quoteSubmitTarget,
  maySendQuote,
  QUOTE_SEND_ONLY_OA_TEXT,
  mayUnlockQuote,
  quoteActionsFor,
  QUOTE_UNLOCKER_ACTIONS,
  QUOTE_UNLOCKABLE_STATUSES,
  QUOTE_UNLOCK_FORBIDDEN_TEXT,
  QUOTE_CORRECTION_PENDING_CODE,
  isOpsCompletedStatus,
  quoteCorrected,
  QUOTE_COST_REQUIRED_CODE,
  QUOTE_TAX_REQUIRED_CODE,
  QUOTE_TAX_REQUIRED_TEXT,
  QUOTE_LINE_TYPE_UNLABELLED_CODE,
  QUOTE_LINE_TYPE_UNLABELLED_TEXT,
  isLabelledLineType,
  QUOTE_COST_REQUIRED_TEXT,
  QUOTE_CORRECTION_PENDING_TEXT,
  QUOTE_SUBMIT_ACTION,
  QUOTE_SUBMITTED_LOCKED_CODE,
  QUOTE_SUBMITTED_LOCKED_TEXT,
  QUOTE_SUBMITTED_STATUSES,
  approvedMovePlan,
  joinOptionLabels,
  mergePickedOptions,
  effectiveQuotePath,
  quotePathFor,
  QUOTE_EVENT_STATUS_NAME,
  QUOTE_NOT_CORRECTED_CODE,
  QUOTE_NOT_CORRECTED_TEXT,
  QUOTE_UNDER_NTE_CODE,
  QUOTE_UNDER_NTE_TEXT,
  QUOTE_BFI_NOT_SENT_CODE,
  QUOTE_BFI_NOT_SENT_TEXT,
  type QuotePath,
  QUOTE_NOT_SENT_CODE,
  QUOTE_NOT_SENT_TEXT,
  QUOTE_OPTION_REQUIRED_CODE,
  QUOTE_OPTION_REQUIRED_TEXT,
  QUOTE_CORRECT_OPTION_REQUIRED_TEXT,
  optionHasContent,
  mergeScopeLines,
  joinSectionText,
  STATUS_APPROVAL_NOTE_CODE,
  quoteEditableBy,
  quoteDeclineEvent,
  BFI_KEY,
  QUOTE_DECLINE_KIND_LABEL,
  type QuoteDeclineKind,
  type QuoteEvent,
  type QuoteSubmitFrom,
  type VisitStatusMove,
  lineBillsOt,
} from '@theone/shared';
import type { Queryable } from '../db.js';
import type {
  Quote,
  QuoteHistoryEntry,
  QuoteHistoryEvent,
  QuoteLine,
  QuoteLineType,
  QuoteSection,
  QuoteStatus,
  QuoteTotals,
  QuoteTotalRule,
  QuoteOptionTotal,
  QuoteSummary,
  QuotePermissions,
  QuoteRates,
  QuoteDocumentType,
  ActivityActor,
  LaborRate,
  SalesTaxLookup,
  WoActionMap,
} from '@theone/shared';
import {
  DEFAULT_OT_MULTIPLIER,
  QUOTE_DEFAULT_DAY,
  QUOTE_DEFAULT_TRIP_DESCRIPTION,
  quoteDayGroups,
  summaryLineLabel,
  defaultScopeLines,
  optionDisplayLabel,
  permAllows,
  quoteOverNte,
  quoteOverSendLimit,
  quoteSendLimitFor,
  quoteSendLimitSentence,
  QUOTE_SEND_LIMIT_CODE,
  quoteTotalForNte,
  quoteTaxApplies,
  quoteCarriesTax,
  lineIsTaxed,
  salesTaxLabel,
  taxableAmount,
  reportedSentence,
  visibleScopeLines,
  scopeRowsForClient,
} from '@theone/shared';
import { ApiError, badRequest, conflict, forbidden } from '../errors.js';
import type { QuoteTaxBasis } from '@theone/shared';
import { quoteDocKind, quoteDocRefs, type QuoteDocKind, type QuoteDocStep, type QuoteDocumentRef } from '@theone/shared';
import { resolveTeamsTiming, type WoAction } from '@theone/shared';
import { isCompletedLockStatus } from '@theone/shared';
import { QUOTE_TOTAL_MAX, QUOTE_TOTAL_MAX_CODE, quoteTotalMaxSentence } from '@theone/shared';
import type { ActingPrincipal } from './activity.js';
import type { AutomationEvent } from './automations.js';
import { evaluateForTask } from './obligations.js';
import { contractForTask } from './contracts.js';
import { Params } from './woFields.js';
import { woScopeSql } from './woScope.js';
import { openNteOverride } from './approvals.js';
import { assertWoAllows, woStatusSnapshot } from './woPolicy.js';
import type { WoStatusSnapshot } from './woPolicy.js';
import { enqueueOutbox } from './outbox.js';
import { lookupSalesTax } from './salesTax.js';
import { findLaborRate } from './rates.js';
import { notifyQuoteDecided, notifyQuoteEdited, quoteDispatcherMakers } from './quoteEditNotices.js';

const ISO = (col: string) => `to_char((${col} AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

// ═══════════════════════════════════════════════════════════════════════════
// 1 · ARITHMETIC
// ═══════════════════════════════════════════════════════════════════════════

/** Overtime is a flat rate multiplier (Jordan, 2026-07-30: "OT = overtime,
    ×1.5 rate") — the HOUSE default. Since 0046 a quote raised under a contract
    carries its own (`quote.ot_multiplier`), passed in through TotalsInput. */
export const OT_MULTIPLIER = DEFAULT_OT_MULTIPLIER;

/** Kill float noise: 2.5 × 180 × 1.5 must be 675, not 674.9999999999999. */
function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** The minimum shape computeQuoteTotals needs from a line. */
export interface TotalsLineInput {
  qty: number;
  rate: number;
  ot: boolean;
  /** `discount` flips the sign; every other type is positive. */
  line_type?: QuoteLineType;
  /** 0048 · percentages; absent = 0. */
  tax_pct?: number;
  markup_pct?: number;
}

/** The minimum shape computeQuoteTotals needs from a section. */
export interface TotalsSectionInput {
  id: string;
  kind: 'incurred' | 'option';
  label: string;
  name: string | null;
  include_in_summary: boolean;
  lines: TotalsLineInput[];
  /** How this section prices. Defaults to `kind`; an option the client approved
      in an EARLIER round prices as incurred for the current round (Yoda sets
      its lines IsIncurred = 1). */
  priced_as?: 'incurred' | 'option';
}

export interface TotalsInput {
  sections: TotalsSectionInput[];
  sales_tax_pct: number;
  total_rule: QuoteTotalRule;
  /** The option the client approved — when set it is the one `grand_total` prices. */
  approved_section_id?: string | null;
  total_cost: number | null;
  nte: number | null;
  /** 0048 · the quote's own OT multiplier; absent = the house default. */
  ot_multiplier?: number;
  /** 2026-11-04 · false = no tax at all, sales or per line (quoteTaxApplies:
      only an SFM work order's quote carries tax). Absent = true. */
  tax_applies?: boolean;
  /** 2026-12-16 · 'material' = the % (and a line's own tax) is charged on
      Material lines only. Absent = every line. */
  tax_basis?: QuoteTaxBasis;
}

/** 0245 · the quote's tax basis: the one it was first shared with, else what
    its client's box says now. `q` and `t` are the quote's and the work order's
    SQL names. */
export function quoteTaxBasisSql(q: string, t: string): string {
  return `COALESCE(${q}.tax_basis, CASE WHEN EXISTS (
            SELECT 1 FROM (VALUES (${t}.client)) k(client)
              JOIN client tbn ON tbn.deleted_at IS NULL AND tbn.no_sales_tax
               AND lower(btrim(tbn.name)) = lower(btrim(k.client))) THEN 'none' WHEN EXISTS (
            SELECT 1 FROM (VALUES (${t}.client)) k(client)
              JOIN client tbc ON tbc.deleted_at IS NULL AND tbc.tax_materials_only
               AND lower(btrim(tbc.name)) = lower(btrim(k.client))) THEN 'material' ELSE 'all' END)`;
}

/**
 * One line's money: qty × rate, × (1 + markup) when a markup is set (0048), ×
 * the OT multiplier when the OT flag is set (the house ×1.5, or the
 * contract's) — Labor lines only (lineBillsOt) —, NEGATIVE for a discount line (the sign comes from the type,
 * never from the input — the money validation still refuses a typed minus).
 */
export function computeLineAmount(line: TotalsLineInput, otMultiplier: number = OT_MULTIPLIER): number {
  const qty = Number.isFinite(line.qty) ? line.qty : 0;
  const rate = Number.isFinite(line.rate) ? line.rate : 0;
  const markup = Number.isFinite(line.markup_pct ?? 0) ? (line.markup_pct ?? 0) : 0;
  const sign = line.line_type === 'discount' ? -1 : 1;
  return round2(sign * qty * rate * (1 + markup / 100) * (lineBillsOt(line) ? otMultiplier : 1));
}

/** 0048 · the tax a line carries, from its own rate. 0 when it has none. */
export function computeLineTax(line: TotalsLineInput, otMultiplier: number = OT_MULTIPLIER): number {
  const pct = Number.isFinite(line.tax_pct ?? 0) ? (line.tax_pct ?? 0) : 0;
  if (pct <= 0) return 0;
  return round2((computeLineAmount(line, otMultiplier) * pct) / 100);
}

/**
 * Every number on the quote screen. The single home of quote arithmetic — the
 * money rail, the NTE meter, the summary and money.quote on the WO detail all
 * read the result of this function and never re-add anything themselves.
 *
 * D1 — `total_rule`:
 *   incurred_plus_option (Yoda, default): each option is priced as
 *     (incurred + option) × (1 + tax%). `grand_total` is the APPROVED option's
 *     price when the client has chosen, else the first included option's; with
 *     no option at all it is the incurred work alone (× tax).
 *   options_only (RULE B): Σ included option totals, incurred is context, no tax.
 *
 * 0048 · a line may carry its own tax rate. That per-line tax rides with its
 * section: under the Yoda rule an option's price adds the incurred lines' tax
 * and its own (`line_tax` is the priced option's share); under RULE B the
 * included options' line taxes add into the grand total, as before.
 *
 * `profit` is grand_total − total_cost (null while our cost is unknown);
 * `margin_pct` is profit / grand_total × 100, to one decimal.
 */
export function computeQuoteTotals(input: TotalsInput): QuoteTotals {
  const taxed = input.tax_applies !== false;
  const pct = taxed && Number.isFinite(input.sales_tax_pct) ? Math.max(0, input.sales_tax_pct) : 0;
  const yoda = input.total_rule !== 'options_only';
  const mult = input.ot_multiplier && input.ot_multiplier > 0 ? input.ot_multiplier : OT_MULTIPLIER;
  const basis: QuoteTaxBasis = input.tax_basis ?? 'all';
  const taxableOf = (lines: TotalsLineInput[]) =>
    taxableAmount(lines.map((l) => ({ line_type: l.line_type, amount: computeLineAmount(l, mult) })), basis);
  const taxOn = (base: number) => (yoda ? round2((base * pct) / 100) : 0);

  let incurred_subtotal = 0;
  let incurred_taxable = 0;
  let incurred_line_tax = 0;
  const optionSections: { section: TotalsSectionInput; total: number; taxable: number; lineTax: number }[] = [];

  for (const section of input.sections) {
    const subtotal = round2(section.lines.reduce((sum, line) => sum + computeLineAmount(line, mult), 0));
    const lineTax = taxed ? round2(section.lines.reduce((sum, line) => sum + (lineIsTaxed(line.line_type, basis) ? computeLineTax(line, mult) : 0), 0)) : 0;
    const taxable = taxableOf(section.lines);
    if ((section.priced_as ?? section.kind) === 'incurred') {
      incurred_subtotal = round2(incurred_subtotal + subtotal);
      incurred_taxable = round2(incurred_taxable + taxable);
      incurred_line_tax = round2(incurred_line_tax + lineTax);
    } else {
      optionSections.push({ section, total: subtotal, taxable, lineTax });
    }
  }

  const option_totals: QuoteOptionTotal[] = optionSections.map(({ section, total, taxable, lineTax }) => {
    const base = yoda ? round2(incurred_subtotal + total) : total;
    const tax = taxOn(yoda ? round2(incurred_taxable + taxable) : taxable);
    const ownLineTax = yoda ? round2(incurred_line_tax + lineTax) : lineTax;
    return {
      section_id: section.id,
      label: section.label,
      name: section.name,
      include_in_summary: section.include_in_summary,
      total,
      tax,
      grand_total: round2(base + tax + ownLineTax),
    };
  });
  const lineTaxOf = (id: string) => optionSections.find((x) => x.section.id === id)?.lineTax ?? 0;

  let grand_total: number;
  let sales_tax: number;
  let line_tax: number;
  let priced_section_id: string | null = null;

  if (yoda) {
    const priced =
      option_totals.find((o) => o.section_id === input.approved_section_id) ??
      option_totals.find((o) => o.include_in_summary) ??
      null;
    if (priced) {
      grand_total = priced.grand_total;
      sales_tax = priced.tax;
      line_tax = round2(incurred_line_tax + lineTaxOf(priced.section_id));
      priced_section_id = priced.section_id;
    } else {
      sales_tax = taxOn(incurred_taxable);
      line_tax = incurred_line_tax;
      grand_total = round2(incurred_subtotal + sales_tax + line_tax);
    }
  } else {
    // ── RULE B ──────────────────────────────────────────────────────────────
    line_tax = round2(
      optionSections.reduce((sum, o) => sum + (o.section.include_in_summary ? o.lineTax : 0), 0),
    );
    grand_total = round2(
      option_totals.reduce((sum, o) => sum + (o.include_in_summary ? o.total : 0), 0) + line_tax,
    );
    sales_tax = 0;
  }

  const total_cost = input.total_cost === null ? null : round2(input.total_cost);
  const profit = total_cost === null ? null : round2(grand_total - total_cost);
  const margin_pct =
    profit !== null && grand_total > 0 ? Math.round((profit / grand_total) * 1000) / 10 : null;

  return {
    total_rule: yoda ? 'incurred_plus_option' : 'options_only',
    incurred_subtotal,
    option_totals,
    grand_total,
    sales_tax,
    line_tax,
    sales_tax_pct: pct,
    tax_basis: basis,
    incurred_taxable,
    priced_section_id,
    nte: input.nte === null ? null : round2(input.nte),
    total_cost,
    profit,
    margin_pct,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 2 · THE CLIENT SUMMARY
// ═══════════════════════════════════════════════════════════════════════════

/** The comp lays the summary out on a fixed 38-column monospace grid. */
const SUMMARY_WIDTH = 38;

function money(n: number): string {
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `-$${abs}` : `$${abs}`;
}

function pctText(p: number): string {
  return `${parseFloat(p.toFixed(3))}%`;
}

/**
 * One paragraph on ONE line, `firstIndent` in front (Elise, 2026-12-08). The
 * text used to be hard-wrapped at 38 columns, so a copy, the Client Quote field
 * and ClickUp broke the sentence mid-line wherever it was pasted; now the place
 * it is shown wraps it to its own width. `_width` / `_indent` are kept so the
 * callers read as before.
 */
function wrap(text: string, _width: number, _indent = '', firstIndent = _indent): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return [firstIndent + words.join(' ')];
}

/**
 * A money row: label on the left, amount right-aligned to column 38 when the
 * label fits; a longer label stays whole on the same line, two spaces before
 * the amount (never wrapped, never cut).
 */
function amountRows(label: string, amount: number, indent = '  '): string[] {
  const amt = money(amount);
  const text = label.trim().split(/\s+/).filter(Boolean).join(' ');
  if (!text) return [indent + amt.padStart(SUMMARY_WIDTH - indent.length)];
  const head = indent + text;
  const gap = Math.max(2, SUMMARY_WIDTH - head.length - amt.length);
  return [head + ' '.repeat(gap) + amt];
}

/** Work-order context the summary header is built from. */
export interface SummaryContext {
  client: string | null;
  store: string | null;
  city: string | null;
  state: string | null;
  ext_name: string | null;
  trade: string | null;
  title: string | null;
  note_to_customer: string | null;
  /** 0229 · "No incurred charges" ticked: INCURRED reads "No Incurred Charges". */
  no_incurred_charges?: boolean;
}

/** The line printed under INCURRED when the quote charges nothing for it
    (0229, Elise 2026-12-09). The printed quote uses the same words. */
export const NO_INCURRED_CHARGES_TEXT = 'No Incurred Charges';

/** Line rows for one section, grouped "Day N" when the job spans several days
    (Yoda prints the prefix only when max Day > 1). Since 2026-11-10 (Elise)
    only LABOR lines sit under the days: the labor is grouped Day 1, Day 2, …
    and the trip, parts and every other line follow, ungrouped. */
function lineRows(section: QuoteSection, multiDay: boolean): string[] {
  const groups = multiDay ? quoteDayGroups(section.lines, section.day_notes) : null;
  if (!groups) return section.lines.flatMap((line) => amountRows(summaryLineLabel(line), line.amount, '  '));
  const out: string[] = [];
  for (const { day, note, lines } of groups.days) {
    // 0246 · the day's note, when written, says why the day is needed.
    out.push(...wrap(note ? `Day ${day} — ${note}` : `Day ${day}`, SUMMARY_WIDTH, '  '));
    for (const line of lines) out.push(...amountRows(summaryLineLabel(line), line.amount, '    '));
  }
  if (groups.others.length > 0) out.push('');
  for (const line of groups.others) out.push(...amountRows(summaryLineLabel(line), line.amount, '  '));
  return out;
}

/** The numbered "Required is to:" block; nothing when the list is empty. An
    empty row is a gap and takes no number (Elise, 2026-12-31). */
function pushScope(out: string[], scope: string[]): void {
  if (scope.length === 0) return;
  out.push('', 'Required is to:');
  let step = 0;
  scope.forEach((text) => {
    if (text === '') {
      out.push('');
      return;
    }
    step += 1;
    const n = `${step}`.padStart(2);
    out.push(...wrap(text, SUMMARY_WIDTH, '    ', `${n}. `));
  });
}

/**
 * The auto-generated client text — narratives + the included line items +
 * totals, in the approved comp's format:
 *
 *     7-ELEVEN #41669 — GALVESTON, TX
 *     Ref WOT0452814 · Refrigeration
 *     …
 *     INCURRED / PROPOSED — OPTION A / GRAND TOTAL / note to customer
 *
 * Only options flagged include_in_summary appear — the same set the totals
 * price. The GRAND TOTAL (incurred + option + tax) prints once, at the end: the
 * approved option's (or the first included one's). With several options each of
 * the others has its own GRAND TOTAL line there (2026-12-17, Elise).
 *
 * Scope lines ("Required is to…"): each section prints its OWN list, the
 * Incurred card's under INCURRED and each option's under PROPOSED (2026-11-09,
 * Elise). Until then Incurred's list printed only when an option's was blank,
 * which never happens now that options open with two default lines, so the
 * typed lines vanished and only the option's first and last showed.
 */
export function buildAutoSummary(
  ctx: SummaryContext,
  sections: QuoteSection[],
  totals: QuoteTotals,
): string {
  const out: string[] = [];
  const yoda = totals.total_rule !== 'options_only';
  const taxLabel = salesTaxLabel(pctText(totals.sales_tax_pct), totals.tax_basis);

  // ── Header ────────────────────────────────────────────────────────────────
  // Any of client / store / city / state can be missing on a sparse WO, so the
  // header is assembled from whatever is actually there — never with a dangling
  // separator or a leading space.
  const client = ctx.client ? ctx.client.toUpperCase() : null;
  const store = ctx.store ? `#${ctx.store}` : null;
  const place = [ctx.city ? ctx.city.toUpperCase() : null, ctx.state].filter(Boolean).join(', ');
  const head = [[client, store].filter(Boolean).join(' '), place]
    .filter((s) => s.length > 0)
    .join(' — ');
  if (head) out.push(head);
  const ref = [ctx.ext_name ? `Ref ${ctx.ext_name}` : null, ctx.trade].filter(Boolean).join(' · ');
  if (ref) out.push(ref);
  if (ctx.title) out.push(...wrap(ctx.title, SUMMARY_WIDTH));

  // ── Incurred (the incurred section + options approved in earlier rounds) ──
  const incurredLike = sections.filter(
    (s) => s.kind === 'incurred' || (s.kind === 'option' && s.approved_at !== null && s.locked),
  );
  const pricedOptions = sections.filter(
    (s) => s.kind === 'option' && !incurredLike.includes(s) && s.include_in_summary,
  );
  // 2026-11-16 (Elise, #50) · an approved option is incurred work: once there
  // is one, INCURRED reads Day 0 (the original work), Day 1, Day 2… (each
  // approval, in round order).
  const dayed = incurredLike.some((s) => s.kind === 'option');
  if (dayed) out.push('', 'INCURRED');
  let day = 0;
  for (const section of incurredLike) {
    if (!dayed) out.push('', 'INCURRED');
    else if (section.kind === 'incurred') out.push('', 'Day 0');
    else {
      day += 1;
      out.push('', section.name ? `Day ${day} — ${section.name}` : `Day ${day} — approved work`);
    }
    // 0229 · nothing charged for the incurred part: the title stays and the
    // one line under it says so; its report, list and lines are not printed.
    if (section.kind === 'incurred' && ctx.no_incurred_charges) {
      out.push(NO_INCURRED_CHARGES_TEXT);
      continue;
    }
    if (section.narrative_reported) {
      out.push(
        '',
        ...wrap(
          section.kind === 'incurred'
            ? reportedSentence(section.narrative_reported) // L1 (Wave D): never "Tech reported that Tech found…"
            : section.narrative_reported,
          SUMMARY_WIDTH,
        ),
      );
    }
    // 2026-11-09 (Elise): the Incurred card's own list prints here.
    if (section.kind === 'incurred') pushScope(out, scopeRowsForClient(section.scope_lines));
    // 2026-12-17 (Elise) · the note, then the specs, come before the priced lines.
    pushNote(out, section.note_to_customer);
    pushSpecs(out, section.specs);
    if (section.lines.length > 0) out.push('');
    // 2026-11-10 (Elise) · incurred work is never split into days.
    out.push(...lineRows(section, false));
  }
  // 0229 · with only the uncharged incurred part there is no total to print.
  if (incurredLike.length > 0 && !(ctx.no_incurred_charges && !dayed)) {
    const incurredTotal = dayed
      ? round2(incurredLike.reduce((sum, s) => sum + s.subtotal, 0))
      : totals.incurred_subtotal;
    out.push('', ...amountRows('Total incurred', incurredTotal));
    // 2026-11-25 (UAT #27) · the incurred work prints its own sales tax in
    // dollars, as the builder's Incurred card and the printed quote do.
    if (yoda && totals.sales_tax_pct > 0) {
      const taxable = dayed
        ? round2(incurredLike.reduce((sum, s) => sum + taxableAmount(s.lines, totals.tax_basis), 0))
        : totals.incurred_taxable;
      out.push(
        ...amountRows(taxLabel, round2((taxable * totals.sales_tax_pct) / 100)),
      );
    }
  }
  // Under the Yoda rule an option's tax is on incurred + option; the incurred
  // share prints above, so each option prints its own share (its grand total
  // is unchanged).
  const incurredTax = yoda ? round2((totals.incurred_taxable * totals.sales_tax_pct) / 100) : 0;

  // ── Proposed options ──────────────────────────────────────────────────────

  // A lone option is the proposal, with no letter and no name (2026-10-22);
  // letters and names appear once the client has a choice. Blank scope lines
  // (the unfilled defaults) are never printed.
  const optionCount = pricedOptions.length;
  const named = (label: string) => optionDisplayLabel(label, optionCount);
  for (const section of pricedOptions) {
    const total = totals.option_totals.find((o) => o.section_id === section.id);
    out.push('', optionCount > 1 ? `PROPOSED — ${section.label.toUpperCase()}` : 'PROPOSED');
    if (section.name && optionCount > 1) out.push(...wrap(section.name, SUMMARY_WIDTH));
    // 2026-10-27 · the option has its own "Tech reported that…" line, worded
    // as the Incurred one is (L1: never "Tech reported that Tech found…").
    if (section.narrative_reported) {
      out.push('', ...wrap(reportedSentence(section.narrative_reported), SUMMARY_WIDTH));
    }

    pushScope(out, scopeRowsForClient(section.scope_lines));
    pushNote(out, section.note_to_customer);
    pushSpecs(out, section.specs);

    if (section.lines.length > 0) out.push('');
    out.push(...lineRows(section, true));
    // 2026-11-30 (Elise) · the totals keep the team's names: Total incurred,
    // Total additional, Grand total. The grand total prints once, at the end
    // (2026-12-17).
    out.push(
      '',
      ...amountRows(
        optionCount > 1 ? `Total additional — ${named(section.label)}` : 'Total additional',
        total ? total.total : 0,
      ),
    );
    if (yoda && total) {
      if (totals.sales_tax_pct > 0) {
        out.push(
          ...amountRows(taxLabel, round2(Math.max(0, total.tax - incurredTax))),
        );
      }
    }
  }

  // ── Totals ────────────────────────────────────────────────────────────────
  out.push('');
  if (yoda) {
    const priced = totals.option_totals.find((o) => o.section_id === totals.priced_section_id);
    out.push(
      ...amountRows(
        priced && optionCount > 1 ? `GRAND TOTAL — ${priced.label.toUpperCase()}` : 'GRAND TOTAL',
        totals.grand_total,
        '',
      ),
    );
    // With a choice of options, the price of choosing each of the others.
    for (const section of pricedOptions) {
      const other = totals.option_totals.find((o) => o.section_id === section.id);
      if (!other || other.section_id === priced?.section_id) continue;
      out.push(...amountRows(`GRAND TOTAL — ${section.label.toUpperCase()}`, other.grand_total, ''));
    }
    // No sales tax line here: each section prints its own above (2026-12-17).
  } else {
    out.push(...amountRows('GRAND TOTAL', totals.grand_total, ''));
  }
  // 2026-11-30 (Elise) · no line on where the total stands against the NTE:
  // the summary goes to the client, the NTE check is the builder's.

  // ── Note to customer ──────────────────────────────────────────────────────
  // Since 0146 each section prints its own note under it (above); a quote
  // from before that still holding a quote-wide note prints it here.
  pushNote(out, ctx.note_to_customer);

  return out.join('\n');
}

/** UAT #25 (Elise, 2026-11-16): a section's equipment & part specs print
    under its "Required is to:" list, before the priced lines, headed "Specs:". */
function pushSpecs(out: string[], specs: string | null | undefined): void {
  if (!specs || specs.trim() === '') return;
  out.push('', 'Specs:');
  for (const para of specs.trim().split(/\n+/)) out.push(...wrap(para, SUMMARY_WIDTH));
}

/** A note to the customer, paragraph by paragraph, after a blank line,
    headed "Note to customer:" like the specs (UAT, Elise 2026-11-25). The
    empty lines typed between paragraphs are kept (Elise, 2026-12-31). */
function pushNote(out: string[], note: string | null | undefined): void {
  if (!note || note.trim() === '') return;
  out.push('', 'Note to customer:');
  for (const para of note.trim().split('\n')) {
    if (para.trim() === '') out.push('');
    else out.push(...wrap(para, SUMMARY_WIDTH));
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 3 · PERMISSION GATES
// ═══════════════════════════════════════════════════════════════════════════

// Since 0015 WHO may do a thing comes from the permission tree — the role's
// grants plus the person's own overrides — so "this OM specifically may not
// build quotes" is expressible without inventing a role for one person. WHEN
// the work order lets them is `assertWoAllows` (allowedWoActions), checked by
// every write below.

export function canEditQuote(actor: ActingPrincipal): boolean {
  return permAllows(actor.perms, 'quotes', 'edit', actor.isSuperAdmin);
}

export function canCreateQuote(actor: ActingPrincipal): boolean {
  return permAllows(actor.perms, 'quotes', 'create', actor.isSuperAdmin);
}

export function canApproveQuote(actor: ActingPrincipal): boolean {
  return permAllows(actor.perms, 'quotes', 'approve', actor.isSuperAdmin);
}

/** D5 — whoever may approve a quote may record the client's answer; a
    dispatcher (any OM tier) may record an ON-SITE client approval while the
    WO sits in the Approval phase. The phase exception is a business rule tied
    to the lifecycle, not a grant, so it stays a role test — over D3's one
    list of dispatchers. */
export function canClientDecide(actor: ActingPrincipal, snap: WoStatusSnapshot | null): boolean {
  if (canApproveQuote(actor)) return true;
  // 2026-10-27 (Elise): OA and up record the client's approval at any time.
  if (QUOTE_CLIENT_DECISION_ROLES.includes(actor.role ?? '')) return true;
  return isDispatcherRole(actor.role) && snap?.phase === 'Approval';
}

/** 403 FORBIDDEN — the actor exists, the route exists, the grant is missing. */
export function assertCanEdit(actor: ActingPrincipal): void {
  if (!canEditQuote(actor)) {
    throw forbidden('You cannot build or edit quotes', {
      actor: actor.name,
      role: actor.roleLabel ?? actor.role,
      required_permission: 'quotes:edit',
    });
  }
}

export function assertCanCreate(actor: ActingPrincipal): void {
  if (!canCreateQuote(actor)) {
    throw forbidden('You cannot create quotes', {
      actor: actor.name,
      role: actor.roleLabel ?? actor.role,
      required_permission: 'quotes:create',
    });
  }
}

/** 2026-12-10 (Elise) · Send to client is the OP Admin's alone (a super
    admin always): managers mark the quote as correct, OA sends it. */
export function canSendQuote(actor: ActingPrincipal): boolean {
  return maySendQuote(actor.role, actor.isSuperAdmin);
}

export function assertCanSend(actor: ActingPrincipal): void {
  if (!canSendQuote(actor)) {
    throw forbidden(QUOTE_SEND_ONLY_OA_TEXT, {
      code: 'QUOTE_SEND_ONLY_OA',
      actor: actor.name,
      role: actor.roleLabel ?? actor.role,
    });
  }
}

export function assertCanApprove(actor: ActingPrincipal): void {
  if (!canApproveQuote(actor)) {
    throw forbidden('You cannot approve or send quotes', {
      actor: actor.name,
      role: actor.roleLabel ?? actor.role,
      required_permission: 'quotes:approve',
    });
  }
}

export function assertCanClientDecide(actor: ActingPrincipal, snap: WoStatusSnapshot): void {
  if (!canClientDecide(actor, snap)) {
    throw forbidden(
      'Recording the client decision needs quotes:approve or the OA role (or a dispatcher while the work order is awaiting approval)',
      { actor: actor.name, role: actor.roleLabel ?? actor.role, required_permission: 'quotes:approve', phase: snap.phase },
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 4 · READ
// ═══════════════════════════════════════════════════════════════════════════

interface QuoteRow {
  id: string;
  task_id: string;
  status: QuoteStatus;
  rev: number | string;
  sales_tax_pct: number | null;
  /** 0255 · somebody set the % (0 included). */
  sales_tax_set: boolean;
  /** 0245 · as it stands (quoteTaxBasisSql). */
  tax_basis: QuoteTaxBasis;
  total_rule: QuoteTotalRule;
  bill_to: string | null;
  is_cost_tbd: boolean;
  no_incurred_charges: boolean;
  total_cost: number | null;
  specs: string | null;
  note_to_customer: string | null;
  summary_pinned: string | null;
  sent_at: string | null;
  approved_section_id: string | null;
  client_decided_at: string | null;
  client_decision_note: string | null;
  client_approved_on_site: boolean;
  created_at: string;
  updated_at: string;
  created_by_id: string | null;
  created_by_name: string | null;
  created_by_kind: 'human' | 'service' | null;
  approved_by_id: string | null;
  approved_by_name: string | null;
  approved_by_kind: 'human' | 'service' | null;
  sent_by_id: string | null;
  sent_by_name: string | null;
  sent_by_kind: 'human' | 'service' | null;
  cd_by_id: string | null;
  cd_by_name: string | null;
  cd_by_kind: 'human' | 'service' | null;
  client_decline_kind: QuoteDeclineKind | null;
  /** 0197 · as stored; the payload carries the effective one. */
  correction_path: QuotePath | null;
  /** 0268 · what the client's document is called (quoteDocument.ts). */
  doc_kind: QuoteDocKind | null;
  doc_number: number | null;
  proposals_sent: number;
  increases_sent: number;
  /** A technician is on site now. */
  wo_on_site: boolean;
  /** Elise, 2026-12-14 · a BFI job (isBfiJob, read in SQL): Bill For Incurred
      ticked, or the work order in BFI, or in Dispatcher Completed from BFI. */
  wo_bfi: boolean | null;
  wo_number: string;
  client: string | null;
  city: string | null;
  state: string | null;
  trade: string | null;
  billing_entity: string | null;
  ext_name: string | null;
  title: string | null;
  nte: number | null;
  store: string | null;
  wo_due: string | null;
  wo_cost: string | null;
  wo_emergency: boolean | null;
  wo_escalated: boolean | null;
  wo_op_admin: string | null;
  /** 0048 · the document fields. */
  number: string | null;
  document_type: string;
  currency: string;
  ship_to: string | null;
  contract_id: string | null;
  contract_name: string | null;
  ot_multiplier: number | null;
  /** 0083 (D2): who sent it for approval (else who created it) — the one
      person who may not approve or send it. */
  maker_id: string | null;
  maker_name: string | null;
}

/** The quote SELECT without a WHERE — every reader adds its own through
    quoteSql, never by editing this text (UAT review: a string replace on the
    SQL breaks silently the day the text it looks for moves). */
export const QUOTE_BASE_SQL = `
  SELECT q.id::text                       AS id,
         q.task_id::text                  AS task_id,
         q.status, q.rev,
         q.sales_tax_pct::float8          AS sales_tax_pct,
         q.sales_tax_set,
         ${quoteTaxBasisSql('q', 't')} AS tax_basis,
         q.total_rule, q.bill_to, q.is_cost_tbd, q.no_incurred_charges,
         q.total_cost::float8             AS total_cost,
         q.specs, q.note_to_customer, q.summary_pinned,
         q.approved_section_id::text      AS approved_section_id,
         q.client_decision_note, q.client_approved_on_site,
         q.client_decline_kind, q.correction_path,
         q.doc_kind, q.doc_number, q.proposals_sent, q.increases_sent,
         (os.id IS NOT NULL
           OR EXISTS (SELECT 1 FROM (VALUES (t.id)) k(task_id)
                        JOIN wo_visit v ON v.task_id = k.task_id
                         AND v.checked_in_at IS NOT NULL AND v.checked_out_at IS NULL)) AS wo_on_site,
         ${bfiJobSql('t')} AS wo_bfi,
         q.number, q.document_type, q.currency, q.ship_to,
         q.contract_id::text              AS contract_id,
         c.name                           AS contract_name,
         q.ot_multiplier::float8          AS ot_multiplier,
         COALESCE(q.submitted_by, q.created_by)::text AS maker_id,
         mb.display_name                  AS maker_name,
         ${ISO('q.sent_at')}              AS sent_at,
         ${ISO('q.client_decided_at')}    AS client_decided_at,
         ${ISO('q.created_at')}           AS created_at,
         ${ISO('q.updated_at')}           AS updated_at,
         cb.id::text AS created_by_id,  cb.display_name AS created_by_name,  cb.kind::text AS created_by_kind,
         ab.id::text AS approved_by_id, ab.display_name AS approved_by_name, ab.kind::text AS approved_by_kind,
         sb.id::text AS sent_by_id,     sb.display_name AS sent_by_name,     sb.kind::text AS sent_by_kind,
         cd.id::text AS cd_by_id,       cd.display_name AS cd_by_name,       cd.kind::text AS cd_by_kind,
         t.wo_number, t.client, t.city, t.state, t.trade, t.billing_entity, t.ext_name, t.title,
         t.nte::float8                    AS nte,
         t.fields ->> 'Store'             AS store,
         t.fields ->> 'Due Date'          AS wo_due,
         t.fields ->> '34. Cost'          AS wo_cost,
         COALESCE(t.fields->'Emergency' = 'true'::jsonb, false) AS wo_emergency,
         COALESCE(t.fields->'Escalated' = 'true'::jsonb, false) AS wo_escalated,
         t.fields->>'OP Admin' AS wo_op_admin
    FROM quote q
    JOIN task t ON t.id = q.task_id
    LEFT JOIN status os ON os.id = t.status_id AND os.name IN ('On Site (Assessment)', 'On Site (Job)')
    LEFT JOIN contract c ON c.id = q.contract_id
    LEFT JOIN principal cd ON cd.id = q.client_decided_by
    LEFT JOIN principal cb ON cb.id = q.created_by
    LEFT JOIN principal ab ON ab.id = q.approved_by
    LEFT JOIN principal sb ON sb.id = q.sent_by
    LEFT JOIN principal mb ON mb.id = COALESCE(q.submitted_by, q.created_by)
`;

/** QUOTE_BASE_SQL + `WHERE <where>` + an optional tail (ORDER BY / LIMIT).
    `where` is SQL the caller wrote with `$n` placeholders — values always
    travel as parameters. */
export function quoteSql(where: string, tail = ''): string {
  return `${QUOTE_BASE_SQL}   WHERE ${where}${tail ? `\n   ${tail}` : ''}\n`;
}

/** One work order's quote. */
const QUOTE_BY_TASK_SQL = quoteSql('q.task_id = $1', 'LIMIT 1');
/** The statuses a quote's price binds in (the NTE meter, the over-quote hold). */
const BINDABLE_STATUS_SQL = "q.status IN ('approved','sent','client_approved')";

interface SectionRow {
  id: string;
  kind: 'incurred' | 'option';
  name: string | null;
  narrative_reported: string | null;
  scope_lines: unknown;
  specs: string | null;
  note_to_customer: string | null;
  day_notes: unknown;
  include_in_summary: boolean;
  position: number | string;
  round: number | string;
  locked: boolean;
  approved_at: string | null;
  approved_by_id: string | null;
  approved_by_name: string | null;
  approved_by_kind: 'human' | 'service' | null;
  rejection_note: string | null;
}

interface LineRow {
  id: string;
  section_id: string;
  line_type: QuoteLine['line_type'];
  description: string;
  qty: number | null;
  rate: number | null;
  day_value: string | null;
  day: number | string | null;
  ot: boolean;
  uom: string | null;
  tax_pct: number | null;
  markup_pct: number | null;
  position: number | string;
}

const LINE_COLUMNS = `l.id::text AS id, l.section_id::text AS section_id, l.line_type, l.description,
            l.qty::float8 AS qty, l.rate::float8 AS rate, l.day_value, l.day, l.ot,
            l.uom, l.tax_pct::float8 AS tax_pct, l.markup_pct::float8 AS markup_pct, l.position`;

/** The multiplier a quote prices overtime with: its own (snapshotted from the
    contract at creation), else the house default. */
function multOf(q: { ot_multiplier: number | null }): number {
  return q.ot_multiplier !== null && Number(q.ot_multiplier) > 0 ? Number(q.ot_multiplier) : OT_MULTIPLIER;
}

function actorOf(
  id: string | null,
  name: string | null,
  kind: 'human' | 'service' | null,
): ActivityActor | null {
  return id === null ? null : { id, display_name: name ?? '', kind: kind ?? 'human' };
}

/** 'A', 'B', … 'Z', then 'AA' — derived from the option's ordinal, never stored. */
function optionLetter(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/** A blank text box saves as NULL (0146's per-section specs / note). */
function blankToNull(v: string | null | undefined): string | null {
  return v == null || v.trim() === '' ? null : v;
}

function toStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (typeof v === 'string') {
    try {
      const parsed: unknown = JSON.parse(v);
      return Array.isArray(parsed) ? parsed.map((x) => String(x)) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Live sections + their lines: incurred first, then options by round and
 * position. Soft-deleted sections (declined siblings) are omitted. Option
 * letters restart per round so "Option A" in round 2 is round 2's first option.
 */
async function loadSections(quoteId: string, otMultiplier: number = OT_MULTIPLIER): Promise<QuoteSection[]> {
  const many = await loadSectionsFor([quoteId], new Map([[quoteId, otMultiplier]]));
  return many.get(quoteId) ?? [];
}

/** UAT T5 · the same read for several quotes at once — two queries, however
    many quotes — so a queue can price every row's quote without a round trip
    per row. Keyed by quote id; a quote with no live section maps to []. */
async function loadSectionsFor(
  quoteIds: readonly string[],
  multByQuote: Map<string, number>,
): Promise<Map<string, QuoteSection[]>> {
  const out = new Map<string, QuoteSection[]>();
  if (quoteIds.length === 0) return out;
  const secRes = await query<SectionRow & { quote_id: string }>(
    `SELECT s.quote_id::text AS quote_id, s.id::text AS id, s.kind, s.name, s.narrative_reported, s.scope_lines,
            s.specs, s.note_to_customer, s.day_notes, s.include_in_summary, s.position, s.round, s.locked, s.rejection_note,
            ${ISO('s.approved_at')} AS approved_at,
            ab.id::text AS approved_by_id, ab.display_name AS approved_by_name, ab.kind::text AS approved_by_kind
       FROM quote_section s
       LEFT JOIN principal ab ON ab.id = s.approved_by
      WHERE s.quote_id = ANY($1::uuid[]) AND s.deleted_at IS NULL
      ORDER BY CASE s.kind WHEN 'incurred' THEN 0 ELSE 1 END, s.round ASC, s.position ASC, s.id ASC`,
    [quoteIds],
  );
  const lineRes = await query<LineRow & { quote_id: string }>(
    `SELECT s.quote_id::text AS quote_id, ${LINE_COLUMNS}
       FROM quote_line l
       JOIN quote_section s ON s.id = l.section_id
      WHERE s.quote_id = ANY($1::uuid[]) AND s.deleted_at IS NULL
      ORDER BY l.position ASC, l.id ASC`,
    [quoteIds],
  );

  const linesBySection = new Map<string, QuoteLine[]>();
  for (const l of lineRes.rows) {
    const otMultiplier = multByQuote.get(l.quote_id) ?? OT_MULTIPLIER;
    const math: TotalsLineInput = {
      qty: Number(l.qty ?? 0),
      rate: Number(l.rate ?? 0),
      ot: lineBillsOt(l),
      line_type: l.line_type,
      tax_pct: Number(l.tax_pct ?? 0),
      markup_pct: Number(l.markup_pct ?? 0),
    };
    const line: QuoteLine = {
      id: l.id,
      line_type: l.line_type,
      description: l.description,
      qty: math.qty,
      rate: math.rate,
      day_value: l.day_value,
      day: l.day === null || l.day === undefined ? null : Number(l.day),
      ot: math.ot,
      uom: l.uom,
      tax_pct: math.tax_pct ?? 0,
      markup_pct: math.markup_pct ?? 0,
      position: Number(l.position),
      amount: computeLineAmount(math, otMultiplier),
      tax: computeLineTax(math, otMultiplier),
    };
    const bucket = linesBySection.get(l.section_id);
    if (bucket) bucket.push(line);
    else linesBySection.set(l.section_id, [line]);
  }

  // Option letters restart per quote and per round.
  const optionIndex = new Map<string, number>();
  for (const id of quoteIds) out.set(id, []);
  for (const s of secRes.rows) {
    const lines = linesBySection.get(s.id) ?? [];
    const round = Number(s.round ?? 1);
    let label = 'Incurred';
    if (s.kind === 'option') {
      const k = `${s.quote_id}:${round}`;
      const idx = optionIndex.get(k) ?? 0;
      optionIndex.set(k, idx + 1);
      label = `Option ${optionLetter(idx)}`;
    }
    out.get(s.quote_id)!.push({
      id: s.id,
      kind: s.kind,
      label,
      name: s.name,
      narrative_reported: s.narrative_reported,
      scope_lines: toStringArray(s.scope_lines),
      specs: s.specs,
      note_to_customer: s.note_to_customer,
      day_notes: toStringArray(s.day_notes),
      include_in_summary: s.include_in_summary === true,
      position: Number(s.position),
      round,
      locked: s.locked === true,
      approved_at: s.approved_at,
      approved_by: actorOf(s.approved_by_id, s.approved_by_name, s.approved_by_kind),
      rejection_note: s.rejection_note,
      lines,
      subtotal: Math.round(lines.reduce((sum, l) => sum + l.amount, 0) * 100) / 100,
    });
  }
  return out;
}

/** The round being built / decided = the highest live round (1 when none). */
function currentRoundOf(sections: QuoteSection[]): number {
  return sections.reduce((max, s) => Math.max(max, s.round), 1);
}

/**
 * Sections as computeQuoteTotals wants them: an option approved in an EARLIER
 * round prices as incurred (Yoda IsIncurred = 1 on approval); only the current
 * round's options are priced as options.
 */
function totalsSections(sections: QuoteSection[], currentRound: number): TotalsSectionInput[] {
  return sections
    .filter((s) => s.kind === 'incurred' || s.round === currentRound || s.approved_at !== null)
    .map((s) => ({
      id: s.id,
      kind: s.kind,
      label: s.label,
      name: s.name,
      include_in_summary: s.include_in_summary,
      lines: s.lines,
      priced_as: s.kind === 'option' && s.round < currentRound && s.approved_at !== null ? 'incurred' : s.kind,
    }));
}

/** 2026-12-03 · how this quote is corrected, as it stands (quotePath.ts). */
function livePath(q: QuoteRow, totals: QuoteTotals): QuotePath {
  // 0213 (Elise, 2026-12-07): a BFI quote never goes back to the client, so it
  // is corrected like one under the NTE — Approvals › Quote check — whatever
  // its amount, and Mark as correct is its last step.
  if (q.client_decline_kind === 'bfi') return 'unte';
  // Elise, 2026-12-14 · the same for every BFI job — the box ticked or the
  // work order put in BFI by hand, even after its quote went to the client.
  if (q.wo_bfi === true) return 'unte';
  return quotePathFor(quoteTotalForNte(totals), moneyNum(q.nte), q.wo_on_site === true);
}

/** The path a quote is shown with (effectiveQuotePath); a BFI job's is always
    unte until the client has decided — it waits for the manager, not the
    client (Elise, 2026-12-14). */
function shownPath(q: QuoteRow, totals: QuoteTotals): QuotePath {
  if (q.wo_bfi === true && q.status !== 'client_approved' && q.status !== 'client_declined') return 'unte';
  return effectiveQuotePath(q.status, q.correction_path, livePath(q, totals));
}

/** 0268 · the client document's name: the send the quote stands on, else the
    one its next send will take. */
function documentOf(q: QuoteRow, totals: QuoteTotals): QuoteDocumentRef {
  if (q.doc_number !== null && q.doc_kind !== null) return { kind: q.doc_kind, number: Number(q.doc_number) };
  const kind = quoteDocKind(q.status === 'draft', q.doc_kind, livePath(q, totals));
  return { kind, number: Number(kind === 'increase' ? q.increases_sent : q.proposals_sent) + 1 };
}

function totalsFor(q: QuoteRow, sections: QuoteSection[]): QuoteTotals {
  return computeQuoteTotals({
    sections: totalsSections(sections, currentRoundOf(sections)),
    sales_tax_pct: Number(q.sales_tax_pct ?? 0),
    total_rule: q.total_rule ?? 'incurred_plus_option',
    approved_section_id: q.approved_section_id,
    total_cost: q.is_cost_tbd ? null : q.total_cost === null ? null : Number(q.total_cost),
    nte: q.nte === null ? null : Number(q.nte),
    ot_multiplier: multOf(q),
    tax_applies: quoteCarriesTax(q.billing_entity, q.tax_basis),
    tax_basis: q.tax_basis,
  });
}

/** A section a draft cannot change: locked, or the Incurred part / an approved
    option once a later round is open. */
function sectionHeld(s: QuoteSection, _i: number, all: QuoteSection[]): boolean {
  return s.locked || s.approved_at !== null || (s.kind === 'incurred' && currentRoundOf(all) > 1);
}

function permissionsFor(
  actor: ActingPrincipal,
  snap: WoStatusSnapshot | null,
  q: { maker_id: string | null; nte: number | null; status: QuoteStatus; wo_bfi?: boolean | null },
  grandTotal: number,
  sendLimit: number | null = null,
  heldSections = false,
): QuotePermissions {
  return {
    can_edit: canEditQuote(actor),
    can_approve: canApproveQuote(actor),
    can_client_decide: canClientDecide(actor, snap),
    // 2026-10-27 (Elise): quotes have no maker ≠ checker any more — one
    // dispatcher, then one manager, then the client. Kept on the payload,
    // always false, so an older screen draws nothing locked.
    self_approval: false,
    over_nte: quoteOverNte(grandTotal, q.nte),
    // 0092 · the builder draws Submit's label from this, and locks it for a
    // dispatcher while a manager has the quote for correction.
    submit_target:
      q.status === 'draft' || q.status === 'pending_correction'
        ? quoteSubmitTarget(actor.role, q.status)
        : null,
    // 2026-11-10 (Elise) · whoever submitted it may take it back to edit
    // while it still waits for correction or approval.
    // Elise, 2026-12-14 · on a BFI job any dispatcher takes it back, also once
    // corrected or sent, to edit it and submit it for correction again.
    can_retract: q.wo_bfi === true
      ? QUOTE_BFI_RETRACTABLE_FROM.includes(q.status) && canEditQuote(actor)
      : QUOTE_RETRACTABLE_FROM.includes(q.status) && canEditQuote(actor)
        && (q.maker_id === actor.id || actor.isSuperAdmin),
    // 2026-11-16 (Elise) · an ATL sends up to their limit; above it they
    // submit for approval and a Team Lead sends.
    send_limit: sendLimit,
    over_send_limit: quoteOverSendLimit(grandTotal, sendLimit),
    card_rates_locked: cardRatesLockedFor(actor.role, actor.isSuperAdmin),
    can_send: canSendQuote(actor),
    can_unlock: (QUOTE_UNLOCKABLE_STATUSES.includes(q.status) || (q.status === 'draft' && heldSections)) && mayUnlockQuote(actor.role, actor.isSuperAdmin),
  };
}

/** 2026-11-16 (Elise) · this person's sending limit (`quoteSendLimitFor`):
    their own figure from Admin › Users, else their role's default, else none. */
async function actorQuoteSendLimit(actor: ActingPrincipal): Promise<number | null> {
  if (actor.isSuperAdmin) return null;
  const res = await query<{ quote_send_limit: string | null }>(
    `SELECT quote_send_limit FROM principal WHERE id = $1`,
    [actor.id],
  );
  const raw = res.rows[0]?.quote_send_limit;
  return quoteSendLimitFor(actor.role, raw === null || raw === undefined ? null : Number(raw), actor.isSuperAdmin);
}

/** 2026-11-16 (Elise) · Approve and Send refuse a quote whose dearest option
    is above the person's sending limit (403 QUOTE_SEND_LIMIT). */
async function assertWithinSendLimit(taskId: string, actor: ActingPrincipal): Promise<void> {
  const limit = await actorQuoteSendLimit(actor);
  if (limit === null) return;
  const q = await getQuote(taskId, actor);
  if (!q) return;
  const total = quoteTotalForNte(q.totals);
  if (quoteOverSendLimit(total, limit)) {
    throw forbidden(quoteSendLimitSentence(total, limit), { code: QUOTE_SEND_LIMIT_CODE, limit, total });
  }
}

/** The full quote payload for a work order, or null when none exists. */
export async function getQuote(taskId: string, actor: ActingPrincipal): Promise<Quote | null> {
  const res = await query<QuoteRow>(QUOTE_BY_TASK_SQL, [taskId]);
  if (res.rows.length === 0) return null;
  const q = res.rows[0];

  // 0048 · the multiplier the quote was priced with. A quote raised before
  // the contract existed (ot_multiplier NULL) keeps computing what it did.
  // M30 (Wave D): the rates shown are the SNAPSHOTTED card's (quote.contract_id),
  // as they stood when the work order was received — never today's pick.
  const match = await contractForTask(taskId, { contractId: q.contract_id });
  const otMultiplier =
    q.ot_multiplier !== null && q.ot_multiplier > 0
      ? Number(q.ot_multiplier)
      : match?.rates.ot_multiplier ?? OT_MULTIPLIER;
  const rates: QuoteRates = {
    ot_multiplier: otMultiplier,
    standard: match?.rates.standard ?? null,
    overtime: match?.rates.overtime ?? null,
    trip_charge: match?.rates.trip_charge ?? null,
    markup_pct: match?.rates.markup_pct ?? null,
    contract: q.contract_id
      ? { id: q.contract_id, name: q.contract_name ?? 'Contract' }
      : match
        ? { id: match.contract.id, name: match.contract.name }
        : null,
  };

  const taxApplies = quoteCarriesTax(q.billing_entity, q.tax_basis);
  // 2026-11-04 · a quote that carries no tax shows no per-line tax either
  // (the printed Tax column reads line.tax).
  const loaded = await loadSections(q.id, otMultiplier);
  // … and under the material rule no line but a Material one shows any.
  const sections = loaded.map((s) => ({
    ...s,
    lines: s.lines.map((l) => (taxApplies && lineIsTaxed(l.line_type, q.tax_basis) ? l : { ...l, tax: 0 })),
  }));
  const totals = totalsFor({ ...q, ot_multiplier: otMultiplier }, sections);
  const snap = await woStatusSnapshot(taskId);
  const laborRate = await findLaborRate(q.billing_entity, q.client, q.trade);
  const nteOverride = await openNteOverride(taskId);
  // 0109: options a BFI decline took off that Restore removed options can bring back.
  const bfiRemoved = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM quote_section
      WHERE quote_id = $1 AND bfi_removed_at IS NOT NULL AND deleted_at IS NOT NULL`,
    [q.id],
  );

  const summary: QuoteSummary = {
    auto: buildAutoSummary(
      {
        client: q.client,
        store: q.store,
        city: q.city,
        state: q.state,
        ext_name: q.ext_name,
        trade: q.trade,
        title: q.title,
        note_to_customer: q.note_to_customer,
        no_incurred_charges: q.no_incurred_charges === true,
      },
      sections,
      totals,
    ),
    pinned: q.summary_pinned,
  };

  return {
    id: q.id,
    task_id: q.task_id,
    wo_number: q.wo_number,
    number: q.number,
    document_type: (q.document_type || 'quote') as QuoteDocumentType,
    document: documentOf(q, totals),
    currency: q.currency || 'USD',
    ship_to: q.ship_to,
    rates,
    status: q.status,
    correction_path: shownPath(q, totals),
    bfi_job: q.wo_bfi === true,
    on_site: q.wo_on_site === true,
    rev: Number(q.rev),
    current_round: currentRoundOf(sections),
    total_rule: q.total_rule ?? 'incurred_plus_option',
    sales_tax_pct: Number(q.sales_tax_pct ?? 0),
    sales_tax_set: q.sales_tax_set === true,
    tax_applies: taxApplies,
    tax_basis: q.tax_basis,
    bill_to: q.bill_to,
    is_cost_tbd: q.is_cost_tbd === true,
    no_incurred_charges: q.no_incurred_charges === true,
    specs: q.specs,
    note_to_customer: q.note_to_customer,
    created_by: actorOf(q.created_by_id, q.created_by_name, q.created_by_kind),
    approved_by: actorOf(q.approved_by_id, q.approved_by_name, q.approved_by_kind),
    sent_by: actorOf(q.sent_by_id, q.sent_by_name, q.sent_by_kind),
    sent_at: q.sent_at,
    approved_section_id: q.approved_section_id,
    client_decided_at: q.client_decided_at,
    client_decided_by: actorOf(q.cd_by_id, q.cd_by_name, q.cd_by_kind),
    client_decision_note: q.client_decision_note,
    client_approved_on_site: q.client_approved_on_site === true,
    client_decline_kind: q.client_decline_kind ?? null,
    bfi_removed_options: bfiRemoved.rows[0]?.n ?? 0,
    created_at: q.created_at,
    updated_at: q.updated_at,
    sections,
    totals,
    summary,
    permissions: permissionsFor(actor, snap, q, quoteTotalForNte(totals), await actorQuoteSendLimit(actor), sections.some(sectionHeld)),
    nte_override_open: nteOverride !== null,
    wo_actions: quoteActionsFor(snap.actions, mayUnlockQuote(actor.role, actor.isSuperAdmin)),
    labor_rate: laborRate,
    rate_change_request: await (await import('./quoteRateChange.js')).openRateChange(taskId),
  };
}

// ── Quote history (Elise, 2026-11-19) ───────────────────────────────────────
//
// Every saved version of the work order's quote, newest first, rebuilt as a
// Quote so the client document draws it as it stood. Two stores, nothing new
// written: the activity row of each move out of draft (submit, submit for
// correction, approve, send) carries snapshotQuote under after.quote since
// 2026-11-16, and quote_revision_snapshot holds the quote as it stood at a
// send and at each client decision since 0076 (a `sent` row is skipped when
// the activity log already holds that send). Read-only.

const HISTORY_ACTIONS: Record<string, QuoteHistoryEvent> = {
  quote_submitted_for_correction: 'submitted_for_correction',
  quote_submitted: 'submitted',
  quote_approved: 'approved',
  quote_sent: 'sent',
};
const REVISION_EVENTS: Record<string, QuoteHistoryEvent> = {
  sent: 'sent',
  client_approved: 'client_approved',
  client_declined: 'client_declined',
};
/** 0268 · what each version was, for its document's name. */
const DOC_STEP: Record<QuoteHistoryEvent, QuoteDocStep['event']> = {
  submitted_for_correction: 'submitted',
  submitted: 'submitted',
  approved: 'approved',
  sent: 'sent',
  client_approved: 'decided',
  client_declined: 'decided',
};

type SnapLine = { line_type?: QuoteLineType; description?: string; qty?: number; rate?: number; day?: number | null; ot?: boolean; uom?: string | null; tax_pct?: number; markup_pct?: number };
type SnapSection = {
  kind?: 'incurred' | 'option'; round?: number; locked?: boolean; approved_at?: string | null; rejection_note?: string | null;
  name?: string | null; narrative_reported?: string | null; scope_lines?: unknown; specs?: string | null; note_to_customer?: string | null; day_notes?: unknown;
  include_in_summary?: boolean; lines?: SnapLine[];
};

/** An activity-log snapshot (snapshotQuote's shape) back into priced sections. */
function sectionsFromSnapshot(entryId: string, snap: Record<string, unknown>, taxApplies: boolean, basis: QuoteTaxBasis): QuoteSection[] {
  const mult = Number(snap.ot_multiplier ?? OT_MULTIPLIER) || OT_MULTIPLIER;
  const raw = Array.isArray(snap.sections) ? (snap.sections as SnapSection[]) : [];
  const letters = new Map<number, number>();
  return raw.map((s, i) => {
    const round = Number(s.round ?? 1);
    let label = 'Incurred';
    if (s.kind === 'option') {
      const idx = letters.get(round) ?? 0;
      letters.set(round, idx + 1);
      label = `Option ${optionLetter(idx)}`;
    }
    const lines: QuoteLine[] = (Array.isArray(s.lines) ? s.lines : []).map((l, j) => {
      const math: TotalsLineInput = {
        qty: Number(l.qty ?? 0),
        rate: Number(l.rate ?? 0),
        ot: l.ot === true,
        line_type: (l.line_type ?? 'labor') as QuoteLineType,
        tax_pct: Number(l.tax_pct ?? 0),
        markup_pct: Number(l.markup_pct ?? 0),
      };
      return {
        id: `${entryId}-s${i}-l${j}`,
        line_type: math.line_type,
        description: l.description ?? '',
        qty: math.qty,
        rate: math.rate,
        day_value: null,
        day: l.day == null ? null : Number(l.day),
        ot: math.ot,
        uom: l.uom ?? null,
        tax_pct: math.tax_pct ?? 0,
        markup_pct: math.markup_pct ?? 0,
        position: j,
        amount: computeLineAmount(math, mult),
        tax: taxApplies && lineIsTaxed(math.line_type, basis) ? computeLineTax(math, mult) : 0,
      } as QuoteLine;
    });
    return {
      id: `${entryId}-s${i}`,
      kind: s.kind === 'option' ? 'option' : 'incurred',
      label,
      name: s.name ?? null,
      narrative_reported: s.narrative_reported ?? null,
      scope_lines: toStringArray(s.scope_lines),
      specs: s.specs ?? null,
      note_to_customer: s.note_to_customer ?? null,
      day_notes: toStringArray(s.day_notes),
      include_in_summary: s.include_in_summary === true,
      position: i,
      round,
      locked: s.locked === true,
      approved_at: s.approved_at ?? null,
      approved_by: null,
      rejection_note: s.rejection_note ?? null,
      lines,
      subtotal: Math.round(lines.reduce((sum, l) => sum + l.amount, 0) * 100) / 100,
    } as QuoteSection;
  });
}

function documentRefOf(v: unknown): QuoteDocumentRef | null {
  const d = v as Partial<QuoteDocumentRef> | null | undefined;
  return d && (d.kind === 'proposal' || d.kind === 'increase') && Number.isInteger(d.number) ? { kind: d.kind, number: d.number! } : null;
}

export async function getQuoteHistory(taskId: string, actor: ActingPrincipal): Promise<QuoteHistoryEntry[]> {
  const current = await getQuote(taskId, actor);
  if (!current) return [];
  const acts = await query<{ id: string; action: string; at: string; after: Record<string, unknown>; by: string | null; on_site: boolean }>(
    `SELECT a.id::text AS id, a.action, ${ISO('a.created_at')} AS at, a.after, p.display_name AS by,
            (a.created_at >= '2026-12-03'
             AND EXISTS (SELECT 1 FROM wo_visit v
                          WHERE v.task_id::text = a.entity_id AND v.checked_in_at <= a.created_at
                            AND (v.checked_out_at IS NULL OR v.checked_out_at > a.created_at))) AS on_site
       FROM activity_log a
       LEFT JOIN principal p ON p.id = a.actor_principal_id
      WHERE a.entity_type = 'task' AND a.entity_id = $1
        AND a.action = ANY($2::text[])
        AND a.after ? 'quote'
        AND a.after->>'quote_id' = $3
      ORDER BY a.created_at, a.id`,
    [taskId, Object.keys(HISTORY_ACTIONS), current.id],
  );
  const revs = await query<{ id: string; status: string; rev: number; at: string; snapshot: Record<string, unknown>; by: string | null }>(
    `SELECT r.id::text AS id, r.status, r.rev, ${ISO('r.created_at')} AS at, r.snapshot, p.display_name AS by
       FROM quote_revision_snapshot r
       LEFT JOIN principal p ON p.id = r.created_by
      WHERE r.quote_id = $1
      ORDER BY r.created_at`,
    [current.id],
  );

  const out: QuoteHistoryEntry[] = [];
  // 0268 · versions kept before the document's name was: named by their order.
  const onSiteAt = new Map(acts.rows.map((a) => [`a:${a.id}`, a.on_site]));
  const named = new Set<string>();
  for (const a of acts.rows) {
    const snap = (a.after?.quote ?? null) as Record<string, unknown> | null;
    if (!snap) continue;
    const entryId = `a:${a.id}`;
    const doc = documentRefOf(snap.document);
    if (doc) named.add(entryId);
    // A version from before 2026-12-16 was taxed on every line.
    const basis: QuoteTaxBasis = snap.tax_basis === 'material' || snap.tax_basis === 'none' ? snap.tax_basis : 'all';
    const sections = sectionsFromSnapshot(entryId, snap, current.tax_applies && basis !== 'none', basis);
    const mult = Number(snap.ot_multiplier ?? OT_MULTIPLIER) || OT_MULTIPLIER;
    const salesTax = Number(snap.sales_tax_pct ?? 0);
    const rule = (snap.total_rule as QuoteTotalRule | undefined) ?? 'incurred_plus_option';
    const totals = computeQuoteTotals({
      sections: totalsSections(sections, currentRoundOf(sections)),
      sales_tax_pct: salesTax,
      total_rule: rule,
      approved_section_id: null,
      total_cost: snap.is_cost_tbd === true || snap.total_cost == null ? null : Number(snap.total_cost),
      nte: null,
      ot_multiplier: mult,
      tax_applies: current.tax_applies && basis !== 'none',
      tax_basis: basis,
    });
    out.push({
      id: entryId,
      at: a.at,
      event: HISTORY_ACTIONS[a.action],
      by: a.by,
      grand_total: totals.grand_total,
      quote: {
        ...current,
        number: (snap.number as string | null | undefined) ?? current.number,
        document_type: (snap.document_type as QuoteDocumentType | undefined) ?? current.document_type,
        document: doc ?? current.document,
        bill_to: (snap.bill_to as string | null | undefined) ?? null,
        ship_to: (snap.ship_to as string | null | undefined) ?? null,
        specs: (snap.specs as string | null | undefined) ?? null,
        note_to_customer: (snap.note_to_customer as string | null | undefined) ?? null,
        no_incurred_charges: snap.no_incurred_charges === true,
        sales_tax_pct: salesTax,
        tax_basis: basis,
        total_rule: rule,
        status: (a.after?.status as QuoteStatus | undefined) ?? current.status,
        current_round: currentRoundOf(sections),
        approved_section_id: null,
        sections,
        totals,
        // The document's Date: the day of this version.
        sent_at: a.at,
        updated_at: a.at,
      },
    });
  }

  const sendTimes = out.filter((e) => e.event === 'sent').map((e) => Date.parse(e.at));
  for (const r of revs.rows) {
    const event = REVISION_EVENTS[r.status];
    if (!event) continue;
    const t = Date.parse(r.at);
    if (event === 'sent' && sendTimes.some((x) => Math.abs(x - t) < 120_000)) continue;
    const snap = r.snapshot ?? {};
    const sections = (Array.isArray(snap.sections) ? (snap.sections as QuoteSection[]) : []).map((s) => ({
      ...s,
      scope_lines: toStringArray(s.scope_lines),
      specs: s.specs ?? null,
      note_to_customer: s.note_to_customer ?? null,
      day_notes: toStringArray(s.day_notes),
      lines: (s.lines ?? []).map((l) => (current.tax_applies ? l : { ...l, tax: 0 })),
    }));
    const totals = (snap.totals as QuoteTotals | undefined) ?? current.totals;
    const doc = documentRefOf(snap.document);
    if (doc) named.add(`r:${r.id}`);
    out.push({
      id: `r:${r.id}`,
      at: r.at,
      event,
      by: r.by,
      grand_total: Number(totals.grand_total ?? 0),
      quote: {
        ...current,
        document: doc ?? current.document,
        rev: Number(r.rev),
        status: r.status as QuoteStatus,
        tax_basis: totals.tax_basis ?? 'all',
        current_round: currentRoundOf(sections),
        sections,
        totals,
        sent_at: r.at,
        updated_at: r.at,
      },
    });
  }
  if (named.size < out.length) {
    const inOrder = out.map((e, i) => ({ e, i })).sort((x, y) => Date.parse(x.e.at) - Date.parse(y.e.at) || x.i - y.i).map(({ e }) => e);
    const refs = quoteDocRefs(inOrder.map((e) => ({ event: DOC_STEP[e.event], on_site: onSiteAt.get(e.id) === true })));
    inOrder.forEach((e, i) => {
      if (!named.has(e.id)) e.quote = { ...e.quote, document: refs[i] };
    });
  }

  // Newest first; within one second, the later act first (rows were read oldest first).
  return out
    .map((e, i) => ({ e, i }))
    .sort((x, y) => Date.parse(y.e.at) - Date.parse(x.e.at) || y.i - x.i)
    .map(({ e }) => e);
}

/** GET …/quote/sales-tax — Yoda QuoteSalesTaxEngine for this WO's quote. */
export async function quoteSalesTax(taskId: string): Promise<SalesTaxLookup> {
  const res = await query<{ billing_entity: string | null; client: string | null; trade: string | null; fields: unknown; city: string | null; state: string | null }>(
    `SELECT billing_entity, client, trade, fields, city, state FROM task WHERE id = $1 LIMIT 1`,
    [taskId],
  );
  if (res.rows.length === 0) throw new ApiError('NOT_FOUND', 'Work order not found');
  const t = res.rows[0];
  if (!quoteTaxApplies(t.billing_entity)) return { required: false, pct: 0, zip: null, source: 'entity_not_taxed' };
  const rate = await findLaborRate(t.billing_entity, t.client, t.trade);
  return lookupSalesTax({ required: rate?.is_sales_tax_required ?? false, fields: t.fields, state: t.state });
}

/**
 * money.quote for the WO detail endpoint: the grand total of a quote the client
 * can act on — approved, sent or client-approved — else null. A draft/pending
 * quote is not a price the NTE meter may bind to (product/quotes-payments.md §1).
 */
export async function getBindableQuoteTotal(taskId: string): Promise<number | null> {
  const res = await query<QuoteRow>(
    quoteSql(`q.task_id = $1 AND ${BINDABLE_STATUS_SQL}`, 'LIMIT 1'),
    [taskId],
  );
  if (res.rows.length === 0) return null;
  const sections = await loadSections(res.rows[0].id, multOf(res.rows[0]));
  return totalsFor(res.rows[0], sections).grand_total;
}

/**
 * The grand total of the work order's quote, whatever state it is in — what
 * Total Invoiced is stamped with when the status moves to Invoiced
 * (services/moneySync.ts). Under the Yoda rule that is the approved option's
 * price (incurred + option + tax). Null when there is no quote.
 */
export async function getQuoteTotal(taskId: string): Promise<number | null> {
  const res = await query<QuoteRow>(QUOTE_BY_TASK_SQL, [taskId]);
  if (res.rows.length === 0) return null;
  const sections = await loadSections(res.rows[0].id, multOf(res.rows[0]));
  return totalsFor(res.rows[0], sections).grand_total;
}

/**
 * UAT T5 · the quote's price (grand total) and cost side for many work orders
 * at once. Three queries whatever the count (the quotes, their sections,
 * their lines), totalled by the same totalsFor as everything else.
 * `bindableOnly` keeps the approved / sent / client-approved quotes (the
 * Payments locks, as getBindableQuoteTotal); otherwise every quote, priced
 * the way getQuote prices it — a quote with no snapshotted overtime
 * multiplier takes its contract's, as getQuote does (one contract read per
 * such quote only). A work order without one is absent from the map.
 */
async function quoteFiguresFor(
  taskIds: readonly string[],
  opts: { bindableOnly: boolean },
): Promise<Map<string, { total: number | null; cost: number | null }>> {
  const out = new Map<string, { total: number | null; cost: number | null }>();
  const ids = [...new Set(taskIds)];
  if (ids.length === 0) return out;
  const res = await query<QuoteRow>(
    quoteSql(opts.bindableOnly ? `q.task_id = ANY($1::uuid[]) AND ${BINDABLE_STATUS_SQL}` : 'q.task_id = ANY($1::uuid[])'),
    [ids],
  );
  const mult = new Map<string, number>();
  for (const r of res.rows) {
    if (!opts.bindableOnly && !(r.ot_multiplier !== null && Number(r.ot_multiplier) > 0)) {
      const match = await contractForTask(r.task_id, { contractId: r.contract_id });
      mult.set(r.id, match?.rates.ot_multiplier ?? OT_MULTIPLIER);
    } else {
      mult.set(r.id, multOf(r));
    }
  }
  const sections = await loadSectionsFor(res.rows.map((r) => r.id), mult);
  for (const r of res.rows) {
    const total = totalsFor({ ...r, ot_multiplier: mult.get(r.id) ?? multOf(r) }, sections.get(r.id) ?? []).grand_total;
    const cost = !r.is_cost_tbd && r.total_cost !== null ? Number(r.total_cost) : null;
    out.set(r.task_id, { total, cost });
  }
  return out;
}

/** The approved / sent / client-approved quote's figures per work order (T5). */
export function bindableQuoteFiguresFor(
  taskIds: readonly string[],
): Promise<Map<string, { total: number | null; cost: number | null }>> {
  return quoteFiguresFor(taskIds, { bindableOnly: true });
}

/** UAT T4 · every work order's quote grand total, whatever its status, as the
    record's Cost card reads it (getQuote) — for the list's Margin %. */
export async function quoteTotalsFor(taskIds: readonly string[]): Promise<Map<string, number>> {
  const figures = await quoteFiguresFor(taskIds, { bindableOnly: false });
  const out = new Map<string, number>();
  for (const [id, f] of figures) if (f.total !== null) out.set(id, f.total);
  return out;
}

/** One row of the sidebar "Quotes" list page (GET /api/quotes). */
export interface QuoteListItem {
  /** 2026-12-29 · this viewer decides it because they are assigned to the work order. */
  can_decide?: boolean;
  id: string;
  task_id: string;
  wo_number: string;
  /** The client's own WO number, the one the lists show. */
  wo_ext_name: string | null;
  /** 0048 · the document number. */
  number: string | null;
  title: string | null;
  client: string | null;
  status: QuoteStatus;
  rev: number;
  current_round: number;
  grand_total: number | null;
  updated_at: string | null;
  /** The work order's own numbers as they stand NOW (the Approvals inbox columns). */
  wo_due: string | null;
  wo_nte: number | null;
  wo_cost: number | null;
  /** UAT #31 (2026-11-16): money already paid out on the work order — paid
      payment requests plus paid vendor bills. */
  wo_paid: number | null;
  /** Rule 2.5.1: the work order is flagged Emergency. */
  wo_emergency: boolean;
  /** Rules 7.3.x: the work order is flagged Escalated. */
  wo_escalated: boolean;
  wo_op_admin: string | null;
  /** UAT T5b (D2): who sent it for approval, else who created it — the one
      person whose Approve is drawn locked (quoteSelfApprovalLock). */
  submitted_by: string | null;
  /** The same person's display name (the Approvals inbox's Requested by). */
  submitted_by_name: string | null;
  /** 0109: which kind of decline (null unless client_declined) — a BFI
      decline is ready to invoice like a client-approved quote. */
  client_decline_kind: QuoteDeclineKind | null;
  /** 2026-12-03 · which of the managers' sections it belongs to. */
  correction_path: QuotePath;
  /** Corrected, above the NTE, not sent to the client yet. A quote corrected
      before 0197 (no path on file) is not brought back as work. */
  ready_to_send: boolean;
  /** Elise, 2026-12-14 · a BFI job: corrected by a manager, never sent. */
  bfi_job: boolean;
}

/** A bag/column value as a finite number ("$1,610" → 1610), else null. */
function moneyNum(v: unknown): number | null {
  if (v === null || v === undefined || typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const digits = String(v).replace(/[^0-9.-]/g, '');
  if (!/^-?\d*\.?\d+$/.test(digits)) return null;
  const n = Number(digits);
  return Number.isFinite(n) ? n : null;
}

/** UAT #31 (2026-11-16): paid payment requests plus paid vendor bills per
    work order — the Approvals inbox's "Paid so far". */
async function paidSoFarFor(taskIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (taskIds.length === 0) return out;
  const res = await query<{ task_id: string; paid: number | string }>(
    `SELECT x.task_id, sum(x.amount)::float8 AS paid FROM (
       SELECT task_id::text AS task_id, amount FROM payment_request
        WHERE task_id = ANY($1::uuid[]) AND status = 'paid' AND deleted_at IS NULL
       UNION ALL
       SELECT task_id::text, total FROM vendor_bill
        WHERE task_id = ANY($1::uuid[]) AND status = 'paid') x
      GROUP BY x.task_id`,
    [[...new Set(taskIds)]],
  );
  for (const r of res.rows) out.set(r.task_id, Number(r.paid) || 0);
  return out;
}

/**
 * Every quote the viewer may see (0026 scope), newest-updated first, for the
 * sidebar list page. grand_total goes through computeQuoteTotals() like every
 * other number on the screen so the list can never disagree with the builder.
 */
export async function listQuotes(
  limit = 200,
  viewer?: ActingPrincipal,
  /** Approvals: the quotes waiting lead, so an old one never falls past the
      limit (Elise, 2026-12-16). */
  opts: { waitingFirst?: boolean } = {},
): Promise<{ items: QuoteListItem[]; total: number }> {
  const p = new Params();
  const scope = viewer ? woScopeSql(viewer, p) : null;
  const res = await query<QuoteRow>(
    quoteSql(`t.deleted_at IS NULL${scope ? ` AND ${scope}` : ''}`, `ORDER BY ${opts.waitingFirst ? `${QUOTE_WAITING_SQL} DESC, ` : ''}q.updated_at DESC LIMIT ${p.add(limit)}`),
    p.values,
  );

  // UAT #31: what has been paid on each row's work order, in one read.
  const paidByTask = await paidSoFarFor(res.rows.map((r) => r.task_id));
  // One batched read of every row's sections (UAT T5), not one per row.
  const sectionsByQuote = await loadSectionsFor(
    res.rows.map((r) => r.id),
    new Map(res.rows.map((r) => [r.id, multOf(r)])),
  );
  const items: QuoteListItem[] = [];
  for (const r of res.rows) {
    const sections = sectionsByQuote.get(r.id) ?? [];
    const totals = totalsFor(r, sections);
    items.push({
      id: r.id,
      task_id: r.task_id,
      wo_number: r.wo_number,
      wo_ext_name: r.ext_name,
      number: r.number,
      title: r.title,
      client: r.client,
      status: r.status,
      rev: Number(r.rev),
      current_round: currentRoundOf(sections),
      grand_total: totals.grand_total,
      updated_at: r.updated_at,
      wo_due: r.wo_due,
      wo_nte: moneyNum(r.nte),
      wo_cost: moneyNum(r.wo_cost),
      wo_paid: paidByTask.get(r.task_id) ?? 0,
      wo_emergency: Boolean(r.wo_emergency),
      wo_escalated: Boolean(r.wo_escalated),
      wo_op_admin: r.wo_op_admin ?? null,
      submitted_by: r.maker_id,
      submitted_by_name: r.maker_name ?? null,
      client_decline_kind: r.client_decline_kind ?? null,
      correction_path: shownPath(r, totals),
      ready_to_send: r.wo_bfi !== true && r.status === 'approved' && (r.correction_path === 'ios' || r.correction_path === 'off_site'),
      bfi_job: r.wo_bfi === true,
    });
  }
  return { items, total: items.length };
}

// ═══════════════════════════════════════════════════════════════════════════
// 5 · WRITE
// ═══════════════════════════════════════════════════════════════════════════

/** Section as accepted by PUT — ids are not honoured, the CURRENT round's
    unlocked sections are replaced whole. */
export interface SectionInput {
  kind: 'incurred' | 'option';
  name?: string | null;
  narrative_reported?: string | null;
  scope_lines?: string[];
  /** 0146 · the section's own specs and note to the customer. */
  specs?: string | null;
  note_to_customer?: string | null;
  /** 0246 · a multi-day job's note per day (item 0 = Day 1). */
  day_notes?: string[];
  include_in_summary?: boolean;
  lines?: LineInput[];
}

export interface LineInput {
  line_type: QuoteLine['line_type'];
  description: string;
  qty: number;
  rate: number;
  day_value?: string | null;
  day?: number | null;
  ot?: boolean;
  /** 0048 */
  uom?: string | null;
  tax_pct?: number;
  markup_pct?: number;
}

export interface QuoteUpdateInput {
  sales_tax_pct?: number;
  sales_tax_set?: boolean;
  total_rule?: QuoteTotalRule;
  total_cost?: number | null;
  is_cost_tbd?: boolean;
  /** 0229 · ticked, the incurred section is saved with no lines. */
  no_incurred_charges?: boolean;
  bill_to?: string | null;
  specs?: string | null;
  note_to_customer?: string | null;
  summary_pinned?: string | null;
  sections?: SectionInput[];
  /** 0048 · the document fields. */
  document_type?: QuoteDocumentType;
  currency?: string;
  ship_to?: string | null;
}

/** assertWoAllows for a quote that exists: a TL, ATL or above goes on whatever
    the work order's status, so a quote they unlock can be edited and taken
    through its steps again (Elise, 2026-12-16, `quoteActionsFor`). */
async function assertQuoteAllows(taskId: string, action: WoAction, actor: ActingPrincipal): Promise<WoStatusSnapshot> {
  if (mayUnlockQuote(actor.role, actor.isSuperAdmin) && QUOTE_UNLOCKER_ACTIONS.includes(action)) {
    return woStatusSnapshot(taskId);
  }
  return assertWoAllows(taskId, action);
}

/** Statuses a quote may still be edited in (§1: edits stop once approved).
    2026-11-04 (Elise): a draft; 2026-11-15 also pending correction, but only
    by a quote approver (`quoteEditableBy`). Pending approval stays locked; a
    manager's Reject returns it to draft to be changed. */
const EDITABLE_STATUSES: QuoteStatus[] = ['draft', 'pending_correction'];

interface QuoteHead {
  id: string;
  status: QuoteStatus;
  rev: number;
  approved_section_id: string | null;
}

async function currentStatus(taskId: string): Promise<QuoteHead | null> {
  const res = await query<{ id: string; status: QuoteStatus; rev: number | string; approved_section_id: string | null }>(
    `SELECT id::text AS id, status, rev, approved_section_id::text AS approved_section_id
       FROM quote WHERE task_id = $1 LIMIT 1`,
    [taskId],
  );
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  return { id: r.id, status: r.status, rev: Number(r.rev), approved_section_id: r.approved_section_id };
}

async function currentRoundOfQuote(quoteId: string): Promise<number> {
  const res = await query<{ round: number | string | null }>(
    `SELECT max(round) AS round FROM quote_section WHERE quote_id = $1 AND deleted_at IS NULL`,
    [quoteId],
  );
  return Number(res.rows[0]?.round ?? 1) || 1;
}

/** Create the empty draft (senior_om+). One quote per WO — 400 if one exists. */
export async function createQuote(taskId: string, actor: ActingPrincipal): Promise<Quote> {
  assertCanCreate(actor);
  await assertWoAllows(taskId, 'quote.create');
  if (await currentStatus(taskId)) {
    throw badRequest('A quote already exists for this work order');
  }

  // 0048 · the number belongs to the billing entity and the year; 0046 · the
  // contract in force today is snapshotted so the price never drifts under
  // an approved quote. Both read BEFORE the transaction opens.
  const taskRow = await query<{ client: string | null; billing_entity: string | null; trade: string | null }>(
    `SELECT client, billing_entity, trade FROM task WHERE id = $1`,
    [taskId],
  );
  const entity =
    (taskRow.rows[0]?.billing_entity ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || 'Q';
  const match = await contractForTask(taskId);
  // The default Trip line is priced at the labor-rate card's trip rate (the
  // same card getQuote hands the builder as `labor_rate`); no trip on the card
  // = blank in the builder, to be typed; a $0 trip = no Trip line at all.
  const card = await findLaborRate(taskRow.rows[0]?.billing_entity ?? null, taskRow.rows[0]?.client ?? null, taskRow.rows[0]?.trade ?? null);
  const tripRate = card?.trip_rate != null && card.trip_rate > 0 ? card.trip_rate : 0;

  await withTransaction(async (tx) => {
    const year = new Date().getUTCFullYear();
    await tx.query(
      `INSERT INTO quote_sequence (billing_entity, year, next_number)
       VALUES ($1, $2, 1) ON CONFLICT (billing_entity, year) DO NOTHING`,
      [entity, year],
    );
    const seq = await tx.query<{ next_number: number }>(
      `UPDATE quote_sequence SET next_number = next_number + 1
        WHERE billing_entity = $1 AND year = $2
        RETURNING next_number - 1 AS next_number`,
      [entity, year],
    );
    const number = `Q-${entity}-${year}-${String(seq.rows[0].next_number).padStart(4, '0')}`;

    const ins = await tx.query<{ id: string }>(
      `INSERT INTO quote (task_id, status, created_by, number, bill_to, contract_id, ot_multiplier)
       VALUES ($1, 'draft', $2, $3, $4, $5::uuid, $6) RETURNING id::text AS id`,
      [
        taskId,
        actor.id,
        number,
        taskRow.rows[0]?.client ?? null,
        match?.contract.id ?? null,
        match ? match.rates.ot_multiplier : null,
      ],
    );
    // Every quote opens with its INCURRED section (the comp has no "add
    // incurred" affordance, it is always there) AND one proposed option
    // (2026-10-22, Elise: one option is already open; "Add another option"
    // is the second). Each opens with the five default "Required is to…"
    // lines (quoteDefaults in shared). The Trip service line, at the card's
    // trip rate, goes on the INCURRED section only (2026-11-16, Elise: an
    // option with its own Trip charged the trip again in the proposal; the
    // builder's blankOption opens the next option the same, with no lines).
    const sections = await tx.query<{ id: string; kind: string }>(
      `INSERT INTO quote_section (quote_id, kind, name, scope_lines, include_in_summary, position, round)
       VALUES ($1, 'incurred', 'Work already performed', $2::jsonb, true, 0, 1),
              ($1, 'option', NULL, $2::jsonb, true, 1, 1)
       RETURNING id::text AS id, kind`,
      [ins.rows[0].id, JSON.stringify(defaultScopeLines())],
    );
    for (const s of cardChargesNoTrip(card) ? [] : sections.rows.filter((r) => r.kind === 'incurred')) {
      await tx.query(
        `INSERT INTO quote_line (section_id, line_type, description, qty, rate, day_value, day, ot, position, uom, tax_pct, markup_pct)
         VALUES ($1, 'trip', $2, 1, $3, $4, $5, false, 0, NULL, 0, 0)`,
        [s.id, QUOTE_DEFAULT_TRIP_DESCRIPTION, tripRate, `Day ${QUOTE_DEFAULT_DAY}`, QUOTE_DEFAULT_DAY],
      );
    }
    await logQuoteActivity(tx, actor.id, taskId, 'quote_created', null, { status: 'draft' });
  });

  // S5 · the existence of a quote — even an empty draft — silences quote_owed.
  await evaluateForTask(taskId);

  const quote = await getQuote(taskId, actor);
  if (!quote) throw new ApiError('INTERNAL', 'Quote insert produced no row');
  return quote;
}

/**
 * Full update of the quote's fields and (when `sections` is present) the
 * CURRENT ROUND's section/line tree. Sections of the current round are REPLACED,
 * not merged: the builder autosaves the entire form, and diffing rows the
 * operator dragged around would be a bigger surface than rewriting a dozen rows
 * inside one transaction. Earlier rounds are locked history and never touched;
 * from round 2 on the incurred section is locked too (its content is the work
 * the client already approved), so an incoming incurred section is a 409.
 */
/**
 * 2026-11-16 (Elise, UAT #23) · a dispatcher keeps the price list's rate on a
 * Labor or Trip line (`quoteCardRate`). A line whose rate differs from the
 * card is refused unless the same line (type, description, rate) is already
 * on the quote — so an older quote with a hand-typed rate still autosaves.
 */
async function assertCardRatesKept(
  taskId: string,
  quoteId: string,
  sections: NonNullable<QuoteUpdateInput['sections']>,
  actor: ActingPrincipal,
): Promise<void> {
  if (!cardRatesLockedFor(actor.role, actor.isSuperAdmin)) return;
  const lines = sections.flatMap((s) => s.lines ?? []).filter((l) => l.line_type === 'labor' || l.line_type === 'trip');
  if (lines.length === 0) return;
  const t = await query<{ client: string | null; billing_entity: string | null; trade: string | null }>(
    `SELECT client, billing_entity, trade FROM task WHERE id = $1`,
    [taskId],
  );
  const card = await findLaborRate(t.rows[0]?.billing_entity ?? null, t.rows[0]?.client ?? null, t.rows[0]?.trade ?? null);
  if (!card) return;
  const key = (type: string, description: string, rate: number) =>
    `${type}|${description.trim().toLowerCase()}|${Math.round(rate * 100)}`;
  const onFile = await query<{ line_type: string; description: string; rate: string | number }>(
    `SELECT l.line_type, l.description, l.rate
       FROM quote_line l JOIN quote_section s ON s.id = l.section_id
      WHERE s.quote_id = $1 AND s.deleted_at IS NULL`,
    [quoteId],
  );
  const kept = new Set(onFile.rows.map((r) => key(r.line_type, r.description ?? '', Number(r.rate))));
  for (const l of lines) {
    const expected = quoteCardRate({ line_type: l.line_type, description: l.description ?? '' }, card);
    if (expected == null || Math.round(Number(l.rate) * 100) === Math.round(expected * 100)) continue;
    if (kept.has(key(l.line_type, l.description ?? '', Number(l.rate)))) continue;
    throw badRequest(
      `“${(l.description ?? '').trim() || 'This line'}” bills at the price list’s ${money(expected)}. Use Request rate change to ask a manager.`,
      { code: QUOTE_RATE_LOCKED_CODE, expected, description: l.description },
    );
  }
}

/** The work order's client when its price list says it pays no trip charge,
    else null. */
async function noTripClient(taskId: string): Promise<{ client: string | null } | null> {
  const t = (await query<{ client: string | null; billing_entity: string | null; trade: string | null }>(
    `SELECT client, billing_entity, trade FROM task WHERE id = $1`,
    [taskId],
  )).rows[0];
  if (!t) return null;
  return cardChargesNoTrip(await findLaborRate(t.billing_entity, t.client, t.trade)) ? { client: t.client } : null;
}

/** Elise, 2026-12-27 · a client whose trip is $0 in Prices is never charged for
    one, whoever writes the quote. A trip already on the quote does not stop the
    autosave (the rest of the edit would be lost); it stops Submit, Mark as
    correct and Send. */
async function assertNoTripAdded(
  taskId: string,
  quoteId: string,
  sections: NonNullable<QuoteUpdateInput['sections']>,
): Promise<void> {
  const trips = sections
    .flatMap((s) => s.lines ?? [])
    .filter((l) => Number(l.rate) !== 0 && isTripChargeLine({ line_type: l.line_type, description: l.description ?? '' }));
  if (trips.length === 0) return;
  const none = await noTripClient(taskId);
  if (!none) return;
  const onFile = await query<{ line_type: string; description: string | null; rate: string | number }>(
    `SELECT l.line_type, l.description, l.rate
       FROM quote_line l JOIN quote_section s ON s.id = l.section_id
      WHERE s.quote_id = $1 AND s.deleted_at IS NULL`,
    [quoteId],
  );
  const same = (l: { line_type: string; description?: string | null; rate: string | number }) =>
    `${l.line_type}|${(l.description ?? '').trim().toLowerCase()}|${Math.round(Number(l.rate) * 100)}`;
  const kept = new Set(onFile.rows.map(same));
  if (trips.every((l) => kept.has(same(l)))) return;
  throw badRequest(quoteNoTripText(none.client), { code: QUOTE_NO_TRIP_CODE });
}

/** The same rule on Submit, Mark as correct and Send: no trip charge on the
    round being written. One marked correct earlier is unlocked to remove it. */
async function assertNoTripCharged(taskId: string, status: QuoteStatus): Promise<void> {
  if (status !== 'draft' && status !== 'pending_correction' && status !== 'approved') return;
  const r = await query<{ line_type: string; description: string | null }>(
    `SELECT l.line_type, l.description
       FROM quote q JOIN quote_section s ON s.quote_id = q.id JOIN quote_line l ON l.section_id = s.id
      WHERE q.task_id = $1 AND s.deleted_at IS NULL AND s.locked IS NOT TRUE AND s.approved_at IS NULL AND l.rate <> 0
        AND s.round = (SELECT max(x.round) FROM quote_section x WHERE x.quote_id = q.id AND x.deleted_at IS NULL)`,
    [taskId],
  );
  if (!r.rows.some((l) => isTripChargeLine({ line_type: l.line_type, description: l.description ?? '' }))) return;
  const none = await noTripClient(taskId);
  if (none) throw new ApiError('CONFLICT', quoteNoTripText(none.client), { code: QUOTE_NO_TRIP_CODE });
}

export async function updateQuote(
  taskId: string,
  input: QuoteUpdateInput,
  actor: ActingPrincipal,
): Promise<Quote> {
  await assertQuoteAllows(taskId, 'quote.edit', actor);
  const cur = await currentStatus(taskId);
  if (!cur) throw new ApiError('NOT_FOUND', 'No quote on this work order');
  // A draft needs quotes:edit; a quote waiting for correction is edited by a
  // quote approver (2026-11-15, Elise). Pending approval is locked for all.
  if (cur.status === 'draft' || !canApproveQuote(actor)) assertCanEdit(actor);
  if (!quoteEditableBy(cur.status, canEditQuote(actor), canApproveQuote(actor)) || !EDITABLE_STATUSES.includes(cur.status)) {
    if (QUOTE_SUBMITTED_STATUSES.includes(cur.status)) {
      throw conflict(QUOTE_SUBMITTED_LOCKED_TEXT, { code: QUOTE_SUBMITTED_LOCKED_CODE, status: cur.status });
    }
    throw badRequest(`A quote in status "${cur.status}" can no longer be edited`, {
      status: cur.status,
      editable_in: EDITABLE_STATUSES,
    });
  }
  const round = await currentRoundOfQuote(cur.id);
  if (input.sections) await assertCardRatesKept(taskId, cur.id, input.sections, actor);
  if (input.sections) await assertNoTripAdded(taskId, cur.id, input.sections);
  if (input.sections && round > 1 && input.sections.some((s) => s.kind === 'incurred')) {
    throw conflict('The incurred section is locked after the first round — only options can change', {
      code: 'SECTION_LOCKED',
      round,
    });
  }

  let changed = false;
  await withTransaction(async (tx) => {
    // Rule 1.2.1: the row carries what the quote looked like before and after,
    // not just which keys the builder posted. Taken inside the transaction so
    // a concurrent edit cannot slip between the snapshot and the write.
    // Re-read the status under the row lock: a Submit committed since the read
    // above locks the quote for this editor too (sections included).
    const locked = await tx.query<{ status: QuoteStatus; no_incurred_charges: boolean }>(
      `SELECT status, no_incurred_charges FROM quote WHERE id = $1 FOR UPDATE`,
      [cur.id],
    );
    // 0229 · the flag as this save leaves it; ticked, Incurred keeps no lines.
    const noIncurred = input.no_incurred_charges ?? locked.rows[0]?.no_incurred_charges === true;
    const nowStatus = locked.rows[0]?.status;
    if (nowStatus && QUOTE_SUBMITTED_STATUSES.includes(nowStatus) && !quoteEditableBy(nowStatus, canEditQuote(actor), canApproveQuote(actor))) {
      throw conflict(QUOTE_SUBMITTED_LOCKED_TEXT, { code: QUOTE_SUBMITTED_LOCKED_CODE, status: nowStatus });
    }
    if (!nowStatus || !EDITABLE_STATUSES.includes(nowStatus) || !quoteEditableBy(nowStatus, canEditQuote(actor), canApproveQuote(actor))) {
      throw conflict('The quote was approved while you were editing it — reload it', { code: 'QUOTE_MOVED' });
    }
    const before = await snapshotQuote(tx, cur.id);

    const sets: string[] = [];
    const params: unknown[] = [];
    const set = (col: string, value: unknown) => {
      params.push(value);
      sets.push(`${col} = $${params.length}`);
    };
    if (input.sales_tax_pct !== undefined) set('sales_tax_pct', input.sales_tax_pct);
    // 0255 · a page from before the flag sends 0 for "nothing typed", so only a
    // tax above zero counts as set without it.
    const taxSet = input.sales_tax_set ?? ((input.sales_tax_pct ?? 0) > 0 ? true : undefined);
    if (taxSet !== undefined) set('sales_tax_set', taxSet);
    if (input.total_rule !== undefined) set('total_rule', input.total_rule);
    if (input.total_cost !== undefined) set('total_cost', input.total_cost);
    if (input.is_cost_tbd !== undefined) set('is_cost_tbd', input.is_cost_tbd);
    if (input.no_incurred_charges !== undefined) set('no_incurred_charges', input.no_incurred_charges);
    if (input.bill_to !== undefined) set('bill_to', input.bill_to);
    if (input.specs !== undefined) set('specs', input.specs);
    if (input.note_to_customer !== undefined) set('note_to_customer', input.note_to_customer);
    if (input.summary_pinned !== undefined) set('summary_pinned', input.summary_pinned);
    if (input.document_type !== undefined) set('document_type', input.document_type);
    if (input.currency !== undefined) set('currency', input.currency);
    if (input.ship_to !== undefined) set('ship_to', input.ship_to);
    if (sets.length > 0) {
      params.push(cur.id);
      const idParam = params.length;
      params.push(EDITABLE_STATUSES);
      // Only while the quote is still editable, in the statement (#25): a
      // submit or approve committed since the read above leaves it locked.
      // 2026-11-16 · was `status = 'draft'`, which refused every save of a
      // quote an approver was correcting (pending correction) and rolled
      // their new lines back.
      const kept = await tx.query(
        `UPDATE quote SET ${sets.join(', ')} WHERE id = $${idParam} AND status::text = ANY($${params.length}::text[]) RETURNING id`,
        params,
      );
      if (!kept.rows[0]) throw conflict('The quote was approved while you were editing it — reload it', { code: 'QUOTE_MOVED' });
    }

    if (input.sections !== undefined) {
      // Only the current round's UNLOCKED sections are rewritten. ON DELETE
      // CASCADE takes their lines with them.
      await tx.query(
        `DELETE FROM quote_section
          WHERE quote_id = $1 AND round = $2 AND locked = false AND deleted_at IS NULL
            AND ($2 = 1 OR kind = 'option')`,
        [cur.id, round],
      );
      let position = 0;
      for (const section of input.sections) {
        const secRes = await tx.query<{ id: string }>(
          `INSERT INTO quote_section
             (quote_id, kind, name, narrative_reported, scope_lines, include_in_summary, position, round,
              specs, note_to_customer, day_notes)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11::jsonb)
           RETURNING id::text AS id`,
          [
            cur.id,
            section.kind,
            section.name ?? null,
            section.narrative_reported ?? null,
            JSON.stringify(section.scope_lines ?? []),
            section.include_in_summary ?? true,
            position++,
            round,
            blankToNull(section.specs),
            blankToNull(section.note_to_customer),
            JSON.stringify(section.day_notes ?? []),
          ],
        );
        const sectionId = secRes.rows[0].id;
        // Elise, 2026-12-08 · a section may hold any number of lines, so they
        // go in as ONE statement (unnest) rather than one round trip each.
        const ls = section.kind === 'incurred' && noIncurred ? [] : section.lines ?? [];
        if (ls.length > 0) {
          await tx.query(
            `INSERT INTO quote_line
               (section_id, line_type, description, qty, rate, day_value, day, ot, position, uom, tax_pct, markup_pct)
             SELECT $1::uuid, x.line_type, x.description, x.qty, x.rate, x.day_value, x.day, x.ot, x.position, x.uom,
                    x.tax_pct, x.markup_pct
               FROM unnest($2::text[], $3::text[], $4::numeric[], $5::numeric[], $6::text[], $7::int[], $8::boolean[],
                           $9::int[], $10::text[], $11::numeric[], $12::numeric[])
                 AS x(line_type, description, qty, rate, day_value, day, ot, position, uom, tax_pct, markup_pct)`,
            [
              sectionId,
              ls.map((l) => l.line_type),
              ls.map((l) => l.description),
              ls.map((l) => l.qty),
              ls.map((l) => l.rate),
              ls.map((l) => l.day_value ?? (l.day != null ? `Day ${l.day}` : null)),
              ls.map((l) => l.day ?? null),
              ls.map((line) =>
                lineBillsOt(line),
              ),
              ls.map((_l, i) => i),
              ls.map((l) => l.uom?.trim() || null),
              ls.map((l) => l.tax_pct ?? 0),
              ls.map((l) => l.markup_pct ?? 0),
            ],
          );
        }
      }
    }

    // ECO-8149738 (Elise, 2026-12-09) · a save never takes the Incurred part
    // away: the builder always sends it while it can be edited, so a rewrite
    // that leaves none is a stale screen — refused, rolled back.
    const hadIncurred = (before.sections as { kind?: string }[]).some((x) => x?.kind === 'incurred');
    if (input.sections !== undefined && hadIncurred) {
      const inc = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM quote_section WHERE quote_id = $1 AND kind = 'incurred' AND deleted_at IS NULL`,
        [cur.id],
      );
      if ((inc.rows[0]?.n ?? 0) === 0) {
        throw conflict('This save would remove the Incurred part of the quote — reload the quote and try again', {
          code: 'QUOTE_MOVED',
        });
      }
    }

    // M3 (Wave C): a work order in Quote Ready (or done or later) entered on
    // the strength of this quote's data; emptying it there is refused, on
    // this transaction so the rewrite above rolls back with the 409.
    if (input.sections !== undefined) await assertQuoteHeld(tx, taskId);

    // The builder autosaves the whole form, so most PUTs change nothing; an
    // identical snapshot logs no row rather than a "revised" that revised nothing.
    const after = await snapshotQuote(tx, cur.id);
    // Elise, 2026-12-08 · the quote and each of its options stop at $5M; the
    // save rolls back with the 400 (a save that lowers it is always taken).
    const top = quoteTopTotal.get(after) ?? 0;
    if (top > QUOTE_TOTAL_MAX && top > (quoteTopTotal.get(before) ?? 0) - 0.005) {
      throw badRequest(quoteTotalMaxSentence(top), { code: QUOTE_TOTAL_MAX_CODE, total: top, max: QUOTE_TOTAL_MAX });
    }
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      changed = true;
      await logQuoteActivity(tx, actor.id, taskId, 'quote_updated', before, { ...after, round });
      // 0083 (#23) sent a quote edited while pending approval back to draft;
      // since 2026-11-04 a submitted quote cannot be edited at all (above),
      // so there is nothing to send back.
    }
  });

  // Elise, 2026-12-20 · a manager's change tells the dispatcher who wrote it.
  if (changed) await notifyQuoteEdited(cur.id, actor);

  const quote = await getQuote(taskId, actor);
  if (!quote) throw new ApiError('INTERNAL', 'Quote vanished mid-update');
  return quote;
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

/**
 * The quote as an activity_log snapshot (rule 1.2.1): the header fields, the
 * live section/line tree with ids and positions stripped (so a re-save of the
 * same form compares equal), and two reader-friendly derivations — `lines` as
 * one string per line, `grand_total` from computeQuoteTotals — so the audit
 * tab can say what moved without re-deriving quote arithmetic. `name` is what
 * the admin audit page prints as the row's title, like every other snapshot.
 */
interface QuoteSnapshot extends Record<string, unknown> {
  name: string;
  quote_id: string;
  sales_tax_pct: number;
  sales_tax_set: boolean;
  tax_basis: QuoteTaxBasis;
  total_rule: QuoteTotalRule;
  total_cost: number | null;
  bill_to: string | null;
  is_cost_tbd: boolean;
  no_incurred_charges: boolean;
  specs: string | null;
  note_to_customer: string | null;
  summary_pinned: string | null;
  number: string | null;
  document_type: string;
  /** 0268 · the client document's name at this moment. */
  document: QuoteDocumentRef;
  ship_to: string | null;
  ot_multiplier: number;
  grand_total: number;
  lines: string[];
  sections: unknown[];
}

/** The dearest total of a snapshot (grand total or any option's), kept beside
    it rather than in it so the audit row is unchanged. */
const quoteTopTotal = new WeakMap<QuoteSnapshot, number>();

async function snapshotQuote(tx: Queryable, quoteId: string): Promise<QuoteSnapshot> {
  const head = (
    await tx.query(
      `SELECT sales_tax_pct::float8 AS sales_tax_pct, sales_tax_set, total_rule, total_cost::float8 AS total_cost,
              bill_to, is_cost_tbd, no_incurred_charges, specs, note_to_customer, summary_pinned,
              approved_section_id::text AS approved_section_id,
              number, document_type, currency, ship_to, ot_multiplier::float8 AS ot_multiplier,
              COALESCE(doc_kind, 'proposal') AS doc_kind,
              COALESCE(doc_number, 1 + CASE WHEN doc_kind = 'increase' THEN increases_sent ELSE proposals_sent END) AS doc_number,
              (SELECT t.billing_entity FROM task t WHERE t.id = quote.task_id) AS billing_entity,
              (SELECT ${quoteTaxBasisSql('quote', 't')} FROM task t WHERE t.id = quote.task_id) AS tax_basis
         FROM quote WHERE id = $1`,
      [quoteId],
    )
  ).rows[0] as unknown as {
    sales_tax_pct: number | null;
    sales_tax_set: boolean | null;
    total_rule: QuoteTotalRule | null;
    total_cost: number | null;
    bill_to: string | null;
    is_cost_tbd: boolean | null;
    no_incurred_charges: boolean | null;
    specs: string | null;
    note_to_customer: string | null;
    summary_pinned: string | null;
    approved_section_id: string | null;
    number: string | null;
    document_type: string | null;
    doc_kind: QuoteDocKind;
    doc_number: number;
    currency: string | null;
    ship_to: string | null;
    ot_multiplier: number | null;
    billing_entity: string | null;
    tax_basis: QuoteTaxBasis | null;
  };
  const mult = head ? multOf(head) : OT_MULTIPLIER;
  const secRows = (
    await tx.query(
      `SELECT id::text AS id, kind, name, narrative_reported, scope_lines, specs, note_to_customer, day_notes,
              include_in_summary, position, round, locked,
              ${ISO('approved_at')} AS approved_at, rejection_note
         FROM quote_section
        WHERE quote_id = $1 AND deleted_at IS NULL
        ORDER BY CASE kind WHEN 'incurred' THEN 0 ELSE 1 END, round ASC, position ASC, id ASC`,
      [quoteId],
    )
  ).rows as unknown as SectionRow[];
  const lineRows = (
    await tx.query(
      `SELECT ${LINE_COLUMNS}
         FROM quote_line l
         JOIN quote_section s ON s.id = l.section_id
        WHERE s.quote_id = $1 AND s.deleted_at IS NULL
        ORDER BY l.position ASC, l.id ASC`,
      [quoteId],
    )
  ).rows as unknown as LineRow[];

  const currentRound = secRows.reduce((m, s) => Math.max(m, Number(s.round ?? 1)), 1);
  let optionIndex = 0;
  let letterRound = 0;
  const lines: string[] = [];
  const totalsSections: TotalsSectionInput[] = [];
  const sections = secRows.map((s) => {
    const round = Number(s.round ?? 1);
    if (s.kind === 'option' && round !== letterRound) {
      letterRound = round;
      optionIndex = 0;
    }
    const label = s.kind === 'incurred' ? 'Incurred' : `Option ${optionLetter(optionIndex++)}${currentRound > 1 ? ` (round ${round})` : ''}`;
    const own = lineRows
      .filter((l) => l.section_id === s.id)
      .map((l) => {
        const qty = Number(l.qty ?? 0);
        const rate = Number(l.rate ?? 0);
        const ot = lineBillsOt(l);
        const tax_pct = Number(l.tax_pct ?? 0);
        const markup_pct = Number(l.markup_pct ?? 0);
        const extras = [
          ot ? 'OT' : '',
          markup_pct > 0 ? `+${markup_pct}% markup` : '',
          tax_pct > 0 ? `${tax_pct}% tax` : '',
        ]
          .filter(Boolean)
          .join(', ');
        lines.push(
          `${label} · ${l.description}: ${qty}${l.uom ? ` ${l.uom}` : ''} × ${money(rate)}${extras ? ` (${extras})` : ''} = ${money(computeLineAmount({ qty, rate, ot, line_type: l.line_type, tax_pct, markup_pct }, mult))}`,
        );
        return {
          line_type: l.line_type,
          description: l.description,
          qty,
          rate,
          day: l.day == null ? null : Number(l.day),
          ot,
          uom: l.uom ?? null,
          tax_pct,
          markup_pct,
        };
      });
    // Earlier rounds: an approved option prices as incurred, the rest are history.
    const earlier = s.kind === 'option' && round < currentRound;
    // 2026-12-16 · several options approved together: the total prices the
    // first as the option and the others beside it, so it holds them all.
    const alsoApproved =
      s.kind === 'option' &&
      s.approved_at !== null &&
      head?.total_rule !== 'options_only' &&
      head?.approved_section_id != null &&
      s.id !== head.approved_section_id;
    if (!earlier || s.approved_at !== null) {
      totalsSections.push({
        id: s.id,
        kind: s.kind,
        label,
        name: s.name,
        include_in_summary: s.include_in_summary === true,
        lines: own,
        priced_as: earlier || alsoApproved ? 'incurred' : s.kind,
      });
    }
    return {
      kind: s.kind,
      label,
      round,
      locked: s.locked === true,
      approved_at: s.approved_at,
      rejection_note: s.rejection_note,
      name: s.name,
      narrative_reported: s.narrative_reported,
      scope_lines: toStringArray(s.scope_lines),
      specs: s.specs ?? null,
      note_to_customer: s.note_to_customer ?? null,
      day_notes: toStringArray(s.day_notes),
      include_in_summary: s.include_in_summary === true,
      lines: own,
    };
  });

  const sales_tax_pct = Number(head?.sales_tax_pct ?? 0);
  const total_rule: QuoteTotalRule = head?.total_rule ?? 'incurred_plus_option';
  const total_cost = head?.total_cost == null ? null : Number(head.total_cost);
  const totals = computeQuoteTotals({
    sections: totalsSections,
    sales_tax_pct,
    total_rule,
    approved_section_id: head?.approved_section_id ?? null,
    total_cost,
    nte: null,
    ot_multiplier: mult,
    tax_applies: quoteCarriesTax(head?.billing_entity, head?.tax_basis),
    tax_basis: head?.tax_basis ?? 'all',
  });

  const snapshot: QuoteSnapshot = {
    name: head?.number ? `Quote ${head.number}` : 'Quote',
    quote_id: quoteId,
    number: head?.number ?? null,
    document_type: head?.document_type ?? 'quote',
    document: { kind: head?.doc_kind ?? 'proposal', number: Number(head?.doc_number ?? 1) },
    ship_to: head?.ship_to ?? null,
    ot_multiplier: mult,
    sales_tax_pct,
    sales_tax_set: head?.sales_tax_set === true,
    tax_basis: head?.tax_basis ?? 'all',
    total_rule,
    total_cost,
    bill_to: head?.bill_to ?? null,
    is_cost_tbd: head?.is_cost_tbd === true,
    no_incurred_charges: head?.no_incurred_charges === true,
    specs: head?.specs ?? null,
    note_to_customer: head?.note_to_customer ?? null,
    summary_pinned: head?.summary_pinned ?? null,
    grand_total: totals.grand_total,
    lines,
    sections,
  };
  quoteTopTotal.set(snapshot, quoteTotalForNte(totals));
  return snapshot;
}

async function logQuoteActivity(
  tx: Queryable,
  actorId: string,
  taskId: string,
  action: string,
  before: unknown,
  after: unknown,
): Promise<void> {
  await tx.query(
    `INSERT INTO activity_log
       (actor_principal_id, entity_type, entity_id, action, field, before, after)
     VALUES ($1, 'task', $2, $3, 'quote.status', $4::jsonb, $5::jsonb)`,
    [actorId, taskId, action, before === null ? null : JSON.stringify(before), JSON.stringify(after)],
  );
}

async function addComment(
  tx: Queryable,
  actorId: string,
  taskId: string,
  body: string,
  clientVisible: boolean,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const ins = await tx.query<{ id: string }>(
    `INSERT INTO comment (task_id, author_principal_id, body, client_visible)
     VALUES ($1, $2, $3, $4) RETURNING id::text AS id`,
    [taskId, actorId, body, clientVisible],
  );
  await tx.query(
    `INSERT INTO activity_log
       (actor_principal_id, entity_type, entity_id, action, field, before, after)
     VALUES ($1, 'task', $2, 'comment_added', NULL, NULL, $3::jsonb)`,
    [actorId, taskId, JSON.stringify({ comment_id: ins.rows[0].id, client_visible: clientVisible, ...extra })],
  );
}

/** Pricing history: the whole quote as the client saw it at this moment. */
async function snapshot(tx: Queryable, quote: Quote, status: QuoteStatus, actorId: string): Promise<void> {
  await tx.query(
    `INSERT INTO quote_revision_snapshot (quote_id, rev, status, snapshot, created_by)
     VALUES ($1, $2, $3, $4::jsonb, $5)`,
    [quote.id, quote.rev, status, JSON.stringify({ document: quote.document, sections: quote.sections, totals: quote.totals, summary: quote.summary }), actorId],
  );
}

/** quoteDocKind (shared) in SQL, on the row as it was before the UPDATE; $4 is
    the quote's path in every transition that uses it. */
const DOC_KIND_SQL = `(CASE WHEN $4::text = 'ios' THEN 'increase' WHEN status = 'draft' THEN 'proposal' ELSE COALESCE(doc_kind, 'proposal') END)`;

function assertTransition(from: QuoteStatus, expected: QuoteStatus[], to: QuoteStatus): void {
  if (!expected.includes(from)) {
    throw badRequest(`A quote in status "${from}" cannot move to "${to}"`, {
      status: from,
      allowed_from: expected,
    });
  }
}

/**
 * One lifecycle transition. `extra` runs inside the same transaction as the
 * status write and the activity row — the send path uses it to post the
 * client-visible comment, so the feed can never disagree with the quote.
 *
 * `extraSet` is appended to the UPDATE's SET list and may use $3, $4… bound from
 * `extraParams` ($1 is the new status, $2 the quote id). Nothing is interpolated
 * into SQL, not even an id we just read back from the database.
 */
async function transition(
  taskId: string,
  from: QuoteStatus[],
  to: QuoteStatus,
  action: string,
  actor: ActingPrincipal,
  extra?: (tx: Queryable, quoteId: string) => Promise<void>,
  extraSet = '',
  extraParams: unknown[] = [],
  selfApproved = false,
  afterLog?: (tx: Queryable, quoteId: string) => Promise<void>,
): Promise<Quote> {
  const cur = await currentStatus(taskId);
  if (!cur) throw new ApiError('NOT_FOUND', 'No quote on this work order');
  assertTransition(cur.status, from, to);

  await withTransaction(async (tx) => {
    // 0083 (#25): ONE conditional statement on the status the quote was read
    // in — a double click or two approvers at once leave one transition; the
    // second matches no row and is refused before its comment or outbox row.
    // 0268: the document's number is the send's own; it stands while the quote
    // is with the client or decided by them, and goes when the quote comes back.
    const docSet = to === 'sent' || to === 'client_approved' || to === 'client_declined' ? '' : ', doc_number = NULL';
    const moved = await tx.query(
      `UPDATE quote SET status = $1${docSet}${extraSet ? `, ${extraSet}` : ''}
        WHERE id = $2 AND status = $${3 + extraParams.length} RETURNING id`,
      [to, cur.id, ...extraParams, cur.status],
    );
    if (!moved.rows[0]) {
      throw conflict('The quote changed while you were looking at it — reload it', {
        code: 'QUOTE_MOVED',
        status: cur.status,
      });
    }
    if (extra) await extra(tx, cur.id);
    // 2026-11-16 (Elise, UAT #10): a quote leaving draft — submitted for
    // correction or approval, approved, sent — is kept WHOLE on its activity
    // row (every section, scope line, line and total, as snapshotQuote reads
    // it under this transaction), so what was submitted can be read later
    // whatever happens to the quote after.
    const keep = to !== 'draft';
    await logQuoteActivity(tx, actor.id, taskId, action, { status: cur.status }, {
      status: to,
      quote_id: cur.id,
      ...(selfApproved ? { self_approved: true } : {}),
      ...(keep ? { quote: await snapshotQuote(tx, cur.id) } : {}),
    });
    // Elise, 2026-12-09 · runs after the row above kept the quote as it was
    // decided (the option still an option), in the same transaction.
    if (afterLog) await afterLog(tx, cur.id);
  });

  // 2026-12-27 (Elise) · a quote submitted, corrected or sent stops the quote
  // clock: the Quote Due Date goes. Never undoes the quote's own move.
  if (to !== 'draft') {
    await refreshQuoteDue(taskId, actor.id).catch((err) => console.error('[quotes] quote clock not refreshed', taskId, err));
  }

  // S5 · every quote transition moves a clock: submit STARTS quote_review_owed
  // (its `quote_submitted` activity row is the clock's start), while approve,
  // send and reject all leave pending_approval and therefore silence it.
  await evaluateForTask(taskId);

  const quote = await getQuote(taskId, actor);
  if (!quote) throw new ApiError('INTERNAL', 'Quote vanished mid-transition');
  return quote;
}

/**
 * UAT Wave C (M5): the work order's status follows the quote. After the quote
 * transition has committed, Send moves it to the "quote sent" status, the
 * client's approval and decline to theirs (quoteEventStatusName; a status that
 * does not exist, or a work order already further along, is left alone),
 * through changeStatus with source 'quote' — so the gates, the Ecotrak check,
 * the audit row (`via: 'quote'`) and the automations all run. Nothing is
 * pushed to the client system (D5). A refusal never undoes the quote action:
 * it comes back on the reply as `status_move`.
 */
async function followQuoteEvent(taskId: string, event: QuoteEvent, actor: ActingPrincipal): Promise<VisitStatusMove | null> {
  return moveForQuote(taskId, (current) => quoteEventStatusName(event, current), actor);
}

async function moveForQuote(
  taskId: string,
  targetFor: (current: string | null) => string | null,
  actor: ActingPrincipal,
): Promise<VisitStatusMove | null> {
  const cur = await query<{ name: string }>(
    `SELECT s.name FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1 LIMIT 1`,
    [taskId],
  );
  // 2026-12-24 (Elise): the quote never moves a completed work order.
  if (isCompletedLockStatus(cur.rows[0]?.name)) return null;
  const target = targetFor(cur.rows[0]?.name ?? null);
  if (!target) return null;
  const st = await query<{ id: string; name: string }>(
    `SELECT id::text AS id, name FROM status WHERE lower(name) = lower($1) LIMIT 1`,
    [target],
  );
  if (!st.rows[0]) return null;
  // Elise, 2026-11-30: On Site only while a technician is checked in, and the
  // quote does not take a work order off site — Send, the client's decision,
  // Submit for correction leave the status alone while a visit is checked in
  // (the quote act itself stands; the check-out moves the status).
  const { openVisitTypes } = await import('./statusGates.js');
  if ((await openVisitTypes({ query }, taskId)).length > 0) {
    return { status: st.rows[0].name, moved: false, reason: QUOTE_MOVE_WHILE_ON_SITE_REASON };
  }
  try {
    const { changeStatus } = await import('./workOrders.js');
    await changeStatus(taskId, st.rows[0].id, actor.id, undefined, 'quote');
    return { status: st.rows[0].name, moved: true, reason: null };
  } catch (err) {
    if (err instanceof ApiError) return { status: st.rows[0].name, moved: false, reason: err.message };
    throw err;
  }
}

/**
 * Elise, 2026-12-21 · Submit for correction and the approved photo, whichever
 * comes first. A quote submitted above the NTE with nobody on site moves the
 * work order to Quote Ready at the Submit; when the Quote Ready gate refused
 * that move (373526994: the only approved photo was removed and the new one
 * approved 15 s after the Submit), the move is tried again once a file is
 * approved (the gate asks for an approved before photo). A quote a manager
 * marked as correct in the meantime counts too: it is submitted and not sent. The same move as the Submit's (QUOTE_EVENT_FROM, nobody checked in,
 * the gate), signed by whoever approved the picture, `via: 'quote'`. Called
 * after the approval committed; it never throws and never undoes it.
 */
export async function moveToQuoteReadyAfterPhoto(taskId: string, actorId: string): Promise<void> {
  try {
    const q = await query<{ due: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM quote
                       WHERE task_id = $1
                         AND status IN ('pending_correction', 'pending_approval', 'approved')
                         AND correction_path = 'off_site') AS due`,
      [taskId],
    );
    if (!q.rows[0]?.due) return;
    await moveForQuote(
      taskId,
      (current) => quoteEventStatusName('submitted_for_correction', current),
      { id: actorId } as ActingPrincipal,
    );
  } catch (err) {
    console.error('[quotes] moveToQuoteReadyAfterPhoto failed', { taskId, message: (err as Error).message });
  }
}

/** The quote action's reply with the status move on it (re-read when the
    status moved, since the quote's wo_actions follow the work order). */
async function withStatusMove(taskId: string, quote: Quote, event: QuoteEvent, actor: ActingPrincipal): Promise<Quote> {
  const status_move = await followQuoteEvent(taskId, event, actor);
  const fresh = status_move?.moved ? ((await getQuote(taskId, actor)) ?? quote) : quote;
  return { ...fresh, status_move };
}

/**
 * 2026-12-03 (Elise) · the technician left while the increase asked on site was
 * still open. Sent and unanswered: the work order waits for approval. Not sent
 * yet: from here it is an ordinary quote above the NTE (Quote Ready). A
 * check-out that completed the job leaves it in Done. null = no increase open.
 */
export async function followIncreaseAfterCheckOut(
  taskId: string,
  outcome: string | null,
  actor: ActingPrincipal,
): Promise<VisitStatusMove | null> {
  const { openVisitTypes } = await import('./statusGates.js');
  if ((await openVisitTypes({ query }, taskId)).length > 0) return null;
  const r = await query<{ status: QuoteStatus }>(
    `UPDATE quote SET correction_path = 'off_site'
      WHERE task_id = $1 AND correction_path = 'ios'
        AND status IN ('pending_correction', 'pending_approval', 'approved', 'sent')
      RETURNING status`,
    [taskId],
  );
  const status = r.rows[0]?.status;
  if (!status || outcome === 'completed') return null;
  if (status !== 'sent') return followQuoteEvent(taskId, 'submitted_for_correction', actor);
  const waiting = QUOTE_EVENT_STATUS_NAME.sent;
  return moveForQuote(taskId, (current) => (current === waiting ? null : waiting), actor);
}

/** Elise, 2026-12-03 · a quote leaves the people writing it only with its Total
    Cost filled in or ticked TBD. Asked while it can still be typed; a
    quote already past that is never stuck on it. */
async function assertTotalCost(taskId: string, status: QuoteStatus): Promise<void> {
  if (status !== 'draft' && status !== 'pending_correction') return;
  const r = await query<{ missing: boolean }>(
    `SELECT (total_cost IS NULL AND is_cost_tbd IS NOT TRUE) AS missing FROM quote WHERE task_id = $1 LIMIT 1`,
    [taskId],
  );
  if (r.rows[0]?.missing) {
    throw new ApiError('CONFLICT', QUOTE_COST_REQUIRED_TEXT, { code: QUOTE_COST_REQUIRED_CODE });
  }
}

/** 0255 (Elise, 2026-12-22) · a quote that carries tax leaves the people writing
    it only with its sales tax % set, 0 included. Asked where the Total Cost is. */
async function assertSalesTaxSet(taskId: string, status: QuoteStatus): Promise<void> {
  if (status !== 'draft' && status !== 'pending_correction') return;
  const q = (await query<QuoteRow>(QUOTE_BY_TASK_SQL, [taskId])).rows[0];
  if (q && !q.sales_tax_set && quoteCarriesTax(q.billing_entity, q.tax_basis)) {
    throw new ApiError('CONFLICT', QUOTE_TAX_REQUIRED_TEXT, { code: QUOTE_TAX_REQUIRED_CODE });
  }
}

/** Elise, 2026-12-11 · every line of the round being written carries one of
    the five offered types before Submit (409 QUOTE_LINE_TYPE_UNLABELLED). */
async function assertLineTypesLabelled(taskId: string): Promise<void> {
  const r = await query<{ line_type: string | null }>(
    `SELECT l.line_type
       FROM quote q
       JOIN quote_section s ON s.quote_id = q.id AND s.deleted_at IS NULL
       JOIN quote_line l ON l.section_id = s.id
      WHERE q.task_id = $1
        AND s.round = (SELECT max(s2.round) FROM quote_section s2 WHERE s2.quote_id = q.id AND s2.deleted_at IS NULL)`,
    [taskId],
  );
  if (r.rows.some((row) => !isLabelledLineType(row.line_type))) {
    throw new ApiError('CONFLICT', QUOTE_LINE_TYPE_UNLABELLED_TEXT, { code: QUOTE_LINE_TYPE_UNLABELLED_CODE });
  }
}

/** How the quote is corrected as it stands now (total, NTE, who is on site). */
async function currentPath(taskId: string): Promise<QuotePath> {
  const res = await query<QuoteRow>(QUOTE_BY_TASK_SQL, [taskId]);
  const q = res.rows[0];
  if (!q) throw new ApiError('NOT_FOUND', 'No quote on this work order');
  return livePath(q, totalsFor(q, await loadSections(q.id, multOf(q))));
}

/** Elise, 2026-12-14 · the work order is a BFI job (QuoteRow.wo_bfi). */
async function bfiJob(taskId: string): Promise<boolean> {
  const res = await query<QuoteRow>(QUOTE_BY_TASK_SQL, [taskId]);
  return res.rows[0]?.wo_bfi === true;
}

/**
 * Submit (quotes:edit). Where it goes is `quoteSubmitTarget` (0092): a
 * dispatcher's draft → pending_correction ("Submit for correction"); a
 * manager's draft, or a quote a manager corrected → pending_approval
 * ("Submit for approval"). A dispatcher cannot submit a quote that waits
 * for correction (403 QUOTE_CORRECTION_PENDING) — that click is the
 * manager's, and it makes the manager the submitter of record, so D2 asks a
 * second manager to approve. Each submit stamps submitted_by / submitted_at.
 */
export async function submitQuote(taskId: string, actor: ActingPrincipal): Promise<Quote> {
  assertCanEdit(actor);
  await assertQuoteAllows(taskId, 'quote.submit', actor);
  const cur = await currentStatus(taskId);
  if (!cur) throw new ApiError('NOT_FOUND', 'No quote on this work order');
  const from: QuoteSubmitFrom[] = ['draft', 'pending_correction'];
  assertTransition(cur.status, from, 'pending_approval');
  const target = quoteSubmitTarget(actor.role, cur.status as QuoteSubmitFrom);
  if (!target) {
    throw forbidden(QUOTE_CORRECTION_PENDING_TEXT, { code: QUOTE_CORRECTION_PENDING_CODE, status: cur.status });
  }
  await assertTotalCost(taskId, cur.status);
  await assertLineTypesLabelled(taskId);
  await assertSalesTaxSet(taskId, cur.status);
  await assertNoTripCharged(taskId, cur.status);
  const path = await currentPath(taskId);
  const quote = await transition(taskId, [cur.status], target, QUOTE_SUBMIT_ACTION[target], actor, undefined,
    `submitted_by = $3, submitted_at = now(), correction_path = $4, doc_kind = ${DOC_KIND_SQL}`, [actor.id, path]);
  // Nothing an earlier submission left waiting for Teams outlives this one.
  await takeHeldIncrease(taskId);
  // 2026-11-16 (Elise): Submit for correction moves the work order to Quote
  // Ready without a status request (a refusal rides on status_move).
  // 2026-12-03: only a quote above the NTE with nobody on site moves it.
  if (path === 'off_site') return withStatusMove(taskId, quote, 'submitted_for_correction', actor);
  // Elise, 2026-12-23 · Request increase on site is posted to the Teams groups
  // that take NTE increases, from this person's account (never throws).
  if (path === 'ios') {
    // 2026-12-30: or kept for Mark as correct, when theirs go out once approved.
    const { postNteIncreaseToTeams, teamsSender } = await import('./teams.js');
    if (resolveTeamsTiming(actor.perms, 'increase') === 'approved') {
      await query(`UPDATE quote SET teams_increase_held_by = $2 WHERE task_id = $1`, [taskId, teamsSender(actor.id)]);
    } else quote.teams_note = await postNteIncreaseToTeams(taskId, actor);
  }
  // 0213: a finished job whose quote was the last thing missing becomes
  // Dispatcher Completed.
  return afterOpsCheck(taskId, quote, actor);
}

/** Mark as correct (quotes:approve) → approved. 2026-12-03 (Elise): its own
    click, separate from Send, and it never moves the work order's status.
    Under the NTE it is the last step; the job may then be Ops Completed.
    2026-10-27 (Elise): "1 dispatcher, then 1 manager, then the client". The
    manager approves a dispatcher's quote straight from correction, or their
    own straight from draft — no second manager (the 0083 D2 check on quotes
    is gone). pending_approval is still approved from, for a quote someone
    without the approve grant submitted. A quote approved from draft names
    the approver as its submitter; one corrected keeps the dispatcher's. */
export async function approveQuote(
  taskId: string,
  actor: ActingPrincipal,
  optionIndex: number | null = null,
  /** Elise, 2026-12-27 · optional, offered on an NTE increase: to the
      dispatcher, on the work order and as a reply in Teams. */
  note: string | null = null,
): Promise<Quote> {
  assertCanApprove(actor);
  await assertQuoteAllows(taskId, 'quote.approve', actor);
  // 2026-11-16 (Elise): the NTE override (cost over NTE) holds the MONEY —
  // payments — not the quote. The quote is how the NTE gets raised: it goes
  // to the client above the NTE and the client's yes sets the new NTE, which
  // then settles the override on its own (reconcileApprovalTasks).
  // The sending limit is asked by Send: an ATL corrects any quote.
  const cur = await currentStatus(taskId);
  if (cur) await assertTotalCost(taskId, cur.status);
  if (cur) await assertSalesTaxSet(taskId, cur.status);
  if (cur) await assertNoTripCharged(taskId, cur.status);
  const path = await currentPath(taskId);
  // Elise, 2026-12-14 · a BFI job is corrected by the manager and never decided
  // by the client: Mark as correct also takes a quote already SENT (the job
  // became BFI after it went out), and the round's proposed options come off
  // as a BFI decline takes them off (Restore removed options brings them back
  // once the quote is taken back to draft). Only the incurred work is billed.
  const bfi = await bfiJob(taskId);
  // Elise, 2026-12-09 · under the NTE the correction is the last word: the
  // option being done moves into Incurred (several = the manager picks one).
  const foldId = path === 'unte' && !bfi ? await optionToFold(taskId, actor, optionIndex) : null;
  const makers = await quoteDispatcherMakers(taskId);
  const { answerNteInTeams, nteMessagesToAnswer } = await import('./teams.js');
  const asked = await nteMessagesToAnswer(taskId, path !== 'unte');
  const quote = await transition(
    taskId,
    bfi ? [...QUOTE_APPROVABLE_FROM, 'sent'] : QUOTE_APPROVABLE_FROM,
    'approved',
    'quote_approved',
    actor,
    note
      ? async (tx) => {
          await addComment(tx, actor.id, taskId, `Quote marked as correct — ${note}`, false);
        }
      : undefined,
    bfi
      ? `approved_by = $3, submitted_by = COALESCE(submitted_by, $3), submitted_at = COALESCE(submitted_at, now()), correction_path = $4, doc_kind = ${DOC_KIND_SQL}, sent_by = NULL, sent_at = NULL`
      : `approved_by = $3, submitted_by = COALESCE(submitted_by, $3), submitted_at = COALESCE(submitted_at, now()), correction_path = $4, doc_kind = ${DOC_KIND_SQL}`,
    [actor.id, path],
    false,
    bfi
      ? async (tx, quoteId) => { await removeProposedForBfi(tx, quoteId); }
      : foldId
        ? (tx, quoteId) => foldOptionIntoIncurred(tx, quoteId, foldId, actor.id, true)
        : path === 'unte' ? dropEmptyOptions : undefined,
  );
  // 2026-12-08 (Elise): the manager corrected it — Quote Check is ticked, and
  // the ClickUp sync ticks ClickUp's Quote Check box with it.
  await setQuoteCheck(taskId, true, actor);
  // Elise, 2026-12-20 · the dispatcher who wrote it hears it was approved.
  await notifyQuoteDecided(taskId, makers, 'approved', note, actor);
  // Their increase goes to the group now; there is no earlier message to answer.
  const heldBy = await takeHeldIncrease(taskId);
  let teamsNote: string | null;
  if (heldBy && path !== 'unte') {
    const { postNteIncreaseToTeams } = await import('./teams.js');
    teamsNote = await postNteIncreaseToTeams(taskId, actor, heldBy);
  } else teamsNote = await answerNteInTeams(asked, 'approved', note, actor.id);
  if (teamsNote) quote.teams_note = teamsNote;
  if (path !== 'unte') return quote;
  // It never goes to the client, so the Client Quote field is filled here.
  await setClientQuoteFromSend(taskId, clientQuoteFieldText(quote.summary.pinned, quote.summary.auto), actor);
  const out = await afterOpsCheck(taskId, quote, actor);
  return teamsNote ? { ...out, teams_note: teamsNote } : out;
}

/** Who asked for an increase whose Teams message waits for the approval, taken
    off the quote in the same breath: it is posted, or forgotten, once. */
async function takeHeldIncrease(taskId: string): Promise<string | null> {
  const r = await query<{ by: string | null }>(
    `UPDATE quote q SET teams_increase_held_by = NULL
       FROM (SELECT id, teams_increase_held_by::text AS by FROM quote WHERE task_id = $1 FOR UPDATE) old
      WHERE q.id = old.id AND old.by IS NOT NULL
      RETURNING old.by`,
    [taskId],
  );
  return r.rows[0]?.by ?? null;
}

/** The quote was the last thing missing: the work order completes by itself
    (Ops Completed, or Dispatcher Completed while the manager's correction is
    still owed), or — a quote back in draft — Dispatcher Completed goes back to
    Done or BFI (0213). */
async function afterOpsCheck(taskId: string, quote: Quote, actor: ActingPrincipal): Promise<Quote> {
  const { autoFinishedStatus } = await import('./opsAuto.js');
  const moved = await autoFinishedStatus(taskId);
  if (moved.length === 0) return quote;
  return {
    ...((await getQuote(taskId, actor)) ?? quote),
    status_move: { status: moved[moved.length - 1].to, moved: true, reason: null },
  };
}

/** The statuses Mark as correct moves a quote from. */
const QUOTE_APPROVABLE_FROM: QuoteStatus[] = ['draft', 'pending_correction', 'pending_approval'];

/**
 * approved → sent (atl+). Stamps sent_by/sent_at, posts the client-visible
 * update to the WO feed, snapshots the revision and queues the ClickUp
 * ClientQuote push — all in the SAME transaction.
 *
 * 2026-12-03 (Elise): only a quote already marked as correct is sent, and one
 * under the NTE never is. The work order moves to Waiting for Approval, unless
 * a technician is on site (an increase asked on site moves nothing).
 *
 * 2026-11-14 (Elise, reversing 2026-11-04): a quote above the NTE IS sent.
 * The quote is how the client is asked for the higher amount, and their
 * approval writes the approved option's total into the Client NTE
 * (`setNteFromApproval`). The builder warns before the click
 * (`quoteOverNteWarning`); nothing here refuses it.
 */
export async function sendQuote(taskId: string, actor: ActingPrincipal): Promise<Quote> {
  // 2026-12-10 (Elise): OP Admin sends too (a manager still marks it correct).
  assertCanSend(actor);
  await assertQuoteAllows(taskId, 'quote.send', actor);
  // No NTE-override hold on the quote since 2026-11-16 (see approveQuote).
  await assertWithinSendLimit(taskId, actor);

  const cur = await currentStatus(taskId);
  if (!cur) throw new ApiError('NOT_FOUND', 'No quote on this work order');
  // Elise, 2026-12-14 · a BFI job's quote stops at the manager's correction.
  if (await bfiJob(taskId)) {
    throw conflict(QUOTE_BFI_NOT_SENT_TEXT, { code: QUOTE_BFI_NOT_SENT_CODE, status: cur.status });
  }
  if (QUOTE_APPROVABLE_FROM.includes(cur.status)) {
    throw conflict(QUOTE_NOT_CORRECTED_TEXT, { code: QUOTE_NOT_CORRECTED_CODE, status: cur.status });
  }

  await assertNoTripCharged(taskId, cur.status);

  // Read the numbers on the pool BEFORE the transaction opens: a read that
  // needs no lock (an approved quote is no longer editable).
  const pre = await getQuote(taskId, actor);
  if (!pre) throw new ApiError('NOT_FOUND', 'No quote on this work order');
  if (pre.status === 'approved' && pre.correction_path === 'unte') {
    throw conflict(QUOTE_UNDER_NTE_TEXT, { code: QUOTE_UNDER_NTE_CODE });
  }
  // On site or not is asked again now; the NTE may have been raised since the
  // quote was corrected, and it still goes.
  const live = await currentPath(taskId);
  const path: QuotePath = live === 'unte' ? pre.correction_path : live;
  const summaryText = pre.summary.pinned ?? pre.summary.auto;
  const firstLine = summaryText.split('\n').find((l) => l.trim().length > 0) ?? pre.wo_number;
  // M4 (Wave C): this is THE client-visible quote message, posted when the
  // quote goes to the client — nothing client-visible is posted on submit or
  // on the internal approval. Worded as the send it is.
  const body = `Quote for ${money(pre.totals.grand_total)} sent to the client for approval — ${firstLine.trim()}`;

  const sent = await transition(
    taskId,
    ['approved'],
    'sent',
    'quote_sent',
    actor,
    async (tx, quoteId) => {
      await addComment(tx, actor.id, taskId, body, true, { quote_id: quoteId });
      await snapshot(tx, pre, 'sent', actor.id);
      await enqueueOutbox(tx, 'quote.sent', 'quote', quoteId, {
        task_id: taskId,
        wo_number: pre.wo_number,
        summary: summaryText,
        grand_total: pre.totals.grand_total,
      });
    },
    // 0213: a quote declined and re-quoted goes out as a new answer.
    // 0245: the first send fixes what the tax is charged on, for good.
    // 0268: each send takes the next number of its kind.
    `sent_by = $3, sent_at = now(), correction_path = $4, client_decline_kind = NULL, tax_basis = COALESCE(tax_basis, $5),
     doc_kind = ${DOC_KIND_SQL},
     doc_number = 1 + CASE WHEN ${DOC_KIND_SQL} = 'increase' THEN increases_sent ELSE proposals_sent END,
     proposals_sent = proposals_sent + CASE WHEN ${DOC_KIND_SQL} = 'proposal' THEN 1 ELSE 0 END,
     increases_sent = increases_sent + CASE WHEN ${DOC_KIND_SQL} = 'increase' THEN 1 ELSE 0 END`,
    [actor.id, path, pre.tax_basis],
  );
  await setClientQuoteFromSend(taskId, clientQuoteFieldText(pre.summary.pinned, pre.summary.auto), actor);
  return path === 'ios' ? sent : withStatusMove(taskId, sent, 'sent', actor);
}

/**
 * 2026-12-02 (Elise): the Client Quote field holds the quote alone — not the
 * summary's header block (client / store / place, the Ref line, the WO
 * description), which is everything before the first blank line of the
 * generated summary. A pinned summary loses that block only when it starts
 * with the very same header; otherwise it is kept whole.
 */
export function clientQuoteFieldText(pinned: string | null, auto: string): string {
  // A work order with no client, place, ref or title has no header: the
  // summary then starts with its blank line, and nothing is cut.
  const cut = auto.startsWith('\n') ? -1 : auto.indexOf('\n\n');
  const header = cut >= 0 ? auto.slice(0, cut) : '';
  const text = pinned ?? auto;
  if (header && text.startsWith(header + '\n\n')) return text.slice(header.length + 2).trim();
  return text.trim();
}

/** The work order's Quote Check box (AR section; ClickUp's "Quote Check"). */
export const QUOTE_CHECK_FIELD_KEY = 'Quote Check';

/**
 * 2026-12-08 (Elise): Mark as correct ticks Quote Check, as the manager's
 * edit — audited, and the ClickUp sync ticks ClickUp's Quote Check box like
 * any change made in OBI. Every correction path (under the NTE, increase on
 * site, off site). Sending the quote back to the dispatcher (rejectQuote)
 * unticks it, and the next Mark as correct ticks it again. After the commit;
 * never undoes the quote act.
 */
async function setQuoteCheck(taskId: string, value: boolean, actor: ActingPrincipal): Promise<void> {
  try {
    const { updateWorkOrderFields } = await import('./woFieldValues.js');
    await updateWorkOrderFields(taskId, { [`fields.${QUOTE_CHECK_FIELD_KEY}`]: value }, actor.id);
  } catch (err) {
    console.error('[quotes] could not set Quote Check', {
      task_id: taskId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

/** The work order's Client Quote field (All fields; ClickUp's "Client Quote"). */
export const CLIENT_QUOTE_FIELD_KEY = 'Client Quote';

/**
 * 2026-12-02 (Elise): sending the quote to the client writes the text the
 * client got (the summary, pinned or generated) into the Client Quote field,
 * as the sender's edit — so it is audited, and the ClickUp sync sends it to
 * ClickUp's Client Quote like any change made in OBI. Each send overwrites it
 * (a later round's send carries that round's text). After the commit; never
 * undoes the send. 0228: while No Charge is ticked the field keeps reading
 * "No Charge" — no send, correction or Ops Completed writes over it.
 */
async function setClientQuoteFromSend(taskId: string, text: string, actor: ActingPrincipal): Promise<void> {
  const value = text.trim();
  if (!value) return;
  try {
    const { noChargeTaskIds } = await import('./statusGates.js');
    if ((await noChargeTaskIds({ query }, [taskId])).has(taskId)) return;
    const { updateWorkOrderFields } = await import('./woFieldValues.js');
    await updateWorkOrderFields(taskId, { [`fields.${CLIENT_QUOTE_FIELD_KEY}`]: value }, actor.id);
  } catch (err) {
    console.error('[quotes] could not write the Client Quote field', {
      task_id: taskId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * 2026-12-03 (Elise): a work order entering Ops Completed sends its quote to
 * ClickUp. The quote as it stands goes into the Client Quote field, like Send
 * to client, and the ClickUp sync carries it on. Called by dispatchAutomations
 * after the commit, so a single move, an approved request and bulk edit all do
 * it. A work order with no quote in OBI (an imported Client Quote), or one a
 * manager has not been through, keeps the field as it is. Never throws.
 */
export async function fillClientQuoteOnOpsCompleted(event: AutomationEvent): Promise<void> {
  const entered = (event.changes ?? []).some(
    (c) => c.field === 'status_id' && isOpsCompletedStatus((c.after as { status_name?: string } | null)?.status_name),
  );
  if (!entered) return;
  try {
    const cur = await currentStatus(event.taskId);
    if (!quoteCorrected(cur?.status)) return;
    // Signed by whoever moved the work order.
    const moved = await query<{ actor: string }>(
      `SELECT actor_principal_id::text AS actor FROM activity_log
        WHERE entity_type = 'task' AND entity_id = $1::text AND field = 'status_id'
        ORDER BY id DESC LIMIT 1`,
      [event.taskId],
    );
    const { loadPrincipalById } = await import('./auth.js');
    const { actingFromPrincipal } = await import('./activity.js');
    const mover = await loadPrincipalById(moved.rows[0]?.actor);
    if (!mover) return;
    const actor = actingFromPrincipal(mover);
    const quote = await getQuote(event.taskId, actor);
    if (!quote) return;
    await setClientQuoteFromSend(event.taskId, clientQuoteFieldText(quote.summary.pinned, quote.summary.auto), actor);
  } catch (err) {
    console.error('[quotes] could not send the quote on Ops Completed', {
      task_id: event.taskId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * pending_correction | pending_approval | approved → draft (atl+), with the
 * reviewer's note landing as an INTERNAL comment (it is feedback for the
 * dispatcher, never for the client). `rev` bumps: the quote that comes back
 * is a new revision.
 */
export async function rejectQuote(
  taskId: string,
  note: string,
  actor: ActingPrincipal,
): Promise<Quote> {
  assertCanApprove(actor);
  await assertQuoteAllows(taskId, 'quote.approve', actor);
  // Elise, 2026-12-14 · on a BFI job a quote sent before the job became BFI
  // can be sent back to the dispatcher too: the client is not asked any more.
  const fromSent = await bfiJob(taskId);
  // Read before the transition: sending back clears submitted_by.
  const makers = await quoteDispatcherMakers(taskId);
  const { answerNteInTeams, nteMessagesToAnswer } = await import('./teams.js');
  const asked = await nteMessagesToAnswer(taskId, true);
  const quote = await transition(
    taskId,
    fromSent ? ['pending_correction', 'pending_approval', 'approved', 'sent'] : ['pending_correction', 'pending_approval', 'approved'],
    'draft',
    'quote_rejected',
    actor,
    async (tx) => {
      await addComment(tx, actor.id, taskId, `Quote returned to draft — ${note}`, false);
    },
    'rev = rev + 1, approved_by = NULL, submitted_by = NULL, submitted_at = NULL, correction_path = NULL, sent_by = NULL, sent_at = NULL',
  );
  // 2026-12-08 (Elise): sent back = no longer corrected — Quote Check unticked
  // (ClickUp's with it) until the next Mark as correct.
  await setQuoteCheck(taskId, false, actor);
  // Elise, 2026-12-20 · the dispatcher who wrote it hears why it came back.
  await notifyQuoteDecided(taskId, makers, 'rejected', note, actor);
  await takeHeldIncrease(taskId);
  const teamsNote = await answerNteInTeams(asked, 'rejected', note, actor.id);
  // 2026-11-13 (Elise): the work order goes back to Waiting for Quote (from
  // Quote Ready and the approval statuses; a refusal rides on status_move).
  const moved = await withStatusMove(taskId, quote, 'manager_rejected', actor);
  // 0213: sent back from Dispatcher Completed → Done or BFI.
  const out = moved.status_move?.moved ? moved : await afterOpsCheck(taskId, moved, actor);
  return teamsNote ? { ...out, teams_note: teamsNote } : out;
}

/**
 * any locked status → draft (Elise, 2026-12-10; always, 2026-12-16): a TL, ATL
 * or above (`mayUnlockQuote`) unlocks a quote so it can be edited again,
 * whatever the work order's status and whether or not the client answered.
 * Like Send back to dispatcher with no note: a new revision, Quote Check
 * unticked, the work order back to Waiting for Quote. A quote already sent is
 * withdrawn from the client on the way (the client-visible "withdrawn" update
 * and the ClickUp clear, as Withdraw does). One the client had approved loses
 * that decision (it stays in the history and the Logs): the client is not told
 * and the NTE is left as it is.
 */
export async function unlockQuote(taskId: string, actor: ActingPrincipal): Promise<Quote> {
  if (!mayUnlockQuote(actor.role, actor.isSuperAdmin)) {
    throw forbidden(QUOTE_UNLOCK_FORBIDDEN_TEXT, { code: 'QUOTE_UNLOCK_FORBIDDEN' });
  }
  await assertQuoteAllows(taskId, 'quote.edit', actor);
  const cur = await currentStatus(taskId);
  if (!cur) throw new ApiError('NOT_FOUND', 'No quote on this work order');
  // A draft whose earlier work is locked (a later round): that part is opened.
  // Nothing was submitted, so the statuses and Quote Check stay as they are.
  if (cur.status === 'draft' && (await getQuote(taskId, actor))?.sections.some(sectionHeld)) {
    return transition(taskId, ['draft'], 'draft', 'quote_unlocked', actor, async (tx, quoteId) => {
      await openWholeQuote(tx, quoteId, actor.id);
      await addComment(tx, actor.id, taskId, 'Quote unlocked: the incurred part can be edited again.', false);
    }, 'rev = rev + 1');
  }
  if (!QUOTE_UNLOCKABLE_STATUSES.includes(cur.status)) {
    throw conflict('This quote is not locked', { code: 'QUOTE_NOT_LOCKED', status: cur.status });
  }
  // A BFI job's client is not asked any more, so nothing is withdrawn from them.
  const wasSent = cur.status === 'sent' && !(await bfiJob(taskId));
  const wasApproved = cur.status === 'client_approved';
  const quote = await transition(
    taskId,
    QUOTE_UNLOCKABLE_STATUSES as QuoteStatus[],
    'draft',
    'quote_unlocked',
    actor,
    async (tx, quoteId) => {
      if (wasSent) {
        await addComment(tx, actor.id, taskId, 'Quote withdrawn — a revised quote will follow.', true, { quote_id: quoteId });
        await enqueueOutbox(tx, 'quote.cancelled', 'quote', quoteId, { task_id: taskId });
      }
      await openWholeQuote(tx, quoteId, actor.id);
      await addComment(tx, actor.id, taskId, 'Quote unlocked and back to draft to edit.', false);
    },
    `rev = rev + 1, approved_by = NULL, submitted_by = NULL, submitted_at = NULL, sent_by = NULL, sent_at = NULL, correction_path = NULL${
      wasApproved
        ? ', approved_section_id = NULL, client_decided_at = NULL, client_decided_by = NULL, client_decision_note = NULL, client_approved_on_site = false, client_decision_attachment_id = NULL'
        : ''
    }`,
  );
  await takeHeldIncrease(taskId);
  await setQuoteCheck(taskId, false, actor);
  const moved = await withStatusMove(taskId, quote, 'manager_rejected', actor);
  return moved.status_move?.moved ? moved : afterOpsCheck(taskId, moved, actor);
}

/** Unlock's sections: the whole quote is written in one round again, Incurred
    included (WOT2066771, Elise 2026-12-16: Add proposed work had locked it).
    What the client approved in any round is moved into Incurred first, as an
    approval does today; an earlier round's options that were not approved come
    off (they stay in the quote's history); the current round's stay proposed. */
async function openWholeQuote(tx: Queryable, quoteId: string, actorId: string): Promise<void> {
  const top = await tx.query<{ round: number }>(
    `SELECT COALESCE(max(round), 1)::int AS round FROM quote_section WHERE quote_id = $1 AND deleted_at IS NULL`,
    [quoteId],
  );
  const approved = await tx.query<{ id: string }>(
    `SELECT id::text AS id FROM quote_section
      WHERE quote_id = $1 AND kind = 'option' AND approved_at IS NOT NULL AND deleted_at IS NULL
      ORDER BY round, position`,
    [quoteId],
  );
  for (const o of approved.rows) await foldOptionIntoIncurred(tx, quoteId, o.id, actorId, false);
  await tx.query(
    `UPDATE quote_section SET deleted_at = now()
      WHERE quote_id = $1 AND kind = 'option' AND round < $2 AND deleted_at IS NULL`,
    [quoteId, top.rows[0]?.round ?? 1],
  );
  await tx.query(`UPDATE quote_section SET locked = false, round = 1 WHERE quote_id = $1 AND deleted_at IS NULL`, [quoteId]);
}

/** The statuses the submitter may take a quote back from (2026-11-10). */
const QUOTE_RETRACTABLE_FROM: QuoteStatus[] = ['pending_correction', 'pending_approval'];
/** Elise, 2026-12-14 · on a BFI job any dispatcher (quotes edit) takes it back,
    also once the manager corrected it or after it went to the client. */
const QUOTE_BFI_RETRACTABLE_FROM: QuoteStatus[] = ['pending_correction', 'pending_approval', 'approved', 'sent'];

/**
 * pending_correction | pending_approval → draft (quotes:edit), Elise
 * 2026-11-10: the dispatcher who submitted a quote may take it back to edit
 * it, until a manager approves or sends it. Only the submitter of record
 * (`submitted_by`; a super admin always); a manager who wants changes uses
 * Reject with note. The rev does not move (nobody reviewed it) and an
 * internal comment says who took it back.
 */
export async function retractQuote(taskId: string, actor: ActingPrincipal): Promise<Quote> {
  assertCanEdit(actor);
  await assertQuoteAllows(taskId, 'quote.edit', actor);
  const head = await query<{ status: QuoteStatus; submitted_by: string | null }>(
    `SELECT status, submitted_by::text AS submitted_by FROM quote WHERE task_id = $1 LIMIT 1`,
    [taskId],
  );
  const q = head.rows[0];
  if (!q) throw new ApiError('NOT_FOUND', 'No quote on this work order');
  const bfi = await bfiJob(taskId);
  const from = bfi ? QUOTE_BFI_RETRACTABLE_FROM : QUOTE_RETRACTABLE_FROM;
  if (!from.includes(q.status)) {
    throw conflict(
      bfi
        ? 'Only a quote submitted, corrected or sent can be taken back'
        : 'Only a quote waiting for correction or approval can be taken back — once it is approved or sent, ask a manager',
      { code: 'QUOTE_NOT_RETRACTABLE', status: q.status },
    );
  }
  if (!bfi && q.submitted_by !== actor.id && !actor.isSuperAdmin) {
    throw forbidden('Only the person who submitted this quote can take it back', { code: 'QUOTE_NOT_YOURS' });
  }
  const wasCorrected = q.status === 'approved' || q.status === 'sent';
  const back = await transition(
    taskId,
    from,
    'draft',
    'quote_retracted',
    actor,
    async (tx) => {
      await addComment(tx, actor.id, taskId, 'Quote taken back to draft to edit.', false);
    },
    wasCorrected
      ? 'rev = rev + 1, approved_by = NULL, submitted_by = NULL, submitted_at = NULL, correction_path = NULL, sent_by = NULL, sent_at = NULL'
      : 'approved_by = NULL, submitted_by = NULL, submitted_at = NULL, correction_path = NULL',
  );
  await takeHeldIncrease(taskId);
  // A correction undone: Quote Check is unticked, as when a manager sends it back.
  if (wasCorrected) await setQuoteCheck(taskId, false, actor);
  // Elise, 2026-12-27 · as when a manager sends it back: the work order returns
  // to Waiting for Quote (from Quote Ready and the approval statuses), directly.
  const moved = await withStatusMove(taskId, back, 'manager_rejected', actor);
  // 0213: taken back from Dispatcher Completed → Done or BFI.
  return moved.status_move?.moved ? moved : afterOpsCheck(taskId, moved, actor);
}

/**
 * sent → approved (atl+) — Yoda CancelSubmission. The client-facing record is
 * not erased: a client-visible "withdrawn" update follows the original, and the
 * ClickUp ClientQuote field clear is queued.
 */
export async function cancelSubmission(taskId: string, actor: ActingPrincipal): Promise<Quote> {
  assertCanApprove(actor);
  await assertQuoteAllows(taskId, 'quote.send', actor);
  return transition(
    taskId,
    ['sent'],
    'approved',
    'quote_submission_cancelled',
    actor,
    async (tx, quoteId) => {
      await addComment(tx, actor.id, taskId, 'Quote withdrawn — a revised quote will follow.', true, { quote_id: quoteId });
      await enqueueOutbox(tx, 'quote.cancelled', 'quote', quoteId, { task_id: taskId });
    },
    'sent_by = NULL, sent_at = NULL',
  );
}

export interface ClientApproveInput {
  /** The option the client chose — a live option of the current round. */
  section_id?: string | null;
  /** Elise, 2026-12-16 · or the options, when the client approved several. */
  section_ids?: readonly string[] | null;
  note?: string | null;
  /** Yoda SubmitOnSite path: the approval was given on site, not through the CMMS. */
  on_site?: boolean;
  /** M6 (Wave C): a file on this work order that records the approval (the
      client's email, a signed quote). A note or this is required. */
  attachment_id?: string | null;
}

/** What the client pays for the options they approved together: incurred work
    plus all of them, taxed once. One option = its own price. */
function approvedOptionsTotal(quote: Quote, picked: readonly string[]): number {
  const one = quote.totals.option_totals.find((o) => o.section_id === picked[0]);
  if (picked.length < 2) return one ? one.grand_total : quote.totals.grand_total;
  const merged = computeQuoteTotals({
    sections: mergePickedOptions(totalsSections(quote.sections, quote.current_round), (s) => picked.includes(s.id)),
    sales_tax_pct: quote.sales_tax_pct,
    total_rule: quote.total_rule,
    approved_section_id: picked[0],
    total_cost: null,
    nte: null,
    ot_multiplier: quote.rates?.ot_multiplier,
    tax_applies: quote.tax_applies,
    tax_basis: quote.tax_basis,
  });
  return merged.option_totals.find((o) => o.section_id === picked[0])?.grand_total ?? merged.grand_total;
}

/**
 * sent → client_approved — Yoda ActionEngine.ApproveAsync + the
 * SwitchIsAdminApproved SQL: the chosen option is approved (or several, Elise
 * 2026-12-16), every section of the round is LOCKED, the unapproved sibling
 * options are soft-deleted, and the approved lines become INCURRED. Posts the
 * client-visible approval, snapshots the revision, queues the Teams ✅ /
 * ClickUp comment.
 */
export async function clientApproveQuote(
  taskId: string,
  input: ClientApproveInput,
  actor: ActingPrincipal,
): Promise<Quote> {
  const snap = await assertQuoteAllows(taskId, 'quote.client_decide', actor);
  assertCanClientDecide(actor, snap);
  // 2026-11-16 (Elise): no NTE-override hold here — the client's yes is what
  // raises the NTE (setNteFromApproval), which settles the override.

  const pre = await getQuote(taskId, actor);
  if (!pre) throw new ApiError('NOT_FOUND', 'No quote on this work order');
  const asked = new Set(input.section_ids?.length ? input.section_ids : input.section_id ? [input.section_id] : []);
  const roundOptions = pre.sections.filter((s) => s.kind === 'option' && s.round === pre.current_round);
  // In the quote's own order, whatever order they were ticked in.
  const picked = roundOptions.filter((s) => asked.has(s.id));
  if (picked.length === 0 || picked.length !== asked.size) {
    throw badRequest('Pick one or more of the current round’s proposed options', {
      code: QUOTE_OPTION_REQUIRED_CODE,
      section_ids: [...asked],
      options: roundOptions.map((s) => s.id),
    });
  }
  const pickedIds = picked.map((s) => s.id);
  // M6 (Wave C): the client's yes is recorded with its evidence — a note
  // (who approved, the PO number, how) or a file on this work order — like a
  // decline needs its reason.
  const evidenceNote = input.note?.trim() || null;
  let evidenceFile: { id: string; file_name: string } | null = null;
  if (input.attachment_id) {
    const f = await query<{ id: string; file_name: string }>(
      `SELECT id::text AS id, file_name FROM attachment
        WHERE id = $1 AND task_id = $2 AND review_status <> 'declined' LIMIT 1`,
      [input.attachment_id, taskId],
    );
    if (!f.rows[0]) {
      throw badRequest('That file is not on this work order', { code: CLIENT_APPROVAL_EVIDENCE_CODE, attachment_id: input.attachment_id });
    }
    evidenceFile = f.rows[0];
  }
  if (!evidenceNote && !evidenceFile) {
    throw badRequest('Say how the client approved (a note) or attach their approval before recording it', {
      code: CLIENT_APPROVAL_EVIDENCE_CODE,
    });
  }
  const amount = approvedOptionsTotal(pre, pickedIds);
  const noteText = `${evidenceNote ? ` — ${evidenceNote}` : ''}${evidenceFile ? ` (approval on file: ${evidenceFile.file_name})` : ''}`;
  const body = `Client approved ${joinOptionLabels(picked.map((o) => `${o.label}${o.name ? ` (${o.name})` : ''}`))} for ${money(amount)}${input.on_site ? ' (on site)' : ''}${noteText}`;

  const approved = await transition(
    taskId,
    ['sent'],
    'client_approved',
    'quote_client_approved',
    actor,
    async (tx, quoteId) => {
      await tx.query(
        `UPDATE quote_section SET approved_at = now(), approved_by = $1, locked = true WHERE id = ANY($2::uuid[])`,
        [actor.id, pickedIds],
      );
      await tx.query(
        `UPDATE quote_section SET locked = true WHERE quote_id = $1 AND round = $2 AND deleted_at IS NULL`,
        [quoteId, pre.current_round],
      );
      // Yoda step 4 — soft-delete the OTHER unapproved options in the same round.
      await tx.query(
        `UPDATE quote_section SET deleted_at = now()
          WHERE quote_id = $1 AND round = $2 AND kind = 'option' AND id <> ALL($3::uuid[]) AND approved_at IS NULL AND deleted_at IS NULL`,
        [quoteId, pre.current_round, pickedIds],
      );
      await addComment(tx, actor.id, taskId, body, true, {
        quote_id: quoteId,
        section_id: pickedIds[0],
        ...(pickedIds.length > 1 ? { section_ids: pickedIds } : {}),
        ...(evidenceFile ? { attachment_id: evidenceFile.id } : {}),
      });
      await snapshot(tx, pre, 'client_approved', actor.id);
      await enqueueOutbox(tx, 'quote.client_approved', 'quote', quoteId, {
        task_id: taskId,
        wo_number: pre.wo_number,
        option: joinOptionLabels(picked.map((o) => o.label)),
        grand_total: amount,
        approved_by: actor.name,
        on_site: input.on_site === true,
      });
    },
    'approved_section_id = $3, client_decided_at = now(), client_decided_by = $4, client_decision_note = $5, client_approved_on_site = $6, client_decision_attachment_id = $7',
    [pickedIds[0], actor.id, evidenceNote, input.on_site === true, evidenceFile?.id ?? null],
    false,
    // Elise, 2026-12-09 · the approved work becomes incurred work (each
    // approved option in turn, 2026-12-16).
    async (tx, quoteId) => {
      for (const option of picked) await foldOptionIntoIncurred(tx, quoteId, option.id, actor.id, false);
    },
  );
  await setNteFromApproval(taskId, amount, actor);
  return afterOpsCheck(taskId, await withStatusMove(taskId, approved, 'client_approved', actor), actor);
}

/**
 * 2026-10-27 (Elise): "whenever a quote is approved, change the NTE to that
 * approved amount". After the client's yes commits, the work order's Client
 * NTE becomes the approved option's grand total (incurred work of earlier
 * rounds included — the Yoda total rule). Written through the ordinary field
 * path, so it is audited as the recorder's edit, mirrored to task.nte, and
 * the cost-vs-NTE rules run on it. Never undoes the approval: a refusal is
 * logged and the NTE is left as it was.
 */
async function setNteFromApproval(taskId: string, amount: number, actor: ActingPrincipal): Promise<void> {
  if (!Number.isFinite(amount) || amount < 0) return;
  try {
    // 2026-11-16: a work order whose NTE follows Ecotrak keeps Ecotrak's
    // figure — the client raises it there and the sync brings it in.
    const { isNteSynced } = await import('./nteSync.js');
    if (await isNteSynced(taskId)) return;
    const { updateWorkOrderFields } = await import('./woFieldValues.js');
    await updateWorkOrderFields(taskId, { [`fields.${QUOTE_NTE_KEY}`]: Math.round(amount * 100) / 100 }, actor.id);
  } catch (err) {
    console.error('[quotes] could not set the NTE from the approved quote', {
      task_id: taskId,
      message: err instanceof Error ? err.message : String(err),
    });
    return;
  }
  // 2026-11-16 (Elise) · the client's yes also settles any manual NTE
  // increase request still open, so the two never block each other.
  const { settleNteRequestsFromApproval } = await import('./woRecord.js');
  await settleNteRequestsFromApproval(taskId, Math.round(amount * 100) / 100, actor);
}

/** The work order's Client NTE (the bag key woRecord.ts writes too). */
const QUOTE_NTE_KEY = '16. Client NTE 🔴';

/**
 * 2026-11-04 (Elise): a person's move into Approved IS the client's yes —
 * the option the client approved is recorded on the quote exactly as Record
 * client decision — approved does it (locked, incurred for later rounds, the
 * NTE set to its price). Asked BEFORE the status moves, so a refusal moves
 * nothing: a quote not yet sent is 409 QUOTE_NOT_SENT, the note ("how did
 * the client approve?") is required, and with several options the one or ones the
 * client picked (400 QUOTE_OPTION_REQUIRED). Returns the step the route runs
 * after the move, or null when there is no quote to decide (none, or the
 * client already decided it).
 */
export async function planApprovedMove(
  taskId: string,
  input: { note?: string | null; section_id?: string | null; section_ids?: readonly string[] | null },
  actor: ActingPrincipal,
): Promise<(() => Promise<Quote>) | null> {
  const quote = await getQuote(taskId, actor);
  const plan = approvedMovePlan(quote);
  if (plan.kind === 'move') return null;
  if (plan.kind === 'not_sent') {
    throw conflict(QUOTE_NOT_SENT_TEXT, { code: QUOTE_NOT_SENT_CODE, quote_status: plan.status });
  }
  const note = input.note?.trim() || null;
  if (!note) {
    throw badRequest('Say how the client approved before moving the work order to Approved', {
      code: STATUS_APPROVAL_NOTE_CODE,
    });
  }
  const asked = input.section_ids?.length ? input.section_ids : input.section_id ? [input.section_id] : [];
  const sectionIds = plan.options.length === 1 ? [plan.options[0].id] : asked;
  if (sectionIds.length === 0 || !sectionIds.every((id) => plan.options.some((o) => o.id === id))) {
    throw badRequest(QUOTE_OPTION_REQUIRED_TEXT, { code: QUOTE_OPTION_REQUIRED_CODE, options: plan.options });
  }
  const snap = await assertQuoteAllows(taskId, 'quote.client_decide', actor);
  assertCanClientDecide(actor, snap);
  return () => clientApproveQuote(taskId, { section_ids: sectionIds, note }, actor);
}

export interface ClientDeclineInput {
  note: string;
  /** Decline ONE option (Yoda DeclineAsync); omitted = the whole round.
      A BFI decline is always the whole round. */
  section_id?: string | null;
  /** 0109 (Elise, 2026-10-29): challenged (default) or bill for incurred only. */
  kind?: QuoteDeclineKind;
}

/**
 * sent → client_declined — Yoda DeclineAsync: the rejection message lands on
 * the option(s), the round is locked, the ClickUp ClientQuote clear is queued.
 *
 * 0109 (Elise, 2026-10-29), two kinds:
 *  - challenged: the dispatcher re-quotes by opening a new round; the work
 *    order goes back to Waiting for Quote.
 *  - bfi (bill for incurred only, whole round): a copy of the quote as the
 *    client saw it goes to quote_revision_snapshot, the round's unapproved
 *    options come off the live quote (deleted_at + bfi_removed_at, so
 *    restoreBfiOptions brings exactly those back) and the total becomes the
 *    incurred work. After the commit Bill For Incurred is ticked (before the
 *    status move, so Ops Completed asks for the BFI proof) and the work order
 *    moves to Done; a gate refusal never undoes the decline and
 *    rides on the reply as status_move.
 */
export async function clientDeclineQuote(
  taskId: string,
  input: ClientDeclineInput,
  actor: ActingPrincipal,
): Promise<Quote> {
  const snap = await assertQuoteAllows(taskId, 'quote.client_decide', actor);
  assertCanClientDecide(actor, snap);

  const pre = await getQuote(taskId, actor);
  if (!pre) throw new ApiError('NOT_FOUND', 'No quote on this work order');
  const roundOptions = pre.sections.filter((s) => s.kind === 'option' && s.round === pre.current_round);
  const target = input.section_id ? roundOptions.find((s) => s.id === input.section_id) : null;
  if (input.section_id && !target) {
    throw badRequest('section_id must be one of the current round’s proposed options', {
      section_id: input.section_id,
    });
  }
  const kind: QuoteDeclineKind = input.kind ?? 'challenged';
  if (kind === 'bfi' && target) {
    throw badRequest('Bill for incurred only applies to the whole quote, not one option', {
      section_id: input.section_id,
    });
  }
  const note = input.note.trim();
  const kindText = ` (${QUOTE_DECLINE_KIND_LABEL[kind].toLowerCase()})`;
  const body = target
    ? `Client declined ${target.label}${target.name ? ` (${target.name})` : ''}${kindText} — ${note}`
    : `Client declined the quote${kindText} — ${note}`;

  const declined = await transition(
    taskId,
    ['sent'],
    'client_declined',
    'quote_client_declined',
    actor,
    async (tx, quoteId) => {
      if (target) {
        await tx.query(`UPDATE quote_section SET rejection_note = $1 WHERE id = $2`, [note, target.id]);
      } else {
        await tx.query(
          `UPDATE quote_section SET rejection_note = $1 WHERE quote_id = $2 AND round = $3 AND kind = 'option' AND deleted_at IS NULL`,
          [note, quoteId, pre.current_round],
        );
      }
      await tx.query(
        `UPDATE quote_section SET locked = true WHERE quote_id = $1 AND round = $2 AND deleted_at IS NULL`,
        [quoteId, pre.current_round],
      );
      await addComment(tx, actor.id, taskId, body, false, { quote_id: quoteId });
      // The copy is taken BEFORE a BFI removal: the quote as the client saw it.
      await snapshot(tx, pre, 'client_declined', actor.id);
      if (kind === 'bfi') {
        await tx.query(
          `UPDATE quote_section SET deleted_at = now(), bfi_removed_at = now()
            WHERE quote_id = $1 AND round = $2 AND kind = 'option' AND approved_at IS NULL AND deleted_at IS NULL`,
          [quoteId, pre.current_round],
        );
      }
      await enqueueOutbox(tx, 'quote.client_declined', 'quote', quoteId, {
        task_id: taskId,
        wo_number: pre.wo_number,
        note,
        kind,
      });
    },
    'client_decided_at = now(), client_decided_by = $3, client_decision_note = $4, client_decline_kind = $5',
    [actor.id, note, kind],
  );
  // 0213 (Elise, 2026-12-07): whatever the kind, the quote goes back to the
  // dispatcher as a draft — the declined round unlocked (a BFI one without its
  // proposed options), to edit and submit for correction again. The decision
  // stays on the quote (client_decided_*, client_decline_kind) and in its
  // snapshot.
  await transition(
    taskId,
    ['client_declined'],
    'draft',
    'quote_returned_to_dispatcher',
    actor,
    async (tx, quoteId) => {
      await tx.query(
        `UPDATE quote_section SET locked = false
          WHERE quote_id = $1 AND round = $2 AND deleted_at IS NULL AND approved_at IS NULL`,
        [quoteId, pre.current_round],
      );
      await addComment(tx, actor.id, taskId, 'Quote back to draft for the dispatcher to edit and submit again.', false, {
        quote_id: quoteId,
      });
    },
    'rev = rev + 1, approved_by = NULL, submitted_by = NULL, submitted_at = NULL, correction_path = NULL, sent_by = NULL, sent_at = NULL',
  );
  if (kind === 'bfi') await setBfiFlag(taskId, true, actor);
  const back = (await getQuote(taskId, actor)) ?? declined;
  const moved = await withStatusMove(taskId, back, quoteDeclineEvent(kind), actor);
  // 2026-12-27: declined while in Dispatcher Completed → back to Done or BFI.
  return moved.status_move?.moved ? moved : afterOpsCheck(taskId, moved, actor);
}

/** Ticks / unticks Bill For Incurred as the person who recorded the decision
    (the setNteFromApproval pattern: after the commit, never undoes the quote
    act; the field write is audited, mirrored and dispatched as usual). */
async function setBfiFlag(taskId: string, value: boolean, actor: ActingPrincipal): Promise<void> {
  try {
    const { updateWorkOrderFields } = await import('./woFieldValues.js');
    await updateWorkOrderFields(taskId, { [`fields.${BFI_KEY}`]: value }, actor.id);
  } catch (err) {
    console.error('[quotes] could not set Bill For Incurred', {
      task_id: taskId,
      value,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * 0109: client_declined (bfi) → draft, round + 1 — the options a BFI decline
 * took off come back, unlocked and without their decline note, as the next
 * round's draft; Bill For Incurred is unticked. Closed like a new round once
 * the work order is Done (allowedWoActions 'quote.new_round'): move it back
 * first. The copy in quote_revision_snapshot stays either way.
 */
export async function restoreBfiOptions(taskId: string, actor: ActingPrincipal): Promise<Quote> {
  assertCanEdit(actor);
  const cur = await currentStatus(taskId);
  if (!cur) throw new ApiError('NOT_FOUND', 'No quote on this work order');
  // 0213: back in draft, restoring is an edit (open in BFI); from
  // client_declined it opens a round.
  await assertQuoteAllows(taskId, cur.status === 'draft' ? 'quote.edit' : 'quote.new_round', actor);
  const removed = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM quote_section
      WHERE quote_id = $1 AND bfi_removed_at IS NOT NULL AND deleted_at IS NOT NULL`,
    [cur.id],
  );
  if (!removed.rows[0]?.n) {
    throw badRequest('No options were removed for bill for incurred on this quote', { status: cur.status });
  }
  const round = await currentRoundOfQuote(cur.id);
  // 0213: a declined quote is back in draft already; its options return to the
  // round they were removed from. (An older one still in client_declined opens
  // the next round, as before.)
  const toRound = cur.status === 'draft' ? round : round + 1;
  const restored = await transition(
    taskId,
    ['client_declined', 'draft'],
    'draft',
    'quote_bfi_options_restored',
    actor,
    async (tx, quoteId) => {
      await tx.query(
        `UPDATE quote_section
            SET deleted_at = NULL, bfi_removed_at = NULL, locked = false, rejection_note = NULL, round = $2
          WHERE quote_id = $1 AND bfi_removed_at IS NOT NULL AND deleted_at IS NOT NULL`,
        [quoteId, toRound],
      );
    },
    'rev = rev + 1, correction_path = NULL, approved_by = NULL, sent_by = NULL, sent_at = NULL, approved_section_id = NULL, client_decided_at = NULL, client_decided_by = NULL, client_decision_note = NULL, client_approved_on_site = false, client_decision_attachment_id = NULL, client_decline_kind = NULL',
  );
  await setBfiFlag(taskId, false, actor);
  return restored;
}

/** Elise, 2026-12-14 · Mark as correct on a BFI job: the current round's
    proposed options come off the way a BFI decline takes them off
    (bfi_removed_at), so the quote bills the incurred work only. Runs inside
    the decision's transaction, after its activity row kept the quote whole. */
async function removeProposedForBfi(tx: Queryable, quoteId: string): Promise<string[]> {
  const gone = await tx.query<{ id: string }>(
    `UPDATE quote_section SET deleted_at = now(), bfi_removed_at = now()
      WHERE quote_id = $1 AND kind = 'option' AND approved_at IS NULL AND deleted_at IS NULL
        AND round = (SELECT max(s2.round) FROM quote_section s2 WHERE s2.quote_id = $1 AND s2.deleted_at IS NULL)
      RETURNING id::text AS id`,
    [quoteId],
  );
  return gone.rows.map((r) => r.id);
}

/**
 * Elise, 2026-12-30 · the work order was just marked bill for incurred: the
 * proposed options come off at once, whatever the quote's status (Mark as
 * correct above still does it for one added afterwards). The activity row keeps
 * the quote as it was, and the new revision makes an open builder reload
 * instead of saving the options back. Nothing the client approved is touched.
 */
export async function removeProposedOnBfi(taskId: string, actorId: string): Promise<boolean> {
  return withTransaction(async (tx) => {
    const q = await tx.query<{ id: string }>(`SELECT id::text AS id FROM quote WHERE task_id = $1 FOR UPDATE`, [taskId]);
    const quoteId = q.rows[0]?.id;
    if (!quoteId) return false;
    const was = await snapshotQuote(tx, quoteId);
    const removed = await removeProposedForBfi(tx, quoteId);
    if (removed.length === 0) return false;
    await tx.query(`UPDATE quote SET rev = rev + 1, updated_at = now() WHERE id = $1`, [quoteId]);
    await logQuoteActivity(tx, actorId, taskId, 'quote_bfi_proposed_removed', { quote: was }, { quote_id: quoteId, removed: removed.length });
    return true;
  });
}

/**
 * Elise, 2026-12-09 · which option Mark as correct (under the NTE) moves into
 * Incurred: the current round's options that hold something; one = that one,
 * several = the one the manager picked (400 QUOTE_OPTION_REQUIRED without),
 * none = nothing to move. The pick is the option's place in the round (0 =
 * the first), not its id: the builder's autosave rewrites the round's
 * sections, so an id read before the save is gone after it.
 */
async function optionToFold(taskId: string, actor: ActingPrincipal, optionIndex: number | null): Promise<string | null> {
  const q = await getQuote(taskId, actor);
  if (!q) return null;
  const round = q.sections.filter((s) => s.kind === 'option' && s.round === q.current_round && s.approved_at === null);
  const filled = round.filter((s) => optionHasContent(s));
  if (optionIndex !== null) {
    const picked = round[optionIndex];
    if (!picked || !optionHasContent(picked)) {
      throw badRequest('Pick one of this round’s proposed options that has work in it', {
        code: QUOTE_OPTION_REQUIRED_CODE,
        option_index: optionIndex,
      });
    }
    return picked.id;
  }
  if (filled.length === 0) return null;
  if (filled.length === 1) return filled[0].id;
  throw badRequest(QUOTE_CORRECT_OPTION_REQUIRED_TEXT, {
    code: QUOTE_OPTION_REQUIRED_CODE,
    options: filled.map((s) => ({ id: s.id, label: s.label, name: s.name })),
  });
}

/** 2026-12-30 · nothing was proposed under the NTE: the empty option the quote
    opened with goes too, so a corrected quote holds Incurred alone. */
async function dropEmptyOptions(tx: Queryable, quoteId: string): Promise<void> {
  await tx.query(
    `UPDATE quote_section SET deleted_at = now()
      WHERE quote_id = $1 AND kind = 'option' AND approved_at IS NULL AND deleted_at IS NULL
        AND round = (SELECT max(s2.round) FROM quote_section s2 WHERE s2.quote_id = $1 AND s2.deleted_at IS NULL)`,
    [quoteId],
  );
}

/**
 * Elise, 2026-12-09 · proposed work becomes incurred work (shared
 * quoteFold.ts). The option's lines move into the Incurred section (after its
 * own, on Day 1), its scope lines, specs, note and "Tech reported that…" are
 * added to Incurred's, and the option is removed (approved, then soft-deleted
 * — its id stays as `approved_section_id` and in the history). The round's
 * other proposed options go with it. Runs inside the decision's transaction.
 */
async function foldOptionIntoIncurred(
  tx: Queryable,
  quoteId: string,
  optionId: string,
  actorId: string,
  dropOthers: boolean,
): Promise<void> {
  const opt = await tx.query<{
    id: string; round: number; scope_lines: unknown; specs: string | null;
    note_to_customer: string | null; narrative_reported: string | null;
  }>(
    `SELECT id::text AS id, round, scope_lines, specs, note_to_customer, narrative_reported
       FROM quote_section
      WHERE id = $1 AND quote_id = $2 AND kind = 'option' AND deleted_at IS NULL
      FOR UPDATE`,
    [optionId, quoteId],
  );
  const o = opt.rows[0];
  if (!o) return;
  let inc = await tx.query<{
    id: string; scope_lines: unknown; specs: string | null;
    note_to_customer: string | null; narrative_reported: string | null;
  }>(
    `SELECT id::text AS id, scope_lines, specs, note_to_customer, narrative_reported
       FROM quote_section
      WHERE quote_id = $1 AND kind = 'incurred' AND deleted_at IS NULL
      ORDER BY round, position
      LIMIT 1
      FOR UPDATE`,
    [quoteId],
  );
  if (!inc.rows[0]) {
    inc = await tx.query(
      `INSERT INTO quote_section (quote_id, kind, include_in_summary, position, round)
       VALUES ($1, 'incurred', true, 0, 1)
       RETURNING id::text AS id, scope_lines, specs, note_to_customer, narrative_reported`,
      [quoteId],
    );
  }
  const i = inc.rows[0];
  // "No incurred charges" no longer holds once work is moved in.
  await tx.query(`UPDATE quote SET no_incurred_charges = false WHERE id = $1`, [quoteId]);
  await tx.query(
    `UPDATE quote_line l
        SET section_id = $1::uuid,
            position = l.position + 1 + COALESCE((SELECT max(position) FROM quote_line WHERE section_id = $1::uuid), -1),
            day = CASE WHEN l.day IS NULL THEN NULL ELSE 1 END,
            day_value = CASE WHEN l.day IS NULL THEN l.day_value ELSE 'Day 1' END
      WHERE l.section_id = $2::uuid`,
    [i.id, o.id],
  );
  await tx.query(
    `UPDATE quote_section
        SET scope_lines = $2::jsonb, specs = $3, note_to_customer = $4, narrative_reported = $5
      WHERE id = $1`,
    [
      i.id,
      JSON.stringify(mergeScopeLines(toStringArray(i.scope_lines), toStringArray(o.scope_lines))),
      joinSectionText(i.specs, o.specs),
      joinSectionText(i.note_to_customer, o.note_to_customer),
      joinSectionText(i.narrative_reported, o.narrative_reported),
    ],
  );
  await tx.query(
    `UPDATE quote_section
        SET approved_at = COALESCE(approved_at, now()), approved_by = COALESCE(approved_by, $2),
            locked = true, deleted_at = now()
      WHERE id = $1`,
    [o.id, actorId],
  );
  if (dropOthers) {
    await tx.query(
      `UPDATE quote_section SET deleted_at = now()
        WHERE quote_id = $1 AND round = $2 AND kind = 'option' AND id <> $3
          AND approved_at IS NULL AND deleted_at IS NULL`,
      [quoteId, o.round, o.id],
    );
  }
}

/**
 * client_approved | client_declined → draft, round + 1 (senior_om+) — Yoda's
 * "additional quote": the next section may open only once the last one was
 * decided. The approved work of earlier rounds prices as incurred from here on.
 */
export async function startNewRound(taskId: string, actor: ActingPrincipal): Promise<Quote> {
  assertCanEdit(actor);
  await assertWoAllows(taskId, 'quote.new_round');
  const cur = await currentStatus(taskId);
  if (!cur) throw new ApiError('NOT_FOUND', 'No quote on this work order');
  // Elise, 2026-12-09 · a quote marked as correct under the NTE is decided
  // too (it never goes to the client): more proposed work may follow it. One
  // above the NTE waits for Send to client and the client's answer.
  if (cur.status === 'approved') {
    const p = await query<{ correction_path: string | null }>(`SELECT correction_path FROM quote WHERE id = $1`, [cur.id]);
    if (p.rows[0]?.correction_path !== 'unte') {
      throw conflict('This quote is waiting to be sent to the client — record their answer before adding proposed work', {
        code: 'QUOTE_NOT_DECIDED',
        status: cur.status,
      });
    }
  }
  const round = await currentRoundOfQuote(cur.id);
  // ECO-8149738 (Elise, 2026-12-09): a quote marked as correct before the fold
  // existed still holds its option. It is moved into Incurred now, as Mark as
  // correct would have done (several = refused: send it back and correct it
  // again, picking the one being done).
  let legacyFold: string | null = null;
  if (cur.status === 'approved') {
    const q = await getQuote(taskId, actor);
    const filled = (q?.sections ?? []).filter(
      (s) => s.kind === 'option' && s.round === round && s.approved_at === null && optionHasContent(s),
    );
    if (filled.length > 1) {
      throw conflict('This quote still has several options — send it back to the dispatcher and mark it as correct again, picking the one being done', {
        code: QUOTE_OPTION_REQUIRED_CODE,
      });
    }
    legacyFold = filled[0]?.id ?? null;
  }

  return transition(
    taskId,
    ['client_approved', 'client_declined', 'approved'],
    'draft',
    'quote_round_opened',
    actor,
    async (tx, quoteId) => {
      if (legacyFold) await foldOptionIntoIncurred(tx, quoteId, legacyFold, actor.id, true);
      // Everything already on the quote is history from here on: locked, so
      // no save of the new round can delete it (ECO-8149738: a save after the
      // new round's option was removed fell back to round 1 and rewrote it).
      await tx.query(`UPDATE quote_section SET locked = true WHERE quote_id = $1 AND deleted_at IS NULL`, [quoteId]);
      await tx.query(
        `INSERT INTO quote_section (quote_id, kind, name, include_in_summary, position, round)
         VALUES ($1, 'option', NULL, true, 0, $2)`,
        [quoteId, round + 1],
      );
    },
    'rev = rev + 1, correction_path = NULL, approved_by = NULL, sent_by = NULL, sent_at = NULL, approved_section_id = NULL, client_decided_at = NULL, client_decided_by = NULL, client_decision_note = NULL, client_approved_on_site = false, client_decision_attachment_id = NULL, client_decline_kind = NULL',
  );
}
