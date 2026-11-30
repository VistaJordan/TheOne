/* Real calendar dates (Elise, 2026-11-25). A date that only LOOKED like one
 * ("2027-02-30") was stored, then failed every list filtered or sorted on the
 * field for everyone; Received on and bulk edit answered 500. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isRealCalendarDate, notARealDateMessage } from '../packages/shared/src/dataQuality';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('isRealCalendarDate', () => {
  it('takes real days, with or without a time, in every stored shape', () => {
    for (const ok of [
      '2026-11-25',
      '2028-02-29',
      '2000-02-29',
      '2026-12-31',
      '2026-11-25T14:00',
      '2026-11-25 14:00',
      '2026-11-25T23:59:59',
      '2026-11-25T14:00:00Z',
      '2026-11-25T14:00:00.123Z',
      '2026-11-25T14:00:00-06:00',
    ]) {
      expect(isRealCalendarDate(ok), ok).toBe(true);
    }
  });

  it('refuses days the calendar lacks and impossible times', () => {
    for (const bad of [
      '2027-02-30',
      '2027-02-29',
      '1900-02-29',
      '2026-04-31',
      '2026-13-01',
      '2026-00-10',
      '2026-11-00',
      '2026-11-32',
      '2026-11-30T25:00',
      '2026-11-30T10:60',
      '2026-11-30T10:00:61',
      '2026-11-25 noon',
      '11/25/2026',
      '',
      null,
      20261125,
    ]) {
      expect(isRealCalendarDate(bad), String(bad)).toBe(false);
    }
  });

  it('names the field in the refusal', () => {
    expect(notARealDateMessage('Due Date')).toBe('"Due Date" is not a real date — check the day and the month');
  });
});

describe('where the check runs', () => {
  it('the field editor, Add work order and drafts (coerceValue) ask it for date and datetime', () => {
    const src = read('apps/api/src/services/woFieldValues.ts');
    const fn = src.slice(src.indexOf('function coerceValue'), src.indexOf('export async function checkWriteValue'));
    expect(fn.match(/if \(!isRealCalendarDate\(s\)\)/g)?.length).toBe(2);
  });

  it('bulk edit refuses a bad Received on and asks the date order for the column', () => {
    const src = read('apps/api/src/services/woBulk.ts');
    expect(src).toContain("if (patch.date_received && !isRealCalendarDate(patch.date_received))");
    expect(src).toContain('const p = dateOrderProblem(patch.date_received, due);');
  });

  it('the CSV import refuses a bad date cell, core or custom', () => {
    const src = read('apps/api/src/services/woBulk.ts');
    const clean = src.slice(src.indexOf('function cleanDate'), src.indexOf('function applyFieldPatch'));
    expect(clean).toContain('isRealCalendarDate(out)');
    expect(src).toContain('!isRealCalendarDate(v.slice(0, 10))');
  });

  it('lists read a stored non-day as "not set" instead of failing the query', () => {
    const src = read('apps/api/src/services/woFields.ts').replace(/\r\n/g, '\n');
    const fn = src.slice(src.indexOf('function exprFor'), src.indexOf('function exprFor') + 1500);
    expect(fn).toContain("case 'date':\n      return realDayGuard(");
    expect(fn).toContain("case 'datetime':");
    expect(fn).toContain('return realDayGuard(');
    // Nested CASEs: the day check casts text only the outer pattern makes safe.
    expect(src).toMatch(/THEN CASE WHEN substring\(\$\{raw\} from 9 for 2\)::int/);
  });

  it('the error handler answers 400 for a date Postgres refuses (the net)', () => {
    const src = read('apps/api/src/errors.ts');
    expect(src).toContain("if (pgCode === '22008' || pgCode === '22007')");
  });
});
