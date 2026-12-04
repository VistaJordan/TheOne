// Read models behind the Admin Studio's non-user sections.
//
// The writes live elsewhere: fields in services/fieldDefs.ts (S7), statuses and
// phase groups in services/statusAdmin.ts. Trash's restore is below — it is
// safe and reversible. Note the KPI tiles still match two statuses by NAME
// (services/kpis.ts); the Workflows page warns before those are renamed.

import { query, withTransaction } from '../db.js';
import { deleteStoredFiles } from './attachments.js';
import { config } from '../config.js';
import { ApiError } from '../errors.js';
import type { ActingPrincipal } from './activity.js';
import { Params } from './woFields.js';
import { entityTaskSql } from './woScope.js';

// ── Custom fields ────────────────────────────────────────────────────────────

export interface FieldDefItem {
  id: string;
  key: string;
  label: string;
  type: string;
  container: string | null;
  position: number | null;
  /** Dropdown option count, when the type config carries one. */
  option_count: number;
  /** The dropdown vocabulary itself, for the S7 options editor. */
  options: string[];
  /** How many work orders actually carry a value for this key. */
  used_by: number;
  /** 0041 · what "Add work order" does with this field: 'off' (not on the
      form), 'optional' (on it) or 'required' (on it, and Create refuses
      while it is empty). */
  create_mode: string;
  /** 0084 (#17) · may this field go out on a shared Client Update? */
  client_safe: boolean;
}

export async function listFieldDefs(): Promise<FieldDefItem[]> {
  const res = await query<Omit<FieldDefItem, 'options'> & { options: unknown }>(
    `SELECT f.id, f.key, f.label, f.type::text AS type, f.position, f.create_mode, f.client_safe,
            c.name AS container,
            COALESCE(jsonb_array_length(
              CASE WHEN jsonb_typeof(f.type_config->'options') = 'array'
                   THEN f.type_config->'options' END), 0) AS option_count,
            CASE WHEN jsonb_typeof(f.type_config->'options') = 'array'
                 THEN f.type_config->'options' ELSE '[]'::jsonb END AS options,
            (SELECT COUNT(*)::int FROM task t
              WHERE t.deleted_at IS NULL AND t.fields ? f.key) AS used_by
       FROM field_def f
       LEFT JOIN container c ON c.id = f.container_id
      WHERE f.retired_at IS NULL -- 0121: a retired field is gone from Admin › Custom fields
      ORDER BY f.position NULLS LAST, f.key ASC`,
  );
  // Older exports stored options as {name,color} objects; the editor works on
  // plain strings, so both shapes collapse to the display string here.
  return res.rows.map((r) => ({
    ...r,
    options: Array.isArray(r.options)
      ? (r.options as unknown[])
          .map((o) =>
            typeof o === 'string'
              ? o
              : String((o as Record<string, unknown>)?.name ?? (o as Record<string, unknown>)?.label ?? ''),
          )
          .filter((s) => s.length > 0)
      : [],
  }));
}

// ── Statuses & workflow ──────────────────────────────────────────────────────

export interface WorkflowItem {
  id: string;
  name: string;
  /** A status_group_def code — the four built-ins plus admin-added groups. */
  status_group: string;
  color: string;
  position: number;
  is_archive: boolean;
  /** 0091: "Managers only" — a request-mode person is never offered it. */
  request_hidden: boolean;
  /** Live work orders sitting at this status right now. */
  wo_count: number;
}

export async function listWorkflow(): Promise<WorkflowItem[]> {
  const res = await query<WorkflowItem>(
    `SELECT s.id, s.name, s.status_group::text AS status_group, s.color,
            s.position, s.is_archive, s.request_hidden,
            (SELECT COUNT(*)::int FROM task t
              WHERE t.status_id = s.id AND t.deleted_at IS NULL) AS wo_count
       FROM status s
      ORDER BY s.position ASC`,
  );
  return res.rows;
}

// ── Trash ────────────────────────────────────────────────────────────────────

export interface TrashItem {
  id: string;
  wo_number: string;
  /** The Client WO #: what the team searches by. */
  ext_name: string | null;
  title: string;
  client: string | null;
  status: string;
  deleted_at: string;
}

