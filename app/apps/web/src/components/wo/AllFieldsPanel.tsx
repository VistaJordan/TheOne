// The "All fields" tab (S7) — the curated catalogue rendered as a two-column
// list with search, inline editing, per-field history and per-USER ordering.
//
// What renders is the CATALOGUE (every defined field, valued or not), not the
// raw JSONB bag: an empty field must be visible to be fillable, and bag keys an
// admin has not defined are deliberately invisible until re-added in
// Admin › Custom fields.
//
// Ordering has three modes:
//   default   the operator's SECTIONS (lib/woFieldSections.ts — Client,
//             Finances, Site, …), each section's fields in the specified order
//   alpha     A→Z by label, one flat list
//   manual    the user's own drag order, one flat list
// Comp is in no section and no list: it renders as a control beside the
// search box, always visible.
// The choice + the manual order persist server-side per ACCOUNT (user_pref,
// key 'wo.fields.order'), so it follows the person to any machine and applies
// to every work order — and to nobody else.
//
// Permissions ride on the ACTING principal (same rule as the server):
//   can.edit_wo_fields     → inline editors
//   can.view_field_history → the per-row history drawer

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryKey } from '@tanstack/react-query';
import {
  CICO_SECTION_SLUG,
  SIGNOFF_FIELD_KEY,
  CLICKUP_OWNED_FIELD_KEYS, CLIENT_FILLED_FIELD_KEYS, COMPUTED_KEYS,
  HISTORY_FIELD_KEYS,
  SYSTEM_MONEY_KEYS,
  VISIT_HIDDEN_KEYS,
  VISIT_OWNED_KEYS,
  RECALL_CLEAR_SENTENCE,
  RECALL_KEY,
  createdByText,
  createdSourceLabel,
  TRADE_LOCKED_SENTENCE,
  mayClearRecall,
  mayEditTrade,
  fieldPermKey,
  isViewLevelField,
  type ActivityEntry,
  type WoFieldDescriptor,
} from '@theone/shared';
import {
  ApiRequestError,
  getFieldHistory,
  getUserPref,
  getWoFields,
  patchWorkOrderFields,
  setUserPref,
  type WorkOrderDetailV2,
} from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { withNotPaidComment, type FieldSave } from '../../lib/notPaidComment';
import { useReorder } from '../../hooks/useReorder';
import {
  COMP_FIELD_KEY,
  FIELD_SECTIONS,
  MORE_SECTION_ICON,
  MORE_SECTION_TITLE,
} from '../../lib/woFieldSections';
import type { IconName } from '../Icon';
import { DASH, FIELD, bool, feedTime, fieldValueToString, initials, isCostOverNte } from '../../lib/fields';
import { formatValue, unwrap } from '../../lib/auditFormat';
import { resolveMoney } from '../../lib/woDerive';
import { Icon } from '../Icon';

import { CicoCard } from './CicoCard';
import { SignoffPanel } from './SignoffPanel';
import { TRADE_FIELD_KEY, CopyValue, FieldEditor, copyTextOf, displayValue as display, draftOf, woCompForPicker, woTradeForPicker } from './fieldEdit';
import { FieldHistory } from './FieldHistory';

const ORDER_PREF_KEY = 'wo.fields.order';
/** Not drawn: the Client row says the same thing (2026-10-30). */
const FM_FIELD_KEY = `fields.${FIELD.fm}`;

/** The check-in/out fields the VISIT LOG renders (0021): not list rows. */
const VISIT_HIDDEN = new Set(VISIT_HIDDEN_KEYS.map((k) => `fields.${k}`));
/** Every field the visit log writes — read-only wherever it still shows
    (tech name / phone stay in Technician, mirroring the latest visit). */
const VISIT_OWNED = new Set([...VISIT_OWNED_KEYS, ...COMPUTED_KEYS, ...SYSTEM_MONEY_KEYS, ...HISTORY_FIELD_KEYS, ...CLICKUP_OWNED_FIELD_KEYS, ...CLIENT_FILLED_FIELD_KEYS].map((k) => `fields.${k}`));

type OrderMode = 'default' | 'alpha' | 'manual';

interface OrderPref {
  mode: OrderMode;
  /** Catalogue keys in the user's chosen order (manual mode). */
  order?: string[];
}

