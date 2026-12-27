import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  getActivity,
  getPaymentRequests,
  getStatuses,
  getWorkOrder,
  getWorkOrderFeed,
  getWorkOrderMessages,
  getWorkOrderQuoMessages,
  getWorkOrderQuote,
} from '../api/client';
import { ApiRequestError } from '../api/client';
import { AppShell } from '../components/AppShell';
import { Icon } from '../components/Icon';
import { WO_TABS_ASIDE_ID } from '../lib/woTabsAside';
import { WoTabActiveContext } from '../lib/woTabActive';
import { WoHeader } from '../components/wo/WoHeader';
import { UpdatesFeed } from '../components/wo/UpdatesFeed';
import { PhotosCard } from '../components/wo/PhotosCard';
import { SharePointLinkCard } from '../components/wo/SharePointLinkCard';
import { NotificationsTab } from '../components/wo/NotificationsTab';
import { OverviewDetailsCard } from '../components/wo/OverviewDetailsCard';
import { AboveBeyondCard } from '../components/wo/AboveBeyondCard';
import { OverviewLatestCards } from '../components/wo/OverviewLatestCards';
import { PenaltiesCard } from '../components/wo/ManagerFlags';
import { MoneyCard } from '../components/wo/MoneyCard';
import { QuoteBuilder } from './QuoteBuilderPage';
import { PaymentHistoryCard } from '../components/wo/PayablesCard';
import { RequestPayment } from './RequestPaymentPage';
import { AssignmentHistoryCard, PeopleCard } from '../components/wo/PeopleCard';
import { SuggestedVendorsCard } from '../components/wo/tech/SuggestedVendorsCard';
import { TechniciansCard } from '../components/wo/tech/TechniciansCard';
import { SiteCard } from '../components/wo/SiteCard';
import { DatesCard } from '../components/wo/DatesCard';
import { CicoCard } from '../components/wo/CicoCard';
import { PartsCard } from '../components/wo/PartsCard';
import { AllFieldsPanel } from '../components/wo/AllFieldsPanel';
import { AuditTrail } from '../components/wo/AuditTrail';
import { MessagesPanel } from '../components/wo/messages/MessagesPanel';
import { CallsCard } from '../components/wo/calls/CallsCard';
import { TechTextsCard } from '../components/wo/tech/TechTextsCard';
import { EtaCard, RecordBar, ReopenButton, RecordRail, ResponsibleVendorCard, useWoRecord } from '../components/wo/record/RecordParts';
import { ChecklistTab, RelatedTab, TimelogTab } from '../components/wo/record/RecordTabs';
import { JobPlanServicesCard, PermitsCard, TimeCard } from '../components/wo/maint/WoMaintCards';
import { ConsumablesCard, DispatchCard } from '../components/wo/maint/WoVendorCards';
import { WoPurchasingCard } from './PurchasingPage';
import { MessagesRail } from '../components/wo/messages/MessagesRail';
import { ObligationsCard, OBLIGATIONS_CARD_ID } from '../components/obligations/ObligationsCard';
import { useWoObligations } from '../hooks/useObligations';
import { useWoLiveUpdates } from '../hooks/useWoLiveUpdates';
import { daysSince } from '../lib/fields';
import { plainStatus } from '../lib/quo';
import { phaseForStatus } from '../lib/phases';
import { ViewOnly, useAuth } from '../auth/AuthProvider';
import { SiteHistoryNotes, SiteHistoryTab, useSiteHistory } from '../components/wo/SiteHistoryTab';
import { NO_CHARGE_KEY, SITE_HISTORY_TAB, TECH_HUB_TAB, noChargeTicked, quoteSectionsHaveData, tabPermKey } from '@theone/shared';

