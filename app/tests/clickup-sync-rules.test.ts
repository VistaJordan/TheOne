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
  CLICKUP_TRASH_CANCEL_SINCE,
  CLICKUP_TRASH_COMMENT,
  CLICKUP_TRASH_STATUS_NAME,
  assigneeChange,
  backgroundSources,
  toCuStatus,
  trashCancelDue,
  emptiedByPeople,
  foregroundSources,
  sourcesOfAuditField,
} from '../apps/api/src/lib/clickupValues.js';
import { listIsLast } from '../apps/api/src/lib/clickupApi.js';
import { leaveAsItIs, wants, type ConfigRow, type Resolved, type TaskRow } from '../apps/api/src/services/clickup.js';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const svc = read('apps/api/src/services/clickup.ts');
const values = read('apps/api/src/lib/clickupValues.ts');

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
    const fn = svc.slice(svc.indexOf('async function findExisting'), svc.indexOf('interface RecentChange'));
    expect(fn).not.toContain('NOT EXISTS (SELECT 1 FROM clickup_link');
    expect(fn).toContain('AS holder');
    expect(fn).toContain('throw new CreateBlocked(');
    // No creation before the copy of ClickUp's tasks is current.
    expect(fn).toContain('if (!indexReady) throw new DedupeNotReady');
  });
  it('a blocked work order is not created, and nothing retries it on its own', () => {
    expect(svc).toContain('const refusal = await createRefusal(t, link);');
    expect(svc).toContain('if (refusal) throw new CreateBlocked(refusal);');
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

describe('rule 3 · the three layers found missing on 2026-12-01', () => {
  const api = read('apps/api/src/lib/clickupApi.ts');
  it('a short page of ClickUp tasks is not the last page', () => {
    // Launch day: page 53 came back with 99 tasks and the copy of the space stopped there.
    expect(listIsLast(99, false)).toBe(false);
    expect(listIsLast(97, undefined)).toBe(false);
    expect(listIsLast(100, false)).toBe(false);
    expect(listIsLast(0, false)).toBe(true);
    expect(listIsLast(12, true)).toBe(true);
    expect(api).not.toContain('tasks.length < 100');
  });
  it('the copy is read again from the start, its place saved page by page', () => {
    const sql = read('packages/db/migrations/0182_clickup_full_index.sql');
    expect(sql).toContain('index_complete = false, index_cursor_ms = 0, index_page = 0');
    const fn = svc.slice(svc.indexOf('async function refreshIndex'), svc.indexOf('async function findExisting'));
    expect(fn).toMatch(/page\+\+;\n\s+await query\(`UPDATE clickup_config SET index_page = \$1/);
    expect(fn).toContain('Date.now() - began < INDEX_TIME_BUDGET_MS');
  });
  it('ClickUp itself is asked for the task with our WO # before anything is created', () => {
    expect(api).toContain('custom_task_ids=true&team_id=');
    // ClickUp answers an unknown custom id with 401 OAUTH_027, a deleted one with 404: both mean "no task".
    expect(api).toContain("e.status === 404 || (e.status === 401 && e.code === CUSTOM_ID_UNKNOWN)");
    expect(api).toContain("export const CUSTOM_ID_UNKNOWN = 'OAUTH_027';");
    expect(svc).toContain('const existing = !id ? ((await findLive(t, cfg)) ?? (await findExisting(t))) : null;');
    const live = svc.slice(svc.indexOf('async function findLive'), svc.indexOf('async function createRefusal'));
    expect(live).toContain('throw new CreateBlocked(');
    expect(live).toContain('w.deleted_at IS NULL');
  });
  it('a work order from before the switch, and an Ecotrak one, are never created on their own', () => {
    const fn = svc.slice(svc.indexOf('async function createRefusal'), svc.indexOf('interface RecentChange'));
    expect(fn).toContain('if (link.legacy) {');
    expect(fn).toContain('FROM cmms_wo_link WHERE task_id = $1');
    expect(fn.indexOf('if (link.retry_create) return null;')).toBeGreaterThan(-1);
    // Retry is the only thing that sets it, and only for a work order with no task.
    expect(svc.match(/retry_create = /g)?.length).toBe(1);
    expect(svc).toContain('retry_create = (l.clickup_task_id IS NULL)');
  });
  it('a new work order waits two minutes before OBI makes its task', () => {
    expect(svc).toContain("process.env.CLICKUP_CREATE_WAIT_SECONDS ?? 120");
  });
});

describe('rule 4 · only what people do in OBI after the switch went on', () => {
  it('a task that already existed is linked with everything counted as there but the received time', () => {
    const link = svc.slice(svc.indexOf('const existing = !id ? ((await findLive(t, cfg))'), svc.indexOf('} else if (!id) {'));
    expect(link).toContain('if (!(link.legacy && link.baseline)) {');
    // …and a value the baseline could not hold never rides out with an unrelated edit.
    expect(svc).toContain('if (link.baseline && !createdNow) {');
    expect(link).toContain('for (const w of all) if (w.value !== undefined && !sentOnLink(w)) pushed[w.key] = wantSig(w);');
    expect(link).toContain('if (!live.some(sentOnLink)) return { errors: [], pushed, id, url };');
    expect(svc).not.toContain('every mapped value then goes to that task');
  });
  it('2026-12-08 · the received time goes when OBI links to an existing task', () => {
    expect(values).toContain("export const CLICKUP_SENT_ON_LINK_SOURCES: ReadonlySet<string> = new Set(['fields.Date-Time Received']);");
    // Sent in that same run: neither the baseline rule nor rule 4 takes it as already there.
    expect(svc).toContain('!(linkedNow && sentOnLink(w))) pushed[w.key] = wantSig(w);');
    expect(svc).toContain('if (!(linkedNow && sentOnLink(w)) && leaveAsItIs(w, changes)) pushed[w.key] = wantSig(w);');
    // An empty received time is never sent on link.
    expect(svc).toContain('&& w.value !== null && w.value !== undefined;');
  });
  it('2026-12-15 · an assignee goes on link when the ClickUp task has none', () => {
    const at = svc.indexOf('(Array.isArray(cu.assignees) && cu.assignees.length === 0) ||');
    expect(at).toBeGreaterThan(0);
    // ClickUp is read before the link is saved: a failed read links nothing.
    expect(at).toBeLessThan(svc.indexOf('SET clickup_task_id = $2, clickup_url = $3, matched_existing = true'));
    expect(svc).toContain("(assigneeOnLink && w.target === 'assignees')) && w.value !== null");
    // What is still to go is not recorded as sent before the update.
    expect(svc).toContain('for (const w of live) if (sentOnLink(w)) delete pushed[w.key];');
  });
  it("2026-12-15 · OBI's assignee replaces ClickUp's on work orders created from then on", () => {
    // Replacing: whoever else is on the task comes off, OBI's goes on.
    expect(assigneeChange([1], [], [2, 3])).toEqual({ add: [1], rem: [2, 3] });
    expect(assigneeChange([1], [2], [1, 4])).toEqual({ add: [], rem: [4] });
    // An older work order: only the people OBI sent before come off.
    expect(assigneeChange([1], [2], null)).toEqual({ add: [1], rem: [2] });
    expect(svc).toContain('created_at >= $2::timestamptz AS wins FROM task');
    expect(svc).toContain('(live.some(fullAssignee) && (await assigneeWins(t.id)))');
    // Nobody is taken off for a name ClickUp does not know, or for no name.
    expect(svc).toContain("w.target === 'assignees' && !w.error && Array.isArray(w.value) && w.value.length > 0;");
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
  it('a field missing from the baseline is still sent when OBI changed it since (170611, 2026-12-07)', () => {
    const fresh = foregroundSources([
      { field: 'fields.28. Sharepoint Link', via: 'sharepoint' },
      { field: 'fields.Trade', via: 'ecotrak' },
      { field: 'fields.Store', via: 'clickup' },
      { field: 'fields.Store', via: null },
    ]);
    expect([...fresh].sort()).toEqual(['fields.28. Sharepoint Link', 'fields.Store']);
    expect(foregroundSources([{ field: 'fields.28. Sharepoint Link', via: 'clickup' }]).size).toBe(0);
    expect(svc).toContain('await changedInObiSince(t.id, link.baseline_at)');
    expect(svc).toContain('if (!(w.key in pushed) && !(w.source && fresh.has(w.source)) && !(linkedNow && sentOnLink(w))) pushed[w.key] = wantSig(w);');
    expect(svc).toContain('AS baseline_at');
  });
  it('reads the audit field the way the sync names its sources', () => {
    expect(sourcesOfAuditField('status_id')).toEqual(['status']);
    expect(sourcesOfAuditField('fields.Due Date')).toEqual(['fields.Due Date']);
  });
  it('the update pass asks before it sends, for every task it did not just create', () => {
    expect(svc).toContain('const changes = await recentChanges(t.id, link.since);');
    expect(svc).toContain('COALESCE(l.synced_at, l.created_at) AS since');
  });
  it('turning the switch on still baselines every work order already here (0165)', () => {
    expect(svc).toContain("await baselineWorkOrders('all');");
  });
});

describe('rule 5 · ClickUp is emptied only when a person emptied the field in OBI', () => {
  const quote = { id: 'cf-q', name: 'Client Quote', type: 'text' } as unknown as ClickUpFieldDef;
  const qcfg = { ...cfg, cu_fields: [quote] } as ConfigRow;
  const want = (value: string | null) =>
    wants(task({ fields: { 'Client Quote': value } }), [row('fields.Client Quote', 'custom', 'cf-q')], qcfg, none)[0];
  const edit = (had: boolean, has: boolean, via: string | null = null) =>
    ({ action: 'field_updated', field: 'fields.Client Quote', via, had, has });
  const restored = { action: 'restored', field: null, via: null, had: false, has: false };

  it('an empty quote nobody emptied never clears ClickUp, restored from Trash or not', () => {
    expect(want(null).value).toBeNull();
    expect(leaveAsItIs(want(null), [])).toBe(true);
    expect(leaveAsItIs(want(null), [restored])).toBe(true);
  });
  it('a person deleting it in OBI does clear it', () => {
    expect(leaveAsItIs(want(null), [edit(true, false)])).toBe(false);
    expect(leaveAsItIs(want(null), [edit(true, false, 'bulk')])).toBe(false);
  });
  it('a sync, a rule, an import or a migration emptying it does not', () => {
    for (const via of ['ecotrak', 'clickup', 'migration', 'automation', 'import']) {
      expect(leaveAsItIs(want(null), [edit(true, false, via)])).toBe(true);
    }
    expect(emptiedByPeople([edit(true, false), edit(false, true)]).size).toBe(0);
  });
  it('a quote written in OBI is still sent, but a stale one back from the Trash is not', () => {
    expect(leaveAsItIs(want('Grand total $10'), [edit(false, true)])).toBe(false);
    expect(leaveAsItIs(want('Grand total $10'), [])).toBe(false);
    expect(leaveAsItIs(want('Grand total $10'), [restored])).toBe(true);
    expect(leaveAsItIs(want('Grand total $10'), [restored, edit(false, true)])).toBe(false);
  });
  it('an empty description is an emptying too', () => {
    const d = wants(task({ description: null }), [row('description', 'description')], cfg, none)[0];
    expect(leaveAsItIs(d, [])).toBe(true);
  });
});

describe('the ClickUp panel', () => {
  it('does not list what ClickUp refused for a work order that is in the Trash', () => {
    const fn = svc.slice(svc.indexOf('export async function clickUpOverview'), svc.indexOf('function needToken'));
    expect(fn).toContain('WHERE l.last_error IS NOT NULL AND t.deleted_at IS NULL');
    expect(fn).toContain('t.id = clickup_link.task_id AND t.deleted_at IS NULL)) AS failing');
  });
});

describe('a work order moved to the Trash cancels its ClickUp task (2026-12-10)', () => {
  const after = '2026-12-10T15:00:00.000Z';
  it('is due once per trashing, only for work orders trashed from the start date on', () => {
    expect(trashCancelDue(new Date(after), undefined)).toBe(true);
    expect(trashCancelDue(new Date(after), after)).toBe(false);
    expect(trashCancelDue(new Date('2026-12-11T09:00:00Z'), after)).toBe(true);
    expect(trashCancelDue(new Date('2026-12-09T20:29:27Z'), undefined)).toBe(false);
    expect(trashCancelDue(null, undefined)).toBe(false);
    expect(Date.parse(CLICKUP_TRASH_CANCEL_SINCE)).toBe(Date.parse('2026-12-10T12:00:00Z'));
  });
  it("uses ClickUp's cancelled status and the agreed comment", () => {
    expect(toCuStatus(CLICKUP_TRASH_STATUS_NAME, ['open', '!! canceled/postponed', 'canceled'])).toBe('!! canceled/postponed');
    expect(CLICKUP_TRASH_COMMENT).toBe('Moved to trash in OBI');
  });
  it('the run cancels, comments and remembers the trashing; a restore sends the status back', () => {
    const fn = svc.slice(svc.indexOf('async function cancelTrashedTask'), svc.indexOf('const CUSTOM_ID_READS_PER_RUN'));
    expect(fn).toContain('await updateTask(taskId, { status })');
    expect(fn).toContain('next.status = sig(status)');
    expect(fn).toContain('await postTaskComment(taskId, CLICKUP_TRASH_COMMENT)');
    expect(fn).toContain('__trashed');
    expect(svc).toContain('trashCancelDue(t.deleted_at, link.pushed?.__trashed)');
  });
});

describe('the ClickUp status always follows OBI (2026-12-14, 166548)', () => {
  const ccfg = { ...cfg, cu_statuses: [{ status: 'Open' }, { status: '!! canceled/postponed' }] } as unknown as ConfigRow;
  const cancelled = wants(task({ status_name: 'Cancelled / Postponed' }), [row('status', 'status')], ccfg, none)[0];
  it('a cancel is sent even when a cleanup or a sync touched the status after it', () => {
    expect(cancelled.target).toBe('status');
    expect(cancelled.value).toBe('!! canceled/postponed');
    for (const via of ['migration', 'ecotrak', 'clickup']) {
      expect(leaveAsItIs(cancelled, [
        { action: 'status_changed', field: 'status_id', via: null, had: true, has: true },
        { action: 'status_changed', field: 'status_id', via, had: true, has: true },
      ])).toBe(false);
    }
  });
});
