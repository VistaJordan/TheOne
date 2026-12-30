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

import { ASSIGNED_SEAT_KEYS, JOBS_ONLY_NOTICE_ROLES, resolveApprovalsScope, resolveWoReadAll, resolveWoScope, type WoReadAll, type WoScope } from '@theone/shared';
import { query } from '../db.js';
import { ApiError } from '../errors.js';
import { personClientIdsSql, personClientNamesSql } from '../lib/personClients.js';
import { Params } from './woFields.js';
import type { ActingPrincipal } from './activity.js';

export function woScopeOf(actor: ActingPrincipal): WoScope {
  return resolveWoScope(actor.perms, actor.isSuperAdmin);
}

/**
 * Elise, 2026-12-01 · a person on "By entity" sees ONLY those entities, for
 * everything: the work orders, and also the prices, contracts, planned
 * maintenance and purchasing of those entities; and inside them every
 * approval, queue row and notice, not just the work orders they sit on.
 * The ticked entities (upper-cased), or null when the person is not on By
 * entity (super admins, Everything, Only theirs, After hours on).
 */
export function entityOnlyScope(actor: ActingPrincipal): string[] | null {
  if (actor.isSuperAdmin || actor.afterHoursWide) return null;
  const scope = woScopeOf(actor);
  if (scope.all || scope.own) return null;
  return scope.entities.map((e) => e.trim().toUpperCase());
}

/** True when the inboxes should not narrow to the work orders the person is
    ON: After hours, or a By-entity person (the scope already holds them to
    their entity). */
export function seesWholeScope(actor: ActingPrincipal): boolean {
  return actor.afterHoursWide === true || entityOnlyScope(actor) !== null;
}

/** True when the Approvals page's queues and badge are not narrowed to the
    work orders the person is ON: `seesWholeScope`, or a super admin (Elise,
    2026-12-08: super admins keep track of every approval), or Approvals ›
    Which work orders on "Every work order" (Elise, 2026-12-14). Their
    work-order scope still applies. Notifications still follow
    `seesAllNotices`. */
export function seesAllApprovals(actor: ActingPrincipal): boolean {
  return actor.isSuperAdmin === true || seesWholeScope(actor) || resolveApprovalsScope(actor.perms).mode === 'all';
}

/**
 * Elise, 2026-12-14 · Approvals › Which work orders, as a predicate over the
 * task `alias`: the work orders the person is ON ("Only theirs", the default),
 * or those of the billing entities ticked ("By entity"; none ticked = none).
 * Null = no narrowing (`seesAllApprovals`).
 */
export function approvalsJobSql(actor: ActingPrincipal, p: Params, alias = 't'): string | null {
  if (seesAllApprovals(actor)) return null;
  const scope = resolveApprovalsScope(actor.perms);
  if (scope.mode === 'entity') {
    return scope.entities.length
      ? `upper(btrim(COALESCE(${alias}.billing_entity, ''))) IN (${scope.entities.map((e) => p.add(e.trim().toUpperCase())).join(', ')})`
      : 'FALSE';
  }
  return assignedToSql(p.add(actor.name), alias);
}

/** `col` (a billing entity column) inside the By-entity list, or null when
    the person is not limited. A row with no entity is kept when `keepBlank`
    (a contract for every entity applies to theirs too). */
export function entityColumnSql(actor: ActingPrincipal, p: Params, col: string, keepBlank = false): string | null {
  const ents = entityOnlyScope(actor);
  if (!ents) return null;
  const inList = ents.length ? `upper(btrim(${col})) IN (${ents.map((e) => p.add(e)).join(', ')})` : 'FALSE';
  return keepBlank ? `(${col} IS NULL OR btrim(${col}) = '' OR ${inList})` : `(${col} IS NOT NULL AND ${inList})`;
}

