/* The "Required is to…" scope list (comp: .scope). A numbered, drag-reorderable
   list of one-line strings — the ordered steps that become the numbered block in
   the client summary, which is why order is editable at all.

   Since 2026-10-22 (Elise) every section opens with five lines — "Full
   inspection of the working area", three blanks, "Clean the working area"
   (defaultScopeLines in @theone/shared) — and "Add scope line" inserts ABOVE
   the last line so the closing line stays last. Blank lines are kept (and
   saved) until the person removes them; the printed list skips them. The
   incurred section and every option draw the same list. */

import type { ClipboardEvent, KeyboardEvent } from 'react';
import { defaultScopeLines, insertScopeLine, pasteScopeLines, splitPastedScope } from '@theone/shared';
import { moveItem, removeAt, replaceAt } from '../../lib/quoteDraft';
import { scopeFieldId } from '../../lib/quoteTotals';
import { useReorder } from '../../hooks/useReorder';
import { Icon } from '../Icon';
import { SectionResetButton } from './SectionResetButton';

interface ScopeListProps {
  sectionKey: string;
  lines: string[];
  editable: boolean;
  onChange: (lines: string[]) => void;
  /** Painted once the person has tried to submit with no scope line filled. */
  showError?: boolean;
  /** False on a proposed option: its list is optional (Elise, 2026-12-01). */
  required?: boolean;
}

export function ScopeList({ sectionKey, lines, editable, onChange, showError = false, required = true }: ScopeListProps) {
  const reorder = useReorder((from, to) => onChange(moveItem(lines, from, to)));
  const labelId = `scope-lbl-${sectionKey}`;
  const empty = lines.every((l) => l.trim() === '');
  const err = editable && showError && empty;

  // Enter at the end of a line opens the next one — the list is written top to
  // bottom in one pass, and reaching for "Add scope line" every time breaks it.
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>, index: number) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const next = [...lines];
    next.splice(index + 1, 0, '');
    onChange(next);
    window.requestAnimationFrame(() => {
      document.getElementById(scopeFieldId(sectionKey, index + 1))?.focus();
    });
  };

  // 2026-11-10 (Elise) · a pasted block lands one line per scope line, not all
  // in the line the caret was on (an <input> folds the breaks into spaces).
  const onPaste = (e: ClipboardEvent<HTMLInputElement>, index: number) => {
    const pieces = splitPastedScope(e.clipboardData.getData('text'));
    if (!pieces) return;
    e.preventDefault();
    const el = e.currentTarget;
    const value = el.value;
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const { lines: next, last } = pasteScopeLines(lines, index, pieces, value.slice(0, start), value.slice(end));
    onChange(next);
    window.requestAnimationFrame(() => {
      document.getElementById(scopeFieldId(sectionKey, last))?.focus();
    });
  };

  return (
    <div className="field">
      <span className="lbl" id={labelId}>
        Required is to…{' '}
        {required && (
          <>
            <span className="req" aria-hidden="true">*</span>
            <span className="sr">required</span>{' '}
          </>
        )}
        <span className="opt">scope of work</span>
      </span>
      <ol className="scope" aria-labelledby={labelId}>
        {lines.map((line, i) => (
          <li className="scope-row" key={`${sectionKey}-scope-${i}`} {...(editable ? reorder.rowProps(i) : {})}>
            {editable && (
              <button
                type="button"
                className="drag"
                aria-label={`Reorder scope line ${i + 1} — use arrow up and arrow down`}
                title="Drag, or use the arrow keys, to reorder"
                {...reorder.gripProps(i)}
              >
                <Icon name="grip" size={14} />
              </button>
            )}
            <span className="scope-n num">{i + 1}</span>
            <input
              className={`fld${err && i === 0 ? ' is-err' : ''}`}
              id={scopeFieldId(sectionKey, i)}
              aria-label={`Scope line ${i + 1}`}
              aria-invalid={err && i === 0 ? true : undefined}
              value={line}
              disabled={!editable}
              onChange={(e) => onChange(replaceAt(lines, i, e.target.value))}
              onKeyDown={(e) => onKeyDown(e, i)}
              onPaste={(e) => onPaste(e, i)}
            />
            {editable && (
              <button
                type="button"
                className="rowdel"
                aria-label={`Remove scope line ${i + 1}`}
                onClick={() => onChange(lines.length === 1 ? [''] : removeAt(lines, i))}
              >
                <Icon name="trash" size={14} />
              </button>
            )}
          </li>
        ))}
      </ol>
      {err && (
        <span className="err">
          <Icon name="alert" size={12} />
          At least one scope line is required
        </span>
      )}
      {editable && (
        <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            title="Adds a line above the last one, so the closing line stays last"
            onClick={() => onChange(insertScopeLine(lines))}
          >
            <Icon name="plus" size={12} />
            Add scope line
          </button>
          <SectionResetButton part="scope" onReset={() => onChange(defaultScopeLines())} />
        </div>
      )}
    </div>
  );
}
