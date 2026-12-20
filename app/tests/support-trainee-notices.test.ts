/* Elise, 2026-12-20 — "when we have a dispatcher under probation, their name
 * is usually in the Support Trainee section, so they should receive the
 * notifications of the work orders that have them as support trainee". The
 * Support Trainee hears what the Assignee hears: being put on the work order,
 * its messages, its quote reminders, decisions on its requests and vendor
 * portal notes; the pop-ups follow the notices.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DISPATCHER_SEAT_KEYS,
  MESSAGE_WATCHER_KEYS,
  QUOTE_DUE_SEAT_KEYS,
  SUPPORT_TRAINEE_KEY,
  isAssignedTo,
  messageWatcherNames,
  popupKindRelevant,
  supportTraineeNoticeTitle,
} from '../packages/shared/src/index';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('the Support Trainee hears what the Assignee hears', () => {
  it('the dispatcher seats are the Assignee and the Support Trainee', () => {
    expect([...DISPATCHER_SEAT_KEYS]).toEqual(['Assignee', SUPPORT_TRAINEE_KEY]);
    expect(QUOTE_DUE_SEAT_KEYS).toBe(DISPATCHER_SEAT_KEYS);
    expect(MESSAGE_WATCHER_KEYS).toContain(SUPPORT_TRAINEE_KEY);
  });

  it('a message tells the trainee too, once', () => {
    expect(messageWatcherNames({ Assignee: 'Ana B', 'Support Trainee': 'Tom P, ana b', TL: 'Tess' })).toEqual([
      'Ana B',
      'Tom P',
      'Tess',
    ]);
  });

  it('the notices of their work orders show in their inbox', () => {
    expect(isAssignedTo({ Assignee: 'Ana B', 'Support Trainee': 'Tom P' }, 'tom p')).toBe(true);
  });

  it('being added as Support Trainee raises its own notice', () => {
    expect(supportTraineeNoticeTitle('WO-1', 'Josh')).toBe('Josh added you as Support Trainee on WO-1');
    expect(supportTraineeNoticeTitle('WO-1', null)).toBe('You were added as Support Trainee on WO-1');
    const src = read('apps/api/src/services/assignmentNotices.ts');
    expect(src).toContain('{ field: `fields.${SUPPORT_TRAINEE_KEY}`, title: supportTraineeNoticeTitle }');
    expect(src).toContain('for (const seat of SEATS) await notifySeat(event, seat.field, seat.title);');
  });

  it('request decisions and vendor portal notes reach both seats', () => {
    expect(read('apps/api/src/services/requestNotices.ts')).toContain('[task.task_id, [...DISPATCHER_SEAT_KEYS]]');
    expect(read('apps/api/src/services/vendorPortal.ts')).toContain('[job.id, [...DISPATCHER_SEAT_KEYS]]');
  });

  it('an OM Under Probation can pick these notices as pop-ups', () => {
    const om = { can: () => false, role: 'om_probation', superAdmin: false };
    for (const kind of ['wo_assigned', 'wo_message', 'quote_due', 'vendor_portal']) {
      expect(popupKindRelevant(kind, om)).toBe(true);
    }
  });
});
