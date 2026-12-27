// The payment request's technician typeahead (Yoda Technician search) — a
// slim read of the vendor record (0057) in the `Vendor` shape the payment
// form and its W9 / blacklist / COI chips expect.
//
// The vendor record stays the one source of truth: W9 on file is
// `w9_received = 'YES'`, the blacklist is `blacklisted` (set and cleared on
// the Vendors page, with its notes), and the COI date is the earliest
// `vendor_expiry`. Nothing here writes compliance — the Vendors module owns
// that, with its own audit. Creating a technician from a manual payee happens
// inside createPaymentRequest (services/payments.ts), keyed by phone.
//
// Mounted under /payment-vendors so it can never shadow the Vendors module's
// own /vendors routes.

import { query, withTransaction } from '../db.js';
import type { Queryable } from '../db.js';
import { formatUsPhone, paymentVendorsOnlyTheirs, phoneDigits, wholePhoneDigits } from '@theone/shared';
import type { PaymentMethod, Vendor, VendorsResponse } from '@theone/shared';
import { isTechPhoneTaken, notFound } from '../errors.js';
import type { ActingPrincipal } from './activity.js';
import { logAdminEvent } from './adminAudit.js';
import { vendorBrandSql } from './woScope.js';

interface VendorRow {
  id: string;
  name: string;
  trades: string[] | string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  state: string | null;
  is_w9_present: boolean;
  is_blacklisted: boolean;
  blacklist_reason: string | null;
  insurance_expires_on: string | null;
}

const SELECT_SQL = `
  SELECT v.id::text AS id, v.name, v.trades, v.phone, v.email, v.city, v.state,
         (v.w9_received = 'YES') AS is_w9_present,
         v.blacklisted           AS is_blacklisted,
         v.blacklist_reason,
         (SELECT to_char(min(e.expires_on), 'YYYY-MM-DD') FROM vendor_expiry e WHERE e.vendor_id = v.id)
                                 AS insurance_expires_on
    FROM vendor v`;

function toTrades(v: VendorRow['trades']): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string') return v.replace(/[{}"]/g, '').split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

function mapVendor(r: VendorRow): Vendor {
  return {
    id: r.id,
    name: r.name,
    trades: toTrades(r.trades),
    phone: r.phone,
    email: r.email,
    city: r.city,
    state: r.state,
    is_w9_present: r.is_w9_present === true,
    is_blacklisted: r.is_blacklisted === true,
    blacklist_reason: r.blacklist_reason,
    insurance_expires_on: r.insurance_expires_on,
  };
}

/** The technicians (`vendor v`) a dispatcher finds: linked to their account or
    filed under their name. Null = this person searches everyone. Request
    payment and the visit's Technician box both ask it. */
export function theirTechniciansSql(
  actor: Pick<ActingPrincipal, 'id' | 'name' | 'role' | 'isSuperAdmin'>,
  params: unknown[],
): string | null {
  if (!paymentVendorsOnlyTheirs(actor.role, actor.isSuperAdmin)) return null;
  params.push(actor.id, actor.name.trim().toLowerCase());
  const me = `$${params.length - 1}`;
  const myName = `$${params.length}`;
  return `(EXISTS (SELECT 1 FROM vendor_dispatcher d WHERE d.vendor_id = v.id AND d.principal_id = ${me}::uuid)
        OR EXISTS (SELECT 1 FROM vendor_dispatcher_name n WHERE n.vendor_id = v.id AND n.name_key = ${myName}::text))`;
}

/** The vendor (`vendor v`) answers on exactly the number bound as `$n`. */
export function phoneIsSql(n: number): string {
  return `EXISTS (SELECT 1 FROM vendor_phone whole WHERE whole.vendor_id = v.id AND whole.digits = $${n})`;
}

/**
 * Name or phone (any number the vendor answers on, 0057 vendor_phone).
 *
 * 0179 (Elise, 2026-12-01): a dispatcher finds only THEIR technicians — the
 * ones linked to their account (`vendor_dispatcher`: a payment requested, a
 * hire, a visit, the import) or filed under their name
 * (`vendor_dispatcher_name`), by name and by part of a number. A WHOLE phone
 * number finds whoever is on file under it (Elise, 2026-12-25, reversing
 * 2026-12-03: the number comes first and fills in the name), and the technician
 * joins this dispatcher's list when the request is submitted. Everyone else
 * searches the whole list.
 */
export async function searchPaymentVendors(
  q: string | null,
  trade: string | null,
  limit = 50,
  actor?: ActingPrincipal,
): Promise<VendorsResponse> {
  const where: string[] = ['v.deleted_at IS NULL'];
  const params: unknown[] = [];
  if (actor) where.push(vendorBrandSql(actor));
  if (q && q.trim()) {
    params.push(`%${q.trim()}%`, q.replace(/\D/g, ''));
    const name = `$${params.length - 1}`;
    const digits = `$${params.length}`;
    where.push(
      `(v.name ILIKE ${name} OR (length(${digits}) >= 3 AND EXISTS (
          SELECT 1 FROM vendor_phone p WHERE p.vendor_id = v.id AND p.digits LIKE '%' || ${digits} || '%')))`,
    );
  }
  const theirs = actor ? theirTechniciansSql(actor, params) : null;
  const whole = wholePhoneDigits(q);
  if (theirs && whole) {
    params.push(whole);
    where.push(`(${theirs} OR ${phoneIsSql(params.length)})`);
  } else if (theirs) where.push(theirs);
  if (trade && trade.trim()) {
    params.push(trade.trim());
    where.push(`$${params.length} = ANY(v.trades)`);
  }
  params.push(limit);
  const res = await query<VendorRow>(
    `${SELECT_SQL} WHERE ${where.join(' AND ')} ORDER BY v.name ASC LIMIT $${params.length}`,
    params,
  );
  return { items: res.rows.map(mapVendor), total: res.rows.length };
}