/**
 * 2026-12-01 · the clients a By-entity person sees: a client filed under one
 * of their entities (an account team or a check-in row under that Comp, or
 * the record's own billing entity), or assigned to them in Admin › Users.
 * 2026-12-04 · work orders decide only for a client filed under NO entity: one
 * work order tagged with the wrong Comp used to show a BKR client to SFM.
 * `alias` is the client row; null when the person is not limited.
 */
export function clientInEntitySql(actor: ActingPrincipal, p: Params, alias = 'c'): string | null {
  const ents = entityOnlyScope(actor);
  if (!ents) return null;
  if (ents.length === 0) return 'FALSE';
  const list = ents.map((e) => p.add(e)).join(', ');
  return `(upper(btrim(COALESCE(${alias}.billing_entity, ''))) IN (${list})
     OR EXISTS (SELECT 1 FROM client_team ct WHERE ct.client_id = ${alias}.id AND upper(btrim(ct.billing_entity)) IN (${list}))
     OR EXISTS (SELECT 1 FROM client_cico_method cm WHERE cm.client_id = ${alias}.id AND upper(btrim(cm.billing_entity)) IN (${list}))
     ${actor.hasClients ? `OR ${alias}.id IN (${personClientIdsSql(p.add(actor.id))})` : ''}
     OR (btrim(COALESCE(${alias}.billing_entity, '')) = ''
         AND NOT EXISTS (SELECT 1 FROM client_team ct WHERE ct.client_id = ${alias}.id)
         AND NOT EXISTS (SELECT 1 FROM client_cico_method cm WHERE cm.client_id = ${alias}.id)
         AND EXISTS (SELECT 1 FROM task te WHERE te.deleted_at IS NULL AND lower(btrim(te.client)) = lower(btrim(${alias}.name))
                AND upper(btrim(COALESCE(te.billing_entity, ''))) IN (${list}))))`;
}

/** 2026-12-04 · the work-order predicate for places that show everyone
    everything (Trash, Admin › Audit, vendor histories, counts) except a
    By-entity person. Null when the person is not limited. */
export function entityTaskSql(actor: ActingPrincipal, p: Params, alias = 't'): string | null {
  return entityOnlyScope(actor) ? woScopeSql({ ...actor, assignedOnly: false }, p, alias) : null;
}

/** 2026-12-04 · the sites a By-entity person sees (`col` is a site id): filed
    under their entity, or, with no entity of its own, a site of one of their
    clients, or (the client not on file) one with a work order of theirs. */
export function siteInEntitySql(actor: ActingPrincipal, p: Params, col: string): string | null {
  const ents = entityOnlyScope(actor);
  if (!ents) return null;
  if (ents.length === 0) return 'FALSE';
  const list = ents.map((e) => p.add(e)).join(', ');
  const sameClient = `ec.deleted_at IS NULL AND lower(btrim(ec.name)) = lower(btrim(es.client))`;
  return `${col} IN (SELECT es.id FROM site es
     WHERE upper(btrim(COALESCE(es.billing_entity, ''))) IN (${list})
        OR (btrim(COALESCE(es.billing_entity, '')) = '' AND (
              EXISTS (SELECT 1 FROM client ec WHERE ${sameClient} AND ${clientInEntitySql(actor, p, 'ec')})
           OR (NOT EXISTS (SELECT 1 FROM client ec WHERE ${sameClient})
               AND EXISTS (SELECT 1 FROM task ts WHERE ts.site_id = es.id AND ts.deleted_at IS NULL AND ${entityTaskSql(actor, p, 'ts')})))))`;
}

/** Which company a vendor's brand source belongs to. Both, a blank brand and a
    brand added later belong to everyone. */
const ENTITY_BY_VENDOR_BRAND: Record<string, string> = { SEAMLESS_FM: 'SFM', BKR_NATIONAL: 'BKR' };

/** 2026-12-04 · a By-entity person does not see another company's vendors:
    the brand sources hidden from them (none for everyone else). */
