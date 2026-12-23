// 0258 · Claude and ChatGPT reading OBI. What must stay true: it only reads,
// it never sees more than the person, areas left off stay closed, and only the
// apps we list can receive a code.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AI_AREAS, AI_DEFAULT_AREAS, aiPlatformForReturn, aiUndecidedSections, withoutClosedAreas, narrowPermsForAi, normalizeAiAreas, permAllows } from '@theone/shared';
import { OauthError, assertResource, registerClient, resolveClient, returnUrl, serverMetadata, verifierMatches } from '../apps/api/src/lib/aiOauth';
import { handleMcp, type McpHost } from '../apps/api/src/lib/mcpProtocol';
import { AI_INTERNAL_HEADER, parkedIdentity, withParkedIdentity } from '../apps/api/src/lib/aiInternal';
import { AI_PART_AREA, AI_RESOURCE_AREA, AI_WITHHELD, moment, searchedFields, toolsFor } from '../apps/api/src/services/aiConnectorTools';
import { RESOURCES, WO_PARTS, planLookup } from '../apps/api/src/lib/assistantTools';
import type { AuthContext } from '../apps/api/src/services/auth';

const src = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as OauthError).code;
  }
  return null;
};

describe('what a connected app may read', () => {
  const none = { role: {}, overrides: {} };
  const see = (p: ReturnType<typeof narrowPermsForAi>, k: string, a: 'view' | 'edit' = 'view') => permAllows(p, k, a, false);

  it('a super admin with the defaults: work orders and dashboards, no money, never the console', () => {
    const p = narrowPermsForAi(none, true, AI_DEFAULT_AREAS);
    for (const k of ['work_orders', 'dashboard']) expect(see(p, k), k).toBe(true);
    for (const k of ['quotes', 'payments', 'invoicing', 'vendors', 'clients', 'prices', 'approvals', 'admin/users', 'assistant', 'work_orders/comments', 'work_orders/fields/finances/fields.34. Cost']) {
      expect(see(p, k), k).toBe(false);
    }
  });

  it('nobody may change anything, even with every area', () => {
    const p = narrowPermsForAi(none, true, AI_AREAS);
    for (const k of ['work_orders', 'quotes', 'payments', 'clients']) {
      expect(see(p, k)).toBe(true);
      expect(see(p, k, 'edit')).toBe(false);
    }
  });

  it('an area never opens what the role closes, and a deep grant does not survive a closed area', () => {
    const own = { role: { work_orders: { view: true }, payments: { view: false } }, overrides: { 'approvals/payments': { view: true } } };
    expect(see(narrowPermsForAi(own, false, AI_AREAS), 'payments')).toBe(false);
    expect(see(narrowPermsForAi(own, false, ['work_orders']), 'approvals/payments')).toBe(false);
    expect(own.overrides['approvals/payments'].view).toBe(true); // the person's own tree is not touched
  });

  it('unknown areas are dropped', () => {
    expect(normalizeAiAreas(['money', 'admin', 'money'])).toEqual(['money']);
    expect(normalizeAiAreas(null)).toEqual([]);
  });
});

describe('when OBI grows', () => {
  it('a new section of OBI is decided on: give it an area, or close it, in shared/aiConnector.ts', () => {
    expect(aiUndecidedSections()).toEqual([]);
  });
  it('a new look-up is decided on: give it an area, or withhold it with the reason, in services/aiConnectorTools.ts', () => {
    const undecided = [...Object.keys(RESOURCES).filter((r) => !AI_RESOURCE_AREA[r]), ...Object.keys(WO_PARTS).filter((p) => !AI_PART_AREA[p])].filter((k) => !AI_WITHHELD[k]);
    expect(undecided).toEqual([]);
  });
});

describe('a figure that belongs to another area', () => {
  const quote = { grand_total: 10, total_cost: 5, profit: 5, margin_pct: 50, wo_paid: 1, wo_nte: 9, labor_rate: { tech_rate: 1 }, sections: [{ cost: 2, amount: 3 }] };
  it('leaves with the area', () => {
    expect(withoutClosedAreas(quote, ['quotes'])).toEqual({ grand_total: 10, wo_nte: 9, sections: [{ amount: 3 }] });
    expect(withoutClosedAreas(quote, AI_AREAS)).toEqual(quote);
  });
  it('money decisions go whole, since their titles name the figures', () => {
    expect(withoutClosedAreas({ items: [{ type: 'nte_override', title: 'Cost $9' }, { type: 'status_change' }] }, ['approvals'])).toEqual({ items: [{ type: 'status_change' }] });
  });
});

