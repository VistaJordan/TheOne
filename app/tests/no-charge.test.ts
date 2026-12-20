// "No Charge" (Elise, 2026-12-09, migration 0228): a checkbox on the Finances
// card. Ticked, we do not charge the client: no status waits for a quote, the
// quote reminders leave the work order alone, and the Client Quote field reads
// "No Charge", which the ClickUp sync carries to ClickUp.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CLIENT_QUOTE_KEY,
  FIELD_SECTIONS,
  NO_CHARGE_CLIENT_QUOTE,
  NO_CHARGE_KEY,
  noChargeClientQuote,
  noChargeTicked,
  opsGateMissing,
  quoteGateMissing,
} from '@theone/shared';

const r = (f: string) => readFileSync(f, 'utf8');

describe('the Client Quote a No Charge tick writes', () => {
  it('writes "No Charge" when ticked, over whatever was there', () => {
    expect(noChargeClientQuote({ before: null, after: true, clientQuote: null, setInSave: false })).toBe(NO_CHARGE_CLIENT_QUOTE);
    expect(noChargeClientQuote({ before: false, after: 'true', clientQuote: 'Quote for $500', setInSave: false })).toBe('No Charge');
  });

  it('writes nothing when it already reads No Charge, or the tick did not move', () => {
    expect(noChargeClientQuote({ before: null, after: true, clientQuote: 'No Charge', setInSave: false })).toBeUndefined();
    expect(noChargeClientQuote({ before: true, after: true, clientQuote: null, setInSave: false })).toBeUndefined();
    expect(noChargeClientQuote({ before: null, after: false, clientQuote: 'x', setInSave: false })).toBeUndefined();
  });

  it('empties the field on untick only while it still reads No Charge', () => {
    expect(noChargeClientQuote({ before: true, after: false, clientQuote: 'No Charge', setInSave: false })).toBeNull();
    expect(noChargeClientQuote({ before: true, after: null, clientQuote: 'Quote for $500', setInSave: false })).toBeUndefined();
  });

  it('leaves a Client Quote the same save sets', () => {
    expect(noChargeClientQuote({ before: null, after: true, clientQuote: null, setInSave: true })).toBeUndefined();
  });

  it('reads the tick as a checkbox', () => {
    expect(noChargeTicked(true)).toBe(true);
    expect(noChargeTicked('TRUE')).toBe(true);
    expect(noChargeTicked(false)).toBe(false);
    expect(noChargeTicked(null)).toBe(false);
  });
});

describe('No Charge waives the quote in every gate', () => {
  it('passes the quote steps when the caller counts the quote as there', () => {
    // What the API hands the pure gates for a No Charge work order.
    expect(quoteGateMissing({ quoteFilled: true, quoteSubmitted: true, approvedBeforePhotos: 1 })).toEqual([]);
    expect(
      opsGateMissing({
        visitComplete: true,
        quoteFilled: true,
        quoteSubmitted: true,
        quoteCorrected: true,
        clientApprovalOwed: false,
        paid: true,
        proof: { bfi: false, approvedKinds: ['after', 'signoff'] },
      }),
    ).toEqual([]);
  });

  it('is read by the API gates: Quote Ready, Ops Completed and the quote hold', () => {
    const gates = r('apps/api/src/services/statusGates.ts');
    expect(gates).toContain('export async function noChargeTaskIds');
    // quoteFilledTaskIds (data, the M3 hold) and the Quote Ready gate's "submitted".
    expect(gates).toMatch(/quoteFilledTaskIds[\s\S]*?const waived = await quoteWaivedTaskIds\(q, ids\);/);
    expect(gates).toMatch(/quoteGateMissingFor[\s\S]*?const waived = await quoteWaivedTaskIds\(q, ids\);/);
    // Ops Completed: submitted, corrected, and the client's approval not owed.
    expect(gates).toContain('quoteSubmitted: quoteSubmitted(row?.quote_status) || noCharge');
    expect(gates).toContain('quoteCorrected: (bfi ? quoteCorrectedForBfi(row?.quote_status) : quoteCorrected(row?.quote_status)) || noCharge');
    expect(gates).toContain('clientApprovalOwed: !noCharge && !bfi && quoteClientApprovalOwed(');
  });

  it('is shown to the status menu as a quote in hand', () => {
    const page = r('apps/web/src/pages/WorkOrderDetailPage.tsx');
    expect(page).toContain('noChargeTicked(wo.fields?.[NO_CHARGE_KEY])');
    expect(page).toContain("quoteStatus={quoteWaived ? 'sent'");
    expect(r('apps/web/src/components/wo/WoHeader.tsx')).toContain('f[NO_CHARGE_KEY] ?? null');
  });
});

describe('the Client Quote follows the tick, and nothing writes over it', () => {
  it('fills Client Quote in the field editor and bulk edit, logged via no_charge', () => {
    for (const file of ['apps/api/src/services/woFieldValues.ts', 'apps/api/src/services/woBulk.ts']) {
      const src = r(file);
      expect(src).toContain('noChargeClientQuote({');
      expect(src).toContain("chargeLog, 'no_charge')");
    }
  });

  it('is not one of the writes the ClickUp sync keeps to itself', () => {
    const vias = r('apps/api/src/lib/clickupValues.ts').match(/CLICKUP_BACKGROUND_VIAS[^=]*= new Set\(\[([^\]]*)\]/);
    expect(vias?.[1]).not.toContain('no_charge');
  });

  it('keeps "No Charge" through a send, a correction and Ops Completed', () => {
    expect(r('apps/api/src/services/quotes.ts')).toMatch(
      /async function setClientQuoteFromSend[\s\S]*?noChargeTaskIds\(\{ query \}, \[taskId\]\)\)\.has\(taskId\)\) return;/,
    );
  });

  it('owes no quote: no quote-due notice and no Late Quote', () => {
    expect(r('apps/api/src/services/notices.ts')).toMatch(/raiseQuoteDueNotifications[\s\S]*?NO_CHARGE_KEY\]/);
    expect(r('apps/api/src/services/lateQuote.ts')).toMatch(/\[\.\.\.QUOTE_ON_ITS_WAY_STATUSES\], NO_CHARGE_KEY\]/);
  });
});

describe('the field', () => {
  it('sits in the Finances section, beside No cost', () => {
    const finances = FIELD_SECTIONS.find((s) => s.slug === 'finances');
    expect(finances?.keys).toContain(`fields.${NO_CHARGE_KEY}`);
    expect(CLIENT_QUOTE_KEY).toBe('Client Quote');
  });

  it('is declared by migration 0228 and seed.ts alike, editable by the managers', () => {
    const mig = r('packages/db/migrations/0228_no_charge.sql');
    expect(mig).toContain("'No Charge', 'No charge', 'checkbox'");
    expect(mig).toContain("'work_orders/fields/finances/fields.No Charge'");
    expect(mig).toContain("code IN ('atl', 'tl', 'am', 'admin')");
    expect(r('packages/db/src/seed.ts')).toMatch(/key: 'No Charge',\s+label: 'No charge',\s+type: 'checkbox'/);
  });

  it('is drawn on the Finances card', () => {
    expect(r('apps/web/src/components/wo/MoneyCard.tsx')).toContain('fieldKey={`fields.${NO_CHARGE_KEY}`} label="No charge"');
  });
});
