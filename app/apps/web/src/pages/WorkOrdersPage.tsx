import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAfterHours } from '../components/AfterHoursToggle';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { businessDay, isDispatcherRole, isQuoteOwed, resolveWoReadAll, resolveWoScope, type StatusGroup } from '@theone/shared';
import type { SavedView } from '../api/client';
import { AppShell } from '../components/AppShell';
import { ViewOnly, useAuth } from '../auth/AuthProvider';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { WorkOrdersTable } from '../components/WorkOrdersTable';
import { useGroupOrders } from '../lib/groupOrder';
import { useOpenGroups } from '../lib/openGroups';
import { useRowOrder } from '../lib/rowOrder';
import { movedRowOrder } from '@theone/shared';
import { Icon } from '../components/Icon';
import {
  createSavedView,
  deleteSavedView,
  getStatuses,
  getUserPref,
  getWoFields,
  listMatchingWorkOrderIds,
  listSavedViews,
  listWorkOrders,
  setUserPref,
  updateSavedView,
  workOrdersExportUrl,
} from '../api/client';
import { ViewBar } from '../components/wo/list/ViewBar';
import { FilterMenu } from '../components/wo/list/FilterMenu';
import { ColumnsMenu } from '../components/wo/list/ColumnsMenu';
import { GroupMenu } from '../components/wo/list/GroupMenu';
import { QuickFilter } from '../components/wo/list/QuickFilter';
import { SHARED_VIEW, SHARED_VIEW_ID } from '../lib/sharedWorkOrders';
import { BulkBar } from '../components/wo/list/BulkBar';
import { ImportDialog } from '../components/wo/list/ImportDialog';
import { ListPagination, PAGE_SIZES } from '../components/ListPagination';
import { readListPosition, useListPosition } from '../lib/listPosition';
import { ToolButton } from '../components/wo/list/Popover';
import { useStatusGroups } from '../lib/statusGroups';
import {
  DUE_SECTIONS,
  DUE_TODAY_VIEW,
  DUE_TODAY_VIEW_ID,
  dueTodayFilters,
  shiftDay,
  type DueSection,
} from '../lib/dueToday';
import { ALL_WORK_ORDERS_VIEW, ALL_WORK_ORDERS_VIEW_ID } from '../lib/allWorkOrders';
import { ESCALATIONS_VIEW, ESCALATIONS_VIEW_ID } from '../lib/escalations';
import {
  DEFAULT_VIEW,
  loadStoredView,
  markPinnedViewOpened,
  pinnedViewOpened,
  parseFilterParam,
  sameView,
  saveStoredView,
  sendableFilters,
  statusGroupsOf,
  viewOf,
  withStatusGroups,
  type StatusTab,
  type ViewState,
} from '../lib/woView';

// The status tabs come from the live phase-group list (status_group_def) —
// see the `filters` memo in the component; only the All tab is fixed.

/** The chips beside the status tabs: the fields the team narrows by all day.
    `key` is a catalogue key — a promoted column or `fields.<custom key>`.
    A dispatcher (DISPATCHER_ROLE_CODES) sees only Status: their own list is
    already their own book, so the who / which-entity chips are noise to them
    (`managersOnly`), except on the All work orders tab. The Filter menu still offers every field. */
const QUICK_FILTERS: { key: string; label: string; managersOnly?: boolean }[] = [
  // Status leads: unlike the group tabs beside it, this narrows to EXACT
  // statuses ("invoiced", "quote sent"), and it writes the same one rule the
  // Filter menu would.
  { key: 'status', label: 'Status' },
  { key: 'fields.Assignee', label: 'Assignee', managersOnly: true },
  { key: 'fields.22. FM', label: 'FM', managersOnly: true },
  { key: 'billing_entity', label: 'Comp', managersOnly: true },
  { key: 'fields.AM', label: 'AM', managersOnly: true },
];

// Pagination is the footer bar (ListPagination); 200 rows is the default page
// (Elise, 2026-12-01; the other lists keep 25). A grouped list has no pages (Elise, 2026-12-24): every
// group's heading shows, folded, and an opened one loads its own rows (lib/openGroups.ts).

/** The pinned view (user_pref, so it follows the account across machines):
    its tab leads the strip and the page opens on it. */
const PIN_PREF_KEY = 'wo.views.pinned';

