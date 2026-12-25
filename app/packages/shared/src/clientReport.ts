// The client dashboards (migration 0256): which client each one is about, how
// a row is read off Ecotrak's answer and history, and every figure on the
// page. Pure: the API and the browser share it, tests/client-report.test.ts
// pins it. The browser holds every row, so a click re-counts without a request.

import { clickUpMoney } from './clickupInbound';
import { OBI_TIME_ZONE } from './easternTime';

export interface ClientReportDef {
  code: string;
  title: string;
  /** Ecotrak's customer_id. */
  ecotrakCustomerId: string;
}

export const CLIENT_REPORTS: ClientReportDef[] = [
  { code: 'green-thumb', title: 'GTI', ecotrakCustomerId: '1471915' },
];
export const clientReport = (code: string): ClientReportDef | null => CLIENT_REPORTS.find((r) => r.code === code) ?? null;
export const reportForCustomer = (customerId: unknown): ClientReportDef | null =>
  CLIENT_REPORTS.find((r) => r.ecotrakCustomerId === String(customerId ?? '')) ?? null;

// ── Ecotrak's history ────────────────────────────────────────────────────────

export interface EcotrakHistoryChange {
  field?: string | null;
  from?: string | null;
  to?: string | null;
  oldText?: string | null;
  newText?: string | null;
}
export interface EcotrakHistoryEntry {
  action?: string | null;
  dateCreated?: string | null;
  user?: { companyName?: string | null } | null;
  historyChanges?: EcotrakHistoryChange[] | null;
}
export interface ReportStep {
  at: string;
  status: string;
}
export interface ReportMoments {
  assigned_at: string | null;
  accepted_at: string | null;
  completed_at: string | null;
}

const OUR_COMPANY = /seamless/i;
const inOrder = (h: EcotrakHistoryEntry[]) =>
  h
    .map((e) => ({ e, t: Date.parse(String(e.dateCreated ?? '')) }))
    .filter((x) => Number.isFinite(x.t))
    .sort((a, b) => a.t - b.t);

/** Every status change, oldest first. */
export function reportSteps(history: EcotrakHistoryEntry[]): ReportStep[] {
  return inOrder(history).flatMap(({ e, t }) =>
    (e.historyChanges ?? [])
      .filter((c) => c.field === 'Status Updated' && c.to)
      .map((c) => ({ at: new Date(t).toISOString(), status: String(c.to) })),
  );
}

/**
 * Assigned = the first time Ecotrak handed it to our company (the client may
 * have created it earlier, or given it to someone else first); with no hand-over
 * on record, when it was created. Accepted = our own first Accepted after that.
 */
export function reportMoments(history: EcotrakHistoryEntry[], createdAt: string | null): ReportMoments {
  const h = inOrder(history);
  const val = (c?: EcotrakHistoryChange) => c?.to ?? c?.newText ?? '';
  const handed = h.find(({ e }) => (e.historyChanges ?? []).some((c) => c.field === 'serviceProvider' && OUR_COMPANY.test(val(c))));
  const created = createdAt ? Date.parse(createdAt) : NaN;
  const assigned = handed?.t ?? (Number.isFinite(created) ? created : null);
  const changed = (e: EcotrakHistoryEntry, to: string) => (e.historyChanges ?? []).some((c) => c.field === 'Status Updated' && c.to === to);
  const accepted = h.find(
    ({ e, t }) => changed(e, 'Accepted') && OUR_COMPANY.test(e.user?.companyName ?? '') && (assigned === null || t >= assigned - 60_000),
  );
  const completed = h.filter(({ e }) => changed(e, 'Completed')).pop();
  const iso = (t: number | null | undefined) => (t == null ? null : new Date(t).toISOString());
  return { assigned_at: iso(assigned), accepted_at: iso(accepted?.t), completed_at: iso(completed?.t) };
}

/** How the proposal ended. Needed = the job moved to a proposal status on
    Ecotrak, or has a proposal; Ecotrak later shows a rejected one as Closed,
    so the history has the last word then. */
export const REPORT_PROPOSALS = ['Approved', 'Rejected', 'Waiting for an answer', 'Not sent yet', 'Not needed'] as const;
export type ReportProposal = (typeof REPORT_PROPOSALS)[number];

export function reportProposal(history: EcotrakHistoryEntry[], proposal: { proposal_status?: unknown } | null | undefined): ReportProposal {
  const steps = reportSteps(history).map((s) => s.status);
  if (!proposal) return steps.some((s) => /proposal/i.test(s)) ? 'Not sent yet' : 'Not needed';
  const raw = proposal.proposal_status as { name?: string } | string | null | undefined;
  const now = String((typeof raw === 'object' ? raw?.name : raw) ?? '');
  const last = [now, ...steps.filter((s) => /^proposal (approved|rejected|submitted)$/i.test(s)).reverse()].find((s) => /approved|rejected|submitted/i.test(s)) ?? '';
  return /approved/i.test(last) ? 'Approved' : /rejected/i.test(last) ? 'Rejected' : 'Waiting for an answer';
}

/** How often the client rejected the proposal, and how often we sent it again
    after that. Several edits before one sending are one revision; a proposal
    sent again after an approval is not one. */
export function reportRevisions(history: EcotrakHistoryEntry[]): { rejections: number; revisions: number } {
  let rejections = 0;
  let revisions = 0;
  let last = '';
  for (const { status } of reportSteps(history)) {
    if (!/^proposal (approved|rejected|submitted)$/i.test(status)) continue;
    const now = status.toLowerCase();
    if (now === 'proposal rejected' && last !== now) rejections += 1;
    if (now === 'proposal submitted' && last === 'proposal rejected') revisions += 1;
    last = now;
  }
  return { rejections, revisions };
}

/** Why we sent a proposal, from where the job stood on Ecotrak when we first
    sent it: checked in = the work turned out to cost more than the NTE;
    otherwise the quote had to be approved before we could do the work. A
    check-in left open for more than REPORT_ON_SITE_HOURS says neither: a safety limit, for a forgotten check-out. */
export const REPORT_ASKS = ['Work exceeded the NTE', 'Required quote approval', 'Not clear', 'No proposal sent'] as const;
export type ReportAsk = (typeof REPORT_ASKS)[number];
export const REPORT_ON_SITE_HOURS = 4;

export interface ReportQuote {
  ask: ReportAsk;
  /** The first time we submitted a proposal, and days from our first check-in to it: null without both, in that order. */
  quote_sent_at: string | null;
  quote_days: number | null;
  /** Days the client took: from the last sending before the approval to the approval. */
  approval_days: number | null;
  /** The NTE when the job came to us, when we first sent the proposal, and now. */
  nte_first: number | null;
  nte_sent: number | null;
  nte: number | null;
}
const dollars = (v: unknown): number | null => {
  const n = Number(String(v ?? '').replace(/[$,\s]/g, ''));
  return String(v ?? '').trim() && Number.isFinite(n) ? n : null;
};
/** Ecotrak raises the NTE to the quote as the client approves it, so a quote is
    held against the NTE of the moment it was sent, read back from the history. */
