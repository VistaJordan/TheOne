// Attachments (0043) — the photos and files on a work order.
//
// Where files live: a PRIVATE Vercel Blob store, addressed by pathname. The
// URL is never stored and never handed out, because a URL outlives the
// permission that produced it. Every read goes back through the API, which
// resolves the work order's scope first (resolveTaskId, 0026) and only then
// streams the bytes — so a photo is exactly as visible as the work order it
// belongs to, and revoking someone's access to the work order revokes the
// photo with it.
//
// Where the token comes from: BLOB_READ_WRITE_TOKEN, which Vercel sets when a
// Blob store is connected to the project. Without it this module is honest
// rather than broken — `storageReady()` is false, the browser is told so, and
// the upload button explains itself instead of failing on click.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { del, get, head, put } from '@vercel/blob';
import { generateClientTokenFromReadWriteToken } from '@vercel/blob/client';
import {
  ATTACHMENT_ALLOWED_TYPES,
  ATTACHMENT_KINDS,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_STORAGE_MISSING,
  ATTACHMENT_NOT_VIEWED_CODE,
  type Attachment,
  type AttachmentKind,
  type AttachmentReview,
  type AttachmentReviewStatus,
  type AttachmentUpload,
  type AttachmentUploadStart,
  type AttachmentUploadTicket,
  attachmentLandsApproved,
  FROM_CLIENT_DISPATCHER_MESSAGE,
  mayAddFromClient,
  mayReviewPhotosAsAssignee,
  mayReviewPhotosByRole,
  PHOTO_REVIEW_BLOCKED_MESSAGE,
  autoAttachmentName,
  autoNameNumber,
  nextAutoNumber,
} from '@theone/shared';
import { query, withTransaction, type Queryable } from '../db.js';
import { ApiError, badRequest, notFound } from '../errors.js';
import { allowFor, requirePerm } from './permissions.js';
import type { ActingPrincipal } from './activity.js';
import { integrationOn } from './integrations.js';

function token(): string | undefined {
  const t = process.env.BLOB_READ_WRITE_TOKEN;
  return t && t.trim() !== '' ? t : undefined;
}

/** False = no store connected, or file storage switched off in Admin ›
    Integrations (0074); the UI asks for a file only when this is true. */
export function storageReady(): boolean {
  return token() !== undefined && integrationOn('blob');
}

function requireStorage(): string {
  if (!integrationOn('blob')) {
    throw new ApiError('CONFLICT', 'File storage is switched off in Admin › Integrations, so uploads are off', {
      code: ATTACHMENT_STORAGE_MISSING,
    });
  }
  const t = token();
  if (!t) {
    throw new ApiError(
      'CONFLICT',
      'File storage is not connected to this environment yet, so uploads are off',
      { code: ATTACHMENT_STORAGE_MISSING },
    );
  }
  return t;
}

/** Trash › Delete permanently (2026-11-30): remove these stored files, best
    effort. A file that is already gone, or storage that is off or unreachable,
    is skipped; returns how many were removed. */
export async function deleteStoredFiles(keys: string[]): Promise<number> {
  if (keys.length === 0 || !storageReady()) return 0;
  let removed = 0;
  for (const key of keys) {
    try {
      await del(key, { token: requireStorage() });
      removed += 1;
    } catch {
      /* already gone or unreachable: the record is gone either way */
    }
  }
  return removed;
}

// ── Permissions ──────────────────────────────────────────────────────────────
//
// Seeing a file is seeing the work order; adding one is the same act as
// adding an update, and removing one is an edit. The dedicated path lets an
// admin tighten any of the three without touching the rest.

function requireView(p: ActingPrincipal): void {
  requirePerm(p, 'work_orders', 'view', 'You cannot view work orders');
}

function requireAdd(p: ActingPrincipal): void {
  requireView(p);
  requirePerm(p, 'work_orders/attachments', 'create', 'You cannot add files to work orders');
}

function requireRemove(p: ActingPrincipal): void {
  requireView(p);
  requirePerm(p, 'work_orders/attachments', 'delete', 'You cannot remove files from work orders');
}

// ── Review (0061, rules 1.3.1–1.3.4) ─────────────────────────────────────────
//
// An upload is quarantined until someone with `approve` says yes: until then
// it exists for the reviewers and for the person who uploaded it, and for
// nobody else — not in the list, and not as bytes. A declined file stays in
// the same quarantine, so the reviewer can change their mind and the uploader
// can see what happened to it.

