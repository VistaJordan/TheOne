import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MESSAGE_FILES_MAX, WO_MESSAGE_MAX, mentionsInBody } from '@theone/shared';
import type { ClientSystem, MentionCandidate, WoMessagesResponse } from '../../../api/client';
import { postWorkOrderMessage, type MessageFileRef } from '../../../api/client';
import { useInvalidateObligations } from '../../../hooks/useObligations';
import { useAuth } from '../../../auth/AuthProvider';
import { UPLOAD_ACCEPT, uploadFile, uploadMessageFile } from '../../../lib/upload';
import { ConfirmDialog } from '../../ConfirmDialog';
import { Icon } from '../../Icon';
import { MentionTextarea, useMentionCandidates } from './MentionTextarea';
import { ImproveButton, ImproveSuggestion, useImproveMessage } from './ImproveMessage';

/** A photo, video or file waiting to go with an internal message. `sent` is
    set once it is in the store, so a retry does not upload it again. */
interface PendingFile {
  file: File;
  preview: string | null;
  sent?: MessageFileRef;
}

interface MessageComposerProps {
  woId: string;
  woNumber: string;
  /** The exact key the Messages tab fetches under, so the new message lands
      in the same cache entry the thread renders from. */
  queryKey: readonly unknown[];
  clientSystem: ClientSystem | null;
  /** 0114 · which tab of Messages the composer sits under: the Client
      visible tab posts client-visible, the Internal tab internal. */
  clientVisible: boolean;
  storageReady: boolean;
}

/** 0052 · the Messages tab's composer (the Overview composer, moved). The
    visibility segment DEFAULTS TO INTERNAL — an accidental client-visible post
    is the expensive mistake, so the safe option is the one you get by not
    choosing. Client-visible is its own permission ("Message the client" in
    Admin › Roles). 0114 · the segment became the Messages tabs: Internal
    (the default tab) or Client visible decides it, and the composer says
    which in its help line. */
