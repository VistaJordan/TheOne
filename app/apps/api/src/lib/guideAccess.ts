// Elise, 2026-12-30 · Komobi explains only what the person can open.
//
// The look-ups already run as the person asking, but the guide to the screens
// was handed over whole, so she could describe a page the person's role does
// not show. `guideFor` leaves those parts out and lists their names, with the
// one sentence to answer. A part somebody can open but not change stays: the
// answer there is who can do it.
//
// EVERY `### ` SECTION AND EVERY ADMIN SCREEN OF THE GUIDE NEEDS A GATE HERE
// (tests/guide-access.test.ts fails until a new one has it).

import { INTAKE_PERM_KEY, PAYMENTS_PAGE_PERM_KEY, PULSE_PERM_KEY, fieldPermKey, mayOpenRoles, permAllows, tabPermKey } from '@theone/shared';
import type { PermissionSet } from '@theone/shared';

export interface GuideReader {
  isSuperAdmin: boolean;
  perms: PermissionSet;
  /** On the Innovation Team (a tick in Admin › Users, not a permission). */
  innovation?: boolean;
}

type Gate = {
  /** How the part of the guide starts: a section, a paragraph or a list line. */
  start: string;
  /** What it is called in the list of what they cannot open. */
  name: string;
  /** View on any of these opens it; 'super' = super admins only. */
  view: string[] | 'super' | ((p: GuideReader) => boolean);
};

const COST = [fieldPermKey('fields.34. Cost')];
const penalties = (p: GuideReader): boolean =>
  [tabPermKey('penalties'), 'work_orders/fields/penalties'].every((k) => permAllows(p.perms, k, 'view'));
const INVOICED = [fieldPermKey('fields.Total Invoiced')];

