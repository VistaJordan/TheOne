/**
 * Import from ClickUp (Elise, 2026-12-02): on Incoming Work Orders, beside
 * Add work order, OP Admin / ATL / TL / AM / Admin / super admins type a work
 * order's number and Sync; it comes in with every mapped field, linked.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLICKUP_IMPORT_ROLES, mayImportFromClickUp } from '@theone/shared';
import { ourStatusName } from '../apps/api/src/services/clickupImport';

const root = resolve(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('who may import', () => {
  it('OP Admin, ATL, TL, AM, Admin and super admins only', () => {
    expect([...CLICKUP_IMPORT_ROLES]).toEqual(['oa', 'atl', 'tl', 'am', 'admin']);
    for (const r of CLICKUP_IMPORT_ROLES) expect(mayImportFromClickUp(r, false), r).toBe(true);
    for (const r of ['om', 'senior_om', 'om_probation', 'ar', 'ap', 'qc', 'sales', null]) {
      expect(mayImportFromClickUp(r, false), String(r)).toBe(false);
    }
    expect(mayImportFromClickUp('om', true)).toBe(true);
  });

  it('the API asks it, and the button is drawn only for them', () => {
    expect(read('apps/api/src/services/clickupImport.ts')).toContain(
      'if (!mayImportFromClickUp(actor.role, actor.isSuperAdmin)) throw forbidden(CLICKUP_IMPORT_FORBIDDEN_SENTENCE);',
    );
    const btn = read('apps/web/src/components/wo/list/ImportFromClickUpButton.tsx');
    expect(btn).toContain('mayImportFromClickUp(actingAs?.role ?? null, actingAs?.is_super_admin === true)');
    expect(btn).toContain('Import from ClickUp');
    expect(btn).toContain("{busy ? 'Syncing…' : 'Sync'}");
  });

  it('sits beside Add work order on both Incoming tabs', () => {
    for (const p of ['apps/web/src/pages/ApprovalsPage.tsx', 'apps/web/src/pages/IntakePage.tsx']) {
      expect(read(p), p).toMatch(/<AddWorkOrderButton \/>\s*<ImportFromClickUpButton \/>/);
    }
    expect(read('apps/api/src/routes/workOrders.ts')).toContain("app.post('/work-orders/import-clickup'");
  });
});

describe('the status follows ClickUp', () => {
  const ours = ['Open', 'Assessment Sched', 'Waiting for Quote', 'Approved', 'Done / Incurred', 'Cancelled / Postponed'];
  it('through the alias table, else the same name, else none', () => {
    expect(ourStatusName('assessment scheduled', ours)).toBe('Assessment Sched');
    expect(ourStatusName('!! approved', ours)).toBe('Approved');
    expect(ourStatusName('done/incurred', ours)).toBe('Done / Incurred');
    expect(ourStatusName('Waiting for Quote', ours)).toBe('Waiting for Quote');
    expect(ourStatusName('!! canceled/postponed', ours)).toBe('Cancelled / Postponed');
    expect(ourStatusName('something new', ours)).toBeNull();
    expect(ourStatusName(null, ours)).toBeNull();
  });
});

describe('read only against ClickUp, and never a second task', () => {
  const svc = read('apps/api/src/services/clickupImport.ts');
  it('reads ClickUp with GET calls only', () => {
    expect(svc).toMatch(/import \{ ClickUpError, clickUpToken, getTask, getTaskByCustomId \} from '\.\.\/lib\/clickupApi\.js';/);
    expect(svc).not.toMatch(/\b(createTask|updateTask|postTaskComment|uploadTaskAttachment|setCustomField|deleteTask)\b/);
  });

  it('refuses a task already in OBI (linked, by number, by Ecotrak ID, Trash included)', () => {
    expect(svc).toContain('WHERE l.clickup_task_id = $1');
    expect(svc).toContain("upper(t.wo_number) = 'ECO-' || $3");
    expect(svc).toContain('code: CLICKUP_IMPORT_CODES.already');
  });

  it('links the task held from the sync, then marks every value as already on ClickUp', () => {
    expect(svc).toContain('INSERT INTO clickup_link (task_id, clickup_task_id, clickup_url, clickup_custom_id, matched_existing, dirty, next_try_at)');
    expect(svc).toContain('SET pushed = $2::jsonb, baseline = $2::jsonb, dirty = false, next_try_at = NULL');
    // The fields come through the one-time fill's own checked path.
    expect(svc).toContain('await fillEmptyFromClickUp(id, task, actor.id, map, { extras })');
    expect(svc).toContain("source: CLICKUP_IMPORT_SOURCE");
  });
});
