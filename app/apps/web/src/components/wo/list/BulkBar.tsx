import { confirmBfi, confirmStatusPick, ticksBfi } from '../../../lib/bfiConfirm';
import { BulkShareButton } from '../ShareWork';
import { MessageLines } from '../../MessageLines';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BulkUpdateResult, WoFieldDescriptor } from '../../../api/client';
import {
  bulkDeleteWorkOrders,
  bulkUpdateWorkOrders,
  enrollWorkOrders,
  getStatuses,
  listEnrollableAutomations,
  listRoutingLists,
} from '../../../api/client';
import { Icon } from '../../Icon';
import { useAuth } from '../../../auth/AuthProvider';
import { ConfirmDialog } from '../../ConfirmDialog';
import { StatusCircle } from '../../StatusCircle';
import { bucketStatuses, useStatusGroups } from '../../../lib/statusGroups';
import { Popover } from './Popover';
import { FieldPicker } from './FieldPicker';
import { useWoPins, type WoPin } from '../../../lib/woPins';
import { ADDRESS_ZIP_KEY, fieldPermKey, CLIENT_FILLED_FIELD_KEYS, isAutomaticStatus, SCHEDULED_DATE_KEY, numericInputValue, statusMoveNeedsScheduledDate, mayEditTrade, zipInputValue } from '@theone/shared';
import { ScheduledDateDialog } from '../../ScheduledDateDialog';
import { TRADE_FIELD_KEY, isSubcategoryField, useSubcategoryList } from '../fieldEdit';

interface BulkBarProps {
  ids: string[];
  /** How many rows the current filters match in total, for "select all". */
  matchTotal: number;
  allMatchingSelected: boolean;
  onSelectAllMatching: () => void;
  onClear: () => void;
  fields: WoFieldDescriptor[];
  selectingAll?: boolean;
  /** The selected rows this page holds, as pins (WO # + label) — what Pin
      acts on. A row picked by "select all matching" but not on the page has
      no number here and is not pinned. */
  pinTargets?: WoPin[];
}

/**
 * The bar that appears the moment a row is ticked, sitting beside the status
 * tabs it acts on.
 *
 * "Set status" is its own control rather than one entry in the edit menu
 * because it is the change that actually happens all day — an operator moving
 * eleven work orders to `Job Sched` should not have to open a form to do it.
 */
