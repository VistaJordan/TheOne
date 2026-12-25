// The client dashboards (migration 0256, /green-thumb).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  reportDay,
  filterReport,
  inReportPeriod,
  isReportMonth,
  makeReportRange,
  reportClickUpKey,
  reportClickUpMoney,
  reportFinished,
  reportInvoiced,
  reportOfSize,
  reportClickUpBfi,
  reportFirstFix,
  reportLevel,
  reportDays,
  reportGroups,
  reportInvoiceRejects,
  reportInvoiceTimes,
  reportRejectOpen,
  reportResendDays,
  reportInvoicing,
  reportHour,
  reportHoursOf,
  reportMedian,
  reportOutlierLimit,
  reportOutliers,
  reportProposal,
  reportQuote,
  REPORT_ASKS,
  REPORT_FOLLOW_KINDS,
  filterFollowUps,
  reportFollowKind,
  type ReportFollowUp,
  reportRecurring,
  reportRecurringOf,
  reportReopened,
  reportRepeats,
  reportStore,
  reportStoreNote,
  reportStoreProblem,
  reportAnswered,
  reportToCall,
  reportClickUpMod,
  reportRevisions,
  reportStats,
  reportAcceptance,
  reportAmount,
  reportArrival,
  reportChecks,
  reportForCustomer,
  reportMoments,
  reportMonths,
  reportPace,
  reportStage,
  reportStatusLabel,
  reportSteps,
  addReport,
  toggleReport,
  type ClientReportRow,
} from '../packages/shared/src/clientReport';
import { MEASURED } from '../apps/web/src/lib/clientReportMeasures';

const read = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const status = (at: string, from: string, to: string, companyName = 'Seamlessfm LLC ') => ({
  dateCreated: at, user: { companyName }, historyChanges: [{ field: 'Status Updated', from, to }],
});
const row = (r: Partial<ClientReportRow>): ClientReportRow => ({
  wo: '1', obi_wo: null, assigned_at: '', accepted_at: null, month: '2026-11', day: '2026-11-10', acceptance: 'Accepted', stage: 'Completed',
  eco: 'Completed', obi: 'Invoiced', place: 'A', city: '', state: 'PA', trade: 'Electric', priority: 'P1',
  proposal: 'Not needed', ask: 'No proposal sent', rejections: 0, revisions: 0, cost: null, invoiced: null, quote: null, finished: true, ready_at: null, submitted_at: null, invoice_status: null, invoice_days: null, waiting_days: null, invoice_rejects: [], invoicing: 'Not completed', accept_days: null, completed_at: null, complete_days: null, cycle_days: null, scheduled_at: null, due_at: null, checked_in_at: null, zone: 'America/New_York', ivr: 'No visit', ivr_due: 'No visit', sched_due: 'No visit', fix: 'Fixed first time', fix_why: 'No second visit', visits: 1, quote_sent_at: null, quote_days: null, approval_days: null, nte_first: null, nte_sent: null, nte: null, asset: 'Doors', problem_type: '', description: '', reopened: 0, repeat: 'Not a repeat', repeat_of: null, store: 'No result recorded', store_note: '', store_on: null, ...r,
});

describe('reading Ecotrak', () => {
  it('starts from the hand-over to us, and takes only our own Accepted after it', () => {
    const h = [
      status('2026-08-05T15:00:00Z', 'Pending', 'Accepted'),
      { dateCreated: '2026-08-05T14:00:00Z', historyChanges: [{ field: 'serviceProvider', oldText: 'Other', newText: 'Seamlessfm LLC' }] },
      status('2026-08-04T10:00:00Z', 'Pending', 'Accepted', 'Other Vendor'),
      status('2026-08-06T10:00:00Z', 'Arrived', 'Completed'),
    ];
    expect(reportMoments(h, '2026-08-01T00:00:00Z')).toEqual({
      assigned_at: '2026-08-05T14:00:00.000Z', accepted_at: '2026-08-05T15:00:00.000Z', completed_at: '2026-08-06T10:00:00.000Z',
    });
    expect(reportSteps(h).map((s) => s.status)).toEqual(['Accepted', 'Accepted', 'Completed']);
    expect(reportMoments([], '2026-08-01T00:00:00Z')).toEqual({ assigned_at: '2026-08-01T00:00:00.000Z', accepted_at: null, completed_at: null });
  });

  it('says whether we took it and how far it is', () => {
    expect(reportAcceptance('CANCELLED', null)).toBe('Not accepted');
    expect(reportAcceptance('CANCELLED', '2026-08-05T15:00:00Z')).toBe('Accepted');
    expect(reportAcceptance('PENDING_SP_ACCEPTANCE', null)).toBe('Waiting for us');
    expect(reportAcceptance('COMPLETED', null)).toBe('Accepted');
    expect([reportStage('COMPLETED'), reportStage('CANCELLED'), reportStage('PROPOSAL_APPROVED')]).toEqual(['Completed', 'Cancelled', 'Open']);
    expect(reportStatusLabel('PROPOSAL_APPROVED')).toBe('Proposal approved');
    expect(reportForCustomer(1471915)?.code).toBe('green-thumb');
    expect(reportForCustomer(1)).toBeNull();
  });
});

