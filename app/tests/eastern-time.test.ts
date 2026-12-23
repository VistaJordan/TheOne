/** OBI runs on US Eastern time everywhere (Elise, 2026-12-04). */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { easternDate, easternDay, easternInput, fromEasternInput, resolvePeriod } from '@theone/shared';
import { toCuDate } from '../apps/api/src/lib/clickupValues';
import { shortDateTime } from '../apps/web/src/lib/fields';

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name === 'node_modules' || e.name === 'dist' ? []
      : e.isDirectory() ? sources(`${dir}/${e.name}`)
        : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []);
}

describe('Eastern time', () => {
  it('reads a time with no zone as an Eastern clock, and one with a zone as written', () => {
    expect(easternDate('2026-12-04T15:00').toISOString()).toBe('2026-12-04T20:00:00.000Z');
    expect(easternDate('2026-07-04T15:00').toISOString()).toBe('2026-07-04T19:00:00.000Z');
    expect(easternDate('2026-12-04').toISOString()).toBe('2026-12-04T05:00:00.000Z');
    expect(easternDate('2026-12-04T20:00:00Z').toISOString()).toBe('2026-12-04T20:00:00.000Z');
    expect(easternDate('2026-12-04 15:00:00.12-05').toISOString()).toBe('2026-12-04T20:00:00.120Z');
    expect(Number.isNaN(easternDate('soon').getTime())).toBe(true);
  });
  it('what is typed comes back as typed, whatever the computer is set to', () => {
    expect(easternInput(fromEasternInput('2026-12-04T15:00'))).toBe('2026-12-04T15:00');
    expect(shortDateTime('2026-12-04T15:00')).toBe('Dec 4, 3:00 PM');
    expect(shortDateTime('2026-12-04T20:00:00Z')).toBe('Dec 4, 3:00 PM');
  });
  it('an evening belongs to its own day, month and year', () => {
    expect(easternDay('2026-12-05T01:00:00Z')).toBe('2026-12-04');
    expect(resolvePeriod({ preset: 'month', offset: 0 }, new Date('2027-01-01T03:00:00Z')).label).toBe('December 2026');
  });
  it('a day with no time goes to ClickUp as the moment it always did', () => {
    expect(toCuDate('2026-12-04')?.ms).toBe(Date.UTC(2026, 11, 4, 6));
    expect(toCuDate('2026-12-04T00:00')?.ms).toBe(Date.UTC(2026, 11, 4, 6));
  });
  it('no code runs on Central, and no screen prints a date in the computer’s own zone', () => {
    const central = [...sources('apps'), ...sources('packages')]
      // The email intake reads a store's own clock by its state.
      .filter((f) => !f.endsWith('emailIntake.ts') && readFileSync(f, 'utf8').includes('America/Chicago'));
    expect(central).toEqual([]);
    const own = sources('apps/web/src').flatMap((f) =>
      readFileSync(f, 'utf8').split('\n')
        .filter((l) => /toLocale(Date|Time)?String\([^)]*\{ ?(month|weekday|hour|day|year)/.test(l) && !l.includes('timeZone') && !l.includes('first.toLocale'))
        .map((l) => `${f}: ${l.trim()}`));
    expect(own).toEqual([]);
  });
});

it('an Ecotrak work order takes its Date Created (our acceptance) in Eastern, not UTC', () => {
  const src = readFileSync(new URL('../apps/api/src/modules/integrations/ecotrak/ingest.ts', import.meta.url), 'utf8');
  expect(src).toContain('[K_DATE_CREATED]: wallStamp(moments?.accepted ?? new Date())');
});
