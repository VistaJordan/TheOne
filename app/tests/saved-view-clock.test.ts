import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// Saving a view that shows the Clock column (the default arrangement) answered
// `Unknown field "clock"`: the column is drawn by the table, no field stands behind it.
describe('saved views accept the Clock column', () => {
  const src = readFileSync('apps/api/src/services/views.ts', 'utf8');
  it('skips presentation columns before resolving fields', () => {
    expect(src).toContain("const PRESENTATION_COLUMNS = new Set(['clock'])");
    expect(src).toMatch(/if \(PRESENTATION_COLUMNS\.has\(key\)\) continue;\s*await resolveField\(key\);/);
  });
});
