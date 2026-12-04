// Contracts and labor rates (0046) — what a client has agreed the work costs.
//
// Two halves. The first is the rate cards themselves: list, create, edit,
// delete, each logged as an admin change (they are commercial terms, and a
// changed rate has to be explicable months later). The second is the
// question every other money service asks: WHICH contract covers this work
// order, and what do its rates come to? That answer is pure (packages/shared/
// src/contracts.ts, pickContract + resolveRates); this file only fetches the
// candidates and the work order's own client / entity / trade / site.
//
// The client is still plain text on the task, so matching is by name. The
// portfolio batch promotes it to a record; the matching here moves with it.

import { easternDay } from '@theone/shared';
import {
  CONTRACT_PERM_KEY,
  CONTRACT_KINDS,
  CONTRACT_PARTIES,
  RATE_TYPES,
  CONTRACT_OVERLAP_CODE,
  billableHours,
  contractInForce,
  contractsOverlap,
  pickContract,
  rateVersionAsOf,
  type ContractRateVersion,
  resolveRates,
  type Contract,
  type ContractInput,
  type ContractRate,
  type ContractRateInput,
  type ContractsResponse,
  type ResolvedRates,
} from '@theone/shared';
import { query, withTransaction } from '../db.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { requirePerm } from './permissions.js';
import { logAdminEvent } from './adminAudit.js';
import type { ActingPrincipal } from './activity.js';
import { assertEntityAllowed, entityOnlyScope } from './woScope.js';

/** 2026-12-01 · a By-entity person sees the contracts of their entities and
    the ones for every entity (no entity set), nothing else. */
function contractVisible(actor: ActingPrincipal, c: { billing_entity: string | null }): boolean {
  const only = entityOnlyScope(actor);
  const e = (c.billing_entity ?? '').trim().toUpperCase();
  return only === null || e === '' || only.includes(e);
}

export function requireContractView(p: ActingPrincipal): void {
  requirePerm(p, CONTRACT_PERM_KEY, 'view', 'You cannot see contracts');
}
function requireContractEdit(p: ActingPrincipal, action: 'create' | 'edit' | 'delete'): void {
  requireContractView(p);
  requirePerm(p, CONTRACT_PERM_KEY, action, 'You cannot change contracts');
}

// ── Reading ──────────────────────────────────────────────────────────────────

interface Row {
  id: string;
  name: string;
  party: string;
  vendor_name: string | null;
  auto_invoice: boolean;
  client: string | null;
  billing_entity: string | null;
  kind: string;
  account_code: string | null;
  starts_on: string;
  ends_on: string | null;
  active: boolean;
  sites_covered: string[] | null;
  trades_covered: string[] | null;
  notes: string | null;
  created_by_id: string | null;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
}

interface RateRow {
  id: string;
  contract_id: string;
  rate_type: string;
  trade: string | null;
  amount: string | number;
  position: number;
}

