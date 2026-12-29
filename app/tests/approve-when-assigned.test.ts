/* Approving only on the work orders they are assigned to (Elise, 2026-12-29). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APPROVER_SEAT_KEYS,
  ASSIGNED_APPROVAL_GRANTS,
  ASSIGNED_APPROVAL_SECTIONS,
  APPROVAL_SECTIONS,
  approvesWhenAssigned,
  assignedApprovalPermKey,
  buildPermissionTree,
  mayOpenApprovals,
  permAllows,
  type PermNode,
} from '../packages/shared/src/index';
import { assignedSections } from '../apps/api/src/services/assignedApprovals';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const KEY = assignedApprovalPermKey('status');
const off = { approvals: { view: false, approve: false } };
const set = (role: object, overrides: object = {}) => ({ role, overrides }) as never;
const actor = (role: object, isSuperAdmin = false) => ({ id: 'a', name: 'Matt', role: 'om', perms: set(role), isSuperAdmin }) as never;

describe('the tick in Roles', () => {
  it('sits under every kind of approval but new work orders', () => {
    expect([...ASSIGNED_APPROVAL_SECTIONS].sort()).toEqual(APPROVAL_SECTIONS.map((s) => s.key).filter((k) => k !== 'intake').sort());
    const nodes: PermNode[] = [];
    const walk = (ns: PermNode[]) => ns.forEach((n) => { nodes.push(n); walk(n.children ?? []); });
    walk(buildPermissionTree([]));
    for (const s of ASSIGNED_APPROVAL_SECTIONS) {
      expect(nodes.find((n) => n.key === assignedApprovalPermKey(s))).toMatchObject({ actions: ['approve'], exact: true });
    }
  });
  it('is off for everyone until it is ticked, whatever the rows above say', () => {
    expect(approvesWhenAssigned(set({ approvals: { view: true, approve: true } }), 'status')).toBe(false);
    expect(approvesWhenAssigned(set(off), 'status')).toBe(false);
  });
  it('gives that kind only, opens the page, and grants no approve by itself', () => {
    const om = set({ ...off, [KEY]: { view: true, approve: true } });
    expect(approvesWhenAssigned(om, 'status')).toBe(true);
    expect(approvesWhenAssigned(om, 'rates')).toBe(false);
    expect(mayOpenApprovals(om)).toBe(true);
    expect(mayOpenApprovals(set(off))).toBe(false);
    expect(permAllows(om, 'approvals/status', 'approve')).toBe(false);
  });
  it('can be set or taken away for one person', () => {
    expect(approvesWhenAssigned(set(off, { [KEY]: { view: true, approve: true } }), 'status')).toBe(true);
    expect(approvesWhenAssigned(set({ ...off, [KEY]: { view: true, approve: true } }, { [KEY]: { approve: false } }), 'status')).toBe(false);
  });
  it('means nothing for someone who already approves everywhere, or a super admin', () => {
    const both = { approvals: { view: true, approve: true }, [KEY]: { approve: true } };
    expect(assignedSections(actor(both))).toEqual([]);
    expect(assignedSections(actor({ ...off, [KEY]: { view: true, approve: true } }))).toEqual(['status']);
    expect(assignedSections(actor({ ...off, [KEY]: { view: true, approve: true } }, true))).toEqual([]);
  });
});

describe('the server', () => {
  it('counts every people field but Support Trainee as assigned', () => {
    expect(APPROVER_SEAT_KEYS).toContain('Assignee');
    expect(APPROVER_SEAT_KEYS as readonly string[]).not.toContain('Support Trainee');
  });
  it('asks it wherever each kind is decided, never for the maker', () => {
    const approvals = read('apps/api/src/services/approvals.ts');
    expect(approvals.match(/actor = await deciderOf\(actor, cur\);/g)).toHaveLength(5);
    expect(read('apps/api/src/services/payments.ts').match(/actor = await approverOf\(row, actor\);/g)).toHaveLength(4);
    expect(read('apps/api/src/services/woRecord.ts')).toContain("approverOnJob(actor, taskId, 'nte', r.requested_by)");
    expect(read('apps/api/src/services/purchasing.ts')).toContain("approverOnJob(actor, cur.task?.id, 'purchases'");
    expect(read('apps/api/src/routes/quotes.ts')).toContain("approverOnJob(actor, taskId, 'quotes', q.rows[0].maker)");
    expect(read('apps/api/src/services/assignedApprovals.ts')).toContain('makerId === actor.id');
    expect(ASSIGNED_APPROVAL_GRANTS.payments).toBe('payments');
  });
});
