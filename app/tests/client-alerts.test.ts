// Client Alerts (migrations 0276 + 0277): the counting rules, the life of an
// alert, what the AI summary may say, and pins on the gates.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  alertStep,
  clientAlertMath,
  fillSummary,
  handleProblem,
  isWeekendDay,
  plainSummary,
  suggestDays,
  suggestedCheckAgain,
  suggestedWhy,
  summaryDraftProblem,
  summaryFacts,
  workingDaysAfter,
  type DayCounts,
} from '../packages/shared/src/clientAlerts';
import { NOTICE_TYPES } from '../packages/shared/src/notices';
import { buildPermissionTree } from '../packages/shared/src/permissions';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const OFF = new Set(['2026-11-26', '2026-12-25']);
const TODAY = '2026-12-29'; // a Tuesday
const day = (from: string, n: number) => new Date(Date.parse(`${from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** `n` work orders every weekday from `from` to `to`, days off included out. */
function weekdays(from: string, to: string, n = 1): DayCounts {
  const out: DayCounts = {};
  for (let d = from; d <= to; d = day(d, 1)) if (!isWeekendDay(d) && !OFF.has(d)) out[d] = n;
  return out;
}
const math = (counts: DayCounts, set_days: number | null = null, today = TODAY) => clientAlertMath({ counts, today, off: OFF, set_days });

describe('counting days', () => {
  it('skips weekends and days off, and never counts today', () => {
    expect(workingDaysAfter('2026-12-23', '2026-12-28', OFF)).toBe(2); // Thu 24, Mon 28
    expect(math(weekdays('2026-07-01', '2026-12-23', 2)).quiet).toBe(2);
    expect(math(weekdays('2026-07-01', '2026-12-28', 2)).quiet).toBe(0);
  });

  it('a daily client turns red after 3 quiet working days, not before', () => {
    expect(math(weekdays('2026-07-01', '2026-12-23')).kind).not.toBe('none');
    const m = math(weekdays('2026-07-01', '2026-12-22'));
    expect(m).toMatchObject({ quiet: 3, limit: 3, kind: 'none' });
  });

  it('a work order received today clears the red', () => {
    expect(math({ ...weekdays('2026-07-01', '2026-12-18', 1), [TODAY]: 1 }).kind).not.toBe('none');
  });

  it('days set by hand win over the pattern, both ways', () => {
    const c = weekdays('2026-07-01', '2026-12-22');
    expect(math(c, 10).kind).not.toBe('none');
    expect(math(weekdays('2026-07-01', '2026-12-24'), 1).kind).toBe('none');
  });

  it('a client who sends once a week is not red after 3 days', () => {
    const c: DayCounts = {};
    for (let d = '2026-06-22'; d <= '2026-12-21'; d = day(d, 7)) c[d] = 1;
    const m = math(c);
    expect(m.suggested).toMatchObject({ nine_in_ten: 4, days: 5 });
    expect(m).toMatchObject({ quiet: 4, kind: 'ok' });
  });

  it('suggests nothing on too little history', () => {
    expect(suggestDays({ '2026-11-02': 1, '2026-12-01': 1 }, OFF)).toBeNull();
    expect(suggestedWhy(null)).toMatch(/not enough history/);
  });
});

describe('slow', () => {
  const usual = weekdays('2026-07-01', '2026-12-18', 4);
  it('is under half of usual, on fewer days', () => {
    expect(math({ ...usual, '2026-12-22': 4, '2026-12-28': 3 })).toMatchObject({ kind: 'slow', lately: { days: 5, got: 7, usual: 20 } });
  });
  it('half or more is not slow', () => {
    expect(math({ ...usual, '2026-12-21': 4, '2026-12-22': 4, '2026-12-28': 2 }).kind).toBe('ok');
  });
  it('one old big batch does not make a steady client slow', () => {
    expect(math({ ...weekdays('2026-10-01', '2026-12-28', 1), '2026-11-04': 120 }).kind).toBe('ok');
  });
  it('a quiet week never lowers its own usual', () => {
    expect(math(usual).lately.usual).toBe(20);
  });
  it('a new client has no usual yet', () => {
    expect(math({ '2026-12-07': 9, '2026-12-08': 9, '2026-12-28': 1 })).toMatchObject({ is_new: true, kind: 'ok' });
  });
});

describe('one alert per client', () => {
  const none = { kind: 'none' as const, quiet: 5, last_day: '2026-12-18' };
  const handled = { kind: 'none' as const, status: 'handled' as const, last_day: '2026-12-18', check_again_on: '2027-01-05' };
  it('opens, closes, and stays handled until its day', () => {
    expect(alertStep(none, null, TODAY, false)).toBe('open');
    expect(alertStep({ ...none, kind: 'ok' }, { ...handled, status: 'open' }, TODAY, false)).toBe('close');
    expect(alertStep(none, handled, TODAY, false)).toBe('keep');
    expect(alertStep(none, handled, '2027-01-05', false)).toBe('reopen');
  });
  it('comes back early when a slow client stops, or a new silence starts', () => {
    expect(alertStep(none, { ...handled, kind: 'slow' }, TODAY, false)).toBe('reopen');
    expect(alertStep(none, { ...handled, last_day: '2026-12-01' }, TODAY, false)).toBe('reopen');
  });
  it('long stopped before anyone watched: listed apart until decided', () => {
    expect(alertStep({ ...none, quiet: 40 }, null, TODAY, false)).toBe('stopped');
    expect(alertStep({ ...none, quiet: 40 }, null, TODAY, true)).toBe('open');
  });
  it('the handle form', () => {
    expect(suggestedCheckAgain('positive', TODAY, new Set(['2027-01-01']))).toBe('2027-01-06');
    expect(handleProblem({ note: 'no', check_again_on: '2027-01-06' }, TODAY)).toBe('Write what they said');
    expect(handleProblem({ note: 'All good', check_again_on: TODAY }, TODAY)).toMatch(/after today/);
    expect(handleProblem({ note: 'All good', check_again_on: '2027-01-06' }, TODAY)).toBeNull();
  });
});

describe('the summary never has a figure of its own', () => {
  const m = math(weekdays('2026-07-01', '2026-12-18', 4));
  const facts = summaryFacts(m, { afms: [{ afm: 'Ana', recent: 9, last5: 0, locations: [] }], late_quotes: 1, escalations: 0 });
  const id = (x: string) => facts.find((f) => f.id === x)?.text;

  it('words the facts from the counts', () => {
    expect(id('quiet_now')).toBe('5 working days without a work order');
    expect(id('last_one')).toBe('their last work order came on Dec 18');
    expect(id('lately')).toBe('no work orders in the last 5 working days, when about 20 is usual');
    expect(id('afm_1')).toBe('Ana sent 9 in the last 30 days and none in the last 5 working days');
    expect(id('late_quotes')).toBe('1 late quote in the last 30 days');
    expect(id('escalations')).toBeUndefined();
  });
  it('takes a draft made of facts only', () => {
    const draft = 'they have gone {{quiet_now}}. For comparison, {{lately}}.';
    expect(summaryDraftProblem(draft, facts)).toBeNull();
    expect(fillSummary(draft, facts)).toBe('They have gone 5 working days without a work order. For comparison, no work orders in the last 5 working days, when about 20 is usual.');
  });
  it.each([
    ['They sent 9 work orders. {{quiet_now}}.', /figure/],
    ['They stopped five days ago: {{quiet_now}}.', /five/],
    ['Busy in October, now {{quiet_now}}.', /October/],
    ['They keep declining: {{quiet_now}}.', /declining/],
    ['Probably the season: {{quiet_now}}.', /Probably/],
    ['Call them. {{quiet_now}}.', /Call them/],
    ['{{made_up}}.', /no fact/],
    ['All is well.', /uses no fact/],
  ])('refuses %s', (draft, why) => expect(summaryDraftProblem(draft, facts)).toMatch(why));
  it('falls back to the facts alone', () => {
    expect(plainSummary(facts)).toMatch(/^5 working days without a work order\. Their last work order came on Dec 18\./);
  });
});

describe('gates', () => {
  const service = read('apps/api/src/services/clientAlerts.ts');
  const sql = read('packages/db/migrations/0276_client_alerts.sql');
  it('is in Roles, with its three switches, for ATL and above by default', () => {
    const node = buildPermissionTree([]).find((n) => n.key === 'client_alerts');
    expect(node?.children?.map((c) => c.key)).toEqual(['client_alerts/days', 'client_alerts/days_off', 'client_alerts/stopped']);
    expect(sql).toContain("WHERE code IN ('admin', 'tl', 'atl', 'am')");
  });
  it('counts Seamless work orders only', () => {
    expect(service).toMatch(/const COUNTED = `t\.deleted_at IS NULL AND t\.pm_schedule_id IS NULL AND upper\(btrim\(COALESCE\(t\.billing_entity, ''\)\)\) = '\$\{CLIENT_ALERTS_ENTITY\}'`/);
  });
  it('every exported act asks a permission, and one client is asked against what the person sees', () => {
    for (const [, name, body] of service.matchAll(/export async function (\w+)\([\s\S]*?\{\n([\s\S]*?)\n\}/g)) {
      if (name === 'sweepClientAlerts') continue;
      expect(body, name).toMatch(/requirePerm\(actor|visibleClient\(/);
    }
  });
  it('the history stops where OBI starts', () => {
    const days = [...read('packages/db/migrations/0277_client_alerts_history.sql').matchAll(/"(\d{4}-\d{2}-\d{2})":(\d+)/g)];
    expect(days.length).toBeGreaterThan(1000);
    expect(days.every((d) => d[1] <= '2026-11-29')).toBe(true);
    expect(days.reduce((n, d) => n + Number(d[2]), 0)).toBe(5462);
  });
  it('its notice has a name', () => expect(NOTICE_TYPES.client_alert).toBeDefined());
});
