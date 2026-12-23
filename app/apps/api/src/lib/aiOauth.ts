// 0258 · The pure half of "Connect OBI" (OAuth 2.1 with PKCE, as the MCP
// authorization spec asks): who is asking, where they may be sent back to, and
// whether the one-time code is theirs. No database, no network.
//
// Client ids hold nothing secret and nothing is stored for them: an app is
// trusted for WHERE it returns to (shared AI_PLATFORMS), which is checked on
// every step. So a registration answers an id that spells its own return
// addresses, and an app that names itself with a published document
// (https://claude.ai/…, https://chatgpt.com/…) is recognised by its host.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AI_CONNECTOR_PATH, AI_PLATFORMS, aiPlatformForReturn, type AiPlatform } from '@theone/shared';

export const AI_SCOPE = 'obi.read';
/** ChatGPT keeps a connection past the first hour only when this is offered. */
const STAY_SCOPE = 'offline_access';
export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
export const newSecret = (): string => randomBytes(32).toString('base64url');

export class OauthError extends Error {
  constructor(
    readonly code: 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'invalid_redirect_uri' | 'invalid_target' | 'unsupported_grant_type' | 'unsupported_response_type',
    message: string,
  ) {
    super(message);
  }
}

const CLIENT_PREFIX = 'obi.';

export function registerClient(redirectUris: unknown): { client_id: string; redirect_uris: string[] } {
  const uris = Array.isArray(redirectUris) ? redirectUris : [];
  if (uris.length === 0 || uris.length > 5 || !uris.every((u): u is string => typeof u === 'string' && u.length <= 300)) {
    throw new OauthError('invalid_redirect_uri', 'One to five redirect_uris are required.');
  }
  if (!uris.every((u) => aiPlatformForReturn(u))) {
    throw new OauthError('invalid_redirect_uri', 'This app is not one OBI connects to.');
  }
  return { client_id: CLIENT_PREFIX + Buffer.from(JSON.stringify(uris)).toString('base64url'), redirect_uris: uris };
}

/** The app behind a client id and a return address, or a refusal. */
export function resolveClient(clientId: string, redirectUri: string): AiPlatform {
  const platform = aiPlatformForReturn(redirectUri);
  if (!platform) throw new OauthError('invalid_client', 'This app is not one OBI connects to.');
  if (clientId.startsWith(CLIENT_PREFIX)) {
    let uris: unknown = null;
    try {
      uris = JSON.parse(Buffer.from(clientId.slice(CLIENT_PREFIX.length), 'base64url').toString('utf8'));
    } catch {
      uris = null;
    }
    if (Array.isArray(uris) && uris.includes(redirectUri)) return platform;
  } else if (URL.canParse(clientId)) {
    const u = new URL(clientId);
    if (u.protocol === 'https:' && AI_PLATFORMS.some((p) => p === platform && p.hosts.includes(u.host))) return platform;
  }
  throw new OauthError('invalid_client', 'The app’s id and its return address do not match.');
}

/** PKCE, S256 only. */
export function verifierMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const a = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function assertResource(resource: string | undefined, origin: string): void {
  if (resource === undefined || resource === '') return;
  if (resource.replace(/\/+$/, '') !== `${origin}${AI_CONNECTOR_PATH}`) {
    throw new OauthError('invalid_target', 'That is not the address of this OBI.');
  }
}

/** The app's return address with the answer on it. `iss` goes on every answer
    (RFC 9207), as the metadata promises. */
export function returnUrl(redirectUri: string, params: Record<string, string | undefined>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

export function serverMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/connect-ai`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    scopes_supported: [AI_SCOPE, STAY_SCOPE],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

export function resourceMetadata(origin: string) {
  return {
    resource: `${origin}${AI_CONNECTOR_PATH}`,
    resource_name: 'OBI',
    authorization_servers: [origin],
    scopes_supported: [AI_SCOPE],
    bearer_methods_supported: ['header'],
  };
}