export async function listTrash(viewer: ActingPrincipal): Promise<TrashItem[]> {
  const p = new Params();
  const scope = entityTaskSql(viewer, p);
  const res = await query<TrashItem>(
    `SELECT t.id, t.wo_number, t.ext_name, t.title, t.client, s.name AS status,
            to_char((t.deleted_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS deleted_at
       FROM task t
       JOIN status s ON s.id = t.status_id
      WHERE t.deleted_at IS NOT NULL ${scope ? `AND ${scope}` : ''}
      ORDER BY t.deleted_at DESC`,
    p.values,
  );
  return res.rows;
}

export async function restoreTask(id: string, actorId: string): Promise<{ wo_number: string }> {
  const res = await query<{ wo_number: string }>(
    `UPDATE task SET deleted_at = NULL
      WHERE id = $1 AND deleted_at IS NOT NULL
      RETURNING wo_number`,
    [id],
  );
  if (!res.rows[0]) throw new ApiError('NOT_FOUND', 'That work order is not in the trash');

  await query(
    `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, after)
     VALUES ($1, 'task', $2, 'restored', $3)`,
    [actorId, id, JSON.stringify({ wo_number: res.rows[0].wo_number })],
  );
  return { wo_number: res.rows[0].wo_number };
}

/** Restore several at once (Trash › select, then Restore). One work order that
    is no longer in the trash does not stop the rest. */
export async function restoreTasks(
  ids: string[],
  actorId: string,
): Promise<{ restored: string[]; failed: { id: string; error: string }[] }> {
  const restored: string[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const id of ids) {
    try {
      restored.push((await restoreTask(id, actorId)).wo_number);
    } catch (e) {
      failed.push({ id, error: e instanceof Error ? e.message : 'Could not restore it' });
    }
  }
  return { restored, failed };
}

/**
 * Trash › Delete permanently (Elise, 2026-11-30; super admins only, checked by
 * the route). Each work order goes in its own transaction, with EVERYTHING on
 * it: the tables that reference task(id) ON DELETE CASCADE (visits, messages,
 * attachments, quotes, payment requests, invoices, vendor bills…), the SET
 * NULL ones keep their row without the link, and the legacy `payable` stub
 * (NO ACTION) is deleted first. Money records go too — Elise's call.
 *
 * Kept: the audit trail (activity_log is append-only and has no FK; its rows
 * stay readable in Admin › Audit) plus one `deleted_permanently` row with a
 * snapshot of what went. Not touched: the ClickUp task, the SharePoint folder,
 * Ecotrak (a work order Ecotrak sends again is created again). The stored files
 * (photos, sign-off sheets) are removed from Blob storage after the commit.
 */
export async function purgeTasks(
  ids: string[],
  actorId: string,
): Promise<{ deleted: string[]; failed: { id: string; wo_number: string | null; error: string }[]; files_removed: number }> {
  const deleted: string[] = [];
  const failed: { id: string; wo_number: string | null; error: string }[] = [];
  const keys: string[] = [];
  for (const id of ids) {
    let woNumber: string | null = null;
    try {
      const out = await withTransaction(async (tx) => {
        const cur = await tx.query<{ wo_number: string; title: string; client: string | null; status: string | null; deleted_at: string }>(
          `SELECT t.wo_number, t.title, t.client, s.name AS status, t.deleted_at::text AS deleted_at
             FROM task t LEFT JOIN status s ON s.id = t.status_id
            WHERE t.id = $1 AND t.deleted_at IS NOT NULL
            FOR UPDATE OF t`,
          [id],
        );
        const row = cur.rows[0];
        if (!row) throw new ApiError('NOT_FOUND', 'That work order is not in the trash');
        woNumber = row.wo_number;
        const counts = await tx.query<Record<string, number>>(
          `SELECT
             (SELECT count(*)::int FROM payment_request WHERE task_id = $1) AS payment_requests,
             (SELECT count(*)::int FROM invoice WHERE task_id = $1) AS invoices,
             (SELECT count(*)::int FROM vendor_bill WHERE task_id = $1) AS vendor_bills,
             (SELECT count(*)::int FROM quote WHERE task_id = $1) AS quotes,
             (SELECT count(*)::int FROM wo_visit WHERE task_id = $1) AS visits,
             (SELECT count(*)::int FROM comment WHERE task_id = $1) AS messages,
             (SELECT count(*)::int FROM attachment WHERE task_id = $1) AS files`,
          [id],
        );
        const files = await tx.query<{ k: string }>(
          `SELECT storage_key AS k FROM attachment WHERE task_id = $1 AND storage_key IS NOT NULL
           UNION SELECT storage_key FROM wo_signoff WHERE task_id = $1 AND storage_key IS NOT NULL
           UNION SELECT f.storage_key FROM comment_file f JOIN comment c ON c.id = f.comment_id WHERE c.task_id = $1`,
          [id],
        );
        await tx.query(`UPDATE task SET parent_task_id = NULL WHERE parent_task_id = $1`, [id]);
        await tx.query(`DELETE FROM payable WHERE task_id = $1`, [id]);
        await tx.query(`DELETE FROM task WHERE id = $1`, [id]);
        await tx.query(
          `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, before)
           VALUES ($1, 'task', $2, 'deleted_permanently', $3::jsonb)`,
          [actorId, id, JSON.stringify({ ...row, removed: counts.rows[0] ?? {} })],
        );
        return { wo: row.wo_number, keys: files.rows.map((f) => f.k) };
      });
      deleted.push(out.wo);
      keys.push(...out.keys);
    } catch (e) {
      failed.push({ id, wo_number: woNumber, error: e instanceof Error ? e.message : 'Could not delete it' });
    }
  }
  const files_removed = await deleteStoredFiles(keys);
  return { deleted, failed, files_removed };
}

