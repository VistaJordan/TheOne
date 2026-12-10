// Pictures and files on an intake draft (0232, Elise 2026-12-10).
//
// Add work order takes the client's pictures and files; a draft now does too.
// A file goes straight to the private store (startDraftFileUpload, the same
// direct upload as the Drive tab's), is registered on the draft here, and
// waits. Submit hands each one to the new work order as a From client file —
// approved as it lands, named C1, C2…, copied to SharePoint — the create
// form's rule (fileDraftFilesOnTask). Reading one goes through the API, behind
// the draft's own visibility, like every stored file.

import {
  INTAKE_DRAFT_MAX_FILES,
  INTAKE_PERM_KEY,
  FROM_CLIENT_DISPATCHER_MESSAGE,
  mayAddFromClient,
  permAllows,
  type AttachmentUploadStart,
  type AttachmentUploadTicket,
  type IntakeDraftFile,
  type IntakeDraftFilesResponse,
} from '@theone/shared';
import { query } from '../db.js';
import { ApiError, conflict, notFound } from '../errors.js';
import type { ActingPrincipal } from './activity.js';
import { logAdminEvent } from './adminAudit.js';
import {
  addSystemAttachment,
  claimDraftFile,
  deleteStoredFiles,
  startDraftFileUpload,
  storageReady,
  streamStoredFile,
} from './attachments.js';
import { getIntakeDraft, requireIntakeView } from './intake.js';

interface Row {
  id: string;
  file_name: string;
  content_type: string;
  byte_size: string | number;
  created_at: string;
  storage_key: string;
}

const SELECT = `SELECT id::text AS id, file_name, content_type, byte_size, storage_key,
                       to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                  FROM intake_draft_file`;

function mapRow(r: Row): IntakeDraftFile {
  return { id: r.id, file_name: r.file_name, content_type: r.content_type, byte_size: Number(r.byte_size), created_at: r.created_at };
}

/** Adding or removing a file is changing the draft: edit, or create (the
    person who just filed it from Add work order). */
function requireDraftWrite(p: ActingPrincipal): void {
  requireIntakeView(p);
  const ok =
    permAllows(p.perms, INTAKE_PERM_KEY, 'edit', p.isSuperAdmin) ||
    permAllows(p.perms, INTAKE_PERM_KEY, 'create', p.isSuperAdmin);
  if (!ok) throw new ApiError('FORBIDDEN', 'You cannot edit work orders in the intake');
  // The files become From client on the work order, which a dispatcher may not add.
  if (!mayAddFromClient(p.role, p.isSuperAdmin)) throw new ApiError('FORBIDDEN', FROM_CLIENT_DISPATCHER_MESSAGE);
}

async function openDraft(id: string, actor: ActingPrincipal): Promise<void> {
  const d = await getIntakeDraft(id, actor);
  if (d.submitted_at) throw conflict('This draft was already submitted; add files on the work order’s Drive tab');
  if (d.discarded_at) throw conflict('This draft was discarded');
}

export async function listDraftFiles(draftId: string, actor: ActingPrincipal): Promise<IntakeDraftFilesResponse> {
  requireIntakeView(actor);
  await getIntakeDraft(draftId, actor);
  const res = await query<Row>(`${SELECT} WHERE draft_id = $1 ORDER BY created_at, id`, [draftId]);
  return { items: res.rows.map(mapRow), storage_ready: storageReady() };
}

export async function startDraftUpload(
  draftId: string,
  input: AttachmentUploadStart,
  actor: ActingPrincipal,
): Promise<AttachmentUploadTicket> {
  requireDraftWrite(actor);
  await openDraft(draftId, actor);
  await assertRoom(draftId);
  return startDraftFileUpload(draftId, input, actor.id);
}

async function assertRoom(draftId: string): Promise<void> {
  const n = await query<{ n: string }>(`SELECT count(*)::text AS n FROM intake_draft_file WHERE draft_id = $1`, [draftId]);
  if (Number(n.rows[0]?.n ?? 0) >= INTAKE_DRAFT_MAX_FILES) {
    throw conflict(`A draft holds ${INTAKE_DRAFT_MAX_FILES} files at most — add the rest on the work order’s Drive tab`);
  }
}

