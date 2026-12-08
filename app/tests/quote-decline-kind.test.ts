/* 2026-10-29 (Elise, migration 0109; three kinds and BFI since 0213,
 * 2026-12-07) — the client's decline. Whatever the kind, the quote goes back
 * to the dispatcher as a draft. Before 0213 there were two kinds:
 *   - Challenged: the work order goes back to Waiting for Quote (re-quote);
 *   - Bill for incurred only: the Incurred section stays, the round's
 *     proposed options come off the live quote (kept in the history and
 *     restorable), Bill For Incurred is ticked and the work order moves to
 *     Done. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  QUOTE_DECLINE_KINDS,
  quoteDeclineEvent,
  quoteEventStatusName,
} from '../packages/shared/src/workflow';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const fn = (src: string, head: string) => {
  const at = src.indexOf(head);
  const end = src.indexOf('\nexport ', at + head.length);
  return src.slice(at, end === -1 ? undefined : end);
};

describe('where each decline sends the work order', () => {
  it('three kinds', () => {
    expect([...QUOTE_DECLINE_KINDS]).toEqual(['bfi', 'sent_as_quote', 'challenged']);
  });
  it('send as quote → Waiting for Quote', () => {
    expect(quoteEventStatusName(quoteDeclineEvent('sent_as_quote'), 'Waiting for Approval')).toBe('Waiting for Quote');
  });
  it('challenged → Waiting for Quote', () => {
    expect(quoteEventStatusName(quoteDeclineEvent('challenged'), 'Waiting for Approval')).toBe('Waiting for Quote');
  });
  it('bill for incurred → BFI', () => {
    expect(quoteEventStatusName(quoteDeclineEvent('bfi'), 'Waiting for Approval')).toBe('BFI');
    expect(quoteEventStatusName(quoteDeclineEvent('bfi'), 'Waiting for Correction')).toBe('BFI');
    expect(quoteEventStatusName(quoteDeclineEvent('bfi'), 'Done')).toBe('BFI');
  });
  it('a work order further along is left alone', () => {
    expect(quoteEventStatusName(quoteDeclineEvent('bfi'), 'Invoiced')).toBeNull();
    expect(quoteEventStatusName(quoteDeclineEvent('challenged'), 'On Site (Job)')).toBeNull();
  });
});

describe('the API', () => {
  const svc = read('apps/api/src/services/quotes.ts');
  const decline = fn(svc, 'export async function clientDeclineQuote(');
  const restore = fn(svc, 'export async function restoreBfiOptions(');

  it('stores the kind and refuses BFI on a single option', () => {
    expect(decline).toContain('client_decline_kind = $5');
    expect(decline).toContain("kind === 'bfi' && target");
  });
  it('copies the quote before removing the options, and marks them restorable', () => {
    const snap = decline.indexOf("await snapshot(tx, pre, 'client_declined'");
    const removal = decline.indexOf('bfi_removed_at = now()');
    expect(snap).toBeGreaterThan(-1);
    expect(removal).toBeGreaterThan(snap);
    expect(decline).toContain("kind = 'option' AND approved_at IS NULL");
  });
  it('ticks Bill For Incurred before the status move (the Ops Completed gate reads it)', () => {
    const flag = decline.indexOf('await setBfiFlag(taskId, true, actor)');
    const move = decline.indexOf('withStatusMove(taskId, back, quoteDeclineEvent(kind)');
    expect(flag).toBeGreaterThan(-1);
    expect(move).toBeGreaterThan(flag);
  });
  it('sends the quote back to the dispatcher as a draft, the round unlocked', () => {
    const back = decline.indexOf("'quote_returned_to_dispatcher'");
    expect(back).toBeGreaterThan(decline.indexOf("'quote_client_declined'"));
    expect(decline).toMatch(/\['client_declined'\],\s+'draft',/);
    expect(decline).toContain('SET locked = false');
    expect(decline.indexOf('await setBfiFlag(taskId, true, actor)')).toBeGreaterThan(back);
  });
  it('a BFI quote is corrected under Quote check, never sent to the client', () => {
    expect(svc).toContain("if (q.client_decline_kind === 'bfi') return 'unte';");
  });
  it('restore brings back exactly the removed options as the next draft and unticks BFI', () => {
    expect(restore).toContain("['client_declined', 'draft']");
    expect(restore).toContain('bfi_removed_at IS NOT NULL AND deleted_at IS NOT NULL');
    expect(restore).toContain('await setBfiFlag(taskId, false, actor)');
    expect(restore).toContain("cur.status === 'draft' ? 'quote.edit' : 'quote.new_round'");
  });
  it('the route and the migration exist', () => {
    expect(read('apps/api/src/routes/quotes.ts')).toContain("'/work-orders/:id/quote/restore-options'");
    const mig = read('packages/db/migrations/0109_quote_decline_kind.sql');
    expect(mig).toContain('client_decline_kind');
    expect(mig).toContain('bfi_removed_at');
    const m213 = read('packages/db/migrations/0213_bfi_dispatcher_completed.sql');
    expect(m213).toContain("IN ('bfi', 'sent_as_quote', 'challenged')");
  });
});

describe('the builder and Receivables', () => {
  it('the decline asks which kind', () => {
    const page = read('apps/web/src/pages/QuoteBuilderPage.tsx');
    expect(page).toContain('QUOTE_DECLINE_KINDS.map');
    expect(page).toContain("'Restore removed options'");
  });
  it('a BFI decline is ready to invoice', () => {
    expect(read('apps/web/src/lib/receivables.ts')).toContain("q.client_decline_kind === 'bfi'");
  });
});
