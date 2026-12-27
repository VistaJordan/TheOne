// Pop-up notifications (Elise, 2026-12-20): Windows shows OBI's notifications
// at the bottom of the screen, like Teams, even with the OBI tab closed (Web
// Push through the browser). Each person picks, on Settings › Pop-up
// notifications, which kinds pop up, the sound and Do not disturb. The bell is
// untouched: everyone still receives every notice they receive today; these
// settings only decide which of them ALSO pop up.
//
// Pure: the settings' shape, the defaults, the sound list and the "may this
// pop up now?" rule the API asks before each push.

import { NOTICE_TYPES, type NoticeGroupId } from './notices';
import { OBI_TIME_ZONE } from './easternTime';
import { DISPATCHER_ROLE_CODES } from './access';

/** The user_pref key the settings live under (the REAL person's, never the
    one viewed as). */
export const POPUP_SETTINGS_PREF_KEY = 'notify.popup';

/** Elise: "start with approvals and mentions". Every kind of the Approvals &
    requests group, plus mentions. */
export const POPUP_DEFAULT_KINDS: readonly string[] = [
  'wo_mention',
  ...Object.entries(NOTICE_TYPES)
    .filter(([, t]) => t.group === 'approvals')
    .map(([k]) => k),
];

/** The groups the settings page lists (the Pulse's pings are not notices and
    do not pop up). */
export const POPUP_GROUPS: NoticeGroupId[] = ['work_orders', 'approvals', 'vendors'];

/** Who can receive each kind (Elise, 2026-12-20: "users should only see
    notifications that make sense for them"). The settings page lists a kind
    only when the person matches ANY of its entries: a grant (the one the API
    asks before sending that notice — the deciders' approve, the requester's
    create, the section's view; unset inherits like every permission check),
    or a role, for the notices sent to a SEAT on the work order (Assignee =
    the dispatchers, TL / ATL / AM = those roles). A kind missing here needs
    `work_orders` view. Super admins see them all. */
export type PopupNeed = { perm: [string, 'view' | 'create' | 'edit' | 'approve'] } | { roles: readonly string[] };

const DISPATCHERS = DISPATCHER_ROLE_CODES;
const TEAM_LEADS = ['tl', 'atl', 'am'] as const;
/** Every inbox section's approve, and the parents a reminder falls back to. */
const DECIDES_SOMETHING: PopupNeed[] = [
  ...['approvals', 'approvals/status', 'approvals/nte', 'approvals/money', 'approvals/reviews', 'approvals/snooze',
    'approvals/rates', 'approvals/quotes', 'approvals/payments', 'approvals/purchases', 'quotes', 'payments',
    'purchasing', 'purchasing/requests'].map((k): PopupNeed => ({ perm: [k, 'approve'] })),
];

export const POPUP_KIND_NEEDS: Record<string, PopupNeed[]> = {
  // Sent to the people in the Assignee seat, which holds dispatchers only.
  wo_assigned: [{ roles: DISPATCHERS }],
  assignment: [{ roles: DISPATCHERS }],
  quote_due: [{ roles: DISPATCHERS }],
  vendor_portal: [{ roles: DISPATCHERS }],
  // Sent to the dispatcher who wrote the quote.
  quote_edited: [{ roles: DISPATCHERS }],
  quote_rate_by_trade: [{ roles: DISPATCHERS }],
  quote_decided: [{ roles: DISPATCHERS }],
  // Assignee, TL and ATL seats.
  wo_message: [{ roles: [...DISPATCHERS, 'tl', 'atl'] }],
  // TL, ATL and AM seats.
  status_requested: [{ roles: TEAM_LEADS }],
  rate_change_requested: [{ roles: TEAM_LEADS }],
  signoff_low_rating: [{ roles: TEAM_LEADS }],
  // Whoever asked: an NTE increase needs work orders edit, a payment request payments create.
  nte_increase_decided: [{ perm: ['work_orders', 'edit'] }],
  payment_rejected: [{ perm: ['payments', 'create'] }],
  // Told to whoever started the offers (vendors/dispatch edit runs them).
  dispatch: [{ perm: ['vendors/dispatch', 'edit'] }],
  nte_increase: [{ perm: ['approvals/nte', 'approve'] }],
  approval_reminder: DECIDES_SOMETHING,
  work_permit: [{ perm: ['maintenance/permits', 'create'] }, { perm: ['maintenance/permits', 'approve'] }],
  purchasing: [{ perm: ['purchasing/requests', 'create'] }, { perm: ['purchasing/requests', 'approve'] }, { perm: ['purchasing/orders', 'create'] }],
  credit_note: [{ perm: ['payments', 'approve'] }],
  asset_request: [{ perm: ['assets/requests', 'approve'] }],
  asset_request_decided: [{ perm: ['assets/requests', 'create'] }],
  vendor_review: [{ perm: ['vendors/review', 'approve'] }],
  vendor_onboarding: [{ perm: ['vendors/review', 'approve'] }],
  vendor_task: [{ perm: ['vendors', 'view'] }],
  vendor_task_decided: [{ perm: ['vendors', 'view'] }],
  vendor_assigned: [{ perm: ['vendors', 'view'] }],
  vendor_blacklisted: [{ perm: ['vendors', 'view'] }],
  vendor_expiry: [{ perm: ['vendors', 'view'] }],
};

