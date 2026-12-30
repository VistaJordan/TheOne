// Shared inline-editing machinery for work-order fields. Extracted from
// AllFieldsPanel (S7) so EVERY tab can edit the fields it displays, not just
// the All-fields catalogue: the tab cards wrap their values in <InlineField>
// and get the same typed editors, the same permission gate
// (can.edit_wo_fields — enforced again server-side) and the same save path.

import { OA_SEAT_KEY, SUBCATEGORY_ADMIN_HINT, WO_SUBCATEGORY_KEY, WO_TRADE_KEY, assigneeNames, easternInput, subcategoriesOfTrade, twoDecimals, TRADE_LOCKED_SENTENCE, mayEditTrade } from '@theone/shared';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AddressInput } from '../AddressInput';
import { PeopleMulti } from '../ui/PeopleMulti';
import { ADDRESS_KEY, ADDRESS_ZIP_KEY, CLICKUP_OWNED_FIELD_KEYS, CLIENT_FILLED_FIELD_KEYS, COMPUTED_KEYS, DUE_DATE_KEY, HISTORY_FIELD_KEYS, RECALL_CLEAR_SENTENCE, RECALL_KEY, clientOptionsForComp, mayClearRecall, nearDayWord, numericInputValue, zipInputValue, SYSTEM_MONEY_KEYS, VISIT_OWNED_KEYS, fieldPermKey, isViewLevelField, type WoFieldDescriptor } from '@theone/shared';
import {
  ApiRequestError,
  getSubcategoryMap,
  getWoFields,
  patchWorkOrderFields,
  type WorkOrderDetailV2,
} from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { DASH, FIELD, bool, fieldValueToString, money, num, shortDate, shortDateTime } from '../../lib/fields';
import { withNotPaidComment, type FieldSave } from '../../lib/notPaidComment';
import { CopyButton } from '../CopyButton';
import { Icon } from '../Icon';
import { MessageLines } from '../MessageLines';
import { AvailabilityPanel } from './AssigneeAvailability';

/** The seat whose picker also offers "Who's available?" (AssigneeAvailability). */
const ASSIGNEE_FIELD_KEY = `fields.${FIELD.assignee}`;
/** The Client field, whose choices follow the work order's Comp. */
const CLIENT_FIELD_KEY = 'fields.Client';
const ZIP_FIELD_KEY = `fields.${ADDRESS_ZIP_KEY}`;
const ADDRESS_FIELD_KEY = `fields.${ADDRESS_KEY}`;

/** What an editor may need to know about the work order it edits on — today
    only the client, for the Assignee picker's "for this client" list. */
export interface FieldEditContext {
  client: string | null;
  /** The work order's Comp: the Client picker offers only the clients that
      work under it (`clientOptionsForComp`, 2026-10-27). */
  comp?: string | null;
  /** 2026-12-21 · the work order's Trade: the Sub Category dropdown offers
      only that trade's sub-categories (`subcategoriesOfTrade`). */
  trade?: string | null;
}

/** The Trade: dispatchers, OP Admin and above, and not while the quote is submitted. */
export const TRADE_FIELD_KEY = `fields.${WO_TRADE_KEY}`;

/** The Sub Category field: a dropdown of its Trade's sub-categories. */
const SUBCATEGORY_FIELD_KEY = `fields.${WO_SUBCATEGORY_KEY}`;
export const isSubcategoryField = (fieldKey: string): boolean => fieldKey === SUBCATEGORY_FIELD_KEY;

/** The work order's Trade as the Sub Category picker reads it: the Trade
    field, else the mirrored trade column. */
export function woTradeForPicker(wo: { fields?: Record<string, unknown> | null; trade?: string | null }): string | null {
  const bag = (wo.fields ?? {})[WO_TRADE_KEY];
  if (typeof bag === 'string' && bag.trim() !== '') return bag;
  return wo.trade ?? null;
}

/** The active sub-categories per trade (Admin › Settings › Sub-categories). */
export function useSubcategoryMap(enabled = true): Record<string, string[]> | undefined {
  return useSubcategoryList(enabled)?.subcategories;
}

