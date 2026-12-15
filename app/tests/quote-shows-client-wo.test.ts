/* Elise, 2026-12-15: the quote screens name the client's WO # (8174459),
   never our own id (ECO-8174459); ours only when the client gave none. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { shownWoNumber } from '@theone/shared';

const web = (p: string) => readFileSync(resolve(__dirname, '../apps/web/src', p), 'utf8');

describe('the WO # on a quote', () => {
  it('is the client’s, else ours', () => {
    expect(shownWoNumber('8174459', 'ECO-8174459')).toBe('8174459');
    expect(shownWoNumber('  ', 'WO-12')).toBe('WO-12');
    expect(shownWoNumber(null, 'WO-12')).toBe('WO-12');
  });

  it('is what the builder, the AI draft and the Quotes list draw', () => {
    for (const p of ['pages/QuoteBuilderPage.tsx', 'pages/AiQuoteReviewPage.tsx']) {
      expect(web(p)).toContain('shownWoNumber(woQuery.data?.ext_name, woNumber)');
      expect(web(p)).not.toMatch(/>\{(woNumber|quote\.wo_number)\}</);
    }
    expect(web('pages/QuotesPage.tsx')).toContain('{shownWoNumber(q.wo_ext_name, q.wo_number)}');
  });
});
