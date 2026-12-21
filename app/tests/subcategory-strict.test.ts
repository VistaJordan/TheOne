// 2026-12-21 (Elise): the Sub Category is one of its Trade's sub-categories
// (Admin › Settings › Sub-categories), never free text. A trade with none
// takes no sub-category; values already on work orders are not touched; the
// CSV import and the email intake are checked too.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SUBCATEGORY_ADMIN_HINT, subcategoriesOfTrade, subcategoryCheck } from '@theone/shared';

const ROOT = join(__dirname, '..');
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');

const map = { hvac: ['No cooling', 'No heating'], plumbing: ['Leak'] };

describe('subcategoriesOfTrade', () => {
  it('offers the trade’s list, case and spaces ignored', () => {
    expect(subcategoriesOfTrade(map, ' HVAC ')).toEqual(['No cooling', 'No heating']);
  });
  it('offers nothing for a blank trade or a trade with none', () => {
    expect(subcategoriesOfTrade(map, '')).toEqual([]);
    expect(subcategoriesOfTrade(map, null)).toEqual([]);
    expect(subcategoriesOfTrade(map, 'Locksmith')).toEqual([]);
    expect(subcategoriesOfTrade(undefined, 'HVAC')).toEqual([]);
  });
});

describe('subcategoryCheck', () => {
  it('lets a blank value through', () => {
    expect(subcategoryCheck([], '', '')).toEqual({ ok: true, value: null });
    expect(subcategoryCheck([], 'HVAC', null)).toEqual({ ok: true, value: null });
  });
  it('answers the list’s spelling', () => {
    expect(subcategoryCheck(map.hvac, 'HVAC', 'no COOLING ')).toEqual({ ok: true, value: 'No cooling' });
  });
  it('refuses a value not on the trade’s list, naming where to add one', () => {
    const v = subcategoryCheck(map.hvac, 'HVAC', 'Leak');
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.message).toContain('"Leak" is not a sub-category of HVAC');
      expect(v.message).toContain(SUBCATEGORY_ADMIN_HINT);
    }
  });
  it('refuses any value for a trade with none, or with no trade', () => {
    const none = subcategoryCheck([], 'Locksmith', 'Rekey');
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.message).toContain('Locksmith has no sub-categories');
    const noTrade = subcategoryCheck([], '', 'Rekey');
    expect(noTrade.ok).toBe(false);
    if (!noTrade.ok) expect(noTrade.message).toContain('Pick the Trade');
  });
});

describe('every writer asks it', () => {
  const rules = read('apps', 'api', 'src', 'services', 'dataRules.ts');
  const values = read('apps', 'api', 'src', 'services', 'woFieldValues.ts');
  const bulk = read('apps', 'api', 'src', 'services', 'woBulk.ts');
  it('is asked only when the save writes a Sub Category (values on file stay)', () => {
    expect(rules).toContain('export async function checkSubcategory(');
    expect(rules).toContain('if (!touched.includes(WO_SUBCATEGORY_KEY)) return undefined;');
  });
  it('the field editor and the create paths (validateBagValues: Add work order, drafts, email intake)', () => {
    expect(values).toContain('const sub = await checkSubcategory(out, Object.keys(out));');
    expect(values).toContain("const sub = await checkSubcategory(merged, [WO_SUBCATEGORY_KEY], tr.rows[0]?.trade ?? null, tx);");
    for (const f of ['woCreate.ts', 'intake.ts', 'emailIntake.ts']) {
      expect(read('apps', 'api', 'src', 'services', f)).toContain('validateBagValues');
    }
  });
  it('bulk edit and the CSV import', () => {
    expect(bulk).toContain('const sub = await checkSubcategory(');
    expect(bulk).toContain('const subcategoryMap = await activeSubcategoryMap();');
    expect(bulk).toContain('const verdict = subcategoryCheck(subcategoriesOfTrade(subcategoryMap, trade), trade, subCell);');
  });
});

describe('the screens pick from the list', () => {
  it('Add work order draws a select of the trade’s sub-categories', () => {
    const dlg = read('apps', 'web', 'src', 'components', 'wo', 'list', 'CreateWorkOrderDialog.tsx');
    expect(dlg).toContain('const subs = subcategoriesOfTrade(form.subcategories, trade);');
    expect(dlg).not.toContain('<datalist id={`${domId}-list`}>');
  });
  it('the field editor and bulk edit use the list', () => {
    const ed = read('apps', 'web', 'src', 'components', 'wo', 'fieldEdit.tsx');
    expect(ed).toContain('const subs = subcategoriesOfTrade(subMap, trade);');
    const bar = read('apps', 'web', 'src', 'components', 'wo', 'list', 'BulkBar.tsx');
    expect(bar).toContain('isSubcategoryField(key) ? (');
  });
});
