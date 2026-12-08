/* The header's Copy full / Copy vague (Elise, 2026-11-12): pure text, no database. */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { woCopyFull, woCopyVague, woVagueAddress } from '../packages/shared/src/woCopy';

const ROOT = resolve(__dirname, '..');

const wo = {
  wo_number: 'WO-41017',
  description: 'column text',
  city: null,
  fields: {
    '17. Address': '7898 Bradley Long Dr, Sherrills Ford, NC 28673, USA',
    Store: '1234',
    '35. WO Description': 'Walk-in cooler not holding temp.\nCheck compressor.',
  },
};

describe('woCopyFull', () => {
  it('lists WO #, address, store and scope', () => {
    expect(woCopyFull(wo)).toBe(
      'WO#: WO-41017\nAddress: 7898 Bradley Long Dr, Sherrills Ford, NC 28673, USA\nStore: 1234\nScope: Walk-in cooler not holding temp.\nCheck compressor.',
    );
  });
  it('leaves out a line that is empty and falls back to the description column', () => {
    expect(woCopyFull({ wo_number: 'A1', description: 'Fix door', fields: {} })).toBe('WO#: A1\nScope: Fix door');
  });
});

describe('Copy full carries the sign-off link (UAT #41)', () => {
  // Elise, 2026-12-07: OBI's own sign-off form, never the old Paperform link.
  it("copies OBI's sign-off form for the current sheet", () => {
    const t = woCopyFull({
      ...wo,
      ext_name: 'C-77',
      signoff_form_link: 'https://obi-one-vista.vercel.app/signoff/abc',
      fields: { ...wo.fields, '21. Comp': 'SFM', '24. Sign-Off Link': 'https://seamlessfm.paperform.co/?ed9ra=C-77' },
    });
    expect(t.endsWith('Sign-off link: https://obi-one-vista.vercel.app/signoff/abc')).toBe(true);
    expect(t).not.toContain('paperform');
  });
  it('never copies a Paperform link, even with no sheet', () => {
    const t = woCopyFull({ ...wo, fields: { ...wo.fields, '21. Comp': 'SFM', '24. Sign-Off Link': 'https://seamlessfm.paperform.co/?x=1' } });
    expect(t).not.toContain('Sign-off link');
  });
  it("the header hands in the sheet's form link", () => {
    const src = readFileSync(join(ROOT, 'apps/web/src/components/wo/WoCopyButtons.tsx'), 'utf8');
    expect(src).toContain('signoff_form_link');
  });
  it('sign-off links use PUBLIC_LINK_ORIGIN, not the sign-in address', () => {
    const src = readFileSync(join(ROOT, 'apps/api/src/services/signoff.ts'), 'utf8');
    expect(src).not.toContain('config.webOrigin');
    expect(readFileSync(join(ROOT, 'apps/api/src/config.ts'), 'utf8')).toContain("str('PUBLIC_LINK_ORIGIN')");
  });
  it('falls back to the Sign-Off Link field when there is no sheet', () => {
    const t = woCopyFull({ ...wo, fields: { ...wo.fields, '24. Sign-Off Link': 'https://x.test/s' } });
    expect(t.endsWith('Sign-off link: https://x.test/s')).toBe(true);
  });
  it('Copy vague never carries it', () => {
    expect(woCopyVague({ ...wo, fields: { ...wo.fields, '21. Comp': 'SFM' } })).not.toContain('paperform');
  });
});

describe('woCopyVague', () => {
  it('gives the street name (no building number), city and ZIP (no state) and the scope', () => {
    expect(woCopyVague(wo)).toBe(
      'Address: Bradley Long Dr, Sherrills Ford 28673\nScope: Walk-in cooler not holding temp.\nCheck compressor.',
    );
  });
  it('prefers the part fields over the parsed address', () => {
    expect(
      woVagueAddress({ wo_number: 'x', fields: { 'Street Address': '1 Elm St', City: 'Dallas', 'Zip Code': '75201', '17. Address': 'junk' } }),
    ).toBe('Elm St, Dallas 75201');
  });
  it('has no WO #, store or state', () => {
    const t = woCopyVague(wo);
    expect(t).not.toContain('WO-41017');
    expect(t).not.toContain('1234');
    expect(t).not.toContain('NC');
  });
});

it('the header draws both buttons', () => {
  const src = readFileSync(join(ROOT, 'apps/web/src/components/wo/WoHeader.tsx'), 'utf8');
  expect(src).toContain('<WoCopyButtons wo={wo} />');
});