const ISO = (col: string) => `to_char((${col} AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

const SELECT = `
  SELECT c.id::text AS id, c.name, c.party, c.vendor_name, c.auto_invoice,
         c.client, c.billing_entity, c.kind, c.account_code,
         to_char(c.starts_on, 'YYYY-MM-DD') AS starts_on,
         to_char(c.ends_on, 'YYYY-MM-DD') AS ends_on,
         c.active, c.sites_covered, c.trades_covered, c.notes,
         c.created_by::text AS created_by_id, p.display_name AS created_by_name,
         ${ISO('c.created_at')} AS created_at,
         ${ISO('c.updated_at')} AS updated_at
    FROM contract c
    LEFT JOIN principal p ON p.id = c.created_by`;

function today(): string {
  return easternDay();
}

function mapRow(r: Row, rates: ContractRate[]): Contract {
  const base = {
    id: r.id,
    name: r.name,
    party: (r.party === 'vendor' ? 'vendor' : 'client') as Contract['party'],
    vendor_name: r.vendor_name,
    auto_invoice: Boolean(r.auto_invoice),
    client: r.client,
    billing_entity: r.billing_entity,
    kind: r.kind as Contract['kind'],
    account_code: r.account_code,
    starts_on: r.starts_on,
    ends_on: r.ends_on,
    active: r.active,
    sites_covered: r.sites_covered ?? [],
    trades_covered: r.trades_covered ?? [],
    notes: r.notes,
    created_by: r.created_by_id ? { id: r.created_by_id, display_name: r.created_by_name ?? '—' } : null,
    created_at: r.created_at,
    updated_at: r.updated_at,
    rates,
  };
  return { ...base, in_force: contractInForce(base, today()) };
}

async function ratesFor(ids: string[]): Promise<Map<string, ContractRate[]>> {
  const out = new Map<string, ContractRate[]>();
  if (ids.length === 0) return out;
  const res = await query<RateRow>(
    `SELECT id::text AS id, contract_id::text AS contract_id, rate_type, trade, amount, position
       FROM contract_rate WHERE contract_id = ANY($1::uuid[]) ORDER BY position, created_at`,
    [ids],
  );
  for (const r of res.rows) {
    const list = out.get(r.contract_id) ?? [];
    list.push({
      id: r.id,
      rate_type: r.rate_type as ContractRate['rate_type'],
      trade: r.trade,
      amount: Number(r.amount),
      position: r.position,
    });
    out.set(r.contract_id, list);
  }
  return out;
}

async function loadAll(where = '', params: unknown[] = []): Promise<Contract[]> {
  const res = await query<Row>(`${SELECT} ${where} ORDER BY c.active DESC, c.client NULLS LAST, c.name`, params);
  const rates = await ratesFor(res.rows.map((r) => r.id));
  return res.rows.map((r) => mapRow(r, rates.get(r.id) ?? []));
}

export async function listContracts(actor: ActingPrincipal): Promise<ContractsResponse> {
  requireContractView(actor);
  return { items: (await loadAll()).filter((c) => contractVisible(actor, c)) };
}

export async function getContract(id: string, actor: ActingPrincipal): Promise<Contract> {
  requireContractView(actor);
  const found = await loadAll(`WHERE c.id = $1`, [id]);
  if (!found[0] || !contractVisible(actor, found[0])) throw notFound('No such contract');
  return found[0];
}

// ── Which contract covers a work order ───────────────────────────────────────

export interface ContractMatch {
  contract: Contract;
  rates: ResolvedRates;
  /** M30 (Wave D): the day the rates are read as of — the work order's
      received date (else the day it was created). */
  as_of?: string;
}

/** M30: the day a work order is priced as of — when it was RECEIVED (else
    created, Eastern day); a rate card edited later does not re-price it. */
async function taskAsOf(taskId: string): Promise<string> {
  const res = await query<{ d: string | null }>(
    `SELECT to_char(COALESCE(t.date_received, (t.created_at AT TIME ZONE 'America/New_York')::date), 'YYYY-MM-DD') AS d
       FROM task t WHERE t.id = $1`,
    [taskId],
  );
  return res.rows[0]?.d ?? today();
}

/** M30: the card's rates as they stood on `asOf` (contract_rate_version,
    0086); a card with no versions yet answers with its current rates. */
async function versionedContract(c: Contract, asOf: string): Promise<Contract> {
  const res = await query<{ effective_from: string | null; rates: ContractRate[] }>(
    `SELECT CASE WHEN effective_from = '-infinity'::timestamptz THEN NULL
                 ELSE to_char((effective_from AT TIME ZONE 'America/New_York'), 'YYYY-MM-DD') END AS effective_from,
            rates
       FROM contract_rate_version WHERE contract_id = $1
      ORDER BY effective_from ASC, created_at ASC`,
    [c.id],
  );
  const versions: ContractRateVersion[] = res.rows.map((r) => ({
    effective_from: r.effective_from,
    rates: (Array.isArray(r.rates) ? r.rates : []).map((x) => ({ ...x, amount: Number(x.amount) })),
  }));
  const hit = rateVersionAsOf(versions, asOf);
  return hit ? { ...c, rates: hit.rates } : c;
}

interface SubjectRow {
  client: string | null;
  billing_entity: string | null;
  trade: string | null;
  store: string | null;
  site_store: string | null;
  site_name: string | null;
}

/**
 * The contract in force for a work order today, with its rates resolved for
 * the work order's trade — or null when none covers it. Internal: every
 * caller has already resolved the work order through its own scope check.
 */
export async function contractForTask(
  taskId: string,
  opts: { contractId?: string | null } = {},
): Promise<ContractMatch | null> {
  const asOf = await taskAsOf(taskId);
  // M30: a quote that snapshotted its card keeps reading THAT card (at the
  // rates in force when the work order was received), never today's pick.
  if (opts.contractId) {
    const own = await loadAll(`WHERE c.id = $1`, [opts.contractId]);
    if (own[0]) {
      const tradeRow = await query<{ trade: string | null }>(`SELECT trade FROM task WHERE id = $1`, [taskId]);
      const c = await versionedContract(own[0], asOf);
      return { contract: c, rates: resolveRates(c.rates, tradeRow.rows[0]?.trade ?? null), as_of: asOf };
    }
  }
  const subj = await query<SubjectRow>(
    `SELECT t.client, t.billing_entity, t.trade,
            t.fields->>'Store' AS store,
            s.store_number AS site_store, s.name AS site_name
       FROM task t
       LEFT JOIN site s ON s.id = t.site_id
      WHERE t.id = $1`,
    [taskId],
  );
  const s = subj.rows[0];
  if (!s) return null;

  const candidates = await loadAll(`WHERE c.active AND c.party = 'client'`);
  if (candidates.length === 0) return null;

  const subject = {
    client: s.client,
    billing_entity: s.billing_entity,
    trade: s.trade,
    site: s.store ?? s.site_store ?? s.site_name,
  };
  // A contract naming sites may name them by store number OR by site name;
  // try the store first, then the name, so either spelling on the card works.
  const picked =
    pickContract(candidates, subject, asOf) ??
    (s.site_name && subject.site !== s.site_name
      ? pickContract(candidates, { ...subject, site: s.site_name }, asOf)
      : null);
  if (!picked) return null;
  const contract = await versionedContract(picked, asOf);
  return { contract, rates: resolveRates(contract.rates, s.trade), as_of: asOf };
}

/**
 * 0053 · The vendor on a work order, by name: the technician on the latest
 * visit (the `Tech Name` mirror), else the payee on its most recent payment
 * request. Vendors are still names, not records, on a work order — the
 * Vendors batch promotes this to `task.vendor_id`.
 */
export async function taskVendor(taskId: string): Promise<{ name: string | null; phone: string | null }> {
  const res = await query<{ tech_name: string | null; tech_phone: string | null; payee: string | null }>(
    `SELECT t.fields->>'Tech Name' AS tech_name,
            t.fields->>'Tech Phone Number' AS tech_phone,
            (SELECT COALESCE(v.name, pr.payee_name)
               FROM payment_request pr LEFT JOIN vendor v ON v.id = pr.vendor_id
              WHERE pr.task_id = t.id AND pr.deleted_at IS NULL ORDER BY pr.created_at DESC LIMIT 1) AS payee
       FROM task t WHERE t.id = $1`,
    [taskId],
  );
  const r = res.rows[0];
  if (!r) return { name: null, phone: null };
  const name = [r.tech_name, r.payee].map((v) => (v ?? '').trim()).find((v) => v !== '') ?? null;
  return { name, phone: (r.tech_phone ?? '').trim() || null };
}

/**
 * 0053 · The VENDOR contract in force for a work order: the terms the vendor
 * on the job bills us at. Same specificity rules as the client card, keyed
 * by the vendor's name; null when no vendor is known or no card covers them.
 */
export async function vendorContractForTask(taskId: string): Promise<(ContractMatch & { vendor: string }) | null> {
  const vendor = await taskVendor(taskId);
  if (!vendor.name) return null;
  const subj = await query<SubjectRow>(
    `SELECT t.client, t.billing_entity, t.trade,
            t.fields->>'Store' AS store,
            s.store_number AS site_store, s.name AS site_name
       FROM task t
       LEFT JOIN site s ON s.id = t.site_id
      WHERE t.id = $1`,
    [taskId],
  );
  const s = subj.rows[0];
  if (!s) return null;
  const candidates = await loadAll(`WHERE c.active AND c.party = 'vendor'`);
  if (candidates.length === 0) return null;
  const asOf = await taskAsOf(taskId);
  const subject = {
    party: 'vendor' as const,
    vendor: vendor.name,
    client: s.client,
    billing_entity: s.billing_entity,
    trade: s.trade,
    site: s.store ?? s.site_store ?? s.site_name,
  };
  const picked =
    pickContract(candidates, subject, asOf) ??
    (s.site_name && subject.site !== s.site_name
      ? pickContract(candidates, { ...subject, site: s.site_name }, asOf)
      : null);
  if (!picked) return null;
  const contract = await versionedContract(picked, asOf);
  return { contract, rates: resolveRates(contract.rates, s.trade), vendor: vendor.name, as_of: asOf };
}

/** Hours on site across every completed visit on the work order (0021), to
    the quarter hour — the "hours" in "contract rate × hours on site". */
export async function hoursOnSite(taskId: string): Promise<{ hours: number; visits: number }> {
  const res = await query<{ checked_in_at: string | null; checked_out_at: string | null }>(
    `SELECT ${ISO('checked_in_at')} AS checked_in_at, ${ISO('checked_out_at')} AS checked_out_at
       FROM wo_visit WHERE task_id = $1`,
    [taskId],
  );
  let hours = 0;
  let visits = 0;
  for (const v of res.rows) {
    const h = billableHours(v.checked_in_at, v.checked_out_at);
    if (h > 0) {
      hours += h;
      visits += 1;
    }
  }
  return { hours: Math.round(hours * 100) / 100, visits };
}

// ── Writing ──────────────────────────────────────────────────────────────────

function cleanInput(input: ContractInput): Required<Omit<ContractInput, 'rates'>> & { rates: ContractRateInput[] } {
  const name = String(input.name ?? '').trim();
  if (name === '') throw badRequest('A contract needs a name');
  const kind = input.kind ?? 'tm';
  if (!(CONTRACT_KINDS as readonly string[]).includes(kind)) throw badRequest(`Unknown contract kind "${kind}"`);
  const party = input.party ?? 'client';
  if (!(CONTRACT_PARTIES as readonly string[]).includes(party)) throw badRequest(`Unknown contract party "${party}"`);
  const starts_on = input.starts_on ?? today();
  const ends_on = input.ends_on ?? null;
  if (ends_on && ends_on < starts_on) throw badRequest('A contract cannot end before it starts');
  const rates = (input.rates ?? []).map((r) => {
    if (!(RATE_TYPES as readonly string[]).includes(r.rate_type)) {
      throw badRequest(`Unknown rate type "${r.rate_type}"`);
    }
    if (!Number.isFinite(r.amount) || r.amount < 0) throw badRequest('A rate is zero or more');
    return { rate_type: r.rate_type, trade: r.trade?.trim() || null, amount: r.amount };
  });
  const list = (v: string[] | undefined) =>
    (v ?? []).map((s) => String(s).trim()).filter((s) => s.length > 0);
  return {
    name,
    party,
    vendor_name: party === 'vendor' ? input.vendor_name?.trim() || null : null,
    auto_invoice: input.auto_invoice ?? false,
    client: input.client?.trim() || null,
    billing_entity: input.billing_entity?.trim() || null,
    kind,
    account_code: input.account_code?.trim() || null,
    starts_on,
    ends_on,
    active: input.active ?? true,
    sites_covered: list(input.sites_covered),
    trades_covered: list(input.trades_covered),
    notes: input.notes?.trim() || null,
    rates,
  };
}

function snapshot(c: Contract): Record<string, unknown> & { name: string } {
  return {
    name: c.name,
    party: c.party,
    vendor_name: c.vendor_name,
    auto_invoice: c.auto_invoice,
    client: c.client,
    billing_entity: c.billing_entity,
    kind: c.kind,
    account_code: c.account_code,
    starts_on: c.starts_on,
    ends_on: c.ends_on,
    active: c.active,
    sites_covered: c.sites_covered,
    trades_covered: c.trades_covered,
    notes: c.notes,
    rates: c.rates.map((r) => `${r.rate_type}${r.trade ? ` (${r.trade})` : ''}: ${r.amount}`),
  };
}

/** M32 (Wave D): an active card whose scope and dates overlap another active
    card of the same specificity is refused — pickContract could only break
    the tie by start date, silently re-pricing work orders. */
async function assertNoOverlap(v: ReturnType<typeof cleanInput>, selfId: string | null): Promise<void> {
  if (!v.active) return;
  const others = await loadAll(`WHERE c.active ${selfId ? 'AND c.id <> $1' : ''}`, selfId ? [selfId] : []);
  const clash = others.find((o) => contractsOverlap(v, o));
  if (clash) {
    throw conflict(
      `This rate card overlaps "${clash.name}" — same client, entity, trades and sites in the same dates. End one before the other starts, or narrow its trades or sites.`,
      { code: CONTRACT_OVERLAP_CODE, contract_id: clash.id, contract_name: clash.name },
    );
  }
}

/** M30 (Wave D): a new version of the rates. The first one reaches back
    forever ('-infinity'); a later edit applies to work orders received from
    now on — what was received before keeps the rates it had. */
async function writeRateVersion(
  tx: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  id: string,
  rates: ContractRateInput[],
  actorId: string,
  first: boolean,
): Promise<void> {
  const body = rates.map((r, position) => ({ rate_type: r.rate_type, trade: r.trade ?? null, amount: r.amount, position }));
  await tx.query(
    `INSERT INTO contract_rate_version (contract_id, effective_from, rates, created_by)
     VALUES ($1, ${first ? `'-infinity'::timestamptz` : 'now()'}, $2::jsonb, $3)`,
    [id, JSON.stringify(body), actorId],
  );
}

const rateKey = (rates: { rate_type: string; trade?: string | null; amount: number }[]) =>
  JSON.stringify(rates.map((r) => [r.rate_type, r.trade ?? null, Number(r.amount)]));

async function writeRates(tx: { query: (sql: string, params?: unknown[]) => Promise<unknown> }, id: string, rates: ContractRateInput[]) {
  await tx.query(`DELETE FROM contract_rate WHERE contract_id = $1`, [id]);
  let position = 0;
  for (const r of rates) {
    await tx.query(
      `INSERT INTO contract_rate (contract_id, rate_type, trade, amount, position) VALUES ($1, $2, $3, $4, $5)`,
      [id, r.rate_type, r.trade ?? null, r.amount, position++],
    );
  }
}

export async function createContract(input: ContractInput, actor: ActingPrincipal): Promise<Contract> {
  requireContractEdit(actor, 'create');
  const v = cleanInput(input);
  assertEntityAllowed(actor, v.billing_entity, 'add contracts');
  await assertNoOverlap(v, null);
  let id = '';
  await withTransaction(async (tx) => {
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO contract
         (name, client, billing_entity, kind, account_code, starts_on, ends_on, active,
          sites_covered, trades_covered, notes, created_by, party, vendor_name, auto_invoice)
       VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9::text[], $10::text[], $11, $12, $13, $14, $15)
       RETURNING id::text AS id`,
      [
        v.name, v.client, v.billing_entity, v.kind, v.account_code, v.starts_on, v.ends_on,
        v.active, v.sites_covered, v.trades_covered, v.notes, actor.id,
        v.party, v.vendor_name, v.auto_invoice,
      ],
    );
    id = ins.rows[0].id;
    await writeRates(tx, id, v.rates);
    await writeRateVersion(tx, id, v.rates, actor.id, true);
  });
  const created = await getContract(id, actor);
  await logAdminEvent({ actorId: actor.id, entity: 'contract', entityId: id, action: 'contract_created', after: snapshot(created) });
  return created;
}

