// Elise, 2026-12-10 · OP Admin clicks Send to client; a TL, ATL or above
// unlocks a locked quote back to draft.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  QUOTE_UNLOCKABLE_STATUSES,
  maySendQuote,
  maySendQuoteByRole,
  mayUnlockQuote,
} from '../packages/shared/src/quoteSubmit';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('OP Admin sends quotes', () => {
  it('only OP Admin sends by role', () => {
    expect(maySendQuoteByRole('oa')).toBe(true);
    for (const r of ['oa', 'atl', 'tl', 'am', 'admin']) expect(maySendQuoteByRole(r)).toBe(true);
    for (const r of ['om', 'senior_om', 'om_probation', 'ar', null]) expect(maySendQuoteByRole(r)).toBe(false);
  });
  it('OA, TL, ATL and above (and super admins) send; dispatchers do not', () => {
    expect(maySendQuote('oa')).toBe(true);
    for (const r of ['om', 'senior_om', 'om_probation', 'ar']) expect(maySendQuote(r)).toBe(false);
    expect(maySendQuote('om', true)).toBe(true);
  });
  it('sendQuote asks canSendQuote, not the approve grant alone', () => {
    const src = read('apps/api/src/services/quotes.ts');
    const send = src.slice(src.indexOf('export async function sendQuote'));
    expect(send.slice(0, 400)).toContain('assertCanSend(actor)');
    expect(src).toContain('return maySendQuote(actor.role, actor.isSuperAdmin);');
    // A manager still marks it as correct: Send refuses a quote not yet corrected.
    expect(send.slice(0, 1200)).toContain('QUOTE_NOT_CORRECTED_CODE');
  });
  it('the builder reads can_send', () => {
    expect(read('apps/web/src/pages/QuoteBuilderPage.tsx')).toContain('(permissions?.can_send ?? false) && !overSendLimit');
  });
});

describe('managers unlock quotes', () => {
  it('TL, ATL, AM, Admin and super admins unlock; dispatchers and OA do not', () => {
    for (const r of ['atl', 'tl', 'am', 'admin']) expect(mayUnlockQuote(r)).toBe(true);
    for (const r of ['om', 'senior_om', 'om_probation', 'oa', 'ar', null]) expect(mayUnlockQuote(r)).toBe(false);
    expect(mayUnlockQuote('om', true)).toBe(true);
  });
  it('only a locked quote before the client answers is unlocked', () => {
    expect([...QUOTE_UNLOCKABLE_STATUSES].sort()).toEqual(['approved', 'pending_approval', 'sent']);
  });
  it('unlockQuote goes to draft as a new revision and is routed', () => {
    const src = read('apps/api/src/services/quotes.ts');
    const fn = src.slice(src.indexOf('export async function unlockQuote'), src.indexOf('export async function unlockQuote') + 2200);
    expect(fn).toContain("'draft'");
    expect(fn).toContain("'quote_unlocked'");
    expect(fn).toContain('rev = rev + 1');
    expect(fn).toContain('mayUnlockQuote(actor.role, actor.isSuperAdmin)');
    expect(read('apps/api/src/routes/quotes.ts')).toContain("lifecycle('unlock', unlockQuote)");
  });
});