export interface PopupAudience {
  /** Their permission check (the browser's `useCan`). */
  can: (key: string, action: 'view' | 'create' | 'edit' | 'approve') => boolean;
  role: string | null;
  superAdmin: boolean;
}

/** Whether this person can receive notices of `kind`. */
export function popupKindRelevant(kind: string, who: PopupAudience): boolean {
  if (who.superAdmin) return true;
  const needs = POPUP_KIND_NEEDS[kind] ?? [{ perm: ['work_orders', 'view'] }];
  return needs.some((n) => ('roles' in n ? who.role != null && n.roles.includes(who.role) : who.can(n.perm[0], n.perm[1])));
}

export type PopupSound = 'windows' | 'none' | 'chime' | 'bell' | 'pop' | 'ping' | 'custom';

/** The built-in sounds. `windows` = the sound Windows plays for any
    notification; the others are played by an open OBI tab (a page cannot choose
    Windows' sound, so with no OBI tab open the Windows sound plays instead).
    `custom` (the person's own file, below) is offered beside them. */
export const POPUP_SOUNDS: { id: Exclude<PopupSound, 'custom'>; label: string }[] = [
  { id: 'windows', label: 'Windows sound' },
  { id: 'chime', label: 'Chime' },
  { id: 'bell', label: 'Bell' },
  { id: 'pop', label: 'Pop' },
  { id: 'ping', label: 'Ping' },
  { id: 'none', label: 'No sound' },
];

// ── Their own sound (Elise, 2026-12-20) ────────────────────────────────────
// Each person may add one short audio file, kept with their account
// (table popup_sound, migration 0249) and offered as "My sound". Like the
// built-in sounds it is played by an open OBI tab.

export const POPUP_CUSTOM_SOUND_LABEL = 'My sound';
/** 1 MB: a few seconds of MP3 or WAV. */
export const POPUP_SOUND_MAX_BYTES = 1024 * 1024;
/** The browser refuses a longer file; playback is cut here too. */
export const POPUP_SOUND_MAX_SECONDS = 10;
export const POPUP_SOUND_TYPES = ['audio/mpeg', 'audio/wav'] as const;
export type PopupSoundType = (typeof POPUP_SOUND_TYPES)[number];

/** What the file really is, read off its first bytes (the name and the type
    the browser claims are not trusted): MP3 (an ID3 tag or an MPEG audio frame)
    or WAV (RIFF … WAVE). Anything else is null. */
export function popupSoundTypeOf(bytes: Uint8Array): PopupSoundType | null {
  if (bytes.length < 12) return null;
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
  if (ascii(0, 3) === 'ID3') return 'audio/mpeg';
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0) return 'audio/mpeg';
  return null;
}

/** Why a file cannot be their sound (null = it can). */
export function popupSoundProblem(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return 'The file is empty.';
  if (bytes.length > POPUP_SOUND_MAX_BYTES) return 'The sound must be 1 MB or smaller.';
  if (!popupSoundTypeOf(bytes)) return 'The sound must be an MP3 or WAV file.';
  return null;
}

/** A person's own sound, as the settings page lists it (the file itself is
    read from GET /popups/sound). */
export interface PopupCustomSound {
  file_name: string;
  byte_size: number;
  updated_at: string;
}

export interface PopupQuietHours {
  on: boolean;
  /** 'HH:MM', the person's own clock. */
  from: string;
  to: string;
  /** The IANA zone the times are in (the browser's, when saved). */
  tz: string;
}

export interface PopupSettings {
  /** Elise, 2026-12-22: pop-ups are on for everyone unless the person turned
      them off (Settings › Turn off pop-ups). True = turned off by them: no
      browser of theirs pops anything and none is turned on by itself. */
  off: boolean;
  /** The kinds that pop up. */
  kinds: string[];
  sound: PopupSound;
  /** Do not disturb: paused until this instant; `forever` = until turned back
      on; null = not paused. */
  paused_until: string | null;
  quiet: PopupQuietHours;
}

export const POPUP_PAUSED_FOREVER = 'forever';

