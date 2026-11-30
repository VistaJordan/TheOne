// Guided tour (migration 0172, Elise 2026-11-30). Pure: who is shown the
// walk-through of the app and when. The steps themselves are the web's
// (apps/web/src/lib/tourSteps.ts); the switch is Admin › Settings › Guided
// tour (services/tour.ts on the API).

import { DISPATCHER_ROLE_CODES } from './access';

/** The roles the tour is for: the three dispatcher tiers, ATL, TL and AM.
    Admins and super admins never get it. */
export const TOUR_ROLE_CODES: readonly string[] = [...DISPATCHER_ROLE_CODES, 'atl', 'tl', 'am'];

export type TourOutcome = 'finished' | 'skipped';

export interface TourSettings {
  enabled: boolean;
  /** When it was last turned on. Everyone whose last tour is older sees it again. */
  since: string | null;
}

export interface TourState {
  /** Show the tour now (on, the person's role takes it, not yet seen since it went on). */
  show: boolean;
  /** The person's role takes the tour (the "Take a tour" button beside the search box). */
  eligible: boolean;
}

export interface TourPersonRow {
  id: string;
  name: string;
  role: string | null;
  role_label: string | null;
  outcome: TourOutcome | null;
  /** When they finished or skipped it, since the tour was last turned on. */
  at: string | null;
}

export interface TourOverview {
  settings: TourSettings;
  people: TourPersonRow[];
}

/** The role takes the tour. A super admin never does, whatever their role. */
export function tourEligible(role: string | null | undefined, isSuperAdmin: boolean): boolean {
  return !isSuperAdmin && typeof role === 'string' && TOUR_ROLE_CODES.includes(role);
}

/** Show it: switched on, the role takes it, and the person has not finished
    or skipped it since it was last switched on. */
export function tourDue(
  settings: TourSettings,
  person: { role: string | null; isSuperAdmin: boolean },
  seenAt: string | null,
): boolean {
  if (!settings.enabled || !tourEligible(person.role, person.isSuperAdmin)) return false;
  if (!seenAt) return true;
  if (!settings.since) return false;
  return new Date(seenAt).getTime() < new Date(settings.since).getTime();
}
