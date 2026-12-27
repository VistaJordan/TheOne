/* Mark a quote as correct, send it back, or send a corrected one to the client
   from outside the builder (the same three acts as there). Sending it back needs
   a note, posted as an internal comment for the dispatcher. */

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { QuoteStatus } from '@theone/shared';
import { ApiRequestError, approveQuote, rejectQuote, sendQuote } from '../../api/client';
import { Icon } from '../Icon';
import { useAuth } from '../../auth/AuthProvider';
import { maySendQuote, QUOTE_INCREASE_NOTE_HINT, QUOTE_INCREASE_NOTE_LABEL } from '@theone/shared';

interface QuoteDecisionProps {
  woNumber: string;
  /** The number people know it by (the client's WO #). */
  shownWo: string;
  status: QuoteStatus;
  /** Above the NTE with a technician on site: marking it as correct takes an optional note. */
  nteIncrease: boolean;
  /** Corrected and above the NTE: the next click sends it to the client. */
  readyToSend: boolean;
  /** The viewer holds `quotes:approve`. Nothing renders without it. */
  canApprove: boolean;
  /** 'row' draws the compact table buttons; 'card' the card-foot ones. */
  size?: 'row' | 'card';
  onDone?: () => void;
}

// 2026-11-16 (Elise): an open NTE override no longer holds the quote (it
// holds payments) — the quote going to the client is how the NTE is raised.

export function QuoteDecision({ woNumber, shownWo, status, nteIncrease, readyToSend, canApprove, size = 'card', onDone }: QuoteDecisionProps) {
  const qc = useQueryClient();
  const [declining, setDeclining] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const settle = (teamsNote?: string | null) => {
    // Saved; what Teams did not take is said.
    setError(teamsNote ?? null);
    setDeclining(false);
    setCorrecting(false);
    setNote('');
    void qc.invalidateQueries({ queryKey: ['quotes'] });
    void qc.invalidateQueries({ queryKey: ['wo-quote', woNumber] });
    void qc.invalidateQueries({ queryKey: ['approvals'] });
    void qc.invalidateQueries({ queryKey: ['wo-activity'] });
    onDone?.();
  };
  const fail = (err: unknown) =>
    setError(err instanceof ApiRequestError ? err.message : 'That did not go through');

  const approve = useMutation({
    mutationFn: () => (readyToSend ? sendQuote(woNumber) : approveQuote(woNumber, null, correcting ? note.trim() || null : null)),
    onSuccess: (res) => settle(res.quote.teams_note),
    onError: fail,
  });
  const decline = useMutation({
    mutationFn: () => rejectQuote(woNumber, note.trim()),
    onSuccess: (res) => settle(res.quote.teams_note),
    onError: fail,
  });

  const { actingAs } = useAuth();
  const pending = status === 'pending_correction' || status === 'pending_approval';
  // 2026-12-10 (Elise) · OA, TL, ATL and above send to the client (2026-12-11).
  const told = error ? <span className="qd-err" role="alert">{error}</span> : null;
  if (readyToSend && !maySendQuote(actingAs?.role, actingAs?.is_super_admin === true)) return told;
  if (!canApprove || (!pending && !readyToSend)) return told;
  const busy = approve.isPending || decline.isPending;
  const primary = size === 'row' ? 'rcv-btn is-primary' : 'btn btn-sm btn-primary';
  const plain = size === 'row' ? 'rcv-btn' : 'btn btn-sm btn-danger';

  return (
    <span className="qd" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={primary}
        disabled={busy}
        onClick={() => (nteIncrease && !readyToSend ? setCorrecting(true) : approve.mutate())}
      >
        <Icon name={readyToSend ? 'send' : 'check'} size={12} />
        {readyToSend ? 'Send to client' : 'Mark as correct'}
      </button>
      <button type="button" className={plain} disabled={busy} onClick={() => setDeclining(true)}>
        <Icon name="x" size={12} />
        Decline
      </button>
      {told}

      {correcting && (
        <div className="modal-scrim" onClick={() => !busy && setCorrecting(false)} role="presentation">
          <div className="modal is-narrow" role="dialog" aria-modal="true" aria-label="Mark as correct" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Mark {shownWo} as correct</h2>
              <button type="button" className="icon-btn" onClick={() => setCorrecting(false)} aria-label="Close">
                <Icon name="x" size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div className="field">
                <label className="lbl" htmlFor={`qd-ok-${woNumber}`}>{QUOTE_INCREASE_NOTE_LABEL}</label>
                <textarea
                  id={`qd-ok-${woNumber}`}
                  className="fld"
                  rows={3}
                  maxLength={2000}
                  autoFocus
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
                <span className="hint">{QUOTE_INCREASE_NOTE_HINT}</span>
              </div>
              {error && <p className="composer-err" role="alert">{error}</p>}
            </div>
            <div className="sheet-f">
              <button type="button" className="btn" disabled={busy} onClick={() => setCorrecting(false)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => approve.mutate()}>
                Mark as correct
              </button>
            </div>
          </div>
        </div>
      )}

      {declining && (
        <div className="modal-scrim" onClick={() => !busy && setDeclining(false)} role="presentation">
          <div
            className="modal is-narrow"
            role="dialog"
            aria-modal="true"
            aria-label="Decline quote"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h2>Decline quote {shownWo}</h2>
              <button type="button" className="icon-btn" onClick={() => setDeclining(false)} aria-label="Close">
                <Icon name="x" size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div className="field">
                <label className="lbl" htmlFor={`qd-note-${woNumber}`}>
                  Why is this going back to draft? <span className="req" aria-hidden="true">*</span>
                </label>
                <textarea
                  id={`qd-note-${woNumber}`}
                  className="fld"
                  rows={3}
                  autoFocus
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
                <span className="hint">
                  Posted as an internal comment on {shownWo} — feedback for the dispatcher, never for
                  the client.
                </span>
              </div>
              {error && <p className="composer-err" role="alert">{error}</p>}
            </div>
            <div className="sheet-f">
              <button type="button" className="btn" disabled={busy} onClick={() => setDeclining(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy || note.trim() === ''}
                onClick={() => decline.mutate()}
              >
                {decline.isPending ? 'Declining…' : 'Decline with note'}
              </button>
            </div>
          </div>
        </div>
      )}
    </span>
  );
}
