import { useEffect, useState } from 'react';
import { INVOICES_NOT_PAID_COMMENT_KEY } from '@theone/shared';
import { getWorkOrder } from '../../api/client';
import { registerNotPaidDialog, type NotPaidAsk } from '../../lib/notPaidComment';
import { useEscape } from '../../lib/useEscape';

/** The popup behind the Not Fully Paid tick (lib/notPaidComment.ts). Mounted
    once, in AppShell, so every screen that ticks it asks the same way. */
export function NotPaidCommentHost() {
  const [ask, setAsk] = useState<NotPaidAsk | null>(null);
  useEffect(() => registerNotPaidDialog(setAsk), []);
  if (!ask) return null;
  return (
    <NotPaidCommentDialog
      key={ask.woId}
      woId={ask.woId}
      onDone={(comment) => {
        setAsk(null);
        ask.answer(comment);
      }}
    />
  );
}

function NotPaidCommentDialog({ woId, onDone }: { woId: string; onDone: (comment: string | null) => void }) {
  // null = the comment on file is still being read.
  const [comment, setComment] = useState<string | null>(null);
  const [unread, setUnread] = useState(false);
  useEscape(() => onDone(null));

  // A comment already on the work order is shown, to keep or change — never
  // silently replaced.
  useEffect(() => {
    let live = true;
    getWorkOrder(woId).then(
      (wo) => { if (live) setComment(String((wo.fields ?? {})[INVOICES_NOT_PAID_COMMENT_KEY] ?? '')); },
      () => { if (live) setUnread(true); },
    );
    return () => { live = false; };
  }, [woId]);

  const text = (comment ?? '').trim();
  return (
    // Above the lists' in-cell editor (1500), which may have opened it.
    <div className="modal-scrim" data-over-cell role="presentation" style={{ zIndex: 1600 }}>
      <div className="modal is-narrow confirm" role="dialog" aria-modal="true" aria-labelledby="notpaid-title">
        <div className="modal-head confirm-head">
          <h2 id="notpaid-title">Why is this not fully paid?</h2>
        </div>
        <div className="modal-body">
          <label className="snooze-field">
            <span className="overline">
              Invoices Not Paid Comment <span className="snooze-req">required</span>
            </span>
            <textarea
              key={comment === null ? 'reading' : 'ready'}
              autoFocus
              className="composer-input snooze-reason"
              value={comment ?? ''}
              disabled={comment === null}
              onChange={(e) => setComment(e.target.value)}
            />
          </label>
          {unread && (
            <p className="ferr" role="alert">The work order could not be read. Close this and try again.</p>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-sm is-ghost" onClick={() => onDone(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-sm is-primary"
            onClick={() => onDone(text)}
            disabled={text === ''}
            title={text === '' ? 'Write the comment first' : undefined}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
