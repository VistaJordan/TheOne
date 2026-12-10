/* A move that asks why (Elise, 2026-12-10).

   Moving a work order into Invoiced Not Paid (`statusMoveNeedsReason`) opens
   this box first; the reason goes with the move and is kept on the Logs row.
   The API refuses the move without one, so the box is the only way in. */

import { useState } from 'react';
import { STATUS_REASON_MIN } from '@theone/shared';
import { MessageLines } from './MessageLines';
import { Icon } from './Icon';

interface Props {
  statusName: string;
  busy: boolean;
  error: string | null;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}

export function StatusReasonDialog({ statusName, busy, error, onConfirm, onCancel }: Props) {
  const [reason, setReason] = useState('');
  const ready = reason.trim().length >= STATUS_REASON_MIN;

  return (
    <div className="modal-scrim" onClick={() => !busy && onCancel()} role="presentation">
      <div
        className="modal is-narrow"
        role="dialog"
        aria-modal="true"
        aria-label={`Move to ${statusName}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>Move to {statusName}</h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="field">
            <label className="lbl" htmlFor="status-reason">
              Why is it {statusName}? <span className="req" aria-hidden="true">*</span>
            </label>
            <textarea
              id="status-reason"
              className="fld"
              rows={3}
              autoFocus
              maxLength={2000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <p className="hint">The reason is kept in the work order’s Logs.</p>
          </div>
          {error && <p className="composer-err" role="alert"><MessageLines text={error} /></p>}
        </div>
        <div className="sheet-f">
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !ready}
            onClick={() => onConfirm(reason.trim())}
          >
            {busy ? 'Moving…' : `Move to ${statusName}`}
          </button>
        </div>
      </div>
    </div>
  );
}
