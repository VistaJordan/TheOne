// The four rules of the ClickUp sync (Elise, 2026-12-01, after the launch
// day): never the flag, never remove a due date, never a duplicate, and only
// what people do in OBI after the switch went on. Pure functions and
// source-text pins; no database, no network.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ClickUpFieldDef } from '@theone/shared';
import {
  CLICKUP_BACKGROUND_VIAS,
  CLICKUP_NEVER_CLEARED_SOURCES,
  CLICKUP_NEVER_CLEARED_TARGETS,
  CLICKUP_NEVER_SENT_TARGETS,
  backgroundSources,
  sourcesOfAuditField,
} from '../apps/api/src/lib/clickupValues.js';
import { wants, type ConfigRow, type Resolved, type TaskRow } from '../apps/api/src/services/clickup.js';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const svc = read('apps/api/src/services/clickup.ts');

const dueField = { id: 'cf-due', name: 'Due Date', type: 'date' } as unknown as ClickUpFieldDef;
const cfg = { cu_fields: [dueField], cu_statuses: [{ status: 'Open' }], cu_members: [] } as unknown as ConfigRow;
const row = (source: string, target: string, cu_field_id: string | null = null) =>
  ({ source, label: source, type: 'text', target, cu_field_id, automatic: true }) as unknown as Resolved;
const task = (over: Partial<TaskRow>): TaskRow => ({
  id: 't1', wo_number: 'WO-1', ext_name: '8093041', title: 'x', description: null, priority: 'urgent', fields: {}, status_name: 'Open', deleted_at: null, ...over,
});
const none = new Map<string, number>();

describe('rule 1 · the flag is never sent', () => {
  it('a priority mapped to the flag produces nothing, whatever OBI holds', () => {
    for (const p of ['urgent', 'high', 'normal', 'low', null]) {
      expect(wants(task({ priority: p }), [row('priority', 'priority')], cfg, none)).toEqual([]);
    }
    expect(CLICKUP_NEVER_SENT_TARGETS.has('priority')).toBe(true);
  });
  it('no request body carries a priority, on a create or an update', () => {
    expect(svc).not.toMatch(/body\.priority/);
    expect(svc).not.toContain('toCuPriority');
  });
});

describe('rule 2 · a due date is never removed', () => {
  it('an empty Due Date sends nothing to the native date', () => {
    expect(wants(task({ fields: {} }), [row('fields.Due Date', 'due_date')], cfg, none)).toEqual([]);
    expect(wants(task({ fields: { 'Due Date': '' } }), [row('fields.Due Date', 'start_date')], cfg, none)).toEqual([]);
  });
  it('an empty Due Date does not clear a custom "Due Date" field either', () => {
    expect(wants(task({ fields: {} }), [row('fields.Due Date', 'custom', 'cf-due')], cfg, none)).toEqual([]);
    expect(CLICKUP_NEVER_CLEARED_SOURCES.has('fields.Due Date')).toBe(true);
  });
  it('a real date is still sent', () => {
    const w = wants(task({ fields: { 'Due Date': '2026-12-05' } }), [row('fields.Due Date', 'due_date')], cfg, none);
    expect(w).toHaveLength(1);
    expect(w[0].target).toBe('due_date');
    expect(typeof w[0].value).toBe('number');
  });
  it('the update never writes an empty native date', () => {
    expect([...CLICKUP_NEVER_CLEARED_TARGETS].sort()).toEqual(['due_date', 'start_date']);
    expect(svc).toContain("w.target === 'due_date' && w.value !== null");
    expect(svc).toContain("w.target === 'start_date' && w.value !== null");
  });
});

