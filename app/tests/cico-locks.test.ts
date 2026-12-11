/** CICO locks for dispatchers, several technicians, Cancelled (Elise, 2026-12-03). */
import { describe, expect, it } from 'vitest';
import {
  APPROVAL_SECTIONS,
  allowedWoActions,
  approvalSectionOf,
  checkOutBlockedText,
  isCancelStatusName,
  jobCompletedText,
  mayTrashIncoming,
  visitLockedText,
  visitTechs,
  visitTypeLockedText,
} from '@theone/shared';
import { toCuStatus } from '../apps/api/src/lib/clickupValues';

const om = { role: 'om' };
const tl = { role: 'tl' };
const done = { status: 'checked_out', checkout_outcome: 'completed' as const };

describe('a dispatcher and an approved visit', () => {
  it('cannot check out what was never checked in', () => {
    expect(checkOutBlockedText(om, 'planned')).toMatch(/Check in first/);
    expect(checkOutBlockedText(om, 'checked_in')).toBeNull();
  });
  it('cannot change or delete an approved check-out', () => {
    expect(visitLockedText(om, done)).not.toBeNull();
    expect(visitLockedText(om, { status: 'checked_in' })).toBeNull();
  });
  it('cannot change the type once the visit is approved, or while it waits', () => {
    expect(visitTypeLockedText(om, { status: 'checked_in' })).not.toBeNull();
    expect(visitTypeLockedText(om, { status: 'planned', pending_request: {} })).not.toBeNull();
    expect(visitTypeLockedText(om, { status: 'planned', pending_request: null })).toBeNull();
  });
  it('cannot start again on a completed job until it is reopened', () => {
    expect(jobCompletedText(om, 'Done', [done])).not.toBeNull();
    expect(jobCompletedText(om, 'Open', [done])).toBeNull();
    expect(jobCompletedText(om, 'Done', [{ status: 'checked_out', checkout_outcome: 'quote' }])).toBeNull();
  });
  it('none of it holds a manager or a super admin', () => {
    for (const p of [tl, { role: 'om', isSuperAdmin: true }]) {
      expect(visitLockedText(p, done)).toBeNull();
      expect(visitTypeLockedText(p, done)).toBeNull();
      expect(checkOutBlockedText(p, 'planned')).toBeNull();
      expect(jobCompletedText(p, 'Done', [done])).toBeNull();
    }
  });
});

it('lists every technician of a visit, the first one first', () => {
  const v = { tech_name: 'Ana', tech_phone: '1', extra_techs: [{ name: 'Bo', phone: '2' }] };
  expect(visitTechs(v).map((t) => t.name)).toEqual(['Ana', 'Bo']);
});

it('Cancelled closes the work order and goes to ClickUp as canceled', () => {
  expect(isCancelStatusName('Cancelled')).toBe(true);
  expect(allowedWoActions('Cancelled', null)['quote.client_decide'].allowed).toBe(false);
  expect(allowedWoActions('Cancelled by store', null)['quote.client_decide'].allowed).toBe(true);
  const cu = ['!! canceled/postponed', 'canceled'];
  // 0234 (2026-12-11): Cancelled was merged into Cancelled / Postponed.
  expect(toCuStatus('Cancelled / Postponed', cu)).toBe('!! canceled/postponed');
});

it('a rate change has its own section in Approvals', () => {
  expect(approvalSectionOf('rate_change')).toBe('rates');
  expect(APPROVAL_SECTIONS.map((s) => s.key)).toContain('rates');
});

it('OP Admin and up clear Incoming, dispatchers do not', () => {
  for (const r of ['oa', 'atl', 'tl', 'am', 'admin']) expect(mayTrashIncoming(r, false)).toBe(true);
  expect(mayTrashIncoming('om', false)).toBe(false);
});
