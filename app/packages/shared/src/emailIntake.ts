// Email intake (migration 0171, Elise 2026-11-30): new work orders sent to
// us by email become work orders in Incoming Work Orders, unassigned — what
// the n8n "Entramos" workflows did for ClickUp. Six sources, each with its
// own switch in Admin › Integrations and the rules it had in n8n:
//
//   7-Eleven        7-eleven@ mailbox · ServiceNow "has been dispatched"
//                   emails, no label needed · labelled "WO Created" when done
//   ServiceChannel  contact@ · needs the Entramos label · the TN<n>.htm file
//   OpenWrench      contact@ · needs the Entramos label · "Awaiting Confirmation"
//   Trulieve        contact@ · needs the Entramos label · Accelix "New
//                   Assignment for WO", its pdf kept
//   Corrigo         contact@ · needs the Entramos label · CorrigoPro alerts
//   SeamGo          contact@ · needs the Entramos label · alerts@seamgofm.com
//                   cards (Sun Holdings, Riser Fitness, Portland Leather)
//
// With the Entramos label, the label IS the queue: OBI takes it off as it
// files the email, and adds Done (a work order was made, or it already
// existed) or Error (with the reason in Admin › Integrations).
//
// Everything in this file is pure: the parsers take the email as text and
// answer what the work order should hold. The Gmail calls and the write are
// apps/api/src/services/emailIntake.ts. The parsers are ports of the n8n
// code nodes (Parse Email v11 for 7-Eleven, v3 for ServiceChannel, …) and
// keep their rules on purpose — when one changes, change it here and in
// tests/email-intake.test.ts.

import type { IntegrationKey } from './integrations';

export const EMAIL_INTAKE_SOURCES = ['seven_eleven', 'servicechannel', 'openwrench', 'trulieve', 'corrigo', 'seamgo'] as const;
export type EmailIntakeSource = (typeof EMAIL_INTAKE_SOURCES)[number];

/** A Gmail label the sources read or write. Matched in each mailbox by the
    id n8n used, else by name (ignoring case). */
export type EmailIntakeLabel = 'entramos' | 'done' | 'error' | 'wo_created';

export const EMAIL_INTAKE_LABELS: Record<EmailIntakeLabel, { names: string[]; ids: string[] }> = {
  entramos: { names: ['Entramos'], ids: ['Label_1926054560710399548'] },
  done: { names: ['Done'], ids: ['Label_8448419445937412351'] },
  error: { names: ['Error'], ids: ['Label_2273787981207197968'] },
  wo_created: { names: ['WO Created'], ids: ['Label_873801167474288866'] },
};

export interface EmailIntakeSourceDef {
  key: EmailIntakeSource;
  integration: IntegrationKey;
  name: string;
  /** The mailbox it reads unless Admin picked another connected one. */
  mailbox: string;
  /** Gmail search, as n8n had it. */
  query: string;
  /** Only emails carrying this label are read; it is removed once filed. */
  queueLabel: EmailIntakeLabel | null;
  /** Added when the work order was made (or already existed). */
  doneLabels: EmailIntakeLabel[];
  /** Added when the email could not be filed. */
  errorLabels: EmailIntakeLabel[];
  /** Also put the email back in the Inbox (n8n's "INBOX" beside Done / Error). */
  toInbox: boolean;
  /** Mark it read once filed (7-Eleven's "Mark as Read"). */
  markRead: boolean;
  /** The attachment the parser needs (fetched before parsing). */
  needs: 'htm' | 'pdf' | null;
  /** One line for the panel: where it reads and what it needs. */
  rule: string;
}

export const DEFAULT_INTAKE_MAILBOX = 'contact@seamlessfm.com';

export const EMAIL_INTAKE: Record<EmailIntakeSource, EmailIntakeSourceDef> = {
  seven_eleven: {
    key: 'seven_eleven',
    integration: 'email_intake_7eleven',
    name: '7-Eleven',
    mailbox: '7-eleven@seamlessfm.com',
    query: 'from:7elevenna@service-now.com subject:"has been dispatched"',
    queueLabel: null,
    doneLabels: ['wo_created'],
    errorLabels: [],
    toInbox: false,
    markRead: true,
    needs: null,
    rule: 'Every "has been dispatched" email from 7elevenna@service-now.com; no label needed. Labelled WO Created once filed.',
  },
  servicechannel: {
    key: 'servicechannel',
    integration: 'email_intake_servicechannel',
    name: 'ServiceChannel',
    mailbox: DEFAULT_INTAKE_MAILBOX,
    query: 'from:ServiceRequest@scalert.com',
    queueLabel: 'entramos',
    doneLabels: ['done'],
    errorLabels: ['error'],
    toInbox: true,
    markRead: false,
    needs: 'htm',
    rule: 'Emails from ServiceRequest@scalert.com labelled Entramos; read from the TN….htm file attached.',
  },
  openwrench: {
    key: 'openwrench',
    integration: 'email_intake_openwrench',
    name: 'OpenWrench',
    mailbox: DEFAULT_INTAKE_MAILBOX,
    query: 'from:notification@openwrench.co subject:"Awaiting Confirmation"',
    queueLabel: 'entramos',
    doneLabels: ['done'],
    errorLabels: ['error'],
    toInbox: true,
    markRead: false,
    needs: null,
    rule: '"Awaiting Confirmation" emails from notification@openwrench.co labelled Entramos.',
  },
  trulieve: {
    key: 'trulieve',
    integration: 'email_intake_trulieve',
    name: 'Trulieve',
    mailbox: DEFAULT_INTAKE_MAILBOX,
    query: 'from:noreply@us.accelix.com subject:"New Assignment for WO"',
    queueLabel: 'entramos',
    doneLabels: ['done'],
    errorLabels: ['error'],
    toInbox: true,
    markRead: false,
    needs: 'pdf',
    rule: '"New Assignment for WO" emails from noreply@us.accelix.com labelled Entramos; the pdf is kept on the work order.',
  },
  corrigo: {
    key: 'corrigo',
    integration: 'email_intake_corrigo',
    name: 'Corrigo',
    mailbox: DEFAULT_INTAKE_MAILBOX,
    query: 'from:alerts@am.corrigopro.com',
    queueLabel: 'entramos',
    doneLabels: ['done'],
    errorLabels: ['error'],
    toInbox: true,
    markRead: false,
    needs: null,
    rule: 'Emails from alerts@am.corrigopro.com labelled Entramos.',
  },
  seamgo: {
    key: 'seamgo',
    integration: 'email_intake_seamgo',
    name: 'SeamGo',
    mailbox: DEFAULT_INTAKE_MAILBOX,
    query: 'from:alerts@seamgofm.com',
    queueLabel: 'entramos',
    doneLabels: ['done'],
    errorLabels: ['error'],
    toInbox: true,
    markRead: false,
    needs: null,
    rule: 'Emails from alerts@seamgofm.com labelled Entramos; the client is read from the work order number (SUN, RFT, PLG).',
  },
};

export const EMAIL_INTAKE_BY_INTEGRATION: Partial<Record<IntegrationKey, EmailIntakeSource>> = Object.fromEntries(
  EMAIL_INTAKE_SOURCES.map((s) => [EMAIL_INTAKE[s].integration, s]),
);

/** The Gmail scope the Connect button asks for: read the messages and their
    labels, and change the labels. Never sends, never deletes. */
export const GMAIL_INTAKE_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';

/** Where Google sends the person back after Connect mailbox. Registered in
    Google Cloud for each web address OBI answers on. */
export const GMAIL_OAUTH_CALLBACK_PATH = '/api/integrations/gmail/callback';

/** How many emails one source reads per run (n8n's "limit: 10"). */
export const EMAIL_INTAKE_BATCH = 10;

// ── What the parsers read and answer ─────────────────────────────────────────

export interface IntakeEmail {
  subject: string;
  from: string;
  receivedMs: number;
  html: string;
  text: string;
  /** ServiceChannel: the TN<n>.htm file's text. */
  htm?: string;
  /** Names of the files on the email, for the error sentence. */
  attachmentNames?: string[];
  /** Trulieve: a pdf is on the email. */
  hasPdf?: boolean;
  /** 0217 · the clients whose record says how this source's email names them
      (Clients › Edit › Work orders by email). Read only where the built-in
      table for the source has no match. */
  clientRules?: IntakeClientRule[];
}

