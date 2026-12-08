/**
 * Sync from ClickUp (Elise, 2026-12-03): beside Import from ClickUp, a work
 * order already in OBI takes what its ClickUp task holds now.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sameFieldValue } from '../apps/api/src/services/clickupFill';
import { pickWorkOrder, statusInStep } from '../apps/api/src/services/clickupSync';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const wo = (id: string, over: Partial<Parameters<typeof pickWorkOrder>[0][number]> = {}) => ({
  id,
  wo_number: `WO-${id}`,
  trashed: false,
  clickup_task_id: null,
  ...over,
});

describe('which work order', () => {
  it('the one live match, linked to this task or to none', () => {
    expect(pickWorkOrder([wo('1')], 'cu', 'x').id).toBe('1');
    expect(pickWorkOrder([wo('1', { clickup_task_id: 'other' }), wo('2', { clickup_task_id: 'cu' })], 'cu', 'x').id).toBe('2');
    expect(pickWorkOrder([wo('1'), wo('2', { trashed: true })], 'cu', 'x').id).toBe('1');
  });
  it('refuses when unsure', () => {
    expect(() => pickWorkOrder([wo('1'), wo('2')], 'cu', 'x')).toThrow(/Several work orders/);
    expect(() => pickWorkOrder([wo('1', { trashed: true })], 'cu', 'x')).toThrow(/Trash/);
    expect(() => pickWorkOrder([wo('1', { clickup_task_id: 'other' })], 'cu', 'x')).toThrow(/another ClickUp task/);
    expect(() => pickWorkOrder([], 'cu', 'x')).toThrow(/not in OBI yet/);
  });
});

describe('what is taken', () => {
  it('only a real difference', () => {
    expect(sameFieldValue('Dallas ', 'dallas')).toBe(true);
    expect(sameFieldValue('983.37', 983.37)).toBe(true);
    expect(sameFieldValue(null, 'TX')).toBe(false);
    expect(sameFieldValue('a', 'b')).toBe(false);
  });
  it('the status moves only when ClickUp reads otherwise', () => {
    const cu = ['open', 'job scheduled', 'done/incurred', '!! ready to invoice'];
    expect(statusInStep('Done', 'done/incurred', cu)).toBe(true);
    expect(statusInStep('Ops Completed', 'done/incurred', cu)).toBe(true);
    expect(statusInStep('Invoiced', 'done/incurred', cu)).toBe(true);
    expect(statusInStep('Open', 'done/incurred', cu)).toBe(false);
  });
});

describe('who, and read only against ClickUp', () => {
  const svc = read('apps/api/src/services/clickupSync.ts');
  it('asks the import’s roles and the person’s scope before writing', () => {
    expect(svc).toContain('if (!mayImportFromClickUp(actor.role, actor.isSuperAdmin)) throw forbidden');
    expect(svc.indexOf('assertTaskInScope(wo.id, actor)')).toBeGreaterThan(0);
    expect(svc.indexOf('assertTaskInScope(wo.id, actor)')).toBeLessThan(svc.indexOf('overwrite: true'));
  });
  it('never writes to ClickUp', () => {
    expect(svc).not.toMatch(/\b(createTask|updateTask|postTaskComment|uploadTaskAttachment|setCustomField|deleteTask)\b/);
  });
  it('the button is beside Import from ClickUp', () => {
    expect(read('apps/web/src/components/wo/list/ImportFromClickUpButton.tsx')).toMatch(/Import from ClickUp\n\s*<\/button>\n\s*<button[^]*?Sync from ClickUp\n/);
  });
});
