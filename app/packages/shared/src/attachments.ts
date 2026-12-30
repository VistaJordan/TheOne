import { isDispatcherRole } from './access';
import { seatNamesInclude } from './seatNames';
/**
 * Attachments (0043) — the photos and files on a work order.
 *
 * Proof of work is the whole point: a completed job with no before/after
 * photo is a job somebody has to take on trust. Until now the three upload
 * buttons in the app were disabled, because there was nowhere to put a file.
 *
 * Two rules the browser and the API both hold to:
 *
 *   an upload has no size limit (Elise, 2026-12-01).  The browser sends the
 *   file straight to the private Blob store with a one-time pass the API
 *   issues for that work order (`AttachmentUploadTicket`), then registers it
 *   with the API, which checks the pass and the stored file. Photos go up at
 *   full size; nothing is shrunk. (The serverless request body, about 4.5MB,
 *   used to cap every upload at 4MB.)
 *
 *   a file is exactly as visible as its work order.  Nothing is served from a
 *   storage URL; every read goes back through the API, which checks the work
 *   order's scope first.
 */

/** The largest file the API takes as base64 in a request body: what a
    serverless request can carry. Browser uploads no longer go this way (they
    go straight to storage, no limit); it bounds the old base64 route and the
    files the server fetches itself (a Quo text's picture). */
export const ATTACHMENT_MAX_BYTES = 4 * 1024 * 1024;

/** From client files are what the client sent us, not proof of work: they
    are filed approved as they land, whoever adds them (Elise, 2026-12-01).
    The Done gate never reads a client file. */
export function attachmentLandsApproved(kind: AttachmentKind | null | undefined, fromClient?: boolean): boolean {
  return fromClient === true || kind === 'client';
}

/** Elise, 2026-12-10 · the dispatchers (OM Under Probation, OM, Senior OM)
    never file a picture as From client — not from the Drive tab's button or
    column, not on Add work order, not by approving one into that group. */
export const FROM_CLIENT_DISPATCHER_MESSAGE = 'Dispatchers cannot add files as From client';

export function mayAddFromClient(role: string | null | undefined, isSuperAdmin: boolean): boolean {
  return isSuperAdmin || !isDispatcherRole(role);
}

/** Elise, 2026-12-11 · OM Under Probation does not approve or decline pictures:
    the dispatchers (OM, Senior OM) and the managers do. 2026-12-30: except on a
    work order they are the Assignee of (Support Trainee does not count), where
    they decide every picture. A super admin always may. */
export const PHOTO_REVIEW_BLOCKED_ROLES = ['om_probation'] as const;
export const PHOTO_REVIEW_BLOCKED_MESSAGE = 'OM Under Probation can approve or decline pictures only on work orders they are the Assignee of';
export function mayReviewPhotosByRole(role: string | null | undefined, isSuperAdmin: boolean): boolean {
  return isSuperAdmin || !(PHOTO_REVIEW_BLOCKED_ROLES as readonly string[]).includes(role ?? '');
}
/** …and the exception: the blocked role, sitting in this job's Assignee seat. */
export function mayReviewPhotosAsAssignee(
  role: string | null | undefined,
  assignee: string | null | undefined,
  name: string | null | undefined,
): boolean {
  return (PHOTO_REVIEW_BLOCKED_ROLES as readonly string[]).includes(role ?? '') && seatNamesInclude(assignee, name);
}

/** Elise, 2026-12-11 · Download all on the Drive tab: OP Admin and up
    (ATL, TL, AM, Admin), and super admins. */
export const DRIVE_DOWNLOAD_ALL_ROLES = ['oa', 'atl', 'tl', 'am', 'admin'] as const;
export function mayDownloadAllDrive(role: string | null | undefined, isSuperAdmin: boolean): boolean {
  return isSuperAdmin || (DRIVE_DOWNLOAD_ALL_ROLES as readonly string[]).includes(role ?? '');
}

/** What may be uploaded. Anything executable is refused: this is a file the
    next person will click on. */
export const ATTACHMENT_ALLOWED_TYPES: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/gif',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  // 2026-12-02 (Elise) · videos: camera footage, a clip from the technician.
  // Uploads go straight to storage with no size limit, so length is no issue.
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-msvideo',
  'video/x-matroska',
  'video/mpeg',
  'video/3gpp',
  'video/x-m4v',
  'video/x-ms-wmv',
  'video/h264',
  'video/x-dav',
];

/** The video type each file ending is uploaded as. Browsers name the same
    file differently (video/avi, video/msvideo, nothing at all for a DVR's
    .dav), so a video is typed by its ending. */
