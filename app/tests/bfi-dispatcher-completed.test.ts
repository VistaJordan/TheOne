/* 0213 (Elise, 2026-12-07) — BFI and Dispatcher Completed.
 *
 *  · The client's decline is BFI, Send as quote or Quote challenged. BFI moves
 *    the work order to BFI, the other two to Waiting for Quote; in every case
 *    the quote goes back to the dispatcher as a draft.
 *  · BFI → Ops Completed asks what Done → Ops Completed asks, without the
 *    payment and the after photo.
 *  · Dispatcher Completed: everything is in and the quote is submitted for
 *    correction (the manager holds the job). The manager's correction moves it
 *    to Ops Completed; the quote taken back or sent back moves it back to Done
 *    or BFI, whichever it came from. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DONE_OR_LATER_STATUS_NAMES,
  PHASE_BY_STATUS_NAME,
  allowedWoActions,
  completionProofMissing,
  dispatcherCompletedReady,
  invoiceAllowedForStatus,
  isOpsOrLaterStatus,
  isBfiJob,
  isPreOpsStatus,
  opsGateMissing,
  statusHoldsQuote,
  technicianPaid,
} from '../packages/shared/src';
import { finishedStatusTarget, statusBeforeDispatcherCompleted } from '../apps/api/src/services/opsAuto';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

const bfiJob = (over: Partial<Parameters<typeof opsGateMissing>[0]> = {}) =>
  opsGateMissing({
    visitComplete: true,
    quoteFilled: true,
    quoteSubmitted: true,
    quoteCorrected: true,
    clientApprovalOwed: false,
    paid: technicianPaid({ jobPayment: false, anyPayment: false, anyRequest: false, bfi: true, notFullyPaid: null, noCost: null, cost: null }),
    proof: { bfi: true, approvedKinds: ['before', 'signoff'] },
    ...over,
  });

describe('the statuses', () => {
  it('sit in the Done phase, before Ops Completed, and are not billable', () => {
    for (const s of ['BFI', 'Dispatcher Completed']) {
      expect(PHASE_BY_STATUS_NAME[s]).toBe('Done');
      expect(DONE_OR_LATER_STATUS_NAMES).toContain(s);
      expect(isPreOpsStatus(s)).toBe(true);
      expect(isOpsOrLaterStatus(s)).toBe(false);
      expect(invoiceAllowedForStatus(s, 'done', true)).toBe(false);
      // The quote is still written and corrected there.
      expect(statusHoldsQuote(s)).toBe(false);
      expect(allowedWoActions(s, 'Done')['quote.edit'].allowed).toBe(true);
      expect(allowedWoActions(s, 'Done')['quote.submit'].allowed).toBe(true);
    }
    expect(isOpsOrLaterStatus('Ops Completed')).toBe(true);
  });
  it('the migration and the seed carry them', () => {
    const mig = read('packages/db/migrations/0213_bfi_dispatcher_completed.sql');
    const seed = read('packages/db/src/seed.ts');
    for (const s of ["('BFI', '#c98a1b', 16)", "('Dispatcher Completed', '#3f7fbf', 17)", "('Ops Completed',         18)"]) {
      expect(mig).toContain(s);
    }
    expect(seed).toContain("['BFI', '#c98a1b', 16], ['Dispatcher Completed', '#3f7fbf', 17]");
    expect(seed).toContain("VALUES ($1, 'Ops Completed', 'done', '#2f8f6f', 18, false)");
  });
});

describe('BFI → Ops Completed', () => {
  it('asks no payment and no after photo', () => {
    expect(bfiJob()).toEqual([]);
    expect(completionProofMissing(true, ['before', 'signoff'])).toEqual([]);
  });
  it('still asks the check-out, the corrected quote, the before photo and the sign-off', () => {
    expect(bfiJob({ visitComplete: false })).toEqual(['visit']);
    expect(bfiJob({ quoteCorrected: false })).toEqual(['quote_corrected']);
    expect(bfiJob({ proof: { bfi: true, approvedKinds: ['signoff'] } })).toEqual(['bfi_proof']);
  });
  it('a job that is not BFI still asks the payment', () => {
    expect(technicianPaid({ jobPayment: false, anyPayment: false, anyRequest: true, bfi: false, notFullyPaid: null, noCost: null, cost: null })).toBe(false);
  });
});

describe('Dispatcher Completed', () => {
  it('needs everything but the correction, with the quote waiting for it', () => {
    expect(dispatcherCompletedReady(['quote_corrected'], 'pending_correction')).toBe(true);
    expect(dispatcherCompletedReady(['quote_corrected'], 'pending_approval')).toBe(true);
    expect(dispatcherCompletedReady(['quote_corrected', 'signoff'], 'pending_correction')).toBe(false);
    expect(dispatcherCompletedReady(['quote_submitted'], 'draft')).toBe(false);
    expect(dispatcherCompletedReady([], 'approved')).toBe(false);
  });

  const base = { quoteStatus: 'pending_correction', personLeft: null, backTo: 'Done' };
  it('Done or BFI → Dispatcher Completed once the quote waits for correction', () => {
    expect(finishedStatusTarget({ ...base, current: 'Done', missing: ['quote_corrected'] })).toBe('Dispatcher Completed');
    expect(finishedStatusTarget({ ...base, current: 'BFI', missing: ['quote_corrected'] })).toBe('Dispatcher Completed');
    expect(finishedStatusTarget({ ...base, current: 'Done', missing: ['quote_corrected', 'payment'] })).toBeNull();
  });
  it('→ Ops Completed once the manager corrects it (or straight from Done / BFI)', () => {
    expect(finishedStatusTarget({ ...base, current: 'Dispatcher Completed', missing: [], quoteStatus: 'approved' })).toBe('Ops Completed');
    expect(finishedStatusTarget({ ...base, current: 'BFI', missing: [], quoteStatus: 'approved' })).toBe('Ops Completed');
  });
  it('waits there for the client too, when the quote was corrected first (Elise, 2026-12-27)', () => {
    const sent = { ...base, quoteStatus: 'sent' };
    expect(finishedStatusTarget({ ...sent, current: 'Done', missing: ['quote_client_approved'] })).toBe('Dispatcher Completed');
    expect(finishedStatusTarget({ ...sent, current: 'Done', quoteStatus: 'approved', missing: ['quote_client_approved'] })).toBe('Dispatcher Completed');
    // The dispatcher still owes something: it stays in Done.
    expect(finishedStatusTarget({ ...sent, current: 'Done', missing: ['quote_client_approved', 'payment'] })).toBeNull();
    expect(finishedStatusTarget({ ...sent, current: 'Dispatcher Completed', missing: ['quote_client_approved'] })).toBeNull();
    expect(finishedStatusTarget({ ...sent, current: 'Dispatcher Completed', quoteStatus: 'client_approved', missing: [] })).toBe('Ops Completed');
    expect(finishedStatusTarget({ ...sent, current: 'Done', missing: ['quote_client_approved'], personLeft: 'Dispatcher Completed' })).toBeNull();
    // Declined: back to the dispatcher, and to BFI when it was declined as BFI.
    expect(finishedStatusTarget({ ...sent, current: 'Dispatcher Completed', quoteStatus: 'draft', missing: ['quote_submitted'] })).toBe('Done');
    expect(statusBeforeDispatcherCompleted('Done', true, true)).toBe('BFI');
    const q = read('apps/api/src/services/quotes.ts');
    const at = q.indexOf('export async function clientDeclineQuote(');
    expect(q.slice(at, q.indexOf('\nexport ', at + 10))).toContain('afterOpsCheck(taskId, moved, actor)');
  });
  it('back to where it came from when the quote is back in draft', () => {
    expect(finishedStatusTarget({ ...base, current: 'Dispatcher Completed', missing: ['quote_submitted'], quoteStatus: 'draft', backTo: 'BFI' })).toBe('BFI');
    expect(finishedStatusTarget({ ...base, current: 'Dispatcher Completed', missing: ['quote_corrected'] })).toBeNull();
    expect(statusBeforeDispatcherCompleted('BFI', false)).toBe('BFI');
    expect(statusBeforeDispatcherCompleted('Done', true)).toBe('Done');
    expect(statusBeforeDispatcherCompleted(null, true)).toBe('BFI');
    expect(statusBeforeDispatcherCompleted('Done / Incurred', false)).toBe('Done');
  });
  it('never undoes a person moving it back', () => {
    expect(finishedStatusTarget({ ...base, current: 'Done', missing: ['quote_corrected'], personLeft: 'Dispatcher Completed' })).toBeNull();
    expect(finishedStatusTarget({ ...base, current: 'Done', missing: [], personLeft: 'Ops Completed' })).toBeNull();
    // Elise, 2026-12-16: BFI always moves on, whatever it was before.
    expect(finishedStatusTarget({ ...base, current: 'BFI', missing: [], personLeft: 'Ops Completed' })).toBe('Ops Completed');
    expect(finishedStatusTarget({ ...base, current: 'BFI', missing: ['quote_corrected'], personLeft: 'Dispatcher Completed' })).toBe('Dispatcher Completed');
  });
  it('Done with Bill For Incurred ticked moves on like BFI; unticked keeps Done\'s rule (Elise, 2026-12-18)', () => {
    expect(finishedStatusTarget({ ...base, current: 'Done', missing: [], personLeft: 'Ops Completed', bfiTicked: true })).toBe('Ops Completed');
    expect(finishedStatusTarget({ ...base, current: 'Done', missing: ['quote_corrected'], personLeft: 'Dispatcher Completed', bfi: true, bfiTicked: true })).toBe('Dispatcher Completed');
    expect(finishedStatusTarget({ ...base, current: 'Done', missing: [], personLeft: 'Ops Completed', bfiTicked: false })).toBeNull();
    expect(finishedStatusTarget({ ...base, current: 'Done', missing: [], personLeft: 'Ops Completed' })).toBeNull();
    // Only Done: Dispatcher Completed going back is unchanged by the box.
    expect(finishedStatusTarget({ ...base, current: 'Dispatcher Completed', missing: ['quote_corrected'], bfiTicked: true })).toBeNull();
    expect(read('apps/api/src/services/opsAuto.ts')).toContain('bfiTicked,');
  });
  it('the quote acts ask again', () => {
    const q = read('apps/api/src/services/quotes.ts');
    const fn = (head: string) => q.slice(q.indexOf(head), q.indexOf('\nexport ', q.indexOf(head) + head.length));
    expect(fn('export async function submitQuote(')).toContain('return afterOpsCheck(taskId, quote, actor);');
    expect(fn('export async function retractQuote(')).toContain('afterOpsCheck(taskId, moved, actor);');
    expect(fn('export async function rejectQuote(')).toContain('afterOpsCheck(taskId, moved, actor)');
    expect(q).toContain("const { autoFinishedStatus } = await import('./opsAuto.js');");
    // Automatic moves are not people's: they never block the next one.
    expect(read('apps/api/src/services/opsAuto.ts')).toContain("WHEN a.after ->> 'via' IN ('ops_auto', 'quote', 'on_hold') THEN NULL");
  });
});

describe('the BFI status counts without the Bill For Incurred box (Elise, 2026-12-09)', () => {
  it('a work order in BFI is a BFI job even with the box unticked', () => {
    expect(isBfiJob({ bfiField: null, currentStatus: 'BFI' })).toBe(true);
    expect(isBfiJob({ bfiField: false, currentStatus: 'bfi' })).toBe(true);
    expect(isBfiJob({ bfiField: true, currentStatus: 'Done' })).toBe(true);
    expect(isBfiJob({ bfiField: null, currentStatus: 'Done' })).toBe(false);
  });
  it('Dispatcher Completed keeps the BFI rules when it came from BFI', () => {
    expect(isBfiJob({ bfiField: null, currentStatus: 'Dispatcher Completed', enteredDispatcherCompletedFrom: 'BFI' })).toBe(true);
    expect(isBfiJob({ bfiField: null, currentStatus: 'Dispatcher Completed', enteredDispatcherCompletedFrom: 'Done' })).toBe(false);
  });
  it('so a BFI job asks for no payment and no after photo', () => {
    const bfi = isBfiJob({ bfiField: null, currentStatus: 'BFI' });
    const missing = opsGateMissing({
      visitComplete: true,
      quoteFilled: true,
      quoteSubmitted: true,
      quoteCorrected: true,
      clientApprovalOwed: false,
      paid: technicianPaid({ jobPayment: false, anyPayment: false, anyRequest: false, bfi, notFullyPaid: null, noCost: null, cost: null }),
      proof: { bfi, approvedKinds: ['before', 'signoff'] },
    });
    expect(missing).toEqual([]);
  });
  it('opsPendingFor reads the status, not only the box', () => {
    const src = read('apps/api/src/services/statusGates.ts');
    expect(src).toContain('const bfi = isBfiJob({');
    expect(src).toContain('proof: { bfi, approvedKinds');
  });
});

describe('0226 (Elise, 2026-12-09): no work order keeps the pre-Ops Completed exemption', () => {
  it('clears the mark on every work order, so the Pending line and the mover reach them', () => {
    const sql = read('packages/db/migrations/0226_done_before_ops_cleared.sql');
    expect(sql).toContain('UPDATE task SET done_before_ops = false WHERE done_before_ops;');
    expect(sql).not.toMatch(/SET done_before_ops = true/);
  });
});
