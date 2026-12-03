/* Import from ClickUp (Elise, 2026-12-02) — beside Add work order on Incoming
   Work Orders, for the OP Admin, ATL, TL, AM, Admin and super admins
   (`mayImportFromClickUp`; the API asks the same). Type the work order's
   number as ClickUp has it, click Sync: the work order comes into OBI with
   every field mapped to ClickUp, linked to its task. Several tasks answering
   = pick one; already in OBI = a link to it.
   Sync from ClickUp (2026-12-03), beside it for the same people: a work order
   already in OBI takes what its ClickUp task holds now. */

import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CLICKUP_IMPORT_CODES,
  mayImportFromClickUp,
  type ClickUpImportCandidate,
  type ClickUpImportResult,
  type ClickUpSyncResult,
} from '@theone/shared';
import { useAuth } from '../../../auth/AuthProvider';
import { ApiRequestError, importFromClickUp, syncFromClickUp } from '../../../api/client';
import { Icon } from '../../Icon';

type Mode = 'import' | 'sync';

export function ImportFromClickUpButton() {
  const { actingAs } = useAuth();
  const [open, setOpen] = useState<Mode | null>(null);
  if (!mayImportFromClickUp(actingAs?.role ?? null, actingAs?.is_super_admin === true)) return null;
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen('import')} title="Bring a work order over from ClickUp">
        <Icon name="import" size={14} />
        Import from ClickUp
      </button>
      <button type="button" className="btn" onClick={() => setOpen('sync')} title="Update a work order already in OBI from its ClickUp task">
        <Icon name="refresh" size={14} />
        Sync from ClickUp
      </button>
      {open && <ImportDialog key={open} mode={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function ImportDialog({ mode, onClose }: { mode: Mode; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<ClickUpImportCandidate[] | null>(null);
  const [done, setDone] = useState<ClickUpImportResult | ClickUpSyncResult | null>(null);

  const sync = useMutation({
    mutationFn: (body: { name?: string; clickup_task_id?: string }): Promise<ClickUpImportResult | ClickUpSyncResult | { candidates: ClickUpImportCandidate[] }> =>
      mode === 'sync' ? syncFromClickUp(body) : importFromClickUp(body),
    onMutate: () => {
      setError(null);
      setExisting(null);
    },
    onSuccess: (res) => {
      if ('candidates' in res) {
        setCandidates(res.candidates);
        return;
      }
      setCandidates(null);
      setDone(res);
      void qc.invalidateQueries();
    },
    onError: (err) => {
      if (err instanceof ApiRequestError) {
        setError(err.message);
        const d = err.details as { code?: string; wo_number?: string; trashed?: boolean } | null;
        if (d?.code === CLICKUP_IMPORT_CODES.already && d.wo_number && !d.trashed) setExisting(d.wo_number);
      } else setError(mode === 'sync' ? 'The work order could not be synced.' : 'The work order could not be imported.');
    },
  });

  const busy = sync.isPending;
  const submit = () => {
    const n = name.trim();
    if (n && !busy) {
      setCandidates(null);
      sync.mutate({ name: n });
    }
  };

  return (
    <div className="modal-scrim" onClick={busy ? undefined : onClose} role="presentation">
      <div
        className="modal is-narrow confirm payq-dialog is-info"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cu-import-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head confirm-head">
          <span className="confirm-icon" aria-hidden="true">
            <Icon name={mode === 'sync' ? 'refresh' : 'import'} size={18} />
          </span>
          <h2 id="cu-import-title">{mode === 'sync' ? 'Sync a work order from ClickUp' : 'Import a work order from ClickUp'}</h2>
        </div>
        <div className="modal-body">
          {done ? (
            <>
              {'updated' in done ? (
                <p role="status">
                  <Icon name="check" size={12} /> <b>{done.wo_number}</b>{' '}
                  {done.updated.length === 0 && !done.status_changed ? 'already matches ClickUp' : 'is synced from ClickUp'}, status {done.status}
                  {done.status_changed ? ' (changed)' : ''}.
                  {done.updated.length > 0 && ` Updated: ${done.updated.join(', ')}.`}
                </p>
              ) : (
              <p role="status">
                <Icon name="check" size={12} /> <b>{done.wo_number}</b> is in OBI, status {done.status}
                {done.clickup_status && done.clickup_status.toLowerCase() !== done.status.toLowerCase()
                  ? ` (ClickUp: ${done.clickup_status})`
                  : ''}
                . {done.filled.length} field{done.filled.length === 1 ? '' : 's'} filled from ClickUp
                {done.assignee ? `, assigned to ${done.assignee}` : ''}.
              </p>
              )}
              {done.left_out.length > 0 && (
                <div className="hint">
                  <p>Not taken from ClickUp:</p>
                  <ul>
                    {done.left_out.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <>
              <p className="hint">
                Type the work order number as it is on ClickUp (the task name, or ClickUp&rsquo;s own WO-… id), then
                Sync.{' '}
                {mode === 'sync'
                  ? 'The work order in OBI takes ClickUp’s status, dispatcher and fields; what is empty on ClickUp stays as it is in OBI.'
                  : 'Every field mapped to ClickUp comes with it.'}
              </p>
              <div className="field">
                <label className="lbl" htmlFor="cu-import-name">Work order on ClickUp</label>
                <input
                  id="cu-import-name"
                  className="fld"
                  value={name}
                  autoFocus
                  autoComplete="off"
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') submit();
                  }}
                  disabled={busy}
                />
              </div>
              {candidates && candidates.length > 0 && (
                <fieldset className="remind-list">
                  <legend className="lbl">Several ClickUp tasks answer to that. Which one?</legend>
                  {candidates.map((c) => (
                    <div key={c.clickup_task_id} className="remind-item">
                      <span className="remind-item-text">
                        <b>{c.name || '(no name)'}</b>
                        <span className="hint">
                          {c.custom_id ?? c.clickup_task_id}
                          {c.url && (
                            <>
                              {' · '}
                              <a href={c.url} target="_blank" rel="noreferrer">
                                Open in ClickUp
                              </a>
                            </>
                          )}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={busy}
                        onClick={() => sync.mutate({ clickup_task_id: c.clickup_task_id })}
                      >
                        {mode === 'sync' ? 'Sync this one' : 'Import this one'}
                      </button>
                    </div>
                  ))}
                </fieldset>
              )}
              {busy && <p className="hint">Reading ClickUp…</p>}
              {error && (
                <p className="payq-err" role="alert">
                  {error}
                  {existing && (
                    <>
                      {' '}
                      <Link to={`/work-orders/${encodeURIComponent(existing)}`} onClick={onClose}>
                        Open {existing}
                      </Link>
                    </>
                  )}
                </p>
              )}
            </>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-sm is-ghost" onClick={onClose} disabled={busy}>
            {done ? 'Close' : 'Cancel'}
          </button>
          {done ? (
            <button
              type="button"
              className="btn-sm"
              onClick={() => {
                onClose();
                navigate(`/work-orders/${encodeURIComponent(done.wo_number)}`);
              }}
            >
              Open {done.wo_number}
            </button>
          ) : (
            <button type="button" className="btn-sm" onClick={submit} disabled={busy || name.trim() === ''}>
              <Icon name="refresh" size={12} />
              {busy ? 'Syncing…' : 'Sync'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
