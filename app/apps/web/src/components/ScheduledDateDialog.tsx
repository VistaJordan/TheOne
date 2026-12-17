/* When is it scheduled? (Elise, 2026-12-17)

   Moving a work order to Assessment Sched or Job Sched
   (`statusMoveNeedsScheduledDate`), or asking a manager to, opens this box
   first; the date goes with the move and fills the Scheduled Date field. The
   API refuses the move without one. Drawn on the body: the pinned header is a
   stacking context of its own. */

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { easternInput } from '@theone/shared';
import { MessageLines } from './MessageLines';
import { Icon } from './Icon';

interface Props {
  statusName: string;
  /** The pick asks a manager instead of moving the status. */
  request?: boolean;
  /** Several work orders at once: all get the same date. */
  count?: number;
  /** The Scheduled Date on file; offered only while it is still to come. */
  current?: unknown;
  busy: boolean;
  error: string | null;
  onConfirm: (scheduledDate: string) => void;
  onCancel: () => void;
}

function startFrom(current: unknown): string {
  if (typeof current !== 'string') return '';
  const v = easternInput(current);
  return v > easternInput(new Date()) ? v : '';
}

export function ScheduledDateDialog({ statusName, request = false, count = 1, current, busy, error, onConfirm, onCancel }: Props) {
  const [value, setValue] = useState(() => startFrom(current));
  const verb = request ? `Request ${statusName}` : `Move to ${statusName}`;

  return createPortal(
    <div
      className="modal-scrim"
      role="presentation"
      onClick={(e) => {
        e.stopPropagation();
        if (!busy) onCancel();
      }}
    >
      <div className="modal is-narrow" role="dialog" aria-modal="true" aria-label={verb} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{verb}</h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="Close" disabled={busy}>
            <Icon name="x" size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="field">
            <label className="lbl" htmlFor="status-scheduled-date">
              Scheduled Date <span className="req" aria-hidden="true">*</span>
            </label>
            <input
              id="status-scheduled-date"
              className="fld"
              type="datetime-local"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <p className="hint">
              {count > 1
                ? `Date and time, Eastern. The same date goes on all ${count.toLocaleString()} work orders.`
                : request
                  ? 'Date and time, Eastern. It is filled in when a manager approves.'
                  : 'Date and time, Eastern.'}
            </p>
          </div>
          {error && <p className="composer-err" role="alert"><MessageLines text={error} /></p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={busy || value === ''} onClick={() => onConfirm(value)}>
            {busy ? (request ? 'Sending…' : 'Moving…') : verb}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
