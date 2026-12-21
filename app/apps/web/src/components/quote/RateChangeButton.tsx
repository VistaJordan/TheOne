/* Request rate change (Elise, 2026-11-19). A dispatcher cannot type another
 * rate on a Labor or Trip line the client's price list prices; here they ask
 * a manager for one. The dialog lists every such line on the quote with the
 * rate it has; they type the rate it should have and why. It lands in
 * Approvals › Rate changes; approving it writes the rates onto the lines.
 * While one waits, the button reads as a chip instead.
 *
 * Portals to the body: the button sits in the builder's pinned header band. */

import { numericInputValue } from '@theone/shared';
import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiRequestError, requestRateChange, type Quote } from '../../api/client';
import { cardRateFor } from '../../lib/quoteDraft';
import { usd } from '../../lib/quoteTotals';
import { Icon } from '../Icon';

const REASON_MIN = 5;

export function RateChangeButton({
  quote,
  beforeOpen,
  at,
}: {
  quote: Quote;
  beforeOpen?: () => Promise<unknown> | void;
  /** 2026-11-19 · drawn at the foot of one section: only that section's lines.
      By position (Incurred, or the Nth option of the round being written), not
      by id — a section added in this session has no id in the open form until
      the page reloads, though the autosave stored it. */
  at?: { kind: 'incurred' } | { kind: 'option'; index: number };
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [rates, setRates] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  // The lines the price list prices, on the sections still being written.
  // Elise, 2026-12-11 · Incurred and the proposed work together, whichever
  // section's link opened it: one request, one approval for both.
  void at;
  const lines = useMemo(
    () =>
      quote.sections
        .filter((s) => s.kind === 'incurred' || (s.round === quote.current_round && s.approved_at === null))
        .filter((s) => !s.locked)
        .flatMap((s) =>
          s.lines
            .filter((l) => cardRateFor(l, quote.labor_rate) != null)
            .map((l) => ({ line: l, section: s.kind === 'incurred' ? 'Incurred' : s.name?.trim() || s.label })),
        ),
    [quote],
  );

  /** Typing a rate fills the same line on the other parts (same type, same
      description, same rate now) while it still shows its own or the old
      typed figure — so Incurred and the proposed work change together. */
  const setRate = (id: string, value: string) =>
    setRates((cur) => {
      const me = lines.find((x) => x.line.id === id)?.line;
      const next = { ...cur, [id]: value };
      if (!me) return next;
      const same = (d: string | null | undefined) => (d ?? '').trim().toLowerCase();
      for (const { line } of lines) {
        if (line.id === id || line.line_type !== me.line_type || same(line.description) !== same(me.description)) continue;
        if (Math.round(line.rate * 100) !== Math.round(me.rate * 100)) continue;
        const shown = cur[line.id] ?? '';
        if (shown === line.rate.toFixed(2) || shown === (cur[id] ?? '')) next[line.id] = value;
      }
      return next;
    });

  const ask = useMutation({
    mutationFn: () =>
      requestRateChange(quote.wo_number, {
        lines: lines
          .filter(({ line }) => (rates[line.id] ?? '').trim() !== '' && Number(rates[line.id]) !== line.rate)
          .map(({ line }) => ({ line_id: line.id, requested_rate: Number(rates[line.id]) })),
        reason: reason.trim(),
      }),
    onSuccess: () => {
      setOpen(false);
      setError(null);
      void qc.invalidateQueries({ queryKey: ['wo-quote'] });
      void qc.invalidateQueries({ queryKey: ['approvals'] });
    },
    onError: (err) => setError(err instanceof ApiRequestError ? err.message : 'The request did not go through'),
  });

  if (lines.length === 0) return null;
  if (quote.rate_change_request) {
    return (
      <span className="chip chip-accent chip-sm" title="A manager decides it in Approvals › Rate changes">
        <Icon name="clock" size={12} />
        Rate change waiting for a manager
      </span>
    );
  }
  const changed = lines.filter(({ line }) => {
    const v = (rates[line.id] ?? '').trim();
    return v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) !== line.rate;
  });
  const valid = changed.length > 0 && reason.trim().length >= REASON_MIN;

  return (
    <>
      <button
        type="button"
        className="linkbtn rate-ask-link"
        onClick={async () => {
          // Ask about the lines as saved: flush a pending autosave first.
          await beforeOpen?.();
          setRates(Object.fromEntries(lines.map(({ line }) => [line.id, line.rate.toFixed(2)])));
          setReason('');
          setError(null);
          setOpen(true);
        }}
        title="Ask a manager for a different rate on a line the price list prices"
      >
        <Icon name="pencil" size={12} />
        Request rate change
      </button>
      {open &&
        createPortal(
          <div className="modal-scrim" onClick={() => !ask.isPending && setOpen(false)} role="presentation">
            <div className="modal is-wide" role="dialog" aria-modal="true" aria-label="Request rate change" onClick={(e) => e.stopPropagation()}>
              <div className="modal-head">
                <h2>Request rate change</h2>
                <button type="button" className="icon-btn" onClick={() => setOpen(false)} aria-label="Close">
                  <Icon name="x" size={16} />
                </button>
              </div>
              <div className="modal-body">
                <p className="hint">
                  These rates come from the client&rsquo;s price list. Type the rate a line should have — the same line on
                  Incurred and on the proposed work follows — and a manager approves or rejects it once in Approvals ›
                  Rate changes; an approved rate is written onto every one of them.
                </p>
                <table className="qhist-table">
                  <thead>
                    <tr>
                      <th>Line</th>
                      <th className="num">Rate now</th>
                      <th className="num">Rate it should be</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map(({ line, section }) => (
                      <tr key={line.id}>
                        <td>
                          {line.description || line.line_type}
                          <small className="rate-ask-sec"> · {section}</small>
                        </td>
                        <td className="num">{usd(line.rate)}</td>
                        <td className="num">
                          <span className="money-in rate-ask-in">
                            <span className="cur" aria-hidden="true">$</span>
                            <input
                              className="fld"
                              inputMode="decimal"
                              aria-label={`New rate for ${line.description || line.line_type}`}
                              value={rates[line.id] ?? ''}
                              onChange={(e) => setRate(line.id, numericInputValue(e.target.value, { money: true }))}
                            />
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="field" style={{ marginTop: 12 }}>
                  <label className="lbl" htmlFor="rate-ask-reason">
                    Why should it change? <span className="req" aria-hidden="true">*</span>
                  </label>
                  <textarea
                    id="rate-ask-reason"
                    className="fld"
                    rows={3}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Why?"
                  />
                </div>
                {error && <p className="composer-err" role="alert">{error}</p>}
              </div>
              <div className="sheet-f">
                <button type="button" className="btn" disabled={ask.isPending} onClick={() => setOpen(false)}>
                  Cancel
                </button>
                <button type="button" className="btn btn-primary" disabled={!valid || ask.isPending} onClick={() => ask.mutate()}>
                  {ask.isPending ? 'Sending…' : changed.length > 1 ? `Send request (${changed.length} lines)` : 'Send request'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
