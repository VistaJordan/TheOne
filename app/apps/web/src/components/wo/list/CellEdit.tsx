// A work-order field edited from a LIST (Elise, 2026-12-01): the Work Orders
// table and Incoming Work Orders draw a pencil beside a value, and the pencil
// opens the work order's own typed editor (fieldEdit.tsx) in a small panel —
// the same PATCH, the same permission and the same refusals as the editor on
// the work order. Nothing is offered for a field the person may not edit or
// that nobody types (visit mirrors, Cost, computed fields).

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Icon } from '../../Icon';
import { MessageLines } from '../../MessageLines';
import { FIELD, bool } from '../../../lib/fields';
import {
  FieldEditor,
  draftOf,
  fieldNeverTyped,
  useCanEditField,
  useWoCatalogue,
  useWoFieldSave,
  type FieldEditContext,
} from '../fieldEdit';

/** The promoted list columns that are a field's mirror: editing the column
    edits the field (the API keeps the column in step). `date_received` is left
    out on purpose — the column is a day, the field a day and time. */
const CORE_COLUMN_FIELD: Record<string, string> = {
  client: 'fields.Client',
  trade: 'fields.Trade',
  city: 'fields.City',
  state: 'fields.State',
  nte: `fields.${FIELD.nte}`,
  billing_entity: `fields.${FIELD.comp}`,
};

/** The field a list column edits, or null when the column is not a field. */
export function editableFieldKey(column: string): string | null {
  if (column.startsWith('fields.')) return column;
  return CORE_COLUMN_FIELD[column] ?? null;
}

const PANEL_WIDTH = 320;
/** Room kept under the panel for a dropdown's list. */
const PANEL_ROOM = 340;

interface CellEditProps {
  /** The work order's id (or WO #). */
  woId: string;
  /** Catalogue key, `fields.<bag key>`. */
  fieldKey: string;
  /** The value as the list holds it; the editor starts from it. */
  raw: unknown;
  context?: FieldEditContext;
  /** The value as the list draws it. */
  children?: ReactNode;
  /** In place of the pencil: a text button (Incoming's "fill this" links). */
  trigger?: ReactNode;
  className?: string;
}

export function CellEdit({ woId, fieldKey, raw, context, children, trigger, className }: CellEditProps) {
  const canEdit = useCanEditField(fieldKey);
  const f = useWoCatalogue().get(fieldKey);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);

  const close = useCallback(() => setOpen(false), []);
  const save = useWoFieldSave(woId, () => {
    // The inbox reads the work order's values too.
    void qc.invalidateQueries({ queryKey: ['approvals'] });
    void qc.invalidateQueries({ queryKey: ['approval-counts'] });
    setOpen(false);
  });

  useLayoutEffect(() => {
    if (!open) return;
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - PANEL_WIDTH - 8));
    const top = Math.max(8, Math.min(r.bottom + 4, window.innerHeight - PANEL_ROOM));
    setAt({ top, left });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (t: EventTarget | null) =>
      !(t instanceof Node && (panelRef.current?.contains(t) || btnRef.current?.contains(t)));
    const onDown = (e: MouseEvent) => { if (outside(e.target)) close(); };
    // The panel is fixed: when the list behind it scrolls, it would be left
    // pointing at another row.
    const onScroll = (e: Event) => { if (outside(e.target)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [open, close]);

  if (!canEdit || !f || fieldNeverTyped(f, fieldKey)) {
    // A "fill this" link with nothing to open is plain text.
    return <>{children ?? trigger}</>;
  }

  const start = () => {
    save.clearError();
    setDraft(draftOf(f, raw));
    setOpen((v) => !v);
  };
  // The row itself is a link: nothing in here may reach its click handlers.
  // (A portal's events still bubble through the React tree.)
  const quiet = {
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
    onAuxClick: (e: React.MouseEvent) => e.stopPropagation(),
    onMouseDown: (e: React.MouseEvent) => e.stopPropagation(),
  };

  return (
    <span className={['cedit', open ? 'is-open' : '', className].filter(Boolean).join(' ')}>
      {children}
      <span {...quiet}>
        <button
          type="button"
          ref={btnRef}
          className={trigger ? 'cedit-link' : 'afp-act cedit-pencil'}
          title={`Edit ${f.label}`}
          aria-label={`Edit ${f.label}`}
          aria-expanded={open}
          onClick={start}
        >
          {trigger ?? <Icon name="pencil" size={12} />}
        </button>
      </span>
      {open &&
        createPortal(
          <div
            ref={panelRef}
            className="cedit-panel"
            role="dialog"
            aria-label={`Edit ${f.label}`}
            style={at ? { top: at.top, left: at.left, width: PANEL_WIDTH } : { visibility: 'hidden', width: PANEL_WIDTH }}
            {...quiet}
          >
            <span className="cedit-label">{f.label}</span>
            {f.type === 'boolean' ? (
              <label className="afp-check">
                <input
                  type="checkbox"
                  checked={bool(raw)}
                  disabled={save.isPending}
                  onChange={(e) => save.mutate({ key: fieldKey, value: e.target.checked })}
                />
                <span>{bool(raw) ? 'Yes' : 'No'}</span>
              </label>
            ) : (
              <FieldEditor
                field={f}
                draft={draft}
                onDraft={setDraft}
                onSave={() => save.mutate({ key: fieldKey, value: draft.trim() === '' ? null : draft })}
                onPick={(v) => save.mutate({ key: fieldKey, value: v === '' ? null : v })}
                onCancel={close}
                saving={save.isPending}
                context={context}
                error={save.error}
              />
            )}
            {/* A dropdown draws the refusal inside its open list. */}
            {save.error && f.type !== 'select' && (
              <span className="ife-err" role="alert"><MessageLines text={save.error} /></span>
            )}
          </div>,
          document.body,
        )}
    </span>
  );
}
