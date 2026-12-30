// Seed — loads seed/clickup-data.json → rows, per SPRINT1-SPEC §4.
// Idempotent: TRUNCATE … RESTART IDENTITY CASCADE, then insert. Re-seeding is safe.
//
// Run via `npm run db:seed` (short-lived: connects to DATABASE_URL, writes,
// exits). Refuses a non-localhost DATABASE_URL unless ALLOW_SEED spells its
// <host>/<database> (W3-14, seedGuard.ts; the name alone would not do, every
// Neon branch's database is `neondb`) — decided before any pool exists.
// Warns when DATABASE_URL_UNPOOLED names some other database: the migrate
// half of `npm run setup` reads that variable first, this seed never does.
// Writes the `seeded` marker (app_meta, migration 0082) as its LAST step,
// which the DEMO_MODE sign-in reads (W4-11).

import { exec, query, closePool, connectionString } from './client.js';
import { seedAllowed } from './seedGuard.js';
import { describeSeedUnpooledMismatch } from './migrateLedger.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { REQUEST_HIDDEN_STATUS_NAMES, RETIRED_FIELD_LABELS, STATUS_GROUP_BY_TYPE, WO_CREATE_DEFAULT_KEYS, WO_CREATE_REQUIRED_KEYS,cicoMethodText, clientUnsafeDefaultBagKeys, type StatusGroup } from '@theone/shared';
// S5 · the demo-state anchors below are computed with the SAME business-time
// arithmetic the obligation engine evaluates with, so the seeded tiers are
// exact rather than approximated by calendar offsets — a 4-business-hour clock
// has a tier-2 window only four business hours wide, which no "n days ago"
// subtraction can hit reliably. Relative path because this is dev-only tooling
// run by tsx; the module is dependency-free by design (see its header).
import {
  subBusinessMs,
  diffBusinessMs,
  businessHours,
  easternWallToInstant,
  toWall,
} from '../../../apps/api/src/lib/businessTime.js';

// ── Source data ──────────────────────────────────────────────────────────────
interface ClickupStatus { name: string; type: string; order: number; color: string }
interface ClickupField { name: string; type: string; options?: string[] }
interface ClickupList { name: string; tasks: number }
interface ClickupFolder { folder: string; lists: ClickupList[] }
interface ClickupPerson { name: string; initials: string; role: string; email: string }
interface ClickupTask {
  id: string;
  name: string;
  status: string;
  list: string;
  created: string;
  due: string;
  assignees: string[];
  tags: string[];
  priority: string | null;
  fields: Record<string, unknown>;
}
interface ClickupData {
  statuses: ClickupStatus[];
  fields: ClickupField[];
  taskSamples: ClickupTask[];
  routing: ClickupFolder[];
  people: ClickupPerson[];
}

const DATA_PATH = fileURLToPath(new URL('../seed/clickup-data.json', import.meta.url));
const data: ClickupData = JSON.parse(readFileSync(DATA_PATH, 'utf8'));

// ── Helpers ──────────────────────────────────────────────────────────────────
async function insertId(sql: string, params: unknown[]): Promise<string> {
  const res = await query<{ id: string }>(sql, params);
  return res.rows[0].id;
}

function slug(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '.');
}

/** Non-canonical sample status strings → canonical status name. The legacy
    ClickUp/Ecotrak vocabulary (lowercase, '!!'-prefixed) maps onto the
    operational vocabulary here, so older seed sections and sample data keep
    resolving after the S8 rename. */
const STATUS_ALIAS: Record<string, string> = {
  // 0148 · the Emergency status is gone; an emergency is the checkbox.
  'emergency': 'Open',
  'Emergency': 'Open',
  'assessment scheduled': 'Assessment Sched',
  'job scheduled': 'Job Sched',
  'pm scheduled': 'PM Sched',
  'assessment ongoing': 'On Site (Assessment)',
  'job ongoing': 'On Site (Job)',
  'return trip needed': 'Return Trip Needed',
  'waiting for quote': 'Waiting for Quote',
  'quote ready': 'Quote Ready',
  'waiting for parts': 'Waiting for Parts',
  'please order parts': 'Please Order Parts',
  '!! waiting for advice': 'Waiting for Advice',
  '!! waiting for approval': 'Waiting for Approval',
  'approved': 'Approved',
  '!! approved': 'Approved',
  '!! ready to invoice': 'Ready to Invoice',
  'done/incurred': 'Done',
  '<< invoiced not paid >>': 'Invoiced Not Paid',
  'invoiced': 'Invoiced',
  '!! canceled/postponed': 'Cancelled / Postponed',
  'canceled': 'Cancelled / Postponed',
};

function firstLine(text: string | undefined, fallback: string): string {
  if (!text) return fallback;
  const line = text.split('\n').map((l) => l.trim()).find((l) => l.length > 0);
  if (!line) return fallback;
  return line.length > 120 ? line.slice(0, 120) : line;
}

function toNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function toDate(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

/** For datetime bag fields: keep the time when the export has one ('YYYY-MM-
    DDTHH:MM'), fall back to the bare date when it does not. */
function toDateTime(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return s.slice(0, 16);
  return toDate(s);
}

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v);
  return s.length > 0 ? s : null;
}

// ── Vendors (§4.7) ───────────────────────────────────────────────────────────
const VENDORS: { name: string; trades: string[]; phone: string | null; city: string; state: string }[] = [
  { name: 'Eon Electric', trades: ['Electric'], phone: '(801) 615-1560', city: 'Provo', state: 'UT' },
  { name: 'AAA Plumbing', trades: ['Plumbing'], phone: null, city: 'San Antonio', state: 'TX' },
  { name: 'O5 Plumbing', trades: ['Plumbing'], phone: '(210) 899-2474', city: 'San Antonio', state: 'TX' },
  { name: "Don's Electrical & Handyman Service", trades: ['Electric', 'Handyman'], phone: null, city: 'Mankato', state: 'MN' },
  { name: 'Nick Handyman', trades: ['Handyman'], phone: null, city: 'Medford', state: 'MA' },
  { name: 'Seeder and Son', trades: ['Handyman', 'Roofing'], phone: null, city: 'Saint Louis', state: 'MO' },
  { name: 'Electrical Services LLC', trades: ['Electric'], phone: null, city: 'Mankato', state: 'MN' },
  { name: 'Amigo Appliance', trades: ['Appliance'], phone: null, city: 'Manteca', state: 'CA' },
  // S3 — the refrigeration tech on WO-39403's Quo thread (§S3 seed, below).
  { name: 'Gulf Coast Refrigeration LLC', trades: ['Refrigeration'], phone: '(409) 555-0143', city: 'Galveston', state: 'TX' },
];

const QUO_VENDOR_NAME = 'Gulf Coast Refrigeration LLC';
const QUO_WO_NUMBER = 'WO-39403';

// ── S3 · the demo Quo thread (copy + timestamps VERBATIM from the approved
//    Messages comp, messages-comp.tpl.html) ───────────────────────────────────
//
// Timestamps are stored as absolute UTC instants and the API renders them back
// as ISO-8601 UTC, so "2026-07-15T09:12:00Z" is what the comp shows as
// "Jul 15 · 09:12" — no timezone maths anywhere in the chain.
//
// Transcripts are seeded at FULL length: the comp shows the first two lines and
// derives "18 more lines" / "9 more lines" from the remaining entries, so the
// arrays below must hold 2 + 18 = 20 and 2 + 9 = 11 entries respectively.
const TECH = 'Gulf Coast';
const DISP = 'M. Hammond';

const CALL_1_TRANSCRIPT: { speaker: string; line: string }[] = [
  { speaker: TECH, line: "I'm out front at the Seawall store — who do I see about getting into the back stockroom?" },
  { speaker: DISP, line: "Ask for Dana at the counter, she's expecting you. What's the case reading when you get eyes on it?" },
  { speaker: TECH, line: "Give me two minutes, I'm walking it now." },
  { speaker: DISP, line: "Take your time — it's the standing freezer on the customer-facing side, the ice cream door." },
  { speaker: TECH, line: 'Got it. Door gasket looks fine, no frost on the seal.' },
  { speaker: DISP, line: 'Store manager says it started Sunday overnight.' },
  { speaker: TECH, line: 'That tracks. Display shelf is reading +18, should be sitting at zero.' },
  { speaker: DISP, line: 'Is the product still salvageable?' },
  { speaker: TECH, line: "Top two racks are soft. They'll want to pull those." },
  { speaker: DISP, line: "I'll note it on the WO. Any noise off the condenser?" },
  { speaker: TECH, line: "Nothing — and that's the part I don't like. Fan should be running with the coil this cold." },
  { speaker: DISP, line: "So it's stuck in defrost?" },
  { speaker: TECH, line: "Looks that way. Coil's iced over solid, front to back." },
  { speaker: DISP, line: 'Can you pull the panel and confirm before you price anything?' },
  { speaker: TECH, line: "Doing that now. I'll send photos once I have the coil open." },
  { speaker: DISP, line: 'Send them to this number and they land straight on the work order.' },
  { speaker: TECH, line: "Will do. Give me an hour on the diagnosis — it's a full defrost cycle to clear the ice." },
  { speaker: DISP, line: "That's fine, the store is 24h so there's no access window to worry about." },
  { speaker: TECH, line: 'One more thing — is this the same 7-Eleven that had the walk-in last spring?' },
  { speaker: DISP, line: "Same store, different box. I'll pull that history and text you the old WO number." },
];

const CALL_2_TRANSCRIPT: { speaker: string; line: string }[] = [
  { speaker: DISP, line: 'Running your $1,450 into the client quote at $2,890 — anything else on the coil clean?' },
  { speaker: TECH, line: "That covers it. Hold Thursday for me and I'll pull the motor off the shelf Wednesday night." },
  { speaker: DISP, line: 'Start kit included in that number?' },
  { speaker: TECH, line: 'Included. Motor, start kit and the full clean, one trip.' },
  { speaker: DISP, line: 'How long are you on site Thursday?' },
  { speaker: TECH, line: "Four hours, maybe five if the drain line's packed." },
  { speaker: DISP, line: "Bill the drain line separately if it is — don't eat it." },
  { speaker: TECH, line: 'Understood.' },
  { speaker: DISP, line: "Quote goes to 7-Eleven this morning. They're usually 48 hours." },
  { speaker: TECH, line: "If it slips past Thursday I'm into next week — I have a PM route Friday." },
  { speaker: DISP, line: "Noted. I'll flag it urgent on our side." },
];

const QUO_CALLS: {
  direction: 'in' | 'out';
  duration_seconds: number;
  ai_summary: string;
  transcript: { speaker: string; line: string }[];
  occurred_at: string;
}[] = [
  {
    direction: 'in',
    duration_seconds: 272, // 4m 32s
    ai_summary: 'Tech on site, freezer stuck in defrost, needs assessment access.',
    transcript: CALL_1_TRANSCRIPT,
    occurred_at: '2026-07-15T09:12:00Z',
  },
  {
    direction: 'out',
    duration_seconds: 125, // 2m 05s
    ai_summary: 'Confirmed scope and pricing, tech holding Thursday slot.',
    transcript: CALL_2_TRANSCRIPT,
    occurred_at: '2026-07-16T10:02:00Z',
  },
];

