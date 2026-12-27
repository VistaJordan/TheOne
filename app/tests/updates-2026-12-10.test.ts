import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  mayAddFromClient,
  notFullyPaidProblem,
  numericInputValue,
  summaryLineLabel,
  twoDecimals,
} from '@theone/shared';

const src = (p: string) => readFileSync(p, 'utf8');

// Elise, 2026-12-10.
// 2026-12-27 (Elise): the reason belongs to the Not Fully Paid tick alone.
describe('a move into Invoiced Not Paid asks for nothing', () => {
  it('neither the API nor the status menu asks for a reason', () => {
    expect(src('apps/api/src/routes/workOrders.ts')).not.toContain('STATUS_REASON');
    expect(src('apps/web/src/components/StatusChangeMenu.tsx')).not.toContain('StatusReasonDialog');
    expect(existsSync('apps/web/src/components/StatusReasonDialog.tsx')).toBe(false);
  });
  it('Logs still prints the reasons already given', () => {
    expect(src('apps/web/src/components/wo/AuditTrail.tsx')).toContain('reasonNote(e.after)');
  });
  it('Not Fully Paid still needs the Invoices Not Paid Comment', () => {
    expect(notFullyPaidProblem({ '1. Not Fully Paid': true }, ['1. Not Fully Paid'])).toContain('Invoices Not Paid Comment');
    expect(notFullyPaidProblem({ '1. Not Fully Paid': true, 'Invoices Not Paid Comment': 'waiting for the invoice' }, ['1. Not Fully Paid'])).toBeNull();
  });
});

describe('only a check-out marked Quote starts the quote clock', () => {
  it('the clock reads the outcome', () => {
    // 2026-12-27: the whole rule is in quoteClock.ts (tests/quote-clock.test.ts).
    expect(src('apps/api/src/services/visits.ts')).toContain('[QUOTE_DUE_KEY]: await quoteDueFor(q, taskId)');
    expect(src('apps/api/src/services/quoteClock.ts')).toContain("qc.checkout_outcome = 'quote'");
  });
});

describe('an overtime labor line says OT in the summary', () => {
  it('adds OT after the hours', () => {
    expect(summaryLineLabel({ line_type: 'labor', description: 'Labor tech 1', qty: 1.5, ot: true })).toBe('1.5 labor hours tech 1 OT');
    expect(summaryLineLabel({ line_type: 'labor', description: 'Labor tech 1', qty: 1, ot: true })).toBe('Labor tech 1 OT');
    expect(summaryLineLabel({ line_type: 'labor', description: 'Labor tech 1', qty: 1.5, ot: false })).toBe('1.5 labor hours tech 1');
    expect(summaryLineLabel({ line_type: 'material', description: 'Fan', qty: 2, ot: true })).toBe('QTY 2 - Fan');
  });
});

describe('Quote Ready is listed under Pending', () => {
  it('the migration and the seed agree', () => {
    expect(src('packages/db/migrations/0231_quote_ready_pending.sql')).toContain("UPDATE status SET status_group = 'pending' WHERE name = 'Quote Ready'");
    expect(src('packages/db/src/seed.ts')).toContain("'Waiting for Parts', 'Quote Ready']");
  });
});

describe('dispatchers do not add From client files', () => {
  it('the rule', () => {
    expect(mayAddFromClient('om', false)).toBe(false);
    expect(mayAddFromClient('senior_om', false)).toBe(false);
    expect(mayAddFromClient('om_probation', false)).toBe(false);
    expect(mayAddFromClient('om', true)).toBe(true);
    expect(mayAddFromClient('tl', false)).toBe(true);
  });
  it('the API asks on upload and on approval; the Drive tab hides it', () => {
    const a = src('apps/api/src/services/attachments.ts');
    expect(a).toContain('if (fromClient && !mayAddFromClient(actor.role, actor.isSuperAdmin))');
    expect(a).toContain("kind === 'client' && row.kind !== 'client' && !mayAddFromClient");
    expect(src('apps/web/src/components/wo/PhotosCard.tsx')).toContain('{canFromClient && <button');
  });
});

describe('pictures and files on a draft', () => {
  it('a table, routes, and Submit files them as From client', () => {
    expect(src('packages/db/migrations/0232_intake_draft_files.sql')).toContain('CREATE TABLE IF NOT EXISTS intake_draft_file');
    const r = src('apps/api/src/routes/intake.ts');
    expect(r).toContain("'/intake/drafts/:id/files/upload-start'");
    expect(r).toContain("app.delete('/intake/drafts/:id/files/:fileId'");
    expect(src('apps/api/src/services/intakeFiles.ts')).toContain("kind: 'client',");
    expect(readFileSync('apps/api/src/services/intake.ts', 'latin1')).toContain('fileDraftFilesOnTask(id, taskId, woNumber, actor.id)');
    expect(src('apps/web/src/pages/IntakePage.tsx')).toContain('<DraftFiles draftId={id}');
  });
});

describe('figures keep two decimals', () => {
  it('every box', () => {
    expect(numericInputValue('1.23456')).toBe('1.23');
    expect(numericInputValue('-3.14159', { allowNegative: true })).toBe('-3.14');
  });
  it('the API rounds a number field', () => {
    expect(twoDecimals(1.005)).toBe(1.01);
    expect(twoDecimals(2.3333)).toBe(2.33);
    expect(src('apps/api/src/services/woFieldValues.ts')).toContain('return twoDecimals(n);');
  });
});

describe('back to the list where it was left', () => {
  it('the page and the scroll are kept', () => {
    const page = src('apps/web/src/pages/WorkOrdersPage.tsx');
    expect(page).toContain('useListPosition(positionKey, cardRef');
    expect(page).toContain('useState(savedPosition?.offset ?? 0)');
  });
});
