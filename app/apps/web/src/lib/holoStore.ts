// What Holo's panel holds (0261). Kept outside the component, like the
// assistant's: every page draws its own AppShell, and a half-written report
// must survive going to another page and back.

import { useSyncExternalStore } from 'react';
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

// ── Where the button sits, per browser ───────────────────────────────────────

export interface HoloSpot {
  right: number;
  bottom: number;
  /** Tucked half behind the right edge. */
  tucked: boolean;
}
export const HOLO_HOME: HoloSpot = { right: 24, bottom: 12, tucked: false };
/** In its corner, so the pages keep a strip free under their last line. */
export const holoInCorner = (s: HoloSpot): boolean => !s.tucked && s.bottom < 40;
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

export function readHoloSpot(): HoloSpot {
  try {
    const s = JSON.parse(localStorage.getItem(SPOT_KEY) ?? 'null') as Partial<HoloSpot> | null;
    if (s && Number.isFinite(s.right) && Number.isFinite(s.bottom)) return { right: s.right!, bottom: s.bottom!, tucked: s.tucked === true };
  } catch {
    /* a browser that keeps nothing: the usual corner */
  }
  return HOLO_HOME;
}
export function writeHoloSpot(s: HoloSpot): void {
  try {
    localStorage.setItem(SPOT_KEY, JSON.stringify(s));
  } catch {
    /* kept for this page only */
  }
}
