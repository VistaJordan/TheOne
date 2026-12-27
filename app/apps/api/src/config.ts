// Runtime configuration — the ONE place that reads process.env.
//
// Two mutually exclusive modes, decided here at boot so no request handler ever
// has to ask "is auth real right now?":
//
//   entra   — Microsoft Entra ID sign-in. Requires tenant/client/secret.
//   bypass  — AUTH_DEV_BYPASS=true. Pick a seeded principal, no Microsoft.
//             Local development only, and this module REFUSES TO BOOT if it is
//             ever combined with NODE_ENV=production. The whole point of a
//             bypass is that it cannot survive the trip to a server.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gmailCredentialsFromEnv, type GmailCredentials } from './lib/gmail.js';

// Node 24 built-in; loads app/.env into process.env if the file exists. Values
// already in the real environment win, so a deployed process is never
// overridden by a stray committed file.
//
// The URL construction sits INSIDE the try: in the bundled Vercel lambda,
// `import.meta.url` is undefined (CJS output) and `new URL` throws — and a
// lambda has no .env file to load anyway.
//
// Not under vitest (W6-4): there the environment is tests/setup.ts, never a
// developer's .env — CI has none, and a test must not depend on one.
if (!process.env.VITEST) {
  try {
    process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));
  } catch {
    /* no .env — expected in production, and in a fresh clone before setup */
  }
}

function str(key: string): string | undefined {
  const v = process.env[key];
  return v === undefined || v.trim() === '' ? undefined : v.trim();
}

function bool(key: string): boolean {
  return (str(key) ?? '').toLowerCase() === 'true';
}

/** W4-11: a credential that must never sit beside the password-less demo
    sign-in — whatever lets this process reach something real (a key we
    present to an outside system) or lets a real outside system feed it (the
    webhook secrets Quo and the email tool present). Not CRON_SECRET: it
    authenticates Vercel's cron TO US, reaches nothing outside The One, and
    is named with its reason in the PUBLIC_OR_INTERNAL allowlist of
    tests/config-guards.test.ts, whose drift test fails when config.ts (or
    any file under apps/api/src) reads a *_SECRET / *_KEY / *_TOKEN / *_JSON
    / *_PASSWORD name that is in neither list. */
export const DEMO_MODE_SECRET_VARS = [
  'ENTRA_CLIENT_SECRET',
  'ECOTRAK_CLIENT_SECRET',
  'CLICKUP_API_TOKEN',
  'QUO_API_KEY',
  'ANTHROPIC_API_KEY',
  'BLOB_READ_WRITE_TOKEN',
  'GMAIL_SERVICE_ACCOUNT_JSON',
  'GMAIL_PRIVATE_KEY',
  'RESEND_API_KEY',
  'MAIL_GRAPH_CLIENT_SECRET',
  'SHAREPOINT_CLIENT_SECRET',
  'ESCALATION_WEBHOOK_SECRET',
  'QUO_WEBHOOK_SECRET',
  // The RapidAPI key services/salesTax.ts presents for a ZIP → rate lookup.
  'SALES_TAX_API_KEY',
  // The Google geocoder key services/addressGeo.ts presents (0132).
  'GOOGLE_MAPS_API_KEY',
  // The Google sign-in client secret auth/google.ts presents (2026-11-30).
  'GOOGLE_AUTH_CLIENT_SECRET',
  // 0171 · the Google OAuth client the email intake's Connect mailbox uses;
  // it also derives the key the stored mailbox tokens are encrypted with.
  'GMAIL_OAUTH_CLIENT_SECRET',
  // 0267 · reads the escalation bot's follow-ups (services/reportFollowUps.ts).
  'FOLLOW_UPS_EXPORT_SECRET',
  // 0275 · the app that reads the Teams payment group (lib/teamsRead.ts).
  'TEAMS_CHECK_CLIENT_SECRET',
] as const;

