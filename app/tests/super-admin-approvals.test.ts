// Super admins see every approval, not only the work orders they are on
// (Elise, 2026-12-08). Their notifications are unchanged.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assignedToSql, seesAllApprovals, seesAllNotices, woScopeSql } from '../apps/api/src/services/woScope';
import { Params } from '../apps/api/src/services/woFields';

const person = (extra: Record<string, unknown> = {}) =>
  ({ id: 'a', name: 'Elise', role: 'admin', isSuperAdmin: false, perms: { role: { work_orders: { view: true } }, overrides: {} }, ...extra }) as never;

describe('super admins and the Approvals page', () => {
  it('a super admin sees every approval; anyone else only the jobs they are on', () => {
    expect(seesAllApprovals(person({ isSuperAdmin: true }))).toBe(true);
    expect(seesAllApprovals(person())).toBe(false);
  });

  it('the queues drop "on the job" for a super admin', () => {
    expect(woScopeSql(person({ isSuperAdmin: true, assignedOnly: true }), new Params())).toBeNull();
    const p = new Params();
    expect(woScopeSql(person({ assignedOnly: true }), p)).toContain(assignedToSql('$1', 't').slice(0, 20));
  });

  it('the inbox asks it; notifications do not', () => {
    expect(readFileSync('apps/api/src/services/approvals.ts', 'utf8')).toContain('if (seesAllApprovals(viewer)) return');
    expect(seesAllNotices(person({ isSuperAdmin: true }))).toBe(false);
  });
});
