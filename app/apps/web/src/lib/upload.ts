/* Uploading a file to a work order (0043; no size limit since 2026-12-01).
 *
 * The file goes straight from the browser to the private Blob store: the API
 * issues a one-time path and token for this work order (upload-start), the
 * browser puts the file there itself, then the API registers it (POST
 * …/attachments with the path and the API's ticket) after checking what the
 * store holds. Nothing passes through the API's request body, so there is no
 * 4MB ceiling and photos go up at full size, unshrunk. Past 50MB the store
 * takes the file in parts (multipart), retrying a part that fails.
 *
 * The Blob client is loaded on the first upload, so it stays out of the main
 * bundle.
 */

import { ATTACHMENT_ALLOWED_TYPES, VIDEO_TYPE_BY_EXTENSION } from '@theone/shared';
import type { Attachment, AttachmentUpload } from '@theone/shared';
import type { AttachmentUploadTicket } from '@theone/shared';
import {
  addIntakeDraftFile,
  startAttachmentUpload,
  startIntakeDraftFileUpload,
  startMessageFileUpload,
  uploadAttachment,
  type MessageFileRef,
} from '../api/client';
import type { IntakeDraftFile } from '@theone/shared';

/** Past this, the store takes the file in parts. */
const MULTIPART_FROM_BYTES = 50 * 1024 * 1024;

/** A type for a file the browser could not name (HEIC on Windows, often). */
const TYPE_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export function fileContentType(file: File): string {
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
  // 2026-12-02 · a video goes by its ending: browsers name the same file
  // several ways (video/avi, video/msvideo) or not at all (a DVR's .dav).
  const video = VIDEO_TYPE_BY_EXTENSION[ext];
  if (video && (!file.type || !ATTACHMENT_ALLOWED_TYPES.includes(file.type))) return video;
  if (file.type) return file.type;
  return TYPE_BY_EXTENSION[ext] ?? 'application/octet-stream';
}

/** The file picker's `accept`: the types, plus the video endings a browser
    may not match to a type. */
export const UPLOAD_ACCEPT = [...ATTACHMENT_ALLOWED_TYPES, ...Object.keys(VIDEO_TYPE_BY_EXTENSION).map((e) => `.${e}`)].join(',');

/** What a caller says about the file besides the file itself. */
export type UploadExtras = Omit<AttachmentUpload, 'file_name' | 'content_type' | 'data' | 'storage_key' | 'ticket'>;

/** Upload one file to a work order, any size. `onProgress` gets 0–100. */
export async function uploadFile(
  woId: string,
  file: File,
  extras: UploadExtras = {},
  onProgress?: (percent: number) => void,
): Promise<{ item: Attachment }> {
  if (file.size === 0) throw new Error(`${file.name} is empty`);
  const contentType = fileContentType(file);
  const start = await startAttachmentUpload(woId, {
    file_name: file.name,
    content_type: contentType,
    byte_size: file.size,
  });
  await putInStore(start, file, contentType, onProgress);
  return uploadAttachment(woId, {
    ...extras,
    file_name: file.name,
    content_type: contentType,
    storage_key: start.pathname,
    ticket: start.ticket,
  });
}

/** 0205 · one photo, video or file for an internal message: put in the store,
    then named in the message's own POST. */
export async function uploadMessageFile(woId: string, file: File): Promise<MessageFileRef> {
  if (file.size === 0) throw new Error(`${file.name} is empty`);
  const contentType = fileContentType(file);
  const start = await startMessageFileUpload(woId, {
    file_name: file.name,
    content_type: contentType,
    byte_size: file.size,
  });
  await putInStore(start, file, contentType);
  return { file_name: file.name, storage_key: start.pathname, ticket: start.ticket };
}

/** 0232 · one picture or file for an intake draft: put in the store, then
    registered on the draft; Submit files it on the work order as From client. */
export async function uploadDraftFile(draftId: string, file: File): Promise<{ item: IntakeDraftFile }> {
  if (file.size === 0) throw new Error(`${file.name} is empty`);
  const contentType = fileContentType(file);
  const start = await startIntakeDraftFileUpload(draftId, {
    file_name: file.name,
    content_type: contentType,
    byte_size: file.size,
  });
  await putInStore(start, file, contentType);
  return addIntakeDraftFile(draftId, { file_name: file.name, storage_key: start.pathname, ticket: start.ticket });
}

async function putInStore(
  start: AttachmentUploadTicket,
  file: File,
  contentType: string,
  onProgress?: (percent: number) => void,
): Promise<void> {
  const { put } = await import('@vercel/blob/client');
  try {
    await put(start.pathname, file, {
      access: 'private',
      token: start.client_token,
      contentType,
      multipart: file.size > MULTIPART_FROM_BYTES,
      onUploadProgress: onProgress ? (e) => onProgress(Math.round(e.percentage)) : undefined,
    });
  } catch (e) {
    const why = e instanceof Error && e.message ? ` (${e.message.replace(/^Vercel Blob:\s*/i, '')})` : '';
    throw new Error(`${file.name} could not be uploaded${why}. Try again.`);
  }
}
