/* Elise, 2026-12-23 — Above and Beyond (migration 0259): one optional text on
 * Overview that anyone who can open the work order fills in.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ABOVE_AND_BEYOND_KEY, WO_CREATE_REQUIRED_KEYS, fieldPermKey, onlyViewLevelFields, permAllows } from '@theone/shared';
import { migrationFileProblems } from '../packages/db/src/migrateLedger.js';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const KEY = `fields.${ABOVE_AND_BEYOND_KEY}`;
const PATH = 'work_orders/fields/overview/fields.Above and Beyond';
const MIG = read('packages/db/migrations/0259_above_and_beyond.sql');

describe('Above and Beyond', () => {
  it('sits in the Overview section and is never required', () => {
    expect(fieldPermKey(KEY)).toBe(PATH);
    expect(WO_CREATE_REQUIRED_KEYS as readonly string[]).not.toContain(ABOVE_AND_BEYOND_KEY);
  });

  it('the migration adds a long text, internal, that every role may fill in', () => {
    expect(migrationFileProblems(MIG)).toEqual([]);
    expect(MIG).toContain(`'Above and Beyond', 'long_text'::field_type`);
    expect(MIG).toContain(`client_safe = false WHERE key = 'Above and Beyond'`);
    expect(MIG).toContain(`'${PATH}'`);
    expect(MIG).toContain(`'{"view": true, "edit": true}'::jsonb)\n WHERE code <> 'service'`);
  });

  it('a person who only views work orders (QC, AR) saves it, and nothing else with it', () => {
    expect(onlyViewLevelFields([KEY])).toBe(true);
    expect(onlyViewLevelFields([KEY, 'fields.Store'])).toBe(false);
    const role = { work_orders: { view: true, edit: false }, [PATH]: { view: true, edit: true } };
    expect(permAllows({ role, overrides: {} }, PATH, 'edit')).toBe(true);
    expect(permAllows({ role, overrides: {} }, fieldPermKey('fields.Store'), 'edit')).toBe(false);
  });

  it('Overview draws it as an open box', () => {
    expect(read('apps/web/src/pages/WorkOrderDetailPage.tsx')).toContain('<AboveBeyondCard wo={wo} />');
    expect(read('apps/web/src/components/wo/AboveBeyondCard.tsx')).toContain('<NoteField');
  });

  it('the seed carries the same row, internal too (keep in step)', () => {
    const seed = read('packages/db/src/seed.ts');
    expect(seed).toMatch(/\{ key: 'Above and Beyond',\s+label: 'Above and Beyond',\s+type: 'long_text' \}/);
    expect(seed).toContain(`UPDATE field_def SET client_safe = false WHERE key = 'Above and Beyond'`);
  });
});
