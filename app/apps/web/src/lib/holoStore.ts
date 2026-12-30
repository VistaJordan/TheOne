// What Komobi's panel holds (0261). Kept outside the component, like the
// assistant's: every page draws its own AppShell, and a half-written report
// must survive going to another page and back.

import { useSyncExternalStore } from 'react';
import { holoTopicFor } from '@theone/shared';
import type { HoloAnswers, HoloMineDetail, HoloSendKind } from '@theone/shared';

export type HoloView = 'menu' | 'form' | 'sent' | 'mine' | 'request';

interface State {
  open: boolean;
  view: HoloView;
  kind: HoloSendKind;
  /** One draft per form, so switching between them loses nothing. */
  drafts: Partial<Record<HoloSendKind, HoloAnswers>>;
  /** Where the person was when they started the form. */
  page: string | null;
  lastMessage: string | null;
  /** A JPEG data URL, as shown to the person. */
  picture: string | null;
  /** Why the last try at a picture of the screen failed: goes to the team with the request. */
  pictureFailed: string | null;
  sent: HoloMineDetail | null;
  pictureProblem: string | null;
  requestId: string | null;
}

let state: State = {
  open: false,
  view: 'menu',
  kind: 'bug',
  drafts: {},
  page: null,
  lastMessage: null,
  picture: null,
  pictureFailed: null,
  sent: null,
  pictureProblem: null,
  requestId: null,
};
const listeners = new Set<() => void>();

export function setHolo(patch: Partial<State>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
export const holoNow = (): State => state;

export const useHolo = (): State =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );

/** A question the chat did not settle, on the form. What they had already
    written there is theirs and stays above it. */
export function reportFromChat(kind: 'bug' | 'feature', question: string, at: { page: string; tab: string | null; lastMessage: string | null }): void {
  const key = kind === 'bug' ? 'what' : 'need';
  const draft = state.drafts[kind] ?? {};
  const had = draft[key]?.trim() ?? '';
  const text = had.includes(question) ? had : [had, question].filter(Boolean).join('\n\n');
  setHolo({
    open: true,
    view: 'form',
    kind,
    page: at.page,
    lastMessage: at.lastMessage,
    drafts: { ...state.drafts, [kind]: { ...(kind === 'bug' ? { topic: holoTopicFor(question, at.page, at.tab) } : {}), ...draft, [key]: text } },
  });
}

// ── Where the button sits, per browser ───────────────────────────────────────

export interface HoloSpot {
  right: number;
  bottom: number;
}
/** Along the bottom (null = never moved, holo.css has the corner), so the
    pages keep a strip free under their last line. */
export const holoInCorner = (s: HoloSpot | null): boolean => s === null || s.bottom < 76;
/** How far from the right a list's page numbers must stop so she is not on
    them: null when she is not at that end of the bar. 97 is her width, 24 the
    page's own margin; the bar is 40 to 83 from the bottom, 36 more over pins. Her words (100) stay beside her until she is first opened. */
export const holoBesidePages = (s: HoloSpot | null, met: boolean): number | null => {
  const at = s ?? { right: 24, bottom: 12 };
  return at.right <= 120 && at.bottom < 120 ? Math.round(at.right) + 97 - 24 + 12 + (met ? 0 : 100) : null;
};
const SPOT_KEY = 'theone.holo.spot';
const MET_KEY = 'theone.holo.met';

/** Opened before on this browser: the words show only under the pointer. */
export function holoMet(): boolean {
  try {
    return localStorage.getItem(MET_KEY) === '1';
  } catch {
    return false;
  }
}
export function meetHolo(): void {
  try {
    localStorage.setItem(MET_KEY, '1');
  } catch {
    /* the words stay */
  }
}

/** Anywhere on the screen, the top bar and the pinned work orders included. */
export function readHoloSpot(): HoloSpot | null {
  try {
    const s = JSON.parse(localStorage.getItem(SPOT_KEY) ?? 'null') as Partial<HoloSpot> | null;
    if (s && Number.isFinite(s.right) && Number.isFinite(s.bottom)) return { right: s.right!, bottom: s.bottom! };
  } catch {
    /* a browser that keeps nothing: the usual corner */
  }
  return null;
}
export function writeHoloSpot(s: HoloSpot): void {
  try {
    localStorage.setItem(SPOT_KEY, JSON.stringify(s));
  } catch {
    /* kept for this page only */
  }
}