export function reportQuote(history: EcotrakHistoryEntry[], assignedAt: string | null, checkedInAt: string | null, nteNow: unknown): ReportQuote {
  const from = assignedAt ? Date.parse(assignedAt) : -Infinity;
  const steps = reportSteps(history).filter((s) => Date.parse(s.at) >= from - 60_000);
  const sent = steps.filter((s) => s.status === 'Proposal Submitted').map((s) => s.at);
  const approved = steps.find((s) => s.status === 'Proposal Approved')?.at;
  const answered = approved ? sent.filter((at) => at <= approved).pop() : undefined;
  const nte = dollars(nteNow);
  const changes = inOrder(history).flatMap(({ e, t }) => (e.historyChanges ?? []).filter((c) => c.field === 'nte').map((c) => ({ t, was: dollars(c.oldText), is: dollars(c.newText) })));
  const nteAt = (t: number) => {
    const next = changes.find((c) => c.t > t);
    return next ? next.was : changes.length ? changes[changes.length - 1].is : nte;
  };
  // The change itself says which status it came from.
  const moves = inOrder(history).flatMap(({ e, t }) => (e.historyChanges ?? []).filter((c) => c.field === 'Status Updated' && t >= from - 60_000).map((c) => ({ t, from: c.from, to: c.to })));
  const first = moves.findIndex((m) => m.to === 'Proposal Submitted');
  const arrived = moves.slice(0, Math.max(0, first)).filter((m) => m.to === 'Arrived').pop();
  const ask: ReportAsk = first < 0 ? 'No proposal sent'
    : moves[first].from !== 'Arrived' ? 'Required quote approval'
    : arrived && moves[first].t - arrived.t <= REPORT_ON_SITE_HOURS * 3_600_000 ? 'Work exceeded the NTE' : 'Not clear';
  return {
    ask, quote_sent_at: sent[0] ?? null,
    quote_days: sent[0] && checkedInAt && checkedInAt < sent[0] ? reportDays(checkedInAt, sent[0]) : null,
    approval_days: approved && answered ? reportDays(answered, approved) : null,
    nte_first: nteAt(from), nte_sent: sent[0] ? nteAt(Date.parse(sent[0])) : null, nte,
  };
}

// ── IVR compliance: the scheduled day, the due date and the first check-in ───

/** Three comparisons, each early, on the day or late. Then who has no verdict. */
export const REPORT_CHECKS = {
  ivr: { on: 'Arrived on time', early: 'Arrived early', late: 'Arrived late' },
  ivr_due: { on: 'Arrived on the due date', early: 'Arrived before the due date', late: 'Arrived after the due date' },
  sched_due: { on: 'Scheduled on the due date', early: 'Scheduled before the due date', late: 'Scheduled after the due date' },
} as const;
export type ReportCheck = keyof typeof REPORT_CHECKS;
export type ReportTiming = 'on' | 'early' | 'late';
/** 'by' = on the day or before it. */
export type ReportShare = ReportTiming | 'by';
type NoVerdict = 'Completed, no check-in' | 'No date set by us' | 'No due date' | 'Not checked in yet' | 'No visit';
export type ReportChecks = { [K in ReportCheck]: (typeof REPORT_CHECKS)[K][ReportTiming] | NoVerdict };
/** What the percentages are of, in drawing order: a finished job nobody checked in to counts against us. */
export const reportJudged = (c: ReportCheck): readonly string[] =>
  [REPORT_CHECKS[c].on, REPORT_CHECKS[c].early, REPORT_CHECKS[c].late, ...(c === 'sched_due' ? [] : ['Completed, no check-in'])];

export interface ReportArrival {
  /** The arrival date in force at the first check-in (else now); null = we never set one. */
  scheduled_at: string | null;
  /** The date Ecotrak gave from the priority, before any change of ours. */
  due_at: string | null;
  checked_in_at: string | null;
}
/** Ecotrak writes a date in its history as UTC text: "Sep 10, 2026 at 11:00 PM". */
export function reportHistoryDate(text: unknown): number | null {
  const t = Date.parse(`${String(text ?? '').replace(' at ', ' ')} UTC`);
  return Number.isFinite(t) ? t : null;
}
/**
 * Checked in = our first Arrived. Ecotrak fills the arrival date itself from
 * the priority, so a date counts as scheduled only once one of us has set it;
 * a change made after the check-in is for a later visit. What our first change
 * replaced is the due date; with no change of ours it is still `currentEta`.
 */
