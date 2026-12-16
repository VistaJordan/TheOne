/** An NTE request a payment raised keeps its requester, reason and payment when
    a rule refreshes it (Elise, 2026-12-03). */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { COST_FIELD_KEY } from '@theone/shared';

const read = (p: string) => readFileSync(join(resolve(__dirname, '..'), p), 'utf8');

it('a rule refresh keeps the payment hold, and moves only its figures', () => {
  const src = read('apps/api/src/services/approvals.ts');
  expect(src).toContain("if (!input.preset && input.type === 'nte_override') {");
  expect(src).toContain('detail: { ...held, cost: projected, nte,');
});

it('a hold raised at Approve or Pay names the requester, and Approvals shows them', () => {
  const pay = read('apps/api/src/services/payments.ts');
  expect(pay.split('{ requested_by: row.requested_by_name }').length - 1).toBe(2);
  expect(read('apps/web/src/pages/ApprovalsPage.tsx')).toContain('taskRequester(row.data.item)');
});

it('a hold the NTE rule raised names who asked for the money (Elise, 2026-12-16)', () => {
  const sql = read('apps/api/src/lib/holdRequester.ts');
  // the hold's own name, then its payment or bill, then the change of Cost
  expect(sql.indexOf("detail->>'requested_by'")).toBeLessThan(sql.indexOf("detail->>'payment_request_id'"));
  expect(sql).toContain("detail->>'vendor_bill_id'");
  expect(sql).toContain("hc.after->>'via' = 'payment'");
  expect(sql).toContain(`hc.field = 'fields.${COST_FIELD_KEY}'`);
  // nobody asked in OBI: the dispatcher, labelled as such
  expect(read('apps/web/src/pages/ApprovalsPage.tsx')).toContain('<small className="apq-dispatcher">Dispatcher</small>');
  // the inbox and the Send reminder list read the same figure
  expect(read('apps/api/src/services/approvals.ts')).toContain("${holdRequesterSql('a')} AS requested_by_name");
  expect(read('apps/api/src/services/approvalReminders.ts')).toContain("COALESCE(${holdRequesterSql('a')}, p.display_name) AS who");
  expect(read('apps/web/src/pages/ApprovalsPage.tsx')).toContain('item.requested_by_name ?? (item.source ? null :');
});
