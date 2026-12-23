// Sync from ClickUp (Elise, 2026-12-03; `tests/clickup-sync-from.test.ts`). The
// button beside Import from ClickUp, for the same people: type a work order
// that is ALREADY in OBI and it takes what its ClickUp task holds now.
//
//   * READ ONLY against ClickUp, and nothing is sent back: every write is
//     logged `via: 'clickup'`, which the outbound sync takes as already there.
//   * ClickUp's value replaces OBI's when they differ; a field empty on ClickUp
//     is left as it is. Each value is checked like the field editor; a misfit
//     is left out and reported. Never taken: what the one-time fill never takes
//     (visit fields, computed ones, Parts Required…) and an NTE Ecotrak keeps.
//   * The SharePoint Link only fills an empty one. Cost and payments come by
//     "ClickUp → OBI"'s own writers, while that switch is on.
//   * The status follows ClickUp's, as a synced status does (no gates, no
//     request), unless OBI's already reads as that status there (Ops Completed
//     and Invoiced have none of their own on ClickUp).
//   * One work order only: several answering to the task, one linked to another
//     task, one in the Trash or outside the person's scope is refused.

import {
  CLICKUP_IMPORT_CODES,
  CLICKUP_IMPORT_FORBIDDEN_SENTENCE,
  SHAREPOINT_LINK_FIELD_KEY,
  clickUpLinkValue,
  isClickUpSharePointField,
  mayImportFromClickUp,
  normalizeWoNumber,
  type ClickUpImportCandidate,
  type ClickUpSyncResult,
} from '@theone/shared';
import { query } from '../db.js';
import { ApiError, conflict, forbidden } from '../errors.js';
import { matchName, statusSent, toCuStatus } from '../lib/clickupValues.js';
import type { ActingPrincipal } from './activity.js';
import { peopleMap } from './clickup.js';
import { fillEmptyFromClickUp, fillMap, markAlreadyOnClickUp } from './clickupFill.js';
import { assigneeFromClickUp, logLeftOut, readClickUpTask, workOrdersOf, type CuFullTask, type ObiMatch } from './clickupImport.js';
import { takeMoneyNow } from './clickupInbound.js';
import { moveStatus, obiStatusNameFor } from './clickupReopen.js';
import { assertTaskInScope } from './recordScope.js';

/** The ClickUp task a work order typed by its OBI or client number is linked to. */
async function linkedTaskFor(typed: string): Promise<string | null> {
  const r = await query<{ clickup_task_id: string }>(
    `SELECT DISTINCT l.clickup_task_id FROM task t JOIN clickup_link l ON l.task_id = t.id
      WHERE t.deleted_at IS NULL AND l.clickup_task_id IS NOT NULL
        AND (regexp_replace(regexp_replace(upper(t.wo_number), '[^A-Z0-9]', '', 'g'), '^WO', '') = $1
             OR lower(btrim(t.ext_name)) = lower($2)) LIMIT 2`,
    [normalizeWoNumber(typed), typed],
  );
  return r.rows.length === 1 ? r.rows[0].clickup_task_id : null;
}

/** The one live work order this task may update. Pure. */
export function pickWorkOrder(found: ObiMatch[], clickupTaskId: string, name: string): ObiMatch {
  const mine = found.filter((f) => !f.clickup_task_id || f.clickup_task_id === clickupTaskId);
  const live = mine.filter((f) => !f.trashed);
  if (live.length === 1) return live[0];
  if (live.length > 1) {
    throw conflict(`Several work orders in OBI answer to "${name}": ${live.map((f) => f.wo_number).join(', ')}. Nothing was changed.`);
  }
  if (mine.length > 0) throw conflict(`${mine[0].wo_number} is in the Trash. Restore it from Admin › Trash first.`);
  if (found.length > 0) throw conflict(`${found[0].wo_number} is linked to another ClickUp task, so nothing was changed.`);
  throw new ApiError('NOT_FOUND', `"${name}" is not in OBI yet. Use Import from ClickUp to bring it in.`, { code: CLICKUP_IMPORT_CODES.notInObi });
}

