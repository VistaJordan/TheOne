// 0096 · The account team per client and billing entity: Team Lead,
// Associate Team Lead, salesperson, Account Manager and (0243) the Operations
// Admins, one or more — one row per (client,
// Comp), edited on Clients › a client › Account team. "Add work order" reads
// every team (`teamsForForm`) and fills AM / TL / ATL from the one matching
// its Client and Comp; `createWorkOrder` fills the same three again when the
// form left them empty (`fillFromClientTeam`). Vocabulary and the name
// matching: packages/shared/src/clientTeams.ts.
//
// Logged on the client's own history (entity `client`) as
// `client_team_added | client_team_updated | client_team_removed`, with the
// whole row before / after.

import {
  CLIENT_TEAM_HOUSE,
  CLIENTS_PERM_KEY,
  OA_ROLE_CODE,
  SALES_OWNER_KEY,
  clientTeamValues,
  permAllows,
  pickClientTeam,
  refillFromClientTeam,
  seatNames,
} from '@theone/shared';
import type { ClientTeam, ClientTeamForForm, ClientTeamInput, ClientTeamsOverview, ClientTeamsResponse, TeamRefillChange } from '@theone/shared';
import { query, withTransaction } from '../db.js';
import { badRequest, conflict, notFound } from '../errors.js';
import type { ActingPrincipal } from './activity.js';
import { assertEntityAllowed, entityVisible } from './woScope.js';
import { logAdminEvent } from './adminAudit.js';
import { requirePerm } from './permissions.js';
import { ensureClientPriceCard } from './prices.js';
import { invalidateFieldCache } from './woFields.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clean = (v: string | null | undefined): string | null => {
  const s = (v ?? '').trim().replace(/\s+/g, ' ');
  return s === '' ? null : s;
};

type TeamRow = { id: string; billing_entity: string; tl: string | null; atl: string | null; sales: string | null; am: string | null; ops_admins: string[]; updated_at: Date };
const TEAM_COLS = 'id::text AS id, billing_entity, tl, atl, sales, am, ops_admins, updated_at';
const mapTeam = (r: TeamRow): ClientTeam => ({
  id: r.id,
  billing_entity: r.billing_entity,
  tl: r.tl,
  atl: r.atl,
  sales: r.sales,
  am: r.am,
  ops_admins: r.ops_admins,
  updated_at: r.updated_at.toISOString(),
});
const snap = (t: ClientTeam) => ({ billing_entity: t.billing_entity, tl: t.tl, atl: t.atl, sales: t.sales, am: t.am, ops_admins: (t.ops_admins ?? []).join(', ') || null });

/** The Comp values a team may be filed under: the field's own options. */
export async function billingEntities(): Promise<string[]> {
  const r = await query<{ options: unknown }>(
    `SELECT type_config->'options' AS options FROM field_def WHERE key = '21. Comp' ORDER BY position NULLS LAST LIMIT 1`,
  );
  const opts = r.rows[0]?.options;
  return Array.isArray(opts) ? opts.map((o) => String(typeof o === 'string' ? o : (o as { name?: string })?.name ?? '')).filter(Boolean) : [];
}

/** The Sales column's dropdown: the Sales Owner field's options, "House"
    always among them. */
async function salespeople(): Promise<string[]> {
  const r = await query<{ options: unknown }>(
    `SELECT type_config->'options' AS options FROM field_def WHERE key = $1 ORDER BY position NULLS LAST LIMIT 1`,
    [SALES_OWNER_KEY],
  );
  const opts = r.rows[0]?.options;
  const names = Array.isArray(opts) ? opts.map((o) => String(typeof o === 'string' ? o : (o as { name?: string })?.name ?? '').trim()).filter(Boolean) : [];
  return names.some((n) => n.toLowerCase() === CLIENT_TEAM_HOUSE.toLowerCase()) ? names : [...names, CLIENT_TEAM_HOUSE];
}

/**
 * 2026-10-28 (Elise: "the option to add more") · a team saved with a
 * salesperson the Sales Owner dropdown does not offer adds the name to it, so
 * the next team (and Add work order's Sales Owner) can pick it. Logged as the
 * field's own `field_def_updated`, as an edit in Admin › Custom fields is.
 */
