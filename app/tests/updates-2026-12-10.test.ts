import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  mayAddFromClient,
  numericInputValue,
  statusMoveNeedsReason,
  summaryLineLabel,
  twoDecimals,
} from '@theone/shared';

const src = (p: string) => readFileSync(p, 'utf8');

// Elise, 2026-12-10.
describe('a move into Invoiced Not Paid asks why', () => {
  it('names the status, case and spaces aside', () => {
    expect(statusMoveNeedsReason('Invoiced Not Paid')).toBe(true);
    expect(statusMoveNeedsReason(' invoiced not paid ')).toBe(true);
    expect(statusMoveNeedsReason('Invoiced')).toBe(false);
  });
  it('the API refuses it without a reason and keeps it on the audit row', () => {
    const route = src('apps/api/src/routes/workOrders.ts');
    expect(route).toContain('statusMoveNeedsReason(row.target)');
    expect(route).toContain('code: STATUS_REASON_CODE');
    expect(src('apps/api/src/services/workOrders.ts')).toContain('reason: reason.trim()');
  });
  it('the status menu opens the reason box; Logs prints it', () => {
    const menu = src('apps/web/src/components/StatusChangeMenu.tsx');
    expect(menu).toContain('statusMoveNeedsReason(s.name) && movesDirectly(s.name)');
    expect(menu).toContain('<StatusReasonDialog');
    expect(src('apps/web/src/components/wo/AuditTrail.tsx')).toContain('reasonNote(e.after)');
  });
});

describe('only a check-out marked Quote starts the quote clock', () => {
  it('the clock reads the outcome', () => {
    const v = src('apps/api/src/services/visits.ts');
    expect(v).toContain("v.checkout_outcome = 'quote'");
    expect(v).toContain('v.checkout_outcome IS NULL AND lower(btrim(v.visit_type)) = lower($2)');
  });
});

describe('an overtime labor line says OT in the summary', () => {
  it('adds OT after the hours', () => {
    expect(summaryLineLabel({ line_type: 'labor', description: 'Labor tech 1', qty: 1.5, ot: true })).toBe('1.5 labor hours tech 1 OT');
    expect(summaryLineLabel({ line_type: 'labor', description: 'Labor tech 1', qty: 1, ot: true })).toBe('Labor tech 1 OT');
    expect(summaryLineLabel({ line_type: 'labor', description: 'Labor tech 1', qty: 1.5, ot: false })).toBe('1.5 labor hours tech 1');
    expect(summaryLineLabel({ line_type: 'material', description: 'Fan', qty: 2, ot: true })).toBe('2 × Fan');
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
