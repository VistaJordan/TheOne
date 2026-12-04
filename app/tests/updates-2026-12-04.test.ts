/** Updates of 2026-12-04 (Elise): notifications that clear themselves, internal
    messages (delete, react, photos), near due dates, dispatcher locks. */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MESSAGE_DELETED_TEXT,
  NOTICE_TYPES,
  digitsOnly,
  isClosedEntity,
  mayClearRecall,
  messageDeletableBy,
  messageEditableBy,
  messageSummary,
  nearDayWord,
  popQtyInputValue,
  popQtyProblem,
} from '@theone/shared';
import { SETTLED_NOTICE_KINDS } from '../apps/api/src/services/noticeSettle';

const read = (p: string) => readFileSync(join(resolve(__dirname, '..'), p), 'utf8').replace(/\r\n/g, '\n');
const mine = { source: 'staff' as const, author: { id: 'a', name: 'Ana' }, client_visible: false, deleted_at: null, deliveries: [] };

describe('updates of 2026-12-04', () => {
  it('a due date near today is a word, any other stays a date', () => {
    expect(nearDayWord('2026-12-04', '2026-12-04')).toBe('Today');
    expect(nearDayWord('2026-12-03T15:00', '2026-12-04')).toBe('Yesterday');
    expect(nearDayWord('2027-01-01', '2026-12-31')).toBe('Tomorrow');
    expect(nearDayWord('2026-12-06', '2026-12-04')).toBeNull();
    expect(nearDayWord(null, '2026-12-04')).toBeNull();
  });

  it('a person deletes their own internal message only', () => {
    expect(messageDeletableBy(mine, 'a', true)).toBe(true);
    expect(messageDeletableBy(mine, 'b', true)).toBe(false);
    expect(messageDeletableBy({ ...mine, client_visible: true }, 'a', true)).toBe(false);
    expect(messageDeletableBy({ ...mine, deleted_at: 'x' }, 'a', true)).toBe(false);
    expect(messageEditableBy({ ...mine, deleted_at: 'x' }, 'a', true)).toBe(false);
  });

  it('a message reads as its text, what it carries, or that it was deleted', () => {
    const f = (content_type: string) => ({ id: '1', file_name: 'x', content_type, byte_size: 1 });
    expect(messageSummary({ body: 'Hi', files: [f('image/png')] })).toBe('Hi');
    expect(messageSummary({ body: '', files: [f('image/png'), f('image/jpeg')] })).toBe('Sent 2 photos');
    expect(messageSummary({ body: '', files: [f('video/mp4')] })).toBe('Sent a video');
    expect(messageSummary({ body: '', deleted_at: 'x' })).toBe(MESSAGE_DELETED_TEXT);
  });

  it('what was deleted is kept in the activity log, in the same transaction', () => {
    const src = read('apps/api/src/services/woMessages.ts');
    const del = src.slice(src.indexOf('export async function deleteMessage'), src.indexOf('export async function reactToMessage'));
    expect(del).toContain("SET body = '', deleted_at = now()");
    expect(del).toContain("'message_deleted'");
    expect(read('apps/web/src/components/wo/AuditTrail.tsx')).toContain("case 'message_deleted'");
  });

  it('every notification that clears itself is a known kind', () => {
    for (const kind of SETTLED_NOTICE_KINDS) expect(NOTICE_TYPES[kind], kind).toBeDefined();
  });

  it('parts are 1 to 9, account numbers are digits', () => {
    expect(popQtyProblem('9')).toBeNull();
    expect(popQtyProblem('10')).not.toBeNull();
    expect(popQtyProblem('0')).not.toBeNull();
    expect(popQtyInputValue('a3')).toBe('3');
    expect(digitsOnly('12-34 ab', 9)).toBe('1234');
  });

  it('a dispatcher never removes the recall tick', () => {
    for (const role of ['om', 'senior_om', 'om_probation']) expect(mayClearRecall(role, false)).toBe(false);
    expect(mayClearRecall('tl', false)).toBe(true);
  });

  it('AF, TPM and EDS are closed, SFM and BKR are not; 0205 touches no work order or money', () => {
    for (const e of ['AF', 'tpm', 'EDS']) expect(isClosedEntity(e)).toBe(true);
    for (const e of ['SFM', 'BKR']) expect(isClosedEntity(e)).toBe(false);
    const sql = read('packages/db/migrations/0205_updates_2026_12_04.sql').replace(/--.*$/gm, '');
    expect(sql).not.toMatch(/(UPDATE|DELETE FROM)\s+(task|invoice|quote|payment_request|vendor_bill)\b/i);
  });
});