export function BulkBar({
  ids,
  matchTotal,
  allMatchingSelected,
  onSelectAllMatching,
  onClear,
  fields,
  selectingAll,
  pinTargets = [],
}: BulkBarProps) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const [result, setResult] = useState<BulkUpdateResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // 2026-12-17 (Elise): Assessment Sched / Job Sched ask when first.
  const [scheduling, setScheduling] = useState<{ id: string; name: string } | null>(null);
  const [enrollNote, setEnrollNote] = useState<{ text: string; ok: boolean } | null>(null);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['work-orders'] });
    qc.invalidateQueries({ queryKey: ['kpis'] });
    qc.invalidateQueries({ queryKey: ['wo-fields'] });
  };

  const apply = useMutation({
    mutationFn: (patch: Record<string, unknown>) => bulkUpdateWorkOrders(ids, patch),
    onSuccess: (res) => {
      setError(null);
      setResult(res);
      invalidate();
    },
    onError: (e: Error) => setError(e.message || 'The change could not be applied'),
  });

  const remove = useMutation({
    mutationFn: () => bulkDeleteWorkOrders(ids),
    onSuccess: (res) => {
      setError(null);
      setResult(res);
      invalidate();
      onClear();
    },
    onError: (e: Error) => setError(e.message || 'The work orders could not be deleted'),
  });

  const busy = apply.isPending || remove.isPending;

  // Bill For Incurred ticked: the person reads what it does first.
  const applyEdit = async (patch: Record<string, unknown>) => {
    const ticked = Object.entries((patch.fields ?? {}) as Record<string, unknown>).some(([k, v]) => ticksBfi(k, v));
    if (!ticked || (await confirmBfi())) apply.mutate(patch);
  };

  return (
    <div className="bulkbar" role="region" aria-label="Bulk actions">
      <span className="bulk-count">
        <Icon name="check-circle" size={14} />
        {ids.length} selected
      </span>

      {/* Rule 2.4.1 (0025): a person who must REQUEST status changes has no
          bulk status move — one request per work order, from its header. */}
      {can('work_orders/status', 'edit') && (
        <BulkStatusMenu
          disabled={busy}
          onPick={(s) => {
            if (statusMoveNeedsScheduledDate(s.name)) {
              setError(null);
              setScheduling(s);
            } else void confirmStatusPick(s.name).then((ok) => ok && apply.mutate({ status_id: s.id }));
          }}
        />
      )}
      {scheduling && (
        <ScheduledDateDialog
          statusName={scheduling.name}
          count={ids.length}
          busy={apply.isPending}
          error={error}
          onConfirm={(date) =>
            apply.mutate(
              { status_id: scheduling.id, fields: { [`fields.${SCHEDULED_DATE_KEY}`]: date } },
              { onSuccess: () => setScheduling(null) },
            )
          }
          onCancel={() => setScheduling(null)}
        />
      )}

      <BulkEditMenu fields={fields} disabled={busy} onApply={(patch) => void applyEdit(patch)} />

      <BulkPinButton targets={pinTargets} />
      <BulkShareButton ids={ids} disabled={busy} onShared={(text) => setEnrollNote({ text, ok: true })} />

      <BulkEnrollMenu
        ids={ids}
        disabled={busy}
        onDone={(text, ok) => {
          setEnrollNote({ text, ok });
          if (ok) invalidate();
        }}
      />

      {can('work_orders', 'delete') && (
        <button
          type="button"
          className="bulk-btn is-danger"
          disabled={busy}
          // Soft delete, and Admin → Trash restores it — but it still removes
          // rows from everyone's list, so it asks first.
          onClick={() => setConfirmDelete(true)}
        >
          <Icon name="trash" size={14} />
          Delete
        </button>
      )}

      {confirmDelete && (
        <ConfirmDialog
          title={`Move ${ids.length === 1 ? 'this work order' : `${ids.length.toLocaleString()} work orders`} to Trash?`}
          message={`${ids.length === 1 ? 'It disappears' : 'They disappear'} from everyone's list.`}
          note={
            <>
              An administrator can restore {ids.length === 1 ? 'it' : 'them'} from{' '}
              <b>Admin → Trash</b>.
            </>
          }
          noteTone="info"
          confirmLabel="Move to Trash"
          busyLabel="Moving…"
          danger
          busy={remove.isPending}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => remove.mutate(undefined, { onSettled: () => setConfirmDelete(false) })}
        />
      )}

      {/* The page holds up to 500 rows; the filters can match more. Acting on
          "everything that matches" has to be an explicit second step. */}
      {!allMatchingSelected && matchTotal > ids.length && (
        <button type="button" className="link-btn" onClick={onSelectAllMatching} disabled={selectingAll}>
          {selectingAll ? 'Selecting…' : `Select all ${matchTotal.toLocaleString()} matching`}
        </button>
      )}

      <button type="button" className="link-btn" onClick={onClear} disabled={busy}>
        Clear
      </button>

      {busy && <span className="bulk-note">Applying…</span>}
      {error && <span className="bulk-note is-err"><MessageLines text={error} /></span>}
      {result && !busy && !error && (
        <span className="bulk-note is-ok">
          {result.updated} updated
          {result.skipped.length > 0 && `, ${result.skipped.length} skipped`}
        </span>
      )}
      {enrollNote && !busy && (
        <span className={`bulk-note ${enrollNote.ok ? 'is-ok' : 'is-err'}`}>{enrollNote.text}</span>
      )}
    </div>
  );
}

/**
 * Pin the selection as tabs along the bottom of the screen (Elise,
 * 2026-11-30). When every selected row is already pinned it reads Unpin.
 */
