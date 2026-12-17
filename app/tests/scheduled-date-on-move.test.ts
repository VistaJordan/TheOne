import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SCHEDULED_DATE_REQUIRED_CODE, scheduledDateMessage, statusMoveNeedsScheduledDate } from '@theone/shared';
import { scheduledDateForMove } from '../apps/api/src/services/scheduledDate';

const src = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const between = (s: string, from: string, to: string) => s.slice(s.indexOf(from), s.indexOf(to, s.indexOf(from)));

// Elise, 2026-12-17.
describe('a move to Assessment Sched or Job Sched asks for the Scheduled Date', () => {
  it('names the two statuses, case and spaces aside', () => {
    expect(statusMoveNeedsScheduledDate('Assessment Sched')).toBe(true);
    expect(statusMoveNeedsScheduledDate(' job sched ')).toBe(true);
    expect(statusMoveNeedsScheduledDate('PM Sched')).toBe(false);
    expect(statusMoveNeedsScheduledDate(null)).toBe(false);
  });

  it('refuses the move without a date, and asks nothing of other statuses', async () => {
    for (const blank of [undefined, null, '', '  ']) {
      await expect(scheduledDateForMove('Job Sched', blank)).rejects.toMatchObject({
        message: scheduledDateMessage('Job Sched'),
        details: { code: SCHEDULED_DATE_REQUIRED_CODE },
      });
    }
    expect(await scheduledDateForMove('Open', undefined)).toBeNull();
    expect(await scheduledDateForMove('Open', '2026-12-20T09:00')).toBeNull();
  });

  it('a direct move checks the date before the status moves and writes it after', () => {
    const route = between(src('apps/api/src/routes/workOrders.ts'), "app.patch('/work-orders/:id/status'", "app.post('/work-orders/:id/status-request'");
    const check = route.indexOf('scheduledDateForMove(');
    const move = route.indexOf('await changeStatus(');
    const write = route.indexOf('writeScheduledDate(');
    expect(check).toBeGreaterThan(0);
    expect(move).toBeGreaterThan(check);
    expect(write).toBeGreaterThan(move);
  });

  it('a request carries the date, and its approval writes it after the move', () => {
    const a = src('apps/api/src/services/approvals.ts');
    expect(between(a, 'export async function requestStatusChange(', 'VISIT_REQUEST_PENDING_CODE =')).toContain('scheduledDateForMove(');
    const decide = between(a, 'async function decide(', 'export interface DecideOptions');
    expect(decide.indexOf('writeScheduledDate(')).toBeGreaterThan(decide.indexOf('await changeStatus('));
  });

  it('the status menu and the bulk bar open the same box', () => {
    for (const f of ['apps/web/src/components/StatusChangeMenu.tsx', 'apps/web/src/components/wo/list/BulkBar.tsx']) {
      expect(src(f)).toContain('statusMoveNeedsScheduledDate(s.name)');
      expect(src(f)).toContain('<ScheduledDateDialog');
    }
    expect(between(src('apps/api/src/routes/workOrders.ts'), "app.post('/work-orders/bulk'", "app.post('/work-orders/bulk/delete'")).toContain('scheduledDateForMove(');
  });
});