// The comp's thread carries FIVE quo_message rows — four plain SMS plus one MMS
// — and its own right rail counts them as "Texts 5 · Photos 2". So `texts` is
// every message row and `photos` is the total media count; that is the comp's
// arithmetic, reproduced exactly. (The S3 brief's "5 texts + 1 MMS = 6 rows"
// double-counts the MMS: adding a sixth bubble would put copy on screen that the
// founder never approved. Flagged for the orchestrator.)
const QUO_MESSAGES: {
  direction: 'in' | 'out';
  body: string;
  media: { name: string; label: string }[];
  occurred_at: string;
}[] = [
  {
    direction: 'in',
    body: "On site. Freezer's stuck in defrost, coil is iced solid. Getting photos now.",
    media: [],
    occurred_at: '2026-07-15T09:34:00Z',
  },
  {
    direction: 'in',
    body: 'Coil and the case temp — reading +18°F at the display shelf.',
    media: [
      { name: 'coil-iced.jpg', label: 'Coil' },
      { name: 'case-temp.jpg', label: 'Case' },
    ],
    occurred_at: '2026-07-15T09:41:00Z',
  },
  {
    direction: 'out',
    body: "Got them. Can you price out motor + start kit while you're there?",
    media: [],
    occurred_at: '2026-07-15T10:02:00Z',
  },
  {
    direction: 'in',
    body: 'Condenser fan motor seized. Motor + start kit + full coil clean. $1,450 parts+labor my side, 1 day, need approval before Thursday.',
    media: [],
    occurred_at: '2026-07-15T16:48:00Z',
  },
  {
    direction: 'out',
    body: "Confirmed — quote's with 7-Eleven for approval. Hold Thursday, I'll call you the second it lands.",
    media: [],
    occurred_at: '2026-07-16T10:08:00Z',
  },
];

// ── S4 · ROLES ───────────────────────────────────────────────────────────────
// Role gates ship before auth (S5): until then `principal.role` IS the
// permission. The ClickUp export only knows admin/member/owner, so the operating
// hierarchy is applied here — and migration 0003 carries the SAME statements for
// a pgdata that is migrated but never re-seeded. Keep the two in step.
//   quote create/edit  : senior_om | atl | tl | am | admin
//   quote approve/send :             atl | tl | am | admin
const ROLE_BY_NAME: Record<string, string> = {
  'Jordan Brown': 'admin', // default X-Actor-Id principal
  Elise: 'atl', // approves and sends
  'Matt Hammond': 'senior_om', // builds the quotes — WO-39403's dispatcher
  'Peter Hope': 'am',
  'Zach Malden': 'tl',
};
/** Everyone else: a plain ClickUp 'member' is a dispatcher/OM — BELOW the
 *  builder gate, which is what makes the 403 path testable. 'owner' is admin. */
const ROLE_BY_CLICKUP_ROLE: Record<string, string> = { member: 'om', owner: 'admin' };

// ── S5 · SUPER ADMINS ────────────────────────────────────────────────────────
// The four accounts that can reach the admin console. Migration 0004 carries
// the SAME statements for a pgdata that is migrated but never re-seeded; this
// seed TRUNCATEs principal, so without this block a fresh `npm run setup`
// would boot with no super admin at all and nobody could ever create one.
// Keep the two in step.
//
// Elise and Jordan come from the ClickUp export, so their rows are adjusted in
// place (real address, admin role, super-admin flag) rather than duplicated.
const SUPER_ADMIN_BY_NAME: Record<string, { email: string }> = {
  Elise: { email: 'eliseam@byblosvista.com' },
  'Jordan Brown': { email: 'jordan@byblosvista.com' },
};
// Jeff and Jack have no seeded counterpart. They land as 'invited': the row is
// the invitation, and the display names are placeholders the Users screen can
// correct — better than inventing surnames.
const EXTRA_SUPER_ADMINS: { name: string; email: string; initials: string }[] = [
  { name: 'Jeff S', email: 'jeffs@byblosvista.com', initials: 'JS' },
  { name: 'Jack', email: 'jack@byblosvista.com', initials: 'J' },
];

// ── S7 · THE CURATED FIELD CATALOGUE ─────────────────────────────────────────
// The field_def table used to mirror the ClickUp export verbatim: 102 defs whose
// key AND label were the raw ClickUp name ("16. Client NTE 🔴"). The catalogue is
// now curated: the fields the team actually runs on, in the order the admin wants
// them shown (position = array index = the admin default order; user_pref lets
// each user override it for themselves).
//
// THE KEY NEVER CHANGES. `key` is the address inside task.fields — the detail
// cards (web lib/fields.ts FIELD), saved views and the audit trail all hold it —
// so a curated field that existed in ClickUp keeps its ugly key and gets a clean
// LABEL. Only genuinely new fields get clean keys. Renaming in the admin console
// edits the label for the same reason.
//
// Types use OUR field_type enum directly (no FIELD_TYPE_MAP hop):
//   text → short_text · long text → long_text · $ → currency · link → url
//   people → users · function → formula · address → location · phone (0007)
//
// `options: null` on a dropdown = vocabulary comes from the ClickUp export
// (Client, Trade — the founder will refine them in Admin › Custom fields).
// `options: []` = deliberately empty until the founder supplies values (MoD Call).
interface CuratedField {
  key: string;
  label: string;
  type: string;
  options?: string[] | null;
}

// FM companies — transcribed from the founder's ClickUp dropdown screenshots
// (2026-08). One entry at the top of the sixth screenshot was cut off and is
// missing here; it can be re-added in Admin › Custom fields.
const FM_OPTIONS = [
  'JDE', 'RCS', 'FmUSA', 'RSM365', 'Envirousa', 'Broadway National', 'DMG',
  'AAFM', 'Trillium', 'Safety', 'RKB', 'MaintenX', 'Titan', 'Davaco', 'KFM24',
  'Nest', 'MRA', 'Brandpoint', 'Branded', 'PRS', 'Powerhouse', 'Vanguard',
  'FrontStreet', 'HFS', 'TrueSource', 'EMCOR', "Grimaldi's", 'RMM', 'Laser',
  'Vixxo', 'Ferrandino & Son', 'Advanced', 'ED Shelman', 'Pet Supermarket',
  'Lessen', 'Outback Steakhouse', 'Dynamic', 'Vuori', 'RESQ', 'POWEER', 'TCG',
  'KBS', 'TFG', 'DWM', 'AG', 'FEON', 'OS', 'AllSystems', 'EVO', 'KINDERCARE',
  'ONO-BBQ', 'AMERCO', 'HMCB', 'OAP', 'MACYS', 'Board room salon', 'REPI',
  'Toy Factory', 'CSH', 'Extra Space', 'CCC', 'CHEESECAKE FACTORY', 'HERO',
  'Bashas', 'FedEx', 'JRSK', 'Rural King', '23rd Goup', 'Ralph Lauren', 'RMH',
  'COLT', 'EMM', 'Charter Foods', 'Freshco', 'Baldor Foods', 'Patriot',
  'Honeywell', 'Impact', 'GHC', 'BOSS', 'Uncommon Brands', 'Swig Stores', 'AFS',
  'First Watch', 'MOD Pizza', 'PCRK', 'TDS', 'Flynn', 'Riser Fitness', 'solt',
  'SeamGo', 'Portland Leather', 'Mobettahs', 'Puttshack', 'Habit Burger', 'WKS',
  'AMC', 'Giant Oil', 'RedRoof', 'SizzlingPlatter', 'Learning', 'SunHoldings',
  '7-Eleven', 'Canteen', "Mimi'sCafe", 'OReilly', "Wendy's", 'DinTai',
  'NETLeaseCapital', 'CarMart', 'Avolta', 'InnovativeRenalCare', 'Biscuitville',
  'QDOBA', 'AMP', 'SHEER', 'rf', 'irc', 'BKR', 'FiveGuys', 'nets',
  'GreenThumbIndustries', 'emc', 'riser', 'DoorDash', 'irz', 'bia',
  'PlannedParentHood', 'OXXO', 'RFM',
];

const US_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL',
  'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT',
  'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI',
  'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY', 'DC',
];

