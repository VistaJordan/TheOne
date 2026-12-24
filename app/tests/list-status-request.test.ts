/**
 * The open status request beside the Status pill on the Work Orders list
 * (Elise, 2026-12-08): "Open → Assessment Sched", a check-in or check-out
 * request, grey while on hold; a group heading counts its rows' requests.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  groupRequestCounts,
  listStatusRequestText,
  listStatusRequestTitle,
  type ListStatusRequest,
} from '@theone/shared';

const root = resolve(__dirname, '..');
const read = (...p: string[]) => readFileSync(join(root, ...p), 'utf8');

const ask = (over: Partial<ListStatusRequest> = {}): ListStatusRequest => ({
  approval_task_id: 't1',
  kind: 'status',
  from_status_name: 'Open',
  to_status_name: 'Assessment Sched',
  on_hold: false,
  requested_by: 'Maria Lopez',
  requested_at: '2026-12-08T10:00:00Z',
  ...over,
});

describe('list status request chip', () => {
  it('names the target, the kind of request and a hold', () => {
    expect(listStatusRequestText(ask())).toBe('Assessment Sched');
    expect(listStatusRequestText(ask({ kind: 'check_in', to_status_name: 'On Site (Job)' }))).toBe(
      'On Site (Job) · check-in',
    );
    expect(listStatusRequestText(ask({ kind: 'check_out', to_status_name: 'Done / Incurred' }))).toBe(
      'Done / Incurred · check-out',
    );
    expect(listStatusRequestText(ask({ to_status_name: 'Waiting for Quote', on_hold: true }))).toBe(
      'Waiting for Quote · on hold',
    );
  });

  it('says on hover who asked, when, and what it waits on', () => {
    const now = new Date('2026-12-08T12:00:00Z');
    expect(listStatusRequestTitle(ask(), now)).toBe(
      'Requested: Open → Assessment Sched\nby Maria Lopez · 2 h ago\nWaiting for a manager',
    );
    expect(listStatusRequestTitle(ask({ on_hold: true, requested_by: null }), now)).toContain('On hold by a manager');
  });

  it('counts a group’s waiting and held requests', () => {
    expect(
      groupRequestCounts([
        { status_request: ask() },
        { status_request: ask({ on_hold: true }) },
        { status_request: null },
        {},
        { status_request: ask({ kind: 'check_in' }) },
      ]),
    ).toEqual({ waiting: 2, on_hold: 1 });
  });

  it('the list reads only OPEN status requests, one query per page', () => {
    const src = read('apps', 'api', 'src', 'services', 'workOrders.ts');
    expect(src).toMatch(/async function openStatusRequestsByTask/);
    expect(src).toMatch(/a\.type = 'status_change' AND a\.status = 'open'/);
    expect(src).toMatch(/status_request: requests\.get\(r\.id\) \?\? null/);
  });

  it('the table draws the chip beside the pill and the counts in the group heading', () => {
    const src = read('apps', 'web', 'src', 'components', 'WorkOrdersTable.tsx');
    expect(src).toMatch(/item\.status_request && \(/);
    expect(src).toMatch(/listStatusRequestText\(item\.status_request\)/);
    // 2026-12-24 · counted by the API over the whole group, folded or not.
    expect(src).toMatch(/waiting === 1 \? 'request' : 'requests'/);
    expect(read('apps', 'api', 'src', 'services', 'workOrders.ts')).toMatch(/FILTER \(WHERE rq\.held IS FALSE\)/);
  });
});