async function addSalesperson(name: string | null, actorId: string): Promise<void> {
  if (!name) return;
  const cur = await query<{ id: string; options: unknown }>(
    `SELECT id::text AS id, type_config->'options' AS options FROM field_def
      WHERE key = $1 AND type = 'dropdown' ORDER BY position NULLS LAST LIMIT 1`,
    [SALES_OWNER_KEY],
  );
  const row = cur.rows[0];
  if (!row) return;
  const before = Array.isArray(row.options) ? row.options.map((o) => String(typeof o === 'string' ? o : (o as { name?: string })?.name ?? '')) : [];
  if (before.some((o) => o.trim().toLowerCase() === name.toLowerCase())) return;
  const r = await query(
    `UPDATE field_def
        SET type_config = jsonb_set(COALESCE(type_config, '{}'::jsonb), '{options}',
                                    COALESCE(type_config->'options', '[]'::jsonb) || to_jsonb($2::text))
      WHERE id = $1
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(type_config->'options', '[]'::jsonb)) o
                         WHERE lower(btrim(CASE WHEN jsonb_typeof(o) = 'string' THEN o #>> '{}' ELSE o ->> 'name' END)) = lower($2))`,
    [row.id, name],
  );
  if (!r.rowCount) return;
  invalidateFieldCache();
  await logAdminEvent({
    actorId,
    entity: 'field_def',
    entityId: row.id,
    action: 'field_def_updated',
    field: `fields.${SALES_OWNER_KEY}`,
    before: { name: SALES_OWNER_KEY, key: SALES_OWNER_KEY, options: before },
    after: { name: SALES_OWNER_KEY, key: SALES_OWNER_KEY, options: [...before, name], via: 'client_team' },
  });
}

/** Active people with their role — what a team name is matched against. */
async function activePeople(): Promise<{ name: string; role: string | null }[]> {
  const r = await query<{ name: string; role: string | null }>(
    `SELECT display_name AS name, role FROM principal WHERE kind = 'human' AND status <> 'disabled' ORDER BY lower(display_name)`,
  );
  return r.rows;
}

/** Each seat's candidates: only the people whose role is that seat's. */
const bySeat = (people: { name: string; role: string | null }[]): ClientTeamsResponse['people_by_seat'] => ({
  am: seatNames(people, 'am'),
  tl: seatNames(people, 'tl'),
  atl: seatNames(people, 'atl'),
  oa: people.filter((p) => p.role === OA_ROLE_CODE).map((p) => p.name),
});

/**
 * 0243 · the Operations Admins as they will be stored: each an active OP Admin
 * account, in its display name's spelling, once. One already on the team is
 * kept even if that person has since left the role.
 */
export function cleanOpsAdmins(input: readonly string[], before: readonly string[], active: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of input) {
    const name = clean(raw);
    if (!name) continue;
    const same = (n: string) => n.toLowerCase() === name.toLowerCase();
    const found = active.find(same) ?? before.find(same);
    if (!found) throw badRequest(`"${name}" is not an active Operations Admin`, { field: 'ops_admins' });
    if (!out.includes(found)) out.push(found);
  }
  return out;
}

async function clientName(id: string): Promise<string> {
  if (!UUID_RE.test(id)) throw notFound('Client not found');
  const r = await query<{ name: string }>(`SELECT name FROM client WHERE id = $1 AND deleted_at IS NULL`, [id]);
  if (!r.rows[0]) throw notFound('Client not found');
  return r.rows[0].name;
}

async function loadTeams(clientId: string): Promise<ClientTeam[]> {
  const r = await query<TeamRow>(
    `SELECT ${TEAM_COLS}
       FROM client_team WHERE client_id = $1 ORDER BY upper(billing_entity)`,
    [clientId],
  );
  return r.rows.map(mapTeam);
}

export async function listClientTeams(clientId: string, actor: ActingPrincipal): Promise<ClientTeamsResponse> {
  requirePerm(actor, CLIENTS_PERM_KEY, 'view', 'You cannot open Clients');
  await clientName(clientId);
  const [teams, entities, people, sales] = await Promise.all([loadTeams(clientId), billingEntities(), activePeople(), salespeople()]);
  return {
    // 2026-12-01 · a By-entity person sees their entity's teams only.
    teams: teams.filter((t) => entityVisible(actor, t.billing_entity)),
    billing_entities: entities.filter((e) => entityVisible(actor, e)),
    people: people.map((p) => p.name),
    people_by_seat: bySeat(people),
    salespeople: sales,
    can_edit: permAllows(actor.perms, CLIENTS_PERM_KEY, 'edit', actor.isSuperAdmin),
  };
}

function cleanInput(input: ClientTeamInput): Required<Omit<ClientTeamInput, 'ops_admins'>> {
  const entity = clean(input.billing_entity)?.toUpperCase() ?? null;
  if (!entity) throw badRequest('Pick the company (Comp) this team works under', { field: 'billing_entity' });
  return { billing_entity: entity, tl: clean(input.tl), atl: clean(input.atl), sales: clean(input.sales), am: clean(input.am) };
}

