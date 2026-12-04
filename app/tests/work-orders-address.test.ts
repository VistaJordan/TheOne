// Moving a work order to Trash went to /work-orders, which no route matched:
// a blank page (Elise, 2026-12-03). The list is "/"; the old address opens it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const web = (p: string) => readFileSync(new URL(`../apps/web/src/${p}`, import.meta.url), 'utf8');

describe('the Work Orders list address', () => {
  it('/work-orders opens the list', () => {
    expect(web('App.tsx')).toContain('<Route path="/work-orders" element={<Navigate to="/" replace />} />');
  });
  it('Move to Trash goes back to the list', () => {
    expect(web('components/wo/TrashWoButton.tsx')).toContain("navigate('/')");
  });
});
