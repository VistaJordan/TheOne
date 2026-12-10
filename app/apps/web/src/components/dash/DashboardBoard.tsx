/* One dashboard, drawn (0042).
 *
 * The board asks the API for every card's answer in a single call, so a
 * dashboard of twelve cards is one round trip rather than twelve, and every
 * card on the page is measured at the same instant.
 *
 * Two layers (Elise, 2026-12-04). The SHARED cards are the team's: the board's
 * owner or a super admin changes those. On top of them each person has their
 * own view (cards hidden, changed, added, moved, plus the filters and period),
 * kept as a preference and merged by dashboardView.ts here and on the API. On a
 * board of your own there is one layer: what you change is the board.
 */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CANCELLED_STATUS_FALLBACK,
  EMPTY_DASHBOARD_VIEW,
  isCancelStatusName,
  LIVE_DEFAULT_SECONDS,
  PAGE_FILTER_FIELDS,
  PERIOD_FIELD,
  PERIOD_LABELS,
  PERIOD_PRESETS,
  PERSONAL_CARDS_MAX,
  PERSONAL_CARD_PREFIX,
  applyDashboardView,
  describeSchedule,
  DEFAULT_SCHEDULE,
  DASHBOARD_EMAIL_MAX_RECIPIENTS,
  parseRecipients,
  SCHEDULE_FREQUENCIES,
  dashboardRef,
  dashboardTabs,
  dashboardViewChanged,
  dashboardViewPref,
  moveCard,
  normalizeDashboardView,
  offeredPageFilters,
  pageFiltersToSet,
  pageFilterValues,
  periodSteps,
  previousPeriod,
  resolvePeriod,
  selectionFilterSet,
  selectionRules,
  toggleSelection,
  widgetIsFigure,
  widgetsByGroup,
  type BoardSelection,
  type ClientUpdateSchedule,
  type Dashboard,
  type DashboardEmail,
  type DashboardPeriod,
  type DashboardView,
  type DashboardWidget,
  type PageFilter,
  type PersonalCard,
  type WoFilterRule,
  type WoFilterSet,
} from '@theone/shared';
import {
  ApiRequestError,
  addDashboardWidget,
  createDashboardEmail,
  deleteDashboard,
  deleteDashboardEmail,
  listDashboardEmails,
  logDashboardCardExport,
  sendDashboardEmailNow,
  updateDashboardEmail,
  deleteDashboardWidget,
  getDashboardData,
  getDashboardShareOptions,
  getUserPref,
  reorderDashboardWidgets,
  setUserPref,
  updateDashboard,
  updateDashboardWidget,
} from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { QUIET_MUTATION } from '../../lib/queryClient';
import { Icon } from '../Icon';
import { ConfirmDialog } from '../ConfirmDialog';
import { useWoCatalogue } from '../wo/fieldEdit';
import { Popover } from '../wo/list/Popover';
import { CardDialog } from './CardDialog';
import { WidgetCard } from './WidgetCard';
import { QuickFilter } from '../wo/list/QuickFilter';

type Asking = { kind: 'remove'; card: DashboardWidget } | { kind: 'reset' } | { kind: 'delete' };

