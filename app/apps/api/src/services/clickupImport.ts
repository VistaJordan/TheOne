// Import from ClickUp (Elise, 2026-12-02; shared `clickupImport.ts`,
// `tests/clickup-import.test.ts`). On Incoming Work Orders, beside Add work
// order, the OP Admin, ATL, TL, AM, Admin and super admins type a work
// order's number as ClickUp has it and click Sync; the work order comes into
// OBI with every field the sync maps to ClickUp.
//
//   * Found: ClickUp itself by Task Custom ID ("WO-41017"), and OBI's copy of
//     the space (`clickup_recent_task`) by task name (= the client's WO #) or
//     custom id. Several tasks answering = the page lists them to pick one.
//     READ ONLY against ClickUp: GET calls only.
//   * Refused when the task is already in OBI: linked to a work order, or a
//     work order (Trash included) whose WO # or Client WO # is the task's
//     custom id / name, or whose number is the task's Ecotrak ID.
//   * WO # = the task's custom id (as the ClickUp CSV import numbered them),
//     else its name; Client WO # = the name. The status follows ClickUp's
//     (`CLICKUP_STATUS_ALIASES`, else the same name), else Open.
//   * Every mapped field is filled by `fillEmptyFromClickUp` — the one-time
//     fill's own rules (each value checked like the field editor, a misfit
//     left out and reported, logged `via: 'clickup'`), plus the SharePoint
//     Link. AM / TL / ATL, the portal type and Date Created as Add work order
//     fills them. ClickUp's assignee becomes the Assignee when they are an
//     active dispatcher in OBI, through `updateWorkOrderFields` as the person
//     importing (notices, sign-off sheet, gates as any assignment).
//   * Then the work order is linked to its task with everything marked as
//     already on ClickUp, so the outbound sync sends nothing back and never
//     creates a second task. The link is held (next_try_at) while the import
//     runs so the sync cannot read it half-filled.

import {
  CLICKUP_IMPORT_CODES,
  CLICKUP_IMPORT_FORBIDDEN_SENTENCE,
  CLICKUP_IMPORT_SOURCE,
  SHAREPOINT_LINK_FIELD_KEY,
  clickUpLinkValue,
  isClickUpSharePointField,
  isDispatcherRole,
  mayImportFromClickUp,
  normalizeWoNumber,
  type ClickUpImportCandidate,
  type ClickUpImportResult,
} from '@theone/shared';
import { query, withTransaction } from '../db.js';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors.js';
import { ClickUpError, clickUpToken, getTask, getTaskByCustomId } from '../lib/clickupApi.js';
import { CLICKUP_STATUS_ALIASES, accountForClickUpPerson, idKey, matchName, type CuTaskField } from '../lib/clickupValues.js';
import type { ActingPrincipal } from './activity.js';
import { getConfig, peopleMap, wants, wantSig, type TaskRow } from './clickup.js';
import { fillEmptyFromClickUp, fillMap, type FillTask } from './clickupFill.js';
import { stampDateCreated } from './dateCreated.js';
import { logTaskChanges, type TaskChange } from './woAudit.js';
import { MIRROR_BY_JSON_KEY } from './woMirrors.js';

/** The task as GET /task/{id} answers it — what the import reads. */
export interface CuFullTask extends FillTask {
  custom_id?: string | null;
  name?: string;
  url?: string;
  status?: { status?: string } | null;
  assignees?: { id: number; username?: string | null; email?: string | null }[];
  space?: { id?: string } | null;
  custom_fields?: (CuTaskField & { name?: string; value?: unknown })[];
}

/** How long the link is held from the sync while the import runs. */
const HOLD_MINUTES = 10;

const OPEN_STATUS_NAME = 'Open';

const notSetUp = () =>
  conflict('ClickUp is not set up on the server, so nothing can be imported from it.', { code: CLICKUP_IMPORT_CODES.notSetUp });

/** Our status for ClickUp's: the alias table, else the same name; null = none fits. */
export function ourStatusName(cuStatus: string | null | undefined, ours: string[]): string | null {
  if (!cuStatus) return null;
  const want = CLICKUP_STATUS_ALIASES[cuStatus.trim().toLowerCase()] ?? cuStatus;
  return ours.find((s) => matchName(s) === matchName(want)) ?? null;
}