function BulkPinButton({ targets }: { targets: WoPin[] }) {
  const { isPinned, pinMany, unpinMany, loaded } = useWoPins();
  if (targets.length === 0) return null;
  const allPinned = targets.every((t) => isPinned(t.wo));
  return (
    <button
      type="button"
      className="bulk-btn"
      disabled={!loaded}
      aria-pressed={allPinned}
      onClick={() => (allPinned ? unpinMany(targets.map((t) => t.wo)) : pinMany(targets))}
      title={
        allPinned
          ? 'Remove the selected work orders from the tabs at the bottom of the screen'
          : 'Keep the selected work orders as tabs at the bottom of every screen'
      }
    >
      <Icon name="pushpin" size={14} />
      {allPinned ? 'Unpin' : 'Pin'}
    </button>
  );
}

/**
 * Enroll the selection in an automation — the manual-trigger half of the
 * HubSpot model. A "Manual" rule can ONLY start here; the automatic rules are
 * offered too, for re-running one over records that already exist.
 */
function BulkEnrollMenu({ ids, disabled, onDone }: {
  ids: string[];
  disabled?: boolean;
  onDone: (text: string, ok: boolean) => void;
}) {
  const autos = useQuery({
    queryKey: ['automations'],
    queryFn: listEnrollableAutomations,
    staleTime: 60 * 1000,
  });

  const enroll = useMutation({
    mutationFn: (automationId: string) => enrollWorkOrders(automationId, ids),
    onSuccess: (res) => {
      const parts: string[] = [];
      if (res.applied) parts.push(`${res.applied} applied`);
      if (res.queued) parts.push(`${res.queued} waiting on the rule's timer`);
      if (res.skipped) parts.push(`${res.skipped} skipped (conditions did not match)`);
      if (res.errored) parts.push(`${res.errored} failed — see the rule's run log`);
      onDone(parts.join(', ') || 'Nothing to do', res.errored === 0);
    },
    onError: (e: Error) => onDone(e.message || 'The enrollment failed', false),
  });

  const items = autos.data?.items ?? [];
  const manual = items.filter((a) => a.trigger.kind === 'manual');
  const automatic = items.filter((a) => a.trigger.kind !== 'manual');

  return (
    <Popover
      panelClassName="pop-bulk-status"
      trigger={({ open, toggle }) => (
        <button
          type="button"
          className={`bulk-btn${open ? ' is-open' : ''}`}
          onClick={toggle}
          disabled={disabled || enroll.isPending}
        >
          <Icon name="zap" size={14} />
          Enroll
          <Icon name="chev-d" size={12} />
        </button>
      )}
    >
      {({ close }) => (
        <>
          <div className="pop-head">
            <span className="pop-title">
              Enroll {ids.length === 1 ? 'this work order' : `${ids.length.toLocaleString()} work orders`} in…
            </span>
          </div>
          {autos.isLoading && <p className="pop-empty">Loading…</p>}
          {!autos.isLoading && items.length === 0 && (
            <p className="pop-empty">
              No automations are turned on. A super admin can build one in Admin → Automations.
            </p>
          )}
          {[
            { label: 'Manual', list: manual },
            { label: 'Automatic (re-run by hand)', list: automatic },
          ]
            .filter((g) => g.list.length > 0)
            .map((g) => (
              <div className="status-menu-group" key={g.label}>
                <div className="status-menu-group-label">{g.label}</div>
                {g.list.map((a) => (
                  <button
                    type="button"
                    key={a.id}
                    className="status-menu-item"
                    onClick={() => {
                      enroll.mutate(a.id);
                      close();
                    }}
                  >
                    <Icon name="zap" size={14} />
                    <span className="status-menu-name">{a.name}</span>
                  </button>
                ))}
              </div>
            ))}
        </>
      )}
    </Popover>
  );
}

