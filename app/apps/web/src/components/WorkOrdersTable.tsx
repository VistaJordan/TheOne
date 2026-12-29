import { Fragment, useMemo, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Link } from 'react-router-dom';
import { useLinkNav } from '../lib/linkNav';
import type {
  WoFieldDescriptor,
  WoSort,
  WorkOrderGroupCount,
  WorkOrderListItemV2,
} from '../api/client';
import { useViewOnly } from '../auth/AuthProvider';
import { StatusChangeMenu } from './StatusChangeMenu';
import { ClockChip } from './obligations/ClockChip';
import { Icon } from './Icon';
import { EmergencyBadge } from './EmergencyBadge';
import { EscalatedBadge } from './EscalatedBadge';
import { formatCell, groupLabel, rawCell } from '../lib/woView';
import { GROUP_ROWS_MAX, groupOrderKey, movedGroupOrder } from '@theone/shared';
import type { OpenGroups } from '../lib/openGroups';
import { FIELD, isCostOverNte } from '../lib/fields';
import { QUOTE_DUE_FIELD_KEY, quoteDueBreached } from '../lib/quoteDue';
import { copyTextOf } from './wo/fieldEdit';
import { tradeIcon } from '../lib/tradeIcon';
import { CellCopy, CellEdit, editableFieldKey } from './wo/list/CellEdit';
import {
  DEFAULT_NOTE_FIELD,
  DUE_DATE_KEY,
  listStatusRequestText,
  listStatusRequestTitle,
  nearDayWord,
} from '@theone/shared';

/** 2026-12-02 · Last Update is typed on several lines: the list shows them. */
const LAST_UPDATE_COLUMN = DEFAULT_NOTE_FIELD;
/** 2026-12-04 · a due date reads Yesterday, Today or Tomorrow on those days. */
const DUE_DATE_COLUMN = `fields.${DUE_DATE_KEY}`;

interface WorkOrdersTableProps {
  items: WorkOrderListItemV2[];
  /** Ordered column keys — the user's arrangement (lib/woView.ts). */
  columns: string[];
  fields: WoFieldDescriptor[];
  loading?: boolean;
  error?: string | null;

  selected: Set<string>;
  onSelectedChange: (next: Set<string>) => void;

  sort: WoSort | null;
  onSortChange: (next: WoSort | null) => void;

  groupBy: string | null;
  /** Every group of the whole filtered set, in the order drawn, with its true
      count (a status with none is there at 0). Folded unless in `openGroups`;
      `items` are the open groups' rows (Elise, 2026-12-24). */
  groupCounts?: WorkOrderGroupCount[];
  /** The open groups and how many rows of each are asked for (lib/openGroups.ts). */
  openGroups?: OpenGroups;
  onToggleGroup?: (key: string) => void;
  onShowMore?: (key: string) => void;
  /** Tick (or untick) every work order of a group, loaded or not. */
  onSelectGroup?: (key: string) => void;
  /** The group whose ids are on their way, if any. */
  selectingGroup?: string | null;
  /** The rows on screen are the previous answer; the next one is loading. */
  refreshing?: boolean;
  /** Elise, 2026-12-14 · a group heading drags to another place; the new order
      (every group, first to last; '' = the empty group) is the person's own,
      kept per grouping field by the caller (lib/groupOrder.ts). An empty
      list = back to the usual order. Without it the headings do not drag. */
  onGroupOrderChange?: (order: string[]) => void;
  /** The person has an order of their own for this grouping (draws Reset order). */
  customGroupOrder?: boolean;
  /** Elise, 2026-12-20 · a row drags (by its grip) to another place in its
      group: the caller gets the page's ids as drawn, the dragged row and the
      row it was dropped on (shared rowOrder.ts `movedRowOrder`). Without it
      the rows do not drag. */
  onRowMove?: (shownIds: string[], dragged: string, target: string) => void;

  /** The scrolling card (.table-wrap), for a caller that drives its scroll —
      the list page parks the page-edge O-knob rail on it. */
  wrapRef?: RefObject<HTMLDivElement>;
}

