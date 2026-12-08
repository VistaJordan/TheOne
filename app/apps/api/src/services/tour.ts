// Guided tour (migration 0172, Elise 2026-11-30). The switch in Admin ›
// Settings › Guided tour, whether a person is due to see it, and the record
// of who finished or skipped it. Who takes it is shared `tour.ts`
// (TOUR_ROLE_CODES: the dispatchers, ATL, TL, AM; never a super admin).
//
// It is always the REAL person signed in (`req.auth.user`): a super admin
// viewing as a dispatcher is not shown it and records nothing.

import {
  TOUR_ROLE_CODES,
  tourDue,
  tourEligible,
  type TourOutcome,
  type TourOverview,
  type TourSettings,
  type TourState,
} from '@theone/shared';
import { query } from '../db.js';
import { logAdminEvent } from './adminAudit.js';

const OFF: TourSettings = { enabled: false, since: null };

export async function getTourSettings(): Promise<TourSettings> {
  const r = await query<{ value: Partial<TourSettings> }>(`SELECT value FROM tour_setting WHERE key = 'config'`);
  const v = r.rows[0]?.value;
  if (!v) return OFF;
  return { enabled: v.enabled === true, since: typeof v.since === 'string' ? v.since : null };
}

/** Turning it on stamps `since` = now, so every eligible person sees it again
    the next time they open OBI. Turning it off keeps the last `since`. */
export async function setTourEnabled(actorId: string, enabled: boolean): Promise<TourSettings> {
  const before = await getTourSettings();
  if (before.enabled === enabled) return before;
  const next: TourSettings = { enabled, since: enabled ? new Date().toISOString() : before.since };
  await query(
    `INSERT INTO tour_setting (key, value, updated_by, updated_at) VALUES ('config', $1::jsonb, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [JSON.stringify(next), actorId],
  );
  await logAdminEvent({
    actorId,
    entity: 'tour',
    entityId: 'config',
    action: 'tour_settings_updated',
    before: { name: 'Guided tour', ...before },
    after: { name: 'Guided tour', ...next },
  });
  return next;
}

export async function tourStateFor(person: { id: string; role: string | null; isSuperAdmin: boolean }): Promise<TourState> {
  const eligible = tourEligible(person.role, person.isSuperAdmin);
  if (!eligible) return { show: false, eligible };
  const settings = await getTourSettings();
  if (!settings.enabled) return { show: false, eligible };
  const r = await query<{ seen_at: Date }>(`SELECT seen_at FROM principal_tour WHERE principal_id = $1`, [person.id]);
  const seen = r.rows[0]?.seen_at ?? null;
  return { show: tourDue(settings, person, seen ? seen.toISOString() : null), eligible };
}

/** The person finished or skipped it (or finished it again from their menu). */
export async function recordTour(personId: string, outcome: TourOutcome, step: number | null): Promise<void> {
  await query(
    `INSERT INTO principal_tour (principal_id, outcome, step, seen_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (principal_id) DO UPDATE SET outcome = EXCLUDED.outcome, step = EXCLUDED.step, seen_at = now()`,
    [personId, outcome, step],
  );
  await logAdminEvent({
    actorId: personId,
    entity: 'principal',
    entityId: personId,
    action: outcome === 'finished' ? 'tour_finished' : 'tour_skipped',
    after: { name: 'Guided tour', step },
  });
}

/** The admin card: the switch and, for each active person the tour is for,
    whether they finished or skipped it since it was last turned on. */
export async function tourOverview(): Promise<TourOverview> {
  const settings = await getTourSettings();
  const r = await query<{
    id: string;
    name: string;
    role: string | null;
    role_label: string | null;
    outcome: TourOutcome | null;
    seen_at: Date | null;
  }>(
    `SELECT p.id, p.display_name AS name, p.role, r.label AS role_label, pt.outcome, pt.seen_at
       FROM principal p
       LEFT JOIN role r ON r.code = p.role
       LEFT JOIN principal_tour pt ON pt.principal_id = p.id
      WHERE p.kind = 'human' AND p.status = 'active' AND NOT p.is_super_admin
        AND p.role = ANY($1::text[])
      ORDER BY lower(p.display_name)`,
    [TOUR_ROLE_CODES as string[]],
  );
  const since = settings.since ? new Date(settings.since).getTime() : null;
  return {
    settings,
    people: r.rows.map((row) => {
      const current = row.seen_at && (since == null || row.seen_at.getTime() >= since);
      return {
        id: row.id,
        name: row.name,
        role: row.role,
        role_label: row.role_label,
        outcome: current ? row.outcome : null,
        at: current ? row.seen_at!.toISOString() : null,
      };
    }),
  };
}
