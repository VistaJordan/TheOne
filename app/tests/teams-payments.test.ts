// 0275 (Elise, 2026-12-27) · payment requests read from the Teams group.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  INTEGRATION_BY_KEY,
  maskNumbers,
  notInCostYet,
  paidOutsideYoda,
  reactionMeaning,
  readTeamsPpr,
  referenceNumbers,
  teamsMessageText,
  teamsPaymentStatus,
  type TeamsPaymentRequest,
  type TeamsReaction,
} from '@theone/shared';

vi.mock('../apps/api/src/db', () => ({ query: vi.fn(), withTransaction: vi.fn(), exec: vi.fn(), getPool: () => { throw new Error('no database in tests'); }, closePool: vi.fn() }));
const { requestForPayment } = await import('../apps/api/src/services/teamsPayments');

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const ppr = (s: string) => {
  const r = readTeamsPpr(s);
  if (r.kind !== 'ppr') throw new Error(r.kind);
  return r.ppr;
};

describe('reading a message', () => {
  it('reads the line Yoda posts, without the phone or the bank numbers', () => {
    const r = ppr('PPR: Handy LLC (Ana Diaz) / (555) 555-0100 / ACH / ( Rout: 111111111 , Acct: 222222222 ) / 1139-123-Trulieve-J4 / $1500');
    expect(r).toEqual({ recipient: 'Handy LLC (Ana Diaz)', method: 'ach', purpose: 'J', amount: 1500, reference: '1139-123-Trulieve-J4', note: null });
    expect(JSON.stringify(r)).not.toMatch(/555|1111|2222/);
  });
  it('reads odd spacing, one decimal, thousands and a note after the amount', () => {
    expect(ppr('PPR: A / (555) 555-0100 / CREDIT / Pay Now / 374735334-CHEESECAKE FACTORY -A / $142.5').amount).toBe(142.5);
    expect(ppr('PPR: A / (555) 555-0100 / CREDIT / Pay Now / 1-Flynn-M / $2,500.00 // DPA signed')).toMatchObject({ amount: 2500, note: 'DPA signed', purpose: 'M' });
  });
  it('masks long numbers left in a note, and keeps dates', () => {
    expect(maskNumbers('acct 123456789')).toBe('acct •••');
    expect(maskNumbers('acct123456789')).toBe('acct•••');
    expect(maskNumbers('paid on WOT2237090')).toBe('paid on WOT2237090');
    expect(maskNumbers('call 555-555-0100 on 12/19/2026')).toBe('call ••• on 12/19/2026');
  });
  it('a refund or a $0 correction is not a request; a broken line is reported; the rest is ignored', () => {
    expect(readTeamsPpr('PPR: A / (555) 555-0100 / CREDIT / Pay Now / 1-Flynn-R / $-112.6 // Refund').kind).toBe('not_a_request');
    expect(readTeamsPpr('PPR: A / (555) 555-0100 / CREDIT / Pay Now / 1-Flynn-J / $0 // correction').kind).toBe('not_a_request');
    expect(readTeamsPpr('PPR: A / 1-Flynn-J').kind).toBe('unreadable');
    expect(readTeamsPpr('gtg').kind).toBe('other');
  });
  it('a reply never carries the request it quotes', () => {
    expect(teamsMessageText('<attachment id="1">PPR: A / b / ACH / x / 1-F-J / $5</attachment><p>gtg</p>')).toBe('gtg');
    expect(teamsMessageText('<p>PPR: A &amp; B&nbsp;/ <a href="https://x.y/z">Pay Now</a></p><p>x</p>')).toBe('PPR: A & B / Pay Now\nx');
  });
});

describe('where it stands', () => {
  const r = (type: string, min: number, userId = 'ap'): TeamsReaction => ({ type, at: new Date(Date.UTC(2026, 11, 27, 12, min)).toISOString(), userId });
  it('reads the reactions the team uses', () => {
    expect(['👍', '👍🏽', 'like'].map(reactionMeaning)).toEqual(['approved', 'approved', 'approved']);
    expect(['🛑', '✖️', '❌'].map(reactionMeaning)).toEqual(['refused', 'refused', 'refused']);
    expect(['🕛', '🕒', '⏳'].map(reactionMeaning)).toEqual(['pending', 'pending', 'pending']);
    expect(['❤️', '😂'].map(reactionMeaning)).toEqual([null, null]);
  });
  it('the last reaction decides, whatever order Teams lists them in', () => {
    expect(teamsPaymentStatus([], 'me', null)).toBe('requested');
    expect(teamsPaymentStatus([r('👍', 9), r('🕒', 2)], 'me', null)).toBe('approved');
    expect(teamsPaymentStatus([r('🕒', 1), r('🛑', 5)], 'me', null)).toBe('refused');
    expect(teamsPaymentStatus([r('👍', 1), r('❤️', 5)], 'me', null)).toBe('approved');
  });
  it('nobody approves their own request', () => {
    expect(teamsPaymentStatus([r('👍', 1, 'me')], 'me', null)).toBe('requested');
  });
  it('a note that says who paid it: outside Yoda, unless it was refused', () => {
    expect(paidOutsideYoda('CC on file - Paid by Joey')).toBe(true);
    expect(paidOutsideYoda('POP - Ordered by Yaren')).toBe(true);
    expect(paidOutsideYoda('Dont pay it paid on WOT1')).toBe(false);
    expect(teamsPaymentStatus([r('🕛', 1)], 'me', 'POP - Ordered by Yaren')).toBe('paid_outside');
    expect(teamsPaymentStatus([r('🛑', 1)], 'me', 'Paid by Joey')).toBe('refused');
  });
});