export function DashboardBoard({ dashboard, onDeleted }: { dashboard: Dashboard; onDeleted: () => void }) {
  const qc = useQueryClient();
  const { can, actingAs } = useAuth();
  const own = Boolean(dashboard.owner) && dashboard.owner?.id === actingAs?.id;
  const [layer, setLayer] = useState<'mine' | 'everyone'>('mine');
  // Whether a change goes to the shared cards, and whether they are drawn bare.
  const bare = !own && dashboard.can_edit && layer === 'everyone';
  const direct = own || bare;

  // ── This person's view ────────────────────────────────────────────────────
  const prefKey = dashboardViewPref(dashboardRef(dashboard));
  const viewKey = ['prefs', prefKey];
  const viewQuery = useQuery({ queryKey: viewKey, queryFn: () => getUserPref<unknown>(prefKey) });
  const view = useMemo(() => normalizeDashboardView(viewQuery.data?.value), [viewQuery.data]);
  const [error, setError] = useState<string | null>(null);
  const fail = (err: unknown) => setError(err instanceof ApiRequestError ? err.message : 'That change did not save');

  const saveView = useMutation({
    // One at a time, so a slow save never lands on top of a newer one.
    scope: { id: prefKey },
    meta: QUIET_MUTATION,
    mutationFn: (next: DashboardView) => setUserPref(prefKey, next),
    onMutate: (next) => {
      setError(null);
      qc.setQueryData(viewKey, { key: prefKey, value: next });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['dashboard-data', dashboard.id] }),
    onError: (err) => {
      fail(err);
      void qc.invalidateQueries({ queryKey: viewKey });
    },
  });

  // 2026-12-10 · a link with ?f= (filters) and ?p= (period) puts them on
  // this person's view once, then drops them from the address.
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (viewQuery.isLoading) return;
    const f = params.get('f');
    const pp = params.get('p');
    if (!f && !pp) return;
    try {
      const next = normalizeDashboardView({
        ...view,
        ...(f ? { filters: JSON.parse(f) } : {}),
        ...(pp ? { period: JSON.parse(pp) } : {}),
      });
      saveView.mutate({ ...view, filters: next.filters, period: next.period });
    } catch {
      /* a mangled link changes nothing */
    }
    const rest = new URLSearchParams(params);
    rest.delete('f');
    rest.delete('p');
    setParams(rest, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewQuery.isLoading]);

  const cards = useMemo(
    () => (bare ? dashboard.widgets : applyDashboardView(dashboard.id, dashboard.widgets, view)),
    [bare, dashboard, view],
  );

  // ── What the board is asked ───────────────────────────────────────────────
  const { period } = view;
  const span = useMemo(() => resolvePeriod(period), [period]);
  const catalogue = useWoCatalogue();
  const filters = useMemo(() => offeredPageFilters(view.filters, (k) => catalogue.get(k)?.options), [view.filters, catalogue]);
  // Elise, 2026-12-08: cancelled work orders are left out of every card until
  // the person unticks Hide cancelled (their view remembers it). The statuses
  // are the ones named Cancel…, read off the live list.
  const cancelled = useMemo(() => {
    const names = (catalogue.get('status')?.options ?? []).map((o) => o.value).filter(isCancelStatusName);
    return names.length > 0 ? names : CANCELLED_STATUS_FALLBACK;
  }, [catalogue]);
  const filterSet = useMemo(
    () => pageFiltersToSet(filters, view.show_cancelled ? [] : cancelled),
    [filters, view.show_cancelled, cancelled],
  );
  // The same narrowing on the list a card opens, so the two always agree.
  const narrowing = useMemo<WoFilterRule[]>(
    () => [
      ...(filterSet?.rules ?? []),
      ...(span.from ? [{ field: PERIOD_FIELD, op: 'gte' as const, value: span.from }] : []),
      ...(span.to ? [{ field: PERIOD_FIELD, op: 'lte' as const, value: span.to }] : []),
    ],
    [filterSet, span],
  );
  const tabs = useMemo(() => dashboardTabs(cards), [cards]);
  const [tab, setTab] = useState<string | null>(null);
  const activeTab = tabs.length === 0 ? null : (tabs.find((t) => t === tab) ?? tabs[0]);

  // A live card asks the board to re-read on its own cadence; the fastest one
  // on the board sets the pace for all of them (one call, one instant).
  const liveEvery = useMemo(() => {
    const secs = cards.filter((w) => w.kind === 'live').map((w) => w.config.refresh_seconds ?? LIVE_DEFAULT_SECONDS);
    return secs.length > 0 ? Math.max(5, Math.min(...secs)) * 1000 : false;
  }, [cards]);

  // 2026-12-10 · a click on a chart filters every OTHER card to it.
  const [selection, setSelection] = useState<BoardSelection | null>(null);
  const crossSet = useMemo(() => selectionFilterSet(selection), [selection]);
  const cross = selection && crossSet ? { widget_id: selection.widget_id, filters: crossSet } : null;
  const crossRules = useMemo(() => selectionRules(selection) ?? [], [selection]);
  const selectedCard = selection ? cards.find((w) => w.id === selection.widget_id) : undefined;
  // The period before, asked only when a figure compares with it.
  const compares = cards.some((w) => widgetIsFigure(w.kind) && w.config.compare);
  const before = useMemo(() => (compares ? previousPeriod(period) : null), [compares, period]);

  const dataQuery = useQuery({
    queryKey: ['dashboard-data', dashboard.id, bare, span.from, span.to, filterSet, cross, before?.from, before?.to],
    queryFn: () =>
      getDashboardData(dashboard.id, { from: span.from, to: span.to }, filterSet, bare, cross,
        before ? { from: before.from, to: before.to } : null),
    placeholderData: (prev) => prev,
    enabled: !viewQuery.isLoading,
    staleTime: liveEvery ? 0 : 30_000,
    refetchInterval: liveEvery,
  });
  const byWidget = useMemo(
    () => new Map((dataQuery.data?.results ?? []).map((r) => [r.widget_id, r])),
    [dataQuery.data],
  );

  // A gauge with no target of its own reads against the largest plain figure.
  const boardMax = useMemo(
    () => Math.max(0, ...cards.filter((w) => w.kind === 'number').map((w) => byWidget.get(w.id)?.total ?? 0)),
    [cards, byWidget],
  );
  // Every card's parts, per field they are split by: one client, one colour.
  const stacks = useMemo(() => {
    const out = new Map<string, (string | null)[][]>();
    for (const w of cards) {
      const field = w.config.stack_field;
      const series = byWidget.get(w.id)?.stack?.series;
      if (field && series) out.set(field, [...(out.get(field) ?? []), series]);
    }
    return out;
  }, [cards, byWidget]);

  // ── Changing it ───────────────────────────────────────────────────────────
  const [editing, setEditing] = useState<DashboardWidget | 'new' | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [sharing, setSharing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [dragged, setDragged] = useState<string | null>(null);

  const reread = async () => {
    setError(null);
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['dashboards'] }),
      qc.invalidateQueries({ queryKey: ['dashboard-data', dashboard.id] }),
    ]);
  };
  const shared = useMutation({ mutationFn: (act: () => Promise<unknown>) => act(), onSuccess: reread, onError: fail });

  const isMine = (id: string) => id.startsWith(PERSONAL_CARD_PREFIX);
  const full = !direct && view.added.length >= PERSONAL_CARDS_MAX;

  const saveCard = (card: PersonalCard) => saveCardAs(editing && editing !== 'new' ? editing.id : null, card);
  const saveCardAs = async (id: string | null, card: PersonalCard) => {
    if (direct) {
      await (id ? updateDashboardWidget(id, card) : addDashboardWidget(dashboard.id, card));
      await reread();
    } else if (id && !isMine(id)) {
      await saveView.mutateAsync({ ...view, changed: { ...view.changed, [id]: card } });
    } else if (id) {
      await saveView.mutateAsync({ ...view, added: view.added.map((c) => (c.id === id ? { id, ...card } : c)) });
    } else {
      const mine = `${PERSONAL_CARD_PREFIX}${Date.now().toString(36)}`;
      await saveView.mutateAsync({ ...view, added: [...view.added, { id: mine, ...card }] });
    }
    setEditing(null);
  };
  const asCard = (w: DashboardWidget): PersonalCard => ({ kind: w.kind, label: w.label, config: w.config, width: w.width });
  const duplicate = (w: DashboardWidget) => {
    if (full) return setError(`You can add up to ${PERSONAL_CARDS_MAX} cards of your own here`);
    saveCardAs(null, { ...asCard(w), label: `${w.label} (copy)`.slice(0, 120) }).catch(fail);
  };
  const resize = (w: DashboardWidget, size: { width?: DashboardWidget['width']; height?: NonNullable<DashboardWidget['config']['height']> }) => {
    const card = asCard(w);
    saveCardAs(w.id, {
      ...card,
      width: size.width ?? card.width,
      config: size.height ? { ...card.config, height: size.height === 'normal' ? undefined : size.height } : card.config,
    }).catch(fail);
  };
  const [emailing, setEmailing] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyLink = () => {
    const u = new URL(window.location.href);
    u.pathname = '/dashboard';
    u.search = '';
    u.searchParams.set('board', dashboard.id);
    if (view.filters.length > 0) u.searchParams.set('f', JSON.stringify(view.filters));
    if (period.preset !== 'all') u.searchParams.set('p', JSON.stringify(period));
    void navigator.clipboard?.writeText(u.toString()).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  const takeOff = (card: DashboardWidget) => {
    if (direct || isMine(card.id)) setAsking({ kind: 'remove', card });
    else saveView.mutate({ ...view, hidden: [...view.hidden, card.id] });
  };
  const confirmed = (a: Asking) => {
    setAsking(null);
    if (a.kind === 'reset') saveView.mutate({ ...EMPTY_DASHBOARD_VIEW, filters: view.filters, period });
    else if (a.kind === 'delete') {
      // The board goes off the screen first, so nothing asks it for figures.
      deleteDashboard(dashboard.id).then(() => {
        onDeleted();
        void qc.invalidateQueries({ queryKey: ['dashboards'] });
      }, fail);
    } else if (direct) shared.mutate(() => deleteDashboardWidget(a.card.id));
    else saveView.mutate({ ...view, added: view.added.filter((c) => c.id !== a.card.id) });
  };
  const putBack = (id: string) => {
    const { [id]: _gone, ...changed } = view.changed;
    saveView.mutate({ ...view, changed });
  };
  const move = (id: string, to: string) => {
    const order = moveCard(cards.map((c) => c.id), id, to);
    if (direct) shared.mutate(() => reorderDashboardWidgets(dashboard.id, order));
    else saveView.mutate({ ...view, order });
  };

  const hidden = dashboard.widgets.filter((w) => view.hidden.includes(w.id));

  // Who can open it, in words: everyone · these roles · plus these people.
  const sharedWith = (() => {
    const bits: string[] = [];
    if (dashboard.shared_all) bits.push('Everyone can see this dashboard');
    else if (dashboard.shared_roles.length > 0) bits.push(`Shared with ${dashboard.shared_roles.join(', ')}`);
    if (dashboard.shared_people.length > 0) {
      const names = dashboard.shared_people.map((p) => p.name);
      bits.push(`${bits.length > 0 ? 'and ' : 'Shared with '}${names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ')}`);
    }
    return bits.length > 0 ? bits.join(' ') : 'Only you can see this dashboard';
  })();

  const steps = periodSteps(period.preset);

  return (
    <>
      <div className="dash-bar">
        <span className="card-meta">
          {own ? `${sharedWith}. ` : ''}
          Each card counts the work orders you can see
          {span.from ? ', received in this period' : ''}
          {filters.some((f) => pageFilterValues(f).length > 0) ? ', narrowed by the filters' : ''}
          {view.show_cancelled ? '' : ', cancelled left out'}.
          {liveEvery ? ` Re-reads every ${liveEvery / 1000}s.` : ''}
        </span>
        <span className="dash-bar-tools">
          {dashboard.can_edit && !own && (
            <div className="seg" role="group" aria-label="Whose cards a change is for">
              <button type="button" className={`seg-btn${bare ? '' : ' is-on'}`} aria-pressed={!bare} onClick={() => setLayer('mine')}>
                My view
              </button>
              <button type="button" className={`seg-btn${bare ? ' is-on' : ''}`} aria-pressed={bare} onClick={() => setLayer('everyone')}>
                Everyone’s view
              </button>
            </div>
          )}
          {!direct && hidden.length > 0 && (
            <Popover
              align="right"
              panelClassName="pop-options"
              trigger={({ toggle }) => (
                <button type="button" className="btn-sm is-ghost" onClick={toggle}>Hidden cards ({hidden.length})</button>
              )}
            >
              {() => (
                <div className="opt-list">
                  {hidden.map((w) => (
                    <button
                      key={w.id}
                      type="button"
                      className="opt dash-unhide"
                      onClick={() => saveView.mutate({ ...view, hidden: view.hidden.filter((h) => h !== w.id) })}
                    >
                      <span>{w.label}</span>
                      <b>Show</b>
                    </button>
                  ))}
                </div>
              )}
            </Popover>
          )}
          {!direct && dashboardViewChanged(view) && (
            <button type="button" className="btn-sm is-ghost" onClick={() => setAsking({ kind: 'reset' })}>Reset my view</button>
          )}
          {own && (
            <>
              <button type="button" className="btn-sm is-ghost" onClick={() => setRenaming(true)}>Rename</button>
              <button type="button" className="btn-sm is-ghost" onClick={() => setAsking({ kind: 'delete' })}>Delete</button>
            </>
          )}
          <button type="button" className="btn-sm is-ghost" onClick={copyLink} title="A link that opens this dashboard with your filters and period">
            <Icon name={copied ? 'check' : 'copy'} size={14} /> {copied ? 'Link copied' : 'Copy link'}
          </button>
          {can('dashboard', 'create') && (
            <button type="button" className="btn-sm is-ghost" onClick={() => setEmailing(true)}>
              <Icon name="send" size={14} /> Email…
            </button>
          )}
          {direct && can('dashboard', 'create') && (
            <button type="button" className="btn-sm is-ghost" onClick={() => setSharing(true)}>
              <Icon name="user-plus" size={14} /> Share…
            </button>
          )}
          <button
            type="button"
            className="btn-sm is-primary"
            disabled={full}
            title={full ? `You can add up to ${PERSONAL_CARDS_MAX} cards of your own here` : undefined}
            onClick={() => setEditing('new')}
          >
            <Icon name="plus" size={14} /> Add card
          </button>
        </span>
      </div>

      <div className="dash-period">
        <div className="seg" role="group" aria-label="Period">
          {PERIOD_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className={`seg-btn${period.preset === preset ? ' is-on' : ''}`}
              aria-pressed={period.preset === preset}
              onClick={() =>
                saveView.mutate({
                  ...view,
                  period:
                    preset === 'custom'
                      ? { preset, offset: 0, from: span.from ?? daysAgo(29), to: span.to ?? daysAgo(0) }
                      : { preset, offset: 0 },
                })
              }
            >
              {PERIOD_LABELS[preset]}
            </button>
          ))}
        </div>
        {period.preset === 'custom' && (
          <CustomDates period={period} onChange={(next) => saveView.mutate({ ...view, period: next })} />
        )}
        {steps && (
          <span className="dash-stepper">
            <button
              type="button"
              className="icon-btn"
              aria-label="Earlier"
              onClick={() => saveView.mutate({ ...view, period: { ...period, offset: period.offset - 1 } })}
            >
              <Icon name="chev-l" size={14} />
            </button>
            <strong>{span.label}</strong>
            <button
              type="button"
              className="icon-btn"
              aria-label="Later"
              disabled={period.offset >= 0}
              onClick={() => saveView.mutate({ ...view, period: { ...period, offset: Math.min(0, period.offset + 1) } })}
            >
              <Icon name="chev-r" size={14} />
            </button>
          </span>
        )}
      </div>

      <PageFilterBar
        filters={filters}
        onChange={(next) => saveView.mutate({ ...view, filters: next })}
        hideCancelled={!view.show_cancelled}
        onHideCancelled={(hide) => saveView.mutate({ ...view, show_cancelled: !hide })}
      />

      {selection && (
        <div className="dash-selection" role="status">
          <Icon name="filter" size={14} />
          <span>
            Filtered by <b>{selectedCard?.label ?? 'a card'}</b>: {selection.labels.join(', ')}
          </span>
          <span className="card-meta">Ctrl-click adds another · double-click opens the list</span>
          <button type="button" className="linkbtn" onClick={() => setSelection(null)}>
            <Icon name="x" size={12} /> Clear
          </button>
        </div>
      )}

      {error && (
        <div className="callout" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}

      {viewQuery.isLoading ? null : cards.length === 0 ? (
        <p className="hint">No cards here yet. Add one to get started.</p>
      ) : (
        <>
          {/* 0068 · tabs, when the cards name any; groups inside a tab. */}
          {tabs.length > 0 && (
            <div className="seg dash-tabs" role="tablist" aria-label="Dashboard tabs">
              {tabs.map((t) => (
                <button key={t} type="button" role="tab" aria-selected={t === activeTab} className={`seg-btn${t === activeTab ? ' is-on' : ''}`} onClick={() => setTab(t)}>
                  {t}
                </button>
              ))}
            </div>
          )}
          {widgetsByGroup(cards, activeTab).map((g) => (
            <section key={g.section ?? '-'} className="dash-group">
              {g.section && <h3 className="dash-group-title">{g.section}</h3>}
              <div className="dash-grid">
                {g.widgets.map((w, i) => (
                  <WidgetCard
                    key={w.id}
                    widget={w}
                    result={byWidget.get(w.id)}
                    loading={!byWidget.has(w.id) && !dataQuery.isError}
                    boardMax={boardMax}
                    narrowing={selection && selection.widget_id !== w.id ? [...narrowing, ...crossRules] : narrowing}
                    stacks={w.config.stack_field ? stacks.get(w.config.stack_field) : undefined}
                    selection={selection}
                    onSelect={
                      !w.config.source || w.config.source === 'work_orders'
                        ? (label, rules, add) => setSelection((s) => toggleSelection(s, w.id, label, rules, add))
                        : undefined
                    }
                    onEdit={() => setEditing(w)}
                    onRemove={() => takeOff(w)}
                    onDuplicate={() => duplicate(w)}
                    onResize={(size) => resize(w, size)}
                    onExported={(format) =>
                      void logDashboardCardExport(dashboard.id, { widget_id: w.id, label: w.label, format }).catch(() => undefined)
                    }
                    removeLabel={direct || isMine(w.id) ? 'Remove' : 'Hide'}
                    onPutBack={!direct && view.changed[w.id] ? () => putBack(w.id) : undefined}
                    moving={{
                      onGrab: () => setDragged(w.id),
                      onLetGo: () => setDragged(null),
                      // A card moves among its own group's cards.
                      accepts: dragged !== null && dragged !== w.id && g.widgets.some((x) => x.id === dragged),
                      onDrop: () => dragged && move(dragged, w.id),
                      onStep: (by) => {
                        const next = g.widgets[i + by];
                        if (next) move(w.id, next.id);
                      },
                    }}
                  />
                ))}
              </div>
            </section>
          ))}
        </>
      )}

      {editing && (
        <CardDialog
          widgets={cards}
          defaultTab={activeTab}
          widget={editing === 'new' ? null : editing}
          saveHint={own ? 'Saves on your dashboard' : direct ? 'Changes it for everyone' : 'Changes only your view'}
          onClose={() => setEditing(null)}
          save={saveCard}
        />
      )}

      {renaming && (
        <RenameDialog
          dashboard={dashboard}
          onClose={() => setRenaming(false)}
          onSaved={() => {
            setRenaming(false);
            void reread();
          }}
        />
      )}

      {emailing && <EmailDialog dashboard={dashboard} onClose={() => setEmailing(false)} />}

      {sharing && (
        <ShareDialog
          dashboard={dashboard}
          onClose={() => setSharing(false)}
          onSaved={() => {
            setSharing(false);
            void reread();
          }}
        />
      )}

      {asking && (
        <ConfirmDialog
          {...confirmText(asking, dashboard.name, bare)}
          note="The work orders are untouched."
          noteTone="info"
          danger
          onCancel={() => setAsking(null)}
          onConfirm={() => confirmed(asking)}
        />
      )}
    </>
  );
}

