// Site history (Elise, 2026-12-27): the other work orders at a work order's
// site, and the view-only door they open. The matching is shared/siteHistory.ts.
//
// Someone on "Only theirs" (the dispatchers) sees EVERY job at the site of one
// of their own jobs and may open it, read only: `resolveTaskId` asks
// `mayReadSameSite` when a GET names a work order outside their scope. A person
// held to an entity, to their clients or to a list of sites is never widened.

import {
  ADDRESS_CITY_KEY,
  ADDRESS_KEY,
  ADDRESS_STREET_KEY,
  ADDRESS_ZIP_KEY,
  isSameSite,
  siteHistoryProblem,
  siteKeyOf,
  type SiteHistoryResponse,
  type SiteKey,
} from '@theone/shared';
import { query } from '../db.js';
import type { ActingPrincipal } from './activity.js';
import { allowFor, canViewField } from './permissions.js';
import { Params } from './woFields.js';
import { woScopeOf, woScopeSql } from './woScope.js';

const bag = (key: string) => `t.fields ->> '${key.replace(/'/g, "''")}'`;
const ADDRESS_COLS = `t.client, ${bag(ADDRESS_KEY)} AS address, ${bag(ADDRESS_STREET_KEY)} AS street,
  COALESCE(${bag(ADDRESS_CITY_KEY)}, t.city) AS city, ${bag(ADDRESS_ZIP_KEY)} AS zip`;

interface AddressRow { client: string | null; address: string | null; street: string | null; city: string | null; zip: string | null }

async function siteOf(taskId: string): Promise<{ key: SiteKey | null; row: AddressRow } | null> {
  const r = await query<AddressRow>(`SELECT ${ADDRESS_COLS} FROM task t WHERE t.id = $1`, [taskId]);
  return r.rows[0] ? { key: siteKeyOf(r.rows[0]), row: r.rows[0] } : null;
}

/** Same client and the ZIP somewhere in the address: the few rows the exact
    match is then made on. */
function nearSql(key: SiteKey, p: Params): string {
  const zip = p.add(`%${key.zip}%`);
  return `t.deleted_at IS NULL AND lower(regexp_replace(btrim(t.client), '\\s+', ' ', 'g')) = ${p.add(key.client)}
      AND (${bag(ADDRESS_KEY)} LIKE ${zip} OR ${bag(ADDRESS_ZIP_KEY)} LIKE ${zip})`;
}

/** Whether same-site jobs open for this person beyond their own list. */
export function readsWholeSite(actor: ActingPrincipal): boolean {
  const s = woScopeOf(actor);
  return !s.all && s.own && !s.clientsOnly && !actor.siteRestricted && !actor.isSuperAdmin;
}

/** A work order outside the person's scope, at the site of one inside it. */
export async function mayReadSameSite(taskId: string, actor: ActingPrincipal): Promise<boolean> {
  if (!readsWholeSite(actor)) return false;
  const site = await siteOf(taskId);
  if (!site?.key) return false;
  const p = new Params();
  const near = nearSql(site.key, p);
  const mine = await query<AddressRow>(`SELECT ${ADDRESS_COLS} FROM task t WHERE ${near} AND ${woScopeSql(actor, p) ?? 'TRUE'}`, p.values);
  return mine.rows.some((r) => isSameSite(site.key, siteKeyOf(r)));
}

interface HistoryRow extends AddressRow {
  id: string; wo_number: string; ext_name: string | null; received: string | null; trade: string | null;
  title: string | null; description: string | null; status: string; color: string; status_group: string | null;
  technician: string | null; dispatcher: string | null; nte: string | number | null; cost: string | null; mine: boolean;
}

export async function getSiteHistory(taskId: string, actor: ActingPrincipal): Promise<SiteHistoryResponse> {
  const allow = allowFor(actor);
  const sees = (key: string) => canViewField(allow, key);
  const shows = { nte: sees('nte'), quote: allow('quotes', 'view'), cost: sees('fields.34. Cost') };
  const site = await siteOf(taskId);
  const key = site?.key ?? null;
  if (!site || !key) return { site: null, items: [], shows };

  const p = new Params();
  const near = nearSql(key, p);
  // Their own scope, without the job this request reads view only.
  const scope = woScopeSql({ ...actor, viewOnlyTaskId: undefined }, p);
  const res = await query<HistoryRow>(
    `SELECT t.id, t.wo_number, t.ext_name, ${ADDRESS_COLS}, t.trade, t.title,
            to_char(COALESCE(t.date_received, (t.created_at AT TIME ZONE 'America/New_York')::date), 'YYYY-MM-DD') AS received,
            COALESCE(NULLIF(btrim(${bag('35. WO Description')}), ''), t.description) AS description,
            s.name AS status, s.color, t.status_group::text AS status_group,
            ${bag('Tech Name')} AS technician,
            COALESCE(NULLIF(btrim(${bag('Assignee')}), ''), ${bag('Assignee Name TXT')}) AS dispatcher,
            t.nte, ${bag('34. Cost')} AS cost, ${scope ?? 'TRUE'} AS mine
       FROM task t JOIN status s ON s.id = t.status_id
      WHERE ${near}
      ORDER BY COALESCE(t.date_received, t.created_at::date) DESC, t.created_at DESC`,
    p.values,
  );
  const all = res.rows.map((r) => ({ r, key: siteKeyOf(r) }));
  // Never list a job that would not open: theirs, or at the site of theirs.
  const mine = all.filter((x) => x.r.mine).map((x) => x.key);
  const whole = readsWholeSite(actor);
  const rows = all
    .filter((x) => x.r.id !== taskId && isSameSite(key, x.key) && (x.r.mine || (whole && mine.some((m) => isSameSite(m, x.key)))))
    .map((x) => x.r);
  const { quoteTotalsFor } = await import('./quotes.js');
  const quotes = shows.quote && rows.length ? await quoteTotalsFor(rows.map((r) => r.id)) : new Map<string, number>();
  const amount = (v: string | number | null) => {
    const n = v === null || v === '' ? NaN : Number(String(v).replace(/[$,\s]/g, ''));
    return Number.isFinite(n) ? n : null;
  };
  return {
    site: { client: site.row.client ?? '', address: site.row.address ?? [site.row.street, site.row.city, site.row.zip].filter(Boolean).join(', ') },
    shows,
    items: rows.map((r) => ({
      id: r.id,
      wo_number: r.wo_number,
      ext_name: r.ext_name,
      received: r.received,
      trade: sees('trade') ? r.trade : null,
      problem: sees('fields.35. WO Description') ? siteHistoryProblem(r.description, r.title) : r.title,
      status: { name: r.status, color: r.color },
      open: r.status_group !== 'done' && r.status_group !== 'closed',
      technician: sees('fields.Tech Name') ? r.technician : null,
      dispatcher: sees('fields.Assignee') ? r.dispatcher : null,
      nte: shows.nte ? amount(r.nte) : null,
      quote: quotes.get(r.id) ?? null,
      cost: shows.cost ? amount(r.cost) : null,
    })),
  };
}