/** May this person approve / decline this work order's files? OM Under
    Probation only as its Assignee (mayReviewPhotosAsAssignee), whatever the
    role's grant: 0235 turned that off for the role. */
export async function canReviewAttachments(p: ActingPrincipal, taskId: string): Promise<boolean> {
  if (mayReviewPhotosByRole(p.role, p.isSuperAdmin)) return allowFor(p)('work_orders/attachments', 'approve');
  const res = await query<{ assignee: string | null }>(`SELECT fields->>'Assignee' AS assignee FROM task WHERE id = $1`, [taskId]);
  return mayReviewPhotosAsAssignee(p.role, res.rows[0]?.assignee, p.name);
}

function visibleTo(row: Row, p: ActingPrincipal, reviewer: boolean): boolean {
  return row.review_status === 'approved' || row.uploaded_by_id === p.id || reviewer;
}

// ── Reading ──────────────────────────────────────────────────────────────────

interface Row {
  id: string;
  task_id: string;
  file_name: string;
  content_type: string | null;
  byte_size: string | number | null;
  client_visible: boolean;
  visit_id: string | null;
  storage_key: string | null;
  uploaded_by_id: string | null;
  uploaded_by_name: string | null;
  created_at: string;
  review_status: AttachmentReviewStatus;
  kind: AttachmentKind | null;
  reviewed_by_id: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
}

const SELECT = `
  SELECT a.id::text AS id,
         a.task_id::text AS task_id,
         a.file_name,
         a.content_type,
         a.byte_size,
         a.client_visible,
         a.visit_id::text AS visit_id,
         a.storage_key,
         a.uploaded_by::text AS uploaded_by_id,
         p.display_name AS uploaded_by_name,
         to_char((a.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
         a.review_status,
         a.kind,
         a.reviewed_by::text AS reviewed_by_id,
         rp.display_name AS reviewed_by_name,
         to_char((a.reviewed_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reviewed_at
    FROM attachment a
    LEFT JOIN principal p ON p.id = a.uploaded_by
    LEFT JOIN principal rp ON rp.id = a.reviewed_by`;

function mapRow(r: Row): Attachment {
  return {
    id: r.id,
    task_id: r.task_id,
    file_name: r.file_name,
    content_type: r.content_type,
    byte_size: r.byte_size === null ? null : Number(r.byte_size),
    client_visible: r.client_visible,
    visit_id: r.visit_id,
    uploaded_by: r.uploaded_by_id
      ? { id: r.uploaded_by_id, display_name: r.uploaded_by_name ?? '—' }
      : null,
    created_at: r.created_at,
    // A row from before 0043 has no file behind it: it is metadata only, and
    // the UI must not offer to open it.
    has_file: Boolean(r.storage_key),
    review_status: r.review_status,
    kind: r.kind,
    reviewed_by: r.reviewed_by_id
      ? { id: r.reviewed_by_id, display_name: r.reviewed_by_name ?? '—' }
      : null,
    reviewed_at: r.reviewed_at,
  };
}

/** The files this person may see: the approved ones, plus — rule 1.3.2 — the
    quarantined ones only for a reviewer or for whoever uploaded them. */
export async function listAttachments(taskId: string, actor: ActingPrincipal): Promise<Attachment[]> {
  requireView(actor);
  const res = await query<Row>(`${SELECT} WHERE a.task_id = $1 ORDER BY a.created_at DESC`, [taskId]);
  const reviewer = await canReviewAttachments(actor, taskId);
  return res.rows.filter((r) => visibleTo(r, actor, reviewer)).map(mapRow);
}

// ── Writing ──────────────────────────────────────────────────────────────────

/** A name that is safe as part of a storage path and as a download name. */
function safeName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? 'file';
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned.slice(0, 120) || 'file';
}

/**
 * Elise, 2026-11-14: a file filed into a group is named by it — B1, B2… for
 * before photos, A1… after, SO1… sign-offs, C1… client files — numbered per
 * work order in the order they are filed (`nextAutoNumber`: one past the
 * highest used, gaps not reused). Runs inside the caller's transaction, which
 * has locked the task row, so two files filed at once never share a number.
 * A file already carrying an automatic name of its kind keeps it; `other`
 * keeps the name it had. Returns the name to store.
 */
