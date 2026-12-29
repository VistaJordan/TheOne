// 0258 · The AI connector (MCP): Claude, ChatGPT and other AI apps read OBI as
// the person who connected them. READ ONLY, for everyone, always.
//
// Two decisions, both made per person in Admin › Users by a super admin:
//   who may connect    — off for everyone until switched on
//   what it may read   — the areas below
// An area only NARROWS: the person's own role, scope, entities and hidden
// fields still decide first (`narrowPermsForAi` works on their permission
// tree, so every page and every field answers as it would on screen, less the
// areas left off). Pure; used by the API and the screens.

import type { PermissionSet, PermMap } from './permissions';
import {
  APPROVALS_SCOPE_PERM_KEY,
  WO_SCOPE_PERM_KEY,
  buildPermissionTree,
  fieldPermKey,
  fieldSectionPermKey,
  tabPermKey,
} from './permissions';
import { MARGIN_PCT_KEY, moneyHiddenPermKeys } from './access';

export const AI_AREAS = [
  'work_orders',
  'dashboards',
  'quotes',
  'money',
  'approvals',
  'messages',
  'vendors',
  'clients',
  'prices',
] as const;
export type AiArea = (typeof AI_AREAS)[number];

export const AI_AREA_LABELS: Record<AiArea, { label: string; about: string }> = {
  work_orders: { label: 'Work orders', about: 'The list, each work order’s fields, visits, and names of its files' },
  dashboards: { label: 'Dashboards', about: 'Dashboards open in OBI, and totals and trends worked out on request' },
  quotes: { label: 'Quotes', about: 'Quotes with their lines and totals' },
  money: { label: 'Costs, payments and invoices', about: 'Cost, profit and margin, payment requests, invoices, vendor bills and purchasing' },
  approvals: { label: 'Approvals', about: 'What is waiting for a decision, and what was decided' },
  messages: { label: 'Messages and calls', about: 'Team and client messages, updates, and call transcripts. People do write prices in them' },
  vendors: { label: 'Vendors and technicians', about: 'Vendor and technician records, with phone numbers and paperwork status' },
  clients: { label: 'Clients, sites and assets', about: 'Client, store and equipment records' },
  prices: { label: 'Prices and contracts', about: 'The price list and client rate cards' },
};

/** What is ticked when access is first turned on. The rest is a choice. */
export const AI_DEFAULT_AREAS: AiArea[] = ['work_orders', 'dashboards'];

export function normalizeAiAreas(raw: unknown): AiArea[] {
  const set = new Set(Array.isArray(raw) ? raw : []);
  return AI_AREAS.filter((a) => set.has(a));
}

/** Permission paths an area that is OFF closes. */
const AREA_PATHS: Record<AiArea, string[]> = {
  // Nothing: the scope that dashboards count with hangs off `work_orders`, so
  // the work-order look-ups themselves are withheld instead.
  work_orders: [],
  dashboards: ['dashboard'],
  quotes: ['quotes', 'approvals/quotes', tabPermKey('quotes')],
  money: [
    'payments',
    'invoicing',
    'purchasing',
    'approvals/payments',
    'approvals/money',
    'approvals/nte',
    'approvals/purchases',
    fieldSectionPermKey('finances'),
    fieldSectionPermKey('payments'),
    fieldSectionPermKey('invoicing'),
    fieldSectionPermKey('ar'),
    ...moneyHiddenPermKeys(),
    fieldPermKey(MARGIN_PCT_KEY),
    tabPermKey('money'),
    tabPermKey('payables'),
    tabPermKey('costs'),
  ],
  approvals: ['approvals'],
  messages: ['work_orders/comments', 'work_orders/calls', tabPermKey('messages')],
  vendors: ['vendors', 'vendor_map'],
  clients: ['clients', 'sites', 'assets'],
  prices: ['contracts', 'prices', 'approvals/rates'],
};

/** Never read through the connector, whoever is asking. The last two raise or
    hold work of their own and nobody has asked for them. */
export const AI_ALWAYS_CLOSED = ['admin', 'assistant', 'intake', 'client_updates', 'client_alerts', 'planned_maintenance', 'maintenance'];

/** The sections somebody has decided on: an area opens them, or they stay shut. */
const DECIDED = new Set(['work_orders', ...AI_ALWAYS_CLOSED, ...Object.values(AREA_PATHS).flat()]);

/** Sections of OBI nobody has decided on yet (one added since). They are closed
    to every connected app, and a test names them until they get an area. */
export function aiUndecidedSections(): string[] {
  return buildPermissionTree([]).map((n) => n.key).filter((k) => !DECIDED.has(k));
}

function close(set: { role: PermMap; overrides: PermMap }, path: string): void {
  for (const map of [set.role, set.overrides]) {
    // A deeper grant beats a shallower refusal, so the deeper ones go too.
    for (const k of Object.keys(map)) if (k === path || k.startsWith(`${path}/`)) delete map[k];
  }
  set.overrides[path] = { view: false, create: false, edit: false, delete: false, approve: false };
}