/** The map and the list grouped by trade (the bulk edit's dropdown). */
export function useSubcategoryList(enabled = true) {
  const q = useQuery({ queryKey: ['wo-subcategories'], queryFn: getSubcategoryMap, enabled, staleTime: 5 * 60_000 });
  return q.data;
}

/** The work order's Comp as the Client picker should read it: the '21. Comp'
    field itself (what the Add work order form reads), else the mirrored
    billing_entity column — a row whose mirror is blank still narrows. */
export function woCompForPicker(wo: WorkOrderDetailV2): string | null {
  const bag = (wo.fields ?? {})[FIELD.comp];
  if (typeof bag === 'string' && bag.trim() !== '') return bag;
  return wo.billing_entity ?? null;
}

/** 0243 · a work order may have several OP Admins: ticked, and saved when the
    list closes (Done), where every other dropdown saves on the pick. */
export const isMultiPeopleField = (fieldKey: string): boolean => fieldKey === `fields.${OA_SEAT_KEY}`;

const isUrlValue = (s: string) => /^https?:\/\//i.test(s);

/** Catalogue keys the API derives (visit mirrors, Quote Due Date). */
// 0083 (#10): Total Invoiced comes from the invoice — never typed (SYSTEM_MONEY_KEYS).
// L3 (Wave D): history fields (Previous Assignees) are the system's — read-only for everyone.
const API_OWNED = new Set([...VISIT_OWNED_KEYS, ...COMPUTED_KEYS, ...SYSTEM_MONEY_KEYS, ...HISTORY_FIELD_KEYS, ...CLICKUP_OWNED_FIELD_KEYS, ...CLIENT_FILLED_FIELD_KEYS].map((k) => `fields.${k}`));

/** A field nobody types: not in the catalogue, computed, or the API's own
    (visit mirrors, Cost, history, ClickUp's). The lists' in-cell editor asks
    the same question as the tab cards. */
export function fieldNeverTyped(f: WoFieldDescriptor | undefined, fieldKey: string): boolean {
  return !f || f.subtype === 'formula' || f.subtype === 'attachment' || API_OWNED.has(fieldKey);
}

/** Read-only rendering of one value, typed by its descriptor. */
export function displayValue(f: WoFieldDescriptor, raw: unknown): ReactNode {
  if (f.type === 'boolean') {
    return <span className={bool(raw) ? 'afp-yes' : 'afp-no'}>{bool(raw) ? 'Yes' : 'No'}</span>;
  }
  if (raw === null || raw === undefined || raw === '') return DASH;
  if (f.type === 'money') {
    const n = num(raw);
    return n === null ? fieldValueToString(raw) : money(n);
  }
  // 2026-12-10 (Elise): a figure shows two decimals at most.
  if (f.type === 'number') {
    const n = num(raw);
    if (n !== null) return String(twoDecimals(n));
  }
  if (f.type === 'date') {
    const s = String(raw).slice(0, 10);
    const near = f.key === `fields.${DUE_DATE_KEY}` ? nearDayWord(s) : null;
    return near ?? shortDate(s) ?? fieldValueToString(raw);
  }
  if (f.type === 'datetime') {
    return shortDateTime(String(raw)) ?? fieldValueToString(raw);
  }
  const text = fieldValueToString(raw);
  if (isUrlValue(text)) {
    return (
      <a href={text} target="_blank" rel="noreferrer">
        {text}
      </a>
    );
  }
  return text;
}

/** The value an editor starts from, as a string the input can hold. */
export function draftOf(f: WoFieldDescriptor, raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (f.type === 'date') return String(raw).slice(0, 10);
  if (f.type === 'datetime') {
    const s = String(raw).replace(' ', 'T');
    // A zoned stamp (the API's check-in/out stamps are UTC, '…Z') is shown to
    // the editor in Eastern time, the way the read-only view prints it.
    if (/(Z|[+-]\d{2}:?\d{2})$/.test(s) && s.length > 16) {
      const wall = easternInput(s);
      if (wall) return wall;
    }
    // datetime-local refuses a bare date, so a day-only value gets midnight.
    return s.length >= 16 ? s.slice(0, 16) : s.length === 10 ? `${s}T00:00` : s;
  }
  if (f.type === 'money' || f.type === 'number') {
    const n = num(raw);
    return n === null ? '' : String(twoDecimals(n));
  }
  return String(raw);
}

