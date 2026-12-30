// Elise, 2026-12-30: the client list is long, so the Client box on Add work
// order and on a draft is searched by typing; the other dropdowns are not.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(`../apps/web/src/${p}`, import.meta.url), 'utf8');

describe('the Client box is searched', () => {
  it('on Add work order', () => {
    expect(read('components/wo/list/CreateWorkOrderDialog.tsx')).toMatch(/const Pick = f\.key === CLIENT_KEY \? SearchSelect : 'select';/);
  });
  it('on a draft', () => {
    expect(read('pages/IntakePage.tsx')).toMatch(/const Pick = f\.key === 'Client' \? SearchSelect : 'select';/);
  });
});
