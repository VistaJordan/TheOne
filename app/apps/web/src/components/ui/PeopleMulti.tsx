import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Icon } from '../Icon';

/**
 * Several people picked in one box (0243, Elise 2026-12-16: a client may have
 * more than one Operations Admin). A button showing the names opens a list to
 * tick; `onChange` follows every tick, `onDone` is called once when the list
 * closes, for a cell that saves by itself. Escape closes it without `onDone`
 * and puts the names back.
 *
 * The list is `position: fixed` like `SearchSelect`'s, so a table never clips
 * it. A name that is chosen but no longer offered stays, to be unticked.
 */
export function PeopleMulti({ value, options, onChange, onDone, onCancel, defaultOpen = false, disabled, id, className = 'fld', label, emptyText = 'Nobody' }: {
  value: readonly string[];
  options: readonly string[];
  onChange?: (names: string[]) => void;
  onDone?: (names: string[]) => void;
  onCancel?: () => void;
  defaultOpen?: boolean;
  disabled?: boolean;
  id?: string;
  className?: string;
  label: string;
  emptyText?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [names, setNames] = useState<string[]>([...value]);
  const opened = useRef<string[]>([...value]);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const has = (list: readonly string[], n: string) => list.some((x) => x.toLowerCase() === n.toLowerCase());
  const shown = open ? names : value;
  // Whatever was chosen when the list opened stays offered.
  const rows = [...opened.current.filter((n) => !has(options, n)), ...options];

  const start = () => {
    opened.current = [...value];
    setNames([...value]);
    setOpen(true);
  };
  const finish = () => { setOpen(false); onDone?.(names); };
  const cancel = () => {
    setOpen(false);
    onChange?.(opened.current);
    onCancel?.();
  };
  const toggle = (n: string) => {
    const next = has(names, n) ? names.filter((x) => x.toLowerCase() !== n.toLowerCase()) : [...names, n];
    setNames(next);
    onChange?.(next);
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = btnRef.current?.getBoundingClientRect();
      const pop = popRef.current;
      if (!r || !pop) return;
      const below = window.innerHeight - r.bottom - 14;
      const above = r.top - 14;
      const up = below < 176 && above > below;
      pop.style.maxHeight = `${Math.min(340, Math.max(120, up ? above : below))}px`;
      pop.style.top = up ? 'auto' : `${r.bottom + 6}px`;
      pop.style.bottom = up ? `${window.innerHeight - r.top + 6}px` : 'auto';
      pop.style.minWidth = `${Math.max(r.width, 220)}px`;
      pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8))}px`;
    };
    place();
    popRef.current?.querySelector<HTMLInputElement>('input')?.focus();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) finishRef.current();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finish(); }
  };

  return (
    <div className="ssel" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        ref={btnRef}
        id={id}
        type="button"
        className={`${className} ssel-btn${open ? ' is-open' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        disabled={disabled}
        onClick={() => (open ? finish() : start())}
      >
        <span className={`fpick-val${shown.length > 0 ? '' : ' is-empty'}`}>{shown.length > 0 ? shown.join(', ') : emptyText}</span>
        <Icon name="chev-d" size={12} />
      </button>
      {open && (
        <div ref={popRef} className="fpick-pop ssel-pop" role="dialog" aria-label={label}>
          <div className="fpick-list is-bare">
            {rows.length === 0 && <p className="fpick-none">Nobody holds this role yet</p>}
            {rows.map((n) => (
              <label key={n} className={`fpick-item pmulti-item${has(names, n) ? ' is-current' : ''}`}>
                <input type="checkbox" checked={has(names, n)} disabled={disabled} onChange={() => toggle(n)} />
                <span className="fpick-item-label">{n}</span>
              </label>
            ))}
          </div>
          <div className="pmulti-foot">
            <button type="button" className="btn btn-sm btn-primary" onClick={finish}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}
