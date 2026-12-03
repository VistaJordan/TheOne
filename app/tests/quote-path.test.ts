// How a quote is corrected: under the NTE, an increase on site, or above the
// NTE off site (Elise, 2026-12-03; 0197).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  approvedMovePlan,
  effectiveQuotePath,
  quoteClientApprovalOwed,
  quotePathFor,
  quoteStatusLabel,
  quoteSubmitLabelFor,
  technicianPaid,
} from '@theone/shared';

const src = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

describe('which path', () => {
  it('at or under the NTE, and an empty quote, never reach the client', () => {
    expect(quotePathFor(0, null, true)).toBe('unte');
    expect(quotePathFor(500, 500, true)).toBe('unte');
    expect(quotePathFor(500.01, 500, true)).toBe('ios');
    expect(quotePathFor(500.01, 500, false)).toBe('off_site');
    expect(quotePathFor(100, null, false)).toBe('off_site');
  });
  it('is live while a draft, kept once submitted', () => {
    expect(effectiveQuotePath('draft', 'ios', 'unte')).toBe('unte');
    expect(effectiveQuotePath('pending_correction', 'ios', 'off_site')).toBe('ios');
    expect(effectiveQuotePath('approved', 'unte', 'off_site')).toBe('off_site');
    expect(effectiveQuotePath('sent', null, 'off_site')).toBe('off_site');
  });
});

describe('what it reads', () => {
  it("uses Elise's names", () => {
    expect(quoteStatusLabel('pending_correction', 'unte')).toBe('Pending UNTE correction');
    expect(quoteStatusLabel('approved', 'unte')).toBe('UNTE corrected');
    expect(quoteStatusLabel('pending_correction', 'ios')).toBe('Pending IOS correction');
    expect(quoteStatusLabel('sent', 'ios')).toBe('Pending IOS approval');
    expect(quoteStatusLabel('pending_correction', 'off_site')).toBe('Pending quote correction');
    expect(quoteStatusLabel('approved', 'off_site')).toBe('Corrected, ready to send');
    expect(quoteStatusLabel('sent', 'off_site')).toBe('Waiting for approval');
    expect(quoteSubmitLabelFor('ios')).toBe('Request increase on site');
    expect(quoteSubmitLabelFor('unte')).toBe('Submit for correction');
  });
  it('Approvals has the three sections', () => {
    const page = src('apps/web/src/pages/ApprovalsPage.tsx');
    expect(page).toContain("quotes_unte: 'Job done / waiting for quote correction'");
    expect(page).toContain("quotes_ios: 'NTE increase'");
    expect(page).toContain("quotes_off_site: 'Waiting for approval'");
  });
});

describe('Ops Completed', () => {
  it('waits for the client above the NTE; a quote from before paths is not asked', () => {
    expect(quoteClientApprovalOwed('approved', 'off_site')).toBe(true);
    expect(quoteClientApprovalOwed('sent', 'ios')).toBe(true);
    expect(quoteClientApprovalOwed('client_approved', 'ios')).toBe(false);
    expect(quoteClientApprovalOwed('approved', 'unte')).toBe(false);
    expect(quoteClientApprovalOwed('sent', null)).toBe(false);
  });
  it('needs an approved J payment', () => {
    const none = { jobPayment: false, anyPayment: false, anyRequest: false, bfi: null, notFullyPaid: null, noCost: null, cost: null };
    expect(technicianPaid(none)).toBe(false);
    expect(technicianPaid({ ...none, jobPayment: true })).toBe(true);
    expect(technicianPaid({ ...none, anyPayment: true, anyRequest: true })).toBe(false);
    expect(technicianPaid({ ...none, anyPayment: true, anyRequest: true, bfi: true })).toBe(true);
    expect(technicianPaid({ ...none, notFullyPaid: true })).toBe(true);
    expect(technicianPaid({ ...none, noCost: true })).toBe(true);
    expect(technicianPaid({ ...none, noCost: true, anyRequest: true })).toBe(true);
    expect(technicianPaid({ ...none, noCost: false })).toBe(false);
    // Paid outside OBI: a cost, and no request here.
    expect(technicianPaid({ ...none, cost: '$1,250.00' })).toBe(true);
    expect(technicianPaid({ ...none, cost: '$1,250.00', anyRequest: true })).toBe(false);
  });
});

it('a corrected quote under the NTE does not hold a move to Approved', () => {
  const q = { status: 'approved', current_round: 1, sections: [] };
  expect(approvedMovePlan({ ...q, correction_path: 'unte' })).toEqual({ kind: 'move' });
  expect(approvedMovePlan({ ...q, correction_path: 'off_site' })).toEqual({ kind: 'not_sent', status: 'approved' });
});