const TAB_IDS = [
  'overview', 'fields', 'money', 'quotes', 'payables', 'technicians', 'site', 'cico', 'parts',
  // 2026-10-22 · Drive: the work order's files (the Photos card, moved off
  // Overview). Overview leads the strip and is the landing tab.
  'drive', 'messages', 'penalties', 'audit', 'notifications',
  // 0064 · the record's own tabs. Checklist (tasks) and Related have no button
  // on the strip since 2026-10-20; a link to them (Maintenance › Work permits,
  // a vendor's consumables) still opens them.
  'tasks', 'costs', 'timelog', 'related',
  // 2026-12-27 · every other job at the same address.
  'site-history',
] as const;

/** 0064 · the tabs that carry the right rail (Responsibility · Location ·
    Time · Cost). The wide ones — All fields, the audit trail — and the tabs
    that are one card of their own keep the full width they had. */
const RAIL_TABS: readonly string[] = ['overview', 'tasks', 'timelog', 'related'];

type Tab = (typeof TAB_IDS)[number];

/** 2026-10-27 (later) · Finances is ONE panel again: the money and invoice
    cards, then Payables, then the Cost breakdown, each part still behind its
    own tab permission. ?tab=payables and ?tab=costs open Finances scrolled to
    that part. The client quote stays on its own Quotes tab. */
const FINANCE_TABS: readonly Tab[] = ['money', 'payables', 'costs'];

/** 0095 · People › Technicians became the Tech Hub tab, with its own
    permission row (it rode on People's until then).
    The id stays `technicians` (TECH_HUB_TAB) so old ?tab= links still open it. */
const tabPerm = (t: Tab): string => tabPermKey(t);

const isTab = (v: string | null): v is Tab => TAB_IDS.includes(v as Tab);

