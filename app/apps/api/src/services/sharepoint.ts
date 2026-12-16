// 0071 · SharePoint folders — the database half.
//
// One folder per client and per work order in the team's library, and the
// approved files of a work order copied into its folder:
//
//   General / Work Orders - 2026 / 2026 - SFM / Bashas / WO#345437406, Phoenix, AZ
//
// How it runs:
//   - Each kind of filing is a switch in Admin › Settings (client_folders,
//     wo_folders, copy_files), off until an admin turns it on. A switch
//     stamps when it was turned on; only records created after that are
//     filed, so switching on never backfills by surprise.
//   - The creating code (Add work order, intake, planned maintenance, the
//     import; Add client; approving a file) calls `fileWorkOrder` /
//     `fileClient` / `fileAttachment` AFTER its commit. Each is bounded and
//     never throws: a failure is written on the row, and the 10-minute sweep
//     (`sweepSharePoint`, the sharepoint-run cron) retries it, up to
//     MAX_ATTEMPTS. The sweep also files anything created by a path that
//     does not call us (the Ecotrak sync, which this module must not touch).
//   - A work-order folder needs its client folder. The client is matched by
//     name against Clients; an unknown name fails with a clear reason rather
//     than spawning a near-duplicate tree beside the real one (the lesson
//     the Ecotrak sync learned).
//   - 2026-12-02 (Elise) · never a second folder for a client: the client's
//     folder is the record's SharePoint folder name, else one found under the
//     entity folder by name (remembered on the record), and a near-miss stops
//     the filing until a person names the folder (resolveClientFolder).
//   - 2026-12-16 (Elise) · a file removed from the Drive tab sends the copy OBI
//     made to SharePoint's recycle bin (recycleFiledCopy, 0244). Nothing else
//     is deleted or renamed: a deleted work order keeps its folder and files; a
//     renamed client keeps its old folder.
//
// The paths are pure (packages/shared/src/sharepoint.ts); the Graph calls are
// lib/graphDrive.ts.

import { get as blobGet } from '@vercel/blob';
import {
  SHAREPOINT_DEFAULTS,
  SHAREPOINT_FROM_CLIENT_FOLDER,
  cleanSharePointSettings,
  closeClientFolderMessage,
  matchClientFolder,
  matchWoFolder,
  missingClientFolderMessage,
  sharePointClientPath,
  sharePointEntityPath,
  sharePointSafeName,
  sharePointWoFolderName,
  sharePointWoNumber,
  sharePointWoPath,
  sharePointYearOf,
  type SharePointConnection,
  type SharePointFileStatus,
  type SharePointFolderKind,
  type SharePointFolderRef,
  type SharePointFolderStatus,
  type SharePointOverview,
  type SharePointSettings,
  type SharePointTestResult,
} from '@theone/shared';
import { SHAREPOINT_LINK_FIELD_KEY } from '@theone/shared';
import { query, withTransaction } from '../db.js';
import { ApiError, conflict } from '../errors.js';
import { ensureFolderPath, forgetDrives, getItemByPath, graphConfigured, itemFromLink, listFolderNames, recycleItem, resolveDrive, uploadFile, type ResolvedDrive } from '../lib/graphDrive.js';
import type { ActingPrincipal } from './activity.js';
import { logAdminEvent } from './adminAudit.js';
import { integrationOn, integrationOnSince } from './integrations.js';
import { allowFor, requirePerm } from './permissions.js';
import { serviceActorId } from './serviceActors.js';
import { logTaskChanges } from './woAudit.js';

const MAX_ATTEMPTS = 36; // six hours of 10-minute runs
/** How many rows one sweep may touch — the cron tick must stay short. */
const SWEEP_BATCH = 40;

// ── Settings ─────────────────────────────────────────────────────────────────

export async function getSharePointSettings(): Promise<SharePointSettings> {
  const res = await query<{ value: unknown }>(`SELECT value FROM sharepoint_setting WHERE key = 'config'`);
  return res.rows[0] ? cleanSharePointSettings(res.rows[0].value) : { ...SHAREPOINT_DEFAULTS };
}

