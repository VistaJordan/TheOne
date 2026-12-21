// 0253 · A check-out scheduled ahead (Elise, 2026-12-21): instead of
// remembering to check a visit out two hours later, the person sets the time
// (an hour, or a duration from now); until then it can be changed; when it
// comes the check-out (a request, for request mode) is sent.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NOTICE_KINDS_ALWAYS_SHOWN,
  NOTICE_TYPES,
  SCHEDULED_CHECKOUT_FAILED_NOTICE_KIND,
  SCHEDULED_CHECKOUT_MAX_DAYS,
  checkOutAfter,
  scheduledCheckOutEditable,
  scheduledCheckOutProblem,
  type ScheduledCheckOut,
} from '@theone/shared';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const NOW = Date.parse('2026-12-21T15:00:00Z');
const inVisit = { status: 'checked_in', checked_in_at: '2026-12-21T14:00:00Z', pending_request: null };
const iso = (ms: number) => new Date(ms).toISOString();

describe('scheduledCheckOutProblem', () => {
  it('takes a checked-in visit and a time ahead', () => {
    expect(scheduledCheckOutProblem(inVisit, iso(NOW + 2 * 3600_000), NOW)).toBeNull();
  });
  it('refuses a visit not checked in, or one with a request waiting', () => {
    expect(scheduledCheckOutProblem({ ...inVisit, status: 'planned' }, iso(NOW + 3600_000), NOW)).toMatch(/checked in/);
    expect(scheduledCheckOutProblem({ ...inVisit, status: 'checked_out' }, iso(NOW + 3600_000), NOW)).toMatch(/checked in/);
    expect(scheduledCheckOutProblem({ ...inVisit, pending_request: { x: 1 } }, iso(NOW + 3600_000), NOW)).toMatch(/waiting/);
  });
  it('refuses a time already reached, too far ahead, or before the check-in', () => {
    expect(scheduledCheckOutProblem(inVisit, iso(NOW - 60_000), NOW)).toMatch(/minute from now/);
    expect(scheduledCheckOutProblem(inVisit, iso(NOW + 10_000), NOW)).toMatch(/minute from now/);
    expect(scheduledCheckOutProblem(inVisit, iso(NOW + (SCHEDULED_CHECKOUT_MAX_DAYS + 1) * 86_400_000), NOW)).toMatch(/days/);
    expect(scheduledCheckOutProblem({ ...inVisit, checked_in_at: iso(NOW + 7200_000) }, iso(NOW + 3600_000), NOW)).toMatch(/after the check-in/);
    expect(scheduledCheckOutProblem(inVisit, 'not a date', NOW)).toMatch(/date and time/);
  });
});

describe('checkOutAfter', () => {
  it('counts hours and minutes from now', () => {
    expect(checkOutAfter(NOW, 2, 0)?.toISOString()).toBe(iso(NOW + 2 * 3600_000));
    expect(checkOutAfter(NOW, 1, 30)?.toISOString()).toBe(iso(NOW + 90 * 60_000));
    expect(checkOutAfter(NOW, 0, 0)).toBeNull();
    expect(checkOutAfter(NOW, -1, 0)).toBeNull();
  });
});

describe('scheduledCheckOutEditable', () => {
  const s: ScheduledCheckOut = { at: iso(NOW + 3600_000), outcome: 'completed', note: 'Done', by: null, by_name: null, error: null };
  it('until its time comes', () => {
    expect(scheduledCheckOutEditable(s, NOW)).toBe(true);
    expect(scheduledCheckOutEditable(s, NOW + 2 * 3600_000)).toBe(false);
    expect(scheduledCheckOutEditable(null, NOW)).toBe(false);
  });
  it('and again once a run was refused', () => {
    expect(scheduledCheckOutEditable({ ...s, error: 'Refused' }, NOW + 2 * 3600_000)).toBe(true);
  });
});

describe('the notice', () => {
  it('is a known type, always shown to the person who scheduled it', () => {
    expect(NOTICE_TYPES[SCHEDULED_CHECKOUT_FAILED_NOTICE_KIND]).toBeTruthy();
    expect(NOTICE_KINDS_ALWAYS_SHOWN).toContain(SCHEDULED_CHECKOUT_FAILED_NOTICE_KIND);
  });
});

describe('the API', () => {
  const svc = read('apps/api/src/services/visits.ts');
  const routes = read('apps/api/src/routes/visits.ts');
  const mig = read('packages/db/migrations/0253_scheduled_checkout.sql');

  it('stores the schedule on the visit', () => {
    for (const col of ['scheduled_checkout_at', 'scheduled_checkout_outcome', 'scheduled_checkout_note', 'scheduled_checkout_by', 'scheduled_checkout_error']) {
      expect(mig).toContain(col);
    }
  });
  it('has the two routes', () => {
    expect(routes).toContain("app.put('/visits/:id/scheduled-checkout'");
    expect(routes).toContain("app.delete('/visits/:id/scheduled-checkout'");
  });
  it('changes or cancels only while the time has not come', () => {
    expect(svc).toMatch(/scheduled_checkout_at IS NULL OR scheduled_checkout_error IS NOT NULL OR scheduled_checkout_at > now\(\)/);
    expect(svc).toContain('The scheduled check-out has already been sent');
  });
  it('claims a due schedule once, and sends it through updateVisit as the person who set it', () => {
    expect(svc).toContain('FROM wo_visit old');
    const run = svc.slice(svc.indexOf('export async function runScheduledCheckOuts'));
    expect(run).toContain('loadPrincipalById(d.by)');
    expect(run).toMatch(/updateVisit\(\s*d\.id,\s*\{ status: 'checked_out', checked_out_at: d\.at/);
    expect(run).toContain('refuseSchedule(d, reason)');
  });
  it('clears the schedule once the visit leaves checked in, or is checked out by hand', () => {
    expect(svc).toContain("scheduled_checkout_at = CASE WHEN $3 = 'checked_in' THEN scheduled_checkout_at END");
    expect(svc).toContain('if (checkOutNow && cur.scheduled_checkout) await clearSchedule');
  });
  it('runs every minute on Vercel and on the dev timer', () => {
    expect(read('apps/api/src/routes/webhooks.ts')).toContain('runScheduledCheckOuts()');
    expect(read('apps/api/src/index.ts')).toContain('runScheduledCheckOuts()');
  });
});

describe('the CICO card', () => {
  const card = read('apps/web/src/components/wo/CicoCard.tsx');
  it('offers the schedule on a checked-in visit, with after / at', () => {
    expect(card).toContain("'Schedule check-out'");
    expect(card).toContain('ScheduleCheckOutForm');
    expect(card).toContain('checkOutAfter(');
    expect(card).toContain('Cancel schedule');
  });
});