describe('the tools', () => {
  it('a path step cannot climb out of its route', () => {
    for (const wo of ['..', '.', ' .. ']) expect(() => planLookup('get_work_order', { wo, parts: ['payments'] })).toThrow();
    expect(planLookup('get_work_order', { wo: '../quotes' }).requests[0].url).toBe('/work-orders/..%2Fquotes');
  });
  it('reads a moment as a date or as a change', () => {
    expect(moment('fields.Due Date')).toEqual({ kind: 'date', field: 'fields.Due Date' });
    expect(moment('changed:status=On Site (Job)')).toEqual({ kind: 'event', field: 'status', value: 'On Site (Job)' });
  });
  it('offers only what the areas cover', () => {
    const names = (areas: typeof AI_DEFAULT_AREAS) => toolsFor({ areas }, ['work_orders']).map((t) => t.name);
    expect(names(['quotes'])).toEqual(['obi_guide', 'lookup']);
    expect(names(['work_orders'])).toEqual(['obi_guide', 'search_work_orders', 'get_work_order', 'lookup']);
    expect(names(AI_DEFAULT_AREAS)).toContain('measure');
    const lookup = JSON.stringify(toolsFor({ areas: ['quotes'] }, []).find((t) => t.name === 'lookup'));
    expect(lookup).toContain('quotes');
    expect(lookup).not.toMatch(/payments|vendor_bills|admin_users/);
  });

  it('every row it offers exists, and the console and the pages that write as they open are not among them', () => {
    for (const r of Object.keys(AI_RESOURCE_AREA)) expect(RESOURCES, r).toHaveProperty(r);
    for (const p of Object.keys(AI_PART_AREA)) expect(WO_PARTS, p).toHaveProperty(p);
    for (const r of Object.keys(AI_RESOURCE_AREA)) expect(RESOURCES[r].path).not.toMatch(/^\/(admin|planned-maintenance|pulse|obligations|assistant)/);
  });
});

describe('a hidden figure stays hidden', () => {
  it('a search is judged by every field it filters, groups or sorts by', () => {
    const input = { filters: { match: 'all', rules: [{ field: 'client', op: 'eq', value: 'x' }, { field: 'fields.34. Cost', op: 'gt', value: 1 }] }, group_by: 'margin_pct', sort: { field: 'nte', dir: 'asc' } };
    expect(planLookup('search_work_orders', input).input).toEqual(input);
    expect(searchedFields(planLookup('search_work_orders', input).input)).toEqual(['client', 'fields.34. Cost', 'margin_pct', 'nte']);
    expect(src('apps', 'api', 'src', 'services', 'aiConnectorTools.ts')).toContain('searchedFields(plan.input).filter((f) => !canViewField(');
  });
});