interface AllFieldsPanelProps {
  wo: WorkOrderDetailV2;
  /** The detail query's key, so a save can swap in the fresh detail. */
  detailKey: QueryKey;
}

// display/draftOf/FieldEditor/ComboSelect moved to ./fieldEdit so every tab
// card can reuse them — this panel keeps the ordering, search and history.

export function AllFieldsPanel({ wo, detailKey }: AllFieldsPanelProps) {
  const { can, actingAs } = useAuth();
  const canEdit = can('work_orders', 'edit');
  const canHistory = can('work_orders/history', 'view');

  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const catalogue = useQuery({
    queryKey: ['wo-fields'],
    queryFn: getWoFields,
    staleTime: 5 * 60 * 1000,
  });

  // Every custom (bag-backed) field, in ADMIN order — the catalogue is already
  // sorted by field_def.position. Comp is pulled out of the list (it renders
  // as a toolbar control beside the search box), and so are the five fields
  // the visit log owns — the CICO card below shows those as the log itself.
  // FM is the Client under ClickUp's spelling (Elise, 2026-10-30: "keep only
  // one"), so the card shows Client alone; FM stays on the record for ClickUp
  // and the check-in fallback, and keeps its permission path in FIELD_SECTIONS.
  const fields = useMemo(
    () =>
      (catalogue.data?.fields ?? []).filter(
        (f) => f.custom && f.key !== COMP_FIELD_KEY && f.key !== FM_FIELD_KEY && !VISIT_HIDDEN.has(f.key),
      ),
    [catalogue.data],
  );
  const compField = useMemo(
    () => (catalogue.data?.fields ?? []).find((f) => f.key === COMP_FIELD_KEY) ?? null,
    [catalogue.data],
  );

  // ── Per-user order ─────────────────────────────────────────────────────────
  const prefQuery = useQuery({
    queryKey: ['user-pref', ORDER_PREF_KEY],
    queryFn: () => getUserPref<OrderPref>(ORDER_PREF_KEY),
    staleTime: 5 * 60 * 1000,
  });
  // Local override wins the moment the user touches the control; the server
  // copy is the cross-machine backup, not the render path.
  const [localPref, setLocalPref] = useState<OrderPref | null>(null);
  const pref: OrderPref = localPref ?? prefQuery.data?.value ?? { mode: 'default' };

  const savePref = (next: OrderPref) => {
    setLocalPref(next);
    void setUserPref(ORDER_PREF_KEY, next).catch(() => {
      /* a failed pref write only costs cross-machine sync — never block the UI */
    });
  };

  const ordered = useMemo(() => {
    if (pref.mode === 'alpha') {
      return [...fields].sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }));
    }
    if (pref.mode === 'manual' && pref.order?.length) {
      const at = new Map(pref.order.map((k, i) => [k, i]));
      // Fields the stored order has never seen (new admin fields) keep their
      // admin position relative to each other, after the ordered ones.
      return [...fields].sort((a, b) => {
        const ia = at.get(a.key) ?? pref.order!.length + fields.indexOf(a);
        const ib = at.get(b.key) ?? pref.order!.length + fields.indexOf(b);
        return ia - ib;
      });
    }
    return fields;
  }, [fields, pref]);

  const needle = q.trim().toLowerCase();
  const fieldMatches = (f: WoFieldDescriptor) =>
    !needle || f.label.toLowerCase().includes(needle) || f.key.toLowerCase().includes(needle);
  // A search for a section's title ("site", "dates") finds every field in it.
  const titleMatches = (title: string) => needle !== '' && title.toLowerCase().includes(needle);
  const sectionTitleOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of FIELD_SECTIONS) for (const k of s.keys) if (!m.has(k)) m.set(k, s.title);
    return m;
  }, []);
  const matches = (f: WoFieldDescriptor) =>
    fieldMatches(f) || titleMatches(sectionTitleOf.get(f.key) ?? MORE_SECTION_TITLE);
  const shown = ordered.filter(matches);

  // Default mode renders the operator's sections; a field the config does not
  // name still shows, under a trailing catch-all heading.
  const sections = useMemo(() => {
    const byKey = new Map(fields.map((f) => [f.key, f]));
    const used = new Set<string>();
    const out: { title: string; slug: string; icon: IconName; wide?: boolean; fields: WoFieldDescriptor[] }[] = [];
    for (const s of FIELD_SECTIONS) {
      const members = s.keys
        .map((k) => byKey.get(k))
        .filter((f): f is WoFieldDescriptor => Boolean(f));
      for (const f of members) used.add(f.key);
      if (members.length > 0) out.push({ title: s.title, slug: s.slug, icon: s.icon, wide: s.wide, fields: members });
    }
    const rest = fields.filter((f) => !used.has(f.key));
    if (rest.length > 0) out.push({ title: MORE_SECTION_TITLE, slug: 'more', icon: MORE_SECTION_ICON, fields: rest });
    return out;
  }, [fields]);
  const shownSections = sections
    .map((s) => ({ ...s, fields: titleMatches(s.title) ? s.fields : s.fields.filter(fieldMatches) }))
    .filter((s) => s.fields.length > 0);

  const setMode = (mode: OrderMode) => {
    if (mode === 'manual') {
      // First switch: freeze whatever is on screen as the starting order.
      savePref({ mode, order: pref.order?.length ? pref.order : ordered.map((f) => f.key) });
    } else {
      savePref({ ...pref, mode });
    }
  };

  const reorder = useReorder((from, to) => {
    if (to < 0 || to >= ordered.length) return;
    const keys = ordered.map((f) => f.key);
    const [moved] = keys.splice(from, 1);
    keys.splice(to, 0, moved);
    savePref({ mode: 'manual', order: keys });
  });
  // Dragging only makes sense over the FULL list — a filtered index would move
  // the wrong row.
  const dragEnabled = pref.mode === 'manual' && needle === '';

  // ── Saving a value ─────────────────────────────────────────────────────────
  const save = useMutation({
    mutationFn: (input: FieldSave) => patchWorkOrderFields(wo.id, { [input.key]: input.value, ...input.also }),
    onSuccess: (res) => {
      qc.setQueryData(detailKey, res.detail);
      // The list page mirrors several of these values; the trail grew a row.
      void qc.invalidateQueries({ queryKey: ['work-orders'] });
      void qc.invalidateQueries({ queryKey: ['wo-activity'] });
      void qc.invalidateQueries({ queryKey: ['wo-feed'] });
      void qc.invalidateQueries({ queryKey: ['wo-field-history', wo.id] });
      // A new Trade re-prices the quote.
      void qc.invalidateQueries({ queryKey: ['wo-quote'] });
      setEditing(null);
      setSaveError(null);
    },
    onError: (err) => {
      setSaveError(err instanceof ApiRequestError ? err.message : 'Could not save this field');
    },
  });

  // Controls that save on change (checkboxes, Comp): each follows its OWN
  // field's grant, as the API does, so a view-only field cannot be clicked at
  // all; and only the one being saved locks, so the rest of the tab holds still.
  // 0133: the header flags and QC Date need only `work_orders` view, as on the API.
  // 2026-12-27: the Trade is OP Admin's and above, and not while the quote is submitted.
  const baseFor = (key: string) =>
    (key !== TRADE_FIELD_KEY || mayEditTrade(actingAs?.role, !!actingAs?.is_super_admin)) &&
    (canEdit || (isViewLevelField(key) && can('work_orders', 'view')));
  const mayWrite = (f: WoFieldDescriptor) => baseFor(f.key) && can(fieldPermKey(f.key), 'edit');
  // 2026-12-04 · a dispatcher may set the recall tick, not take it off.
  const tickLocked = (f: WoFieldDescriptor, raw: unknown) =>
    f.key === `fields.${RECALL_KEY}` && bool(raw) && !mayClearRecall(actingAs?.role, !!actingAs?.is_super_admin);
  const savingField = (f: WoFieldDescriptor) => save.isPending && save.variables?.key === f.key;

  const startEdit = (f: WoFieldDescriptor) => {
    setSaveError(null);
    setEditing(f.key);
    setDraft(draftOf(f, valueOf(f)));
  };

  const valueOf = (f: WoFieldDescriptor): unknown => {
    const jsonKey = f.key.startsWith('fields.') ? f.key.slice('fields.'.length) : f.key;
    return (wo.fields ?? {})[jsonKey];
  };

  const commit = (f: WoFieldDescriptor) => {
    save.mutate({ key: f.key, value: draft.trim() === '' ? null : draft });
  };

  // One row, shared by the sectioned (default) and flat (alpha/manual) paths.
  // `i` only matters when dragging is possible — the sectioned path passes -1.
  const renderRow = (f: WoFieldDescriptor, i: number) => {
    const raw = valueOf(f);
    // Tech name / phone mirror the latest visit (0021) and Quote Due Date is
    // computed from the assessment check-out (0024): shown, never typed.
    // 2026-11-16: an NTE that follows Ecotrak is the sync's alone.
    const mirrored = VISIT_OWNED.has(f.key) || (wo.nte_synced === true && f.key === `fields.${FIELD.nte}`);
    const tradeHeld = wo.trade_locked === true && f.key === TRADE_FIELD_KEY;
    const fromClient = CLIENT_FILLED_FIELD_KEYS.some((k) => f.key === `fields.${k}`);
    const readOnly = f.subtype === 'formula' || f.subtype === 'attachment' || mirrored || tradeHeld;
    const isEditing = editing === f.key;
    const rowProps = dragEnabled ? reorder.rowProps(i) : {};
    // Click-to-edit: the value itself opens the editor (links inside a value
    // still open the link); the pencil stays as the visible affordance.
    // EXCEPT long text: there a click expands/collapses the 2-line preview
    // instead — editing a paragraph stays on the pencil so the two gestures
    // don't collide.
    const isLongText =
      f.subtype === 'long_text' && raw !== null && raw !== undefined && String(raw) !== '';
    // The sign-off link is written by the system (0070): no pencil, like the CICO tab.
    const canEditField =
      baseFor(f.key) && can(fieldPermKey(f.key), 'edit') && !readOnly && f.type !== 'boolean' && f.key !== SIGNOFF_FIELD_KEY;
    const editable = canEditField && !isLongText;
    // The Cost row goes red when it is above the client NTE (same rule as the
    // Finances card and the list column).
    const overNte = f.key === `fields.${FIELD.cost}` && isCostOverNte(raw, resolveMoney(wo).nte);
    return (
      <div key={f.key}>
        <div
          className={`fieldrow afp-row${dragEnabled ? ' has-grip' : ''}${reorder.dragging === i && dragEnabled ? ' is-dragging' : ''}${overNte ? ' is-over-nte' : ''}`}
          {...rowProps}
        >
          {dragEnabled && (
            <button
              type="button"
              className="afp-grip"
              aria-label={`Move ${f.label}`}
              {...reorder.gripProps(i)}
            >
              <Icon name="grip" size={12} />
            </button>
          )}
          <dt>
            {f.label}
            {f.subtype === 'formula' && (
              <span className="afp-fx" title="Computed field — the formula is not wired up yet">ƒ</span>
            )}
            {fromClient && (
              <span className="afp-fx" title="Filled in from the client. Change it under Clients">client</span>
            )}
            {mirrored && !fromClient && (
              <span className="afp-fx" title="Comes from the latest visit in the check-in / check-out log (CICO)">
                visit
              </span>
            )}
          </dt>
          <dd
            className={overNte ? 'is-over-nte' : undefined}
            title={overNte ? 'Cost is above the client NTE' : tradeHeld && baseFor(f.key) ? TRADE_LOCKED_SENTENCE : undefined}
          >
            {f.type === 'boolean' && !readOnly ? (
              <label className="afp-check">
                <input
                  type="checkbox"
                  checked={bool(raw)}
                  disabled={!mayWrite(f) || savingField(f) || tickLocked(f, raw)}
                  title={tickLocked(f, raw) ? RECALL_CLEAR_SENTENCE : undefined}
                  onChange={(e) => withNotPaidComment(wo.id, { key: f.key, value: e.target.checked }, (i) => save.mutate(i))}
                />
                <span>{bool(raw) ? 'Yes' : 'No'}</span>
              </label>
            ) : f.key === SIGNOFF_FIELD_KEY && !isEditing ? (
              // 0070: the sign-off sheet row looks the same here as on the
              // CICO tab — PDF tile, Open / Download / Preview, Send to tech —
              // whether the section is the CICO card or a search's row list.
              <SignoffPanel wo={wo} fallback={<span className="afp-val">{display(f, raw)}</span>} />
            ) : isEditing ? (
              <FieldEditor
                field={f}
                draft={draft}
                onDraft={setDraft}
                onSave={() => commit(f)}
                onPick={(v) => save.mutate({ key: f.key, value: v === '' ? null : v })}
                onCancel={() => { setEditing(null); setSaveError(null); }}
                saving={save.isPending}
                context={{ client: wo.client, comp: woCompForPicker(wo), trade: woTradeForPicker(wo) }}
                error={saveError}
              />
            ) : isLongText ? (
              <LongTextValue text={fieldValueToString(raw)} />
            ) : (
              <span
                className={`afp-val${editable ? ' is-editable' : ''}`}
                role={editable ? 'button' : undefined}
                tabIndex={editable ? 0 : undefined}
                title={editable ? `Click to edit ${f.label}` : undefined}
                onClick={
                  editable
                    ? (e) => {
                        if ((e.target as HTMLElement).closest('a')) return;
                        startEdit(f);
                      }
                    : undefined
                }
                onKeyDown={
                  editable
                    ? (e) => {
                        if ((e.target as HTMLElement).closest('a')) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          startEdit(f);
                        }
                      }
                    : undefined
                }
              >
                {display(f, raw)}
              </span>
            )}

            {!isEditing && (
              <span className="afp-actions">
                {canEditField && (
                  <button
                    type="button"
                    className="afp-act"
                    title={`Edit ${f.label}`}
                    onClick={() => startEdit(f)}
                  >
                    <Icon name="pencil" size={12} />
                  </button>
                )}
                <CopyValue text={copyTextOf(f, raw)} label={f.label} />
                {canHistory && (
                  <button
                    type="button"
                    className={`afp-act${historyFor === f.key ? ' is-on' : ''}`}
                    title={`History of ${f.label}`}
                    aria-expanded={historyFor === f.key}
                    onClick={() => setHistoryFor(historyFor === f.key ? null : f.key)}
                  >
                    <Icon name="history" size={12} />
                  </button>
                )}
              </span>
            )}
          </dd>
        </div>
        {historyFor === f.key && canHistory && (
          <FieldHistory woId={wo.id} field={f} />
        )}
      </div>
    );
  };

  // The Comp toolbar select — a dropdown rendered as a control beside the
  // search box rather than as a list row. (Visit Type sat here too until the
  // visit log took it over: a visit's type is picked when the visit is logged.)
  const renderBarSelect = (f: WoFieldDescriptor, label: string) => {
    const v = valueOf(f);
    const cur = v == null ? '' : String(v);
    const options = f.options ?? [];
    return (
      <label className="afp-comp">
        <span>{label}</span>
        <select
          value={cur}
          disabled={!mayWrite(f) || savingField(f)}
          onChange={(e) =>
            save.mutate({ key: f.key, value: e.target.value === '' ? null : e.target.value })
          }
          aria-label={label}
        >
          <option value="">—</option>
          {/* A value that predates the current vocabulary must stay selectable. */}
          {cur !== '' && !options.some((o) => o.value === cur) && (
            <option value={cur}>{cur}</option>
          )}
          {options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </label>
    );
  };

  // 2026-11-30 · Created by is not a bag field: it is read off the work
  // order's own `created` row, so it heads the list as its own card.
  const showCreated = needle === '' || 'created by'.includes(needle) || 'how it was created'.includes(needle);

  if (catalogue.isLoading) {
    return <div className="tab-empty"><span>Loading the field catalogue…</span></div>;
  }
  if (catalogue.isError) {
    return (
      <div className="tab-empty">
        <Icon name="alert" size={22} />
        <b>Field catalogue unavailable</b>
        <span>GET /api/wo-fields did not respond.</span>
      </div>
    );
  }

  return (
    <>
      <div className="card afp-bar">
        <label className="afp-search">
          <Icon name="search" size={12} />
          <input
            type="search"
            placeholder="Search fields…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search fields"
          />
        </label>
        {compField && renderBarSelect(compField, 'Comp')}
        {compField && <CopyValue text={copyTextOf(compField, valueOf(compField))} label="Comp" className="is-shown" />}
        <div className="seg afp-order" role="group" aria-label="Field order">
          <OrderButton mode="default" current={pref.mode} onSelect={setMode}>Default</OrderButton>
          <OrderButton mode="alpha" current={pref.mode} onSelect={setMode}>A–Z</OrderButton>
          <OrderButton mode="manual" current={pref.mode} onSelect={setMode}>My order</OrderButton>
        </div>
      </div>
      {pref.mode === 'manual' && (
        <p className="afp-hint">
          {needle
            ? 'Clear the search to drag fields into your own order.'
            : 'Drag the grip (or use ↑/↓ on it) to arrange fields. This order is yours alone and applies to every work order.'}
        </p>
      )}
      {saveError && <p className="afp-error" role="alert">{saveError}</p>}

      {pref.mode === 'default' ? (
        <div className="afp-sections">
          {showCreated && <CreatedByCard wo={wo} />}
          {shownSections.map((s) => (
            // The CICO section IS the visit log — the same card as the CICO
            // tab, so the two can never drift. A search narrows it back to
            // the matching rows (IVR link, pin…) like any other section;
            // searching its title keeps the whole card.
            s.slug === CICO_SECTION_SLUG && (needle === '' || titleMatches(s.title)) ? (
              <CicoCard key={s.title} wo={wo} embedded />
            ) : (
            <section className={`card afp-sect${s.wide ? ' is-wide' : ''}`} key={s.title}>
              <h3 className="afp-sect-title">
                <Icon name={s.icon} size={14} />
                {s.title}
              </h3>
              <dl className="fieldlist afp">{s.fields.map((f) => renderRow(f, -1))}</dl>
            </section>
            )
          ))}
          {shownSections.length === 0 && (
            <p className="afp-none">No field matches “{q}”.</p>
          )}
        </div>
      ) : (
        <>
        {showCreated && <CreatedByCard wo={wo} />}
        <dl className="card fieldlist afp afp-flat">
          {shown.map((f, i) => renderRow(f, i))}
          {shown.length === 0 && (
            <p className="afp-none">No field matches “{q}”.</p>
          )}
        </dl>
        </>
      )}
    </>
  );
}