async function autoNameFor(
  tx: Queryable,
  taskId: string,
  attachmentId: string | null,
  kind: AttachmentKind,
  currentName: string,
): Promise<string> {
  if (autoAttachmentName(kind, 1, currentName) === null) return currentName;
  if (autoNameNumber(kind, currentName) !== null) return currentName;
  const taken = await tx.query<{ file_name: string }>(
    `SELECT file_name FROM attachment
      WHERE task_id = $1 AND kind = $2 AND ($3::uuid IS NULL OR id <> $3::uuid)`,
    [taskId, kind, attachmentId],
  );
  const n = nextAutoNumber(kind, taken.rows.map((r) => r.file_name));
  return autoAttachmentName(kind, n, currentName) ?? currentName;
}

/** Lock the work order's row so automatic numbers are handed out one at a
    time (NO KEY: see updateWorkOrderFields in woFieldValues.ts). */
async function lockTaskForNaming(tx: Queryable, taskId: string): Promise<void> {
  await tx.query(`SELECT 1 FROM task WHERE id = $1 FOR NO KEY UPDATE`, [taskId]);
}

/** The row just inserted, read in its own statement (see addAttachment). */
async function readInserted(id: string): Promise<Attachment> {
  const res = await query<Row>(`${SELECT} WHERE a.id = $1`, [id]);
  if (!res.rows[0]) throw new ApiError('INTERNAL', 'The file was stored but could not be read back');
  return mapRow(res.rows[0]);
}

// ── Direct uploads (Elise, 2026-12-01: no size limit) ────────────────────────
//
// A serverless request body tops out near 4.5MB, so a file no longer passes
// through the API. Step 1: the API issues a path under the work order's folder
// and a client token the store accepts for exactly that path (an hour, the
// declared type only). Step 2: the browser puts the file there itself, any
// size (multipart past 50MB). Step 3: addAttachment registers it — the ticket
// proves the API issued that path to this person for this work order, `head`
// reads the size and type the store actually holds, and a key already on file
// is refused, so nobody can register a file they did not upload here.

/** How long the browser has to finish putting the file in the store. */
const UPLOAD_TOKEN_MINUTES = 60;

function contentTypeOf(raw: string | null | undefined): string {
  return (raw ?? '').toLowerCase().split(';')[0].trim();
}

function uploadPathname(woNumber: string, fileName: string): string {
  // The work order's number leads the path so the store is browsable by a
  // human in an emergency; the random part keeps two files of the same name
  // apart without a lookup.
  return `work-orders/${safeName(woNumber)}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}-${fileName}`;
}

function uploadTicket(secret: string, taskId: string, actorId: string, pathname: string): string {
  return createHmac('sha256', secret).update(`attachment-upload|${taskId}|${actorId}|${pathname}`).digest('hex');
}

