// 0172 · the steps of the guided tour, built for the person taking it: only
// the pages (lib/navPerm.ts) and work-order tabs their role can open. Each
// step opens its page and points at one thing on it; a step whose thing is
// not on the screen (a tab moved under More, a button that only shows during
// an on-call shift) is drawn in the middle of the screen instead.
//
// Labels in the text are as they read on screen. When a screen, a tab or a
// button is renamed, change its line here.

import { ASSISTANT_PERM_KEY, TECH_HUB_TAB, isDispatcherRole, isOnCallRole, tabPermKey } from '@theone/shared';
import { navAllows, navTourId } from './navPerm';

export interface TourStep {
  id: string;
  title: string;
  body: string;
  /** The page to open for this step (path + query). Absent = stay where we are. */
  route?: string;
  /** CSS selectors, the first one on screen is pointed at; none = middle of the screen. */
  target?: string[];
}

export interface TourContext {
  can: (path: string, action: 'view' | 'create' | 'edit' | 'delete' | 'approve') => boolean;
  role: string | null;
  /** A work order the person can open, to show its tabs. Null = those steps are left out. */
  woNumber: string | null;
}

const navTarget = (label: string): string[] => [
  `.tnav-row [data-tour="${navTourId(label)}"]`,
  '.tnav-row [data-tour="nav-more"]',
];

/** The top-bar pages after Work Orders, in the bar's order, with what each is for. */
const PAGES: { label: string; route: string; body: (dispatcher: boolean) => string }[] = [
  {
    label: 'Dashboard',
    route: '/dashboard',
    body: () => 'Work orders received, who has them and what is waiting. Add, hide or move cards and set the filters: the change is yours alone.',
  },
  {
    label: 'Vendors',
    route: '/vendors',
    body: () => 'The vendors and technicians on file: their trades, where they work, their paperwork and notes.',
  },
  { label: 'Sites', route: '/sites', body: () => 'The places work is done at, with their buildings, floors and the work orders there.' },
  { label: 'Assets', route: '/assets', body: () => 'The equipment at each site and the work done on it.' },
  {
    label: 'Clients',
    route: '/clients',
    body: () => 'Every client, with its account team (AM, TL, ATL) per company and how its technicians check in and out.',
  },
  { label: 'Client Alerts', route: '/client-alerts', body: () => 'Clients who stopped sending work orders (red) or send far fewer than usual (amber). Open one to see why, then mark it handled with what they said.' },
  {
    label: 'Quotes',
    route: '/quotes',
    body: () => 'Every quote, by where it stands: draft, waiting for correction or approval, sent, and the client’s answer.',
  },
  { label: 'Prices', route: '/prices', body: () => 'The price list: labor rates, trip charges and fees per company, client and trade. Quotes open at these rates.' },
  {
    label: 'Payments',
    route: '/payments',
    body: () => 'Technician payment requests across work orders: waiting for approval, approved and paid.',
  },
  {
    label: 'Incoming Work Orders',
    route: '/incoming',
    body: () =>
      'New work orders on their way in. Accept one and pick its dispatcher, or reject it with a reason. Work orders nobody is assigned to are listed under Unassigned. Add work order is here too.',
  },
  {
    label: 'Planned Maintenance',
    route: '/planned-maintenance',
    body: () => 'Recurring jobs. OBI raises their work orders ahead of each due date.',
  },
  { label: 'Maintenance', route: '/maintenance', body: () => 'Job plans, services, technician time and work permits.' },
  {
    label: 'Approvals',
    route: '/approvals',
    body: (dispatcher) =>
      dispatcher
        ? 'Your requests (status changes, check-ins, payments) and the manager’s answer. Under My requests, click Understood once you have read a rejection.'
        : 'Everything waiting for your decision, oldest first: status changes, quotes, payments, NTE and money holds. Approve or reject each one on its row.',
  },
  { label: 'Receivables', route: '/receivables', body: () => 'Invoicing: work orders ready to bill, invoices sent and paid.' },
  { label: 'Contracts', route: '/contracts', body: () => 'The rate cards that quotes and invoices are priced against.' },
  { label: 'Purchasing', route: '/purchasing', body: () => 'Purchase requests, requests for quotation and purchase orders.' },
  {
    label: 'Client Updates',
    route: '/client-updates',
    body: () => 'Live trackers of a client’s work orders, shared with the client by link or email.',
  },
];