describe('IVR compliance', () => {
  const eta = (at: string, newText: string, companyName = 'Seamlessfm LLC ') => ({ dateCreated: at, user: { companyName }, historyChanges: [{ field: 'eta', oldText: '', newText }] });
  const came = (at: string) => status(at, 'En Route', 'Arrived');
  const ivr = (h: Parameters<typeof reportArrival>[0], zone = 'America/New_York') => reportChecks(reportArrival(h), zone, 'Completed', 'Accepted').ivr;
  it('takes the date in force at the first check-in; a later change is for a later visit', () => {
    const h = [
      eta('2026-10-01T10:00:00Z', 'Oct 3, 2026 at 6:00 PM'), eta('2026-10-02T10:00:00Z', 'Oct 5, 2026 at 6:00 PM'), came('2026-10-05T15:00:00Z'),
      eta('2026-10-06T10:00:00Z', 'Oct 9, 2026 at 6:00 PM'), came('2026-10-09T15:00:00Z'),
    ];
    expect(reportArrival(h)).toEqual({ scheduled_at: '2026-10-05T18:00:00.000Z', due_at: null, checked_in_at: '2026-10-05T15:00:00.000Z' });
    expect(ivr(h)).toBe('Arrived on time');
  });
  it('early, late, and the day is the one at the store', () => {
    expect(ivr([eta('2026-10-01T10:00:00Z', 'Oct 5, 2026 at 6:00 PM'), came('2026-10-04T15:00:00Z')])).toBe('Arrived early');
    expect(ivr([eta('2026-10-01T10:00:00Z', 'Oct 5, 2026 at 6:00 PM'), came('2026-10-06T15:00:00Z')])).toBe('Arrived late');
    // 05:00 UTC on the 6th: still the 5th in Las Vegas, already the 6th in New York.
    const night = [eta('2026-10-01T10:00:00Z', 'Oct 5, 2026 at 6:00 PM'), came('2026-10-06T05:00:00Z')];
    expect([ivr(night, 'America/Los_Angeles'), ivr(night)]).toEqual(['Arrived on time', 'Arrived late']);
  });
  it("Ecotrak's own date or the client's is not a date we scheduled; nobody came is its own answer", () => {
    expect(ivr([came('2026-10-05T15:00:00Z')])).toBe('No date set by us');
    expect(ivr([eta('2026-10-01T10:00:00Z', 'Oct 5, 2026 at 6:00 PM', 'Green Thumb Industries (GTI)'), came('2026-10-05T15:00:00Z')])).toBe('No date set by us');
    expect(ivr([])).toBe('Completed, no check-in');
    expect(reportChecks(reportArrival([]), 'America/New_York', 'Open', 'Accepted').ivr).toBe('Not checked in yet');
    expect(reportChecks(reportArrival([]), 'America/New_York', 'Cancelled', 'Accepted').ivr).toBe('No visit');
  });
  it('the due date is what our first change replaced, else the date Ecotrak still shows', () => {
    const change = (at: string, oldText: string, newText: string) => ({ dateCreated: at, user: { companyName: 'Seamlessfm LLC ' }, historyChanges: [{ field: 'eta', oldText, newText }] });
    const h = [change('2026-10-01T10:00:00Z', 'Oct 2, 2026 at 6:00 PM', 'Oct 5, 2026 at 6:00 PM'), change('2026-10-02T10:00:00Z', 'Oct 5, 2026 at 6:00 PM', 'Oct 6, 2026 at 6:00 PM'), came('2026-10-06T15:00:00Z')];
    const a = reportArrival(h, '2026-10-06T18:00:00.000+0000');
    expect(a.due_at).toBe('2026-10-02T18:00:00.000Z');
    expect(reportChecks(a, 'America/New_York', 'Completed', 'Accepted')).toEqual({ ivr: 'Arrived on time', ivr_due: 'Arrived after the due date', sched_due: 'Scheduled after the due date' });
    const left = reportArrival([came('2026-10-04T15:00:00Z')], '2026-10-06T18:00:00.000+0000');
    expect(left.due_at).toBe('2026-10-06T18:00:00.000Z');
    expect(reportArrival([], '2026-10-06T18:00:00').due_at).toBe('2026-10-06T18:00:00.000Z');
    expect(reportChecks(left, 'America/New_York', 'Completed', 'Accepted')).toEqual({ ivr: 'No date set by us', ivr_due: 'Arrived before the due date', sched_due: 'No date set by us' });
    // Scheduled and still to be visited: only the schedule has a verdict.
    expect(reportChecks(reportArrival(h.slice(0, 1)), 'America/New_York', 'Open', 'Accepted')).toEqual({ ivr: 'Not checked in yet', ivr_due: 'Not checked in yet', sched_due: 'Scheduled after the due date' });
  });
  it('the percentage is of the jobs we scheduled', () => {
    const v = (m: 'ivr.on' | 'ivr.by' | 'ivr.early' | 'ivr.late') => (['Arrived on time', 'Arrived early', 'Arrived late', 'No date set by us', 'Not checked in yet'] as const).map((x) => reportAmount(row({ ivr: x }), m));
    expect([v('ivr.on'), v('ivr.by'), v('ivr.early'), v('ivr.late')]).toEqual([[100, 0, 0, null, null], [100, 100, 0, null, null], [0, 100, 0, null, null], [0, 0, 100, null, null]]);
  });
});

