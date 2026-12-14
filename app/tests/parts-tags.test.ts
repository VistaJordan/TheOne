// 0236 · ClickUp's task tags on the Parts tab (Elise, 2026-12-14).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CLICKUP_NATIVE_TARGETS,
  PARTS_TAG_OPTIONS,
  PARTS_TAGS_KEY,
  clickUpTagNames,
  parsePartsTags,
  partsTagChanges,
  partsTagsValue,
  unknownPartsTags,
} from '@theone/shared';
import { actualOf, expectedNorm } from '../apps/api/src/lib/clickupCheck';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('the parts tags', () => {
  it('are the twelve ClickUp tags', () => {
    expect(PARTS_TAG_OPTIONS).toHaveLength(12);
    expect(PARTS_TAG_OPTIONS).toContain('sourcing parts');
    expect(PARTS_TAG_OPTIONS).toContain('vendor will order');
  });

  it('store in the list order, once each, matched whatever the case', () => {
    expect(partsTagsValue(['Vendor Ordered', 'ap', 'vendor ordered'])).toBe('ap, vendor ordered');
    expect(partsTagsValue([])).toBeNull();
    expect(parsePartsTags('tech ordered, AP ordered')).toEqual(['tech ordered', 'ap ordered']);
  });

  it('name what is not a ClickUp tag', () => {
    expect(unknownPartsTags('ap, banana')).toEqual(['banana']);
    expect(unknownPartsTags('ap ordered, efs')).toEqual([]);
  });

  it('send ClickUp the sorted names and only the difference', () => {
    expect(clickUpTagNames('vendor ordered, ap')).toEqual(['ap', 'vendor ordered']);
    expect(partsTagChanges(['ap'], ['ap', 'efs'])).toEqual({ add: ['efs'], remove: [] });
    expect(partsTagChanges(['ap', 'efs'], ['efs'])).toEqual({ add: [], remove: ['ap'] });
  });

  it('are a native ClickUp target, mapped automatically from the field', () => {
    expect(CLICKUP_NATIVE_TARGETS.map((t) => t.value)).toContain('tags');
    const sync = read('apps/api/src/services/clickup.ts');
    expect(sync).toContain(`'fields.${PARTS_TAGS_KEY}': 'tags'`);
    expect(sync).toMatch(/addTaskTag\(id, tag\)/);
    expect(sync).toMatch(/removeTaskTag\(id, tag\)/);
  });

  it('the monitor asks only that OBI’s tags are on the task', () => {
    const w = { key: 'tags', target: 'tags', value: ['ap'] } as never;
    expect(expectedNorm(w)).toBe('ap');
    expect(actualOf(w, { id: 'x', tags: [{ name: 'ap' }, { name: 'efs' }] }).norm).toBe('ap');
    expect(actualOf(w, { id: 'x', tags: [{ name: 'efs' }] }).norm).toBe('null');
  });

  it('migration, seed and permissions carry the field', () => {
    expect(read('packages/db/migrations/0236_parts_tags.sql')).toMatch(/'Tags',\s*'Tags',\s*'short_text'/);
    expect(read('packages/db/src/seed.ts')).toMatch(/key: 'Tags',\s+label: 'Tags',\s+type: 'short_text'/);
    expect(read('packages/shared/src/permissions.ts')).toContain("'fields.Tags'");
    expect(read('apps/api/src/services/dataRules.ts')).toMatch(/jsonKey === PARTS_TAGS_KEY/);
  });
});