const CURATED_FIELDS: CuratedField[] = [
  { key: '✅ Client AFM',            label: 'Client AFM',           type: 'short_text' },
  { key: '1. Not Fully Paid',        label: 'Not Fully Paid',       type: 'checkbox' },
  { key: 'No Cost',                  label: 'No cost',              type: 'checkbox' }, // 0198 · Ops Completed asks for no payment
  { key: 'No Charge',                label: 'No charge',            type: 'checkbox' }, // 0228 · no quote asked; Client Quote reads No Charge
  // Rule 2.5.1 (0034): the Emergency flag — red across every view. KEEP IN
  // STEP with migration 0034.
  { key: 'Emergency',                label: 'Emergency',            type: 'checkbox' },
  // Rules 7.3.1–7.3.3 (0038): the Escalated flag — amber across every view,
  // pinned to the top of the inbox. KEEP IN STEP with migration 0038.
  { key: 'Escalated',                label: 'Escalated',            type: 'checkbox' },
  // Rule 11.3.4 (0061): the BFI checkbox — Ops Completed asks for a before
  // photo and a sign-off instead of an after photo. KEEP IN STEP with 0061.
  { key: 'Bill For Incurred',        label: 'Bill For Incurred',    type: 'checkbox' },
  { key: '12. Bad quote',            label: 'Bad Quote',            type: 'checkbox' },
  // 2026-10-22 (0094): the Finances profitability exception and the Penalties
  // section (shared managerFlags.ts). KEEP IN STEP with migration 0094.
  { key: 'Profitability Exception',       label: 'Profitability Exception', type: 'checkbox' },
  { key: 'Profitability Exception Notes', label: 'Manager Notes',           type: 'long_text' },
  { key: 'Penalty',                  label: 'Penalty',              type: 'checkbox' },
  { key: 'Late Quote',               label: 'Late Quote',           type: 'checkbox' },
  { key: 'Missed ETA',               label: 'Missed ETA',           type: 'checkbox' },
  { key: 'Recall',                   label: 'Recall',               type: 'checkbox' },
  { key: 'Penalty Description',      label: 'Manager Description',  type: 'long_text' },
  { key: '16. Client NTE 🔴',        label: 'Client NTE',           type: 'currency' },
  { key: '17. Address',              label: 'Address',              type: 'location' },
  { key: '20. Last Update',          label: 'Last Update',          type: 'long_text' }, // 0191: several lines
  { key: '21. Comp',                 label: 'Comp',                 type: 'dropdown', options: ['SFM', 'BKR'] }, // 0134: AF, TPM and EDS closed; 0137: RF
  // The visit log's vocabulary (0021): a visit's type is picked when the visit
  // is logged, and this field MIRRORS the latest visit — empty means no visit
  // yet, which feeds the dashboard's "No visit logged" card. Migration 0021
  // adds 'Return trip' to an already-seeded database — keep the two in step.
  { key: 'Visit Type',               label: 'Visit Type',           type: 'dropdown', options: ['Assessment', 'Job', 'Return trip'] },
  { key: '22. FM',                   label: 'FM',                   type: 'dropdown', options: FM_OPTIONS },
  { key: '24. Sign-Off Link',        label: 'Sign-Off Link',        type: 'short_text' },
  { key: '25. IVR Link',             label: 'IVR Link',             type: 'short_text' },
  { key: '29. PDF Link',             label: 'PDF Link',             type: 'short_text' },
  // 0176 (Elise, 2026-11-30): back from 0121's retirement, read from ClickUp
  // (CLICKUP_OWNED_FIELD_KEYS) and shown on the Drive tab. KEEP IN STEP with 0176.
  { key: '28. Sharepoint Link',      label: 'SharePoint Link',      type: 'url' },
  { key: '34. Cost',                 label: 'Cost',                 type: 'currency' },
  // 0152 (Elise, 2026-11-16): the expected cost, typed by hand — Cost comes
  // from the paid payments only. KEEP IN STEP with migration 0152.
  { key: 'Projected Cost',           label: 'Projected Cost',       type: 'currency' },
  { key: 'Admin Comment',            label: 'Admin Comment',        type: 'long_text' },
  { key: '18. Check-in/out Status',  label: 'Check-in/out Status',  type: 'dropdown', options: ['Checked-in', 'Checked-out', 'Checked-out - RTN'] },
  // Stamped by the API the moment the status above moves (services/cicoStamps.ts);
  // migration 0024 carries the SAME two rows for an already-seeded pgdata.
  { key: 'Checked-in At',            label: 'Checked-in At',        type: 'datetime' },
  { key: 'Checked-out At',           label: 'Checked-out At',       type: 'datetime' },
  { key: 'Client Quote',             label: 'Client Quote',         type: 'long_text' },
  { key: 'Days since Done',          label: 'Days Since Done',      type: 'formula' },
  { key: 'Grey Flag Date',           label: 'Grey Flag Date',       type: 'date' },
  { key: 'Invoice #',                label: 'Invoice #',            type: 'short_text' },
  { key: 'Invoice Date',             label: 'Invoice Date',         type: 'date' },
  { key: 'QC Date',                  label: 'QC Date',              type: 'date' },
  { key: 'Quote Check',              label: 'Quote Check',          type: 'checkbox' },
  { key: 'Total Invoiced',           label: 'Total Invoiced',       type: 'currency' },
  { key: '🚨 SLA Requested',         label: 'SLA Requested',        type: 'checkbox' },
  { key: '🚨 SLA Updated',           label: 'SLA Updated',          type: 'checkbox' },
  { key: '30. IVR Pin',              label: 'IVR Pin',              type: 'short_text' },
  { key: 'Tech Name',                label: 'Tech Name',            type: 'short_text' },
  { key: 'Tech Phone Number',        label: 'Tech Phone Number',    type: 'phone' },
  { key: '35. WO Description',       label: 'WO Description',       type: 'long_text' },
  // Rule 11.2.2's Parts_Required_List (migration 0035 carries the SAME row for
  // an already-seeded database; keep in step). One part per line; a move to
  // Waiting for Parts / Please Order Parts is refused while it is empty.
  { key: 'Parts Required',           label: 'Parts Required',       type: 'long_text' },
  { key: 'Tech Buys Materials',      label: 'Technician buys the materials', type: 'checkbox' }, // 0190 · stands in for the parts request in Waiting for Parts
  { key: 'Tags',                     label: 'Tags',                 type: 'short_text' }, // 0236 · ClickUp's task tags, ", "-joined (shared partsTags.ts)
  // 0063 · the rest of the create form (migration 0063 carries the SAME
  // rows for an already-seeded database; keep in step). Supplier Type and
  // Work Permit Needed left in 0121 (Elise, 2026-11-03) with ten more —
  // RETIRED_FIELD_LABELS in shared woCreate.ts; the seed no longer creates them.
  { key: 'Problem Type',             label: 'Problem Type',         type: 'dropdown', options: ['Not working', 'Damaged', 'Leaking water', 'Leak inspection', 'Power loss', 'Electrical', 'Gas', 'Temperature', 'High temperature', 'Physical damage', 'Noise', 'Safety hazard', 'Other'] },
  // 0205 · what it is, when the type is Other. Keep in step.
  { key: 'Problem Type Other',       label: 'What is the problem?', type: 'short_text' },
  { key: 'Sub Category',             label: 'Sub Category',         type: 'short_text' },
  { key: '37. PDF',                  label: 'PDF',                  type: 'attachment' },
  { key: 'AM',                       label: 'AM',                   type: 'users' },
  { key: 'Audited',                  label: 'Audited',              type: 'checkbox' },
  { key: 'CICO Method',              label: 'CICO Method',          type: 'short_text' },
  { key: 'City',                     label: 'City',                 type: 'short_text' },
  // 0117 · read off the address with City / State / Zip Code (migration 0117
  // carries the same row; keep in step).
  { key: 'Street Address',           label: 'Street Address',       type: 'short_text' },
  { key: 'Client',                   label: 'Client',               type: 'dropdown', options: null },
  // `users`, like AM/Assignee/TL: the editor then picks from the people in
  // the system (woFields.customDistinctOptions) instead of free text.
  { key: 'Completion Assignee',      label: 'Completion Assignee',  type: 'users' },
  // datetime, not date (0009/0010 — keep in step): these three carry a time of
  // day. Export values without one ('2026-06-25') stay valid — no time part.
  { key: 'Date-Time Received',       label: 'Date-Time Received',   type: 'datetime' },
  // Genuinely new (no ClickUp ancestor), so clean keys. 'Date Created' is
  // stamped automatically when a work order is created (seed below; the
  // import path in apps/api woBulk.ts does the same for live creates).
  { key: 'Date Created',             label: 'Date Created',         type: 'datetime' },
  { key: 'Due Date',                 label: 'Due Date',             type: 'date' }, // 0195: a day, no time
  // 0037 — rule 11.1.1's SLA: the client's SLA deadline, typed at intake.
  // The header and the Pulse already read this key; the row makes it editable.
  // (migration 0037 carries the SAME row for an already-seeded database.)
  { key: 'SLA Due Date',             label: 'SLA Due Date',         type: 'datetime' },
  // 0024 — the Due Today view's dates (migration 0024 carries the SAME three
  // rows for an already-seeded pgdata; keep in step). Scheduled and Parts
  // Arrival are typed by the dispatcher; Quote Due Date is COMPUTED from the
  // latest Assessment check-out (services/visits.ts) and refused by hand.
  { key: 'Scheduled Date',           label: 'Scheduled Date',       type: 'datetime' },
  { key: 'Parts Arrival Date',       label: 'Material ETA',         type: 'datetime' },
  { key: 'Quote Due Date',           label: 'Quote Due Date',       type: 'datetime' },
  { key: 'Days since Invoiced',      label: 'Days Since Invoiced',  type: 'formula' },
  { key: 'Days Since QC',            label: 'Days Since QC',        type: 'formula' },
  { key: 'Discount',                 label: 'Discount',             type: 'currency' },
  { key: 'Ecotrak ID',               label: 'Ecotrak ID',           type: 'short_text' },
  // Which client CMMS the work order came from (rule 2.6.1's Client_Portal_Type,
  // 0033). Extra portals are added from Admin › Custom fields; an integration
  // that pulls a work order stamps its own name here.
  { key: 'Client Portal Type',       label: 'Client Portal Type',   type: 'dropdown', options: ['Ecotrak', 'Corrigo', 'ServiceChannel', '7-Eleven', 'Email', 'Fexa', 'Woven', 'SeamGo'] },
  { key: 'Previous Assignees',       label: 'Previous Assignees',   type: 'users' },
  { key: 'Profit',                   label: 'Profit',               type: 'formula' },
  { key: 'Sales Owner',              label: 'Sales Owner',          type: 'dropdown', options: ['Rocio', 'Teresa', 'House'] }, // 0104 · House; 0105 · Ro → Rocio; 0187 · Kevin off (SALES_OWNER_DEFAULT_OPTIONS)
  { key: 'State',                    label: 'State',                type: 'dropdown', options: US_STATES },
  { key: 'Store',                    label: 'Store',                type: 'short_text' },
  { key: 'TL',                       label: 'TL',                   type: 'users' },
  // 0096 · the account team's Associate Team Lead, filled on Add work order
  // from Clients › Account team. Kept in step with the migration.
  { key: 'ATL',                      label: 'ATL',                  type: 'users' },
  // 0124 · Support Trainee (an OM Under Probation, People), QC Notes (admins
  // only, QC) and Portal ID (Integrations). The migration carries the same
  // rows and the admin-only grant; keep in step.
  { key: 'Support Trainee',          label: 'Support Trainee',      type: 'users' },
  // 0161 · the OP Admin on the work order (People). Keep in step.
  { key: 'OP Admin',                 label: 'OP Admin',             type: 'users' },
  { key: 'QC Notes',                 label: 'QC Notes',             type: 'long_text' },
  { key: 'Portal ID',                label: 'Portal ID',            type: 'short_text' },
  // 0130 (Elise, 2026-11-10) · the recall question on Add work order — keep in step.
  { key: 'Is Recall',                label: 'Is this WO a recall?', type: 'checkbox' },
  { key: 'Original WO',              label: 'Original WO',          type: 'short_text' },
  // 0125 · INV/COLL (AR, admins only — the grant is in the migration). Keep in step.
  { key: 'INV/COLL',                 label: 'INV/COLL',             type: 'checkbox' },
  // 0239 · ClickUp's field, same name (AR; the grants are in the migration). Keep in step.
  { key: 'Invoices Not Paid Comment', label: 'Invoices Not Paid Comment', type: 'long_text' },
  // 0259 · optional story of a difficult job (Overview; the grants are in the migration). Keep in step.
  { key: 'Above and Beyond',         label: 'Above and Beyond',     type: 'long_text' },
  // 0278 · keeps a finished job from moving on (Overview; the grants are in the migration). Keep in step.
  { key: 'On Hold',                  label: 'On hold',              type: 'checkbox' },
  { key: 'On Hold Note',             label: 'On hold note',         type: 'long_text' },
  { key: 'Zip Code',                 label: 'Zip Code',             type: 'short_text' },
  { key: 'Trade',                    label: 'Trade',                type: 'dropdown', options: null },
  // System field, kept OUT of the founder's curated order: the dispatcher
  // handling the WO. The header chip, the list's Assignee quick filter and
  // saved views all address fields.Assignee (see the ASSIGNEE_FIELD note below).
  { key: 'Assignee',                 label: 'Assignee',             type: 'users' },
];

// ── S4 · the demo QUOTE for WO-39403 (copy VERBATIM from the approved comp,
//    quote-comp.tpl.html) ─────────────────────────────────────────────────────
//
// Amounts are NEVER seeded: every line carries qty/rate/ot and the API computes
// qty × rate × (ot ? 1.5 : 1). The numbers below are therefore the ONLY inputs,
// and they must reproduce the comp exactly:
//   incurred  75 + 180 + (2.5 × 180 × 1.5 = 675)          = $930.00
//   Option A  830 + 260 + (6 × 180) + (4 × 180)           = $2,890.00
//   grand total (RULE B — included options only)          = $2,890.00
//
// The comp's Option A line 5 ("R-404A refrigerant, 4 lb", rate blank) is a
// VALIDATION demo, not data: it is the screenshot's "1 field needs attention"
// state. Seeding it would put a permanently invalid row in the demo quote, so
// the seed carries the four priced lines and the comp's $2,890 total.
const QUOTE_INCURRED_NARRATIVE =
  'the customer-facing standing freezer at the front of the store was reading +18°F and would not pull down. On arrival the evaporator was iced over and the condenser fan motor was seized — windings read open and the blade would not turn by hand. The compressor cycles on the start capacitor but drops out on overload after roughly 40 seconds, and condenser ambient measured 118°F with the fan down. Product on the top two racks has softened; the store moved the ice cream to the walk-in overnight. Case is safe to leave off until parts land.';

