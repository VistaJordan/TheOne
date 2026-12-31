import type { DragEvent, ReactNode } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ASSISTANT_PERM_KEY, CLIENT_REPORTS, INTAKE_PERM_KEY, adminPermKey, mayOpenRoles, tourEligible } from '@theone/shared';
import { countClientAlerts, countWorkOrders, getApprovalCounts, getNoticeCount, listIntakeDrafts } from '../api/client';
import { OBI_HEADER_LOGO, OBI_HEADER_LOGO_SRCSET } from '../lib/brand';
import { ThemeToggle } from '../theme/ThemeToggle';
import { Icon, IconSprite } from './Icon';
import type { IconName } from './Icon';
import { ActorSwitcher } from './ActorSwitcher';
import { AfterHoursButton } from './AfterHoursToggle';
import { GlobalSearch } from './GlobalSearch';
import { PinnedWoBar } from './PinnedWoBar';
import { NotPaidCommentHost } from './wo/NotPaidCommentDialog';
import { ChangePasswordDialog } from './PasswordDialogs';
import { AssistantButton } from './assistant/AssistantPanel';
import { useAuth } from '../auth/AuthProvider';
import { useAppLiveUpdates } from '../hooks/useAppLiveUpdates';
import { ADMIN_SECTIONS, INNOVATION_INBOX } from '../lib/adminSections';
import { initialsOf, roleLabel } from '../lib/actor';
import { isVersionTwo } from '../lib/versionTwo';
import { navAllows, navTourId } from '../lib/navPerm';
import { GuidedTour } from './GuidedTour';
import { AppUpdatesPopup } from './AppUpdates';
import { HoloHost, HoloTopButton } from './holo/HoloHost';
import { useHoloState } from '../hooks/useHoloState';
import { startTour } from '../lib/tourStore';
import { autoTurnPopupsOn, listenToPopupWorker, syncPopupsForUser } from '../lib/popups';
import { applyNavOrder, inboxForPayments, moveNavTab, rowTabs, useNavOrder } from '../lib/navOrder';

/** The pages of the top bar, in the order the sidebar had them (kept on
    purpose, Elise 2026-11-30). */
export type NavKey =
  | 'Dashboard'
  | 'Pulse'
  | 'Notifications'
  | 'Work Orders'
  | 'Vendors'
  | 'Sites'
  | 'Assets'
  | 'Clients'
  | 'Quotes'
  | 'Prices'
  | 'Payments'
  | 'Receivables'
  | 'Incoming Work Orders'
  | 'Approvals'
  | 'Innovation Inbox'
  | 'Contracts'
  | 'Planned Maintenance'
  | 'Maintenance'
  | 'Purchasing'
  | 'Client Updates'
  | 'Client Alerts'
  | 'Admin';

interface NavChild {
  label: string;
  to: string;
}

interface NavItem {
  label: string;
  icon: IconName;
  /** Route this item navigates to; absent = inert, later-sprint item. */
  to?: string;
  /** Marks the item whose badge carries every work order the viewer
      may see (unfiltered, on every page since 2026-12-27) — or, for
      Approvals (0025), what waits on the viewer: to decide, or to acknowledge. */
  badge?: 'total' | 'approvals' | 'incoming' | 'notifications' | 'innovation' | 'client-alerts';
  /** A section with enough destinations to deserve its own disclosure. The
      header stops navigating and becomes the toggle; the children are the
      routes (Signals in the reference nav works the same way). */
  children?: NavChild[];
}

/** Module-level so the open-group state can be seeded from the current URL
    before the component body runs. */