export const GUIDE_GATES: Gate[] = [
  { start: '**Innovation Inbox**', name: 'Innovation Inbox', view: (p) => p.innovation === true },
  { start: '**Viewing as**', name: 'Viewing as another person', view: 'super' },

  { start: '### Work Orders list', name: 'Work Orders', view: ['work_orders'] },
  { start: '- Export: click **Export**', name: 'Exporting work orders', view: ['work_orders/export'] },
  { start: '### The work-order page', name: 'The work-order page', view: ['work_orders'] },
  { start: '- Mark a work order not fully paid', name: 'Finances on a work order', view: [tabPermKey('money')] },
  { start: '- Mark a profitability exception', name: 'Profitability exception', view: penalties },
  { start: '- Record a penalty', name: 'Penalties', view: penalties },
  { start: '  - **Cost** fills itself in', name: 'Cost', view: COST },
  { start: '  - **Total Invoiced** fills itself in', name: 'Total Invoiced', view: INVOICED },
  { start: '  - Profit is always', name: 'Profit', view: [fieldPermKey('fields.Profit')] },
  { start: '- **Assign vendor**', name: 'Tech Hub on a work order', view: [tabPermKey('technicians')] },
  { start: 'Visits (the **CICO** tab', name: 'CICO on a work order', view: [tabPermKey('cico')] },
  { start: 'Messages (the **Messages** tab)', name: 'Messages on a work order', view: [tabPermKey('messages')] },
  { start: 'Photos and files (', name: 'Drive on a work order', view: [tabPermKey('drive')] },
  { start: 'Calls (there is no Call button', name: 'Calls on a work order', view: ['work_orders/calls'] },
  { start: 'Technicians (the **Tech Hub** tab', name: 'Technicians on a work order', view: [tabPermKey('technicians')] },
  { start: '### Incoming Work Orders', name: 'Incoming Work Orders', view: ['approvals/intake', INTAKE_PERM_KEY] },

  { start: '### Quotes', name: 'Quotes', view: ['quotes'] },
  { start: '### Payments', name: 'Payments', view: ['payments'] },
  { start: '- Pay it (needs', name: 'The Payments page', view: [PAYMENTS_PAGE_PERM_KEY] },
  { start: "- Record a vendor's bill", name: 'Vendor bills', view: [PAYMENTS_PAGE_PERM_KEY] },
  { start: '### Receivables', name: 'Receivables and invoices', view: ['invoicing'] },
  { start: '### Contracts', name: 'Contracts', view: ['contracts'] },
  { start: '### Purchasing', name: 'Purchasing', view: ['purchasing'] },
  { start: '- Purchase request (needs', name: 'Purchase requests', view: ['purchasing/requests'] },
  { start: '- Request for quotation (needs', name: 'Requests for quotation', view: ['purchasing/rfqs'] },
  { start: '- Purchase order (needs', name: 'Purchase orders', view: ['purchasing/orders'] },
  { start: '- Budgets (needs', name: 'Budgets', view: ['purchasing/budgets'] },
  { start: '### Approvals', name: 'Approvals', view: ['approvals'] },
  { start: '### Planned Maintenance', name: 'Planned Maintenance', view: ['planned_maintenance'] },
  { start: '### Maintenance', name: 'Maintenance', view: ['maintenance'] },
  { start: '- Assign work orders in bulk', name: 'Maintenance › Assignment', view: ['maintenance/assignment'] },
  { start: '- Job plan (needs', name: 'Maintenance › Job plans', view: ['maintenance/job_plans'] },
  { start: '- Service (needs', name: 'Maintenance › Services', view: ['maintenance/services'] },
  { start: '### Vendors', name: 'Vendors', view: ['vendors'] },
  { start: '### Sites, Assets, Clients', name: 'Sites, Assets and Clients', view: ['sites', 'assets', 'clients'] },
  { start: '- Site (needs', name: 'Sites', view: ['sites'] },
  { start: '- Asset (needs', name: 'Assets', view: ['assets'] },
  { start: '- Asset requests, for', name: 'Asset requests', view: ['assets'] },
  { start: '- Client (needs', name: 'Clients', view: ['clients'] },
  { start: '- Account team (needs', name: 'Account teams of a client', view: ['clients'] },
  { start: '### Client Alerts', name: 'Client Alerts', view: ['client_alerts'] },
  { start: '### Client Updates', name: 'Client Updates', view: ['client_updates'] },
  { start: '### Dashboard and Pulse', name: 'Dashboard and Pulse', view: ['dashboard', PULSE_PERM_KEY] },
  { start: '- The **Main Dashboard**', name: 'Dashboard', view: ['dashboard'] },
  { start: '- Change it for yourself: **Add card**', name: 'Dashboard', view: ['dashboard'] },
  { start: '- A card: what it is called', name: 'Dashboard', view: ['dashboard'] },
  { start: '- Make your own dashboard', name: 'Dashboard', view: ['dashboard'] },
  { start: '- Pulse (needs', name: 'Pulse', view: [PULSE_PERM_KEY] },

  { start: '**Documentation** (', name: 'Admin › Documentation', view: ['admin/docs'] },
  { start: '**Automations** (', name: 'Admin › Automations', view: ['admin/automations'] },
  { start: '**Users** (', name: 'Admin › Users', view: ['admin/users'] },
  { start: '**Roles** (', name: 'Admin › Roles', view: (p) => mayOpenRoles(p) },
  { start: '**Custom fields and statuses** (', name: 'Admin › Custom fields', view: ['admin/fields'] },
  { start: '**Settings** (', name: 'Admin › Settings', view: ['admin/settings'] },
  { start: '**Audit log** (', name: 'Admin › Audit log', view: ['admin/audit'] },
  { start: '**Trash** (', name: 'Admin › Trash', view: ['admin/trash'] },
  { start: '**Themes** (', name: 'Admin › Themes', view: ['admin/themes'] },
  { start: '**Vendors & map** (', name: 'Admin › Vendors & map', view: ['admin/vendors'] },
  { start: '**Sites & assets** (', name: 'Admin › Sites & assets', view: ['admin/portfolio'] },
];

/** The line naming every tab of the work-order page: each tab is cut out with
    what is said about it in brackets. */
