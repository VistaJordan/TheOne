// ClickUp comments for parts requests (migration 0166, Elise 2026-11-30) and
// for No cost (migration 0242, Elise 2026-12-15).
//
// Asking for parts is announced on the work order's ClickUp task. When a save
// of `Parts Required` adds or changes a POP request (`changedPopRequests`),
// one comment per request is queued with its ten lines and the request's
// screenshot. `dispatchAutomations` calls `queuePopRequestComments` after
// every commit, so no write path (the Parts tab, the field editor, a rule)
// can forget it. The ClickUp sync (`runOnce` in clickup.ts) sends the queue
// once the work order has its task: the screenshot goes up as a task
// attachment, then the comment, which names the file.
//
// Ticking **No cost** on the Finances card queues one line the same way
// (`queueNoCostComment`). A parts comment names the work order by the client's
// WO # (Elise, 2026-12-15), which is the ClickUp task's name.
//
// Queued only while the ClickUp switch is on: a request made while it was
// off is not sent later (0080's "off skips for good"). Never throws.

import { NO_COST_CLICKUP_COMMENT, NO_COST_KEY, PARTS_REQUIRED_KEY, changedPopRequests, flagTicked, parsePopRequests, popRequestCommentText, popScreenshotFileNames } from '@theone/shared';
import { query } from '../db.js';
import { ClickUpError, ClickUpRateLimited, postTaskComment, uploadTaskAttachment } from '../lib/clickupApi.js';
import type { AutomationEvent } from './automations.js';

const FIELD = `fields.${PARTS_REQUIRED_KEY}`;
/** After this many failed tries a comment stays failed (the panel shows it). */
const MAX_ATTEMPTS = 6;
const BACKOFF_MIN = [1, 2, 5, 15, 60];

async function clickUpOn(): Promise<boolean> {
  const r = await query<{ enabled: boolean }>(`SELECT enabled FROM integration_setting WHERE key = 'clickup'`);
  return r.rows[0]?.enabled === true;
}

/** Queue a comment for each POP request this event added or changed. */
export async function queuePopRequestComments(event: AutomationEvent): Promise<void> {
  try {
    let before: unknown = null;
    let after: unknown;
    if (event.kind === 'created') {
      const t = await query<{ v: string | null }>(`SELECT fields->>$2 AS v FROM task WHERE id = $1`, [event.taskId, PARTS_REQUIRED_KEY]);
      after = t.rows[0]?.v ?? null;
    } else {
      const c = (event.changes ?? []).find((x) => x.field === FIELD);
      if (!c) return;
      before = c.before;
      after = c.after;
    }
    const changed = changedPopRequests(before, after);
    if (changed.length === 0) return;
    if (!(await clickUpOn())) return;

    // The save behind it: the newest audit row on the field (or the creation).
    const act = await query<{ id: string; actor_id: string; actor_name: string; actor_kind: string; wo_number: string }>(
      `SELECT a.id::text AS id, p.id::text AS actor_id, p.display_name AS actor_name, p.kind::text AS actor_kind,
              COALESCE(NULLIF(btrim(t.ext_name), ''), t.wo_number) AS wo_number
         FROM task t
         JOIN activity_log a ON a.entity_type = 'task' AND a.entity_id = t.id::text
                            AND (a.field = $2 OR a.action = 'created')
         JOIN principal p ON p.id = a.actor_principal_id
        WHERE t.id = $1
        ORDER BY a.id DESC LIMIT 1`,
      [event.taskId, FIELD],
    );
    const row = act.rows[0];
    if (!row) return;
    const total = parsePopRequests(after).length;

    for (const ch of changed) {
      const names = popScreenshotFileNames(ch.request.values.screenshot);
      const files = names.length
        ? await query<{ id: string }>(
            `SELECT DISTINCT ON (file_name) id::text AS id FROM attachment
              WHERE task_id = $1 AND file_name = ANY($2::text[]) AND storage_key IS NOT NULL
              ORDER BY file_name, created_at DESC`,
            [event.taskId, names],
          )
        : { rows: [] as { id: string }[] };
      const body = popRequestCommentText({
        woNumber: row.wo_number,
        index: ch.index,
        total,
        isNew: ch.isNew,
        request: ch.request,
        by: row.actor_kind === 'human' ? row.actor_name : null,
      });
      await query(
        `INSERT INTO clickup_comment (task_id, kind, dedupe_key, body, attachment_ids, created_by)
         VALUES ($1, 'pop_request', $2, $3, $4::uuid[], $5)
         ON CONFLICT (dedupe_key) DO NOTHING`,
        [event.taskId, `pop:${event.taskId}:${row.id}:${ch.index}`, body, files.rows.map((f) => f.id), row.actor_id],
      );
    }
  } catch (e) {
    console.error('[clickupComments] could not queue the parts comment', (e as Error).message);
  }
}