/** Elise, 2026-12-03 · what copying a value puts on the clipboard: the text as
    read, dates in full. '' = nothing to copy (empty, or a checkbox). */
export function copyTextOf(f: WoFieldDescriptor | undefined, raw: unknown): string {
  if (raw === null || raw === undefined || typeof raw === 'boolean' || f?.type === 'boolean') return '';
  if (String(raw).trim() === '') return '';
  if (f?.type === 'money') {
    const n = num(raw);
    if (n !== null) return money(n);
  }
  if (f?.type === 'date' || f?.type === 'datetime') return draftOf(f, raw).replace(/T00:00$/, '').replace('T', ' ');
  return fieldValueToString(raw);
}

/** The copy button beside a field's value, wherever the pencil sits. */
export function CopyValue({ text, label, className = '' }: { text: string; label: string; className?: string }) {
  if (text === '') return null;
  return <CopyButton value={text} label={`Copy ${label}`} size={12} className={`afp-act ${className}`.trim()} />;
}

/** The field catalogue as a by-key map — every tab shares the one query. */
export function useWoCatalogue(): Map<string, WoFieldDescriptor> {
  const catalogue = useQuery({
    queryKey: ['wo-fields'],
    queryFn: getWoFields,
    staleTime: 5 * 60 * 1000,
  });
  return useMemo(
    () => new Map((catalogue.data?.fields ?? []).map((f) => [f.key, f])),
    [catalogue.data],
  );
}

/** True when the ACTING principal may edit fields at all (same rule as the server). */
export function useCanEditFields(): boolean {
  const { can } = useAuth();
  return can('work_orders', 'edit');
}

/** True when the ACTING principal may edit THIS field (0015: the section
    grant, then the field's own entry in the tree). */
export function useCanEditField(fieldKey: string): boolean {
  const { can, actingAs } = useAuth();
  const key = fieldPermKey(fieldKey);
  // 0133: the header flags and QC Date need only `work_orders` view (same rule as the server).
  // 2026-12-27: the Trade asks the role list as well as the grant.
  if (fieldKey === TRADE_FIELD_KEY && !mayEditTrade(actingAs?.role, !!actingAs?.is_super_admin)) return false;
  const base = can('work_orders', 'edit') || (isViewLevelField(fieldKey) && can('work_orders', 'view'));
  return base && can(key, 'view') && can(key, 'edit');
}

/** One field-save mutation. Invalidates broadly (['work-orders'] covers the
    detail and the list) rather than swapping the detail in by key, so it works
    from any tab card without threading the detail query key through. */
export function useWoFieldSave(woId: string, onSaved?: () => void) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: (input: FieldSave) => patchWorkOrderFields(woId, { [input.key]: input.value, ...input.also }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['work-orders'] });
      void qc.invalidateQueries({ queryKey: ['wo-activity'] });
      void qc.invalidateQueries({ queryKey: ['wo-feed'] });
      void qc.invalidateQueries({ queryKey: ['wo-field-history', woId] });
      // A new Trade re-prices the quote.
      void qc.invalidateQueries({ queryKey: ['wo-quote'] });
      setError(null);
      onSaved?.();
    },
    onError: (err) => {
      setError(err instanceof ApiRequestError ? err.message : 'Could not save this field');
    },
  });
  // Ticking Not Fully Paid asks for its comment first.
  const mutate = (input: FieldSave) => withNotPaidComment(woId, input, (i) => mutation.mutate(i));
  return { mutate, isPending: mutation.isPending, error, clearError: () => setError(null) };
}

/** A tick this person may set but not take off (2026-12-04: the recall tick, for
    the dispatchers): why it is locked, or null. The API refuses it too. */
export function useTickLock(fieldKey: string, raw: unknown): string | null {
  const { actingAs } = useAuth();
  if (fieldKey !== `fields.${RECALL_KEY}` || !bool(raw)) return null;
  return mayClearRecall(actingAs?.role, !!actingAs?.is_super_admin) ? null : RECALL_CLEAR_SENTENCE;
}