export function WorkOrdersPage() {
  const qc = useQueryClient();

  // A `/?filter=<json>` link (a dashboard Needs Attention card) opens the list
  // on those working filters, beating the restored session and the pinned
  // view — the person clicked the card to see exactly those rows. Read once on
  // mount; the param is stripped from the address bar just below.
  const [searchParams, setSearchParams] = useSearchParams();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only snapshot
  const linkedFilters = useMemo(() => parseFilterParam(searchParams.get('filter')), []);
  // `/?view=shared`, from a notice about several work orders shared at once.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only snapshot
  const linkedShared = useMemo(() => searchParams.get('view') === 'shared', []);

  // The arrangement on screen, and which saved view it came from. Restored from
  // the last session so a reload does not throw away the columns you set up.
  const stored = useMemo(loadStoredView, []);
  const [view, setView] = useState<ViewState>(
    linkedShared ? SHARED_VIEW : linkedFilters ? { ...DEFAULT_VIEW, filters: linkedFilters } : (stored?.state ?? DEFAULT_VIEW),
  );
  const [activeViewId, setActiveViewId] = useState<string | null>(
    linkedShared ? SHARED_VIEW_ID : linkedFilters ? null : (stored?.viewId ?? null),
  );

  // S5 — the "Sort by breach" toggle: worst obligation first, server-ordered
  // across the WHOLE filtered set (not just the loaded page).
  const [byBreach, setByBreach] = useState(false);

  useEffect(() => {
    if (linkedFilters || linkedShared) setSearchParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on mount
  }, []);
  // A saved view opens read-only; the pencil turns this on. Never persisted:
  // a reload lands back in "just looking".
  const [editing, setEditing] = useState(false);

  // ── The built-in Due Today view (0030, rules 2.3.3 / 4.1 / 4.3) ────────────
  // Its filters are not in `view.filters`: they are rebuilt from the calendar
  // and the live status list on every render (lib/dueToday.ts), and the
  // quick-filter chips' rules ride along inside them.
  const isDueToday = activeViewId === DUE_TODAY_VIEW_ID;
  // The built-in Escalation Tracker (rule 7.3.3, lib/escalations.ts): an
  // ordinary filter set on the Escalated flag, so everything else on the
  // toolbar keeps working; only saving / pinning is off, as for Due Today.
  const isEscalations = activeViewId === ESCALATIONS_VIEW_ID;
  // 0279 · everybody's work orders, read only (lib/allWorkOrders.ts).
  const isAllTab = activeViewId === ALL_WORK_ORDERS_VIEW_ID;
  // 0284 · what was shared with this person (lib/sharedWorkOrders.ts).
  const isSharedTab = activeViewId === SHARED_VIEW_ID;
  const readOnlyTab = isAllTab || isSharedTab;
  const [dueSection, setDueSection] = useState<DueSection>('all');
  // "Today" in the business time zone, re-read every minute so the list
  // rolls over at midnight without a reload.
  const [today, setToday] = useState(() => businessDay());
  useEffect(() => {
    const t = setInterval(() => setToday(businessDay()), 60_000);
    return () => clearInterval(t);
  }, []);
  // Rule 4.3 groups the to-do by day: null follows today (so the midnight
  // roll-over still happens), a string is a day the user picked.
  const [targetDay, setTargetDay] = useState<string | null>(null);
  const dueDay = targetDay ?? today;
  const tomorrow = shiftDay(today, 1);
  // The Quote section needs the statuses a quote is still owed in.
  const statusesQuery = useQuery({
    queryKey: ['statuses'],
    queryFn: getStatuses,
    enabled: isDueToday,
    staleTime: 5 * 60 * 1000,
  });
  const owedStatuses = useMemo(
    () => (statusesQuery.data ?? []).filter((s) => isQuoteOwed(s.name, s.phase)).map((s) => s.name),
    [statusesQuery.data],
  );

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatchingSelected, setAllMatchingSelected] = useState(false);
  const [showImport, setShowImport] = useState(false);
  // 0015 · Import needs work_orders:create, Export its own view grant — and
  const { can, actingAs, user } = useAuth();
  // 0026: a scoped person's list is "theirs" before any filter; say so, so an
  // empty list or a missing number is not read as a bug.
  // 2026-11-17 · on call with After hours on, the API returns every work order.
  const afterHours = useAfterHours();
  const scope = useMemo<ReturnType<typeof resolveWoScope>>(
    () => (afterHours ? { all: true, entities: [] as string[], own: true } : resolveWoScope(actingAs?.perms, actingAs?.is_super_admin)),
    [actingAs, afterHours],
  );
  const allTab = useMemo(
    () => !afterHours && resolveWoReadAll(actingAs?.perms, actingAs?.is_super_admin).tab,
    [actingAs, afterHours],
  );
  // The tick was taken off (or After hours opened everything): back to the list.
  useEffect(() => {
    if (!isAllTab || allTab) return;
    setActiveViewId(null);
    setView(DEFAULT_VIEW);
  }, [isAllTab, allTab]);
  // The last share was taken back: back to the list.
  const hasShared = actingAs?.has_shared === true;
  useEffect(() => {
    if (!isSharedTab || !actingAs || hasShared) return;
    setActiveViewId(null);
    setView(DEFAULT_VIEW);
  }, [isSharedTab, actingAs, hasShared]);
  // 0072 · the entities ticked on the role plus the clients assigned to the
  // person — both widen "theirs" and the chip names them alike.
  const scopeExtras = useMemo(
    () => [...scope.entities, ...(actingAs?.clients ?? [])],
    [scope, actingAs],
  );
  // The view whose deletion is awaiting confirmation, if any.
  const [pendingDelete, setPendingDelete] = useState<SavedView | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);

  useEffect(() => {
    saveStoredView({ viewId: activeViewId, state: view });
  }, [activeViewId, view]);

  const fieldsQuery = useQuery({
    queryKey: ['wo-fields'],
    queryFn: getWoFields,
    // The catalogue changes only when an administrator adds a field, and every
    // menu on the page reads it.
    staleTime: 5 * 60 * 1000,
  });
  const fields = fieldsQuery.data?.fields ?? [];
  const fieldByKey = useMemo(() => new Map(fields.map((f) => [f.key, f])), [fields]);
  // The Clock column is the table's own, not a field, so the catalogue lacks it.
  const columnChoices = useMemo(() => [...fields, { key: 'clock', label: 'Clock' }], [fields]);
  // A column whose field this person may not see (Cost, for a dispatcher) is not drawn.
  const shownColumns = useMemo(
    () => (fieldByKey.size === 0 ? view.columns : view.columns.filter((k) => k === 'clock' || k === 'wo_number' || fieldByKey.has(k))),
    [view.columns, fieldByKey],
  );
  const opsByType = fieldsQuery.data?.ops_by_type ?? {
    text: [],
    select: [],
    number: [],
    money: [],
    datetime: [],
    date: [],
    boolean: [],
  };

  const viewsQuery = useQuery({ queryKey: ['saved-views'], queryFn: listSavedViews });
  const views = viewsQuery.data?.items ?? [];
  const activeView = views.find((v) => v.id === activeViewId) ?? null;

  // A saved view that has been deleted elsewhere should not leave the tab strip
  // pointing at nothing.
  useEffect(() => {
    if (
      activeViewId &&
      activeViewId !== DUE_TODAY_VIEW_ID &&
      activeViewId !== ESCALATIONS_VIEW_ID &&
      activeViewId !== ALL_WORK_ORDERS_VIEW_ID &&
      activeViewId !== SHARED_VIEW_ID &&
      viewsQuery.isSuccess &&
      !activeView
    ) {
      setActiveViewId(null);
    }
  }, [activeViewId, activeView, viewsQuery.isSuccess]);

  const builtinView = isDueToday ? DUE_TODAY_VIEW : isEscalations ? ESCALATIONS_VIEW : isAllTab ? ALL_WORK_ORDERS_VIEW : isSharedTab ? SHARED_VIEW : DEFAULT_VIEW;
  const dirty = !sameView(view, activeView ? viewOf(activeView) : builtinView);

  // ── The query ──────────────────────────────────────────────────────────────
  // `criteria` is what the list, the id sweep and the CSV export all send, so
  // the three can never disagree about which rows the user is looking at.
  // The status tabs and the quick-filter chips are not separate criteria:
  // they read and write rules inside `view.filters`, so they travel with the
  // view. (Text search is the topbar's job — it searches the whole product.)
  // Elise, 2026-12-14 · the person's own order of the groups (dragged on the
  // list), per grouping field; the API orders by it so paging follows it.
  const groupOrders = useGroupOrders();
  const pickedGroupOrder = view.group_by ? (groupOrders.orders[view.group_by] ?? null) : null;
  // A grouping this person may not see (someone else's shared view) is not applied.
  const groupBy = view.group_by && (fieldByKey.size === 0 || fieldByKey.has(view.group_by)) ? view.group_by : null;
  const criteria = useMemo(
    () => ({
      filters: sendableFilters(
        isDueToday
          ? dueTodayFilters(dueSection, dueDay, dueDay === today, owedStatuses, view.filters.rules)
          : view.filters,
      ),
      sort: view.sort ?? undefined,
      group_by: groupBy ?? undefined,
      group_order: pickedGroupOrder ?? undefined,
      // Elise, 2026-12-20 · with no column picked the list reads by Due Date,
      // in the person's own dragged order when they have one (the API reads it).
      manual_order: view.sort ? undefined : true,
      columns: view.columns,
      breach: byBreach || undefined,
      all: isAllTab ? ('tab' as const) : undefined,
      shared: isSharedTab ? (true as const) : undefined,
    }),
    [view, isAllTab, isSharedTab, byBreach, isDueToday, dueSection, dueDay, today, owedStatuses, groupBy, pickedGroupOrder],
  );

  // ── The status tabs ────────────────────────────────────────────────────────
  // `groups` is what the working rules say; `lockedGroups` is what the SAVED
  // view says. While just looking, a view's own groups are its identity: the
  // tabs can add to them (Done view + Closed tab = done or closed) but not
  // take them away. In edit mode nothing is locked — that is what edit is for.
  const groups = statusGroupsOf(view.filters);
  const { groups: groupDefs } = useStatusGroups();
  const filters = useMemo<{ key: StatusTab; label: string }[]>(
    () => [{ key: 'all', label: 'All' }, ...groupDefs.map((g) => ({ key: g.code, label: g.label }))],
    [groupDefs],
  );
  const groupOrder = useMemo(() => groupDefs.map((g) => g.code), [groupDefs]);
  const lockedGroups = useMemo<ReadonlySet<StatusGroup>>(
    () =>
      activeView && !editing
        ? (statusGroupsOf(viewOf(activeView).filters) ?? new Set())
        : new Set(),
    [activeView, editing],
  );
  // Elise, 2026-12-09 · a click picks that group alone (a view's locked groups
  // stay); Ctrl+click (⌘ on a Mac) adds it to the ones picked, or takes it off.
  const onStatusTab = (key: StatusTab, addToPicked = false) => {
    if (key === 'all') {
      setView({ ...view, filters: withStatusGroups(view.filters, [], groupOrder) });
      return;
    }
    if (lockedGroups.has(key)) return;
    let next: Set<string>;
    if (addToPicked) {
      next = new Set(groups ?? lockedGroups);
      if (next.has(key)) next.delete(key);
      else next.add(key);
    } else {
      next = new Set(lockedGroups);
      next.add(key);
    }
    setView({ ...view, filters: withStatusGroups(view.filters, next, groupOrder) });
  };

  // ── Pagination ─────────────────────────────────────────────────────────────
  // 2026-12-10 (Elise): back from a work order, the list opens on the page
  // and at the row it was left on (lib/listPosition.ts).
  const positionKey = `${activeViewId ?? 'all'}|${searchParams.toString()}`;
  const [savedPosition] = useState(() => readListPosition(positionKey));
  const [pageSize, setPageSize] = useState(savedPosition?.pageSize ?? PAGE_SIZES[PAGE_SIZES.length - 1]);
  const [offset, setOffset] = useState(savedPosition?.offset ?? 0);

  // Not part of `criteria`: opening a group changes neither what matches nor
  // what is selected. All open groups come back in the one read.
  const openGroups = useOpenGroups(groupBy ? `${activeViewId ?? 'all'}|${groupBy}` : null);
  const page = groupBy ? { open_groups: openGroups.open } : { limit: pageSize, offset };
  const woQuery = useQuery({
    queryKey: ['work-orders', criteria, page],
    queryFn: () => listWorkOrders({ ...criteria, ...page }),
    // Due Today's Quote section is written from the status list — wait for
    // it rather than show one wrong page first.
    enabled: (!isAllTab || allTab) && (!isDueToday || statusesQuery.isSuccess) && (!view.group_by || groupOrders.ready),
    // A page flip redraws in place instead of flashing the loading row.
    placeholderData: (prev) => prev,
  });

  // S5 — the Clock column rides on the rows themselves (`worst_obligation`,
  // decorated by the API); `breach` in `criteria` is the server-side ordering.
  const fetchedItems = woQuery.data?.items ?? [];
  // Elise, 2026-12-20 · a dragged row is drawn in its new place at once; the
  // list read after the order is saved replaces it.
  const rowOrder = useRowOrder();
  const [movedIds, setMovedIds] = useState<{ at: number; ids: string[] } | null>(null);
  const items = useMemo(() => {
    if (!movedIds || movedIds.at !== woQuery.dataUpdatedAt) return fetchedItems;
    const at = new Map(movedIds.ids.map((id, i) => [id, i]));
    return [...fetchedItems].sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0));
  }, [fetchedItems, movedIds, woQuery.dataUpdatedAt]);
  const customOrder = !!view.sort || (!readOnlyTab && rowOrder.order.length > 0) || !!pickedGroupOrder;
  const resetOrder = () => {
    if (!readOnlyTab && rowOrder.order.length > 0) rowOrder.setOrder([]);
    if (view.group_by && pickedGroupOrder) groupOrders.setOrder(view.group_by, []);
    if (view.sort) setView({ ...view, sort: null });
    setMovedIds(null);
  };

  const total = woQuery.data?.total;

  // Changing what the list SHOWS must not silently change what a bulk edit will
  // act on — so a new result set drops the selection rather than keeping ids
  // the user can no longer see. New criteria also land back on page 1: keeping
  // an offset into a result set that no longer exists strands the user on an
  // empty page.
  const criteriaSeen = useRef<string | null>(null);
  useEffect(() => {
    // The mount (and a redraw that asks the same thing) keeps the page read
    // back above; only a different question goes back to page 1.
    const asked = JSON.stringify(criteria);
    if (criteriaSeen.current === asked) return;
    const first = criteriaSeen.current === null;
    criteriaSeen.current = asked;
    setSelected(new Set());
    setAllMatchingSelected(false);
    if (!first) setOffset(0);
  }, [criteria]);

  const selectAllMatching = useMutation({
    mutationFn: () => listMatchingWorkOrderIds(criteria),
    onSuccess: (res) => {
      setSelected(new Set(res.ids));
      setAllMatchingSelected(true);
    },
  });

  // The whole group, loaded or not; a second press takes it off again.
  const selectGroup = useMutation({
    mutationFn: ({ key }: { key: string; asked: string }) =>
      listMatchingWorkOrderIds({ ...criteria, in_group: { key } }),
    onSuccess: ({ ids }, { asked }) => {
      if (criteriaSeen.current !== asked) return; // another list by now
      setSelected((prev) => {
        const next = new Set(prev);
        const all = ids.every((id) => next.has(id));
        for (const id of ids) if (all) next.delete(id); else next.add(id);
        return next;
      });
      setAllMatchingSelected(false);
    },
  });

  // ── Saved views ────────────────────────────────────────────────────────────
  const onSelectView = useCallback((v: SavedView | null) => {
    setViewError(null);
    setActiveViewId(v?.id ?? null);
    setView(v ? viewOf(v) : DEFAULT_VIEW);
    setEditing(false);
  }, []);
  const onSelectDueToday = useCallback(() => {
    setViewError(null);
    setActiveViewId(DUE_TODAY_VIEW_ID);
    setView(DUE_TODAY_VIEW);
    setDueSection('all');
    setTargetDay(null);
    setEditing(false);
  }, []);
  const onSelectEscalations = useCallback(() => {
    setViewError(null);
    setActiveViewId(ESCALATIONS_VIEW_ID);
    setView(ESCALATIONS_VIEW);
    setEditing(false);
  }, []);

  const onSelectAll = useCallback(() => {
    setViewError(null);
    setActiveViewId(ALL_WORK_ORDERS_VIEW_ID);
    setView(ALL_WORK_ORDERS_VIEW);
    setEditing(false);
  }, []);

  const onSelectShared = useCallback(() => {
    setViewError(null);
    setActiveViewId(SHARED_VIEW_ID);
    setView(SHARED_VIEW);
    setEditing(false);
  }, []);

  // ── Pinned view ────────────────────────────────────────────────────────────
  // The local value wins the moment the pin is toggled; the server pref is the
  // cross-machine copy (the All-fields order pattern).
  const pinPref = useQuery({
    queryKey: ['user-pref', PIN_PREF_KEY],
    queryFn: () => getUserPref<{ id: string }>(PIN_PREF_KEY),
    staleTime: 5 * 60 * 1000,
  });
  const [localPin, setLocalPin] = useState<string | null | undefined>(undefined);
  const pinnedId = localPin !== undefined ? localPin : (pinPref.data?.value?.id ?? null);

  const togglePin = (v: SavedView) => {
    const next = pinnedId === v.id ? null : v.id;
    setLocalPin(next);
    void setUserPref(PIN_PREF_KEY, next ? { id: next } : null).catch(() => {
      /* a failed pref write only costs cross-machine sync — never block the UI */
    });
  };

  // The first opening in a browser tab lands on the pinned view — applied
  // ONCE, when the pref and the view list have both arrived. After that (back
  // from a work order, another page, a refresh) the list is as it was left
  // (Elise, 2026-12-27). Landing already on it keeps any working tweaks, and
  // pinning something mid-session never yanks the current tab away. A filter
  // link already chose what to show, so it counts as applied.
  const userId = user?.id;
  const pinApplied = useRef(Boolean(linkedFilters) || linkedShared || pinnedViewOpened(userId));
  useEffect(() => {
    if (linkedFilters || linkedShared) markPinnedViewOpened(userId);
  }, [linkedFilters, linkedShared, userId]);
  useEffect(() => {
    if (pinApplied.current || !pinPref.isSuccess || !viewsQuery.isSuccess) return;
    pinApplied.current = true;
    markPinnedViewOpened(userId);
    const id = pinPref.data?.value?.id;
    const pinned = id ? views.find((x) => x.id === id) : undefined;
    if (pinned && activeViewId !== pinned.id) onSelectView(pinned);
  }, [pinPref.isSuccess, pinPref.data, viewsQuery.isSuccess, views, activeViewId, onSelectView, userId]);

  const saveNew = useMutation({
    mutationFn: (input: { name: string; shared: boolean }) =>
      createSavedView({
        name: input.name,
        columns: view.columns,
        filters: view.filters,
        group_by: view.group_by,
        sort: view.sort,
        is_shared: input.shared,
      }),
    onSuccess: ({ view: created }) => {
      setViewError(null);
      // Put the new view in the list before selecting it; otherwise the
      // "unknown id" guard below sees a stale list and bounces back to All.
      qc.setQueryData<{ items: SavedView[] }>(['saved-views'], (old) =>
        old ? { ...old, items: [...old.items, created] } : old,
      );
      setActiveViewId(created.id);
      setEditing(false);
      qc.invalidateQueries({ queryKey: ['saved-views'] });
    },
    onError: (e: Error) => setViewError(e.message || 'Could not save that view'),
  });

  const saveExisting = useMutation({
    mutationFn: () =>
      updateSavedView(activeViewId as string, {
        columns: view.columns,
        filters: view.filters,
        group_by: view.group_by,
        sort: view.sort,
      }),
    onSuccess: () => {
      setViewError(null);
      setEditing(false);
      qc.invalidateQueries({ queryKey: ['saved-views'] });
    },
    onError: (e: Error) => setViewError(e.message || 'Could not save that view'),
  });

  const removeView = useMutation({
    mutationFn: (v: SavedView) => deleteSavedView(v.id),
    onSuccess: () => {
      setViewError(null);
      setActiveViewId(null);
      setView(DEFAULT_VIEW);
      setEditing(false);
      qc.invalidateQueries({ queryKey: ['saved-views'] });
    },
    onError: (e: Error) => setViewError(e.message || 'Could not delete that view'),
  });

  const viewBusy = saveNew.isPending || saveExisting.isPending || removeView.isPending;

  // The scrolling card.
  const cardRef = useRef<HTMLDivElement>(null);
  useListPosition(positionKey, cardRef, { offset, pageSize }, !woQuery.isLoading && !fieldsQuery.isLoading && (items.length > 0 || (!!groupBy && !!woQuery.data?.groups)));

  return (
    <AppShell active="Work Orders">
      {/* The frame fills the canvas cell exactly and hands scrolling to the
          table card (.wo-list in wo-list.css), so the view strip, the toolbar
          and the column headers stay pinned while the rows move. */}
      <div className="wo-list">
        {/* The match count lives on the active view tab (the sidebar badge has
            the unfiltered total; the bulk bar restates the selection). */}
        <ViewBar
          views={views}
          activeId={activeViewId}
          dirty={dirty}
          editing={editing}
          onEdit={() => setEditing(true)}
          onCancelEdit={() => {
            if (activeView) setView(viewOf(activeView));
            setEditing(false);
          }}
          state={view}
          count={total}
          onSelect={onSelectView}
          onSaveNew={(name, shared) => saveNew.mutate({ name, shared })}
          onSaveExisting={() => saveExisting.mutate()}
          onDelete={setPendingDelete}
          onResetToSaved={() =>
            setView(activeView ? viewOf(activeView) : builtinView)
          }
          builtinActive={isDueToday}
          onSelectBuiltin={onSelectDueToday}
          escalationsActive={isEscalations}
          onSelectEscalations={onSelectEscalations}
          allActive={isAllTab}
          onSelectAll={allTab ? onSelectAll : undefined}
          sharedActive={isSharedTab}
          onSelectShared={hasShared ? onSelectShared : undefined}
          busy={viewBusy}
          error={viewError}
          pinnedId={pinnedId}
          onTogglePin={togglePin}
          actions={
            <>
              {isSharedTab && (
                <span className="chip chip-outline" title="The work orders somebody shared with you. Open one to read it or to work on it.">
                  <Icon name="user-plus" size={12} />
                  Shared with you
                </span>
              )}
              {isAllTab && (
                <span className="chip chip-outline" title="Everybody's work orders. A job that is not yours opens view only.">
                  <Icon name="lock" size={12} />
                  View only
                </span>
              )}
              {!scope.all && !readOnlyTab && (
                <span
                  className="chip chip-outline"
                  title={
                    scope.clientsOnly
                      ? `You see only the work orders of your clients${scope.entities.length ? ` under ${scope.entities.join(', ')}` : ''}`
                      : scopeExtras.length > 0
                      ? `You see the work orders assigned to you and every ${scopeExtras.join(', ')} work order`
                      : 'You see the work orders assigned to you'
                  }
                >
                  <Icon name="user" size={12} />
                  {scope.clientsOnly
                    ? (actingAs?.clients ?? []).length > 0
                      ? `${(actingAs?.clients ?? []).join(', ')} only${scope.entities.length ? ` · ${scope.entities.join(', ')}` : ''}`
                      : 'No client assigned'
                    : !scope.own
                    ? scopeExtras.length > 0 ? `${scopeExtras.join(', ')} only` : 'No entity ticked'
                    : scopeExtras.length > 0 ? `Yours + ${scopeExtras.join(', ')}` : 'Yours only'}
                </span>
              )}
              {/* UAT T4: a Margin % sort over too many rows used the quick
                  approximation, not the figure in the column — say so. */}
              {woQuery.data?.margin_sort === 'sql' && (
                <span
                  className="chip chip-outline"
                  title="This list is longer than 500 work orders, so the Margin % sort uses Total Invoiced minus Cost. Filter the list down to sort on the margin shown in the column."
                >
                  Margin % sort approximate
                </span>
              )}
              {/* "Add work order" (0041) moved to Incoming Work Orders on
                  2026-10-22 — a work order typed in by hand is incoming work. */}
              {can('work_orders', 'create') && !readOnlyTab && (
                <ToolButton onClick={() => setShowImport(true)} title="Import work orders from a CSV">
                  <Icon name="import" size={14} />
                  Import
                </ToolButton>
              )}
              {/* A real link, so the browser handles the download and the file
                  gets its name from Content-Disposition. */}
              {can('work_orders/export', 'view') && !readOnlyTab && (
                <a
                  className="tool-btn"
                  href={workOrdersExportUrl(criteria)}
                  title="Export the filtered rows, in the columns shown"
                >
                  <Icon name="export" size={14} />
                  Export
                </a>
              )}
            </>
          }
        />

        <div className="toolbar">
          {isDueToday ? (
            // Due Today cuts by DATE, not status: the four lists of rules 4.1
            // and 4.3, one at a time or all of them, for the chosen day.
            <>
              <div className="seg" role="group" aria-label="To-do lists">
                {DUE_SECTIONS.map((s) => (
                  <button
                    type="button"
                    key={s.key}
                    aria-pressed={dueSection === s.key}
                    title={s.hint}
                    className={`seg-btn${dueSection === s.key ? ' is-on' : ''}`}
                    onClick={() => setDueSection(s.key)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
              <div className="seg due-day" role="group" aria-label="Which day">
                <button
                  type="button"
                  aria-pressed={dueDay === today}
                  title="Today, in business time"
                  className={`seg-btn${dueDay === today ? ' is-on' : ''}`}
                  onClick={() => setTargetDay(null)}
                >
                  Today
                </button>
                <button
                  type="button"
                  aria-pressed={dueDay === tomorrow}
                  title="Tomorrow"
                  className={`seg-btn${dueDay === tomorrow ? ' is-on' : ''}`}
                  onClick={() => setTargetDay(tomorrow)}
                >
                  Tomorrow
                </button>
                <input
                  type="date"
                  aria-label="Any day"
                  title="Any day"
                  className={`due-day-input${dueDay !== today && dueDay !== tomorrow ? ' is-on' : ''}`}
                  value={dueDay}
                  onChange={(e) => setTargetDay(e.target.value && e.target.value !== today ? e.target.value : null)}
                />
              </div>
            </>
          ) : (
          <div className="seg" role="group" aria-label="Status groups">
            {filters.map((f) => {
              const on = f.key === 'all' ? groups?.size === 0 : (groups?.has(f.key) ?? false);
              const locked = f.key !== 'all' && lockedGroups.has(f.key);
              // "All" cannot be honoured without changing a view that is
              // filtered by status, so it is greyed out rather than lying.
              const disabled = f.key === 'all' && lockedGroups.size > 0;
              const title = locked
                ? `Part of the “${activeView?.name}” view — change it under Filter`
                : disabled
                  ? `“${activeView?.name}” is filtered by status — change that under Filter`
                  : f.key !== 'all'
                    ? 'Ctrl+click to pick several'
                    : undefined;
              return (
                <button
                  type="button"
                  key={f.key}
                  aria-pressed={on}
                  disabled={disabled}
                  title={title}
                  className={`seg-btn${on ? ' is-on' : ''}${locked ? ' is-locked' : ''}`}
                  onClick={(e) => onStatusTab(f.key, e.ctrlKey || e.metaKey)}
                >
                  {f.label}
                  {locked && <Icon name="lock" size={12} />}
                </button>
              );
            })}
          </div>
          )}

          <div className="quick-filters" role="group" aria-label="Quick filters">
            {QUICK_FILTERS.filter((qf) => !(qf.managersOnly && !readOnlyTab && isDispatcherRole(actingAs?.role))).map((qf) => (
              <QuickFilter
                key={qf.key}
                field={fieldByKey.get(qf.key)}
                label={qf.label}
                value={view.filters}
                onChange={(filters) => setView({ ...view, filters })}
              />
            ))}
          </div>

          {/* The bulk bar sits right here, beside the status tabs, because that
              is where the eye already is when a selection is made. */}
          {selected.size > 0 ? (
            <BulkBar
              ids={[...selected]}
              matchTotal={total ?? 0}
              allMatchingSelected={allMatchingSelected}
              selectingAll={selectAllMatching.isPending}
              onSelectAllMatching={() => selectAllMatching.mutate()}
              onClear={() => {
                setSelected(new Set());
                setAllMatchingSelected(false);
              }}
              fields={fields}
              pinTargets={items
                .filter((it) => selected.has(it.id))
                .map((it) => ({ wo: it.wo_number, label: it.client ?? it.title ?? null }))}
            />
          ) : (
            <>
              {/* Due Today's own filters are the calendar's; the chips are
                  the way to narrow it, so the free-form menu steps aside. */}
              {!isDueToday && (
                <FilterMenu
                  fields={fields}
                  opsByType={opsByType}
                  value={view.filters}
                  onChange={(filters) => setView({ ...view, filters })}
                />
              )}
              <GroupMenu
                fields={fields}
                value={view.group_by}
                onChange={(group_by) => setView({ ...view, group_by })}
              />

              <div className="toolbar-right">
                {/* S5 — order by the worst obligation on each work order. */}
                <ToolButton
                  active={byBreach}
                  pressed={byBreach}
                  title="Order by the worst obligation on each work order"
                  onClick={() => setByBreach((v) => !v)}
                >
                  <Icon name="alert" size={12} />
                  Sort by breach
                </ToolButton>
                {customOrder && (
                  <ToolButton
                    title="Put the list back in its usual order: by Due Date, soonest first (inside the agreed status order when grouped)"
                    onClick={resetOrder}
                  >
                    <Icon name="refresh" size={12} />
                    Reset order
                  </ToolButton>
                )}
                <ColumnsMenu
                  fields={columnChoices}
                  columns={shownColumns}
                  onChange={(columns) => setView({ ...view, columns })}
                />
              </div>
            </>
          )}
        </div>

        <ViewOnly on={readOnlyTab}>
        <WorkOrdersTable
          items={items}
          columns={shownColumns}
          fields={fields}
          loading={woQuery.isLoading || fieldsQuery.isLoading || (!!groupBy && !woQuery.isError && !woQuery.data?.groups)}
          error={
            woQuery.isError
              ? 'Failed to load work orders. Is the API running on :5174?'
              : fieldsQuery.isError
                ? 'Failed to load the field list.'
                : null
          }
          selected={selected}
          onSelectedChange={(next) => {
            setSelected(next);
            setAllMatchingSelected(false);
          }}
          sort={view.sort}
          onSortChange={(sort) => setView({ ...view, sort })}
          groupBy={groupBy}
          groupCounts={woQuery.data?.groups}
          openGroups={openGroups.open}
          onToggleGroup={openGroups.toggle}
          onShowMore={openGroups.showMore}
          onSelectGroup={readOnlyTab ? undefined : (key) => selectGroup.mutate({ key, asked: criteriaSeen.current ?? '' })}
          selectingGroup={selectGroup.isPending ? selectGroup.variables.key : null}
          refreshing={woQuery.isPlaceholderData}
          customGroupOrder={!!pickedGroupOrder}
          onGroupOrderChange={(order) => {
            if (view.group_by) groupOrders.setOrder(view.group_by, order);
          }}
          onRowMove={
            byBreach || readOnlyTab
              ? undefined
              : (shown, dragged, target) => {
                  const next = movedRowOrder(rowOrder.current(), shown, dragged, target);
                  const page = movedRowOrder([], shown, dragged, target);
                  setMovedIds({ at: woQuery.dataUpdatedAt, ids: page });
                  rowOrder.setOrder(next);
                  // Dragged while a column sorted the list: the order as it
                  // stood (with the move) becomes theirs, and the sort steps aside.
                  if (view.sort) setView({ ...view, sort: null });
                }
          }
          wrapRef={cardRef}
        />
        </ViewOnly>
        {groupBy ? (
          <nav className="list-pgn" aria-label="Work orders in the groups">
            <span className="pgn-sum">
              {total == null
                ? 'Loading…'
                : `${total.toLocaleString('en-US')} ${total === 1 ? 'work order' : 'work orders'} · open a group to see its work orders`}
            </span>
          </nav>
        ) : (
          <ListPagination
            total={total}
            offset={offset}
            limit={pageSize}
            noun="work orders"
            onOffsetChange={setOffset}
            onLimitChange={(n) => {
              setPageSize(n);
              setOffset(0);
            }}
          />
        )}
      </div>

      {showImport && <ImportDialog fields={fields} onClose={() => setShowImport(false)} />}

      {pendingDelete && (
        <ConfirmDialog
          title="Delete this view?"
          message={
            <>
              <b>{pendingDelete.name}</b> will be removed
              {pendingDelete.is_shared ? ' for everyone it is shared with' : ''}. The work orders
              themselves are not affected.
            </>
          }
          note="This cannot be undone."
          confirmLabel="Delete view"
          busyLabel="Deleting…"
          danger
          busy={removeView.isPending}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() =>
            removeView.mutate(pendingDelete, { onSettled: () => setPendingDelete(null) })
          }
        />
      )}
    </AppShell>
  );
}
