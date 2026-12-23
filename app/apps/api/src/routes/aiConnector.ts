// 0258 · The AI connector's doors.
//
// For the apps (no session; registered at the root, public in authGuard):
//   GET  /.well-known/oauth-protected-resource[/api/mcp]
//   GET  /.well-known/oauth-authorization-server[/api/mcp]
//   POST /api/oauth/register     an app introduces itself (nothing is stored)
//   POST /api/oauth/token        code → tokens, refresh → new tokens
//   POST /api/mcp                the connector itself; bearer token
//
// For people (session):
//   GET    /api/ai-access                        my access, my connected apps
//   DELETE /api/ai-access/connections/:cid       disconnect one of mine
//   POST   /api/ai-access/connect/check          what the Allow page shows
//   POST   /api/ai-access/connect                Allow / Cancel → where to go
//   GET    /api/admin/ai-access                  everyone's (super admins)
//   GET|PUT /api/admin/ai-access/:id
//   DELETE /api/admin/ai-access/:id/connections/:cid

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AI_AREAS, AI_CONNECTOR_PATH } from '@theone/shared';
import { badRequest, forbidden, parse } from '../errors.js';
import { AI_SCOPE, OauthError, registerClient, resourceMetadata, serverMetadata } from '../lib/aiOauth.js';
import { handleMcp } from '../lib/mcpProtocol.js';
import {
  aiAccessDetail,
  aiCallerFromToken,
  answerConnect,
  assertMayGrantAi,
  connectorOrigin,
  describeConnect,
  disconnectAi,
  exchangeCode,
  listAiAccess,
  myAiAccess,
  refreshTokens,
  setAiAccess,
} from '../services/aiConnector.js';
import { connectorHost } from '../services/aiConnectorTools.js';
import { unauthorized } from '../services/auth.js';

const text = (max: number) => z.string().min(1).max(max);
const connectSchema = z
  .object({
    response_type: text(40).optional(),
    client_id: text(3000),
    redirect_uri: text(300),
    code_challenge: z.string().max(200).default(''),
    code_challenge_method: text(20).optional(),
    state: z.string().max(3000).optional(),
    resource: z.string().max(300).optional(),
  })
  .strip();

const uuid = z.string().uuid();

function oauthRefusal(reply: FastifyReply, err: unknown) {
  if (!(err instanceof OauthError)) throw err;
  return reply.status(400).header('cache-control', 'no-store').send({ error: err.code, error_description: err.message });
}

/** An unknown app, said on the Allow page like any other refusal. */
async function said<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof OauthError) throw badRequest(err.message, { code: err.code });
    throw err;
  }
}

const sessionOf = (req: FastifyRequest) => {
  if (!req.auth) throw unauthorized();
  return req.auth;
};

/** Reading everyone's access is a super admin's too. */
function mayReadAll(req: FastifyRequest): void {
  if (!sessionOf(req).actingAs.isSuperAdmin) throw forbidden('Only a super admin can see AI access');
}

