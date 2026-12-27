/* 2026-12-03 (Elise): everyone who sees the quote can download it as the
 * client's PDF, from the work order's Quote tab too. Source pins: no browser. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pdfFileName } from '../apps/web/src/lib/pdfDownload';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('PDF on the Quote tab', () => {
  const qb = read('apps/web/src/pages/QuoteBuilderPage.tsx');

  it('is drawn on the tab with no status or permission in front of it', () => {
    const tools = qb.slice(qb.indexOf('const headTools = ('), qb.indexOf('return shell(', qb.indexOf('const headTools = (')));
    expect(tools).toContain('{embedded && <QuotePdfButton ');
    expect(qb).toContain('{embedded && headTools}');
  });

  it('saves what was just typed before drawing the document', () => {
    expect(qb.match(/beforeStart=\{saveBeforePdf\}/g)).toHaveLength(2);
    const pdf = read('apps/web/src/pages/QuotePrintPage.tsx');
    expect(pdf.indexOf('await beforeStart()')).toBeLessThan(pdf.indexOf('setBusy(true);'));
  });

  it("shows the client's WO #, never our id or the quote number; the file is named by it", () => {
    const pdf = read('apps/web/src/pages/QuotePrintPage.tsx');
    expect(pdf).toContain('quoteDocumentName(quote.document, clientWo(wo), quote.number)');
    expect(pdf).not.toContain('Revision</');
    expect(pdf).toContain('<dt>Work order name</dt>');
    expect(pdf).toContain('<th>Work order name</th>');
    expect(pdf).not.toContain("{quote.number ?? '—'}");
    expect(pdf).not.toContain('<th>Work order</th>');
    expect(pdf).not.toContain('<dt>Work order</dt>');
    expect(pdfFileName('Proposal 1 - WOT1969609', undefined)).toBe('Proposal 1 - WOT1969609.pdf');
    expect(pdf).toContain("pdfFileName(docName, fileSuffix)");
    expect(pdf).not.toContain('Client ref');
    expect(pdf).not.toContain('{quote.wo_number}<');
  });
});
