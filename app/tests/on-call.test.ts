/**
 * On call and After hours in the header (Elise, 2026-11-17, migration 0155):
 * the Google Sheet is read loosely (a date or a start / end date, then names),
 * a shift runs start_hour → end_hour Lebanon time on its day, and the wide view is
 * on by default during it. Plus #35: the AM's approval of a payment above the
 * NTE also settles the over-quote (negative margin) hold. Hermetic.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ON_CALL_DEFAULT_SETTINGS,
  afterHoursWide,
  lebanonInstant,
  onCallShiftNow,
  onCallShiftSpan,
  parseOnCallSheet,
  unmatchedByName,
  parseSheetDate,
  parseSheetRef,
} from '@theone/shared';

const root = resolve(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('reading the sheet', () => {
  it('reads the usual date spellings', () => {
    expect(parseSheetDate('2026-11-17')).toBe('2026-11-17');
    expect(parseSheetDate('11/17/2026')).toBe('2026-11-17');
    expect(parseSheetDate('11/17/26')).toBe('2026-11-17');
    expect(parseSheetDate('Nov 17, 2026')).toBe('2026-11-17');
    expect(parseSheetDate('Monday, November 17, 2026')).toBe('2026-11-17');
    expect(parseSheetDate('17 Nov 2026')).toBe('2026-11-17');
    expect(parseSheetDate('11/17', 2026)).toBe('2026-11-17');
    expect(parseSheetDate('Jordan Brown')).toBeNull();
    expect(parseSheetDate('2/30/2026')).toBeNull();
  });

  it('takes a pasted link or a bare id', () => {
    expect(parseSheetRef('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit#gid=123')).toEqual({
      sheet_id: '1AbCdEfGhIjKlMnOpQrStUvWxYz012345',
      gid: '123',
    });
    expect(parseSheetRef('not a link').sheet_id).toBeNull();
  });

  it('matches the on-call roles only (not AR); spans a start – end row; reports the rest', () => {
    const people = [
      { id: 'a', name: 'Jordan Brown', email: 'jordanb@byblosvista.com', role: 'am' },
      { id: 'b', name: 'Jeff Soren', email: null, role: 'tl' },
      { id: 'c', name: 'Jack Smith', email: null, role: 'atl' },
      { id: 'd', name: 'Rita Oa', email: null, role: 'oa' },
      { id: 'e', name: 'Omar Om', email: null, role: 'ar' },
    ];
    const r = parseOnCallSheet(
      [
        ['Date', 'AM', 'TL', 'ATL', 'OA'],
        ['11/17/2026', 'Jordan', 'Jeff Soren', 'Jack S.', 'Rita'],
        ['11/18/2026', 'Monday', 'Omar Om', 'Nobody Here'],
        ['11/20/2026', '11/22/2026', 'Jordan B / Jeff'],
      ],
      people,
    );
    expect(r.shifts.map((s) => `${s.day}:${s.principal_id}`).sort()).toEqual(
      [
        '2026-11-17:a', '2026-11-17:b', '2026-11-17:c',
        '2026-11-20:a', '2026-11-20:b', '2026-11-21:a', '2026-11-21:b', '2026-11-22:a', '2026-11-22:b',
      ].sort(),
    );
    expect(r.unmatched.map((u) => u.text)).toEqual(['Omar Om', 'Nobody Here']);
  });

  it('reads the Vista calendar: dates across, duty rows by role, the year nearest today', () => {
    const people = [
      { id: 'am1', name: 'Antonio Reyes', email: null, role: 'am' },
      { id: 'om1', name: 'Nate Cole', email: null, role: 'om' },
      { id: 'om2', name: 'John Park', email: null, role: 'senior_om' },
      { id: 'om3', name: 'Nora Diaz', email: null, role: 'om' },
      { id: 'oa1', name: 'Dean Ross', email: null, role: 'oa' },
      { id: 'pay', name: 'Lana Fox', email: null, role: 'ap' },
      // Same first name as the AM: the dispatcher rows look among dispatchers first.
      { id: 'om4', name: 'Antonio Silva', email: null, role: 'om' },
      { id: 'om5', name: 'Fady Haddad', email: null, role: 'om' },
    ];
    const blank = (n: number) => Array.from({ length: n }, () => '');
    const r = parseOnCallSheet(
      [
        ['', '', ...blank(3), '30 Dec', '31 Dec', '1 Jan'],
        ['', '', ...blank(3), 'Jordan trip', '', ''],
        ['Night Manager', '', ...blank(3), 'Antonio Reyes', 'Fady', ''],
        ['Night Dispatcher 1', '', ...blank(3), 'Nate', 'Nate', 'Antonio'],
        ['Night Dispatcher 2', '', ...blank(3), 'John', '', ''],
        ['Night Dispatcher 3', '', ...blank(3), 'Nora', '', ''],
        ['Night Dispatcher 4', '', ...blank(3), '', '', ''],
        ['Night Payer', '', ...blank(3), 'Lana', 'Lana', ''],
        ['Night Admin', '', ...blank(3), 'Dean', '', ''],
        ['', 'Bernard', ...blank(3), 'Remote', 'PTO', ''],
      ],
      people,
      2026,
      '2026-12-30',
    );
    expect(r.shifts.map((s) => `${s.day}:${s.principal_id}`).sort()).toEqual(
      ['2026-12-30:am1'],
    );
    // Managers only: the dispatchers (Fady on the manager row too) and the OP Admin are not on call.
    expect(r.unmatched).toEqual([]);
  });

  it('a Night Manager is looked for among TLs and ATLs first (2026-12-04)', () => {
    const p = (id: string, name: string, role: string) => ({ id, name, email: null, role });
    const r = parseOnCallSheet(
      [['', '12/8/2026', '12/9/2026', '12/10/2026', '12/11/2026', '12/12/2026'], ['Night Manager', 'Gloria', 'Charles', 'Jack', 'Antonio', 'Charly']],
      [p('g', 'Gloria Smith', 'atl'), p('c', 'Charles Saul', 'tl'), p('j', 'Jack', 'admin'), p('a', 'Antonio Cavalli', 'am'), p('c2', 'Charles Other', 'am'), p('om', 'Charly Snyder', 'om')],
      2026,
      '2026-12-08',
    );
    expect(r.shifts.map((s) => s.principal_id)).toEqual(['g', 'c', 'j', 'a']);
    expect(r.unmatched).toEqual([]);
  });

  it('a manager counts on any duty row, a dispatcher on none (2026-12-04)', () => {
    const p = (id: string, name: string, role: string) => ({ id, name, email: null, role });
    const r = parseOnCallSheet(
      [['', '12/8/2026', '12/9/2026', '12/10/2026', '12/11/2026'], ['Night Dispatcher 1', 'Sammy', 'Lucas', 'Nate', 'Elio'], ['Night Dispatcher 2', 'Sergio', '', '', '']],
      [p('s', 'Sammy Reid', 'atl'), p('l', 'Lucas Samuels', 'atl'), p('k', 'Sergio Kane', 'om_probation'), p('n', 'Nate Hart', 'om'), p('n2', 'Nate Other', 'tl')],
      2026,
      '2026-12-08',
    );
    expect(r.shifts.map((s) => s.principal_id)).toEqual(['s', 'l']);
    expect(r.unmatched).toEqual([]);
  });

  it("last year's December is not this year's: the calendar's years run in order (2026-12-08)", () => {
    const p = (id: string, name: string, role: string) => ({ id, name, email: null, role });
    // Dec 2025 → Jan 2026 → … → Dec 2026, no years written, as on the Vista calendar.
    const dates = ['8 Dec', '9 Dec', '31 Dec', '1 Jan', '15 Jun', '7 Dec', '8 Dec', '9 Dec'];
    const r = parseOnCallSheet(
      [
        ['', ...dates],
        ['Night Manager', 'Gloria', 'Charles', '', '', '', 'Charles', 'Lucas', 'Gloria'],
      ],
      [p('g', 'Gloria Smith', 'tl'), p('c', 'Charles Saul', 'tl'), p('l', 'Lucas Samuels', 'atl')],
      2026,
      '2026-12-08',
    );
    const on = (day: string) => r.shifts.filter((s) => s.day === day).map((s) => s.principal_id);
    expect(on('2026-12-08')).toEqual(['l']);
    expect(on('2026-12-09')).toEqual(['g']);
    expect(on('2026-12-07')).toEqual(['c']);
    expect(on('2025-12-08')).toEqual(['g']);
  });

  it('lists each unmatched name once, with every night it stands on (2026-12-04)', () => {
    expect(
      unmatchedByName([
        { row: 9, text: 'Omar' },
        { row: 4, text: 'Night Dispatcher 1 · 2026-12-08: Elio' },
        { row: 4, text: 'Night Dispatcher 1 · 2026-12-30: Elio' },
      ]),
    ).toEqual([
      { name: 'Elio', places: ['Night Dispatcher 1 · 2026-12-08', 'Night Dispatcher 1 · 2026-12-30'] },
      { name: 'Omar', places: ['row 9'] },
    ]);
  });

  it('reads the whole tab, far past column Z', () => {
    expect(read('apps/api/src/lib/googleSheets.ts')).not.toContain('A1:Z3000');
  });
});

describe('read as a connected Google account (2026-12-04)', () => {
  it('asks to read spreadsheets only, and never carries a mailbox grant', () => {
    const lib = read('apps/api/src/lib/gmailApi.ts');
    const fn = lib.slice(lib.indexOf('export function sheetsConsentUrl'), lib.indexOf('async function timed('));
    expect(lib).toContain("SHEETS_READ_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly'");
    expect(fn).not.toContain('include_granted_scopes');
    expect(fn).not.toContain('GMAIL_INTAKE_SCOPE');
  });

  it('the mailbox sign-in and this one refuse each other’s state', () => {
    expect(read('apps/api/src/services/emailIntake.ts')).toContain('if (!st || st.for || st.uid !== user.id)');
    expect(read('apps/api/src/services/onCallGoogle.ts')).toContain('st.for !== ON_CALL_STATE || st.uid !== user.id');
  });

  it('uses the Sign in with Google credentials and their callback (2026-12-04)', () => {
    const svc = read('apps/api/src/services/onCallGoogle.ts');
    expect(svc).toContain("CALLBACK_PATH = '/api/auth/google/callback'");
    expect(svc).not.toContain('gmailOAuth');
    expect(read('apps/api/src/routes/auth.ts')).toContain('/api/admin/on-call/google/callback?');
  });

  it('the token never reaches the browser', () => {
    const svc = read('apps/api/src/services/afterHours.ts');
    expect(svc).toContain('google_account: (await connectedGoogle())?.email ?? null');
  });
});

describe('the shift', () => {
  it('defaults to 11:55 PM – 3 PM the next day, Lebanon time (2026-12-07)', () => {
    expect(ON_CALL_DEFAULT_SETTINGS.start_hour).toBe(23);
    expect(ON_CALL_DEFAULT_SETTINGS.start_minute).toBe(55);
    expect(ON_CALL_DEFAULT_SETTINGS.end_hour).toBe(15);
  });

  // Elise's examples off the Vista calendar, December 2026 (Lebanon = UTC+2).
  describe("Elise's examples (2026-12-07)", () => {
    const s = ON_CALL_DEFAULT_SETTINGS;
    const at = (iso: string) => new Date(iso);
    it('a weekday: 7 Dec 11:55 PM to 8 Dec 3 PM', () => {
      expect(onCallShiftNow(['2026-12-07'], at('2026-12-07T21:54:00Z'), s).day).toBeNull();
      const now = onCallShiftNow(['2026-12-07'], at('2026-12-07T21:55:00Z'), s);
      expect(now.day).toBe('2026-12-07');
      expect(now.ends_at).toBe('2026-12-08T13:00:00.000Z');
      expect(onCallShiftNow(['2026-12-07'], at('2026-12-08T12:59:00Z'), s).day).toBe('2026-12-07');
      expect(onCallShiftNow(['2026-12-07'], at('2026-12-08T13:00:00Z'), s).day).toBeNull();
      // Lucas's 8 Dec starts that night.
      expect(onCallShiftNow(['2026-12-08'], at('2026-12-08T21:55:00Z'), s).day).toBe('2026-12-08');
      expect(onCallShiftNow(['2026-12-08'], at('2026-12-08T13:30:00Z'), s).day).toBeNull();
    });
    it('Friday 11 Dec is its own night: 11 Dec 11:55 PM to 12 Dec 3 PM', () => {
      expect(onCallShiftNow(['2026-12-11'], at('2026-12-11T21:55:00Z'), s).ends_at).toBe('2026-12-12T13:00:00.000Z');
      expect(onCallShiftNow(['2026-12-11'], at('2026-12-12T13:00:00Z'), s).day).toBeNull();
    });
    it('Saturday and Sunday (Fady): Friday 11 Dec 11:55 PM to Monday 14 Dec 3 PM', () => {
      const fady = ['2026-12-12', '2026-12-13'];
      expect(onCallShiftNow(fady, at('2026-12-11T21:54:00Z'), s).day).toBeNull();
      const fri = onCallShiftNow(fady, at('2026-12-11T21:55:00Z'), s);
      expect(fri.day).toBe('2026-12-12');
      expect(fri.starts_at).toBe('2026-12-11T21:55:00.000Z');
      expect(fri.ends_at).toBe('2026-12-14T13:00:00.000Z');
      // One shift the whole weekend, named by its Saturday (the press is kept).
      expect(onCallShiftNow(fady, at('2026-12-13T10:00:00Z'), s).day).toBe('2026-12-12');
      expect(onCallShiftNow(fady, at('2026-12-14T12:59:00Z'), s).day).toBe('2026-12-12');
      expect(onCallShiftNow(fady, at('2026-12-14T13:00:00Z'), s).day).toBeNull();
      // On only one of the two days: the same window.
      expect(onCallShiftNow(['2026-12-13'], at('2026-12-11T22:30:00Z'), s).day).toBe('2026-12-12');
      expect(onCallShiftNow(['2026-12-12'], at('2026-12-14T08:00:00Z'), s).day).toBe('2026-12-12');
    });
    it('the shift span', () => {
      expect(onCallShiftSpan('2026-12-11')).toEqual({ key: '2026-12-11', first: '2026-12-11', last: '2026-12-11' });
      expect(onCallShiftSpan('2026-12-12')).toEqual({ key: '2026-12-12', first: '2026-12-11', last: '2026-12-13' });
      expect(onCallShiftSpan('2026-12-13')).toEqual({ key: '2026-12-12', first: '2026-12-11', last: '2026-12-13' });
    });
    it('0214 moves the saved setting only while it holds the old default', () => {
      const mig = read('packages/db/migrations/0214_on_call_1155.sql');
      expect(mig).toContain('"start_hour": 23, "start_minute": 55');
      expect(mig).toContain("COALESCE((value ->> 'start_hour')::int, 0) = 0");
    });
  });

  it('a date is the night that follows it, in Lebanon time, DST included (2026-12-04)', () => {
    const s = { start_hour: 0, end_hour: 15 };
    expect(lebanonInstant('2026-11-17', 0).toISOString()).toBe('2026-11-16T22:00:00.000Z');
    expect(lebanonInstant('2026-07-17', 0).toISOString()).toBe('2026-07-16T21:00:00.000Z');
    expect(onCallShiftNow(['2026-11-17'], new Date('2026-11-17T21:59:00Z'), s).day).toBeNull();
    expect(onCallShiftNow(['2026-11-17'], new Date('2026-11-17T22:30:00Z'), s).day).toBe('2026-11-17');
    expect(onCallShiftNow(['2026-11-17'], new Date('2026-11-18T12:59:00Z'), s).day).toBe('2026-11-17');
    expect(onCallShiftNow(['2026-11-17'], new Date('2026-11-18T13:00:00Z'), s).day).toBeNull();
  });

  it('an end before the start runs into the next morning', () => {
    const s = { start_hour: 18, end_hour: 8 };
    expect(onCallShiftNow(['2026-11-17'], new Date('2026-11-18T05:00:00Z'), s).day).toBe('2026-11-17');
    expect(onCallShiftNow(['2026-11-17'], new Date('2026-11-18T06:30:00Z'), s).day).toBeNull();
  });

  it('wide by default during a shift; a press during it turns it off', () => {
    expect(afterHoursWide(true, null)).toBe(true);
    expect(afterHoursWide(true, 'closed')).toBe(false);
    expect(afterHoursWide(true, 'opened')).toBe(true);
    expect(afterHoursWide(false, 'opened')).toBe(false);
  });

  it('only presses made during the running shift count', () => {
    const svc = read('apps/api/src/services/afterHours.ts');
    expect(svc).toContain("AND after ->> 'shift' = $2 AND created_at >= $3::timestamptz");
    expect(svc).toContain("after: { name: actor.name, page: 'all', shift: now.shift_day }");
  });
});

describe('#35 · the AM approves a payment far over the NTE', () => {
  it('settles the over-quote hold in the same act', () => {
    const svc = read('apps/api/src/services/payments.ts');
    expect(svc).toContain('const decidesQuote = mayDecideOverQuote(actor.role, actor.isSuperAdmin);');
    expect(svc).toContain("await assertPaymentNotHeld(row, actor, 'Approving this payment', true, decidesQuote);");
    expect(svc).toContain('if (quoteOver) await approveOverQuote(tx, row, projected, quoteOver, reason, actor);');
    expect(svc).toContain('opts.viewer && mayDecideOverQuote(opts.viewer.role, opts.viewer.isSuperAdmin) ? null : moneyHoldOf(r, quotes, true)');
  });
});
