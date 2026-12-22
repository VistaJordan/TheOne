// Pop-up notifications, the browser half (Elise, 2026-12-20). The service
// worker is public/sw.js; the API half is services/popupNotices.ts.
//
// A browser is turned on for ONE person: the id of whoever turned it on is
// kept beside it (localStorage), so when someone else signs in on the same
// browser it is turned off instead of showing them another person's
// notifications; signing out turns it off too.

import { POPUP_SOUND_MAX_SECONDS, type PopupSound } from '@theone/shared';
import { getPopupStatus, popupSoundUrl, removePopupSubscription, savePopupSubscription } from '../api/client';

const OWNER_KEY = 'obi.popups.owner';
const WORKER_URL = '/sw.js';

export function popupsSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export type PopupPermission = 'granted' | 'denied' | 'default' | 'unsupported';

export function popupPermission(): PopupPermission {
  if (!popupsSupported()) return 'unsupported';
  return Notification.permission;
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration(WORKER_URL);
  return existing ?? navigator.serviceWorker.register(WORKER_URL);
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!popupsSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration(WORKER_URL);
  return reg ? reg.pushManager.getSubscription() : null;
}

function asInput(sub: PushSubscription): { endpoint: string; keys: { p256dh: string; auth: string } } {
  const json = sub.toJSON();
  return { endpoint: sub.endpoint, keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' } };
}

/** Whether THIS browser shows pop-ups for this person. */
export async function popupsOnHere(userId: string): Promise<boolean> {
  const sub = await currentSubscription();
  return Boolean(sub) && localStorage.getItem(OWNER_KEY) === userId && popupPermission() === 'granted';
}

/** Turn on: asks the browser's "Allow notifications?" first. Returns the
    permission the person gave. */
export async function turnPopupsOn(userId: string, publicKey: string): Promise<PopupPermission> {
  if (!popupsSupported()) return 'unsupported';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission;
  const reg = await registration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another key (or for someone else) is replaced.
  if (sub && localStorage.getItem(OWNER_KEY) !== userId) {
    await sub.unsubscribe().catch(() => undefined);
    sub = null;
  }
  if (!sub) {
    // The browser asks its push service (Google's for Chrome, Microsoft's for
    // Edge); a blocked network would leave the button waiting for ever.
    const subscribing = reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    sub = await Promise.race([
      subscribing,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('The browser could not reach its notification service. Check the connection and try again.')), 30_000),
      ),
    ]);
  }
  await savePopupSubscription(asInput(sub));
  localStorage.setItem(OWNER_KEY, userId);
  return 'granted';
}

/** Turn off in this browser. Never throws. */
export async function turnPopupsOff(): Promise<void> {
  try {
    const sub = await currentSubscription();
    if (sub) {
      await removePopupSubscription(sub.endpoint).catch(() => undefined);
      await sub.unsubscribe().catch(() => undefined);
    }
  } finally {
    localStorage.removeItem(OWNER_KEY);
  }
}

/** On every sign-in to the app: a browser turned on by this person is told
    to the server again (it may have a new address); one turned on by someone
    else is turned off. Never throws. */
let syncedFor: string | null = null;

export async function syncPopupsForUser(userId: string): Promise<void> {
  // Once per person per page load (AppShell mounts on every page).
  if (syncedFor === userId) return;
  syncedFor = userId;
  try {
    const sub = await currentSubscription();
    if (!sub) return;
    if (localStorage.getItem(OWNER_KEY) === userId && popupPermission() === 'granted') {
      await savePopupSubscription(asInput(sub));
    } else {
      await sub.unsubscribe().catch(() => undefined);
      localStorage.removeItem(OWNER_KEY);
    }
  } catch {
    /* pop-ups are a convenience; the bell still works */
  }
}

// ── On for everyone (Elise, 2026-12-22) ─────────────────────────────────────
// Pop-ups are on unless the person turned them off (settings.off). On every
// page load this browser is turned on for the signed-in person by itself:
// with the browser's permission already given, at once; otherwise on their
// first click or key press in OBI (browsers ask "Allow notifications?" only
// after a gesture), at most once a day per browser if they close that
// question without answering. A browser set to Block is left alone.

const ASKED_KEY = 'obi.popups.asked';
const ASK_AGAIN_MS = 24 * 60 * 60 * 1000;
let autoFor: string | null = null;

