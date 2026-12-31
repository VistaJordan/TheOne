/** Updates of 2026-12-11 (Elise): Drive viewer and Download all, unlabelled
    quote lines, the option's default scope, a done job keeps its status after
    an approved quote, one Cancelled status, notices by Client WO #, one rate
    change for Incurred and the proposed work, probation does not approve. */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  defaultScopeLines,
  isLabelledLineType,
  mayDownloadAllDrive,
  mayReviewPhotosByRole,
  noticeWithClientWo,
  quoteEventStatusName,
  scopeToPrint,
} from '@theone/shared';

const read = (p: string) => readFileSync(join(resolve(__dirname, '..'), p), 'utf8').replace(/\r\n/g, '\n');

describe('Drive tab', () => {
  it('approved photos open in a viewer that steps with the arrow keys', () => {
    const viewer = read('apps/web/src/components/wo/PhotoReviewViewer.tsx');
    expect(viewer).toContain('export function PhotoBrowseViewer');
    expect(viewer).toMatch(/ArrowRight[\s\S]*ArrowLeft/);
    const card = read('apps/web/src/components/wo/PhotosCard.tsx');
    expect(card).toContain('<PhotoBrowseViewer');
    expect(card).toContain('onOpen={onOpenPhoto}');
  });

  it('Download all is for OP Admin and up', () => {
    for (const r of ['oa', 'atl', 'tl', 'am', 'admin']) expect(mayDownloadAllDrive(r, false), r).toBe(true);
    for (const r of ['om', 'senior_om', 'om_probation', 'ar', 'qc']) expect(mayDownloadAllDrive(r, false), r).toBe(false);
    expect(mayDownloadAllDrive('om', true)).toBe(true);
    expect(read('apps/web/src/components/wo/PhotosCard.tsx')).toContain('Download all');
  });

  it('OM Under Probation never approves pictures; the dispatchers do', () => {
    expect(mayReviewPhotosByRole('om_probation', false)).toBe(false);
    expect(mayReviewPhotosByRole('om_probation', true)).toBe(true);
    for (const r of ['om', 'senior_om', 'oa', 'tl']) expect(mayReviewPhotosByRole(r, false), r).toBe(true);
    const api = read('apps/api/src/services/attachments.ts');
    expect(api).toContain('mayReviewPhotosByRole(p.role, p.isSuperAdmin)');
    expect(api).toContain('PHOTO_REVIEW_BLOCKED_MESSAGE');
    expect(read('packages/db/migrations/0235_probation_no_photo_review.sql')).toMatch(/"approve": false[\s\S]*om_probation/);
  });
});

describe('quotes', () => {
  it('only the five offered types are a label', () => {
    for (const t of ['labor', 'material', 'trip', 'fee', 'discount']) expect(isLabelledLineType(t), t).toBe(true);
    for (const t of ['', 'service', 'part', null]) expect(isLabelledLineType(t), String(t)).toBe(false);
    expect(read('apps/api/src/services/quotes.ts')).toMatch(/await assertTotalCost\(taskId, cur\.status\);\n  await assertLineTypesLabelled\(taskId\);/);
  });

  it('an option whose Required is to… holds only the defaults prints nothing', () => {
    expect(scopeToPrint(defaultScopeLines())).toEqual([]);
    expect(scopeToPrint(['Full inspection of the working area', 'Replace the compressor', 'Clean the working area'])).toHaveLength(3);
    expect(read('apps/api/src/services/quotes.ts')).not.toContain('pushScope(out, visibleScopeLines(');
    expect(read('apps/web/src/pages/QuotePrintPage.tsx')).toContain('scopeRowsForClient(section.scope_lines)');
  });

  it('a client approval never pulls a done job back to Approved', () => {
    for (const s of ['Done', 'BFI', 'Dispatcher Completed', 'Ops Completed']) {
      expect(quoteEventStatusName('client_approved', s), s).toBeNull();
    }
    expect(read('apps/api/src/services/clickupReopen.ts')).toContain('an approved quote leaves it there');
  });

  it('one rate change covers Incurred and the proposed work', () => {
    const svc = read('apps/api/src/services/quoteRateChange.ts');
    expect(svc).toContain("type = 'rate_change' AND status = 'open'");
    expect(svc).toContain('AND l.id <> $3::uuid AND l.line_type = $4');
    const btn = read('apps/web/src/components/quote/RateChangeButton.tsx');
    expect(btn).not.toContain("at.kind === 'incurred'");
  });
});

describe('one Cancelled status', () => {
  it('Cancelled is merged into Cancelled / Postponed', () => {
    const sql = read('packages/db/migrations/0234_merge_cancelled_status.sql');
    expect(sql).toContain("lower(btrim(s.name)) = 'cancelled / postponed'");
    expect(sql).toMatch(/DELETE FROM status s\n WHERE lower\(btrim\(s\.name\)\) = 'cancelled'/);
    expect(read('packages/db/src/seed.ts')).not.toContain("SELECT status_set_id, 'Cancelled',");
    expect(read('apps/api/src/lib/clickupValues.ts')).toContain("'canceled': 'Cancelled / Postponed'");
  });
});

describe('notifications name the work order by its task name', () => {
  it('our WO # becomes the Client WO #, as a whole token only', () => {
    expect(noticeWithClientWo('Jordan assigned you WO-12', 'WO-12', 'SUN-113-766')).toBe('Jordan assigned you SUN-113-766');
    expect(noticeWithClientWo('Quote due today on WO-12.', 'WO-12', 'X1')).toBe('Quote due today on X1.');
    expect(noticeWithClientWo('WO-123 is not WO-12', 'WO-12', 'X1')).toBe('WO-123 is not X1');
    expect(noticeWithClientWo('Assigned you WO-12', 'WO-12', null)).toBe('Assigned you WO-12');
    expect(noticeWithClientWo('Assigned you WO-12', 'WO-12', '  ')).toBe('Assigned you WO-12');
  });

  it('the inbox and the work order tab both use it', () => {
    const svc = read('apps/api/src/services/notices.ts');
    expect(svc).toContain('noticeWithClientWo(r.title, r.obi_wo, r.client_wo)');
    expect(svc).toContain('noticeWithClientWo(r.title, woNumber, clientWo)');
  });
});
