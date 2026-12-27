/* Elise, 2026-12-27: the payment request form no longer asks Checking or
   Savings for ACH. The API still takes it, for a tab opened before. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { blankAddress, toPaymentAddress } from '../apps/web/src/components/payments/PaymentAddressFields';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

describe('ACH on the payment request form', () => {
  it('has no account type box', () => {
    const form = read('apps/web/src/components/payments/PaymentAddressFields.tsx');
    expect(form).not.toMatch(/account_type|Account type|Checking|Savings/);
    expect(form).toContain("field('bank_name', 'Bank'");
  });
  it('sends the bank, routing and account numbers only', () => {
    expect(toPaymentAddress('ach', { ...blankAddress, bank_name: 'Chase', routing_number: '021000021', account_number: '123456789' }))
      .toEqual({ method: 'ach', bank_name: 'Chase', routing_number: '021000021', account_number: '123456789' });
  });
  it('is still accepted from an older tab', () => {
    expect(read('apps/api/src/routes/payments.ts')).toContain("account_type: z.enum(['checking', 'savings']).nullable().optional()");
  });
});