export function WorkOrderDetailPage() {
  const { woNumber = '' } = useParams<{ woNumber: string }>();
  // The active tab lives in the URL (?tab=…) so a refresh reloads the data but
  // stays on the same tab — and a pasted link opens where the sender was.
  // Overview is the landing tab since 2026-10-22 (All fields was) and keeps a
  // bare URL. `replace` keeps tab hops out of the back button.
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  // 0015 · each tab is its own permission; a tab the acting principal may not
  // view is not drawn, and a link to it lands on the first one they may.
  const { can, user, actingAs } = useAuth();
  // The Quotes tab also needs the quotes section itself: without it the tab
  // would hold nothing.
  // Penalties likewise needs its field section (0094).
  const visibleTabs = TAB_IDS.filter(
    (t) =>
      can(tabPerm(t), 'view') &&
      (t !== 'quotes' || can('quotes', 'view')) &&
      (t !== 'penalties' || can('work_orders/fields/penalties', 'view')),
  );
  const show = (t: Tab) => visibleTabs.includes(t);
  // Elise, 2026-11-09 · People and Dates are no longer tabs: their cards sit on
  // Overview, each still behind its own row in Roles (like Timelog on CICO), so
  // nobody gains them. An old ?tab=people or ?tab=dates link opens Overview.
  const showPeople = can(tabPermKey('people'), 'view');
  const showDates = can(tabPermKey('dates'), 'view');
  const rawTab = searchParams.get('tab');
  // 2026-10-20 · Timelog lives on CICO now: an old ?tab=timelog link opens
  // CICO (the Timelog view itself only for someone who cannot see CICO).
  const asked: Tab = rawTab === 'timelog' && show('cico') ? 'cico' : isTab(rawTab) ? rawTab : 'overview';
  // The Finances panel opens for anyone who may see any of its three parts.
  const financeParts = FINANCE_TABS.filter(show);
  const toPanel = (t: Tab): Tab => (FINANCE_TABS.includes(t) ? 'money' : t);
  const canOpen = (t: Tab) => (t === 'money' ? financeParts.length > 0 : show(t));
  const wanted = toPanel(asked);
  const tab: Tab = canOpen(wanted) ? wanted : toPanel(visibleTabs[0] ?? 'overview');
  // Which part of Finances a ?tab=payables / ?tab=costs link pointed at.
  // (?tab=costs still opens Finances, though the Cost breakdown left it 2026-11-05.)
  const financeFocus = tab === 'money' && asked === 'payables' && show(asked) ? asked : null;
  const setTab = (t: Tab) =>
    // The state says which job's site history this one was opened from.
    setSearchParams(t === 'overview' ? {} : { tab: t }, { replace: true, state: location.state });
  // 2026-11-19 (Elise) · a tab, once opened, stays mounted and is only hidden
  // when another is picked, so nothing typed in it is lost on a switch. The
  // set starts again for another work order (its panels remount by key).
  const visitedRef = useRef<{ wo: string; tabs: Set<Tab> }>({ wo: woNumber, tabs: new Set() });
  if (visitedRef.current.wo !== woNumber) visitedRef.current = { wo: woNumber, tabs: new Set() };
  visitedRef.current.tabs.add(tab);
  // What Cancel / Reopen / Resume could not do, said under the header.
  const [recordNote, setRecordNote] = useState<string | null>(null);

  const woQuery = useQuery({
    queryKey: ['work-orders', 'detail', woNumber],
    queryFn: () => getWorkOrder(woNumber),
    enabled: woNumber.length > 0,
  });

  const wo = woQuery.data;

  const feedQuery = useQuery({
    queryKey: ['wo-feed', wo?.id ?? woNumber],
    queryFn: () => getWorkOrderFeed(wo?.id ?? woNumber),
    enabled: Boolean(wo) && show('overview'),
  });

  // Fetched as soon as the WO resolves (not gated on the tab) because the tab
  // strip carries the thread-count badge.
  const messagesKey = ['wo-messages', wo?.id ?? woNumber] as const;
  const messagesQuery = useQuery({
    queryKey: messagesKey,
    queryFn: () => getWorkOrderMessages(wo?.id ?? woNumber),
    enabled: Boolean(wo) && show('messages'),
  });

  // 0095 · the Quo technician thread, drawn on Tech Hub (and its rail).
  const quoKey = ['wo-quo', wo?.id ?? woNumber] as const;
  const quoQuery = useQuery({
    queryKey: quoKey,
    queryFn: () => getWorkOrderQuoMessages(wo?.id ?? woNumber),
    enabled: Boolean(wo) && show(TECH_HUB_TAB),
  });

  const activityQuery = useQuery({
    queryKey: ['wo-activity', wo?.id ?? woNumber],
    queryFn: () => getActivity(wo?.id ?? woNumber),
    enabled: Boolean(wo) && tab === 'audit',
  });

  const statusesQuery = useQuery({
    queryKey: ['statuses'],
    queryFn: getStatuses,
    staleTime: 5 * 60 * 1000,
  });

  // S4 entry points. Both are rail-card decorations, so a failure degrades to
  // "no badge" rather than taking the page down — hence retry: 0 and the ?? null.
  const quoteQuery = useQuery({
    queryKey: ['wo-quote', woNumber],
    queryFn: () => getWorkOrderQuote(woNumber),
    enabled: Boolean(wo) && can('quotes', 'view'),
    retry: 0,
  });

  const paymentsQuery = useQuery({
    queryKey: ['wo-payments', woNumber],
    queryFn: () => getPaymentRequests(woNumber),
    enabled: Boolean(wo) && can('payments', 'view'),
    retry: 0,
  });

  // S5 — what this work order owes. Addressed by wo_number (the API resolves a
  // uuid or a number), decoration-grade like the S4 cards: a failure degrades to
  // "no clocks", never to a broken page.
  const obligationsQuery = useWoObligations(wo ? (wo.id ?? woNumber) : undefined);

  // 0064 · the record: state, rail, checklist, timelog, costs, related. One
  // read; decoration-grade like the cards above (a failure hides the bar and
  // the rail, never the page).
  const recordQuery = useWoRecord(wo?.id);

  // 2026-12-27 · read with the page: the tab carries the number of jobs.
  const siteHistory = useSiteHistory(wo?.id, show(SITE_HISTORY_TAB));
  const viewOnly = Boolean(wo?.view_only);

  // Live updates (2026-11-02): somebody else's change on this work order
  // reloads what is on screen within a few seconds, and says who made it.
  const liveNote = useWoLiveUpdates(wo?.id, woNumber, [user?.id, actingAs?.id]);

  const statuses = statusesQuery.data ?? [];
  const feedItems = feedQuery.data?.items ?? [];

  // The All-fields toolbar pins itself directly under the .wo-pin block
  // (wo-detail.css reads --wo-pin-h); the height is live-measured because the
  // header card collapses and reflows. The tab strip's width goes out the same
  // way (--wo-tabs-w): it is the audit card's minimum width, so that card can
  // shrink to its content but never ends short of the strip.
  const pinRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = pinRef.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    const tabs = el.querySelector<HTMLElement>('.tabs');
    const ro = new ResizeObserver(() => {
      host.style.setProperty('--wo-pin-h', `${el.offsetHeight}px`);
      if (tabs) host.style.setProperty('--wo-tabs-w', `${tabs.offsetWidth}px`);
    });
    ro.observe(el);
    if (tabs) ro.observe(tabs);
    return () => ro.disconnect();
  }, [wo?.id]);

  // A link to Payables lands on that part of Finances, once per link.
  const focusedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!financeFocus || !wo) return;
    const key = `${wo.id}:${financeFocus}`;
    if (focusedRef.current === key) return;
    const el = document.getElementById(`fin-${financeFocus}`);
    if (!el) return;
    focusedRef.current = key;
    el.scrollIntoView({ block: 'start' });
  }, [financeFocus, wo?.id]);

  const phase = useMemo(() => {
    if (!wo) return null;
    const apiStatus = statuses.find((s) => s.id === wo.status.id) ?? null;
    return phaseForStatus(wo.status.name, apiStatus);
  }, [wo, statuses]);

  // Days in the current status = age of the newest status_changed event; falls
  // back to WO age when the WO has never moved.
  const inStatusDays = useMemo(() => {
    if (!wo) return null;
    const lastChange = feedItems.find((i) => i.type === 'status_changed');
    if (lastChange) return daysSince(lastChange.created_at);
    if (feedQuery.isSuccess) return daysSince(wo.date_received);
    return null;
  }, [wo, feedItems, feedQuery.isSuccess]);

  const shell = (children: ReactNode) => (
    <AppShell
      record={{ label: wo?.wo_number ?? woNumber ?? '', closeTo: '/' }}
    >
      <div className="canvas-inner">{children}</div>
    </AppShell>
  );

  if (woQuery.isLoading) {
    return shell(<div className="wo-state"><b>Loading {woNumber}…</b></div>);
  }

  if (woQuery.isError || !wo) {
    const notFound = woQuery.error instanceof ApiRequestError && woQuery.error.status === 404;
    // 0026: the row scope — the work order exists, it just is not theirs.
    const outOfScope = woQuery.error instanceof ApiRequestError && woQuery.error.status === 403;
    return shell(
      <div className="wo-state">
        <Icon name="alert" size={22} />
        <b>
          {notFound
            ? `${woNumber} not found`
            : outOfScope
              ? `${woNumber} is not assigned to you`
              : 'Could not load this work order'}
        </b>
        <span>
          {notFound
            ? 'It may have been deleted, or the number is wrong.'
            : outOfScope
              ? 'You see the work orders assigned to you. Ask a manager if you need this one.'
              : 'Is the API running on :5174?'}
        </span>
        <Link className="btn" to="/">Back to Work Orders</Link>
      </div>,
    );
  }

  const conversation = quoQuery.data?.conversation ?? null;
  // 0052 · the badge counts the work order's own messages; the Quo thread
  // keeps its own counts in Tech Hub's rail.
  const threadCount = messagesQuery.data ? messagesQuery.data.items.length : null;

  const obligations = obligationsQuery.data ?? [];

  // A header clock chip points at the card that owns the action. The card
  // lives on the Overview tab, so step there first, then scroll it into view.
  const revealObligations = () => {
    setTab('overview');
    window.requestAnimationFrame(() => {
      document
        .getElementById(OBLIGATIONS_CARD_ID)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };

  /** A tab's panel: drawn once the tab has been opened, then kept (hidden
      while another tab shows). WoTabActiveContext tells what is inside. */
  const keep = (id: Tab, node: ReactNode) => {
    const active = tab === id;
    if (!active && !visitedRef.current.tabs.has(id)) return null;
    return (
      <WoTabActiveContext.Provider value={active} key={`${wo.id}:${id}`}>
        <div className="wo-tabkeep" hidden={!active}>
          {node}
        </div>
      </WoTabActiveContext.Provider>
    );
  };
  // 0228 · No Charge waives the quote (the only waiver since 2026-12-10).
  const quoteWaived = noChargeTicked(wo.fields?.[NO_CHARGE_KEY]);
  return shell(
    <ViewOnly on={viewOnly}>
      <SiteHistoryNotes woNumber={wo.wo_number} viewOnly={wo.view_only} />
      {liveNote && (
        <div className="wo-live-note" role="status" key={liveNote.at}>
          <Icon name="refresh" size={14} />
          {liveNote.actor ? `Updated by ${liveNote.actor.display_name}` : 'Updated'} · just now
        </div>
      )}
      {/* The pinned block: header card + tab strip stick as ONE opaque unit
          (.wo-pin) while the panels scroll underneath and re-emerge below it. */}
      <div className="wo-pin" ref={pinRef}>
        <WoHeader
          wo={wo}
          phase={phase}
          inStatusDays={inStatusDays}
          obligations={obligations}
          onClockClick={revealObligations}
          quoteFilled={quoteWaived ? true : quoteQuery.data ? quoteSectionsHaveData(quoteQuery.data.quote?.sections) : null}
          quoteStatus={quoteWaived ? 'sent' : quoteQuery.data ? (quoteQuery.data.quote?.status ?? null) : undefined}
          actions={<ReopenButton woId={wo.id} woNumber={wo.wo_number} record={recordQuery.data} onNote={setRecordNote} />}
          folded={tab !== 'overview'}
        />

        {/* 0064 · what state the job is in. Not on the Quote tab (Elise,
            2026-11-13): the quote band sits right under the tabs there. */}
        <RecordBar woId={wo.id} woNumber={wo.wo_number} record={recordQuery.data} note={recordNote} chips={tab !== 'quotes'} />

        <div className="wo-tabs-row">
        <div className="seg tabs" role="tablist" aria-label="Work order sections">
          {/* Elise, 2026-11-09 · Overview, Site history (2026-12-27), CICO, Quote, Finances, Drive,
              Messages, Penalties, Parts, Tech Hub, Logs, All fields. Site and
              Notifications have no button (since 2026-11-03); ?tab=site /
              ?tab=notifications still open them. */}
          {show('overview') && <TabButton id="overview" tab={tab} onSelect={setTab}>Overview</TabButton>}
          {show(SITE_HISTORY_TAB) && (
            <TabButton id={SITE_HISTORY_TAB} tab={tab} onSelect={setTab}>
              Site history
              {siteHistory.data && <span className="seg-count">{siteHistory.data.items.length}</span>}
            </TabButton>
          )}
          {show('cico') && <TabButton id="cico" tab={tab} onSelect={setTab}>CICO</TabButton>}
          {show('quotes') && <TabButton id="quotes" tab={tab} onSelect={setTab}>Quote</TabButton>}
          {canOpen('money') && <TabButton id="money" tab={tab} onSelect={setTab}>Finances</TabButton>}
          {show('drive') && <TabButton id="drive" tab={tab} onSelect={setTab}>Drive</TabButton>}
          {show('messages') && (
            <TabButton id="messages" tab={tab} onSelect={setTab}>
              <Icon name="msg" size={12} />
              Messages
              {threadCount !== null && <span className="seg-count">{threadCount}</span>}
            </TabButton>
          )}
          {show('penalties') && <TabButton id="penalties" tab={tab} onSelect={setTab}>Penalties</TabButton>}
          {show('parts') && <TabButton id="parts" tab={tab} onSelect={setTab}>Parts</TabButton>}
          {show(TECH_HUB_TAB) && <TabButton id={TECH_HUB_TAB} tab={tab} onSelect={setTab}>Tech Hub</TabButton>}
          {show('audit') && <TabButton id="audit" tab={tab} onSelect={setTab}>Logs</TabButton>}
          {show('fields') && <TabButton id="fields" tab={tab} onSelect={setTab}>All fields</TabButton>}
        </div>
        {/* 2026-11-19 (Elise): beside the tabs, the open tab's status — the
            Quote tab draws its "Draft saved" chip here (a portal), so the
            quote's own header row has room. */}
        <div className="wo-tabs-aside" id={WO_TABS_ASIDE_ID} />
        </div>
      </div>

      <div
        className={`wo-grid${tab === TECH_HUB_TAB && conversation ? ' is-messages' : ''}${
          tab === TECH_HUB_TAB && conversation ? '' : RAIL_TABS.includes(tab) ? ' has-record-rail' : ' no-rail'
        }`}
      >
        <div className="col-main">
          {keep('overview', (
            <div role="tabpanel" aria-label="Overview">
              {/* Elise, 2026-11-12 · the job itself leads: Address, Store,
                  Description, Sign-Off Link and the dates. People and Time
                  moved to the right rail; Responsibility and the soft-close
                  checklist left Overview; Updates & activity is a short,
                  scrolling card. */}
              <div className="wo-overview-facts">
                <OverviewDetailsCard wo={wo} />
                {showDates && <DatesCard wo={wo} />}
              </div>
              <AboveBeyondCard wo={wo} />
              {/* 2026-11-16 (#43) · the last few messages and the last
                  notification, each behind its own tab's permission. */}
              <OverviewLatestCards
                woId={wo.id}
                woNumber={wo.wo_number}
                messages={messagesQuery.data?.items}
                messagesLoading={messagesQuery.isLoading}
                showMessages={show('messages')}
                showNotifications={show('notifications')}
              />
              {/* S5 — what is owed: a running clock is an action. */}
              <ObligationsCard
                items={obligations}
                loading={obligationsQuery.isLoading}
                error={obligationsQuery.isError}
              />
              <section className="card ov-feed">
                <div className="card-head">
                  <h2 className="card-title">Updates &amp; activity</h2>
                  <span className="card-meta">
                    {feedQuery.isSuccess
                      ? `${feedQuery.data.total} event${feedQuery.data.total === 1 ? '' : 's'} · newest first`
                      : '—'}
                  </span>
                </div>
                <div className="ov-feed-body">
                  <UpdatesFeed
                    items={feedItems}
                    statuses={statuses}
                    loading={feedQuery.isLoading}
                    error={feedQuery.isError}
                  />
                </div>
                {/* 0052 · posting moved to the Messages tab; the feed is the read. */}
                {show('messages') && (
                  <div className="feed-to-messages">
                    <button type="button" className="btn btn-sm" onClick={() => setTab('messages')}>
                      <Icon name="msg" size={12} />
                      {viewOnly ? 'Open Messages' : 'Write a message'}
                    </button>
                  </div>
                )}
              </section>

              {/* Every change of the Assignee: who made it and when. */}
              {showPeople && <AssignmentHistoryCard wo={wo} />}
            </div>
          ))}

          {/* 2026-10-22 · Drive: the work order's photos and files, on a tab
              of their own (they used to close the Overview tab). */}
          {keep('drive', (
            <div role="tabpanel" aria-label="Drive">
              <SharePointLinkCard wo={wo} />
              <PhotosCard wo={wo} />
            </div>
          ))}

          {/* 0095 · Messages is the conversation with the team and the client:
              the calls to the client above the written thread. Technician
              calls, texts and the AI quote draft are on Tech Hub. */}
          {keep('messages', (
            <>
            <CallsCard wo={wo} side="client" />
            <MessagesPanel
              woId={wo.id}
              woNumber={wo.wo_number}
              data={messagesQuery.data}
              loading={messagesQuery.isLoading}
              error={messagesQuery.isError}
              queryKey={messagesKey}
            />
            </>
          ))}

          {keep('audit', (
            <div className="card audit-card" role="tabpanel" aria-label="Logs">
              <AuditTrail
                entries={activityQuery.data ?? wo.recent_activity ?? []}
                loading={activityQuery.isLoading}
                error={activityQuery.isError}
              />
            </div>
          ))}

          {keep('notifications', <NotificationsTab woId={wo.id} />)}

          {keep('fields', (
            // No outer card: the toolbar and each section are cards of their
            // own, sitting on the canvas like the rest of the tab panels.
            <div role="tabpanel" aria-label="All fields">
              <AllFieldsPanel wo={wo} detailKey={['work-orders', 'detail', woNumber]} />
            </div>
          ))}

          {/* 2026-10-27 · the Quotes tab IS the quote: the builder opens
              right here (Create quote when there is none), no "Open quote". */}
          {keep('quotes', (
            <div role="tabpanel" aria-label="Quotes" className="quote-tab">
              <QuoteBuilder woNumber={wo.wo_number} embedded />
            </div>
          ))}

          {/* 2026-11-05 (Elise) · Finances opens straight on the payment
              request form, like the Quote tab opens on the builder: the
              Finances card heads its rail, Money on this WO and Payments on
              this work order sit under it. The Client invoice and the Cost breakdown
              left the tab (Receivables › Invoicing raises invoices). Someone
              who may see payments but not request one gets the list alone. */}
          {keep('money', (
            <div role="tabpanel" aria-label="Finances" className="fin-stack">
              {show('payables') && can('payments', 'create') && !viewOnly ? (
                <section id="fin-payables" aria-label="Payables">
                  <RequestPayment
                    woNumber={wo.wo_number}
                    embedded
                    railTop={show('money') ? <MoneyCard wo={wo} /> : undefined}
                  />
                </section>
              ) : (
                <div className="fin-grid">
                  {show('money') && <MoneyCard wo={wo} />}
                  {show('payables') && (
                    <div id="fin-payables" className="fin-col">
                      <PaymentHistoryCard
                        woNumber={wo.wo_number}
                        items={paymentsQuery.data?.items ?? []}
                        totalPaid={paymentsQuery.data?.total_paid ?? null}
                        teams={paymentsQuery.data?.teams}
                        loading={paymentsQuery.isLoading}
                        requestAction={wo.actions?.['payment.request'] ?? null}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}

          {/* 2026-10-27 · Penalties, a tab of its own (after Messages since 2026-11-04): Bad
              quote, Penalty, Late quote, Missed ETA, Recall and the manager's
              description (also a section of All fields). */}
          {keep('penalties', (
            <div role="tabpanel" aria-label="Penalties" className="penalties-tab">
              <PenaltiesCard wo={wo} />
            </div>
          ))}

          {/* 0095 · Tech Hub (was People › Technicians): finding, hiring and
              talking to the technician — calls (with the AI quote draft) and
              the Quo texts sit here, away from the client conversation. */}
          {keep(TECH_HUB_TAB, (
            <div role="tabpanel" aria-label="Tech Hub">
              {/* 0064 · the one vendor answering for the job (was Assign vendor on the bar). */}
              <ResponsibleVendorCard woId={wo.id} woNumber={wo.wo_number} />
              {/* 0069 · the top few vendors for this trade, location and client. */}
              <SuggestedVendorsCard wo={wo} />
              {/* 0057 · who has been hired onto the work order, and the map. */}
              <TechniciansCard wo={wo} />
              {/* 0054 · calls to technicians and vendors, and the AI quote draft. */}
              <CallsCard wo={wo} side="tech" />
              {/* S3 · the Quo technician texts (moved off Messages). */}
              <TechTextsCard
                woId={wo.id}
                data={quoQuery.data}
                queryKey={quoKey}
                waitingOn={plainStatus(wo.status.name)}
              />
              {/* 0066 · offering the job to the preferred vendors in turn (hidden while switched off). */}
              <DispatchCard woId={wo.id} />
            </div>
          ))}

          {keep(SITE_HISTORY_TAB, (
            <div role="tabpanel" aria-label="Site history"><SiteHistoryTab wo={wo} /></div>
          ))}

          {keep('site', (
            <div role="tabpanel" aria-label="Site"><SiteCard wo={wo} /></div>
          ))}

          {keep('cico', (
            <div role="tabpanel" aria-label="Check-in / check-out">
              {/* 0064 · when the technician is expected (was Add ETA on the bar). */}
              <EtaCard woId={wo.id} woNumber={wo.wo_number} />
              <CicoCard wo={wo} />
              {/* 2026-10-20 · the Timelog tab, merged in under the visits; still
                  behind the Timelog tab's own permission. */}
              {show('timelog') && (
                <div className="cico-timelog">
                  {/* 0065 · who worked on it, from when to when. */}
                  <TimeCard woId={wo.id} />
                  {recordQuery.data && <TimelogTab woId={wo.id} woNumber={wo.wo_number} record={recordQuery.data} />}
                </div>
              )}
            </div>
          ))}

          {keep('parts', (
            <div role="tabpanel" aria-label="Parts">
              <PartsCard wo={wo} />
              {/* 0067 · what was requested, quoted and ordered for this job
                  (moved here from Payables, 2026-11-03). */}
              <WoPurchasingCard woId={wo.id} woNumber={wo.wo_number} />
            </div>
          ))}

          {/* 0064 · the tabs that read the record (Cost breakdown is on Finances). */}
          {(tab === 'tasks' || tab === 'timelog' || tab === 'related') && (
            <div role="tabpanel" aria-label={tab === 'tasks' ? 'Checklist' : tab === 'timelog' ? 'Timelog and metrics' : 'Related'}>
              {!recordQuery.data ? (
                <section className="card"><div className="empty-flat">{recordQuery.isLoading ? 'Loading…' : 'Could not load this part of the work order.'}</div></section>
              ) : tab === 'tasks' ? (
                <>
                  <ChecklistTab woId={wo.id} woNumber={wo.wo_number} record={recordQuery.data} />
                  {/* 0065 · a job plan to lay over it, and the services done. */}
                  <JobPlanServicesCard woId={wo.id} />
                  {/* 0066 · the stock the job used up. */}
                  <ConsumablesCard woId={wo.id} />
                </>
              ) : tab === 'timelog' ? (
                <>
                  {/* 0065 · who worked on it, from when to when. */}
                  <TimeCard woId={wo.id} />
                  <TimelogTab woId={wo.id} woNumber={wo.wo_number} record={recordQuery.data} />
                </>
              ) : (
                <>
                  {/* 0065 · the work permits of this job. */}
                  <PermitsCard woId={wo.id} />
                  <RelatedTab woId={wo.id} woNumber={wo.wo_number} record={recordQuery.data} />
                </>
              )}
            </div>
          )}
        </div>

        {RAIL_TABS.includes(tab) && (
          <RecordRail
            woId={wo.id}
            record={recordQuery.data}
            loading={recordQuery.isLoading}
            // 2026-11-12 · on Overview the rail reads People, Time, Location,
            // Cost; Responsibility stays on the record's other tabs.
            top={tab === 'overview' && showPeople ? <PeopleCard wo={wo} /> : undefined}
            responsibility={tab !== 'overview'}
          />
        )}

        {tab === TECH_HUB_TAB && conversation && (
          <aside className="rail">
            <MessagesRail conversation={conversation} items={quoQuery.data?.items ?? []} />
          </aside>
        )}
      </div>
    </ViewOnly>,
  );
}

interface TabButtonProps {
  id: Tab;
  tab: Tab;
  onSelect: (t: Tab) => void;
  children: ReactNode;
}

function TabButton({ id, tab, onSelect, children }: TabButtonProps) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      className={`seg-btn${tab === id ? ' is-on' : ''}`}
      data-tour={`wo-tab-${id}`}
      onClick={() => onSelect(id)}
    >
      {children}
    </button>
  );
}
