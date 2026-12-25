// A Service Channel check-in / check-out goes through the IVR (Elise,
// 2026-12-25): the popup's words and the number it finds.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ivrNumberIn, ivrReminder } from '@theone/shared';

const DETAIL = 'Service Channel · (516) 500-7776';

describe('ivrNumberIn', () => {
  it('reads the number out of the check-in method', () => {
    expect(ivrNumberIn(DETAIL)).toBe('(516) 500-7776');
    expect(ivrNumberIn('516-500-7776')).toBe('(516) 500-7776');
    expect(ivrNumberIn('+1 516.500.7776 (hang up on an operator)')).toBe('(516) 500-7776');
  });
  it('finds none where there is none', () => {
    for (const d of [null, undefined, '', 'Service Channel', 'WO 374337565', '123456789012345']) expect(ivrNumberIn(d)).toBeNull();
  });
});

describe('ivrReminder', () => {
  it('is for Service Channel only, however it is spelled', () => {
    expect(ivrReminder('check_in', 'ServiceChannel', DETAIL)).not.toBeNull();
    expect(ivrReminder('check_in', 'Service Channel', DETAIL)).not.toBeNull();
    for (const p of ['Ecotrak', 'Corrigo', '7-Eleven']) expect(ivrReminder('check_in', p, DETAIL)).toBeNull();
    for (const p of ['', null]) expect(ivrReminder('check_in', p, null)).toBeNull();
  });
  it('reads the check-in method while the portal type is empty (imported work orders)', () => {
    expect(ivrReminder('check_in', null, DETAIL)?.number).toBe('(516) 500-7776');
    expect(ivrReminder('check_in', '', null, 'Service Channel')).not.toBeNull();
    expect(ivrReminder('check_in', null, 'Corrigo · (516) 500-7776')).toBeNull();
    expect(ivrReminder('check_in', null, '(866) 254-8780')).toBeNull();
    // A portal somebody set wins over the method.
    expect(ivrReminder('check_in', 'Ecotrak', DETAIL, 'Service Channel')).toBeNull();
  });
  it('a check-in gives the number and nothing about a note', () => {
    expect(ivrReminder('check_in', 'ServiceChannel', DETAIL)).toMatchObject({
      lines: ['You must process this CI through IVR.', 'Call this IVR number to CI:'],
      number: '(516) 500-7776',
      after: null,
    });
  });
  it('a check-out says the Admin sends the note, with or without a number', () => {
    const r = ivrReminder('check_out', 'ServiceChannel', DETAIL)!;
    expect(r.lines).toEqual(['You must process this CO through IVR.', 'Call this IVR number to CO:']);
    expect(r.after).toBe('The CO note will be sent by the Admin.');
    expect(ivrReminder('check_out', 'ServiceChannel', null)!.after).toBe(r.after);
  });
  it('no number on file: ask an admin or a manager', () => {
    const r = ivrReminder('check_in', 'ServiceChannel', 'Service Channel')!;
    expect(r.number).toBeNull();
    expect(r.lines[1]).toMatch(/Ask an admin or a manager/);
  });
});

it('every way to request one passes through the popup', () => {
  const card = readFileSync(resolve(__dirname, '../apps/web/src/components/wo/CicoCard.tsx'), 'utf8');
  expect(card).toContain("remind('check_in', () => create.mutate(input))");
  expect(card).toContain("remind(checkIn ? 'check_in' : 'check_out'");
  expect(card).toContain("if (input.checked_out_at && !v.checked_out_at) remind('check_out', send)");
  expect(card).toContain("else if (input.checked_in_at && !v.checked_in_at) remind('check_in', send)");
  expect(card).toContain("else remind('check_out', send)");
  expect(card).toContain('requestMode && ivrReminder(');
});
