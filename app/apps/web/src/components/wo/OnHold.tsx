/* 2026-12-29 (Elise) · On hold: more is still to be added to the job (the
   client is sending more photos), so it does not move to Dispatcher Completed
   or Ops Completed by itself. The header's button, the note it asks for, and
   the line that says so on every tab. */

import { useState } from 'react';
import { ON_HOLD_KEY, ON_HOLD_NOTE_KEY, flagTicked, isOpsCompletedStatus, onHoldProblem } from '@theone/shared';
import { useAuth } from '../../auth/AuthProvider';
import type { WorkOrderDetailV2 } from '../../api/client';
import { shortDateTime, str } from '../../lib/fields';
import { Icon } from '../Icon';
import { useCanEditField, useWoFieldSave } from './fieldEdit';

const HOLD = `fields.${ON_HOLD_KEY}`;
const NOTE = `fields.${ON_HOLD_NOTE_KEY}`;

export function OnHoldButton({ wo }: { wo: WorkOrderDetailV2 }) {
  const canHold = useCanEditField(HOLD);
  const { actingAs } = useAuth();
  const held = flagTicked(wo.fields?.[ON_HOLD_KEY]);
  const [open, setOpen] = useState(false);
  const release = useWoFieldSave(wo.id);
  // In Ops Completed it is a manager's; once it is being invoiced, nobody's.
  if (!canHold || (!held && onHoldProblem(wo.status.name, actingAs?.role, !!actingAs?.is_super_admin))) return null;
  return (
    <>
      <button
        type="button"
        className={`btn${held ? ' is-held' : ''}`}
        aria-pressed={held}
        disabled={release.isPending}
        onClick={() => (held ? release.mutate({ key: HOLD, value: false, also: { [NOTE]: null } }) : setOpen(true))}
        title={
          held
            ? 'Remove the hold: if everything is ready, the work order moves on by itself'
            : 'More is still to be added: keep this work order from moving to Dispatcher Completed or Ops Completed'
        }
      >
        <Icon name={held ? 'x' : 'pause'} size={14} />
        {held ? 'Remove hold' : 'On hold'}
      </button>
      {release.error && <span className="payq-err" role="alert">{release.error}</span>}
      {open && <OnHoldDialog wo={wo} onClose={() => setOpen(false)} />}
    </>
  );
}

export function OnHoldLine({ wo }: { wo: WorkOrderDetailV2 }) {
  const canHold = useCanEditField(HOLD);
  const [open, setOpen] = useState(false);
  if (!flagTicked(wo.fields?.[ON_HOLD_KEY])) return null;
  const note = str(wo.fields?.[ON_HOLD_NOTE_KEY]);
  const by = wo.on_hold?.name ?? null;
  const at = shortDateTime(wo.on_hold?.at);
  return (
    <div className="ops-pending is-held" role="status">
      <span className="ops-pending-k">
        <Icon name="pause" size={14} />
        On hold
      </span>
      {note && <span className="onhold-note">{note}</span>}
      {(by || at) && <span className="onhold-who">{[by, at].filter(Boolean).join(' · ')}</span>}
      {canHold && (
        <button type="button" className="link-btn" onClick={() => setOpen(true)}>
          {note ? 'Edit note' : 'Add a note'}
        </button>
      )}
      {open && <OnHoldDialog wo={wo} onClose={() => setOpen(false)} />}
    </div>
  );
}

function OnHoldDialog({ wo, onClose }: { wo: WorkOrderDetailV2; onClose: () => void }) {
  const held = flagTicked(wo.fields?.[ON_HOLD_KEY]);
  const [note, setNote] = useState(str(wo.fields?.[ON_HOLD_NOTE_KEY]) ?? '');
  const save = useWoFieldSave(wo.id, onClose);
  const text = note.trim() === '' ? null : note.trim();
  return (
    <div className="modal-scrim" onClick={save.isPending ? undefined : onClose} role="presentation">
      <div
        className="modal is-narrow confirm payq-dialog is-info"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onhold-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head confirm-head">
          <span className="confirm-icon" aria-hidden="true">
            <Icon name="pause" size={18} />
          </span>
          <h2 id="onhold-title">{held ? 'On hold note' : 'Put this work order on hold?'}</h2>
        </div>
        <div className="modal-body">
          {!held && (
            <p>
              {isOpsCompletedStatus(wo.status.name)
                ? 'It goes back to Done (or BFI) and stays there until the hold is removed.'
                : 'It will not move to Dispatcher Completed or Ops Completed until the hold is removed.'}
            </p>
          )}
          <div className="field">
            <label className="lbl" htmlFor="onhold-note">What are we waiting for? (optional)</label>
            <textarea
              id="onhold-note"
              className="fld"
              rows={3}
              autoFocus
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={save.isPending}
            />
          </div>
          {save.error && <p className="payq-err" role="alert">{save.error}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-sm is-ghost" onClick={onClose} disabled={save.isPending}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-sm"
            disabled={save.isPending}
            onClick={() => save.mutate(held ? { key: NOTE, value: text } : { key: HOLD, value: true, also: { [NOTE]: text } })}
          >
            {save.isPending ? 'Saving…' : held ? 'Save note' : 'Put on hold'}
          </button>
        </div>
      </div>
    </div>
  );
}
