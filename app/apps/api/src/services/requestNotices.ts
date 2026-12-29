// "Your request was approved / rejected" in Notifications (Elise, 2026-11-14).
//
// When a manager decides an approval task — a status change request, a snooze
// request, a money hold — the person who asked AND the dispatcher(s) in the
// work order's Assignee and Support Trainee seats (2026-12-20) are told, so the dispatcher can follow every
// request on their work orders without opening each one. Acceptances
// (`wo_acceptance`) are left out: an accept already raises "Assigned to you",
// and a rejected one has nobody in the seat.
//
// Called by `decide` (approvals.ts) after its commit. `notify` skips the
// manager who decided and anyone disabled; the dedupe key makes it one notice
// per person per decision. Never throws.

import {
  APPROVAL_TASK_LABEL,
  DISPATCHER_SEAT_KEYS,
  RATE_CHANGE_REQUESTED_NOTICE_KIND,
  REQUEST_DECIDED_NOTICE_KIND,
  STATUS_REQUESTED_NOTICE_KIND,
  STATUS_REQUESTED_SEAT_KEYS,
  assigneeNames,
  requestDecidedNoticeTitle,
  statusRequestedNoticeTitle,
  type ApprovalTask,
} from '@theone/shared';
import { query } from '../db.js';
import { assignedApproversOf } from './assignedApprovals.js';
import { notify } from './notices.js';

export async function notifyRequestDecided(
  task: ApprovalTask,
  to: 'approved' | 'rejected',
  note: string | null,
  actor: { id: string },
): Promise<void> {
  if (task.type === 'wo_acceptance') return;
  try {
    const wo = await query<{ wo_number: string; seats: string[] | null }>(
      `SELECT wo_number,
              ARRAY(SELECT fields->>k FROM unnest($2::text[]) AS k WHERE coalesce(fields->>k, '') <> '') AS seats
         FROM task WHERE id = $1`,
      [task.task_id, [...DISPATCHER_SEAT_KEYS]],
    );
    const row = wo.rows[0];
    if (!row) return;

    const names = (row.seats ?? []).flatMap((v) => assigneeNames(v)).map((n) => n.trim().toLowerCase());
    const seat = names.length
      ? await query<{ id: string }>(
          `SELECT id::text AS id FROM principal
            WHERE kind = 'human' AND status <> 'disabled'
              AND lower(btrim(display_name)) = ANY($1::text[])`,
          [names],
        )
      : { rows: [] as { id: string }[] };

    const requester = task.created_by?.kind === 'human' ? task.created_by.id : null;
    const who = task.decided_by?.display_name || null;
    await notify([requester, ...seat.rows.map((r) => r.id)], {
      kind: REQUEST_DECIDED_NOTICE_KIND,
      title: requestDecidedNoticeTitle(APPROVAL_TASK_LABEL[task.type], to, row.wo_number, who),
      body: [task.title, note?.trim() || null].filter(Boolean).join(' — ') || null,
      link: `/work-orders/${encodeURIComponent(row.wo_number)}`,
      actorId: actor.id,
      dedupeKey: `${REQUEST_DECIDED_NOTICE_KIND}:${task.id}`,
    });
  } catch (err) {
    console.error('[requestNotices] could not raise the notice', (err as Error).message);
  }
}

/**
 * "Jordan requested a status change on WO-123" (Elise, 2026-12-01): when a
 * status change request — or a check-in / check-out request, which rides the
 * same task — is raised or re-targeted, the people in the work order's TL,
 * ATL and AM seats are told. Those seats are "on the job", so the notice
 * shows in their inbox. `notify` skips the requester and anyone disabled;
 * the dedupe key (task id + last change) makes one notice per ask.
 * Called after the request's commit. Never throws.
 */
export async function notifyStatusRequested(task: ApprovalTask, actor: { id: string; name?: string | null }): Promise<void> {
  const rate = task.type === 'rate_change';
  if ((task.type !== 'status_change' && !rate) || task.status !== 'open') return;
  const kind = rate ? RATE_CHANGE_REQUESTED_NOTICE_KIND : STATUS_REQUESTED_NOTICE_KIND;
  try {
    const wo = await query<{ wo_number: string; names: string[] | null }>(
      `SELECT wo_number,
              ARRAY(SELECT fields->>k FROM unnest($2::text[]) AS k WHERE coalesce(fields->>k, '') <> '') AS names
         FROM task WHERE id = $1`,
      [task.task_id, [...STATUS_REQUESTED_SEAT_KEYS]],
    );
    const row = wo.rows[0];
    if (!row) return;
    const names = (row.names ?? [])
      .flatMap((v) => v.split(','))
      .map((n) => n.trim().toLowerCase())
      .filter(Boolean);
    const seat = await query<{ id: string }>(
      `SELECT id::text AS id FROM principal
        WHERE kind = 'human' AND status <> 'disabled'
          AND lower(btrim(display_name)) = ANY($1::text[])`,
      [names],
    );
    // 2026-12-29 · and whoever approves it because they are assigned to the job.
    const assigned = await assignedApproversOf(task.task_id, rate ? 'rates' : 'status');
    const to = [...new Set([...seat.rows, ...assigned].map((r) => r.id))];
    if (!to.length) return;
    const who = task.created_by?.display_name || actor.name || null;
    await notify(
      to,
      {
        kind,
        title: statusRequestedNoticeTitle(row.wo_number, who, rate ? 'rate change' : undefined),
        body: task.title || null,
        link: `/work-orders/${encodeURIComponent(row.wo_number)}`,
        actorId: actor.id,
        dedupeKey: `${kind}:${task.id}:${task.updated_at}`,
      },
    );
  } catch (err) {
    console.error('[requestNotices] could not raise the request notice', (err as Error).message);
  }
}