// ── Created by ───────────────────────────────────────────────────────────────

function CreatedByCard({ wo }: { wo: WorkOrderDetailV2 }) {
  const c = wo.created_by ?? null;
  const how = createdSourceLabel(c?.source);
  return (
    <section className="card afp-sect afp-created">
      <h3 className="afp-sect-title">
        <Icon name="user" size={14} />
        How it was created
      </h3>
      <dl className="fieldlist afp">
        <div className="fieldrow afp-row">
          <dt>Created by</dt>
          <dd>
            <span className="afp-val">{createdByText(c)}</span>
          </dd>
        </div>
        <div className="fieldrow afp-row">
          <dt>Created through</dt>
          <dd>
            <span className="afp-val">{how ?? DASH}</span>
          </dd>
        </div>
        <div className="fieldrow afp-row">
          <dt>Created on</dt>
          <dd>
            <span className="afp-val">{c?.at ? feedTime(c.at) : DASH}</span>
          </dd>
        </div>
      </dl>
    </section>
  );
}

// ── Order-mode segment button ────────────────────────────────────────────────

function OrderButton({
  mode,
  current,
  onSelect,
  children,
}: {
  mode: OrderMode;
  current: OrderMode;
  onSelect: (m: OrderMode) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`seg-btn${current === mode ? ' is-on' : ''}`}
      aria-pressed={current === mode}
      onClick={() => onSelect(mode)}
    >
      {children}
    </button>
  );
}

// ── Long text: a 2-line preview that clicks open ─────────────────────────────
// Clicking the text (or "View all") expands it; editing stays on the pencil so
// a click can never accidentally start an edit on a paragraph.

function LongTextValue({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [clamped, setClamped] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    setClamped(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);

  const canToggle = clamped || open;

  return (
    <span className="afp-val afp-longwrap">
      <span
        ref={ref}
        className={`afp-long${open ? '' : ' is-clamped'}${canToggle ? ' can-toggle' : ''}`}
        title={!open && clamped ? 'Click to view all' : undefined}
        onClick={canToggle ? () => setOpen((v) => !v) : undefined}
      >
        {text}
      </span>
      {canToggle && (
        <button type="button" className="linkbtn afp-more" onClick={() => setOpen((v) => !v)}>
          {open ? 'Show less' : 'View all'}
        </button>
      )}
    </span>
  );
}

// The per-field history drawer moved to ./FieldHistory so the tab cards can
// offer it on their rows too.