export function reportArrival(history: EcotrakHistoryEntry[], currentEta: string | null = null): ReportArrival {
  const h = inOrder(history);
  const ours = (e: EcotrakHistoryEntry) => OUR_COMPANY.test(e.user?.companyName ?? '');
  const has = (e: EcotrakHistoryEntry, f: (c: EcotrakHistoryChange) => boolean) => (e.historyChanges ?? []).some(f);
  const arrived = h.find(({ e }) => ours(e) && has(e, (c) => c.field === 'Status Updated' && c.to === 'Arrived'));
  const dates = h.filter(({ e, t }) => (!arrived || t <= arrived.t) && has(e, (c) => c.field === 'eta'));
  const last = dates.some(({ e }) => ours(e)) ? dates[dates.length - 1] : undefined;
  const eta = (x: (typeof h)[number] | undefined) => x?.e.historyChanges?.find((c) => c.field === 'eta');
  const iso = (t: number | null) => (t === null || !Number.isFinite(t) ? null : new Date(t).toISOString());
  const first = h.find((x) => ours(x.e) && eta(x));
  // "…+0000", and no zone at all is UTC.
  const now = (currentEta ?? '').trim().replace(/([+-]\d\d)(\d\d)$/, '$1:$2').replace(/(T[\d:.]+)$/, '$1Z');
  return { scheduled_at: iso(reportHistoryDate(eta(last)?.newText)), due_at: iso(first ? reportHistoryDate(eta(first)?.oldText) : Date.parse(now)), checked_in_at: arrived ? new Date(arrived.t).toISOString() : null };
}
const dayIn = (at: string, zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
/** Days are compared where the store is. */
export function reportChecks(a: ReportArrival, zone: string, stage: ReportStage, acceptance: ReportAcceptance): ReportChecks {
  const verdict = <K extends ReportCheck>(k: K, day: string, against: string): (typeof REPORT_CHECKS)[K][ReportTiming] => {
    const [d, by] = [dayIn(day, zone), dayIn(against, zone)];
    return REPORT_CHECKS[k][d === by ? 'on' : d < by ? 'early' : 'late'] as (typeof REPORT_CHECKS)[K][ReportTiming];
  };
  const nobody = a.checked_in_at ? null
    : stage === 'Cancelled' || acceptance !== 'Accepted' ? ('No visit' as const)
    : stage === 'Completed' ? ('Completed, no check-in' as const) : ('Not checked in yet' as const);
  return {
    ivr: nobody ?? (a.scheduled_at ? verdict('ivr', a.checked_in_at!, a.scheduled_at) : 'No date set by us'),
    ivr_due: nobody ?? (a.due_at ? verdict('ivr_due', a.checked_in_at!, a.due_at) : 'No due date'),
    sched_due: nobody === 'No visit' ? nobody : !a.scheduled_at ? 'No date set by us' : a.due_at ? verdict('sched_due', a.scheduled_at, a.due_at) : 'No due date',
  };
}

// ── First time fix ───────────────────────────────────────────────────────────

/** How a job ended, as far as visits go. The first three are what the rate is of. */
export const REPORT_FIX = ['Fixed first time', 'More than one visit', 'No check-in recorded', 'Billed for incurred', 'Not completed'] as const;
export type ReportFix = (typeof REPORT_FIX)[number];
export const REPORT_FIX_JUDGED: readonly ReportFix[] = REPORT_FIX.slice(0, 3);
/** Why there was more than one visit: the first of these that fits. */
export const REPORT_FIX_WHY = ['The client said it was not fixed', 'Needed a proposal', 'Waited for parts', 'Came back for another reason'] as const;
export type ReportFixWhy = (typeof REPORT_FIX_WHY)[number] | 'No second visit';

/** What ClickUp and OBI know about the visits of a job. */
export interface ReportVisitsSeen {
  /** ClickUp's Bill For Incurred box. */
  bfi: boolean;
  /** Every ClickUp status the job was in (lower case), and when it last entered it. */
  statuses: Record<string, string>;
  /** Visits checked in to in OBI, and whether one ended needing a return or parts. */
  obiVisits: number;
  obiReturn: boolean;
}
/**
 * Fixed first time = completed with one check-in and nothing, anywhere, saying
 * we went back. Ecotrak's check-in is only the Arrived status, so a second
 * visit nobody marked shows up as Return Visit Required or Not Fixed there, as
 * Return Trip Needed or Waiting for Parts in ClickUp, or as a visit in OBI.
 * Waiting for parts before the first check-in is not a second visit. A job
 * billed for incurred was not ours to fix, so it is not counted at all.
 */
export function reportFirstFix(stage: ReportStage, history: EcotrakHistoryEntry[], assignedAt: string | null, proposal: ReportProposal, seen: ReportVisitsSeen): { fix: ReportFix; fix_why: ReportFixWhy; visits: number } {
  const from = assignedAt ? Date.parse(assignedAt) - 60_000 : -Infinity;
  const steps = reportSteps(history).filter((s) => Date.parse(s.at) >= from);
  const has = (status: string) => steps.some((s) => s.status === status);
  const arrived = steps.filter((s) => s.status === 'Arrived');
  const notFixed = has('Not Fixed');
  const partsAt = seen.statuses['waiting for parts'];
  const partsAfter = !!partsAt && (!arrived[0] || Date.parse(partsAt) > Date.parse(arrived[0].at));
  const recorded = Math.max(arrived.length, seen.obiVisits);
  const back = recorded > 1 || notFixed || has('Return Visit Required') || 'return trip needed' in seen.statuses || partsAfter || seen.obiReturn;
  const visits = back ? Math.max(2, recorded) : recorded;
  const fix: ReportFix = stage !== 'Completed' ? 'Not completed' : seen.bfi ? 'Billed for incurred' : back ? 'More than one visit' : visits ? 'Fixed first time' : 'No check-in recorded';
  const fix_why: ReportFixWhy = !back ? 'No second visit'
    : notFixed ? 'The client said it was not fixed'
    : proposal !== 'Not needed' ? 'Needed a proposal'
    : partsAfter || has('Pending Parts') ? 'Waited for parts' : 'Came back for another reason';
  return { fix, fix_why, visits };
}
/** The Bill For Incurred box on a ClickUp task; null when the account reading it cannot see the box. */
export function reportClickUpBfi(fields: readonly { name?: string; value?: unknown }[] | undefined): boolean | null {
  const box = fields?.find((f) => f.name?.trim().toLowerCase() === 'bill for incurred');
  return box ? String(box.value ?? '').toLowerCase() === 'true' : null;
}

// ── Repeat issues ────────────────────────────────────────────────────────────

export const REPORT_REPEATS = ['Reopened', 'New work order', 'Not a repeat', 'Cancelled'] as const;
export type ReportRepeat = (typeof REPORT_REPEATS)[number];
/** A new work order this soon after the last one, for the same asset at the same store, is a repeat. */
export const REPORT_REPEAT_DAYS = 30;
/** This many times makes it a recurring issue. */
export const REPORT_RECURRING = 3;
/** Ecotrak's asset for any odd job: two of them say nothing about one problem. */
export const reportOneAsset = (asset: string): boolean => !!asset && !/^(handyman|misc|miscellaneous|other)$/i.test(asset);

/** Times we had to check in again after completing the job. */
export function reportReopened(history: EcotrakHistoryEntry[], assignedAt: string | null): number {
  const from = assignedAt ? Date.parse(assignedAt) - 60_000 : -Infinity;
  let n = 0;
  let done: string | null = null;
  for (const s of reportSteps(history)) {
    if (Date.parse(s.at) < from) continue;
    if (s.status === 'Completed') done ??= s.at;
    // The same moment is Ecotrak's own order of one change, not a visit.
    else if (s.status === 'Arrived' && done && s.at > done) { n += 1; done = null; }
  }
  return n;
}
type RepeatRow = Pick<ClientReportRow, 'wo' | 'place' | 'asset' | 'stage' | 'assigned_at' | 'reopened'>;
/** For every job, whether it is a repeat and of which work order. Needs all of
    the client's jobs; one that is both counts once, as reopened. */
export function reportRepeats(rows: readonly RepeatRow[]): Map<string, { repeat: ReportRepeat; repeat_of: string | null }> {
  const last = new Map<string, RepeatRow>();
  const out = new Map<string, { repeat: ReportRepeat; repeat_of: string | null }>();
  for (const r of [...rows].sort((a, b) => Date.parse(a.assigned_at) - Date.parse(b.assigned_at))) {
    if (r.stage === 'Cancelled') { out.set(r.wo, { repeat: 'Cancelled', repeat_of: null }); continue; }
    const key = `${r.place}\n${r.asset}`;
    const before = reportOneAsset(r.asset) ? last.get(key) : undefined;
    const of = before && Date.parse(r.assigned_at) - Date.parse(before.assigned_at) <= REPORT_REPEAT_DAYS * DAY_MS ? before.wo : null;
    out.set(r.wo, { repeat: r.reopened ? 'Reopened' : of ? 'New work order' : 'Not a repeat', repeat_of: of });
    last.set(key, r);
  }
  return out;
}
export interface ReportRecurring {
  key: string;
  place: string;
  state: string;
  asset: string;
  rows: ClientReportRow[];
  reopened: number;
  /** Work orders plus the times one was reopened. */
  times: number;
  last: string;
  invoiced: number;
}
/** The same asset at the same store, three times or more: most often first. */
export function reportRecurring(rows: ClientReportRow[]): ReportRecurring[] {
  const g = new Map<string, ClientReportRow[]>();
  for (const r of rows) {
    if (r.stage === 'Cancelled' || !reportOneAsset(r.asset)) continue;
    const key = `${r.place}\n${r.asset}`;
    g.set(key, [...(g.get(key) ?? []), r]);
  }
  return [...g]
    .map(([key, of]) => {
      const reopened = of.reduce((n, r) => n + r.reopened, 0);
      return { key, place: of[0].place, state: of[0].state, asset: of[0].asset, rows: of, reopened, times: of.length + reopened, last: of.reduce((d, r) => (r.day > d ? r.day : d), ''), invoiced: Math.round(of.reduce((n, r) => n + (r.invoiced ?? 0), 0) * 100) / 100 };
    })
    .filter((x) => x.times >= REPORT_RECURRING)
    .sort((a, b) => b.times - a.times || b.invoiced - a.invoiced || (a.key < b.key ? -1 : 1));
}

export type ReportRepeatKind = 'all' | 'Reopened' | 'New work order';
/** One way of coming back: the issues with a reopened job (most reopened
    first), or those that make the list on their work orders alone. */
export const reportRecurringOf = (issues: readonly ReportRecurring[], kind: ReportRepeatKind): ReportRecurring[] =>
  kind === 'all' ? [...issues]
  : kind === 'Reopened' ? issues.filter((x) => x.reopened > 0).sort((a, b) => b.reopened - a.reopened)
  : issues.filter((x) => x.rows.length >= REPORT_RECURRING).sort((a, b) => b.rows.length - a.rows.length);

// ── Time to invoice ──────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
export interface ReportInvoiceTimes {
  submitted_at: string | null;
  /** The completion the invoice bills. */
  ready_at: string | null;
}
/**
 * Submitted = the first time the invoice was put on Ecotrak (a rejected one
 * sent again keeps its first time). It counts from the last Completed before
 * that, so a job reopened and finished again counts from the second finish.
 */
export function reportInvoiceTimes(history: EcotrakHistoryEntry[], invoiceHistory: EcotrakHistoryEntry[]): ReportInvoiceTimes {
  const added = inOrder(invoiceHistory).find(({ e }) => e.action === 'Add Invoice');
  if (!added) return { submitted_at: null, ready_at: null };
  const done = reportSteps(history).filter((s) => s.status === 'Completed' && Date.parse(s.at) <= added.t);
  return { submitted_at: new Date(added.t).toISOString(), ready_at: done[done.length - 1]?.at ?? null };
}
/** One time the client rejected the invoice. */
export interface ReportInvoiceReject {
  rejected_at: string;
  /** When we sent it again; null = not yet, or never recorded. */
  resent_at: string | null;
  /** Still rejected: waiting for us. */
  open: boolean;
  /** Days to sending it again, so far while it waits; null when Ecotrak has no resubmission. */
  days: number | null;
}
/** Ecotrak writes some rejections twice, so a new one counts only after the last was settled. */
export function reportInvoiceRejects(invoiceHistory: EcotrakHistoryEntry[], now: number): ReportInvoiceReject[] {
  const out: ReportInvoiceReject[] = [];
  for (const { e, t } of inOrder(invoiceHistory)) {
    for (const c of e.historyChanges ?? []) {
      if (c.field !== 'Status Updated') continue;
      const last = out[out.length - 1];
      if (c.to === 'Rejected') {
        if (!last?.open) out.push({ rejected_at: new Date(t).toISOString(), resent_at: null, open: true, days: null });
      } else if (last?.open) {
        last.open = false;
        if (c.to === 'Pending Approval') last.resent_at = new Date(t).toISOString();
      }
    }
  }
  return out.map((x) => ({ ...x, days: reportDays(x.rejected_at, x.open ? now : x.resent_at) }));
}
/** The days of every rejection we answered, one job's several each on their own. */
export const reportResendDays = (rows: readonly Pick<ClientReportRow, 'invoice_rejects'>[]): number[] =>
  rows.flatMap((r) => r.invoice_rejects.filter((x) => x.resent_at !== null && x.days !== null).map((x) => x.days!));
/** The rejection still waiting for us, if any. */
export const reportRejectOpen = (r: Pick<ClientReportRow, 'invoice_rejects'>): ReportInvoiceReject | null => r.invoice_rejects.find((x) => x.open) ?? null;
export const reportDays = (from: string | null, to: string | number | null): number | null =>
  from === null || to === null ? null : Math.max(0, (new Date(to).getTime() - Date.parse(from)) / DAY_MS);

export const REPORT_INVOICING = ['Within 1 day', '1 to 2 days', '2 to 3 days', '3 to 7 days', 'Over 7 days', 'Not invoiced yet', 'No invoice needed', 'Not completed', 'Not read yet'] as const;
export type ReportInvoicing = (typeof REPORT_INVOICING)[number];
/** The groups the Invoicing section counts. */
export const REPORT_INVOICING_COUNTED = REPORT_INVOICING.slice(0, 6);
export function reportInvoicing(days: number | null, invoiceStatus: string | null, stage: ReportStage): ReportInvoicing {
  if (/not[ _]required/i.test(invoiceStatus ?? '')) return 'No invoice needed';
  if (days !== null) return days <= 1 ? 'Within 1 day' : days <= 2 ? '1 to 2 days' : days <= 3 ? '2 to 3 days' : days <= 7 ? '3 to 7 days' : 'Over 7 days';
  return stage === 'Completed' ? 'Not invoiced yet' : 'Not completed';
}

// ── Store feedback ───────────────────────────────────────────────────────────

/** What the store manager said when our team called after the job (ClickUp's MoD Call). */
export const REPORT_STORE_ANSWERS = ['Happy', 'Problem resolved', 'Problem reported', 'Not part of our work'] as const;
export const REPORT_STORE = [...REPORT_STORE_ANSWERS, 'Still to call', 'Could not reach', 'No result recorded', 'No call needed', 'Not completed'] as const;
export type ReportStore = (typeof REPORT_STORE)[number];
export const reportAnswered = (r: { store: ReportStore }): boolean => (REPORT_STORE_ANSWERS as readonly string[]).includes(r.store);
/** Any problem the store told us about, whoever's it turned out to be. */
export const reportStoreProblem = (r: { store: ReportStore }): boolean => reportAnswered(r) && r.store !== 'Happy';
/** Completed, a call was due, and we have no answer yet. */
export const reportToCall = (r: { store: ReportStore }): boolean => ['Still to call', 'Could not reach', 'No result recorded'].includes(r.store);

/** Both fields together: the result decides; without one, a note saying what
    the manager told us does ("GM Ann stated that the lights are still off"). */
export function reportStore(stage: ReportStage, call: string | null, incurred: boolean, note: string | null = null): ReportStore {
  const by = storeByCall(stage, call, incurred);
  if (!(reportToCall({ store: by }) || (by === 'No call needed' && !call?.trim()))) return by;
  const said = (note ?? '').split(/\n+/).filter((l) => /\b(mod|gm|agm|manager)\b.*\b(stated|said|confirmed|reported)\b/i.test(l));
  // The team writes the newest line on top, so the first one is where it stands.
  return !said.length ? by : /to their satisfaction/i.test(said[0]) ? 'Happy' : 'Problem reported';
}
function storeByCall(stage: ReportStage, call: string | null, incurred: boolean): ReportStore {
  if (stage !== 'Completed') return 'Not completed';
  const c = (call ?? '').trim().toLowerCase();
  if (/no call needed/.test(c)) return 'No call needed';
  if (/positive/.test(c)) return 'Happy';
  if (/resolved/.test(c)) return 'Problem resolved';
  if (/complaint|problem|urgent/.test(c)) return 'Problem reported';
  if (/dismissed|out of scope|not on us/.test(c)) return 'Not part of our work';
  if (/dead end/.test(c)) return 'Could not reach';
  if (/please call|call later|following up/.test(c)) return 'Still to call';
  // Blank, or a choice that says nothing about the store ("Recall By Client").
  return incurred ? 'No call needed' : 'No result recorded';
}
const PHONE = /(?:\+?1[\s.-]*)?\(?\d{3}\)?[\s.-]*\d{3}[\s.-]*\d{4}(?!\d)/g;
/** The note without phone numbers; a line that was only a number is dropped. */
export function reportStoreNote(note: string | null): string {
  return (note ?? '')
    .split(/\n+/)
    .map((line) => {
      const rest = line.replace(PHONE, '').replace(/\s+/g, ' ').trim();
      return /^gtg$/i.test(rest) || (rest !== line.replace(/\s+/g, ' ').trim() && rest.length < 15) ? '' : rest;
    })
    .filter(Boolean)
    .join('\n');
}
interface ClickUpField { name?: string; value?: unknown; type_config?: { options?: { id?: string; name?: string; orderindex?: number | string }[] } }
/** The call's result, note and day off a ClickUp task, '' = left blank; null
    when the account reading it cannot see the field. */
export function reportClickUpMod(fields: readonly ClickUpField[] | undefined): { call: string; note: string; on: string | null } | null {
  const field = (name: string) => fields?.find((f) => f.name?.trim().toLowerCase() === name);
  const call = field('mod call');
  if (!call) return null;
  const v = call.value;
  const picked = v === null || v === undefined || v === '' ? undefined : call.type_config?.options?.find((o) => o.id === v || String(o.orderindex) === String(v));
  const at = Number(field('mod date')?.value);
  return { call: picked?.name?.trim() ?? '', note: String(field('mod call notes')?.value ?? '').trim(), on: at > 0 ? reportDay(at) : null };
}

// ── Follow-ups: the client had to come back to us ────────────────────────────

/** The escalation bot reads emails and the client's own system, not texts. */
export const REPORT_FOLLOW_CHANNELS = ['Email', 'CMMS'] as const;
export type ReportFollowChannel = (typeof REPORT_FOLLOW_CHANNELS)[number];
export const REPORT_FOLLOW_KINDS = ['An update or an ETA', 'A quote', 'An invoice', 'Photos or paperwork', 'A problem not fixed'] as const;
export type ReportFollowKind = (typeof REPORT_FOLLOW_KINDS)[number];
const FOLLOW_KIND: Record<string, ReportFollowKind> = {
  update: REPORT_FOLLOW_KINDS[0], quote: REPORT_FOLLOW_KINDS[1], invoice: REPORT_FOLLOW_KINDS[2], photos_paperwork: REPORT_FOLLOW_KINDS[3], issue: REPORT_FOLLOW_KINDS[4],
};
export const reportFollowKind = (kind: string | null): ReportFollowKind => FOLLOW_KIND[kind ?? ''] ?? REPORT_FOLLOW_KINDS[0];
export interface ReportFollowUp {
  id: string;
  at: string;
  /** When they asked, Eastern: not the month the job was received. */
  day: string;
  month: string;
  channel: ReportFollowChannel;
  kind: ReportFollowKind;
  /** Null when the message names no work order of this dashboard. */
  wo: string | null;
  summary: string;
  author: string;
}
/** The follow-ups the page's filters leave: the period is when they asked,
    everything else is about their job. One with no job only fits while nothing
    about jobs is picked. */
export function filterFollowUps(ups: readonly ReportFollowUp[], rows: ClientReportRow[], f: ReportFilters, today: string, except: readonly ReportDim[] = []): ReportFollowUp[] {
  const { period, ...job } = f;
  const periods = except.includes('period') ? [] : reportPicks(period);
  const about = Object.entries(job).some(([k, v]) => v && !except.includes(k as ReportDim));
  const wos = about ? new Set(filterReport(rows, job, today, except).map((r) => r.wo)) : null;
  return ups.filter((u) => (!wos || (u.wo !== null && wos.has(u.wo))) && (!periods.length || periods.some((p) => inReportPeriod(u, p, today))));
}

// ── ClickUp's money ──────────────────────────────────────────────────────────

/** ClickUp names the task by the client's number; a split job adds ".01". */
export const reportClickUpKey = (name: string | null | undefined): string => (name ?? '').trim().replace(/\.\d+$/, '');

/** ClickUp's API leaves the Total Invoiced field out, but its Profit formula is
    Total Invoiced less Cost, so the two give it back to the cent. */
export function reportClickUpMoney(fields: readonly { name?: string; value?: unknown }[] | undefined): { cost: number | null; invoiced: number | null } {
  const money = (name: string) => clickUpMoney(fields?.find((f) => f.name?.trim() === name)?.value);
  const cost = money('34. Cost');
  const profit = money('Profit');
  const invoiced = money('Total Invoiced') ?? (profit === null ? null : Math.round((profit + (cost ?? 0)) * 100) / 100);
  // Zero is ClickUp's "nobody filled it", not a free job.
  return { cost: cost || null, invoiced: invoiced || null };
}

// ── Rows ─────────────────────────────────────────────────────────────────────

export const NOT_IN_OBI = 'Not in OBI';
export type ReportAcceptance = 'Accepted' | 'Not accepted' | 'Waiting for us';
export type ReportStage = 'Open' | 'Completed' | 'Cancelled';

export interface ClientReportRow extends ReportChecks, ReportQuote {
  wo: string;
  /** OBI's own WO #, null when OBI has no such work order. */
  obi_wo: string | null;
  assigned_at: string;
  accepted_at: string | null;
  /** YYYY-MM and YYYY-MM-DD of assigned_at, Eastern. */
  month: string;
  day: string;
  acceptance: ReportAcceptance;
  stage: ReportStage;
  eco: string;
  obi: string;
  place: string;
  city: string;
  state: string;
  trade: string;
  priority: string;
  proposal: ReportProposal;
  /** Times the client rejected the proposal, and times we sent it again after that. */
  rejections: number;
  revisions: number;
  /** Cost is ClickUp's, invoiced the amount of Ecotrak's invoice; null = not recorded. */
  cost: number | null;
  invoiced: number | null;
  /** The proposal's total on Ecotrak. */
  quote: number | null;
  /** Completed and invoiced, both on Ecotrak. */
  finished: boolean;
  /** Ecotrak: the completion billed (or waiting to be), when the invoice was submitted, and its status. */
  ready_at: string | null;
  submitted_at: string | null;
  invoice_status: string | null;
  /** Days from ready_at to submitted_at, weekends included. */
  invoice_days: number | null;
  /** Completed and not invoiced yet: days since. */
  waiting_days: number | null;
  /** Every time the client rejected the invoice, oldest first. */
  invoice_rejects: ReportInvoiceReject[];
  invoicing: ReportInvoicing;
  /** Days from assigned to us to our own Accepted. */
  accept_days: number | null;
  /** A completed job's last completion, and the days from received to it. */
  completed_at: string | null;
  complete_days: number | null;
  /** Days from received to the invoice submitted. */
  cycle_days: number | null;
  /** The day we scheduled, the due date and our first check-in on Ecotrak, and the store's time zone. */
  scheduled_at: string | null;
  due_at: string | null;
  checked_in_at: string | null;
  zone: string;
  /** Whether one visit was enough, why not, and how many there were. */
  fix: ReportFix;
  fix_why: ReportFixWhy;
  visits: number;
  /** What was repaired, the problem and the request, as Ecotrak has them. */
  asset: string;
  problem_type: string;
  description: string;
  /** Times it was reopened after completion, and the recent work order for the same asset it follows. */
  reopened: number;
  repeat: ReportRepeat;
  repeat_of: string | null;
  /** The store manager's answer to our call after the job, what they said and when. */
  store: ReportStore;
  store_note: string;
  store_on: string | null;
}

export interface ClientReportResponse {
  report: string;
  title: string;
  /** The newest look at Ecotrak, null before the first one. */
  updated_at: string | null;
  /** Today, Eastern. */
  today: string;
  rows: ClientReportRow[];
  /** Newest first. */
  follow_ups: ReportFollowUp[];
}

export interface ClientReportWoDetail extends ReportChecks, ReportQuote {
  wo: string;
  obi_wo: string | null;
  place: string;
  problem: string | null;
  priority: string;
  trade: string;
  eco: string;
  obi: string;
  assigned_at: string | null;
  accepted_at: string | null;
  completed_at: string | null;
  submitted_at: string | null;
  invoice_status: string | null;
  invoice_days: number | null;
  invoice_rejects: ReportInvoiceReject[];
  scheduled_at: string | null;
  due_at: string | null;
  checked_in_at: string | null;
  zone: string;
  fix: ReportFix;
  fix_why: ReportFixWhy;
  visits: number;
  proposal: ReportProposal;
  cost: number | null;
  invoiced: number | null;
  quote: number | null;
  asset: string;
  reopened: number;
  store: ReportStore;
  store_note: string;
  store_on: string | null;
  steps: ReportStep[];
  /** From OBI; null when OBI has no such work order. */
  obi_details: {
    description: string | null;
    address: string | null;
    assignee: string | null;
    nte: number | null;
    due: string | null;
  } | null;
}

const YMD = new Intl.DateTimeFormat('en-CA', { timeZone: OBI_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
export const reportDay = (at: string | number | Date): string => YMD.format(new Date(at));

const WAITING = new Set(['PENDING_SP_ACCEPTANCE', 'UNASSIGNED', 'REASSIGN']);
const CANCELLED = new Set(['CANCELLED', 'REJECTED']);
/** The amount of Ecotrak's invoice, a rejected one included; null = no invoice, or none needed. */
export function reportInvoiced(invoiceStatus: string | null, amount: string | null): number | null {
  const v = Number(amount ?? '');
  return /not[ _]required/i.test(invoiceStatus ?? '') || !(v > 0) ? null : v;
}
export const reportFinished = (status: string, invoiced: number | null): boolean => reportStage(status) === 'Completed' && invoiced !== null;
const code = (s: string) => s.trim().toUpperCase().replace(/[\s-]+/g, '_');
/** "PROPOSAL_APPROVED" → "Proposal approved". */
export function reportStatusLabel(status: string): string {
  if (code(status) === 'PENDING_SP_ACCEPTANCE') return 'Waiting for us to accept';
  const t = status.trim().toLowerCase().replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}
export function reportStage(status: string): ReportStage {
  const s = code(status);
  return s === 'COMPLETED' ? 'Completed' : CANCELLED.has(s) ? 'Cancelled' : 'Open';
}
export function reportAcceptance(status: string, acceptedAt: string | null): ReportAcceptance {
  if (acceptedAt) return 'Accepted';
  const s = code(status);
  if (WAITING.has(s)) return 'Waiting for us';
  // Further along with no Accepted on record: it was taken all the same.
  return CANCELLED.has(s) ? 'Not accepted' : 'Accepted';
}

// ── Filters: one selection for the whole page ────────────────────────────────

export const REPORT_DIMS = ['period', 'acceptance', 'stage', 'eco', 'obi', 'state', 'trade', 'priority', 'place', 'city', 'proposal', 'ask', 'invoicing', 'invoice_status', 'ivr', 'ivr_due', 'sched_due', 'fix', 'fix_why', 'repeat', 'asset', 'store'] as const;
export type ReportDim = (typeof REPORT_DIMS)[number];
/** Filters on a number, "100..500"; either end may be missing. */
export const REPORT_RANGES = ['invoiced', 'cost', 'quote', 'profit', 'accept_hours', 'complete_days', 'invoice_days'] as const;
export type ReportRange = (typeof REPORT_RANGES)[number];
export const REPORT_FILTER_KEYS = ['text', ...REPORT_DIMS, ...REPORT_RANGES] as const;
export type ReportFilters = Partial<Record<(typeof REPORT_FILTER_KEYS)[number], string>>;

/** The client's three priorities, by Ecotrak's level; every other level is Other. */
export const REPORT_LEVELS = ['P1 · Emergency', 'P2 · Same Day', 'P3 · 24 Hours', 'Other'] as const;
export type ReportLevel = (typeof REPORT_LEVELS)[number];
export const reportLevel = (priority: string): ReportLevel => REPORT_LEVELS[Number(/^L([123])\b/i.exec(priority)?.[1] ?? 4) - 1];

export const REPORT_BLANK = 'Not recorded';
export const reportValue = (r: ClientReportRow, d: Exclude<ReportDim, 'period'> | 'month'): string => r[d] || REPORT_BLANK;

/** "low..high" from what was typed: the ends in order, null when both are blank. */
export function makeReportRange(low: string, high: string, numeric: boolean): string | null {
  const [a, b] = [low.trim(), high.trim()];
  if (!a && !b) return null;
  return a && b && (numeric ? Number(a) > Number(b) : a > b) ? `${b}..${a}` : `${a}..${b}`;
}
export function readReportRange(v: string): { low: number | null; high: number | null } {
  const [low, high] = v.split('..').map((x) => (x?.trim() && Number.isFinite(Number(x)) ? Number(x) : null));
  return { low: low ?? null, high: high ?? null };
}

/** A chart filter can hold several values ("PA|NV"): Ctrl + click adds one. */
export const reportPicks = (v: string | undefined): string[] => (v ? v.split('|') : []);
export const reportPicked = (v: string | undefined, name: string): boolean => reportPicks(v).includes(name);

/** One month, or several of them picked together. */
export const isReportMonth = (period: string | undefined): period is string => /^\d{4}-\d{2}(\|\d{4}-\d{2})*$/.test(period ?? '');
/** A period is a month (2026-12), a year (2026), the last N days (last:90),
    one day (2026-12-05) or two dates, both counted (2026-12-05..2026-12-20). */
export function inReportPeriod(row: Pick<ClientReportRow, 'day' | 'month'>, period: string, today: string): boolean {
  const last = /^last:(\d+)$/.exec(period);
  if (last) {
    const from = new Date(Date.parse(`${today}T12:00:00Z`) - (Number(last[1]) - 1) * 86_400_000).toISOString().slice(0, 10);
    return row.day >= from && row.day <= today;
  }
  if (period.includes('..')) {
    const [from, to] = period.split('..');
    return (!from || row.day >= from) && (!to || row.day <= to);
  }
  return row.day === period || row.day.startsWith(`${period}-`);
}

/** The rows a selection leaves. A chart passes its own dimensions in `except`,
    so it keeps drawing every bar and highlights the picked one. */
export function filterReport(rows: ClientReportRow[], f: ReportFilters, today: string, except: readonly ReportDim[] = []): ClientReportRow[] {
  const on = REPORT_DIMS.filter((d) => f[d] && !except.includes(d)).map((d) => ({ d, any: reportPicks(f[d]) }));
  const ranges = REPORT_RANGES.filter((k) => f[k]).map((k) => ({ k, ...readReportRange(f[k]!) }));
  const words = (f.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!on.length && !ranges.length && !words.length) return rows;
  return rows.filter((r) => {
    if (!on.every(({ d, any }) => (d === 'period' ? any.some((p) => inReportPeriod(r, p, today)) : any.includes(reportValue(r, d)) || (d === 'priority' && any.includes(reportLevel(r.priority)))))) return false;
    // An amount nobody recorded is neither high nor low.
    if (!ranges.every(({ k, low, high }) => { const v = reportAmount(r, k); return v !== null && (low === null || v >= low) && (high === null || v <= high); })) return false;
    const text = words.length ? [r.wo, r.obi_wo, r.place, r.city].join(' ').toLowerCase() : '';
    return words.every((w) => text.includes(w));
  });
}

/** Click = set these; clicking what is already picked clears them. */
export function toggleReport(f: ReportFilters, pick: ReportFilters): ReportFilters {
  const keys = Object.keys(pick) as (keyof ReportFilters)[];
  const same = keys.every((k) => f[k] === pick[k]);
  const next = { ...f };
  for (const k of keys) {
    if (same) delete next[k];
    else next[k] = pick[k];
  }
  return next;
}

/** Ctrl + click = add these to what is picked; on what is already picked, take
    it off again. A part of a column carries two values (its month and its
    status): only the one that has others beside it goes, so the rest stays. */
export function addReport(f: ReportFilters, pick: ReportFilters): ReportFilters {
  const keys = Object.keys(pick) as (keyof ReportFilters)[];
  const held = (k: keyof ReportFilters) => (k === 'period' && !isReportMonth(f.period) ? [] : reportPicks(f[k]));
  const next = { ...f };
  if (keys.every((k) => held(k).includes(pick[k]!))) {
    const several = keys.filter((k) => held(k).length > 1);
    for (const k of several) next[k] = held(k).filter((v) => v !== pick[k]).join('|');
    if (!several.length) for (const k of keys) delete next[k];
  } else {
    for (const k of keys) next[k] = [...new Set([...held(k), pick[k]!])].join('|');
  }
  return next;
}

// ── Figures ──────────────────────────────────────────────────────────────────

export function countReport(rows: ClientReportRow[], dim: Exclude<ReportDim, 'period'> | 'month'): { name: string; n: number }[] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(reportValue(r, dim), (m.get(reportValue(r, dim)) ?? 0) + 1);
  return [...m].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1));
}

