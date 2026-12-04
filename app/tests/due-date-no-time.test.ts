/** Elise, 2026-12-03 · Due Date is a day with no time (0195); other dates keep theirs. */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dateOrderProblem } from '@theone/shared';
import { numericDate, parseDay, shortDate } from '../apps/web/src/lib/fields';
import { formatCell } from '../apps/web/src/lib/woView';

const read = (p: string) => readFileSync(join(resolve(__dirname, '..'), p), 'utf8');

describe('Due Date has no time', () => {
  it('is a date in the migration and the seed, and only Due Date is', () => {
    const mig = read('packages/db/migrations/0195_due_date_no_time.sql');
    expect(mig).toContain("SET type = 'date' WHERE key = 'Due Date' AND type = 'datetime'");
    const seed = read('packages/db/src/seed.ts');
    expect(seed).toMatch(/key: 'Due Date',\s+label: 'Due Date',\s+type: 'date' \}/);
    expect(seed).toMatch(/key: 'Date Created',\s+label: 'Date Created',\s+type: 'datetime'/);
  });
  it('shows the day of an older value that carries a time', () => {
    expect(formatCell('2026-12-03T14:30', { type: 'date' } as never)).toBe('2026-12-03');
  });
  it('a bare day reads as that day in any time zone', () => {
    expect(parseDay('2026-12-03').toISOString()).toBe('2026-12-03T05:00:00.000Z');
    expect(shortDate('2026-12-03')).toBe('Dec 3');
    expect(numericDate('2026-12-03')).toBe('12-03');
  });
  it('a work order may be due the day it was received', () => {
    expect(dateOrderProblem('2026-12-03T10:00', '2026-12-03')).toBeNull();
  });
});