describe('it only reads', () => {
  it('fetches with GET alone, and the guard and the database refuse anything else', () => {
    const tools = src('apps', 'api', 'src', 'services', 'aiConnectorTools.ts');
    expect(tools.match(/method: '[A-Z]+'/g)).toEqual(["method: 'GET'"]);
    expect(tools).toContain('runReadOnly(() => previewWidget(');
    const guard = src('apps', 'api', 'src', 'plugins', 'authGuard.ts');
    expect(guard).toMatch(/if \(parked\) \{\n\s+if \(req\.method !== 'GET'\) throw/);
    expect(guard).toContain('if (auth?.readOnly) return runReadOnly(');
    expect(src('packages', 'db', 'src', 'client.ts')).toMatch(/BEGIN_READ_ONLY = "BEGIN READ ONLY; SET LOCAL statement_timeout[\s\S]*isReadOnly\(\) \? BEGIN_READ_ONLY : 'BEGIN'/);
  });

  it('the inside identity lasts one look-up and cannot be guessed', async () => {
    let header = '';
    await withParkedIdentity({ isImpersonating: false } as AuthContext, async (h) => {
      header = h[AI_INTERNAL_HEADER];
      expect(parkedIdentity(header)?.readOnly).toBe(true);
      expect(parkedIdentity('x')).toBeNull();
    });
    expect(header.length).toBeGreaterThan(30);
    expect(parkedIdentity(header)).toBeNull();
  });
});

describe('connecting', () => {
  it('only the listed apps, at their exact addresses', () => {
    expect(aiPlatformForReturn(CLAUDE)?.key).toBe('claude');
    expect(aiPlatformForReturn('https://chatgpt.com/connector/oauth/abc-1')?.key).toBe('chatgpt');
    for (const bad of [`${CLAUDE}?x=1`, 'https://claude.ai.evil.example/api/mcp/auth_callback', 'https://chatgpt.com/connector/oauth/a/../../x', 'http://claude.ai/api/mcp/auth_callback']) {
      expect(aiPlatformForReturn(bad), bad).toBeNull();
    }
    expect(code(() => registerClient(['https://evil.example/cb']))).toBe('invalid_redirect_uri');
  });

  it('a client id works only with the address it was made for', () => {
    const { client_id } = registerClient([CLAUDE]);
    expect(resolveClient(client_id, CLAUDE).key).toBe('claude');
    expect(code(() => resolveClient(client_id, 'https://chatgpt.com/connector_platform_oauth_redirect'))).not.toBeNull();
    expect(code(() => resolveClient('made-up', CLAUDE))).not.toBeNull();
  });

  it('PKCE, the resource and the way back', () => {
    const v = 'a'.repeat(50);
    const c = createHash('sha256').update(v).digest('base64url');
    expect(verifierMatches(v, c)).toBe(true);
    expect(verifierMatches(`${v}b`, c)).toBe(false);
    expect(() => assertResource('https://obi.example/api/mcp', 'https://obi.example')).not.toThrow();
    expect(code(() => assertResource('https://other.example/api/mcp', 'https://obi.example'))).toBe('invalid_target');
    expect(returnUrl(CLAUDE, { code: 'c', state: 's&x', iss: undefined })).toBe(`${CLAUDE}?code=c&state=s%26x`);
    expect(serverMetadata('https://obi.example').code_challenge_methods_supported).toEqual(['S256']);
  });
});

describe('the protocol', () => {
  const host: McpHost = {
    serverInfo: { name: 'obi', title: 'OBI', version: '1' },
    instructions: 'x',
    tools: [{ name: 't', title: 'T', description: 'd', inputSchema: { type: 'object', properties: {} } }],
    call: async () => ({ text: 'hi', ok: true }),
  };
  const say = (method: string, params: unknown = {}, id: number | undefined = 1) => handleMcp({ jsonrpc: '2.0', id, method, params }, undefined, host);

  it('starts, lists read-only tools and answers a call', async () => {
    const init = await say('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } });
    expect(JSON.stringify(init.body)).toContain('"protocolVersion":"2025-06-18"');
    expect(JSON.stringify((await say('tools/list')).body)).toContain('"readOnlyHint":true');
    expect(JSON.stringify((await say('tools/call', { name: 't', arguments: {} })).body)).toContain('"text":"hi"');
  });

  it('refuses an unknown tool and takes a notification without an answer', async () => {
    expect(JSON.stringify((await say('tools/call', { name: 'delete_everything' })).body)).toMatch(/error/i);
    const n = await handleMcp({ jsonrpc: '2.0', method: 'notifications/initialized' }, undefined, host);
    expect([n.status, n.body]).toEqual([202, undefined]);
  });
});

describe('how long a connection lasts', () => {
  it('ends 30 days after it was allowed, however much it is used', () => {
    const svc = src('apps', 'api', 'src', 'services', 'aiConnector.ts');
    expect(svc).toContain('const CONNECTION_DAYS = 30;');
    expect(svc).toContain("c.created_at > now() - interval '${CONNECTION_DAYS} days'");
  });
});

describe('on Vercel', () => {
  // ":path*" after "oauth-" answered 502 for every address with a further "/",
  // which is the one an AI app asks for first.
  it('sends every sign-in document to the API, the longer addresses too', () => {
    const { rewrites } = JSON.parse(src('vercel.json')) as { rewrites: { source: string; destination: string }[] };
    const first = (path: string) => rewrites.find((r) => new RegExp(`^${r.source.replace('/:path*', '(?:/.*)?')}$`).test(path))?.destination;
    for (const doc of ['oauth-protected-resource', 'oauth-authorization-server'])
      for (const tail of ['', '/api/mcp']) expect(first(`/.well-known/${doc}${tail}`)).toBe('/api');
    expect(first('/work-orders')).toBe('/index.html');
  });
});
