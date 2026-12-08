/** Fixes of 2026-12-03 (Elise): notifications, copy, search, quote cost. */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WO_SCOPE_PERM_KEY, woScopeEntityPermKey } from '@theone/shared';
import { assignedToSql, seesAllNotices, seesWholeScope } from '../apps/api/src/services/woScope';
import { totalCostMissing, type DraftQuote } from '../apps/web/src/lib/quoteDraft';
import { copyTextOf } from '../apps/web/src/components/wo/fieldEdit';

const read = (p: string) => readFileSync(join(resolve(__dirname, '..'), p), 'utf8');

describe('an ATL, TL or AM is notified about their own jobs only', () => {
  const actor = (role: string, extra: object = {}) =>
    ({
      id: 'a', name: 'Ashley', role, isSuperAdmin: false,
      perms: { role: { work_orders: { view: true }, [WO_SCOPE_PERM_KEY]: { view: false, approve: true }, [woScopeEntityPermKey('SFM')]: { view: true } }, overrides: {} },
      ...extra,
    }) as never;

  it('By entity no longer widens their notifications, only their lists', () => {
    for (const r of ['atl', 'tl', 'am']) {
      expect(seesWholeScope(actor(r)), r).toBe(true);
      expect(seesAllNotices(actor(r)), r).toBe(false);
      expect(seesAllNotices(actor(r, { afterHoursWide: true })), r).toBe(true);
    }
    expect(seesAllNotices(actor('oa'))).toBe(true);
  });

  it('the quote reminder asks the Assignee seat alone', () => {
    const sql = assignedToSql('$1', 't', ['Assignee']);
    expect(sql).toContain("ARRAY['Assignee']::text[]");
    expect(sql).not.toContain("'TL'");
  });
});

describe('the Total Cost is required before a quote is submitted', () => {
  const d = (x: Partial<DraftQuote>) => ({ is_cost_tbd: false, total_cost: '', ...x }) as DraftQuote;
  it('a figure or TBD counts; blank and text do not', () => {
    expect(totalCostMissing(d({ total_cost: '250' }))).toBe(false);
    expect(totalCostMissing(d({ total_cost: '0' }))).toBe(false);
    expect(totalCostMissing(d({}))).toBe(true);
    expect(totalCostMissing(d({ total_cost: 'abc' }))).toBe(true);
    expect(totalCostMissing(d({ total_cost: '250', is_cost_tbd: true }))).toBe(false);
    expect(totalCostMissing(d({ is_cost_tbd: true }))).toBe(false);
  });
  it('the API asks on Submit and on Approve / Send', () => {
    expect(read('apps/api/src/services/quotes.ts').match(/await assertTotalCost\(/g)).toHaveLength(2);
  });
});

describe('copying a field', () => {
  const f = (type: string) => ({ key: 'fields.X', label: 'X', type }) as never;
  it('copies the value as read, dates in full, nothing for an empty one', () => {
    expect(copyTextOf(f('text'), 'Main St')).toBe('Main St');
    expect(copyTextOf(f('money'), '1250.5')).toBe('$1,250.50');
    expect(copyTextOf(f('date'), '2026-12-03')).toBe('2026-12-03');
    expect(copyTextOf(f('datetime'), '2026-12-03T14:30')).toBe('2026-12-03 14:30');
    expect(copyTextOf(f('text'), '')).toBe('');
    expect(copyTextOf(f('text'), null)).toBe('');
    expect(copyTextOf(f('boolean'), 'true')).toBe('');
  });
});

it('the list shows the first 3 lines of Last Update', () => {
  expect(read('apps/web/src/styles/wo-list.css')).toMatch(/\.cell-text\.is-lines \{[^}]*-webkit-line-clamp: 3/);
});
