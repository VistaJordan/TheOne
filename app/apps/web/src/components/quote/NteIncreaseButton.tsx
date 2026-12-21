/* Request NTE increase, from the quote builder (Elise, 2026-11-04).

   Since 2026-11-14 a quote above the client NTE is sent with a warning; this
   optional ask raises the NTE ahead of it through a manual NTE increase
   request (0064, wo_nte_request), which a manager decides under Approvals ›
   NTE increase requests. Drawn beside Send to client: the amount opens at the
   quote's figure (rounded up to the dollar) and the reason is required, as
   the API asks. While a request is open it says so instead.

   Elise, 2026-11-25: the request always carries the estimated cost of the
   work (required here and by the API), shown to the manager who decides it. */

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiRequestError, requestNteIncrease } from '../../api/client';
import { useWoRecord } from '../wo/record/RecordParts';
import { Icon } from '../Icon';
import { NTE_INCREASE_CHECK_IN_MESSAGE, NTE_INCREASE_ESTIMATE_MESSAGE, numericInputValue } from '@theone/shared';

const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

export function NteIncreaseButton({ woNumber, quoteTotal, quoteNumber }: { woNumber: string; quoteTotal: number; quoteNumber: string | null }) {
  const qc = useQueryClient();
  const record = useWoRecord(woNumber);
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [estimate, setEstimate] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const ask = useMutation({
    mutationFn: () => requestNteIncrease(woNumber, Number(amount), Number(estimate), reason.trim()),
    onSuccess: () => {
      setOpen(false);
      setError(null);
      void qc.invalidateQueries({ queryKey: ['wo-record'] });
      void qc.invalidateQueries({ queryKey: ['nte-requests'] });
      void qc.invalidateQueries({ queryKey: ['wo-activity'] });
    },
    onError: (err) => setError(err instanceof ApiRequestError ? err.message : 'The request did not go through'),
  });

  const pending = record.data?.nte_requests.find((n) => n.status === 'open');
  if (pending) {
    return (
      <span className="chip chip-accent" title={pending.reason}>
        <Icon name="clock" size={12} />
        NTE increase to {usd(pending.requested_nte)} waiting for a manager
      </span>
    );
  }

  // Elise, 2026-11-19: asked from site only — a visit checked in, not out.
  if (record.data && !record.data.time.on_site_since) {
    return (
      <span className="tipwrap">
        <button type="button" className="btn btn-lg btn-locked" tabIndex={0} aria-disabled="true" aria-describedby="lockTipNteAsk">
          <Icon name="lock" size={14} />
          Request NTE increase
        </button>
        <span className="tip tip-below" id="lockTipNteAsk" role="tooltip">
          <Icon name="lock" size={12} />
          {NTE_INCREASE_CHECK_IN_MESSAGE}
        </span>
      </span>
    );
  }

  const value = Number(amount);
  const estimateValue = Number(estimate);
  const estimateOk = estimate.trim() !== '' && Number.isFinite(estimateValue) && estimateValue > 0;
  const valid = amount.trim() !== '' && Number.isFinite(value) && value > 0 && estimateOk && reason.trim() !== '';

  return (
    <>
      <button
        type="button"
        className="btn btn-lg"
        onClick={() => {
          setAmount(String(Math.ceil(quoteTotal)));
          setEstimate('');
          setReason(`Quote ${quoteNumber ?? ''} for ${usd(quoteTotal)} is above the current NTE`.replace('  ', ' '));
          setError(null);
          setOpen(true);
        }}
      >
        <Icon name="plus" size={14} />
        Request NTE increase
      </button>
      {/* To the body: the button sits in the pinned header band, whose stacking
          context would otherwise keep this dialog under the work-order header. */}
      {open && createPortal(
        <div className="modal-scrim" onClick={() => !ask.isPending && setOpen(false)} role="presentation">
          <div className="modal is-narrow" role="dialog" aria-modal="true" aria-label="Request NTE increase" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Request NTE increase</h2>
              <button type="button" className="icon-btn" onClick={() => setOpen(false)} aria-label="Close">
                <Icon name="x" size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div className="field">
                <label className="lbl" htmlFor="nte-ask-amount">
                  New NTE <span className="req" aria-hidden="true">*</span>
                </label>
                <input
                  id="nte-ask-amount"
                  className="fld"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(numericInputValue(e.target.value, { money: true }))}
                />
              </div>
              <div className="field">
                <label className="lbl" htmlFor="nte-ask-estimate">
                  Estimated cost <span className="req" aria-hidden="true">*</span>
                </label>
                <input
                  id="nte-ask-estimate"
                  className="fld"
                  inputMode="decimal"
                  required
                  aria-required="true"
                  value={estimate}
                  onChange={(e) => setEstimate(numericInputValue(e.target.value, { money: true }))}
                />
                <span className="hint">What the work is expected to cost us.</span>
                {estimate.trim() !== '' && !estimateOk && <span className="hint">{NTE_INCREASE_ESTIMATE_MESSAGE}</span>}
              </div>
              <div className="field">
                <label className="lbl" htmlFor="nte-ask-reason">
                  Why is more needed? <span className="req" aria-hidden="true">*</span>
                </label>
                <textarea id="nte-ask-reason" className="fld" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
                <span className="hint">A manager decides it under Approvals › NTE increase requests.</span>
              </div>
              {error && <p className="composer-err" role="alert">{error}</p>}
            </div>
            <div className="sheet-f">
              <button type="button" className="btn" disabled={ask.isPending} onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" disabled={!valid || ask.isPending} onClick={() => ask.mutate()}>
                {ask.isPending ? 'Sending…' : 'Send request'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