interface InlineFieldProps {
  wo: WorkOrderDetailV2;
  /** Catalogue key (`fields.<bag key>`) — the storage address. */
  fieldKey: string;
  /** Custom display; defaults to the typed displayValue rendering. */
  children?: ReactNode;
  /** Accessible name for the pencil ("Edit <label>"); defaults to the field label. */
  label?: string;
  className?: string;
  /** The text to copy when the value shown is not the stored one. */
  copyText?: string;
}

/**
 * A value that edits in place, for the tab cards. Renders the given display
 * (or the typed default), a pencil that swaps in the typed editor, and saves
 * through the shared PATCH path. Renders read-only — no pencil — when the
 * principal lacks edit_wo_fields, when the field is not in the catalogue, or
 * when it is computed (formula/attachment). Booleans render as a live checkbox.
 */
export function InlineField({ wo, fieldKey, children, label, className, copyText }: InlineFieldProps) {
  const canEdit = useCanEditField(fieldKey);
  const byKey = useWoCatalogue();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const save = useWoFieldSave(wo.id, () => setEditing(false));

  const f = byKey.get(fieldKey);
  const jsonKey = fieldKey.startsWith('fields.') ? fieldKey.slice('fields.'.length) : fieldKey;
  const raw = (wo.fields ?? {})[jsonKey];
  const copy = copyText ?? copyTextOf(f, raw);
  const tickLock = useTickLock(fieldKey, raw);

  // The visit log's mirrored keys (0021) and the computed Quote Due Date
  // (0024) are shown wherever they sit, never typed — the API refuses them.
  const readOnly =
    !f || f.subtype === 'formula' || f.subtype === 'attachment' || API_OWNED.has(fieldKey) ||
    // 2026-11-16: an NTE that follows Ecotrak is the sync's alone.
    (wo.nte_synced === true && fieldKey === `fields.${FIELD.nte}`);
  const tradeHeld = canEdit && fieldKey === TRADE_FIELD_KEY && wo.trade_locked === true;
  if (!canEdit || readOnly || tradeHeld) {
    const value = children ?? (f ? displayValue(f, raw) : DASH);
    const shown = tradeHeld ? <span title={TRADE_LOCKED_SENTENCE}>{value}</span> : value;
    if (copy === '') return <span className={className}>{shown}</span>;
    return (
      <span className={['ife', className].filter(Boolean).join(' ')}>
        {shown}
        <CopyValue text={copy} label={label ?? f?.label ?? jsonKey} className="ife-pencil" />
      </span>
    );
  }

  if (f.type === 'boolean') {
    return (
      <label className={['afp-check', className].filter(Boolean).join(' ')} title={tickLock ?? undefined}>
        <input
          type="checkbox"
          checked={bool(raw)}
          disabled={save.isPending || tickLock !== null}
          onChange={(e) => save.mutate({ key: fieldKey, value: e.target.checked })}
        />
        <span>{bool(raw) ? 'Yes' : 'No'}</span>
      </label>
    );
  }

  if (editing) {
    return (
      <span className={['ife is-editing', className].filter(Boolean).join(' ')}>
        <FieldEditor
          field={f}
          draft={draft}
          onDraft={setDraft}
          onSave={() => save.mutate({ key: fieldKey, value: draft.trim() === '' ? null : draft })}
          onPick={(v) => save.mutate({ key: fieldKey, value: v === '' ? null : v })}
          onCancel={() => { setEditing(false); save.clearError(); }}
          saving={save.isPending}
          context={{ client: wo.client, comp: woCompForPicker(wo), trade: woTradeForPicker(wo) }}
          error={save.error}
        />
        {/* A dropdown draws the refusal inside its open list (it would cover this line). */}
        {save.error && ((f.type !== 'select' && !isSubcategoryField(fieldKey)) || isMultiPeopleField(fieldKey)) && (
          <span className="ife-err" role="alert"><MessageLines text={save.error} /></span>
        )}
      </span>
    );
  }

  return (
    <span className={['ife', className].filter(Boolean).join(' ')}>
      {children ?? displayValue(f, raw)}
      <button
        type="button"
        className="afp-act ife-pencil"
        title={`Edit ${label ?? f.label}`}
        onClick={() => { setDraft(draftOf(f, raw)); setEditing(true); }}
      >
        <Icon name="pencil" size={12} />
      </button>
      <CopyValue text={copy} label={label ?? f.label} className="ife-pencil" />
    </span>
  );
}