/** A partial save: what is posted is laid over what is stored, then made whole. */
export async function saveSharePointSettings(input: unknown, actor: ActingPrincipal): Promise<SharePointSettings> {
  requirePerm(actor, 'admin/settings', 'edit', 'You cannot change the SharePoint settings');
  const before = await getSharePointSettings();
  const next = cleanSharePointSettings({ ...before, ...(input && typeof input === 'object' ? input : {}) });
  if (JSON.stringify(before) === JSON.stringify(next)) return before;
  await query(
    `INSERT INTO sharepoint_setting (key, value, updated_by) VALUES ('config', $1::jsonb, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [JSON.stringify(next), actor.id],
  );
  // A changed site or library must not be answered from the old cache.
  if (before.site_url !== next.site_url || before.library !== next.library) forgetDrives();
  await logAdminEvent({
    actorId: actor.id,
    entity: 'sharepoint_setting',
    entityId: 'config',
    action: 'sharepoint_settings_updated',
    before: { name: 'SharePoint folders', ...before },
    after: { name: 'SharePoint folders', ...next },
  });
  return next;
}

export function connectionOf(s: SharePointSettings): SharePointConnection {
  const credentials = graphConfigured();
  const site = s.site_url !== null;
  return { credentials, site, ready: credentials && site };
}

/** "Test connection": the site, the library, and the year root readable. */
export async function testSharePoint(actor: ActingPrincipal): Promise<SharePointTestResult> {
  requirePerm(actor, 'admin/settings', 'view', 'Admin › settings is not available to you');
  const s = await getSharePointSettings();
  if (!graphConfigured()) return { ok: false, error: 'No credentials: set SHAREPOINT_TENANT_ID, SHAREPOINT_CLIENT_ID and SHAREPOINT_CLIENT_SECRET on the server.' };
  if (!s.site_url) return { ok: false, error: 'No site URL on file yet.' };
  try {
    forgetDrives();
    const d = await resolveDrive(s.site_url, s.library);
    const root = await getItemByPath(d.driveId, '');
    return { ok: true, site_name: d.siteName, library_name: d.driveName, root_web_url: root?.webUrl ?? d.driveWebUrl };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// ── Rows ─────────────────────────────────────────────────────────────────────

interface FolderRow {
  id: string;
  kind: SharePointFolderKind;
  entity_id: string;
  entity_name: string;
  path: string;
  item_id: string | null;
  web_url: string | null;
  status: SharePointFolderStatus;
  error: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
}

const FOLDER_SELECT = `SELECT id::text AS id, kind, entity_id, entity_name, path, item_id, web_url, status, error, attempts,
                              created_at::text AS created_at, updated_at::text AS updated_at
                         FROM sharepoint_folder`;

function mapFolder(r: FolderRow): SharePointFolderRef {
  return {
    id: r.id,
    kind: r.kind,
    entity_id: r.entity_id,
    entity_name: r.entity_name,
    path: r.path,
    web_url: r.web_url,
    status: r.status,
    error: r.error,
    attempts: Number(r.attempts),
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

async function folderFor(kind: SharePointFolderKind, entityId: string): Promise<FolderRow | null> {
  const res = await query<FolderRow>(`${FOLDER_SELECT} WHERE kind = $1 AND entity_id = $2`, [kind, entityId]);
  return res.rows[0] ?? null;
}

/** A pending row for the record, made or re-armed; returns it. */
async function armFolder(kind: SharePointFolderKind, entityId: string, entityName: string, path: string): Promise<FolderRow> {
  const res = await query<FolderRow>(
    `INSERT INTO sharepoint_folder (kind, entity_id, entity_name, path, status)
     VALUES ($1, $2, $3, $4, 'pending')
     ON CONFLICT (kind, entity_id) DO UPDATE
       SET entity_name = EXCLUDED.entity_name,
           path = CASE WHEN sharepoint_folder.status = 'created' THEN sharepoint_folder.path ELSE EXCLUDED.path END,
           status = CASE WHEN sharepoint_folder.status = 'created' THEN 'created' ELSE 'pending' END,
           error = CASE WHEN sharepoint_folder.status = 'created' THEN sharepoint_folder.error ELSE NULL END
     RETURNING id::text AS id, kind, entity_id, entity_name, path, item_id, web_url, status, error, attempts,
               created_at::text AS created_at, updated_at::text AS updated_at`,
    [kind, entityId, entityName, path],
  );
  return res.rows[0];
}

async function markFolder(id: string, patch: { status: SharePointFolderStatus; error?: string | null; item_id?: string | null; web_url?: string | null; bump?: boolean }): Promise<void> {
  await query(
    `UPDATE sharepoint_folder
        SET status = $2,
            error = $3,
            item_id = COALESCE($4, item_id),
            web_url = COALESCE($5, web_url),
            attempts = attempts + $6
      WHERE id = $1`,
    [id, patch.status, patch.error ?? null, patch.item_id ?? null, patch.web_url ?? null, patch.bump ? 1 : 0],
  );
}

// ── Where a record goes ──────────────────────────────────────────────────────

interface TaskPlace {
  id: string;
  wo_number: string;
  ext_name: string | null;
  client: string | null;
  city: string | null;
  state: string | null;
  billing_entity: string | null;
  date_received: string | null;
  created_at: string;
  deleted_at: string | null;
  fm: string | null;
  /** The SharePoint Link the work order already holds (ClickUp's, or ours). */
  link: string | null;
  /** Synced from Ecotrak: its folder is the one ClickUp makes (2026-12-02). */
  ecotrak: boolean;
}

async function loadTask(taskId: string): Promise<TaskPlace | null> {
  const res = await query<TaskPlace>(
    `SELECT id::text AS id, wo_number, ext_name, client, city, state, billing_entity,
            date_received::text AS date_received, created_at::text AS created_at, deleted_at::text AS deleted_at,
            NULLIF(btrim(fields->>'22. FM'), '') AS fm,
            NULLIF(btrim(fields->>'${SHAREPOINT_LINK_FIELD_KEY}'), '') AS link,
            EXISTS (SELECT 1 FROM cmms_wo_link e WHERE e.task_id = task.id) AS ecotrak
       FROM task WHERE id = $1::uuid`,
    [taskId],
  );
  return res.rows[0] ?? null;
}

interface ClientPlace {
  id: string;
  name: string;
  billing_entity: string | null;
  /** 2026-12-02 · its folder's name in SharePoint, when known. */
  sharepoint_folder: string | null;
}

/** The client on file whose name matches, spelled as the record spells it. */
async function clientByName(name: string): Promise<ClientPlace | null> {
  const res = await query<ClientPlace>(
    `SELECT id::text AS id, name, billing_entity, NULLIF(btrim(sharepoint_folder), '') AS sharepoint_folder FROM client
      WHERE deleted_at IS NULL AND lower(btrim(name)) = lower(btrim($1)) LIMIT 1`,
    [name],
  );
  return res.rows[0] ?? null;
}

async function loadClient(clientId: string): Promise<ClientPlace | null> {
  const res = await query<ClientPlace>(
    `SELECT id::text AS id, name, billing_entity, NULLIF(btrim(sharepoint_folder), '') AS sharepoint_folder
       FROM client WHERE id = $1::uuid AND deleted_at IS NULL`,
    [clientId],
  );
  return res.rows[0] ?? null;
}

/** Where it goes. `entityPath` + the client's folder + `leaf` (the work
    order's folder name; '' for a client) is `path`. `client` is the record,
    whose `sharepoint_folder` (when set) names the client's folder; when it is
    not set, the folder is looked for under `entityPath` before one is made
    (`resolveClientFolder`). */
type Plan =
  | { ok: true; path: string; clientPath: string; name: string; entityPath: string; client: ClientPlace; leaf: string; woNumber: string | null }
  | { ok: false; why: string; skip: boolean; name: string };

/** Where a work order's folder goes, or why it cannot go anywhere. */
async function planTask(s: SharePointSettings, t: TaskPlace): Promise<Plan> {
  const name = t.wo_number;
  const entity = (t.billing_entity ?? '').trim();
  if (entity === '') return { ok: false, why: 'The work order has no billing entity (21. Comp)', skip: false, name };
  const clientName = (t.client ?? t.fm ?? '').trim();
  if (clientName === '') return { ok: false, why: 'The work order has no client', skip: false, name };
  const client = await clientByName(clientName);
  if (!client) return { ok: false, why: `No client named "${clientName}" is on file — add it under Clients`, skip: false, name };
  const year = sharePointYearOf(t.date_received, t.created_at);
  const place = { year, entity, client: client.sharepoint_folder ?? client.name };
  const wo = { ...place, number: sharePointWoNumber(t.wo_number, t.ext_name), city: t.city, state: t.state };
  return {
    ok: true,
    name,
    clientPath: sharePointClientPath(s, place),
    path: sharePointWoPath(s, wo),
    entityPath: sharePointEntityPath(s, year, entity),
    client,
    leaf: sharePointWoFolderName(s, wo),
    woNumber: wo.number,
  };
}

function planClient(s: SharePointSettings, c: ClientPlace, now = new Date()): Plan {
  const entity = (c.billing_entity ?? '').trim();
  if (entity === '') return { ok: false, why: 'The client has no billing entity — set one on its record', skip: true, name: c.name };
  const year = now.getUTCFullYear();
  const path = sharePointClientPath(s, { year, entity, client: c.sharepoint_folder ?? c.name });
  return { ok: true, name: c.name, path, clientPath: path, entityPath: sharePointEntityPath(s, year, entity), client: c, leaf: '', woNumber: null };
}

/**
 * 2026-12-02 (Elise) · never a second folder for a client. With no
 * SharePoint folder on the client record, the folders under the entity folder
 * are read (`matchClientFolder`): the same name is used, and remembered on the
 * client so the next work order goes straight there; a close one stops the
 * filing with a sentence for a person to settle on the client record, and so
 * does none — a client folder is made only under the name a person wrote on
 * the record. Returns the full path.
 */
async function resolveClientFolder(driveId: string, plan: Extract<Plan, { ok: true }>, actorId: string | null): Promise<string> {
  const clientFolder = await resolveClientSegment(driveId, plan, actorId);
  const clientPath = [plan.entityPath, sharePointSafeName(clientFolder)].filter((p) => p !== '').join('/');
  if (plan.leaf === '') return clientPath;
  // The work order's own folder, when the client folder already holds one
  // under its number spelled another way ("WO#8133555, Hurricane,WV"): use it.
  if (plan.woNumber) {
    const existing = matchWoFolder(plan.woNumber, await listFolderNames(driveId, clientPath));
    if (existing) return `${clientPath}/${existing}`;
  }
  return `${clientPath}/${plan.leaf}`;
}

/** The client's folder name under the entity folder (see resolveClientFolder). */
async function resolveClientSegment(driveId: string, plan: Extract<Plan, { ok: true }>, actorId: string | null): Promise<string> {
  if (plan.client.sharepoint_folder) return plan.client.sharepoint_folder;
  const folders = await listFolderNames(driveId, plan.entityPath);
  const m = matchClientFolder(plan.client.name, folders);
  if (m.kind === 'close') throw new Error(closeClientFolderMessage(plan.client.name, m.folders, plan.entityPath));
  if (m.kind === 'same') {
    try {
      const upd = await query(
        `UPDATE client SET sharepoint_folder = $2, updated_at = now()
          WHERE id = $1::uuid AND NULLIF(btrim(sharepoint_folder), '') IS NULL`,
        [plan.client.id, m.folder],
      );
      if ((upd.rowCount ?? 0) > 0) {
        await logAdminEvent({
          actorId: actorId ?? (await serviceActorId('SharePoint', 'SP')),
          entity: 'client',
          entityId: plan.client.id,
          action: 'client_updated',
          before: { name: plan.client.name, sharepoint_folder: null },
          after: { name: plan.client.name, sharepoint_folder: m.folder, via: 'sharepoint', found_under: plan.entityPath },
        });
      }
    } catch (e) {
      console.error('[sharepoint] remembering the client folder failed', plan.client.id, e);
    }
    return m.folder;
  }
  throw new Error(missingClientFolderMessage(plan.client.name, plan.entityPath));
}

// ── Making folders ───────────────────────────────────────────────────────────

async function driveFor(s: SharePointSettings): Promise<{ driveId: string; drive: ResolvedDrive }> {
  if (!graphConfigured()) throw new Error('SharePoint credentials are not set on the server');
  if (!s.site_url) throw new Error('No SharePoint site URL is on file');
  const d = await resolveDrive(s.site_url, s.library);
  return { driveId: d.driveId, drive: d };
}

/** Sentence on an Ecotrak work order's row while ClickUp's folder is awaited. */
export const WAITING_FOR_CLICKUP_FOLDER = 'Waiting for the SharePoint link ClickUp makes for Ecotrak work orders';

/**
 * 2026-12-02 (Elise) · a work order that already holds a SharePoint Link (the
 * folder ClickUp's automation made, or an imported one) is filed THERE: the
 * folder the link points to is recorded as its folder, nothing is made. Null
 * when the link is not a folder of the library. Never throws.
 */
async function adoptLinkedFolder(s: SharePointSettings, t: TaskPlace, actorId: string | null): Promise<FolderRow | null> {
  if (!t.link) return null;
  try {
    const { drive } = await driveFor(s);
    const it = await itemFromLink(drive, t.link);
    if (!it?.folder) return null;
    const row = await armFolder('work_order', t.id, t.wo_number, it.path);
    await query(
      `UPDATE sharepoint_folder SET path = $2, status = 'created', error = NULL, item_id = $3, web_url = $4, updated_at = now()
        WHERE id = $1`,
      [row.id, it.path, it.id, it.webUrl],
    );
    await query(
      `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'sharepoint_folder_linked', 'sharepoint:folder', NULL, $3::jsonb)`,
      [actorId ?? (await serviceActorId('SharePoint', 'SP')), t.id, JSON.stringify({ name: t.wo_number, path: it.path, web_url: it.webUrl, from: 'sharepoint_link' })],
    );
    return await folderFor('work_order', t.id);
  } catch (e) {
    console.error('[sharepoint] adopting the linked folder failed', t.id, e);
    return null;
  }
}

function errText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.length > 500 ? `${m.slice(0, 497)}…` : m;
}

/**
 * 2026-12-01 (Elise) · the folder OBI made is the work order's SharePoint
 * Link (`28. Sharepoint Link`, the head of the Drive tab). Written only while
 * the field is empty — a link ClickUp gave stays — under the row lock, as an
 * audited change `via: 'sharepoint'`. No automations are dispatched (nothing
 * a rule keys on happened). Never throws.
 */
async function writeFolderLink(taskId: string, webUrl: string | null, actorId: string | null): Promise<void> {
  if (!webUrl) return;
  try {
    const actor = actorId ?? (await serviceActorId('SharePoint', 'SP'));
    await withTransaction(async (tx) => {
      const t = await tx.query<{ fields: Record<string, unknown> | null }>(
        `SELECT fields FROM task WHERE id = $1::uuid FOR NO KEY UPDATE`,
        [taskId],
      );
      if (!t.rows[0]) return;
      const fields = t.rows[0].fields ?? {};
      const raw = fields[SHAREPOINT_LINK_FIELD_KEY];
      if (typeof raw === 'string' && raw.trim() !== '') return;
      const merged = { ...fields, [SHAREPOINT_LINK_FIELD_KEY]: webUrl };
      await tx.query(`UPDATE task SET fields = $1::jsonb, updated_at = now() WHERE id = $2::uuid`, [JSON.stringify(merged), taskId]);
      await logTaskChanges(tx, actor, taskId, [{ field: `fields.${SHAREPOINT_LINK_FIELD_KEY}`, before: null, after: webUrl }], 'sharepoint');
    });
  } catch (e) {
    console.error('[sharepoint] writeFolderLink failed', taskId, e);
  }
}

/** One attempt at a folder row: make the path, record the outcome. */
async function attemptFolder(
  s: SharePointSettings,
  row: FolderRow,
  actorId: string | null,
  plan: Extract<Plan, { ok: true }>,
): Promise<SharePointFolderRef> {
  try {
    const { driveId } = await driveFor(s);
    const path = await resolveClientFolder(driveId, plan, actorId);
    if (path !== row.path) {
      await query(`UPDATE sharepoint_folder SET path = $2, updated_at = now() WHERE id = $1`, [row.id, path]);
      row = { ...row, path };
    }
    const item = await ensureFolderPath(driveId, row.path);
    await markFolder(row.id, { status: 'created', error: null, item_id: item.id, web_url: item.webUrl, bump: true });
    if (row.kind === 'work_order') await writeFolderLink(row.entity_id, item.webUrl, actorId);
    await query(
      `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, $2, $3, 'sharepoint_folder_created', 'sharepoint:folder', NULL, $4::jsonb)`,
      [
        actorId ?? (await serviceActorId('SharePoint', 'SP')),
        row.kind === 'work_order' ? 'task' : 'client',
        row.entity_id,
        JSON.stringify({ name: row.entity_name, path: row.path, web_url: item.webUrl, kind: row.kind }),
      ],
    );
  } catch (e) {
    await markFolder(row.id, { status: 'failed', error: errText(e), bump: true });
  }
  const after = await query<FolderRow>(`${FOLDER_SELECT} WHERE id = $1`, [row.id]);
  return mapFolder(after.rows[0]);
}

/**
 * File a work order: its folder (and its client's, which the path includes).
 * Called after the creating transaction commits; never throws. `force` files
 * it even while the switch is off (the "Create folder now" button).
 */
export async function fileWorkOrder(taskId: string, actorId: string | null, force = false): Promise<SharePointFolderRef | null> {
  try {
    if (!integrationOn('sharepoint')) return null; // 0074 · Admin › Integrations
    const s = await getSharePointSettings();
    if (!force && !s.wo_folders) return null;
    const t = await loadTask(taskId);
    if (!t) return null;
    // 2026-12-02 (Elise: "it should only work on the work orders created
    // after it's on") · unforced, nothing created before the later of the
    // Integrations switch and the work-order switch is filed or retried. Only
    // a person's "Create folder now" (force) reaches an older one.
    if (!force) {
      const start = await woStart(s);
      if (!start || !(await createdSince(t.id, start))) return null;
    }
    // 2026-12-02 (Elise) · a work order with a link is filed in that folder;
    // an Ecotrak one never gets a folder from OBI — ClickUp's automation
    // makes it, and its link is read from ClickUp a minute later
    // (fillEcotrakSharePointLinks), which files the work order then.
    const adopted = await adoptLinkedFolder(s, t, actorId);
    if (adopted) return mapFolder(adopted);
    if (t.ecotrak) {
      const row = await armFolder('work_order', t.id, t.wo_number, '');
      if (row.status === 'created') return mapFolder(row);
      await markFolder(row.id, { status: 'pending', error: WAITING_FOR_CLICKUP_FOLDER });
      return mapFolder({ ...row, status: 'pending', error: WAITING_FOR_CLICKUP_FOLDER });
    }
    const plan = await planTask(s, t);
    if (!plan.ok) {
      const row = await armFolder('work_order', t.id, t.wo_number, '');
      if (row.status === 'created') return mapFolder(row);
      await markFolder(row.id, { status: plan.skip ? 'skipped' : 'failed', error: plan.why, bump: true });
      return mapFolder({ ...row, status: plan.skip ? 'skipped' : 'failed', error: plan.why, attempts: row.attempts + 1 });
    }
    const row = await armFolder('work_order', t.id, t.wo_number, plan.path);
    if (row.status === 'created') {
      await writeFolderLink(t.id, row.web_url, actorId);
      return mapFolder(row);
    }
    return await attemptFolder(s, row, actorId, plan);
  } catch (e) {
    console.error('[sharepoint] fileWorkOrder failed', taskId, e);
    return null;
  }
}

/** File a client: its folder under its billing entity. Never throws. */
export async function fileClient(clientId: string, actorId: string | null, force = false): Promise<SharePointFolderRef | null> {
  try {
    const s = await getSharePointSettings();
    if (!force && !s.client_folders) return null;
    const c = await loadClient(clientId);
    if (!c) return null;
    const plan = planClient(s, c);
    if (!plan.ok) {
      const row = await armFolder('client', c.id, c.name, '');
      if (row.status === 'created') return mapFolder(row);
      await markFolder(row.id, { status: plan.skip ? 'skipped' : 'failed', error: plan.why, bump: true });
      return mapFolder({ ...row, status: plan.skip ? 'skipped' : 'failed', error: plan.why, attempts: row.attempts + 1 });
    }
    const row = await armFolder('client', c.id, c.name, plan.path);
    if (row.status === 'created') return mapFolder(row);
    return await attemptFolder(s, row, actorId, plan);
  } catch (e) {
    console.error('[sharepoint] fileClient failed', clientId, e);
    return null;
  }
}

/**
 * 2026-12-02 (Elise) · ClickUp's link has just reached an Ecotrak work order:
 * file it in that folder and copy the approved files that were waiting.
 * Never throws.
 */
export async function fileFromClickUpLink(taskId: string): Promise<void> {
  try {
    if (!integrationOn('sharepoint')) return;
    const made = await fileWorkOrder(taskId, null, true);
    if (made?.status !== 'created') return;
    const waiting = await query<{ id: string }>(
      `SELECT a.id::text AS id FROM attachment a
        WHERE a.task_id = $1::uuid AND a.review_status = 'approved' AND a.storage_key IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM sharepoint_file f WHERE f.attachment_id = a.id AND f.status = 'copied')`,
      [taskId],
    );
    for (const r of waiting.rows) await fileAttachment(r.id, null);
  } catch (e) {
    console.error('[sharepoint] fileFromClickUpLink failed', taskId, e);
  }
}

/**
 * 2026-11-30 (Elise) · whether a new work order gets a folder right now: the
 * Integrations switch on and Settings › a folder per new work order on. The
 * import dialog asks this to offer "Create SharePoint folders". Never throws.
 */
export async function sharePointFoldersOffered(): Promise<boolean> {
  try {
    if (!integrationOn('sharepoint')) return false;
    const s = await getSharePointSettings();
    return s.wo_folders && Boolean(s.wo_folders_since);
  } catch {
    return false;
  }
}

/**
 * 2026-11-30 · work orders that must get no folder (an import that said no):
 * a `skipped` row each, which the sweep never revisits (it looks only for
 * work orders with no row, and retries only pending / failed ones). "Create
 * folder now" re-arms the row like any other.
 */
export async function skipWorkOrderFolders(taskIds: string[], reason: string): Promise<void> {
  if (taskIds.length === 0) return;
  try {
    await query(
      `INSERT INTO sharepoint_folder (kind, entity_id, entity_name, path, status, error)
       SELECT 'work_order', t.id::text, t.wo_number, '', 'skipped', $2
         FROM task t WHERE t.id = ANY($1::uuid[])
       ON CONFLICT (kind, entity_id) DO NOTHING`,
      [taskIds, reason],
    );
  } catch (e) {
    console.error('[sharepoint] skipWorkOrderFolders failed', e);
  }
}

/** The later of a setting's own stamp and the Integrations switch's. Null = none. */
async function laterOfOn(stamp: string | null): Promise<string | null> {
  if (!stamp) return null;
  const onSince = await integrationOnSince('sharepoint');
  return onSince && onSince.getTime() > new Date(stamp).getTime() ? onSince.toISOString() : stamp;
}

/**
 * 2026-11-30 / 2026-12-02 (Elise: "it should only work on the work orders
 * created after it's on") · the moment from which work orders are
 * SharePoint's: every approved file of a work order created since then is
 * copied. An older work order's are copied only when ADDED since
 * `filesAddedFrom` (0196). Null = no start known (nothing is copied).
 */
async function filesStart(s: SharePointSettings): Promise<string | null> {
  return laterOfOn(s.copy_files_since);
}

/**
 * 2026-12-03 (Elise: automatic "for the files added" from now on) · a file
 * added since this moment is copied whatever its work order's age (0196 stamped
 * it). Never earlier than `start`, so turning the switch off and on still
 * starts from when it is on.
 */
async function filesAddedFrom(start: string): Promise<string> {
  const res = await query<{ at: string | null }>(`SELECT value->>'at' AS at FROM sharepoint_setting WHERE key = 'files_from'`);
  const at = res.rows[0]?.at;
  if (!at) return 'infinity';
  return new Date(at).getTime() > new Date(start).getTime() ? at : start;
}

/** Whether an unforced copy may take this file: its work order is recent, it was added recently, or it was asked for. */
async function fileIsCovered(attachmentId: string, start: string): Promise<boolean> {
  const res = await query<{ ok: boolean }>(
    `SELECT (t.created_at >= $2::timestamptz
             OR a.created_at >= $3::timestamptz
             OR EXISTS (SELECT 1 FROM sharepoint_file f WHERE f.attachment_id = a.id AND f.requested)) AS ok
       FROM attachment a JOIN task t ON t.id = a.task_id
      WHERE a.id = $1::uuid`,
    [attachmentId, start, await filesAddedFrom(start)],
  );
  return res.rows[0]?.ok === true;
}

/** Same for folders: the work-order switch and the Integrations switch. */
async function woStart(s: SharePointSettings): Promise<string | null> {
  return laterOfOn(s.wo_folders_since);
}

async function createdSince(taskId: string, start: string): Promise<boolean> {
  const res = await query<{ ok: boolean }>(
    `SELECT (t.created_at >= $2::timestamptz) AS ok FROM task t WHERE t.id = $1::uuid`,
    [taskId, start],
  );
  return res.rows[0]?.ok === true;
}

// ── Files ────────────────────────────────────────────────────────────────────

interface FileRow {
  attachment_id: string;
  task_id: string;
  file_name: string;
  status: SharePointFileStatus;
  error: string | null;
  attempts: number;
  item_id: string | null;
}

interface AttachmentBytes {
  id: string;
  task_id: string;
  file_name: string;
  storage_key: string | null;
  content_type: string | null;
  review_status: string;
  kind: string | null;
}

/** A stored file's bytes (also read by the ClickUp comments, 0166). */
export async function readBlob(storageKey: string): Promise<Buffer> {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) throw new Error('File storage is not connected (BLOB_READ_WRITE_TOKEN)');
  const blob = await blobGet(storageKey, { access: 'private', token });
  if (!blob || blob.statusCode !== 200 || !blob.stream) throw new Error('The file is no longer in storage');
  const chunks: Buffer[] = [];
  const reader = blob.stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/**
 * Copy one approved attachment into its work order's folder (making the
 * folder first when it is not there yet). Called after the approval is
 * written; never throws.
 */
export async function fileAttachment(attachmentId: string, actorId: string | null, force = false): Promise<void> {
  try {
    if (!integrationOn('sharepoint')) return; // 0074 · Admin › Integrations
    const s = await getSharePointSettings();
    if (!force && !s.copy_files) return;
    const a = (
      await query<AttachmentBytes>(
        `SELECT id::text AS id, task_id::text AS task_id, file_name, storage_key, content_type, review_status, kind
           FROM attachment WHERE id = $1::uuid`,
        [attachmentId],
      )
    ).rows[0];
    if (!a || !a.task_id) return;
    if (a.review_status !== 'approved') return;
    if (!force) {
      const start = await filesStart(s);
      if (!start || !(await fileIsCovered(a.id, start))) return;
    }
    const row = (
      await query<FileRow>(
        `INSERT INTO sharepoint_file (attachment_id, task_id, file_name, status)
         VALUES ($1::uuid, $2::uuid, $3, 'pending')
         ON CONFLICT (attachment_id) DO UPDATE
           SET file_name = EXCLUDED.file_name,
               status = CASE WHEN sharepoint_file.status = 'copied' THEN 'copied' ELSE 'pending' END
         RETURNING attachment_id::text AS attachment_id, task_id::text AS task_id, file_name, status, error, attempts, item_id`,
        [a.id, a.task_id, a.file_name],
      )
    ).rows[0];
    if (row.status === 'copied') return;
    // 2026-12-03 · it has a SharePoint id, so it is already there (a run with no
    // person behind it used to fail on the log line AFTER the upload, and every
    // retry added a duplicate).
    if (row.item_id) {
      await query(`UPDATE sharepoint_file SET status = 'copied', error = NULL WHERE attachment_id = $1::uuid`, [a.id]);
      return;
    }
    await attemptFile(s, row, a, actorId);
  } catch (e) {
    console.error('[sharepoint] fileAttachment failed', attachmentId, e);
  }
}

async function attemptFile(s: SharePointSettings, row: FileRow, a: AttachmentBytes, actorId: string | null): Promise<void> {
  const mark = async (status: SharePointFileStatus, error: string | null, extra?: { path: string; item_id: string; web_url: string }) => {
    await query(
      `UPDATE sharepoint_file
          SET status = $2, error = $3, path = COALESCE($4, path), item_id = COALESCE($5, item_id), web_url = COALESCE($6, web_url),
              attempts = attempts + 1
        WHERE attachment_id = $1::uuid`,
      [row.attachment_id, status, error, extra?.path ?? null, extra?.item_id ?? null, extra?.web_url ?? null],
    );
  };
  try {
    if (!a.storage_key) {
      await mark('skipped', 'The row has no file behind it');
      return;
    }
    // The folder first — forced, because a file with nowhere to go is the
    // same failure whichever switch is off.
    let folder = await folderFor('work_order', a.task_id);
    if (!folder || folder.status !== 'created') {
      const made = await fileWorkOrder(a.task_id, actorId, true);
      if (made?.status === 'pending' && made.error === WAITING_FOR_CLICKUP_FOLDER) {
        // Ecotrak: copied when ClickUp's link arrives (fileFromClickUpLink).
        await mark('pending', WAITING_FOR_CLICKUP_FOLDER);
        return;
      }
      if (!made || made.status !== 'created') {
        await mark('failed', made?.error ? `Folder: ${made.error}` : 'The work-order folder could not be made');
        return;
      }
      folder = await folderFor('work_order', a.task_id);
    }
    if (!folder) throw new Error('The work-order folder row vanished');
    const { driveId } = await driveFor(s);
    const bytes = await readBlob(a.storage_key);
    // 2026-12-03 (Elise) · a From client file goes in its own folder inside the
    // work order's, made with the first such file and never before.
    const into = a.kind === 'client' ? `${folder.path}/${SHAREPOINT_FROM_CLIENT_FOLDER}` : folder.path;
    if (into !== folder.path) await ensureFolderPath(driveId, into);
    const item = await uploadFile(driveId, into, a.file_name, bytes, a.content_type ?? 'application/octet-stream');
    await mark('copied', null, { path: `${into}/${item.name}`, item_id: item.id, web_url: item.webUrl });
    await query(
      `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'sharepoint_file_copied', $3, NULL, $4::jsonb)`,
      [actorId ?? (await serviceActorId('SharePoint', 'SP')), a.task_id, `attachment:${a.id}`, JSON.stringify({ file_name: item.name, path: `${into}/${item.name}`, web_url: item.webUrl })],
    );
    await recycleIfRemovedMeanwhile(row.attachment_id);
  } catch (e) {
    await mark('failed', errText(e));
  }
}

// ── Removed from the Drive tab (0244) ────────────────────────────────────────

/** The file was removed while its copy was still going up: the copy goes too.
    A work order deleted for good keeps its files, so the task must be there. */
async function recycleIfRemovedMeanwhile(attachmentId: string): Promise<void> {
  const res = await query(
    `UPDATE sharepoint_file f SET removal_requested_at = COALESCE(f.removal_requested_at, now())
      WHERE f.attachment_id = $1::uuid AND f.removed_at IS NULL
        AND (f.removal_requested_at IS NOT NULL
             OR (NOT EXISTS (SELECT 1 FROM attachment a WHERE a.id = f.attachment_id)
                 AND EXISTS (SELECT 1 FROM task t WHERE t.id = f.task_id)))`,
    [attachmentId],
  );
  if ((res.rowCount ?? 0) > 0) await recycleFiledCopy(attachmentId);
}

/**
 * Send the copy OBI made of a removed file to SharePoint's recycle bin. Acts
 * only on a row whose removal was asked for (written with the removal itself,
 * services/attachments.ts) and that holds the id the upload gave back, so a
 * file a person put in the folder is never touched. Never throws: a failure is
 * kept on the row and the 10-minute run tries again.
 */
export async function recycleFiledCopy(attachmentId: string): Promise<boolean> {
  try {
    if (!integrationOn('sharepoint')) return false; // done once it is back on
    const s = await getSharePointSettings();
    if (!connectionOf(s).ready) return false;
    const row = (
      await query<{ task_id: string; file_name: string; path: string | null; item_id: string; by: string | null }>(
        `SELECT task_id::text AS task_id, file_name, path, item_id, removal_requested_by::text AS by
           FROM sharepoint_file
          WHERE attachment_id = $1::uuid AND removal_requested_at IS NOT NULL AND removed_at IS NULL
            AND item_id IS NOT NULL`,
        [attachmentId],
      )
    ).rows[0];
    if (!row) return false;
    let outcome: 'recycled' | 'gone';
    try {
      const { driveId } = await driveFor(s);
      outcome = await recycleItem(driveId, row.item_id);
    } catch (e) {
      await query(
        `UPDATE sharepoint_file SET removal_attempts = removal_attempts + 1, error = $2
          WHERE attachment_id = $1::uuid AND removed_at IS NULL`,
        [attachmentId, errText(e)],
      );
      return false;
    }
    const done = await query(
      `UPDATE sharepoint_file SET removed_at = now(), removal_attempts = removal_attempts + 1, error = NULL
        WHERE attachment_id = $1::uuid AND removed_at IS NULL`,
      [attachmentId],
    );
    if ((done.rowCount ?? 0) === 0) return false; // another run finished it
    await query(
      `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'sharepoint_file_removed', $3, $4::jsonb, $5::jsonb)`,
      [
        row.by ?? (await serviceActorId('SharePoint', 'SP')),
        row.task_id,
        `attachment:${attachmentId}`,
        JSON.stringify({ file_name: row.file_name, path: row.path }),
        JSON.stringify({ outcome: outcome === 'recycled' ? 'Moved to the SharePoint recycle bin' : 'Was no longer in SharePoint' }),
      ],
    );
    return true;
  } catch (e) {
    console.error('[sharepoint] recycleFiledCopy failed', attachmentId, e);
    return false;
  }
}

// ── The sweep ────────────────────────────────────────────────────────────────

export interface SweepResult {
  folders_tried: number;
  folders_created: number;
  files_tried: number;
  files_copied: number;
  /** Copies of removed files sent to the recycle bin (0244). */
  files_removed: number;
  skipped: 'off' | 'not_ready' | null;
}

/**
 * The 10-minute tick (and the "Run now" button): retry what failed, and file
 * what the switches cover but nothing has filed yet. Bounded per run.
 */
export async function sweepSharePoint(actorId: string | null = null): Promise<SweepResult> {
  const out: SweepResult = { folders_tried: 0, folders_created: 0, files_tried: 0, files_copied: 0, files_removed: 0, skipped: null };
  const s = await getSharePointSettings();
  // 0244 · removals still owed, whatever the three filing switches say. The
  // cron leaves a fresh one to the request that asked for it.
  if (integrationOn('sharepoint') && connectionOf(s).ready) {
    const owed = await query<{ id: string }>(
      `SELECT attachment_id::text AS id FROM sharepoint_file
        WHERE removal_requested_at IS NOT NULL AND removed_at IS NULL AND item_id IS NOT NULL
          AND removal_attempts < $1
          AND ($3::boolean OR updated_at < now() - interval '5 minutes')
        ORDER BY updated_at LIMIT $2`,
      [MAX_ATTEMPTS, SWEEP_BATCH, actorId !== null],
    );
    for (const r of owed.rows) if (await recycleFiledCopy(r.id)) out.files_removed++;
  }
  // 0074 · the master switch in Admin › Integrations outranks the three here.
  if (!integrationOn('sharepoint') || (!s.client_folders && !s.wo_folders && !s.copy_files)) {
    out.skipped = 'off';
    return out;
  }
  if (!connectionOf(s).ready) {
    out.skipped = 'not_ready';
    return out;
  }

  // 0131 · nothing created or approved before the master switch was last
  // turned on is filed: an integration starts from when it is on.
  const onSince = await integrationOnSince('sharepoint');
  const since = (stamp: string | null): string | null => {
    if (!stamp) return null;
    return onSince && onSince.getTime() > new Date(stamp).getTime() ? onSince.toISOString() : stamp;
  };

  // 1. Records the switches cover that have no row yet.
  if (s.client_folders && s.client_folders_since) {
    const fresh = await query<{ id: string }>(
      `SELECT c.id::text AS id FROM client c
        WHERE c.deleted_at IS NULL AND c.created_at >= $1::timestamptz
          AND NOT EXISTS (SELECT 1 FROM sharepoint_folder f WHERE f.kind = 'client' AND f.entity_id = c.id::text)
        ORDER BY c.created_at LIMIT $2`,
      [since(s.client_folders_since), SWEEP_BATCH],
    );
    for (const r of fresh.rows) {
      out.folders_tried++;
      const made = await fileClient(r.id, actorId);
      if (made?.status === 'created') out.folders_created++;
    }
  }
  if (s.wo_folders && s.wo_folders_since) {
    const fresh = await query<{ id: string }>(
      `SELECT t.id::text AS id FROM task t
        WHERE t.deleted_at IS NULL AND t.created_at >= $1::timestamptz
          AND NOT EXISTS (SELECT 1 FROM sharepoint_folder f WHERE f.kind = 'work_order' AND f.entity_id = t.id::text)
          -- 2026-12-01 (Elise) · a work order synced from Ecotrak takes its
          -- SharePoint Link from ClickUp; OBI makes folders only for the work
          -- orders it creates (Add work order, drafts, Entramos, PM, import).
          AND NOT EXISTS (SELECT 1 FROM cmms_wo_link e WHERE e.task_id = t.id)
        ORDER BY t.created_at LIMIT $2`,
      [since(s.wo_folders_since), SWEEP_BATCH],
    );
    for (const r of fresh.rows) {
      out.folders_tried++;
      const made = await fileWorkOrder(r.id, actorId);
      if (made?.status === 'created') out.folders_created++;
    }
  }

  // 2. Rows that failed last time, oldest first, while attempts remain.
  const retry = await query<FolderRow>(
    `${FOLDER_SELECT} WHERE status IN ('pending', 'failed') AND attempts < $1 AND path <> ''
      ORDER BY updated_at LIMIT $2`,
    [MAX_ATTEMPTS, SWEEP_BATCH],
  );
  for (const row of retry.rows) {
    if (row.kind === 'work_order' && !s.wo_folders) continue;
    if (row.kind === 'client' && !s.client_folders) continue;
    out.folders_tried++;
    const made = row.kind === 'work_order' ? await fileWorkOrder(row.entity_id, actorId) : await fileClient(row.entity_id, actorId);
    if (made?.status === 'created') out.folders_created++;
  }
  // A row that failed on its plan (no client on file…) has an empty path:
  // re-plan it, since the client may have been added since.
  const replan = await query<FolderRow>(
    `${FOLDER_SELECT} WHERE status = 'failed' AND attempts < $1 AND path = '' ORDER BY updated_at LIMIT $2`,
    [MAX_ATTEMPTS, SWEEP_BATCH],
  );
  for (const row of replan.rows) {
    if (row.kind === 'work_order' && !s.wo_folders) continue;
    if (row.kind === 'client' && !s.client_folders) continue;
    out.folders_tried++;
    const made = row.kind === 'work_order' ? await fileWorkOrder(row.entity_id, actorId) : await fileClient(row.entity_id, actorId);
    if (made?.status === 'created') out.folders_created++;
  }

  // 2b. 2026-12-01 · folders made before the link was written onto the work
  //     order: fill the SharePoint Link where it is still empty.
  //     Only work orders created since the switch went on (2026-12-02).
  const unlinked = await query<{ entity_id: string; web_url: string }>(
    `SELECT f.entity_id, f.web_url FROM sharepoint_folder f
       JOIN task t ON t.id::text = f.entity_id
      WHERE f.kind = 'work_order' AND f.status = 'created' AND f.web_url IS NOT NULL
        AND COALESCE(btrim(t.fields->>'${SHAREPOINT_LINK_FIELD_KEY}'), '') = ''
        AND t.created_at >= COALESCE($2::timestamptz, 'infinity'::timestamptz)
      ORDER BY f.updated_at DESC LIMIT $1`,
    [SWEEP_BATCH, onSince ? onSince.toISOString() : null],
  );
  for (const r of unlinked.rows) await writeFolderLink(r.entity_id, r.web_url, actorId);

  // 3. Files: approved since the switch went on and never copied, then the
  //    failed ones.
  if (s.copy_files && s.copy_files_since) {
    const addedFrom = await filesAddedFrom(since(s.copy_files_since) ?? s.copy_files_since);
    const fresh = await query<{ id: string }>(
      `SELECT a.id::text AS id FROM attachment a
        JOIN task t ON t.id = a.task_id
        WHERE a.task_id IS NOT NULL AND a.review_status = 'approved' AND a.storage_key IS NOT NULL
          AND COALESCE(a.reviewed_at, a.created_at) >= $1::timestamptz
          -- 2026-12-03 · a work order created since the switch went on, or a
          -- file added since 0196 to any work order.
          AND (t.created_at >= $1::timestamptz OR a.created_at >= $3::timestamptz)
          AND NOT EXISTS (SELECT 1 FROM sharepoint_file f WHERE f.attachment_id = a.id)
          -- Just approved: its own copy is still on the way, a second would duplicate it.
          AND ($4::boolean OR COALESCE(a.reviewed_at, a.created_at) < now() - interval '5 minutes')
        ORDER BY a.created_at LIMIT $2`,
      [since(s.copy_files_since), SWEEP_BATCH, addedFrom, actorId !== null],
    );
    const failed = await query<{ id: string }>(
      `SELECT attachment_id::text AS id FROM sharepoint_file
        WHERE status IN ('pending', 'failed') AND attempts < $1 AND removal_requested_at IS NULL
          AND ($3::boolean OR status = 'failed' OR updated_at < now() - interval '5 minutes')
        ORDER BY requested DESC, updated_at LIMIT $2`,
      [MAX_ATTEMPTS, SWEEP_BATCH, actorId !== null],
    );
    for (const r of [...fresh.rows, ...failed.rows]) {
      out.files_tried++;
      await fileAttachment(r.id, actorId);
    }
    if (out.files_tried > 0) {
      const copied = await query<{ n: number }>(
        `SELECT count(*)::int AS n FROM sharepoint_file WHERE status = 'copied' AND updated_at >= now() - interval '10 minutes'`,
      );
      out.files_copied = copied.rows[0]?.n ?? 0;
    }
  }
  return out;
}

/** "Retry failed": give every failed row its attempts back, then sweep. */
export async function retrySharePoint(actor: ActingPrincipal): Promise<SweepResult> {
  requirePerm(actor, 'admin/settings', 'edit', 'You cannot run the SharePoint filing');
  const folders = await query(`UPDATE sharepoint_folder SET attempts = 0, status = 'pending' WHERE status = 'failed'`);
  const files = await query(`UPDATE sharepoint_file SET attempts = 0, status = 'pending' WHERE status = 'failed' AND removal_requested_at IS NULL`);
  await query(`UPDATE sharepoint_file SET removal_attempts = 0 WHERE removal_requested_at IS NOT NULL AND removed_at IS NULL`);
  // Rule 1.2.1: the Run now button, with how many failed rows it gave back
  // their attempts (`reset` = folders + files; 0 still logs — the sweep ran).
  const resetFolders = folders.rowCount ?? 0;
  const resetFiles = files.rowCount ?? 0;
  await logAdminEvent({
    actorId: actor.id,
    entity: 'sharepoint_setting',
    entityId: 'config',
    action: 'sharepoint_retry_requested',
    after: { name: 'SharePoint folders', reset: resetFolders + resetFiles, folders: resetFolders, files: resetFiles },
  });
  return sweepSharePoint(actor.id);
}

// ── Reads ────────────────────────────────────────────────────────────────────

export async function sharePointOverview(actor: ActingPrincipal): Promise<SharePointOverview> {
  requirePerm(actor, 'admin/settings', 'view', 'Admin › settings is not available to you');
  const settings = await getSharePointSettings();
  const counts: SharePointOverview['counts'] = {
    client: { pending: 0, created: 0, failed: 0, skipped: 0 },
    work_order: { pending: 0, created: 0, failed: 0, skipped: 0 },
  };
  const c = await query<{ kind: SharePointFolderKind; status: SharePointFolderStatus; n: number }>(
    `SELECT kind, status, count(*)::int AS n FROM sharepoint_folder GROUP BY kind, status`,
  );
  for (const r of c.rows) counts[r.kind][r.status] = Number(r.n);
  const files: SharePointOverview['files'] = { pending: 0, copied: 0, failed: 0, skipped: 0 };
  const f = await query<{ status: SharePointFileStatus; n: number }>(`SELECT status, count(*)::int AS n FROM sharepoint_file WHERE removal_requested_at IS NULL GROUP BY status`);
  for (const r of f.rows) files[r.status] = Number(r.n);
  const rem = await query<{ removed: number; pending: number; failed: number }>(
    `SELECT count(*) FILTER (WHERE removed_at IS NOT NULL)::int AS removed,
            count(*) FILTER (WHERE removed_at IS NULL AND removal_attempts = 0)::int AS pending,
            count(*) FILTER (WHERE removed_at IS NULL AND removal_attempts > 0)::int AS failed
       FROM sharepoint_file WHERE removal_requested_at IS NOT NULL AND item_id IS NOT NULL`,
  );
  const recent = await query<FolderRow>(`${FOLDER_SELECT} WHERE status IN ('failed', 'skipped') ORDER BY updated_at DESC LIMIT 12`);
  return {
    settings,
    connection: connectionOf(settings),
    counts,
    files,
    removals: rem.rows[0] ?? { removed: 0, pending: 0, failed: 0 },
    recent_failures: recent.rows.map(mapFolder),
    can_edit: allowFor(actor)('admin/settings', 'edit'),
  };
}

/** The folder of one work order, for the header chip. Null = never filed. */
export async function workOrderFolder(taskId: string): Promise<SharePointFolderRef | null> {
  const row = await folderFor('work_order', taskId);
  return row ? mapFolder(row) : null;
}

export async function clientFolder(clientId: string): Promise<SharePointFolderRef | null> {
  const row = await folderFor('client', clientId);
  return row ? mapFolder(row) : null;
}

/** The "Create folder now" button on a work order: files it whatever the switch says. */
export async function fileWorkOrderNow(taskId: string, actor: ActingPrincipal): Promise<SharePointFolderRef> {
  requirePerm(actor, 'work_orders/attachments', 'create', 'You cannot file this work order');
  const s = await getSharePointSettings();
  if (!connectionOf(s).ready) {
    throw conflict('SharePoint is not connected yet — an admin sets the site and credentials under Admin › Settings', {
      code: 'SHAREPOINT_NOT_READY',
    });
  }
  const made = await fileWorkOrder(taskId, actor.id, true);
  if (!made) throw new ApiError('NOT_FOUND', 'Work order not found');
  return made;
}

/** The same for a client, from its record. */
export async function fileClientNow(clientId: string, actor: ActingPrincipal): Promise<SharePointFolderRef> {
  requirePerm(actor, 'clients', 'edit', 'You cannot file this client');
  const s = await getSharePointSettings();
  if (!connectionOf(s).ready) {
    throw conflict('SharePoint is not connected yet — an admin sets the site and credentials under Admin › Settings', {
      code: 'SHAREPOINT_NOT_READY',
    });
  }
  const made = await fileClient(clientId, actor.id, true);
  if (!made) throw new ApiError('NOT_FOUND', 'Client not found');
  return made;
}