// ── A client named on its own record (0217, Elise 2026-12-08) ───────────────

/** The sources whose emails share one template, so a new client needs only
    the name the email gives it. */
export const EMAIL_INTAKE_CLIENT_SOURCES = ['servicechannel', 'corrigo', 'seamgo'] as const;
export type EmailIntakeClientSource = (typeof EMAIL_INTAKE_CLIENT_SOURCES)[number];

export const EMAIL_INTAKE_CLIENT_SOURCE_LABEL: Record<EmailIntakeClientSource, string> = {
  servicechannel: 'ServiceChannel',
  corrigo: 'Corrigo',
  seamgo: 'SeamGo',
};

/** What to type, per source: the part of the email that names the client
    (never the whole subject, which changes with every work order). */
export const EMAIL_INTAKE_MATCH_HINT: Record<EmailIntakeClientSource, string> = {
  servicechannel: 'Copy the customer name from the email’s subject, the part after the work order number. Example: subject “New Service Request | Location ID: 1234 | P2 - 24 Hours | 87654321 | CAVA Group | Dallas | TX” → type CAVA Group.',
  corrigo: 'Copy the name after “received from” in the email’s subject. Example: subject “New work order #ABC-123 received from Pollo Campero” → type Pollo Campero.',
  seamgo: 'Copy the letters before the first dash of the work order number. Example: work order SUN-UJ-UJ-51-161 → type SUN.',
};

/** The box's label, per source. */
export const EMAIL_INTAKE_MATCH_LABEL: Record<EmailIntakeClientSource, string> = {
  servicechannel: 'Client name in the ServiceChannel email',
  corrigo: 'Client name in the Corrigo email',
  seamgo: 'SeamGo work order prefix',
};

/** 2026-12-08 (Elise) · the source follows the client's Client portal: no
    second question. Spacing and capitals ignored ("Service Channel"). */
