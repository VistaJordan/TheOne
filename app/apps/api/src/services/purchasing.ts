// 0067 · Financials, the rest: purchase requests, requests for quotation and
// vendor quotes, purchase orders, tax rates, document templates, cost centers,
// AFEs and budgets.
//
// The rules that keep this from disturbing what exists:
//   · a purchase order never writes a work order's `34. Cost`. The Cost of a
//     work order keeps its single source.
//   · budgets and AFEs count a work order's Cost, plus the purchase orders
//     that are NOT tied to a work order (those tied to one are already inside
//     its Cost) — so nothing is counted twice.
//   · going over a budget or an AFE is a warning on the order, never a block.
//   · a document tied to a work order follows that work order's scope: a
//     person who cannot see the work order does not see its documents.
//   · "sent" on a request for quotation is a status somebody sets after
//     contacting the vendors themselves. Nothing is emailed.
//
// 0083 (UAT round 1, Wave A, #21):
//   · whoever raised a purchase request does not approve it (D2; a super
//     admin may, logged self_approved);
//   · one live (not cancelled) purchase order per request — a second is a
//     409 PO_EXISTS, backed by a partial unique index;
//   · an order goes to a vendor RECORD (vendor_id), never a typed name
//     (409 VENDOR_REQUIRED);
//   · an order raised without a request above the PO limit (setting
//     `po_limit` in purchasing_setting, default $5,000) is approved by a
//     second person (Approve over limit) before it can be issued.

import { easternDay } from '@theone/shared';
import {
  NEEDED_BY_PAST_MESSAGE,
  businessDay,
  neededByInPast,
  poIssueNeedsBand,
  PO_EXISTS_CODE,
  PO_LIMIT_DEFAULT,
  PO_OVER_LIMIT_CODE,
  PURCHASING_PERM,
  SELF_APPROVAL_CODE,
  VENDOR_REQUIRED_CODE,
  poNeedsLimitApproval,
  selfApprovalMessage,
  selfApprovalVerdict,
  budgetPosition,
  compareQuotes,
  purchaseLineAmount,
  permAllows,
  poStatusAfterReceipt,
  purchaseRequestNeedsNoApproval,
  purchaseRequestProblem,
  APPROVAL_NOT_NEEDED_UNDER,
  purchaseTotals,
  quoteTotalFromLines,
  taxOn,
} from '@theone/shared';
import type {
  Afe,
  BudgetRow,
  BudgetsResponse,
  CostCenter,
  DocTemplate,
  DocTemplateInput,
  DocTemplateKind,
  FeedActor,
  FinanceSetup,
  PermAction,
  PoAction,
  PoStatus,
  PrAction,
  PrStatus,
  PrintTemplate,
  PurchaseLine,
  PurchaseLineInput,
  PurchaseOrder,
  PurchaseOrderInput,
  PurchaseRequest,
  PurchaseRequestInput,
  PurchasingList,
  PurchasingMeta,
  Rfq,
  RfqAction,
  RfqInput,
  RfqStatus,
  TaxRate,
  VendorQuote,
  VendorQuoteInput,
  WoPurchasing,
} from '@theone/shared';
import { query, withTransaction, type Queryable } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { resolveTaskId, type ActingPrincipal } from './activity.js';
import { logAdminEvent, snapshotsDiffer, type Snapshot } from './adminAudit.js';
import { assertTierAllows, listApprovalTiers, tierSummary } from './approvalTiers.js';
import { notify } from './notices.js';
import { requirePerm } from './permissions.js';
import { logTaskChanges } from './woAudit.js';
import { Params, clientNamesOnFile, keepClientsOnFile } from './woFields.js';
import { entityOnlyScope, woScopeSql, entityTaskSql } from './woScope.js';
import { approverOnJob, assignedApproversOf } from './assignedApprovals.js';
import { clientNameFilter } from './woFieldScope.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SETTINGS_KEY = 'admin/settings';
const COST_SQL = `NULLIF(regexp_replace(COALESCE(t.fields->>'34. Cost', ''), '[^0-9.-]', '', 'g'), '')::numeric`;
const clean = (v: string | null | undefined, max = 2000): string | null => {
  const s = (v ?? '').trim().slice(0, max);
  return s === '' ? null : s;
};
const num = (v: unknown): number => (v === null || v === undefined || v === '' ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));
const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const can = (a: ActingPrincipal, key: string, action: PermAction): boolean => permAllows(a.perms, key, action, a.isSuperAdmin);
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const uuid = (v: string | null | undefined): string | null => (v && UUID_RE.test(v) ? v : null);
const day = (v: string | null | undefined, label: string): string | null => {
  const s = clean(v, 10);
  if (s === null) return null;
  if (!DAY_RE.test(s)) throw badRequest(`${label} is not a date`);
  return s;
};

async function peopleByIds(ids: (string | null | undefined)[]): Promise<Map<string, FeedActor>> {
  const want = [...new Set(ids.filter((x): x is string => Boolean(x) && UUID_RE.test(x!)))];
  if (want.length === 0) return new Map();
  const res = await query<FeedActor>(`SELECT id::text AS id, display_name AS name, kind FROM principal WHERE id = ANY($1::uuid[])`, [want]);
  return new Map(res.rows.map((r) => [r.id, r]));
}

async function logWo(taskId: string | null, actor: ActingPrincipal, field: string, after: string): Promise<void> {
  if (!taskId) return;
  await logTaskChanges({ query: (sql, params) => query(sql, params) }, actor.id, taskId, [{ field, before: null, after }]);
}

// Rule 1.2.1 ("every button"), audit gaps closed 2026-10-20. logWo above
// writes a line in the WORK ORDER's history and says nothing when a document
// has no work order — so a purchase request, an RFQ or an order raised on its
// own left no trace at all. Every act on one now also writes an admin row on
// the DOCUMENT (entity purchase_request | rfq | purchase_order, entity_id =
// its id, `name` = its number), whether or not a work order is linked: the
// work-order line stays as it was (that history is unchanged), the document
// row is the record of the document itself, with whole before / after
// snapshots. Like logWo it runs on the pool once the write has committed.

type PurchasingEntity = 'purchase_request' | 'rfq' | 'purchase_order';

/** What a line list says, one string per line — so changing a description
 *  shows in the diff even when the count and the total stay the same. */
const lineItems = (lines: PurchaseLine[]): string[] =>
  lines.map((l) => `${l.qty} ${l.unit} ${l.description}${l.unit_cost === null || l.unit_cost === undefined ? '' : ` @ ${l.unit_cost}`}`);

function requestSnapshot(r: PurchaseRequest): Snapshot {
  return {
    name: r.pr_number,
    title: r.title,
    status: r.status,
    work_order: r.task?.wo_number ?? null,
    vendor: r.vendor?.name ?? null,
    cost_center: r.cost_center?.code ?? null,
    needed_by: r.needed_by,
    reason: r.reason,
    lines: r.lines.length,
    estimate: r.estimate,
    items: lineItems(r.lines),
    decision_note: r.decision_note,
  };
}

function rfqSnapshot(r: Rfq): Snapshot {
  return {
    name: r.rfq_number,
    title: r.title,
    status: r.status,
    work_order: r.task?.wo_number ?? null,
    request: r.request?.pr_number ?? null,
    due_on: r.due_on,
    description: r.description,
    lines: r.lines.length,
    items: lineItems(r.lines),
    vendors: r.vendors.map((v) => v.name),
    quotes: r.quotes.length,
    order: r.order?.po_number ?? null,
  };
}

function orderSnapshot(o: PurchaseOrder): Snapshot {
  return {
    name: o.po_number,
    status: o.status,
    work_order: o.task?.wo_number ?? null,
    vendor: o.vendor.name,
    request: o.request?.pr_number ?? null,
    rfq: o.rfq?.rfq_number ?? null,
    cost_center: o.cost_center?.code ?? null,
    afe: o.afe?.afe_number ?? null,
    order_date: o.order_date,
    expected_on: o.expected_on,
    ship_to: o.ship_to,
    note: o.note,
    tax_rate_name: o.tax_rate_name,
    tax_pct: o.tax_pct,
    lines: o.lines.length,
    items: lineItems(o.lines),
    subtotal: o.subtotal,
    tax: o.tax,
    total: o.total,
    received_value: o.received_value,
    limit_approved: o.limit_approved_by !== null,
  };
}

/** One vendor quote on an RFQ, named by the RFQ's number. */
function vendorQuoteSnapshot(rfqNumber: string, q: VendorQuote): Snapshot {
  return {
    name: rfqNumber,
    vendor: q.vendor.name,
    quote_ref: q.quote_ref,
    total: q.total,
    lead_days: q.lead_days,
    valid_until: q.valid_until,
    note: q.note,
    status: q.status,
    prices: q.prices,
  };
}

/** The document's own audit row. Both snapshots present and equal = a save
 *  that changed nothing, which logs nothing. */
async function logDoc(
  actor: ActingPrincipal,
  entity: PurchasingEntity,
  entityId: string,
  action: string,
  before: Snapshot | null,
  after: Snapshot | null,
  field: string | null = null,
): Promise<void> {
  if (before && after && !snapshotsDiffer(before, after)) return;
  await logAdminEvent({ actorId: actor.id, entity, entityId, action, field, before, after });
}

/** A request moved by another document's act (ordered by a PO or an award,
 *  back to approved when that PO is cancelled): read by id, unscoped — the
 *  caller already passed the scope check on the document that moved it. */
async function logRequestSideMove(actor: ActingPrincipal, requestId: string, from: PrStatus, action: string): Promise<void> {
  const r = await query<{ pr_number: string; status: PrStatus }>(`SELECT pr_number, status FROM purchase_request WHERE id = $1`, [requestId]);
  if (!r.rows[0] || r.rows[0].status === from) return;
  await logDoc(actor, 'purchase_request', requestId, action, { name: r.rows[0].pr_number, status: from }, { name: r.rows[0].pr_number, status: r.rows[0].status });
}

async function holders(key: string, action: PermAction): Promise<string[]> {
  const res = await query<{ id: string }>(
    `SELECT p.id::text AS id FROM principal p LEFT JOIN role r ON r.code = p.role
      WHERE p.kind = 'human' AND p.status <> 'disabled'
        AND (p.is_super_admin OR COALESCE(r.permissions -> $1 ->> $2, r.permissions -> 'purchasing' ->> $2) = 'true')`,
    [key, action],
  );
  return res.rows.map((r) => r.id);
}

/** A work-order reference typed or passed by the browser → its id, through
 *  the viewer's scope (403 outside it). Null stays null. */
async function taskOf(ref: string | null | undefined, actor: ActingPrincipal): Promise<string | null> {
  const r = clean(ref, 64);
  if (r === null) return null;
  const id = await resolveTaskId(r, actor);
  if (!id) throw badRequest(`There is no work order ${r}`, { field: 'task_ref' });
  return id;
}

/** 2026-12-01 · a By-entity person files purchasing only against a work
    order of their entity (a document with none would be out of their sight). */
function assertLinkedForEntity(actor: ActingPrincipal, taskId: string | null): void {
  if (taskId === null && entityOnlyScope(actor) !== null) {
    throw badRequest('Link it to a work order: you see only the work of your entity.', { field: 'task_ref', code: 'ENTITY_SCOPE' });
  }
}

/** "(x.task_id IS NULL OR <the viewer's work-order scope>)". */
function scopeOr(actor: ActingPrincipal, p: Params, col: string): string | null {
  const scope = woScopeSql(actor, p);
  // 2026-12-01 · a By-entity person sees only documents on their entity's
  // work orders: one tied to no work order belongs to no entity.
  if (scope && entityOnlyScope(actor) !== null) return `(${col} IS NOT NULL AND ${scope})`;
  return scope ? `(${col} IS NULL OR ${scope})` : null;
}

function cleanLines(lines: PurchaseLineInput[] | undefined): { description: string; qty: number; unit: string; unit_cost: number | null }[] {
  return (lines ?? [])
    .map((l) => ({
      description: String(l.description ?? '').trim().slice(0, 300),
      qty: Number.isFinite(Number(l.qty)) && Number(l.qty) > 0 ? round2(Number(l.qty)) : 1,
      unit: clean(l.unit, 40) ?? 'each',
      unit_cost: l.unit_cost === null || l.unit_cost === undefined ? null : Number.isFinite(Number(l.unit_cost)) && Number(l.unit_cost) >= 0 ? round2(Number(l.unit_cost)) : null,
    }))
    .filter((l) => l.description !== '')
    .slice(0, 200);
}

// ═══ Meta, tax rates, templates ══════════════════════════════════════════════

async function taxRates(activeOnly: boolean): Promise<TaxRate[]> {
  const res = await query<{ id: string; name: string; rate: string; state: string | null; is_default: boolean; is_active: boolean }>(
    `SELECT id::text AS id, name, rate, state, is_default, is_active FROM tax_rate ${activeOnly ? 'WHERE is_active' : ''} ORDER BY is_active DESC, is_default DESC, lower(name)`,
  );
  return res.rows.map((r) => ({ ...r, rate: Number(r.rate) }));
}

export async function listTaxRates(actor: ActingPrincipal): Promise<{ tax_rates: TaxRate[] }> {
  if (!actor.id) throw notFound();
  return { tax_rates: await taxRates(true) };
}

export async function purchasingMeta(actor: ActingPrincipal): Promise<PurchasingMeta> {
  const seeBudgets = can(actor, PURCHASING_PERM.budgets, 'view');
  const [cc, afes, rates] = await Promise.all([
    query<{ id: string; code: string; name: string; client: string | null }>(`SELECT id::text AS id, code, name, client FROM cost_center WHERE is_active ORDER BY lower(code)`),
    query<{ id: string; afe_number: string; title: string; cost_center_id: string | null }>(
      `SELECT id::text AS id, afe_number, title, cost_center_id::text AS cost_center_id FROM afe WHERE status = 'open' ORDER BY lower(afe_number)`,
    ),
    taxRates(true),
  ]);
  const limited = entityOnlyScope(actor) !== null;
  const seesClient = await clientNameFilter(actor);
  const centers = cc.rows.filter((c) => !limited || (Boolean(c.client?.trim()) && seesClient(c.client)));
  const grant = (key: string) => ({ view: can(actor, key, 'view'), create: can(actor, key, 'create'), edit: can(actor, key, 'edit'), approve: can(actor, key, 'approve') });
  return {
    cost_centers: centers.map(({ client: _client, ...c }) => c),
    afes: afes.rows.filter((a) => !limited || centers.some((c) => c.id === a.cost_center_id)),
    tax_rates: rates,
    po_limit: await poLimit(),
    can: { requests: grant(PURCHASING_PERM.requests), rfqs: grant(PURCHASING_PERM.rfqs), orders: grant(PURCHASING_PERM.orders), budgets: { view: seeBudgets, edit: can(actor, PURCHASING_PERM.budgets, 'edit') } },
  };
}