// ── Inline editor, typed by subtype ──────────────────────────────────────────

export function FieldEditor({
  field,
  draft,
  onDraft,
  onSave,
  onPick,
  onCancel,
  saving,
  context,
  error,
}: {
  field: WoFieldDescriptor;
  draft: string;
  onDraft: (v: string) => void;
  onSave: () => void;
  /** Select fields save the moment an option is picked — no ✓ step. */
  onPick: (value: string) => void;
  onCancel: () => void;
  saving: boolean;
  /** The work order's client, so the Assignee seat can offer "Who's available?". */
  context?: FieldEditContext;
  /** The last save's refusal. A dropdown shows it inside its open list, where
      it is seen; the list would otherwise cover a message drawn under it. */
  error?: string | null;
}) {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && field.subtype !== 'long_text') {
      e.preventDefault();
      onSave();
    }
    if (e.key === 'Escape') onCancel();
  };

  let input: ReactNode;
  const multi = isMultiPeopleField(field.key);
  const [began] = useState(() => assigneeNames(draft));
  const sub = isSubcategoryField(field.key);
  const subMap = useSubcategoryMap(sub);
  if (sub) {
    // 2026-12-21 (Elise): the Trade's sub-categories only, never typed. A
    // value already on file stays shown (and can be cleared).
    const trade = (context?.trade ?? '').trim();
    const subs = subcategoriesOfTrade(subMap, trade);
    input =
      subMap && subs.length === 0 && draft.trim() === '' ? (
        <span className="ife-note" role="note">
          {trade === '' ? 'Pick the Trade first.' : `${trade} has no sub-categories (${SUBCATEGORY_ADMIN_HINT}).`}
        </span>
      ) : (
        <ComboSelect
          options={subs.map((s) => ({ value: s, label: s }))}
          current={draft}
          saving={saving || !subMap}
          onPick={onPick}
          onCancel={onCancel}
          error={error}
        />
      );
  } else if (multi) {
    input = (
      <PeopleMulti
        value={assigneeNames(draft)}
        options={(field.options ?? []).map((o) => o.value)}
        onChange={(names) => onDraft(names.join(', '))}
        onDone={(names) => {
          const same = names.length === began.length && names.every((n) => began.includes(n));
          if (same) onCancel();
          else onPick(names.join(', '));
        }}
        onCancel={onCancel}
        disabled={saving}
        label={field.label}
        defaultOpen
      />
    );
  } else if (field.type === 'select') {
    input = (
      <ComboSelect
        options={
          field.key === CLIENT_FIELD_KEY
            ? clientOptionsForComp(field.options ?? [], context?.comp, draft)
            : (field.options ?? [])
        }
        current={draft}
        saving={saving}
        onPick={onPick}
        onCancel={onCancel}
        availability={context && field.key === ASSIGNEE_FIELD_KEY ? { client: context.client } : undefined}
        error={error}
      />
    );
  } else if (field.key === ADDRESS_FIELD_KEY) {
    // 0140 · Google Maps' addresses as it is typed; a pick fills the box and
    // the ✓ saves it, so a wrong address from the client is corrected here.
    input = <AddressInput value={draft} onChange={onDraft} onKeyDown={onKeyDown} autoFocus hint />;
  } else if (field.subtype === 'long_text') {
    input = (
      <textarea
        rows={4}
        value={draft}
        onChange={(e) => onDraft(e.target.value)}
        onKeyDown={onKeyDown}
        autoFocus
      />
    );
  } else {
    const type =
      field.type === 'date' ? 'date'
      : field.type === 'datetime' ? 'datetime-local'
      : field.subtype === 'phone' ? 'tel'
      : field.subtype === 'url' ? 'url'
      : 'text';
    // Zip Code takes digits only; money and numbers digits and one point —
    // letters never reach the box (a type="number" box still lets "e" in).
    const zip = field.key === ZIP_FIELD_KEY;
    const numeric = field.type === 'money' || field.type === 'number';
    input = (
      <input
        type={type}
        value={draft}
        onChange={(e) =>
          onDraft(
            zip ? zipInputValue(e.target.value)
            : numeric ? numericInputValue(e.target.value, { money: field.type === 'money', allowNegative: field.type === 'number' })
            : e.target.value,
          )
        }
        inputMode={zip ? 'numeric' : numeric ? 'decimal' : undefined}
        maxLength={zip ? 10 : undefined}
        onKeyDown={onKeyDown}
        autoFocus
      />
    );
  }

  return (
    <span className="afp-editor">
      {input}
      {field.type !== 'select' && !multi && !sub && (
        <button type="button" className="afp-act is-save" title="Save" onClick={onSave} disabled={saving}>
          <Icon name="check" size={12} />
        </button>
      )}
      {/* The ticked list closes itself; ✕ is only the way out of a refusal. */}
      {(!multi || error) && (
        <button type="button" className="afp-act" title="Cancel" onClick={onCancel} disabled={saving}>
          <Icon name="x" size={12} />
        </button>
      )}
    </span>
  );
}

