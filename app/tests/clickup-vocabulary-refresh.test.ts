/* ClickUp: the List's dropdown options are re-read on their own, and a value
 * refused as "not an option" goes out once ClickUp has the option; a client's
 * ClickUp FM name, changed on Clients › Edit, goes to its tasks (Elise,
 * 2026-12-08: 16 tasks went without their FM after Baseline Fitness, CAVA,
 * Corner Bakery Cafe and Love's Travel were added to ClickUp's "22. FM"). */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ClickUpFieldDef } from '@theone/shared';
import { dropdownOptionsKey, VOCABULARY_REFRESH_MINUTES } from '../apps/api/src/services/clickup';
import { toCuFieldValue } from '../apps/api/src/lib/clickupValues';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const fm = (names: string[]): ClickUpFieldDef => ({
  id: 'f-fm',
  name: '22. FM',
  type: 'drop_down',
  options: names.map((n, i) => ({ id: `o${i}`, name: n })),
});

describe('dropdownOptionsKey', () => {
  it('changes when an option is added or renamed, not when the order changes', () => {
    const before = dropdownOptionsKey([fm(['Lids', 'Pollo Campero'])]);
    expect(dropdownOptionsKey([fm(['Lids', 'Pollo Campero', 'CAVA'])])).not.toBe(before);
    expect(dropdownOptionsKey([fm(['Lids', 'Pollo Campero!'])])).not.toBe(before);
    const reordered: ClickUpFieldDef = { ...fm([]), options: [{ id: 'o1', name: 'Pollo Campero' }, { id: 'o0', name: 'Lids' }] };
    expect(dropdownOptionsKey([reordered])).toBe(before);
  });
  it('ignores fields with no options and an empty copy', () => {
    expect(dropdownOptionsKey([{ id: 'x', name: 'Store', type: 'short_text' }])).toBe(dropdownOptionsKey([]));
    expect(dropdownOptionsKey(null)).toBe('[]');
  });
});

describe('the four clients of 2026-12-08', () => {
  const now = fm(['Lids', 'CAVA', 'Corner Bakery Cafe', 'Baseline Fitness', " Love's Travel"]);
  it('find their option once the copy holds it (a leading space on ClickUp is fine)', () => {
    for (const c of ['CAVA', 'Corner Bakery Cafe', 'Baseline Fitness', "Love's Travel"]) {
      expect(toCuFieldValue(now, c, new Map()).kind).toBe('set');
    }
  });
  it('were refused by the old copy', () => {
    expect(toCuFieldValue(fm(['Lids']), 'Baseline Fitness', new Map()).kind).toBe('error');
  });
});

describe('the sync re-reads the List and queues what was refused', () => {
  const src = read('apps/api/src/services/clickup.ts');
  it('reads the List again once the copy is old, every run', () => {
    expect(VOCABULARY_REFRESH_MINUTES).toBeLessThanOrEqual(30);
    expect(src).toMatch(/const start = await getConfig\(\);\n\s*\/\/[^\n]*\n\s*await refreshVocabularyIfStale\(start\);/);
  });
  it('queues the links holding a "not an option" refusal when the options changed', () => {
    expect(src).toMatch(/dropdownOptionsKey\(s\.fields\) !== dropdownOptionsKey\(cfg\.cu_fields\)\) await requeueRefusedOptions\(\)/);
    expect(src).toMatch(/\(pushed->'__errors'\)::text LIKE '%is not an option%'/);
  });
});

describe('Clients › Edit › ClickUp FM name', () => {
  it("queues the client's work orders when it changes", () => {
    const src = readFileSync(join(__dirname, '..', 'apps/api/src/services/portfolioExtras.ts'), 'latin1').replace(/\r\n/g, '\n');
    expect(src).toMatch(/if \('clickup_name' in a\) \{\n\s*const \{ requeueClientWorkOrders \} = await import\('\.\/clickup\.js'\);/);
  });
});
