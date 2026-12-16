// 0071 · SharePoint folders — the pure half.
//
// Seamless FM keeps one folder per work order in the team's SharePoint
// library, filed under the client, under the billing entity, under the year:
//
//   Documents / General / Work Orders - 2026 / 2026 - SFM / Bashas / WO#345437406, Phoenix, AZ
//
// The app creates those folders as clients and work orders are added, and
// copies approved files into the work-order folder. Everything that decides
// WHERE a folder goes lives here, with no I/O, so it is testable without a
// tenant and cannot touch the live library by accident. The Graph calls are
// in apps/api/src/lib/graphDrive.ts; the queue in services/sharepoint.ts.
//
// The naming convention is deliberately the same one the Ecotrak sync
// already produces (modules/integrations/ecotrak/sharepointPath.ts); the two
// must not fork, because a live tree already holds folders in this shape.
// The templates below are editable from Admin › Settings all the same, so a
// renamed root does not need a deploy.

export interface SharePointSettings {
  /** The site, e.g. https://contoso.sharepoint.com/sites/SeamlessFM. Null = not set up. */
  site_url: string | null;
  /** The document library, by its display name ("Documents"). */
  library: string;
  /** Path from the library root to the year's folder. `{year}` is replaced. */
  root_path: string;
  /** The billing-entity folder inside it. `{year}` and `{entity}` are replaced. */
  entity_folder: string;
  /** The work-order folder inside the client's. `{number}`, `{city}`, `{state}` are replaced. */
  wo_folder: string;
  /** A folder for each client added under Clients (under its billing entity). */
  client_folders: boolean;
  /** A folder for each work order created. */
  wo_folders: boolean;
  /** Approved files on a work order are copied into its folder. */
  copy_files: boolean;
  /** When each switch was last turned on. The hourly sweep files only what
      was created after that moment, so turning a switch on never backfills
      years of records by surprise. Null while the switch is off. */
  client_folders_since: string | null;
  wo_folders_since: string | null;
  copy_files_since: string | null;
}

/** 2026-12-03 (Elise) · files of Drive's From client group are copied into this
    folder inside the work order's own; it is made with the first one. */
export const SHAREPOINT_FROM_CLIENT_FOLDER = 'From client';

export const SHAREPOINT_DEFAULTS: SharePointSettings = {
  site_url: null,
  library: 'Documents',
  root_path: 'General/Work Orders - {year}',
  entity_folder: '{year} - {entity}',
  wo_folder: 'WO#{number}, {city}, {state}',
  client_folders: false,
  wo_folders: false,
  copy_files: false,
  client_folders_since: null,
  wo_folders_since: null,
  copy_files_since: null,
};

const TOGGLES = ['client_folders', 'wo_folders', 'copy_files'] as const;
type Toggle = (typeof TOGGLES)[number];

function text(v: unknown, fallback: string): string {
  if (typeof v !== 'string') return fallback;
  const t = v.trim().replace(/^\/+|\/+$/g, '');
  return t === '' ? fallback : t;
}

/**
 * Whatever was stored or posted, made whole. `now` stamps a switch that is
 * being turned on; a switch that stays on keeps its stamp, one turned off
 * loses it.
 */
export function cleanSharePointSettings(raw: unknown, now: string = new Date().toISOString()): SharePointSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const site = typeof r.site_url === 'string' ? r.site_url.trim().replace(/\/+$/, '') : '';
  const out: SharePointSettings = {
    site_url: /^https:\/\/[^/\s]+/.test(site) ? site : null,
    library: text(r.library, SHAREPOINT_DEFAULTS.library),
    root_path: text(r.root_path, SHAREPOINT_DEFAULTS.root_path),
    entity_folder: text(r.entity_folder, SHAREPOINT_DEFAULTS.entity_folder),
    wo_folder: text(r.wo_folder, SHAREPOINT_DEFAULTS.wo_folder),
    client_folders: r.client_folders === true,
    wo_folders: r.wo_folders === true,
    copy_files: r.copy_files === true,
    client_folders_since: null,
    wo_folders_since: null,
    copy_files_since: null,
  };
  for (const t of TOGGLES) {
    const key = `${t}_since` as `${Toggle}_since`;
    const prev = typeof r[key] === 'string' ? (r[key] as string) : null;
    out[key] = out[t] ? prev ?? now : null;
  }
  return out;
}

