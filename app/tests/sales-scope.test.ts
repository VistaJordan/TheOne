/* 0072 — the sales team: one dashboard, counted over the clients assigned to
 * them in Admin › Users.
 *
 * Three things are worth pinning. The role as the migration writes it opens
 * the Dashboard section and the Sales board and nothing else. The scope
 * predicate grows a client clause only for a person who HAS clients, and
 * never for someone who sees everything anyway. And the shipped Sales board
 * asks only plain work-order questions, so a salesperson's counts are their
 * clients' work orders and nothing a wider record set could leak.
 */

import { describe, expect, it } from 'vitest';
import {
  DASH_BOARDS_PERM_ROOT,
  PREBUILT_DASHBOARDS,
  QUERY_WIDGET_KINDS,
  SALES_WIDGETS,
  WO_SCOPE_CLIENTS_ONLY_PERM_KEY,
  WO_SCOPE_PERM_KEY,
  buildPermissionTree,
  fieldPermKey,
  widgetNamedFields,
  dashboardPermKey,
  withDashboardScope,
  woScopeEntityPermKey,
  permAllows,
  resolveWoScope,
  type PermissionSet,
} from '@theone/shared';
import { readFileSync } from 'node:fs';
import { woScopeSql } from '../apps/api/src/services/woScope';
import { Params } from '../apps/api/src/services/woFields';
import type { ActingPrincipal } from '../apps/api/src/services/activity';

/** The grants 0072 writes on the `sales` role. */
const salesRole: PermissionSet = {
  role: {
    dashboard: { view: true },
    [DASH_BOARDS_PERM_ROOT]: { view: false },
    [dashboardPermKey('sales')]: { view: true },
    [WO_SCOPE_PERM_KEY]: { view: false },
  },
  overrides: {},
};

const noCan = { quoteEdit: false, quoteApprove: false, manageUsers: false, editWoFields: false, viewFieldHistory: false };

function actor(over: Partial<ActingPrincipal> = {}): ActingPrincipal {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Sam Rivera',
    kind: 'human',
    role: 'sales',
    roleLabel: 'Sales',
    isSuperAdmin: false,
    perms: salesRole,
    can: noCan,
    ...over,
  };
}

describe('the sales role (0072)', () => {
  it('opens the Dashboard section and the Sales board only', () => {
    expect(permAllows(salesRole, 'dashboard', 'view')).toBe(true);
    expect(permAllows(salesRole, dashboardPermKey('sales'), 'view')).toBe(true);
    // The two built-in pages and every other board follow the "no" on the root.
    expect(permAllows(salesRole, dashboardPermKey('main'), 'view')).toBe(false);
    expect(permAllows(salesRole, dashboardPermKey('attention'), 'view')).toBe(false);
    expect(permAllows(salesRole, dashboardPermKey('dispatch-center'), 'view')).toBe(false);
    // No list, no quotes, no admin.
    for (const section of ['work_orders', 'quotes', 'payments', 'approvals', 'admin', 'clients', 'vendors']) {
      expect(permAllows(salesRole, section, 'view')).toBe(false);
    }
  });

  it('is "only theirs" with no entities — their clients are the whole book', () => {
    expect(resolveWoScope(salesRole)).toEqual({ all: false, entities: [], own: true });
  });
});

describe('woScopeSql with clients (0072)', () => {
  it('adds the client clause for a person with clients', () => {
    const p = new Params();
    const sql = woScopeSql(actor({ hasClients: true }), p);
    expect(sql).not.toBeNull();
    expect(sql).toContain('principal_client');
    expect(sql).toContain("lower(btrim(COALESCE(t.client, '')))");
    // Still ORed with the Assignee match, and the actor's id is bound, not inlined.
    expect(sql).toContain("'Assignee'");
    expect(sql).toMatch(/\) OR /);
    expect(p.values).toContain('11111111-1111-4111-8111-111111111111');
    expect(sql).not.toContain('11111111-1111');
  });

  it('adds nothing for a person with no clients', () => {
    const p = new Params();
    const sql = woScopeSql(actor(), p);
    expect(sql).not.toBeNull();
    expect(sql).not.toContain('principal_client');
  });

  it('is still unrestricted for a super admin and for "Everything"', () => {
    expect(woScopeSql(actor({ hasClients: true, isSuperAdmin: true }), new Params())).toBeNull();
    const everything: PermissionSet = { role: { work_orders: { view: true } }, overrides: {} };
    expect(woScopeSql(actor({ hasClients: true, perms: everything }), new Params())).toBeNull();
  });

  it('honours the table alias', () => {
    const sql = woScopeSql(actor({ hasClients: true }), new Params(), 'w');
    expect(sql).toContain("COALESCE(w.client, '')");
    expect(sql).not.toContain('t.client');
  });
});