/** The first real credential set while DEMO_MODE is on, or null. Pure — it
    reads the snapshot it is handed (same "set" rule as str()), so a test
    needs no environment. */
export function demoModeConflict(env: Record<string, string | undefined>): string | null {
  if ((env.DEMO_MODE ?? '').trim().toLowerCase() !== 'true') return null;
  for (const name of DEMO_MODE_SECRET_VARS) {
    const v = env[name];
    if (v !== undefined && v.trim() !== '') return name;
  }
  return null;
}

/** UAT follow-up T1 — the test sign-in accounts (services/testAccounts.ts).
    On only with TEST_ACCOUNTS_ENABLED=true AND a non-blank
    TEST_ACCOUNTS_PASSWORD: the password lives in the environment, never in
    the repo, so an enabled switch with no password is still off. Admin is
    left out unless TEST_ACCOUNTS_INCLUDE_ADMIN=true. Independent of
    DEMO_MODE on purpose (the demo already signs anyone in without a
    password). Pure — reads the snapshot it is handed. */
export function testAccountsFromEnv(env: Record<string, string | undefined>): TestAccountsConfig | null {
  const on = (env.TEST_ACCOUNTS_ENABLED ?? '').trim().toLowerCase() === 'true';
  const password = (env.TEST_ACCOUNTS_PASSWORD ?? '').trim();
  if (!on || password === '') return null;
  return { password, includeAdmin: (env.TEST_ACCOUNTS_INCLUDE_ADMIN ?? '').trim().toLowerCase() === 'true' };
}

export interface TestAccountsConfig {
  password: string;
  includeAdmin: boolean;
}

const NODE_ENV = str('NODE_ENV') ?? 'development';
const IS_PRODUCTION = NODE_ENV === 'production';

export interface EntraConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  /** Must match an Entra "Web" redirect URI exactly, including the path. */
  redirectUri: string;
}

/** Sign in with Google (Elise, 2026-11-30) — on beside Microsoft, never
    instead of it, when GOOGLE_AUTH_CLIENT_ID and _SECRET are both set. */
export interface GoogleAuthConfig {
  clientId: string;
  clientSecret: string;
  /** Must match an "Authorized redirect URI" of the Google OAuth client exactly. */
  redirectUri: string;
  /** Workspace domains whose verified accounts may sign in (hd + email). */
  allowedDomains: string[];
}