const NAV: NavItem[] = [
  { label: 'Dashboard', icon: 'grid', to: '/dashboard' },
  // S5 — the watchdog's own screen sits ABOVE the work orders: what is owed
  // comes before the list of everything.
  { label: 'Pulse', icon: 'zap', to: '/pulse' },
  // 2026-11-04 — everything that happened to the person signed in, by type
  // and read state (pages/NotificationsPage.tsx). It replaced the bell in the
  // top bar; the badge is their unread count. Everyone's, so no permission.
  { label: 'Notifications', icon: 'bell', to: '/notifications', badge: 'notifications' },
  { label: 'Work Orders', icon: 'clipboard', to: '/', badge: 'total' },
  // 0057 — vendors and technicians: the records, and the coverage map.
  // Hidden without the `vendors` grant (dispatchers meet vendors on the map
  // of a work order instead).
  { label: 'Vendors', icon: 'truck', to: '/vendors' },
  // 0276 — clients who stopped sending work orders or slowed down. Its badge
  // is red: the open alerts, nothing once each one is handled.
  { label: 'Client Alerts', icon: 'alert', to: '/client-alerts', badge: 'client-alerts' },
  // 0060 — the portfolio: the sites work is done at (with their buildings,
  // floors and spaces) and the assets standing in them.
  { label: 'Sites', icon: 'store', to: '/sites' },
  { label: 'Assets', icon: 'package', to: '/assets' },
  // 0062 — the client records: contacts, billing, who looks after the account.
  { label: 'Clients', icon: 'user-cog', to: '/clients' },
  { label: 'Quotes', icon: 'file', to: '/quotes' },
  // 0101 — the price list per entity, client and trade. Hidden without the
  // `prices` grant; only admins change it.
  { label: 'Prices', icon: 'list', to: '/prices' },
  // Payables: the queue where technician payment requests are approved and
  // handed to Yoda. Receivables (AR) sits beside it.
  { label: 'Payments', icon: 'card', to: '/payments' },
  // One door for every work order on its way in. Rule 7.1.1 (0036): new
  // work orders wait here until a manager accepts and assigns them to a
  // dispatcher, or rejects them (`approvals/intake`). Section 14 (0040): the
  // OP Admin's drafts — work orders typed in by hand — wait on the Drafts
  // tab of the same page until every intake field and an assignee are in
  // (`intake`). Each person sees the tab(s) their role grants; the item
  // stays for anyone with either. Its own queue, not a lane of the inbox —
  // intake is a different job from approving.
  { label: 'Incoming Work Orders', icon: 'download', to: '/incoming', badge: 'incoming' },
  // 0051 — the recurring jobs, raised as work orders by the calendar. Hidden
  // without the `planned_maintenance` grant.
  { label: 'Planned Maintenance', icon: 'refresh', to: '/planned-maintenance' },
  // 0065 — assignment, job plans, the services catalogue, technician time
  // and work permits, one tab each. Hidden without the `maintenance` grant.
  { label: 'Maintenance', icon: 'wrench', to: '/maintenance' },
  // The manager's inbox (0026): approval tasks the rules engine raises —
  // the NTE override of rule 1.5.2 first.
  { label: 'Approvals', icon: 'inbox', to: '/approvals', badge: 'approvals' },
  // 0261 — what people sent with Komobi (Elise, 2026-12-25): a tab for the
  // Innovation Team, its badge the inbox's Needs us, and since 2026-12-31 for
  // every super admin. It stands where Payments was (inboxForPayments).
  { label: 'Innovation Inbox', icon: 'inbox', to: INNOVATION_INBOX.to, badge: 'innovation' },
  // AR — completion audit + invoicing, ported from the Support Automation
  // shadow-audit assistant. Subtabs live inside the page.
  { label: 'Receivables', icon: 'dollar', to: '/receivables' },
  // 0046 — the rate cards quotes and invoices price against (Facilio's
  // Contracts › Contract + Labor Rates). Hidden without the `contracts` grant.
  { label: 'Contracts', icon: 'briefcase', to: '/contracts' },
  // 0067 — purchase requests, requests for quotation, purchase orders and
  // budgets, one tab each. Hidden without the `purchasing` grant.
  { label: 'Purchasing', icon: 'tag', to: '/purchasing' },
  // 0055 — one live tracker per client, shared by link or email. Hidden
  // without the `client_updates` grant.
  { label: 'Client Updates', icon: 'send', to: '/client-updates' },
  // S5 — Admin is six sections deep, so it renders as a group rather than a
  // single item that hides five destinations behind an in-page rail.
  {
    label: 'Admin',
    icon: 'sliders',
    children: ADMIN_SECTIONS.map((sec) => ({ label: sec.label, to: sec.to })),
  },
];