export function MessageComposer({ woId, woNumber, queryKey, clientSystem, clientVisible, storageReady }: MessageComposerProps) {
  const [body, setBody] = useState('');
  const qc = useQueryClient();
  const invalidateObligations = useInvalidateObligations();
  const { can } = useAuth();

  // 0089 · @mentions: the people picked from the list; only those whose
  // "@Name" is still in the text are sent.
  const candidates = useMentionCandidates(woId, can('work_orders/comments', 'create'), clientVisible);
  const [picked, setPicked] = useState<MentionCandidate[]>([]);
  const mentioned = mentionsInBody(body, picked);

  // 0138 · Improve: an AI rewrite shown above the box, Replace to use it.
  const improve = useImproveMessage(woId, clientVisible);

  // 0205 · on the Internal tab, files wait here and go out with the message.
  const [pending, setPending] = useState<PendingFile[]>([]);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(() => () => pendingRef.current.forEach((p) => p.preview && URL.revokeObjectURL(p.preview)), []);
  const files = clientVisible ? [] : pending;
  const dropPending = (gone: readonly PendingFile[]) => {
    gone.forEach((p) => p.preview && URL.revokeObjectURL(p.preview));
    setPending((curr) => curr.filter((p) => !gone.includes(p)));
  };

  // 2026-11-10 (Elise) · a message to the client is confirmed first.
  const [confirmOpen, setConfirmOpen] = useState(false);
  const mutation = useMutation({
    mutationFn: async () => {
      for (const p of files) p.sent ??= await uploadMessageFile(woId, p.file);
      return postWorkOrderMessage(woId, {
        body: body.trim(),
        client_visible: clientVisible,
        ...(mentioned.length > 0 ? { mentions: mentioned.map((m) => m.id) } : {}),
        ...(files.length > 0 ? { files: files.map((p) => p.sent!) } : {}),
      });
    },
    onSuccess: (res) => {
      setConfirmOpen(false);
      dropPending(files);
      setBody('');
      setPicked([]);
      improve.dismiss();
      qc.setQueryData<WoMessagesResponse>(queryKey, (curr) =>
        curr ? { ...curr, items: [...curr.items, res.item] } : curr,
      );
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: ['wo-feed', woId] });
      qc.invalidateQueries({ queryKey: ['wo-activity', woId] });
      // S5: a message is EVIDENCE — it silences emergency_ack, and a
      // client-visible one silences approval_followup.
      invalidateObligations();
    },
    // The reason shows under the composer, not behind the dialog.
    onError: () => setConfirmOpen(false),
  });

  // 0043 · photos and files ride along with the same visibility flag.
  // 0205 · on the Client visible tab only: an internal message carries its own.
  const canAttach = !clientVisible || can('work_orders/attachments', 'create');
  const fileInput = useRef<HTMLInputElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  // Drag depth, not a boolean: dragenter / dragleave fire for every child the
  // pointer crosses, so only a counter back at zero means "left the composer".
  const [dragDepth, setDragDepth] = useState(0);

  // Why paste and drop are refused, or null when they would work. The two
  // buttons keep their own titles; this is the sentence a paste or a drop
  // gets instead of silently doing nothing.
  const uploadsClosed = !canAttach
    ? 'Your role cannot add photos'
    : !storageReady
      ? 'File storage is not configured on this server'
      : null;

  const sendFiles = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    setUploadError(null);
    if (!clientVisible) {
      const room = MESSAGE_FILES_MAX - pending.length;
      const added = Array.from(files).slice(0, Math.max(0, room));
      if (files.length > room) setUploadError(`A message takes up to ${MESSAGE_FILES_MAX} files`);
      setPending((curr) => [
        ...curr,
        ...added.map((file) => ({ file, preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null })),
      ]);
      if (fileInput.current) fileInput.current.value = '';
      if (photoInput.current) photoInput.current.value = '';
      return;
    }
    setUploading(files.length);
    try {
      for (const file of Array.from(files)) {
        await uploadFile(woId, file, { client_visible: clientVisible });
      }
      await qc.invalidateQueries({ queryKey: ['wo-attachments', woId] });
      await qc.invalidateQueries({ queryKey: ['wo-activity', woId] });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'That file did not upload');
    } finally {
      setUploading(0);
      if (fileInput.current) fileInput.current.value = '';
      if (photoInput.current) photoInput.current.value = '';
    }
  };

  // Paste: a screenshot (or a file copied in Explorer / Finder) on the
  // clipboard goes up like a click on Attach file; text pastes as text. The
  // clipboard names a screenshot "image.png", so it is renamed with a stamp
  // before the list fills with identical names.
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = filesFrom(e.clipboardData);
    if (files.length === 0) return;
    e.preventDefault();
    if (uploadsClosed) {
      setUploadError(uploadsClosed);
      return;
    }
    void sendFiles(files.map(nameClipboardFile));
  };

  // Drag and drop: a file dragged from a folder onto any part of the composer
  // (the text box included — the browser would otherwise open it) uploads
  // with the visibility the segment says. Nothing else dragged (text, a link)
  // is touched, so selecting text and dragging it still works.
  const onDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!dragHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    setDragDepth((d) => d + 1);
  };
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!dragHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = uploadsClosed || uploading > 0 ? 'none' : 'copy';
  };
  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!dragHasFiles(e.dataTransfer)) return;
    setDragDepth((d) => Math.max(0, d - 1));
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!dragHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    setDragDepth(0);
    const files = filesFrom(e.dataTransfer);
    if (files.length === 0) return;
    if (uploadsClosed) {
      setUploadError(uploadsClosed);
      return;
    }
    if (uploading > 0) return;
    void sendFiles(files);
  };
  const dragging = dragDepth > 0;

  const trimmed = body.trim();
  const tooLong = trimmed.length > WO_MESSAGE_MAX;
  const canSend = (trimmed.length > 0 || files.length > 0) && !tooLong && !mutation.isPending;
  const send = () => {
    if (!canSend) return;
    if (clientVisible) setConfirmOpen(true);
    else mutation.mutate();
  };
  // 2026-11-10 (Elise) · Enter sends, Shift+Enter starts a new line. The @
  // list keeps Enter while it is open (MentionTextarea handles it first), and
  // an IME composition is never cut short.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    send();
  };

  const help = clientVisible
    ? clientSystem
      ? clientSystem.write_enabled
        ? `Goes to the client on ${clientSystem.label}`
        : `${clientSystem.label} is not live — this stays on the work order and is never sent to ${clientSystem.label}, even after it is turned on`
      : 'Visible to the client — no client system is linked to this work order yet'
    : 'Internal — the team only, never the client';

  return (
    <div
      className={`composer${clientVisible ? ' is-client' : ''}${dragging ? ' is-dragging' : ''}`}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {dragging && (
        <div className="composer-drop" aria-hidden="true">
          <Icon name={uploadsClosed ? 'alert' : 'clip'} size={16} />
          {uploadsClosed ?? `Drop to attach (${clientVisible ? 'client-visible' : 'internal'})`}
        </div>
      )}
      <div className="composer-head">
        <span className="composer-help">
          <Icon name={clientVisible ? 'ext' : 'lock'} size={12} />
          {help}
        </span>
      </div>

      <ImproveSuggestion improve={improve} onReplace={setBody} />

      <MentionTextarea
        className="composer-input"
        placeholder={
          clientVisible
            ? `Message the client about ${woNumber}…`
            : `Add an internal message on ${woNumber}… Type @ to mention someone`
        }
        aria-label="Message text"
        maxLength={WO_MESSAGE_MAX}
        value={body}
        onChange={setBody}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        candidates={candidates}
        onMention={(person) => setPicked((curr) => (curr.some((c) => c.id === person.id) ? curr : [...curr, person]))}
      />
      {mentioned.length > 0 && (
        <div className="composer-mentions">
          <Icon name="bell" size={12} />
          {mentioned.length === 1 ? `${mentioned[0].name} will be notified` : `${mentioned.map((m) => m.name).join(', ')} will be notified`}
          {clientVisible && <span className="composer-mentions-warn"> · the client sees the @names too</span>}
        </div>
      )}

      {files.length > 0 && (
        <ul className="composer-files" aria-label="Files to send">
          {files.map((p, i) => (
            <li key={i} className="composer-file">
              {p.preview ? <img src={p.preview} alt="" /> : <Icon name="clip" size={14} />}
              <span className="composer-file-name">{p.file.name}</span>
              <button
                type="button"
                className="tool-btn"
                aria-label={`Remove ${p.file.name}`}
                disabled={mutation.isPending}
                onClick={() => dropPending([p])}
              >
                <Icon name="x" size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="composer-foot">
        <div className="composer-tools">
          <input
            ref={photoInput}
            type="file"
            accept={clientVisible ? 'image/*' : 'image/*,video/*'}
            capture={clientVisible ? 'environment' : undefined}
            multiple={!clientVisible}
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
          <button
            type="button"
            className="tool-btn"
            aria-label="Add photo"
            disabled={!canAttach || !storageReady || uploading > 0}
            title={
              !canAttach
                ? 'Your role cannot add photos'
                : !storageReady
                  ? 'File storage is not configured on this server'
                  : clientVisible ? 'Add a photo' : 'Add photos or videos'
            }
            onClick={() => photoInput.current?.click()}
          >
            <Icon name="camera" size={14} />
          </button>
          <button
            type="button"
            className="tool-btn"
            aria-label="Attach file"
            disabled={!canAttach || !storageReady || uploading > 0}
            title={
              !canAttach
                ? 'Your role cannot attach files'
                : !storageReady
                  ? 'File storage is not configured on this server'
                  : 'Attach a file'
            }
            onClick={() => fileInput.current?.click()}
          >
            <Icon name="clip" size={14} />
          </button>
          <ImproveButton improve={improve} body={body} />
          {uploading > 0 ? (
            <span className="composer-count">Uploading {uploading}…</span>
          ) : (
            !uploadsClosed && <span className="composer-hint">or paste / drop a file here</span>
          )}
        </div>

        {mutation.isError ? (
          <span className="composer-err" role="alert">
            {(mutation.error as Error).message || 'Could not post the message.'}
          </span>
        ) : uploadError ? (
          <span className="composer-err" role="alert">{uploadError}</span>
        ) : null}

        <span className="composer-hint">Enter to send · Shift+Enter for a new line</span>

        <span className={`composer-count${tooLong ? ' is-over' : ''}`}>
          {trimmed.length} / {WO_MESSAGE_MAX}
        </span>

        <button type="button" className="btn btn-primary" disabled={!canSend} onClick={send}>
          <Icon name="send" size={14} />
          {mutation.isPending ? (files.length > 0 ? 'Sending…' : 'Posting…') : clientVisible ? 'Send to client' : 'Post internally'}
        </button>
      </div>

      {confirmOpen && (
        <ConfirmDialog
          title="Send to the client?"
          icon="ext"
          message="Are you sure you want to send this message to the client?"
          note={help}
          noteTone="info"
          confirmLabel="Send to client"
          busy={mutation.isPending}
          busyLabel="Sending…"
          onConfirm={() => mutation.mutate()}
          onCancel={() => setConfirmOpen(false)}
        />
      )}
    </div>
  );
}

/** The files on a clipboard or a drag, whichever way the browser offers them
    (`files` on most; some only list `items` of kind "file"). */
function filesFrom(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const direct = Array.from(dt.files ?? []);
  if (direct.length > 0) return direct;
  const out: File[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind !== 'file') continue;
    const f = item.getAsFile();
    if (f) out.push(f);
  }
  return out;
}

/** True while what is being dragged includes a file (not text or a link). */
function dragHasFiles(dt: DataTransfer | null): boolean {
  return dt !== null && Array.from(dt.types).includes('Files');
}

/** A pasted screenshot arrives as "image.png" every time; give it a name
    that says when it was taken so the Photos card can tell them apart. */
function nameClipboardFile(file: File): File {
  if (file.name && !/^image\.(png|jpe?g|gif|webp)$/i.test(file.name)) return file;
  const ext = file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.')) : '.png';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return new File([file], `pasted-${stamp}${ext}`, { type: file.type, lastModified: file.lastModified });
}