describe('the Sales board', () => {
  const board = PREBUILT_DASHBOARDS.find((d) => d.key === 'sales');

  it('ships, in its own folder, shared with the sales role', () => {
    expect(board).toBeDefined();
    expect(board?.folder).toBe('Sales');
    expect(board?.shared_all).toBe(false);
    expect(board?.shared_roles).toContain('sales');
  });

  it('asks only plain work-order questions', () => {
    for (const w of board?.widgets ?? []) {
      expect(QUERY_WIDGET_KINDS).toContain(w.kind);
      expect(w.config.source ?? 'work_orders').toBe('work_orders');
      expect(w.config.metric).toBe('count');
      if (w.kind === 'line' || (w.kind === 'stacked' && w.config.time_field)) expect(w.config.time_field).toBe('date_received');
      if (w.kind === 'bar' || w.kind === 'donut' || w.kind === 'table') expect(w.config.group_field).toBeTruthy();
    }
    // The headline card: every work order received, period applied by the board.
    expect(board?.widgets[0]).toMatchObject({ kind: 'number', config: { metric: 'count' } });
  });
});

describe('Only their clients, by entity (Elise, 2026-12-09)', () => {
  const perms = (extra: Record<string, Record<string, boolean>> = {}): PermissionSet => ({
    role: { ...salesRole.role, [WO_SCOPE_CLIENTS_ONLY_PERM_KEY]: { view: true }, ...extra },
    overrides: {},
  });

  it('is a tick under Which work orders, before the entities', () => {
    const tree = buildPermissionTree([], { entities: ['SFM', 'BKR'] });
    const wo = tree.find((n) => n.key === 'work_orders');
    const scope = wo?.children?.find((n) => n.key === WO_SCOPE_PERM_KEY);
    expect(scope?.children?.map((n) => n.key)).toEqual([
      'work_orders/scope/all_tab',
      'work_orders/scope/all_search',
      WO_SCOPE_CLIENTS_ONLY_PERM_KEY,
      woScopeEntityPermKey('SFM'),
      woScopeEntityPermKey('BKR'),
    ]);
  });

  it('resolves only when ticked, and never for Everything', () => {
    expect(resolveWoScope(perms()).clientsOnly).toBe(true);
    expect(resolveWoScope(salesRole).clientsOnly).toBeUndefined();
    expect(resolveWoScope(perms({ [WO_SCOPE_PERM_KEY]: { view: true } })).all).toBe(true);
  });

  it('counts their clients AND the ticked entities, not the jobs they are on', () => {
    const p = new Params();
    const sql = woScopeSql(actor({ hasClients: true, perms: perms({ [woScopeEntityPermKey('SFM')]: { view: true } }) }), p) ?? '';
    expect(sql).toContain('principal_client');
    expect(sql).toMatch(/\) AND t\.billing_entity IN/);
    expect(sql).not.toContain("'Assignee'");
    expect(p.values).toContain('SFM');
  });

  it('with no entity ticked, their clients alone; with no client, nothing', () => {
    const sql = woScopeSql(actor({ hasClients: true, perms: perms() }), new Params()) ?? '';
    expect(sql).toContain('principal_client');
    expect(sql).not.toContain('billing_entity');
    expect(woScopeSql(actor({ perms: perms() }), new Params())).toBe('FALSE');
  });

  it('a dashboard set to Everything does not lift it', () => {
    const set = perms({ [`${dashboardPermKey('sales')}/scope`]: { view: true } });
    expect(resolveWoScope(withDashboardScope(set, 'sales')).all).toBe(false);
  });
});

