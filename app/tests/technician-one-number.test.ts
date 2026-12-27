// 0274 (Elise, 2026-12-27) · one phone number is one technician, and the
// Incurred card's total with tax.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importDuplicateChoices, TECH_PHONE_TAKEN_CODE, techPhoneTakenMessage } from '@theone/shared';
import { isTechPhoneTaken } from '../apps/api/src/errors';
import { migrationFileProblems } from '../packages/db/src/migrateLedger';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const sql = read('packages/db/migrations/0274_one_number_one_technician.sql');
const S = 'apps/api/src/services/';

describe('the database rule', () => {
  it('is a unique index over the numbers of technicians on file only', () => {
    expect(migrationFileProblems(sql)).toEqual([]);
    expect(sql).toContain('CREATE UNIQUE INDEX vendor_phone_one_technician ON vendor_phone (digits) WHERE live_tech');
    expect(sql).toContain('AFTER UPDATE OF kind, deleted_at ON vendor');
  });
  it('is recognised by its own name, not any unique refusal', () => {
    expect(isTechPhoneTaken({ code: '23505', constraint: 'vendor_phone_one_technician' })).toBe(true);
    expect(isTechPhoneTaken({ code: '23505', constraint: 'task_wo_number_key' })).toBe(false);
    expect(isTechPhoneTaken(null)).toBe(false);
  });
  it('no save swallows the refusal: a conflict is ignored on (vendor_id, digits) only', () => {
    for (const f of ['payments.ts', 'paymentVendors.ts', 'vendors.ts']) {
      for (const m of read(S + f).matchAll(/INSERT INTO vendor_phone[^`]*/g)) {
        if (m[0].includes('ON CONFLICT')) expect(m[0], f).toContain('ON CONFLICT (vendor_id, digits) DO NOTHING');
      }
    }
  });
});

describe('what people are told', () => {
  it('names the technician who has the number', () => {
    expect(techPhoneTakenMessage('(409) 555-0143', 'Mike Torres')).toBe(
      '(409) 555-0143 already belongs to Mike Torres. One phone number is one technician.',
    );
    expect(techPhoneTakenMessage(null, null)).toContain('already belongs to a technician on file');
  });
  it('adding and editing both ask, before "add anyway" is read', () => {
    const v = read(`${S}vendors.ts`);
    const add = v.slice(v.indexOf('export async function insertVendor'), v.indexOf('export async function updateVendor'));
    expect(add.indexOf('assertTechPhonesFree(')).toBeGreaterThan(-1);
    expect(add.indexOf('assertTechPhonesFree(')).toBeLessThan(add.indexOf('override_duplicate'));
    expect(v.slice(v.indexOf('export async function updateVendor'))).toContain('assertTechPhonesFree(');
    expect(read('apps/web/src/pages/VendorDetailPage.tsx')).toContain('TECH_PHONE_TAKEN_CODE');
    expect(TECH_PHONE_TAKEN_CODE).toBe('TECH_PHONE_TAKEN');
  });
  it('a technicians file is not offered "add them anyway"; a companies one is', () => {
    expect(importDuplicateChoices('tech')).not.toContain('ADD_ANYWAY');
    expect(importDuplicateChoices('vendor')).toContain('ADD_ANYWAY');
  });
});

describe('Total incurred with tax', () => {
  it('sits after the sales tax and adds the lines and their tax', () => {
    const b = read('apps/web/src/pages/QuoteBuilderPage.tsx');
    expect(b.indexOf('Total incurred with tax')).toBeGreaterThan(b.indexOf("'Incurred lines'}"));
    expect(b).toContain('usd(incurredTotals.total + incurredTax)');
    expect(b).toContain('sectionTax(incurredTotals.taxable, taxPct) + incurredTotals.tax');
  });
});