/** 0083 (#21): the PO limit — a purchase order with no request above it
 *  needs a second person's approval before it is issued. */
export async function poLimit(): Promise<number> {
  try {
    const r = await query<{ v: unknown }>(`SELECT value->'amount' AS v FROM purchasing_setting WHERE key = 'po_limit'`);
    const n = Number(r.rows[0]?.v);
    return r.rows[0] && Number.isFinite(n) && n >= 0 ? n : PO_LIMIT_DEFAULT;
  } catch (err) {
    // Before 0083 is applied the table is missing: the default stands.
    if ((err as { code?: string }).code === '42P01') return PO_LIMIT_DEFAULT;
    throw err;
  }
}

/** Admin › Settings (grant admin/settings edit): change the PO limit. */
export async function savePoLimit(amount: number, actor: ActingPrincipal): Promise<{ po_limit: number }> {
  requirePerm(actor, SETTINGS_KEY, 'edit', 'You cannot change the purchasing settings');
  if (!Number.isFinite(amount) || amount < 0) throw badRequest('The PO limit is an amount of $0.00 or more');
  const before = await poLimit();
  await query(
    `INSERT INTO purchasing_setting (key, value, updated_by, updated_at) VALUES ('po_limit', $1::jsonb, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [JSON.stringify({ amount: round2(amount) }), actor.id],
  );
  await logAdminEvent({
    actorId: actor.id,
    entity: 'purchasing_setting',
    entityId: 'po_limit',
    action: 'purchasing_setting_updated',
    before: { name: 'PO limit', amount: before },
    after: { name: 'PO limit', amount: round2(amount) },
  });
  return { po_limit: round2(amount) };
}

/** Vendors by name, for the pickers of this module. Anyone who may open
 *  Purchasing may look one up; blacklisted vendors are left out. */
export async function searchVendors(actor: ActingPrincipal, q: string): Promise<{ hits: { id: string; name: string; primary_trade: string | null; city: string | null; state: string | null }[] }> {
  requirePerm(actor, 'purchasing', 'view', 'You cannot open Purchasing');
  const needle = q.trim().toLowerCase();
  const res = await query<{ id: string; name: string; primary_trade: string | null; city: string | null; state: string | null }>(
    `SELECT id::text AS id, name, primary_trade, city, state FROM vendor
      WHERE deleted_at IS NULL AND NOT blacklisted AND kind = 'vendor' AND ($1 = '' OR lower(name) LIKE '%' || $1 || '%')
      ORDER BY lower(name) LIMIT 20`,
    [needle],
  );
  return { hits: res.rows };
}

async function templates(): Promise<DocTemplate[]> {
  const res = await query<DocTemplate>(
    `SELECT id::text AS id, kind, name, company_name, company_details, terms, footer, is_default, is_active FROM doc_template ORDER BY kind, is_default DESC, lower(name)`,
  );
  return res.rows;
}

export async function financeSetup(actor: ActingPrincipal): Promise<FinanceSetup> {
  requirePerm(actor, SETTINGS_KEY, 'view', 'You cannot open Admin › Settings');
  const [rates, tpl, limit] = await Promise.all([taxRates(false), templates(), poLimit()]);
  return { tax_rates: rates, templates: tpl, po_limit: limit, can: { edit: can(actor, SETTINGS_KEY, 'edit') } };
}

export async function saveTaxRate(id: string | null, input: { name?: string; rate?: number; state?: string | null; is_default?: boolean; is_active?: boolean }, actor: ActingPrincipal): Promise<FinanceSetup> {
  requirePerm(actor, SETTINGS_KEY, 'edit', 'You cannot edit Admin › Settings');
  if (input.rate !== undefined && !(Number.isFinite(input.rate) && input.rate >= 0 && input.rate <= 100)) throw badRequest('The rate is a percent between 0 and 100', { field: 'rate' });
  let rowId = id;
  if (id) {
    if (!UUID_RE.test(id)) throw notFound('That tax rate does not exist');
    const res = await query(
      `UPDATE tax_rate SET name = COALESCE($2, name), rate = COALESCE($3, rate), state = CASE WHEN $4 THEN $5 ELSE state END, is_active = COALESCE($6, is_active) WHERE id = $1 RETURNING id`,
      [id, clean(input.name, 120), input.rate ?? null, input.state !== undefined, input.state !== undefined ? clean(input.state, 40) : null, input.is_active ?? null],
    );
    if (!res.rows[0]) throw notFound('That tax rate does not exist');
  } else {
    const name = clean(input.name, 120);
    if (!name) throw badRequest('Name the tax rate', { field: 'name' });
    if (input.rate === undefined) throw badRequest('Give the rate', { field: 'rate' });
    const dup = await query(`SELECT 1 FROM tax_rate WHERE lower(name) = lower($1)`, [name]);
    if (dup.rows[0]) throw conflict(`There is already a tax rate called “${name}”`);
    const ins = await query<{ id: string }>(`INSERT INTO tax_rate (name, rate, state) VALUES ($1, $2, $3) RETURNING id::text AS id`, [name, input.rate, clean(input.state, 40)]);
    rowId = ins.rows[0].id;
  }
  if (input.is_default !== undefined) {
    if (input.is_default) await query(`UPDATE tax_rate SET is_default = (id = $1)`, [rowId]);
    else await query(`UPDATE tax_rate SET is_default = false WHERE id = $1`, [rowId]);
  }
  await logAdminEvent({ actorId: actor.id, entity: 'tax_rate', entityId: rowId!, action: id ? 'tax_rate_updated' : 'tax_rate_added', after: { name: input.name ?? 'tax rate', ...input } });
  return financeSetup(actor);
}

export async function saveDocTemplate(id: string | null, input: DocTemplateInput, actor: ActingPrincipal): Promise<FinanceSetup> {
  requirePerm(actor, SETTINGS_KEY, 'edit', 'You cannot edit Admin › Settings');
  let rowId = id;
  let kind: DocTemplateKind;
  if (id) {
    if (!UUID_RE.test(id)) throw notFound('That template does not exist');
    const cur = await query<{ kind: DocTemplateKind }>(`SELECT kind FROM doc_template WHERE id = $1`, [id]);
    if (!cur.rows[0]) throw notFound('That template does not exist');
    kind = cur.rows[0].kind;
    const t = (v: string | null | undefined, max: number) => [v !== undefined, v !== undefined ? clean(v, max) : null] as const;
    await query(
      `UPDATE doc_template SET name = COALESCE($2, name),
              company_name = CASE WHEN $3 THEN $4 ELSE company_name END,
              company_details = CASE WHEN $5 THEN $6 ELSE company_details END,
              terms = CASE WHEN $7 THEN $8 ELSE terms END,
              footer = CASE WHEN $9 THEN $10 ELSE footer END,
              is_active = COALESCE($11, is_active), updated_at = now()
        WHERE id = $1`,
      [id, clean(input.name, 120), ...t(input.company_name, 200), ...t(input.company_details, 1000), ...t(input.terms, 6000), ...t(input.footer, 1000), input.is_active ?? null],
    );
  } else {
    const name = clean(input.name, 120);
    if (!name) throw badRequest('Name the template', { field: 'name' });
    if (!input.kind) throw badRequest('Pick the kind of document', { field: 'kind' });
    kind = input.kind;
    const ins = await query<{ id: string }>(
      `INSERT INTO doc_template (kind, name, company_name, company_details, terms, footer) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::text AS id`,
      [kind, name, clean(input.company_name, 200), clean(input.company_details, 1000), clean(input.terms, 6000), clean(input.footer, 1000)],
    );
    rowId = ins.rows[0].id;
  }
  if (input.is_default !== undefined) {
    // One default per kind (the index allows only one). Making this one the
    // default clears the kind's current default and sets this one in one
    // transaction, so two saves at once serialise on the rows and a failure
    // between the two statements leaves the kind the default it had, never
    // none. Saved as NOT the default, this template alone is cleared: the
    // Admin card sends the tick with every save, and editing another template
    // of the kind must not unset the one in use. The audit row follows.
    if (input.is_default) {
      await withTransaction(async (tx) => {
        await tx.query(`UPDATE doc_template SET is_default = false WHERE kind = $1 AND is_default`, [kind]);
        await tx.query(`UPDATE doc_template SET is_default = true, is_active = true WHERE id = $1`, [rowId]);
      });
    } else {
      await query(`UPDATE doc_template SET is_default = false WHERE id = $1`, [rowId]);
    }
  }
  await logAdminEvent({ actorId: actor.id, entity: 'doc_template', entityId: rowId!, action: id ? 'doc_template_updated' : 'doc_template_added', after: { name: input.name ?? 'template', kind } });
  return financeSetup(actor);
}

export async function deleteDocTemplate(id: string, actor: ActingPrincipal): Promise<FinanceSetup> {
  requirePerm(actor, SETTINGS_KEY, 'edit', 'You cannot edit Admin › Settings');
  if (!UUID_RE.test(id)) throw notFound('That template does not exist');
  const res = await query<{ name: string }>(`DELETE FROM doc_template WHERE id = $1 RETURNING name`, [id]);
  if (!res.rows[0]) throw notFound('That template does not exist');
  await logAdminEvent({ actorId: actor.id, entity: 'doc_template', entityId: id, action: 'doc_template_deleted', before: { name: res.rows[0].name } });
  return financeSetup(actor);
}

/** The template a printed document wears: the default of its kind. Null =
 *  print it bare, exactly as before templates existed. */
export async function printTemplate(kind: DocTemplateKind): Promise<{ template: PrintTemplate | null }> {
  const res = await query<PrintTemplate>(
    `SELECT company_name, company_details, terms, footer FROM doc_template WHERE kind = $1 AND is_default AND is_active LIMIT 1`,
    [kind],
  );
  return { template: res.rows[0] ?? null };
}

// ═══ Cost centers, AFEs, budgets ═════════════════════════════════════════════

const OPEN_PO = `('issued', 'partially_received', 'received', 'closed')`;
/** Received value of a purchase order, its tax share included. */
const PO_RECEIVED_SQL = `(SELECT COALESCE(sum(l.received_qty * l.unit_cost), 0) FROM purchase_order_line l WHERE l.po_id = po.id) * (1 + po.tax_pct / 100)`;

async function afeRows(actor?: ActingPrincipal): Promise<Afe[]> {
  const p = new Params();
  const scope = actor ? entityTaskSql(actor, p) : null;
  const seesClient = scope ? await clientNameFilter(actor) : null;
  const res = await query<{
    id: string; afe_number: string; title: string; cc_id: string | null; cc_code: string | null; cc_name: string | null;
    amount: string; status: 'open' | 'closed'; valid_from: string | null; valid_to: string | null; note: string | null; used: string; cc_client: string | null;
  }>(
    `SELECT a.id::text AS id, a.afe_number, a.title, c.id::text AS cc_id, c.code AS cc_code, c.name AS cc_name, c.client AS cc_client, a.amount, a.status,
            to_char(a.valid_from, 'YYYY-MM-DD') AS valid_from, to_char(a.valid_to, 'YYYY-MM-DD') AS valid_to, a.note,
            COALESCE((SELECT sum(${COST_SQL}) FROM task t WHERE t.afe_id = a.id AND t.deleted_at IS NULL ${scope ? `AND ${scope}` : ''}), 0)
              + COALESCE((SELECT sum(po.total) FROM purchase_order po WHERE po.afe_id = a.id AND po.task_id IS NULL AND po.status IN ${OPEN_PO}), 0) AS used
       FROM afe a LEFT JOIN cost_center c ON c.id = a.cost_center_id
      ORDER BY a.status, lower(a.afe_number)`,
    p.values,
  );
  // 2026-12-04 · By entity: only budgets of one of their clients.
  return res.rows.filter((r) => !seesClient || (Boolean(r.cc_client?.trim()) && seesClient(r.cc_client))).map((r) => {
    const amount = Number(r.amount);
    const used = round2(Number(r.used));
    return {
      id: r.id,
      afe_number: r.afe_number,
      title: r.title,
      cost_center: r.cc_id ? { id: r.cc_id, code: r.cc_code!, name: r.cc_name! } : null,
      amount,
      status: r.status,
      valid_from: r.valid_from,
      valid_to: r.valid_to,
      note: r.note,
      used,
      remaining: round2(amount - used),
      over: used > amount + 0.005,
    };
  });
}

export async function budgetsView(actor: ActingPrincipal, yearRaw?: number): Promise<BudgetsResponse> {
  requirePerm(actor, PURCHASING_PERM.budgets, 'view', 'You cannot open budgets');
  const year = yearRaw && yearRaw >= 2000 && yearRaw <= 2100 ? Math.round(yearRaw) : new Date().getFullYear();
  const p = new Params();
  p.values.push(year);
  const scope = entityTaskSql(actor, p);
  const only = scope ? `AND ${scope}` : '';
  const seesClient = await clientNameFilter(actor);
  const [rows, afes, clients] = await Promise.all([
    query<{
      id: string; code: string; name: string; client: string | null; description: string | null; is_active: boolean;
      budget: string | null; wo_cost: string; work_orders: number; po_received: string; committed: string;
    }>(
      `SELECT c.id::text AS id, c.code, c.name, c.client, c.description, c.is_active,
              (SELECT b.amount FROM budget b WHERE b.cost_center_id = c.id AND b.year = $1) AS budget,
              COALESCE((SELECT sum(${COST_SQL}) FROM task t WHERE t.cost_center_id = c.id AND t.deleted_at IS NULL ${only}
                         AND EXTRACT(YEAR FROM COALESCE(t.date_received, t.created_at::date)) = $1), 0) AS wo_cost,
              (SELECT count(*)::int FROM task t WHERE t.cost_center_id = c.id AND t.deleted_at IS NULL ${only}
                 AND EXTRACT(YEAR FROM COALESCE(t.date_received, t.created_at::date)) = $1) AS work_orders,
              COALESCE((SELECT sum(${PO_RECEIVED_SQL}) FROM purchase_order po WHERE po.cost_center_id = c.id AND po.task_id IS NULL AND po.status IN ${OPEN_PO}
                         AND EXTRACT(YEAR FROM COALESCE(po.order_date, po.created_at::date)) = $1), 0) AS po_received,
              COALESCE((SELECT sum(po.total - ${PO_RECEIVED_SQL}) FROM purchase_order po WHERE po.cost_center_id = c.id AND po.task_id IS NULL AND po.status IN ('issued', 'partially_received')
                         AND EXTRACT(YEAR FROM COALESCE(po.order_date, po.created_at::date)) = $1), 0) AS committed
         FROM cost_center c
        ORDER BY c.is_active DESC, lower(c.code)`,
      p.values,
    ),
    afeRows(actor),
    query<{ name: string }>(`SELECT DISTINCT client AS name FROM task WHERE client IS NOT NULL AND btrim(client) <> '' AND deleted_at IS NULL ORDER BY 1 LIMIT 500`),
  ]);
  const out: BudgetRow[] = rows.rows.filter((r) => !scope || (Boolean(r.client?.trim()) && seesClient(r.client))).map((r) => {
    const budget = numOrNull(r.budget);
    const wo = round2(num(r.wo_cost));
    const received = round2(num(r.po_received));
    const committed = round2(Math.max(0, num(r.committed)));
    const actual = round2(wo + received);
    return {
      cost_center: { id: r.id, code: r.code, name: r.name, client: r.client, description: r.description, is_active: r.is_active },
      year,
      budget,
      wo_cost: wo,
      work_orders: Number(r.work_orders),
      po_received: received,
      committed,
      actual,
      ...budgetPosition(budget, actual, committed),
    };
  });
  return {
    year,
    rows: out,
    afes,
    cost_centers: out.map((r) => r.cost_center),
    clients: keepClientsOnFile(clients.rows.map((c) => c.name), await clientNamesOnFile()).filter(seesClient),
    totals: { budget: round2(out.reduce((s, r) => s + (r.budget ?? 0), 0)), actual: round2(out.reduce((s, r) => s + r.actual, 0)), committed: round2(out.reduce((s, r) => s + r.committed, 0)) },
    can: { edit: can(actor, PURCHASING_PERM.budgets, 'edit') },
  };
}

export async function saveCostCenter(id: string | null, input: { code?: string; name?: string; client?: string | null; description?: string | null; is_active?: boolean }, actor: ActingPrincipal): Promise<BudgetsResponse> {
  requirePerm(actor, PURCHASING_PERM.budgets, 'edit', 'You cannot edit cost centers');
  if (id) {
    if (!UUID_RE.test(id)) throw notFound('That cost center does not exist');
    const code = clean(input.code, 40);
    if (code) {
      const dup = await query(`SELECT 1 FROM cost_center WHERE lower(code) = lower($1) AND id <> $2`, [code, id]);
      if (dup.rows[0]) throw conflict(`The code “${code}” is taken`);
    }
    const res = await query(
      `UPDATE cost_center SET code = COALESCE($2, code), name = COALESCE($3, name), client = CASE WHEN $4 THEN $5 ELSE client END,
              description = CASE WHEN $6 THEN $7 ELSE description END, is_active = COALESCE($8, is_active) WHERE id = $1 RETURNING id`,
      [id, code, clean(input.name, 200), input.client !== undefined, input.client !== undefined ? clean(input.client, 200) : null, input.description !== undefined, input.description !== undefined ? clean(input.description, 1000) : null, input.is_active ?? null],
    );
    if (!res.rows[0]) throw notFound('That cost center does not exist');
    await logAdminEvent({ actorId: actor.id, entity: 'cost_center', entityId: id, action: 'cost_center_updated', after: { name: input.name ?? code ?? 'cost center', ...input } });
  } else {
    const code = clean(input.code, 40);
    const name = clean(input.name, 200);
    if (!code || !name) throw badRequest('A cost center needs a code and a name', { field: !code ? 'code' : 'name' });
    const dup = await query(`SELECT 1 FROM cost_center WHERE lower(code) = lower($1)`, [code]);
    if (dup.rows[0]) throw conflict(`The code “${code}” is taken`);
    const ins = await query<{ id: string }>(
      `INSERT INTO cost_center (code, name, client, description, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id::text AS id`,
      [code, name, clean(input.client, 200), clean(input.description, 1000), actor.id],
    );
    await logAdminEvent({ actorId: actor.id, entity: 'cost_center', entityId: ins.rows[0].id, action: 'cost_center_added', after: { name: `${code} · ${name}` } });
  }
  return budgetsView(actor);
}

export async function saveBudget(costCenterId: string, year: number, amount: number | null, actor: ActingPrincipal): Promise<BudgetsResponse> {
  requirePerm(actor, PURCHASING_PERM.budgets, 'edit', 'You cannot edit budgets');
  if (!UUID_RE.test(costCenterId)) throw notFound('That cost center does not exist');
  const cc = await query<{ code: string }>(`SELECT code FROM cost_center WHERE id = $1`, [costCenterId]);
  if (!cc.rows[0]) throw notFound('That cost center does not exist');
  if (amount === null) await query(`DELETE FROM budget WHERE cost_center_id = $1 AND year = $2`, [costCenterId, year]);
  else {
    if (!(Number.isFinite(amount) && amount >= 0)) throw badRequest('The budget must be a positive amount', { field: 'amount' });
    await query(
      `INSERT INTO budget (cost_center_id, year, amount) VALUES ($1, $2, $3) ON CONFLICT (cost_center_id, year) DO UPDATE SET amount = EXCLUDED.amount`,
      [costCenterId, year, round2(amount)],
    );
  }
  await logAdminEvent({ actorId: actor.id, entity: 'cost_center', entityId: costCenterId, action: 'budget_set', after: { name: `${cc.rows[0].code} · ${year}`, amount } });
  return budgetsView(actor, year);
}

export async function saveAfe(id: string | null, input: { afe_number?: string; title?: string; cost_center_id?: string | null; amount?: number; status?: 'open' | 'closed'; valid_from?: string | null; valid_to?: string | null; note?: string | null }, actor: ActingPrincipal): Promise<BudgetsResponse> {
  requirePerm(actor, PURCHASING_PERM.budgets, 'edit', 'You cannot edit AFEs');
  if (input.amount !== undefined && !(Number.isFinite(input.amount) && input.amount >= 0)) throw badRequest('The amount must be positive', { field: 'amount' });
  const from = input.valid_from !== undefined ? day(input.valid_from, 'The first day') : undefined;
  const to = input.valid_to !== undefined ? day(input.valid_to, 'The last day') : undefined;
  if (from && to && to < from) throw badRequest('The last day is before the first', { field: 'valid_to' });
  if (id) {
    if (!UUID_RE.test(id)) throw notFound('That AFE does not exist');
    const res = await query(
      `UPDATE afe SET title = COALESCE($2, title), amount = COALESCE($3, amount), status = COALESCE($4, status),
              cost_center_id = CASE WHEN $5 THEN $6::uuid ELSE cost_center_id END,
              valid_from = CASE WHEN $7 THEN $8::date ELSE valid_from END, valid_to = CASE WHEN $9 THEN $10::date ELSE valid_to END,
              note = CASE WHEN $11 THEN $12 ELSE note END
        WHERE id = $1 RETURNING id`,
      [id, clean(input.title, 200), input.amount ?? null, input.status ?? null, input.cost_center_id !== undefined, uuid(input.cost_center_id), from !== undefined, from ?? null, to !== undefined, to ?? null, input.note !== undefined, input.note !== undefined ? clean(input.note, 1000) : null],
    );
    if (!res.rows[0]) throw notFound('That AFE does not exist');
    await logAdminEvent({ actorId: actor.id, entity: 'afe', entityId: id, action: 'afe_updated', after: { name: input.title ?? 'AFE', ...input } });
  } else {
    const number = clean(input.afe_number, 40);
    const title = clean(input.title, 200);
    if (!number || !title) throw badRequest('An AFE needs a number and a title', { field: !number ? 'afe_number' : 'title' });
    if (input.amount === undefined) throw badRequest('Give the amount authorized', { field: 'amount' });
    const dup = await query(`SELECT 1 FROM afe WHERE lower(afe_number) = lower($1)`, [number]);
    if (dup.rows[0]) throw conflict(`The number “${number}” is taken`);
    const ins = await query<{ id: string }>(
      `INSERT INTO afe (afe_number, title, cost_center_id, amount, valid_from, valid_to, note, created_by)
       VALUES ($1, $2, (SELECT id FROM cost_center WHERE id = $3::uuid), $4, $5::date, $6::date, $7, $8) RETURNING id::text AS id`,
      [number, title, uuid(input.cost_center_id), round2(input.amount), from ?? null, to ?? null, clean(input.note, 1000), actor.id],
    );
    await logAdminEvent({ actorId: actor.id, entity: 'afe', entityId: ins.rows[0].id, action: 'afe_added', after: { name: `${number} · ${title}`, amount: input.amount } });
  }
  return budgetsView(actor);
}

/** File a work order under a cost center and / or an AFE. */
export async function setWoFiling(taskId: string, input: { cost_center_id?: string | null; afe_id?: string | null }, actor: ActingPrincipal): Promise<WoPurchasing> {
  requirePerm(actor, 'work_orders', 'edit', 'You cannot edit work orders');
  requirePerm(actor, PURCHASING_PERM.budgets, 'view', 'You cannot file work orders under cost centers');
  const before = await query<{ cc: string | null; afe: string | null }>(
    `SELECT (SELECT code FROM cost_center c WHERE c.id = t.cost_center_id) AS cc, (SELECT afe_number FROM afe a WHERE a.id = t.afe_id) AS afe FROM task t WHERE t.id = $1`,
    [taskId],
  );
  await query(
    `UPDATE task SET cost_center_id = CASE WHEN $2 THEN (SELECT id FROM cost_center WHERE id = $3::uuid) ELSE cost_center_id END,
                     afe_id = CASE WHEN $4 THEN (SELECT id FROM afe WHERE id = $5::uuid) ELSE afe_id END
      WHERE id = $1`,
    [taskId, input.cost_center_id !== undefined, uuid(input.cost_center_id), input.afe_id !== undefined, uuid(input.afe_id)],
  );
  const after = await query<{ cc: string | null; afe: string | null }>(
    `SELECT (SELECT code FROM cost_center c WHERE c.id = t.cost_center_id) AS cc, (SELECT afe_number FROM afe a WHERE a.id = t.afe_id) AS afe FROM task t WHERE t.id = $1`,
    [taskId],
  );
  const changes = [
    before.rows[0]?.cc !== after.rows[0]?.cc ? { field: 'Cost center', before: before.rows[0]?.cc ?? null, after: after.rows[0]?.cc ?? null } : null,
    before.rows[0]?.afe !== after.rows[0]?.afe ? { field: 'AFE', before: before.rows[0]?.afe ?? null, after: after.rows[0]?.afe ?? null } : null,
  ].filter((x): x is { field: string; before: string | null; after: string | null } => x !== null);
  if (changes.length) await logTaskChanges({ query: (sql, params) => query(sql, params) }, actor.id, taskId, changes);
  return woPurchasing(taskId, actor);
}

// ═══ Purchase requests ═══════════════════════════════════════════════════════

type PrRow = {
  id: string; pr_number: string; task_id: string | null; wo_number: string | null; wo_ext_name: string | null; title: string; reason: string | null; needed_by: string | null;
  vendor_id: string | null; vendor_name: string | null; v_name: string | null; cc_id: string | null; cc_code: string | null; cc_name: string | null;
  status: PrStatus; requested_by: string | null; submitted_at: Date | null; decided_by: string | null; decided_at: Date | null; decision_note: string | null; created_at: Date;
};

const PR_SELECT = `
  SELECT r.id::text AS id, r.pr_number, r.task_id::text AS task_id, t.wo_number, t.ext_name AS wo_ext_name, r.title, r.reason, to_char(r.needed_by, 'YYYY-MM-DD') AS needed_by,
         r.vendor_id::text AS vendor_id, r.vendor_name, v.name AS v_name, c.id::text AS cc_id, c.code AS cc_code, c.name AS cc_name,
         r.status, r.requested_by::text AS requested_by, r.submitted_at, r.decided_by::text AS decided_by, r.decided_at, r.decision_note, r.created_at
    FROM purchase_request r
    LEFT JOIN task t ON t.id = r.task_id
    LEFT JOIN vendor v ON v.id = r.vendor_id
    LEFT JOIN cost_center c ON c.id = r.cost_center_id`;

/** `viewer` (0115) adds each request's approval band and whether the viewer
    may approve inside it, read once for the whole page. */
async function hydrateRequests(rows: PrRow[], viewer?: ActingPrincipal): Promise<PurchaseRequest[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [lines, orders, rfqs, people, tiers] = await Promise.all([
    query<{ id: string; request_id: string; description: string; qty: string; unit: string; est_unit_cost: string | null }>(
      `SELECT id::text AS id, request_id::text AS request_id, description, qty, unit, est_unit_cost FROM purchase_request_line WHERE request_id = ANY($1::uuid[]) ORDER BY position`,
      [ids],
    ),
    query<{ id: string; po_number: string; request_id: string }>(`SELECT id::text AS id, po_number, request_id::text AS request_id FROM purchase_order WHERE request_id = ANY($1::uuid[]) AND status <> 'cancelled'`, [ids]),
    query<{ id: string; rfq_number: string; request_id: string }>(`SELECT id::text AS id, rfq_number, request_id::text AS request_id FROM rfq WHERE request_id = ANY($1::uuid[]) AND status <> 'cancelled'`, [ids]),
    peopleByIds(rows.flatMap((r) => [r.requested_by, r.decided_by])),
    viewer ? listApprovalTiers() : Promise.resolve(null),
  ]);
  return rows.map((r) => {
    const mine: PurchaseLine[] = lines.rows.filter((l) => l.request_id === r.id).map((l) => ({ id: l.id, description: l.description, qty: Number(l.qty), unit: l.unit, unit_cost: numOrNull(l.est_unit_cost) }));
    const name = r.v_name ?? r.vendor_name;
    const estimate = round2(mine.reduce((s, l) => s + purchaseLineAmount(l.qty, l.unit_cost), 0));
    return {
      id: r.id,
      pr_number: r.pr_number,
      task: r.task_id && r.wo_number ? { id: r.task_id, wo_number: r.wo_number, ext_name: r.wo_ext_name } : null,
      title: r.title,
      reason: r.reason,
      needed_by: r.needed_by,
      vendor: name ? { id: r.vendor_id, name } : null,
      cost_center: r.cc_id ? { id: r.cc_id, code: r.cc_code!, name: r.cc_name! } : null,
      status: r.status,
      lines: mine,
      estimate,
      requested_by: r.requested_by ? (people.get(r.requested_by) ?? null) : null,
      submitted_at: iso(r.submitted_at),
      decided_by: r.decided_by ? (people.get(r.decided_by) ?? null) : null,
      decided_at: iso(r.decided_at),
      decision_note: r.decision_note,
      created_at: r.created_at.toISOString(),
      orders: orders.rows.filter((o) => o.request_id === r.id).map((o) => ({ id: o.id, po_number: o.po_number })),
      rfqs: rfqs.rows.filter((o) => o.request_id === r.id).map((o) => ({ id: o.id, rfq_number: o.rfq_number })),
      tier: tiers && viewer ? tierSummary(tiers, 'purchase_request', estimate, viewer) : null,
    };
  });
}

const countBy = <T extends { status: string }>(rows: T[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const r of rows) out[r.status] = (out[r.status] ?? 0) + 1;
  return out;
};

export async function listRequests(actor: ActingPrincipal, opts: { status?: string; search?: string }): Promise<PurchasingList<PurchaseRequest>> {
  requirePerm(actor, PURCHASING_PERM.requests, 'view', 'You cannot open purchase requests');
  const p = new Params();
  const where: string[] = [];
  const scope = scopeOr(actor, p, 'r.task_id');
  if (scope) where.push(scope);
  if (opts.search?.trim()) {
    const h = p.add(`%${opts.search.trim().toLowerCase()}%`);
    where.push(`(lower(r.pr_number) LIKE ${h} OR lower(r.title) LIKE ${h} OR lower(COALESCE(t.wo_number, '')) LIKE ${h} OR lower(COALESCE(v.name, r.vendor_name, '')) LIKE ${h})`);
  }
  const res = await query<PrRow>(`${PR_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.created_at DESC LIMIT 500`, p.values);
  const all = await hydrateRequests(res.rows, actor);
  return { items: opts.status ? all.filter((r) => r.status === opts.status) : all, counts: countBy(all) };
}

async function loadRequest(id: string, actor: ActingPrincipal): Promise<PurchaseRequest> {
  if (!UUID_RE.test(id)) throw notFound('That purchase request does not exist');
  const p = new Params();
  const hole = p.add(id);
  const scope = scopeOr(actor, p, 'r.task_id');
  const res = await query<PrRow>(`${PR_SELECT} WHERE r.id = ${hole}${scope ? ` AND ${scope}` : ''}`, p.values);
  if (!res.rows[0]) throw notFound('That purchase request does not exist');
  return (await hydrateRequests(res.rows, actor))[0];
}

async function vendorRef(q: Queryable, vendorId: string | null | undefined, vendorName: string | null | undefined): Promise<{ id: string | null; name: string | null }> {
  const id = uuid(vendorId);
  if (id) {
    const v = await q.query<{ name: string }>(`SELECT name FROM vendor WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!v.rows[0]) throw badRequest('That vendor does not exist', { field: 'vendor_id' });
    return { id, name: v.rows[0].name };
  }
  // 0083 (#21): a vendor is a record, never a typed name — pick one from the
  // vendor list (or add it under Vendors first).
  if (clean(vendorName, 200)) {
    throw conflict('Pick the vendor from the vendor list — a typed name is not a vendor on file', {
      code: VENDOR_REQUIRED_CODE,
      field: 'vendor_id',
    });
  }
  return { id: null, name: null };
}

/** The lines of a request, rewritten in full. Runs on the caller's transaction,
 *  so the DELETE and the INSERTs land together with the request's own row. */
async function writeRequestLines(q: Queryable, requestId: string, lines: ReturnType<typeof cleanLines>): Promise<void> {
  await q.query(`DELETE FROM purchase_request_line WHERE request_id = $1`, [requestId]);
  let pos = 0;
  for (const l of lines) {
    await q.query(`INSERT INTO purchase_request_line (request_id, position, description, qty, unit, est_unit_cost) VALUES ($1, $2, $3, $4, $5, $6)`, [requestId, pos++, l.description, l.qty, l.unit, l.unit_cost]);
  }
}

export async function saveRequest(id: string | null, input: PurchaseRequestInput, actor: ActingPrincipal): Promise<PurchaseRequest> {
  requirePerm(actor, PURCHASING_PERM.requests, id ? 'edit' : 'create', 'You cannot change purchase requests');
  const before = id ? await loadRequest(id, actor) : null;
  if (before && before.status !== 'draft' && before.status !== 'rejected') throw conflict('Only a draft or a rejected request can be changed');
  const title = input.title !== undefined ? (clean(input.title, 200) ?? '') : (before?.title ?? '');
  if (!title) throw badRequest('Say what is being bought', { field: 'title' });
  const taskId = input.task_ref !== undefined ? await taskOf(input.task_ref, actor) : (before?.task?.id ?? null);
  assertLinkedForEntity(actor, taskId);
  const vendor = input.vendor_id !== undefined || input.vendor_name !== undefined ? await vendorRef({ query }, input.vendor_id, input.vendor_name) : { id: before?.vendor?.id ?? null, name: before?.vendor?.name ?? null };
  const neededBy = input.needed_by !== undefined ? day(input.needed_by, 'The date it is needed by') : (before?.needed_by ?? null);
  // 2026-11-09: today or later; a date already on the request may stay.
  if (neededBy !== (before?.needed_by ?? null) && neededByInPast(neededBy, businessDay())) {
    throw badRequest(NEEDED_BY_PAST_MESSAGE, { field: 'needed_by' });
  }
  const cc = input.cost_center_id !== undefined ? uuid(input.cost_center_id) : (before?.cost_center?.id ?? null);
  const reason = input.reason !== undefined ? clean(input.reason) : (before?.reason ?? null);
  const lines = input.lines !== undefined ? cleanLines(input.lines) : null;
  // The request's row and its lines commit together; the audit row and the
  // read-back follow on the pool once they are committed.
  const saved = await withTransaction(async (tx) => {
    let rowId = id;
    let prNumber: string | null = null;
    if (id) {
      // Only while it is still a draft or rejected, in the statement: a
      // request submitted, decided or cancelled since it was read above
      // matches no row, and the save is refused instead of rewriting it.
      const kept = await tx.query(
        `UPDATE purchase_request SET task_id = $2, title = $3, reason = $4, needed_by = $5::date, vendor_id = $6, vendor_name = $7,
                cost_center_id = (SELECT c.id FROM cost_center c WHERE c.id = $8::uuid), updated_at = now()
          WHERE id = $1 AND status IN ('draft', 'rejected') RETURNING id`,
        [id, taskId, title, reason, neededBy, vendor.id, vendor.name, cc],
      );
      if (!kept.rows[0]) throw conflict('Only a draft or a rejected request can be changed');
    } else {
      const ins = await tx.query<{ id: string; pr_number: string }>(
        `INSERT INTO purchase_request (task_id, title, reason, needed_by, vendor_id, vendor_name, cost_center_id, requested_by)
         VALUES ($1, $2, $3, $4::date, $5, $6, (SELECT c.id FROM cost_center c WHERE c.id = $7::uuid), $8) RETURNING id::text AS id, pr_number`,
        [taskId, title, reason, neededBy, vendor.id, vendor.name, cc, actor.id],
      );
      rowId = ins.rows[0].id;
      prNumber = ins.rows[0].pr_number;
    }
    if (lines !== null) await writeRequestLines(tx, rowId!, lines);
    return { rowId: rowId!, pr_number: prNumber };
  });
  if (saved.pr_number) await logWo(taskId, actor, 'Purchase request', `${saved.pr_number} raised: ${title}`);
  const after = await loadRequest(saved.rowId, actor);
  await logDoc(actor, 'purchase_request', after.id, before ? 'purchase_request_updated' : 'purchase_request_created', before ? requestSnapshot(before) : null, requestSnapshot(after));
  return after;
}

export async function actOnRequest(id: string, action: PrAction, note: string | null, actor: ActingPrincipal): Promise<PurchaseRequest> {
  const cur = await loadRequest(id, actor);
  const link = '/purchasing?tab=requests';
  let selfApproved = false;
  let autoApproved = false;
  // Every move is ONE conditional statement on the status the request was
  // read in: a move another save committed since (a cancel under an approve,
  // an order under a cancel) matches no row and is refused (409), never
  // written over. `extra` numbers the columns it sets from $4.
  const set = async (status: PrStatus, refused: string, extra = '', params: unknown[] = []) => {
    const done = await query(`UPDATE purchase_request SET status = $2, updated_at = now()${extra} WHERE id = $1 AND status = $3 RETURNING id`, [id, status, cur.status, ...params]);
    if (!done.rows[0]) throw conflict(refused);
  };
  if (action === 'submit') {
    requirePerm(actor, PURCHASING_PERM.requests, 'create', 'You cannot submit purchase requests');
    if (cur.status !== 'draft' && cur.status !== 'rejected') throw conflict('Only a draft can be submitted');
    const problem = purchaseRequestProblem(cur.title, cur.lines);
    if (problem) throw badRequest(problem);
    // 0115 (Elise, 2026-11-02): under $500, every item priced, needs no
    // approval — Submit approves it on the spot, signed by nobody.
    if (purchaseRequestNeedsNoApproval(cur.lines)) {
      autoApproved = true;
      await set('approved', 'Only a draft can be submitted', ', submitted_at = now(), requested_by = COALESCE(requested_by, $4), decided_by = NULL, decided_at = now(), decision_note = $5', [actor.id, `Under $${APPROVAL_NOT_NEEDED_UNDER} — approved as submitted`]);
    } else {
      await set('submitted', 'Only a draft can be submitted', ', submitted_at = now(), requested_by = COALESCE(requested_by, $4), decided_by = NULL, decided_at = NULL, decision_note = NULL', [actor.id]);
      const assigned = cur.task ? await assignedApproversOf(cur.task.id, 'purchases') : [];
      await notify([...new Set([...(await holders(PURCHASING_PERM.requests, 'approve')), ...assigned.map((p) => p.id)])], { kind: 'purchasing', title: `${cur.pr_number} needs approval`, body: `${cur.title} — about $${cur.estimate.toFixed(2)}${cur.task ? ` · ${cur.task.wo_number}` : ''}.`, link, taskId: cur.task?.id ?? null, actorId: actor.id });
    }
    await logWo(cur.task?.id ?? null, actor, 'Purchase request', autoApproved ? `${cur.pr_number} submitted and approved (under ${APPROVAL_NOT_NEEDED_UNDER})` : `${cur.pr_number} submitted for approval`);
  } else if (action === 'approve' || action === 'reject') {
    actor = await approverOnJob(actor, cur.task?.id, 'purchases', cur.requested_by?.id ?? null);
    requirePerm(actor, PURCHASING_PERM.requests, 'approve', 'Deciding a purchase request is a manager’s job');
    if (cur.status !== 'submitted') throw conflict('This request is not waiting for a decision');
    const reason = clean(note, 500);
    if (action === 'reject' && !reason) throw badRequest('Say why the request is rejected', { field: 'note' });
    // D2: the requester does not approve their own request.
    if (action === 'approve') {
      const verdict = selfApprovalVerdict(cur.requested_by?.id ?? null, actor.id, actor.isSuperAdmin);
      if (verdict === 'blocked') throw forbidden(selfApprovalMessage(cur.pr_number), { code: SELF_APPROVAL_CODE });
      selfApproved = verdict === 'self_approved';
      // 0115: the amount band decides who may say yes (403 APPROVAL_TIER).
      await assertTierAllows('purchase_request', cur.estimate, actor, 'Approving a purchase request');
    } else {
      // 2026-11-09 (Elise): declining follows the same bands as approving.
      await assertTierAllows('purchase_request', cur.estimate, actor, 'Rejecting a purchase request');
    }
    await set(action === 'approve' ? 'approved' : 'rejected', 'This request is not waiting for a decision', ', decided_by = $4, decided_at = now(), decision_note = $5', [actor.id, reason]);
    await logWo(cur.task?.id ?? null, actor, 'Purchase request', `${cur.pr_number} ${action === 'approve' ? `approved${selfApproved ? ' (self-approved by a super admin)' : ''}` : `rejected: ${reason}`}`);
    await notify([cur.requested_by?.id], { kind: 'purchasing', title: `${cur.pr_number} was ${action === 'approve' ? 'approved' : 'rejected'}`, body: action === 'approve' ? cur.title : `${cur.title}: ${reason}`, link, actorId: actor.id });
  } else if (action === 'cancel') {
    requirePerm(actor, PURCHASING_PERM.requests, 'edit', 'You cannot cancel purchase requests');
    if (cur.status === 'ordered' || cur.status === 'cancelled') throw conflict(cur.status === 'ordered' ? 'It was already ordered: cancel the purchase order instead' : 'It is already cancelled');
    await set('cancelled', 'The request moved on since it was opened: reload it');
    await logWo(cur.task?.id ?? null, actor, 'Purchase request', `${cur.pr_number} cancelled`);
  } else {
    requirePerm(actor, PURCHASING_PERM.requests, 'edit', 'You cannot change purchase requests');
    if (cur.status !== 'rejected' && cur.status !== 'cancelled') throw conflict('Only a rejected or a cancelled request can go back to draft');
    await set('draft', 'Only a rejected or a cancelled request can go back to draft');
    await logWo(cur.task?.id ?? null, actor, 'Purchase request', `${cur.pr_number} back to draft`);
  }
  // The request's own row for every move above (each threw before here if
  // its conditional statement matched nothing).
  const after = await loadRequest(id, actor);
  const verb = autoApproved ? 'approved' : action === 'submit' ? 'submitted' : action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : action === 'cancel' ? 'cancelled' : 'returned_to_draft';
  await logDoc(actor, 'purchase_request', id, `purchase_request_${verb}`, requestSnapshot(cur), { ...requestSnapshot(after), ...(selfApproved ? { self_approved: true } : {}), ...(autoApproved ? { auto_approved: true } : {}) });
  return after;
}

// ═══ Requests for quotation and vendor quotes ════════════════════════════════

type RfqRow = {
  id: string; rfq_number: string; task_id: string | null; wo_number: string | null; request_id: string | null; pr_number: string | null;
  title: string; description: string | null; due_on: string | null; status: RfqStatus; created_by: string | null; created_at: Date; sent_at: Date | null;
};

const RFQ_SELECT = `
  SELECT q.id::text AS id, q.rfq_number, q.task_id::text AS task_id, t.wo_number, q.request_id::text AS request_id, r.pr_number,
         q.title, q.description, to_char(q.due_on, 'YYYY-MM-DD') AS due_on, q.status, q.created_by::text AS created_by, q.created_at, q.sent_at
    FROM rfq q LEFT JOIN task t ON t.id = q.task_id LEFT JOIN purchase_request r ON r.id = q.request_id`;

async function hydrateRfqs(rows: RfqRow[]): Promise<Rfq[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [lines, vendors, quotes, prices, orders, people] = await Promise.all([
    query<{ id: string; rfq_id: string; description: string; qty: string; unit: string }>(`SELECT id::text AS id, rfq_id::text AS rfq_id, description, qty, unit FROM rfq_line WHERE rfq_id = ANY($1::uuid[]) ORDER BY position`, [ids]),
    query<{ rfq_id: string; id: string; name: string }>(
      `SELECT rv.rfq_id::text AS rfq_id, v.id::text AS id, v.name FROM rfq_vendor rv JOIN vendor v ON v.id = rv.vendor_id WHERE rv.rfq_id = ANY($1::uuid[]) ORDER BY lower(v.name)`,
      [ids],
    ),
    query<{ id: string; rfq_id: string; vendor_id: string; vendor_name: string; quote_ref: string | null; total: string; lead_days: number | null; valid_until: string | null; note: string | null; status: VendorQuote['status']; received_on: string }>(
      `SELECT vq.id::text AS id, vq.rfq_id::text AS rfq_id, v.id::text AS vendor_id, v.name AS vendor_name, vq.quote_ref, vq.total, vq.lead_days,
              to_char(vq.valid_until, 'YYYY-MM-DD') AS valid_until, vq.note, vq.status, to_char(vq.received_on, 'YYYY-MM-DD') AS received_on
         FROM vendor_quote vq JOIN vendor v ON v.id = vq.vendor_id WHERE vq.rfq_id = ANY($1::uuid[]) ORDER BY vq.total`,
      [ids],
    ),
    query<{ quote_id: string; rfq_line_id: string; unit_price: string }>(
      `SELECT ql.quote_id::text AS quote_id, ql.rfq_line_id::text AS rfq_line_id, ql.unit_price FROM vendor_quote_line ql JOIN vendor_quote vq ON vq.id = ql.quote_id WHERE vq.rfq_id = ANY($1::uuid[])`,
      [ids],
    ),
    query<{ id: string; po_number: string; rfq_id: string }>(`SELECT id::text AS id, po_number, rfq_id::text AS rfq_id FROM purchase_order WHERE rfq_id = ANY($1::uuid[]) AND status <> 'cancelled' ORDER BY created_at`, [ids]),
    peopleByIds(rows.map((r) => r.created_by)),
  ]);
  return rows.map((r) => {
    const myQuotes: VendorQuote[] = quotes.rows.filter((q) => q.rfq_id === r.id).map((q) => ({
      id: q.id,
      vendor: { id: q.vendor_id, name: q.vendor_name },
      quote_ref: q.quote_ref,
      total: Number(q.total),
      lead_days: q.lead_days,
      valid_until: q.valid_until,
      note: q.note,
      status: q.status,
      received_on: q.received_on,
      prices: Object.fromEntries(prices.rows.filter((p) => p.quote_id === q.id).map((p) => [p.rfq_line_id, Number(p.unit_price)])),
    }));
    const quoted = new Set(myQuotes.map((q) => q.vendor.id));
    const order = orders.rows.find((o) => o.rfq_id === r.id);
    return {
      id: r.id,
      rfq_number: r.rfq_number,
      task: r.task_id && r.wo_number ? { id: r.task_id, wo_number: r.wo_number } : null,
      request: r.request_id && r.pr_number ? { id: r.request_id, pr_number: r.pr_number } : null,
      title: r.title,
      description: r.description,
      due_on: r.due_on,
      status: r.status,
      lines: lines.rows.filter((l) => l.rfq_id === r.id).map((l) => ({ id: l.id, description: l.description, qty: Number(l.qty), unit: l.unit, unit_cost: null })),
      vendors: vendors.rows.filter((v) => v.rfq_id === r.id).map((v) => ({ id: v.id, name: v.name, quoted: quoted.has(v.id) })),
      quotes: myQuotes,
      created_by: r.created_by ? (people.get(r.created_by) ?? null) : null,
      created_at: r.created_at.toISOString(),
      sent_at: iso(r.sent_at),
      order: order ? { id: order.id, po_number: order.po_number } : null,
    };
  });
}

export async function listRfqs(actor: ActingPrincipal, opts: { status?: string; search?: string }): Promise<PurchasingList<Rfq>> {
  requirePerm(actor, PURCHASING_PERM.rfqs, 'view', 'You cannot open requests for quotation');
  const p = new Params();
  const where: string[] = [];
  const scope = scopeOr(actor, p, 'q.task_id');
  if (scope) where.push(scope);
  if (opts.search?.trim()) {
    const h = p.add(`%${opts.search.trim().toLowerCase()}%`);
    where.push(`(lower(q.rfq_number) LIKE ${h} OR lower(q.title) LIKE ${h} OR lower(COALESCE(t.wo_number, '')) LIKE ${h})`);
  }
  const res = await query<RfqRow>(`${RFQ_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY q.created_at DESC LIMIT 300`, p.values);
  const all = await hydrateRfqs(res.rows);
  return { items: opts.status ? all.filter((r) => r.status === opts.status) : all, counts: countBy(all) };
}

async function loadRfq(id: string, actor: ActingPrincipal): Promise<Rfq> {
  if (!UUID_RE.test(id)) throw notFound('That request for quotation does not exist');
  const p = new Params();
  const hole = p.add(id);
  const scope = scopeOr(actor, p, 'q.task_id');
  const res = await query<RfqRow>(`${RFQ_SELECT} WHERE q.id = ${hole}${scope ? ` AND ${scope}` : ''}`, p.values);
  if (!res.rows[0]) throw notFound('That request for quotation does not exist');
  return (await hydrateRfqs(res.rows))[0];
}

export async function saveRfq(id: string | null, input: RfqInput, actor: ActingPrincipal): Promise<Rfq> {
  requirePerm(actor, PURCHASING_PERM.rfqs, id ? 'edit' : 'create', 'You cannot change requests for quotation');
  const before = id ? await loadRfq(id, actor) : null;
  if (before && (before.status === 'awarded' || before.status === 'cancelled')) throw conflict('An awarded or cancelled request for quotation cannot be changed');
  // Raised from a purchase request: it starts with that request's work order,
  // title and lines, unless the caller says otherwise.
  let from: PurchaseRequest | null = null;
  if (!id && input.request_id) from = await loadRequest(input.request_id, actor);
  const title = input.title !== undefined ? (clean(input.title, 200) ?? '') : (before?.title ?? from?.title ?? '');
  if (!title) throw badRequest('Give the request for quotation a title', { field: 'title' });
  const taskId = input.task_ref !== undefined ? await taskOf(input.task_ref, actor) : (before?.task?.id ?? from?.task?.id ?? null);
  assertLinkedForEntity(actor, taskId);
  const due = input.due_on !== undefined ? day(input.due_on, 'The due date') : (before?.due_on ?? null);
  const description = input.description !== undefined ? clean(input.description) : (before?.description ?? from?.reason ?? null);
  const lines = input.lines !== undefined ? cleanLines(input.lines) : !id && from ? from.lines.map((l) => ({ description: l.description, qty: l.qty, unit: l.unit, unit_cost: null })) : null;
  const vendorIds = input.vendor_ids !== undefined ? [...new Set(input.vendor_ids.filter((v) => UUID_RE.test(v)))].slice(0, 30) : null;
  // The RFQ's row, its lines and its vendors commit together. An existing
  // request is locked first and its status read again under the lock, so an
  // award or a cancellation committed since the read above is never written
  // over; the audit row and the read-back follow on the pool once committed.
  const saved = await withTransaction(async (tx) => {
    let rowId = id;
    let rfqNumber: string | null = null;
    if (id) {
      const fresh = await tx.query<{ status: string }>(`SELECT status FROM rfq WHERE id = $1 FOR UPDATE`, [id]);
      if (!fresh.rows[0]) throw notFound('That request for quotation does not exist');
      if (fresh.rows[0].status === 'awarded' || fresh.rows[0].status === 'cancelled') throw conflict('An awarded or cancelled request for quotation cannot be changed');
      await tx.query(`UPDATE rfq SET task_id = $2, title = $3, description = $4, due_on = $5::date, updated_at = now() WHERE id = $1`, [id, taskId, title, description, due]);
    } else {
      const ins = await tx.query<{ id: string; rfq_number: string }>(
        `INSERT INTO rfq (task_id, request_id, title, description, due_on, created_by) VALUES ($1, $2, $3, $4, $5::date, $6) RETURNING id::text AS id, rfq_number`,
        [taskId, from?.id ?? null, title, description, due, actor.id],
      );
      rowId = ins.rows[0].id;
      rfqNumber = ins.rows[0].rfq_number;
    }
    if (lines !== null) {
      // A line that vendors already priced keeps its id (and so its prices)
      // when its wording is unchanged; the rest are replaced. The lines on
      // file are read under the lock, not from the read above.
      const existing: { id: string; description: string }[] = id ? (await tx.query<{ id: string; description: string }>(`SELECT id::text AS id, description FROM rfq_line WHERE rfq_id = $1 ORDER BY position`, [id])).rows : [];
      const keep = new Set<string>();
      let pos = 0;
      for (const l of lines) {
        const same = existing.find((e) => !keep.has(e.id) && e.description === l.description);
        if (same) {
          keep.add(same.id);
          await tx.query(`UPDATE rfq_line SET position = $2, qty = $3, unit = $4 WHERE id = $1`, [same.id, pos++, l.qty, l.unit]);
        } else {
          await tx.query(`INSERT INTO rfq_line (rfq_id, position, description, qty, unit) VALUES ($1, $2, $3, $4, $5)`, [rowId, pos++, l.description, l.qty, l.unit]);
        }
      }
      const drop = existing.filter((e) => !keep.has(e.id)).map((e) => e.id);
      if (drop.length) await tx.query(`DELETE FROM rfq_line WHERE id = ANY($1::uuid[])`, [drop]);
    }
    if (vendorIds !== null) {
      await tx.query(`DELETE FROM rfq_vendor WHERE rfq_id = $1 AND NOT (vendor_id = ANY($2::uuid[])) AND vendor_id NOT IN (SELECT vendor_id FROM vendor_quote WHERE rfq_id = $1)`, [rowId, vendorIds]);
      if (vendorIds.length) {
        await tx.query(
          `INSERT INTO rfq_vendor (rfq_id, vendor_id) SELECT $1, v.id FROM vendor v WHERE v.id = ANY($2::uuid[]) AND v.deleted_at IS NULL AND NOT v.blacklisted ON CONFLICT DO NOTHING`,
          [rowId, vendorIds],
        );
      }
    }
    return { rowId: rowId!, rfq_number: rfqNumber };
  });
  if (saved.rfq_number) await logWo(taskId, actor, 'Request for quotation', `${saved.rfq_number} raised: ${title}`);
  const after = await loadRfq(saved.rowId, actor);
  await logDoc(actor, 'rfq', after.id, before ? 'rfq_updated' : 'rfq_created', before ? rfqSnapshot(before) : null, rfqSnapshot(after));
  return after;
}

export async function actOnRfq(id: string, action: RfqAction, actor: ActingPrincipal): Promise<Rfq> {
  requirePerm(actor, PURCHASING_PERM.rfqs, 'edit', 'You cannot change requests for quotation');
  const cur = await loadRfq(id, actor);
  // Every move is ONE conditional statement that names the status it moves
  // from. A request another save moved since it was read above (cancelled
  // under a send, awarded under a close or a reopen) matches no row, and the
  // move is refused (409) instead of being written over it.
  if (action === 'send') {
    if (cur.status !== 'draft') throw conflict('Only a draft can be marked as sent');
    if (cur.lines.length === 0) throw badRequest('List what is to be quoted first.');
    if (cur.vendors.length === 0) throw badRequest('Pick at least one vendor to ask.');
    const done = await query(`UPDATE rfq SET status = 'sent', sent_at = now(), updated_at = now() WHERE id = $1 AND status = 'draft' RETURNING id`, [id]);
    if (!done.rows[0]) throw conflict('Only a draft can be marked as sent');
    await logWo(cur.task?.id ?? null, actor, 'Request for quotation', `${cur.rfq_number} out to ${cur.vendors.length} ${cur.vendors.length === 1 ? 'vendor' : 'vendors'}`);
  } else if (action === 'close') {
    if (cur.status !== 'sent') throw conflict('Only a request that is out to vendors can be closed');
    const done = await query(`UPDATE rfq SET status = 'closed', updated_at = now() WHERE id = $1 AND status = 'sent' RETURNING id`, [id]);
    if (!done.rows[0]) throw conflict('Only a request that is out to vendors can be closed');
    await logWo(cur.task?.id ?? null, actor, 'Request for quotation', `${cur.rfq_number} closed`);
  } else if (action === 'reopen') {
    if (cur.status !== 'closed' && cur.status !== 'cancelled') throw conflict('Only a closed or cancelled request can be reopened');
    // Back to where it was (sent if it ever went out, else draft), and only
    // from the status it was read in: a reopen racing an award never writes
    // 'sent' over 'awarded'.
    const done = await query(`UPDATE rfq SET status = $2, updated_at = now() WHERE id = $1 AND status = $3 RETURNING id`, [id, cur.sent_at ? 'sent' : 'draft', cur.status]);
    if (!done.rows[0]) throw conflict('Only a closed or cancelled request can be reopened');
    await logWo(cur.task?.id ?? null, actor, 'Request for quotation', `${cur.rfq_number} reopened${cur.sent_at ? ', out to vendors again' : ' as a draft'}`);
  } else {
    if (cur.status === 'awarded') throw conflict('It was awarded: cancel the purchase order instead');
    // One conditional statement: an award committed since the read above
    // leaves the row awarded, and the cancel is refused instead of undoing it.
    const done = await query(`UPDATE rfq SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status <> 'awarded' RETURNING id`, [id]);
    if (!done.rows[0]) throw conflict('It was awarded: cancel the purchase order instead');
    await logWo(cur.task?.id ?? null, actor, 'Request for quotation', `${cur.rfq_number} cancelled`);
  }
  const after = await loadRfq(id, actor);
  const verb = action === 'send' ? 'sent' : action === 'close' ? 'closed' : action === 'reopen' ? 'reopened' : 'cancelled';
  await logDoc(actor, 'rfq', id, `rfq_${verb}`, rfqSnapshot(cur), rfqSnapshot(after));
  return after;
}

export async function saveVendorQuote(rfqId: string, input: VendorQuoteInput, actor: ActingPrincipal): Promise<Rfq> {
  requirePerm(actor, PURCHASING_PERM.rfqs, 'edit', 'You cannot record vendor quotes');
  const cur = await loadRfq(rfqId, actor);
  if (cur.status === 'awarded' || cur.status === 'cancelled') throw conflict('This request for quotation is closed to quotes');
  if (!UUID_RE.test(input.vendor_id)) throw badRequest('Pick the vendor the quote is from', { field: 'vendor_id' });
  const v = await query<{ name: string }>(`SELECT name FROM vendor WHERE id = $1 AND deleted_at IS NULL`, [input.vendor_id]);
  if (!v.rows[0]) throw badRequest('That vendor does not exist', { field: 'vendor_id' });
  const validUntil = day(input.valid_until, 'The date the quote is valid until');
  const lead = input.lead_days === null || input.lead_days === undefined ? null : Math.max(0, Math.round(input.lead_days));
  // The RFQ row is locked first and its status read again under the lock, so
  // a quote never lands on a request that an award or a cancellation closed a
  // moment earlier, and the lines are priced as they stand under that lock.
  // The vendor's row, the quote and its prices commit together: a reader never
  // sees a quote whose lines are half rewritten.
  const total = await withTransaction(async (tx) => {
    const fresh = await tx.query<{ status: string }>(`SELECT status FROM rfq WHERE id = $1 FOR UPDATE`, [rfqId]);
    if (!fresh.rows[0]) throw notFound('That request for quotation does not exist');
    if (fresh.rows[0].status === 'awarded' || fresh.rows[0].status === 'cancelled') throw conflict('This request for quotation is closed to quotes');
    const onFile = await tx.query<{ id: string; qty: string }>(`SELECT id::text AS id, qty FROM rfq_line WHERE rfq_id = $1 ORDER BY position`, [rfqId]);
    const lines = onFile.rows.map((l) => ({ id: l.id, qty: Number(l.qty) }));
    const prices: Record<string, number> = {};
    for (const l of lines) {
      const price = input.prices?.[l.id];
      if (typeof price === 'number' && Number.isFinite(price) && price >= 0) prices[l.id] = round2(price);
    }
    const fromLines = quoteTotalFromLines(lines, prices);
    const quoted = fromLines ?? (typeof input.total === 'number' && Number.isFinite(input.total) && input.total >= 0 ? round2(input.total) : null);
    if (quoted === null) throw badRequest('Give a price for every line, or the total the vendor quoted.', { field: 'total' });
    await tx.query(`INSERT INTO rfq_vendor (rfq_id, vendor_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [rfqId, input.vendor_id]);
    const up = await tx.query<{ id: string }>(
      `INSERT INTO vendor_quote (rfq_id, vendor_id, quote_ref, total, lead_days, valid_until, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8)
       ON CONFLICT (rfq_id, vendor_id) DO UPDATE SET quote_ref = EXCLUDED.quote_ref, total = EXCLUDED.total, lead_days = EXCLUDED.lead_days,
              valid_until = EXCLUDED.valid_until, note = EXCLUDED.note
       RETURNING id::text AS id`,
      [rfqId, input.vendor_id, clean(input.quote_ref, 80), quoted, lead, validUntil, clean(input.note, 1000), actor.id],
    );
    await tx.query(`DELETE FROM vendor_quote_line WHERE quote_id = $1`, [up.rows[0].id]);
    for (const [lineId, price] of Object.entries(prices)) {
      await tx.query(`INSERT INTO vendor_quote_line (quote_id, rfq_line_id, unit_price) VALUES ($1, $2, $3)`, [up.rows[0].id, lineId, price]);
    }
    return quoted;
  });
  await logWo(cur.task?.id ?? null, actor, 'Request for quotation', `${cur.rfq_number}: ${v.rows[0].name} quoted $${total.toFixed(2)}`);
  // One quote per vendor per RFQ (the upsert's key), so the vendor finds it
  // on both sides; re-entering the same figures logs nothing.
  const after = await loadRfq(rfqId, actor);
  const was = cur.quotes.find((q) => q.vendor.id === input.vendor_id) ?? null;
  const now = after.quotes.find((q) => q.vendor.id === input.vendor_id) ?? null;
  if (now) {
    await logDoc(actor, 'rfq', rfqId, was ? 'rfq_quote_updated' : 'rfq_quote_recorded', was ? vendorQuoteSnapshot(cur.rfq_number, was) : null, vendorQuoteSnapshot(after.rfq_number, now), `vendor_quote:${now.id}`);
  }
  return after;
}

export async function deleteVendorQuote(rfqId: string, quoteId: string, actor: ActingPrincipal): Promise<Rfq> {
  requirePerm(actor, PURCHASING_PERM.rfqs, 'edit', 'You cannot change vendor quotes');
  const cur = await loadRfq(rfqId, actor);
  if (cur.status === 'awarded') throw conflict('This request for quotation is awarded');
  if (!UUID_RE.test(quoteId)) throw notFound('That quote does not exist');
  // Under the RFQ's row lock, with the status read again there: the winning
  // quote of an award in flight cannot be pulled from under it
  // (rfq.awarded_quote_id has no foreign key to catch that).
  await withTransaction(async (tx) => {
    const fresh = await tx.query<{ status: string }>(`SELECT status FROM rfq WHERE id = $1 FOR UPDATE`, [rfqId]);
    if (!fresh.rows[0]) throw notFound('That request for quotation does not exist');
    if (fresh.rows[0].status === 'awarded') throw conflict('This request for quotation is awarded');
    const res = await tx.query(`DELETE FROM vendor_quote WHERE id = $1 AND rfq_id = $2 RETURNING id`, [quoteId, rfqId]);
    if (!res.rows[0]) throw notFound('That quote does not exist');
  });
  // The quote as it was read before the delete; it no longer exists to re-read.
  const gone = cur.quotes.find((q) => q.id === quoteId);
  await logWo(cur.task?.id ?? null, actor, 'Request for quotation', `${cur.rfq_number}: ${gone?.vendor.name ?? 'a vendor'}’s quote removed`);
  await logDoc(actor, 'rfq', rfqId, 'rfq_quote_deleted', gone ? vendorQuoteSnapshot(cur.rfq_number, gone) : { name: cur.rfq_number, quote_id: quoteId }, null, `vendor_quote:${quoteId}`);
  return loadRfq(rfqId, actor);
}

/** Award a quote: the request for quotation is settled and a draft purchase
 *  order is written from the winning prices, ready to be checked and issued. */
export async function awardQuote(rfqId: string, quoteId: string, actor: ActingPrincipal): Promise<{ rfq: Rfq; order: PurchaseOrder }> {
  requirePerm(actor, PURCHASING_PERM.rfqs, 'edit', 'You cannot award requests for quotation');
  requirePerm(actor, PURCHASING_PERM.orders, 'create', 'You cannot raise purchase orders');
  const cur = await loadRfq(rfqId, actor);
  if (cur.status === 'awarded') throw conflict('This request for quotation is already awarded');
  if (cur.status === 'cancelled') throw conflict('This request for quotation is cancelled');
  const win = cur.quotes.find((q) => q.id === quoteId);
  if (!win) throw notFound('That quote does not exist');
  // One transaction for the whole award. The RFQ row is locked first and its
  // status read again under the lock: two people awarding at once serialise
  // here, and the second finds it awarded (409) instead of drafting a second
  // purchase order. The winning quote, the vendor's blacklist flag, the lines
  // and the prices are read again under the same lock, so the order goes to a
  // vendor who is not blacklisted at the moment of the award and is priced
  // from what is on file then, not from the pool read above. The quote
  // statuses, the RFQ, the order with its lines and the request all commit or
  // roll back together; the audit rows and the read-back follow on the pool
  // once they are committed.
  const won = await withTransaction(async (tx) => {
    const fresh = await tx.query<{ status: string; title: string }>(`SELECT status, title FROM rfq WHERE id = $1 FOR UPDATE`, [rfqId]);
    if (!fresh.rows[0]) throw notFound('That request for quotation does not exist');
    if (fresh.rows[0].status === 'awarded') throw conflict('This request for quotation is already awarded');
    if (fresh.rows[0].status === 'cancelled') throw conflict('This request for quotation is cancelled');
    const quote = await tx.query<{ quote_ref: string | null; total: string; note: string | null }>(`SELECT quote_ref, total, note FROM vendor_quote WHERE id = $1 AND rfq_id = $2`, [quoteId, rfqId]);
    if (!quote.rows[0]) throw notFound('That quote does not exist');
    const blocked = await tx.query<{ blacklisted: boolean }>(`SELECT blacklisted FROM vendor WHERE id = $1`, [win.vendor.id]);
    if (blocked.rows[0]?.blacklisted) throw conflict(`${win.vendor.name} is blacklisted and cannot be awarded an order`);
    const onFile = await tx.query<{ id: string; description: string; qty: string; unit: string }>(`SELECT id::text AS id, description, qty, unit FROM rfq_line WHERE rfq_id = $1 ORDER BY position`, [rfqId]);
    const priced = await tx.query<{ rfq_line_id: string; unit_price: string }>(`SELECT rfq_line_id::text AS rfq_line_id, unit_price FROM vendor_quote_line WHERE quote_id = $1`, [quoteId]);
    const price = new Map(priced.rows.map((p) => [p.rfq_line_id, Number(p.unit_price)]));
    const total = Number(quote.rows[0].total);
    // Per-line prices when the vendor gave them; otherwise one line for the lot.
    const lines: PurchaseLineInput[] = onFile.rows.every((l) => price.has(l.id))
      ? onFile.rows.map((l) => ({ description: l.description, qty: Number(l.qty), unit: l.unit, unit_cost: price.get(l.id)! }))
      : [{ description: `${fresh.rows[0].title} — as quoted${quote.rows[0].quote_ref ? ` (${quote.rows[0].quote_ref})` : ''}`, qty: 1, unit: 'lot', unit_cost: total }];
    await tx.query(`UPDATE vendor_quote SET status = CASE WHEN id = $2 THEN 'selected' ELSE 'rejected' END WHERE rfq_id = $1`, [rfqId, quoteId]);
    await tx.query(`UPDATE rfq SET status = 'awarded', awarded_quote_id = $2, updated_at = now() WHERE id = $1`, [rfqId, quoteId]);
    if (cur.request) await assertNoLiveOrder(tx, cur.request.id);
    const order = await createOrder(tx, { vendor_id: win.vendor.id, rfq_id: rfqId, request_id: cur.request?.id ?? null, lines, note: quote.rows[0].note }, actor, cur.task?.id ?? null);
    // The request's status is read under its lock (assertNoLiveOrder took it),
    // so the audit row after the commit says what it moved from.
    const requestFrom = cur.request ? ((await tx.query<{ status: PrStatus }>(`SELECT status FROM purchase_request WHERE id = $1`, [cur.request.id])).rows[0]?.status ?? null) : null;
    if (cur.request) await tx.query(`UPDATE purchase_request SET status = 'ordered', updated_at = now() WHERE id = $1 AND status = 'approved'`, [cur.request.id]);
    return { ...order, total, requestFrom };
  });
  await logWo(cur.task?.id ?? null, actor, 'Purchase order', `${won.po_number} drafted for ${won.vendorName}`);
  await logWo(cur.task?.id ?? null, actor, 'Request for quotation', `${cur.rfq_number} awarded to ${win.vendor.name} for $${won.total.toFixed(2)} → ${won.po_number}`);
  const rfq = await loadRfq(rfqId, actor);
  const order = await getOrder(won.id, actor);
  await logDoc(actor, 'rfq', rfqId, 'rfq_awarded', rfqSnapshot(cur), { ...rfqSnapshot(rfq), awarded_to: win.vendor.name, awarded_total: won.total });
  await logDoc(actor, 'purchase_order', order.id, 'purchase_order_created', null, { ...orderSnapshot(order), source: 'award' });
  if (cur.request && won.requestFrom) await logRequestSideMove(actor, cur.request.id, won.requestFrom, 'purchase_request_ordered');
  return { rfq, order };
}

// ═══ Purchase orders ═════════════════════════════════════════════════════════

type PoRow = {
  id: string; po_number: string; task_id: string | null; wo_number: string | null; vendor_id: string | null; vendor_name: string; blacklisted: boolean | null;
  request_id: string | null; pr_number: string | null; rfq_id: string | null; rfq_number: string | null;
  cc_id: string | null; cc_code: string | null; cc_name: string | null; afe_id: string | null; afe_number: string | null;
  status: PoStatus; order_date: string | null; expected_on: string | null; ship_to: string | null; note: string | null;
  tax_rate_name: string | null; tax_pct: string; subtotal: string; tax: string; total: string;
  created_by: string | null; approved_by: string | null; approved_at: Date | null; created_at: Date;
  limit_approved_by: string | null; limit_approved_at: Date | null;
};

const PO_SELECT = `
  SELECT po.id::text AS id, po.po_number, po.task_id::text AS task_id, t.wo_number, po.vendor_id::text AS vendor_id, po.vendor_name, v.blacklisted,
         po.request_id::text AS request_id, r.pr_number, po.rfq_id::text AS rfq_id, q.rfq_number,
         c.id::text AS cc_id, c.code AS cc_code, c.name AS cc_name, a.id::text AS afe_id, a.afe_number,
         po.status, to_char(po.order_date, 'YYYY-MM-DD') AS order_date, to_char(po.expected_on, 'YYYY-MM-DD') AS expected_on, po.ship_to, po.note,
         po.tax_rate_name, po.tax_pct, po.subtotal, po.tax, po.total,
         po.created_by::text AS created_by, po.approved_by::text AS approved_by, po.approved_at, po.created_at,
         po.limit_approved_by::text AS limit_approved_by, po.limit_approved_at
    FROM purchase_order po
    LEFT JOIN task t ON t.id = po.task_id
    LEFT JOIN vendor v ON v.id = po.vendor_id
    LEFT JOIN purchase_request r ON r.id = po.request_id
    LEFT JOIN rfq q ON q.id = po.rfq_id
    LEFT JOIN cost_center c ON c.id = po.cost_center_id
    LEFT JOIN afe a ON a.id = po.afe_id`;

/** The estimate (before tax) of each request in `ids` that was approved. */
async function approvedEstimates(q: Queryable, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const res = await q.query<{ id: string; estimate: number | string }>(
    `SELECT r.id::text AS id, COALESCE(sum(l.qty * COALESCE(l.est_unit_cost, 0)), 0)::float8 AS estimate
       FROM purchase_request r
       LEFT JOIN purchase_request_line l ON l.request_id = r.id
      WHERE r.id = ANY($1::uuid[]) AND r.status IN ('approved', 'ordered')
      GROUP BY r.id`,
    [ids],
  );
  return new Map(res.rows.map((r) => [r.id, Number(r.estimate)]));
}

async function hydrateOrders(rows: PoRow[], viewer: ActingPrincipal): Promise<PurchaseOrder[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const needsAfe = rows.some((r) => r.afe_id);
  const [lines, people, afes, limit, tiers, estimates] = await Promise.all([
    query<{ id: string; po_id: string; description: string; qty: string; unit: string; unit_cost: string; received_qty: string }>(
      `SELECT id::text AS id, po_id::text AS po_id, description, qty, unit, unit_cost, received_qty FROM purchase_order_line WHERE po_id = ANY($1::uuid[]) ORDER BY position`,
      [ids],
    ),
    peopleByIds(rows.flatMap((r) => [r.created_by, r.approved_by, r.limit_approved_by])),
    needsAfe ? afeRows() : Promise.resolve([] as Afe[]),
    poLimit(),
    listApprovalTiers(),
    approvedEstimates({ query }, rows.flatMap((r) => (r.request_id ? [r.request_id] : []))),
  ]);
  const today = easternDay();
  return rows.map((r) => {
    const mine: PurchaseLine[] = lines.rows.filter((l) => l.po_id === r.id).map((l) => ({ id: l.id, description: l.description, qty: Number(l.qty), unit: l.unit, unit_cost: Number(l.unit_cost), received_qty: Number(l.received_qty) }));
    const total = Number(r.total);
    const warnings: string[] = [];
    if (r.blacklisted) warnings.push(`${r.vendor_name} is blacklisted.`);
    const afe = r.afe_id ? afes.find((a) => a.id === r.afe_id) : undefined;
    if (afe) {
      // A draft is not counted in `used` yet, so it is added to see where issuing would land.
      const landing = r.status === 'draft' && !r.task_id ? afe.used + total : afe.used;
      if (landing > afe.amount + 0.005) warnings.push(`${afe.afe_number} authorizes $${afe.amount.toFixed(2)}; this would bring it to $${landing.toFixed(2)}.`);
      if (afe.status === 'closed') warnings.push(`${afe.afe_number} is closed.`);
      if (afe.valid_to && afe.valid_to < today) warnings.push(`${afe.afe_number} ran out on ${afe.valid_to}.`);
    }
    if (r.status === 'draft' && mine.some((l) => (l.unit_cost ?? 0) === 0)) warnings.push('A line has no price.');
    return {
      id: r.id,
      po_number: r.po_number,
      task: r.task_id && r.wo_number ? { id: r.task_id, wo_number: r.wo_number } : null,
      vendor: { id: r.vendor_id, name: r.vendor_name },
      request: r.request_id && r.pr_number ? { id: r.request_id, pr_number: r.pr_number } : null,
      rfq: r.rfq_id && r.rfq_number ? { id: r.rfq_id, rfq_number: r.rfq_number } : null,
      cost_center: r.cc_id ? { id: r.cc_id, code: r.cc_code!, name: r.cc_name! } : null,
      afe: r.afe_id && r.afe_number ? { id: r.afe_id, afe_number: r.afe_number } : null,
      status: r.status,
      order_date: r.order_date,
      expected_on: r.expected_on,
      ship_to: r.ship_to,
      note: r.note,
      tax_rate_name: r.tax_rate_name,
      tax_pct: Number(r.tax_pct),
      subtotal: Number(r.subtotal),
      tax: Number(r.tax),
      total,
      lines: mine,
      received_value: round2(mine.reduce((s, l) => s + purchaseLineAmount(l.received_qty ?? 0, l.unit_cost), 0)),
      created_by: r.created_by ? (people.get(r.created_by) ?? null) : null,
      approved_by: r.approved_by ? (people.get(r.approved_by) ?? null) : null,
      approved_at: iso(r.approved_at),
      created_at: r.created_at.toISOString(),
      warnings,
      needs_limit_approval:
        r.status === 'draft' &&
        poNeedsLimitApproval({ total, request_id: r.request_id, limit_approved: r.limit_approved_by !== null }, limit),
      limit_approved_by: r.limit_approved_by ? (people.get(r.limit_approved_by) ?? null) : null,
      limit_approved_at: iso(r.limit_approved_at),
      tier:
        r.status === 'draft' &&
        poIssueNeedsBand({ subtotal: Number(r.subtotal), approved_estimate: r.request_id ? (estimates.get(r.request_id) ?? null) : null, limit_approved: r.limit_approved_by !== null })
          ? tierSummary(tiers, 'purchase_request', total, viewer)
          : null,
    };
  });
}

/** #21: one live order per purchase request. Locks the request row first,
 *  so two orders drafted from one request at once serialise here. */
async function assertNoLiveOrder(q: Queryable, requestId: string): Promise<void> {
  await q.query(`SELECT 1 FROM purchase_request WHERE id = $1 FOR UPDATE`, [requestId]);
  const live = await q.query<{ po_number: string }>(
    `SELECT po_number FROM purchase_order WHERE request_id = $1 AND status <> 'cancelled' LIMIT 1`,
    [requestId],
  );
  if (live.rows[0]) {
    throw conflict(`This request is already on ${live.rows[0].po_number} — cancel that order to raise another`, {
      code: PO_EXISTS_CODE,
      po_number: live.rows[0].po_number,
    });
  }
}

export async function listOrders(actor: ActingPrincipal, opts: { status?: string; search?: string }): Promise<PurchasingList<PurchaseOrder>> {
  requirePerm(actor, PURCHASING_PERM.orders, 'view', 'You cannot open purchase orders');
  const p = new Params();
  const where: string[] = [];
  const scope = scopeOr(actor, p, 'po.task_id');
  if (scope) where.push(scope);
  if (opts.search?.trim()) {
    const h = p.add(`%${opts.search.trim().toLowerCase()}%`);
    where.push(`(lower(po.po_number) LIKE ${h} OR lower(po.vendor_name) LIKE ${h} OR lower(COALESCE(t.wo_number, '')) LIKE ${h})`);
  }
  const res = await query<PoRow>(`${PO_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY po.created_at DESC LIMIT 500`, p.values);
  const all = await hydrateOrders(res.rows, actor);
  return { items: opts.status ? all.filter((r) => r.status === opts.status) : all, counts: countBy(all) };
}

export async function getOrder(id: string, actor: ActingPrincipal): Promise<PurchaseOrder> {
  requirePerm(actor, PURCHASING_PERM.orders, 'view', 'You cannot open purchase orders');
  if (!UUID_RE.test(id)) throw notFound('That purchase order does not exist');
  const p = new Params();
  const hole = p.add(id);
  const scope = scopeOr(actor, p, 'po.task_id');
  const res = await query<PoRow>(`${PO_SELECT} WHERE po.id = ${hole}${scope ? ` AND ${scope}` : ''}`, p.values);
  if (!res.rows[0]) throw notFound('That purchase order does not exist');
  return (await hydrateOrders(res.rows, actor))[0];
}

/** The lines of an order, rewritten in full, and the totals they add up to.
 *  Runs on the caller's transaction, so the DELETE, the INSERTs and the totals
 *  land together with the order's own row. */
async function writeOrderLines(q: Queryable, poId: string, lines: ReturnType<typeof cleanLines>, taxPct: number): Promise<void> {
  await q.query(`DELETE FROM purchase_order_line WHERE po_id = $1`, [poId]);
  let pos = 0;
  for (const l of lines) {
    await q.query(`INSERT INTO purchase_order_line (po_id, position, description, qty, unit, unit_cost) VALUES ($1, $2, $3, $4, $5, $6)`, [poId, pos++, l.description, l.qty, l.unit, l.unit_cost ?? 0]);
  }
  const t = purchaseTotals(lines, taxPct);
  await q.query(`UPDATE purchase_order SET subtotal = $2, tax = $3, total = $4, updated_at = now() WHERE id = $1`, [poId, t.subtotal, t.tax, t.total]);
}

async function taxOf(q: Queryable, rateId: string | null | undefined): Promise<{ name: string | null; pct: number }> {
  const id = uuid(rateId);
  if (!id) return { name: null, pct: 0 };
  const r = await q.query<{ name: string; rate: string }>(`SELECT name, rate FROM tax_rate WHERE id = $1`, [id]);
  if (!r.rows[0]) throw badRequest('That tax rate does not exist', { field: 'tax_rate_id' });
  return { name: r.rows[0].name, pct: Number(r.rows[0].rate) };
}

/** Draft a purchase order on the caller's transaction. It writes the row and
 *  its lines and nothing else: the CALLER logs the audit row and reads the
 *  order back once the transaction has committed — the pool cannot see an
 *  uncommitted row. */
async function createOrder(q: Queryable, input: PurchaseOrderInput, actor: ActingPrincipal, taskId: string | null): Promise<{ id: string; po_number: string; vendorName: string }> {
  const vendor = await vendorRef(q, input.vendor_id, input.vendor_name);
  if (!vendor.id || !vendor.name) {
    throw conflict('Pick the vendor the order goes to from the vendor list', { code: VENDOR_REQUIRED_CODE, field: 'vendor_id' });
  }
  const tax = await taxOf(q, input.tax_rate_id);
  // A work order's own cost center and AFE carry onto its purchase order.
  const filing = taskId ? await q.query<{ cc: string | null; afe: string | null }>(`SELECT cost_center_id::text AS cc, afe_id::text AS afe FROM task WHERE id = $1`, [taskId]) : null;
  const ins = await q.query<{ id: string; po_number: string }>(
    `INSERT INTO purchase_order (task_id, vendor_id, vendor_name, request_id, rfq_id, cost_center_id, afe_id, order_date, expected_on, ship_to, note, tax_rate_name, tax_pct, created_by)
     VALUES ($1, $2, $3, $4, $5, (SELECT c.id FROM cost_center c WHERE c.id = $6::uuid), (SELECT a.id FROM afe a WHERE a.id = $7::uuid),
             COALESCE($8::date, CURRENT_DATE), $9::date, $10, $11, $12, $13, $14)
     RETURNING id::text AS id, po_number`,
    [
      taskId, vendor.id, vendor.name, uuid(input.request_id), uuid(input.rfq_id),
      uuid(input.cost_center_id) ?? filing?.rows[0]?.cc ?? null, uuid(input.afe_id) ?? filing?.rows[0]?.afe ?? null,
      day(input.order_date, 'The order date'), day(input.expected_on, 'The expected date'), clean(input.ship_to, 500), clean(input.note), tax.name, tax.pct, actor.id,
    ],
  );
  await writeOrderLines(q, ins.rows[0].id, cleanLines(input.lines), tax.pct);
  return { id: ins.rows[0].id, po_number: ins.rows[0].po_number, vendorName: vendor.name };
}

export async function saveOrder(id: string | null, input: PurchaseOrderInput, actor: ActingPrincipal): Promise<PurchaseOrder> {
  requirePerm(actor, PURCHASING_PERM.orders, id ? 'edit' : 'create', 'You cannot change purchase orders');
  if (!id) {
    // From an approved request: its work order, vendor, cost center and lines.
    let from: PurchaseRequest | null = null;
    if (input.request_id) {
      from = await loadRequest(input.request_id, actor);
      if (from.status !== 'approved' && from.status !== 'ordered') throw conflict('Only an approved request can be ordered');
    }
    const taskId = input.task_ref !== undefined ? await taskOf(input.task_ref, actor) : (from?.task?.id ?? null);
    assertLinkedForEntity(actor, taskId);
    // The order, its lines and the request's move to "ordered" commit together.
    const created = await withTransaction(async (tx) => {
      if (from) await assertNoLiveOrder(tx, from.id);
      const order = await createOrder(
        tx,
        {
          ...input,
          vendor_id: input.vendor_id ?? from?.vendor?.id ?? null,
          vendor_name: input.vendor_id || from?.vendor?.id ? null : (input.vendor_name ?? null),
          cost_center_id: input.cost_center_id ?? from?.cost_center?.id ?? null,
          lines: input.lines ?? from?.lines.map((l) => ({ description: l.description, qty: l.qty, unit: l.unit, unit_cost: l.unit_cost })) ?? [],
        },
        actor,
        taskId,
      );
      // The request moves to ordered only while it is approved, in the
      // statement: a request cancelled since the read above matches no row,
      // and the order drafted from it rolls back with the refusal. (0083: a
      // second live order from one request is refused above.)
      if (from) {
        const moved = await tx.query(`UPDATE purchase_request SET status = 'ordered', updated_at = now() WHERE id = $1 AND status IN ('approved', 'ordered') RETURNING id`, [from.id]);
        if (!moved.rows[0]) throw conflict('Only an approved request can be ordered');
      }
      return order;
    });
    await logWo(taskId, actor, 'Purchase order', `${created.po_number} drafted for ${created.vendorName}`);
    const order = await getOrder(created.id, actor);
    await logDoc(actor, 'purchase_order', order.id, 'purchase_order_created', null, orderSnapshot(order));
    if (from) await logRequestSideMove(actor, from.id, from.status, 'purchase_request_ordered');
    return order;
  }
  const before = await getOrder(id, actor);
  if (before.status !== 'draft') throw conflict('Only a draft purchase order can be changed. Cancel it and raise a new one, or record what was received.');
  const vendor = input.vendor_id !== undefined || input.vendor_name !== undefined ? await vendorRef({ query }, input.vendor_id, input.vendor_name) : before.vendor;
  if (!vendor.id || !vendor.name) {
    throw conflict('Pick the vendor the order goes to from the vendor list', { code: VENDOR_REQUIRED_CODE, field: 'vendor_id' });
  }
  const tax = input.tax_rate_id !== undefined ? await taxOf({ query }, input.tax_rate_id) : { name: before.tax_rate_name, pct: before.tax_pct };
  const taskId = input.task_ref !== undefined ? await taskOf(input.task_ref, actor) : (before.task?.id ?? null);
  assertLinkedForEntity(actor, taskId);
  const lines = input.lines !== undefined ? cleanLines(input.lines) : before.lines.map((l) => ({ description: l.description, qty: l.qty, unit: l.unit, unit_cost: l.unit_cost }));
  // The order's row and its rewritten lines commit together, and only while
  // it is still a draft, in the statement: an issue committed since the read
  // above (it holds the row until it commits) leaves the order issued, and
  // the save is refused instead of rewriting the lines of a firm order.
  await withTransaction(async (tx) => {
    const kept = await tx.query(
      `UPDATE purchase_order SET task_id = $2, vendor_id = $3, vendor_name = $4,
              cost_center_id = (SELECT c.id FROM cost_center c WHERE c.id = $5::uuid), afe_id = (SELECT a.id FROM afe a WHERE a.id = $6::uuid),
              order_date = COALESCE($7::date, order_date), expected_on = $8::date, ship_to = $9, note = $10, tax_rate_name = $11, tax_pct = $12,
              limit_approved_by = NULL, limit_approved_at = NULL, updated_at = now()
        WHERE id = $1 AND status = 'draft' RETURNING id`,
      [
        id, taskId, vendor.id, vendor.name,
        input.cost_center_id !== undefined ? uuid(input.cost_center_id) : (before.cost_center?.id ?? null),
        input.afe_id !== undefined ? uuid(input.afe_id) : (before.afe?.id ?? null),
        day(input.order_date, 'The order date'),
        input.expected_on !== undefined ? day(input.expected_on, 'The expected date') : before.expected_on,
        input.ship_to !== undefined ? clean(input.ship_to, 500) : before.ship_to,
        input.note !== undefined ? clean(input.note) : before.note,
        tax.name, tax.pct,
      ],
    );
    if (!kept.rows[0]) throw conflict('Only a draft purchase order can be changed. Cancel it and raise a new one, or record what was received.');
    await writeOrderLines(tx, id, lines, tax.pct);
  });
  const after = await getOrder(id, actor);
  await logDoc(actor, 'purchase_order', id, 'purchase_order_updated', orderSnapshot(before), orderSnapshot(after));
  return after;
}

/**
 * 0083 (#21): the second person's yes on an order raised without a purchase
 * request above the PO limit. Draft only; the person who drafted it is not
 * that person (D2, a super admin may — logged). Saving the draft again
 * clears it, so what was approved is what gets issued.
 */
export async function approvePoOverLimit(id: string, actor: ActingPrincipal): Promise<PurchaseOrder> {
  const cur = await getOrder(id, actor);
  requirePerm(actor, PURCHASING_PERM.orders, 'approve', 'Approving a purchase order is for people who approve them');
  if (cur.status !== 'draft') throw conflict('Only a draft order is approved over the limit');
  if (!cur.needs_limit_approval) throw conflict('This order does not need approval over the limit');
  const verdict = selfApprovalVerdict(cur.created_by?.id ?? null, actor.id, actor.isSuperAdmin);
  if (verdict === 'blocked') throw forbidden(selfApprovalMessage(cur.po_number), { code: SELF_APPROVAL_CODE });
  // 2026-11-09: this approval stands in for the band at Issue, so it asks it.
  await assertTierAllows('purchase_request', cur.total, actor, 'Approving a purchase order');
  const done = await query(
    `UPDATE purchase_order SET limit_approved_by = $2, limit_approved_at = now(), updated_at = now()
      WHERE id = $1 AND status = 'draft' AND limit_approved_by IS NULL RETURNING id`,
    [id, actor.id],
  );
  if (!done.rows[0]) throw conflict('The order changed while you were looking at it — reload it');
  await logWo(cur.task?.id ?? null, actor, 'Purchase order', `${cur.po_number} approved over the limit ($${cur.total.toFixed(2)})${verdict === 'self_approved' ? ' (self-approved by a super admin)' : ''}`);
  const after = await getOrder(id, actor);
  await logDoc(actor, 'purchase_order', id, 'purchase_order_limit_approved', orderSnapshot(cur), { ...orderSnapshot(after), ...(verdict === 'self_approved' ? { self_approved: true } : {}) });
  return after;
}

export async function actOnOrder(id: string, action: PoAction, actor: ActingPrincipal): Promise<PurchaseOrder> {
  if (action === 'approve_limit') return approvePoOverLimit(id, actor);
  const cur = await getOrder(id, actor);
  // A cancel frees the request the order came from; true when it did.
  let freed = false;
  if (action === 'issue') {
    requirePerm(actor, PURCHASING_PERM.orders, 'approve', 'Issuing a purchase order is for people who approve them');
    if (cur.status !== 'draft') throw conflict('Only a draft can be issued');
    if (cur.lines.length === 0) throw badRequest('List what is being ordered first.');
    if (cur.total <= 0) throw badRequest('The order has no value yet: give its lines a price.');
    // The order's row is locked and read again under the lock — still a draft,
    // still with lines and a value (a save rewrites them only while it is a
    // draft, in its own statement, so one in flight waits here and is then
    // refused) — and a cancel or a save committed since the read above is
    // refused, not issued over. The audit row and the notice follow the
    // commit with the figures the locked read found.
    const issued = await withTransaction(async (tx) => {
      const fresh = await tx.query<{ status: PoStatus; subtotal: string; total: string; vendor_name: string; vendor_id: string | null; request_id: string | null; limit_approved_by: string | null }>(
        `SELECT status, subtotal, total, vendor_name, vendor_id::text AS vendor_id, request_id::text AS request_id, limit_approved_by::text AS limit_approved_by
           FROM purchase_order WHERE id = $1 FOR UPDATE`,
        [id],
      );
      if (!fresh.rows[0]) throw notFound('That purchase order does not exist');
      if (fresh.rows[0].status !== 'draft') throw conflict('Only a draft can be issued');
      if (!fresh.rows[0].vendor_id) {
        throw conflict('Pick the vendor the order goes to from the vendor list before issuing it', { code: VENDOR_REQUIRED_CODE });
      }
      const lines = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM purchase_order_line WHERE po_id = $1`, [id]);
      if ((lines.rows[0]?.n ?? 0) === 0) throw badRequest('List what is being ordered first.');
      const total = Number(fresh.rows[0].total);
      if (total <= 0) throw badRequest('The order has no value yet: give its lines a price.');
      // #21: no request behind it and above the limit — a second person
      // approves it first (Approve over limit).
      const limit = await poLimit();
      if (poNeedsLimitApproval({ total, request_id: fresh.rows[0].request_id, limit_approved: fresh.rows[0].limit_approved_by !== null }, limit)) {
        throw conflict(`This order is over the $${limit.toFixed(2)} limit for an order with no purchase request — it needs Approve over limit from someone else first`, {
          code: PO_OVER_LIMIT_CODE,
          limit,
        });
      }
      // 2026-11-09 (Elise): a materials order follows the $500 / $3,000 bands
      // unless an approved request or Approve over limit already covers it.
      const requestId = fresh.rows[0].request_id;
      const estimates = await approvedEstimates(tx, requestId ? [requestId] : []);
      if (poIssueNeedsBand({ subtotal: Number(fresh.rows[0].subtotal), approved_estimate: requestId ? (estimates.get(requestId) ?? null) : null, limit_approved: fresh.rows[0].limit_approved_by !== null })) {
        await assertTierAllows('purchase_request', total, actor, 'Issuing a purchase order');
      }
      await tx.query(`UPDATE purchase_order SET status = 'issued', approved_by = $2, approved_at = now(), updated_at = now() WHERE id = $1`, [id, actor.id]);
      return { total, vendorName: fresh.rows[0].vendor_name };
    });
    await logWo(cur.task?.id ?? null, actor, 'Purchase order', `${cur.po_number} issued to ${issued.vendorName} for $${issued.total.toFixed(2)}`);
    await notify([cur.created_by?.id], { kind: 'purchasing', title: `${cur.po_number} was issued`, body: `${issued.vendorName} · $${issued.total.toFixed(2)}`, link: '/purchasing?tab=orders', actorId: actor.id });
  } else if (action === 'close') {
    requirePerm(actor, PURCHASING_PERM.orders, 'edit', 'You cannot close purchase orders');
    if (!['issued', 'partially_received', 'received'].includes(cur.status)) throw conflict('Only an issued order can be closed');
    // One conditional statement on the statuses a close may leave from: an
    // order cancelled, or closed already, since the read above matches no row.
    const done = await query(`UPDATE purchase_order SET status = 'closed', updated_at = now() WHERE id = $1 AND status IN ('issued', 'partially_received', 'received') RETURNING id`, [id]);
    if (!done.rows[0]) throw conflict('Only an issued order can be closed');
    await logWo(cur.task?.id ?? null, actor, 'Purchase order', `${cur.po_number} closed`);
  } else if (action === 'cancel') {
    requirePerm(actor, PURCHASING_PERM.orders, cur.status === 'draft' ? 'edit' : 'approve', 'You cannot cancel this purchase order');
    if (cur.status === 'cancelled' || cur.status === 'closed') throw conflict(`It is already ${cur.status}`);
    if (cur.received_value > 0) throw conflict('Something was already received against it: close it instead');
    // The order's row is locked and read again under the lock (its status,
    // the grant that status asks for, and the value received against it: a
    // receipt in flight holds the same lock), so an issue, a close or a
    // receipt committed since the read above is refused, not cancelled over.
    // The order and the request it came from move together; the audit row
    // follows the commit.
    freed = await withTransaction(async (tx) => {
      const fresh = await tx.query<{ status: PoStatus }>(`SELECT status FROM purchase_order WHERE id = $1 FOR UPDATE`, [id]);
      if (!fresh.rows[0]) throw notFound('That purchase order does not exist');
      const status = fresh.rows[0].status;
      if (status === 'cancelled' || status === 'closed') throw conflict(`It is already ${status}`);
      requirePerm(actor, PURCHASING_PERM.orders, status === 'draft' ? 'edit' : 'approve', 'You cannot cancel this purchase order');
      const got = await tx.query<{ received: string }>(`SELECT COALESCE(sum(round((received_qty * unit_cost)::numeric, 2)), 0) AS received FROM purchase_order_line WHERE po_id = $1`, [id]);
      if (Number(got.rows[0]?.received ?? 0) > 0) throw conflict('Something was already received against it: close it instead');
      await tx.query(`UPDATE purchase_order SET status = 'cancelled', updated_at = now() WHERE id = $1`, [id]);
      // The request it came from can be ordered again.
      const back = cur.request ? await tx.query(`UPDATE purchase_request SET status = 'approved', updated_at = now() WHERE id = $1 AND status = 'ordered' RETURNING id`, [cur.request.id]) : null;
      return Boolean(back?.rows[0]);
    });
    await logWo(cur.task?.id ?? null, actor, 'Purchase order', `${cur.po_number} cancelled`);
  } else {
    requirePerm(actor, PURCHASING_PERM.orders, 'edit', 'You cannot reopen purchase orders');
    if (cur.status !== 'closed') throw conflict('Only a closed order can be reopened');
    // Back to what its lines say (issued, partly or fully received), and only
    // from closed, in the statement: the lines of a closed order cannot move
    // (a receipt and a save both refuse it), so the status derived from the
    // read above still holds, and a reopen that already went through matches
    // no row.
    const done = await query(`UPDATE purchase_order SET status = $2, updated_at = now() WHERE id = $1 AND status = 'closed' RETURNING id`, [id, poStatusAfterReceipt(cur.lines.map((l) => ({ qty: l.qty, received_qty: l.received_qty ?? 0 })))]);
    if (!done.rows[0]) throw conflict('Only a closed order can be reopened');
    await logWo(cur.task?.id ?? null, actor, 'Purchase order', `${cur.po_number} reopened`);
  }
  const after = await getOrder(id, actor);
  const verb = action === 'issue' ? 'issued' : action === 'close' ? 'closed' : action === 'cancel' ? 'cancelled' : 'reopened';
  await logDoc(actor, 'purchase_order', id, `purchase_order_${verb}`, orderSnapshot(cur), orderSnapshot(after));
  if (freed && cur.request) {
    await logDoc(actor, 'purchase_request', cur.request.id, 'purchase_request_order_cancelled', { name: cur.request.pr_number, status: 'ordered', order: cur.po_number }, { name: cur.request.pr_number, status: 'approved', order: null });
  }
  return after;
}

/** Record what arrived: the TOTAL received so far, per line. */
export async function receiveOrder(id: string, received: { line_id: string; received_qty: number }[], actor: ActingPrincipal): Promise<PurchaseOrder> {
  requirePerm(actor, PURCHASING_PERM.orders, 'edit', 'You cannot receive purchase orders');
  const cur = await getOrder(id, actor);
  if (!['issued', 'partially_received', 'received'].includes(cur.status)) throw conflict('Only an issued order can be received');
  for (const r of received) {
    const line = cur.lines.find((l) => l.id === r.line_id);
    if (!line) throw badRequest('That line is not on this order');
    if (!(Number.isFinite(r.received_qty) && r.received_qty >= 0)) throw badRequest('A received quantity cannot be negative');
    if (r.received_qty > line.qty + 0.005) throw badRequest(`“${line.description}”: ${r.received_qty} is more than the ${line.qty} ordered`);
  }
  // The quantities and the status they add up to commit together, under the
  // order's row lock: two receipts recorded at once serialise, and the status
  // is derived from the lines as they finally stand.
  const status = await withTransaction(async (tx) => {
    const fresh = await tx.query<{ status: string }>(`SELECT status FROM purchase_order WHERE id = $1 FOR UPDATE`, [id]);
    if (!fresh.rows[0]) throw notFound('That purchase order does not exist');
    if (!['issued', 'partially_received', 'received'].includes(fresh.rows[0].status)) throw conflict('Only an issued order can be received');
    for (const r of received) {
      await tx.query(`UPDATE purchase_order_line SET received_qty = $3 WHERE id = $1 AND po_id = $2`, [r.line_id, id, round2(r.received_qty)]);
    }
    const lines = await tx.query<{ qty: string; received_qty: string }>(`SELECT qty, received_qty FROM purchase_order_line WHERE po_id = $1`, [id]);
    const next = poStatusAfterReceipt(lines.rows.map((l) => ({ qty: Number(l.qty), received_qty: Number(l.received_qty) })));
    await tx.query(`UPDATE purchase_order SET status = $2, updated_at = now() WHERE id = $1`, [id, next]);
    return next;
  });
  await logWo(cur.task?.id ?? null, actor, 'Purchase order', `${cur.po_number}: ${status === 'received' ? 'everything received' : status === 'partially_received' ? 'partly received' : 'nothing received'}`);
  const after = await getOrder(id, actor);
  await logDoc(actor, 'purchase_order', id, 'purchase_order_received', orderSnapshot(cur), orderSnapshot(after));
  return after;
}

// ═══ Everything purchasing on one work order ═════════════════════════════════

export async function woPurchasing(taskId: string, actor: ActingPrincipal): Promise<WoPurchasing> {
  requirePerm(actor, 'work_orders', 'view', 'You cannot open work orders');
  const meta = await purchasingMeta(actor);
  const [pr, rq, po, filing] = await Promise.all([
    meta.can.requests.view ? query<PrRow>(`${PR_SELECT} WHERE r.task_id = $1 ORDER BY r.created_at`, [taskId]) : { rows: [] as PrRow[] },
    meta.can.rfqs.view ? query<RfqRow>(`${RFQ_SELECT} WHERE q.task_id = $1 ORDER BY q.created_at`, [taskId]) : { rows: [] as RfqRow[] },
    meta.can.orders.view ? query<PoRow>(`${PO_SELECT} WHERE po.task_id = $1 ORDER BY po.created_at`, [taskId]) : { rows: [] as PoRow[] },
    query<{ cc_id: string | null; cc_code: string | null; cc_name: string | null; afe_id: string | null; afe_number: string | null; afe_title: string | null }>(
      `SELECT c.id::text AS cc_id, c.code AS cc_code, c.name AS cc_name, a.id::text AS afe_id, a.afe_number, a.title AS afe_title
         FROM task t LEFT JOIN cost_center c ON c.id = t.cost_center_id LEFT JOIN afe a ON a.id = t.afe_id WHERE t.id = $1`,
      [taskId],
    ),
  ]);
  const f = filing.rows[0];
  return {
    requests: await hydrateRequests(pr.rows, actor),
    rfqs: await hydrateRfqs(rq.rows),
    orders: await hydrateOrders(po.rows, actor),
    cost_center: meta.can.budgets.view && f?.cc_id ? { id: f.cc_id, code: f.cc_code!, name: f.cc_name! } : null,
    afe: meta.can.budgets.view && f?.afe_id ? { id: f.afe_id, afe_number: f.afe_number!, title: f.afe_title! } : null,
    meta,
    can_file: meta.can.budgets.view && can(actor, 'work_orders', 'edit'),
  };
}

// Kept for the comparison the browser also draws; exported so a test or a
// report can ask the API's own answer.
export function rfqComparison(rfq: Rfq): ReturnType<typeof compareQuotes> {
  return compareQuotes(rfq.lines, rfq.quotes);
}

/** Tax on an amount at a named rate — the "apply" button on a quote. */
export function applyTax(amount: number, ratePct: number): number {
  return taxOn(amount, ratePct);
}
