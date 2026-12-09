/* Ecotrak's work-order sheet and files on the Drive tab (Elise, 2026-12-01).
 *
 * What the old Ecotrak → ClickUp automation attached to the ClickUp task: a
 * PDF of the work order as Ecotrak shows it, with its photos. Here it is filed
 * on the work order as a "From client" file, approved as it lands (it is the
 * client's own record, not proof of work), followed by each photo and PDF the
 * client attached on Ecotrak as a file of its own.
 *
 * Once per work order: the mark is "the Ecotrak sync has filed something
 * here" — the sheet is always filed, so one pass always leaves it. Read only
 * against Ecotrak (GETs). Best effort: a picture that cannot be read is left
 * out and the sheet says how many more Ecotrak holds.
 */

import { query } from '../db.js';
import type { EcotrakClient, EcotrakDocument, EcotrakWorkOrder } from '../modules/integrations/ecotrak/client.js';
import { buildEcotrakWoPdf, sniffFileType, type WoPdfImage } from '../modules/integrations/ecotrak/ecotrakPdf.js';

/** Pictures drawn on the sheet, and files filed beside it, at most. */
export const ECOTRAK_PDF_MAX_PHOTOS = 4;
export const ECOTRAK_MAX_FILES = 8;
/** The largest Ecotrak file filed (Elise, 2026-12-01: more than the 4 MB a
 *  browser upload may carry — the server fetches these itself), and the
 *  largest picture drawn on the sheet, so the sheet stays under that limit. */
export const ECOTRAK_FILE_MAX_BYTES = 30 * 1024 * 1024;
export const ECOTRAK_SHEET_PHOTO_MAX_BYTES = 6 * 1024 * 1024;
/** Time allowed to fetch one file of that size. */
const DOWNLOAD_TIMEOUT_MS = 25_000;

const CONTENT_TYPE = { jpg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf' } as const;

export type EcotrakFilesOutcome = 'filed' | 'already' | 'no_storage' | 'switched_off';

/** Has the sync filed this work order's Ecotrak files already? */
export async function ecotrakFilesFiled(taskId: string, actorId: string): Promise<boolean> {
  const r = await query(`SELECT 1 FROM attachment WHERE task_id = $1 AND uploaded_by = $2 LIMIT 1`, [taskId, actorId]);
  return r.rows.length > 0;
}

/** A file name for one Ecotrak document: its description when it has one. */
export function ecotrakFileName(doc: EcotrakDocument, n: number, ext: string): string {
  const said = (doc.description ?? '').replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `${said || `Ecotrak file ${n}`}.${ext}`;
}

export async function fileEcotrakDocuments(
  client: EcotrakClient,
  taskId: string,
  woNumber: string,
  wo: EcotrakWorkOrder,
  actorId: string,
): Promise<{ outcome: EcotrakFilesOutcome; files: number }> {
  const { addSystemAttachment, storageReady } = await import('./attachments.js');
  if (!storageReady()) return { outcome: 'no_storage', files: 0 };
  // 0223 · the sheet and the files each have a switch on the Ecotrak panel.
  const { ecotrakFieldSwitchesNow } = await import('./ecotrakFieldSwitches.js');
  const sw = await ecotrakFieldSwitchesNow();
  if (!sw.sheet && !sw.files) return { outcome: 'switched_off', files: 0 };
  if (await ecotrakFilesFiled(taskId, actorId)) return { outcome: 'already', files: 0 };

  const externalId = String(wo.id);
  let woDocs: EcotrakDocument[] = [];
  let assetDocs: EcotrakDocument[] = [];
  try {
    woDocs = await client.fetchDocuments(externalId);
  } catch {
    // no documents to be had: the sheet alone
  }
  if (wo.asset?.id != null) {
    try {
      assetDocs = await client.fetchAssetAttachments(String(wo.asset.id));
    } catch {
      // the asset's photo is a nicety
    }
  }

  // The work order's own files, read once each: filed one by one below, and
  // its pictures drawn on the sheet.
  const own: Array<{ doc: EcotrakDocument; bytes: Uint8Array; type: 'jpg' | 'png' | 'pdf' }> = [];
  let unread = Math.max(0, woDocs.length - ECOTRAK_MAX_FILES);
  for (const doc of woDocs.slice(0, ECOTRAK_MAX_FILES)) {
    const bytes = await client.downloadDocument(doc, ECOTRAK_FILE_MAX_BYTES, DOWNLOAD_TIMEOUT_MS);
    const type = sniffFileType(bytes);
    if (bytes && type) own.push({ doc, bytes, type });
    else unread++;
  }
  const images: WoPdfImage[] = own
    .filter((f) => f.type !== 'pdf' && f.bytes.byteLength <= ECOTRAK_SHEET_PHOTO_MAX_BYTES)
    .map((f) => ({ bytes: f.bytes, caption: f.doc.description ?? '' }));
  // The asset's photos fill what room the sheet has left.
  for (const doc of assetDocs) {
    if (images.length >= ECOTRAK_PDF_MAX_PHOTOS) break;
    if ((doc.documentType ?? '') !== 'photo') continue;
    const bytes = await client.downloadDocument(doc, ECOTRAK_SHEET_PHOTO_MAX_BYTES, DOWNLOAD_TIMEOUT_MS);
    const type = sniffFileType(bytes);
    if (bytes && (type === 'jpg' || type === 'png')) {
      images.push({ bytes, caption: doc.description || doc.typeDescription || 'Asset' });
    }
  }
  const drawn = images.slice(0, ECOTRAK_PDF_MAX_PHOTOS);
  const ownOnSheet = own.filter((f) => f.type !== 'pdf' && f.bytes.byteLength <= ECOTRAK_SHEET_PHOTO_MAX_BYTES).length;
  const otherDocCount = unread + (images.length - drawn.length) + (own.length - ownOnSheet);

  let files = 0;
  if (sw.sheet) {
    const sheet = await buildEcotrakWoPdf(wo, drawn, { otherDocCount });
    await addSystemAttachment(taskId, woNumber, {
      bytes: Buffer.from(sheet),
      fileName: `Ecotrak WO ${externalId}.pdf`,
      contentType: 'application/pdf',
      kind: 'client',
      actorId,
      via: 'ecotrak',
      approved: true,
      maxBytes: ECOTRAK_FILE_MAX_BYTES,
    });
    files = 1;
  }
  let n = 0;
  for (const f of sw.files ? own : []) {
    n++;
    try {
      await addSystemAttachment(taskId, woNumber, {
        bytes: Buffer.from(f.bytes),
        fileName: ecotrakFileName(f.doc, n, f.type),
        contentType: CONTENT_TYPE[f.type],
        kind: 'client',
        actorId,
        via: 'ecotrak',
        approved: true,
        maxBytes: ECOTRAK_FILE_MAX_BYTES,
      });
      files++;
    } catch {
      // one file refused (too large, storage hiccup): the rest still go
    }
  }
  return { outcome: 'filed', files };
}
