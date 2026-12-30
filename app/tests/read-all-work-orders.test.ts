/* 0279 (Elise, 2026-12-29) — a dispatcher's Work Orders list is their own jobs,
   and two ticks let them READ everybody's: the All work orders tab and the
   search box. No database. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  WO_ALL_SEARCH_PERM_KEY,
  WO_ALL_TAB_PERM_KEY,
  resolveWoReadAll,
  viewOnlySentence,
  type PermMap,
  type PermissionSet,
} from '@theone/shared';
import { mayReadAnyWorkOrder, readingAll, woScopeSql } from '../apps/api/src/services/woScope';
import { Params } from '../apps/api/src/services/woFields';
import type { ActingPrincipal } from '../apps/api/src/services/activity';

const src = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const set = (extra: PermMap, scope: PermMap[string] = { view: false }): PermissionSet => ({
  role: { work_orders: { view: true, edit: true }, 'work_orders/scope': scope, ...extra },
  overrides: {},
});
const tab = { [WO_ALL_TAB_PERM_KEY]: { view: true } };
const search = { [WO_ALL_SEARCH_PERM_KEY]: { view: true } };
const person = (perms: PermissionSet, more: Partial<ActingPrincipal> = {}): ActingPrincipal => ({
  id: 'p', name: 'Dana Reed', kind: 'human', role: 'om', roleLabel: null, isSuperAdmin: false,
  perms, can: {} as ActingPrincipal['can'], ...more,
});

describe('who may read everybody’s work orders', () => {
  it('each tick is its own, and off unless set', () => {
    expect(resolveWoReadAll(set({}))).toEqual({ tab: false, search: false });
    expect(resolveWoReadAll(set(tab))).toEqual({ tab: true, search: false });
    expect(resolveWoReadAll(set(search))).toEqual({ tab: false, search: true });
    // One person's Adjust wins over the role.
    expect(resolveWoReadAll({ ...set(tab), overrides: { [WO_ALL_TAB_PERM_KEY]: { view: false } } }).tab).toBe(false);
  });
  it('widens Only theirs alone: never Everything, By entity or Only their clients', () => {
    const both = { ...tab, ...search };
    const none = { tab: false, search: false };
    expect(resolveWoReadAll(set(both, { view: true }))).toEqual(none);
    expect(resolveWoReadAll(set(both, { view: false, approve: true }))).toEqual(none);
    expect(resolveWoReadAll(set({ ...both, 'work_orders/scope/clients_only': { view: true } }))).toEqual(none);
    expect(resolveWoReadAll(set(both), true)).toEqual(none);
  });
});

describe('what they read', () => {
  it('the list stays theirs until the tab or the search asks for everybody’s', () => {
    const me = person(set({ ...tab, ...search }));
    expect(woScopeSql(me, new Params())).toContain('unnest');
    expect(woScopeSql(readingAll(me, 'tab'), new Params())).toBeNull();
    expect(woScopeSql(me, new Params())).toContain('unnest');
  });
  it('is refused without that tick', () => {
    expect(() => readingAll(person(set(tab)), 'search')).toThrow(/not assigned to you/);
    expect(() => readingAll(person(set({})), 'tab')).toThrow(/not assigned to you/);
    expect(mayReadAnyWorkOrder(person(set(tab)))).toBe(true);
    expect(mayReadAnyWorkOrder(person(set({})))).toBe(false);
  });
  it('a person held to a list of sites stays inside it', () => {
    expect(woScopeSql(readingAll(person(set(tab), { siteRestricted: true }), 'tab'), new Params())).toContain('principal_site');
  });
  it('a job that is not theirs opens for a read only, and the page says whose it is', () => {
    expect(src('apps/api/src/services/activity.ts')).toContain('actor?.reading && mayReadAnyWorkOrder(actor)');
    expect(viewOnlySentence({ dispatcher: 'Sean Rodgers', all: true })).toBe('View only: this job belongs to Sean Rodgers. You can read it but not change it.');
  });
  it('only the list read takes it: not the ids behind a bulk edit, nor the export', () => {
    const r = src('apps/api/src/routes/workOrders.ts');
    expect(r.match(/readingAll\(/g)).toHaveLength(1);
    expect(r).toContain('q.shared ? sharedWith(p) : q.all ? readingAll(p, q.all) : p');
  });
});

describe('where it is wired', () => {
  it('0279: on for the three dispatcher roles, Senior OM back on Only theirs', () => {
    const m = src('packages/db/migrations/0279_read_all_work_orders.sql');
    expect(m).toContain(`"${WO_ALL_TAB_PERM_KEY}": {"view": true}`);
    expect(m).toContain(`"${WO_ALL_SEARCH_PERM_KEY}": {"view": true}`);
    expect(m).toContain("WHERE code IN ('om_probation', 'om', 'senior_om')");
    expect(m).toContain('"work_orders/scope": {"view": false, "approve": false}');
  });
  it('the tab’s rows are read only, and the first tab is then My work orders', () => {
    expect(src('apps/web/src/pages/WorkOrdersPage.tsx')).toContain('<ViewOnly on={readOnlyTab}>');
    expect(src('apps/web/src/components/wo/list/ViewBar.tsx')).toContain("onSelectAll ? 'My work orders' : 'All work orders'");
  });
});