function BulkStatusMenu({
  onPick,
  disabled,
}: {
  onPick: (status: { id: string; name: string }) => void;
  disabled?: boolean;
}) {
  const statuses = useQuery({
    queryKey: ['statuses'],
    queryFn: getStatuses,
    staleTime: 5 * 60 * 1000,
  });
  const { groups } = useStatusGroups();

  const buckets = useMemo(
    // 2026-12-24 (Elise): the completed statuses are reached automatically only.
    () => bucketStatuses((statuses.data ?? []).filter((s) => !isAutomaticStatus(s.name)), groups),
    [statuses.data, groups],
  );

  return (
    <Popover
      panelClassName="pop-bulk-status"
      trigger={({ open, toggle }) => (
        <button
          type="button"
          className={`bulk-btn${open ? ' is-open' : ''}`}
          onClick={toggle}
          disabled={disabled}
        >
          <Icon name="flag" size={14} />
          Set status
          <Icon name="chev-d" size={12} />
        </button>
      )}
    >
      {({ close }) => (
        <>
          {statuses.isLoading && <p className="pop-empty">Loading…</p>}
          {buckets.map((b) => (
            <div className="status-menu-group" key={b.code}>
              <div className="status-menu-group-label">{b.label}</div>
              {b.statuses.map((s) => (
                <button
                  type="button"
                  key={s.id}
                  className="status-menu-item"
                  onClick={() => {
                    onPick({ id: s.id, name: s.name });
                    close();
                  }}
                >
                  <StatusCircle group={b.code} color={s.color} fraction={s.fraction} size={16} />
                  <span className="status-menu-name">{s.name}</span>
                </button>
              ))}
            </div>
          ))}
        </>
      )}
    </Popover>
  );
}

/** Promoted columns a bulk edit can write, mirroring the API's own list. */
const EDITABLE_KEYS = [
  'client',
  'trade',
  'city',
  'state',
  'billing_entity',
  'priority',
  'nte',
  'date_received',
];