/**
 * The work-orders table.
 *
 * S1 shipped this as seven fixed columns. It now renders whatever arrangement
 * the view holds, so the only cells with bespoke rendering are the four that
 * are more than text: the WO # (a link), the client/site pair (two lines), the
 * status (an interactive pill) and the trade (a glyph + name). Everything else
 * goes through formatCell.
 */
export function WorkOrdersTable({
  items,
  columns,
  fields,
  loading,
  error,
  selected,
  onSelectedChange,
  sort,
  onSortChange,
  groupBy,
  groupCounts,
  onGroupOrderChange,
  customGroupOrder,
  onRowMove,
  openGroups = {},
  onToggleGroup,
  onShowMore,
  onSelectGroup,
  selectingGroup,
  refreshing,
  wrapRef,
}: WorkOrdersTableProps) {
  const { linkTo } = useLinkNav();
  // 0279 · everybody's work orders: read here, nothing picked or edited.
  const readOnly = useViewOnly();
  const byKey = useMemo(() => new Map(fields.map((f) => [f.key, f])), [fields]);
  // Anchor for shift-click range selection, in the order the rows are drawn.
  const lastClicked = useRef<number | null>(null);

  const colCount = columns.length + 1;
  const groupField = groupBy ? byKey.get(groupBy) : undefined;

  const rowGroup = (item: WorkOrderListItemV2): string => {
    if (!groupBy) return '';
    if (item.group_key !== undefined) return item.group_key;
    const raw = rawCell(item, groupBy);
    return raw === null || raw === undefined ? '' : String(raw);
  };

  // Every group the API counted, in its order, each with its loaded rows.
  const grouped = useMemo(() => {
    if (!groupBy || !groupCounts) return null;
    const rowsOf = new Map<string, WorkOrderListItemV2[]>();
    for (const item of items) {
      const k = rowGroup(item);
      const rows = rowsOf.get(k);
      if (rows) rows.push(item);
      else rowsOf.set(k, [item]);
    }
    return groupCounts.map((g) => {
      const id = groupOrderKey(g.key);
      return { ...g, id, isOpen: id in openGroups && g.count > 0, rows: rowsOf.get(id) ?? [] };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rowGroup reads groupBy only
  }, [items, groupBy, groupCounts, openGroups]);

  // The rows on screen, top to bottom: what the header box and shift-click act on.
  const drawn = useMemo(
    () => (!groupBy ? items : (grouped ?? []).flatMap((g) => (g.isOpen ? g.rows : []))),
    [items, groupBy, grouped],
  );
  const pageIds = drawn.map((i) => i.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const someOnPage = pageIds.some((id) => selected.has(id));

  const toggleAllOnPage = () => {
    const next = new Set(selected);
    if (allOnPage) for (const id of pageIds) next.delete(id);
    else for (const id of pageIds) next.add(id);
    onSelectedChange(next);
  };

  /** Shift-click extends from the last row you clicked, as in a file browser. */
  const toggleRow = (index: number, id: string, shiftKey: boolean) => {
    const next = new Set(selected);
    if (shiftKey && lastClicked.current !== null) {
      const [from, to] = [lastClicked.current, index].sort((a, b) => a - b);
      const turningOn = !selected.has(id);
      for (let i = from; i <= to; i += 1) {
        const rowId = drawn[i]?.id;
        if (!rowId) continue;
        if (turningOn) next.add(rowId);
        else next.delete(rowId);
      }
    } else if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    lastClicked.current = index;
    onSelectedChange(next);
  };

  const cycleSort = (key: string) => {
    if (sort?.field !== key) onSortChange({ field: key, dir: 'asc' });
    else if (sort.dir === 'asc') onSortChange({ field: key, dir: 'desc' });
    else onSortChange(null);
  };

  // Every group, folded or not, so a drag forgets none of them.
  const shownGroupKeys = useMemo(() => (grouped ?? []).map((g) => g.id), [grouped]);
  const canDragGroups = !!onGroupOrderChange && shownGroupKeys.length > 1;
  const [dragGroup, setDragGroup] = useState<string | null>(null);
  const [overGroup, setOverGroup] = useState<string | null>(null);
  const endGroupDrag = () => {
    setDragGroup(null);
    setOverGroup(null);
  };

  // Elise, 2026-12-20 · rows drag by their grip: pressing it arms the row
  // (so a click on the row still opens it and text can still be picked).
  const canDragRows = !!onRowMove && drawn.length > 1;
  const [armedRow, setArmedRow] = useState<string | null>(null);
  const [dragRow, setDragRow] = useState<string | null>(null);
  const [overRow, setOverRow] = useState<string | null>(null);
  const endRowDrag = () => {
    setArmedRow(null);
    setDragRow(null);
    setOverRow(null);
  };
  const groupOfId = useMemo(() => new Map(items.map((i) => [i.id, rowGroup(i)])), [items, groupBy]);
  const rowDropSide = (id: string): string => {
    if (dragRow === null || overRow !== id || dragRow === id) return '';
    return pageIds.indexOf(dragRow) > pageIds.indexOf(id) ? ' is-row-drop-above' : ' is-row-drop-below';
  };

  const renderRow = (item: WorkOrderListItemV2, index: number) => (
    <tr
      key={item.id}
      className={`is-clickable${selected.has(item.id) ? ' is-selected' : ''}${item.emergency ? ' is-emergency' : ''}${item.escalated ? ' is-escalated' : ''}${dragRow === item.id ? ' is-row-dragging' : ''}${rowDropSide(item.id)}`}
      {...linkTo(`/work-orders/${encodeURIComponent(item.wo_number)}`)}
      draggable={canDragRows && armedRow === item.id}
      onDragStart={
        canDragRows
          ? (e) => {
              if (armedRow !== item.id) return;
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', item.wo_number);
              setDragRow(item.id);
            }
          : undefined
      }
      onDragOver={(e) => {
        // A row stays in its group: dropping it in another would not move it there.
        if (dragRow === null || groupOfId.get(dragRow) !== groupOfId.get(item.id)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (overRow !== item.id) setOverRow(item.id);
      }}
      onDrop={(e) => {
        if (dragRow === null) return;
        e.preventDefault();
        if (dragRow !== item.id && onRowMove && groupOfId.get(dragRow) === groupOfId.get(item.id)) {
          const group = groupOfId.get(item.id);
          onRowMove(pageIds.filter((id) => groupOfId.get(id) === group), dragRow, item.id);
        }
        endRowDrag();
      }}
      onDragEnd={endRowDrag}
    >
      <td className={`col-pick${canDragRows ? ' has-grip' : ''}`} onClick={(e) => e.stopPropagation()}>
        {/* The grip and the box sit in one centred row, so the grip is
            exactly mid-height of the row (Elise, 2026-12-20). */}
        <span className="pick-wrap">
        {canDragRows && (
          <span
            className="row-grip"
            title="Drag to move this work order"
            aria-hidden="true"
            onMouseDown={(e) => {
              e.stopPropagation();
              setArmedRow(item.id);
            }}
            onMouseUp={() => {
              if (dragRow === null) setArmedRow(null);
            }}
          >
            <Icon name="grip" size={12} />
          </span>
        )}
        {!readOnly && (
          <input
            type="checkbox"
            checked={selected.has(item.id)}
            aria-label={`Select ${item.wo_number}`}
            onChange={() => undefined}
            onClick={(e) => toggleRow(index, item.id, e.shiftKey)}
          />
        )}
        </span>
      </td>
      {columns.map((key) => (
        <Cell key={key} item={item} column={key} field={byKey.get(key)} editField={byKey.get(editableFieldKey(key) ?? '')} />
      ))}
    </tr>
  );

  return (
    <div className="table-wrap" ref={wrapRef}>
      <table className="ct wo-table">
        <thead>
          <tr>
            <th className={`col-pick${canDragRows ? ' has-grip' : ''}`}>
              {!readOnly && (
                <input
                  type="checkbox"
                  checked={allOnPage}
                  disabled={pageIds.length === 0}
                  ref={(el) => {
                    // Some-but-not-all is a third state, and the only honest one
                    // when a filtered page is partly selected.
                    if (el) el.indeterminate = !allOnPage && someOnPage;
                  }}
                  onChange={toggleAllOnPage}
                  aria-label="Select every work order shown"
                />
              )}
            </th>
            {columns.map((key) => {
              // The WO # column shows the Client WO # (the ClickUp task name), so it
              // is headed and sorted by that field.
              const sortKey = key === 'wo_number' ? 'ext_name' : key;
              const f = byKey.get(sortKey) ?? byKey.get(key);
              const label = key === 'wo_number' ? (byKey.get('ext_name')?.label ?? 'Client WO #') : (f?.label ?? key);
              const on = sort?.field === sortKey;
              // S5 — the Clock column is UI-only (worst obligation per row); it
              // is not a field the API can sort or project, so no sort button.
              if (key === 'clock') {
                return (
                  <th key={key} className="col-clock">
                    Clock
                  </th>
                );
              }
              return (
                <th key={key} className={`col-${key.replace(/\W+/g, '-')}${f?.numeric ? ' num' : ''}`}>
                  {f?.sortable === false ? (
                    label
                  ) : (
                    <button type="button" className="th-sort" onClick={() => cycleSort(sortKey)}>
                      <span className="ellipsis">{label}</span>
                      {on && <Icon name={sort.dir === 'asc' ? 'chev-u' : 'chev-d'} size={12} />}
                    </button>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>

        <tbody>
          {loading && (
            <tr className="ct-empty">
              <td colSpan={colCount}>Loading work orders…</td>
            </tr>
          )}
          {error && !loading && (
            <tr className="ct-empty">
              <td colSpan={colCount}>{error}</td>
            </tr>
          )}
          {!loading && !error && (groupBy ? grouped?.length === 0 : items.length === 0) && (
            <tr className="ct-empty">
              <td colSpan={colCount}>No work orders match.</td>
            </tr>
          )}

          {!loading &&
            !error &&
            (groupBy
              ? (grouped ?? []).map((g) => {
                  const orderKey = g.id;
                  const name = groupLabel(g.key, groupField);
                  const startIndex = g.isOpen && g.rows.length > 0 ? drawn.indexOf(g.rows[0]) : 0;
                  const waiting = g.waiting ?? 0;
                  const onHold = g.on_hold ?? 0;
                  const wanted = Math.min(openGroups[g.id] ?? 0, g.count);
                  const loadingMore = !!refreshing && g.rows.length < wanted;
                  const dropSide =
                    dragGroup !== null && overGroup === orderKey && dragGroup !== orderKey
                      ? shownGroupKeys.indexOf(dragGroup) > shownGroupKeys.indexOf(orderKey)
                        ? 'is-drop-above'
                        : 'is-drop-below'
                      : '';
                  return (
                    <Fragment key={g.id}>
                      <tr
                        className={['ct-group', g.count === 0 ? 'is-zero' : '', canDragGroups ? 'is-draggable' : '', dragGroup === orderKey ? 'is-dragging' : '', dropSide]
                          .filter(Boolean)
                          .join(' ')}
                        draggable={canDragGroups}
                        title={canDragGroups ? 'Drag to move this group' : undefined}
                        onDragStart={
                          canDragGroups
                            ? (e) => {
                                e.dataTransfer.effectAllowed = 'move';
                                e.dataTransfer.setData('text/plain', name);
                                setDragGroup(orderKey);
                              }
                            : undefined
                        }
                        onDragOver={(e) => {
                          if (dragGroup === null) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          if (overGroup !== orderKey) setOverGroup(orderKey);
                        }}
                        onDrop={(e) => {
                          if (dragGroup === null) return;
                          e.preventDefault();
                          if (dragGroup !== orderKey && onGroupOrderChange) {
                            onGroupOrderChange(movedGroupOrder(shownGroupKeys, dragGroup, orderKey));
                          }
                          endGroupDrag();
                        }}
                        onDragEnd={endGroupDrag}
                      >
                        <td colSpan={colCount}>
                          {canDragGroups && (
                            <span className="group-grip" aria-hidden="true">
                              <Icon name="grip" size={12} />
                            </span>
                          )}
                          <button
                            type="button"
                            className="group-toggle"
                            aria-expanded={g.isOpen}
                            aria-disabled={g.count === 0}
                            title={g.count === 0 ? 'No work orders here' : undefined}
                            onClick={() => {
                              if (g.count > 0) onToggleGroup?.(g.id);
                            }}
                          >
                            <Icon name={g.isOpen ? 'chev-d' : 'chev-r'} size={12} />
                            <span className="group-name">{name}</span>
                            <span className="group-count">{g.count.toLocaleString('en-US')}</span>
                            {waiting > 0 && (
                              <span className="wo-req">
                                {waiting} {waiting === 1 ? 'request' : 'requests'} waiting
                              </span>
                            )}
                            {onHold > 0 && <span className="wo-req is-hold">{onHold} on hold</span>}
                          </button>
                          {g.count > 0 && onSelectGroup && (
                            <button
                              type="button"
                              className="group-select"
                              title={`Select all ${g.count.toLocaleString('en-US')}, shown or not`}
                              disabled={selectingGroup != null}
                              onClick={() => onSelectGroup(g.id)}
                            >
                              {selectingGroup === g.id ? 'Selecting…' : 'Select group'}
                            </button>
                          )}
                          {customGroupOrder && onGroupOrderChange && g.id === grouped?.[0]?.id && (
                            <button
                              type="button"
                              className="group-select group-reset"
                              title="Put the groups back in their usual order"
                              onClick={() => onGroupOrderChange([])}
                            >
                              Reset order
                            </button>
                          )}
                        </td>
                      </tr>
                      {g.isOpen && g.rows.map((item, i) => renderRow(item, startIndex + i))}
                      {g.isOpen && g.rows.length < g.count && (
                        <tr className="ct-more">
                          <td colSpan={colCount}>
                            {loadingMore || g.rows.length === 0 ? (
                              <span>Loading work orders…</span>
                            ) : (
                              <>
                                <span>
                                  {g.rows.length.toLocaleString('en-US')} of {g.count.toLocaleString('en-US')} shown
                                </span>
                                {wanted < GROUP_ROWS_MAX && (
                                  <button type="button" className="ct-more-btn" onClick={() => onShowMore?.(g.id)}>
                                    Show more
                                  </button>
                                )}
                              </>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              : items.map((item, i) => renderRow(item, i)))}
        </tbody>
      </table>
    </div>
  );
}

/** One cell. Three columns are more than text and are rendered by hand; the
    rest go through the shared formatter so a custom field and a promoted column
    look the same. */
function Cell({
  item,
  column,
  field,
  editField,
}: {
  item: WorkOrderListItemV2;
  column: string;
  field: WoFieldDescriptor | undefined;
  /** The field this column edits in place (2026-12-01), when it is one. */
  editField: WoFieldDescriptor | undefined;
}) {
  // A pencil beside the value opens the work order's own editor for the field.
  const editKey = editableFieldKey(column);
  const edit = (value: unknown, shown: ReactNode) =>
    editKey ? (
      <CellEdit
        woId={item.id}
        fieldKey={editKey}
        field={editField}
        raw={value}
        context={{ client: item.client, comp: item.billing_entity, trade: item.trade }}
      >
        {shown}
      </CellEdit>
    ) : (
      <CellCopy text={copyTextOf(field, value)} label={field?.label ?? 'value'}>{shown}</CellCopy>
    );

  if (column === 'wo_number') {
    return (
      <td className="col-wo">
        <Link
          className="wo-num wo-num-link"
          to={`/work-orders/${encodeURIComponent(item.wo_number)}`}
          onClick={(e) => e.stopPropagation()}
          title={`WO # ${item.wo_number}`}
        >
          {/* The Client WO # (the ClickUp task name), else our WO # (the ClickUp task ID). */}
          {item.ext_name?.trim() || item.wo_number}
        </Link>
        <CellCopy text={item.ext_name?.trim() || item.wo_number} label="WO #">{null}</CellCopy>
        {item.emergency && <EmergencyBadge compact />}
        {item.escalated && <EscalatedBadge compact />}
      </td>
    );
  }

  if (column === 'client') {
    return (
      <td className="col-client">
        <div className="site">
          {edit(item.client, <strong>{item.client ?? '—'}</strong>)}
          <small>{subLine(item)}</small>
        </div>
      </td>
    );
  }

  if (column === 'trade' && item.trade) {
    return (
      <td className="col-trade">
        {edit(
          item.trade,
          <span className="trade-cell" title={item.trade}>
            <Icon name={tradeIcon(item.trade)} size={14} />
            <span className="cell-text">{item.trade}</span>
          </span>,
        )}
      </td>
    );
  }

  if (column === 'status') {
    // The status menu is interactive — its clicks must not bubble up to the
    // row's navigate handler.
    return (
      <td className="col-status" onClick={(e) => e.stopPropagation()}>
        <div className="st-cell">
          <StatusChangeMenu woId={item.id} current={item.status} />
          {/* 2026-12-08 · the open status request beside the pill; a click opens
              the work order, whose header offers Approve / Reject / Withdraw. */}
          {item.status_request && (
            <Link
              className={`wo-req${item.status_request.on_hold ? ' is-hold' : ''}`}
              to={`/work-orders/${encodeURIComponent(item.wo_number)}`}
              title={listStatusRequestTitle(item.status_request)}
            >
              <Icon name="arrow-r" size={12} />
              {listStatusRequestText(item.status_request)}
            </Link>
          )}
        </div>
      </td>
    );
  }

  if (column === 'clock') {
    // S5 — the row's worst open obligation, decorated onto the list payload.
    return (
      <td className="col-clock">
        {item.worst_obligation ? (
          <ClockChip ob={item.worst_obligation} compact />
        ) : (
          <span className="clock-none">—</span>
        )}
      </td>
    );
  }

  const value = rawCell(item, column);
  // The Cost column reads in red when the value is above the row's client NTE
  // (same rule as the Finances card and the All-fields row).
  const overNte = column === `fields.${FIELD.cost}` && isCostOverNte(value, item.nte);
  // Quote Due Date (0030) reads in red once its clock has run out while the
  // quote is still owed — status before Quote Ready (rule 2.3.3).
  const quoteLate = column === QUOTE_DUE_FIELD_KEY && quoteDueBreached(value, item.status?.name);
  return (
    <td
      className={`col-${column.replace(/\W+/g, '-')}${field?.numeric ? ' num' : ''}${overNte ? ' is-over-nte' : ''}${quoteLate ? ' is-overdue' : ''}`}
      title={
        overNte
          ? 'Cost is above the client NTE'
          : quoteLate
            ? 'The quote is overdue — the clock from the assessment check-out has run out'
            : undefined
      }
    >
      {edit(
        value,
        <span className={`cell-text${column === LAST_UPDATE_COLUMN ? ' is-lines' : ''}`} title={value == null ? undefined : String(value)}>
          {(column === DUE_DATE_COLUMN ? nearDayWord(value) : null) ?? formatCell(value, field)}
        </span>,
      )}
    </td>
  );
}

function subLine(wo: WorkOrderListItemV2): string {
  const loc = [wo.city, wo.state].filter(Boolean).join(', ');
  const parts = [loc].filter((p) => p && p.length > 0);
  return parts.join(' · ') || '—';
}
