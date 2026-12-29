// Elise, 2026-12-29 · Admin › Roles › Admin console › Users › Adjust
// permissions: the Adjust button for someone who is not a super admin.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APPROVALS_SCOPE_PERM_KEY,
  COMPLETED_STATUS_PERM_KEY,
  USERS_ADJUST_PERM_KEY,
  WO_SCOPE_CLIENTS_ONLY_PERM_KEY,
  WO_SCOPE_PERM_KEY,
  adjustmentExceeds,
  buildPermissionTree,
  dashboardScopePermKey,
  grantsExceeding,
  mayAdjustUsers,
  woScopeEntityPermKey,
  type PermMap,
  type PermNode,
  type PermissionSet,
} from '@theone/shared';

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const as = (role: PermMap, overrides: PermMap = {}): PermissionSet => ({ role, overrides });
const adjuster: PermMap = { 'admin/users': { view: true, edit: true }, [USERS_ADJUST_PERM_KEY]: { edit: true } };

describe('who may adjust', () => {
  it('is a row of its own under Users, never inherited', () => {
    const find = (nodes: PermNode[], key: string): PermNode | undefined => {
      for (const n of nodes) {
        const hit = n.key === key ? n : find(n.children ?? [], key);
        if (hit) return hit;
      }
      return undefined;
    };
    const users = find(buildPermissionTree([]), 'admin/users');
    expect(users?.children?.[0]).toMatchObject({ key: USERS_ADJUST_PERM_KEY, label: 'Adjust permissions', actions: ['edit'], exact: true });
    expect(mayAdjustUsers(as({ admin: { view: true, edit: true }, 'admin/users': { view: true, edit: true } }), false)).toBe(false);
  });

  it('needs the tick and Users view; one person’s own answer wins; a super admin always may', () => {
    expect(mayAdjustUsers(as(adjuster), false)).toBe(true);
    expect(mayAdjustUsers(as({ [USERS_ADJUST_PERM_KEY]: { edit: true } }), false)).toBe(false);
    expect(mayAdjustUsers(as(adjuster, { [USERS_ADJUST_PERM_KEY]: { edit: false } }), false)).toBe(false);
    expect(mayAdjustUsers(null, false)).toBe(false);
    expect(mayAdjustUsers(null, true)).toBe(true);
  });

  it('a role editor who does not have it cannot tick it on a role', () => {
    const editor = as({ admin: { view: true, edit: true } });
    expect(grantsExceeding(editor, false, { [USERS_ADJUST_PERM_KEY]: { edit: true } })).toEqual([`${USERS_ADJUST_PERM_KEY}:edit`]);
    expect(grantsExceeding(as(adjuster), false, { [USERS_ADJUST_PERM_KEY]: { edit: true } })).toEqual([]);
  });
});