/** The work-order tabs, in the strip's order, with what each is for. */
const WO_TAB_STEPS: { id: string; label: string; body: (dispatcher: boolean) => string }[] = [
  {
    id: 'overview',
    label: 'Overview',
    body: () => 'Job details, dates, the people on the job, the latest messages and what changed recently.',
  },
  {
    id: 'cico',
    label: 'CICO',
    body: (dispatcher) =>
      `Each technician visit: who went, when they checked in and out, and how it ended (Completed, Quote, Return or Parts).${
        dispatcher ? ' Your check-in and check-out are sent to a manager to approve.' : ''
      } The sign-off sheet is at the bottom.`,
  },
  {
    id: 'quotes',
    label: 'Quote',
    body: (dispatcher) =>
      `Build the quote: the work already done (Incurred) and the proposed work. It saves as you type.${
        dispatcher ? ' When it is ready, click Submit for correction and a manager checks it.' : ' Send to client when it is ready.'
      }`,
  },
  {
    id: 'money',
    label: 'Finances',
    body: () => 'Request a payment for the technician, and see every payment on this work order and where it stands.',
  },
  {
    id: 'drive',
    label: 'Drive',
    body: () =>
      'Photos and files. Drop a file anywhere on the tab, or on Before, After or Sign-off. A manager approves each picture before it counts.',
  },
  {
    id: 'messages',
    label: 'Messages',
    body: () =>
      'The conversation on this work order: Internal for the team, Client visible for the client. Type @ to mention someone, Enter sends.',
  },
  { id: 'penalties', label: 'Penalties', body: () => 'Late quote, missed ETA, recall and other penalties, with the manager’s description.' },
  { id: 'parts', label: 'Parts', body: () => 'The parts to order for this job, one request per part, with a screenshot if you have one.' },
  {
    id: TECH_HUB_TAB,
    label: 'Tech Hub',
    body: () => 'Find a technician on the map, see the suggested vendors, hire one, and call or text the technician.',
  },
  { id: 'audit', label: 'Logs', body: () => 'Every change made to this work order: what, who and when.' },
  { id: 'fields', label: 'All fields', body: () => 'Every field of the work order in one place, including how it was created.' },
];

const FINANCE_PARTS = ['money', 'payables', 'costs'];

function woTabVisible(id: string, can: TourContext['can']): boolean {
  if (id === 'money') return FINANCE_PARTS.some((t) => can(tabPermKey(t), 'view'));
  if (!can(tabPermKey(id), 'view')) return false;
  if (id === 'quotes') return can('quotes', 'view');
  if (id === 'penalties') return can('work_orders/fields/penalties', 'view');
  return true;
}

