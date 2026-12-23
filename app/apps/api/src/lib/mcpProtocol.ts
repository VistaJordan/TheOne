// 0258 · The Model Context Protocol over Streamable HTTP: one JSON-RPC message
// in, one JSON answer out, no session kept. Pure: the tools are handed in.
//
// Both generations are spoken on the one address, because the apps are at
// different ones: up to 2025-11-25 a client opens with `initialize`; from
// 2026-07-28 every request carries its version in `_meta` and may ask
// `server/discover`. Hand-written rather than the SDK: OBI only has tools, and
// the SDK brings its own web server and a second zod.

export const MCP_MODERN = ['2026-07-28'];
export const MCP_LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion';
const SERVER_KEY = 'io.modelcontextprotocol/serverInfo';

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpHost {
  serverInfo: { name: string; title: string; version: string };
  instructions: string;
  tools: McpTool[];
  call(name: string, args: unknown): Promise<{ text: string; ok: boolean }>;
}

export interface McpReply {
  status: number;
  body?: unknown;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (status: number, id: unknown, code: number, message: string, data?: unknown): McpReply => ({
  status,
  body: { jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } },
});

export async function handleMcp(message: unknown, headerVersion: string | undefined, host: McpHost): Promise<McpReply> {
  if (!isRec(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return fail(400, null, -32600, 'One JSON-RPC 2.0 message is expected.');
  }
  const { method, id } = message;
  // A notification (or anything with no id) is taken and not answered.
  if (id === undefined) return { status: 202 };
  if (typeof id !== 'string' && typeof id !== 'number') return fail(400, null, -32600, 'The request id must be a string or a number.');
  const params = isRec(message.params) ? message.params : {};
  const meta = isRec(params._meta) ? params._meta : {};
  const asked = meta[VERSION_KEY];
  const modern = asked !== undefined;

  if (modern) {
    if (headerVersion !== undefined && headerVersion !== asked) {
      return fail(400, id, -32020, 'The MCP-Protocol-Version header and the message name different versions.');
    }
    if (typeof asked !== 'string' || !MCP_MODERN.includes(asked)) {
      return fail(400, id, -32022, 'Unsupported protocol version', { supported: [...MCP_MODERN, ...MCP_LEGACY], requested: asked });
    }
  }
  const ok = (result: Rec): McpReply => ({
    status: 200,
    body: {
      jsonrpc: '2.0',
      id,
      result: modern ? { resultType: 'complete', ...result, _meta: { [SERVER_KEY]: host.serverInfo } } : result,
    },
  });
  // What a person may use can change at any time, so nothing is cached for long
  // and never for anybody else.
  const cache = modern ? { ttlMs: 60_000, cacheScope: 'private' } : {};

  switch (method) {
    case 'initialize': {
      const want = params.protocolVersion;
      return ok({
        protocolVersion: typeof want === 'string' && MCP_LEGACY.includes(want) ? want : MCP_LEGACY[0],
        capabilities: { tools: {} },
        serverInfo: host.serverInfo,
        instructions: host.instructions,
      });
    }
    case 'server/discover':
      return ok({ supportedVersions: MCP_MODERN, capabilities: { tools: {} }, instructions: host.instructions, ...cache });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({
        tools: host.tools.map((t) => ({
          ...t,
          annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        })),
        ...cache,
      });
    case 'tools/call': {
      const name = params.name;
      if (typeof name !== 'string' || !host.tools.some((t) => t.name === name)) return fail(modern ? 400 : 200, id, -32602, `There is no tool called ${String(name)}.`);
      const r = await host.call(name, params.arguments ?? {});
      return ok({ content: [{ type: 'text', text: r.text }], isError: !r.ok });
    }
    default:
      return fail(modern ? 404 : 200, id, -32601, `Method not found: ${method}`);
  }
}
