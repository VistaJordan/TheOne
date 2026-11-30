// 0172 · where the guided tour is. A module store (not React state) because
// every page draws its own AppShell: the tour must survive the page change
// each step makes. Kept in sessionStorage so a reload resumes the same step.

import { useSyncExternalStore } from 'react';

export interface TourRun {
  active: boolean;
  index: number;
  /** Started from the account menu rather than by the switch. */
  manual: boolean;
}

const KEY = 'theone.tour.run';
const IDLE: TourRun = { active: false, index: 0, manual: false };

function load(): TourRun {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return IDLE;
    const v = JSON.parse(raw) as Partial<TourRun>;
    return v.active ? { active: true, index: Math.max(0, Number(v.index) || 0), manual: v.manual === true } : IDLE;
  } catch {
    return IDLE;
  }
}

let state: TourRun = load();
const listeners = new Set<() => void>();

function set(next: TourRun): void {
  state = next;
  try {
    if (next.active) sessionStorage.setItem(KEY, JSON.stringify(next));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* private mode: the tour still runs, it just won't survive a reload */
  }
  listeners.forEach((l) => l());
}

export const useTourRun = (): TourRun =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );

export const startTour = (manual = true): void => set({ active: true, index: 0, manual });
export const goToStep = (index: number): void => set({ ...state, index: Math.max(0, index) });
export const endTour = (): void => set(IDLE);
