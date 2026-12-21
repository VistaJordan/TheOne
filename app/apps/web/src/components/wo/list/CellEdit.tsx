// A work-order field edited from a LIST (Elise, 2026-12-01): the Work Orders
// table and Incoming Work Orders draw a pencil beside a value, and the pencil
// opens the work order's own typed editor (fieldEdit.tsx) in a small panel —
// the same PATCH, the same permission and the same refusals as the editor on
// the work order. Nothing is offered for a field the person may not edit or
// that nobody types (visit mirrors, Cost, computed fields).

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Icon } from '../../Icon';
import { MessageLines } from '../../MessageLines';
import { FIELD, bool } from '../../../lib/fields';
import type { WoFieldDescriptor } from '@theone/shared';
import { CopyValue, FieldEditor, copyTextOf, draftOf, fieldNeverTyped, isMultiPeopleField, isSubcategoryField, useCanEditField, useTickLock, useWoFieldSave, type FieldEditContext } from '../fieldEdit';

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
/** Elise, 2026-12-16 · a long text (Client Quote, Last Update…) opens in a
    panel big enough to read it; a short field keeps the small one. */
const LONG_TEXT_WIDTH = 720;
const LONG_TEXT_HEIGHT = 560;

/** The panel's size for a field, never past the window's edges. */
function panelSize(f: WoFieldDescriptor): { width: number; height: number | undefined; room: number } {
  if (f.subtype !== 'long_text') return { width: PANEL_WIDTH, height: undefined, room: PANEL_ROOM };
  const height = Math.min(LONG_TEXT_HEIGHT, window.innerHeight - 16);
  return { width: Math.min(LONG_TEXT_WIDTH, window.innerWidth - 16), height, room: height + 8 };
}

interface CellEditProps {
  /** The work order's id (or WO #). */
  woId: string;
  /** Catalogue key, `fields.<bag key>`. */
  fieldKey: string;
  /** Its catalogue entry — the caller already holds the catalogue, so a
      table of several hundred cells opens no query of its own. */
  field: WoFieldDescriptor | undefined;
  /** The value as the list holds it; the editor starts from it. */
  raw: unknown;
  context?: FieldEditContext;
  /** The value as the list draws it. */
  children?: ReactNode;
  /** In place of the pencil: a text button (Incoming's "fill this" links). */
  trigger?: ReactNode;
  className?: string;
}

// The row itself is a link: nothing in here may reach its click handlers.
// (A portal's events still bubble through the React tree.)
const quiet = {
  onClick: (e: React.MouseEvent) => e.stopPropagation(),
  onAuxClick: (e: React.MouseEvent) => e.stopPropagation(),
  onMouseDown: (e: React.MouseEvent) => e.stopPropagation(),
};

/** Elise, 2026-12-03 · the value copied straight from the list, beside the
    pencil when the field can be edited and on its own when it cannot. */
export function CellCopy({ text, label, children }: { text: string; label: string; children: ReactNode }) {
  if (text === '') return <>{children}</>;
  return (
    <span className="cedit">
      {children}
      <span {...quiet}><CopyValue text={text} label={label} className="cedit-pencil" /></span>
    </span>
  );
}

export function CellEdit({ woId, fieldKey, field: f, raw, context, children, trigger, className }: CellEditProps) {
  const canEdit = useCanEditField(fieldKey);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);

  if (!canEdit || !f || fieldNeverTyped(f, fieldKey)) {
    // A "fill this" link with nothing to open is plain text.
    if (children === undefined) return <>{trigger}</>;
    return <CellCopy text={copyTextOf(f, raw)} label={f?.label ?? 'value'}>{children}</CellCopy>;
  }

  const toggle = () => {
    if (at) return setAt(null);
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const size = panelSize(f);
    setAt({
      left: Math.max(8, Math.min(r.left, window.innerWidth - size.width - 8)),
      top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - size.room)),
    });
  };

  return (
    <span className={['cedit', at ? 'is-open' : '', className].filter(Boolean).join(' ')}>
      {children}
      <span className="cedit-acts" {...quiet}>
        <button
          type="button"
          ref={btnRef}
          className={trigger ? 'cedit-link' : 'afp-act cedit-pencil'}
          title={`Edit ${f.label}`}
          aria-label={`Edit ${f.label}`}
          aria-expanded={at !== null}
          onClick={toggle}
        >
          {trigger ?? <Icon name="pencil" size={12} />}
        </button>
        {!trigger && <CopyValue text={copyTextOf(f, raw)} label={f.label} className="cedit-pencil" />}
      </span>
      {at &&
        createPortal(
          <Panel woId={woId} fieldKey={fieldKey} field={f} raw={raw} context={context} at={at} anchor={btnRef} onClose={() => setAt(null)} />,
          document.body,
        )}
    </span>
  );
}

/** The open editor. Mounted only while open, so its save mutation and draft
    exist for one cell at a time. */
function Panel({
  woId,
  fieldKey,
  field: f,
  raw,
  context,
  at,
  anchor,
  onClose,
}: {
  woId: string;
  fieldKey: string;
  field: WoFieldDescriptor;
  raw: unknown;
  context?: FieldEditContext;
  at: { top: number; left: number };
  anchor: React.RefObject<HTMLButtonElement>;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const panelRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState(() => draftOf(f, raw));
  const tickLock = useTickLock(fieldKey, raw);
  const size = panelSize(f);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const save = useWoFieldSave(woId, () => {
    // The inbox reads the work order's values too.
    void qc.invalidateQueries({ queryKey: ['approvals'] });
    void qc.invalidateQueries({ queryKey: ['approval-counts'] });
    closeRef.current();
  });

  useEffect(() => {
    const close = () => closeRef.current();
    const outside = (t: EventTarget | null) =>
      // [data-over-cell]: the Not Fully Paid popup this cell opened.
      !(t instanceof Node && (panelRef.current?.contains(t) || anchor.current?.contains(t))) &&
      !(t instanceof Element && t.closest('[data-over-cell]'));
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
  }, [anchor]);

  return (
    <div
      ref={panelRef}
      className={`cedit-panel${f.subtype === 'long_text' ? ' is-long' : ''}`}
      role="dialog"
      aria-label={`Edit ${f.label}`}
      style={{ top: at.top, left: at.left, width: size.width, height: size.height }}
      {...quiet}
    >
      <span className="cedit-label">{f.label}</span>
      {f.type === 'boolean' ? (
        <label className="afp-check" title={tickLock ?? undefined}>
          <input
            type="checkbox"
            checked={bool(raw)}
            disabled={save.isPending || tickLock !== null}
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
          onCancel={onClose}
          saving={save.isPending}
          context={context}
          error={save.error}
        />
      )}
      {/* A dropdown draws the refusal inside its open list. */}
      {save.error && ((f.type !== 'select' && !isSubcategoryField(fieldKey)) || isMultiPeopleField(fieldKey)) && (
        <span className="ife-err" role="alert"><MessageLines text={save.error} /></span>
      )}
    </div>
  );
}
