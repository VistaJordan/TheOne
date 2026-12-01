// Which work orders the acting principal may see at all (0026 · rule 8.5).
//
// The permission tree answers field by field; this is the ROW answer on top
// of it: `resolveWoScope` in @theone/shared turns the person's grants into
// "everything" or "assigned to them + these billing entities", and this file
// turns that into SQL every list-shaped read appends to its WHERE. One
// predicate, built once here, so the list, the export, the inbox, the queues,
// the dashboard and the per-work-order routes can never disagree about what a
// dispatcher is allowed to open.
//
// "Theirs" (Elise, 2026-12-01) is every work order the acting principal is
// ON: their display name in any people seat — Assignee, Support Trainee, TL,
// ATL, AM, Completion Assignee, OP Admin (ASSIGNED_SEAT_KEYS, each a
// comma-joined list of names) — with the legacy free-text `Assignee Name TXT`
// as the backstop while the Assignee is blank (`assignedToSql`). It was the
// Assignee seat alone until then.
//
// 0072 · "their clients" is the third OR: every work order whose Client is
// one of the clients assigned to the person in Admin › Users
// (principal_client), matched by name the way client records are (0062:
// lower + btrim, no FK). It is how the sales team's dashboard knows what to
// count, and it widens a dispatcher's book the same way an entity tick does.

import { ASSIGNED_SEAT_KEYS, resolveWoScope, type WoScope } from '@theone/shared';
import { query } from '../db.js';
import { ApiError } from '../errors.js';
import { Params } from './woFields.js';
import type { ActingPrincipal } from './activity.js';

export function woScopeOf(actor: ActingPrincipal): WoScope {
  return resolveWoScope(actor.perms, actor.isSuperAdmin);
}

/**
 * The predicate over the task alias (`t` by default), or null when the actor
 * sees everything — callers skip the AND in that case so the unrestricted
 * query stays exactly what it was.
 */
export function woScopeSql(actor: ActingPrincipal, p: Params, alias = 't'): string | null {
  const base = woScopeBaseSql(actor, p, alias);
  // Elise 2026-11-16 · the Approvals page's queues ask for the work orders
  // the person is ON (an assigned seat), unless After hours is on.
  // 2026-11-17 · …and the person on call sees past it while After hours is on.
  if (!actor.assignedOnly || actor.afterHoursWide) return base;
  const mine = assignedToSql(p.add(actor.name), alias);
  return base ? `(${base} AND ${mine})` : mine;
}

const SEAT_ARRAY = `ARRAY[${ASSIGNED_SEAT_KEYS.map((k) => `'${k.replace(/'/g, "''")}'`).join(', ')}]::text[]`;

/**
 * "On the job" (Elise, 2026-11-16): the person named by the bound parameter
 * `nameParam` sits in one of ASSIGNED_SEAT_KEYS of the task `alias` (each a
 * comma-joined list of display names), or — with the Assignee blank — in the
 * legacy `Assignee Name TXT`. The pure twin is `isAssignedTo` in shared.
 */
export function assignedToSql(nameParam: string, alias = 't'): string {
  return `(EXISTS (
       SELECT 1
         FROM unnest(${SEAT_ARRAY}) AS seat(k)
         CROSS JOIN LATERAL unnest(string_to_array(COALESCE(${alias}.fields ->> seat.k, ''), ',')) AS nm(n)
        WHERE lower(btrim(nm.n)) = lower(btrim(${nameParam})))
     OR (COALESCE(btrim(${alias}.fields ->> 'Assignee'), '') = ''
         AND lower(btrim(COALESCE(${alias}.fields ->> 'Assignee Name TXT', ''))) = lower(btrim(${nameParam}))
         AND btrim(${nameParam}) <> ''))`;
}

function woScopeBaseSql(actor: ActingPrincipal, p: Params, alias: string): string | null {
  const scope = woScopeOf(actor);
  // 0062 · a person restricted to a list of sites sees only the work orders
  // AT those sites — on top of (AND) whatever the role scope says. A work
  // order with no site is at none of them.
  const sites =
    actor.siteRestricted && !actor.isSuperAdmin
      ? `${alias}.site_id IN (SELECT ps.site_id FROM principal_site ps WHERE ps.principal_id = ${p.add(actor.id)})`
      : null;
  // 2026-11-17 · on call with After hours on: every work order (the site
  // restriction, a different rule, still holds).
  if (scope.all || actor.afterHoursWide) return sites;
  // Elise, 2026-12-01 · "their work orders" = the ones they are ON, in any of
  // the people seats (ASSIGNED_SEAT_KEYS: Assignee, Support Trainee, TL, ATL,
  // AM, Completion Assignee, OP Admin) — not the Assignee seat alone, which
  // left a Team Lead on Only theirs with an empty list.
  // Elise, 2026-12-01 · "By entity" (scope.own false): the ticked entities
  // alone; with none ticked, nothing.
  const parts = scope.own ? [assignedToSql(p.add(actor.name), alias)] : [];
  if (scope.entities.length > 0) {
    parts.push(`${alias}.billing_entity IN (${scope.entities.map((e) => p.add(e)).join(', ')})`);
  }
  if (actor.hasClients) {
    parts.push(
      `lower(btrim(COALESCE(${alias}.client, ''))) IN (
         SELECT lower(btrim(c.name))
           FROM principal_client pc
           JOIN client c ON c.id = pc.client_id AND c.deleted_at IS NULL
          WHERE pc.principal_id = ${p.add(actor.id)})`,
    );
  }
  const mine = parts.length ? `(${parts.join(' OR ')})` : 'FALSE';
  return sites ? `(${mine} AND ${sites})` : mine;
}

/** The 403 a scoped person gets for a work order that exists but is not theirs. */
export function outOfScope(): ApiError {
  return new ApiError('FORBIDDEN', 'This work order is not assigned to you', {
    required_permission: 'work_orders/scope:view',
  });
}

/** Bulk edit / delete: every selected id must be inside the scope, or nothing
    happens — a selection that mixes theirs and not-theirs is a mistake, not a
    request to do half of it. */
export async function assertIdsInScope(actor: ActingPrincipal, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const p = new Params();
  const scope = woScopeSql(actor, p);
  if (!scope) return;
  const holes = ids.map((id) => p.add(id)).join(', ');
  const res = await query<{ n: number | string }>(
    `SELECT count(*)::int AS n FROM task t WHERE t.id IN (${holes}) AND NOT ${scope}`,
    p.values,
  );
  if (Number(res.rows[0]?.n ?? 0) > 0) {
    throw new ApiError('FORBIDDEN', 'Some of the selected work orders are not assigned to you', {
      required_permission: 'work_orders/scope:view',
    });
  }
}