export async function syncFromClickUp(
  input: { name?: string | null; clickup_task_id?: string | null },
  actor: ActingPrincipal,
): Promise<ClickUpSyncResult | { candidates: ClickUpImportCandidate[] }> {
  if (!mayImportFromClickUp(actor.role, actor.isSuperAdmin)) throw forbidden(CLICKUP_IMPORT_FORBIDDEN_SENTENCE);
  const picked = input.clickup_task_id || (input.name ? await linkedTaskFor(input.name) : null);
  const read = await readClickUpTask({ name: input.name, clickup_task_id: picked });
  if ('candidates' in read) return read;
  const { task, cfg } = read;
  const wo = pickWorkOrder(await workOrdersOf(task), task.id, task.name || task.custom_id || task.id);
  await assertTaskInScope(wo.id, actor);

  const updated: string[] = [];
  const leftOut: string[] = [];

  // ── The mapped fields ─────────────────────────────────────────────────────
  // ClickUp's "35. WO Description" field before the task's own description.
  const map = [...(await fillMap(task, cfg))].sort((a, b) => Number(a.target === 'description') - Number(b.target === 'description'));
  const sp = (task.custom_fields ?? []).find((f) => isClickUpSharePointField(f.name));
  const extras = sp ? [{ jsonKey: SHAREPOINT_LINK_FIELD_KEY, label: 'SharePoint Link', raw: clickUpLinkValue(sp.value) }] : [];
  const fill = await fillEmptyFromClickUp(wo.id, task, actor.id, map, { extras, overwrite: true });
  updated.push(...(fill.labels ?? []));
  leftOut.push(...fill.skipped);
  if (fill.changes?.length) {
    try {
      const { dispatchAutomations } = await import('./automations.js');
      await dispatchAutomations({ taskId: wo.id, kind: 'changed', changes: fill.changes });
    } catch (e) {
      leftOut.push(`Rules: ${(e as Error).message}`.slice(0, 200));
    }
  }

  // ── The dispatcher ────────────────────────────────────────────────────────
  try {
    if (await takeAssignee(wo.id, task, actor.id)) {
      updated.push('Assignee');
      await markAlreadyOnClickUp(wo.id, new Set(['fields.Assignee']), map, (await peopleMap(cfg.cu_members ?? [])).idByName);
    }
  } catch (e) {
    leftOut.push(`Assignee: ${(e as Error).message}`.slice(0, 200));
  }

  // ── Cost and payments ─────────────────────────────────────────────────────
  try {
    const money = await takeMoneyNow(wo.id, task.id, task as Parameters<typeof takeMoneyNow>[2]);
    if (!money) leftOut.push('Cost and payments: "ClickUp → OBI" is off');
    else {
      if (money.cost) updated.push('Cost');
      if (money.payments) (money.filed ? updated : leftOut).push(`Payments: ${money.payments}`);
    }
  } catch (e) {
    leftOut.push(`Cost and payments: ${(e as Error).message}`.slice(0, 200));
  }

  // ── The status, last ──────────────────────────────────────────────────────
  const cuStatus = task.status?.status ?? null;
  const before = await currentStatus(wo.id);
  try {
    if (cuStatus && !statusInStep(before, cuStatus, cfg.cu_statuses.map((s) => s.status))) {
      const all = await query<{ id: string; name: string; status_group: string }>(
        `SELECT id::text AS id, name, status_group::text AS status_group FROM status`,
      );
      const target = all.rows.find((s) => s.name === obiStatusNameFor(cuStatus, all.rows.map((x) => x.name)));
      if (target) await moveStatus(wo.id, target, actor.id, null, false);
      else leftOut.push(`Status: OBI has none for ClickUp's "${cuStatus}"`);
    }
  } catch (e) {
    leftOut.push(`Status: ${(e as Error).message}`.slice(0, 200));
  }
  const after = await currentStatus(wo.id);
  await logLeftOut(wo.id, actor.id, 'sync', leftOut);

  return {
    wo_number: wo.wo_number,
    task_id: wo.id,
    updated,
    left_out: leftOut,
    clickup_status: cuStatus,
    status: after,
    status_changed: after !== before,
  };
}

/** OBI's status already reads as ClickUp's there, or has no ClickUp status of
    its own (Invoiced): nothing to move. Pure. */
export function statusInStep(ours: string, cuStatus: string, cuStatuses: string[]): boolean {
  if (!statusSent(ours)) return true;
  const there = toCuStatus(ours, cuStatuses);
  return there !== null && matchName(there) === matchName(cuStatus);
}

async function currentStatus(taskId: string): Promise<string> {
  const r = await query<{ name: string }>(`SELECT s.name FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1`, [taskId]);
  return r.rows[0]?.name ?? '';
}

/** ClickUp's dispatcher in the Assignee seat, when they are not there already. */
async function takeAssignee(taskId: string, task: CuFullTask, actorId: string): Promise<boolean> {
  const name = await assigneeFromClickUp(task);
  if (!name) return false;
  const r = await query<{ seat: string | null }>(`SELECT fields->>'Assignee' AS seat FROM task WHERE id = $1`, [taskId]);
  const held = (r.rows[0]?.seat ?? '').split(',').map((s) => s.trim().toLowerCase());
  if (held.includes(name.toLowerCase())) return false;
  const { updateWorkOrderFields } = await import('./woFieldValues.js');
  await updateWorkOrderFields(taskId, { 'fields.Assignee': name }, actorId);
  return true;
}
