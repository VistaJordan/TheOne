// Share a work order (0284, Elise 2026-12-30). An `editor` row is part of the
// person's work-order scope (`woScopeBaseSql`), so every list, queue and route
// follows it; a `viewer` row only opens the work order for reading
// (`resolveTaskId` → view only). Both list under Shared with me.
//
// A person held to a list of sites is never offered: that limit stands above a
// share, and a share that does nothing would only confuse.

import {
  WO_SHARE_NOTICE_KIND,
  SHARED_WITH_ME_LINK,
  sharedNoticeTitle,
  type WoShareAccess,
  type WoShareEntry,
  type WoSharePerson,
  type WoShareResult,
} from '@theone/shared';
import { query, withTransaction } from '../db.js';
import { ApiError } from '../errors.js';
import { actingFromPrincipal, type ActingPrincipal } from './activity.js';
import { PRINCIPAL_COLUMNS, PRINCIPAL_FROM, toPrincipal, type PrincipalRow } from './auth.js';
import { notify } from './notices.js';
import { allowFor } from './permissions.js';

export async function listShares(taskId: string): Promise<WoShareEntry[]> {
  const res = await query<WoShareEntry>(
    `SELECT s.principal_id::text, p.display_name AS name, r.label AS role_label, s.access,
            b.display_name AS shared_by, to_char(s.shared_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS shared_at
       FROM wo_share s
       JOIN principal p ON p.id = s.principal_id
       LEFT JOIN role r ON r.code = p.role
       LEFT JOIN principal b ON b.id = s.shared_by
      WHERE s.task_id = $1 AND p.status <> 'disabled'
      ORDER BY lower(p.display_name), p.id`,
    [taskId],
  );
  return res.rows;
}

/** Everyone a work order can be shared with: people who open Work Orders, not
    held to a list of sites, and not the person sharing. */
export async function sharePeople(actor: ActingPrincipal, ids?: readonly string[]): Promise<WoSharePerson[]> {
  const res = await query<PrincipalRow>(
    `SELECT ${PRINCIPAL_COLUMNS} ${PRINCIPAL_FROM}
      WHERE p.kind = 'human' AND p.status <> 'disabled' AND p.id <> $1
        ${ids ? 'AND p.id = ANY($2::uuid[])' : ''}
      ORDER BY lower(p.display_name), p.id`,
    ids ? [actor.id, ids] : [actor.id],
  );
  return res.rows
    .map((r) => ({ row: r, who: actingFromPrincipal(toPrincipal(r)) }))
    .filter(({ who }) => !who.siteRestricted && allowFor(who)('work_orders', 'view'))
    .map(({ row }) => ({ id: row.id, name: row.display_name, role_label: row.role_label }));
}

/** Share `taskIds` (already inside the actor's scope) with `people`. Somebody
    it is already shared with takes the new access. */
export async function shareWorkOrders(
  taskIds: readonly string[],
  people: readonly string[],
  access: WoShareAccess,
  actor: ActingPrincipal,
): Promise<WoShareResult> {
  const wanted = [...new Set(people)];
  const found = await sharePeople(actor, wanted);
  if (found.length !== wanted.length) {
    throw new ApiError('BAD_REQUEST', 'Someone picked cannot be given a work order any more. Close this and pick again.', { code: 'SHARE_PERSON' });
  }
  const changed = await withTransaction(async (c) => {
    const tasks = await c.query<{ id: string }>(
      `SELECT id::text FROM task WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY id`,
      [[...new Set(taskIds)]],
    );
    const res = await c.query<{ task_id: string; principal_id: string; was: string | null }>(
      `WITH old AS (SELECT task_id, principal_id, access FROM wo_share
                     WHERE task_id = ANY($1::uuid[]) AND principal_id = ANY($2::uuid[])),
            put AS (INSERT INTO wo_share (task_id, principal_id, access, shared_by)
                    SELECT t.id, w.id, $3, $4 FROM unnest($1::uuid[]) AS t(id) CROSS JOIN unnest($2::uuid[]) AS w(id)
                    ON CONFLICT (task_id, principal_id) DO UPDATE
                       SET access = EXCLUDED.access, shared_by = EXCLUDED.shared_by, shared_at = now()
                     WHERE wo_share.access <> EXCLUDED.access
                    RETURNING task_id, principal_id)
       SELECT put.task_id::text, put.principal_id::text, old.access AS was
         FROM put LEFT JOIN old USING (task_id, principal_id)`,
      [tasks.rows.map((t) => t.id), wanted, access, actor.id],
    );
    const nameOf = new Map(found.map((p) => [p.id, p.name]));
    if (res.rows.length > 0) {
      const rows = res.rows.map((r) => ({
        task_id: r.task_id,
        action: r.was ? 'work_order_share_changed' : 'work_order_shared',
        field: `share:${r.principal_id}`,
        before: r.was ? { with: nameOf.get(r.principal_id), access: r.was } : null,
        after: { with: nameOf.get(r.principal_id), access },
      }));
      await c.query(
        `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
         SELECT $1, 'task', x.task_id, x.action, x.field, x.before, x.after
           FROM jsonb_to_recordset($2::jsonb) AS x(task_id text, action text, field text, before jsonb, after jsonb)`,
        [actor.id, JSON.stringify(rows)],
      );
    }
    return res.rows;
  });

  // One notice per person, however many work orders were shared at once.
  const byPerson = new Map<string, string[]>();
  for (const r of changed) byPerson.set(r.principal_id, [...(byPerson.get(r.principal_id) ?? []), r.task_id]);
  if (byPerson.size > 0) {
    const nums = await query<{ id: string; wo_number: string; shown: string; title: string | null }>(
      `SELECT id::text, wo_number, COALESCE(NULLIF(btrim(ext_name), ''), wo_number) AS shown, title FROM task WHERE id = ANY($1::uuid[])`,
      [[...new Set(changed.map((r) => r.task_id))]],
    );
    const wo = new Map(nums.rows.map((n) => [n.id, n]));
    for (const [person, ids] of byPerson) {
      const one = ids.length === 1 ? wo.get(ids[0]) : undefined;
      await notify([person], {
        kind: WO_SHARE_NOTICE_KIND,
        title: sharedNoticeTitle(actor.name, access, ids.map((id) => wo.get(id)?.shown ?? id)),
        body: one ? one.title : ids.slice(0, 20).map((id) => wo.get(id)?.shown).filter(Boolean).join(', '),
        link: one ? `/work-orders/${encodeURIComponent(one.wo_number)}` : SHARED_WITH_ME_LINK,
        actorId: actor.id,
      });
    }
  }
  return { work_orders: new Set(taskIds).size, people: wanted.length, changed: changed.length };
}

export async function unshareWorkOrder(taskId: string, principalId: string, actor: ActingPrincipal): Promise<void> {
  await withTransaction(async (c) => {
    const res = await c.query<{ access: string; name: string }>(
      `DELETE FROM wo_share s USING principal p
        WHERE s.task_id = $1 AND s.principal_id = $2 AND p.id = s.principal_id
        RETURNING s.access, p.display_name AS name`,
      [taskId, principalId],
    );
    const gone = res.rows[0];
    if (!gone) return;
    await c.query(
      `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'work_order_unshared', $3, $4, NULL)`,
      [actor.id, taskId, `share:${principalId}`, JSON.stringify({ with: gone.name, access: gone.access })],
    );
  });
}