/** Every month from the first work order to today, quiet ones included. */
export function reportMonths(rows: Pick<ClientReportRow, 'month'>[], today: string): string[] {
  if (!rows.length) return [];
  const first = rows.reduce((a, r) => (r.month < a ? r.month : a), rows[0].month);
  const out: string[] = [];
  let [y, m] = first.split('-').map(Number);
  for (let key = first; key <= today.slice(0, 7); key = `${y}-${String(m).padStart(2, '0')}`) {
    out.push(key);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

export interface ReportPace {
  /** Over finished months only: the running month would pull it down. */
  perMonth: number | null;
  months: number;
  thisMonth: number;
  /** The month before, up to the same day of the month. */
  lastMonthByNow: number;
  lastMonth: string | null;
}
/** `months` comes from the whole client, so a quiet month counts as zero. */
export function reportPace(rows: ClientReportRow[], months: string[], today: string): ReportPace {
  const now = today.slice(0, 7);
  const done = months.filter((m) => m < now);
  const last = done.length ? done[done.length - 1] : null;
  const n = rows.filter((r) => r.month < now).length;
  return {
    perMonth: done.length ? n / done.length : null,
    months: done.length,
    thisMonth: rows.filter((r) => r.month === now).length,
    lastMonthByNow: last ? rows.filter((r) => r.month === last && r.day.slice(8) <= today.slice(8)).length : 0,
    lastMonth: last,
  };
}

// ── Money ────────────────────────────────────────────────────────────────────

export type ReportMoney = 'invoiced' | 'cost' | 'quote' | 'profit';
/** A job invoiced for this much or more is a project, below it a work order. */
export const REPORT_PROJECT_FROM = 10_000;
export type ReportSize = 'all' | 'under' | 'project';
/** A job not invoiced has no size, so it is only under all of them. */
export const reportOfSize = (r: Pick<ClientReportRow, 'invoiced'>, size: ReportSize): boolean =>
  size === 'all' || (r.invoiced !== null && r.invoiced >= REPORT_PROJECT_FROM === (size === 'project'));
export type ReportMeasure = ReportMoney | 'accept_days' | 'accept_hours' | 'invoice_days' | 'complete_days' | 'cycle_days' | 'quote_days' | 'approval_days' | 'over_nte' | 'repeat_rate' | 'store_happy' | 'first_fix' | 'respond_days' | 'p1_window' | `${ReportCheck}.${ReportShare}`;
/** An emergency is answered in time when we check in this many hours after it was assigned to us. */
export const REPORT_P1_HOURS = 4;
export const isReportP1 = (r: Pick<ClientReportRow, 'priority'>): boolean => reportLevel(r.priority) === REPORT_LEVELS[0];
/** Profit = invoiced on Ecotrak less cost on ClickUp, only when both are there. */
export function reportAmount(r: ClientReportRow, m: ReportMeasure): number | null {
  if (m === 'accept_hours') return r.accept_days === null ? null : r.accept_days * 24;
  // 100 or 0: was the quote above the NTE of the moment we sent it?
  if (m === 'over_nte') return r.quote === null || r.nte_sent === null ? null : r.quote > r.nte_sent ? 100 : 0;
  if (m === 'store_happy') return !reportAnswered(r) ? null : r.store === 'Happy' ? 100 : 0;
  if (m === 'repeat_rate') return r.repeat === 'Cancelled' ? null : r.repeat === 'Not a repeat' ? 0 : 100;
  if (m === 'respond_days') return r.checked_in_at ? (Date.parse(r.checked_in_at) - Date.parse(r.assigned_at)) / 86_400_000 : null;
  if (m === 'p1_window') return !isReportP1(r) || !r.checked_in_at ? null : reportAmount(r, 'respond_days')! * 24 <= REPORT_P1_HOURS ? 100 : 0;
  if (m === 'first_fix') return !REPORT_FIX_JUDGED.includes(r.fix) ? null : r.fix === 'Fixed first time' ? 100 : 0;
  if (m.includes('.')) {
    // 100 or 0, so an average of it is a percentage.
    const [c, t] = m.split('.') as [ReportCheck, ReportShare];
    const hit = (x: ReportTiming) => r[c] === REPORT_CHECKS[c][x];
    return !reportJudged(c).includes(r[c]) ? null : (t === 'by' ? hit('on') || hit('early') : hit(t)) ? 100 : 0;
  }
  if (m !== 'profit') return r[m as Exclude<typeof m, `${string}.${string}`>];
  return r.cost === null || r.invoiced === null ? null : Math.round((r.invoiced - r.cost) * 100) / 100;
}

const sum = (v: number[]) => Math.round(v.reduce((a, b) => a + b, 0) * 100) / 100;
export const reportAverage = (v: number[]): number | null => (v.length ? sum(v) / v.length : null);
export function reportMedian(v: number[]): number | null {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export interface ReportStats {
  n: number;
  total: number;
  average: number | null;
  median: number | null;
  low: ClientReportRow | null;
  high: ClientReportRow | null;
}
export function reportStats(rows: ClientReportRow[], m: ReportMeasure): ReportStats {
  const has = rows.filter((r) => reportAmount(r, m) !== null);
  const v = has.map((r) => reportAmount(r, m)!);
  const pick = (better: (a: number, b: number) => boolean) =>
    has.reduce<ClientReportRow | null>((best, r) => (best === null || better(reportAmount(r, m)!, reportAmount(best, m)!) ? r : best), null);
  return { n: v.length, total: sum(v), average: reportAverage(v), median: reportMedian(v), low: pick((a, b) => a < b), high: pick((a, b) => a > b) };
}

// ── Time to accept: outliers ─────────────────────────────────────────────────

/** The team's day, 4 PM to 1 AM in Lebanon, kept as 9 AM to 6 PM Eastern all year. */
export const REPORT_WORKDAY = { from: 9, to: 18 } as const;
const CLOCK = new Intl.DateTimeFormat('en-US', { timeZone: OBI_TIME_ZONE, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
/** The Eastern hour of the day, 8:30 AM = 8.5. */
export function reportHour(at: string): number {
  const part = (type: string) => Number(CLOCK.formatToParts(new Date(at)).find((p) => p.type === type)!.value);
  return part('hour') + part('minute') / 60;
}
export type ReportHours = 'all' | 'normal' | 'after';
/** By when the job was assigned to us; weekends keep the same hours. */
export const reportHoursOf = (r: ClientReportRow): Exclude<ReportHours, 'all'> => {
  const h = reportHour(r.assigned_at);
  return h >= REPORT_WORKDAY.from && h < REPORT_WORKDAY.to ? 'normal' : 'after';
};

/** The value a share of them is under, read between two neighbours when it falls there. */
function quantile(sorted: number[], share: number): number {
  const k = (sorted.length - 1) * share;
  const low = Math.floor(k);
  return sorted[low] + ((sorted[low + 1] ?? sorted[low]) - sorted[low]) * (k - low);
}
/** Longer than this is an outlier: the top of the middle half of the values,
    plus three times that half's width. A few extreme ones hardly move it. */
export function reportOutlierLimit(values: number[]): number | null {
  if (values.length < 4) return null;
  const s = [...values].sort((a, b) => a - b);
  const [q1, q3] = [quantile(s, 0.25), quantile(s, 0.75)];
  return q3 + 3 * (q3 - q1);
}

export interface ReportOutliers {
  /** Days; null when there are too few jobs to say. */
  limit: number | null;
  accepted: ClientReportRow[];
  /** Slowest first. */
  outliers: ClientReportRow[];
  median: number | null;
  average: number | null;
  averageWithout: number | null;
}
/** `every` sets the limit, so the page's filters never change which jobs are
    outliers; `shown` is what the filters leave. */
export function reportOutliers(every: ClientReportRow[], shown: ClientReportRow[], hours: ReportHours): ReportOutliers {
  const take = (rows: ClientReportRow[]) => rows.filter((r) => r.accept_days !== null && (hours === 'all' || reportHoursOf(r) === hours));
  const times = (rows: ClientReportRow[]) => rows.map((r) => r.accept_days!);
  const limit = reportOutlierLimit(times(take(every)));
  const accepted = take(shown);
  const over = (r: ClientReportRow) => limit !== null && r.accept_days! > limit;
  return {
    limit, accepted,
    outliers: accepted.filter(over).sort((a, b) => b.accept_days! - a.accept_days!),
    median: reportMedian(times(accepted)),
    average: reportAverage(times(accepted)),
    averageWithout: reportAverage(times(accepted.filter((r) => !over(r)))),
  };
}

export type ReportGroupBy = 'month' | 'state' | 'trade' | 'priority';
export interface ReportGroup {
  name: string;
  n: number;
  total: number;
  average: number;
  median: number;
}
/** Months in calendar order, empty ones kept; states and trades largest first, priorities from P1. */
export function reportGroups(rows: ClientReportRow[], m: ReportMeasure, by: ReportGroupBy, months: string[]): ReportGroup[] {
  const g = new Map<string, number[]>(by === 'month' ? months.map((x) => [x, []]) : []);
  for (const r of rows) {
    const v = reportAmount(r, m);
    if (v === null) continue;
    const name = by === 'priority' ? reportLevel(r.priority) : r[by];
    if (!g.has(name)) g.set(name, []);
    g.get(name)!.push(v);
  }
  const out = [...g].map(([name, v]) => ({ name, n: v.length, total: sum(v), average: reportAverage(v) ?? 0, median: reportMedian(v) ?? 0 }));
  // Days added up mean nothing, so times go by how many there are.
  const size = (g: ReportGroup) => (m.endsWith('_days') ? g.n : g.total);
  if (by === 'priority') return REPORT_LEVELS.flatMap((l) => out.find((x) => x.name === l) ?? []);
  return by === 'month' ? out : out.sort((a, b) => size(b) - size(a) || (a.name < b.name ? -1 : 1));
}
