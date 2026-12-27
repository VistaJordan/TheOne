/* Elise, 2026-12-27: the quote bar was longer than the screen at Waiting for
   approval and cut off its last button. Source pins: no browser. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const page = read('apps/web/src/pages/QuoteBuilderPage.tsx');
const css = read('apps/web/src/styles/quote.css');

describe('the quote bar', () => {
  it('reads Client’s answer, then Declined and Approved', () => {
    expect(page).toContain("const CLIENT_ANSWER_LABEL = 'Client’s answer';");
    expect(page).toContain("const CLIENT_DECISION_APPROVED = 'Approved';");
    expect(page).toContain("const CLIENT_DECISION_DECLINED = 'Declined';");
    expect(page).not.toContain('Record client decision — ');
    // On the bar and on an option's card.
    expect(page.match(/role="group" aria-label=\{CLIENT_ANSWER_LABEL\}/g)).toHaveLength(2);
  });

  it('draws the PDF and Unlock quote as icons that still have a name', () => {
    expect(page).toContain('small iconOnly beforeStart={saveBeforePdf}');
    expect(page).toContain('aria-label={QUOTE_UNLOCK_LABEL}');
    expect(page).toContain('<Icon name="unlock" size={14} />');
    expect(page).toContain("askConfirm({ title: 'Unlock this quote?'");
    expect(read('apps/web/src/components/Icon.tsx')).toContain('<symbol id="i-unlock"');
    expect(read('apps/web/src/pages/QuotePrintPage.tsx')).toContain("'Making the PDF…' : 'Download PDF') : undefined");
  });

  it('never forces everything onto one line', () => {
    expect(css).not.toMatch(/\.qhead\.is-embedded \.ctas \{ flex-wrap: nowrap/);
    expect(css).toContain('@container qbar (max-width: 1400px)');
    // A shrunk step keeps its name for a screen reader and in its title.
    const pill = read('apps/web/src/components/quote/QuoteStatusPill.tsx');
    expect(pill).toContain('title={i < current ? label : undefined}');
    expect(pill).toContain('<span className="pstep-label">{label}</span>');
  });
});