export const VIDEO_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  mpg: 'video/mpeg',
  mpeg: 'video/mpeg',
  '3gp': 'video/3gpp',
  m4v: 'video/x-m4v',
  wmv: 'video/x-ms-wmv',
  h264: 'video/h264',
  '264': 'video/h264',
  dav: 'video/x-dav',
};

export function isImageType(contentType: string | null | undefined): boolean {
  return (contentType ?? '').startsWith('image/');
}

export function isVideoType(contentType: string | null | undefined): boolean {
  return (contentType ?? '').toLowerCase().startsWith('video/');
}

/** Whether a browser can play it in the page (the rest open or download). */
export function isPlayableVideoType(contentType: string | null | undefined): boolean {
  return ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v'].includes((contentType ?? '').toLowerCase());
}

/** A phone clip sent by text (.3gp): no browser plays it with its sound, so the
    page converts it to MP4 when it is opened (Elise, 2026-12-27). The stored
    file stays as it was sent. */
export function isConvertedVideoType(contentType: string | null | undefined): boolean {
  return (contentType ?? '').toLowerCase() === 'video/3gpp';
}

/** Whether the full-size viewer shows it: a picture, or a video that plays. */
export function isViewableType(contentType: string | null | undefined): boolean {
  return isImageType(contentType) || isPlayableVideoType(contentType) || isConvertedVideoType(contentType);
}

// ── Review (0061, rules 1.3.1–1.3.4) ─────────────────────────────────────────
//
// Every upload lands `pending` and is quarantined: only the people who may
// review files (`work_orders/attachments` approve) and the person who
// uploaded it see it. A reviewer approves or declines each one; approving is
// also where the file is named and told apart — before photo, after photo,
// sign-off — because that tag is what the Job is Done gate reads (11.3.4).

export type AttachmentReviewStatus = 'pending' | 'approved' | 'declined';

/** `client` (0106, Elise 2026-10-28) = what the client shared with us; it is
    not proof of work, so Ops Completed never reads it. */
export type AttachmentKind = 'before' | 'after' | 'signoff' | 'client' | 'other';

export const ATTACHMENT_KINDS: readonly AttachmentKind[] = ['before', 'after', 'signoff', 'client', 'other'];

export const ATTACHMENT_KIND_LABEL: Record<AttachmentKind, string> = {
  before: 'Before photo',
  after: 'After photo',
  signoff: 'Sign-off',
  client: 'From client',
  other: 'Other',
};

/** POST …/attachments/:id/review. Approving needs a `kind` unless the file
    already has one; `file_name` renames it on the way through (1.3.3). */
export interface AttachmentReview {
  decision: 'approve' | 'decline';
  kind?: AttachmentKind;
  file_name?: string;
  /** M14 (UAT Wave D): sent only by the full-size viewer; the API refuses a
      decision without it (400 `ATTACHMENT_NOT_VIEWED`). */
  viewed?: boolean;
}

// ── Automatic names (Elise, 2026-11-14) ──────────────────────────────────────
//
// A file filed into a group is renamed by the group: before photos B1, B2…,
// after photos A1, A2…, sign-offs SO1…, client files C1… — numbered per work
// order in the order they are filed, the extension kept. `other` keeps the
// name it came with (or the one the reviewer types).

export const ATTACHMENT_KIND_PREFIX: Partial<Record<AttachmentKind, string>> = {
  before: 'B',
  after: 'A',
  signoff: 'SO',
  client: 'C',
};

/** The extension of a file name, lower-cased with its dot ('.jpg'), or ''. */
export function fileExtension(name: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name.trim());
  return m ? `.${m[1].toLowerCase()}` : '';
}

/** The number in an automatic name of this kind ('A3.jpg' → 3), else null. */
export function autoNameNumber(kind: AttachmentKind, name: string): number | null {
  const prefix = ATTACHMENT_KIND_PREFIX[kind];
  if (!prefix) return null;
  const m = new RegExp(`^${prefix}(\\d+)(?:\\.[A-Za-z0-9]{1,8})?$`, 'i').exec(name.trim());
  return m ? Number(m[1]) : null;
}

/** The next number of a group: one past the highest automatic name already
    used by a file of that kind on the work order (gaps are not reused). */
export function nextAutoNumber(kind: AttachmentKind, namesInKind: readonly string[]): number {
  let max = 0;
  for (const n of namesInKind) {
    const k = autoNameNumber(kind, n);
    if (k !== null && k > max) max = k;
  }
  return max + 1;
}

/** The automatic name for the n-th file of a kind, keeping the original
    extension; null for a kind that is not renamed (`other`). */
