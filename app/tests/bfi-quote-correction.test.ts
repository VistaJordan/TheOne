/* Elise, 2026-12-14 — a BFI job's quote is corrected by a manager, never decided
 * by the client.
 *
 *  · A BFI job (Bill For Incurred ticked, or the work order in BFI, or in
 *    Dispatcher Completed from BFI) is never asked for the client's approval:
 *    the manager's Mark as correct is the last quote step. A quote SENT before
 *    the job became BFI is not corrected yet; the manager corrects it from sent.
 *  · Its quote reads Pending BFI correction / BFI corrected, never goes to the
 *    client, and Mark as correct takes the round's proposed options off.
 *  · Any dispatcher takes a BFI quote back to draft (submitted, corrected or
 *    sent), edits it and submits it for correction again.
 *  · No after photo is asked (before + sign-off), as before. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  QUOTE_BFI_CORRECTED_LABEL,
  QUOTE_BFI_PENDING_LABEL,
  completionProofMissing,
  dispatcherCompletedReady,
  quoteCorrected,
  quoteCorrectedForBfi,
  quoteStatusLabel,
} from '../packages/shared/src';
import { finishedStatusTarget } from '../apps/api/src/services/opsAuto';
import { bfiTickDue } from '../apps/api/src/services/bfiTick';
import { pipelineFor } from '../apps/web/src/components/quote/QuoteStatusPill';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('the gate on a BFI job', () => {
  it('a sent quote is not corrected yet; the manager’s correction is', () => {
    expect(quoteCorrected('sent')).toBe(true);
    expect(quoteCorrectedForBfi('sent')).toBe(false);
    expect(quoteCorrectedForBfi('approved')).toBe(true);
    expect(quoteCorrectedForBfi('pending_correction')).toBe(false);
    expect(quoteCorrectedForBfi('draft')).toBe(false);
  });
  it('the API never asks the client’s approval of a BFI job', () => {
    const src = read('apps/api/src/services/statusGates.ts');
    expect(src).toMatch(/quoteCorrected: \(bfi \? quoteCorrectedForBfi\(/);
    expect(src).toMatch(/clientApprovalOwed: !noCharge && !bfi && quoteClientApprovalOwed/);
  });
  it('no after photo: a before photo and the sign-off', () => {
    expect(completionProofMissing(true, ['before', 'signoff'])).toEqual([]);
    expect(completionProofMissing(true, ['after'])).not.toEqual([]);
    // Each named alone: the before photos in, only the sign-off is asked.
    expect(completionProofMissing(true, ['before'])).toEqual(['signoff']);
    expect(completionProofMissing(true, ['signoff'])).toEqual(['bfi_proof']);
    expect(completionProofMissing(true, [])).toEqual(['bfi_proof', 'signoff']);
  });
  it('a sent BFI quote waiting for the manager makes the job Dispatcher Completed', () => {
    expect(dispatcherCompletedReady(['quote_corrected'], 'sent', true)).toBe(true);
    expect(dispatcherCompletedReady(['quote_corrected'], 'sent', false)).toBe(false);
    expect(
      finishedStatusTarget({ current: 'BFI', missing: ['quote_corrected'], quoteStatus: 'sent', personLeft: null, backTo: 'BFI', bfi: true }),
    ).toBe('Dispatcher Completed');
  });
});

describe('how a BFI quote reads', () => {
  it('Pending BFI correction until the manager corrects it, then BFI corrected', () => {
    expect(quoteStatusLabel('pending_correction', 'unte', true)).toBe(QUOTE_BFI_PENDING_LABEL);
    expect(quoteStatusLabel('sent', 'off_site', true)).toBe(QUOTE_BFI_PENDING_LABEL);
    expect(quoteStatusLabel('approved', 'unte', true)).toBe(QUOTE_BFI_CORRECTED_LABEL);
    expect(quoteStatusLabel('approved', 'unte')).toBe('UNTE corrected');
  });
  it('the pipeline ends at the correction, even for a quote already sent', () => {
    expect(pipelineFor('sent', 'unte', true)).toEqual(['draft', 'pending_correction', 'approved']);
    expect(pipelineFor('sent', 'off_site')).toContain('client_approved');
  });
});

describe('the quote service', () => {
  const src = read('apps/api/src/services/quotes.ts');
  it('a BFI job is corrected like one under the NTE and never sent', () => {
    expect(src).toMatch(/if \(q\.wo_bfi === true\) return 'unte';/);
    expect(src).toMatch(/if \(await bfiJob\(taskId\)\) \{\s*throw conflict\(QUOTE_BFI_NOT_SENT_TEXT/);
  });
  it('Mark as correct takes a sent BFI quote and removes the proposed options', () => {
    expect(src).toMatch(/bfi \? \[\.\.\.QUOTE_APPROVABLE_FROM, 'sent'\] : QUOTE_APPROVABLE_FROM/);
    expect(src).toMatch(/async \(tx, quoteId\) => \{ await removeProposedForBfi\(tx, quoteId\); \}/);
    expect(src).toMatch(/SET deleted_at = now\(\), bfi_removed_at = now\(\)/);
  });
  it('any dispatcher takes a BFI quote back, also once corrected or sent', () => {
    expect(src).toMatch(/QUOTE_BFI_RETRACTABLE_FROM: QuoteStatus\[\] = \['pending_correction', 'pending_approval', 'approved', 'sent'\]/);
    expect(src).toMatch(/if \(!bfi && q\.submitted_by !== actor\.id && !actor\.isSuperAdmin\)/);
  });
  it('the BFI test in SQL follows isBfiJob', () => {
    const sql = read('apps/api/src/lib/bfiJobSql.ts');
    expect(sql).toContain(`'Bill For Incurred'`);
    expect(sql).toContain(`bs.name = 'BFI'`);
    expect(sql).toContain(`bs.name = 'Dispatcher Completed'`);
  });
});

describe('entering BFI ticks Bill For Incurred', () => {
  it('ticks it on BFI only, and leaves a ticked box alone', () => {
    expect(bfiTickDue('BFI', null)).toBe(true);
    expect(bfiTickDue('BFI', false)).toBe(true);
    expect(bfiTickDue('BFI', true)).toBe(false);
    expect(bfiTickDue('BFI', 'true')).toBe(false);
    expect(bfiTickDue('Done / Incurred', null)).toBe(false);
  });
  it('every status move and a bulk move ask for it after the commit', () => {
    expect(read('apps/api/src/services/workOrders.ts')).toMatch(/await tickBfiOnEntry\(f\.taskId, f\.toName, actorId\);\s*await dispatchAutomations/);
    expect(read('apps/api/src/services/woBulk.ts')).toContain('await tickBfiOnEntry(r.id, targetStatus.name, actorId);');
  });
});
