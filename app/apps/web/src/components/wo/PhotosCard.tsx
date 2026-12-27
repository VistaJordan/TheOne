/* Photos and files on a work order (0043, review since 0061).
 *
 * Every image is fetched back through the API, which re-checks the work
 * order's scope on each read — so a photo is exactly as visible as the work
 * order it sits on, and a link copied out of this page is useless to anyone
 * who cannot open that work order.
 *
 * Rules 1.3.1–1.3.4: an upload lands Pending and is hidden from everyone but
 * the reviewers and the person who uploaded it. A reviewer names it, says
 * what it is (before photo, after photo, sign-off, from client, other) and approves or
 * declines it — one decision per file. Only approved files are drawn in the
 * groups below, and those are what the Job is Done gate reads (11.3.4).
 *
 * 2026-10-27 (Elise) · the approved files sit in three columns side by side —
 * Before · After · Sign-off — with anything else (kind "other", or a
 * non-image marked before / after) listed underneath. The columns stack on a
 * narrow screen.
 *
 * 2026-10-28 (Elise) · a fourth column, From client: the pictures and files
 * the client shares with us (kind "client", 0106). Like a sign-off, any file
 * type belongs there. It is not proof of work — the Done gate never reads it.
 *
 * 2026-11-16 (Elise) · files can be added here too, not only from the
 * message box: Add photo / Upload files in the head, or a drop onto the
 * card. They land Pending (internal) like any upload and the reviewer sorts
 * them into the columns.
 *
 * 2026-11-16 (Elise, UAT #47) · the drop is caught on the whole page while
 * the Drive tab is open, not on the card alone: a file let go just outside
 * the card used to be opened by the browser in place of the app. The
 * listeners sit on the window, so nothing inside (an image link, the grid)
 * can swallow the drag.
 */

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ATTACHMENT_KINDS,
  ATTACHMENT_KIND_LABEL,
  formatBytes,
  isImageType,
  isViewableType,
  type Attachment,
  type AttachmentKind,
  type AttachmentReview,
  mayAddFromClient,
  mayDownloadAllDrive,
} from '@theone/shared';
import type { WorkOrderDetailV2 } from '../../api/client';
import { attachmentUrl, deleteAttachment, listAttachments, reviewAttachment } from '../../api/client';
import { UPLOAD_ACCEPT, uploadFile } from '../../lib/upload';
import { numericDate } from '../../lib/fields';
import { useAuth } from '../../auth/AuthProvider';
import { Icon } from '../Icon';
import { PhotoBrowseViewer, PhotoReviewViewer } from './PhotoReviewViewer';
import { useWoTabActive } from '../../lib/woTabActive';

interface PhotosCardProps {
  wo: WorkOrderDetailV2;
}

/** Real attachments when the work order has any; otherwise the two empty
    groups — the card keeps its shape so the page never collapses. */