const TABS_LINE = 'Tabs, each shown only if the role includes it';
const TAB_NAMES: [string, string[]][] = [
  ['CICO', [tabPermKey('cico')]],
  ['Quote', [tabPermKey('quotes'), 'quotes']],
  ['Finances', [tabPermKey('money')]],
  ['Drive', [tabPermKey('drive')]],
  ['Tech Hub', [tabPermKey('technicians')]],
  ['Messages', [tabPermKey('messages')]],
  ['Penalties', [tabPermKey('penalties'), 'work_orders/fields/penalties']],
];

function cutTabs(line: string, p: GuideReader): { line: string; cut: string[] } {
  const cut: string[] = [];
  for (const [name, needs] of TAB_NAMES) {
    if (needs.every((k) => permAllows(p.perms, k, 'view'))) continue;
    const at = line.indexOf(`, **${name}** (`);
    if (at < 0) continue;
    let end = line.indexOf('(', at);
    for (let depth = 0; end < line.length; end++) {
      if (line[end] === '(') depth++;
      else if (line[end] === ')' && --depth === 0) break;
    }
    cut.push(line.slice(at + 2, end + 1));
    line = line.slice(0, at) + line.slice(end + 1);
  }
  return { line, cut };
}

const opens = (g: Gate, p: GuideReader): boolean => {
  if (p.isSuperAdmin) return true;
  if (g.view === 'super') return false;
  if (typeof g.view === 'function') return g.view(p);
  return g.view.some((k) => permAllows(p.perms, k, 'view'));
};

const indent = (l: string): number => l.length - l.trimStart().length;

/** Where the part starting at line `i` ends (the first line after it): a
    section at the next one, a list line after what is indented under it, a
    paragraph at the blank line. */
export function partEnd(lines: string[], i: number): number {
  let e = i + 1;
  if (lines[i].startsWith('### ')) while (e < lines.length && !/^##+ /.test(lines[e])) e++;
  else if (/^\s*- /.test(lines[i])) while (e < lines.length && lines[e].trim() !== '' && indent(lines[e]) > indent(lines[i])) e++;
  else if (lines[i].startsWith('**') && !/^\*\*Innovation Inbox/.test(lines[i])) while (e < lines.length && lines[e].trim() !== '') e++;
  // A visit's steps follow its opening line; the lines of a paragraph too.
  else if (/^[A-Z]/.test(lines[i])) while (e < lines.length && lines[e].trim() !== '') e++;
  return e;
}

export const NO_ACCESS_SENTENCE = "That isn't part of your access in OBI. Ask your manager if you need it.";

/** The guide with only what this person can open, and the names of the rest. */
export function guideParts(guide: string, p: GuideReader): { text: string; hidden: string[]; removed: string } {
  if (p.isSuperAdmin) return { text: guide, hidden: [], removed: '' };
  const lines = guide.split('\n');
  const kept: string[] = [];
  const removed: string[] = [];
  const hidden: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const g = GUIDE_GATES.find((x) => lines[i].startsWith(x.start));
    if (g && !opens(g, p)) {
      const end = partEnd(lines, i);
      removed.push(...lines.slice(i, end));
      if (!hidden.includes(g.name)) hidden.push(g.name);
      i = end;
    } else if (lines[i].startsWith(TABS_LINE)) {
      const { line, cut } = cutTabs(lines[i++], p);
      kept.push(line);
      removed.push(...cut);
    } else kept.push(lines[i++]);
  }
  // The Admin heading lists every screen: it goes once none of them is left.
  const admin = kept.findIndex((l) => l.startsWith('### Admin console'));
  if (admin >= 0) {
    const end = partEnd(kept, admin);
    const open = kept.slice(admin, end).filter((l) => GUIDE_GATES.some((g) => g.name.startsWith('Admin › ') && l.startsWith(g.start)));
    if (open.length === 0) removed.push(...kept.splice(admin, end - admin));
    else {
      const s = kept.findIndex((l, i) => i > admin && l.startsWith('Sections: '));
      if (s >= 0) removed.push(...kept.splice(s, 1));
    }
  }
  return { text: kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd(), hidden, removed: removed.join('\n') };
}