export function intakeSourceForPortal(portal: string | null | undefined): EmailIntakeClientSource | null {
  const k = String(portal ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (k === 'servicechannel') return 'servicechannel';
  if (k === 'corrigo') return 'corrigo';
  if (k === 'seamgo') return 'seamgo';
  return null;
}

export interface IntakeClientRule {
  source: EmailIntakeClientSource;
  /** The name the email gives the client, as typed on its record; null =
      the client's own name is what the email says. */
  match: string | null;
  /** The client record's name. */
  client: string;
}

export function isEmailIntakeClientSource(v: unknown): v is EmailIntakeClientSource {
  return typeof v === 'string' && (EMAIL_INTAKE_CLIENT_SOURCES as readonly string[]).includes(v);
}

/** Case, punctuation and spacing ignored: "Pollo  Campero," = "pollo campero";
    an apostrophe joins ("Macy's" = "Macys"). */
export function intakeMatchKey(s: string): string {
  return String(s || '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Why a typed match cannot be used, else null. */
export function intakeMatchProblem(source: EmailIntakeClientSource, match: string): string | null {
  const key = intakeMatchKey(match);
  if (source === 'seamgo') {
    return /^[A-Za-z0-9]{2,10}$/.test(match.trim()) ? null : 'For SeamGo, type the letters before the first dash of the work order number (e.g. SUN).';
  }
  if (key.replace(/ /g, '').length < 3) return 'Type at least 3 letters of the name the email gives the client.';
  return null;
}

/** What `pickIntakeClient` found: the client, or the clients that tie. */
export interface IntakeClientPick {
  client: string | null;
  ambiguous: string[];
}

/**
 * 2026-12-08 (Elise) · the client of an email is decided by the client
 * records alone: the value the subject gives (ServiceChannel's customer,
 * Corrigo's "received from", SeamGo's prefix) is compared with each client's
 * "name in the email" first, then with the client's own name — case and
 * punctuation ignored, the name found as whole words inside the value, the
 * longest match winning. SeamGo is the exact prefix, its field only. Two
 * different clients tied = `ambiguous`, nothing picked.
 */
export function pickIntakeClient(rules: IntakeClientRule[] | undefined, source: EmailIntakeClientSource, value: string): IntakeClientPick {
  const mine = (rules ?? []).filter((r) => r.source === source);
  if (source === 'seamgo') {
    const p = value.trim().toUpperCase();
    const hits = [...new Set(mine.filter((r) => (r.match ?? '').trim().toUpperCase() === p && p !== '').map((r) => r.client))];
    return hits.length === 1 ? { client: hits[0], ambiguous: [] } : { client: null, ambiguous: hits.length > 1 ? hits : [] };
  }
  const hay = ` ${intakeMatchKey(value)} `;
  const best = (keyOf: (r: IntakeClientRule) => string): IntakeClientPick | null => {
    let top = 0;
    let who: string[] = [];
    for (const r of mine) {
      const key = intakeMatchKey(keyOf(r));
      if (key.replace(/ /g, '').length < 2 || !hay.includes(` ${key} `)) continue;
      if (key.length > top) { top = key.length; who = [r.client]; }
      else if (key.length === top && !who.includes(r.client)) who.push(r.client);
    }
    if (who.length === 0) return null;
    return who.length === 1 ? { client: who[0], ambiguous: [] } : { client: null, ambiguous: who };
  };
  return best((r) => r.match ?? '') ?? best((r) => r.client) ?? { client: null, ambiguous: [] };
}

/** The refusal when no client (or several) answers to the value. */
export function intakeClientProblem(source: EmailIntakeClientSource, value: string, pick: IntakeClientPick): string {
  const label = EMAIL_INTAKE_CLIENT_SOURCE_LABEL[source];
  if (pick.ambiguous.length > 0) return `Several clients match "${value}" for ${label}: ${pick.ambiguous.join(', ')}. Make their name in the email different (Clients › Edit).`;
  if (!value.trim()) return `The ${label} email does not say which client it is for.`;
  return `No client has "${value}" for ${label}. Open the client in Clients › Edit, set its Client portal to ${label} and type ${source === 'seamgo' ? 'this prefix' : 'this name'} in the box under it, then Retry.`;
}

export interface ParsedIntake {
  /** False = not a work order to file. `skip` = not an error (7-Eleven's
      non-dispatch emails), else `problems` says why it is refused. */
  ok: boolean;
  skip: string | null;
  problems: string[];
  woNumber: string;
  /** The number exactly as the email writes it, when that differs from
      woNumber ("6107 -0075"): the Client WO #, the name people see and
      search by (Elise, 2026-12-30). '' = the same as woNumber. */
  clientWoNumber: string;
  /** Client record names to look for, in order (the first on file wins). */
  clients: string[];
  store: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  address: string;
  afm: string;
  nte: number | null;
  trade: string;
  description: string;
  receivedMs: number;
  dueMs: number | null;
  /** Corrigo: the On-Site By is the client's SLA too. */
  dueIsSla: boolean;
  priority: string;
  /** 7-Eleven: the ServiceNow incident (n8n wrote it to WKO#). */
  portalId: string;
  /** Trulieve: the name the pdf is kept under. */
  pdfName: string;
}

function blank(receivedMs: number): ParsedIntake {
  return {
    ok: false,
    skip: null,
    problems: [],
    woNumber: '',
    clientWoNumber: '',
    clients: [],
    store: '',
    street: '',
    city: '',
    state: '',
    zip: '',
    address: '',
    afm: '',
    nte: null,
    trade: '',
    description: '',
    receivedMs,
    dueMs: null,
    dueIsSla: false,
    priority: '',
    portalId: '',
    pdfName: '',
  };
}

export const INTAKE_VALID_TRADES = [
  'Plumbing', 'Electric', 'HVAC', 'Handyman', 'Janitorial', 'Locksmith', 'Overhead Door', 'Roofing',
  'Pest Control', 'Landscaping', 'General Contracting', 'HVAC PM', 'Appliance', 'Refrigeration',
  'Refrigeration PM', 'PM',
] as const;
const DEFAULT_TRADE = 'Handyman';
const COMP = 'SFM';
export const EMAIL_INTAKE_COMP = COMP;

/** The address as the team writes it: "street, City, ST 12345, USA". */
export function intakeAddressLine(street: string, city: string, state: string, zip: string): string {
  const cs = [city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  if (!street && !cs) return '';
  return [street, cs, 'USA'].filter(Boolean).join(', ');
}
const addressLine = intakeAddressLine;

const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function byLength(list: readonly string[]): string[] {
  return [...list].sort((a, b) => b.length - a.length);
}

// ── Time zones (OpenWrench's table) ──────────────────────────────────────────

const TZ_BY_STATE: Record<string, string> = {
  AL: 'America/Chicago', AR: 'America/Chicago', IL: 'America/Chicago', IA: 'America/Chicago',
  KS: 'America/Chicago', LA: 'America/Chicago', MN: 'America/Chicago', MS: 'America/Chicago',
  MO: 'America/Chicago', NE: 'America/Chicago', ND: 'America/Chicago', OK: 'America/Chicago',
  SD: 'America/Chicago', TN: 'America/Chicago', TX: 'America/Chicago', WI: 'America/Chicago',
  AZ: 'America/Phoenix', CO: 'America/Denver', ID: 'America/Denver', MT: 'America/Denver',
  NM: 'America/Denver', UT: 'America/Denver', WY: 'America/Denver',
  CA: 'America/Los_Angeles', NV: 'America/Los_Angeles', OR: 'America/Los_Angeles', WA: 'America/Los_Angeles',
  AK: 'America/Anchorage', HI: 'Pacific/Honolulu',
};

/** The store's time zone by its state; every other state is Eastern. */
export function intakeTimeZone(state: string): string {
  return TZ_BY_STATE[(state || '').toUpperCase()] ?? 'America/New_York';
}

function tzOffsetMs(ms: number, tz: string): number {
  const p: Record<string, string> = {};
  new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
    .formatToParts(new Date(ms))
    .forEach((x) => {
      p[x.type] = x.value;
    });
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
}

/** A wall-clock time in a zone → the instant. Two passes settle DST edges. */
export function wallTimeToMs(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const wall = Date.UTC(y, mo, d, h, mi);
  let ms = wall - tzOffsetMs(wall, tz);
  ms = wall - tzOffsetMs(ms, tz);
  return ms;
}

/** The wall-clock day of an instant in a zone. */
function wallDay(ms: number, tz: string): { y: number; mo: number; d: number } {
  const p: Record<string, string> = {};
  new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(ms))
    .forEach((x) => {
      p[x.type] = x.value;
    });
  return { y: +p.year, mo: +p.month - 1, d: +p.day };
}

// ── 7-Eleven (ServiceNow, Parse Email v11) ──────────────────────────────────

function htmlToText711(html: string): string {
  if (!html) return '';
  let t = html;
  t = t.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
  t = t.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  t = t.replace(/<br\s*\/?>/gi, '\n');
  t = t.replace(/<\/(?:p|div|li|h[1-6]|tr|table|header)[^>]*>/gi, '\n');
  t = t.replace(/<[^>]+>/g, '');
  t = t.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'");
  t = t.replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(parseInt(n, 10)));
  t = t.replace(/&\w+;/g, '');
  t = t.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

const TRADE_KEYWORDS_711: Array<[string[], string]> = [
  [['refriger', 'cooler', 'freezer', 'walk-in', 'ice machine', 'reach-in'], 'Refrigeration'],
  [['hvac', 'heating', 'cooling', 'air condition', 'a/c', 'ac unit', 'furnace', 'thermostat', 'rtu', 'compressor', 'condenser', 'boiler'], 'HVAC'],
  [['plumb', 'faucet', 'toilet', 'drain', 'water heater', 'pipe', 'sewer', 'backflow', 'water leak'], 'Plumbing'],
  [['electric', 'wiring', 'outlet', 'circuit', 'light', 'ballast', 'switch', 'panel', 'breaker', 'transformer', 'generator', 'receptacle'], 'Electric'],
  [['lock', 'key', 'deadbolt', 'safe', 'access control', 'padlock'], 'Locksmith'],
  [['door', 'entrance', 'closer', 'hinge', 'overhead door', 'roll-up', 'garage door'], 'Overhead Door'],
  [['roof', 'gutter', 'downspout', 'flashing'], 'Roofing'],
  [['glass', 'window', 'glazing', 'storefront', 'mirror'], 'General Contracting'],
  [['sign', 'signage', 'neon', 'banner', 'awning'], 'General Contracting'],
  [['pest', 'rodent', 'insect', 'extermina', 'termite'], 'Pest Control'],
  [['fire', 'sprinkler', 'extinguish', 'alarm', 'suppression', 'smoke detector'], 'General Contracting'],
  [['concrete', 'asphalt', 'parking lot', 'sidewalk', 'paving', 'striping', 'curb'], 'General Contracting'],
  [['janitor', 'cleaning', 'sweep', 'mop', 'trash', 'sanit'], 'Janitorial'],
  [['landscape', 'lawn', 'mow', 'tree', 'shrub', 'irrigation', 'snow', 'ice'], 'Landscaping'],
  [['appliance', 'oven', 'stove', 'dishwasher', 'washer', 'dryer', 'microwave'], 'Appliance'],
  [['floor', 'tile', 'carpet', 'vinyl', 'epoxy', 'laminate', 'hardwood'], 'Handyman'],
  [['paint', 'drywall', 'plaster', 'wallpaper', 'caulk', 'patch'], 'Handyman'],
];

/** Elise, 2026-12-27 · 7-Eleven's food and drink equipment is Appliance, asked
    before every other keyword ("Slurpee machine compressor" used to read as
    HVAC, "Fountain … ice" as Landscaping). The emails write "Schaerer". */
const APPLIANCE_EQUIPMENT_711 = /franke|sch(?:ae|a)rer|slurpee|slush|fountain|\bbunn\b|merry\s*-?chef|turbo\s*-?chef/i;

export function classifyTrade711(text: string): string {
  if (APPLIANCE_EQUIPMENT_711.test(text || '')) return 'Appliance';
  const lower = (text || '').toLowerCase();
  for (const [kws, trade] of TRADE_KEYWORDS_711) {
    for (const kw of kws) if (lower.includes(kw)) return trade;
  }
  return DEFAULT_TRADE;
}

const DESC_LABELS_711 = new Set([
  'number', 'incident', 'store location', 'store address', 'afm', 'email', 'priority', 'state', 'line of service',
  'business service', 'category', 'sub category', 'subcategory', 'short description', 'description', 'rejection reason',
  'order summary', 'order description',
]);
const DESC_FOOTER_RE_711 = /^\s*(?:Unsubscribe\s*\||Notification Preferences\s*$|Ref:\s*MSG\w+)/im;

function readDescBlocks711(input: string): Record<string, string> {
  let text = input;
  const fm = text.match(DESC_FOOTER_RE_711);
  if (fm && fm.index !== undefined && fm.index > 0) text = text.slice(0, fm.index);
  const out: Record<string, string> = {};
  let curKey: string | null = null;
  let curLines: string[] = [];
  const flush = () => {
    if (curKey === null) return;
    const val = curLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!(curKey in out)) out[curKey] = val;
    curKey = null;
    curLines = [];
  };
  for (const raw of text.split('\n')) {
    const t = raw.trim();
    const idx = t.indexOf(':');
    let started = false;
    if (idx > 0 && idx <= 30) {
      const key = t.slice(0, idx).trim().toLowerCase();
      if (DESC_LABELS_711.has(key)) {
        const rest = t.slice(idx + 1).trim();
        // 7-Eleven nests a second "Description:" inside Description and Order
        // Description: a continuation, not a new block.
        if (key === 'description' && (curKey === 'description' || curKey === 'order description')) {
          if (rest) curLines.push(rest);
        } else {
          flush();
          curKey = key;
          if (rest) curLines.push(rest);
        }
        started = true;
      }
    }
    if (!started && curKey !== null) curLines.push(t);
  }
  flush();
  return out;
}

export function parseSevenEleven(email: IntakeEmail): ParsedIntake {
  const out = blank(email.receivedMs);
  const subject = email.subject || '';
  const body = email.html ? htmlToText711(email.html) : email.text || '';

  const fields: Record<string, string> = {};
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    const idx = line.indexOf(':');
    if (idx > 0 && idx <= 30) {
      const key = line.slice(0, idx).trim().toLowerCase();
      const val = line.slice(idx + 1).trim();
      if (key && !(key in fields)) fields[key] = val;
    }
  }
  const f = (...ks: string[]) => {
    for (const k of ks) {
      const v = fields[k.toLowerCase()];
      if (v) return v;
    }
    return '';
  };

  let woNumber = f('number');
  if (!woNumber) {
    const m = subject.match(/Work Order\s+([A-Za-z]{2,4}\d{4,})/i);
    if (m) woNumber = m[1];
  }
  woNumber = (woNumber || '').trim();

  let incident = f('incident');
  if (!incident) {
    const m = subject.match(/\b(INC\d{4,})\b/i);
    if (m) incident = m[1];
  }

  let priority = '';
  const pm = (f('priority') || subject).match(/\b(P\d)\b\s*-?\s*([A-Za-z]+)?/);
  if (pm) priority = [pm[1].toUpperCase(), (pm[2] || '').trim()].filter(Boolean).join(' - ');

  const snState = f('state');
  const storeLocation = f('store location');
  const sm = storeLocation.match(/STORE\s*-\s*(\w+)/i);
  const storeNumber = sm ? sm[1] : storeLocation;

  const storeAddress = f('store address');
  let street = '';
  let city = '';
  let stateAbbr = '';
  let zipCode = '';
  if (storeAddress) {
    const rawParts = storeAddress.split(',').map((s) => s.trim()).filter(Boolean);
    const ZIP_RE = /^(\d{5})(?:-?(\d{4}))?$/;
    for (let i = rawParts.length - 1; i >= 0; i--) {
      const zm = rawParts[i].match(ZIP_RE);
      if (zm) {
        zipCode = zm[2] ? zm[1] + '-' + zm[2] : zm[1];
        break;
      }
    }
    if (!zipCode) {
      const zm = rawParts
        .slice(1)
        .filter((p) => !/^(US|USA)$/i.test(p))
        .join(' ')
        .match(/\b(\d{5})(?:-?(\d{4}))?\s*$/);
      if (zm) zipCode = zm[2] ? zm[1] + '-' + zm[2] : zm[1];
    }
    const parts = rawParts
      .filter((p) => !/^(US|USA)$/i.test(p) && !ZIP_RE.test(p))
      .map((p) => p.replace(/\s+\d{5}(?:-?\d{4})?$/, '').trim());
    street = parts[0] || '';
    city = parts[1] || '';
    stateAbbr = (parts[2] || '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(stateAbbr)) {
      const st = parts.find((p) => /^[A-Z]{2}$/i.test(p));
      if (st) stateAbbr = st.toUpperCase();
    }
  }

  const category = f('category');
  const subCategory = f('sub category');
  const lineOfService = f('line of service');
  const businessService = f('business service');

  const db = readDescBlocks711(body);
  const pick = (k: string) => {
    const v = db[k];
    return !v || /^undefined$/i.test(v.trim()) ? '' : v.trim();
  };
  const toParagraph = (s: string) => (s || '').replace(/\r/g, '').replace(/[ \t]*\n[ \t]*/g, ' ').replace(/\s+/g, ' ').trim();
  const tidy = (s: string) => (s || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  const probLine = toParagraph([category, subCategory].filter(Boolean).join(' - '));
  const shortMain = tidy(pick('short description'));
  const descMain = tidy(pick('description') || pick('order description'));
  const parts: string[] = [];
  if (probLine) parts.push(probLine);
  if (shortMain) parts.push('Short description: ' + shortMain);
  if (descMain && descMain !== shortMain) parts.push('Description: ' + descMain);

  // The trade reads the single-line values, as v2 did.
  const detail = f('description') || f('order description') || f('short description');
  const words = [lineOfService, businessService, category, subCategory, detail].join(' ');
  // The equipment names are looked for in the whole text, not its first line.
  const trade = APPLIANCE_EQUIPMENT_711.test([words, shortMain, descMain].join(' ')) ? 'Appliance' : classifyTrade711(words);

  const isRecognized = !!woNumber && /service-now|7-?eleven|work order/i.test(subject + ' ' + body);
  const isNew = /has been (dispatched|submitted)/i.test(subject + ' ' + body);
  const isNotCreate =
    /re-?opened|has been (completed|cancell?ed|closed|rejected|reassigned|updated|put on hold)|cancellation/i.test(subject) ||
    /^(rejected|cancell?ed|closed|complete[d]?)$/i.test((snState || '').trim());

  Object.assign(out, {
    woNumber,
    clients: ['7-11', '7-Eleven'],
    store: storeNumber,
    street,
    city,
    state: stateAbbr,
    zip: zipCode,
    address: addressLine(street, city, stateAbbr, zipCode),
    afm: f('afm'),
    nte: 0,
    trade,
    description: parts.join('\n\n'),
    priority,
    portalId: incident,
  });
  if (!isRecognized) out.skip = 'Not a 7-Eleven work order (no work order number).';
  else if (!isNew) out.skip = 'Not a new work order (the email does not say it has been dispatched).';
  else if (isNotCreate) out.skip = 'Not a new work order (reopened, updated, completed, cancelled, closed or on hold).';
  out.ok = out.skip === null;
  return out;
}

// ── ServiceChannel (Parse Email v3) ──────────────────────────────────────────

/** 2026-12-08 (Elise) · WHICH client is the client records' business
    (`pickIntakeClient`); only the Store some clients file under, and those
    with no facility manager to read, stay here, keyed by the client's name. */
export const SERVICECHANNEL_STORE: Record<string, string | ((customer: string) => string)> = {
  "Mobettah's": 'Mobettahs',
  JRSK: (cust) => (/dba\s+away/i.test(cust) ? 'Away' : 'JRSK'),
};
export const SERVICECHANNEL_NO_AFM = ["Mobettah's"];

/** Location Notes labels holding the facility manager's NAME, most specific
    first; the first one present wins. */
const SC_FM_LABELS = [
  'Facility Mgr Name', 'Facility Manager Name', 'Facilities Manager Name', 'Regional Facilities Mgr. (RFM)',
  'Regional Facilities Manager', 'Senior Facilities Manager', 'Facility Manager', 'Facilities Manager', 'Facility Mgr',
  'Facilities Mgr', 'FM',
];
/** Priority hours → days (Elise's rule: 24→1, 48→2, 72→4); else ceil(h/24). */
const SC_HOURS_TO_DAYS: Record<number, number> = { 4: 0, 8: 0, 24: 1, 48: 2, 72: 4 };
const DUE_HOUR = 12;

function htmlToTextSc(html: string): string {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\s*(br|\/p|\/div|\/tr|\/li|\/h\d|\/td|\/th)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\r/g, '')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function matchTradeList(s: string, aliases: Record<string, string>): string {
  const hay = String(s || '').toLowerCase().trim();
  if (!hay) return '';
  for (const t of byLength(INTAKE_VALID_TRADES)) {
    if (new RegExp('\\b' + reEsc(t.toLowerCase()) + '\\b').test(hay)) return t;
  }
  for (const k of Object.keys(aliases)) if (hay.includes(k)) return aliases[k];
  return '';
}

const SC_NOTES_STOP =
  /^(phone|phone#|e-?mail|email|cell|fax|contact|no\.?|number|override|type|date|code|notes|category|region|market|building|sqft|access|client|hours|status|brand|store|location|budget|warranty|manager|mgr|mgr\.|director|supply|property|senior|regional|facility|facilities|rfm|sfm|fm|district|do|dm|vp|rvp|ll|scm|pdev)[:#]?$/i;

function addBusinessDays(y: number, mo: number, d: number, n: number): { y: number; mo: number; d: number } {
  const dt = new Date(Date.UTC(y, mo, d));
  let left = n;
  while (left > 0) {
    dt.setUTCDate(dt.getUTCDate() + 1);
    const wd = dt.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return { y: dt.getUTCFullYear(), mo: dt.getUTCMonth(), d: dt.getUTCDate() };
}

function addDays(y: number, mo: number, d: number, n: number): { y: number; mo: number; d: number } {
  const dt = new Date(Date.UTC(y, mo, d + n));
  return { y: dt.getUTCFullYear(), mo: dt.getUTCMonth(), d: dt.getUTCDate() };
}

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/** The due date from the priority line, at noon in the store's time zone:
    Same Day 0, Next Day 1, "N Business Days" +N weekdays, hours by the
    table, Emergency 0; else the Scheduled date printed on the .htm. */
export function serviceChannelDue(priority: string, scheduled: string, receivedMs: number, state: string): { dueMs: number | null; rule: string } {
  const tz = intakeTimeZone(state);
  const start = wallDay(receivedMs, tz);
  const p = priority || '';
  let day: { y: number; mo: number; d: number } | null = null;
  let rule = '';
  const bd = p.match(/(\d+)\s*business\s*days?/i);
  const hrs = p.match(/(\d+)\s*(?:hours?|hrs?)\b/i);
  if (/same\s*day/i.test(p)) {
    day = start;
    rule = 'same day';
  } else if (/next\s*day/i.test(p)) {
    day = addDays(start.y, start.mo, start.d, 1);
    rule = 'next day';
  } else if (bd) {
    day = addBusinessDays(start.y, start.mo, start.d, Number(bd[1]));
    rule = bd[1] + ' business days';
  } else if (hrs) {
    const h = Number(hrs[1]);
    const days = SC_HOURS_TO_DAYS[h] !== undefined ? SC_HOURS_TO_DAYS[h] : Math.ceil(h / 24);
    day = addDays(start.y, start.mo, start.d, days);
    rule = h + ' hours';
  } else if (/emergenc|urgent/i.test(p)) {
    day = start;
    rule = 'emergency';
  } else {
    const m = scheduled.match(/([A-Za-z]{3})[a-z]*\s+(\d{1,2}),\s+(\d{4})/);
    if (m && MONTHS[m[1].toLowerCase()] !== undefined) {
      day = { y: Number(m[3]), mo: MONTHS[m[1].toLowerCase()], d: Number(m[2]) };
      rule = 'scheduled date';
    }
  }
  if (!day) return { dueMs: null, rule: '' };
  return { dueMs: wallTimeToMs(day.y, day.mo, day.d, DUE_HOUR, 0, tz), rule };
}

export function parseServiceChannel(email: IntakeEmail): ParsedIntake {
  const out = blank(email.receivedMs);
  const subject = email.subject || '';
  const htm = String(email.htm || '');
  const text = htmlToTextSc(htm);
  const lines = text.split('\n');

  // Subject: New Service Request | Location ID: X | <priority> | <WO#> | <customer> | <city> | <state>
  const seg = subject.split('|').map((s) => s.trim());
  let woNumber = seg.find((s) => /^\d{6,}$/.test(s)) || '';
  if (!woNumber) {
    const m = text.match(/Tracking\s+Number\s*-\s*(\d+)/i);
    if (m) woNumber = m[1];
  }
  let customer = seg.length >= 5 ? seg[4] : '';
  if (!customer) {
    const i = lines.findIndex((l) => /^Tracking\s+Number/i.test(l));
    if (i > 0) customer = lines[i - 1];
  }
  const pick = pickIntakeClient(email.clientRules, 'servicechannel', customer);
  const client = pick.client;

  // Address block after "Location ID:" — name / street / (suite or "-") / "City ST zip".
  const CSZ = /^(.+?),?\s+([A-Za-z]{2})\s+(\d{5})(?:\s*[-–—]\s*\d{4})?\s*$/;
  let street = '';
  let city = '';
  let state = '';
  let zip = '';
  {
    const i = lines.findIndex((l) => /^Location\s+ID\s*:/i.test(l));
    if (i > -1) {
      const block = lines.slice(i + 1, i + 7);
      const ci = block.findIndex((l) => CSZ.test(l.trim()));
      if (ci > -1) {
        const m = block[ci].trim().match(CSZ)!;
        city = m[1].trim();
        state = m[2].toUpperCase();
        zip = m[3];
        street = block
          .slice(1, ci)
          .map((s) => s.trim())
          .filter((s) => s && s !== '-')
          .join(', ');
      }
    }
    if (!city) {
      const callerIdx = lines.findIndex((l) => /^Caller$/i.test(l));
      const scope = callerIdx > -1 ? lines.slice(0, callerIdx) : lines;
      const idx = scope.findIndex((l) => CSZ.test(l.trim()));
      if (idx > -1) {
        const m = scope[idx].trim().match(CSZ)!;
        city = m[1].trim();
        state = m[2].toUpperCase();
        zip = m[3];
        let s = (scope[idx - 1] || '').trim();
        if (s === '-' && idx >= 2) s = (scope[idx - 2] || '').trim();
        street = s === '-' ? '' : s;
      }
    }
  }

  // The bordered table: the 6 lines after the "Caller" header.
  let tradeRaw = '';
  let priority = '';
  let nteRaw = '';
  let scheduled = '';
  let caller = '';
  {
    const i = lines.findIndex((l) => /^Caller$/i.test(l));
    if (i > -1) {
      const cells = lines.slice(i + 1, i + 7);
      tradeRaw = cells[0] ?? '';
      // cells[1] is the category
      priority = cells[2] ?? '';
      nteRaw = cells[3] ?? '';
      scheduled = cells[4] ?? '';
      caller = cells[5] ?? '';
    }
  }

  let nte: number | null = null;
  {
    const m = nteRaw.match(/([\d,]+(?:\.\d{1,2})?)/);
    if (m) {
      const v = Number(m[1].replace(/,/g, ''));
      if (!isNaN(v)) nte = v;
    }
  }

  let description = '';
  {
    const m = text.match(/Problem\s+Description\s*:\s*([\s\S]*?)\n\s*Request\s+Created\s+By/i);
    if (m) description = m[1].split('\n').map((s) => s.trim()).filter(Boolean).join('\n');
  }

  let notes = '';
  {
    const m = text.match(/Location\s+Notes\s*([^\n]*)/i);
    if (m) notes = m[1];
  }
  const notesField = (label: string) => {
    const m = notes.match(new RegExp(reEsc(label) + '\\s*:\\s*([\\s\\S]*)', 'i'));
    if (!m) return '';
    const words = m[1].trim().split(/\s+/);
    const got: string[] = [];
    for (const w of words) {
      if (got.length >= 6) break;
      if (w.endsWith(':')) break;
      if (got.length && SC_NOTES_STOP.test(w)) break;
      got.push(w);
    }
    return got.join(' ').replace(/[,;:]+$/, '').trim();
  };
  const facilityManagerName = () => {
    for (const label of SC_FM_LABELS) {
      const v = notesField(label);
      if (!v) continue;
      if (/@/.test(v)) continue;
      if (/^[\d\s().+-]+$/.test(v)) continue;
      return v.replace(/\s{2,}/g, ' ').trim();
    }
    return '';
  };
  const nameFromCaller = (c: string) => {
    let s = String(c || '').trim();
    s = s.replace(/^FM\s*:\s*/i, '');
    s = s.split(/\s+-\s+|\s+\/\s+|\s+Phone\s*#/i)[0].trim();
    const em = s.match(/^([a-z0-9._-]+)@/i);
    if (em) s = em[1].split(/[._-]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    return s;
  };
  let afm = '';
  if (client && !SERVICECHANNEL_NO_AFM.includes(client)) {
    afm = facilityManagerName() || nameFromCaller(caller);
  }

  const trade = matchTradeList(tradeRaw, { electrical: 'Electric' }) || DEFAULT_TRADE;
  const due = serviceChannelDue(priority, scheduled, email.receivedMs, state);

  if (!/scalert\.com/i.test(email.from)) out.problems.push(`The sender is not scalert.com (${email.from}).`);
  if (!woNumber) out.problems.push('No work order number in the subject or the .htm file.');
  if (!htm) out.problems.push(`No TN….htm file attached (seen: ${(email.attachmentNames ?? []).join(', ') || 'none'}).`);
  if (!client) out.problems.push(intakeClientProblem('servicechannel', customer, pick));
  if (htm && (!city || !state || !zip)) out.problems.push('Could not read the address (city, state, ZIP).');

  Object.assign(out, {
    woNumber,
    clients: client ? [client] : [],
    store: client ? ((st) => (typeof st === 'function' ? st(customer) : (st ?? client)))(SERVICECHANNEL_STORE[client]) : '',
    street,
    city,
    state,
    zip,
    address: addressLine(street, city, state, zip),
    afm,
    nte,
    trade,
    description,
    dueMs: due.dueMs,
    priority,
  });
  out.ok = out.problems.length === 0;
  return out;
}

// ── OpenWrench ───────────────────────────────────────────────────────────────

/** "from <Client> has requested service" → our client. */
export const OPENWRENCH_CLIENTS: Record<string, string[]> = {
  hawkers: ['Hawkers'],
};

const US_STATES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT',
  delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL',
  indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT',
  nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
  'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA',
  'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT',
  vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY', 'puerto rico': 'PR',
};

function decodeEntities(s: string): string {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#x2F;/gi, '/')
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCharCode(Number(d)));
}

/** label cell → value cell, for every innermost two-cell row. */
function twoCellRows(html: string, brAs: string): Record<string, string> {
  const cell = (h: string) =>
    decodeEntities(String(h || '').replace(/<br\s*\/?>/gi, brAs).replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .replace(/\s+,/g, ',')
      .trim();
  const rows: Record<string, string> = {};
  const TR = /<tr\b[^>]*>((?:(?!<tr\b)[\s\S])*?)<\/tr>/gi;
  let t: RegExpExecArray | null;
  while ((t = TR.exec(html)) !== null) {
    const tds = [...t[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (tds.length !== 2) continue;
    const label = cell(tds[0]).toLowerCase();
    if (label && !(label in rows)) rows[label] = cell(tds[1]);
  }
  return rows;
}

export function parseOpenWrench(email: IntakeEmail): ParsedIntake {
  const out = blank(email.receivedMs);
  const subject = String(email.subject || '').replace(/\s+/g, ' ').trim();
  const html = String(email.html || '');
  const rows = twoCellRows(html, ', ');
  const row = (label: string) => rows[label.toLowerCase()] || '';
  const cellText = (h: string) =>
    decodeEntities(String(h || '').replace(/<br\s*\/?>/gi, ', ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim();

  let afm = '';
  let clientName = '';
  {
    const h = html.match(/<div[^>]*font-size:\s*22px[^>]*>([\s\S]*?)<\/div>/i);
    const line = cellText(h ? h[1] : html || email.text);
    const m = line.match(/^\s*(.*?)\s+from\s+(.+?)\s+has requested service/i);
    if (m) {
      afm = m[1].trim();
      clientName = m[2].trim();
    }
  }
  if (!clientName) {
    const m = subject.match(/\bfrom\s+(.+?)\s+at\s+/i);
    if (m) clientName = m[1].trim();
  }

  let woNumber = row('Work order number').replace(/\D/g, '');
  if (!woNumber) {
    const m = subject.match(/Work\s*Request\s*#?\s*(\d+)/i);
    if (m) woNumber = m[1];
  }

  const location = row('Location');
  let street = '';
  let city = '';
  let state = '';
  let zip = '';
  {
    const am = location.match(/^(.*?),\s*([^,]+?),\s*([A-Za-z .]+?)\s*,?\s*(\d{4,5})(?:-\d{4})?$/);
    if (am) {
      street = am[1].trim();
      city = am[2].trim();
      zip = am[4].padStart(5, '0');
      const st = am[3].trim();
      state = /^[A-Za-z]{2}$/.test(st) ? st.toUpperCase() : US_STATES[st.toLowerCase()] || st;
    } else street = location;
  }

  let nte: number | null = null;
  {
    const n = row('Not-to-exceed amount').match(/([\d,]+(?:\.\d+)?)/);
    if (n) {
      const v = Number(n[1].replace(/,/g, ''));
      if (!isNaN(v)) nte = v;
    }
  }

  const problemType = row('Problem type');
  const aliases = {
    electrical: 'Electric', door: 'Overhead Door', doors: 'Overhead Door', pest: 'Pest Control', landscape: 'Landscaping',
    lock: 'Locksmith', roof: 'Roofing', refrigerat: 'Refrigeration', plumb: 'Plumbing',
  };
  const ptParts = problemType.split(/\s+-\s+/);
  const trade = matchTradeList(ptParts.slice(1).join(' - '), aliases) || matchTradeList(ptParts[0], aliases) || DEFAULT_TRADE;

  // "Due At" is the store's local time ("01 Nov, 2026 02:57PM").
  let dueMs: number | null = null;
  {
    const m = row('Due At').match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*,?\s+(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*([AP]M)?)?/i);
    if (m && MONTHS[m[2].toLowerCase()] !== undefined) {
      let h = m[4] ? Number(m[4]) : 12;
      const mi = m[5] ? Number(m[5]) : 0;
      if (m[6]) {
        const pm = /p/i.test(m[6]);
        if (h === 12) h = pm ? 12 : 0;
        else if (pm) h += 12;
      }
      dueMs = wallTimeToMs(Number(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1]), h, mi, intakeTimeZone(state));
    }
  }

  const client = OPENWRENCH_CLIENTS[clientName.toLowerCase()] ?? null;
  if (!/openwrench\.co/i.test(email.from)) out.problems.push(`The sender is not openwrench.co (${email.from}).`);
  if (!/Awaiting Confirmation/i.test(subject) || !/Work Request/i.test(subject)) out.problems.push('Not a new work request.');
  if (!woNumber) out.problems.push('No work order number.');
  if (!client) out.problems.push(`Unknown OpenWrench client "${clientName}" (known: ${Object.keys(OPENWRENCH_CLIENTS).join(', ')}).`);

  Object.assign(out, {
    woNumber,
    clients: client ?? [],
    store: row('Store Id'),
    street,
    city,
    state,
    zip,
    address: addressLine(street, city, state, zip),
    afm,
    nte,
    trade,
    description: row('Work order title'),
    dueMs,
    priority: row('Priority level'),
  });
  out.ok = out.problems.length === 0;
  return out;
}

// ── Trulieve (Accelix) ───────────────────────────────────────────────────────

export function parseTrulieve(email: IntakeEmail): ParsedIntake {
  const out = blank(email.receivedMs);
  // The subject flattened to one line (the header wraps; a nbsp before the WO#).
  const subject = String(email.subject || '').replace(/\s+/g, ' ').trim();
  const rows = twoCellRows(String(email.html || ''), ' ');
  const row = (label: string) => rows[label.toLowerCase()] || '';

  let woNumber = '';
  {
    const m = subject.match(/New Assignment for WO:?\s*#?\s*([A-Z0-9]+(?:-[A-Z0-9]+)*)/i);
    if (m) woNumber = m[1];
  }
  if (!woNumber) woNumber = row('WO #').replace(/\s+/g, '');

  let street = '';
  let city = '';
  let state = '';
  let zip = '';
  {
    const m = subject.match(/\bat\s+(.+?),\s*([^,]+?),\s*([A-Za-z]{2})\s+(\d{5})(?:-\d{4})?(?:\s*,\s*USA)?\s*$/i);
    if (m) {
      street = m[1].trim();
      city = m[2].trim();
      state = m[3].toUpperCase();
      zip = m[4];
    } else {
      // Site row "FL - TAMARAC (5900 ROCK ISLAND RD)" (no ZIP there).
      const s = row('Site').match(/^([A-Za-z]{2})\s*-\s*(.+?)\s*\((.+)\)\s*$/);
      if (s) {
        state = s[1].toUpperCase();
        city = s[2].trim();
        street = s[3].trim();
      }
    }
  }

  const description = (
    [
      ['Brief Description', row('Brief Description')],
      ['Additional Details', row('Additional Details')],
      ['Comments', row('Comments')],
    ] as const
  )
    .filter(([, v]) => v)
    .map(([k, v]) => k + ': ' + v)
    .join('\n');

  const priority = row('Assignment Priority').replace(/[\p{Extended_Pictographic}️]/gu, '').replace(/\s+/g, ' ').trim();

  // Only an ORIGINAL Accelix new-assignment email (never our replies / forwards).
  if (!/noreply@us\.accelix\.com/i.test(email.from)) out.problems.push(`The sender is not noreply@us.accelix.com (${email.from}).`);
  if (/^\s*(re|fw|fwd)\s*:/i.test(subject.replace(/^[^A-Za-z]+/, ''))) out.problems.push('A reply or a forward, not a new assignment.');
  if (!/New Assignment for WO/i.test(subject)) out.problems.push('Not a "New Assignment for WO" email.');
  if (!woNumber) out.problems.push('No work order number.');

  Object.assign(out, {
    woNumber,
    clients: ['Trulieve'],
    store: 'Trulieve',
    street,
    city,
    state,
    zip,
    address: addressLine(street, city, state, zip),
    afm: row('Assigned By'),
    nte: null,
    trade: 'Handyman',
    description,
    priority,
    pdfName: String(woNumber || 'work-order').replace(/[\\/:*?"<>|#%]/g, '-') + '.pdf',
  });
  out.ok = out.problems.length === 0;
  return out;
}

// ── Corrigo (CorrigoPro alerts) ──────────────────────────────────────────────

/** 2026-12-08 (Elise) · WHICH client is the client records' business
    (`pickIntakeClient` on the name after "received from"); only the Store
    of a few stays here, keyed by the client's name (WKS and AMC read the
    "Requested By" line in `corrigoStore`). */
export const CORRIGO_STORE: Record<string, string> = {
  RMH: "Applebee's",
  'Learning Experience': 'The Learning Experience',
  "Basha's": 'Bashas',
  'Biscuit Ville': 'Biscuitville',
  "Wendy's Corp": "Wendy's",
};

function corrigoStore(client: string | null, requestedBy: string): string {
  if (!client) return requestedBy;
  if (client === 'WKS') {
    if (/^DEN\b/i.test(requestedBy)) return "Denny's";
    if (/^KKD\b/i.test(requestedBy)) return 'Krispy Kreme';
    if (/^WEN\b/i.test(requestedBy)) return "Wendy's";
    if (/^EPL\b/i.test(requestedBy)) return 'El Pollo Loco';
    return requestedBy;
  }
  if (client === 'AMC') return ('AMC Theatres ' + requestedBy).trim();
  return CORRIGO_STORE[client] ?? client;
}

const CORRIGO_PLUMBING_WORDS = ['plumb', 'water', 'drain', 'faucet', 'sink', 'toilet', 'leak', 'sewer', 'sewage', 'septic', 'pipe', 'backflow', 'grease trap', 'urinal'];

function htmlToTextCorrigo(html: string): string {
  return String(html || '')
    .replace(/<\s*(br|\/p|\/div|\/tr|\/li|\/h\d|\/td|\/th)\s*\/?>/gi, '\n')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/[ \t]+\n/g, '\n');
}

/** A trade named in the text (longest first), else "power" → Electric,
    plumbing words → Plumbing, else Handyman (Elise's rule). */
export function corrigoTrade(desc: string): string {
  const hay = String(desc || '').toLowerCase();
  for (const t of byLength(INTAKE_VALID_TRADES)) {
    if (new RegExp('\\b' + reEsc(t) + '\\b', 'i').test(hay)) return t;
  }
  if (/\bpower\b/.test(hay)) return 'Electric';
  for (const w of CORRIGO_PLUMBING_WORDS) if (hay.includes(w)) return 'Plumbing';
  return DEFAULT_TRADE;
}

export function parseCorrigo(email: IntakeEmail): ParsedIntake {
  const out = blank(email.receivedMs);
  const subject = String(email.subject || '');
  const html = String(email.html || '');
  let text = String(email.text || '');
  if (!text.trim() && html) text = htmlToTextCorrigo(html);
  text = text.replace(/\r/g, '');
  const hay = subject + '\n' + text;

  let woNumber = '';
  {
    let m = subject.match(CORRIGO_SUBJECT_RE);
    if (!m) m = subject.match(/work\s*order\s*#\s*([A-Za-z0-9.\-]+)/i);
    if (!m) m = text.match(/WORK\s*ORDER\s*#\s*([A-Za-z0-9.\-]+)/i);
    const written = (m?.[1] ?? '').replace(/\s+/g, ' ').trim().replace(/[.,;]+$/, '');
    woNumber = written.replace(/\s+/g, '');
    if (written !== woNumber) out.clientWoNumber = written;
  }
  // 2026-12-08 · the client is the name after "received from" (else the
  // body's Customer Name line), matched against the client records.
  const receivedFrom = (subject.replace(/\s+/g, ' ').match(/received\s+from\s+(.+)$/i)?.[1] ?? '').trim();
  const corrigoCustomer = receivedFrom || (text.match(/Customer\s+Name\s*:\s*([^\n]+)/i)?.[1] ?? '').trim();
  const pick = pickIntakeClient(email.clientRules, 'corrigo', corrigoCustomer);
  const client = pick.client;

  let nte: number | null = null;
  {
    let m = text.match(/DO\s+NOT\s+EXCEED\s+labor\s+and\s+materials\s+of\s*\$\s*([\d,]+(?:\.\d{2})?)/i);
    if (!m) m = text.match(/\bNTE\s*:?\s*\$\s*([\d,]+(?:\.\d{2})?)/i);
    if (m) {
      const n = Number(m[1].replace(/,/g, ''));
      if (!isNaN(n)) nte = n;
    }
  }

  let street = '';
  let city = '';
  let state = '';
  let zip = '';
  {
    const m = text.match(/Site\s+Address\s*:?\s*([^\n]+)/i);
    if (m) {
      const line = m[1].replace(/,\s*US\s*$/i, '').trim();
      const am = line.match(/^(.*?),\s*([^,]+?),\s*([A-Z]{2})\s+(\d{5}(?:-\d{4})?)/);
      if (am) {
        street = am[1].trim();
        city = am[2].trim();
        state = am[3];
        zip = am[4];
      } else street = line;
    }
  }

  let requestedBy = '';
  {
    const m = text.match(/Requested\s+By\s*:?\s*([^\n]+)/i);
    if (m) requestedBy = m[1].trim();
  }

  // The description: between the "Problem" and "Details" headers, read from
  // the html so each line of the Problem section stays on its own line.
  let description = '';
  {
    const htmlText = htmlToTextCorrigo(html).replace(/\r/g, '');
    const i = htmlText.search(/\bProblem\b/i);
    const j = htmlText.search(/\bDetails\b/i);
    if (i > -1 && j > i) {
      description = htmlText
        .slice(i + 'Problem'.length, j)
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .filter((l) => !/^-{3,}$/.test(l))
        .join('\n')
        .trim();
    }
  }

  // "On-Site By: 11/30/26 2:00 PM" — the store's local time.
  let dueMs: number | null = null;
  {
    const m = text.match(/On-?Site\s+By\s*:?\s*(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    if (m) {
      const [mo, da, yrRaw] = m[1].split('/').map(Number);
      const yr = yrRaw < 100 ? yrRaw + 2000 : yrRaw;
      let hr = Number(m[2]) % 12;
      if (/PM/i.test(m[4])) hr += 12;
      const ms = wallTimeToMs(yr, mo - 1, da, hr, Number(m[3]), intakeTimeZone(state));
      if (!isNaN(ms)) dueMs = ms;
    }
  }

  const store = corrigoStore(client, requestedBy);

  if (!woNumber) out.problems.push('No "work order #…" number in the subject or the body.');
  if (!client) out.problems.push(intakeClientProblem('corrigo', corrigoCustomer, pick));

  Object.assign(out, {
    woNumber,
    clients: client ? [client] : [],
    store,
    street,
    city,
    state,
    zip,
    address: addressLine(street, city, state, zip),
    nte,
    trade: corrigoTrade(description),
    description,
    dueMs,
    dueIsSla: true,
  });
  // Only a work order email files (Elise, 2026-12-02): "… work order #X
  // received from <client>". CorrigoPro's other mail on a work order ("DO NOT
  // REPLY - A new message from … concerning the work order #X", updates) also
  // names the number and the client but carries no Problem, NTE or On-Site By;
  // one created R009-000267 empty. Skipped, not an error. The word "new" is not
  // asked: some work order subjects leave it out (the n8n note).
  if (!corrigoIsWorkOrderSubject(subject)) out.skip = 'Not a new work order (the subject does not read "work order #… received from …").';
  out.ok = out.skip === null && out.problems.length === 0;
  return out;
}

/** "work order #<number> received from". The client may type a space beside
    the number's dash ("#6107 -0075", Vuori, 2026-12-30): it is one number.
    The WO # is filed without the space, the Client WO # as written. Only digits may follow such a dash. */
const CORRIGO_SUBJECT_RE = /work\s*order\s*#\s*([A-Za-z0-9.\-]+(?:\s*-\s*\d[A-Za-z0-9.\-]*)*)\s+received\s+from\b/i;

/** CorrigoPro's work order email: "The new Regular work order #R009-000267
    received from Pollo Campero" (the subject may arrive folded on two lines). */
export function corrigoIsWorkOrderSubject(subject: string): boolean {
  const s = String(subject || '').replace(/\s+/g, ' ').trim();
  if (/\bconcerning\b|\bmessage\b/i.test(s)) return false;
  return CORRIGO_SUBJECT_RE.test(s);
}

// ── SeamGo (alerts@seamgofm.com, Parse Email - SeamGo) ───────────────────────

/** 2026-12-08 (Elise) · the work order number's prefix names the client on
    its record ("SeamGo work order prefix"); only a fixed Store stays here,
    keyed by the client's name (else the card's Client row). */
export const SEAMGO_STORE: Record<string, string> = {
  'Riser Fitness': 'Club Pilates',
  'Portland Leather': 'Portland Leather',
};

/** Priority → the due date, that many days after the email arrived. */
export const SEAMGO_PRIORITY_DAYS: Record<string, number> = { P1: 0, P2: 1, P3: 3, P4: 7 };

/** Tabs are kept: Portland Leather's Location row is tab-separated. */
function htmlToTextSeamGo(html: string): string {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\s*(br|\/p|\/div|\/tr|\/li|\/h\d|\/td|\/th)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&middot;|&#183;/gi, '·')
    .replace(/&mdash;|&#8212;/gi, '—')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{2,}/g, '\n');
}

export function parseSeamGo(email: IntakeEmail): ParsedIntake {
  const out = blank(email.receivedMs);
  const subject = String(email.subject || '');
  const text = email.html ? htmlToTextSeamGo(email.html) : String(email.text || '').replace(/\r/g, '');
  // "Label" on one line, its value on the next (the card's table).
  const row = (label: string) => {
    const m = text.match(new RegExp('(?:^|\\n)[ \\t]*' + reEsc(label) + '[ \\t]*:?[ \\t]*\\n?[ \\t]*([^\\n]+)', 'i'));
    return m ? m[1].trim() : '';
  };

  // The number: the subject's tail ("…: SUN-UJ-UJ-51-161"), else the Work Order row.
  let woNumber = '';
  {
    const m = subject.match(/:\s*([A-Z0-9]+(?:-[A-Z0-9]+)+)\s*$/i);
    if (m) woNumber = m[1];
  }
  if (!woNumber) woNumber = row('Work Order');
  woNumber = woNumber.trim();

  const prefix = (woNumber.split('-')[0] || '').toUpperCase();
  const pick = pickIntakeClient(email.clientRules, 'seamgo', prefix);
  const client = pick.client;

  const location = row('Location');
  const contact = row('Contact');
  const priority = row('Priority');
  const category = row('Category');

  // "street, city, ST, zip" (SUN / RFT), "street<TAB>city<TAB>ST<TAB>zip", or
  // "street city ST zip" (PLG) — there the city is glued to the street and the
  // last word is taken as the city, as n8n guessed before asking the map.
  let street = '';
  let city = '';
  let state = '';
  let zip = '';
  {
    const tabs = location.split('\t').map((s) => s.trim()).filter(Boolean);
    const loc = location.replace(/\s+/g, ' ').trim();
    let am: RegExpMatchArray | null;
    if (tabs.length >= 4) {
      street = tabs.slice(0, -3).join(' ');
      city = tabs[tabs.length - 3];
      state = tabs[tabs.length - 2].toUpperCase();
      zip = tabs[tabs.length - 1].replace(/-\d{4}$/, '').padStart(5, '0');
    } else if ((am = loc.match(/^(.*?),\s*([^,]+?),\s*([A-Za-z]{2})\s*,?\s*(\d{4,5})(?:-\d{4})?$/))) {
      street = am[1].trim();
      city = am[2].trim();
      state = am[3].toUpperCase();
      zip = am[4].padStart(5, '0');
    } else if ((am = loc.match(/^(.*?)\s+([A-Za-z]{2})\s+(\d{4,5})(?:-\d{4})?$/))) {
      state = am[2].toUpperCase();
      zip = am[3].padStart(5, '0');
      const words = am[1].trim().split(' ');
      city = words.length > 1 ? (words.pop() as string) : '';
      street = words.join(' ');
    } else street = loc;
  }

  // The contact's name only (the phone after "·" is dropped).
  const afm = contact.split(/\s*[·•|]\s*/)[0].replace(/[\d()\-\s]+$/, '').trim();

  let nte: number | null = null;
  {
    const n = row('NTE').match(/([\d,]+(?:\.\d{2})?)/);
    if (n) {
      const v = Number(n[1].replace(/,/g, ''));
      if (!isNaN(v)) nte = v;
    }
  }

  // After the "Description" heading, up to "View Work Order".
  let description = '';
  {
    const i = text.search(/(?:^|\n)[ \t]*Description[ \t]*\n/i);
    if (i > -1) {
      let rest = text.slice(i).replace(/^[\s\S]*?Description[ \t]*\n/i, '');
      const e = rest.search(/(?:^|\n)[ \t]*View\s+Work\s+Order/i);
      if (e > -1) rest = rest.slice(0, e);
      description = rest.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
    }
  }

  const trade = matchTradeList(category, { electrical: 'Electric', door: 'Overhead Door', doors: 'Overhead Door', general: 'Handyman' }) || DEFAULT_TRADE;

  // Due: the arrival day + the priority's days, at noon in the store's time zone.
  let dueMs: number | null = null;
  let priorityCode = '';
  {
    const pm = priority.match(/\bP\s*([1-4])\b/i);
    if (pm) priorityCode = 'P' + pm[1];
    const days = SEAMGO_PRIORITY_DAYS[priorityCode];
    if (days !== undefined) {
      const tz = intakeTimeZone(state);
      const start = wallDay(email.receivedMs, tz);
      const day = new Date(Date.UTC(start.y, start.mo, start.d + days));
      dueMs = wallTimeToMs(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 12, 0, tz);
    }
  }

  if (!/seamgofm\.com/i.test(email.from)) out.problems.push(`The sender is not seamgofm.com (${email.from}).`);
  if (!woNumber) out.problems.push('No work order number in the subject or the email.');
  else if (!client) out.problems.push(intakeClientProblem('seamgo', prefix, pick));

  Object.assign(out, {
    woNumber,
    clients: client ? [client] : [],
    store: (client && SEAMGO_STORE[client]) || row('Client'),
    street,
    city,
    state,
    zip,
    address: addressLine(street, city, state, zip),
    afm,
    nte,
    trade,
    description,
    dueMs,
    priority,
  });
  out.ok = out.problems.length === 0;
  return out;
}

export const EMAIL_INTAKE_PARSERS: Record<EmailIntakeSource, (email: IntakeEmail) => ParsedIntake> = {
  seven_eleven: parseSevenEleven,
  servicechannel: parseServiceChannel,
  openwrench: parseOpenWrench,
  trulieve: parseTrulieve,
  corrigo: parseCorrigo,
  seamgo: parseSeamGo,
};

/** The email as plain text, for the copy kept on the work order. */
export function intakeEmailText(email: IntakeEmail): string {
  if (email.htm) return htmlToTextSc(email.htm);
  if (email.html) return htmlToTextCorrigo(email.html).replace(/\n{3,}/g, '\n\n').trim();
  return (email.text || '').trim();
}

// ── The panel ────────────────────────────────────────────────────────────────

export type EmailIntakeOutcome = 'created' | 'duplicate' | 'skipped' | 'error';

export const EMAIL_INTAKE_OUTCOME_LABEL: Record<EmailIntakeOutcome, string> = {
  created: 'Work order created',
  duplicate: 'Already in OBI',
  skipped: 'Not a new work order',
  error: 'Not filed',
};

export interface EmailIntakeMessageRow {
  id: string;
  received_at: string | null;
  subject: string;
  outcome: EmailIntakeOutcome;
  wo_number: string | null;
  /** The work order (created or already there), for a link. */
  task_wo: string | null;
  note: string | null;
  processed_at: string;
}

export interface EmailIntakeMailbox {
  email: string;
  connected_by: string | null;
  connected_at: string;
  last_error: string | null;
}

export interface EmailIntakeSourceOverview {
  source: EmailIntakeSource;
  name: string;
  enabled: boolean;
  rule: string;
  /** The mailbox it reads. */
  mailbox: string;
  mailbox_connected: boolean;
  last_run_at: string | null;
  last_run_note: string | null;
  last_run_ok: boolean | null;
  counts: Record<EmailIntakeOutcome, number>;
  recent: EmailIntakeMessageRow[];
}

export interface EmailIntakeOverview {
  /** GMAIL_OAUTH_CLIENT_ID / SECRET are on the server. */
  oauth_set: boolean;
  mailboxes: EmailIntakeMailbox[];
  source: EmailIntakeSourceOverview;
  can: { edit: boolean };
}