/** The ClickUp tasks that answer to what was typed (READ ONLY). */
export async function findClickUpTasks(typed: string): Promise<ClickUpImportCandidate[]> {
  const key = idKey(typed);
  if (!key) throw badRequest('Type the work order number as it is on ClickUp (4 characters or more).');
  if (!clickUpToken()) throw notSetUp();
  const cfg = await getConfig();
  if (!cfg.team_id) throw notSetUp();

  const out = new Map<string, ClickUpImportCandidate>();
  try {
    const live = await getTaskByCustomId(cfg.team_id, typed.trim());
    if (live) out.set(live.id, { clickup_task_id: live.id, name: live.name, custom_id: live.custom_id ?? null, url: live.url ?? null });
  } catch (e) {
    if (!(e instanceof ClickUpError)) throw e;
    if (e.status === 401 || e.status === 403) throw conflict('ClickUp refused the token on the server.', { code: CLICKUP_IMPORT_CODES.notSetUp });
    // Anything else: the copy of the space still answers below.
  }
  const copy = await query<{ cu_task_id: string; custom_id: string | null; url: string | null }>(
    `SELECT cu_task_id, custom_id, url FROM clickup_recent_task WHERE name_key = $1 OR custom_key = $1 LIMIT 10`,
    [key],
  );
  for (const r of copy.rows) {
    if (out.has(r.cu_task_id)) continue;
    // The copy keeps keys, not names: the name is read from ClickUp.
    const t = await getTask<CuFullTask>(r.cu_task_id).catch(() => null);
    if (!t) continue; // deleted in ClickUp since
    out.set(t.id, { clickup_task_id: t.id, name: t.name ?? '', custom_id: t.custom_id ?? r.custom_id, url: t.url ?? r.url });
  }
  return [...out.values()];
}

/** A work order in OBI that answers to a ClickUp task. */
export interface ObiMatch {
  id: string;
  wo_number: string;
  trashed: boolean;
  /** The ClickUp task the sync has it linked to, if any. */
  clickup_task_id: string | null;
}

/** The work orders already in OBI for this task (Trash included, last): the one
    linked to it, else those that share its number. */
export async function workOrdersOf(task: CuFullTask): Promise<ObiMatch[]> {
  const linked = await query<ObiMatch>(
    `SELECT t.id::text AS id, t.wo_number, (t.deleted_at IS NOT NULL) AS trashed, l.clickup_task_id
       FROM clickup_link l JOIN task t ON t.id = l.task_id
      WHERE l.clickup_task_id = $1 ORDER BY t.deleted_at NULLS FIRST LIMIT 1`,
    [task.id],
  );
  if (linked.rows[0]) return linked.rows;
  const numbers = [task.custom_id, task.name].map((v) => normalizeWoNumber(String(v ?? ''))).filter((v) => v.length > 0);
  const names = [task.custom_id, task.name].map((v) => String(v ?? '').trim().toLowerCase()).filter(Boolean);
  const eco = ecotrakIdOf(task);
  const r = await query<ObiMatch>(
    `SELECT t.id::text AS id, t.wo_number, (t.deleted_at IS NOT NULL) AS trashed, l.clickup_task_id
       FROM task t LEFT JOIN clickup_link l ON l.task_id = t.id
      WHERE regexp_replace(regexp_replace(upper(t.wo_number), '[^A-Z0-9]', '', 'g'), '^WO', '') = ANY($1::text[])
         OR lower(btrim(t.ext_name)) = ANY($2::text[])
         OR ($3::text IS NOT NULL AND (upper(t.wo_number) = 'ECO-' || $3 OR btrim(t.ext_name) = $3))
      ORDER BY t.deleted_at NULLS FIRST LIMIT 10`,
    [numbers, names, eco],
  );
  return r.rows;
}

function ecotrakIdOf(task: CuFullTask): string | null {
  const f = (task.custom_fields ?? []).find((x) => matchName(x.name ?? '') === matchName('Ecotrak ID'));
  const v = f?.value;
  const s = v === null || v === undefined ? '' : String(v).trim();
  return s ? s.replace(/^ECO-/i, '') : null;
}

/** The task typed (or picked), read from ClickUp; several answering = the list
    to pick from. */