describe('filters and pace', () => {
  it('a chart leaves out its own filter only', () => {
    const rows = [row({ wo: '1' }), row({ wo: '2', eco: 'Accepted' }), row({ wo: '3', eco: 'Accepted', state: 'NV' })];
    expect(filterReport(rows, { eco: 'Accepted', state: 'PA' }, '2026-12-23').map((r) => r.wo)).toEqual(['2']);
    expect(filterReport(rows, { eco: 'Accepted', state: 'PA' }, '2026-12-23', ['eco']).map((r) => r.wo)).toEqual(['1', '2']);
  });
  it('a second click clears, a different part replaces', () => {
    const one = toggleReport({ state: 'PA' }, { period: '2026-11', eco: 'Accepted' });
    expect(one).toEqual({ state: 'PA', period: '2026-11', eco: 'Accepted' });
    expect(toggleReport(one, { period: '2026-11', eco: 'Accepted' })).toEqual({ state: 'PA' });
    expect(toggleReport(one, { period: '2026-12', eco: 'Accepted' }).period).toBe('2026-12');
  });
  it('Ctrl + click picks several in one chart, and takes one off again', () => {
    const rows = [row({ wo: '1', state: 'PA' }), row({ wo: '2', state: 'NV' }), row({ wo: '3', state: 'OH' })];
    const two = addReport(toggleReport({}, { state: 'PA' }), { state: 'NV' });
    expect(two).toEqual({ state: 'PA|NV' });
    expect(filterReport(rows, two, '').map((r) => r.wo)).toEqual(['1', '2']);
    expect(addReport(two, { state: 'PA' })).toEqual({ state: 'NV' });
    expect(addReport({ state: 'NV' }, { state: 'NV' })).toEqual({});
    // A plain click on one of them leaves that one alone.
    expect(toggleReport(two, { state: 'NV' })).toEqual({ state: 'NV' });
  });
  it('Ctrl + click on months, and on parts of a column', () => {
    const months = addReport({ period: '2026-11' }, { period: '2026-12' });
    expect(isReportMonth(months.period)).toBe(true);
    expect(filterReport([row({ wo: '1', day: '2026-11-03', month: '2026-11' }), row({ wo: '2', day: '2026-12-03', month: '2026-12' }), row({ wo: '3', day: '2026-10-03', month: '2026-10' })], months, '').map((r) => r.wo)).toEqual(['1', '2']);
    // The last 30 days are not a month: a month picked in a chart replaces them.
    expect(addReport({ period: 'last:30' }, { period: '2026-12' }).period).toBe('2026-12');
    const parts = addReport({ period: '2026-11', eco: 'Accepted' }, { period: '2026-12', eco: 'Accepted' });
    expect(parts).toEqual({ period: '2026-11|2026-12', eco: 'Accepted' });
    expect(addReport(parts, { period: '2026-12', eco: 'Accepted' })).toEqual({ period: '2026-11', eco: 'Accepted' });
  });
  it('periods', () => {
    const d = { day: '2026-12-17', month: '2026-12' };
    expect([inReportPeriod(d, 'last:7', '2026-12-23'), inReportPeriod(d, 'last:7', '2026-12-24')]).toEqual([true, false]);
    expect([inReportPeriod(d, '2026-12', ''), inReportPeriod(d, '2026', ''), inReportPeriod(d, '2025', '')]).toEqual([true, true, false]);
  });
  it('one day, or two dates with both counted', () => {
    const on = (day: string, p: string) => inReportPeriod({ day, month: day.slice(0, 7) }, p, '2026-12-23');
    expect([on('2026-12-05', '2026-12-05'), on('2026-12-06', '2026-12-05')]).toEqual([true, false]);
    expect(['2026-11-29', '2026-11-30', '2026-12-05', '2026-12-06'].map((d) => on(d, '2026-11-30..2026-12-05'))).toEqual([false, true, true, false]);
    expect(makeReportRange('2026-12-05', '2026-11-30', false)).toBe('2026-11-30..2026-12-05');
    // "last:30" has a month's seven characters.
    expect(['2026-12', 'last:30', '2026', undefined].map(isReportMonth)).toEqual([true, false, false, false]);
  });
  it('amounts and text: not recorded is neither high nor low', () => {
    const rows = [row({ wo: '7708611', cost: 100, invoiced: 90, place: 'Rise Paterson' }), row({ wo: '2', cost: 900, invoiced: 1200, obi_wo: 'WO-7' }), row({ wo: '3' })];
    const ids = (f: Parameters<typeof filterReport>[1]) => filterReport(rows, f, '').map((r) => r.wo);
    expect([ids({ cost: '100..' }), ids({ cost: '..100' }), ids({ cost: '101..900' }), ids({ profit: '..-1' })]).toEqual([['7708611', '2'], ['7708611'], ['2'], ['7708611']]);
    expect([ids({ text: 'paterson 7708' }), ids({ text: 'wo-7' }), ids({ invoice_status: 'Not recorded', cost: '..5000' })]).toEqual([['7708611'], ['2'], ['7708611', '2']]);
    expect([makeReportRange('900', '1000', true), makeReportRange('5', '', true), makeReportRange(' ', '', true)]).toEqual(['900..1000', '5..', null]);
  });
  it('time to accept is filtered in hours, and groups go by how many jobs', () => {
    const rows = [row({ wo: '1', accept_days: 0.5 }), row({ wo: '2', accept_days: 1 / 48, state: 'NV' }), row({ wo: '3', accept_days: 0.01, state: 'NV' }), row({ wo: '4' })];
    expect(filterReport(rows, { accept_hours: '1..' }, '').map((r) => r.wo)).toEqual(['1']);
    expect(filterReport(rows, { accept_hours: '..1' }, '').map((r) => r.wo)).toEqual(['2', '3']);
    expect(reportGroups(rows, 'accept_days', 'state', []).map((g) => [g.name, g.n])).toEqual([['NV', 2], ['PA', 1]]);
  });
  it('averages finished months, quiet ones included', () => {
    const rows = [
      row({ month: '2026-10', day: '2026-10-05' }), row({ month: '2026-10', day: '2026-10-06' }), row({ month: '2026-10', day: '2026-10-07' }),
      row({ month: '2026-12', day: '2026-12-02' }), row({ month: '2026-11', day: '2026-11-28' }),
    ];
    const months = reportMonths(rows, '2026-12-23');
    expect(months).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(reportPace(rows, months, '2026-12-23')).toEqual({ perMonth: 2, months: 2, thisMonth: 1, lastMonthByNow: 0, lastMonth: '2026-11' });
    expect(reportMonths([{ month: '2026-12' }], '2027-01-02')).toEqual(['2026-12', '2027-01']);
  });
});