/**
 * The permission tree a connected app reads with: the person's own, with the
 * areas left off closed. A super admin holds everything without a tree, so
 * theirs is written out (view only) — the caller then drops the super-admin
 * flag, or the closed areas would open again.
 */
export function narrowPermsForAi(own: PermissionSet, superAdmin: boolean, areas: readonly AiArea[]): PermissionSet {
  const out: { role: PermMap; overrides: PermMap } = superAdmin
    ? {
        role: {
          ...Object.fromEntries(buildPermissionTree([]).map((n) => [n.key, { view: true }])),
          [WO_SCOPE_PERM_KEY]: { view: true },
          [APPROVALS_SCOPE_PERM_KEY]: { view: true },
        },
        overrides: {},
      }
    : { role: { ...own.role }, overrides: { ...own.overrides } };
  for (const p of [...AI_ALWAYS_CLOSED, ...aiUndecidedSections()]) close(out, p);
  for (const a of AI_AREAS) if (!areas.includes(a)) for (const p of AREA_PATHS[a]) close(out, p);
  return out;
}

// ── Which apps may connect ───────────────────────────────────────────────────
// An app is recognised by where it takes the person back to after "Allow":
// those addresses belong to the app's maker, so nothing else can receive the
// code. An app not listed cannot connect; adding one is a row here.

export interface AiPlatform {
  key: string;
  name: string;
  /** Exact return addresses, or a pattern for one with an id in it. */
  returns: (string | RegExp)[];
  /** Hosts whose published client document may name the app. */
  hosts: string[];
}

export const AI_PLATFORMS: AiPlatform[] = [
  {
    key: 'claude',
    name: 'Claude',
    returns: ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'],
    hosts: ['claude.ai', 'claude.com'],
  },
  {
    key: 'chatgpt',
    name: 'ChatGPT',
    returns: ['https://chatgpt.com/connector_platform_oauth_redirect', /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,120}$/],
    hosts: ['chatgpt.com'],
  },
];

// Some answers carry a figure that belongs to another area: a quote knows our
// cost and profit, an approval what was paid. The page may show them to the
// person; the app gets them only with that area ticked.
const AREA_KEYS: Partial<Record<AiArea, RegExp>> = {
  money: /(^|_)(costs?|paid|profit|margin|invoiced|invoices?|bills?|payments?)(_|$)/i,
  quotes: /^quote(_|$)|^grand_total$/i,
  prices: /(^|_)(tech|helper|trip|afterhours|holiday)_rate(_|$)|^labor_rate$/i,
};
/** Decisions that are about money from end to end, their titles included. */
const MONEY_DECISIONS = new Set(['nte_override', 'over_quote', 'bill_over_owed']);

export function withoutClosedAreas(value: unknown, areas: readonly AiArea[]): unknown {
  const shut = (Object.keys(AREA_KEYS) as AiArea[]).filter((a) => !areas.includes(a)).map((a) => AREA_KEYS[a]!);
  if (shut.length === 0) return value;
  const noMoney = !areas.includes('money');
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      return v.filter((x) => !(noMoney && MONEY_DECISIONS.has((x as { type?: string } | null)?.type ?? ''))).map(walk);
    }
    if (typeof v !== 'object' || v === null) return v;
    return Object.fromEntries(Object.entries(v).filter(([k]) => !shut.some((re) => re.test(k))).map(([k, x]) => [k, walk(x)]));
  };
  return walk(value);
}

export function aiPlatformForReturn(uri: string): AiPlatform | null {
  return AI_PLATFORMS.find((p) => p.returns.some((r) => (typeof r === 'string' ? r === uri : r.test(uri)))) ?? null;
}

export function aiPlatformName(key: string): string {
  return AI_PLATFORMS.find((p) => p.key === key)?.name ?? key;
}

/** The connector's address, under the site it runs on. */
export const AI_CONNECTOR_PATH = '/api/mcp';

// ── What the screens read ────────────────────────────────────────────────────

export interface AiConnectionInfo {
  id: string;
  platform: string;
  platform_name: string;
  connected_at: string;
  last_used_at: string | null;
}

export interface AiUseInfo {
  at: string;
  summary: string;
  ok: boolean;
}

/** Admin › Users: one person's row. */
export interface AiAccessSummary {
  principal_id: string;
  enabled: boolean;
  areas: AiArea[];
  connections: number;
}

export interface AiAccessDetail extends Omit<AiAccessSummary, 'connections'> {
  connections: AiConnectionInfo[];
  used_today: number;
  daily_limit: number;
  recent: AiUseInfo[];
}

/** The signed-in person's own, in Settings. */
export interface AiAccessMine extends AiAccessDetail {
  /** The Admin › Integrations switch. */
  switched_on: boolean;
  address: string;
}

/** What the "Allow" page needs to know about the app asking. */
export interface AiConnectRequest {
  platform_name: string;
  return_host: string;
  person: string;
  areas: AiArea[];
  /** Why this person cannot allow it, or null. */
  refused: string | null;
}