export function buildTourSteps(ctx: TourContext): TourStep[] {
  const { can, role, woNumber } = ctx;
  const dispatcher = isDispatcherRole(role);
  const seesWorkOrders = navAllows('Work Orders', can);
  const steps: TourStep[] = [
    {
      id: 'welcome',
      title: 'Welcome to OBI',
      body: 'This short tour shows you the pages and tabs your role can use. Click Next to move on. You can leave with Skip tour, and take it again any time with Take a tour beside the search box.',
      route: seesWorkOrders ? '/' : undefined,
    },
    {
      id: 'tabs',
      title: 'Your pages',
      body: 'These tabs are the pages you can open. Pages that do not fit on the row are under More.',
      target: ['.tnav-row'],
    },
  ];

  if (seesWorkOrders) {
    steps.push(
      {
        id: 'work-orders',
        title: 'Work Orders',
        body: dispatcher
          ? 'The work orders assigned to you. The number on the tab is how many there are.'
          : 'Every work order you can open. The number on the tab is how many there are.',
        route: '/',
        target: navTarget('Work Orders'),
      },
      {
        id: 'views',
        title: 'Views',
        body: 'All work orders, Due Today (escalations, scheduled visits, quotes owed and parts arriving today) and Escalations. Views you save show here too.',
        route: '/',
        target: ['.viewbar'],
      },
      {
        id: 'list',
        title: 'The list',
        body: 'Filter by status above the list, sort by any column, and click a row to open the work order.',
        route: '/',
        target: ['.wo-list'],
      },
      {
        id: 'search',
        title: 'Search',
        body: 'Look up any work order by its number, client, city, trade or technician (name or phone), from any page.',
        target: ['[data-tour="topbar-search"]'],
      },
    );
  }

  if (seesWorkOrders && woNumber) {
    const wo = `/work-orders/${encodeURIComponent(woNumber)}`;
    steps.push(
      {
        id: 'wo-header',
        title: 'A work order',
        body: 'This is one work order. The header shows its number, client, status, the money and the people on the job.',
        route: wo,
        target: ['.wohead'],
      },
      {
        id: 'wo-status',
        title: 'Status',
        body: dispatcher
          ? 'Click Request status change to move the work order on. A manager approves most moves; you will see the answer here and in Approvals.'
          : 'Click Change status to move the work order on. A dispatcher’s request shows here too, with Approve and Reject.',
        route: wo,
        target: ['.wohead .status-menu'],
      },
      {
        id: 'wo-pin',
        title: 'Pin',
        body: 'Pin keeps this work order as a tab along the bottom of every screen, so you can come back to it in one click.',
        route: wo,
        target: ['[data-tour="wo-pin"]'],
      },
    );
    for (const t of WO_TAB_STEPS) {
      if (!woTabVisible(t.id, can)) continue;
      steps.push({
        id: `wo-tab-${t.id}`,
        title: `${t.label} tab`,
        body: t.body(dispatcher),
        route: t.id === 'overview' ? wo : `${wo}?tab=${t.id}`,
        target: [`[data-tour="wo-tab-${t.id}"]`],
      });
    }
  }

  for (const p of PAGES) {
    if (!navAllows(p.label, can)) continue;
    steps.push({ id: `page-${p.route.slice(1)}`, title: p.label, body: p.body(dispatcher), route: p.route, target: navTarget(p.label) });
  }

  steps.push({
    id: 'notifications',
    title: 'Notifications',
    body: 'Assignments, mentions, decisions on your requests and quotes coming due. The number is how many you have not read.',
    route: '/notifications',
    target: ['[data-tour="topbar-bell"]'],
  });
  if (can(ASSISTANT_PERM_KEY, 'view')) {
    steps.push({
      id: 'assistant',
      title: 'Ask for help',
      body: 'Ask a question about your work orders, or how to do something in OBI. It only shows you what you are allowed to see.',
      target: ['.asst-btn', '.holo-btn', '.holo-top'],
    });
  }
  if (isOnCallRole(role)) {
    steps.push({
      id: 'after-hours',
      title: 'After hours',
      body: 'When you are on call, an After hours button shows here during your shift. While it is on you see every work order, approval and notification, not only your own.',
      target: ['.afterhours-btn'],
    });
  }
  steps.push(
    {
      id: 'account',
      title: 'Your account',
      body: 'Your name and role, and Sign out.',
      target: ['[data-tour="topbar-account"]'],
    },
    {
      id: 'take-tour',
      title: 'Take a tour',
      body: 'Click Take a tour beside the search box whenever you want to see this walk-through again.',
      target: ['[data-tour="topbar-tour"]'],
    },
    {
      id: 'done',
      title: 'You’re all set',
      body: 'That’s the tour. Click Finish to start working.',
      route: seesWorkOrders ? '/' : undefined,
    },
  );
  return steps;
}