function ticketMatches(secret: string, taskId: string, actorId: string, pathname: string, ticket: string): boolean {
  const want = Buffer.from(uploadTicket(secret, taskId, actorId, pathname), 'hex');
  const got = Buffer.from(/^[0-9a-f]{64}$/i.test(ticket) ? ticket : '', 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Step 1: a path and a client token for one file on this work order. */
export async function startAttachmentUpload(
  taskId: string,
  woNumber: string,
  input: AttachmentUploadStart,
  actor: ActingPrincipal,
): Promise<AttachmentUploadTicket> {
  requireAdd(actor);
  const blobToken = requireStorage();
  const contentType = contentTypeOf(input.content_type);
  if (!ATTACHMENT_ALLOWED_TYPES.includes(contentType)) {
    throw badRequest(`Files of type "${contentType || 'unknown'}" cannot be uploaded here`);
  }
  if (!(input.byte_size > 0)) throw badRequest('That file is empty');
  const pathname = uploadPathname(woNumber, safeName(input.file_name ?? 'file'));
  const clientToken = await generateClientTokenFromReadWriteToken({
    token: blobToken,
    pathname,
    allowedContentTypes: [contentType],
    addRandomSuffix: false,
    allowOverwrite: false,
    validUntil: Date.now() + UPLOAD_TOKEN_MINUTES * 60_000,
  });
  return { pathname, client_token: clientToken, ticket: uploadTicket(blobToken, taskId, actor.id, pathname) };
}

// ── Files sent in a message (0205) ───────────────────────────────────────────
//
// The same direct upload, for the Messages tab. The route has already asked the
// posting grant; the ticket is signed for a message ("message:<person>"), so it
// cannot register a Drive file, nor a Drive ticket a message's.

export async function startMessageFileUpload(
  taskId: string,
  woNumber: string,
  input: AttachmentUploadStart,
  actorId: string,
): Promise<AttachmentUploadTicket> {
  const blobToken = requireStorage();
  const contentType = contentTypeOf(input.content_type);
  if (!ATTACHMENT_ALLOWED_TYPES.includes(contentType)) {
    throw badRequest(`Files of type "${contentType || 'unknown'}" cannot be sent in a message`);
  }
  const pathname = uploadPathname(woNumber, safeName(input.file_name));
  const clientToken = await generateClientTokenFromReadWriteToken({
    token: blobToken,
    pathname,
    allowedContentTypes: [contentType],
    addRandomSuffix: false,
    allowOverwrite: false,
    validUntil: Date.now() + UPLOAD_TOKEN_MINUTES * 60_000,
  });
  return { pathname, client_token: clientToken, ticket: uploadTicket(blobToken, taskId, `message:${actorId}`, pathname) };
}

/** What the store holds for a file a message is about to carry. */
export async function claimMessageFile(
  taskId: string,
  actorId: string,
  f: { file_name: string; storage_key: string; ticket: string },
): Promise<{ file_name: string; storage_key: string; content_type: string; byte_size: number }> {
  const blobToken = requireStorage();
  if (!ticketMatches(blobToken, taskId, `message:${actorId}`, f.storage_key, f.ticket)) {
    throw badRequest('That upload was not started on this work order — add the file again');
  }
  let stored: { size: number; contentType: string };
  try {
    stored = await head(f.storage_key, { token: blobToken });
  } catch {
    throw badRequest(`${f.file_name} did not reach storage — add it again`);
  }
  const contentType = contentTypeOf(stored.contentType);
  if (!(stored.size > 0) || !ATTACHMENT_ALLOWED_TYPES.includes(contentType)) throw badRequest(`${f.file_name} cannot be sent`);
  return { file_name: safeName(f.file_name), storage_key: f.storage_key, content_type: contentType, byte_size: stored.size };
}

// ── Files on an intake draft (0232, Elise 2026-12-10) ─────────────────────────
//
// The same direct upload for a draft, which has no work order yet: the path
// sits under the draft's folder and the ticket is signed for the draft
// ("draft:<id>"), so it can register neither a Drive file nor a message's.

export async function startDraftFileUpload(
  draftId: string,
  input: AttachmentUploadStart,
  actorId: string,
): Promise<AttachmentUploadTicket> {
  const blobToken = requireStorage();
  const contentType = contentTypeOf(input.content_type);
  if (!ATTACHMENT_ALLOWED_TYPES.includes(contentType)) {
    throw badRequest(`Files of type "${contentType || 'unknown'}" cannot be uploaded here`);
  }
  if (!(input.byte_size > 0)) throw badRequest('That file is empty');
  const pathname = `intake-drafts/${draftId}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}-${safeName(input.file_name ?? 'file')}`;
  const clientToken = await generateClientTokenFromReadWriteToken({
    token: blobToken,
    pathname,
    allowedContentTypes: [contentType],
    addRandomSuffix: false,
    allowOverwrite: false,
    validUntil: Date.now() + UPLOAD_TOKEN_MINUTES * 60_000,
  });
  return { pathname, client_token: clientToken, ticket: uploadTicket(blobToken, `draft:${draftId}`, actorId, pathname) };
}

/** What the store holds for a file put on a draft. */
export async function claimDraftFile(
  draftId: string,
  actorId: string,
  f: { file_name: string; storage_key: string; ticket: string },
): Promise<{ file_name: string; storage_key: string; content_type: string; byte_size: number }> {
  const blobToken = requireStorage();
  if (
    !f.storage_key.startsWith(`intake-drafts/${draftId}/`) ||
    !ticketMatches(blobToken, `draft:${draftId}`, actorId, f.storage_key, f.ticket)
  ) {
    throw badRequest('That upload was not started on this draft — add the file again');
  }
  let stored: { size: number; contentType: string };
  try {
    stored = await head(f.storage_key, { token: blobToken });
  } catch {
    throw badRequest(`${f.file_name} did not reach storage — add it again`);
  }
  const contentType = contentTypeOf(stored.contentType);
  if (!(stored.size > 0) || !ATTACHMENT_ALLOWED_TYPES.includes(contentType)) throw badRequest(`${f.file_name} cannot be added`);
  return { file_name: safeName(f.file_name), storage_key: f.storage_key, content_type: contentType, byte_size: stored.size };
}

/** The bytes of a stored file; the caller has checked who may read it. */
export async function streamStoredFile(storageKey: string): Promise<ReadableStream> {
  const blob = await get(storageKey, { access: 'private', token: requireStorage() });
  if (!blob || blob.statusCode !== 200 || !blob.stream) throw notFound('That file is no longer in storage');
  return blob.stream;
}

export async function addAttachment(
  taskId: string,
  woNumber: string,
  input: AttachmentUpload,
  actor: ActingPrincipal,
): Promise<Attachment> {
  requireAdd(actor);
  const blobToken = requireStorage();

  let contentType = contentTypeOf(input.content_type);
  if (!ATTACHMENT_ALLOWED_TYPES.includes(contentType)) {
    throw badRequest(`Files of type "${contentType || 'unknown'}" cannot be uploaded here`);
  }

  const fileName = safeName(input.file_name ?? 'file');

  // Elise, 2026-12-01: a From client file — attached on Add work order
  // (`from_client`) or dropped on the Drive tab's From client column — is what
  // the client sent us, not proof of work, so it is filed approved as it
  // lands, named C1, C2…, by whoever adds it (it used to be the work order's
  // creator within an hour only). Every other upload waits for a reviewer
  // (rule 1.3.1).
  const fromClient = attachmentLandsApproved(input.kind ?? null, input.from_client);
  if (fromClient && !mayAddFromClient(actor.role, actor.isSuperAdmin)) {
    throw new ApiError('FORBIDDEN', FROM_CLIENT_DISPATCHER_MESSAGE);
  }
  const reviewStatus = fromClient ? 'approved' : 'pending';

  let storageKey: string;
  let byteSize: number;
  if (input.storage_key) {
    // A direct upload (startAttachmentUpload): the file is in the store already.
    storageKey = input.storage_key;
    if (
      !storageKey.startsWith(`work-orders/${safeName(woNumber)}/`) ||
      !ticketMatches(blobToken, taskId, actor.id, storageKey, input.ticket ?? '')
    ) {
      throw badRequest('That upload was not started on this work order — upload the file again');
    }
    const taken = await query(`SELECT 1 FROM attachment WHERE storage_key = $1 LIMIT 1`, [storageKey]);
    if ((taken.rowCount ?? 0) > 0) throw badRequest('That file is already on the work order');
    let stored: { size: number; contentType: string };
    try {
      stored = await head(storageKey, { token: blobToken });
    } catch {
      throw badRequest('The file did not reach storage — upload it again');
    }
    if (!(stored.size > 0)) throw badRequest('That file is empty');
    const storedType = contentTypeOf(stored.contentType);
    if (storedType && storedType !== contentType) {
      if (!ATTACHMENT_ALLOWED_TYPES.includes(storedType)) {
        throw badRequest(`Files of type "${storedType}" cannot be uploaded here`);
      }
      contentType = storedType;
    }
    byteSize = stored.size;
  } else {
    // The base64 route (a tab opened before 2026-12-01, a script): bounded by
    // what a request body carries.
    let bytes: Buffer;
    try {
      bytes = Buffer.from(input.data ?? '', 'base64');
    } catch {
      throw badRequest('That file could not be read');
    }
    if (bytes.length === 0) throw badRequest('That file is empty');
    if (bytes.length > ATTACHMENT_MAX_BYTES) {
      throw badRequest(
        `That file is larger than ${Math.round(ATTACHMENT_MAX_BYTES / (1024 * 1024))}MB. Reload the page and try again.`,
      );
    }
    const blob = await put(uploadPathname(woNumber, fileName), bytes, {
      access: 'private',
      token: blobToken,
      contentType,
      addRandomSuffix: false,
    });
    storageKey = blob.pathname;
    byteSize = bytes.length;
  }

  // 2026-11-14: INSERT … RETURNING, then read the row back in its own query.
  // An INSERT inside a WITH, read by the same statement's SELECT, cannot see the row it
  // just inserted (one snapshot for the whole statement), so it came back
  // empty and every upload answered 500 after the file and row were stored.
  // A client file is filed as it lands, so it is named as it lands (C1, C2…).
  let storedName = fileName;
  const ins = await withTransaction(async (tx) => {
    if (fromClient) {
      await lockTaskForNaming(tx, taskId);
      storedName = await autoNameFor(tx, taskId, null, 'client', fileName);
    }
    return tx.query<{ id: string }>(
    `INSERT INTO attachment
       (task_id, file_name, storage_key, content_type, byte_size, client_visible, visit_id, uploaded_by,
        review_status, kind, reviewed_by, reviewed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::uuid, $8,
        $9, $10, CASE WHEN $11 THEN $8::uuid END, CASE WHEN $11 THEN now() END)
     RETURNING id::text AS id`,
    [
      taskId,
      storedName,
      storageKey,
      contentType,
      byteSize,
      input.client_visible ?? false,
      input.visit_id ?? null,
      actor.id,
      reviewStatus,
      // 2026-11-19 · a file dropped on a Drive column carries that group while
      // it waits; the reviewer confirms (or changes) it on approval.
      fromClient ? 'client' : (input.kind ?? null),
      fromClient,
    ],
    );
  });

  // Rule 1.2.1: every button leaves a trace. The snapshot carries enough to
  // read the row back after the file itself is gone.
  await query(
    `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
     VALUES ($1, 'task', $2, 'attachment_added', $3, NULL, $4::jsonb)`,
    [
      actor.id,
      taskId,
      `attachment:${ins.rows[0].id}`,
      JSON.stringify({
        file_name: storedName,
        ...(storedName !== fileName ? { uploaded_as: fileName } : {}),
        content_type: contentType,
        byte_size: byteSize,
        client_visible: input.client_visible ?? false,
        visit_id: input.visit_id ?? null,
        ...(!fromClient && input.kind ? { dropped_on: input.kind } : {}),
        // 0061 / rule 1.3.1: it waits for a reviewer — unless the client sent it.
        review_status: reviewStatus,
        ...(fromClient ? { kind: 'client', via: input.from_client ? 'create_form' : 'drive' } : {}),
      }),
    ],
  );

  // 0071 · approved as it landed, so it goes to SharePoint like an approval.
  if (fromClient) {
    const { fileAttachment } = await import('./sharepoint.js');
    await fileAttachment(ins.rows[0].id, actor.id);
    await afterFileApproved(taskId, actor.id);
  }

  return readInserted(ins.rows[0].id);
}

/**
 * 0070 · A file a MACHINE files on a work order — the signed sign-off sheet
 * a technician texted back through Quo. Same path, same quarantine (rule
 * 1.3.1: pending until a reviewer approves), but no permission check — the
 * actor is a service principal and the caller has already decided the file
 * belongs here. `kind` is pre-filled so the reviewer only has to say yes.
 * `storageKey` set = the bytes are already in the store under that key
 * (a held reply being claimed); otherwise `bytes` are written now.
 */
export async function addSystemAttachment(
  taskId: string,
  woNumber: string,
  input: {
    bytes?: Buffer; storageKey?: string; byteSize?: number; fileName: string; contentType: string; kind: AttachmentKind; actorId: string; via: string;
    /** 0156: filed approved as it lands (a sheet signed on OBI's own form is
        not a photo anyone has to look at first), named like an approval
        (SO1, SO2…) and copied to SharePoint like one. */
    approved?: boolean;
    /** 2026-12-01: a larger limit than ATTACHMENT_MAX_BYTES. That limit is
        what a browser upload's request body can carry; a file the server
        fetched itself (an Ecotrak photo) does not pass through one. */
    maxBytes?: number;
  },
): Promise<Attachment> {
  const blobToken = requireStorage();
  const contentType = input.contentType.toLowerCase().split(';')[0].trim();
  if (!ATTACHMENT_ALLOWED_TYPES.includes(contentType)) {
    throw badRequest(`Files of type "${contentType || 'unknown'}" cannot be filed here`);
  }
  const fileName = safeName(input.fileName);
  let storageKey = input.storageKey ?? null;
  let byteSize: number;
  if (storageKey) {
    byteSize = input.byteSize ?? 0;
  } else {
    const bytes = input.bytes ?? Buffer.alloc(0);
    if (bytes.length === 0) throw badRequest('That file is empty');
    if (bytes.length > (input.maxBytes ?? ATTACHMENT_MAX_BYTES)) throw badRequest('That file is too large to file');
    const pathname = `work-orders/${safeName(woNumber)}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${fileName}`;
    const blob = await put(pathname, bytes, { access: 'private', token: blobToken, contentType, addRandomSuffix: false });
    storageKey = blob.pathname;
    byteSize = bytes.length;
  }
  const approved = input.approved === true;
  let storedName = fileName;
  const ins = await withTransaction(async (tx) => {
    if (approved) {
      await lockTaskForNaming(tx, taskId);
      storedName = await autoNameFor(tx, taskId, null, input.kind, fileName);
    }
    return tx.query<{ id: string }>(
      `INSERT INTO attachment
         (task_id, file_name, storage_key, content_type, byte_size, client_visible, uploaded_by, kind,
          review_status, reviewed_by, reviewed_at)
       VALUES ($1, $2, $3, $4, $5, false, $6, $7,
          $8, CASE WHEN $9 THEN $6::uuid END, CASE WHEN $9 THEN now() END)
       RETURNING id::text AS id`,
      [taskId, storedName, storageKey, contentType, byteSize, input.actorId, input.kind, approved ? 'approved' : 'pending', approved],
    );
  });
  await query(
    `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
     VALUES ($1, 'task', $2, 'attachment_added', $3, NULL, $4::jsonb)`,
    [
      input.actorId,
      taskId,
      `attachment:${ins.rows[0].id}`,
      JSON.stringify({
        file_name: storedName,
        ...(storedName !== fileName ? { uploaded_as: fileName } : {}),
        content_type: contentType, byte_size: byteSize, client_visible: false, visit_id: null,
        review_status: approved ? 'approved' : 'pending', kind: input.kind, via: input.via,
      }),
    ],
  );
  // 0071 · approved as it landed, so it goes to SharePoint like an approval.
  if (approved) {
    const { fileAttachment } = await import('./sharepoint.js');
    await fileAttachment(ins.rows[0].id, input.actorId);
    await afterFileApproved(taskId, input.actorId);
  }
  return readInserted(ins.rows[0].id);
}

/** The bytes, for the API to stream. Throws 404 for a row with no file. */
export async function readAttachment(
  taskId: string,
  attachmentId: string,
  actor: ActingPrincipal,
): Promise<{ stream: ReadableStream; contentType: string; fileName: string }> {
  requireView(actor);
  const blobToken = requireStorage();

  const res = await query<Row>(`${SELECT} WHERE a.id = $1 AND a.task_id = $2`, [attachmentId, taskId]);
  const row = res.rows[0];
  // A quarantined file answers exactly like a missing one (rule 1.3.2).
  if (!row || !visibleTo(row, actor, await canReviewAttachments(actor, taskId))) throw notFound('No such file');
  if (!row.storage_key) throw notFound('That row has no file behind it');

  const blob = await get(row.storage_key, { access: 'private', token: blobToken });
  if (!blob || blob.statusCode !== 200 || !blob.stream) {
    throw notFound('That file is no longer in storage');
  }

  return {
    stream: blob.stream,
    contentType: row.content_type ?? 'application/octet-stream',
    fileName: row.file_name,
  };
}

/**
 * Rules 1.3.3 / 1.3.4: approve or decline one file. Approving says what the
 * file is (`kind` — required unless it already has one) and may rename it;
 * from then on everyone who can open the work order sees it. Declining keeps
 * it in quarantine. A decision can be reversed by deciding again; each
 * decision is its own audit row.
 */
/** Elise, 2026-12-21 · an approved file may be the last thing a quote
    submitted above the NTE was waiting for (the Quote Ready gate asks for an
    approved before photo): the work order then moves to Quote Ready
    (moveToQuoteReadyAfterPhoto; the gate itself decides whether this file
    was the one). After the commit; never throws. */
async function afterFileApproved(taskId: string, actorId: string): Promise<void> {
  const { moveToQuoteReadyAfterPhoto } = await import('./quotes.js');
  await moveToQuoteReadyAfterPhoto(taskId, actorId);
}

export async function reviewAttachment(
  taskId: string,
  attachmentId: string,
  input: AttachmentReview,
  actor: ActingPrincipal,
): Promise<Attachment> {
  requireView(actor);
  if (!(await canReviewAttachments(actor, taskId))) {
    throw new ApiError(
      'FORBIDDEN',
      mayReviewPhotosByRole(actor.role, actor.isSuperAdmin) ? 'You cannot approve or decline files' : PHOTO_REVIEW_BLOCKED_MESSAGE,
    );
  }
  // M14 (Wave D): a decision is made with the file open full size — the
  // viewer sends `viewed: true` (soft: it pins where the click came from).
  // No maker ≠ checker here: the uploader may approve their own photo.
  if (input.viewed !== true) {
    throw badRequest('Open the file in the viewer (Review) to approve or decline it', { code: ATTACHMENT_NOT_VIEWED_CODE });
  }

  const res = await query<Row>(`${SELECT} WHERE a.id = $1 AND a.task_id = $2`, [attachmentId, taskId]);
  const row = res.rows[0];
  if (!row) throw notFound('No such file');

  const approving = input.decision === 'approve';
  const kind = approving ? (input.kind ?? row.kind) : row.kind;
  if (approving && (!kind || !ATTACHMENT_KINDS.includes(kind))) {
    throw badRequest('Say what this file is — before photo, after photo, sign-off or other — to approve it');
  }
  if (approving && kind === 'client' && row.kind !== 'client' && !mayAddFromClient(actor.role, actor.isSuperAdmin)) {
    throw new ApiError('FORBIDDEN', FROM_CLIENT_DISPATCHER_MESSAGE);
  }
  const typed = input.file_name?.trim() ? safeName(input.file_name) : row.file_name;
  const status: AttachmentReviewStatus = approving ? 'approved' : 'declined';

  // Elise, 2026-11-14: approving into B / A / SO / C names the file by its
  // group (B1, A2…); the typed name is kept only for `other`.
  const fileName = await withTransaction(async (tx) => {
    let name = typed;
    if (approving && kind) {
      await lockTaskForNaming(tx, taskId);
      // The extension comes from the file as it is stored, never a typed name.
      name = await autoNameFor(tx, taskId, attachmentId, kind, row.file_name);
      if (name === row.file_name && autoAttachmentName(kind, 1, row.file_name) === null) name = typed;
    }
    await tx.query(
      `UPDATE attachment
          SET review_status = $2, kind = $3, file_name = $4, reviewed_by = $5, reviewed_at = now()
        WHERE id = $1`,
      [attachmentId, status, kind, name, actor.id],
    );
    return name;
  });

  await query(
    `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
     VALUES ($1, 'task', $2, $3, $4, $5::jsonb, $6::jsonb)`,
    [
      actor.id,
      taskId,
      approving ? 'attachment_approved' : 'attachment_declined',
      `attachment:${attachmentId}`,
      JSON.stringify({ file_name: row.file_name, review_status: row.review_status, kind: row.kind }),
      JSON.stringify({ file_name: fileName, review_status: status, kind }),
    ],
  );

  // 0071 · an approved file goes into the work order's SharePoint folder,
  // when that switch is on. Bounded, never throws; retried hourly.
  if (approving) {
    const { fileAttachment } = await import('./sharepoint.js');
    await fileAttachment(attachmentId, actor.id);
    await afterFileApproved(taskId, actor.id);
  }

  const out = await query<Row>(`${SELECT} WHERE a.id = $1`, [attachmentId]);
  return mapRow(out.rows[0]);
}

export async function removeAttachment(
  taskId: string,
  attachmentId: string,
  actor: ActingPrincipal,
): Promise<void> {
  requireRemove(actor);

  const res = await query<Row>(`${SELECT} WHERE a.id = $1 AND a.task_id = $2`, [attachmentId, taskId]);
  const row = res.rows[0];
  if (!row || !visibleTo(row, actor, await canReviewAttachments(actor, taskId))) throw notFound('No such file');

  // 0244 (Elise, 2026-12-16) · the copy OBI made in SharePoint is asked for in
  // the same commit as the removal, so one never happens without the other.
  await withTransaction(async (tx) => {
    await tx.query(
      `UPDATE sharepoint_file SET removal_requested_at = now(), removal_requested_by = $2::uuid
        WHERE attachment_id = $1::uuid AND removal_requested_at IS NULL`,
      [attachmentId, actor.id],
    );
    await tx.query(`DELETE FROM attachment WHERE id = $1`, [attachmentId]);
    await tx.query(
      `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'attachment_removed', $3, $4::jsonb, NULL)`,
      [
        actor.id,
        taskId,
        `attachment:${attachmentId}`,
        JSON.stringify({ file_name: row.file_name, content_type: row.content_type }),
      ],
    );
  });

  // The row goes whatever happens to the blob: a file left in storage costs
  // pennies, but a row pointing at nothing makes the card lie.
  if (row.storage_key && storageReady()) {
    try {
      await del(row.storage_key, { token: requireStorage() });
    } catch {
      /* already gone, or storage is unreachable — the row still goes */
    }
  }

  // To SharePoint's recycle bin. Bounded, never throws; retried every 10 minutes.
  const { recycleFiledCopy } = await import('./sharepoint.js');
  await recycleFiledCopy(attachmentId);
}
