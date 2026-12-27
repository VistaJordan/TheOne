/* 2026-12-24 (Elise) — from Dispatcher Completed on, a work order's status is
 * locked for people: only `work_orders/status/completed` (AM, Admin) and super
 * admins move it, nobody reopens it or checks in on it, and Dispatcher / Ops
 * Completed are reached automatically only. ClickUp and the automatic moves
 * are not asked. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  COMPLETED_LOCK_STATUS_NAMES,
  STATUS_AUTOMATIC_CODE,
  STATUS_LOCKED_CODE,
  checkInLockedText,
  handMoveProblem,
  isCompletedLockStatus,
  isReopenableStatusName,
  mayMoveCompleted,
} from '../packages/shared/src';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const between = (s: string, a: string, b: string) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a) + a.length));

describe('who may move a completed work order', () => {
  it('locks the five statuses, and not Done or BFI', () => {
    expect([...COMPLETED_LOCK_STATUS_NAMES].sort()).toEqual(
      ['Dispatcher Completed', 'Invoiced', 'Invoiced Not Paid', 'Ops Completed', 'Ready to Invoice'],
    );
    for (const s of ['Done', 'BFI', 'Open', 'Cancelled / Postponed', null]) expect(isCompletedLockStatus(s)).toBe(false);
  });
  it('is read at its exact path: changing statuses directly does not give it', () => {
    const direct = { 'work_orders/status': { edit: true, create: true } };
    expect(mayMoveCompleted({ role: direct, overrides: {} }, false)).toBe(false);
    expect(mayMoveCompleted({ role: {}, overrides: direct }, false)).toBe(false);
    expect(mayMoveCompleted({ role: { 'work_orders/status/completed': { edit: true } }, overrides: {} }, false)).toBe(true);
    expect(mayMoveCompleted(null, false)).toBe(false);
    expect(mayMoveCompleted(null, true)).toBe(true);
  });
  it('refuses every move out for the others', () => {
    for (const from of COMPLETED_LOCK_STATUS_NAMES) {
      expect(handMoveProblem({ from, to: 'Open', mayMove: false })?.code).toBe(STATUS_LOCKED_CODE);
      expect(handMoveProblem({ from, to: 'Open', mayMove: true })).toBeNull();
      expect(handMoveProblem({ from, to: from, mayMove: false })).toBeNull();
    }
    expect(handMoveProblem({ from: 'Done', to: 'Open', mayMove: false })).toBeNull();
  });
  it('nobody picks the automatic statuses, but the way back to Ops Completed', () => {
    expect(handMoveProblem({ from: 'Done', to: 'Ops Completed', mayMove: true })?.code).toBe(STATUS_AUTOMATIC_CODE);
    expect(handMoveProblem({ from: 'Done', to: 'Dispatcher Completed', mayMove: true, takenOutOfOps: true })?.code).toBe(STATUS_AUTOMATIC_CODE);
    expect(handMoveProblem({ from: 'Done', to: 'Ops Completed', mayMove: true, takenOutOfOps: true })).toBeNull();
    expect(handMoveProblem({ from: 'Done', to: 'Ops Completed', mayMove: false, takenOutOfOps: true })?.code).toBe(STATUS_AUTOMATIC_CODE);
  });
  it('no reopen and no check-in there', () => {
    for (const s of COMPLETED_LOCK_STATUS_NAMES) {
      expect(isReopenableStatusName(s)).toBe(false);
      expect(checkInLockedText(s)).toContain(s);
    }
    expect(checkInLockedText('Done')).toBeNull();
  });
});

describe('the wiring (source pins)', () => {
  it('0260 gives it to AM and Admin only', () => {
    const sql = read('packages/db/migrations/0260_completed_status_lock.sql');
    expect(sql).toContain("WHERE code IN ('am', 'admin')");
    expect(sql).toContain('work_orders/status/completed');
  });
  it('the direct move, bulk edit, requests, approvals, Cancel and the import ask', () => {
    const route = read('apps/api/src/routes/workOrders.ts');
    const patch = between(route, "app.patch('/work-orders/:id/status'", 'app.post(');
    expect(patch.indexOf('assertHandMove(')).toBeGreaterThan(0);
    expect(patch.indexOf('assertHandMove(')).toBeLessThan(patch.indexOf('await changeStatus('));
    expect(route).toContain('if (bulkTarget) await assertHandMove({ query }, ids, bulkTarget, p);');
    const ap = read('apps/api/src/services/approvals.ts');
    expect(between(ap, 'export async function requestStatusChange(', '\n}\n')).toContain('assertHandMove(');
    expect(between(ap, 'async function decide(', 'await withTransaction').match(/assertHandMove\(/g)).toHaveLength(2);
    expect(between(ap, 'export async function visitRequestPlan(', '\n}\n')).toContain('isCompletedLockStatus(from.name)');
    const rec = read('apps/api/src/services/woRecord.ts');
    expect(between(rec, 'export async function cancelWo(', '\n}\n')).toContain('assertHandMove(');
    expect(between(rec, 'export async function reopenWo(', '\n}\n')).toContain('isCompletedLockStatus(t.status_name)');
    expect(read('apps/api/src/services/woBulk.ts')).toContain('handMoveProblem({ from: match.status_name');
  });
  it('visits and quotes never move a completed work order', () => {
    expect(between(read('apps/api/src/services/visits.ts'), 'async function moveForVisit(', '\n}\n')).toContain('isCompletedLockStatus(row.current_name)');
    expect(between(read('apps/api/src/services/quotes.ts'), 'async function moveForQuote(', '\n}\n')).toContain('isCompletedLockStatus(');
  });
  it('the automatic moves and ClickUp are not asked', () => {
    for (const f of ['opsAuto.ts', 'clickupReopen.ts', 'clickupSync.ts']) {
      expect(read(`apps/api/src/services/${f}`)).not.toMatch(/assertHandMove|handMoveProblem/);
    }
  });
  it('the menu is closed for whoever may not move it', () => {
    const menu = read('apps/web/src/components/StatusChangeMenu.tsx');
    expect(menu).toContain('const completedLock = isCompletedLockStatus(current.name) && !mayMove;');
    expect(menu).toContain("completedLock && !cancelOnly ? 'none'");
  });
});