export interface Config {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  host: string;
  /** Where the browser lives — used to bounce back after the Entra round trip. */
  webOrigin: string;
  /** The address put in links people are sent (the sign-off form). Elise,
      2026-12-07: PUBLIC_LINK_ORIGIN, else WEB_ORIGIN — WEB_ORIGIN also signs
      people in, so the links can say OBI without touching it. */
  linkOrigin: string;
  authMode: 'entra' | 'bypass';
  entra: EntraConfig | null;
  google: GoogleAuthConfig | null;
  sessionTtlHours: number;
  /** "Keep me signed in" (0088): how long a remembered session lasts, pushed
      out again as it is used. REMEMBER_ME_DAYS, 30 by default. */
  rememberMeDays: number;
  /** Cookies go Secure only over HTTPS; localhost is plain http in dev. */
  cookieSecure: boolean;
  /**
   * DEMO_MODE=true — a deliberately public demo running on SEED DATA ONLY.
   * It is the one sanctioned way to run the dev bypass on a server, and it
   * disables every integration that could pull production data into the
   * demo (see routes/integrations.ts). Two guards keep the promise (W4-11):
   * the boot refuses when any real credential (DEMO_MODE_SECRET_VARS) is
   * set beside it, and sign-in refuses (DEMO_NOT_SEEDED) until the seed has
   * written its marker row (app_meta.seeded, migration 0082) — so a
   * database that holds real work orders admits nobody.
   */
  demoMode: boolean;
  /** Who may sign in without an invitation, and what they become (rule 5.1.1). */
  signIn: SignInPolicy;
  /** Rules 2.6.3 / 2.7: what a status change does when Ecotrak would refuse
      the transition it implies. 'warn' (default) lets the move through and
      stamps the audit row; 'block' refuses it with a 409. Nothing is pushed
      to Ecotrak in either mode — the adapter is inbound-only until go-live. */
  ecotrakTransitionMode: 'warn' | 'block';
  /** Rule 7.3.2: the shared secret the external email tool presents on
      POST /api/webhooks/email-escalation (header `x-webhook-secret`). Unset
      = the receiver answers 503 to everything — the door exists but is
      bolted until someone cuts a key. Never logged. */
  escalationWebhookSecret: string | null;
  followUpsExportSecret: string | null;
  /** 0051: what the scheduler presents on GET /api/webhooks/planned-
      maintenance-run (Vercel sends `Authorization: Bearer <CRON_SECRET>`).
      Unset = 403; the page read and the Raise now button still raise. */
  cronSecret: string | null;
  /** 0054: the signing key Quo shows when the webhook is created (Settings ›
      Webhooks, or the API's `key`). POST /api/webhooks/quo verifies every
      event's signature with it. Unset = 403; calls can still be placed and
      a transcript pasted by hand. Never logged. */
  quoWebhookSecret: string | null;
  /** 0070: sending texts through Quo (sign-off sheets). QUO_API_KEY is an
      API key from Quo › Settings › API (workspace owner / admin), sent as the
      bare `Authorization` header; QUO_FROM_NUMBER the Quo line that sends
      (E.164 or its 'PN…' id); QUO_API_BASE defaults to Quo's v1 host. Unset
      = Share opens the Quo app with the text pre-filled instead. Never
      logged. */
  quoApiKey: string | null;
  quoFromNumber: string | null;
  quoApiBase: string;
  /** 0054: the Claude API key that drafts a quote from a call transcript.
      Unset = the draft page says AI drafting is not configured. Never logged. */
  anthropicApiKey: string | null;
  /** 0171 · the Google OAuth web client behind Admin › Integrations ›
      Connect mailbox (email intake). Both set, or null. Never logged. */
  gmailOAuth: { clientId: string; clientSecret: string } | null;
  /** 0054: the Claude model that drafts quotes (QUOTE_AI_MODEL). Default
      Claude Haiku 4.5, the cheapest current model (Elise, 2026-10-13). */
  quoteAiModel: string;
  /** 0068: the assistant. ASSISTANT_AI_MODEL is the Claude model that answers,
      ASSISTANT_AI_EFFORT how hard it thinks (low | medium | high), and
      ASSISTANT_DAILY_LIMIT how many questions one person may ask in a day.
      It shares ANTHROPIC_API_KEY with the quote draft. */
  assistant: { model: string; effort: 'low' | 'medium' | 'high'; dailyLimit: number };
  /** 0055: outbound email (Client Updates). Everything is sent FROM one
      address (MAIL_FROM, default contact@seamlessfm.com). `provider` is null
      until one is configured, and always null in the public demo. */
  mail: MailConfig;
  /** 0071: the app registration that makes SharePoint folders
      (SHAREPOINT_TENANT_ID / _CLIENT_ID / _CLIENT_SECRET, falling back to
      the mail registration, then the sign-in one). It needs the
      Sites.Selected (or Files.ReadWrite.All) application permission. Null =
      no credentials; the Settings card says so. */
  sharepoint: { tenantId: string; clientId: string; clientSecret: string } | null;
  /** 0275: the app registration holding Chat.Read.All, which reads the one
      Teams payment group. Null = not set; the Integrations row says so. */
  teamsRead: { tenantId: string; clientId: string; clientSecret: string } | null;
  /** UAT T1: the test sign-in accounts, or null when switched off (the
      endpoint 404s and the sign-in page draws no form). Never logged. */
  testAccounts: TestAccountsConfig | null;
  /** Running on Vercel (VERCEL is set by the platform): the caller's IP is
      the first x-forwarded-for entry, which Vercel's edge writes itself. */
  onVercel: boolean;
}

