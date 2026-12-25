import { Children, isValidElement, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ChangeEvent, KeyboardEvent, ReactElement, ReactNode } from 'react';
import { Icon } from '../Icon';

/**
 * A drop-in for a filter's native <select> that can be searched (Elise,
 * 2026-12-09: "for all filters in all pages, add the option to search the
 * value"). It takes the same props and the same <option> / <optgroup>
 * children, and calls `onChange` with an event-like object whose
 * `target.value` (and `currentTarget.value`) is the picked value, so a filter
 * moves over by renaming `select` to `SearchSelect` and nothing else.
 *
 * The panel is `position: fixed`, placed from the button's box, so a filter
 * bar inside a card or a scrolling table never clips it. Typing filters the
 * list; ↑ / ↓ move, Enter picks, Escape closes. The visual kit is the admin
 * console's field picker (`.fpick-*` in auth.css).
 */

interface Opt {
  value: string;
  label: string;
  disabled: boolean;
  group?: string;
}

type SelectChange = ChangeEvent<HTMLSelectElement>;

export interface SearchSelectProps {
  value: string | number | readonly string[] | undefined;
  onChange?: (e: SelectChange) => void;
  children?: ReactNode;
  className?: string;
  id?: string;
  title?: string;
  disabled?: boolean;
  style?: CSSProperties;
  'aria-label'?: string;
  /** Placeholder for the search box. */
  searchPlaceholder?: string;
  /** On the closed button while the '' choice is picked, when the list calls it "All". */
  emptyLabel?: string;
  /** Drawn under the list, for a value that has to be typed. */
  footer?: (close: () => void) => ReactNode;
}

/** The text of an option's children — `{name} · {n} open` reads as one line. */
function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return '';
}

function collect(children: ReactNode, out: Opt[], group?: string) {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const el = child as ReactElement<{
      value?: string | number;
      children?: ReactNode;
      disabled?: boolean;
      label?: string;
    }>;
    if (el.type === 'option') {
      const label = textOf(el.props.children);
      const value = el.props.value !== undefined ? String(el.props.value) : label;
      out.push({ value, label, disabled: !!el.props.disabled, group });
    } else if (el.type === 'optgroup') {
      collect(el.props.children, out, el.props.label);
    } else {
      // A fragment, or a component that renders options straight through.
      collect(el.props.children, out, group);
    }
  });
}

const MAX_H = 340;
const MIN_H = 176;
const GAP = 6;
const EDGE = 8;

export function SearchSelect({
  value,
  onChange,
  children,
  className,
  id,
  title,
  disabled,
  style,
  'aria-label': ariaLabel,
  searchPlaceholder,
  emptyLabel,
  footer,
}: SearchSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const options: Opt[] = [];
  collect(children, options);
  const current = String(value ?? '');
  const selected = options.find((o) => o.value === current) ?? null;

  const q = search.trim().toLowerCase();
  const rows = q
    ? options.filter((o) => o.label.toLowerCase().includes(q) || (o.group ?? '').toLowerCase().includes(q))
    : options;

  useEffect(() => {
    if (open) {
      const i = rows.findIndex((r) => r.value === current);
      setActive(i < 0 ? 0 : i);
      return;
    }
    setSearch('');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the panel opens or closes
  }, [open]);

  useEffect(() => {
    if (open) setActive(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset to the top as the search changes
  }, [search]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = btnRef.current?.getBoundingClientRect();
      const pop = popRef.current;
      if (!r || !pop) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const below = vh - r.bottom - GAP - EDGE;
      const above = r.top - GAP - EDGE;
      const up = below < MIN_H && above > below;
      pop.style.maxHeight = `${Math.min(footer ? MAX_H + 130 : MAX_H, Math.max(120, up ? above : below))}px`;
      pop.style.top = up ? 'auto' : `${r.bottom + GAP}px`;
      pop.style.bottom = up ? `${vh - r.top + GAP}px` : 'auto';
      pop.style.minWidth = `${Math.max(r.width, 240)}px`;
      const w = pop.offsetWidth;
      pop.style.left = `${Math.max(EDGE, Math.min(r.left, vw - w - EDGE))}px`;
    };
    place();
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && popRef.current?.contains(e.target)) return;
      place();
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const choose = (v: string) => {
    setOpen(false);
    btnRef.current?.focus();
    if (v === current) return;
    const target = { value: v, name: id ?? '' } as unknown as HTMLSelectElement;
    onChange?.({ target, currentTarget: target } as unknown as SelectChange);
  };

  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        btnRef.current?.focus();
      }
      return;
    }
    if (e.key === 'Tab') { setOpen(false); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => Math.min(rows.length - 1, Math.max(0, i + step)));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      const row = rows[active];
      if (row && !row.disabled) choose(row.value);
    }
  };

  // Typing on the closed button opens the panel with that letter in the search
  // box, the way a native select jumps on a key.
  const onBtnKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!open && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') {
      e.preventDefault();
      setSearch(e.key);
      setOpen(true);
      return;
    }
    onKey(e);
  };

  let lastGroup: string | undefined;

  return (
    <div className="ssel" ref={rootRef}>
      <button
        ref={btnRef}
        id={id}
        type="button"
        className={[className, 'ssel-btn', open ? 'is-open' : ''].filter(Boolean).join(' ')}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={title}
        style={style}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onBtnKey}
      >
        <span className={`fpick-val${selected && selected.value !== '' ? '' : ' is-empty'}`}>
          {selected?.value === '' && emptyLabel ? emptyLabel : selected ? selected.label : current || '—'}
        </span>
        <Icon name="chev-d" size={12} />
      </button>

      {open && (
        <div ref={popRef} className="fpick-pop ssel-pop" role="dialog" aria-label={ariaLabel}>
          <div className="fpick-search">
            <Icon name="search" size={14} />
            <input
              type="text"
              autoFocus
              autoComplete="off"
              value={search}
              placeholder={searchPlaceholder ?? 'Search…'}
              aria-label={ariaLabel ? `Search — ${ariaLabel}` : 'Search'}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={onKey}
            />
          </div>
          <div className="fpick-list" role="listbox" ref={listRef} data-oknob-own="">
            {rows.length === 0 && <p className="fpick-none">Nothing matches “{search.trim()}”</p>}
            {rows.map((o, i) => {
              const head = o.group && o.group !== lastGroup ? o.group : null;
              lastGroup = o.group;
              const isCurrent = o.value === current;
              return (
                <div key={`${o.group ?? ''}\u0000${o.value}\u0000${i}`}>
                  {head && <div className="fpick-group">{head}</div>}
                  <button
                    type="button"
                    role="option"
                    aria-selected={isCurrent}
                    data-i={i}
                    disabled={o.disabled}
                    className={`fpick-item fpick-opt${i === active ? ' is-active' : ''}${isCurrent ? ' is-current' : ''}${o.value === '' ? ' fpick-any' : ''}`}
                    onMouseMove={() => setActive(i)}
                    onClick={() => choose(o.value)}
                  >
                    <span className="fpick-item-label">{o.label}</span>
                    {isCurrent && <Icon name="check" size={12} />}
                  </button>
                </div>
              );
            })}
          </div>
          {footer?.(() => { setOpen(false); btnRef.current?.focus(); })}
        </div>
      )}
    </div>
  );
}
