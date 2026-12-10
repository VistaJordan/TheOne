/* Pictures and files on an intake draft (0232, Elise 2026-12-10).

   Like Add work order's "Photos and files": the client's pictures and files,
   chosen while the draft is typed. Each goes up at once (the draft exists),
   waits on the draft, and Submit files it on the work order as From client —
   approved as it lands, named C1, C2… */

import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatBytes, INTAKE_DRAFT_MAX_FILES } from '@theone/shared';
import { intakeDraftFileUrl, listIntakeDraftFiles, removeIntakeDraftFile } from '../api/client';
import { UPLOAD_ACCEPT, uploadDraftFile } from '../lib/upload';
import { Icon } from './Icon';

export function DraftFiles({ draftId, disabled }: { draftId: string; disabled: boolean }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['intake-draft-files', draftId], queryFn: () => listIntakeDraftFiles(draftId) });

  if (q.isLoading) return null;
  if (q.data && !q.data.storage_ready) return null;
  const items = q.data?.items ?? [];
  const room = INTAKE_DRAFT_MAX_FILES - items.length;

  const refresh = () => qc.invalidateQueries({ queryKey: ['intake-draft-files', draftId] });

  const send = async (list: FileList | null) => {
    const picked = Array.from(list ?? []).slice(0, Math.max(room, 0));
    if (input.current) input.current.value = '';
    if (picked.length === 0) return;
    setError(null);
    const failed: string[] = [];
    for (let i = 0; i < picked.length; i++) {
      setUploading(`Uploading ${i + 1} of ${picked.length}…`);
      try {
        await uploadDraftFile(draftId, picked[i]);
      } catch (e) {
        failed.push(e instanceof Error ? e.message : picked[i].name);
      }
    }
    setUploading(null);
    if (failed.length > 0) setError(failed.join('\n'));
    void refresh();
  };

  const remove = async (fileId: string) => {
    setError(null);
    try {
      await removeIntakeDraftFile(draftId, fileId);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That file could not be removed');
    }
    void refresh();
  };

  return (
    <div className="intake-extras">
      <span className="lbl">Photos and files</span>
      <div className="wo-new-files">
        <input ref={input} type="file" multiple hidden accept={UPLOAD_ACCEPT} onChange={(e) => void send(e.target.files)} />
        <button
          type="button"
          className="btn btn-sm"
          style={{ width: 'fit-content' }}
          disabled={disabled || uploading !== null || room <= 0}
          title={room <= 0 ? `A draft holds ${INTAKE_DRAFT_MAX_FILES} files at most` : undefined}
          onClick={() => input.current?.click()}
        >
          <Icon name="upload" size={12} /> {uploading ?? 'Choose files'}
        </button>
        {items.length > 0 && (
          <ul>
            {items.map((f) => (
              <li key={f.id}>
                <Icon name={f.content_type.startsWith('image/') ? 'image' : 'file'} size={12} />
                <a href={intakeDraftFileUrl(draftId, f.id)} target="_blank" rel="noreferrer">{f.file_name}</a>
                <span className="hint">{formatBytes(f.byte_size)}</span>
                <button type="button" className="link-btn" disabled={disabled || uploading !== null} onClick={() => void remove(f.id)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <span className="intake-dim">They go onto the work order as From client when it is submitted.</span>
      {error && <p className="payq-err" role="alert" style={{ whiteSpace: 'pre-line' }}>{error}</p>}
    </div>
  );
}