describe('rule 3 · never a duplicate', () => {
  it('looks at every task that answers to the work order, held by another work order or not', () => {
    const fn = svc.slice(svc.indexOf('async function findExisting'), svc.indexOf('async function quietSources'));
    expect(fn).not.toContain('NOT EXISTS (SELECT 1 FROM clickup_link');
    expect(fn).toContain('AS holder');
    expect(fn).toContain('throw new CreateBlocked(');
    // No creation before the copy of ClickUp's tasks is current.
    expect(fn).toContain('if (!indexReady) throw new DedupeNotReady');
  });
  it('a blocked work order is not created, and nothing retries it on its own', () => {
    expect(svc).toContain('if (link.create_blocked) throw new CreateBlocked(link.create_blocked);');
    const handler = svc.slice(svc.indexOf('if (e instanceof CreateBlocked)'), svc.indexOf('if (e instanceof ClickUpRateLimited)'));
    expect(handler).toContain('dirty = false, create_blocked = $2');
  });
  it('a task deleted in ClickUp is not created again', () => {
    const gone = svc.slice(svc.indexOf('if (e instanceof TaskGone)'), svc.indexOf('if (e instanceof CreateBlocked)'));
    expect(gone).toContain('create_blocked = $2');
    expect(gone).toContain('dirty = false');
    expect(svc).not.toContain('it will be created again');
  });
  it('only Retry, a person\'s own click, lifts the block', () => {
    const retry = svc.slice(svc.indexOf('export async function retryClickUpTask'), svc.indexOf('export async function syncClickUpNow'));
    expect(retry).toContain('create_blocked = NULL');
    const baseline = svc.slice(svc.indexOf('export async function baselineWorkOrders'), svc.indexOf('async function markDirty'));
    expect(baseline).not.toContain('create_blocked');
  });
  it('0181 adds the column and blocks the launch-day duplicates that were deleted', () => {
    const sql = read('packages/db/migrations/0181_clickup_create_blocked.sql');
    expect(sql).toContain('ALTER TABLE clickup_link ADD COLUMN create_blocked text;');
    expect(sql.match(/'17tvd0th[0-9a-z]+'/g)?.length).toBe(86 * 2);
  });
});

describe('rule 4 · only what people do in OBI after the switch went on', () => {
  it('a task that already existed is linked with everything counted as there: nothing is written to it', () => {
    const link = svc.slice(svc.indexOf('const existing = !id ? await findExisting(t) : null;'), svc.indexOf('} else if (!id) {'));
    expect(link).toContain('if (!(link.legacy && link.baseline)) {');
    expect(link).toContain('for (const w of all) if (w.value !== undefined) pushed[w.key] = wantSig(w);');
    expect(link).toContain('return { errors: [], pushed, id, url };');
    expect(svc).not.toContain('every mapped value then goes to that task');
  });
  it('a change written by Ecotrak, the ClickUp read-back or a migration is never forwarded', () => {
    expect([...CLICKUP_BACKGROUND_VIAS].sort()).toEqual(['clickup', 'ecotrak', 'migration']);
    const quiet = backgroundSources([
      { field: 'status_id', via: 'ecotrak' },
      { field: 'fields.Trade', via: 'ecotrak' },
      { field: 'fields.35. WO Description', via: 'clickup' },
      { field: 'fields.Store', via: null },
      { field: 'fields.City', via: 'address' },
    ]);
    expect([...quiet].sort()).toEqual(['description', 'fields.35. WO Description', 'fields.Trade', 'status']);
  });
  it('a person\'s later change to the same field is sent; a sync\'s later change hides the person\'s', () => {
    expect(backgroundSources([{ field: 'status_id', via: 'ecotrak' }, { field: 'status_id', via: null }]).has('status')).toBe(false);
    expect(backgroundSources([{ field: 'status_id', via: 'approval_task' }, { field: 'status_id', via: 'ecotrak' }]).has('status')).toBe(true);
    expect(backgroundSources([{ field: null, via: 'ecotrak' }]).size).toBe(0);
  });
  it('reads the audit field the way the sync names its sources', () => {
    expect(sourcesOfAuditField('status_id')).toEqual(['status']);
    expect(sourcesOfAuditField('fields.Due Date')).toEqual(['fields.Due Date']);
  });
  it('the update pass asks before it sends, for every task it did not just create', () => {
    expect(svc).toContain('const quiet = await quietSources(t.id, link.since);');
    expect(svc).toContain('COALESCE(l.synced_at, l.created_at) AS since');
  });
  it('turning the switch on still baselines every work order already here (0165)', () => {
    expect(svc).toContain("await baselineWorkOrders('all');");
  });
});