describe('the Sales board counts received work orders, cancelled left out (2026-12-09)', () => {
  const board = PREBUILT_DASHBOARDS.find((d) => d.key === 'sales');

  it('is the received count, per day and per month by client, and by client', () => {
    expect(board?.widgets).toBe(SALES_WIDGETS);
    expect(SALES_WIDGETS.map((w) => w.label)).toEqual([
      'Work orders received', 'Received per day, by client', 'Received per month, by client', 'Received by client',
    ]);
    for (const w of SALES_WIDGETS) {
      expect(w.config.filters?.rules).toContainEqual({ field: 'status_group', op: 'not_in', value: ['closed'] });
    }
  });

  it('migration 0224 writes the same cards', () => {
    const sql = readFileSync('packages/db/migrations/0224_sales_board_received.sql', 'utf8');
    SALES_WIDGETS.forEach((w, i) => {
      expect(sql).toContain(`('${w.kind}', '${w.label}', '${JSON.stringify(w.config)}', '${w.width}', ${i})`);
    });
    expect(sql).toContain(board?.description ?? '?');
  });
});

describe('the Sales role opens the Sales board only, and its cards answer (0225)', () => {
  const sql = readFileSync('packages/db/migrations/0225_sales_board_only.sql', 'utf8');
  const named = [...new Set(SALES_WIDGETS.flatMap((w) => widgetNamedFields(w.config)))];
  const grants: PermissionSet = {
    role: {
      ...salesRole.role,
      [dashboardPermKey('sales')]: { view: true },
      [dashboardPermKey('main')]: { view: false },
      ...Object.fromEntries(named.map((k) => [fieldPermKey(k), { view: true }])),
    },
    overrides: {},
  };

  it('grants view on exactly the fields the Sales board reads', () => {
    for (const k of named) expect(sql).toContain(`'${fieldPermKey(k)}',`);
    expect(sql).toContain(`'${dashboardPermKey('sales')}',`);
    expect(sql).toContain(`'${dashboardPermKey('main')}',`);
  });

  it('every Sales card can be read, the Main Dashboard and the work orders cannot', () => {
    for (const k of named) expect(permAllows(grants, fieldPermKey(k), 'view')).toBe(true);
    expect(permAllows(grants, dashboardPermKey('sales'), 'view')).toBe(true);
    expect(permAllows(grants, dashboardPermKey('main'), 'view')).toBe(false);
    expect(permAllows(grants, 'work_orders', 'view')).toBe(false);
  });
});

describe('their clients include the ones whose account team names them in Sales (2026-12-09)', () => {
  it('matches the Sales seat loosely: case, punctuation, doubled letters', async () => {
    const { looseName } = await import('../apps/api/src/lib/personClients');
    expect(looseName('Rocio')).toBe(looseName('Roccio'));
    expect(looseName(' teresa ')).toBe(looseName('Teresa'));
    expect(looseName('House')).toBe('house');
  });

  it('is the assigned clients plus the Sales seat, for role sales only', async () => {
    const { personClientIdsSql } = await import('../apps/api/src/lib/personClients');
    const sql = personClientIdsSql('$1');
    expect(sql).toContain('FROM principal_client pc');
    expect(sql).toContain('FROM client_team cs');
    expect(sql).toContain("sp.role = 'sales'");
    expect(sql).toContain("NOT IN ('', 'house')");
  });

  it('the session, the scope and the notices all read it', () => {
    const r = (f: string) => readFileSync(f, 'utf8');
    expect(r('apps/api/src/services/auth.ts')).toContain("personClientIdsSql('p.id')");
    expect(r('apps/api/src/services/woScope.ts')).toContain('personClientNamesSql(p.add(actor.id))');
    expect(r('apps/api/src/services/woScope.ts')).toContain('personClientIdsSql(p.add(actor.id))');
    expect(r('apps/api/src/services/notices.ts')).toContain("personClientNamesSql('$1')");
  });
});
