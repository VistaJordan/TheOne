/* 2026-12-27 (Elise): what the client's quote is called, its option totals and
 * its before pictures. No database: the SQL is pinned by its text. */

import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { quoteDocKind, quoteDocRefs, quoteDocumentName, quoteDocumentTitle, type Attachment } from '@theone/shared';
import { beforePictureFiles, picturePages, picturesMissingText } from '../apps/web/src/lib/quotePictures';
import { QuoteDocument } from '../apps/web/src/pages/QuotePrintPage';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('the name', () => {
  it("is Proposal or Onsite Increase, its number and the client's WO #", () => {
    expect(quoteDocumentName({ kind: 'increase', number: 1 }, 'WOT1969609', 'Q-SFM-1')).toBe('Onsite Increase 1 - WOT1969609');
    expect(quoteDocumentName({ kind: 'proposal', number: 2 }, ' WOT1969609 ', null)).toBe('Proposal 2 - WOT1969609');
    expect(quoteDocumentName({ kind: 'proposal', number: 1 }, null, 'Q-SFM-1')).toBe('Proposal 1 - Q-SFM-1');
    expect(quoteDocumentTitle({ kind: 'proposal', number: 1 })).toBe('Proposal 1');
  });

  it('follows the work order while a draft, and an increase stays one after the check-out', () => {
    expect(quoteDocKind(true, null, 'ios')).toBe('increase');
    expect(quoteDocKind(true, 'increase', 'off_site')).toBe('proposal');
    expect(quoteDocKind(false, 'increase', 'off_site')).toBe('increase');
    expect(quoteDocKind(false, null, 'off_site')).toBe('proposal');
  });

  it('counts proposals and increases apart, one number per send', () => {
    const names = quoteDocRefs([
      { event: 'submitted', on_site: false },
      { event: 'sent', on_site: false },
      { event: 'decided', on_site: false },
      { event: 'submitted', on_site: true },
      { event: 'approved', on_site: false },
      { event: 'sent', on_site: false },
      { event: 'decided', on_site: false },
      { event: 'submitted', on_site: false },
    ]).map(quoteDocumentTitle);
    expect(names).toEqual([
      'Proposal 1', 'Proposal 1', 'Proposal 1',
      'Onsite Increase 1', 'Onsite Increase 1', 'Onsite Increase 1', 'Onsite Increase 1',
      'Proposal 2',
    ]);
  });

  it('takes its number in the send itself, and only the send counts', () => {
    const src = read('apps/api/src/services/quotes.ts');
    const send = src.slice(src.indexOf('export async function sendQuote('), src.indexOf('export function clientQuoteFieldText('));
    expect(send).toContain('doc_number = 1 + CASE');
    expect(src.match(/proposals_sent = proposals_sent \+/g)).toHaveLength(1);
    expect(src.match(/doc_kind = \$\{DOC_KIND_SQL\}/g)).toHaveLength(4);
    expect(src).toContain("', doc_number = NULL'");
  });
});

describe('the document', () => {
  const section = (id: string, kind: string, label: string) => ({
    id, kind, label, name: null, round: 1, include_in_summary: true, approved_at: null, scope_lines: [], day_notes: [], subtotal: 100,
    lines: [{ id: `${id}-l`, line_type: 'material', description: 'x', qty: 1, rate: 100, markup_pct: 0, ot: false, tax: 0, amount: 100 }],
  });
  const opt = (id: string, label: string, tax: number, grand_total: number) => ({ section_id: id, label, name: null, include_in_summary: true, total: 100, tax, grand_total });
  const html = (options: ReturnType<typeof opt>[]) =>
    renderToStaticMarkup(createElement(QuoteDocument as never, {
      quote: {
        sections: [section('i', 'incurred', 'Incurred'), ...options.map((o) => section(o.section_id, 'option', o.label))],
        totals: { total_rule: 'incurred_plus_option', incurred_subtotal: 100, option_totals: options, priced_section_id: 'a', grand_total: 216, sales_tax: 16, sales_tax_pct: 8, line_tax: 0 },
        document: { kind: 'increase', number: 2 }, current_round: 1, currency: 'USD', rev: 7, updated_at: '2026-12-27T12:00:00Z', rates: {}, tax_applies: true,
      },
      wo: { ext_name: 'WOT1969609', billing_entity: 'SFM', client: 'IRC' }, tpl: null,
    } as never));

  it('gives every option the same total line', () => {
    const h = html([opt('a', 'Option A', 16, 216), opt('b', 'Option B', 16, 316)]);
    expect(h.match(/class="qdoc-grand"/g)).toHaveLength(2);
    expect(h).toContain('Total with Option A');
    expect(h).toContain('Total with Option B');
    expect(h).not.toContain('instead');
  });

  it('one option keeps one Total, with no signature block and no revision', () => {
    const h = html([opt('a', 'Option A', 16, 216)]);
    expect(h.match(/class="qdoc-grand"/g)).toHaveLength(1);
    expect(h).toContain('Onsite Increase 2');
    expect(h).not.toMatch(/Revision|Signature|acceptance|By signing/i);
  });
});

describe('the before pictures', () => {
  const f = (over: Partial<Attachment>) =>
    ({ id: 'x', file_name: 'B1.jpg', kind: 'before', review_status: 'approved', has_file: true, content_type: 'image/jpeg', reviewed_at: '2026-12-20T00:00:00Z', ...over }) as Attachment;

  it('are the approved before images only, in B1, B2, B10 order', () => {
    const files = [
      f({ file_name: 'B10.jpg' }), f({ file_name: 'B2.jpg' }), f({}),
      f({ review_status: 'pending' }), f({ kind: 'after' }), f({ content_type: 'video/mp4' }), f({ has_file: false }),
    ];
    expect(beforePictureFiles(files).map((x) => x.file_name)).toEqual(['B1.jpg', 'B2.jpg', 'B10.jpg']);
    expect(beforePictureFiles([f({})], '2026-12-19T00:00:00Z')).toEqual([]);
  });

  it('go six to a page, and none means no page', () => {
    expect(picturePages([1, 2, 3, 4, 5, 6, 7]).map((p) => p.length)).toEqual([6, 1]);
    expect(picturePages([])).toEqual([]);
  });

  it('names a picture that could not be drawn', () => {
    expect(picturesMissingText([])).toBeNull();
    expect(picturesMissingText(['B3.heic'])).toContain('B3.heic could not be drawn');
  });
});
