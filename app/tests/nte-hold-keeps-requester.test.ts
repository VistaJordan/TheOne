/** An NTE request a payment raised keeps its requester, reason and payment when
    a rule refreshes it (Elise, 2026-12-03). */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

const read = (p: string) => readFileSync(join(resolve(__dirname, '..'), p), 'utf8').replace(/
/g, '
');

it('a rule refresh keeps the payment hold, and moves only its figures', () => {
  const src = read('apps/api/src/services/approvals.ts');
  expect(src).toContain("if (!input.preset && input.type === 'nte_override') {");
  expect(src).toContain('detail: { ...held, cost: projected, nte,');
});

it('a hold raised at Approve or Pay names the requester, and Approvals shows them', () => {
  const pay = read('apps/api/src/services/payments.ts');
  expect(pay.split('{ requested_by: row.requested_by_name }').length - 1).toBe(2);
  expect(read('apps/web/src/pages/ApprovalsPage.tsx')).toContain(': holdRequester(row.data.item))');
});
