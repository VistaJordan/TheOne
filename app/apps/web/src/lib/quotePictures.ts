/* The work order's approved before pictures, for the pages after the client's
 * quote (Elise, 2026-12-27). A phone picture is many times larger than its
 * frame on the page, so each is drawn smaller once (never stretched) and kept
 * as a JPEG; one this browser cannot draw (HEIC) is named, never left as an
 * empty frame. */

import type { QueryClient } from '@tanstack/react-query';
import type { Attachment } from '@theone/shared';
import { attachmentUrl, listAttachments } from '../api/client';

/** Longest edge kept: a frame is about 3.7 in wide, so 300 dots an inch. */
const MAX_EDGE = 1100;
export const PICTURES_PER_PAGE = 6;

export interface BeforePicture {
  id: string;
  name: string;
  src: string;
}
export interface BeforePictures {
  items: BeforePicture[];
  /** The names of the pictures that could not be drawn. */
  failed: string[];
}

/** Approved before pictures, in their own order (B1, B2, … B10). `until`: only
    those approved by then (an earlier version of the quote). */
export function beforePictureFiles(files: Attachment[], until?: string): Attachment[] {
  return files
    .filter(
      (f) =>
        f.kind === 'before' &&
        f.review_status === 'approved' &&
        f.has_file &&
        (f.content_type ?? '').startsWith('image/') &&
        (!until || !f.reviewed_at || Date.parse(f.reviewed_at) <= Date.parse(until)),
    )
    .sort((a, b) => a.file_name.localeCompare(b.file_name, 'en', { numeric: true }));
}

/** Six to a page. */
export function picturePages<T>(items: T[]): T[][] {
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += PICTURES_PER_PAGE) pages.push(items.slice(i, i + PICTURES_PER_PAGE));
  return pages;
}

export function picturesMissingText(failed: string[]): string | null {
  if (failed.length === 0) return null;
  return `${failed.join(', ')} could not be drawn, so ${failed.length === 1 ? 'it is' : 'they are'} not in the document. Upload ${failed.length === 1 ? 'it' : 'them'} as JPG or PNG on the Drive tab.`;
}

async function drawSmall(url: string): Promise<string> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot draw the picture');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.88);
}

export async function loadBeforePictures(qc: QueryClient, woId: string, until?: string): Promise<BeforePictures> {
  const list = await qc.fetchQuery({ queryKey: ['wo-attachments', woId], queryFn: () => listAttachments(woId) });
  const out: BeforePictures = { items: [], failed: [] };
  // One at a time: full-size phone pictures are heavy to hold together.
  for (const f of beforePictureFiles(list.items, until)) {
    try {
      const src = await qc.fetchQuery({
        queryKey: ['quote-picture', f.id],
        queryFn: () => drawSmall(attachmentUrl(woId, f.id)),
        staleTime: Infinity,
        retry: false,
      });
      out.items.push({ id: f.id, name: f.file_name, src });
    } catch {
      out.failed.push(f.file_name);
    }
  }
  return out;
}