export function defaultPopupSettings(): PopupSettings {
  return {
    off: false,
    kinds: [...POPUP_DEFAULT_KINDS],
    sound: 'windows',
    paused_until: null,
    quiet: { on: false, from: '18:00', to: '08:00', tz: OBI_TIME_ZONE },
  };
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const KIND = /^[a-z0-9_.]{1,64}$/;

function validZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.length === 0 || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Whatever is stored (or sent), as a complete settings object: unknown
    parts fall back to the defaults, never an error. */
export function normalizePopupSettings(raw: unknown): PopupSettings {
  const d = defaultPopupSettings();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Record<string, unknown>;
  const kinds = Array.isArray(r.kinds)
    ? [...new Set(r.kinds.filter((k): k is string => typeof k === 'string' && KIND.test(k)))].slice(0, 100)
    : d.kinds;
  const sound =
    r.sound === 'custom' || POPUP_SOUNDS.some((s) => s.id === r.sound) ? (r.sound as PopupSound) : d.sound;
  let paused: string | null = null;
  if (r.paused_until === POPUP_PAUSED_FOREVER) paused = POPUP_PAUSED_FOREVER;
  else if (typeof r.paused_until === 'string' && !Number.isNaN(Date.parse(r.paused_until))) {
    paused = new Date(r.paused_until).toISOString();
  }
  const q = (r.quiet && typeof r.quiet === 'object' ? r.quiet : {}) as Record<string, unknown>;
  const quiet: PopupQuietHours = {
    on: q.on === true,
    from: typeof q.from === 'string' && HHMM.test(q.from) ? q.from : d.quiet.from,
    to: typeof q.to === 'string' && HHMM.test(q.to) ? q.to : d.quiet.to,
    tz: validZone(q.tz) ? q.tz : d.quiet.tz,
  };
  return { off: r.off === true, kinds, sound, paused_until: paused, quiet };
}

/** Minutes after midnight on the wall clock of `tz` at `now`. */
function wallMinutes(now: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return (h % 24) * 60 + m;
}

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Inside the quiet hours: from ≤ now < to, or across midnight when `to` is
    at or before `from`. From = to means no quiet hours. */
export function inQuietHours(q: PopupQuietHours, now: Date): boolean {
  if (!q.on) return false;
  const from = toMin(q.from);
  const to = toMin(q.to);
  if (from === to) return false;
  const t = wallMinutes(now, q.tz);
  return from < to ? t >= from && t < to : t >= from || t < to;
}

/** Paused right now (Do not disturb). */
export function popupsPaused(s: Pick<PopupSettings, 'paused_until'>, now: Date): boolean {
  if (s.paused_until === POPUP_PAUSED_FOREVER) return true;
  return s.paused_until != null && Date.parse(s.paused_until) > now.getTime();
}

export type PopupVerdict = 'pop' | 'turned_off' | 'kind_off' | 'paused' | 'quiet_hours';

/** Whether a notice of `kind` pops up for this person at `now`. */
export function popupVerdict(s: PopupSettings, kind: string, now: Date): PopupVerdict {
  if (s.off) return 'turned_off';
  if (!s.kinds.includes(kind)) return 'kind_off';
  if (popupsPaused(s, now)) return 'paused';
  if (inQuietHours(s.quiet, now)) return 'quiet_hours';
  return 'pop';
}

/** The pause options the page offers. "Until tomorrow morning" = 8 AM on the
    next day of the person's clock (`tz`). */
export function pauseUntil(option: '1h' | 'tomorrow' | 'forever', now: Date, tz: string): string {
  if (option === 'forever') return POPUP_PAUSED_FOREVER;
  if (option === '1h') return new Date(now.getTime() + 3_600_000).toISOString();
  // 8:00 tomorrow on the wall clock of tz: step to tomorrow's date there, then
  // find the UTC instant whose wall time is 08:00 (DST-safe, two passes).
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const [y, m, d] = day.split('-').map(Number);
  let guess = Date.UTC(y, m - 1, d + 1, 8, 0);
  for (let i = 0; i < 2; i += 1) {
    const wall = wallMinutes(new Date(guess), tz);
    guess -= (wall - 8 * 60) * 60_000;
  }
  return new Date(guess).toISOString();
}

/** What one pop-up carries to the browser (the push payload). */
export interface PopupPayload {
  /** app_notice id: the click marks it read. */
  id: string;
  kind: string;
  title: string;
  body: string | null;
  /** An in-app path the click opens. */
  url: string;
  sound: PopupSound;
  /** With the person's own sound: its version (updated_at), so an open tab
      plays the file as it is now, not a copy it kept. */
  sound_v?: string;
  /** Replaces an earlier pop-up with the same tag (a test, one dedupe key). */
  tag: string;
}

// ── The settings API ───────────────────────────────────────────────────────

export interface PopupStatus {
  /** Pop-ups can be sent from this server (keys ready, not the demo). */
  available: boolean;
  /** The public VAPID key the browser subscribes with (base64url). */
  public_key: string | null;
  settings: PopupSettings;
  /** How many browsers this person has turned pop-ups on in. */
  browsers: number;
  /** Their own sound, when they added one. */
  custom_sound: PopupCustomSound | null;
}

export interface PopupTestResult {
  sent: number;
  failed: number;
}