/** Elise, 2026-12-15 · No cost ticked: say so on the ClickUp task. Once per
    tick (unticking says nothing). Never throws. */
export async function queueNoCostComment(event: AutomationEvent): Promise<void> {
  try {
    const field = `fields.${NO_COST_KEY}`;
    const c = (event.changes ?? []).find((x) => x.field === field);
    if (!c || !flagTicked(c.after) || flagTicked(c.before)) return;
    if (!(await clickUpOn())) return;
    // Keyed by the audit row of the tick, so one click is one comment.
    await query(
      `INSERT INTO clickup_comment (task_id, kind, dedupe_key, body, created_by)
       SELECT $1::uuid, 'no_cost', 'no_cost:' || a.entity_id || ':' || a.id, $4, a.actor_principal_id
         FROM activity_log a
        WHERE a.entity_type = 'task' AND a.entity_id = $2 AND a.field = $3
        ORDER BY a.id DESC LIMIT 1
       ON CONFLICT (dedupe_key) DO NOTHING`,
      [event.taskId, event.taskId, field, NO_COST_CLICKUP_COMMENT],
    );
  } catch (e) {
    console.error('[clickupComments] could not queue the no cost comment', (e as Error).message);
  }
}

interface QueuedComment {
  id: string;
  task_id: string;
  body: string;
  attachment_ids: string[];
  attempts: number;
  clickup_task_id: string | null;
  skipped: boolean | null;
}

/**
 * Send what is queued, for work orders whose ClickUp task exists. Called by
 * the sync run after its pushes, inside its lease and call budget
 * (`budgetLeft` says whether another call may be made). Returns how many
 * comments went out; a rate limit or an auth refusal stops the loop.
 */
export async function sendQueuedComments(budgetLeft: () => boolean): Promise<{ sent: number; failed: number; stop: string | null }> {
  const out = { sent: 0, failed: 0, stop: null as string | null };
  const q = await query<QueuedComment>(
    `SELECT c.id::text AS id, c.task_id::text AS task_id, c.body, c.attachment_ids::text[] AS attachment_ids, c.attempts,
            l.clickup_task_id, l.skipped
       FROM clickup_comment c
       LEFT JOIN clickup_link l ON l.task_id = c.task_id
      WHERE c.status IN ('pending', 'failed') AND c.attempts < $1
        AND (c.next_try_at IS NULL OR c.next_try_at <= now())
      ORDER BY c.created_at LIMIT 20`,
    [MAX_ATTEMPTS],
  );
  for (const c of q.rows) {
    if (c.skipped) {
      await query(`UPDATE clickup_comment SET status = 'skipped', error = 'The work order is not sent to ClickUp' WHERE id = $1`, [c.id]);
      continue;
    }
    // No task yet: it waits for the sync to create or find it.
    if (!c.clickup_task_id) continue;
    if (!budgetLeft()) break;
    try {
      const links: string[] = [];
      if (c.attachment_ids.length > 0) {
        const { readBlob } = await import('./sharepoint.js');
        const files = await query<{ file_name: string; storage_key: string; content_type: string | null }>(
          `SELECT file_name, storage_key, content_type FROM attachment
            WHERE id = ANY($1::uuid[]) AND storage_key IS NOT NULL AND task_id = $2`,
          [c.attachment_ids, c.task_id],
        );
        for (const f of files.rows) {
          if (!budgetLeft()) throw new ClickUpRateLimited('budget spent; the rest goes on the next run');
          const bytes = await readBlob(f.storage_key);
          const up = await uploadTaskAttachment(c.clickup_task_id, f.file_name, bytes, f.content_type ?? 'application/octet-stream');
          links.push(`Screenshot: ${up.title ?? f.file_name} · ${up.url}`);
        }
      }
      const text = links.length > 0 ? `${c.body}\n\n${links.join('\n')}` : c.body;
      const posted = await postTaskComment(c.clickup_task_id, text);
      await query(
        `UPDATE clickup_comment SET status = 'sent', error = NULL, sent_at = now(), attempts = attempts + 1,
                clickup_comment_id = $2, next_try_at = NULL
          WHERE id = $1`,
        [c.id, posted?.id != null ? String(posted.id) : null],
      );
      out.sent++;
    } catch (e) {
      if (e instanceof ClickUpRateLimited) {
        out.stop = e.message;
        break;
      }
      out.failed++;
      const attempts = c.attempts + 1;
      const wait = BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)];
      await query(
        `UPDATE clickup_comment SET status = 'failed', attempts = $2, error = $3,
                next_try_at = now() + ($4 || ' minutes')::interval
          WHERE id = $1`,
        [c.id, attempts, (e as Error).message.slice(0, 500), String(wait)],
      );
      if (e instanceof ClickUpError && (e.status === 401 || e.status === 403)) {
        out.stop = e.status === 401 ? 'ClickUp refused the API token' : 'The API token can read ClickUp but not write to it';
        break;
      }
    }
  }
  return out;
}
