/** Approvals › Which work orders, and OP Admin on Every work order (Elise, 2026-12-14). */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APPROVALS_SCOPE_PERM_KEY,
  approvalsScopeEntityPermKey,
  buildPermissionTree,
  resolveApprovalsScope,
  WO_SCOPE_PERM_KEY,
} from '@theone/shared';
import { Params } from '../apps/api/src/services/woFields';
import { approvalsJobSql, seesAllNotices, seesAllApprovals, woScopeSql } from '../apps/api/src/services/woScope';

const root = resolve(__dirname, '..');
const actor = (role: Record<string, object>, extra: object = {}) =>
  ({
    id: 'a', name: 'Olivia', role: 'oa', isSuperAdmin: false,
    perms: { role: { work_orders: { view: true }, approvals: { view: true, approve: true }, [WO_SCOPE_PERM_KEY]: { view: true }, ...role }, overrides: {} },
    ...extra,
  }) as never;

describe('the Roles row', () => {
  it('sits first under Approvals, exact, with an entity tick per Comp', () => {
    const approvals = buildPermissionTree([], { entities: ['SFM', 'BKR'] }).find((n) => n.key === 'approvals')!;
    const row = approvals.children![0];
    expect(row.key).toBe(APPROVALS_SCOPE_PERM_KEY);
    expect(row.exact).toBe(true);
    expect(row.choices!.map((c) => c.label)).toEqual(['Only theirs', 'Every work order', 'By entity']);
    expect(row.children!.map((c) => c.key)).toEqual([approvalsScopeEntityPermKey('SFM'), approvalsScopeEntityPermKey('BKR')]);
  });
});

describe('resolveApprovalsScope', () => {
  it('unset is Only theirs, whatever Approvals view says', () => {
    expect(resolveApprovalsScope({ role: { approvals: { view: true } }, overrides: {} }).mode).toBe('assigned');
  });
  it('view = every work order; approve = by the ticked entities; the person wins over the role', () => {
    expect(resolveApprovalsScope({ role: { [APPROVALS_SCOPE_PERM_KEY]: { view: true } }, overrides: {} }).mode).toBe('all');
    const byEntity = {
      role: { [APPROVALS_SCOPE_PERM_KEY]: { view: false, approve: true }, [approvalsScopeEntityPermKey('SFM')]: { view: true } },
      overrides: {},
    };
    expect(resolveApprovalsScope(byEntity)).toEqual({ mode: 'entity', entities: ['SFM'] });
    expect(
      resolveApprovalsScope({ role: byEntity.role, overrides: { [APPROVALS_SCOPE_PERM_KEY]: { view: true } } }).mode,
    ).toBe('all');
  });
});

describe('the inbox and its lanes follow it', () => {
  it('Every work order: no narrowing, inside the work-order scope', () => {
    const oa = actor({ [APPROVALS_SCOPE_PERM_KEY]: { view: true } });
    expect(seesAllApprovals(oa)).toBe(true);
    expect(woScopeSql(actor({ [APPROVALS_SCOPE_PERM_KEY]: { view: true } }, { assignedOnly: true }), new Params())).toBeNull();
  });
  it('Only theirs (unset): the seats', () => {
    expect(approvalsJobSql(actor({}), new Params())).toContain('unnest');
  });
  it('By entity: the billing entity, none ticked = nothing', () => {
    const p = new Params();
    const sql = approvalsJobSql(
      actor({ [APPROVALS_SCOPE_PERM_KEY]: { view: false, approve: true }, [approvalsScopeEntityPermKey('SFM')]: { view: true } }),
      p,
    );
    expect(sql).toContain('billing_entity');
    expect(p.values).toContain('SFM');
    expect(approvalsJobSql(actor({ [APPROVALS_SCOPE_PERM_KEY]: { view: false, approve: true } }), new Params())).toBe('FALSE');
  });
  it('notifications are not widened by it', () => {
    expect(seesAllNotices(actor({ [APPROVALS_SCOPE_PERM_KEY]: { view: true } }))).toBe(false);
  });
});

describe('0237', () => {
  it('puts OP Admin on Every work order', () => {
    const sql = readFileSync(join(root, 'packages/db/migrations/0237_approvals_scope_oa.sql'), 'utf8');
    expect(sql).toContain("'{approvals/scope}'");
    expect(sql).toContain('\'{"view": true}\'::jsonb');
    expect(sql).toContain("WHERE code = 'oa'");
  });
});
