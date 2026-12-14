// Elise, 2026-12-10: the imported Client Quote no longer counts as the quote.
// From 2026-12-01 a work order the CSV import created with its Client Quote
// field filled and no quote on the Quote tab passed every quote step of the
// status gates; WO-44576 reached Ops Completed on it with the client's
// approval still owed. Only No Charge waives the quote steps now.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const gates = readFileSync('apps/api/src/services/statusGates.ts', 'utf8').replace(/\r\n/g, '\n');
const detail = readFileSync('apps/api/src/services/workOrders.ts', 'utf8');
const page = readFileSync('apps/web/src/pages/WorkOrderDetailPage.tsx', 'utf8');
const shared = readFileSync('packages/shared/src/index.ts', 'utf8');

describe('imported Client Quote', () => {
  it('is no longer a waiver in the status gates', () => {
    expect(gates).not.toContain('importedClientQuoteTaskIds(');
    expect(gates).not.toContain("a.after ->> 'source' = 'import'");
    expect(gates).toMatch(/async function quoteWaivedTaskIds[\s\S]*?return noChargeTaskIds\(q, ids\);/);
    expect(gates).toContain('quoteSubmitted(row?.quote_status) || noCharge');
    expect(gates).toContain('quoteCorrected(row?.quote_status)) || noCharge');
  });

  it('the work order and the status menu no longer carry it', () => {
    expect(detail).not.toContain('imported_client_quote');
    expect(shared).not.toContain('imported_client_quote');
    expect(page).not.toContain('imported_client_quote');
    expect(page).toContain('const quoteWaived = noChargeTicked(wo.fields?.[NO_CHARGE_KEY]);');
  });
});
