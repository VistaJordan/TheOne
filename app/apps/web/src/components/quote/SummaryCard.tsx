/* The client-facing summary block (comp: right rail #4).

   The text is AUTO — regenerated server-side from the narratives, the
   included lines and the totals on every read — and since 2026-10-22 (Elise)
   it cannot be edited here: what the client reads is always what the quote
   says. A quote pinned under the old "Edit text" still shows its pinned text
   and keeps one control, the refresh, to go back to the generated version.

   2026-12-27 (Elise) · it opens in a large window, and copies with or without
   the numbers of the "Required is to" steps. */

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { summaryWithoutNumbers } from '@theone/shared';
import { usd } from '../../lib/quoteTotals';
import { Icon } from '../Icon';
import { CopyButton } from '../CopyButton';
import { Sheet } from '../ui/Sheet';

interface SummaryCardProps {
  /** The API's generated text. */
  auto: string;
  /** Non-null on a quote pinned before the editor was removed. */
  pinned: string | null;
  grandTotal: number;
  editable: boolean;
  onPinnedChange: (next: string | null) => void;
}

/** Copy the quote text as it reads, or with no numbers in front of the steps. */
export function QuoteCopyButtons({ text }: { text: string }) {
  return (
    <span className="qcopy">
      <CopyButton value={text} label="Copy the quote text" text="Copy" size={12} className="btn btn-sm" />
      <CopyButton
        value={summaryWithoutNumbers(text)}
        label="Copy the quote text with no numbers in front of the steps"
        text="Copy without numbers"
        size={12}
        className="btn btn-sm"
      />
    </span>
  );
}

export function SummaryCard({ auto, pinned, grandTotal, editable, onPinnedChange }: SummaryCardProps) {
  const text = pinned ?? auto;
  const empty = text.trim() === '';
  const [large, setLarge] = useState(false);

  return (
    <section className="card">
      <div className="card-head">
        <h2 className="card-title grow">Summary</h2>
        {!empty && (
          <button type="button" className="btn btn-sm" title="Open the summary in a large window" onClick={() => setLarge(true)}>
            <Icon name="expand" size={12} /> Expand
          </button>
        )}
        {editable && pinned !== null && (
          <button
            type="button"
            className="btn btn-sm btn-icon"
            aria-label="Discard the pinned text and resume auto-generating this summary"
            title="Resume auto-generating this summary"
            onClick={() => onPinnedChange(null)}
          >
            <Icon name="refresh" size={14} />
          </button>
        )}
      </div>

      <div className="sum-body">
        {!empty && <QuoteCopyButtons text={text} />}
        <div
          className={`sum-text${empty ? ' is-none' : ''}`}
          role="document"
          aria-label={pinned === null ? 'Auto-generated client summary' : 'Pinned client summary'}
        >
          {empty
            ? 'The summary is generated from the narratives and line items — it fills in as you build the quote.'
            : text}
        </div>

        <div className="sum-foot">
          <span className="k">Grand total to client</span>
          <span className="v">{usd(grandTotal)}</span>
        </div>

        {pinned !== null && (
          <p className="sum-cap">
            <Icon name="globe" size={12} />
            <span>
              <b>Pinned</b> — this is a manual version and no longer tracks the narratives or line
              items. Use the refresh control to resume auto-generating it.
            </span>
          </p>
        )}
      </div>

      {large &&
        createPortal(
          <Sheet title="Summary" icon="file" onClose={() => setLarge(false)} footer={
            <>
              <QuoteCopyButtons text={text} />
              <button type="button" className="btn btn-primary" onClick={() => setLarge(false)}>Close</button>
            </>
          }>
            <pre className="qsum-large" tabIndex={0}>{text}</pre>
            <p className="qsum-total"><span>Grand total to client</span><b>{usd(grandTotal)}</b></p>
          </Sheet>,
          document.body,
        )}
    </section>
  );
}
