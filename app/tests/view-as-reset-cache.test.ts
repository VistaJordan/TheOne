// Elise, 2026-12-08 · switching "Viewing as" must drop what the browser cached
// for the person viewed before: the field catalogue feeds every Client / Comp
// / FM filter, so a By-entity person kept showing the super admin's clients
// (EMCOR to an SFM-only AM) until the cache went stale.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(resolve(__dirname, '../apps/web/src/auth/AuthProvider.tsx'), 'utf8');

function body(name: string): string {
  const start = src.indexOf(`${name}: async`);
  expect(start).toBeGreaterThan(-1);
  return src.slice(start, src.indexOf('},', start));
}

describe('Viewing as resets the query cache', () => {
  it('start viewing as resets every query after the session is re-read', () => {
    const b = body('impersonate');
    expect(b).toMatch(/apiStartImpersonating[\s\S]*refresh\(\)[\s\S]*queryClient\.resetQueries\(\)/);
  });
  it('stop viewing as resets every query too', () => {
    const b = body('stopImpersonating');
    expect(b).toMatch(/apiStopImpersonating[\s\S]*refresh\(\)[\s\S]*queryClient\.resetQueries\(\)/);
  });
});