export async function autoTurnPopupsOn(userId: string): Promise<void> {
  if (autoFor === userId) return;
  autoFor = userId;
  try {
    if (!popupsSupported() || popupPermission() === 'denied') return;
    if (await popupsOnHere(userId)) return;
    const st = await getPopupStatus();
    if (!st.available || !st.public_key || st.settings.off) return;
    const key = st.public_key;
    if (popupPermission() === 'granted') {
      await turnPopupsOn(userId, key);
      return;
    }
    const asked = Number(localStorage.getItem(ASKED_KEY) ?? 0);
    if (asked && Date.now() - asked < ASK_AGAIN_MS) return;
    const onGesture = () => {
      window.removeEventListener('pointerdown', onGesture, true);
      window.removeEventListener('keydown', onGesture, true);
      localStorage.setItem(ASKED_KEY, String(Date.now()));
      void turnPopupsOn(userId, key)
        .then((p) => {
          if (p === 'granted') localStorage.removeItem(ASKED_KEY);
        })
        .catch(() => undefined);
    };
    window.addEventListener('pointerdown', onGesture, true);
    window.addEventListener('keydown', onGesture, true);
  } catch {
    /* pop-ups are a convenience; the bell still works */
  }
}

// ── Sounds (played by an open OBI tab; see sw.js) ──────────────────────────

type Note = { f: number; at: number; len: number; type?: OscillatorType; gain?: number; to?: number };

const SOUNDS: Record<Exclude<PopupSound, 'windows' | 'none' | 'custom'>, Note[]> = {
  chime: [
    { f: 880, at: 0, len: 0.35 },
    { f: 1318.5, at: 0.16, len: 0.5 },
  ],
  bell: [
    { f: 660, at: 0, len: 1.3, gain: 0.32 },
    { f: 1320, at: 0, len: 0.9, gain: 0.12 },
    { f: 1980, at: 0, len: 0.5, gain: 0.05 },
  ],
  pop: [{ f: 380, to: 920, at: 0, len: 0.1, type: 'triangle', gain: 0.4 }],
  ping: [{ f: 1568, at: 0, len: 0.4, gain: 0.25 }],
};

let audio: AudioContext | null = null;

// Their own sound: the file is fetched once per version and kept decoded.
let custom: { version: string | null; buffer: AudioBuffer } | null = null;

/** Decodes an audio file; null when the browser cannot read it. */
export async function decodeSound(data: ArrayBuffer): Promise<AudioBuffer | null> {
  try {
    audio = audio ?? new AudioContext();
    return await audio.decodeAudioData(data);
  } catch {
    return null;
  }
}

/** Forget the kept copy (after adding or removing a sound). */
export function forgetCustomSound(): void {
  custom = null;
}

async function playCustomSound(version: string | null): Promise<void> {
  try {
    if (!custom || (version && custom.version !== version)) {
      const res = await fetch(popupSoundUrl(), { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      const buffer = await decodeSound(await res.arrayBuffer());
      if (!buffer) throw new Error('undecodable');
      custom = { version, buffer };
    }
    audio = audio ?? new AudioContext();
    void audio.resume();
    const src = audio.createBufferSource();
    src.buffer = custom.buffer;
    src.connect(audio.destination);
    src.start();
    src.stop(audio.currentTime + POPUP_SOUND_MAX_SECONDS);
  } catch {
    playPopupSound('chime'); // the file is gone or unreadable: still make a sound
  }
}

/** Plays one of the sounds the Settings page offers ("Windows sound" and "No
    sound" are silent here; "My sound" is the person's own file). */
export function playPopupSound(sound: PopupSound, version: string | null = null): void {
  if (sound === 'windows' || sound === 'none') return;
  if (sound === 'custom') {
    void playCustomSound(version);
    return;
  }
  const notes = SOUNDS[sound];
  if (!notes) return;
  try {
    audio = audio ?? new AudioContext();
    void audio.resume();
    const t0 = audio.currentTime + 0.02;
    for (const n of notes) {
      const osc = audio.createOscillator();
      const g = audio.createGain();
      osc.type = n.type ?? 'sine';
      osc.frequency.setValueAtTime(n.f, t0 + n.at);
      if (n.to) osc.frequency.exponentialRampToValueAtTime(n.to, t0 + n.at + n.len);
      g.gain.setValueAtTime(0.0001, t0 + n.at);
      g.gain.exponentialRampToValueAtTime(n.gain ?? 0.3, t0 + n.at + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + n.at + n.len);
      osc.connect(g).connect(audio.destination);
      osc.start(t0 + n.at);
      osc.stop(t0 + n.at + n.len + 0.05);
    }
  } catch {
    /* no audio in this browser */
  }
}

/** Messages from the service worker: play the sound, or open a page. */
export function listenToPopupWorker(open: (path: string) => void): () => void {
  if (!popupsSupported()) return () => undefined;
  const onMessage = (e: MessageEvent) => {
    const d = e.data as { type?: string; sound?: PopupSound; version?: string | null; url?: string } | null;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'obi-popup-sound' && d.sound) playPopupSound(d.sound, d.version ?? null);
    if (d.type === 'obi-popup-open' && typeof d.url === 'string' && d.url.startsWith('/')) open(d.url);
  };
  navigator.serviceWorker.addEventListener('message', onMessage);
  return () => navigator.serviceWorker.removeEventListener('message', onMessage);
}