export async function getPaymentVendor(id: string): Promise<Vendor> {
  const res = await query<VendorRow>(`${SELECT_SQL} WHERE v.id = $1`, [id]);
  if (res.rows.length === 0) throw notFound('Vendor not found');
  return mapVendor(res.rows[0]);
}

// ── 0179 · the technician's last method and their dispatchers ───────────────

/** The method this technician was last paid by — what Request payment opens on. */
export async function lastPaymentMethod(vendorId: string): Promise<PaymentMethod | null> {
  const r = await query<{ m: PaymentMethod | null }>(`SELECT last_payment_method AS m FROM vendor WHERE id = $1`, [vendorId]);
  return r.rows[0]?.m ?? null;
}

/**
 * A payment was requested for this technician (or its method changed): the
 * technician's last method becomes this one, and the requester joins the
 * technician's dispatchers, so they find them in the search next time.
 * `method` null = leave the method alone (the money went to someone else's
 * account); `requester` null = nobody to add (a method change by AP).
 */
export async function notePaymentTechnician(
  tx: Queryable,
  vendorId: string,
  method: PaymentMethod | null,
  requester: Pick<ActingPrincipal, 'id' | 'kind'> | null,
): Promise<void> {
  if (method) {
    await tx.query(`UPDATE vendor SET last_payment_method = $2, last_payment_at = now() WHERE id = $1`, [vendorId, method]);
  }
  if (requester && requester.kind === 'human') {
    await tx.query(
      `INSERT INTO vendor_dispatcher (vendor_id, principal_id, source) VALUES ($1, $2, 'payment') ON CONFLICT DO NOTHING`,
      [vendorId, requester.id],
    );
  }
}

export interface ClickUpTechnicianInput {
  taskId: string;
  recipient: string;
  /** As the comment wrote it; without one nobody can be matched or added. */
  phone: string | null;
  method: PaymentMethod;
  postedAt: Date;
}

/**
 * A payment read off a ClickUp comment (payments are made in Yoda for now):
 * the technician it names is found by phone, or added to the vendor list when
 * we do not have them; their last method follows the comment when it is the
 * newest payment we know of; and the work order's dispatchers (its Assignee)
 * join the technician's dispatchers. Run for every payment comment read, so it
 * changes nothing the second time.
 */
export async function recordClickUpTechnician(
  input: ClickUpTechnicianInput,
  actorId: string,
): Promise<{ vendor_id: string | null; created: boolean }> {
  const digits = phoneDigits(input.phone);
  const name = input.recipient.trim();
  if (!digits || !name) return { vendor_id: null, created: false };
  const record = () => withTransaction(async (tx) => {
    // The work order's row serialises two deliveries about the same task.
    const t = await tx.query<{ assignee: string | null }>(
      `SELECT fields->>'Assignee' AS assignee FROM task WHERE id = $1 FOR NO KEY UPDATE`,
      [input.taskId],
    );
    if (!t.rows[0]) return { vendor_id: null, created: false };
    const found = await tx.query<{ id: string }>(
      `SELECT v.id::text AS id FROM vendor_phone p JOIN vendor v ON v.id = p.vendor_id
        WHERE p.digits = $1 AND v.deleted_at IS NULL
        ORDER BY (v.yoda_tech_id IS NULL), v.created_at, v.id LIMIT 1`,
      [digits],
    );
    let vendorId = found.rows[0]?.id ?? null;
    let created = false;
    if (!vendorId) {
      const display = formatUsPhone(input.phone) ?? (input.phone ?? '').trim();
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO vendor (name, phone, trades, kind, last_payment_method, last_payment_at)
         VALUES ($1, $2, '{}', 'tech', $3, $4) RETURNING id::text AS id`,
        [name, display, input.method, input.postedAt],
      );
      vendorId = ins.rows[0].id;
      created = true;
      await tx.query(
        `INSERT INTO vendor_phone (vendor_id, digits, display) VALUES ($1, $2, $3) ON CONFLICT (vendor_id, digits) DO NOTHING`,
        [vendorId, digits, display],
      );
    } else {
      await tx.query(
        `UPDATE vendor SET last_payment_method = $2, last_payment_at = $3
          WHERE id = $1 AND (last_payment_at IS NULL OR last_payment_at < $3)`,
        [vendorId, input.method, input.postedAt],
      );
    }
    const names = (t.rows[0].assignee ?? '')
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean);
    for (const n of names) {
      await tx.query(
        `INSERT INTO vendor_dispatcher_name (vendor_id, name, name_key, source) VALUES ($1, $2, lower($2), 'clickup')
         ON CONFLICT DO NOTHING`,
        [vendorId, n],
      );
      await tx.query(
        `INSERT INTO vendor_dispatcher (vendor_id, principal_id, source)
         SELECT $1, p.id, 'payment' FROM principal p
          WHERE p.kind = 'human' AND lower(btrim(p.display_name)) = lower($2)
         ON CONFLICT DO NOTHING`,
        [vendorId, n],
      );
    }
    return { vendor_id: vendorId, created };
  });
  // 0274 · two work orders' comments may bring one new number at once: the
  // loser reads again and finds the technician the other just saved.
  const out = await record().catch((e: unknown) => {
    if (isTechPhoneTaken(e)) return record();
    throw e;
  });
  if (out.created && out.vendor_id) {
    await logAdminEvent({
      actorId,
      entity: 'vendor',
      entityId: out.vendor_id,
      action: 'vendor_created',
      after: { name, kind: 'tech', phone: formatUsPhone(input.phone) ?? input.phone, source: 'clickup_payment', last_payment_method: input.method },
    });
  }
  return out;
}