describe('proposals and money', () => {
  const steps = (...to: string[]) => to.map((t, i) => status(`2026-08-0${i + 1}T10:00:00Z`, '', t));
  it('a proposal ends as Ecotrak says, a closed one as its history says', () => {
    expect(reportProposal(steps('Accepted', 'Completed'), null)).toBe('Not needed');
    expect(reportProposal(steps('Accepted', 'Submitting Proposal', 'Completed'), null)).toBe('Not sent yet');
    expect(reportProposal(steps('Proposal Submitted', 'Proposal Rejected', 'Completed'), { proposal_status: { id: 1, name: 'Closed' } })).toBe('Rejected');
    expect(reportProposal(steps('Proposal Submitted', 'Completed'), { proposal_status: 'Closed' })).toBe('Waiting for an answer');
    expect(reportProposal(steps('Proposal Rejected', 'Proposal Submitted'), { proposal_status: 'Approved' })).toBe('Approved');
  });
  it('a revision is a proposal sent again after a rejection, each one counted', () => {
    expect(reportRevisions(steps('Proposal Submitted', 'Proposal Rejected', 'Completed'))).toEqual({ rejections: 1, revisions: 0 });
    expect(reportRevisions(steps('Proposal Submitted', 'Proposal Rejected', 'Arrived', 'Proposal Submitted', 'Proposal Rejected', 'Proposal Submitted', 'Proposal Approved'))).toEqual({ rejections: 2, revisions: 2 });
    expect(reportRevisions(steps('Proposal Submitted', 'Proposal Approved', 'Proposal Submitted'))).toEqual({ rejections: 0, revisions: 0 });
  });
  it('reads Total Invoiced back from ClickUp profit and cost; zero is not recorded', () => {
    expect(reportClickUpMoney([{ name: '34. Cost', value: '320' }, { name: 'Profit', value: '131.01000000000002' }])).toEqual({ cost: 320, invoiced: 451.01 });
    expect(reportClickUpMoney([{ name: '34. Cost', value: '0' }, { name: 'Profit' }])).toEqual({ cost: null, invoiced: null });
    expect([reportClickUpKey(' 7978246.01 '), reportClickUpKey('GTI-1097-001')]).toEqual(['7978246', 'GTI-1097-001']);
  });
  it('invoiced is the amount of the invoice on Ecotrak, a rejected one included', () => {
    expect([reportInvoiced('APPROVED', '640.93'), reportInvoiced('REJECTED', '222.42'), reportInvoiced('INVOICE_NOT_REQUIRED', '5'), reportInvoiced('APPROVED', '0'), reportInvoiced(null, null)]).toEqual([640.93, 222.42, null, null, null]);
    expect([reportFinished('COMPLETED', 640.93), reportFinished('COMPLETED', null), reportFinished('ACCEPTED', 222.42)]).toEqual([true, false, false]);
    expect(read('apps', 'api', 'src', 'services', 'clientReport.ts')).toContain('invoiced: reportInvoiced(r.invoice_status, r.invoice_amount)');
  });
  it('asks the invoice itself for its amount: the work order names only its id and status', async () => {
    const asked: string[] = [];
    const answers: Record<string, unknown> = { '/api/invoices/9/history': { history: [] }, '/v1/invoices/9': { invoice: { id: 9, total_amount: '640.93' } } };
    const fake = { fetchWorkOrder: async () => ({ invoice: { id: 9, status: 'APPROVED' } }), get: async (path: string) => { asked.push(path); return answers[path]; } };
    const { EcotrakClient } = await import('../apps/api/src/modules/integrations/ecotrak/client');
    expect(await EcotrakClient.prototype.fetchInvoice.call(fake as never, '1')).toEqual({ invoice: { id: 9, status: 'APPROVED', amount: '640.93' }, history: [] });
    expect(asked).toEqual(['/api/invoices/9/history', '/v1/invoices/9']);
  });
  it('$10,000 and over is a project, below it a work order, and a job not invoiced is neither', () => {
    const of = (size: Parameters<typeof reportOfSize>[1]) => [9999.99, 10000, null].map((invoiced) => reportOfSize({ invoiced }, size));
    expect([of('all'), of('under'), of('project')]).toEqual([[true, true, true], [true, false, false], [false, true, false]]);
  });
  it('totals, average, median, lowest and highest, leaving out what is not recorded', () => {
    const rows = [
      row({ wo: 'a', cost: 100, invoiced: 50 }), row({ wo: 'b', cost: 200, invoiced: 500, month: '2026-12', state: 'NV' }),
      row({ wo: 'c', cost: 600, invoiced: 700 }), row({ wo: 'd', invoiced: 900 }),
    ];
    const s = reportStats(rows, 'profit');
    expect([s.n, s.total, s.average, s.median, s.low?.wo, s.high?.wo]).toEqual([3, 350, 350 / 3, 100, 'a', 'b']);
    expect(reportMedian([4, 1, 3, 2])).toBe(2.5);
    expect(reportGroups(rows, 'cost', 'month', ['2026-10', '2026-11', '2026-12'])).toEqual([
      { name: '2026-10', n: 0, total: 0, average: 0, median: 0 }, { name: '2026-11', n: 2, total: 700, average: 350, median: 350 }, { name: '2026-12', n: 1, total: 200, average: 200, median: 200 },
    ]);
    expect(reportGroups(rows, 'cost', 'state', []).map((g) => g.name)).toEqual(['PA', 'NV']);
  });
});

describe('time to invoice', () => {
  const added = (at: string) => ({ action: 'Add Invoice', dateCreated: at });
  it('counts from the last completion before the first submission', () => {
    const wo = [status('2026-08-01T10:00:00Z', 'Arrived', 'Completed'), status('2026-08-03T10:00:00Z', 'Arrived', 'Completed'), status('2026-08-20T10:00:00Z', 'Arrived', 'Completed')];
    const t = reportInvoiceTimes(wo, [status('2026-08-06T10:00:00Z', 'Rejected', 'Pending Approval'), added('2026-08-04T22:00:00Z')]);
    expect(t).toEqual({ submitted_at: '2026-08-04T22:00:00.000Z', ready_at: '2026-08-03T10:00:00.000Z' });
    expect(reportDays(t.ready_at, t.submitted_at)).toBe(1.5);
    expect(reportInvoiceTimes(wo, [])).toEqual({ submitted_at: null, ready_at: null });
  });

  it('times each rejection of an invoice on its own', () => {
    const now = Date.parse('2026-12-20T00:00:00Z');
    const gti = 'Green Thumb Industries (GTI)';
    const no = (at: string) => status(at, 'Pending Approval', 'Rejected', gti);
    const again = (at: string) => status(at, 'Rejected', 'Pending Approval');
    // Written twice by Ecotrak: one rejection. The second round is approved, taken back and rejected.
    const twice = reportInvoiceRejects([again('2026-12-04T00:00:00Z'), no('2026-12-01T00:00:00Z'), no('2026-12-01T00:00:00Z'), status('2026-12-05T00:00:00Z', 'Pending Approval', 'Approved', gti), status('2026-12-09T00:00:00Z', 'Approved', 'Pending Approval', gti), no('2026-12-10T00:00:00Z')], now);
    expect(twice.map((x) => [x.days, x.open])).toEqual([[3, false], [10, true]]);
    const approved = reportInvoiceRejects([no('2026-12-01T00:00:00Z'), status('2026-12-07T00:00:00Z', 'Pending Approval', 'Approved', gti)], now);
    expect(approved).toEqual([{ rejected_at: '2026-12-01T00:00:00.000Z', resent_at: null, open: false, days: null }]);
    const rows = [row({ invoice_rejects: twice }), row({ invoice_rejects: approved }), row({})];
    expect(reportResendDays(rows)).toEqual([3]);
    expect(rows.map((r) => reportRejectOpen(r)?.days ?? null)).toEqual([10, null, null]);
  });
  it('groups, and tells waiting from nothing to invoice', () => {
    expect([0, 1, 1.5, 3, 7, 7.1].map((d) => reportInvoicing(d, 'APPROVED', 'Completed'))).toEqual(['Within 1 day', 'Within 1 day', '1 to 2 days', '2 to 3 days', '3 to 7 days', 'Over 7 days']);
    expect(reportInvoicing(null, null, 'Completed')).toBe('Not invoiced yet');
    expect(reportInvoicing(null, null, 'Open')).toBe('Not completed');
    expect(reportInvoicing(2, 'INVOICE_NOT_REQUIRED', 'Completed')).toBe('No invoice needed');
  });
  it('orders states by how many invoices, not by days added up', () => {
    const rows = [row({ state: 'NV', invoice_days: 60 }), row({ invoice_days: 1 }), row({ invoice_days: 2 })];
    expect(reportGroups(rows, 'invoice_days', 'state', []).map((g) => [g.name, g.median])).toEqual([['PA', 1.5], ['NV', 60]]);
  });
});