export interface MailConfig {
  /** MAIL_PROVIDER: 'gmail' = Gmail as MAIL_FROM through a Google service
      account with domain-wide delegation (GMAIL_SERVICE_ACCOUNT_JSON, or
      GMAIL_SERVICE_ACCOUNT_EMAIL + GMAIL_PRIVATE_KEY) — the team's mailbox is
      on Google Workspace; 'graph' = Microsoft Graph sendMail as MAIL_FROM
      (needs the Mail.Send application permission); 'resend' = the Resend API
      (RESEND_API_KEY). Unset = Gmail when its credentials are present, else
      Resend when its key is, else nothing. */
  provider: 'gmail' | 'graph' | 'resend' | null;
  gmail: GmailCredentials | null;
  from: string;
  fromName: string;
  replyTo: string | null;
  resendApiKey: string | null;
  /** MAIL_GRAPH_TENANT_ID / _CLIENT_ID / _CLIENT_SECRET, falling back to the
      ENTRA_* sign-in registration. */
  graph: { tenantId: string; clientId: string; clientSecret: string } | null;
}

function buildMail(entra: EntraConfig | null, demoMode: boolean): MailConfig {
  const from = str('MAIL_FROM') ?? 'contact@seamlessfm.com';
  const fromName = str('MAIL_FROM_NAME') ?? 'Seamless FM';
  const replyTo = str('MAIL_REPLY_TO') ?? null;
  const resendApiKey = str('RESEND_API_KEY') ?? null;
  const tenantId = str('MAIL_GRAPH_TENANT_ID') ?? entra?.tenantId;
  const clientId = str('MAIL_GRAPH_CLIENT_ID') ?? entra?.clientId;
  const clientSecret = str('MAIL_GRAPH_CLIENT_SECRET') ?? entra?.clientSecret;
  const graph = tenantId && clientId && clientSecret ? { tenantId, clientId, clientSecret } : null;
  const gmail = gmailCredentialsFromEnv();
  const want = (str('MAIL_PROVIDER') ?? '').toLowerCase();
  let provider: MailConfig['provider'] = null;
  if (want === 'gmail') provider = gmail ? 'gmail' : null;
  else if (want === 'graph') provider = graph ? 'graph' : null;
  else if (want === 'resend') provider = resendApiKey ? 'resend' : null;
  else if (want === '' && gmail) provider = 'gmail';
  else if (want === '' && resendApiKey) provider = 'resend';
  // The public demo runs on seed data; it must never mail a real address.
  if (demoMode) provider = null;
  return { provider, from, fromName, replyTo, resendApiKey, graph, gmail };
}

function buildAssistant(): Config['assistant'] {
  const effort = (str('ASSISTANT_AI_EFFORT') ?? 'medium').toLowerCase();
  const limit = Number(str('ASSISTANT_DAILY_LIMIT') ?? '100');
  return {
    model: str('ASSISTANT_AI_MODEL') ?? 'claude-opus-5-5',
    effort: effort === 'low' || effort === 'high' ? effort : 'medium',
    dailyLimit: Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : 100,
  };
}

export interface SignInPolicy {
  /** Lower-cased email domains that enrol themselves on first Microsoft sign-in.
      Empty = nobody; sign-in is then strictly invite-only. */
  allowedDomains: string[];
  /** Role code a self-enrolled account starts with. Changed later from
      Admin › Users like any other role. */
  autoEnrolRole: string;
}

function buildSignIn(): SignInPolicy {
  const raw = str('AUTH_ALLOWED_DOMAINS') ?? 'byblosvista.com';
  const allowedDomains =
    raw.toLowerCase() === 'none'
      ? []
      : raw
          .split(',')
          .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
          .filter(Boolean);
  return {
    allowedDomains,
    autoEnrolRole: str('AUTH_AUTO_ENROL_ROLE') ?? 'om_probation',
  };
}

