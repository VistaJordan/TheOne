// 0211 · Changes people make in ClickUp (Elise, 2026-12-04): filed as ClickUp
// delivers them (services/clickupInbound.ts) and listed on Admin ›
// Integrations › Changes made in ClickUp, beside what the same people changed
// in OBI. Reads and writes OBI's database only; ClickUp is never called.

import {
  CLICKUP_CHANGE_KINDS,
  OBI_TIME_ZONE,
  clickUpChanges,
  type ClickUpChangeItem,
  type ClickUpChangePerson,
  type ClickUpChangeRow,
  type ClickUpChangesResponse,
} from '@theone/shared';
import { query } from '../db.js';
import { getConfig } from './clickup.js';
import { integrationOnNow } from './integrations.js';
import { toCsv } from './woBulk.js';

const KEEP_DAYS = 180;
const ROWS_SHOWN = 500;
const ROWS_EXPORTED = 50_000;

/** File what people changed. Never throws: the delivery's own work goes on. */
export async function recordClickUpChanges(cuTaskId: string, items: ClickUpChangeItem[] | undefined): Promise<void> {
  try {
    const custom = (items ?? []).some((h) => h.field === 'custom_field');
    const defs = custom ? ((await getConfig().catch(() => null))?.cu_fields ?? []) : [];
    const rows = clickUpChanges(items, defs);
    if (rows.length === 0) return;
    for (const r of rows) {
      await query(
        `INSERT INTO clickup_change (id, changed_at, cu_task_id, kind, field, from_value, to_value, user_id, user_name, user_email, origin)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb) ON CONFLICT (id) DO NOTHING`,
        [r.id, r.changed_at, cuTaskId, r.kind, r.field, r.from, r.to, r.user_id, r.user_name, r.user_email, JSON.stringify(r.origin)],
      );
    }
    await query(`DELETE FROM clickup_change WHERE changed_at < now() - make_interval(days => $1)`, [KEEP_DAYS]);
  } catch (e) {
    console.warn('[clickup changes]', (e as Error).message);
  }
}

export interface ClickUpChangesFilter {
  /** Eastern days, both included. */
  from: string;
  to: string;
  user?: string;
  kind?: string;
  q?: string;
}

const RANGE = `c.changed_at >= ($1::date)::timestamp AT TIME ZONE '${OBI_TIME_ZONE}'
           AND c.changed_at < ($2::date + 1)::timestamp AT TIME ZONE '${OBI_TIME_ZONE}'`;

const FROM = `FROM clickup_change c
    LEFT JOIN clickup_recent_task r ON r.cu_task_id = c.cu_task_id
    LEFT JOIN LATERAL (
      SELECT t.wo_number, l.clickup_custom_id FROM clickup_link l JOIN task t ON t.id = l.task_id
       WHERE l.clickup_task_id = c.cu_task_id AND t.deleted_at IS NULL LIMIT 1) w ON true
   WHERE ${RANGE}
     AND ($3 = '' OR c.user_id = $3)
     AND ($4 = '' OR c.kind = $4)
     AND ($5 = '' OR concat_ws(' ', c.user_name, c.field, c.from_value, c.to_value, r.custom_id, w.clickup_custom_id, w.wo_number)
                     ILIKE '%' || $5 || '%')`;

const params = (f: ClickUpChangesFilter) => [
  f.from,
  f.to,
  f.user ?? '',
  (CLICKUP_CHANGE_KINDS as readonly string[]).includes(f.kind ?? '') ? f.kind : '',
  (f.q ?? '').trim().replace(/[\\%_]/g, '\\$&'),
];