describe('who may open it', () => {
  const service = read('apps', 'api', 'src', 'services', 'clientReport.ts');
  it('asks the list for the person signed in and the person viewed as, with no super admin way round', () => {
    expect(service).toContain('new Set([auth.user.id, auth.actingAs.id])');
    expect(service).not.toMatch(/isSuperAdmin/);
    const routes = read('apps', 'api', 'src', 'routes', 'clientReport.ts');
    expect(routes.match(/app\.get\(/g)!.length).toBe(routes.match(/await assertReportAccess\(req\.auth, code\);/g)!.length);
  });
  it('the migration and the seed name the same people', () => {
    const names = (s: string) => /ARRAY\[('Elise%'[^\]]*)\]/.exec(s)?.[1];
    expect(names(read('packages', 'db', 'migrations', '0256_client_report.sql'))).toBe(names(read('packages', 'db', 'src', 'seed.ts')));
    expect(names(read('packages', 'db', 'src', 'seed.ts'))!.split(',')).toHaveLength(7);
  });
  it('signing in from the link opens it; every other sign-in still lands on Work Orders', () => {
    const page = read('apps', 'web', 'src', 'pages', 'SignInPage.tsx');
    expect(page).toContain("return report ? `/${report.code}` : HOME;");
  });
});

it('a click on an empty space takes off only what was clicked on the charts', () => {
  const page = read('apps', 'web', 'src', 'pages', 'ClientReportPage.tsx');
  expect(page).toContain('<main className="crp-main" onClick={onEmptyClick}>');
  expect(page).toContain('for (const d of clicked) delete next[d];');
  expect(page).toContain("closest('button, a, input, select, label, table')");
});

it('Work orders has a chart per location, busiest first, every location one click away', () => {
  const page = read('apps', 'web', 'src', 'pages', 'ClientReportPage.tsx');
  expect(page).toContain("<LocationCard rows={filterReport(rows, filters, today, ['place'])}");
  expect(page).toContain('limit={all ? Infinity : PLACES_SHOWN}');
});

describe('outliers in the time to accept', () => {
  const at = (assigned_at: string, minutes: number | null, wo = '1') => row({ wo, assigned_at, accept_days: minutes === null ? null : minutes / 1440 });
  it('normal hours are 9 AM to 6 PM Eastern, summer and winter, weekends too', () => {
    expect(reportHour('2026-12-01T13:30:00Z')).toBe(8.5);
    expect(reportHour('2026-12-01T05:00:00Z')).toBe(0);
    const of = (t: string) => reportHoursOf(at(t, 1));
    expect(['2026-12-01T13:59:00Z', '2026-12-01T14:00:00Z', '2026-12-01T22:59:00Z', '2026-12-01T23:00:00Z'].map(of)).toEqual(['after', 'normal', 'normal', 'after']);
    expect(of('2026-08-03T13:00:00Z')).toBe('normal');
    expect(of('2026-12-06T18:00:00Z')).toBe('normal'); // a Sunday
  });
  it('the limit is the top of the middle half plus three times its width, and one extreme job does not move it', () => {
    expect(reportOutlierLimit([1, 2, 3, 4, 5])).toBe(4 + 3 * 2);
    expect(reportOutlierLimit([1, 2, 3, 4, 5000])).toBe(10);
    expect(reportOutlierLimit([4, 1, 3, 2])).toBeCloseTo(3.25 + 3 * 1.5);
    expect(reportOutlierLimit([1, 2, 3])).toBeNull();
  });
  it('each view has its own limit, set by every job whatever the filters leave', () => {
    const day = [1, 2, 3, 4, 5, 60].map((m, i) => at('2026-12-01T15:00:00Z', m, `d${i}`));
    const night = [100, 200, 300, 400, 500].map((m, i) => at('2026-12-01T06:00:00Z', m, `n${i}`));
    const every = [...day, ...night, at('2026-12-01T15:00:00Z', null, 'x')];
    expect(reportOutliers(every, every, 'normal').outliers.map((r) => r.wo)).toEqual(['d5']);
    expect(reportOutliers(every, every, 'after').outliers).toEqual([]);
    const only = reportOutliers(every, [day[5]], 'normal');
    expect(only.limit).toBe(reportOutliers(every, every, 'normal').limit);
    expect(only.outliers).toHaveLength(1);
    expect(only.averageWithout).toBeNull();
    expect(reportOutliers(every, every, 'all').accepted).toHaveLength(11);
  });
});

it('every card follows the filters and says its figure without them', () => {
  const page = read('apps', 'web', 'src', 'pages', 'ClientReportPage.tsx');
  const cards = page.split('<Kpi ').slice(1).map((c) => c.slice(0, c.search(/\/>|\n {10}<Kpi/) + 2));
  // The first says "of N in total"; the outlier limit never follows the filters.
  const without = cards.filter((c) => !c.includes('whole=')).map((c) => /label="([^"]+)"/.exec(c)?.[1]);
  expect(without).toEqual(['Limit', 'Work orders received so far']);
  expect(page).toContain('value={num(now.length)} note={active ? `of ${num(rows.length)} in total`');
});

it('a filter box shows its name, and its first choice reads All', () => {
  const page = read('apps', 'web', 'src', 'pages', 'ClientReportPage.tsx');
  expect(page).toContain('emptyLabel={DIM_LABEL[d]}');
  expect(page).toContain(`<option value="">{d === 'period' ? DIM_LABEL[d] : 'All'}</option>`);
});

it('User help says how every card is measured', () => {
  const page = read('apps', 'web', 'src', 'pages', 'ClientReportPage.tsx');
  const named = new Set(MEASURED.flatMap(([, lines]) => lines.flatMap(([names]) => names)).map((n) => n.replace(/^P1: (.)/, (_, c: string) => c.toUpperCase())));
  const cards = [...page.matchAll(/<Kpi\s(?:key=\{\w+\} )?label="([^"]+)"/g), ...page.matchAll(/\b(?:fixKpi|slowest)\('([^']+)'/g)].map((m) => m[1]);
  expect(cards.length).toBeGreaterThan(40);
  // The median card of the outliers is the average and median line's.
  expect([...new Set(cards)].filter((c) => !named.has(c) && c !== 'Median')).toEqual([]);
  for (const c of [...page.match(/const BY_NAME[\s\S]*?\};/)![0].matchAll(/: '([^']+)'/g)]) expect(named).toContain(c[1]);
  for (const k of REPORT_ASKS.slice(0, 2)) expect(named).toContain(k);
});