function buildEntra(): EntraConfig | null {
  const tenantId = str('ENTRA_TENANT_ID');
  const clientId = str('ENTRA_CLIENT_ID');
  const clientSecret = str('ENTRA_CLIENT_SECRET');
  if (!tenantId || !clientId || !clientSecret) return null;
  return {
    tenantId,
    clientId,
    clientSecret,
    redirectUri: str('ENTRA_REDIRECT_URI') ?? 'http://localhost:5173/api/auth/callback',
  };
}

function buildGoogle(webOrigin: string): GoogleAuthConfig | null {
  const clientId = str('GOOGLE_AUTH_CLIENT_ID');
  const clientSecret = str('GOOGLE_AUTH_CLIENT_SECRET');
  if (!clientId || !clientSecret) return null;
  const domains = (str('GOOGLE_AUTH_ALLOWED_DOMAINS') ?? 'seamlessfm.com')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  return {
    clientId,
    clientSecret,
    redirectUri: str('GOOGLE_AUTH_REDIRECT_URI') ?? `${webOrigin.replace(/\/+$/, '')}/api/auth/google/callback`,
    allowedDomains: domains,
  };
}

function build(): Config {
  const devBypass = bool('AUTH_DEV_BYPASS');
  const demoMode = bool('DEMO_MODE');
  const entra = buildEntra();

  // W4-11: the public demo runs on seed data with every real integration
  // off. A real credential beside DEMO_MODE means the demo is pointed at
  // something real — refuse to boot, naming it.
  const clash = demoModeConflict(process.env);
  if (clash) {
    throw new Error(
      `DEMO_MODE=true with ${clash} set. The public demo runs on seed data with every real ` +
        `integration off — remove ${clash} from the environment, or unset DEMO_MODE.`,
    );
  }

  // ── The one refusal. A bypass in production is not a misconfiguration to
  //    warn about, it is an open front door. DEMO_MODE is the single, explicit
  //    exception: a public demo that runs on seed data only, with every
  //    production integration disabled — anyone may walk through the door
  //    because there is nothing real behind it. ───────────────────────────────
  if (devBypass && IS_PRODUCTION && !demoMode) {
    throw new Error(
      'AUTH_DEV_BYPASS=true with NODE_ENV=production. The dev bypass lets anyone ' +
        'sign in as any user without a password — it must never run on a server. ' +
        'Remove AUTH_DEV_BYPASS from the environment, or unset NODE_ENV=production. ' +
        '(A public demo on seed data only may set DEMO_MODE=true instead.)',
    );
  }

  if (!devBypass && !entra) {
    throw new Error(
      'No authentication configured. Either set ENTRA_TENANT_ID, ENTRA_CLIENT_ID and ' +
        'ENTRA_CLIENT_SECRET for Microsoft sign-in, or set AUTH_DEV_BYPASS=true for ' +
        'local development. See app/.env.example.',
    );
  }

  // Entra config wins whenever it is complete: once the real credentials are in
  // place, leaving the bypass flag behind should not silently keep it on.
  const authMode: 'entra' | 'bypass' = entra ? 'entra' : 'bypass';

  const webOrigin = str('WEB_ORIGIN') ?? 'http://localhost:5173';

  return {
    nodeEnv: NODE_ENV,
    isProduction: IS_PRODUCTION,
    port: Number(str('API_PORT') ?? 5174),
    host: str('API_HOST') ?? '127.0.0.1',
    webOrigin,
    linkOrigin: (str('PUBLIC_LINK_ORIGIN') ?? webOrigin).replace(/\/+$/, ''),
    authMode,
    entra,
    google: buildGoogle(webOrigin),
    sessionTtlHours: Number(str('SESSION_TTL_HOURS') ?? 12),
    rememberMeDays: Number(str('REMEMBER_ME_DAYS') ?? 30),
    cookieSecure: webOrigin.startsWith('https://'),
    demoMode,
    signIn: buildSignIn(),
    ecotrakTransitionMode: (str('ECOTRAK_TRANSITION_MODE') ?? 'warn').toLowerCase() === 'block' ? 'block' : 'warn',
    escalationWebhookSecret: str('ESCALATION_WEBHOOK_SECRET') ?? null,
    followUpsExportSecret: str('FOLLOW_UPS_EXPORT_SECRET') ?? null,
    cronSecret: str('CRON_SECRET') ?? null,
    quoWebhookSecret: str('QUO_WEBHOOK_SECRET') ?? null,
    quoApiKey: str('QUO_API_KEY') ?? null,
    quoFromNumber: str('QUO_FROM_NUMBER') ?? null,
    quoApiBase: (str('QUO_API_BASE') ?? 'https://api.quo.com/v1').replace(/\/+$/, ''),
    anthropicApiKey: str('ANTHROPIC_API_KEY') ?? null,
    gmailOAuth: (() => {
      const clientId = str('GMAIL_OAUTH_CLIENT_ID');
      const clientSecret = str('GMAIL_OAUTH_CLIENT_SECRET');
      return clientId && clientSecret ? { clientId, clientSecret } : null;
    })(),
    quoteAiModel: str('QUOTE_AI_MODEL') ?? 'claude-haiku-4-5',
    assistant: buildAssistant(),
    mail: buildMail(entra, demoMode),
    sharepoint: buildSharePoint(entra),
    teamsRead: buildTeamsRead(),
    testAccounts: testAccountsFromEnv({
      TEST_ACCOUNTS_ENABLED: process.env.TEST_ACCOUNTS_ENABLED,
      TEST_ACCOUNTS_PASSWORD: process.env.TEST_ACCOUNTS_PASSWORD,
      TEST_ACCOUNTS_INCLUDE_ADMIN: process.env.TEST_ACCOUNTS_INCLUDE_ADMIN,
    }),
    onVercel: str('VERCEL') !== undefined,
  };
}