export async function addDraftFile(
  draftId: string,
  f: { file_name: string; storage_key: string; ticket: string },
  actor: ActingPrincipal,
): Promise<IntakeDraftFile> {
  requireDraftWrite(actor);
  await openDraft(draftId, actor);
  await assertRoom(draftId);
  const file = await claimDraftFile(draftId, actor.id, f);
  const ins = await query<Row>(
    `INSERT INTO intake_draft_file (draft_id, file_name, storage_key, content_type, byte_size, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (storage_key) DO NOTHING
     RETURNING id::text AS id, file_name, content_type, byte_size, storage_key,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at`,
    [draftId, file.file_name, file.storage_key, file.content_type, file.byte_size, actor.id],
  );
  if (!ins.rows[0]) throw conflict('That file is already on the draft');
  const item = mapRow(ins.rows[0]);
  await logAdminEvent({
    actorId: actor.id,
    entity: 'intake_draft',
    entityId: draftId,
    action: 'intake_draft_file_added',
    field: `file:${item.id}`,
    after: { name: item.file_name, file_name: item.file_name, content_type: item.content_type, byte_size: item.byte_size },
  });
  return item;
}

export async function removeDraftFile(draftId: string, fileId: string, actor: ActingPrincipal): Promise<void> {
  requireDraftWrite(actor);
  await openDraft(draftId, actor);
  const del = await query<Row>(
    `DELETE FROM intake_draft_file WHERE id = $1 AND draft_id = $2
     RETURNING id::text AS id, file_name, content_type, byte_size, storage_key, created_at::text AS created_at`,
    [fileId, draftId],
  );
  const row = del.rows[0];
  if (!row) throw notFound('No such file on this draft');
  await logAdminEvent({
    actorId: actor.id,
    entity: 'intake_draft',
    entityId: draftId,
    action: 'intake_draft_file_removed',
    field: `file:${row.id}`,
    before: { name: row.file_name, file_name: row.file_name, content_type: row.content_type, byte_size: Number(row.byte_size) },
  });
  await deleteStoredFiles([row.storage_key]);
}

export async function readDraftFile(
  draftId: string,
  fileId: string,
  actor: ActingPrincipal,
): Promise<{ stream: ReadableStream; contentType: string; fileName: string }> {
  requireIntakeView(actor);
  await getIntakeDraft(draftId, actor);
  const res = await query<Row>(`${SELECT} WHERE id = $1 AND draft_id = $2`, [fileId, draftId]);
  const row = res.rows[0];
  if (!row) throw notFound('No such file on this draft');
  return { stream: await streamStoredFile(row.storage_key), contentType: row.content_type, fileName: row.file_name };
}

/** Submit: each waiting file goes onto the new work order as From client.
    After the work order's commit; a file that fails is left on the draft and
    named in the reply, never undoing the work order. */
export async function fileDraftFilesOnTask(
  draftId: string,
  taskId: string,
  woNumber: string,
  actorId: string,
): Promise<string[]> {
  const res = await query<Row>(
    `${SELECT} WHERE draft_id = $1 AND attachment_id IS NULL ORDER BY created_at, id`,
    [draftId],
  );
  const failed: string[] = [];
  for (const r of res.rows) {
    try {
      const a = await addSystemAttachment(taskId, woNumber, {
        storageKey: r.storage_key,
        byteSize: Number(r.byte_size),
        fileName: r.file_name,
        contentType: r.content_type,
        kind: 'client',
        actorId,
        via: 'intake_draft',
        approved: true,
      });
      await query(`UPDATE intake_draft_file SET attachment_id = $2 WHERE id = $1`, [r.id, a.id]);
    } catch (err) {
      console.error('[intake] a draft file could not be filed', { draft_id: draftId, file_id: r.id, err });
      failed.push(r.file_name);
    }
  }
  return failed;
}