export default async function aiConnectorRoutes(app: FastifyInstance): Promise<void> {
  // ── Where an app finds out how to sign in ─────────────────────────────────
  for (const suffix of ['', AI_CONNECTOR_PATH]) {
    app.get(`/.well-known/oauth-protected-resource${suffix}`, async () => resourceMetadata(connectorOrigin()));
    app.get(`/.well-known/oauth-authorization-server${suffix}`, async () => serverMetadata(connectorOrigin()));
  }

  app.post('/api/oauth/register', async (req, reply) => {
    try {
      const body = (req.body ?? {}) as { redirect_uris?: unknown };
      return await reply.status(201).send({
        ...registerClient(body.redirect_uris),
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: AI_SCOPE,
      });
    } catch (err) {
      return oauthRefusal(reply, err);
    }
  });

  await app.register(async (scope) => {
    // The token call is a form post by the OAuth rules; only this route takes one.
    scope.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16_384 }, (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    });
    scope.post('/api/oauth/token', async (req, reply) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const field = (k: string): string => {
        const v = b[k];
        if (typeof v !== 'string' || v === '' || v.length > 3000) throw new OauthError('invalid_request', `${k} is required.`);
        return v;
      };
      const resource = typeof b.resource === 'string' ? b.resource : undefined;
      reply.header('cache-control', 'no-store').header('pragma', 'no-cache');
      try {
        if (b.grant_type === 'authorization_code') {
          return await exchangeCode({ code: field('code'), client_id: field('client_id'), redirect_uri: field('redirect_uri'), code_verifier: field('code_verifier'), resource });
        }
        if (b.grant_type === 'refresh_token') {
          return await refreshTokens({ refresh_token: field('refresh_token'), client_id: field('client_id'), resource });
        }
        throw new OauthError('unsupported_grant_type', 'Only authorization_code and refresh_token are supported.');
      } catch (err) {
        return oauthRefusal(reply, err);
      }
    });
  });

  // ── The connector ─────────────────────────────────────────────────────────
  app.post(AI_CONNECTOR_PATH, { bodyLimit: 262_144 }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    // Apps call from their own servers. A web page has no business here.
    const origin = req.headers.origin;
    if (origin && origin !== connectorOrigin()) return reply.status(403).send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Origin not allowed' } });

    const bearer = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? null;
    const caller = await aiCallerFromToken(bearer);
    if (!caller) {
      const where = `${connectorOrigin()}/.well-known/oauth-protected-resource${AI_CONNECTOR_PATH}`;
      return reply
        .status(401)
        .header('www-authenticate', `Bearer ${bearer ? 'error="invalid_token", ' : ''}resource_metadata="${where}", scope="${AI_SCOPE}"`)
        .send({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Connect OBI to continue.' } });
    }
    const v = req.headers['mcp-protocol-version'];
    const out = await handleMcp(req.body, typeof v === 'string' ? v : undefined, connectorHost(app, caller));
    return out.body === undefined ? reply.status(out.status).send() : reply.status(out.status).send(out.body);
  });
  // No stream is offered; the spec's answer for that is 405.
  app.get(AI_CONNECTOR_PATH, async (_req, reply) => reply.status(405).header('allow', 'POST').send());

  // ── People ────────────────────────────────────────────────────────────────
  app.get('/api/ai-access', async (req) => myAiAccess(sessionOf(req).user.id));

  app.delete('/api/ai-access/connections/:cid', async (req) => {
    const { cid } = parse(z.object({ cid: uuid }), req.params);
    const auth = sessionOf(req);
    if (auth.isImpersonating) throw forbidden('You are viewing as someone else. Switch back to yourself first.');
    await disconnectAi(auth.user.id, cid, auth.user.id);
    return { ok: true };
  });

  app.post('/api/ai-access/connect/check', async (req) => said(() => describeConnect(parse(connectSchema, req.body), sessionOf(req))));

  app.post('/api/ai-access/connect', async (req) => {
    const { allow, request } = parse(z.object({ allow: z.boolean(), request: connectSchema }), req.body);
    return { go_to: await said(() => answerConnect(request, allow, sessionOf(req))) };
  });

  app.get('/api/admin/ai-access', async (req) => {
    mayReadAll(req);
    return { items: await listAiAccess() };
  });

  app.get('/api/admin/ai-access/:id', async (req) => {
    mayReadAll(req);
    return aiAccessDetail(parse(z.object({ id: uuid }), req.params).id);
  });

  app.put('/api/admin/ai-access/:id', async (req) => {
    const actorId = assertMayGrantAi(sessionOf(req));
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ enabled: z.boolean(), areas: z.array(z.enum(AI_AREAS)).max(AI_AREAS.length) }).strict(), req.body);
    return setAiAccess(id, body, actorId);
  });

  app.delete('/api/admin/ai-access/:id/connections/:cid', async (req) => {
    const actorId = assertMayGrantAi(sessionOf(req));
    const { id, cid } = parse(z.object({ id: uuid, cid: uuid }), req.params);
    await disconnectAi(id, cid, actorId);
    return aiAccessDetail(id);
  });
}