it('every chart has its own labels button, and one button turns them all', () => {
  const page = read('apps', 'web', 'src', 'pages', 'ClientReportPage.tsx');
  // Every card draws a chart but the lists: all work orders, the outliers, the recurring issues, the stores' problems, the rejected invoices and what the client wrote.
  expect(page.match(/<(Time|Rate)?Card\b/g)!.length - 6).toBe(page.match(/\bchart=["{]/g)!.length);
  expect(page).toContain('saveLabels({ all: !labels.all, except: [] })');
});

it('the sync feeds the copy and cannot be stopped by it', () => {
  const ingest = read('apps', 'api', 'src', 'modules', 'integrations', 'ecotrak', 'ingest.ts');
  for (const f of ['captureReportWorkOrders(orders)', 'readReportHistories(client)', 'recheckReportWorkOrders(client)', 'readReportInvoices(client)']) expect(ingest).toContain(`await ${f};`);
  const service = read('apps', 'api', 'src', 'services', 'clientReport.ts');
  for (const f of ['captureReportWorkOrders', 'readReportHistories', 'recheckReportWorkOrders', 'readReportInvoices']) {
    expect(service.slice(service.indexOf(`function ${f}`)).split('\n}\n')[0]).toContain('catch (e)');
  }
});

describe('first time fix', () => {
  const at = (d: number, to: string) => status(`2026-11-0${d}T15:00:00Z`, 'x', to);
  const none = { bfi: false, statuses: {}, obiVisits: 0, obiReturn: false };
  const judge = (h: ReturnType<typeof status>[], seen: Partial<typeof none> & { statuses?: Record<string, string> } = {}, proposal: 'Not needed' | 'Approved' = 'Not needed', stage: 'Completed' | 'Open' = 'Completed') =>
    reportFirstFix(stage, h, '2026-11-01T12:00:00Z', proposal, { ...none, ...seen });
  it('is one check-in on a completed job', () => {
    expect(judge([at(2, 'Arrived')])).toEqual({ fix: 'Fixed first time', fix_why: 'No second visit', visits: 1 });
    expect(judge([at(2, 'Arrived')], {}, 'Not needed', 'Open').fix).toBe('Not completed');
    expect(judge([]).fix).toBe('No check-in recorded');
    // OBI may know of the visit when Ecotrak does not.
    expect(judge([], { obiVisits: 1 }).fix).toBe('Fixed first time');
    // The vendor before us does not count.
    expect(judge([status('2026-10-20T15:00:00Z', 'x', 'Arrived'), at(2, 'Arrived')]).visits).toBe(1);
  });
  it('is not when we went back, however that shows', () => {
    expect(judge([at(2, 'Arrived'), at(4, 'Arrived')])).toEqual({ fix: 'More than one visit', fix_why: 'Came back for another reason', visits: 2 });
    expect(judge([at(2, 'Arrived'), at(3, 'Return Visit Required')]).visits).toBe(2);
    expect(judge([at(2, 'Arrived'), at(3, 'Not Fixed')], {}, 'Approved').fix_why).toBe('The client said it was not fixed');
    expect(judge([at(2, 'Arrived'), at(4, 'Arrived')], {}, 'Approved').fix_why).toBe('Needed a proposal');
    expect(judge([at(2, 'Arrived')], { statuses: { 'return trip needed': '2026-11-03T00:00:00Z' } }).fix).toBe('More than one visit');
    expect(judge([at(2, 'Arrived')], { obiVisits: 2 }).fix).toBe('More than one visit');
    expect(judge([at(2, 'Arrived')], { obiReturn: true }).fix).toBe('More than one visit');
  });
  it('counts waiting for parts only after the first visit', () => {
    expect(judge([at(3, 'Arrived')], { statuses: { 'waiting for parts': '2026-11-02T00:00:00Z' } }).fix).toBe('Fixed first time');
    expect(judge([at(3, 'Arrived')], { statuses: { 'waiting for parts': '2026-11-04T00:00:00Z' } })).toEqual({ fix: 'More than one visit', fix_why: 'Waited for parts', visits: 2 });
  });
  it('leaves billed for incurred out of the rate', () => {
    expect(judge([at(2, 'Arrived')], { bfi: true }).fix).toBe('Billed for incurred');
    const all = [row({}), row({ fix: 'More than one visit' }), row({ fix: 'No check-in recorded' }), row({ fix: 'Billed for incurred' }), row({ fix: 'Not completed' })];
    expect(all.map((r) => reportAmount(r, 'first_fix'))).toEqual([100, 0, 0, null, null]);
    expect(reportStats(all, 'first_fix').n).toBe(3);
  });
  it('knows a box it cannot see from one that is not ticked', () => {
    expect(reportClickUpBfi([{ name: 'Bill For Incurred', value: 'true' }])).toBe(true);
    expect(reportClickUpBfi([{ name: 'Bill For Incurred' }])).toBe(false);
    expect(reportClickUpBfi([{ name: '34. Cost', value: '5' }])).toBeNull();
    expect(reportClickUpBfi(undefined)).toBeNull();
  });
});

describe('priority', () => {
  const at = (h: number) => new Date(Date.parse('2026-11-10T12:00:00Z') + h * 3_600_000).toISOString();
  const p = (priority: string, h: number | null) => row({ priority, assigned_at: at(0), checked_in_at: h === null ? null : at(h) });
  it('reads P1 to P3 off the Ecotrak level', () => {
    expect(['L1 - Emergency', 'L2 - Same Day', 'L3 - 24 Hours', 'L4 - 48 Hours', 'L7 - 30 Days', 'None', 'L10 - x'].map(reportLevel))
      .toEqual(['P1 · Emergency', 'P2 · Same Day', 'P3 · 24 Hours', 'Other', 'Other', 'Other', 'Other']);
  });
  it('groups from P1 down, and a group or one Ecotrak level can be picked', () => {
    const all = [p('L5 - One Week', 50), p('L4 - 48 Hours', 30), p('L3 - 24 Hours', 20), p('L1 - Emergency', 2)];
    expect(reportGroups(all, 'respond_days', 'priority', []).map((g) => [g.name, g.n])).toEqual([['P1 · Emergency', 1], ['P3 · 24 Hours', 1], ['Other', 2]]);
    expect(filterReport(all, { priority: 'Other|P1 · Emergency' }, '2026-11-20')).toHaveLength(3);
    expect(filterReport(all, { priority: 'L4 - 48 Hours' }, '2026-11-20')).toHaveLength(1);
  });
  it('gives an emergency four hours to the first check-in, and leaves out one with none', () => {
    expect([p('L1 - Emergency', 4), p('L1 - Emergency', 4.01), p('L1 - Emergency', null), p('L2 - Same Day', 1)].map((r) => reportAmount(r, 'p1_window'))).toEqual([100, 0, null, null]);
    expect(reportAmount(p('L2 - Same Day', 12), 'respond_days')).toBe(0.5);
  });
});

describe('quote turnaround and the NTE', () => {
  const d = (day: number) => `2026-11-0${day}T15:00:00.000Z`;
  const step = (day: number, to: string) => status(d(day), 'x', to);
  const nte = (day: number, was: string, is: string) => ({ dateCreated: d(day), historyChanges: [{ field: 'nte', oldText: was, newText: is }] });
  it('runs from the first check-in to the first sending, and holds the quote against the NTE of then', () => {
    const h = [step(4, 'Proposal Submitted'), step(7, 'Proposal Approved'), nte(7, '$1,000.00', '$2380.18'), step(5, 'Proposal Rejected'), step(6, 'Proposal Submitted')];
    const q = reportQuote(h, d(1), d(2), 2380.18);
    expect(q).toEqual({ ask: 'Required quote approval', quote_sent_at: d(4), quote_days: 2, approval_days: 1, nte_first: 1000, nte_sent: 1000, nte: 2380.18 });
    expect(reportAmount(row({ quote: 2380.18, ...q }), 'over_nte')).toBe(100);
    expect(reportAmount(row({ quote: 900, ...q }), 'over_nte')).toBe(0);
    expect(reportAmount(row({}), 'over_nte')).toBeNull();
  });
  it('has no turnaround without a check-in before the quote', () => {
    expect(reportQuote([step(4, 'Proposal Submitted')], d(1), null, 500).quote_days).toBeNull();
    expect(reportQuote([step(4, 'Proposal Submitted')], d(1), d(5), 500)).toMatchObject({ quote_days: null, nte_sent: 500, approval_days: null });
  });
  it('tells work that exceeded the NTE from a quote that had to be approved', () => {
    const at = (h: number, from: string, to: string) => status(new Date(Date.UTC(2026, 10, 2, h)).toISOString(), from, to);
    const ask = (...h: ReturnType<typeof status>[]) => reportQuote(h, '2026-11-01T00:00:00Z', null, 500).ask;
    expect(ask(at(10, 'En Route', 'Arrived'), at(12, 'Arrived', 'Proposal Submitted'))).toBe('Work exceeded the NTE');
    // Left first, or the quote was only being written: not sent from the store.
    expect(ask(at(10, 'En Route', 'Arrived'), at(12, 'Submitting Proposal', 'Proposal Submitted'))).toBe('Required quote approval');
    expect(ask(at(12, 'Accepted', 'Proposal Submitted'))).toBe('Required quote approval');
    // No check-out: only within the 4-hour safety limit.
    expect(ask(at(10, 'En Route', 'Arrived'), at(14, 'Arrived', 'Proposal Submitted'))).toBe('Work exceeded the NTE');
    expect(ask(at(10, 'En Route', 'Arrived'), at(15, 'Arrived', 'Proposal Submitted'))).toBe('Not clear');
    expect(ask(at(10, 'En Route', 'Arrived'), at(34, 'Arrived', 'Proposal Submitted'))).toBe('Not clear');
    // The first one decides, whatever was sent again on site.
    expect(ask(at(8, 'Accepted', 'Proposal Submitted'), at(10, 'En Route', 'Arrived'), at(11, 'Arrived', 'Proposal Submitted'))).toBe('Required quote approval');
    expect(ask(at(10, 'En Route', 'Arrived'))).toBe('No proposal sent');
  });
  it('starts the NTE where it stood when the job came to us', () => {
    expect(reportQuote([nte(1, '$1000.00', '$500.00'), nte(3, '$500.00', '$702.12')], d(2), null, null)).toMatchObject({ nte_first: 500, nte_sent: null, nte: null });
  });
});

describe('follow-ups', () => {
  const up = (u: Partial<ReportFollowUp>): ReportFollowUp => ({ id: '1', at: '2026-12-05T15:00:00Z', day: '2026-12-05', month: '2026-12', channel: 'CMMS', kind: 'A quote', wo: '1', summary: '', author: '', ...u });
  it('takes the period from the message and the rest from its job', () => {
    const rows = [row({ wo: '1', state: 'PA', month: '2026-10', day: '2026-10-02' }), row({ wo: '2', state: 'NV' })];
    const ups = [up({ id: 'a' }), up({ id: 'b', wo: '2', month: '2026-11', day: '2026-11-03' }), up({ id: 'c', wo: null })];
    const ids = (f: Parameters<typeof filterFollowUps>[2], except?: Parameters<typeof filterFollowUps>[4]) => filterFollowUps(ups, rows, f, '2026-12-25', except).map((u) => u.id).join('');
    expect([ids({}), ids({ period: '2026-12' }), ids({ period: '2026-10' }), ids({ period: '2026-11|2026-12' }), ids({ state: 'PA' }), ids({ state: 'PA|NV', period: '2026-11' })]).toEqual(['abc', 'ac', '', 'abc', 'a', 'b']);
    // A chart that leaves its own filter out still counts the messages with no job.
    expect([ids({ period: '2026-11' }, ['period']), ids({ state: 'PA' }, ['state'])]).toEqual(['abc', 'abc']);
  });
  it('names every kind the bot sends, and only ever reads from it', () => {
    expect(['update', 'quote', 'invoice', 'photos_paperwork', 'issue'].map(reportFollowKind)).toEqual([...REPORT_FOLLOW_KINDS]);
    const api = read('apps', 'api', 'src', 'services', 'reportFollowUps.ts');
    expect(api.match(/fetch\(/g)).toHaveLength(1);
    expect(api).not.toMatch(/method:/);
  });
});

describe('store feedback', () => {
  it('reads every MoD Call choice, and never counts a blank as an answer', () => {
    const says = (call: string | null, incurred = false) => reportStore('Completed', call, incurred);
    expect(['MoD Call - Positive', 'MoD Call - Issue resolved', 'MoD Call - Complaint!!', 'MoD Call - Problem/RTN!', 'Out of Scope', 'Dismissed by TL', 'TL check - Not on us', 'MoD - Dead end', 'Please Call MoD!', 'MoD Call - Call later', 'No Call needed - BFI '].map((c) => says(c))).toEqual([
      'Happy', 'Problem resolved', 'Problem reported', 'Problem reported', 'Not part of our work', 'Not part of our work', 'Not part of our work', 'Could not reach', 'Still to call', 'Still to call', 'No call needed',
    ]);
    expect([says(null), says(''), says('Recall By Client'), says(null, true), says('MoD Call - Positive', true), reportStore('Open', 'MoD Call - Positive', false)]).toEqual(['No result recorded', 'No result recorded', 'No result recorded', 'No call needed', 'Happy', 'Not completed']);
    const rows = (['Happy', 'Happy', 'Happy', 'Problem resolved', 'Still to call', 'No result recorded', 'No call needed'] as const).map((store) => row({ store }));
    expect([rows.filter(reportAnswered).length, rows.filter(reportStoreProblem).length, rows.filter(reportToCall).length, reportStats(rows, 'store_happy').average]).toEqual([4, 1, 2, 75]);
  });
  it('uses the note when the result is missing, and never against a result', () => {
    const ok = 'MOD Ann confirmed that the job has been completed to their satisfaction without any further remarks';
    const bad = 'AGM Kim stated that there are still some bees flying around';
    const says = (call: string | null, note: string) => reportStore('Completed', call, false, note);
    expect([says(null, ok), says('Please Call MoD!', bad), says(null, `${bad}\n${ok}`), says('MoD Call - Call later', '(763) 317-6762'), says(null, 'Checking with dispatcher'), says('MoD Call - Positive', bad), says('MoD Call - Issue resolved', ok)])
      .toEqual(['Happy', 'Problem reported', 'Problem reported', 'Still to call', 'No result recorded', 'Happy', 'Problem resolved']);
    expect(reportStore('Open', null, false, ok)).toBe('Not completed');
  });
  it('keeps what the store said and drops phone numbers', () => {
    expect(reportStoreNote('(763) 317-6762\n')).toBe('');
    expect(reportStoreNote('(651) 313-6733 in 15\n+14125470967')).toBe('');
    expect(reportStoreNote('GtG\nGM Ann said the lights are off. Call 702-472-8483\n\nMOD Bob: fixed on 11/2, WO 8006114')).toBe('GM Ann said the lights are off. Call\nMOD Bob: fixed on 11/2, WO 8006114');
  });
  it('tells a blank field from one the account cannot see', () => {
    const options = [{ id: 'a', name: 'MoD Call - Positive', orderindex: 1 }];
    expect(reportClickUpMod([{ name: 'Profit', value: 1 }])).toBeNull();
    expect(reportClickUpMod([{ name: 'MoD Call', type_config: { options } }])).toEqual({ call: '', note: '', on: null });
    expect(reportClickUpMod([{ name: 'MoD Call', value: 1, type_config: { options } }, { name: 'MoD Call Notes', value: ' ok ' }, { name: 'MOD date', value: '1795510800000' }])).toEqual({ call: 'MoD Call - Positive', note: 'ok', on: reportDay(1795510800000) });
  });
});

describe('repeat issues', () => {
  const day = (n: number, h = 15) => new Date(Date.UTC(2026, 9, n, h)).toISOString();
  it('counts a check-in after the completion, not the same moment', () => {
    const h = (...s: [number, string][]) => s.map(([n, to]) => status(day(n), 'x', to));
    expect(reportReopened(h([2, 'Arrived'], [2, 'Completed']), day(1))).toBe(0);
    expect(reportReopened(h([2, 'Arrived'], [3, 'Completed'], [3, 'En Route']), day(1))).toBe(0);
    expect(reportReopened(h([2, 'Arrived'], [3, 'Completed'], [4, 'Not Fixed'], [5, 'Arrived'], [6, 'Completed'], [9, 'Arrived']), day(1))).toBe(2);
    expect(reportReopened(h([2, 'Completed'], [6, 'Arrived']), day(5))).toBe(0);
  });
  it('calls a new work order a repeat within 30 days, same store and same asset', () => {
    const r = (wo: string, n: number, over: Partial<ClientReportRow> = {}) => row({ wo, assigned_at: day(n), ...over });
    const all = [r('4', 45), r('3', 32), r('2', 20, { place: 'B' }), r('1', 1), r('x', 31, { stage: 'Cancelled' }), r('5', 70, { reopened: 1 }), r('h1', 1, { asset: 'Handyman' }), r('h2', 2, { asset: 'Handyman' })];
    const got = reportRepeats(all);
    expect(got.get('3')).toEqual({ repeat: 'Not a repeat', repeat_of: null });
    expect(got.get('4')).toEqual({ repeat: 'New work order', repeat_of: '3' });
    expect(got.get('5')).toEqual({ repeat: 'Reopened', repeat_of: '4' });
    expect([got.get('2')!.repeat, got.get('x')!.repeat, got.get('h2')!.repeat]).toEqual(['Not a repeat', 'Cancelled', 'Not a repeat']);
    expect(['Reopened', 'New work order', 'Not a repeat', 'Cancelled'].map((repeat) => reportAmount(row({ repeat: repeat as ClientReportRow['repeat'] }), 'repeat_rate'))).toEqual([100, 100, 0, null]);
  });
  it('lists what came back three times, a reopening counting as one', () => {
    const all = [row({ wo: '1', day: '2026-10-01', invoiced: 100.1 }), row({ wo: '2', day: '2026-11-01', reopened: 1, invoiced: 200.2 }), row({ wo: '3', asset: 'Ceiling' }), row({ wo: '4', stage: 'Cancelled' }), ...['5', '6', '7'].map((wo) => row({ wo, asset: 'Handyman' }))];
    expect(reportRecurring(all)).toMatchObject([{ asset: 'Doors', times: 3, reopened: 1, last: '2026-11-01', invoiced: 300.3 }]);
    // Two work orders and one reopening: on the list for the reopening only.
    const issues = reportRecurring(all);
    expect(reportRecurringOf(issues, 'all')).toEqual(issues);
    expect(reportRecurringOf(issues, 'Reopened')).toEqual(issues);
    expect(reportRecurringOf(issues, 'New work order')).toEqual([]);
  });
});