interface AppShellProps {
  children: ReactNode;
  /** A detail route's trail (Work Orders / WO-123). Drawn at the top of the
      page, above its content, since the bar no longer has room for it. */
  breadcrumb?: ReactNode;
  /** Which nav item reads as current. Defaults to Work Orders. */
  active?: NavKey;
  /** A record open on this page (the work order's number): a tab at the end
      of the nav row, its × back to the list it came from. */
  record?: { label: string; closeTo: string };
}

/** The pages that always sit under More: parked until the next version. */
const MORE_ONLY: string[] = ['Pulse'];

/** Never under More (Elise, 2026-12-27): past the tabs that fit, it is the
    last tab of the row. */
const ALWAYS_IN_ROW = 'Dashboard';

/** For super admins, the one more tab of the row, beside More (Elise,
    2026-12-31). Everyone else gets the next tab of their order. */
const SUPER_ADMIN_LAST = 'Approvals';

/** For super admins, these lead the row in this order (Elise, 2026-11-30). */
const SUPER_ADMIN_FIRST: string[] = [
  'Work Orders',
  'Clients',
  'Client Alerts',
  'Prices',
  'Payments',
  'Incoming Work Orders',
  'Innovation Inbox',
  'Dashboard',
];

/** Width kept for the More and Admin tabs when the row is filled. */
const MORE_TAB_W = 84;
const ADMIN_TAB_W = 88;

/** Client Alerts' badge is red (Elise, 2026-12-29); the others are neutral. */
const badgeClass = (item: NavItem): string => `tnav-badge${item.badge === 'client-alerts' ? ' is-alert' : ''}`;

/** One open menu at a time in the bar: More, Admin or the account. */
type MenuKey = 'more' | 'admin' | 'account' | null;

/** The top bar (Elise, 2026-11-30): the sidebar became a row of tabs under
    the header, so every page has the full width of the screen. The row keeps
    the sidebar's order and the same permissions (NAV_PERM); it fills up to
    the right edge of the search box and the rest goes under More. Admin stays
    a tab of its own; Notifications is the bell; name and Sign out are in the
    account menu. "Work Orders" stays the active item on every WO route. */