describe('its work order', () => {
  it('offers the longest number first', () => {
    expect(referenceNumbers('1139-123-Trulieve-J4')).toEqual(['1139-123-Trulieve', '1139-123']);
    expect(referenceNumbers('SUN-20586-620-SunHoldings-J')).toEqual(['SUN-20586-620-SunHoldings', 'SUN-20586-620']);
    expect(referenceNumbers('WOT2173286-7-Eleven-J')).toContain('WOT2173286');
    expect(referenceNumbers('374735334-CHEESECAKE FACTORY -A')).toContain('374735334');
    expect(referenceNumbers('Flynn-2916-064-Flynn-M')).toContain('Flynn-2916-064');
  });
  it('never a number cut short: that is another job', () => {
    expect(referenceNumbers('1139-123-Trulieve-J4')).not.toContain('1139');
    expect(referenceNumbers('SUN-20586-620-SunHoldings-J')).not.toContain('SUN-20586');
    expect(referenceNumbers('Flynn-J')).toEqual([]);
  });
});

describe('the payment it becomes', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 27, h));
  const open = (o: object) => ({ id: 'a', task_id: 't', purpose: 'J', amount: '400', posted_at: at(1), reference: '1-Sun-J', status: 'approved' as const, ...o });
  const paid = { id: 'p', task_id: 't', purpose: 'J', amount: '400.00', paid_at: at(5), reference: '1-Sun-J' };
  it('takes the same request, not another work order, amount or kind', () => {
    expect(requestForPayment(paid, [open({})])?.id).toBe('a');
    expect(requestForPayment(paid, [open({ task_id: 'other' })])).toBeNull();
    expect(requestForPayment({ ...paid, reference: null }, [open({ amount: '401' })])).toBeNull();
    expect(requestForPayment({ ...paid, reference: null }, [open({ purpose: 'A' })])).toBeNull();
    expect(requestForPayment(paid, [open({ posted_at: at(9) })])).toBeNull();
  });
  it('a refused one posted again: the second is the one that was paid', () => {
    expect(requestForPayment(paid, [open({ status: 'refused' }), open({ id: 'b', posted_at: at(2) })])?.id).toBe('b');
  });
  it('two on the job: the reference decides; two alike: the oldest', () => {
    expect(requestForPayment({ ...paid, reference: '1-Sun-J1' }, [open({}), open({ id: 'b', reference: '1-Sun-J1' })])?.id).toBe('b');
    expect(requestForPayment(paid, [open({ id: 'b', posted_at: at(2) }), open({})])?.id).toBe('a');
  });
  it('paid for another amount: still the same request when the reference says so', () => {
    expect(requestForPayment({ ...paid, amount: '380' }, [open({})])?.id).toBe('a');
  });
});

describe('not in the cost yet', () => {
  it('leaves out what was refused, paid through Yoda or already counted', () => {
    const row = (o: Partial<TeamsPaymentRequest>) => ({ amount: 100.1, status: 'requested', payment_request_id: null, in_cost: false, ...o }) as TeamsPaymentRequest;
    expect(notInCostYet([row({}), row({ status: 'paid_outside', amount: 758.8 }), row({ status: 'refused' }), row({ payment_request_id: 'x' }), row({ in_cost: true })])).toBe(858.9);
  });
});

describe('both lists on Finances draw them', () => {
  it('the payment form and the view-only list are handed the Teams requests', () => {
    expect(src('apps/web/src/pages/RequestPaymentPage.tsx')).toContain('teams={paymentsQuery.data?.teams}');
    expect(src('apps/web/src/pages/WorkOrderDetailPage.tsx')).toContain('teams={paymentsQuery.data?.teams}');
  });
});

describe('what it never does', () => {
  it('ships off, with its own switch', () => {
    expect(INTEGRATION_BY_KEY.teams_payments).toMatchObject({ default_on: false, built: true });
    expect(INTEGRATION_BY_KEY.teams_payments.part_of).toBeUndefined();
  });
  it('reads one chat, and writes nothing to Teams', () => {
    const lib = src('apps/api/src/lib/teamsRead.ts');
    expect(lib.match(/method: 'POST'/g)).toHaveLength(1); // the sign-in
    expect(lib).not.toMatch(/PATCH|DELETE|PUT|getAllMessages|\/users\//);
    expect(lib.match(/graph\.microsoft\.com\/v1\.0/g)).toHaveLength(1);
  });
  it('never touches the cost or the payment queue', () => {
    const svc = src('apps/api/src/services/teamsPayments.ts');
    expect(svc).not.toMatch(/(?:INSERT INTO|UPDATE) (?:payment_request|task)\b/);
    expect(svc).not.toMatch(/moneySync|dispatchAutomations|34\. Cost/);
  });
  it('rides the minute cron, and the ClickUp payment ties itself to the request', () => {
    expect(readFileSync(new URL('../apps/api/src/routes/webhooks.ts', import.meta.url), 'latin1')).toContain('runTeamsPayments()');
    expect(src('apps/api/src/services/clickupInbound.ts')).toContain('linkPaid(taskId)');
  });
});