function BulkEditMenu({
  fields,
  onApply,
  disabled,
}: {
  fields: WoFieldDescriptor[];
  onApply: (patch: Record<string, unknown>) => void;
  disabled?: boolean;
}) {
  // Field key → the value to write. `null` means "clear this field".
  const [edits, setEdits] = useState<Record<string, string | null>>({});
  // 2026-12-27: the Trade is offered to whoever may change it (0286: the Trade row too).
  const { actingAs, can } = useAuth();
  const tradeOk = mayEditTrade(actingAs?.role, !!actingAs?.is_super_admin) && can(fieldPermKey(TRADE_FIELD_KEY), 'edit');

  const editable = useMemo(
    () => fields.filter((f) => !(f.custom && CLIENT_FILLED_FIELD_KEYS.some((k) => f.key === `fields.${k}`)) && (EDITABLE_KEYS.includes(f.key) || f.custom) && (tradeOk || (f.key !== 'trade' && f.key !== TRADE_FIELD_KEY))),
    [fields, tradeOk],
  );
  const byKey = useMemo(() => new Map(fields.map((f) => [f.key, f])), [fields]);

  // 2026-12-21: Sub Category is picked from the sub-categories, by trade; the
  // API refuses a row whose Trade does not offer the one picked.
  const subList = useSubcategoryList(Object.keys(edits).some(isSubcategoryField));
  const lists = useQuery({
    queryKey: ['routing-lists'],
    queryFn: listRoutingLists,
    staleTime: 5 * 60 * 1000,
  });

  const buildPatch = (): Record<string, unknown> => {
    const patch: Record<string, unknown> = {};
    const custom: Record<string, string | null> = {};
    for (const [key, value] of Object.entries(edits)) {
      if (key === 'home_list_id') {
        patch.home_list_id = value || null;
      } else if (key.startsWith('fields.')) {
        custom[key] = value === '' ? null : value;
      } else if (key === 'nte') {
        patch.nte = value === '' || value === null ? null : Number(value);
      } else {
        patch[key] = value === '' ? null : value;
      }
    }
    if (Object.keys(custom).length > 0) patch.fields = custom;
    return patch;
  };

  const count = Object.keys(edits).length;

  return (
    <Popover
      panelClassName="pop-bulk-edit"
      trigger={({ open, toggle }) => (
        <button
          type="button"
          className={`bulk-btn${open ? ' is-open' : ''}`}
          onClick={toggle}
          disabled={disabled}
        >
          <Icon name="pencil" size={14} />
          Edit
          <Icon name="chev-d" size={12} />
        </button>
      )}
    >
      {({ close }) => (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (count === 0) return;
            onApply(buildPatch());
            setEdits({});
            close();
          }}
        >
          <div className="pop-head">
            <span className="pop-title">Set fields on every selected work order</span>
          </div>

          {count === 0 && (
            <p className="pop-empty">
              Choose a field to set. Leaving a value blank clears that field.
            </p>
          )}

          <div className="edit-list">
            {Object.entries(edits).map(([key, value]) => {
              const f = byKey.get(key);
              const label = key === 'home_list_id' ? 'Home list' : (f?.label ?? key);
              return (
                <div className="edit-row" key={key}>
                  <span className="edit-label ellipsis">{label}</span>
                  {key === 'home_list_id' ? (
                    <select
                      className="rule-value"
                      value={value ?? ''}
                      onChange={(e) => setEdits({ ...edits, [key]: e.target.value })}
                    >
                      <option value="">Choose a list…</option>
                      {(lists.data?.items ?? []).map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name}
                        </option>
                      ))}
                    </select>
                  ) : isSubcategoryField(key) ? (
                    <select
                      className="rule-value"
                      value={value ?? ''}
                      onChange={(e) => setEdits({ ...edits, [key]: e.target.value })}
                    >
                      <option value="">— clear —</option>
                      {(subList?.groups ?? []).map((g) => (
                        <optgroup key={g.trade} label={g.trade}>
                          {g.names.map((n) => (
                            <option key={n} value={n}>{n}</option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  ) : f?.options?.length ? (
                    <select
                      className="rule-value"
                      value={value ?? ''}
                      onChange={(e) => setEdits({ ...edits, [key]: e.target.value })}
                    >
                      <option value="">— clear —</option>
                      {f.options.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      className="rule-value"
                      type={
                        f?.type === 'date'
                          ? 'date'
                          : f?.type === 'datetime'
                            ? 'datetime-local'
                            : 'text'
                      }
                      value={value ?? ''}
                      placeholder="— clear —"
                      // Zip Code takes digits and one dash (12345 or 12345-6789);
                      // money and numbers digits and one point, never letters.
                      inputMode={
                        key === `fields.${ADDRESS_ZIP_KEY}` ? 'numeric'
                        : f?.type === 'number' || f?.type === 'money' ? 'decimal'
                        : undefined
                      }
                      maxLength={key === `fields.${ADDRESS_ZIP_KEY}` ? 10 : undefined}
                      onChange={(e) =>
                        setEdits({
                          ...edits,
                          [key]: key === `fields.${ADDRESS_ZIP_KEY}`
                            ? zipInputValue(e.target.value)
                            : f?.type === 'number' || f?.type === 'money'
                              ? numericInputValue(e.target.value, { money: f.type === 'money', allowNegative: f.type === 'number' })
                              : e.target.value,
                        })
                      }
                    />
                  )}
                  <button
                    type="button"
                    className="rule-x"
                    aria-label={`Do not change ${label}`}
                    onClick={() => {
                      const next = { ...edits };
                      delete next[key];
                      setEdits(next);
                    }}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </div>
              );
            })}
          </div>

          <div className="pop-foot">
            <FieldPicker
              fields={editable}
              label="Add a field"
              icon="plus"
              selected={Object.keys(edits)}
              onPick={(f) => setEdits((prev) => ({ ...prev, [f.key]: '' }))}
            />
            <button
              type="button"
              className="link-btn"
              onClick={() => setEdits((prev) => ({ ...prev, home_list_id: '' }))}
            >
              Move to a list
            </button>
          </div>

          <div className="pop-foot is-right">
            <button type="button" className="btn-sm is-ghost" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn-sm" disabled={count === 0}>
              Apply to selection
            </button>
          </div>
        </form>
      )}
    </Popover>
  );
}