/** Adds a team, or replaces the one with `teamId`. One team per Comp. */
export async function saveClientTeam(
  clientId: string,
  teamId: string | null,
  input: ClientTeamInput,
  actor: ActingPrincipal,
): Promise<ClientTeamsResponse> {
  requirePerm(actor, CLIENTS_PERM_KEY, 'edit', 'You cannot edit clients');
  const name = await clientName(clientId);
  const v = cleanInput(input);
  assertEntityAllowed(actor, v.billing_entity, 'change account teams');
  if (teamId !== null && !UUID_RE.test(teamId)) throw notFound('Team not found');
  const activeOas = bySeat(await activePeople()).oa ?? [];
  const { before, after } = await withTransaction(async (tx) => {
    const clash = await tx.query<{ id: string }>(
      `SELECT id::text AS id FROM client_team WHERE client_id = $1 AND upper(btrim(billing_entity)) = $2 AND ($3::uuid IS NULL OR id <> $3::uuid)`,
      [clientId, v.billing_entity, teamId],
    );
    if (clash.rows[0]) throw conflict(`${name} already has a team under ${v.billing_entity}. Edit that one instead.`, { field: 'billing_entity' });
    let prev: ClientTeam | null = null;
    if (teamId) {
      const cur = await tx.query<TeamRow>(
        `SELECT ${TEAM_COLS} FROM client_team WHERE id = $1 AND client_id = $2 FOR UPDATE`,
        [teamId, clientId],
      );
      if (!cur.rows[0]) throw notFound('Team not found');
      prev = mapTeam(cur.rows[0]);
      // Left out (an older tab) = unchanged.
      const had = prev.ops_admins ?? [];
      const oas = input.ops_admins === undefined ? had : cleanOpsAdmins(input.ops_admins, had, activeOas);
      const r = await tx.query<TeamRow>(
        `UPDATE client_team SET billing_entity = $2, tl = $3, atl = $4, sales = $5, am = $6, updated_at = now(), updated_by = $7, ops_admins = $8::text[]
          WHERE id = $1 RETURNING ${TEAM_COLS}`,
        [teamId, v.billing_entity, v.tl, v.atl, v.sales, v.am, actor.id, oas],
      );
      return { before: prev, after: mapTeam(r.rows[0]) };
    }
    const r = await tx.query<TeamRow>(
      `INSERT INTO client_team (client_id, billing_entity, tl, atl, sales, am, updated_by, ops_admins)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[]) RETURNING ${TEAM_COLS}`,
      [clientId, v.billing_entity, v.tl, v.atl, v.sales, v.am, actor.id, cleanOpsAdmins(input.ops_admins ?? [], [], activeOas)],
    );
    return { before: prev, after: mapTeam(r.rows[0]) };
  });
  await addSalesperson(after.sales, actor.id);
  await ensureClientPriceCard(name, after.billing_entity, actor.id);
  const changed = !before || JSON.stringify(snap(before)) !== JSON.stringify(snap(after));
  if (changed) {
    await logAdminEvent({
      actorId: actor.id,
      entity: 'client',
      entityId: clientId,
      action: before ? 'client_team_updated' : 'client_team_added',
      field: `team:${after.id}`,
      before: before ? { name, ...snap(before) } : null,
      after: { name, ...snap(after) },
    });
  }
  return listClientTeams(clientId, actor);
}

export async function deleteClientTeam(clientId: string, teamId: string, actor: ActingPrincipal): Promise<ClientTeamsResponse> {
  requirePerm(actor, CLIENTS_PERM_KEY, 'edit', 'You cannot edit clients');
  const name = await clientName(clientId);
  if (!UUID_RE.test(teamId)) throw notFound('Team not found');
  const r = await query<TeamRow>(
    `DELETE FROM client_team WHERE id = $1 AND client_id = $2 RETURNING ${TEAM_COLS}`,
    [teamId, clientId],
  );
  if (!r.rows[0]) throw notFound('Team not found');
  await logAdminEvent({
    actorId: actor.id,
    entity: 'client',
    entityId: clientId,
    action: 'client_team_removed',
    field: `team:${teamId}`,
    before: { name, ...snap(mapTeam(r.rows[0])) },
  });
  return listClientTeams(clientId, actor);
}

/** Every client's teams, for the Clients list. Like the form's read, a
 *  database without the table answers "not ready" instead of failing the page. */