export async function updateContract(id: string, input: ContractInput, actor: ActingPrincipal): Promise<Contract> {
  requireContractEdit(actor, 'edit');
  const before = await getContract(id, actor);
  assertEntityAllowed(actor, before.billing_entity, 'change contracts');
  const v = cleanInput({ ...before, ...input, rates: input.rates ?? before.rates });
  assertEntityAllowed(actor, v.billing_entity, 'change contracts');
  await assertNoOverlap(v, id);
  await withTransaction(async (tx) => {
    // The card's row is locked so two edits cannot both decide "the rates
    // changed" against the same before.
    await tx.query(`SELECT id FROM contract WHERE id = $1 FOR UPDATE`, [id]);
    await tx.query(
      `UPDATE contract
          SET name = $2, client = $3, billing_entity = $4, kind = $5, account_code = $6,
              starts_on = $7::date, ends_on = $8::date, active = $9,
              sites_covered = $10::text[], trades_covered = $11::text[], notes = $12,
              party = $13, vendor_name = $14, auto_invoice = $15
        WHERE id = $1`,
      [
        id, v.name, v.client, v.billing_entity, v.kind, v.account_code, v.starts_on, v.ends_on,
        v.active, v.sites_covered, v.trades_covered, v.notes,
        v.party, v.vendor_name, v.auto_invoice,
      ],
    );
    await writeRates(tx, id, v.rates);
    // M30: changed rates are a new version, in force for work orders
    // received from now on; unchanged rates write nothing.
    if (rateKey(v.rates) !== rateKey(before.rates)) {
      const has = (await tx.query(`SELECT 1 FROM contract_rate_version WHERE contract_id = $1 LIMIT 1`, [id])) as { rows: unknown[] };
      if (has.rows.length === 0) await writeRateVersion(tx, id, before.rates, actor.id, true);
      await writeRateVersion(tx, id, v.rates, actor.id, false);
    }
  });
  const after = await getContract(id, actor);
  await logAdminEvent({
    actorId: actor.id, entity: 'contract', entityId: id, action: 'contract_updated',
    before: snapshot(before), after: snapshot(after),
  });
  return after;
}

export async function deleteContract(id: string, actor: ActingPrincipal): Promise<void> {
  requireContractEdit(actor, 'delete');
  const before = await getContract(id, actor);
  assertEntityAllowed(actor, before.billing_entity, 'remove contracts');
  // A quote that priced against it keeps its snapshot (quote.ot_multiplier);
  // only the pointer goes (ON DELETE SET NULL).
  await query(`DELETE FROM contract WHERE id = $1`, [id]);
  await logAdminEvent({
    actorId: actor.id, entity: 'contract', entityId: id, action: 'contract_deleted',
    before: snapshot(before), after: null,
  });
}
