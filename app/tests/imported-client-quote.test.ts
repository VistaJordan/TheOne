// The ClickUp import's Client Quote counts as the quote in the status gates
// (Elise, 2026-12-01): imported work orders whose Client Quote field holds
// the text sent to the client and that have no quote on the Quote tab.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const gates = readFileSync('apps/api/src/services/statusGates.ts', 'utf8').replace(/\r\n/g, '\n');
const detail = readFileSync('apps/api/src/services/workOrders.ts', 'utf8');
const page = readFileSync('apps/web/src/pages/WorkOrderDetailPage.tsx', 'utf8');

describe('imported Client Quote', () => {
  it('is only an imported work order with the field filled and no quote on the Quote tab', () => {
    expect(gates).toContain("IMPORTED_CLIENT_QUOTE_KEY = 'Client Quote'");
    expect(gates).toContain('NOT EXISTS (SELECT 1 FROM quote q WHERE q.task_id = t.id)');
    expect(gates).toContain("a.action = 'created' AND a.after ->> 'source' = 'import'");
    expect(gates).toContain("btrim(COALESCE(t.fields ->> $2, '')) <> ''");
  });

  it('counts as a quote with data (Quote Ready, Done) and as submitted (Quote Ready)', () => {
    expect(gates).toContain('return new Set([...imported, ...res.rows.map((r) => r.task_id)]);');
    expect(gates).toContain('quoteSubmitted(r.quote_status) || imported.has(r.task_id)');
  });

  it('the work order says so and the status menu hints follow', () => {
    expect(detail).toContain('imported_client_quote: (await importedClientQuoteTaskIds(');
    // 0228: the imported quote and No Charge share one flag (quoteWaived).
    expect(page).toContain('const quoteWaived = Boolean(wo.imported_client_quote)');
    expect(page).toContain('quoteFilled={quoteWaived ? true');
    expect(page).toContain("quoteStatus={quoteWaived ? 'sent'");
  });
});
