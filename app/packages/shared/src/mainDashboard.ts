// The Main Dashboard everyone opens first (Elise, 2026-12-04): the team's
// ClickUp dashboard, rebuilt from OBI's own fields. These are the cards it
// starts with; a super admin changes them for everyone on the page itself and
// each person may change their own view (dashboardView.ts).

import type { PrebuiltDashboard, PrebuiltWidget } from './dashboards';
import type { WoFilterRule, WoFilterSet } from './index';

export const MAIN_DASHBOARD_KEY = 'main';

const all = (...rules: WoFilterRule[]): WoFilterSet => ({ match: 'all', rules });
const within = (field: string, from: string, before?: string): WoFilterRule[] => [
  { field, op: 'gte', value: from },
  { field, op: 'lt', value: before ?? 'today+1' },
];

const RECEIVED = 'date_received';
const INVOICED = 'fields.Invoice Date';
const DISPATCHER = 'fields.Assignee';
const THIS_MONTH: [string, string] = ['month', 'month+1'];
const LAST_MONTH: [string, string] = ['month-1', 'month'];
const status = (name: string): WoFilterRule => ({ field: 'status', op: 'eq', value: name });
/** On the floor: not done, and not waiting on an invoice or its payment. */
const LIVE: WoFilterRule[] = [
  { field: 'status_group', op: 'in', value: ['open', 'active', 'pending'] },
  { field: 'status', op: 'not_in', value: ['Ready to Invoice', 'Invoiced Not Paid'] },
];

const number = (section: string, label: string, ...rules: WoFilterRule[]): PrebuiltWidget => ({
  kind: 'number', label, width: 'quarter', config: { metric: 'count', section, filters: all(...rules) },
});
const byDispatcher = (section: string, label: string, stack_field: string, width: 'half' | 'full', ...rules: WoFilterRule[]): PrebuiltWidget => ({
  kind: 'stacked', label, width, config: { metric: 'count', section, group_field: DISPATCHER, stack_field, limit: 20, filters: all(...rules) },
});
const overTime = (
  label: string,
  stack_field: string,
  bucket: 'day' | 'week',
  limit: number,
  from: string,
  stack_all = false,
): PrebuiltWidget => ({
  kind: 'stacked',
  label,
  width: 'half',
  config: {
    metric: 'count', section: 'Received', time_field: RECEIVED, bucket, stack_field, average_line: true, limit,
    ...(stack_all ? { stack_all: true } : {}),
    filters: all(...within(RECEIVED, from)),
  },
});
const byClient = (label: string, ...rules: WoFilterRule[]): PrebuiltWidget => ({
  kind: 'bar', label, width: 'half', config: { metric: 'count', section: 'By client', group_field: 'client', limit: 15, filters: all(...rules) },
});

export const MAIN_DASHBOARD: PrebuiltDashboard = {
  key: MAIN_DASHBOARD_KEY,
  name: 'Main Dashboard',
  description: 'Work orders received, who has them, and what is waiting.',
  folder: 'Main',
  shared_all: true,
  shared_roles: [],
  widgets: [
    number('Received', 'Received today', { field: RECEIVED, op: 'eq', value: 'today' }),
    number('Received', 'Received this month', ...within(RECEIVED, ...THIS_MONTH)),
    number('Received', 'Received last month', ...within(RECEIVED, ...LAST_MONTH)),
    { kind: 'number', label: 'Received, all time', width: 'quarter', config: { metric: 'count', section: 'Received' } },
    // 2026-12-08 (Elise): every client named, in a taller chart (0222).
    overTime('Received by day, by client', 'client', 'day', 10, 'today-9', true),
    overTime('Received by day, by status', 'status', 'day', 10, 'today-9'),
    overTime('Received by week, by client', 'client', 'week', 14, 'today-97'),
    overTime('Received by week, by status', 'status', 'week', 14, 'today-97'),

    byDispatcher('By dispatcher', 'Active jobs, by status', 'status', 'full', ...LIVE),
    byDispatcher('By dispatcher', 'Received this month', 'client', 'half', ...within(RECEIVED, ...THIS_MONTH)),
    byDispatcher('By dispatcher', 'Received last month', 'client', 'half', ...within(RECEIVED, ...LAST_MONTH)),
    byDispatcher('By dispatcher', 'Invoiced this month', 'client', 'half', ...within(INVOICED, ...THIS_MONTH)),
    byDispatcher('By dispatcher', 'Invoiced last month', 'client', 'half', ...within(INVOICED, ...LAST_MONTH)),

    byClient('Work orders per client, this month', ...within(RECEIVED, ...THIS_MONTH)),
    byClient('Work orders per client, last month', ...within(RECEIVED, ...LAST_MONTH)),
    { kind: 'bar', label: 'Work orders per client, all time', width: 'full', config: { metric: 'count', section: 'By client', group_field: 'client', limit: 20 } },

    byDispatcher('Quotes and completion', 'Waiting for Quote', 'client', 'half', status('Waiting for Quote')),
    byDispatcher('Quotes and completion', 'Quote Ready', 'client', 'half', status('Quote Ready')),
    byDispatcher('Quotes and completion', 'Done, quote to check: 7-11', 'client', 'half', status('Done'), { field: 'client', op: 'eq', value: '7-11' }),
    byDispatcher('Quotes and completion', 'Done, quote to check: other clients', 'client', 'half', status('Done'), { field: 'client', op: 'neq', value: '7-11' }),
    byDispatcher('Quotes and completion', 'Received over 30 days ago and still active', 'status', 'full', ...LIVE, { field: RECEIVED, op: 'lt', value: 'today-30' }),
  ],
};
