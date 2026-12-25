/* 0057 · The technician boxes of a visit: plain text boxes with the records
   underneath as you type — the technicians hired on this work order first, then
   the ones on file (a dispatcher's own only; everyone else finds them all).
   TechPicker is the name, TechPhonePicker the number (2026-12-25): a whole
   number finds whoever is on file under it and tells the form (`onLookup`).
   Picking one fills both boxes and remembers which record it was, which is what
   puts that technician on the picker's own map next time. */

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { usPhoneInputValue, usPhoneProblem } from '@theone/shared';
import type { TechSearchHit } from '@theone/shared';
import { searchWoTechs } from '../../../api/client';

interface TechPickerProps {
  /** The work order's id or number. */
  woId: string;
  value: string;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Typed by hand — the caller should forget any picked record. */
  onChange: (value: string) => void;
  /** `phone` is shaped for the phone box; '' when there is none on file. */
  onPick: (hit: TechSearchHit, phone: string) => void;
}

interface TechPhoneProps extends TechPickerProps {
  invalid?: boolean;
  /** A whole number was typed: everyone on file under it. */
  onLookup: (phone: string, hits: TechSearchHit[]) => void;
}

export function TechPicker(props: TechPickerProps) {
  return <TechCombo {...props} phoneBox={false} />;
}

export function TechPhonePicker(props: TechPhoneProps) {
  return <TechCombo {...props} phoneBox />;
}

function TechCombo({
  woId, value, disabled, autoFocus, onChange, onPick, phoneBox, invalid, onLookup,
}: TechPickerProps & Partial<TechPhoneProps> & { phoneBox: boolean }) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState(value);
  const [active, setActive] = useState(0);
  // Only a number typed here is looked up, never one the form filled in.
  const [typed, setTyped] = useState(false);
  const box = useRef<HTMLSpanElement>(null);

  // Debounce what is asked of the server, not what is shown in the box.
  useEffect(() => {
    const t = window.setTimeout(() => setTerm(value), 220);
    return () => window.clearTimeout(t);
  }, [value]);

  const whole = phoneBox && usPhoneProblem(value) === null;
  const lookingUp = whole && typed && term === value;

  const hits = useQuery({
    queryKey: ['wo-tech-search', woId, term.trim()],
    queryFn: () => searchWoTechs(woId, term.trim()),
    enabled: open || lookingUp,
    staleTime: 20_000,
  });
  const list = hits.data?.hits ?? [];

  // The number is complete and answered: one person fills the name (the form
  // decides), several stay in the list to pick from.
  const answered = lookingUp ? hits.data : undefined;
  useEffect(() => {
    if (!answered) return;
    setTyped(false);
    onLookup?.(value, answered.hits);
    if (answered.hits.length <= 1) setOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answered]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  const pick = (h: TechSearchHit) => {
    setTyped(false);
    // A whole number typed here is kept: it may be their second one.
    onPick(h, whole ? value : usPhoneInputValue(h.phone ?? ''));
    setOpen(false);
  };

  return (
    <span className="techpick" ref={box}>
      <input
        className={`fld${invalid ? ' is-err' : ''}`}
        value={value}
        type={phoneBox ? 'tel' : 'text'}
        inputMode={phoneBox ? 'numeric' : undefined}
        placeholder={phoneBox ? 'Number first' : 'Name — type to search'}
        disabled={disabled}
        autoFocus={autoFocus}
        role="combobox"
        aria-expanded={open && list.length > 0}
        aria-autocomplete="list"
        aria-invalid={invalid ? true : undefined}
        autoComplete="off"
        onFocus={() => setOpen(true)}
        // Tab moves on to the next box: the list must not stay over it.
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          onChange(phoneBox ? usPhoneInputValue(e.target.value) : e.target.value);
          setTyped(true);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (!open || list.length === 0) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(list.length - 1, i + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
          else if (e.key === 'Enter' && list[active]) { e.preventDefault(); pick(list[active]); }
          else if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
        }}
      />
      {open && list.length > 0 && (
        // The list keeps the box focused, its scrollbar included.
        <ul className="techpick-menu" role="listbox" onMouseDown={(e) => e.preventDefault()}>
          {list.map((h, i) => (
            <li key={h.id} role="option" aria-selected={i === active}>
              <button
                type="button"
                className={`techpick-opt${i === active ? ' is-on' : ''}`}
                // mousedown, not click: the input must not lose focus first.
                onMouseDown={(e) => { e.preventDefault(); pick(h); }}
                onMouseEnter={() => setActive(i)}
              >
                <b>{h.name}</b>
                <span>
                  {[h.phone, h.primary_trade, [h.city, h.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
                </span>
                {h.hired && <span className="chip chip-accent chip-sm">Hired here</span>}
                {h.blacklisted && <span className="chip chip-danger chip-sm">Blacklisted</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
