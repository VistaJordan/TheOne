// "By entity" in Roles › Work orders › Which work orders (Elise, 2026-12-01):
// the work orders of the ticked billing entities alone, not the ones the
// person is on elsewhere. Stored as approve on work_orders/scope.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { WO_SCOPE_CHOICES, WO_SCOPE_PERM_KEY, resolveWoScope, woScopeEntityPermKey } from '@theone/shared';

const set = (role: Record<string, Record<string, boolean>>) => ({ role, overrides: {} });

describe('Which work orders: Everything · Only theirs · By entity', () => {
  it('offers the three choices, each a distinct grant', () => {
    expect(WO_SCOPE_CHOICES.map((c) => c.label)).toEqual(['Everything', 'Only theirs', 'By entity']);
    const sigs = WO_SCOPE_CHOICES.map((c) => JSON.stringify(c.grant));
    expect(new Set(sigs).size).toBe(3);
  });

  it('Only theirs keeps their own work orders and adds ticked entities', () => {
    const s = resolveWoScope(set({ work_orders: { view: true }, [WO_SCOPE_PERM_KEY]: { view: false }, [woScopeEntityPermKey('BKR')]: { view: true } }) as never);
    expect(s).toEqual({ all: false, entities: ['BKR'], own: true });
  });

  it('By entity drops their own and keeps the ticked entities', () => {
    const s = resolveWoScope(set({ work_orders: { view: true }, [WO_SCOPE_PERM_KEY]: { view: false, approve: true }, [woScopeEntityPermKey('SFM')]: { view: true } }) as never);
    expect(s).toEqual({ all: false, entities: ['SFM'], own: false });
  });

  it('Everything ignores the entity mode', () => {
    expect(resolveWoScope(set({ work_orders: { view: true }, [WO_SCOPE_PERM_KEY]: { view: true, approve: true } }) as never).all).toBe(true);
  });

  it('the SQL leaves out "on the job" for By entity and matches nothing with no entity ticked', () => {
    const src = readFileSync('apps/api/src/services/woScope.ts', 'utf8');
    expect(src).toContain('const parts = scope.own ? [assignedToSql(p.add(actor.name), alias)] : [];');
    expect(src).toContain("parts.length ? `(${parts.join(' OR ')})` : 'FALSE'");
  });
});
