// Elise, 2026-12-18 · the Closed tab of Work Orders also lists Ops Completed,
// Ready to Invoice, Invoiced and Invoiced Not Paid, and Done / Active no
// longer do; their stored group is unchanged.
import { describe, expect, it } from 'vitest';
import { CLOSED_TAB_STATUS_NAMES } from '@theone/shared';
import { Params, compileFilters } from '../apps/api/src/services/woFields';

async function sql(op: 'eq' | 'in' | 'not_in', value: unknown) {
  const p = new Params();
  const out = await compileFilters({ match: 'all', rules: [{ field: 'status_group', op, value } as never] }, p);
  return { out: out ?? '', values: p.values };
}

describe('Closed tab statuses', () => {
  it('names the four statuses', () => {
    expect([...CLOSED_TAB_STATUS_NAMES].sort()).toEqual(['Invoiced', 'Invoiced Not Paid', 'Ops Completed', 'Ready to Invoice']);
  });

  it('"Status group is Closed" also matches them', async () => {
    for (const [op, value] of [['eq', 'closed'], ['in', ['done', 'closed']]] as const) {
      const { out, values } = await sql(op, value);
      expect(out).toContain('t.status_id IN (SELECT cs.id FROM status cs');
      expect(values).toContainEqual(CLOSED_TAB_STATUS_NAMES.map((n) => n.toLowerCase()));
    }
  });

  it('Done and Active leave them out', async () => {
    for (const [op, value] of [['eq', 'done'], ['in', ['open', 'active']]] as const) {
      const { out } = await sql(op, value);
      expect(out).toContain('AND NOT t.status_id IN (SELECT cs.id FROM status cs');
    }
  });

  it('"is not Closed" is unchanged', async () => {
    expect((await sql('not_in', ['closed'])).out).not.toContain('SELECT cs.id');
  });
});
