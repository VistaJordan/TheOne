/* Elise, 2026-12-27 · the quote clock starts only at a check-out marked Quote
 * (services/quoteClock.ts): one clock for the Quote Due Date, the Quote due
 * notices, the automatic Late Quote and the Pulse's quote_owed. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { QUOTE_CLOCK_STOP_ACTIONS, QUOTE_ON_ITS_WAY_STATUSES } from '@theone/shared';
import { QUOTE_OWED_STATUS_SQL, quoteClockStartSql } from '../apps/api/src/services/quoteClock';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const svc = (f: string) => read(`apps/api/src/services/${f}`);

describe('the quote clock', () => {
  const sql = quoteClockStartSql('t.id');
  it('reads the latest check-out of any visit type, and only the outcome Quote', () => {
    expect(sql).toContain('ORDER BY v.checked_out_at DESC, v.seq DESC');
    expect(sql).toContain("WHERE qc.checkout_outcome = 'quote'");
    expect(sql).not.toMatch(/visit_type|status_changed/);
    // The outcome is judged on the latest check-out, not used to pick it.
    expect(sql.indexOf('LIMIT 1')).toBeLessThan(sql.indexOf("checkout_outcome = 'quote'"));
  });
  it('stops once the quote was submitted, corrected or sent since that visit', () => {
    for (const a of QUOTE_CLOCK_STOP_ACTIONS) expect(sql).toContain(`'${a}'`);
    for (const s of QUOTE_ON_ITS_WAY_STATUSES) expect(sql).toContain(`'${s}'`);
    expect(QUOTE_ON_ITS_WAY_STATUSES).not.toContain('client_approved');
    expect(sql).toContain('qa.created_at >= COALESCE(qc.checked_in_at, qc.checked_out_at)');
    expect(sql).toContain('qa.entity_id = (t.id)::text');
    expect(svc('quotes.ts')).toContain("if (to !== 'draft') {\n    await refreshQuoteDue(taskId, actor.id)");
  });
  it('Done owes no reminder; Waiting for Quote and Return Trip Needed may', () => {
    expect(QUOTE_OWED_STATUS_SQL).toContain("'Waiting for Quote'");
    expect(QUOTE_OWED_STATUS_SQL).toContain("'Return Trip Needed'");
    for (const s of ['Done', 'Quote Ready', 'Approved', 'Invoiced', 'Waiting for Parts']) {
      expect(QUOTE_OWED_STATUS_SQL).not.toContain(`'${s}'`);
    }
  });
  it('every reader uses it, none the time in the status', () => {
    for (const f of ['notices.ts', 'lateQuote.ts', 'noticeSettle.ts', 'obligations.ts']) {
      expect(svc(f), f).toContain('quoteClockStartSql(');
    }
    expect(svc('notices.ts')).not.toContain('STATUS_SINCE_SQL');
    expect(svc('lateQuote.ts')).not.toContain('STATUS_SINCE_SQL');
    expect(svc('visits.ts')).toContain('quoteDueFor(q, taskId)');
  });
});
