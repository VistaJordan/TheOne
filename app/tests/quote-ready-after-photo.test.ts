/* Elise, 2026-12-21 · Submit for correction and the approved before photo,
 * whichever comes first. 373526994 was submitted above its NTE 15 s before
 * its before photo was approved, the Quote Ready gate refused the Submit's
 * move, and nothing tried again. Now an approved file re-tries the same move:
 * a quote submitted (or marked correct) above the NTE, the work order still
 * where Submit would have moved it from, nobody checked in, the gate passing. */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { quoteEventStatusName } from '../packages/shared/src/workflow';
import { quoteGateMissing } from '../packages/shared/src/statusGates';

const quotes = readFileSync(new URL('../apps/api/src/services/quotes.ts', import.meta.url), 'utf8');
const attachments = readFileSync(new URL('../apps/api/src/services/attachments.ts', import.meta.url), 'utf8');

const helper = (() => {
  const start = quotes.indexOf('export async function moveToQuoteReadyAfterPhoto');
  return quotes.slice(start, quotes.indexOf('\n}', start));
})();

describe('the move it re-tries is the Submit move', () => {
  it('goes to Quote Ready from the statuses Submit moves from, and from nowhere else', () => {
    expect(quoteEventStatusName('submitted_for_correction', 'Waiting for Quote')).toBe('Quote Ready');
    expect(quoteEventStatusName('submitted_for_correction', 'Open')).toBe('Quote Ready');
    expect(quoteEventStatusName('submitted_for_correction', 'Quote Ready')).toBeNull();
    expect(quoteEventStatusName('submitted_for_correction', 'Waiting for Approval')).toBeNull();
    expect(quoteEventStatusName('submitted_for_correction', 'Done / Incurred')).toBeNull();
  });

  it('is through moveForQuote with the submit event (nobody on site, the gate, via quote)', () => {
    expect(helper).toMatch(/moveForQuote\(/);
    expect(helper).toMatch(/quoteEventStatusName\('submitted_for_correction', current\)/);
  });

  it('a quote submitted with the photo missing is refused only for the photo', () => {
    expect(quoteGateMissing({ quoteFilled: true, quoteSubmitted: true, approvedBeforePhotos: 0 })).toEqual(['before_photo']);
    expect(quoteGateMissing({ quoteFilled: true, quoteSubmitted: true, approvedBeforePhotos: 1 })).toEqual([]);
  });
});

describe('when it is due', () => {
  it('only for a quote submitted, or marked correct, above the NTE', () => {
    expect(helper).toMatch(/status IN \('pending_correction', 'pending_approval', 'approved'\)/);
    expect(helper).toMatch(/correction_path = 'off_site'/);
    expect(helper).not.toMatch(/'draft'/);
    expect(helper).not.toMatch(/'sent'/);
  });

  it('never throws: the approval it follows has committed', () => {
    expect(helper).toMatch(/try \{/);
    expect(helper).toMatch(/catch \(err\)/);
  });
});

describe('every way a file becomes approved asks', () => {
  it('a review, a From client upload and a file filed approved by the system', () => {
    expect(attachments).toMatch(/async function afterFileApproved\(taskId: string, actorId: string\)/);
    expect(attachments).toMatch(/moveToQuoteReadyAfterPhoto\(taskId, actorId\)/);
    const calls = attachments.match(/await afterFileApproved\(/g) ?? [];
    expect(calls.length).toBe(3);
    const review = attachments.slice(attachments.indexOf('export async function reviewAttachment'));
    const reviewBody = review.slice(0, review.indexOf('\nexport async function'));
    expect(reviewBody).toMatch(/if \(approving\) \{[\s\S]*await afterFileApproved\(taskId, actor\.id\)/);
  });
});