/** Is the site known at all? (Credentials are a separate, server-side check.) */
export function sharePointSiteSet(s: SharePointSettings): boolean {
  return s.site_url !== null;
}

// ── Names ───────────────────────────────────────────────────────────────────

/**
 * SharePoint rejects " * : < > ? / \ | in item names, and trailing dots or
 * spaces. Everything illegal becomes "-" so the name stays recognisable.
 * (Same rule as the Ecotrak sync — keep them identical.)
 */
export function sharePointSafeName(name: string): string {
  return String(name)
    .replace(/["*:<>?/\\|]/g, '-')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
}

const US_STATE_ABBR: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA',
  colorado: 'CO', connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC',
  florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL',
  indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA',
  maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV',
  'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
  'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK',
  oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
  'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT',
  virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
};

/** "Arizona" → "AZ"; "az" → "AZ"; anything else as typed (trimmed) or null. */
export function sharePointStateAbbr(name: string | null | undefined): string | null {
  if (!name) return null;
  const k = String(name).trim();
  if (k === '') return null;
  const hit = US_STATE_ABBR[k.toLowerCase()];
  if (hit) return hit;
  if (k.length === 2) return k.toUpperCase();
  return k;
}

/**
 * The number that follows "WO#" in the folder name: the client's WO number
 * (ext_name) when there is one — an Ecotrak ECO-<id> files as WO#<id>, our
 * WO-45518 as WO#Flynn-27241-012 — else ours, a WO-39403 becoming WO#39403.
 */
export function sharePointWoNumber(woNumber: string, extName: string | null | undefined): string {
  const n = String(woNumber ?? '').trim();
  const ext = String(extName ?? '').trim();
  // 2026-12-02 (Elise) · the team names a folder by the CLIENT's WO number
  // ("WO#Flynn-27241-012, Bonita Springs, FL" for our WO-45518), so the
  // client WO # wins whenever there is one.
  if (ext !== '') return ext.replace(WO_PREFIX, '') || ext;
  return n.replace(WO_PREFIX, '') || n;
}

/** A leading "WO" with a separator or straight before a digit ("WO-39403",
    "WO#39403", "wo 39403", "WO39403") — never the start of a number that
    merely begins with WO, like 7-Eleven's "WOT1960828". */
const WO_PREFIX = /^WO(?:\s*[#:\-–]\s*|\s+|(?=\d))/i;

/** `{name}` placeholders, each value made safe for a single folder name. */
export function fillSharePointTemplate(template: string, vars: Record<string, string | number | null | undefined>): string {
  return template.replace(/\{(\w+)\}/g, (_m, key: string) => {
    const v = vars[key];
    return v === null || v === undefined ? '' : String(v);
  });
}

/** A template segment, filled, cleaned of the ", " a missing value leaves. */
function segment(template: string, vars: Record<string, string | number | null | undefined>): string {
  const filled = fillSharePointTemplate(template, vars)
    .replace(/,\s*(?=,|$)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/[,\s]+$/, '');
  return sharePointSafeName(filled);
}

export interface SharePointClientPlace {
  year: number;
  /** The billing entity (`21. Comp`): SFM, BKR (AF, TPM and EDS closed in 0134, RF in 0137). */
  entity: string;
  /** The client's name as written on the client record. */
  client: string;
}

export interface SharePointWoPlace extends SharePointClientPlace {
  number: string;
  city: string | null;
  state: string | null;
}

/** "General/Work Orders - 2026/2026 - SFM" — the root path may hold slashes. */
export function sharePointEntityPath(s: SharePointSettings, year: number, entity: string): string {
  const root = fillSharePointTemplate(s.root_path, { year })
    .split('/')
    .map((p) => sharePointSafeName(p))
    .filter((p) => p !== '')
    .join('/');
  const ent = segment(s.entity_folder, { year, entity: entity.trim() });
  return [root, ent].filter((p) => p !== '').join('/');
}

/** "General/Work Orders - 2026/2026 - SFM/Bashas" */
export function sharePointClientPath(s: SharePointSettings, p: SharePointClientPlace): string {
  return `${sharePointEntityPath(s, p.year, p.entity)}/${sharePointSafeName(p.client)}`;
}

/** "WO#345437406, Phoenix, AZ" — a missing city or state is dropped, not left blank. */
export function sharePointWoFolderName(s: SharePointSettings, p: SharePointWoPlace): string {
  return segment(s.wo_folder, { number: p.number, city: p.city?.trim() || null, state: sharePointStateAbbr(p.state) });
}

/** "General/Work Orders - 2026/2026 - SFM/Bashas/WO#345437406, Phoenix, AZ" */
export function sharePointWoPath(s: SharePointSettings, p: SharePointWoPlace): string {
  return `${sharePointClientPath(s, p)}/${sharePointWoFolderName(s, p)}`;
}

/** The year a work order is filed under: when it was received, else when it was created. */
export function sharePointYearOf(dateReceived: string | null | undefined, createdAt: string | null | undefined, now = new Date()): number {
  for (const v of [dateReceived, createdAt]) {
    if (!v) continue;
    const y = Number(String(v).slice(0, 4));
    if (Number.isFinite(y) && y >= 2000 && y <= 2100) return y;
  }
  return now.getUTCFullYear();
}

// ── Which folder is the client's (Elise, 2026-12-02) ─────────────────────────
//
// The team's library already holds a folder per client under "{year} - {Comp}",
// often spelled differently from the client record ("Flynn" for Flynn Group,
// "7-Eleven" for 7-11). A second folder for a client that has one is what must
// never happen, so before OBI makes a client folder it reads what is there:
//   same       — the same name, or the same letters and digits ("Bashas" for
//                Basha's, "MOD PIZZA" for MOD Pizza): that folder is used;
//   close      — one name inside the other, or a letter or two apart
//                ("Polo Campero", "Menards Casper"): nothing is made, the
//                client's SharePoint folder is set by a person first;
//   none       — no folder resembles it: nothing is made either ("IRC" lives
//                in "Innovative Renal Care", which no rule could guess). A
//                client folder is made only under the name a person wrote in
//                the client's SharePoint folder.

/** Letters and digits only, lower case: "Basha's" and "Bashas" read alike. */
export function sharePointNameKey(name: string): string {
  return String(name ?? '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
}

function editDistance(a: string, b: string, cap: number): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > cap) return cap + 1;
    prev = cur;
  }
  return prev[b.length];
}

export type SharePointClientFolderMatch =
  | { kind: 'same'; folder: string }
  | { kind: 'close'; folders: string[] }
  | { kind: 'none' };

/** The client's folder among the folders under its "{year} - {Comp}" folder. */
export function matchClientFolder(client: string, folders: string[]): SharePointClientFolderMatch {
  const want = String(client ?? '').trim();
  const exact = folders.find((f) => f.trim().toLowerCase() === want.toLowerCase());
  if (exact) return { kind: 'same', folder: exact };
  const key = sharePointNameKey(want);
  if (key === '') return { kind: 'none' };
  const same = folders.filter((f) => sharePointNameKey(f) === key);
  if (same.length === 1) return { kind: 'same', folder: same[0] };
  if (same.length > 1) return { kind: 'close', folders: same };
  const close = folders.filter((f) => {
    const k = sharePointNameKey(f);
    if (k === '') return false;
    if (Math.min(k.length, key.length) >= 3 && (k.includes(key) || key.includes(k))) return true;
    return Math.min(k.length, key.length) >= 5 && editDistance(k, key, 2) <= 2;
  });
  return close.length > 0 ? { kind: 'close', folders: close } : { kind: 'none' };
}

/** A work order's existing folder in its client folder: a name that starts
    "WO#<number>" (any case, spaces around "#" ignored) and whose number ends
    there — "WO#8133555, Hurricane,WV" for 8133555, never "WO#81335551". */
export function matchWoFolder(number: string, folders: string[]): string | null {
  const n = String(number ?? '').trim().toLowerCase();
  if (n === '') return null;
  for (const f of folders) {
    const m = f.trim().toLowerCase().match(/^wo\s*#\s*(.*)$/);
    if (!m) continue;
    const rest = m[1];
    if (!rest.startsWith(n)) continue;
    const next = rest.charAt(n.length);
    if (next === '' || !/[a-z0-9]/.test(next)) return f;
  }
  return null;
}

/** The refusal a close match gets (on the folder row and in the Admin list). */
export function closeClientFolderMessage(client: string, folders: string[], entityPath: string): string {
  const list = folders.map((f) => `"${f}"`).join(', ');
  return `SharePoint already has ${list} under "${entityPath}", which looks like ${client}. ` +
    `Open the client in Clients and set its SharePoint folder (the exact folder name, or ${client} to make a new one).`;
}

/** The refusal when nothing under the entity folder resembles the client. */
export function missingClientFolderMessage(client: string, entityPath: string): string {
  return `No folder for ${client} under "${entityPath}". Open the client in Clients and set its SharePoint folder: ` +
    `the name of its folder there, or the name for a new one.`;
}

// ── Rows the API hands the browser ──────────────────────────────────────────

export type SharePointFolderKind = 'client' | 'work_order';
export type SharePointFolderStatus = 'pending' | 'created' | 'failed' | 'skipped';
export type SharePointFileStatus = 'pending' | 'copied' | 'failed' | 'skipped';

export interface SharePointFolderRef {
  id: string;
  kind: SharePointFolderKind;
  entity_id: string;
  entity_name: string;
  path: string;
  web_url: string | null;
  status: SharePointFolderStatus;
  error: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
}

export interface SharePointConnection {
  /** SHAREPOINT_* (or the mail / sign-in registration) credentials are set. */
  credentials: boolean;
  /** A site URL is on file. */
  site: boolean;
  /** Both, so folders can be made. */
  ready: boolean;
}

export interface SharePointOverview {
  settings: SharePointSettings;
  connection: SharePointConnection;
  counts: Record<SharePointFolderKind, Record<SharePointFolderStatus, number>>;
  files: Record<SharePointFileStatus, number>;
  /** Copies of files removed from a Drive tab, sent to the recycle bin (0244). */
  removals: { removed: number; pending: number; failed: number };
  recent_failures: SharePointFolderRef[];
  can_edit: boolean;
}

/** What "Test connection" answers. */
export interface SharePointTestResult {
  ok: boolean;
  site_name?: string;
  library_name?: string;
  root_web_url?: string;
  error?: string;
}

/** The one-line reading of a folder row for a chip or a table cell. */
export function describeSharePointStatus(f: Pick<SharePointFolderRef, 'status' | 'error' | 'attempts'>): string {
  switch (f.status) {
    case 'created':
      return 'In SharePoint';
    case 'pending':
      return f.attempts > 0 ? 'Retrying…' : 'Folder pending';
    case 'failed':
      return `Folder failed${f.error ? ` — ${f.error}` : ''}`;
    case 'skipped':
      return `Not filed${f.error ? ` — ${f.error}` : ''}`;
  }
}