export async function teamsOverview(actor: ActingPrincipal): Promise<ClientTeamsOverview> {
  requirePerm(actor, CLIENTS_PERM_KEY, 'view', 'You cannot open Clients');
  try {
    const r = await query<ClientTeamsOverview['teams'][number]>(
      `SELECT t.id::text AS id, t.client_id::text AS client_id, t.billing_entity, t.tl, t.atl, t.sales, t.am, t.ops_admins
         FROM client_team t JOIN client c ON c.id = t.client_id
        WHERE c.deleted_at IS NULL
        ORDER BY upper(t.billing_entity)`,
    );
    const [entities, people, sales] = await Promise.all([billingEntities(), activePeople(), salespeople()]);
    return {
      teams: r.rows.filter((t) => entityVisible(actor, t.billing_entity)),
      ready: true,
      billing_entities: entities.filter((e) => entityVisible(actor, e)),
      people: people.map((p) => p.name),
      people_by_seat: bySeat(people),
      salespeople: sales,
      can_edit: permAllows(actor.perms, CLIENTS_PERM_KEY, 'edit', actor.isSuperAdmin),
    };
  } catch (e) {
    const err = e as { code?: string; message?: string };
    if (err.code !== '42P01') throw e;
    return { teams: [], ready: false };
  }
}

/** Every active client's teams, for the create form (names as stored).
 *  Decoration-grade: the form must open even when the teams cannot be read
 *  (a database 0096 has not reached yet answers 42P01), so a failure is
 *  logged and reads as "no teams" — never as a form with no fields. */
export async function teamsForForm(): Promise<ClientTeamForForm[]> {
  try {
    const r = await query<ClientTeamForForm>(
      `SELECT c.name AS client, t.billing_entity, t.tl, t.atl, t.sales, t.am, t.ops_admins
         FROM client_team t JOIN client c ON c.id = t.client_id
        WHERE c.deleted_at IS NULL AND c.is_active
        ORDER BY lower(c.name), upper(t.billing_entity)`,
    );
    return r.rows;
  } catch (e) {
    const err = e as { code?: string; message?: string };
    console.error('client teams unavailable', { code: err.code, message: err.message });
    return [];
  }
}

/**
 * `createWorkOrder`'s half: AM, TL, ATL and OP Admin the form left empty are filled
 * from the client's team for the Comp (or its only team): the account the
 * name resolves to, else the name as the team has it. A value the bag already
 * holds is never touched.
 */
export async function fillFromClientTeam(bag: Record<string, unknown>): Promise<void> {
  const client = typeof bag['Client'] === 'string' ? bag['Client'] : null;
  if (!client) return;
  const comp = typeof bag['21. Comp'] === 'string' ? bag['21. Comp'] : null;
  const [teams, people] = await Promise.all([teamsForForm(), activePeople()]);
  const team = pickClientTeam(teams, client, comp);
  if (!team) return;
  const { values } = clientTeamValues(team, bySeat(people));
  for (const [k, v] of Object.entries(values)) {
    const cur = bag[k];
    if (cur === undefined || cur === null || (typeof cur === 'string' && cur.trim() === '')) bag[k] = v;
  }
}

/**
 * FM and Client are the same thing (Elise, 2026-10-28): the client record an
 * FM value names — an active one, matched as the 0062 join matches,
 * `lower(btrim())` — in the record's own spelling, else null (an FM spelled
 * the ClickUp way, "Powerhouse" for PH, names no record and moves nothing).
 * Never throws.
 */
export async function clientForFm(fm: unknown): Promise<string | null> {
  if (typeof fm !== 'string' || fm.trim() === '') return null;
  try {
    const r = await query<{ name: string }>(
      `SELECT name FROM client
        WHERE deleted_at IS NULL AND is_active AND lower(btrim(name)) = lower(btrim($1))
        LIMIT 1`,
      [fm],
    );
    return r.rows[0]?.name ?? null;
  } catch (e) {
    const err = e as { code?: string; message?: string };
    console.error('client for FM skipped', { code: err.code, message: err.message });
    return null;
  }
}

/**
 * `updateWorkOrderFields`' half (Elise, 2026-10-27): a save that changed the
 * Client or the Comp re-fills AM, TL and ATL from the new team — only seats
 * that are empty or still hold the previous team's name, never one the same
 * save set (`refillFromClientTeam` in shared). Reads configuration only, so
 * the pool is fine inside the caller's transaction. Never throws: the teams
 * are a convenience, a failure leaves the seats as they were.
 */
export async function refillTeamOnEdit(
  before: { client: unknown; comp: unknown },
  bag: Record<string, unknown>,
  explicit: ReadonlySet<string>,
): Promise<TeamRefillChange[]> {
  try {
    const [teams, people, sales] = await Promise.all([teamsForForm(), activePeople(), salespeople()]);
    return refillFromClientTeam(before, bag, explicit, teams, bySeat(people), sales);
  } catch (e) {
    const err = e as { code?: string; message?: string };
    console.error('client team refill skipped', { code: err.code, message: err.message });
    return [];
  }
}