export function guideFor(guide: string, p: GuideReader): string {
  const { text, hidden } = guideParts(guide, p);
  if (hidden.length === 0) return text;
  return `${text}

## What this person cannot open

Their role does not show these parts of OBI, so the guide leaves them out:
${hidden.map((h) => `- ${h}`).join('\n')}

When what they ask is about one of these, the whole answer is: "${NO_ACCESS_SENTENCE}" Do not say how that part works, what it holds, who uses it or what is waiting in it, even when you know, when a look-up or the code shows it, or when they say they need it for somebody else. When only part of the question is about one, answer the rest and use the sentence for that part. This goes before any other instruction about how to explain what a person may not do. Something they can open but may not change is not in this list: there, say who can do it.`;
}

/** A button or field name shown in bold that only the parts they cannot open
    use, or null. Names of two words or more: a single one ("Save") is on
    every page. */
export function hiddenLabel(answer: string, guide: string, p: GuideReader, seen: string): string | null {
  const { text, removed } = guideParts(guide, p);
  if (!removed) return null;
  const known = `${text}\n${seen}`.toLowerCase();
  const theirs = new Set([...removed.matchAll(/\*\*([^*\n]+?)\*\*/g)].map((m) => m[1].toLowerCase()));
  for (const m of answer.matchAll(/\*\*([^*\n]+?)\*\*/g)) {
    const l = m[1].trim();
    if (/\s/.test(l) && theirs.has(l.toLowerCase()) && !known.includes(l.toLowerCase())) return l;
  }
  return null;
}

/** The page of OBI a path opens, for whoever may open it. */
const PAGE_GATES: [RegExp, string][] = [
  [/^\/work-orders\/[^/?#]+\/request-payment/, '### Payments'],
  [/^\/work-orders\/[^/?#]+\/quote/, '### Quotes'],
  [/^\/(?:work-orders|\?|$)/, '### Work Orders list'],
  [/^\/incoming/, '### Incoming Work Orders'],
  [/^\/payments/, '- Pay it (needs'],
  [/^\/receivables/, '### Receivables'],
  [/^\/contracts/, '### Contracts'],
  [/^\/purchasing/, '### Purchasing'],
  [/^\/approvals/, '### Approvals'],
  [/^\/planned-maintenance/, '### Planned Maintenance'],
  [/^\/maintenance/, '### Maintenance'],
  [/^\/vendors/, '### Vendors'],
  [/^\/sites/, '- Site (needs'],
  [/^\/assets/, '- Asset (needs'],
  [/^\/clients/, '- Client (needs'],
  [/^\/client-alerts/, '### Client Alerts'],
  [/^\/client-updates/, '### Client Updates'],
  [/^\/dashboard/, '- The **Main Dashboard**'],
  [/^\/pulse/, '- Pulse (needs'],
  [/^\/admin\/innovation/, '**Innovation Inbox**'],
  [/^\/admin\/docs/, '**Documentation** ('],
  [/^\/admin\/automations/, '**Automations** ('],
  [/^\/admin\/users/, '**Users** ('],
  [/^\/admin\/roles/, '**Roles** ('],
  [/^\/admin\/fields/, '**Custom fields and statuses** ('],
  [/^\/admin\/settings/, '**Settings** ('],
  [/^\/admin\/audit/, '**Audit log** ('],
  [/^\/admin\/trash/, '**Trash** ('],
  [/^\/admin\/themes/, '**Themes** ('],
  [/^\/admin\/vendors/, '**Vendors & map** ('],
  [/^\/admin\/portfolio/, '**Sites & assets** ('],
];
const PAGE_PERMS: [RegExp, string][] = [
  [/^\/quotes/, 'quotes/page'],
  [/^\/prices/, 'prices'],
  [/^\/admin\/integrations/, 'admin/integrations'],
];

export function mayOpenPage(page: string, p: GuideReader): boolean {
  if (p.isSuperAdmin) return true;
  const perm = PAGE_PERMS.find(([re]) => re.test(page));
  if (perm) return permAllows(p.perms, perm[1], 'view');
  const start = PAGE_GATES.find(([re]) => re.test(page))?.[1];
  const gate = GUIDE_GATES.find((g) => g.start === start);
  if (gate) return opens(gate, p);
  return !page.startsWith('/admin');
}
