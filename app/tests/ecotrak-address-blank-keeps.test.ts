/**
 * A blank on Ecotrak never empties the City / State columns (Elise,
 * 2026-12-20). Ecotrak's single read and its search list did not always both
 * carry the location's state, so every other refresh of 8143177 set the State
 * column to PA and cleared it again a minute later ("Ecotrak sync cleared it
 * (was PA)"), every hour or so. The fields already kept their value; the
 * mirror columns now do the same.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(join(resolve(__dirname, '..'), 'apps/api/src/modules/integrations/ecotrak/ingest.ts'), 'utf8');

describe('Ecotrak: a blank city or state keeps what is on file', () => {
  it('the columns take the trimmed value, blank = null', () => {
    expect(src).toContain('on.address ? (wo.location?.city?.trim() || null) : null,');
    expect(src).toContain('on.address ? stateCode : null,');
  });

  it('a refresh falls back to the column on file when Ecotrak sends none', () => {
    const refresh = src.slice(src.indexOf('// 3b. Refresh an existing record.'));
    expect(refresh).toContain('const colCity = keep(on.address, common[6] ?? before?.city ?? null, before?.city ?? null);');
    expect(refresh).toContain('const colState = keep(on.address, common[7] ?? before?.state ?? null, before?.state ?? null);');
    // The change is logged against those same values, so nothing is logged
    // when Ecotrak sent no state.
    expect(refresh).toContain("col('state', before.state, colState);");
    expect(refresh).toContain("col('city', before.city, colCity);");
  });

  it('the rule itself: blank keeps, a value replaces, the switch off keeps', () => {
    const keep = <T,>(isOn: boolean, next: T, cur: T): T => (isOn ? next : cur);
    const colState = (on: boolean, ecotrak: string | null, before: string | null) =>
      keep(on, ecotrak ?? before ?? null, before ?? null);
    expect(colState(true, null, 'PA')).toBe('PA');
    expect(colState(true, 'NJ', 'PA')).toBe('NJ');
    expect(colState(true, null, null)).toBeNull();
    expect(colState(false, 'NJ', 'PA')).toBe('PA');
  });
});