export function PhotosCard({ wo }: PhotosCardProps) {
  const woId = wo.id;
  const qc = useQueryClient();
  const { can, actingAs } = useAuth();
  // 2026-12-10 (Elise): dispatchers never file a picture as From client.
  const canFromClient = mayAddFromClient(actingAs?.role, Boolean(actingAs?.is_super_admin));
  const canRemove = can('work_orders/attachments', 'delete');
  const [error, setError] = useState<string | null>(null);
  // M14 (Wave D): the full-size viewer, open on one list (waiting / declined).
  const [viewer, setViewer] = useState<{ list: 'pending' | 'declined'; start: number } | null>(null);
  // 2026-12-11 · the approved photos, full size, ← / → through all of them.
  const [browse, setBrowse] = useState<string | null>(null);
  const canDownloadAll = mayDownloadAllDrive(actingAs?.role, Boolean(actingAs?.is_super_admin));
  const [zipping, setZipping] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ['wo-attachments', woId],
    queryFn: () => listAttachments(woId),
    retry: 0,
  });

  const refresh = () => {
    setError(null);
    void qc.invalidateQueries({ queryKey: ['wo-attachments', woId] });
    void qc.invalidateQueries({ queryKey: ['wo-activity', woId] });
  };

  const remove = useMutation({
    mutationFn: (id: string) => deleteAttachment(woId, id),
    onSuccess: refresh,
    onError: () => setError('That file could not be removed'),
  });

  const review = useMutation({
    mutationFn: (v: { id: string; input: AttachmentReview }) => reviewAttachment(woId, v.id, v.input),
    onSuccess: refresh,
    onError: (err) => setError(err instanceof Error ? err.message : 'That decision could not be saved'),
  });

  const canReview = q.data?.can_review ?? false;
  const items = (q.data?.items ?? []).filter((a) => a.has_file);
  const approved = items.filter((a) => a.review_status === 'approved');
  const pending = items.filter((a) => a.review_status === 'pending');
  const declined = items.filter((a) => a.review_status === 'declined');

  const before = approved.filter((a) => a.kind === 'before' && isImageType(a.content_type));
  const after = approved.filter((a) => a.kind === 'after' && isImageType(a.content_type));
  // A sign-off is a scan or a PDF as often as a photo: any type belongs here.
  const signoff = approved.filter((a) => a.kind === 'signoff');
  const fromClient = approved.filter((a) => a.kind === 'client');
  const files = approved.filter(
    (a) => !before.includes(a) && !after.includes(a) && !signoff.includes(a) && !fromClient.includes(a),
  );

  const onRemove = canRemove ? (id: string) => remove.mutate(id) : undefined;

  // Every approved picture and playable video in the order the columns draw them.
  const browseList = [...before, ...after, ...signoff, ...fromClient, ...files].filter((a) => isViewableType(a.content_type));
  const onOpenPhoto = (id: string) => setBrowse(id);

  /** Elise, 2026-12-11 · Download all (OP Admin and up): every approved file
      on the Drive tab in one .zip, a folder per column. */
  const downloadAll = async () => {
    if (zipping) return;
    setError(null);
    const groups: Array<[string, Attachment[]]> = [
      ['Before', before],
      ['After', after],
      ['Sign-off', signoff],
      ['From client', fromClient],
      ['Other files', files],
    ];
    const total = groups.reduce((n, [, g]) => n + g.length, 0);
    try {
      const { zipSync } = await import('fflate');
      const out: Record<string, Uint8Array> = {};
      let done = 0;
      for (const [folder, list] of groups) {
        const used = new Set<string>();
        for (const a of list) {
          setZipping(`Downloading ${++done} of ${total}…`);
          const res = await fetch(attachmentUrl(woId, a.id), { credentials: 'same-origin' });
          if (!res.ok) throw new Error(`${a.file_name} could not be read (${res.status})`);
          const base = a.file_name.replace(/[\\/:*?"<>|]/g, '_') || 'file';
          let name = base;
          for (let n = 2; used.has(name.toLowerCase()); n++) {
            const dot = base.lastIndexOf('.');
            name = dot > 0 ? `${base.slice(0, dot)} (${n})${base.slice(dot)}` : `${base} (${n})`;
          }
          used.add(name.toLowerCase());
          out[`${folder}/${name}`] = new Uint8Array(await res.arrayBuffer());
        }
      }
      setZipping('Making the .zip…');
      // Pictures and PDFs are already compressed: stored, not squeezed again.
      const zipped = zipSync(out, { level: 0 });
      const blob = new Blob([zipped], { type: 'application/zip' });
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = `${(wo.wo_number || 'Work order').replace(/[\\/:*?"<>|]/g, '_')} - Drive.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The files could not be downloaded');
    } finally {
      setZipping(null);
    }
  };
  const approvedCount = before.length + after.length + signoff.length + fromClient.length + files.length;

  // 2026-11-16 · uploading from the Drive tab itself.
  const canAttach = can('work_orders/attachments', 'create');
  const photoInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const clientInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  // Drag depth, not a boolean: dragenter / dragleave fire for every child.
  const [dragDepth, setDragDepth] = useState(0);
  // 2026-11-19 · the Drive column under the cursor while a file is dragged.
  const [dropKind, setDropKind] = useState<AttachmentKind | null>(null);
  const uploadsClosed = !canAttach
    ? 'Your role cannot add files'
    : q.data && !q.data.storage_ready
      ? 'File storage is not configured on this server'
      : null;

  const sendFiles = async (list: FileList | File[] | null, kind?: AttachmentKind) => {
    if (!list || list.length === 0) return;
    if (uploadsClosed) {
      setError(uploadsClosed);
      return;
    }
    setError(null);
    setUploading(list.length);
    try {
      for (const file of Array.from(list)) {
        // Straight to storage, full size, no limit (2026-12-01). A file
        // dropped on From client is filed approved as it lands.
        await uploadFile(woId, file, { client_visible: false, ...(kind ? { kind } : {}) });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That file did not upload');
    } finally {
      setUploading(0);
      if (photoInput.current) photoInput.current.value = '';
      if (fileInput.current) fileInput.current.value = '';
      if (clientInput.current) clientInput.current.value = '';
      void qc.invalidateQueries({ queryKey: ['wo-attachments', woId] });
      void qc.invalidateQueries({ queryKey: ['wo-activity', woId] });
    }
  };

  // Kept in refs so the window listeners, added once, read today's values.
  const sendRef = useRef(sendFiles);
  sendRef.current = sendFiles;
  const busyRef = useRef(false);
  busyRef.current = uploading > 0;
  const closedRef = useRef<string | null>(null);
  closedRef.current = uploadsClosed;
  // 2026-11-19 · the Drive tab stays mounted while another tab shows; its
  // window-wide drop must not catch a file let go on that other tab.
  const tabActive = useWoTabActive();
  const activeRef = useRef(tabActive);
  activeRef.current = tabActive;

  useEffect(() => {
    const hasFiles = (e: globalThis.DragEvent) =>
      activeRef.current && Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const onEnter = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragDepth((d) => d + 1);
    };
    const onOver = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      // Always prevent the default, or the browser opens the file itself.
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = closedRef.current || busyRef.current ? 'none' : 'copy';
      setDropKind(kindUnder(e.target));
    };
    const onLeave = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      setDragDepth((d) => Math.max(0, d - 1));
    };
    const onDrop = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragDepth(0);
      setDropKind(null);
      // A drop meant for another box (the message composer has its own) is left to it.
      if (e.defaultPrevented && e.target instanceof Element && e.target.closest('.composer')) return;
      if (busyRef.current) return;
      // Dropped on a column: the file carries that group while it waits.
      void sendRef.current(Array.from(e.dataTransfer?.files ?? []), kindUnder(e.target) ?? undefined);
    };
    const reset = () => {
      setDragDepth(0);
      setDropKind(null);
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('dragend', reset);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('dragend', reset);
    };
  }, []);
  const dragging = dragDepth > 0;
  const uploadDisabled = !!uploadsClosed || !q.data || uploading > 0;
  const uploadTitle = (what: string) =>
    uploadsClosed ?? `${what} — or drop files anywhere on this tab`;

  const viewerItems = viewer ? (viewer.list === 'pending' ? pending : declined) : [];

  return (
    <section className={`card photos-card${dragging ? ' is-dragging' : ''}`}>
      {dragging && (
        <div className={`photo-drop-banner${uploadsClosed ? ' is-closed' : ''}`} aria-hidden="true">
          <Icon name={uploadsClosed ? 'alert' : 'upload'} size={14} />
          {uploadsClosed ??
            (dropKind
              ? dropKind === 'client'
                ? `Drop to add as ${ATTACHMENT_KIND_LABEL[dropKind]} — filed straight away, no approval needed`
                : `Drop to add as ${ATTACHMENT_KIND_LABEL[dropKind]} — it waits for approval`
              : 'Drop on a column to file it there, or anywhere else to choose when approving')}
        </div>
      )}
      <div className="card-head">
        <h2 className="card-title">Photos</h2>
        <span className="card-meta">
          {before.length} before · {after.length} after · {signoff.length} sign-off · {fromClient.length} from client
          {files.length > 0 && ` · ${files.length} file${files.length === 1 ? '' : 's'}`}
          {pending.length > 0 && ` · ${pending.length} waiting`}
        </span>
        {canAttach && (
          <div className="photo-actions">
            <input
              ref={photoInput}
              type="file"
              accept="image/*"
              capture="environment"
              hidden
              onChange={(e) => void sendFiles(e.target.files)}
            />
            <input
              ref={fileInput}
              type="file"
              accept={UPLOAD_ACCEPT}
              multiple
              hidden
              onChange={(e) => void sendFiles(e.target.files)}
            />
            <input
              ref={clientInput}
              type="file"
              accept={UPLOAD_ACCEPT}
              multiple
              hidden
              onChange={(e) => void sendFiles(e.target.files, 'client')}
            />
            {uploading > 0 && <span className="card-meta">Uploading {uploading}…</span>}
            <button
              type="button"
              className="btn btn-sm"
              disabled={uploadDisabled}
              title={uploadTitle('Take or pick a photo')}
              onClick={() => photoInput.current?.click()}
            >
              <Icon name="camera" size={12} />
              Add photo
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={uploadDisabled}
              title={uploadTitle('Upload photos, videos or files')}
              onClick={() => fileInput.current?.click()}
            >
              <Icon name="upload" size={12} />
              Upload files
            </button>
            {canFromClient && <button
              type="button"
              className="btn btn-sm"
              disabled={uploadDisabled}
              title={uploadsClosed ?? 'Photos or files the client sent — filed under From client straight away, no approval needed'}
              onClick={() => clientInput.current?.click()}
            >
              <Icon name="upload" size={12} />
              From client
            </button>}
          </div>
        )}
        {canDownloadAll && (
          <div className="photo-actions">
            {zipping && <span className="card-meta">{zipping}</span>}
            <button
              type="button"
              className="btn btn-sm"
              disabled={approvedCount === 0 || zipping !== null}
              title={approvedCount === 0 ? 'No approved files on this work order yet' : 'Every approved file on the Drive tab in one .zip, a folder per column'}
              onClick={() => void downloadAll()}
            >
              <Icon name="download" size={12} />
              Download all
            </button>
          </div>
        )}
      </div>

      {error && <p className="composer-err" role="alert">{error}</p>}

      {q.data && !q.data.storage_ready && (
        <p className="hint">
          <Icon name="alert" size={12} /> File storage is not connected to this environment yet, so
          nothing can be uploaded here.
        </p>
      )}

      {pending.length > 0 && (
        <div className="photo-group">
          <div className="group-label">
            Waiting for approval<span className="sep-dot">·</span>
            <span className="n">{pending.length}</span>
          </div>
          <p className="hint photo-review-note">
            {canReview
              ? 'Hidden from everyone else until approved. Say what each one is, then approve or decline it.'
              : 'Your uploads — hidden from everyone else until a reviewer approves them.'}
          </p>
          <ul className="photo-review-list">
            {pending.map((a, i) => (
              <ReviewRow
                key={a.id}
                woId={woId}
                item={a}
                canReview={canReview}
                busy={review.isPending}
                onOpen={() => setViewer({ list: 'pending', start: i })}
                onRemove={onRemove}
              />
            ))}
          </ul>
        </div>
      )}

      <div className="photo-columns">
        <PhotoColumn
          woId={woId}
          label="Before"
          dropKind="before"
          dropping={dragging && !uploadsClosed ? dropKind === 'before' ? 'over' : 'ready' : null}
          items={before}
          empty="Add a photo here or from the message box — it shows here once approved as a before photo"
          onRemove={onRemove}
          onOpen={onOpenPhoto}
        />
        <PhotoColumn
          woId={woId}
          label="After"
          dropKind="after"
          dropping={dragging && !uploadsClosed ? dropKind === 'after' ? 'over' : 'ready' : null}
          items={after}
          empty="An approved after photo is needed before Ops Completed"
          onRemove={onRemove}
          onOpen={onOpenPhoto}
        />
        <PhotoColumn
          woId={woId}
          label="Sign-off"
          dropKind="signoff"
          dropping={dragging && !uploadsClosed ? dropKind === 'signoff' ? 'over' : 'ready' : null}
          items={signoff}
          empty="The signed sheet shows here once it is approved as a sign-off"
          onRemove={onRemove}
          onOpen={onOpenPhoto}
        />
        <PhotoColumn
          woId={woId}
          label="From client"
          dropKind={canFromClient ? 'client' : undefined}
          dropping={dragging && !uploadsClosed && canFromClient ? dropKind === 'client' ? 'over' : 'ready' : null}
          items={fromClient}
          empty="Pictures and files the client shares show here — no approval needed"
          onRemove={onRemove}
          onOpen={onOpenPhoto}
        />
      </div>

      {files.length > 0 && (
        <div className="photo-group">
          <div className="group-label">
            Other files<span className="sep-dot">·</span>
            <span className="n">{files.length}</span>
          </div>
          <FileList woId={woId} items={files} onRemove={onRemove} onOpen={onOpenPhoto} />
        </div>
      )}

      {declined.length > 0 && (
        <div className="photo-group">
          <div className="group-label">
            Declined<span className="sep-dot">·</span>
            <span className="n">{declined.length}</span>
          </div>
          <ul className="photo-review-list">
            {declined.map((a, i) => (
              <ReviewRow
                key={a.id}
                woId={woId}
                item={a}
                canReview={canReview}
                busy={review.isPending}
                onOpen={() => setViewer({ list: 'declined', start: i })}
                onRemove={onRemove}
              />
            ))}
          </ul>
        </div>
      )}

      {browse && browseList.some((a) => a.id === browse) && (
        <PhotoBrowseViewer
          woId={woId}
          items={browseList}
          start={browseList.findIndex((a) => a.id === browse)}
          onClose={() => setBrowse(null)}
        />
      )}

      {viewer && canReview && viewerItems.length > 0 && (
        <PhotoReviewViewer
          woId={woId}
          items={viewerItems}
          start={viewer.start}
          busy={review.isPending}
          onDecide={(id, input) => review.mutate({ id, input })}
          onClose={() => setViewer(null)}
        />
      )}
    </section>
  );
}

/** One quarantined file: its thumbnail and name; for a reviewer, Review
    opens the full-size viewer — the only place Approve / Decline are
    (M14, rule 1.3.4: one decision per picture). */
function ReviewRow({
  woId,
  item,
  canReview,
  busy,
  onOpen,
  onRemove,
}: {
  woId: string;
  item: Attachment;
  canReview: boolean;
  busy: boolean;
  onOpen: () => void;
  onRemove?: (id: string) => void;
}) {
  const image = isImageType(item.content_type);
  const declined = item.review_status === 'declined';

  const meta = [
    formatBytes(item.byte_size),
    item.uploaded_by?.display_name,
    numericDate(item.created_at),
    declined && item.reviewed_by ? `declined by ${item.reviewed_by.display_name}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <li className={`photo-review${declined ? ' is-declined' : ''}`}>
      <a
        className="photo-review-thumb"
        href={attachmentUrl(woId, item.id)}
        target="_blank"
        rel="noreferrer"
        title={`Open ${item.file_name}`}
      >
        {image ? (
          <img src={attachmentUrl(woId, item.id)} alt={item.file_name} loading="lazy" />
        ) : (
          <Icon name="clip" size={16} />
        )}
      </a>
      <div className="photo-review-body">
        <span className="photo-review-name" title={item.file_name}>
          {item.file_name}
        </span>
        <span className="file-meta">{meta}</span>
      </div>
      <div className="photo-review-actions">
        {canReview ? (
          <>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={onOpen} title="Open it full size to approve or decline">
              Review
            </button>
            {declined && onRemove && (
              <button type="button" className="btn btn-sm is-danger" disabled={busy} onClick={() => onRemove(item.id)}>
                Remove
              </button>
            )}
          </>
        ) : (
          <span className={`chip chip-sm photo-review-state${declined ? ' is-declined' : ''}`}>
            {declined ? 'Declined' : 'Waiting for approval'}
          </span>
        )}
      </div>
    </li>
  );
}

/** One of the four columns: its images as a grid, any other file (a PDF
    sign-off sheet, say) as a list under them. */
function PhotoColumn({
  woId,
  label,
  items,
  empty,
  onRemove,
  onOpen,
  dropKind,
  dropping = null,
}: {
  woId: string;
  label: string;
  items: Attachment[];
  empty: string;
  onRemove?: (id: string) => void;
  onOpen?: (id: string) => void;
  /** 2026-11-19 · a file dropped here waits for approval as this group
      (From client is filed approved, 2026-12-01). */
  dropKind?: AttachmentKind;
  dropping?: 'ready' | 'over' | null;
}) {
  const images = items.filter((a) => isImageType(a.content_type));
  const pdfs = items.filter((a) => isPdfType(a.content_type));
  const others = items.filter((a) => !isImageType(a.content_type) && !isPdfType(a.content_type));
  return (
    <div
      className={`photo-group photo-column${dropping ? ` is-drop-${dropping}` : ''}`}
      data-drop-kind={dropKind}
    >
      {dropping && (
        <div className="photo-col-drop" aria-hidden="true">
          <Icon name="upload" size={14} />
          Drop as {label}
        </div>
      )}
      <div className="group-label">
        {label}
        {items.length > 0 && (
          <>
            <span className="sep-dot">·</span>
            <span className="n">{items.length}</span>
          </>
        )}
      </div>
      {items.length === 0 ? (
        <div className="empty">
          <Icon name="camera" />
          {empty}
        </div>
      ) : (
        <>
          {images.length > 0 && <PhotoGrid woId={woId} items={images} badge={label} onRemove={onRemove} onOpen={onOpen} />}
          {pdfs.length > 0 && <PdfGrid woId={woId} items={pdfs} badge={label} onRemove={onRemove} />}
          {others.length > 0 && <FileList woId={woId} items={others} onRemove={onRemove} onOpen={onOpen} />}
        </>
      )}
    </div>
  );
}

function FileList({
  woId,
  items,
  onRemove,
  onOpen,
}: {
  woId: string;
  items: Attachment[];
  onRemove?: (id: string) => void;
  /** 2026-12-27 · a video opens in the viewer, where it plays. */
  onOpen?: (id: string) => void;
}) {
  return (
    <ul className="file-list">
      {items.map((a) => (
        <li key={a.id}>
          <a
            href={attachmentUrl(woId, a.id)}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              if (!onOpen || !isViewableType(a.content_type) || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              onOpen(a.id);
            }}
          >
            <Icon name="clip" size={12} />
            {a.file_name}
          </a>
          <span className="file-meta">
            {a.kind ? `${ATTACHMENT_KIND_LABEL[a.kind]} · ` : ''}
            {formatBytes(a.byte_size)}
            {a.uploaded_by ? ` · ${a.uploaded_by.display_name}` : ''}
            {numericDate(a.created_at) ? ` · ${numericDate(a.created_at)}` : ''}
          </span>
          {onRemove && (
            <button type="button" className="linkbtn" onClick={() => onRemove(a.id)}>
              Remove
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function PhotoGrid({
  woId,
  items,
  badge,
  onRemove,
  onOpen,
}: {
  woId: string;
  items: Attachment[];
  badge: string;
  onRemove?: (id: string) => void;
  /** 2026-12-11 · a click opens the full-size viewer (← / → step through
      every approved photo); Ctrl / ⌘ / middle click still opens a tab. */
  onOpen?: (id: string) => void;
}) {
  return (
    <div className="photo-grid">
      {items.map((a) => (
        <figure className="photo" key={a.id}>
          {/* The full-size image opens in a tab, authenticated the same way
              this page is: it works for whoever may see the work order, and
              for nobody else. */}
          <a
            className="photo-img is-real"
            href={attachmentUrl(woId, a.id)}
            target="_blank"
            rel="noreferrer"
            title={`Open ${a.file_name}`}
            onClick={(e) => {
              if (!onOpen || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              onOpen(a.id);
            }}
          >
            <img src={attachmentUrl(woId, a.id)} alt={a.file_name} loading="lazy" />
            <span className="photo-badge">{badge}</span>
          </a>
          <figcaption title={a.file_name}>
            {a.file_name}
            {numericDate(a.created_at) ? ` · ${numericDate(a.created_at)}` : ''}
            {onRemove && (
              <button type="button" className="linkbtn photo-remove" onClick={() => onRemove(a.id)}>
                Remove
              </button>
            )}
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

const isPdfType = (type: string | null | undefined) => (type ?? '').toLowerCase() === 'application/pdf';

/** Elise, 2026-11-19: a PDF on Drive (the signed sign-off sheet, a file from
    the client) shows its first page as a tile, like a photo; a click opens it
    full screen. The file stays a PDF: the preview is the browser's own PDF
    viewer in a frame, which cannot be clicked into (the tile is the button). */
function PdfGrid({
  woId,
  items,
  badge,
  onRemove,
}: {
  woId: string;
  items: Attachment[];
  badge: string;
  onRemove?: (id: string) => void;
}) {
  const [open, setOpen] = useState<Attachment | null>(null);
  return (
    <>
      <div className="photo-grid">
        {items.map((a) => (
          <figure className="photo" key={a.id}>
            <button type="button" className="photo-img is-real is-pdf" onClick={() => setOpen(a)} title={`Open ${a.file_name}`}>
              <iframe
                src={`${attachmentUrl(woId, a.id)}#toolbar=0&navpanes=0&scrollbar=0&view=FitH`}
                title={`Preview of ${a.file_name}`}
                loading="lazy"
                tabIndex={-1}
                aria-hidden="true"
              />
              <span className="photo-badge">{badge}</span>
              <span className="pdf-tag">PDF</span>
            </button>
            <figcaption title={a.file_name}>
              {a.file_name}
              {numericDate(a.created_at) ? ` · ${numericDate(a.created_at)}` : ''}
              {onRemove && (
                <button type="button" className="linkbtn photo-remove" onClick={() => onRemove(a.id)}>
                  Remove
                </button>
              )}
            </figcaption>
          </figure>
        ))}
      </div>
      {open && <PdfViewer url={attachmentUrl(woId, open.id)} name={open.file_name} onClose={() => setOpen(null)} />}
    </>
  );
}

function PdfViewer({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="pdf-viewer" role="dialog" aria-modal="true" aria-label={name} onClick={onClose}>
      <div className="pdf-viewer-bar" onClick={(e) => e.stopPropagation()}>
        <span className="pdf-viewer-name">{name}</span>
        <a className="btn btn-sm" href={`${url}#zoom=100`} target="_blank" rel="noreferrer">
          Open in a new tab
        </a>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close" autoFocus>
          <Icon name="x" size={16} />
        </button>
      </div>
      {/* Opens at 100%, not fitted to the width (which read 228% on a wide
          screen); the viewer's own +/- still zooms. */}
      <iframe className="pdf-viewer-frame" src={`${url}#zoom=100&navpanes=0`} title={name} onClick={(e) => e.stopPropagation()} />
    </div>,
    document.body,
  );
}

/** The Drive column a drag is over (its `data-drop-kind`), if any. */
function kindUnder(target: EventTarget | null): AttachmentKind | null {
  if (!(target instanceof Element)) return null;
  const col = target.closest<HTMLElement>('[data-drop-kind]');
  const k = col?.dataset.dropKind as AttachmentKind | undefined;
  return k && (ATTACHMENT_KINDS as readonly string[]).includes(k) ? k : null;
}
