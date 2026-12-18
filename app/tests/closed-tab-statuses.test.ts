// Elise, 2026-12-18 · the Work Orders tabs list Ops Completed, Ready to
// Invoice and Invoiced under Closed, and Invoiced Not Paid under Done, each in
// one place; their stored group is unchanged.
import { describe, expect, it } from 'vitest';
import { STATUS_FILTER_GROUP } from '@theone/shared';
import { Params, compileFilters } from '../apps/api/src/services/woFields';

async function sql(op: 'eq' | 'in' | 'not_in', value: unknown) {
  const p = new Params();
  const out = await compileFilters({ match: 'all', rules: [{ field: 'status_group', op, value } as never] }, p);
  return { out: out ?? '', values: p.values };
}

const MOVED = Object.keys(STATUS_FILTER_GROUP).sort();

describe('Status tabs by name', () => {
  it('files each status in one tab', () => {
    expect(STATUS_FILTER_GROUP).toEqual({
      'ops completed': 'closed',
      'ready to invoice': 'closed',
      invoiced: 'closed',
      'invoiced not paid': 'done',
    });
  });

  it('Closed lists Ops Completed, Ready to Invoice and Invoiced', async () => {
    const { out, values } = await sql('eq', 'closed');
    expect(out).toContain(') OR t.status_id IN (SELECT cs.id FROM status cs');
    expect(values).toContainEqual(['ops completed', 'ready to invoice', 'invoiced']);
  });

  it('Done lists Invoiced Not Paid and leaves the others out', async () => {
    const { out, values } = await sql('eq', 'done');
    expect(out).toContain('AND NOT t.status_id IN (SELECT cs.id FROM status cs');
    expect(values.map((v) => (Array.isArray(v) ? [...v].sort() : v))).toContainEqual(MOVED);
    expect(values).toContainEqual(['invoiced not paid']);
  });

  it('Active leaves all four out', async () => {
    const { out, values } = await sql('in', ['open', 'active']);
    expect(out).toContain('AND NOT t.status_id IN');
    expect(out).not.toContain(') OR t.status_id IN');
    expect(values.some((v) => Array.isArray(v) && v.length === MOVED.length)).toBe(true);
  });

  it('"is not Closed" is unchanged', async () => {
    expect((await sql('not_in', ['closed'])).out).not.toContain('SELECT cs.id');
  });
});