// ── Check-in method by FM (0021 / 0022) ──────────────────────────────────────
// The operation's real table (Elise, 2026-09-08): which kind of check-in each
// FM company uses and the instruction that goes with it. Migration 0022
// carries the SAME rows for an already-migrated database — keep in step.
// 0099 · the twelve Service Channel FMs are Portal: Service Channel (the 4th
// element, 0098's portal), detail cleared — the same UPDATE the migration runs.
const FM_CICO_METHODS: [fm: string, method: string, detail: string | null, portal?: string][] = [
  ["FrontStreet", "IVR", "(866) 254-8780"],
  ["Lessen", "Portal", "Submit request on Teams"],
  ["Powerhouse", "Portal", "Submit request on Teams (must add photos)"],
  ["Ferrandino & Son", "Email", "Submit request on Teams"],
  ["Freshco", "Email", "Submit request on Teams"],
  ["Impact", "Email", "Submit request on Teams"],
  ["Advanced", "IVR", "(866) 254-8347"],
  ["Nest", "IVR", "(877) 374-2054"],
  ["OReilly", "Portal", null, "Service Channel"],
  ["Outback Steakhouse", "Portal", null, "Service Channel"],
  ["SHEER", "Operator", "Submit request on Teams"],
  ["RESQ", "Portal", "Submit request on Teams (must add photos and the manager's name)"],
  ["HERO", "Email", "Submit request on Teams"],
  ["Davaco", "IVR", "(833) 948-2261"],
  ["KFM24", "IVR", "(301) 854-6776"],
  ["PRS", "Portal", null, "Service Channel"],
  ["TrueSource", "Operator", "Submit request on Teams"],
  ["Vixxo", "IVR", "(888) 928-3276 (if you're new and a live operator answers, hang up)"],
  ["Canteen", "Email", "Submit request on Teams"],
  ["Extra Space", "Email", "Submit request on Teams"],
  ["ONO-BBQ", "Email", "Submit request on Teams"],
  ["CHEESECAKE FACTORY", "Portal", null, "Service Channel"],
  ["DinTai", "Portal", null, "Service Channel"],
  ["FedEx", "Portal", null, "Service Channel"],
  ["First Watch", "Portal", null, "Service Channel"],
  ["JRSK", "Portal", null, "Service Channel"],
  ["Habit Burger", "Portal", null, "Service Channel"],
  ["KINDERCARE", "Portal", null, "Service Channel"],
  ["Mobettahs", "Portal", null, "Service Channel"],
  ["Rural King", "Portal", null, "Service Channel"],
  ["AMC", "Portal", "Submit request on Teams"],
  ["Bashas", "Portal", "Submit request on Teams"],
  ["Learning", "Portal", "Submit request on Teams"],
  ["MACYS", "Portal", "Submit request on Teams"],
  ["Portland Leather", "Portal", "Submit request on Teams"],
  ["SizzlingPlatter", "Portal", "Submit request on Teams"],
  ["Swig Stores", "Portal", "Submit request on Teams"],
  ["Uncommon Brands", "Portal", "Submit request on Teams"],
  ["Vuori", "Portal", "Submit request on Teams"],
  ["Wendy's", "Portal", "Submit request on Teams"],
  ["BOSS", "IVR", "(877) 841-0301"],
];
const FM_METHOD_BY_NAME = new Map(FM_CICO_METHODS.map((r) => [r[0].trim().toLowerCase(), r]));

