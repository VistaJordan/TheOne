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

export type PopupSound = 'windows' | 'none' | 'chime' | 'bell' | 'pop' | 'ping';

/** `windows` = the sound Windows plays for any notification; the others are
    played by an open OBI tab (a page cannot choose Windows' sound, so with no
    OBI tab open the Windows sound plays instead). */
export const POPUP_SOUNDS: { id: PopupSound; label: string }[] = [
  { id: 'windows', label: 'Windows sound' },
  { id: 'chime', label: 'Chime' },
  { id: 'bell', label: 'Bell' },
  { id: 'pop', label: 'Pop' },
  { id: 'ping', label: 'Ping' },
  { id: 'none', label: 'No sound' },
];

export interface PopupQuietHours {
  on: boolean;
  /** 'HH:MM', the person's own clock. */
  from: string;
  to: string;
  /** The IANA zone the times are in (the browser's, when saved). */
  tz: string;
}

export interface PopupSettings {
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
  const sound = POPUP_SOUNDS.some((s) => s.id === r.sound) ? (r.sound as PopupSound) : d.sound;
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
  return { kinds, sound, paused_until: paused, quiet };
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

export type PopupVerdict = 'pop' | 'kind_off' | 'paused' | 'quiet_hours';

/** Whether a notice of `kind` pops up for this person at `now`. */
export function popupVerdict(s: PopupSettings, kind: string, now: Date): PopupVerdict {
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
}

export interface PopupTestResult {
  sent: number;
  failed: number;
}
