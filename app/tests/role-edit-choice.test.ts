// Elise, 2026-12-29 · who may change which role in Admin › Roles: the ticks.
import { describe, expect, it } from 'vitest';
import { buildPermissionTree, mayEditRole, mayOpenRoles, maySeeRole, rolePermKey, type PermMap, type PermNode } from '@theone/shared';
import { assertRoleGrantWithinOwn } from '../apps/api/src/services/roles';

const may = (role: PermMap, code: string | null, overrides: PermMap = {}) =>
  mayEditRole({ isSuperAdmin: false, perms: { role, overrides } }, code);
const VIEW: PermMap = { 'admin/roles': { view: true } };

describe('which roles a person may change', () => {
  it('Edit on Roles is every role, and creating and deleting them', () => {
    const all: PermMap = { 'admin/roles': { view: true, edit: true } };
    expect(may(all, 'om')).toBe(true);
    expect(may(all, null)).toBe(true);
    expect(may({ ...all, [rolePermKey('admin')]: { edit: false } }, 'admin')).toBe(false);
  });

  it('a role’s own row is that role alone', () => {
    const some: PermMap = { ...VIEW, [rolePermKey('om')]: { edit: true } };
    expect(may(some, 'om')).toBe(true);
    expect(may(some, 'tl')).toBe(false);
    expect(may(some, null)).toBe(false);
    expect(may(VIEW, 'om', { [rolePermKey('om')]: { edit: true } })).toBe(true);
  });

  it('needs the page; viewing alone changes nothing; a super admin always may', () => {
    expect(may({ [rolePermKey('om')]: { edit: true } }, 'om')).toBe(false);
    expect(may(VIEW, 'om')).toBe(false);
    expect(mayEditRole({ isSuperAdmin: true, perms: null }, null)).toBe(true);
  });

  it('the tree lists the roles under Roles', () => {
    const admin = buildPermissionTree([], { roles: [{ code: 'om', label: 'OM' }] }).find((n: PermNode) => n.key === 'admin');
    const roles = admin?.children?.find((n) => n.key === 'admin/roles');
    expect(roles?.children).toEqual([{ key: 'admin/roles/om', label: 'Role · OM', actions: ['view', 'edit'] }]);
  });
});

describe('which roles a person sees', () => {
  const p = (role: PermMap) => ({ isSuperAdmin: false, perms: { role, overrides: {} } });

  it('View on Roles is every role, less the ones set to no', () => {
    const all = p({ ...VIEW, [rolePermKey('admin')]: { view: false }, 'admin/roles/x': { edit: true } });
    expect(maySeeRole(all, 'om')).toBe(true);
    expect(maySeeRole(all, 'admin')).toBe(false);
    // Not seen, not changed, whatever Edit says.
    expect(mayEditRole(p({ 'admin/roles': { view: true, edit: true }, [rolePermKey('admin')]: { view: false } }), 'admin')).toBe(false);
  });

  it('one role’s View opens the page on that role alone', () => {
    const one = p({ 'admin/roles': { view: false }, [rolePermKey('om')]: { view: true, edit: true } });
    expect(mayOpenRoles(one)).toBe(true);
    expect(maySeeRole(one, 'om')).toBe(true);
    expect(maySeeRole(one, 'tl')).toBe(false);
    expect(mayEditRole(one, 'om')).toBe(true);
    expect(mayEditRole(one, null)).toBe(false);
  });

  it('none at all keeps it shut', () => {
    expect(mayOpenRoles(p({}))).toBe(false);
    expect(mayOpenRoles(p({ [rolePermKey('om')]: { view: false } }))).toBe(false);
    expect(mayOpenRoles({ isSuperAdmin: true, perms: null })).toBe(true);
  });
});

describe('what a role editor may give', () => {
  const role: PermMap = { ...VIEW, [rolePermKey('atl')]: { edit: true }, work_orders: { view: true, edit: true }, 'work_orders/fields/ar': { edit: false } };
  const editor = { isSuperAdmin: false, perms: { role, overrides: {} } };

  it('not by lifting a “no” on their own role, nor by ticking another role to change', () => {
    const { 'work_orders/fields/ar': _no, ...lifted } = role;
    expect(() => assertRoleGrantWithinOwn(editor, lifted, role)).toThrow(/do not hold/);
    expect(() => assertRoleGrantWithinOwn(editor, { ...role, [rolePermKey('tl')]: { edit: true } }, role)).toThrow(/do not hold/);
    expect(() => assertRoleGrantWithinOwn({ ...editor, isSuperAdmin: true }, lifted, role)).not.toThrow();
  });

  it('what they hold, taking away, and leaving what is there', () => {
    expect(() => assertRoleGrantWithinOwn(editor, { work_orders: { view: true } }, {})).not.toThrow();
    expect(() => assertRoleGrantWithinOwn(editor, {}, { payments: { approve: true } })).not.toThrow();
    const had: PermMap = { payments: { approve: true } };
    expect(() => assertRoleGrantWithinOwn(editor, { ...had, work_orders: { view: true } }, had)).not.toThrow();
  });
});
