/** Updates of 2026-12-30 (Elise): share a work order, when Teams messages go
    out, probation approves pictures on their own jobs, bill for incurred drops
    the proposed part, the visit note, newest visit first, the scheduled date. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BFI_KEY,
  NOTICE_KINDS_ALWAYS_SHOWN,
  WO_SHARE_NOTICE_KIND,
  WO_SHARE_PERM_KEY,
  mayReviewPhotosAsAssignee,
  noticeType,
  permAllows,
  resolveTeamsTiming,
  sharedNoticeTitle,
  teamsTimingPermKey,
  viewOnlySentence,
  type PermissionSet,
} from '@theone/shared';
import type { ActingPrincipal } from '../apps/api/src/services/activity';
import { becameBfi } from '../apps/api/src/services/bfiTick';
import { Params } from '../apps/api/src/services/woFields';
import { sharedWith, woScopeSql } from '../apps/api/src/services/woScope';
import { scheduledStart } from '../apps/web/src/components/ScheduledDateDialog';

const src = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const theirs: PermissionSet = { role: { work_orders: { view: true, edit: true }, 'work_orders/scope': { view: false } }, overrides: {} };
const person = (more: Partial<ActingPrincipal> = {}): ActingPrincipal => ({
  id: 'p', name: 'Dana Reed', kind: 'human', role: 'om', roleLabel: null, isSuperAdmin: false,
  perms: theirs, can: {} as ActingPrincipal['can'], ...more,
});

describe('share a work order', () => {
  it('an editor’s share is in their scope; nobody else’s scope changes', () => {
    expect(woScopeSql(person(), new Params())).not.toContain('wo_share');
    const sql = woScopeSql(person({ sharedEdit: true }), new Params()) ?? '';
    expect(sql).toContain("ws.access = 'editor'");
    expect(sql).toContain(' OR ');
    // Everything stays everything.
    expect(woScopeSql(person({ sharedEdit: true, isSuperAdmin: true }), new Params())).toBeNull();
  });
  it('a list of sites stands above a share', () => {
    const p = person({ sharedEdit: true, siteRestricted: true });
    expect(woScopeSql(p, new Params())).toMatch(/^\(\(.*wo_share.*\) AND t\.site_id IN \(.*principal_site.*\)\)$/s);
    expect(woScopeSql(sharedWith(p), new Params())).toContain('principal_site');
    expect(src('apps/api/src/services/woScope.ts')).toContain('if (actor.siteRestricted) return false;');
  });
  it('Shared with me lists those alone, a super admin’s too', () => {
    for (const p of [person(), person({ isSuperAdmin: true })]) {
      const sql = woScopeSql(sharedWith(p), new Params()) ?? '';
      expect(sql).toContain('wo_share');
      expect(sql).not.toContain('unnest');
    }
  });
  it('a viewer’s opens for a read alone, and the page says why', () => {
    const a = src('apps/api/src/services/activity.ts');
    expect(a.indexOf('if (!actor?.reading) throw outOfScope();')).toBeLessThan(a.indexOf('await isSharedWith('));
    expect(viewOnlySentence({ dispatcher: 'Sam', shared: true })).toBe('View only: this work order was shared with you as a viewer. You can read it but not change it.');
  });
  it('sharing follows Work orders edit until it is set, and a viewer cannot share on', () => {
    expect(permAllows(theirs, WO_SHARE_PERM_KEY, 'edit')).toBe(true);
    expect(permAllows({ ...theirs, view_only: true }, WO_SHARE_PERM_KEY, 'edit')).toBe(false);
    const r = src('apps/api/src/routes/workOrders.ts');
    const post = r.slice(r.indexOf("app.post('/work-orders/shares'"), r.indexOf("app.get('/work-orders/:id/shares'"));
    expect(post).toContain('requireShare(p);');
    expect(post.indexOf('assertIdsInScope(p, body.ids)')).toBeLessThan(post.indexOf('shareWorkOrders('));
  });
  it('tells the person, whoever’s job it is', () => {
    expect(sharedNoticeTitle('Elise', 'editor', ['WO-1'])).toBe('Elise shared WO-1 with you as an editor');
    expect(sharedNoticeTitle('Elise', 'viewer', ['WO-1', 'WO-2'])).toBe('Elise shared 2 work orders with you as a viewer');
    expect(NOTICE_KINDS_ALWAYS_SHOWN).toContain(WO_SHARE_NOTICE_KIND);
    expect(noticeType(WO_SHARE_NOTICE_KIND)).toMatchObject({ label: 'Shared with you', group: 'work_orders' });
  });
});

describe('Teams: once clicked or once approved', () => {
  const key = teamsTimingPermKey('cico');
  it('once clicked until it is set; the person before the role; each kind apart', () => {
    expect(resolveTeamsTiming({ role: {}, overrides: {} }, 'cico')).toBe('clicked');
    // Not inherited from Work orders.
    expect(resolveTeamsTiming({ role: { work_orders: { create: false } }, overrides: {} }, 'cico')).toBe('clicked');
    const role = { role: { [key]: { create: false } }, overrides: {} };
    expect(resolveTeamsTiming(role, 'cico')).toBe('approved');
    expect(resolveTeamsTiming(role, 'increase')).toBe('clicked');
    expect(resolveTeamsTiming({ ...role, overrides: { [key]: { create: true } } }, 'cico')).toBe('clicked');
  });
  it('holds a request alone: a visit that needs no approval is posted', () => {
    const v = src('apps/api/src/services/visits.ts');
    expect(v.match(/const holdTeams = request && resolveTeamsTiming\(actor\.perms, 'cico'\) === 'approved';/g)).toHaveLength(2);
  });
});

describe('pictures', () => {
  it('OM Under Probation decides them where they are the Assignee, nowhere else', () => {
    expect(mayReviewPhotosAsAssignee('om_probation', 'Sam Ortiz, Dana Reed', 'dana reed')).toBe(true);
    expect(mayReviewPhotosAsAssignee('om_probation', 'Sam Ortiz', 'Dana Reed')).toBe(false);
    expect(mayReviewPhotosAsAssignee('om_probation', null, 'Dana Reed')).toBe(false);
    // The other roles go by their own grant.
    expect(mayReviewPhotosAsAssignee('sales', 'Dana Reed', 'Dana Reed')).toBe(false);
  });
});

describe('bill for incurred', () => {
  const ev = (changes: { field: string; before: unknown; after: unknown }[]) => ({ kind: 'changed', taskId: 't', changes }) as Parameters<typeof becameBfi>[0];
  it('is the tick or the status, and unticking is neither', () => {
    expect(becameBfi(ev([{ field: `fields.${BFI_KEY}`, before: false, after: true }]))).toBe(true);
    expect(becameBfi(ev([{ field: `fields.${BFI_KEY}`, before: true, after: false }]))).toBe(false);
    expect(becameBfi(ev([{ field: 'status_id', before: null, after: { status_name: 'BFI' } }]))).toBe(true);
    expect(becameBfi(ev([{ field: 'status_id', before: null, after: { status_name: 'Open' } }]))).toBe(false);
  });
  it('every place that marks it asks first', () => {
    expect(src('apps/web/src/lib/notPaidComment.ts')).toContain('confirmBfi()');
    expect(src('apps/web/src/components/StatusChangeMenu.tsx')).toContain('confirmStatusPick(');
    const bar = src('apps/web/src/components/wo/list/BulkBar.tsx');
    expect(bar).toContain('confirmStatusPick(s.name)');
    expect(bar).toContain('await confirmBfi()');
  });
});

describe('the scheduled date box', () => {
  const now = new Date('2026-12-30T15:00:00Z');
  it('opens on today with no time', () => {
    expect(scheduledStart(null, now)).toEqual({ date: '2026-12-30', time: '' });
    // Late in the evening it is still the Eastern day.
    expect(scheduledStart(null, new Date('2026-12-31T03:00:00Z')).date).toBe('2026-12-30');
  });
  it('offers a date still to come whole, never one gone by', () => {
    expect(scheduledStart('2027-01-04T14:30:00Z', now)).toEqual({ date: '2027-01-04', time: '09:30' });
    expect(scheduledStart('2026-12-01T14:30:00Z', now)).toEqual({ date: '2026-12-30', time: '' });
  });
});

describe('visits', () => {
  it('the newest is first on the CICO tab', () => {
    expect(src('apps/web/src/components/wo/CicoCard.tsx')).toContain('newestFirst');
  });
  it('a visit request shows no technician or status column, and its note opens and edits', () => {
    const page = src('apps/web/src/pages/ApprovalsPage.tsx');
    expect(page).toContain('<VisitNote');
    expect(page).not.toMatch(/label: 'Technician'/);
    expect(src('apps/web/src/components/VisitNote.tsx')).toMatch(/See more[\s\S]*Edit/);
  });
});