// ── Settings ─────────────────────────────────────────────────────────────────

export interface SettingsResponse {
  auth: {
    mode: 'entra' | 'bypass';
    tenant_id: string | null;
    redirect_uri: string | null;
    session_ttl_hours: number;
    remember_me_days: number;
    invite_only: true;
    /** M16 (UAT Wave D): the real sign-in policy (config.signIn). */
    allowed_domains: string[];
    auto_enrol_role: string;
    auto_enrol_role_label: string;
  };
  server: { node_env: string; web_origin: string; api_port: number; cookie_secure: boolean };
  database: { engine: string; migrations_applied: number; latest_migration: string | null };
  counts: { users: number; roles: number; work_orders: number; statuses: number; fields: number };
}

/**
 * Read-only. Everything here is set by environment variables or by migration,
 * and a settings screen that pretends otherwise would offer edits that silently
 * do nothing. The secret is never included — only whether one is configured.
 */
export async function getSettings(): Promise<SettingsResponse> {
  const migrations = await query<{ n: number; latest: string | null }>(
    `SELECT COUNT(*)::int AS n, MAX(filename) AS latest FROM _migrations`,
  );
  const counts = await query<{
    users: number;
    roles: number;
    work_orders: number;
    statuses: number;
    fields: number;
  }>(
    `SELECT (SELECT COUNT(*)::int FROM principal WHERE kind = 'human')       AS users,
            (SELECT COUNT(*)::int FROM role)                                 AS roles,
            (SELECT COUNT(*)::int FROM task WHERE deleted_at IS NULL)        AS work_orders,
            (SELECT COUNT(*)::int FROM status)                               AS statuses,
            (SELECT COUNT(*)::int FROM field_def WHERE retired_at IS NULL)                            AS fields`,
  );

  const enrol = await query<{ label: string }>(`SELECT label FROM role WHERE code = $1`, [config.signIn.autoEnrolRole]);
  return {
    auth: {
      allowed_domains: [...config.signIn.allowedDomains],
      auto_enrol_role: config.signIn.autoEnrolRole,
      auto_enrol_role_label: enrol.rows[0]?.label ?? config.signIn.autoEnrolRole,
      mode: config.authMode,
      tenant_id: config.entra?.tenantId ?? null,
      redirect_uri: config.entra?.redirectUri ?? null,
      session_ttl_hours: config.sessionTtlHours,
      remember_me_days: config.rememberMeDays,
      invite_only: true,
    },
    server: {
      node_env: config.nodeEnv,
      web_origin: config.webOrigin,
      api_port: config.port,
      cookie_secure: config.cookieSecure,
    },
    database: {
      engine: 'Postgres 16 (node-postgres)',
      migrations_applied: migrations.rows[0].n,
      latest_migration: migrations.rows[0].latest,
    },
    counts: counts.rows[0],
  };
}
