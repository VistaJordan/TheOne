// A tab older than the deploy reloads once on a missing chunk (Elise, 2026-12-01).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RELOAD_GUARD_MS, shouldReloadForStaleChunk } from '../apps/web/src/lib/staleChunkReload';

describe('stale chunk reload', () => {
  it('reloads the first time, not again within the guard', () => {
    expect(shouldReloadForStaleChunk(null, 1_000_000)).toBe(true);
    expect(shouldReloadForStaleChunk(1_000_000, 1_000_000 + 5_000)).toBe(false);
    expect(shouldReloadForStaleChunk(1_000_000, 1_000_000 + RELOAD_GUARD_MS + 1)).toBe(true);
    expect(shouldReloadForStaleChunk(Number.NaN, 5)).toBe(true);
  });

  it('is started from main.tsx on vite:preloadError', () => {
    const main = readFileSync(join(__dirname, '../apps/web/src/main.tsx'), 'utf8');
    expect(main).toContain('initStaleChunkReload();');
    const lib = readFileSync(join(__dirname, '../apps/web/src/lib/staleChunkReload.ts'), 'utf8');
    expect(lib).toContain("addEventListener('vite:preloadError'");
  });
});
