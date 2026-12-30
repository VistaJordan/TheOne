/* The note of a waiting check-in / check-out request (Elise, 2026-12-30):
   Approvals › Visit requests shows three lines, all of it on See more, and
   whoever sent the request or decides it corrects it here before approving. */

import { useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { VISIT_NOTE_REQUIRED_TEXT, visitNoteLabel, type VisitRequestDetail } from '@theone/shared';
import { ApiRequestError, editVisitRequestNote } from '../api/client';
import { MessageLines } from './MessageLines';

export function VisitNote({ taskId, visit, canEdit }: { taskId: string; visit: VisitRequestDetail; canEdit: boolean }) {
  const qc = useQueryClient();
  const text = visit.note?.trim() ?? '';
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const label = visitNoteLabel(visit.action);

  // Offered only when three lines do not hold it, whatever the column's width.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || open) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [text, open, draft]);

  const save = useMutation({
    mutationFn: (note: string) => editVisitRequestNote(taskId, note),
    onSuccess: () => {
      setDraft(null);
      for (const key of ['approvals', 'wo-approvals', 'wo-visits', 'wo-activity']) void qc.invalidateQueries({ queryKey: [key] });
    },
  });

  if (draft !== null) {
    const missing = visit.action === 'check_out' && draft.trim() === '';
    return (
      <div>
        <textarea
          className="fld vnote-edit"
          rows={4}
          maxLength={2000}
          autoFocus
          aria-label={label}
          value={draft}
          disabled={save.isPending}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setDraft(null)}
        />
        {save.isError && (
          <p className="afp-error" role="alert">
            <MessageLines text={save.error instanceof ApiRequestError ? save.error.message : 'The note could not be saved.'} />
          </p>
        )}
        <div className="vnote-acts">
          <button type="button" className="btn-sm" disabled={save.isPending || missing} title={missing ? VISIT_NOTE_REQUIRED_TEXT : undefined} onClick={() => save.mutate(draft)}>
            {save.isPending ? 'Saving…' : 'Save'}
          </button>
          <button type="button" className="btn-sm is-ghost" disabled={save.isPending} onClick={() => { save.reset(); setDraft(null); }}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div ref={box} className={`vnote-text${open ? '' : ' is-short'}`}>{text || '—'}</div>
      <div className="vnote-acts">
        {(long || open) && (
          <button type="button" className="linkbtn" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'See less' : 'See more'}
          </button>
        )}
        {canEdit && (
          <button type="button" className="linkbtn" aria-label={`Edit ${label.toLowerCase()}`} onClick={() => setDraft(text)}>
            {text ? 'Edit' : 'Add a note'}
          </button>
        )}
      </div>
    </div>
  );
}
