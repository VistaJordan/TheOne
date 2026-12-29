// Nav label → the permission path(s) its page is gated on (0015). A list
// means ANY of them shows the item (Incoming has two doors). Read by the top
// bar (components/AppShell.tsx) and the guided tour (lib/tourSteps.ts), so
// the tour only ever points at pages the person can open.

import { INTAKE_PERM_KEY, PAYMENTS_PAGE_PERM_KEY, PULSE_PERM_KEY, QUOTES_PAGE_PERM_KEY } from '@theone/shared';

export const NAV_PERM: Record<string, string | string[]> = {
  Dashboard: 'dashboard',
  // 0072 · Pulse and Receivables read work orders and invoices; a role with
  // neither (the sales team) has no business seeing the doors.
  Pulse: PULSE_PERM_KEY,
  'Work Orders': 'work_orders',
  Receivables: 'invoicing',
  Vendors: 'vendors',
  Sites: 'sites',
  Assets: 'assets',
  Clients: 'clients',
  // 0111: the page has its own switch; `quotes` alone is the work order's Quotes tab.
  Quotes: QUOTES_PAGE_PERM_KEY,
  Prices: 'prices',
  // 0108: the page has its own switch; `payments` alone is the work order's Payables.
  Payments: PAYMENTS_PAGE_PERM_KEY,
  'Incoming Work Orders': ['approvals/intake', INTAKE_PERM_KEY],
  Approvals: 'approvals',
  Invoicing: 'invoicing',
  Contracts: 'contracts',
  'Planned Maintenance': 'planned_maintenance',
  Maintenance: 'maintenance',
  Purchasing: 'purchasing',
  'Client Updates': 'client_updates',
  'Client Alerts': 'client_alerts',
};

/** The page shows in the top bar for someone with these grants. A page with
    no entry (a module the tree does not know yet) shows. */
export function navAllows(label: string, can: (path: string, action: 'view') => boolean): boolean {
  const perm = NAV_PERM[label];
  if (!perm) return true;
  return (Array.isArray(perm) ? perm : [perm]).some((p) => can(p, 'view'));
}

/** The `data-tour` id of a top-bar tab. */
export const navTourId = (label: string): string => `nav-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
