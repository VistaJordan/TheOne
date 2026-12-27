// 0074 · Admin › Integrations — every connector, each with one switch.
//
// Two halves. The SWITCH, read on the hot path: `integrationOn(key)` is
// synchronous (storageReady and quoApiReady are called inside request
// handlers that never awaited anything for it) and answers from a small
// in-memory copy of `integration_setting`, refreshed in the background every
// 20 s and straight after a change on this instance. A key with no row, or
// a database that has not run 0074 yet, counts as ON — the app behaves as it
// did before the switch existed. On Vercel each warm instance refreshes on
// its own, so a flip reaches every instance within the refresh window; the
// page itself always reads the table.
//
// And the PAGE: `listIntegrations` pairs the switch with `configured` — are
// the credentials / connection there at all — because "on but nothing set
// on the server" and "set up but switched off" are different states an
// administrator needs to tell apart. Nothing here imports the connectors
// (they import this file), so configuration is read from config / env / the
// settings tables directly.

import {
  CLIENT_MESSAGE_INTEGRATION,
  EMAIL_INTAKE_BY_INTEGRATION,
  GOOGLE_USAGE_KINDS,
  INTEGRATIONS,
  INTEGRATIONS_PERM_KEY,
  INTEGRATION_BY_KEY,
  INTEGRATION_KEYS,
  INTEGRATION_OFF,
  emptyGoogleUsage,
  googleUsageSentence,
  type ClientMessageTarget,
  type GoogleUsageKind,
  type IntegrationKey,
  type IntegrationStatus,
  type IntegrationsResponse,
} from '@theone/shared';
import { config } from '../config.js';
import { query } from '../db.js';
import { ApiError, notFound } from '../errors.js';
import { graphConfigured } from '../lib/graphDrive.js';
import { logAdminEvent } from './adminAudit.js';
import { allowFor, requirePerm, type PermissionBearer } from './permissions.js';

// ── The switch ───────────────────────────────────────────────────────────────

const REFRESH_MS = 20_000;
const flags = new Map<string, boolean>();
let loadedAt = 0;
let loading: Promise<void> | null = null;

/** Re-read the table. Never throws: before 0074 (or with the database away)
    the copy is simply left as it was — everything on. */
export async function refreshIntegrations(): Promise<void> {
  try {
    const res = await query<{ key: string; enabled: boolean }>(`SELECT key, enabled FROM integration_setting`);
    flags.clear();
    for (const r of res.rows) flags.set(r.key, r.enabled);
    loadedAt = Date.now();
  } catch (e) {
    loadedAt = Date.now(); // do not hammer a database that cannot answer
    console.warn('[integrations] could not read integration_setting:', (e as Error).message);
  }
}

function kick(): void {
  if (Date.now() - loadedAt <= REFRESH_MS || loading) return;
  loading = refreshIntegrations().finally(() => {
    loading = null;
  });
}

/** What a key reads when nobody has set it (or the table cannot be read):
    on, except connectors marked `default_on: false` (Ecotrak, 0079). */
function defaultOf(key: IntegrationKey): boolean {
  return INTEGRATION_BY_KEY[key]?.default_on ?? true;
}

/** Is the connector switched on? Synchronous; refreshes in the background. */
export function integrationOn(key: IntegrationKey): boolean {
  kick();
  return flags.get(key) ?? defaultOf(key);
}

/** The same question asked of the table itself, right now — for a path that
    is about to contact a client's system (the Ecotrak sync, 0079), where the
    20-second copy is not good enough. A table that cannot be read answers
    the key's default, which for those connectors is OFF. */
export async function integrationOnNow(key: IntegrationKey): Promise<boolean> {
  try {
    const r = await query<{ enabled: boolean }>(`SELECT enabled FROM integration_setting WHERE key = $1`, [key]);
    const on = r.rows[0]?.enabled ?? defaultOf(key);
    flags.set(key, on);
    return on;
  } catch {
    return defaultOf(key);
  }
}

/** 0131 · when the switch last went from off to on, or null (never flipped
    on by hand, or before 0131). Anything a connector would file as a backlog
    starts no earlier than this: an integration starts from when it is on. */
export async function integrationOnSince(key: IntegrationKey): Promise<Date | null> {
  try {
    const r = await query<{ on_since: Date | null }>(`SELECT on_since FROM integration_setting WHERE key = $1`, [key]);
    const v = r.rows[0]?.on_since;
    return v ? new Date(v) : null;
  } catch {
    return null;
  }
}