export async function readClickUpTask(
  input: { name?: string | null; clickup_task_id?: string | null },
): Promise<{ task: CuFullTask; cfg: Awaited<ReturnType<typeof getConfig>> } | { candidates: ClickUpImportCandidate[] }> {
  if (!clickUpToken()) throw notSetUp();
  const cfg = await getConfig();
  if (!cfg.team_id) throw notSetUp();
  let taskId = input.clickup_task_id?.trim() || null;
  if (!taskId) {
    const typed = (input.name ?? '').trim();
    const found = await findClickUpTasks(typed);
    if (found.length === 0) {
      throw notFound(`ClickUp has no task named "${typed}". Check the number, or try ClickUp's own id (WO-…).`);
    }
    if (found.length > 1) return { candidates: found };
    taskId = found[0].clickup_task_id;
  }
  let task: CuFullTask;
  try {
    task = await getTask<CuFullTask>(taskId);
  } catch (e) {
    if (e instanceof ClickUpError && (e.status === 404 || e.status === 401)) {
      throw new ApiError('NOT_FOUND', 'That ClickUp task is gone (deleted, or not in the space OBI reads).', { code: CLICKUP_IMPORT_CODES.notFound });
    }
    throw e;
  }
  if (cfg.space_id && task.space?.id && String(task.space.id) !== String(cfg.space_id)) {
    throw notFound('That ClickUp task is not in the space OBI syncs with.');
  }
  return { task, cfg };
}

/** Bring ClickUp's task into OBI. `pick` = the ClickUp task id, when the
    person picked one of several. */
