// 0275 · Reading ONE Teams group chat, with the app's own permission
// (Chat.Read.All on the "VR payments" registration, TEAMS_CHECK_* on the
// server). That permission reaches every chat in the company, so this file
// only ever builds one address: the messages of the chat it is handed, which
// is the payment group on file. Read only: the one POST is the sign-in.

import { config } from '../config.js';

const TIMEOUT_MS = 10_000;
/** 50 a page: about two months of the group. */
const MAX_PAGES = 60;

export class TeamsReadError extends Error {}

export interface TeamsChatMessage {
  id: string;
  createdDateTime: string;
  lastModifiedDateTime: string;
  deletedDateTime: string | null;
  from: { user?: { id?: string; displayName?: string | null } | null } | null;
  body: { content?: string | null } | null;
  reactions?: { reactionType: string; createdDateTime: string; user?: { user?: { id?: string } | null } | null }[] | null;
}

let token: { value: string; until: number } | null = null;

async function call(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new TeamsReadError('Microsoft did not answer in time');
  }
}

async function accessToken(): Promise<string> {
  const app = config.teamsRead;
  if (!app) throw new TeamsReadError('The Teams reading credentials are not on this server');
  if (token && token.until > Date.now()) return token.value;
  const res = await call(`https://login.microsoftonline.com/${app.tenantId}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: app.clientId,
      client_secret: app.clientSecret,
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials',
    }),
  });
  const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !j.access_token) throw new TeamsReadError(`Microsoft refused the sign-in (${j.error ?? res.status})`);
  token = { value: j.access_token, until: Date.now() + ((j.expires_in ?? 3600) - 300) * 1000 };
  return token.value;
}

/** Every message of the chat created, edited, reacted to or deleted since. */
export async function chatChangesSince(chatId: string, since: Date): Promise<TeamsChatMessage[]> {
  const root = `https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(chatId)}/messages`;
  let url: string | undefined = `${root}?$top=50&$orderby=lastModifiedDateTime desc&$filter=lastModifiedDateTime gt ${since.toISOString()}`;
  const out: TeamsChatMessage[] = [];
  for (let page = 0; url; page++) {
    if (page >= MAX_PAGES) throw new TeamsReadError('Too many messages to read at once');
    const res: Response = await call(url, { headers: { authorization: `Bearer ${await accessToken()}` } });
    if (!res.ok) {
      if (res.status === 401) token = null;
      const j = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
      throw new TeamsReadError(`Teams did not let OBI read the group (${j.error?.code ?? res.status})`);
    }
    const j = (await res.json()) as { value?: TeamsChatMessage[]; '@odata.nextLink'?: string };
    out.push(...(j.value ?? []));
    const next: string | undefined = j['@odata.nextLink'];
    // The token goes nowhere but Microsoft Graph.
    url = next?.startsWith('https://graph.microsoft.com/') ? next : undefined;
  }
  return out;
}
