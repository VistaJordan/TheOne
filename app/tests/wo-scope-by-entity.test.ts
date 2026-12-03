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

describe('By entity holds the person to their entity everywhere (Elise, 2026-12-01)', () => {
  const actor = (role: Record<string, Record<string, boolean>>, extra: Record<string, unknown> = {}) =>
    ({ id: 'a', name: 'Ashley', isSuperAdmin: false, perms: set(role), ...extra }) as never;
  const sfm = { work_orders: { view: true }, [WO_SCOPE_PERM_KEY]: { view: false, approve: true }, [woScopeEntityPermKey('SFM')]: { view: true } };

  it('names the entities only for a By-entity person', async () => {
    const { entityOnlyScope, seesWholeScope, assertEntityAllowed } = await import('../apps/api/src/services/woScope');
    expect(entityOnlyScope(actor(sfm))).toEqual(['SFM']);
    expect(seesWholeScope(actor(sfm))).toBe(true);
    expect(entityOnlyScope(actor(sfm, { isSuperAdmin: true }))).toBeNull();
    expect(entityOnlyScope(actor({ work_orders: { view: true } }))).toBeNull();
    expect(entityOnlyScope(actor({ work_orders: { view: true }, [WO_SCOPE_PERM_KEY]: { view: false } }))).toBeNull();
    expect(() => assertEntityAllowed(actor(sfm), 'sfm', 'add work orders')).not.toThrow();
    expect(() => assertEntityAllowed(actor(sfm), 'BKR', 'add work orders')).toThrow(/only add work orders for SFM/);
    expect(() => assertEntityAllowed(actor(sfm), null, 'add work orders')).toThrow();
  });

  it('every inbox, queue and module asks it', () => {
    const r = (f: string) => readFileSync(f, 'utf8');
    expect(r('apps/api/src/services/approvals.ts')).toContain('if (seesWholeScope(viewer)) return');
    expect(r('apps/api/src/routes/notices.ts')).toContain('const all = seesAllNotices(me);');
    expect(r('apps/api/src/services/prices.ts')).toContain('cards: cards.filter((c) => mine(c.billing_entity))');
    expect(r('apps/api/src/services/contracts.ts')).toContain('filter((c) => contractVisible(actor, c))');
    expect(r('apps/api/src/services/plannedMaintenance.ts')).toContain('filter((r) => scheduleVisible(actor, r))');
    expect(r('apps/api/src/services/purchasing.ts')).toContain('(${col} IS NOT NULL AND ${scope})');
    expect(r('apps/api/src/services/woCreate.ts')).toContain("assertEntityAllowed(actor, str(bag['21. Comp']), 'add work orders')");
    expect(r('apps/api/src/services/portfolioExtras.ts')).toContain('const inEntity = clientInEntitySql(actor, p);');
    expect(r('apps/api/src/services/clientTeams.ts')).toContain('teams: teams.filter((t) => entityVisible(actor, t.billing_entity))');
    expect(r('apps/api/src/services/clientCico.ts')).toContain('rows.rows.filter((r) => entityVisible(actor, r.billing_entity))');
    expect(r('apps/api/src/services/intake.ts')).toContain("assertEntityAllowed(actor, str(bag['21. Comp']), 'add work orders')");
  });
});