export function AppShell({ children, breadcrumb, active = 'Work Orders', record }: AppShellProps) {
  const { pathname } = useLocation();
  // S5 — identity comes from the session, not from a client-side pin. `actingAs`
  // is who the app behaves as; `user` is the human who actually signed in.
  const { user, actingAs, isImpersonating, signOut, can, hasPassword, reports } = useAuth();
  const superAdminView = Boolean(actingAs?.is_super_admin);

  // 2026-11-05 · other people's changes reach every screen (lists, queues,
  // badges) within a few seconds, not only an open work order.
  useAppLiveUpdates(!!user);

  // 2026-12-20 · pop-up notifications: this browser is re-registered for
  // the signed-in person (or turned off if someone else turned it on), and a
  // click on a pop-up routes this tab to its work order; the chosen sound is
  // played here while a tab is open.
  const routeTo = useNavigate();
  useEffect(() => {
    // 2026-12-22 · on for everyone: then turned on here unless they turned it off.
    if (user) void syncPopupsForUser(user.id).then(() => autoTurnPopupsOn(user.id));
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => listenToPopupWorker((path) => routeTo(path)), [routeTo]);

  // 0025 · the Approvals badge: what waits on this person (open tasks they
  // may decide + their own decided requests not yet acknowledged). Polled
  // gently; every decision and request also invalidates it.
  const countsQuery = useQuery({
    queryKey: ['approval-counts', actingAs?.id ?? null],
    queryFn: getApprovalCounts,
    enabled: !!actingAs && can('approvals', 'view'),
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
    retry: 0,
  });
  const approvalsWaiting = countsQuery.data
    ? countsQuery.data.to_decide + countsQuery.data.to_acknowledge
    : undefined;
  // Elise, 2026-12-27 · the Work Orders badge is read here, not handed over by
  // the page: the same number on every page, whatever the list is filtered to.
  const woCountQuery = useQuery({
    queryKey: ['work-orders', 'tab-count', actingAs?.id ?? null],
    queryFn: () => countWorkOrders(),
    enabled: !!actingAs && can('work_orders', 'view'),
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
    retry: 0,
  });
  // 0276 · the Client Alerts badge: open alerts among the clients they see.
  const clientAlertsQuery = useQuery({
    queryKey: ['client-alerts-count', actingAs?.id ?? null],
    queryFn: countClientAlerts,
    enabled: !!actingAs && can('client_alerts', 'view'),
    staleTime: 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
    retry: 0,
  });
  // 0036 · the Incoming badge: new work orders this person may accept, plus
  // (0040) the drafts still to finish if they may type work orders in. Each
  // half is read only when the person holds that door.
  const draftsQuery = useQuery({
    queryKey: ['intake-drafts'],
    queryFn: listIntakeDrafts,
    enabled: !!actingAs && can(INTAKE_PERM_KEY, 'view'),
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
    retry: 0,
  });
  // The Notifications badge: every unread notice (and Pulse ping, for whoever
  // holds the Pulse). The page invalidates it as rows are read.
  const noticeCountQuery = useQuery({
    queryKey: ['notices', 'count', actingAs?.id ?? null],
    queryFn: getNoticeCount,
    enabled: !!actingAs,
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
    retry: 0,
  });
  const noticesUnread = noticeCountQuery.data?.unread || undefined;
  const incomingWaiting =
    (countsQuery.data?.to_accept ?? 0) + (draftsQuery.data?.items.length ?? 0) || undefined;

  // 0015 · a section the acting principal may not view leaves the bar; an
  // Admin group with no visible section leaves with it. The Admin group follows
  // the acting principal like everything else, so viewing as a dispatcher hides
  // the console exactly as it is hidden for them.
  // 0261 · the Innovation Inbox is a tab for the Innovation Team (a tick, not a
  // role) and for super admins.
  const holo = useHoloState();
  const visibleNav = NAV.map((item) =>
    item.children
      ? {
          ...item,
          children: [
            ...item.children.filter((c) => (c.to === '/admin/roles'
              ? !!actingAs && mayOpenRoles({ isSuperAdmin: actingAs.is_super_admin, perms: actingAs.perms })
              : can(adminPermKey(c.to.replace(/^\/admin\//, '')), 'view'))),
          ],
        }
      : item,
  ).filter((item) => {
    if (item.children) return item.children.length > 0;
    if (item.badge === 'innovation') return holo?.inbox === 'work' || holo?.inbox === 'read';
    // An item with no permission of its own (a module the tree does not know
    // yet) stays: hiding it would be a silent regression, not protection.
    return navAllows(item.label, can);
  });

  const countFor = (item: NavItem): number | undefined =>
    item.badge === 'total'
      ? woCountQuery.data?.total
      : item.badge === 'approvals' && approvalsWaiting
        ? approvalsWaiting
        : item.badge === 'incoming' && incomingWaiting
          ? incomingWaiting
          : item.badge === 'notifications' && noticesUnread
            ? noticesUnread
            : item.badge === 'innovation' && holo?.needs
              ? holo.needs
              : item.badge === 'client-alerts' && clientAlertsQuery.data?.open
                ? clientAlertsQuery.data.open
                : undefined;

  // The row: every page but Notifications (the bell), Admin (its own tab) and
  // the Version 2 pages (always under More).
  const rowPages = visibleNav.filter(
    (i) => i.to && !i.children && i.label !== 'Notifications' && !MORE_ONLY.includes(i.label),
  );
  // Elise, 2026-11-30 · super admins get the pages they use most first; the
  // rest follow in the usual order.
  const usualRow = superAdminView
    ? [
        ...SUPER_ADMIN_FIRST.flatMap((label) => rowPages.filter((i) => i.label === label)),
        ...rowPages.filter((i) => !SUPER_ADMIN_FIRST.includes(i.label)),
      ]
    : rowPages;
  const inboxRow = inboxForPayments(usualRow, (i) => i.label);
  // Approvals ends a super admin's usual row, so it always sits beside More.
  const defaultRow = superAdminView
    ? [...inboxRow.filter((i) => i.label !== SUPER_ADMIN_LAST), ...inboxRow.filter((i) => i.label === SUPER_ADMIN_LAST)]
    : inboxRow;
  // Elise, 2026-12-10 · each person drags the tabs into their own order
  // (lib/navOrder.ts, user_pref `nav.order` of the person signed in).
  const navOrder = useNavOrder(!!user);
  const rowItems = applyNavOrder(defaultRow, navOrder.order, (i) => i.label);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const endDrag = () => {
    setDragFrom(null);
    setDragOver(null);
  };
  /** Drag handlers for the tab at `index` of rowItems (row or More menu). */
  const dragProps = (index: number, label: string) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => {
      setDragFrom(index);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', label);
    },
    onDragOver: (e: DragEvent) => {
      if (dragFrom === null) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (dragOver !== index) setDragOver(index);
    },
    onDragLeave: () => setDragOver((d) => (d === index ? null : d)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      if (dragFrom !== null && dragFrom !== index) {
        navOrder.setOrder(moveNavTab(rowItems.map((i) => i.label), dragFrom, index));
      }
      endDrag();
    },
    onDragEnd: endDrag,
  });
  const dropClass = (index: number) =>
    dragFrom !== null && dragOver === index && dragFrom !== index
      ? dragFrom < index
        ? ' is-drop-after'
        : ' is-drop-before'
      : '';
  const moreOnly = visibleNav.filter((i) => MORE_ONLY.includes(i.label));
  const adminItem = visibleNav.find((i) => i.children);

  // ── Fill the row up to the end of the search box ─────────────────────────
  // Every tab is drawn once, unseen, in a measuring strip, so its width is
  // known whether it is in the row or under More; the row then takes as many
  // as fit before the search box's right edge, then Dashboard and one more tab
  // (rowTabs), keeping room for More / Admin.
  const barRef = useRef<HTMLElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const recordRef = useRef<HTMLDivElement>(null);
  const [rowIdx, setRowIdx] = useState<number[]>(() => rowItems.map((_, n) => n));
  const pinned = rowItems.findIndex((i) => i.label === ALWAYS_IN_ROW);
  const lastTab = superAdminView ? rowItems.findIndex((i) => i.label === SUPER_ADMIN_LAST) : -1;
  const rowKey = rowItems.map((i) => `${i.label}:${countFor(i) ?? ''}`).join('|');

  useLayoutEffect(() => {
    const measure = () => {
      const row = rowRef.current;
      const strip = measureRef.current;
      if (!row || !strip) return;
      const widths = Array.from(strip.children).map((el) => (el as HTMLElement).getBoundingClientRect().width);
      const rowBox = row.getBoundingClientRect();
      const searchRight = searchRef.current?.getBoundingClientRect().right ?? rowBox.right;
      const recordW = recordRef.current?.getBoundingClientRect().width ?? 0;
      const limit = Math.min(searchRight, rowBox.right - recordW - 8) - rowBox.left;
      const reserve = (adminItem ? ADMIN_TAB_W : 0);
      const all = widths.reduce((a, w) => a + w, 0);
      // Everything fits beside Admin (and More, when Version 2 pages need it).
      const next =
        all + reserve + (moreOnly.length ? MORE_TAB_W : 0) <= limit
          ? widths.map((_, n) => n)
          : rowTabs(widths, pinned, lastTab, limit - reserve - MORE_TAB_W, rowBox.right - recordW - 8 - rowBox.left - reserve - MORE_TAB_W);
      setRowIdx((cur) => (cur.join() === next.join() ? cur : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (barRef.current) ro.observe(barRef.current);
    if (searchRef.current) ro.observe(searchRef.current);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowKey, Boolean(adminItem), moreOnly.length, record?.label, lastTab]);

  const shown = rowIdx.flatMap((n) => (rowItems[n] ? [rowItems[n]] : []));
  const spilled = rowItems.filter((i) => !shown.includes(i));
  const moreItems = [...spilled, ...moreOnly];
  const moreActive = moreItems.some((i) => i.label === active);

  // ── Menus ────────────────────────────────────────────────────────────────
  const [menu, setMenu] = useState<MenuKey>(null);
  // 0167 · a person who signs in with a password changes it here.
  const [changingPassword, setChangingPassword] = useState(false);
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t?.closest('[data-tnav-menu]')) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menu]);
  // A route change closes whatever was open.
  useEffect(() => setMenu(null), [pathname]);
  const toggle = (m: Exclude<MenuKey, null>) => setMenu((cur) => (cur === m ? null : m));

  const tab = (item: NavItem, index: number) => {
    const isActive = item.label === active;
    const count = countFor(item);
    const v2 = isVersionTwo(item.label, superAdminView);
    return (
      // A real link, so a middle-click or Ctrl-click opens it in a new tab.
      <Link
        key={item.label}
        to={item.to!}
        className={`tnav-item${isActive ? ' is-active' : ''}${v2 ? ' is-v2' : ''}${dragFrom === index ? ' is-dragging' : ''}${dropClass(index)}`}
        data-tour={navTourId(item.label)}
        aria-current={isActive ? 'page' : undefined}
        title={v2 ? `${item.label} — coming in Version 2` : 'Drag to change the order of the tabs'}
        {...dragProps(index, item.label)}
      >
        <span className="tnav-label">{item.label}</span>
        {/* lib/versionTwo.ts · parked until the next version. */}
        {v2 && <span className="tnav-v2">V2</span>}
        {count != null && <span className={badgeClass(item)}>{count.toLocaleString('en-US')}</span>}
      </Link>
    );
  };

  const notificationsItem = visibleNav.find((i) => i.label === 'Notifications');
  const bellActive = active === 'Notifications';

  return (
    <div className="shell">
      <IconSprite />
      <header className="topbar" ref={barRef}>
        <div className="topbar-row">
          <Link to="/" className="topbar-brand" aria-label="OBI, Work Orders">
            <img className="topbar-brand-full" src={OBI_HEADER_LOGO} srcSet={OBI_HEADER_LOGO_SRCSET} width={190} height={41} alt="OBI" />
          </Link>
          {/* 2026-12-09 · Back and Refresh, for OBI opened as an app window
              (no browser bar there). Back follows the app's own history. */}
          <PageNavButtons />
          {/* 0072 · the search looks up work orders, quotes and people; with
              none of the three there is nothing for it to find. */}
          {/* 0172 · the search and Take a tour sit together in the middle. */}
          <div className="topbar-center">
          <div className="topbar-search-slot" ref={searchRef} data-tour="topbar-search">
            {(can('work_orders', 'view') || can('quotes', 'view') || can('admin', 'view')) && <GlobalSearch />}
          </div>
          {/* 0172 · the guided tour, any time, for the roles it is made for. */}
          {tourEligible(actingAs?.role, Boolean(actingAs?.is_super_admin)) && (
            <button
              type="button"
              className="topbar-tour"
              data-tour="topbar-tour"
              title="Walk through the pages and tabs you can use"
              onClick={() => {
                setMenu(null);
                startTour();
              }}
            >
              <Icon name="info" size={14} />
              <span>Take a tour</span>
            </button>
          )}
          </div>
          <div className="topbar-actions">
            {/* UAT T1 · signed in with a role's test account (never a super admin). */}
            {user?.is_test_account && (
              <span className="chip chip-sm chip-test-account" title="Signed in with a test account: the role's real rights, minus users and roles">
                Test account
              </span>
            )}
            {/* 2026-11-17 · only for the AM / TL / ATL / OP Admin on call, during the shift. */}
            <AfterHoursButton />
            <ActorSwitcher />
            {/* 0068 — ask anything; answers are looked up as the person asking.
                Whoever has Komobi asks from Komobi's menu instead. */}
            {holo && !holo.visible && can(ASSISTANT_PERM_KEY, 'view') && <AssistantButton />}
            {holo?.visible && <HoloTopButton />}
            <ThemeToggle />
            {/* 2026-11-30 · Notifications is the bell; its badge is the unread count. */}
            {notificationsItem && (
              <Link
                to="/notifications"
                className={`topbar-bell${bellActive ? ' is-active' : ''}`}
                data-tour="topbar-bell"
                aria-label={noticesUnread ? `Notifications, ${noticesUnread} unread` : 'Notifications'}
                aria-current={bellActive ? 'page' : undefined}
                title="Notifications"
              >
                <Icon name="bell" size={16} />
                {noticesUnread != null && (
                  <span className="topbar-bell-badge">{noticesUnread > 99 ? '99+' : noticesUnread}</span>
                )}
              </Link>
            )}
            {/* The ACTING principal, not a hardcoded identity — this is who the
                API attributes every write to and whose role decides the gates. */}
            <div className="tnav-menu-wrap" data-tnav-menu="">
              <button
                type="button"
                className={`topbar-avatar${isImpersonating ? ' is-impersonating' : ''}`}
                data-tour="topbar-account"
                aria-haspopup="menu"
                aria-expanded={menu === 'account'}
                aria-label={`Your account: ${actingAs?.name ?? ''}`}
                title={actingAs?.name}
                onClick={() => toggle('account')}
              >
                {initialsOf(actingAs?.name)}
              </button>
              {menu === 'account' && (
                <div className="tnav-menu is-right" role="menu">
                  <div className="tnav-account">
                    <span className="tnav-account-name">{actingAs?.name ?? '—'}</span>
                    <span className="tnav-account-role">
                      {roleLabel(actingAs?.role)}
                      {isImpersonating && <em className="tnav-account-imp"> · viewing as</em>}
                    </span>
                  </div>
                  {/* 2026-12-20 · the person's own settings (pop-up notifications). */}
                  <Link role="menuitem" className="tnav-menu-item" to="/settings" onClick={() => setMenu(null)}>
                    <Icon name="sliders" size={14} />
                    Settings
                  </Link>
                  {/* 0256 · a client's dashboard, for the people named on it. */}
                  {CLIENT_REPORTS.filter((r) => reports.includes(r.code)).map((r) => (
                    <a key={r.code} role="menuitem" className="tnav-menu-item" href={`/${r.code}`} target="_blank" rel="noreferrer" onClick={() => setMenu(null)}>
                      <Icon name="grid" size={14} />
                      {r.title}
                    </a>
                  ))}
                  {hasPassword && !isImpersonating && (
                    <button
                      type="button"
                      role="menuitem"
                      className="tnav-menu-item"
                      onClick={() => {
                        setMenu(null);
                        setChangingPassword(true);
                      }}
                    >
                      <Icon name="lock" size={14} />
                      Change password
                    </button>
                  )}
                  {/* 2026-12-10 · back to the usual order after dragging tabs. */}
                  {navOrder.order.length > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      className="tnav-menu-item"
                      onClick={() => {
                        setMenu(null);
                        navOrder.reset();
                      }}
                    >
                      <Icon name="refresh" size={14} />
                      Reset tab order
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="tnav-menu-item"
                    aria-label={`Sign out ${user?.name ?? ''}`}
                    onClick={() => void signOut()}
                  >
                    <Icon name="ext" size={14} />
                    Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="tnav" ref={rowRef}>
          <nav className="tnav-row" id="primary-nav" aria-label="Primary">
            {shown.map((i) => tab(i, rowItems.indexOf(i)))}
            {moreItems.length > 0 && (
              <div className="tnav-menu-wrap" data-tnav-menu="">
                <button
                  type="button"
                  className={`tnav-item tnav-more${moreActive ? ' is-active' : ''}`}
                  data-tour="nav-more"
                  aria-haspopup="menu"
                  aria-expanded={menu === 'more'}
                  onClick={() => toggle('more')}
                >
                  <span className="tnav-label">{moreActive ? `More · ${active}` : 'More'}</span>
                  <Icon name="chev-d" size={12} />
                </button>
                {menu === 'more' && (
                  <div className="tnav-menu" role="menu">
                    {moreItems.map((i) => {
                      const count = countFor(i);
                      const v2 = isVersionTwo(i.label, superAdminView);
                      const isActive = i.label === active;
                      // A page in the row's order (not a Version 2 page) can be
                      // dragged from here onto a tab, or within the menu.
                      const index = rowItems.indexOf(i);
                      return (
                        <Link
                          key={i.label}
                          role="menuitem"
                          to={i.to!}
                          className={`tnav-menu-item${isActive ? ' is-active' : ''}${v2 ? ' is-v2' : ''}${index >= 0 ? dropClass(index) : ''}`}
                          aria-current={isActive ? 'page' : undefined}
                          {...(index >= 0 ? dragProps(index, i.label) : {})}
                        >
                          <span className="tnav-label">{i.label}</span>
                          {v2 && <span className="tnav-v2">V2</span>}
                          {count != null && <span className={badgeClass(i)}>{count.toLocaleString('en-US')}</span>}
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            {adminItem && (
              <div className="tnav-menu-wrap" data-tnav-menu="">
                <button
                  type="button"
                  className={`tnav-item tnav-admin${active === 'Admin' ? ' is-active' : ''}`}
                  aria-haspopup="menu"
                  aria-expanded={menu === 'admin'}
                  onClick={() => toggle('admin')}
                >
                  <span className="tnav-label">Admin</span>
                  <Icon name="chev-d" size={12} />
                </button>
                {menu === 'admin' && (
                  <div className="tnav-menu" role="menu">
                    {adminItem.children!.map((child) => (
                      <Link
                        key={child.to}
                        role="menuitem"
                        to={child.to}
                        className={`tnav-menu-item${pathname === child.to ? ' is-active' : ''}`}
                        aria-current={pathname === child.to ? 'page' : undefined}
                      >
                        {child.label}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            )}
          </nav>
          {record && (
            <div className="tnav-record" ref={recordRef}>
              <span className="tnav-record-label" aria-current="page">
                <Icon name="clipboard" size={14} />
                {record.label}
              </span>
              <Link className="tnav-record-close" to={record.closeTo} aria-label={`Close ${record.label}`} title="Close">
                <Icon name="x" size={14} />
              </Link>
            </div>
          )}
          {/* The measuring strip: every row tab, unseen, so the row knows how
              wide each one is even while it sits under More. */}
          <div className="tnav-measure" ref={measureRef} aria-hidden="true">
            {rowItems.map((i) => (
              <span key={i.label} className="tnav-item">
                <span className="tnav-label">{i.label}</span>
                {countFor(i) != null && <span className="tnav-badge">{countFor(i)!.toLocaleString('en-US')}</span>}
              </span>
            ))}
          </div>
        </div>
      </header>

      <div className="shell-body">
        <main className="canvas">
          {breadcrumb && <div className="canvas-crumbs">{breadcrumb}</div>}
          {children}
        </main>
      </div>
      {/* 2026-11-30 · the person's pinned work orders, as tabs along the bottom. */}
      <PinnedWoBar />
      {changingPassword && <ChangePasswordDialog onClose={() => setChangingPassword(false)} />}
      {/* 0172 · the guided tour, when it is due (or asked for). */}
      <GuidedTour />
      {/* 0209 · what's new in OBI, until the person clicks OK. */}
      <AppUpdatesPopup />
      {/* 2026-12-15 · ticking Not Fully Paid asks for its comment, on any screen. */}
      <NotPaidCommentHost />
      {/* 0261 · Komobi: report a bug, ask for a feature, talk to the team. */}
      <HoloHost />
    </div>
  );
}

/** Back (the previous page in this tab) and Refresh (reload the page). */
function PageNavButtons() {
  const navigate = useNavigate();
  useLocation(); // re-render on every move so Back's state is current
  // React Router keeps the position in the tab's history in history.state.idx;
  // 0 = the first page opened in this tab, nothing to go back to.
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
  const canGoBack = idx > 0;
  return (
    <div className="topbar-pagenav">
      <button
        type="button"
        className="topbar-pagenav-btn"
        onClick={() => navigate(-1)}
        disabled={!canGoBack}
        aria-label="Back"
        title="Back"
      >
        <Icon name="arrow-l" size={16} />
      </button>
      <button
        type="button"
        className="topbar-pagenav-btn"
        onClick={() => window.location.reload()}
        aria-label="Refresh"
        title="Refresh"
      >
        <Icon name="refresh" size={16} />
      </button>
    </div>
  );
}
