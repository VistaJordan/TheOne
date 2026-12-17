import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { closeDialog, currentDialog, subscribeDialogs, type DialogRequest } from '../lib/appDialogs';
import { Icon } from './Icon';

/** Draws the pop-up asked for through lib/appDialogs.ts, one at a time. */
export function AppDialogs() {
  const request = useSyncExternalStore(subscribeDialogs, currentDialog);
  return request ? <AppDialog key={request.id} request={request} /> : null;
}

function AppDialog({ request }: { request: DialogRequest }) {
  const { title, message } = request.options;
  const danger = request.kind !== 'tell' && request.options.danger === true;
  const [text, setText] = useState(request.kind === 'text' ? request.options.initial ?? '' : '');
  const boxRef = useRef<HTMLFormElement>(null);
  const blocked = request.kind === 'text' && !request.options.optional && text.trim() === '';

  const cancel = () => {
    closeDialog(request.id);
    if (request.kind === 'confirm') request.resolve(false);
    else if (request.kind === 'text') request.resolve(null);
    else request.resolve();
  };
  const accept = () => {
    if (blocked) return;
    closeDialog(request.id);
    if (request.kind === 'confirm') request.resolve(true);
    else if (request.kind === 'text') request.resolve(text.trim());
    else request.resolve();
  };
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;

  useEffect(() => {
    const before = document.activeElement;
    const box = boxRef.current;
    // The text box, else Cancel (Enter on a fresh dialog must not confirm), else OK.
    box?.querySelector<HTMLElement>('[data-first]')?.focus();
    box?.querySelector('input')?.select();
    // Capture: a dialog or panel underneath must not close on the same Escape.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelRef.current();
      } else if (e.key === 'Tab' && box) {
        const stops = [...box.querySelectorAll<HTMLElement>('input, button:not(:disabled)')];
        const at = stops.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        stops[(at + (e.shiftKey ? stops.length - 1 : 1) + (at < 0 && e.shiftKey ? 1 : 0)) % stops.length]?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  return (
    <div className="modal-scrim app-dialog" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) cancel(); }}>
      <form
        ref={boxRef}
        className={`modal is-narrow confirm is-${danger ? 'danger' : 'info'}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="app-dialog-title"
        aria-describedby={message ? 'app-dialog-message' : undefined}
        onSubmit={(e) => { e.preventDefault(); accept(); }}
      >
        <div className="modal-head confirm-head">
          <span className="confirm-icon" aria-hidden="true">
            <Icon name={danger ? 'alert-circle' : 'info'} size={18} />
          </span>
          <h2 id="app-dialog-title">{title}</h2>
        </div>
        <div className="modal-body">
          {message && <p className="confirm-message" id="app-dialog-message">{message}</p>}
          {request.kind === 'text' && (
            <label className="pf-field">
              <span className="lbl">{request.options.label}</span>
              <input className="fld" data-first value={text} onChange={(e) => setText(e.target.value)} />
            </label>
          )}
        </div>
        <div className="modal-foot">
          {request.kind === 'tell' ? (
            <button type="submit" className="btn-sm" data-first>OK</button>
          ) : (
            <>
              <button type="button" className="btn-sm is-ghost" data-first={request.kind === 'confirm' ? true : undefined} onClick={cancel}>Cancel</button>
              <button type="submit" className={`btn-sm${danger ? ' is-danger' : ''}`} disabled={blocked}>{request.options.confirmLabel}</button>
            </>
          )}
        </div>
      </form>
    </div>
  );
}