async function readRows(f: ClickUpChangesFilter, limit: number): Promise<ClickUpChangeRow[]> {
  const r = await query<Omit<ClickUpChangeRow, 'changed_at'> & { changed_at: Date }>(
    `SELECT c.id, c.changed_at, c.kind, c.field, c.from_value AS "from", c.to_value AS "to", c.user_id, c.user_name,
            COALESCE(r.custom_id, NULLIF(w.clickup_custom_id, ''), c.cu_task_id) AS task_label,
            'https://app.clickup.com/t/' || c.cu_task_id AS task_url, w.wo_number
       ${FROM}
      ORDER BY c.changed_at DESC, c.id DESC LIMIT ${limit}`,
    params(f),
  );
  return r.rows.map((x) => ({ ...x, changed_at: new Date(x.changed_at).toISOString() }));
}

/** Everyone who changed something in ClickUp over the days, with the work
    orders the same person changed in OBI (matched by email, else by name). */
async function readPeople(f: ClickUpChangesFilter): Promise<ClickUpChangePerson[]> {
  const r = await query<Omit<ClickUpChangePerson, 'last_at' | 'use'> & { last_at: Date; active: boolean }>(
    `WITH p AS (
       SELECT c.user_id, max(c.user_name) AS user_name, max(c.user_email) AS user_email, count(*)::int AS changes,
              count(*) FILTER (WHERE c.kind = 'flag')::int AS flags,
              count(*) FILTER (WHERE c.kind = 'status')::int AS statuses, max(c.changed_at) AS last_at
         FROM clickup_change c WHERE ${RANGE} GROUP BY c.user_id)
     SELECT p.user_id, p.user_name, p.changes, p.flags, p.statuses, p.last_at, COALESCE(a.active, false) AS active,
            (SELECT count(DISTINCT c.entity_id)::int FROM activity_log c
              WHERE c.entity_type = 'task' AND c.actor_principal_id = ANY(a.ids)
                AND ${RANGE.replaceAll('changed_at', 'created_at')}) AS obi_work_orders
       FROM p LEFT JOIN LATERAL (
         SELECT array_agg(u.id) AS ids, bool_or(u.status <> 'disabled') AS active FROM principal u
          WHERE u.kind = 'human'
            AND (lower(u.email) = lower(p.user_email)
                 OR lower(regexp_replace(u.display_name, '\\s*-\\s*training$', '', 'i')) = lower(p.user_name))) a ON true
      ORDER BY p.changes DESC, p.user_name`,
    [f.from, f.to],
  );
  return r.rows.map(({ active, ...x }) => ({
    ...x,
    last_at: new Date(x.last_at).toISOString(),
    obi_work_orders: x.obi_work_orders ?? 0,
    use: !active ? 'no_account' : x.obi_work_orders > 0 ? 'both' : 'clickup_only',
  }));
}

export async function listClickUpChanges(f: ClickUpChangesFilter): Promise<ClickUpChangesResponse> {
  const [people, rows, total, since, hook, on] = await Promise.all([
    readPeople(f),
    readRows(f, ROWS_SHOWN),
    query<{ n: string }>(`SELECT count(*)::text AS n ${FROM}`, params(f)),
    query<{ at: Date | null }>(`SELECT min(changed_at) AS at FROM clickup_change`),
    query(`SELECT 1 FROM clickup_webhook WHERE id = 1`),
    integrationOnNow('clickup_inbound'),
  ]);
  const first = since.rows[0]?.at;
  return {
    receiving: hook.rows.length > 0 && on,
    from: f.from,
    to: f.to,
    since: first ? new Date(first).toISOString() : null,
    people,
    rows,
    total: Number(total.rows[0]?.n ?? 0),
  };
}

export async function exportClickUpChangesCsv(f: ClickUpChangesFilter): Promise<{ csv: string; rows: number }> {
  const rows = await readRows(f, ROWS_EXPORTED);
  const et = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: OBI_TIME_ZONE });
  return {
    rows: rows.length,
    csv: toCsv(
      ['Time (ET)', 'Name', 'Type of change', 'From', 'To', 'ClickUp task', 'WO # in OBI', 'Link'],
      rows.map((r) => [et(r.changed_at), r.user_name, r.field, r.from, r.to, r.task_label, r.wo_number, r.task_url]),
    ),
  };
}