function confirmText(a: Asking, board: string, forEveryone: boolean): { title: string; message: string; confirmLabel: string } {
  if (a.kind === 'reset') {
    return {
      title: 'Reset your view of this dashboard?',
      message: 'The cards you added go, and the ones you hid, changed or moved come back as the team has them.',
      confirmLabel: 'Reset my view',
    };
  }
  if (a.kind === 'delete') {
    return {
      title: `Delete “${board}”?`,
      message: 'The dashboard and its cards go, for everyone it is shared with.',
      confirmLabel: 'Delete dashboard',
    };
  }
  return {
    title: `Remove “${a.card.label}”?`,
    message: `The card goes from this dashboard${forEveryone ? ' for everyone' : ''}.`,
    confirmLabel: 'Remove card',
  };
}

function RenameDialog({ dashboard, onClose, onSaved }: { dashboard: Dashboard; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(dashboard.name);
  const save = useMutation({ mutationFn: () => updateDashboard(dashboard.id, { name: name.trim() }), onSuccess: onSaved });
  return (
    <div className="modal-scrim" onClick={onClose} role="presentation">
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Rename this dashboard"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        <div className="modal-head"><h2>Rename dashboard</h2></div>
        <div className="modal-body">
          <label className="lbl" htmlFor="d-rename">What is it called?</label>
          <input id="d-rename" className="fld" autoFocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          {save.isError && <p className="modal-error">{save.error instanceof ApiRequestError ? save.error.message : 'The name did not save'}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-sm is-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-sm is-primary" disabled={!name.trim() || save.isPending}>Save name</button>
        </div>
      </form>
    </div>
  );
}

/** 0073 · who may open this dashboard. "Everyone" and the roles write role
    grants (the same ones Admin › Roles › Which dashboards shows); a person
    ticked here gets it as their own override on top of their role, so a
    single OM can be shown a manager's board without changing the OM role. */
function ShareDialog({
  dashboard,
  onClose,
  onSaved,
}: {
  dashboard: Dashboard;
  onClose: () => void;
  onSaved: () => void;
}) {
  const options = useQuery({
    queryKey: ['dashboard-share-options'],
    queryFn: getDashboardShareOptions,
    staleTime: 60_000,
    retry: 0,
  });
  const [all, setAll] = useState(dashboard.shared_all);
  const [roles, setRoles] = useState<Set<string>>(() => new Set(dashboard.shared_roles));
  const [people, setPeople] = useState<Set<string>>(() => new Set(dashboard.shared_people.map((p) => p.id)));
  const [find, setFind] = useState('');
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      updateDashboard(dashboard.id, { shared_all: all, shared_roles: [...roles], shared_people: [...people] }),
    onSuccess: onSaved,
    onError: (err: unknown) => setError(err instanceof ApiRequestError ? err.message : 'The sharing did not save'),
  });

  const flip = (set: Set<string>, id: string, setter: (s: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setter(next);
  };
  const needle = find.trim().toLowerCase();
  const shownPeople = (options.data?.people ?? []).filter((p) => !needle || p.name.toLowerCase().includes(needle));

  return (
    <div className="modal-scrim" onClick={onClose} role="presentation">
      <div className="modal" role="dialog" aria-modal="true" aria-label="Share this dashboard" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Share “{dashboard.name}”</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </div>
        <div className="modal-body">
          <label className="ck">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            <span>Everyone who can open dashboards</span>
          </label>

          <div className="dash-share-section">
            <span className="lbl">Roles</span>
            {options.isLoading ? (
              <p className="hint">Loading…</p>
            ) : options.isError ? (
              <p className="hint">Could not load the roles and people.</p>
            ) : (
              <div className={`dash-share-list${all ? ' is-off' : ''}`} role="group" aria-label="Roles">
                {(options.data?.roles ?? []).map((r) => (
                  <label key={r.code}>
                    <input type="checkbox" checked={all || roles.has(r.code)} disabled={all} onChange={() => flip(roles, r.code, setRoles)} />
                    <span>{r.label}</span>
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="dash-share-section">
            <div className="dash-share-tools">
              <span className="lbl">People, one by one</span>
              <input className="fld sm" type="search" placeholder="Find a person…" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find a person" />
              <span className="card-meta">{people.size} picked</span>
            </div>
            {options.data && (
              <div className="dash-share-list" role="group" aria-label="People">
                {shownPeople.map((p) => (
                  <label key={p.id}>
                    <input type="checkbox" checked={people.has(p.id)} onChange={() => flip(people, p.id, setPeople)} />
                    <span>{p.name}</span>
                    {p.role_label && <small>{p.role_label}</small>}
                  </label>
                ))}
                {shownPeople.length === 0 && <span className="hint">Nobody matches “{find}”.</span>}
              </div>
            )}
            <p className="dash-leg-note">
              A person ticked here sees this dashboard whatever their role says. What its cards count is still
              scoped to them — sharing spreads the question, never the rows.
            </p>
          </div>

          {error && <p className="modal-error">{error}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-sm is-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-sm is-primary" disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : 'Save sharing'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A day so many days back, YYYY-MM-DD in the browser's own calendar. */
function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "Pick dates": two days, both included. */
function CustomDates({ period, onChange }: { period: DashboardPeriod; onChange: (next: DashboardPeriod) => void }) {
  const set = (k: 'from' | 'to', v: string) => v && onChange({ ...period, [k]: v });
  return (
    <span className="dash-dates">
      <label>
        <span className="card-meta">From</span>
        <input type="date" className="fld sm" value={period.from ?? ''} onChange={(e) => set('from', e.target.value)} />
      </label>
      <label>
        <span className="card-meta">to</span>
        <input type="date" className="fld sm" value={period.to ?? ''} onChange={(e) => set('to', e.target.value)} />
      </label>
    </span>
  );
}

/** The board's filter bar (2026-12-10): the Work Orders chips, so one value is
    "is" and several are "is any of"; a field with no list of values is a box
    to type in. */
function PageFilterBar({
  filters,
  onChange,
  hideCancelled,
  onHideCancelled,
}: {
  filters: PageFilter[];
  onChange: (next: PageFilter[]) => void;
  hideCancelled: boolean;
  onHideCancelled: (hide: boolean) => void;
}) {
  const catalogue = useWoCatalogue();
  // The chips speak filter sets; the view keeps a value (or values) per field.
  const asSet: WoFilterSet = useMemo(
    () => ({
      match: 'all',
      rules: filters.flatMap((f) => {
        const values = pageFilterValues(f);
        if (values.length === 0) return [];
        const rule: WoFilterRule = values.length === 1 ? { field: f.field, op: 'eq', value: values[0] } : { field: f.field, op: 'in', value: values };
        return [rule];
      }),
    }),
    [filters],
  );
  const fromSet = (next: WoFilterSet) => {
    const out: PageFilter[] = [];
    for (const r of next.rules) {
      const values = Array.isArray(r.value) ? r.value.map(String) : r.value == null || r.value === '' ? [] : [String(r.value)];
      if (values.length > 0) out.push({ field: r.field, value: values.length === 1 ? values[0] : values });
    }
    // Typed boxes are not chips: keep them.
    for (const f of filters) if (!next.rules.some((r) => r.field === f.field) && !(catalogue.get(f.field)?.options?.length)) out.push(f);
    onChange(out);
  };
  const typed = (key: string) => {
    const f = filters.find((x) => x.field === key);
    return f ? pageFilterValues(f).join(', ') : '';
  };
  const setTyped = (key: string, value: string) => {
    const rest = filters.filter((f) => f.field !== key);
    onChange(value.trim() === '' ? rest : [...rest, { field: key, value: value.trim() }]);
  };
  const active = filters.filter((f) => pageFilterValues(f).length > 0).length;

  return (
    <div className="dash-filters" role="group" aria-label="Narrow every card">
      <Icon name="filter" size={14} />
      {PAGE_FILTER_FIELDS.map((f) => {
        const field = catalogue.get(f.key);
        if (field && (field.options?.length ?? 0) > 0) {
          return (
            <div key={f.key} className="dash-filter is-chip">
              <span>{f.label}</span>
              <QuickFilter field={field} label={f.label} value={asSet} onChange={fromSet} nameAbove />
            </div>
          );
        }
        const id = `pf-${f.key.replace(/[^a-z0-9]/gi, '-')}`;
        return (
          <label key={f.key} className="dash-filter">
            <span>{f.label}</span>
            <input
              id={id}
              className="fld"
              placeholder="Any"
              // Asked once the box is left, not on every letter.
              key={typed(f.key)}
              defaultValue={typed(f.key)}
              onBlur={(e) => e.target.value !== typed(f.key) && setTyped(f.key, e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
          </label>
        );
      })}
      <label className="dash-filter dash-filter-check" title="Untick to count cancelled work orders too">
        <input type="checkbox" checked={hideCancelled} onChange={(e) => onHideCancelled(e.target.checked)} />
        <span>Hide cancelled</span>
      </label>
      {active > 0 && (
        <button type="button" className="linkbtn" onClick={() => onChange([])}>
          Clear
        </button>
      )}
    </div>
  );
}

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const FREQUENCY_LABELS: Record<ClientUpdateSchedule['frequency'], string> = {
  daily: 'Every day',
  weekdays: 'Weekdays',
  weekly: 'Weekly',
  monthly: 'Monthly',
};

/** 0230 · email this dashboard on a schedule. The email is the board as the
    person who set it up sees it (their cards, filters and period, their
    scope). */
function EmailDialog({ dashboard, onClose }: { dashboard: Dashboard; onClose: () => void }) {
  const qc = useQueryClient();
  const key = ['dashboard-emails', dashboard.id];
  const list = useQuery({ queryKey: key, queryFn: () => listDashboardEmails(dashboard.id) });
  const [editing, setEditing] = useState<DashboardEmail | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (err: unknown) => setError(err instanceof ApiRequestError ? err.message : 'That did not work');
  const refresh = () => void qc.invalidateQueries({ queryKey: key });
  const act = useMutation({
    mutationFn: (f: () => Promise<unknown>) => f(),
    onMutate: () => setError(null),
    onSuccess: refresh,
    onError: fail,
  });
  const emails = list.data?.emails ?? [];

  return (
    <div className="modal-scrim" onClick={onClose} role="presentation">
      <div className="modal dash-email" role="dialog" aria-modal="true" aria-label="Email this dashboard" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Email “{dashboard.name}”</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </div>
        <div className="modal-body">
          <p className="dash-leg-note">
            The email shows this dashboard as you see it now: your cards, your filters and period, and only the work
            orders you can see. It links back here.
          </p>
          {editing ? (
            <EmailForm
              email={editing === 'new' ? null : editing}
              onCancel={() => setEditing(null)}
              onSave={(input) =>
                act.mutate(async () => {
                  if (editing === 'new') await createDashboardEmail(dashboard.id, input);
                  else await updateDashboardEmail(editing.id, input);
                  setEditing(null);
                })
              }
              busy={act.isPending}
            />
          ) : list.isLoading ? (
            <p className="hint">Loading…</p>
          ) : emails.length === 0 ? (
            <p className="hint">Nothing is sent yet.</p>
          ) : (
            <ul className="dash-email-list">
              {emails.map((e) => (
                <li key={e.id}>
                  <div>
                    <b>{e.schedule.enabled ? describeSchedule(e.schedule) : 'Paused'}</b>
                    <span className="card-meta"> to {e.recipients.join(', ')}</span>
                    <div className="card-meta">
                      {e.last_status === 'failed'
                        ? `Last try failed: ${e.last_error ?? 'unknown reason'}`
                        : e.last_sent_at
                          ? `Last sent ${new Date(e.last_sent_at).toLocaleString()}`
                          : 'Not sent yet'}
                      {e.created_by.name ? ` · set up by ${e.created_by.name}` : ''}
                    </div>
                  </div>
                  {e.can_edit && (
                    <span className="dash-email-tools">
                      <button type="button" className="linkbtn" disabled={act.isPending} onClick={() => act.mutate(() => sendDashboardEmailNow(e.id))}>
                        Send now
                      </button>
                      <button type="button" className="linkbtn" onClick={() => setEditing(e)}>Edit</button>
                      <button type="button" className="linkbtn" disabled={act.isPending} onClick={() => act.mutate(() => deleteDashboardEmail(e.id))}>
                        Remove
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {error && <p className="modal-error">{error}</p>}
        </div>
        {!editing && (
          <div className="modal-foot">
            <button type="button" className="btn-sm is-ghost" onClick={onClose}>Close</button>
            <button type="button" className="btn-sm is-primary" onClick={() => setEditing('new')}>
              <Icon name="plus" size={14} /> New schedule
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function EmailForm({
  email,
  onCancel,
  onSave,
  busy,
}: {
  email: DashboardEmail | null;
  onCancel: () => void;
  onSave: (input: { recipients: string[]; subject: string | null; schedule: ClientUpdateSchedule }) => void;
  busy: boolean;
}) {
  const [to, setTo] = useState(email ? email.recipients.join(', ') : '');
  const [subject, setSubject] = useState(email?.subject ?? '');
  const [schedule, setSchedule] = useState<ClientUpdateSchedule>(email?.schedule ?? { ...DEFAULT_SCHEDULE, enabled: true });
  const parsedRaw = parseRecipients(to);
  const parsed = { valid: parsedRaw.recipients.map((r) => r.email), invalid: parsedRaw.invalid };
  const problem =
    parsed.invalid.length > 0
      ? `Not an email address: ${parsed.invalid.join(', ')}`
      : parsed.valid.length === 0
        ? 'Add at least one address'
        : parsed.valid.length > DASHBOARD_EMAIL_MAX_RECIPIENTS
          ? `Up to ${DASHBOARD_EMAIL_MAX_RECIPIENTS} addresses`
          : schedule.frequency === 'weekly' && schedule.weekdays.length === 0
            ? 'Pick at least one day of the week'
            : null;
  const set = (patch: Partial<ClientUpdateSchedule>) => setSchedule((s) => ({ ...s, ...patch }));

  return (
    <form
      className="dash-email-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem) onSave({ recipients: parsed.valid, subject: subject.trim() || null, schedule });
      }}
    >
      <label className="lbl" htmlFor="de-to">Send to</label>
      <textarea id="de-to" className="fld" rows={2} placeholder="name@company.com, another@company.com" value={to} onChange={(e) => setTo(e.target.value)} />
      <label className="lbl" htmlFor="de-subject">Subject</label>
      <input id="de-subject" className="fld" maxLength={200} placeholder="The dashboard’s name and the date" value={subject} onChange={(e) => setSubject(e.target.value)} />
      <span className="lbl">When</span>
      <div className="dash-email-when">
        <select className="fld sm" value={schedule.frequency} onChange={(e) => set({ frequency: e.target.value as ClientUpdateSchedule['frequency'] })} aria-label="How often">
          {SCHEDULE_FREQUENCIES.map((f) => (
            <option key={f} value={f}>{FREQUENCY_LABELS[f] ?? f}</option>
          ))}
        </select>
        {schedule.frequency === 'monthly' && (
          <label>
            <span className="card-meta">on day</span>
            <input type="number" className="fld sm" min={1} max={28} value={schedule.day_of_month} onChange={(e) => set({ day_of_month: Math.min(28, Math.max(1, Number(e.target.value) || 1)) })} />
          </label>
        )}
        <label>
          <span className="card-meta">at</span>
          <input type="time" className="fld sm" value={schedule.time} onChange={(e) => e.target.value && set({ time: e.target.value })} />
        </label>
        <span className="card-meta">Eastern time</span>
      </div>
      {schedule.frequency === 'weekly' && (
        <div className="dash-email-days" role="group" aria-label="Days of the week">
          {WEEKDAY_NAMES.map((d, i) => (
            <label key={d} className="ck">
              <input
                type="checkbox"
                checked={schedule.weekdays.includes(i)}
                onChange={(e) => set({ weekdays: e.target.checked ? [...schedule.weekdays, i].sort() : schedule.weekdays.filter((x) => x !== i) })}
              />
              <span>{d}</span>
            </label>
          ))}
        </div>
      )}
      <label className="ck">
        <input type="checkbox" checked={schedule.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <span>Send on this schedule</span>
      </label>
      {problem && to.trim() !== '' && <p className="modal-error">{problem}</p>}
      <div className="modal-foot">
        <button type="button" className="btn-sm is-ghost" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn-sm is-primary" disabled={Boolean(problem) || busy}>
          {busy ? 'Saving…' : 'Save schedule'}
        </button>
      </div>
    </form>
  );
}