export function hiddenVendorBrands(actor: ActingPrincipal): string[] {
  const ents = entityOnlyScope(actor);
  return ents ? Object.keys(ENTITY_BY_VENDOR_BRAND).filter((b) => !ents.includes(ENTITY_BY_VENDOR_BRAND[b])) : [];
}

/** The same as a predicate over the vendor row `alias`, TRUE when nothing is
    hidden. Fixed keys only, so it binds no parameter. */
export function vendorBrandSql(actor: ActingPrincipal, alias = 'v'): string {
  const hidden = hiddenVendorBrands(actor);
  return hidden.length ? `COALESCE(${alias}.brand_source, '') NOT IN (${hidden.map((b) => `'${b}'`).join(', ')})` : 'TRUE';
}

/** Whether one billing entity is inside the person's By-entity list (always
    true for someone not limited). */
export function entityVisible(actor: ActingPrincipal, entity: string | null | undefined): boolean {
  const ents = entityOnlyScope(actor);
  return ents === null || ents.includes((entity ?? '').trim().toUpperCase());
}

/** Refuses a write that names an entity outside the person's By-entity list. */
export function assertEntityAllowed(actor: ActingPrincipal, entity: string | null | undefined, what: string): void {
  const ents = entityOnlyScope(actor);
  if (!ents) return;
  const e = (entity ?? '').trim().toUpperCase();
  if (e === '' || !ents.includes(e)) {
    throw new ApiError('FORBIDDEN', `You can only ${what} for ${ents.length ? ents.join(', ') : 'your entities'}.`, { code: 'ENTITY_SCOPE' });
  }
}

/**
 * The predicate over the task alias (`t` by default), or null when the actor
 * sees everything — callers skip the AND in that case so the unrestricted
 * query stays exactly what it was.
 */
export function woScopeSql(actor: ActingPrincipal, p: Params, alias = 't'): string | null {
  const own = woScopeBaseSql(actor, p, alias);
  // 2026-12-27 · the one job this request reads through Site history.
  const base = own && actor.viewOnlyTaskId ? `(${own} OR ${alias}.id = ${p.add(actor.viewOnlyTaskId)})` : own;
  // Elise 2026-11-16 · the Approvals page's queues ask for the work orders
  // the person is ON (an assigned seat), unless After hours is on.
  // 2026-11-17 · …and the person on call sees past it while After hours is on.
  // 2026-12-14 · …or what their Approvals › Which work orders says.
  if (!actor.assignedOnly || seesAllApprovals(actor)) return base;
  const mine = approvalsJobSql(actor, p, alias) ?? 'TRUE';
  return base ? `(${base} AND ${mine})` : mine;
}

/** Elise, 2026-12-03 · whose NOTIFICATIONS are not narrowed to their jobs: as
    `seesWholeScope`, except that a By-entity ATL, TL or AM is still notified
    about their own jobs only. */
export function seesAllNotices(actor: ActingPrincipal): boolean {
  if (actor.afterHoursWide) return true;
  return seesWholeScope(actor) && !JOBS_ONLY_NOTICE_ROLES.includes(actor.role ?? '');
}

const seatArray = (keys: readonly string[]) => `ARRAY[${keys.map((k) => `'${k.replace(/'/g, "''")}'`).join(', ')}]::text[]`;

/**
 * "On the job" (Elise, 2026-11-16): the person named by the bound parameter
 * `nameParam` sits in one of ASSIGNED_SEAT_KEYS of the task `alias` (each a
 * comma-joined list of display names), or — with the Assignee blank — in the
 * legacy `Assignee Name TXT`. The pure twin is `isAssignedTo` in shared.
 */