/** UTC ISO to the second — the shape the API stamps visits with. */
function isoSeconds(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const QUOTE_SCOPE_LINES = [
  'Replace the seized condenser fan motor with the OEM assembly and a new blade.',
  'Install a hard-start kit (start capacitor + potential relay) to take load off the compressor.',
  'Defrost and clear the iced evaporator, then verify defrost heater and termination switch operation.',
  'Evacuate, weigh in the R-404A charge to nameplate and leak-check every joint disturbed.',
  'Run the case 60 minutes and log pull-down to +2°F before leaving site; photo the final temp.',
];

const QUOTE_OPTION_A_NARRATIVE =
  'Return with the OEM condenser fan motor assembly and a hard-start kit. Pull and replace the seized motor and blade, install the start capacitor and potential relay, clear the iced evaporator and confirm the defrost cycle terminates, then evacuate and weigh in the R-404A charge to nameplate. Commission the case and log a 60-minute pull-down to +2°F before leaving site. Parts carry a 12-month manufacturer warranty; our labour carries the standard 30-day workmanship warranty.';

const QUOTE_SPECS = [
  'Case: True GDM-49F, S/N 8814-C2, R-404A.',
  'Motor: 1/15 HP 208-230V CW, OEM #833-2244.',
  'Start kit: SPP6 + PR-90 relay.',
  'Nameplate charge 2 lb 6 oz.',
].join('\n');

const QUOTE_NOTE_TO_CUSTOMER =
  'Parts are stocked in Houston — we can be back on site the morning after approval. Store can keep product in the walk-in until then.';

interface SeedLine {
  line_type: 'trip' | 'labor' | 'material';
  description: string;
  qty: number;
  rate: number;
  day_value: string;
  ot: boolean;
}

const QUOTE_INCURRED_LINES: SeedLine[] = [
  { line_type: 'trip', description: 'Trip — dispatch to site, Galveston', qty: 1, rate: 75, day_value: 'Day 1', ot: false },
  { line_type: 'labor', description: 'Tech 1 — diagnostic & temp logging', qty: 1, rate: 180, day_value: 'Day 1', ot: false },
  { line_type: 'labor', description: 'Tech 2 — after-hours assist', qty: 2.5, rate: 180, day_value: 'Day 1', ot: true },
];

const QUOTE_OPTION_A_LINES: SeedLine[] = [
  { line_type: 'material', description: 'Condenser fan motor, OEM', qty: 1, rate: 830, day_value: 'Day 2', ot: false },
  { line_type: 'material', description: 'Hard-start kit + relay', qty: 1, rate: 260, day_value: 'Day 2', ot: false },
  { line_type: 'labor', description: 'Tech 1 — install', qty: 6, rate: 180, day_value: 'Day 2', ot: false },
  { line_type: 'labor', description: 'Tech 2 — assist & brazing', qty: 4, rate: 180, day_value: 'Day 2', ot: false },
];

// ── S4 · the comp's "Previous payments on this work order" table ─────────────
// The two PAID rows make "Total paid on this WO" read $475.00 — exactly what
// the comp shows. The other two give the Payments tab (0016) something to
// decide on: one waiting for approval, one approved and waiting for Yoda.
const SEED_PAYMENTS: {
  purpose: string;
  amount: number;
  method: string;
  status: string;
  created_at: string;
}[] = [
  { purpose: 'Assessment trip charge', amount: 75, method: 'zelle', status: 'paid', created_at: '2026-07-15T14:20:00Z' },
  { purpose: 'Parts advance', amount: 400, method: 'ach', status: 'paid', created_at: '2026-07-22T16:05:00Z' },
  { purpose: 'Return trip charge', amount: 120, method: 'ach', status: 'approved', created_at: '2026-09-03T15:40:00Z' },
  { purpose: 'Fulfilment visit labor', amount: 350, method: 'zelle', status: 'requested', created_at: '2026-09-05T18:10:00Z' },
];

// ── S5 · THE DEMO STATE ──────────────────────────────────────────────────────
// The obligation engine derives everything from CURRENT DB STATE, so the seed
// does not create a single obligation row — it creates the WORLD that implies
// them, and the first read of /api/pulse materialises the lot.
//
// Every anchor below is expressed as "N business hours before the seed ran",
// measured with the engine's own clock. That is what makes the demo tiers
// deterministic on a Tuesday morning and on a Saturday night alike: a clock
// rewound 22 business hours against a 20-business-hour budget is at 110% of its
// budget whenever you seed it.
//
// Each anchor also carries HEADROOM — the ratio is placed well inside its tier
// band so that hours of demo drift (or a founder who seeds tonight and presents
// tomorrow) cannot tip a card into the next colour. The one deliberate
// exception is WO-40356, parked low in tier 0 so the board visibly climbs.
//
//   rule                subject             ratio at seed   tier   headroom
//   emergency_ack       WO-39422            2.5x (24/7)      3     terminal
//   sla_blown           WO-39457            ~2.6x            3     terminal
//   approval_followup   WO-39403            1.2x             2     40 bus. hours
//   quote_review_owed   WO-39403's quote    1.25x            2     3 bus. hours
//   quote_owed          WO-39457            1.1x             2     18 bus. hours
//   payment_processing  WO-39403 parts run  1.1x             2     18 bus. hours
//   approval_followup   WO-40127            0.82x            1     9 bus. hours
//   schedule_owed       WO-40356            0.1x             0     1.4 bus. hours
//   quote_owed          WO-39440            0.2x             0     12 bus. hours
//   payment_processing  WO-39440 trip       0.1x             0     14 bus. hours
const S5 = {
  EMERGENCY_WO: 'WO-39422',
  QUOTE_OWED_TIER0_WO: 'WO-39440',
  QUOTE_OWED_TIER2_WO: 'WO-39457',
  APPROVAL_TIER2_WO: 'WO-39403',
  APPROVAL_TIER1_WO: 'WO-40127',
  SCHEDULE_TIER0_WO: 'WO-40356',
  /** 24/7 clock, 2h budget → 2.5x. Emergencies have no "mildly late" tier. */
  EMERGENCY_AGE_HOURS: 5,
  /** 5 business days = 50h budget → 60/50 = 1.2x. */
  APPROVAL_TIER2_AGE: 60,
  /** 50h budget → 41/50 = 0.82x, the storm front. */
  APPROVAL_TIER1_AGE: 41,
  /** 4h budget → 5/4 = 1.25x. */
  QUOTE_REVIEW_AGE: 5,
  /** 2 business days = 20h budget → 22/20 = 1.1x. */
  QUOTE_OWED_TIER2_AGE: 22,
  /** 20h budget → 4/20 = 0.2x. */
  QUOTE_OWED_TIER0_AGE: 4,
  /** 2h budget → 0.2/2 = 0.1x; climbs to tier 1 after ~1.4 business hours. */
  SCHEDULE_AGE: 0.2,
  /** 20h budget → 1.1x and 0.1x. */
  PAYMENT_TIER2_AGE: 22,
  PAYMENT_TIER0_AGE: 2,
  /** Calendar days back for the blown SLA — last-resort fallback only. */
  SLA_DAYS_AGO: 4,
  /**
   * Business hours the SLA's 18:00 close must already be behind us. With the
   * rule's 10-business-hour grace this is progress = (10 + 16) / 10 = 2.6x —
   * tier 3 with six business hours of headroom below the boundary, on every
   * weekday and at every hour of the day.
   */
  SLA_PAST_DUE_HOURS: 16,
};

/** The three work orders S5 adds, so the demo has an emergency and live quotes. */
const S5_TASKS: {
  wo_number: string;
  ext_name: string;
  title: string;
  description: string;
  status: string;
  list: string;
  client: string;
  city: string;
  state: string;
  trade: string;
  nte: number;
  priority: string;
  extraFields?: Record<string, unknown>;
}[] = [
  {
    wo_number: 'WO-39422',
    ext_name: 'WOT0468110',
    title: 'Walk-in cooler down — product at risk',
    description:
      'Walk-in cooler (back of house) is at +48°F and climbing. Store has moved what it can to the reach-ins.\n\nCalled in as an emergency by the store manager.',
    status: 'emergency',
    list: 'Matt Hammond',
    client: '7-11',
    city: 'SAN ANTONIO',
    state: 'TX',
    trade: 'Refrigeration',
    nte: 2500,
    priority: 'high',
    // 0148: it was in the (removed) Emergency status; the box carries it now.
    extraFields: { Emergency: true },
  },
  {
    wo_number: 'WO-39440',
    ext_name: 'DG-771204',
    title: 'Reach-in freezer not holding temp — quote requested',
    description:
      'Reach-in freezer on the beverage aisle is running warm. Client has asked for a quote before any work is authorised.',
    status: 'waiting for quote',
    list: 'Zach Malden',
    client: 'Dollar General',
    city: 'MANKATO',
    state: 'MN',
    trade: 'Refrigeration',
    nte: 1800,
    priority: 'normal',
  },
  {
    wo_number: 'WO-39457',
    ext_name: 'ALD-55913',
    title: 'Parking lot pole light out — quote requested',
    description:
      'Two pole lights on the north row of the lot are out. Client wants a quote covering both, including the lift.',
    status: 'waiting for quote',
    list: 'John Hayes',
    client: 'ALDI',
    city: 'SAINT LOUIS',
    state: 'MO',
    trade: 'Electric',
    nte: 1200,
    priority: 'high',
  },
];

/** The Eastern calendar date of an instant, as the 'YYYY-MM-DD' fields carry. */
function easternDateOf(at: Date): string {
  const wall = new Date(toWall(at.getTime()));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${wall.getUTCFullYear()}-${pad(wall.getUTCMonth() + 1)}-${pad(wall.getUTCDate())}`;
}

async function main() {
  // W3-14: say which database, then refuse one that is not on this machine —
  // BEFORE any pool exists (getPool() is lazy; nothing above has queried).
  const url = connectionString();
  const decision = seedAllowed(url, process.env.ALLOW_SEED);
  console.log(`seed: database ${decision.target.host}/${decision.target.database}`);
  // A DATABASE_URL_UNPOOLED left in the shell sends `npm run db:migrate`
  // elsewhere (migrate refuses the pair that differs; this is the seed's half).
  const unpooledWarning = describeSeedUnpooledMismatch(process.env.DATABASE_URL_UNPOOLED, decision.target);
  if (unpooledWarning) console.warn(unpooledWarning);
  if (!decision.ok) {
    console.error(decision.reason);
    process.exit(1);
  }

  // ── 0. Idempotent reset ────────────────────────────────────────────────────
  await exec(`
    TRUNCATE TABLE
      wo_visit, fm_cico_method,
      wo_signoff_reply, wo_signoff_share, wo_signoff,
      outbox, quote_revision_snapshot, labor_rate, sales_tax_rate,
      quote_line, quote_section, quote, payment_request,
      quo_message, quo_call, quo_job_segment, quo_conversation,
      quote_ai_draft, wo_call,
      client_update_delivery, client_update,
      sharepoint_folder, sharepoint_file,
      attachment, payable, vendor, comment_delivery, comment, activity_log,
      task_list_membership, task, field_def, status, status_set,
      principal, container
    RESTART IDENTITY CASCADE;
  `);

  // ── 1. Hierarchy (§4.1) ────────────────────────────────────────────────────
  const workspaceId = await insertId(
    `INSERT INTO container (kind, name, ext_ref) VALUES ('workspace', $1, $1) RETURNING id`,
    ['Seamless FM'],
  );
  const spaceId = await insertId(
    `INSERT INTO container (kind, parent_id, name, ext_ref) VALUES ('space', $1, $2, $2) RETURNING id`,
    [workspaceId, 'Vista Operations'],
  );

  const listIdByName = new Map<string, string>();
  let listCount = 0;
  for (const folder of data.routing) {
    const folderId = await insertId(
      `INSERT INTO container (kind, parent_id, name, ext_ref) VALUES ('folder', $1, $2, $2) RETURNING id`,
      [spaceId, folder.folder],
    );
    for (const list of folder.lists) {
      const listId = await insertId(
        `INSERT INTO container (kind, parent_id, name, ext_ref) VALUES ('list', $1, $2, $2) RETURNING id`,
        [folderId, list.name],
      );
      listIdByName.set(list.name, listId);
      listCount++;
    }
  }

  // ── 2. Principals (§4.6) ───────────────────────────────────────────────────
  const principalIdByName = new Map<string, string>();
  let superAdminCount = 0;
  for (const p of data.people) {
    const superAdmin = SUPER_ADMIN_BY_NAME[p.name];
    const email = superAdmin?.email ?? `${slug(p.name)}${p.email}`;
    // S4: the operating role, not the ClickUp seat type (see ROLE_BY_NAME).
    // S5: a super admin is always 'admin' — mirrors migration 0004.
    const role = superAdmin
      ? 'admin'
      : (ROLE_BY_NAME[p.name] ?? ROLE_BY_CLICKUP_ROLE[p.role] ?? p.role);
    // Nobody seeded has ever signed in, so every human starts 'invited' —
    // sign-in flips it to 'active' (see 0004 / services/auth.ts).
    const id = await insertId(
      `INSERT INTO principal (kind, display_name, email, role, initials, status, is_super_admin)
       VALUES ('human', $1, $2, $3, $4, 'invited', $5) RETURNING id`,
      [p.name, email, role, p.initials, Boolean(superAdmin)],
    );
    principalIdByName.set(p.name, id);
    if (superAdmin) superAdminCount++;
  }
  for (const missing of Object.keys(SUPER_ADMIN_BY_NAME).filter((n) => !principalIdByName.has(n))) {
    throw new Error(`Super admin "${missing}" not found in the ClickUp export — seed data drifted`);
  }
  for (const a of EXTRA_SUPER_ADMINS) {
    const id = await insertId(
      `INSERT INTO principal (kind, display_name, email, role, initials, status, is_super_admin)
       VALUES ('human', $1, $2, 'admin', $3, 'invited', true) RETURNING id`,
      [a.name, a.email, a.initials],
    );
    principalIdByName.set(a.name, id);
    superAdminCount++;
  }
  // The AP seat (Yoda PaymentUsersPolicy) — processes payment requests. Mirrors
  // migration 0028's INSERT for a pgdata that is migrated but never re-seeded.
  const apId = await insertId(
    `INSERT INTO principal (kind, display_name, email, role, initials, status, is_super_admin)
     VALUES ('human', 'Dana Reyes', 'ap@seamlessfm.example', 'ap', 'DR', 'invited', false) RETURNING id`,
    [],
  );
  principalIdByName.set('Dana Reyes', apId);
  const seedBotId = await insertId(
    `INSERT INTO principal (kind, display_name, role, initials) VALUES ('service', $1, 'service', 'SB') RETURNING id`,
    ['Seed Bot'],
  );
  await insertId(
    `INSERT INTO principal (kind, display_name, role, initials) VALUES ('service', $1, 'service', 'N8') RETURNING id`,
    ['n8n Automation'],
  );
  const defaultActorId = principalIdByName.get('Jordan Brown');
  if (!defaultActorId) throw new Error('Jordan Brown principal not found — default actor missing');

  // ── 3. Statuses (§4.2) ─────────────────────────────────────────────────────
  // The five built-in phase groups, kept in step with migration 0013 (the seed
  // never truncates status_group_def, so admin-added groups survive a re-seed;
  // the upsert only guarantees the built-ins exist on a fresh DB).
  await exec(`
    INSERT INTO status_group_def (code, label, position, is_builtin) VALUES
      ('open',    'Open',    0, true),
      ('active',  'Active',  1, true),
      ('pending', 'Pending', 2, true),
      ('done',    'Done',    3, true),
      ('closed',  'Closed',  4, true)
    ON CONFLICT (code) DO NOTHING;
  `);

  const statusSetId = await insertId(
    `INSERT INTO status_set (container_id, name) VALUES ($1, $2) RETURNING id`,
    [spaceId, 'Vista WO Pipeline'],
  );

  // The "blocked on someone outside dispatch" statuses live in the 'pending'
  // group (migration 0006/0007's split): the client owes a decision, a
  // supplier owes delivery — no dispatcher effort advances them.
  // 0231 (Elise, 2026-12-10): Quote Ready too — KEEP IN STEP.
  const PENDING_STATUSES = new Set(['Waiting for Approval', 'Waiting for Advice', 'Waiting for Parts', 'Quote Ready']);

  // 0152 (Elise, 2026-11-16): the assessment's visit follows its scheduling,
  // then the job's; PM Sched after On Site (Job). KEEP IN STEP with 0152.
  const STATUS_POSITION: Record<string, number> = {
    'Assessment Sched': 2, 'On Site (Assessment)': 3, 'Job Sched': 4, 'On Site (Job)': 5, 'PM Sched': 6,
    // 0194 — KEEP IN STEP.
    // 0213 moved the billing statuses down two — KEEP IN STEP.
    'Done': 15, 'Ready to Invoice': 19, 'Invoiced Not Paid': 21, 'Cancelled / Postponed': 22,
  };
  const statusIdByName = new Map<string, string>();
  const statusGroupById = new Map<string, StatusGroup>();
  for (const s of data.statuses) {
    // 0148 (Elise, 2026-11-16): no Emergency status — keep in step.
    if (s.name.trim().toLowerCase() === 'emergency') continue;
    const group = PENDING_STATUSES.has(s.name) ? 'pending' : STATUS_GROUP_BY_TYPE[s.type];
    if (!group) throw new Error(`Unknown ClickUp status type: ${s.type}`);
    const id = await insertId(
      `INSERT INTO status (status_set_id, name, status_group, color, position, is_archive)
       VALUES ($1, $2, $3, $4, $5, false) RETURNING id`,
      [statusSetId, s.name, group, s.color, STATUS_POSITION[s.name] ?? s.order],
    );
    statusIdByName.set(s.name, id);
    statusGroupById.set(id, group);
  }
  // 0194: Ops Completed, after Done — KEEP IN STEP.
  {
    const id = await insertId(
      `INSERT INTO status (status_set_id, name, status_group, color, position, is_archive)
       VALUES ($1, 'Ops Completed', 'done', '#2f8f6f', 18, false) RETURNING id`,
      [statusSetId],
    );
    statusIdByName.set('Ops Completed', id);
    statusGroupById.set(id, 'done');
  }
  // 0213: BFI and Dispatcher Completed, between Done and Ops Completed — KEEP IN STEP.
  for (const [name, color, pos] of [['BFI', '#c98a1b', 16], ['Dispatcher Completed', '#3f7fbf', 17]] as const) {
    const id = await insertId(
      `INSERT INTO status (status_set_id, name, status_group, color, position, is_archive)
       VALUES ($1, $2, 'done', $3, $4, false) RETURNING id`,
      [statusSetId, name, color, pos],
    );
    statusIdByName.set(name, id);
    statusGroupById.set(id, 'done');
  }
  // 0201 added a Cancelled status; 0234 merged it back into Cancelled /
  // Postponed (Elise, 2026-12-11) — KEEP IN STEP.
  // Archive terminal status "Invoiced" (between Ready to Invoice and Invoiced
  // Not Paid) — §4.2 / §10 decision. Purple (the palette's #b660e0) rather than the spec's grey, per
  // founder request.
  {
    const id = await insertId(
      `INSERT INTO status (status_set_id, name, status_group, color, position, is_archive)
       VALUES ($1, 'Invoiced', 'done', '#b660e0', 20, true) RETURNING id`,
      [statusSetId],
    );
    statusIdByName.set('Invoiced', id);
    statusGroupById.set(id, 'done');
  }
  // 0091: the "!!" statuses are a manager's call — a request-mode person is
  // never offered them. Same names as the migration (keep in step).
  await query(
    `UPDATE status SET request_hidden = true WHERE lower(name) = ANY($1::text[])`,
    [REQUEST_HIDDEN_STATUS_NAMES.map((n) => n.toLowerCase())],
  );

  function resolveStatusId(raw: string): string {
    const canonical = STATUS_ALIAS[raw] ?? raw;
    const id = statusIdByName.get(canonical);
    if (!id) throw new Error(`Cannot resolve status "${raw}" (canonical "${canonical}")`);
    return id;
  }

  // ── 4. Field definitions (§4.3 → S7 curated catalogue) ─────────────────────
  // The CURATED list replaces the verbatim ClickUp mirror: clean labels + the
  // founder's types/vocabularies over the SAME task.fields keys (see the
  // CURATED_FIELDS note). ClickUp fields not in the curated list keep their
  // values in the bag but get no definition — invisible to the catalogue until
  // an admin re-adds them in Admin › Custom fields.
  let fieldCount = 0;
  let position = 0;
  // ClickUp keeps the task's ASSIGNEE outside the custom-field bag; the list
  // filters and groups on custom fields, so it stays promoted to one here (a
  // `users` field, same shape as "AM").
  const ASSIGNEE_FIELD = 'Assignee';
  const exportOptionsByName = new Map(data.fields.map((f) => [f.name, f.options ?? []]));
  // 0121 · the retired fields (Supplier Type, Work Permit Needed, …) are not
  // created: the migration retires them on a seeded database, the seed leaves
  // them out (RETIRED_FIELD_LABELS, keep in step).
  for (const f of CURATED_FIELDS) {
    if (RETIRED_FIELD_LABELS.includes(f.label)) continue;
    let typeConfig: Record<string, unknown> = {};
    if (f.type === 'dropdown') {
      // `null` = inherit the ClickUp export's vocabulary; an array = curated.
      typeConfig = { options: f.options ?? exportOptionsByName.get(f.key) ?? [] };
    } else if (f.type === 'formula') {
      typeConfig = { formula: true };
    }
    await query(
      `INSERT INTO field_def (container_id, key, label, type, type_config, position)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [spaceId, f.key, f.label, f.type, JSON.stringify(typeConfig), position++],
    );
    fieldCount++;
  }

  // 0041 · the create form — which fields "Add work order" offers. Kept in
  // step with migrations/0041_wo_create_form.sql: change one, change the
  // other. WO # is task.wo_number, not a field_def, so it is not listed here.
  await query(`UPDATE field_def SET create_mode = 'optional' WHERE key = ANY($1::text[])`, [
    [...WO_CREATE_DEFAULT_KEYS],
  ]);
  // 0102 · the fields Create refuses without. Kept in step with
  // migrations/0102_quote_flow_create_required.sql through WO_CREATE_REQUIRED_KEYS.
  await query(`UPDATE field_def SET create_mode = 'required' WHERE key = ANY($1::text[])`, [
    [...WO_CREATE_REQUIRED_KEYS],
  ]);

  // 0084 · #17 — the fields that may not go out on a shared Client Update
  // (Finances / Payments / Invoicing / AR and the money figures). Kept in step
  // with migrations/0084_uat_access.sql through shared clientUnsafeDefaultBagKeys.
  await query(`UPDATE field_def SET client_safe = false WHERE key = ANY($1::text[])`, [clientUnsafeDefaultBagKeys()]);
  // 0124 · QC Notes is admins only, so never on a client's tracker either.
  await query(`UPDATE field_def SET client_safe = false WHERE key = 'QC Notes'`);
  // 0125 · INV/COLL is admins only too.
  await query(`UPDATE field_def SET client_safe = false WHERE key = 'INV/COLL'`);
  // 0190 · the tech-buys tick is internal, like the parts request.
  await query(`UPDATE field_def SET client_safe = false WHERE key = 'Tech Buys Materials'`);
  // 0259 · Above and Beyond is written for us, not for the client.
  await query(`UPDATE field_def SET client_safe = false WHERE key = 'Above and Beyond'`);
  // 0278 · the hold and its note are ours.
  await query(`UPDATE field_def SET client_safe = false WHERE key IN ('On Hold', 'On Hold Note')`);
  // 0236 · the parts tags are internal too.
  await query(`UPDATE field_def SET client_safe = false WHERE key = 'Tags'`);

  // ── 5. Tasks (§4.4) + memberships (§4.5) + created activity (§4.9) ──────────
  let taskCount = 0;
  let visitCount = 0;
  let membershipCount = 0;
  let activityCount = 0;
  const taskIdByWo = new Map<string, string>();

  // 0021 · the FM → check-in method table, before the visits that read it.
  for (const [fm, method, detail, portal] of FM_CICO_METHODS) {
    await query(`INSERT INTO fm_cico_method (fm, method, detail, portal) VALUES ($1, $2, $3, $4)`, [fm, method, detail, portal ?? null]);
  }
  const taskMeta = new Map<string, { statusName: string; fields: Record<string, unknown> }>();

  for (const t of data.taskSamples) {
    const f: Record<string, unknown> = { ...(t.fields ?? {}) };
    if (t.assignees?.length && f[ASSIGNEE_FIELD] == null) f[ASSIGNEE_FIELD] = t.assignees.join(', ');
    // The two clean-key datetime fields, filled from the sample's own
    // timestamps — to the minute when the export carries one.
    if (f['Date Created'] == null && toDateTime(t.created)) f['Date Created'] = toDateTime(t.created);
    if (f['Due Date'] == null && toDateTime(t.due)) f['Due Date'] = toDateTime(t.due);
    const description = str(f['35. WO Description']);
    const title = firstLine(description ?? undefined, t.name);
    // The S4 demo WO carries a quote that is still pending approval and a tech
    // payment ledger. The export has it already invoiced, which the WO-status
    // policy (0028 / allowedWoActions) would rightly lock — so the demo opens
    // in the Quote phase instead, where every quote and payment action is live.
    const demoStatus = t.id === QUO_WO_NUMBER ? 'Quote Ready' : t.status;
    const canonicalStatus = STATUS_ALIAS[demoStatus] ?? demoStatus;
    const statusId = resolveStatusId(demoStatus);
    const statusGroup = statusGroupById.get(statusId)!;
    const homeListId = listIdByName.get(t.list) ?? null;
    const createdAt = toDate(t.created);

    // 0021 · a sample the export left "Checked-out" becomes one closed visit
    // in the log, and the seven mirrored fields read that visit — the same
    // state the API would leave after logging and checking out the visit.
    const legacyCico = str(f['18. Check-in/out Status']);
    let visit: { type: string; method: string | null; detail: string | null; portal: string | null; inAt: string; outAt: string } | null = null;
    if (legacyCico && /checked.?out/i.test(legacyCico)) {
      const base = createdAt ? new Date(`${createdAt}T14:00:00Z`) : new Date('2026-08-01T14:00:00Z');
      const inAt = new Date(base.getTime() + 2 * 86_400_000 + (taskCount % 5) * 37 * 60_000);
      const outAt = new Date(inAt.getTime() + (95 + (taskCount % 7) * 41) * 60_000);
      const type = str(f['Visit Type']) ?? (/assess/i.test(canonicalStatus) ? 'Assessment' : 'Job');
      const entry = FM_METHOD_BY_NAME.get((str(f['22. FM']) ?? '').trim().toLowerCase());
      const method = entry?.[1] ?? null;
      const detail = entry?.[2] ?? null;
      const portal = entry?.[3] ?? null;
      visit = { type, method, detail, portal, inAt: isoSeconds(inAt), outAt: isoSeconds(outAt) };
      f['Visit Type'] = type;
      f['18. Check-in/out Status'] = 'Checked-out';
      f['Checked-in At'] = visit.inAt;
      f['Checked-out At'] = visit.outAt;
      // "IVR - (866) 254-8780" — the shape the operation wrote by hand.
      if (method) f['CICO Method'] = cicoMethodText(method, detail, portal);
      else delete f['CICO Method'];
    }

    const taskId = await insertId(
      `INSERT INTO task (
         wo_number, ext_name, title, description, home_list_id, status_id, status_group,
         billing_entity, client, trade, city, state, nte, date_received,
         fields, priority, created_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8, $9, $10, $11, $12, $13, $14,
         $15::jsonb, $16, COALESCE($17::timestamptz, now())
       ) RETURNING id`,
      [
        t.id,
        t.name,
        title,
        description,
        homeListId,
        statusId,
        statusGroup,
        str(f['21. Comp']),
        str(f['Client']),
        str(f['Trade']),
        str(f['City']),
        str(f['State']),
        toNumber(f['16. Client NTE 🔴']),
        toDate(f['Date-Time Received']),
        JSON.stringify(f),
        t.priority,
        createdAt,
      ],
    );
    taskIdByWo.set(t.id, taskId);
    taskMeta.set(t.id, { statusName: canonicalStatus, fields: f });
    taskCount++;

    if (visit) {
      await query(
        `INSERT INTO wo_visit
           (task_id, seq, visit_type, status, method, method_detail, checked_in_at, checked_out_at, created_by, method_portal)
         VALUES ($1, 1, $2, 'checked_out', $3, $4, $5::timestamptz, $6::timestamptz, $7, $8)`,
        [taskId, visit.type, visit.method, visit.detail, visit.inAt, visit.outAt, seedBotId, visit.portal],
      );
      visitCount++;
    }

    if (homeListId) {
      await query(
        `INSERT INTO task_list_membership (task_id, list_id, is_home) VALUES ($1, $2, true)`,
        [taskId, homeListId],
      );
      membershipCount++;
    }

    // Seeded 'created' activity, attributed to Seed Bot.
    await query(
      `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, after)
       VALUES ($1, 'task', $2, 'created', $3::jsonb)`,
      [seedBotId, taskId, JSON.stringify({ status_id: statusId, status_name: canonicalStatus })],
    );
    activityCount++;
  }

  // ── 6. Vendors (§4.7) ──────────────────────────────────────────────────────
  const vendorIds: string[] = [];
  const vendorIdByName = new Map<string, string>();
  for (const v of VENDORS) {
    const id = await insertId(
      `INSERT INTO vendor (name, trades, phone, city, state)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [v.name, v.trades, v.phone, v.city, v.state],
    );
    vendorIdByName.set(v.name, id);
    // Gulf Coast is deliberately kept OUT of the §4.8 payable round-robin: the
    // Messages correlation is payable.vendor_id → quo_conversation.vendor_id, so
    // handing Gulf Coast to some other WO would give that WO a conversation too.
    if (v.name !== QUO_VENDOR_NAME) vendorIds.push(id);
  }

  // 0057 · the same three statements the migration runs over the vendors that
  // existed before it — keep the two in step. The sample vendors are
  // companies we work with (Active, first trade = primary), their phone is on
  // file as digits, and their city is their point on the map.
  await exec(`
    UPDATE vendor SET status = 'ACTIVE', primary_trade = trades[1] WHERE primary_trade IS NULL;

    INSERT INTO vendor_phone (vendor_id, digits, display)
    SELECT id,
           CASE WHEN length(regexp_replace(phone, '\\D', '', 'g')) = 10
                THEN '1' || regexp_replace(phone, '\\D', '', 'g')
                ELSE regexp_replace(phone, '\\D', '', 'g') END,
           phone
      FROM vendor
     WHERE phone IS NOT NULL AND length(regexp_replace(phone, '\\D', '', 'g')) >= 7
    ON CONFLICT DO NOTHING;

    INSERT INTO vendor_location (vendor_id, city, state, lat, lng, is_primary)
    SELECT v.id, v.city, upper(v.state), g.lat, g.lng, true
      FROM vendor v
      LEFT JOIN geo_city g
        ON g.state = upper(v.state)
       AND g.name_key = regexp_replace(
             regexp_replace(
               regexp_replace(btrim(regexp_replace(regexp_replace(lower(v.city), '[.''’]', '', 'g'), '[^a-z0-9]+', ' ', 'g')),
                              '\\msaint\\M', 'st', 'g'),
               '\\mmount\\M', 'mt', 'g'),
             '\\mfort\\M', 'ft', 'g')
     WHERE v.city IS NOT NULL AND btrim(v.city) <> ''
    ON CONFLICT DO NOTHING;
  `);

  // ── 7. Payables (§4.8) — a handful for Done|Invoiced with cost>0 ──
  let payableCount = 0;
  let vi = 0;
  for (const t of data.taskSamples) {
    if (payableCount >= 6) break;
    const meta = taskMeta.get(t.id)!;
    if (meta.statusName !== 'Done' && meta.statusName !== 'Invoiced') continue;
    const cost = toNumber(meta.fields['34. Cost']);
    if (cost === null || cost <= 0) continue;
    const vendorId = vendorIds[vi % vendorIds.length];
    vi++;
    const payStatus = meta.statusName === 'Invoiced' ? 'paid' : 'approved';
    await query(
      `INSERT INTO payable (task_id, vendor_id, amount, status)
       VALUES ($1, $2, $3, $4)`,
      [taskIdByWo.get(t.id), vendorId, cost, payStatus],
    );
    payableCount++;
  }

  // ── 8. S3 · the Quo conversation mirror for WO-39403 ───────────────────────
  // Correlation seam: WO → payable.vendor_id → vendor → quo_conversation.
  // WO-39403 is the ONLY seeded WO with a tech payable pointing at Gulf Coast,
  // so it is the only WO whose Messages tab resolves a conversation; every other
  // WO returns conversation:null.
  const quoVendorId = vendorIdByName.get(QUO_VENDOR_NAME);
  if (!quoVendorId) throw new Error(`Vendor "${QUO_VENDOR_NAME}" not seeded`);
  const quoTaskId = taskIdByWo.get(QUO_WO_NUMBER);
  if (!quoTaskId) throw new Error(`Task ${QUO_WO_NUMBER} not seeded`);

  // The tech's side of the job ($1,450 per the thread) — this row IS the link.
  await query(
    `INSERT INTO payable (task_id, vendor_id, amount, status) VALUES ($1, $2, $3, 'pending')`,
    [quoTaskId, quoVendorId, 1450],
  );
  payableCount++;

  const conversationId = await insertId(
    `INSERT INTO quo_conversation (vendor_id, counterparty_phone, quo_line_label, claimed_by)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [quoVendorId, '(409) 555-0143', 'Dispatch TX-01', 'Matt Hammond'],
  );

  await query(
    `INSERT INTO quo_job_segment (conversation_id, label, started_at)
     VALUES ($1, 'Assessment visit', $2::timestamptz)`,
    [conversationId, '2026-07-15T09:00:00Z'],
  );

  for (const c of QUO_CALLS) {
    await query(
      `INSERT INTO quo_call (conversation_id, direction, duration_seconds, ai_summary, transcript, occurred_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::timestamptz)`,
      [conversationId, c.direction, c.duration_seconds, c.ai_summary, JSON.stringify(c.transcript), c.occurred_at],
    );
  }

  // Seeded traffic is real traffic: delivered, nothing pending. Only messages
  // composed in The One (POST /messages) carry pending_sync=true.
  for (const m of QUO_MESSAGES) {
    await query(
      `INSERT INTO quo_message (conversation_id, direction, body, media, delivered, pending_sync, occurred_at)
       VALUES ($1, $2, $3, $4::jsonb, true, false, $5::timestamptz)`,
      [conversationId, m.direction, m.body, JSON.stringify(m.media), m.occurred_at],
    );
  }

  // ── 9. S4 · the demo quote + payment ledger for WO-39403 ───────────────────
  // Status is pending_approval: the WO-39403 demo opens on the screenshot's
  // state — Matt (senior_om) has submitted, Elise (atl) has not yet approved.
  // Rev 3 matches the comp's header chip.
  const mattId = principalIdByName.get('Matt Hammond');
  if (!mattId) throw new Error('Matt Hammond principal not found — quote author missing');

  const quoteId = await insertId(
    `INSERT INTO quote (task_id, status, rev, sales_tax_pct, sales_tax_set, total_rule, total_cost, specs, note_to_customer, created_by)
     VALUES ($1, 'pending_approval', 3, 8.25, true, 'incurred_plus_option', 1610, $2, $3, $4) RETURNING id`,
    [quoTaskId, QUOTE_SPECS, QUOTE_NOTE_TO_CUSTOMER, mattId],
  );

  // The "Required is to…" scope list lives on the INCURRED section (that is
  // where the comp edits it) and the summary prints it under the proposed
  // option — see buildAutoSummary()'s documented fallback.
  const incurredSectionId = await insertId(
    `INSERT INTO quote_section
       (quote_id, kind, name, narrative_reported, scope_lines, include_in_summary, position)
     VALUES ($1, 'incurred', 'Work already performed', $2, $3::jsonb, true, 0) RETURNING id`,
    [quoteId, QUOTE_INCURRED_NARRATIVE, JSON.stringify(QUOTE_SCOPE_LINES)],
  );
  const optionSectionId = await insertId(
    `INSERT INTO quote_section
       (quote_id, kind, name, narrative_reported, scope_lines, include_in_summary, position)
     VALUES ($1, 'option', $2, $3, '[]'::jsonb, true, 1) RETURNING id`,
    [quoteId, 'Condenser fan motor + start kit replacement', QUOTE_OPTION_A_NARRATIVE],
  );

  let quoteLineCount = 0;
  for (const [sectionId, lines] of [
    [incurredSectionId, QUOTE_INCURRED_LINES],
    [optionSectionId, QUOTE_OPTION_A_LINES],
  ] as [string, SeedLine[]][]) {
    let linePos = 0;
    for (const l of lines) {
      await query(
        `INSERT INTO quote_line (section_id, line_type, description, qty, rate, day_value, ot, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [sectionId, l.line_type, l.description, l.qty, l.rate, l.day_value, l.ot, linePos++],
      );
      quoteLineCount++;
    }
  }

  // S5 · this row IS the quote_review_owed clock start (the engine reads the
  // submission, not quote.updated_at, so a reviewer's own edit cannot reset it).
  // Back-dated 5 business hours against a 4-hour budget → 125%, tier 2, owed to
  // the ATL desk (Elise).
  const seededAt = new Date();
  const quoteSubmittedAt = subBusinessMs(seededAt, businessHours(S5.QUOTE_REVIEW_AGE));
  await query(
    `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, after, created_at)
     VALUES ($1, 'task', $2, 'quote_submitted', 'quote.status', $3::jsonb, $4::timestamptz)`,
    [
      mattId,
      quoTaskId,
      JSON.stringify({ status: 'pending_approval', quote_id: quoteId }),
      quoteSubmittedAt.toISOString(),
    ],
  );
  activityCount++;

  // Decision stamps follow the row's status (0016): approved rows carry the
  // approver, paid rows the approver AND the payer — Dana (AP) a day later.
  for (const p of SEED_PAYMENTS) {
    const decided = p.status === 'approved' || p.status === 'paid';
    const paid = p.status === 'paid';
    await query(
      `INSERT INTO payment_request
         (task_id, vendor_id, purpose, amount, method, status, requested_by, created_at,
          approved_by, approved_at, paid_by, paid_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz,
               $9, CASE WHEN $9::uuid IS NULL THEN NULL ELSE $8::timestamptz + interval '1 day' END,
               $10, CASE WHEN $10::uuid IS NULL THEN NULL ELSE $8::timestamptz + interval '1 day' END)`,
      [quoTaskId, quoVendorId, p.purpose, p.amount, p.method, p.status, mattId, p.created_at,
       decided ? apId : null, paid ? apId : null],
    );
  }

  // ── 10. S5 · the obligation demo state ─────────────────────────────────────
  // NOTHING here writes an obligation row. The engine is a pure function of DB
  // state; this block builds the state and the first /api/pulse read derives
  // ten live obligations from it. See the S5 table above for the full matrix.

  /** N business hours before the seed ran, on the engine's own clock. */
  const bAgo = (hours: number) => subBusinessMs(seededAt, businessHours(hours));

  /**
   * Back-date a work order's entry into its CURRENT status.
   *
   * The engine derives "in this status since" from the newest `status_changed`
   * activity row naming that status, so writing one IS how you age a clock —
   * no column to fake, and the WO's feed tells the same story the Pulse does.
   */
  async function ageStatus(
    woNumber: string,
    statusName: string,
    at: Date,
    fromStatus: string | null = null,
  ): Promise<void> {
    const taskId = taskIdByWo.get(woNumber);
    if (!taskId) throw new Error(`S5 demo state: task ${woNumber} not seeded`);
    await query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after, created_at)
       VALUES ($1, 'task', $2, 'status_changed', 'status_id', $3::jsonb, $4::jsonb, $5::timestamptz)`,
      [
        seedBotId,
        taskId,
        fromStatus === null ? null : JSON.stringify({ status_name: fromStatus }),
        JSON.stringify({ status_name: statusName }),
        at.toISOString(),
      ],
    );
    activityCount++;
  }

  // ── 10a · three new work orders ───────────────────────────────────────────
  // The ClickUp export has no emergency and nothing in "waiting for quote", so
  // two of the seven rules would have no subject at all. These three give the
  // demo its emergency and its quote backlog.
  // The blown SLA is the one anchor that cannot be expressed as "N business
  // hours ago": the rule reads a DATE, backdates the clock to sla − grace, and
  // lands the due moment at that date's 18:00 close. A fixed calendar offset
  // therefore lands on a different ratio every weekday — 4 days before a
  // Tuesday is a Friday, whose close is only 10 business hours behind Tuesday's
  // open, i.e. exactly 200% and NOT tier 3 (the boundary is `> 2`). So walk
  // back through Eastern dates and take the first whose close is at least
  // SLA_PAST_DUE_HOURS business hours behind us — progress is then
  // (grace + past_due) / grace, comfortably inside tier 3 on any weekday.
  const slaDate = ((): string => {
    const graceHours = 10; // mirrors obligation_rule.params.grace_business_hours
    for (let back = 1; back <= 21; back++) {
      const candidate = easternDateOf(new Date(seededAt.getTime() - back * 86_400_000));
      const [y, m, d] = candidate.split('-').map(Number);
      const close = easternWallToInstant(y, m, d, 18, 0);
      if (close.getTime() >= seededAt.getTime()) continue;
      const pastDueHours = diffBusinessMs(close, seededAt) / businessHours(1);
      if (pastDueHours >= S5.SLA_PAST_DUE_HOURS) {
        return candidate; // progress = (10 + pastDueHours) / 10
      }
    }
    // Unreachable in practice (21 days back always clears 16 business hours);
    // fall back to the old calendar offset rather than seeding no SLA at all.
    return easternDateOf(new Date(seededAt.getTime() - S5.SLA_DAYS_AGO * 86_400_000));
  })();
  const s5ClockStart = new Map<string, Date>([
    // 24/7 clock, 2h budget: 5 wall hours ago is 250% — tier 3, and it only
    // ever gets worse, which is the point of an unacknowledged emergency.
    [S5.EMERGENCY_WO, new Date(seededAt.getTime() - S5.EMERGENCY_AGE_HOURS * 3_600_000)],
    [S5.QUOTE_OWED_TIER0_WO, bAgo(S5.QUOTE_OWED_TIER0_AGE)],
    [S5.QUOTE_OWED_TIER2_WO, bAgo(S5.QUOTE_OWED_TIER2_AGE)],
  ]);

  for (const t of S5_TASKS) {
    const statusId = resolveStatusId(t.status);
    const statusGroup = statusGroupById.get(statusId)!;
    const homeListId = listIdByName.get(t.list) ?? null;
    if (!homeListId) throw new Error(`S5 demo state: list "${t.list}" not seeded`);
    const openedAt = s5ClockStart.get(t.wo_number)!;

    const fields: Record<string, unknown> = {
      '35. WO Description': t.description,
      Client: t.client,
      City: t.city,
      State: t.state,
      Trade: t.trade,
      '16. Client NTE 🔴': t.nte,
      '21. Comp': 'SFM',
      '22. FM': t.client,
      'Date-Time Received': easternDateOf(openedAt),
      ...(t.extraFields ?? {}),
    };
    // The blown-SLA subject. The rule reads this key out of the JSONB bag, so a
    // promoted `task.sla_due` column can land later with no rule change.
    if (t.wo_number === S5.QUOTE_OWED_TIER2_WO) fields['SLA Due Date'] = slaDate;

    const taskId = await insertId(
      `INSERT INTO task (
         wo_number, ext_name, title, description, home_list_id, status_id, status_group,
         billing_entity, client, trade, city, state, nte, date_received,
         fields, priority, created_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         'SFM', $8, $9, $10, $11, $12, $13,
         $14::jsonb, $15, $16::timestamptz
       ) RETURNING id`,
      [
        t.wo_number,
        t.ext_name,
        t.title,
        t.description,
        homeListId,
        statusId,
        statusGroup,
        t.client,
        t.trade,
        t.city,
        t.state,
        t.nte,
        easternDateOf(openedAt),
        JSON.stringify(fields),
        t.priority,
        openedAt.toISOString(),
      ],
    );
    taskIdByWo.set(t.wo_number, taskId);
    taskCount++;

    await query(
      `INSERT INTO task_list_membership (task_id, list_id, is_home) VALUES ($1, $2, true)`,
      [taskId, homeListId],
    );
    membershipCount++;

    // The 'created' row is the clock start for a work order that was never moved
    // between statuses. Stamped AT the anchor, not after it: emergency_ack is
    // silenced by any activity STRICTLY AFTER its start, and a WO must not
    // silence itself by existing.
    await query(
      `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, after, created_at)
       VALUES ($1, 'task', $2, 'created', $3::jsonb, $4::timestamptz)`,
      [
        seedBotId,
        taskId,
        JSON.stringify({ status_id: statusId, status_name: t.status, via: 'demo seed' }),
        openedAt.toISOString(),
      ],
    );
    activityCount++;
  }

  // ── 10b · age three existing work orders into their clocks ────────────────
  // WO-39403 moves from "<< invoiced not paid >>" to "!! waiting for approval".
  // It is the demo's centre of gravity (quote builder, Quo thread, payments) and
  // this is what puts TWO clocks on one work order — the client chase and the
  // quote review — which is the clearest possible statement of what an
  // obligation is: not a property of the WO, but of who owes what on it.
  {
    const statusName = '!! waiting for approval';
    const statusId = resolveStatusId(statusName);
    const statusGroup = statusGroupById.get(statusId)!;
    await query(`UPDATE task SET status_id = $1, status_group = $2 WHERE id = $3`, [
      statusId,
      statusGroup,
      quoTaskId,
    ]);
    await ageStatus(
      S5.APPROVAL_TIER2_WO,
      statusName,
      bAgo(S5.APPROVAL_TIER2_AGE),
      '<< invoiced not paid >>',
    );
  }

  // The storm front: 82% of a 5-business-day clock, tier 1 for another 9 hours.
  await ageStatus(
    S5.APPROVAL_TIER1_WO,
    '!! waiting for approval',
    bAgo(S5.APPROVAL_TIER1_AGE),
    'quote ready',
  );
  // Ambient, and visibly climbing: 10% of a 2-business-hour clock.
  await ageStatus(S5.SCHEDULE_TIER0_WO, 'approved', bAgo(S5.SCHEDULE_AGE), '!! waiting for approval');

  // ── 10c · two payment requests left in the AP queue ───────────────────────
  // The two seeded S4 rows are both `paid`, so payment_processing has no subject
  // without these. Owed by the admin desk (§4.3 defers the real routing).
  // The second one uses the MANUAL payee path (a tech who is not a vendor
  // record), so the AP queue demo shows both shapes. Gulf Coast stays on
  // WO-39403 where it is actually the tech on the job — pointing it at a
  // Minnesota job would be wrong, though harmlessly so: the Messages tab
  // correlates through `payable`, not `payment_request`.
  const s5Payments: {
    wo: string;
    purpose: string;
    amount: number;
    method: string;
    age: number;
    vendor: boolean;
    payee_name?: string;
    payee_phone?: string;
  }[] = [
    {
      wo: S5.APPROVAL_TIER2_WO,
      purpose: 'Emergency parts run — condenser fan motor',
      amount: 830,
      method: 'zelle',
      age: S5.PAYMENT_TIER2_AGE,
      vendor: true,
    },
    {
      wo: S5.QUOTE_OWED_TIER0_WO,
      purpose: 'Assessment trip charge',
      amount: 95,
      method: 'ach',
      age: S5.PAYMENT_TIER0_AGE,
      vendor: false,
      payee_name: 'Dale Whitaker',
      payee_phone: '(507) 555-0168',
    },
  ];
  for (const p of s5Payments) {
    const taskId = taskIdByWo.get(p.wo);
    if (!taskId) throw new Error(`S5 demo state: task ${p.wo} not seeded`);
    await query(
      `INSERT INTO payment_request
         (task_id, vendor_id, payee_name, payee_phone, purpose, amount, method, status,
          requested_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'requested', $8, $9::timestamptz)`,
      [
        taskId,
        p.vendor ? quoVendorId : null,
        p.payee_name ?? null,
        p.payee_phone ?? null,
        p.purpose,
        p.amount,
        p.method,
        mattId,
        bAgo(p.age).toISOString(),
      ],
    );
  }
  // ── S4 · Yoda LaborRate for the demo WO's (Comp, FM, Trade) combo ─────────
  // Drives the builder's rate presets and switches the derived sales tax on.
  const demoWo = await query<{ billing_entity: string | null; client: string | null; trade: string | null }>(
    `SELECT billing_entity, client, trade FROM task WHERE id = $1`,
    [quoTaskId],
  );
  const demo = demoWo.rows[0];
  await query(
    `INSERT INTO labor_rate (billing_entity, fm, trade, tech_rate, helper_rate, trip_rate, afterhours_rate, holiday_rate, is_sales_tax_required)
     VALUES ($1, $2, $3, 180, 95, 75, 270, 360, true)`,
    [demo?.billing_entity ?? null, demo?.client ?? null, demo?.trade ?? null],
  );
  await query(`INSERT INTO sales_tax_rate (zip, pct, source) VALUES ('77550', 8.25, 'seed')`);

  // ── 0086 (UAT Wave D, #11): one client list ────────────────────────────────
  // Every client named on a work order, a site or a PM schedule has a client
  // record — the same INSERT as migrations/0086_uat_data.sql, run here because
  // the seed writes its work orders after the migrations ran (keep in step).
  // `client` is not truncated (no FK reaches it), so a re-seed adds nothing new.
  await query(
    `INSERT INTO client (name)
     SELECT DISTINCT ON (lower(btrim(n))) btrim(n)
       FROM (
         SELECT client AS n FROM task WHERE deleted_at IS NULL AND btrim(COALESCE(client, '')) <> ''
         UNION
         SELECT client FROM site WHERE deleted_at IS NULL AND btrim(COALESCE(client, '')) <> ''
         UNION
         SELECT client FROM pm_schedule WHERE btrim(COALESCE(client, '')) <> ''
       ) x
      WHERE NOT EXISTS (SELECT 1 FROM client c WHERE c.deleted_at IS NULL AND lower(btrim(c.name)) = lower(btrim(x.n)))
      ORDER BY lower(btrim(n))
     ON CONFLICT DO NOTHING`,
  );

  // 0256 · who may open /green-thumb. The TRUNCATE of principal emptied the
  // list; the same seven people as the migration — KEEP IN STEP.
  await query(
    `INSERT INTO client_report_access (report, principal_id)
     SELECT 'green-thumb', (array_agg(p.id))[1]
       FROM unnest(ARRAY['Elise%', 'Jordan Brown', 'Ashley Reitzer', 'Michael Khoury', 'Bernard Khoury', 'Steven Khoury', 'Peter Hope']) who
       JOIN principal p ON p.kind = 'human' AND p.status <> 'disabled' AND p.display_name ILIKE who
      GROUP BY who HAVING count(*) = 1
     ON CONFLICT DO NOTHING`,
  );

  // 0261 · the Innovation Team. The TRUNCATE of principal emptied the list; the
  // same two people as the migration — KEEP IN STEP.
  await query(
    `INSERT INTO innovation_team (principal_id)
     SELECT id FROM principal
      WHERE kind = 'human' AND status <> 'disabled'
        AND lower(email) IN ('eliseam@byblosvista.com', 'jordan@byblosvista.com')
     ON CONFLICT DO NOTHING`,
  );

  // ── Last: the seed marker (W4-11) ──────────────────────────────────────────
  // app_meta is migration 0082's (`npm run setup` migrates before it seeds) and
  // is NOT on the TRUNCATE list above — no FK reaches it, the row is simply
  // rewritten. The DEMO_MODE sign-in refuses until this row exists, which is
  // why it is written last: a first seed that died halfway leaves no marker.
  await query(
    `INSERT INTO app_meta (key, value) VALUES ('seeded', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify({ at: new Date().toISOString(), demo: true })],
  );

  // ── Summary ────────────────────────────────────────────────────────────────
  console.log('seed: done');
  console.log(`  containers        : ${2 + data.routing.length + listCount} (1 workspace, 1 space, ${data.routing.length} folders, ${listCount} lists)`);
  console.log(`  principals        : ${data.people.length + EXTRA_SUPER_ADMINS.length + 2} (${data.people.length + EXTRA_SUPER_ADMINS.length} human, 2 service)`);
  console.log(`  super admins      : ${superAdminCount} (${[...Object.keys(SUPER_ADMIN_BY_NAME), ...EXTRA_SUPER_ADMINS.map((a) => a.name)].join(', ')})`);
  console.log(`  statuses          : ${data.statuses.length + 1} (17 pipeline + 1 archive)`);
  console.log(`  field_defs        : ${fieldCount} (curated catalogue, S7)`);
  console.log(`  tasks             : ${taskCount}`);
  console.log(`  visits            : ${visitCount} (one closed visit per sample the export left checked out)`);
  console.log(`  fm cico methods   : ${FM_CICO_METHODS.length} (the operation's table; also in migration 0022)`);
  console.log(`  memberships       : ${membershipCount}`);
  console.log(`  vendors           : ${VENDORS.length}`);
  console.log(`  payables          : ${payableCount}`);
  console.log(`  activity (created): ${activityCount}`);
  console.log(`  quo conversations : 1 (${QUO_WO_NUMBER} ↔ ${QUO_VENDOR_NAME})`);
  console.log(`  quo calls         : ${QUO_CALLS.length}`);
  console.log(`  quo messages      : ${QUO_MESSAGES.length} (${QUO_MESSAGES.filter((m) => m.media.length === 0).length} SMS, ${QUO_MESSAGES.filter((m) => m.media.length > 0).length} MMS, ${QUO_MESSAGES.reduce((n, m) => n + m.media.length, 0)} photos)`);
  console.log(`  quo job segments  : 1`);
  console.log(`  quotes            : 1 (${QUO_WO_NUMBER}, pending_approval, 2 sections, ${quoteLineCount} lines)`);
  console.log(`  payment requests  : ${SEED_PAYMENTS.length + s5Payments.length} (${SEED_PAYMENTS.filter((p) => p.status === 'paid').length} paid, ${s5Payments.length} requested)`);
  console.log(`  S5 demo state     : ${S5_TASKS.length} new WOs (${S5_TASKS.map((t) => t.wo_number).join(', ')}), 3 clocks aged, blown SLA ${slaDate}`);
  console.log(`  S5 obligations    : 0 rows seeded — the engine derives 10 on the first /api/pulse read`);
  console.log(`                      tier 3 x2 · tier 2 x4 · tier 1 x1 · tier 0 x3`);
  console.log(`  app_meta          : seeded marker written (DEMO_MODE sign-in reads it)`);
}

main()
  .finally(() => closePool())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('seed: FAILED');
    console.error(err);
    process.exit(1);
  });
