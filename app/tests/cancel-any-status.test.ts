/* 2026-12-27 (Elise) — OP Admin, TL, ATL, AM, Admin and super admins cancel a
 * work order from any status: neither the portal's step order nor the
 * completed lock holds a cancel back for them. Nobody else gains anything,
 * and a technician still checked in must be checked out first. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  COMPLETED_LOCK_STATUS_NAMES,
  STATUS_LOCKED_CODE,
  STATUS_ORDER_BY_PORTAL,
  checkStatusOrder,
  handMoveProblem,
  mayCancelFromAnyStatus,
  onSiteMoveProblem,
  statusOrderRefused,
} from '../packages/shared/src';
import { assertHandMove } from '../apps/api/src/services/completedLock';
import { assertStatusOrder } from '../apps/api/src/services/statusOrder';

const CANCEL = 'Cancelled / Postponed';
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('who', () => {
  it('OP Admin and up, never a dispatcher', () => {
    for (const r of ['oa', 'tl', 'atl', 'am', 'admin']) expect(mayCancelFromAnyStatus(r, false), r).toBe(true);
    for (const r of ['om', 'senior_om', 'om_probation', 'ar', 'ap', 'qc', 'vr_officer', null]) expect(mayCancelFromAnyStatus(r, false), String(r)).toBe(false);
    expect(mayCancelFromAnyStatus(null, true)).toBe(true);
  });
});

describe('from any status', () => {
  it('every status of every portal, but only with the right', () => {
    for (const [portal, table] of Object.entries(STATUS_ORDER_BY_PORTAL)) {
      for (const from of Object.keys(table)) {
        expect(statusOrderRefused(checkStatusOrder(portal, from, CANCEL, true)), `${portal} ${from}`).toBe(false);
      }
      for (const from of ['On Site (Job)', 'Done', 'Invoiced']) {
        expect(statusOrderRefused(checkStatusOrder(portal, from, CANCEL)), `${portal} ${from}`).toBe(true);
      }
      expect(statusOrderRefused(checkStatusOrder(portal, 'Invoiced', 'Open', true))).toBe(true);
    }
  });
  it('a completed work order: the cancel and nothing else', () => {
    for (const from of COMPLETED_LOCK_STATUS_NAMES) {
      expect(handMoveProblem({ from, to: CANCEL, mayMove: false, mayCancel: true })).toBeNull();
      expect(handMoveProblem({ from, to: 'Open', mayMove: false, mayCancel: true })?.code).toBe(STATUS_LOCKED_CODE);
      expect(handMoveProblem({ from, to: CANCEL, mayMove: false })?.code).toBe(STATUS_LOCKED_CODE);
    }
  });
  it('a technician still checked in is checked out first', () => {
    expect(onSiteMoveProblem(CANCEL, ['Job'], 'On Site (Job)')).toBe('check_out');
    expect(onSiteMoveProblem(CANCEL, [], 'On Site (Job)')).toBeNull();
  });
});

describe('the API asks by role', () => {
  const q = (role: string, status: string) =>
    ({
      query: async (sql: string) => ({
        rows: sql.includes('FROM principal')
          ? [{ role, is_super_admin: false }]
          : [{ id: 't', wo_number: 'WO-1', status_name: status, left: null, cur: status, portal: 'Ecotrak' }],
      }),
    }) as never;
  it('the portal steps', async () => {
    await expect(assertStatusOrder(q('oa', 'Invoiced'), 't', CANCEL, undefined, 'p')).resolves.toBeUndefined();
    await expect(assertStatusOrder(q('om', 'Invoiced'), 't', CANCEL, undefined, 'p')).rejects.toThrow(/steps do not go/);
    await expect(assertStatusOrder(q('oa', 'Invoiced'), 't', CANCEL)).rejects.toThrow();
    await expect(assertStatusOrder(q('oa', 'Invoiced'), 't', 'Open', undefined, 'p')).rejects.toThrow();
  });
  it('the completed lock', async () => {
    const actor = (role: string) => ({ role, perms: null, isSuperAdmin: false }) as never;
    await expect(assertHandMove(q('tl', 'Ops Completed'), ['t'], CANCEL, actor('tl'))).resolves.toBeUndefined();
    await expect(assertHandMove(q('tl', 'Ops Completed'), ['t'], 'Open', actor('tl'))).rejects.toThrow(/locked/);
    await expect(assertHandMove(q('om', 'Ops Completed'), ['t'], CANCEL, actor('om'))).rejects.toThrow(/locked/);
  });
  it('bulk edit and the menu too', () => {
    expect(read('apps/api/src/services/woBulk.ts')).toContain('r.status_name, target.name, mayCancel)');
    const menu = read('apps/web/src/components/StatusChangeMenu.tsx');
    expect(menu).toContain("const cancelOnly = completedLock && mayCancel && (forceDirect || roleMode === 'direct');");
    expect(menu).toContain('checkStatusOrder(portalType, current.name, s.name, mayCancel)');
  });
});
