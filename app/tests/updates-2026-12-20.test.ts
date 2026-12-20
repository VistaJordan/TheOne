// Elise, 2026-12-20 · a manager's change to a dispatcher's quote tells the
// dispatcher; Fexa and Woven join the portals (migration 0247).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CICO_PORTAL_SUGGESTIONS,
  CLIENT_PORTAL_TYPES,
  NOTICE_KINDS_ALWAYS_SHOWN,
  NOTICE_TYPES,
  QUOTE_DECIDED_NOTICE_KIND,
  QUOTE_EDITED_NOTICE_KIND,
  quoteDecidedNoticeTitle,
  quoteEditedNoticeTitle,
} from '@theone/shared';

const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('quote edited by a manager', () => {
  it('is a listed notice kind the dispatcher always sees', () => {
    expect(NOTICE_TYPES[QUOTE_EDITED_NOTICE_KIND]?.group).toBe('work_orders');
    expect(NOTICE_KINDS_ALWAYS_SHOWN).toContain(QUOTE_EDITED_NOTICE_KIND);
  });

  it('names who changed it', () => {
    expect(quoteEditedNoticeTitle('WO-12', 'Jordan Brown')).toBe('Jordan Brown changed your quote on WO-12');
    expect(quoteEditedNoticeTitle('WO-12', null)).toBe('A manager changed your quote on WO-12');
  });

  it('is raised by updateQuote after the commit, only when the quote changed', () => {
    const src = read('apps/api/src/services/quotes.ts');
    const fn = src.slice(src.indexOf('export async function updateQuote'), src.indexOf('// ── Lifecycle'));
    expect(fn).toContain('changed = true;');
    expect(fn).toMatch(/\}\);\s*\n\s*\/\/ Elise, 2026-12-20[^\n]*\n\s*if \(changed\) await notifyQuoteEdited\(cur\.id, actor\);/);
  });

  it('skips a dispatcher editor and tells only dispatcher makers, once per half hour', () => {
    const src = read('apps/api/src/services/quoteEditNotices.ts');
    expect(src).toContain('if (isDispatcherRole(actor.role)) return;');
    expect(src).toContain('q.created_by, q.submitted_by');
    expect(src).toMatch(/isDispatcherRole\(m\.role\) && m\.id !== actor\.id/);
    expect(src).toContain('QUOTE_EDITED_NOTICE_WINDOW_MS');
    expect(src).toContain('?tab=quotes');
  });
});

describe('quote approved or rejected by a manager', () => {
  it('is a listed notice kind the dispatcher always sees', () => {
    expect(NOTICE_TYPES[QUOTE_DECIDED_NOTICE_KIND]).toEqual({ label: 'Decisions on your quotes', group: 'approvals' });
    expect(NOTICE_KINDS_ALWAYS_SHOWN).toContain(QUOTE_DECIDED_NOTICE_KIND);
  });

  it('says who decided and how', () => {
    expect(quoteDecidedNoticeTitle('WO-12', 'approved', 'Jordan')).toBe('Jordan approved your quote on WO-12');
    expect(quoteDecidedNoticeTitle('WO-12', 'rejected', '')).toBe('A manager rejected your quote on WO-12');
  });

  it('approve and reject read the makers before the transition and notify after', () => {
    const src = read('apps/api/src/services/quotes.ts');
    for (const [fn, end, decision] of [
      ['export async function approveQuote', 'async function afterOpsCheck', 'approved'],
      ['export async function rejectQuote', 'export async function unlockQuote', 'rejected'],
    ] as const) {
      const body = src.slice(src.indexOf(fn), src.indexOf(end));
      const makers = body.indexOf('const makers = await quoteDispatcherMakers(taskId);');
      const move = body.indexOf('await transition(');
      const told = body.indexOf(`await notifyQuoteDecided(taskId, makers, '${decision}'`);
      expect(makers).toBeGreaterThan(-1);
      expect(makers).toBeLessThan(move);
      expect(told).toBeGreaterThan(move);
    }
  });
});

describe('Fexa and Woven portals', () => {
  it('are on the client record, the check-in suggestions and the dropdown', () => {
    for (const p of ['Fexa', 'Woven']) {
      expect(CLIENT_PORTAL_TYPES).toContain(p);
      expect(CICO_PORTAL_SUGGESTIONS).toContain(p);
    }
    expect(CLIENT_PORTAL_TYPES[CLIENT_PORTAL_TYPES.length - 1]).toBe('Other');
    expect(read('packages/db/src/seed.ts')).toMatch(/key: 'Client Portal Type'.*'Fexa', 'Woven'/);
    const sql = read('packages/db/migrations/0247_portal_fexa_woven.sql');
    expect(sql).toContain("to_jsonb('Fexa'::text)");
    expect(sql).toContain("to_jsonb('Woven'::text)");
  });
});
