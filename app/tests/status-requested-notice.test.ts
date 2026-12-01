/**
 * "X requested a status change on WO-…" (Elise, 2026-12-01): raising a status
 * change request — or a check-in / check-out request — tells the work order's
 * TL, ATL and AM in Notifications.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ASSIGNED_SEAT_KEYS,
  NOTICE_TYPES,
  STATUS_REQUESTED_NOTICE_KIND,
  STATUS_REQUESTED_SEAT_KEYS,
  statusRequestedNoticeTitle,
} from '@theone/shared';

const root = resolve(__dirname, '..');
const read = (...p: string[]) => readFileSync(join(root, ...p), 'utf8');
const fn = (src: string, head: string) => {
  const at = src.indexOf(head);
  expect(at, head).toBeGreaterThan(-1);
  const next = src.indexOf('\nexport ', at + head.length);
  return src.slice(at, next === -1 ? undefined : next);
};

describe('status request notice', () => {
  it('has a name, an approvals group and a title', () => {
    expect(NOTICE_TYPES[STATUS_REQUESTED_NOTICE_KIND]).toEqual({ label: 'Status change requests', group: 'approvals' });
    expect(statusRequestedNoticeTitle('WO-12', 'Jordan')).toBe('Jordan requested a status change on WO-12');
    expect(statusRequestedNoticeTitle('WO-12', null)).toBe('Someone requested a status change on WO-12');
  });

  it('goes to TL, ATL and AM, seats that count as on the job (so the inbox shows it)', () => {
    expect([...STATUS_REQUESTED_SEAT_KEYS]).toEqual(['TL', 'ATL', 'AM']);
    for (const k of STATUS_REQUESTED_SEAT_KEYS) expect(ASSIGNED_SEAT_KEYS).toContain(k);
  });

  it('is raised by both request paths, after the request is filed', () => {
    const appr = read('apps', 'api', 'src', 'services', 'approvals.ts');
    for (const head of ['export async function requestStatusChange(', 'export async function raiseVisitRequest(']) {
      const body = fn(appr, head);
      expect(body.indexOf('notifyStatusRequested(')).toBeGreaterThan(body.indexOf('createApprovalTask('));
    }
    const svc = read('apps', 'api', 'src', 'services', 'requestNotices.ts');
    const body = fn(svc, 'export async function notifyStatusRequested(');
    expect(body).toContain('STATUS_REQUESTED_NOTICE_KIND');
    expect(body).toContain('dedupeKey');
    expect(body).toContain('catch (err)');
  });
});
