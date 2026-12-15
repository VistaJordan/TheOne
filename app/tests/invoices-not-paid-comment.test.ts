/* Elise, 2026-12-15 — Invoices Not Paid Comment, ClickUp's long text, joins
 * the AR section (migration 0239): the dispatchers, OP Admin and above edit
 * it, and the ClickUp sync sends it to the field of the same name.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fieldPermKey, notFullyPaidProblem, onlyViewLevelFields, permAllows } from '@theone/shared';
import { autoMapping } from '../apps/api/src/services/clickup.js';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const KEY = 'fields.Invoices Not Paid Comment';
const PATH = 'work_orders/fields/ar/fields.Invoices Not Paid Comment';

describe('Invoices Not Paid Comment', () => {
  it('sits in AR', () => {
    expect(fieldPermKey(KEY)).toBe(PATH);
  });

  it('the migration adds it, never client-safe, editable by the dispatchers and above', () => {
    const mig = read('packages/db/migrations/0239_invoices_not_paid_comment.sql');
    expect(mig).toContain(`'Invoices Not Paid Comment', 'long_text'::field_type`);
    expect(mig).toContain(`client_safe = false WHERE key = 'Invoices Not Paid Comment'`);
    expect(mig).toContain(`'${PATH}', '{"view": true, "edit": true}'`);
    expect(mig).toContain(`WHERE r.code IN ('om_probation', 'om', 'senior_om', 'oa', 'atl', 'tl', 'am', 'admin')`);
  });

  it('the field grant wins over the AR section being view-only', () => {
    const role = { work_orders: { view: true, edit: true }, 'work_orders/fields/ar': { edit: false }, [PATH]: { view: true, edit: true } };
    expect(permAllows({ role, overrides: {} }, PATH, 'edit')).toBe(true);
    expect(permAllows({ role, overrides: {} }, fieldPermKey('fields.Admin Comment'), 'edit')).toBe(false);
  });

  it('AR, who only views work orders, edits it and nothing else with it (0240)', () => {
    const mig = read('packages/db/migrations/0240_invoices_not_paid_comment_ar.sql');
    expect(mig).toContain(`'${PATH}'`);
    expect(mig).toContain(`WHERE code = 'ar'`);
    expect(onlyViewLevelFields([KEY])).toBe(true);
    expect(onlyViewLevelFields([KEY, 'fields.Admin Comment'])).toBe(false);
  });

  it('Not Fully Paid cannot be ticked without it, nor the comment emptied while ticked', () => {
    const paid = '1. Not Fully Paid';
    const comment = 'Invoices Not Paid Comment';
    expect(notFullyPaidProblem({ [paid]: true }, [paid])).not.toBeNull();
    expect(notFullyPaidProblem({ [paid]: 'true', [comment]: '  ' }, [`fields.${paid}`])).not.toBeNull();
    expect(notFullyPaidProblem({ [paid]: true, [comment]: '' }, [comment])).not.toBeNull();
    expect(notFullyPaidProblem({ [paid]: true, [comment]: 'Short paid by 200' }, [paid, comment])).toBeNull();
    expect(notFullyPaidProblem({ [paid]: false }, [paid])).toBeNull();
    // Already ticked before the rule: another field still saves.
    expect(notFullyPaidProblem({ [paid]: true }, ['Store'])).toBeNull();
    expect(read('apps/api/src/services/woFieldValues.ts').match(/assertNotFullyPaidComment\(/g)?.length).toBe(2);
    expect(read('apps/api/src/services/woBulk.ts')).toContain('assertNotFullyPaidComment(merged');
  });

  it('every checkbox save goes through the popup', () => {
    expect(read('apps/web/src/components/wo/fieldEdit.tsx')).toContain('withNotPaidComment(woId, input');
    expect(read('apps/web/src/components/wo/AllFieldsPanel.tsx')).toContain('withNotPaidComment(wo.id, { key: f.key, value: e.target.checked }');
    expect(read('apps/web/src/components/AppShell.tsx')).toContain('<NotPaidCommentHost />');
  });

  it('the seed carries the same row (keep in step)', () => {
    expect(read('packages/db/src/seed.ts')).toContain(
      `{ key: 'Invoices Not Paid Comment', label: 'Invoices Not Paid Comment', type: 'long_text' }`,
    );
  });

  it("goes to ClickUp's field of the same name with nobody mapping it", () => {
    const cu = [
      { id: 'a', name: 'Admin Comment', type: 'text' },
      { id: 'b', name: 'Invoices Not Paid Comment', type: 'text' },
    ];
    expect(autoMapping({ source: KEY, label: 'Invoices Not Paid Comment', type: 'text' } as never, cu, new Set())).toEqual({
      target: 'custom',
      cu_field_id: 'b',
    });
  });
});
