// 0179 (Elise, 2026-12-01) · the payment team's technician list is the vendor
// list Request payment searches; a dispatcher finds only their technicians;
// requesting a payment adds them; ClickUp payment comments feed the list.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePprComment, paymentVendorsOnlyTheirs } from '@theone/shared';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const migration = read('packages/db/migrations/0179_payment_technicians.sql');
const vendorsSvc = read('apps/api/src/services/paymentVendors.ts');
const paymentsSvc = read('apps/api/src/services/payments.ts');
const inbound = read('apps/api/src/services/clickupInbound.ts');
const routes = read('apps/api/src/routes/payments.ts');

describe('who searches only their technicians', () => {
  it('the three dispatcher tiers, never a super admin or a manager', () => {
    for (const r of ['om_probation', 'om', 'senior_om']) expect(paymentVendorsOnlyTheirs(r, false)).toBe(true);
    for (const r of ['tl', 'atl', 'am', 'ap', 'oa', 'admin', null]) expect(paymentVendorsOnlyTheirs(r, false)).toBe(false);
    expect(paymentVendorsOnlyTheirs('om', true)).toBe(false);
  });

  it('the search is handed the person, and narrows by link or by name; only a whole phone number finds anyone’s (2026-12-25)', () => {
    expect(routes).toMatch(/searchPaymentVendors\(q\.q \?\? null, q\.trade \?\? null, q\.limit, actingPrincipalFromRequest\(req\)\)/);
    expect(vendorsSvc).toContain('FROM vendor_dispatcher d WHERE d.vendor_id = v.id AND d.principal_id =');
    expect(vendorsSvc).toContain('FROM vendor_dispatcher_name n WHERE n.vendor_id = v.id AND n.name_key =');
    expect(vendorsSvc).toContain('where.push(`(${theirs} OR ${phoneIsSql(params.length)})`)');
  });
});

describe('the visit’s Technician box', () => {
  it('narrows a dispatcher to their own technicians and those hired on the work order', () => {
    const map = read('apps/api/src/services/vendorMap.ts');
    expect(read('apps/api/src/routes/vendors.ts')).toContain('searchTechs(taskId, q.q, actingPrincipalFromRequest(req))');
    expect(map).toContain('theirTechniciansSql(actor, params)');
    expect(map).toContain('AND (${theirs} OR ${hiredHere}${byNumber})');
  });
});

describe('the file', () => {
  it('loads every technician with id, phone, name, method and dispatchers', () => {
    const rows = migration.split('\n').filter((l) => /^\('\d+',/.test(l));
    expect(rows.length).toBe(8847);
    expect(new Set(rows.map((l) => /^\('(\d+)'/.exec(l)![1])).size).toBe(8847);
    for (const l of rows) expect(l).toMatch(/,'(zelle|ach|credit|check|cashapp)',/);
    expect(migration).toContain('yoda_tech_id');
    expect(migration).toContain('INSERT INTO vendor_dispatcher_name');
    expect(migration).toContain("INSERT INTO vendor_dispatcher (vendor_id, principal_id, source)");
  });

  it('deletes nothing and manages no transaction of its own', () => {
    expect(migration).not.toMatch(/^\s*(DELETE|TRUNCATE|BEGIN|COMMIT)\b/im);
  });
});

describe('a payment request', () => {
  it('moves the technician’s last method and adds the requester to their dispatchers', () => {
    expect(paymentsSvc).toContain(
      "await notePaymentTechnician(tx, vendorId, input.recipient_name?.trim() ? null : input.method, actor)",
    );
    expect(vendorsSvc).toContain("VALUES ($1, $2, 'payment') ON CONFLICT DO NOTHING");
    expect(vendorsSvc).toContain('UPDATE vendor SET last_payment_method = $2, last_payment_at = now() WHERE id = $1');
  });

  it('the form’s default method is read off the technician', () => {
    expect(paymentsSvc).toContain('const lastMethod = await lastPaymentMethod(vendorId)');
  });
});

describe('payments read off ClickUp comments', () => {
  it('the comment’s phone is read', () => {
    const p = parsePprComment('PPR: Juan Moreno / (408) 555-0100 / ACH / ( Rout: 1, Acct: 2 ) / 371974764-DoorDash-J / $500');
    expect(p?.phone).toBe('(408) 555-0100');
    expect(parsePprComment('PPR: A / ACH / 1-X-J / $5')?.phone).toBeNull();
    expect(parsePprComment('PPR: A B / Zelle / a@b.com / 1-X-M / $10')?.phone).toBeNull();
  });

  it('the technician is matched by phone or added, with the work order’s dispatchers', () => {
    expect(inbound).toContain('recordClickUpTechnician');
    expect(vendorsSvc).toContain("SELECT fields->>'Assignee' AS assignee FROM task WHERE id = $1 FOR NO KEY UPDATE");
    expect(vendorsSvc).toContain("VALUES ($1, $2, '{}', 'tech', $3, $4)");
    expect(vendorsSvc).toContain('last_payment_at IS NULL OR last_payment_at < $3');
  });
});