export function assignedToSql(nameParam: string, alias = 't', seats: readonly string[] = ASSIGNED_SEAT_KEYS): string {
  return `(EXISTS (
       SELECT 1
         FROM unnest(${seatArray(seats)}) AS seat(k)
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
  // 0284 · the Shared with me tab: those alone, whatever else they see.
  if (actor.sharedOnly) {
    const shared = `${alias}.id IN (SELECT ws.task_id FROM wo_share ws WHERE ws.principal_id = ${p.add(actor.id)})`;
    return sites ? `(${shared} AND ${sites})` : shared;
  }
  // 2026-11-17 · on call with After hours on: every work order (the site
  // restriction, a different rule, still holds).
  // 0279 · the All work orders tab or the search box, for whoever may read them all.
  if (scope.all || actor.afterHoursWide || actor.readsAll) return sites;
  // Elise, 2026-12-01 · "their work orders" = the ones they are ON, in any of
  // the people seats (ASSIGNED_SEAT_KEYS: Assignee, Support Trainee, TL, ATL,
  // AM, Completion Assignee, OP Admin) — not the Assignee seat alone, which
  // left a Team Lead on Only theirs with an empty list.
  // Elise, 2026-12-01 · "By entity" (scope.own false): the ticked entities
  // alone; with none ticked, nothing.
  const theirClients = () =>
    `lower(btrim(COALESCE(${alias}.client, ''))) IN (${personClientNamesSql(p.add(actor.id))})`;
  const inEntities = () => `${alias}.billing_entity IN (${scope.entities.map((e) => p.add(e)).join(', ')})`;
  let mine: string;
  if (scope.clientsOnly) {
    // Elise, 2026-12-09 · "Only their clients": their assigned clients AND
    // (when any is ticked) the ticked entities. No clients = nothing.
    mine = !actor.hasClients
      ? 'FALSE'
      : scope.entities.length > 0
        ? `(${theirClients()} AND ${inEntities()})`
        : `(${theirClients()})`;
  } else {
    const parts = scope.own ? [assignedToSql(p.add(actor.name), alias)] : [];
    if (scope.entities.length > 0) parts.push(inEntities());
    if (actor.hasClients) parts.push(theirClients());
    mine = parts.length ? `(${parts.join(' OR ')})` : 'FALSE';
  }
  // 0284 · one shared with them as an editor is theirs too (a viewer's opens
  // from `resolveTaskId`, for reading).
  if (actor.sharedEdit) {
    mine = `(${mine} OR ${alias}.id IN (SELECT ws.task_id FROM wo_share ws WHERE ws.principal_id = ${p.add(actor.id)} AND ws.access = 'editor'))`;
  }
  return sites ? `(${mine} AND ${sites})` : mine;
}

/** The person as the Shared with me tab reads: only what was shared with them. */
export function sharedWith(actor: ActingPrincipal): ActingPrincipal {
  return { ...actor, sharedOnly: true };
}

/** 0284 · whether somebody shared this work order with them. A person held to a
    list of sites stays inside it. */
export async function isSharedWith(taskId: string, actor: ActingPrincipal): Promise<boolean> {
  if (actor.siteRestricted) return false;
  const res = await query(`SELECT 1 FROM wo_share WHERE task_id = $1 AND principal_id = $2`, [taskId, actor.id]);
  return res.rows.length > 0;
}

/** 0279 · whether this person may read work orders that are not theirs. */
export function readAllOf(actor: ActingPrincipal): WoReadAll {
  return resolveWoReadAll(actor.perms, actor.isSuperAdmin);
}

/** Either tick opens any work order, view only (at their sites, for a person
    held to a list of them: resolveTaskId asks the row). */
export function mayReadAnyWorkOrder(actor: ActingPrincipal): boolean {
  const r = readAllOf(actor);
  return r.tab || r.search;
}

/** The person as a list of everybody's work orders reads them: `tab` or
    `search`, each with its own tick. Reading only: no write takes this actor. */
export function readingAll(actor: ActingPrincipal, how: keyof WoReadAll): ActingPrincipal {
  if (!readAllOf(actor)[how]) throw outOfScope();
  return { ...actor, readsAll: true };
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