export async function importFromClickUp(
  input: { name?: string | null; clickup_task_id?: string | null },
  actor: ActingPrincipal,
): Promise<ClickUpImportResult | { candidates: ClickUpImportCandidate[] }> {
  if (!mayImportFromClickUp(actor.role, actor.isSuperAdmin)) throw forbidden(CLICKUP_IMPORT_FORBIDDEN_SENTENCE);
  const read = await readClickUpTask(input);
  if ('candidates' in read) return read;
  const { task, cfg } = read;
  const dup = (await workOrdersOf(task))[0];
  if (dup) {
    throw conflict(
      dup.trashed
        ? `${dup.wo_number} is already in OBI, in the Trash. Restore it from Admin › Trash instead.`
        : `${dup.wo_number} is already in OBI.`,
      { code: CLICKUP_IMPORT_CODES.already, wo_number: dup.wo_number, trashed: dup.trashed },
    );
  }

  const name = (task.name ?? '').trim();
  const custom = task.custom_id?.trim() || null;
  const woNumber = custom ?? name;
  if (!woNumber) throw badRequest('That ClickUp task has no name or id to number the work order by.');

  // ── The status ────────────────────────────────────────────────────────────
  const statuses = await query<{ id: string; name: string; status_group: string }>(
    `SELECT id::text AS id, name, status_group::text AS status_group FROM status`,
  );
  const cuStatus = task.status?.status ?? null;
  const ourName = ourStatusName(cuStatus, statuses.rows.map((s) => s.name)) ?? OPEN_STATUS_NAME;
  const status = statuses.rows.find((s) => s.name === ourName) ?? statuses.rows.find((s) => matchName(s.name) === matchName(OPEN_STATUS_NAME));
  if (!status) throw conflict(`There is no "${OPEN_STATUS_NAME}" status to start the work order in.`);

  // ── The work order, linked and held from the sync ─────────────────────────
  const text = (task.text_content ?? task.description ?? '').trim();
  const title = (text.split(/\r?\n/).find((l) => l.trim()) ?? name ?? woNumber).trim().slice(0, 200) || woNumber;
  let id = '';
  try {
    await withTransaction(async (tx) => {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO task (wo_number, ext_name, title, status_id, status_group, fields)
         VALUES ($1, $2, $3, $4, $5, '{}'::jsonb) RETURNING id::text AS id`,
        [woNumber, name || null, title, status.id, status.status_group],
      );
      id = ins.rows[0].id;
      await tx.query(
        `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
         VALUES ($1, 'task', $2, 'created', NULL, NULL, $3::jsonb)`,
        [
          actor.id,
          id,
          JSON.stringify({
            wo_number: woNumber,
            source: CLICKUP_IMPORT_SOURCE,
            clickup_task_id: task.id,
            clickup_custom_id: custom,
            clickup_status: cuStatus,
            status: status.name,
          }),
        ],
      );
      await tx.query(
        `INSERT INTO clickup_link (task_id, clickup_task_id, clickup_url, clickup_custom_id, matched_existing, dirty, next_try_at)
         VALUES ($1, $2, $3, $4, true, false, now() + make_interval(mins => $5::int))`,
        [id, task.id, task.url ?? null, custom, HOLD_MINUTES],
      );
    });
  } catch (e) {
    if ((e as { code?: string }).code === '23505') {
      throw conflict(`${woNumber} is already in OBI.`, { code: CLICKUP_IMPORT_CODES.already, wo_number: woNumber });
    }
    throw e;
  }

  // ── Every mapped field ────────────────────────────────────────────────────
  const extras: { jsonKey: string; label: string; raw: unknown }[] = [];
  const sp = (task.custom_fields ?? []).find((f) => isClickUpSharePointField(f.name));
  if (sp) extras.push({ jsonKey: SHAREPOINT_LINK_FIELD_KEY, label: 'SharePoint Link', raw: clickUpLinkValue(sp.value) });
  const map = await fillMap(task, cfg);
  const fill = await fillEmptyFromClickUp(id, task, actor.id, map, { extras });
  const leftOut = [...fill.skipped];

  // AM / TL / ATL, the portal type and Date Created, as Add work order fills them.
  try {
    await fillLikeCreate(id, actor.id);
  } catch (e) {
    leftOut.push(`Account team: ${(e as Error).message}`.slice(0, 200));
  }
  // The work order already has its folder on SharePoint (ClickUp's link).
  if (fill.filled.includes(SHAREPOINT_LINK_FIELD_KEY)) {
    const { skipWorkOrderFolders } = await import('./sharepoint.js');
    await skipWorkOrderFolders([id], 'Imported from ClickUp with its SharePoint link');
  } else {
    // 2026-12-03 · ClickUp had none: OBI makes it now, as for any new work order.
    const { fileWorkOrder } = await import('./sharepoint.js');
    await fileWorkOrder(id, actor.id);
  }

  // The create rules, as every creator runs them.
  try {
    const { dispatchAutomations } = await import('./automations.js');
    await dispatchAutomations({ taskId: id, kind: 'created' });
  } catch (e) {
    leftOut.push(`Rules: ${(e as Error).message}`.slice(0, 200));
  }

  // ClickUp's assignee, when they are an active dispatcher here.
  let assignee: string | null = null;
  try {
    assignee = await assigneeFromClickUp(task);
    if (assignee) {
      const { updateWorkOrderFields } = await import('./woFieldValues.js');
      await updateWorkOrderFields(id, { 'fields.Assignee': assignee }, actor.id);
    } else if ((task.assignees ?? []).length > 0) {
      leftOut.push('Assignee: nobody assigned on ClickUp is an active dispatcher in OBI — assign one from Incoming › Unassigned');
    }
  } catch (e) {
    leftOut.push(`Assignee "${assignee}": ${(e as Error).message}`.slice(0, 200));
    assignee = null;
  }

  await logLeftOut(id, actor.id, 'import', leftOut);

  // ── Everything is already on ClickUp: release the link ───────────────────
  await markLinkInStep(id, cfg, map);

  return {
    wo_number: woNumber,
    task_id: id,
    filled: fill.filled,
    left_out: leftOut,
    clickup_status: cuStatus,
    status: status.name,
    assignee,
  };
}

/** 2026-12-23 · what ClickUp held and OBI did not take, with the reason, kept in
    the work order's Logs: the dialog's own list is gone once it is closed.
    Never throws: the work order is already in. */
export async function logLeftOut(taskId: string, actorId: string, from: 'import' | 'sync', leftOut: readonly string[]): Promise<void> {
  if (leftOut.length === 0) return;
  try {
    await query(
      `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'clickup_values_left_out', NULL, NULL, $3::jsonb)`,
      [actorId, taskId, JSON.stringify({ from, left_out: leftOut })],
    );
  } catch (e) {
    console.error('[clickup-import] could not log what was left out', e);
  }
}

/** AM / TL / ATL from the client's account team, the portal type, Date
    Created — each only while empty, logged `via: 'client_team'`. */
async function fillLikeCreate(taskId: string, actorId: string): Promise<void> {
  const { fillFromClientTeam } = await import('./clientTeams.js');
  const { fillPortalType } = await import('./clientCico.js');
  const cur = await query<{ fields: Record<string, unknown> | null }>(`SELECT fields FROM task WHERE id = $1`, [taskId]);
  const before = { ...(cur.rows[0]?.fields ?? {}) };
  const after: Record<string, unknown> = { ...before };
  await fillFromClientTeam(after);
  await fillPortalType(after);
  stampDateCreated(after);
  const keys = Object.keys(after).filter((k) => JSON.stringify(after[k] ?? null) !== JSON.stringify(before[k] ?? null));
  if (keys.length === 0) return;
  await withTransaction(async (tx) => {
    const locked = await tx.query<{ fields: Record<string, unknown> | null }>(
      `SELECT fields FROM task WHERE id = $1 FOR NO KEY UPDATE`,
      [taskId],
    );
    const fields = locked.rows[0]?.fields ?? {};
    const merged: Record<string, unknown> = { ...fields };
    const log: TaskChange[] = [];
    const sets = ['fields = $1::jsonb'];
    const params: unknown[] = [];
    for (const k of keys) {
      const held = fields[k];
      if (held !== undefined && held !== null && String(held).trim() !== '') continue; // typed meanwhile
      merged[k] = after[k];
      if (k !== 'Date Created') log.push({ field: `fields.${k}`, before: held ?? null, after: after[k] });
      const m = MIRROR_BY_JSON_KEY[k];
      if (m) {
        params.push(after[k]);
        sets.push(`${m.column} = $${params.length + 1}::${m.cast}`);
      }
    }
    params.unshift(JSON.stringify(merged));
    params.push(taskId);
    await tx.query(`UPDATE task SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length}`, params);
    if (log.length) await logTaskChanges(tx, actorId, taskId, log, 'client_team');
  });
}

/** The first of ClickUp's assignees who is an active dispatcher in OBI, by
    email, else by name ("Trainee" beside our name ignored). */
export async function assigneeFromClickUp(task: CuFullTask): Promise<string | null> {
  if ((task.assignees ?? []).length === 0) return null;
  const r = await query<{ display_name: string; email: string | null; role: string | null }>(
    `SELECT display_name, email, role FROM principal WHERE kind = 'human' AND status = 'active'`,
  );
  const dispatchers = r.rows.filter((p) => isDispatcherRole(p.role));
  for (const a of task.assignees ?? []) {
    const hit = accountForClickUpPerson(a, dispatchers);
    if (hit) return hit.display_name;
  }
  return null;
}

/** Tell the sync every value the work order now holds is already on its
    task, then let it read the link again. */
async function markLinkInStep(taskId: string, cfg: Awaited<ReturnType<typeof getConfig>>, map: Awaited<ReturnType<typeof fillMap>>): Promise<void> {
  try {
    const people = await peopleMap(cfg.cu_members ?? []);
    const r = await query<TaskRow>(
      `SELECT t.id, t.wo_number, t.ext_name, t.title, t.description, t.priority, t.fields, s.name AS status_name, t.deleted_at
         FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1`,
      [taskId],
    );
    const t = r.rows[0];
    const pushed: Record<string, unknown> = {};
    if (t) for (const w of wants(t, map, cfg, people.idByName)) if (w.value !== undefined) pushed[w.key] = wantSig(w);
    pushed.__errors = {};
    await query(
      `UPDATE clickup_link SET pushed = $2::jsonb, baseline = $2::jsonb, dirty = false, next_try_at = NULL, synced_at = now()
        WHERE task_id = $1`,
      [taskId, JSON.stringify(pushed)],
    );
  } catch (e) {
    // Leave it held; the hold lapses and the sync then compares from empty —
    // it would send OBI's values (ClickUp's own) once. Logged for the panel.
    console.error('[clickup-import] could not mark the link in step', e);
    await query(`UPDATE clickup_link SET next_try_at = NULL WHERE task_id = $1`, [taskId]).catch(() => undefined);
  }
}