describe('what an adjustment may give', () => {
  const me = as({ ...adjuster, quotes: { view: true, edit: true } });

  it('what they have, and any refusal', () => {
    expect(adjustmentExceeds(me, {}, {}, { quotes: { view: true } })).toEqual([]);
    expect(adjustmentExceeds(me, { payments: { view: true } }, {}, { payments: { view: false } })).toEqual([]);
    expect(adjustmentExceeds(me, {}, {}, { payments: { approve: true } })).toEqual(['payments:approve']);
  });

  it('lifting a “no” is giving, in the adjustment or by an unset row', () => {
    const role: PermMap = { payments: { view: true } };
    expect(adjustmentExceeds(me, role, { payments: { view: false } }, {})).toEqual(['payments:view']);
    expect(adjustmentExceeds(me, { quotes: { view: true } }, { quotes: { view: false } }, {})).toEqual([]);
  });

  it('what is already there may stay while something else changes', () => {
    const was: PermMap = { payments: { approve: true } };
    expect(adjustmentExceeds(me, {}, was, { ...was, quotes: { view: true } })).toEqual([]);
  });

  it('a section given over their own refusal inside it is refused', () => {
    const tl = as({ ...adjuster, work_orders: { view: true }, 'work_orders/fields/finances': { view: false } });
    expect(adjustmentExceeds(tl, {}, {}, { work_orders: { view: true } })).toContain('work_orders/fields/finances:view');
  });

  it('exact rows are asked at their own path', () => {
    const wo = as({ ...adjuster, work_orders: { view: true, edit: true } });
    expect(adjustmentExceeds(wo, {}, {}, { [COMPLETED_STATUS_PERM_KEY]: { edit: true } })).toEqual([`${COMPLETED_STATUS_PERM_KEY}:edit`]);
  });

  it('Which work orders: no wider than their own', () => {
    const only = { view: false, approve: false };
    const sfm = { [woScopeEntityPermKey('SFM')]: { view: true } };
    const bkr = { [woScopeEntityPermKey('BKR')]: { view: true } };
    const target: PermMap = { work_orders: { view: true }, [WO_SCOPE_PERM_KEY]: only };
    const all = as({ ...adjuster, work_orders: { view: true } });
    const mine = as({ ...adjuster, work_orders: { view: true }, [WO_SCOPE_PERM_KEY]: only, ...sfm });
    const wide = [`${WO_SCOPE_PERM_KEY}:view`];
    expect(adjustmentExceeds(all, target, {}, { [WO_SCOPE_PERM_KEY]: { view: true } })).toEqual([]);
    expect(adjustmentExceeds(all, target, {}, { [WO_SCOPE_PERM_KEY]: { view: false, approve: true }, ...sfm })).toEqual([]);
    expect(adjustmentExceeds(mine, target, {}, { [WO_SCOPE_PERM_KEY]: { view: true } })).toEqual(wide);
    expect(adjustmentExceeds(mine, target, {}, sfm)).toEqual([]);
    expect(adjustmentExceeds(mine, target, {}, bkr)).toEqual(wide);
    // Unticking Only their clients opens the whole entity.
    const clients = { ...bkr, [WO_SCOPE_CLIENTS_ONLY_PERM_KEY]: { view: true } };
    expect(adjustmentExceeds(mine, target, clients, bkr)).toEqual(wide);
    expect(adjustmentExceeds(mine, target, bkr, clients)).toEqual([]);
  });

  it('Approvals and dashboards: the same', () => {
    const boss = as({ ...adjuster, approvals: { view: true }, dashboard: { view: true } });
    expect(adjustmentExceeds(boss, {}, {}, { [APPROVALS_SCOPE_PERM_KEY]: { view: true } })).toEqual([`${APPROVALS_SCOPE_PERM_KEY}:view`]);
    const key = dashboardScopePermKey('main');
    expect(adjustmentExceeds(boss, {}, {}, { [key]: { view: true } })).toEqual([`${key}:view`]);
    expect(adjustmentExceeds(as({ ...boss.role, work_orders: { view: true } }), {}, {}, { [key]: { view: true } })).toEqual([]);
  });
});

describe('the API', () => {
  it('both routes ask, and the save checks self, super admin and the limit under the lock', () => {
    const routes = src('apps/api/src/routes/admin.ts');
    expect(routes.match(/requireAdjuster\(req\)/g)).toHaveLength(2);
    expect(routes).toContain('setUserPermissions(id, overrides, w.id, w.isSuperAdmin, w.perms)');
    const users = src('apps/api/src/services/users.ts');
    const body = users.slice(users.indexOf('export async function setUserPermissions('), users.indexOf('export async function setUserOverrideView('));
    const steps = ["assertNotSelfEdit(id, actorId", 'withTransaction(', 'FOR NO KEY UPDATE', 'assertMayEditSuperAdmin(row', 'adjustmentExceeds(', 'UPDATE principal'];
    const at = steps.map((s) => body.indexOf(s));
    expect(at.every((n) => n >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
});
