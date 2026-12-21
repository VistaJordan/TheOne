/*
 * An NTE increase asked from site always carries the estimated cost
 * (Elise, 2026-11-25, migration 0163). Source pins; the suite opens no database.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NTE_INCREASE_ESTIMATE_MESSAGE } from '../packages/shared/src/woRecord';

const APP = resolve(__dirname, '..');
const read = (...p: string[]) => readFileSync(join(APP, ...p), 'utf8');

describe('NTE increase requests carry the estimated cost', () => {
  it('0163 adds the column without its own transaction', () => {
    const sql = read('packages', 'db', 'migrations', '0163_nte_request_estimated_cost.sql');
    expect(sql).toMatch(/ALTER TABLE wo_nte_request\s+ADD COLUMN IF NOT EXISTS estimated_cost numeric\(12,2\)/);
    expect(sql).not.toMatch(/^\s*(BEGIN|COMMIT)\b/im);
  });

  it('the API refuses a request without it and stores it', () => {
    const svc = read('apps', 'api', 'src', 'services', 'woRecord.ts');
    expect(svc).toContain('throw badRequest(NTE_INCREASE_ESTIMATE_MESSAGE, { field: \'estimated_cost\' })');
    expect(svc).toMatch(/INSERT INTO wo_nte_request \(task_id, current_nte, requested_nte, estimated_cost, reason, requested_by\)/);
    expect(svc).toContain('r.estimated_cost::text AS estimated_cost');
    const route = read('apps', 'api', 'src', 'routes', 'woRecord.ts');
    expect(route).toContain('estimated_cost: z.number().min(0.01).max(MONEY_MAX).transform(round2).optional()');
    expect(NTE_INCREASE_ESTIMATE_MESSAGE).toMatch(/estimated cost/);
  });

  it('the form asks for it and the manager sees it', () => {
    const btn = read('apps', 'web', 'src', 'components', 'quote', 'NteIncreaseButton.tsx');
    expect(btn).toContain('Estimated cost <span className="req"');
    expect(btn).toMatch(/const valid = [^;]*estimateOk/);
    expect(btn).toContain('requestNteIncrease(woNumber, Number(amount), Number(estimate), reason.trim())');
    const panel = read('apps', 'web', 'src', 'components', 'approvals', 'NteRequestsPanel.tsx');
    expect(panel).toContain('<th className="num">Estimated cost</th>');
    expect(panel).toContain('{money(r.estimated_cost)}');
  });
});