// ── Searchable option picker (dropdown fields — FM alone has ~125 options) ───

export function ComboSelect({
  options,
  current,
  saving,
  onPick,
  onCancel,
  availability,
  error,
}: {
  options: { value: string; label: string }[];
  current: string;
  saving: boolean;
  onPick: (value: string) => void;
  onCancel: () => void;
  /** Set on the Assignee seat: the pop offers "Who's available?", which swaps
      the option list for the load view (AssigneeAvailability) until Back. */
  availability?: { client: string | null };
  /** A refused pick (e.g. the Ready to Assign gate), drawn at the top of the list. */
  error?: string | null;
}) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [showLoad, setShowLoad] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const popRef = useRef<HTMLSpanElement>(null);

  // A value that predates the current vocabulary must stay pickable.
  const all = useMemo(
    () =>
      current !== '' && !options.some((o) => o.value === current)
        ? [{ value: current, label: current }, ...options]
        : options,
    [options, current],
  );

  const needle = q.trim().toLowerCase();
  const shown = needle
    ? all.filter(
        (o) => o.label.toLowerCase().includes(needle) || o.value.toLowerCase().includes(needle),
      )
    : all;

  useEffect(() => {
    setActive(0);
  }, [needle]);

  useEffect(() => {
    popRef.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) onCancel();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onCancel]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') onCancel();
    else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, shown.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (shown[active]) onPick(shown[active].value);
    }
  };

  return (
    <span className="combo" ref={rootRef}>
      <input
        type="search"
        autoFocus
        value={q}
        placeholder={current || 'Search…'}
        disabled={saving}
        aria-label="Search options"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <span className={`combo-pop${showLoad ? ' is-wide' : ''}`} role={showLoad ? undefined : 'listbox'} ref={popRef}>
        {error && (
          <span className="combo-err" role="alert">
            <MessageLines text={error} />
          </span>
        )}
        {availability && (
          <button type="button" className="combo-tool" disabled={saving} onClick={() => setShowLoad((v) => !v)}>
            <Icon name={showLoad ? 'arrow-l' : 'user'} size={12} />
            {showLoad ? 'Back to search' : 'Who’s available?'}
          </button>
        )}
        {availability && showLoad && (
          <AvailabilityPanel compact client={availability.client} current={current} disabled={saving} onPick={onPick} />
        )}
        {!showLoad && current !== '' && needle === '' && (
          <button type="button" className="combo-opt is-clear" disabled={saving} onClick={() => onPick('')}>
            — clear —
          </button>
        )}
        {!showLoad && shown.map((o, i) => (
          <button
            type="button"
            role="option"
            aria-selected={o.value === current}
            key={o.value}
            className={`combo-opt${i === active ? ' is-active' : ''}${o.value === current ? ' is-current' : ''}`}
            disabled={saving}
            onMouseEnter={() => setActive(i)}
            onClick={() => onPick(o.value)}
          >
            {o.label}
            {o.value === current && <span className="combo-check">✓</span>}
          </button>
        ))}
        {!showLoad && shown.length === 0 && <span className="combo-none">No match for “{q}”</span>}
      </span>
    </span>
  );
}
