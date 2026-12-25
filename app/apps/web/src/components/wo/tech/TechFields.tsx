/* 2026-12-25 (Elise) · the technician on a visit, phone number first: the
   number is who they are. A whole number that is on file fills in the name; a
   new one asks for it, and the API saves the technician with the visit. Used
   by New visit, a visit's edit form and every added technician. */

import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { sameTechName, usPhoneProblem } from '@theone/shared';
import type { TechSearchHit } from '@theone/shared';
import { TechPicker, TechPhonePicker } from './TechPicker';
import { Icon } from '../../Icon';

export interface TechDraft {
  name: string;
  phone: string;
  /** The record they were picked from; null = typed by hand. */
  vendor_id: string | null;
}

interface TechFieldsProps {
  woId: string;
  value: TechDraft;
  onChange: (next: TechDraft) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  /** "Technician", or "Technician 2" for an added one. */
  label?: string;
  /** Paint the empty boxes red (after a submit attempt). */
  showMissing?: boolean;
}

export function TechFields({ woId, value, onChange, disabled, autoFocus, label = 'Technician', showMissing }: TechFieldsProps) {
  // Who the number typed last belongs to ([] = nobody on file).
  const [found, setFound] = useState<{ phone: string; hits: TechSearchHit[] } | null>(null);
  // The name in the box came from the number, so a new number clears it.
  const filled = useRef(false);

  const use = (h: TechSearchHit) => {
    filled.current = true;
    onChange({ ...value, name: h.name, vendor_id: h.id });
  };

  const onLookup = (phone: string, hits: TechSearchHit[]) => {
    setFound({ phone, hits });
    if (hits.length !== 1) return;
    if (!value.name.trim() || sameTechName(value.name, hits[0].name)) use(hits[0]);
  };

  const phoneProblem = value.phone.trim() !== '' ? usPhoneProblem(value.phone) : null;
  const onFile = found && found.phone === value.phone ? found.hits : null;
  const same = onFile?.some((h) => h.id === value.vendor_id || sameTechName(h.name, value.name)) ?? false;

  let hint: ReactNode = null;
  if (onFile && value.name.trim() && !same) {
    hint =
      onFile.length === 0 ? (
        value.vendor_id === null && <>Not on file: a new technician is saved with this number.</>
      ) : (
        <>
          This number is on file as <b>{onFile.map((h) => h.name).join(', ')}</b>.{' '}
          {onFile.length === 1 && (
            <button type="button" className="linkbtn" disabled={disabled} onClick={() => use(onFile[0])}>
              Use {onFile[0].name}
            </button>
          )}
        </>
      );
  } else if (onFile && onFile.length === 0 && !value.name.trim()) {
    hint = <>This number is not on file. Type the technician’s name.</>;
  }

  return (
    <>
      <label className="field">
        <span className={`lbl${showMissing && !value.phone.trim() ? ' is-missing' : ''}`}>Phone</span>
        <TechPhonePicker
          woId={woId}
          value={value.phone}
          invalid={phoneProblem !== null}
          disabled={disabled}
          autoFocus={autoFocus}
          onChange={(phone) => {
            const stale = filled.current;
            filled.current = false;
            onChange(stale ? { name: '', phone, vendor_id: null } : { ...value, phone });
          }}
          onPick={(h, phone) => {
            filled.current = true;
            onChange({ name: h.name, phone, vendor_id: h.id });
          }}
          onLookup={onLookup}
        />
      </label>
      <label className="field">
        <span className={`lbl${showMissing && !value.name.trim() ? ' is-missing' : ''}`}>{label}</span>
        <TechPicker
          woId={woId}
          value={value.name}
          disabled={disabled}
          onChange={(name) => {
            filled.current = false;
            onChange({ ...value, name, vendor_id: null });
          }}
          onPick={(h, phone) => {
            filled.current = false;
            onChange({ name: h.name, phone: phone || value.phone, vendor_id: h.id });
          }}
        />
      </label>
      {/* Under the whole row, so the boxes stay in line. */}
      {(phoneProblem || hint) && (
        <div className="cv-techhint cv-hint" aria-live="polite">
          {phoneProblem ? <span className="err"><Icon name="alert" size={12} />{phoneProblem}</span> : hint}
        </div>
      )}
    </>
  );
}