function buildTeamsRead(): Config['teamsRead'] {
  const tenantId = str('TEAMS_CHECK_TENANT_ID');
  const clientId = str('TEAMS_CHECK_CLIENT_ID');
  const clientSecret = str('TEAMS_CHECK_CLIENT_SECRET');
  return tenantId && clientId && clientSecret ? { tenantId, clientId, clientSecret } : null;
}

/** 0071: SHAREPOINT_* first, then the mail registration, then sign-in. */
function buildSharePoint(entra: EntraConfig | null): Config['sharepoint'] {
  const tenantId = str('SHAREPOINT_TENANT_ID') ?? str('MAIL_GRAPH_TENANT_ID') ?? entra?.tenantId;
  const clientId = str('SHAREPOINT_CLIENT_ID') ?? str('MAIL_GRAPH_CLIENT_ID') ?? entra?.clientId;
  const clientSecret = str('SHAREPOINT_CLIENT_SECRET') ?? str('MAIL_GRAPH_CLIENT_SECRET') ?? entra?.clientSecret;
  return tenantId && clientId && clientSecret ? { tenantId, clientId, clientSecret } : null;
}

export const config: Config = build();

/** Logged once at boot so the mode in force is never a guess. */
export function describeAuth(): string {
  if (config.authMode === 'entra') {
    const { allowedDomains, autoEnrolRole } = config.signIn;
    const policy =
      allowedDomains.length === 0
        ? 'invite-only'
        : `@${allowedDomains.join(', @')} self-enrol as ${autoEnrolRole}; others invite-only`;
    return `auth: Microsoft Entra ID (tenant ${config.entra!.tenantId}), ${policy}`;
  }
  return 'auth: DEV BYPASS — no password required, local development only';
}

/** Unused today; kept so a future secret-file mount has an obvious home. */
export function readSecretFile(path: string): string {
  return readFileSync(path, 'utf8').trim();
}
