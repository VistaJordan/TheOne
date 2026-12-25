// 2026-12-25 (Elise) · a technician is their phone number: check-in and Request
// payment ask it first, a number on file fills in the name, a new one is saved.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sameTechName, wholePhoneDigits } from '@theone/shared';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

describe('what counts as a whole number', () => {
  it('ten US digits, however typed, in the form vendor_phone keeps', () => {
    for (const t of ['4095550143', '(409) 555-0143', '+1 409 555 0143', '1-409-555-0143']) expect(wholePhoneDigits(t)).toBe('14095550143');
  });
  it('never part of a number or a name, so nobody can browse with it', () => {
    for (const t of ['', '409', '409555014', 'Mike', 'Mike 4095550143', '1409555014', null]) expect(wholePhoneDigits(t)).toBeNull();
  });
});

describe('the same person', () => {
  it('ignores case and spacing, and a blank is nobody', () => {
    expect(sameTechName(' mike  TORRES', 'Mike Torres')).toBe(true);
    expect(sameTechName('Mike', 'Mike Torres')).toBe(false);
    expect(sameTechName('', '')).toBe(false);
  });
});

describe('check-in', () => {
  const fields = read('apps/web/src/components/wo/tech/TechFields.tsx');
  const card = read('apps/web/src/components/wo/CicoCard.tsx');
  const routes = read('apps/api/src/routes/visits.ts');
  const map = read('apps/api/src/services/vendorMap.ts');

  it('asks the number first in New visit, the edit form and every added technician', () => {
    expect(fields.indexOf('<TechPhonePicker')).toBeLessThan(fields.indexOf('<TechPicker'));
    expect(card.match(/<TechFields/g)).toHaveLength(3);
  });
  it('saves a new technician after the visit, and never renames one on file', () => {
    expect(routes.indexOf('await createVisit(')).toBeLessThan(routes.indexOf('await visitTechnicianId('));
    const fn = map.slice(map.indexOf('export async function visitTechnicianId'), map.indexOf('export async function rememberVisitTechs'));
    expect(fn).toContain('sameTechName(r.name, who))?.id ?? null');
    expect(fn).not.toMatch(/UPDATE vendor/);
  });
  it('a check-out or a note on an older visit saves nobody', () => {
    expect(routes).toContain('vendor_id === null || (body.tech_phone !== undefined');
  });
});