/** The refusal every gated path raises: a 409 the UI can show as-is. */
export function requireIntegration(key: IntegrationKey): void {
  if (integrationOn(key)) return;
  const name = INTEGRATION_BY_KEY[key]?.name ?? key;
  throw new ApiError('CONFLICT', `${name} is switched off in Admin › Integrations`, { code: INTEGRATION_OFF, integration: key });
}

// ── Configured? ──────────────────────────────────────────────────────────────

interface Configured {
  configured: boolean;
  note: string;
}

function blobToken(): boolean {
  const t = process.env.BLOB_READ_WRITE_TOKEN;
  return Boolean(t && t.trim() !== '');
}

async function ecotrakConfigured(): Promise<Configured> {
  try {
    const r = await query<{ name: string; shadow_mode: boolean; last_synced_at: string | null }>(
      `SELECT name, shadow_mode, last_synced_at FROM cmms_connection WHERE provider = 'ecotrak' AND active = true ORDER BY created_at LIMIT 1`,
    );
    const c = r.rows[0];
    if (!c) return { configured: false, note: 'No active Ecotrak connection on file.' };
    const creds = ['TOKEN_URL', 'BASE_URL', 'CLIENT_ID', 'CLIENT_SECRET'].filter((k) => !process.env[`ECOTRAK_${k}`]?.trim());
    if (creds.length > 0) return { configured: false, note: `Missing ${creds.map((k) => `ECOTRAK_${k}`).join(', ')} on the server.` };
    const synced = c.last_synced_at ? `last sync ${new Date(c.last_synced_at).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'never synced';
    return { configured: true, note: `${c.name} · read only · ${synced}.` };
  } catch {
    return { configured: false, note: 'No Ecotrak connection table yet.' };
  }
}

async function sharepointConfigured(): Promise<Configured> {
  const creds = graphConfigured();
  let site: string | null = null;
  try {
    const r = await query<{ value: { site_url?: string | null } | null }>(`SELECT value FROM sharepoint_setting WHERE key = 'config'`);
    site = r.rows[0]?.value?.site_url ?? null;
  } catch {
    /* table not there yet */
  }
  if (creds && site) return { configured: true, note: `Credentials set · ${site}` };
  const missing = [!creds && 'credentials (SHAREPOINT_TENANT_ID / CLIENT_ID / CLIENT_SECRET)', !site && 'the site URL (Admin › Settings › SharePoint)'].filter(Boolean);
  return { configured: false, note: `Missing ${missing.join(' and ')}.` };
}

async function configuredOf(key: IntegrationKey): Promise<Configured> {
  switch (key) {
    case 'quo': {
      const read = config.quoApiKey !== null;
      const send = Boolean(config.quoApiKey && config.quoFromNumber);
      const hook = config.quoWebhookSecret !== null;
      if (send && hook) return { configured: true, note: `Sending from ${config.quoFromNumber} · reading calls · webhook secret set.` };
      const missing = [
        !read && 'QUO_API_KEY (reading calls, Import transcript › From a Quo call)',
        !send && 'QUO_API_KEY / QUO_FROM_NUMBER (sending)',
        !hook && 'QUO_WEBHOOK_SECRET (events coming back)',
      ].filter(Boolean);
      return { configured: read || hook, note: `Missing ${missing.join(' and ')}.` };
    }
    case 'ecotrak':
      return ecotrakConfigured();
    case 'ecotrak_outbound':
      return { configured: false, note: 'Nothing can be sent to Ecotrak: the sending side is not built. Turned on only at go-live, after a test on Ecotrak\'s test system.' };
    case 'servicechannel':
    case 'corrigo':
      return { configured: false, note: 'No connector built yet. Client messages posted before it is live stay on the work order and are never sent.' };
    case 'sharepoint':
      return sharepointConfigured();
    case 'claude':
      return config.anthropicApiKey
        ? { configured: true, note: 'Key set · the model, daily limit and monthly budget of each AI feature are in Dashboard › AI usage.' }
        : { configured: false, note: 'ANTHROPIC_API_KEY is not set on the server.' };
    case 'mcp':
      return { configured: true, note: 'Who may connect, and what they can read, is set per person in Users.' };
    case 'email':
      return config.mail.provider
        ? { configured: true, note: `${({ gmail: 'Gmail (Google Workspace)', graph: 'Microsoft 365', resend: 'Resend' } as const)[config.mail.provider]} · from ${config.mail.from}.` }
        : { configured: false, note: `No mail provider set: MAIL_PROVIDER=gmail with GMAIL_SERVICE_ACCOUNT_JSON (a Google service account allowed to send as ${config.mail.from}).` };
    case 'email_escalations':
      return config.escalationWebhookSecret
        ? { configured: true, note: 'Webhook secret set · POST /api/webhooks/email-escalation.' }
        : { configured: false, note: 'ESCALATION_WEBHOOK_SECRET is not set, so the webhook answers 403.' };
    case 'blob':
      return blobToken()
        ? { configured: true, note: 'Blob store connected (BLOB_READ_WRITE_TOKEN).' }
        : { configured: false, note: 'No Blob store connected to this environment.' };
    case 'clickup': {
      const token = Boolean(process.env.CLICKUP_API_TOKEN?.trim());
      let list: string | null = null;
      try {
        const r = await query<{ list_id: string | null; list_name: string | null }>(`SELECT list_id, list_name FROM clickup_config WHERE id = 1`);
        list = r.rows[0]?.list_id ? (r.rows[0].list_name ?? r.rows[0].list_id) : null;
      } catch {
        /* before 0078 */
      }
      if (token && list) return { configured: true, note: `Token set · new work orders go to the "${list}" List.` };
      const missing = [!token && 'CLICKUP_API_TOKEN on the server', !list && 'the List (set it up below)'].filter(Boolean);
      return { configured: false, note: `Missing ${missing.join(' and ')}.` };
    }
    case 'clickup_inbound': {
      const token = Boolean(process.env.CLICKUP_API_TOKEN?.trim());
      const day = (d: Date) => new Date(d).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' });
      let hook: string | null = null;
      let auto: string | null = null;
      try {
        const r = await query<{ registered_at: Date }>(`SELECT registered_at FROM clickup_webhook WHERE id = 1`);
        hook = r.rows[0] ? day(r.rows[0].registered_at) : null;
      } catch {
        /* before 0169 */
      }
      try {
        const r = await query<{ created_at: Date }>(`SELECT created_at FROM clickup_automation_hook WHERE id = 1`);
        auto = r.rows[0] ? day(r.rows[0].created_at) : null;
      } catch {
        /* before 0174 */
      }
      if (token && auto) return { configured: true, note: `Automation link made ${auto} · cost changes and Yoda payments come back.` };
      if (token && hook) return { configured: true, note: `Webhook registered ${hook} · cost changes and Yoda payments come back.` };
      const missing = [!token && 'CLICKUP_API_TOKEN on the server', !hook && 'the automation link (below)'].filter(Boolean);
      return { configured: false, note: `Missing ${missing.join(' and ')}.` };
    }
    case 'google_maps': {
      // Read by its literal name, like lib/googleGeocode.ts (which imports
      // nothing from here either way: this file imports no connector).
      const key = Boolean(process.env.GOOGLE_MAPS_API_KEY?.trim());
      if (!key) return { configured: false, note: 'GOOGLE_MAPS_API_KEY is not set on the server.' };
      let month = emptyGoogleUsage();
      try {
        const r = await query<{ kind: string; uses: string }>(
          `SELECT kind, sum(uses)::text AS uses FROM google_usage
            WHERE day >= date_trunc('month', (now() AT TIME ZONE 'America/New_York')::date)::date GROUP BY kind`,
        );
        for (const row of r.rows) {
          if ((GOOGLE_USAGE_KINDS as readonly string[]).includes(row.kind)) month[row.kind as GoogleUsageKind] = Number(row.uses);
        }
      } catch {
        month = emptyGoogleUsage(); // before 0140
      }
      return { configured: true, note: `Key set · ${googleUsageSentence(month)}` };
    }
    // 0171 · Email intake: the OAuth client and the source's mailbox. Imported
    // late: the intake service imports this file.
    case 'email_intake_7eleven':
    case 'email_intake_servicechannel':
    case 'email_intake_openwrench':
    case 'email_intake_trulieve':
    case 'email_intake_corrigo':
    case 'email_intake_seamgo': {
      const { emailIntakeConfigured } = await import('./emailIntake.js');
      return emailIntakeConfigured(EMAIL_INTAKE_BY_INTEGRATION[key]!);
    }
    case 'teams':
    case 'teams_nte_reaction':
    case 'teams_nte_reply':
      return config.entra
        ? { configured: true, note: 'Uses the Microsoft sign-in app and its ChatMessage.Send permission.' }
        : { configured: false, note: 'Microsoft sign-in is not set up on this server.' };
    case 'teams_payments':
      return config.teamsRead
        ? { configured: true, note: 'Reads the one payment group with the app that may read Teams chats.' }
        : { configured: false, note: 'Missing TEAMS_CHECK_TENANT_ID, TEAMS_CHECK_CLIENT_ID or TEAMS_CHECK_CLIENT_SECRET on the server.' };
    case 'entra':
      return config.entra
        ? { configured: true, note: 'Tenant and app registration set · sign-in through Microsoft.' }
        : { configured: false, note: 'No tenant configured: this environment runs the development sign-in bypass.' };
  }
}

// ── The page ─────────────────────────────────────────────────────────────────

interface SettingRow {
  key: string;
  enabled: boolean;
  updated_at: Date | string | null;
  by_id: string | null;
  by_name: string | null;
}

async function rows(): Promise<Map<string, SettingRow>> {
  try {
    const res = await query<SettingRow>(
      `SELECT s.key, s.enabled, s.updated_at, p.id::text AS by_id, p.display_name AS by_name
         FROM integration_setting s LEFT JOIN principal p ON p.id = s.updated_by`,
    );
    return new Map(res.rows.map((r) => [r.key, r]));
  } catch {
    return new Map();
  }
}

type Admin = PermissionBearer & { id: string };

export async function listIntegrations(user: Admin): Promise<IntegrationsResponse> {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'view', 'Admin › Integrations is not available to you');
  const [byKey, configured] = await Promise.all([
    rows(),
    Promise.all(INTEGRATIONS.map(async (d) => [d.key, await configuredOf(d.key)] as const)),
  ]);
  const conf = new Map(configured);
  const items: IntegrationStatus[] = INTEGRATIONS.map((d) => {
    const r = byKey.get(d.key);
    const c = conf.get(d.key) ?? { configured: false, note: '' };
    return {
      ...d,
      enabled: r?.enabled ?? d.default_on ?? true,
      configured: c.configured,
      configured_note: c.note,
      changed_by: r?.by_id && r.by_name ? { id: r.by_id, name: r.by_name } : null,
      changed_at: r?.updated_at ? new Date(r.updated_at).toISOString() : null,
    };
  });
  return { items, can: { edit: allowFor(user)(INTEGRATIONS_PERM_KEY, 'edit') } };
}

export async function setIntegration(key: string, enabled: boolean, user: Admin): Promise<IntegrationsResponse> {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');
  if (!(INTEGRATION_KEYS as readonly string[]).includes(key)) throw notFound('That integration does not exist');
  const def = INTEGRATION_BY_KEY[key as IntegrationKey];
  if (def.locked && !enabled) {
    throw new ApiError('CONFLICT', `${def.name} cannot be switched off from inside the app`, { code: 'INTEGRATION_LOCKED' });
  }
  if (def.locked_off && enabled) {
    throw new ApiError('CONFLICT', `${def.name} cannot be turned on yet. ${def.locked_off}`, { code: 'INTEGRATION_LOCKED' });
  }
  const before = (await rows()).get(key)?.enabled ?? def.default_on ?? true;
  await query(
    `INSERT INTO integration_setting (key, enabled, updated_by, updated_at, on_since)
     VALUES ($1, $2, $3, now(), CASE WHEN $2 THEN now() END)
     ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now(),
       on_since = CASE WHEN EXCLUDED.enabled AND NOT integration_setting.enabled THEN now() ELSE integration_setting.on_since END`,
    [key, enabled, user.id],
  );
  flags.set(key, enabled);
  loadedAt = Date.now();
  // 0131 · an integration starts from the moment it is turned on: a client
  // message still waiting for this system was posted before now and is
  // skipped, never sent. (Imported late: woMessages imports this file.)
  if (enabled) {
    const target = (Object.entries(CLIENT_MESSAGE_INTEGRATION) as [ClientMessageTarget, string][]).find(([, k]) => k === key)?.[0];
    if (target) {
      const { skipQueuedDeliveries } = await import('./woMessages.js');
      await skipQueuedDeliveries(target).catch((e: unknown) => console.warn('[integrations] could not skip queued messages:', e));
    }
  }
  // 0080 · ClickUp back on: what happened while it was off is skipped for
  // good. The stamp is the record; the baseline runs at once (imported late:
  // the connector imports this file), and the runner redoes it if this fails.
  if (key === 'clickup' && enabled && !before) {
    await query(`UPDATE clickup_config SET resumed_at = now(), needs_baseline = true WHERE id = 1`).catch(() => undefined);
    const { clickUpSwitchedOn } = await import('./clickup.js');
    await clickUpSwitchedOn().catch((e: unknown) => console.warn('[clickup] baseline failed; the next run redoes it:', e));
  }
  if (before !== enabled) {
    await logAdminEvent({
      actorId: user.id,
      entity: 'integration',
      entityId: key,
      action: enabled ? 'integration_turned_on' : 'integration_turned_off',
      before: { name: def.name, enabled: before },
      after: { name: def.name, enabled },
    });
  }
  return listIntegrations(user);
}