export function autoAttachmentName(kind: AttachmentKind, n: number, originalName: string): string | null {
  const prefix = ATTACHMENT_KIND_PREFIX[kind];
  return prefix ? `${prefix}${n}${fileExtension(originalName)}` : null;
}

/** `details.code` when a decision did not come from the viewer (M14). */
export const ATTACHMENT_NOT_VIEWED_CODE = 'ATTACHMENT_NOT_VIEWED';

/** Bag key of rule 11.3.4's BFI_Checkbox (0061 / seed.ts): the job is billed
    for what was incurred, so there is no finished work to photograph. */
export const BFI_KEY = 'Bill For Incurred';

/** A checkbox bag value, read the way the browser's `bool` reads one. */
export function checkboxOn(value: unknown): boolean {
  return value === true || value === 'true' || value === 1;
}

/** Rule 11.3.4, which proof Ops Completed finds absent. `approvedKinds` = the
    kinds of the work order's APPROVED files. A standard job needs an after
    photo and a sign-off (Elise, 2026-12-03); a BFI job a before photo and a
    sign-off. */
export function completionProofMissing(
  bfi: unknown,
  approvedKinds: readonly string[],
): ('after_photo' | 'signoff' | 'bfi_proof')[] {
  if (checkboxOn(bfi)) {
    // Elise, 2026-12-14 · each one named alone: 'bfi_proof' is the before
    // photo, the sign-off is asked as itself (a job with its before photos
    // was told it still needed them).
    const bfiMissing: ('signoff' | 'bfi_proof')[] = [];
    if (!approvedKinds.includes('before')) bfiMissing.push('bfi_proof');
    if (!approvedKinds.includes('signoff')) bfiMissing.push('signoff');
    return bfiMissing;
  }
  const missing: ('after_photo' | 'signoff')[] = [];
  if (!approvedKinds.includes('after')) missing.push('after_photo');
  if (!approvedKinds.includes('signoff')) missing.push('signoff');
  return missing;
}

/** One file on a work order. */
export interface Attachment {
  id: string;
  task_id: string;
  file_name: string;
  content_type: string | null;
  byte_size: number | null;
  /** Client-visible files are the ones that would sync outward (7.x). */
  client_visible: boolean;
  /** Which visit it belongs to (0021), when it was taken on one. */
  visit_id: string | null;
  uploaded_by: { id: string; display_name: string } | null;
  created_at: string;
  /** False for a pre-0043 row: metadata with no file behind it. */
  has_file: boolean;
  /** 0061 · pending until a reviewer approves or declines it. */
  review_status: AttachmentReviewStatus;
  /** What the file is, set at approval. Null while nobody has said. */
  kind: AttachmentKind | null;
  reviewed_by: { id: string; display_name: string } | null;
  reviewed_at: string | null;
}

export interface AttachmentsResponse {
  items: Attachment[];
  /** False when the server has no file storage configured — the UI says so
      instead of offering a button that cannot work. */
  storage_ready: boolean;
  /** Whether the viewer may approve / decline files here (0061). */
  can_review: boolean;
}

/** Step 1 of a direct upload: what the browser is about to send. */
export interface AttachmentUploadStart {
  file_name: string;
  content_type: string;
  byte_size: number;
}

/** The API's answer: where to put the file, the client token the store
    accepts for exactly that path, and the ticket that proves to the API
    (step 3) that it issued the path to this person for this work order. */
export interface AttachmentUploadTicket {
  pathname: string;
  client_token: string;
  ticket: string;
}

/** POST body. Either `storage_key` + `ticket` (the file is already in the
    store, put there by the browser), or `data`, base64 with no data: prefix
    (up to ATTACHMENT_MAX_BYTES). */
export interface AttachmentUpload {
  file_name: string;
  content_type: string;
  data?: string;
  storage_key?: string;
  ticket?: string;
  client_visible?: boolean;
  visit_id?: string | null;
  /** Attached on Add work order: kind "client", approved as it lands. */
  from_client?: boolean;
  /** Elise, 2026-11-19 · dropped on a Drive column (Before, After…): the
      group the reviewer's "What is it?" opens on. The file still waits for
      approval like any upload — except "client", which is filed approved
      (attachmentLandsApproved, 2026-12-01). */
  kind?: AttachmentKind;
}

/** `details.code` when the server has no storage connected yet. */
export const ATTACHMENT_STORAGE_MISSING = 'ATTACHMENT_STORAGE_MISSING';

/** "2.4 MB" / "812 KB" — the size as a person would say it. */
export function formatBytes(n: number | null | undefined): string {
  if (!n || n <= 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** The permission path attachments hang from (0015). */
export const ATTACHMENT_PERM_KEY = 'work_orders/attachments';
