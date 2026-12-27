/* "Previous payments on this work order" (comp: .tbl) — now the WO's payment
   LEDGER at Yoda parity: status, W9 / blacklist flags, pending-delete marker
   and the AP row actions.

   Sortable, newest-first by default. Method and purpose are rendered as LABELS,
   not raw column values: an AP ledger read by a dispatcher has to say "ACH ·
   Parts advance", not "ach"/"parts_advance".

   The footer totals only what has actually been PAID — a requested-but-unpaid
   row is money promised, not money out, and adding the two together is how a WO
   looks over-spent when it is not.

   0275 (Elise, 2026-12-27) · the requests read from the team's Teams group sit
   in the same list until Yoda pays them, then become part of the payment's own
   line. They are for information: no actions but "Already in the cost" (AP),
   and a footer line says what they add up to that the Cost does not hold. */

import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { CSSProperties } from 'react';
import {
  PAYMENT_PROCESS_PERM_KEY,
  PAYMENT_PURPOSE_LABEL,
  TEAMS_PAYMENT_STATUS_HINT,
  TEAMS_PAYMENT_STATUS_LABEL,
  type TeamsPaymentRequest,
  type TeamsPaymentStatus,
} from '@theone/shared';
import { methodLabel, setTeamsPaymentInCost } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import type { PaymentRequest, PaymentRequestStatus } from '../../api/client';
import { usd } from '../../lib/quoteTotals';
import { shortDate } from '../../lib/fields';
import { PaymentActions } from './PaymentActions';
import { Icon } from '../Icon';

type SortKey = 'date' | 'who' | 'method' | 'purpose' | 'status' | 'amount';

interface PaymentsTableProps {
  items: PaymentRequest[];
  loading: boolean;
  error: boolean;
  woNumber: string;
  totalPaid: number;
  /** 0275 · read from the Teams group, and their total beyond the Cost. */
  teams?: { items: TeamsPaymentRequest[]; not_in_cost: number };
  /** Show the AP action column (default on). */
  actions?: boolean;
}

export const PAYMENT_STATUS_LABEL: Record<PaymentRequestStatus, string> = {
  requested: 'Requested',
  approved: 'Approved',
  // Retired hand-off (0016 → 0028); a row that still carries it reads as approved.
  sent_to_yoda: 'Approved',
  paid: 'Paid',
  rejected: 'Rejected',
};

const STATUS_COLOR: Record<PaymentRequestStatus, string> = {
  requested: '#4466ff',
  approved: '#0f9d9f',
  sent_to_yoda: '#0f9d9f',
  paid: '#6bed5e',
  rejected: '#e05a5a',
};

export function PaymentStatusPill({ status, pendingDelete }: { status: PaymentRequestStatus; pendingDelete?: boolean }) {
  const style = { ['--pill' as string]: pendingDelete ? '#e0a22e' : STATUS_COLOR[status] } as CSSProperties;
  return (
    <span className="pill pill-sm" style={style} title={pendingDelete ? 'Delete requested — awaiting admin' : undefined}>
      <span className="pill-dot" aria-hidden="true" />
      <span className="pill-label">{pendingDelete ? 'Pending delete' : PAYMENT_STATUS_LABEL[status]}</span>
    </span>
  );
}

const TEAMS_COLOR: Record<TeamsPaymentStatus, string> = {
  requested: '#4466ff',
  pending: '#e0a22e',
  approved: '#0f9d9f',
  refused: '#e05a5a',
  paid_outside: '#6bed5e',
};

/** "371974764-DoorDash-J1" → "Job (J1)"; materials read as Parts. */
export function teamsPurposeLabel(r: Pick<TeamsPaymentRequest, 'purpose' | 'reference'>): string {
  const code = /-\s*([JMAD]\d*(?:\.\d+)?)\s*$/i.exec(r.reference)?.[1]?.toUpperCase() ?? r.purpose;
  return `${r.purpose === 'M' ? 'Parts' : code === 'J0.5' ? PAYMENT_PURPOSE_LABEL.D : PAYMENT_PURPOSE_LABEL[r.purpose]} (${code})`;
}

function TeamsRow({ r, woNumber, actions }: { r: TeamsPaymentRequest; woNumber: string; actions: boolean }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: () => setTeamsPaymentInCost(r.id, !r.in_cost),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wo-payments', woNumber] }),
  });
  const mayMark = can(PAYMENT_PROCESS_PERM_KEY, 'edit') && r.status !== 'refused';
  return (
    <tr className={r.status === 'refused' ? 'is-rejected' : undefined}>
      <td className="td-date">{shortDate(r.requested_at) ?? '—'}</td>
      <td className="td-who">
        {r.recipient}
        {r.requested_by && <span className="ctx-sub"> · asked by {r.requested_by}</span>}
      </td>
      <td>
        <span className="chip chip-sm">
          <Icon name="card" size={12} />
          {methodLabel(r.method)}
        </span>
      </td>
      <td>
        {teamsPurposeLabel(r)}
        {r.note && <span className="ctx-sub"> · {r.note}</span>}
      </td>
      <td>
        <span className="pill pill-sm" style={{ ['--pill' as string]: TEAMS_COLOR[r.status] } as CSSProperties} title={TEAMS_PAYMENT_STATUS_HINT[r.status]}>
          <span className="pill-dot" aria-hidden="true" />
          <span className="pill-label">{TEAMS_PAYMENT_STATUS_LABEL[r.status]}</span>
        </span>
        <span className="ctx-sub"> · from Teams{r.in_cost ? ' · already in the cost' : ''}</span>
        {actions && mayMark && (
          // Under the status, not in the last column: that one is off the edge
          // of the rail this table sits in.
          <div>
            <button
              type="button"
              className="linkbtn"
              disabled={m.isPending}
              title={r.in_cost ? 'Count it again in Not in the cost yet' : 'The Cost already counts this one: leave it out of Not in the cost yet'}
              onClick={() => m.mutate()}
            >
              {r.in_cost ? 'Not in the cost' : 'Already in the cost'}
            </button>
          </div>
        )}
        {m.isError && <span className="ctx-sub cu-err" role="alert"> {m.error instanceof Error ? m.error.message : 'That did not work.'}</span>}
      </td>
      <td className="td-amt">{usd(r.amount)}</td>
      {actions && <td className="td-actions" />}
    </tr>
  );
}

export function payeeLabel(item: PaymentRequest): string {
  return item.payee.name ?? (item.payee.vendor_id ? 'Vendor record' : 'Unnamed technician');
}

/** The compliance chips Yoda's payment list shows per row (COI, W9, blacklist). */
export function ComplianceChips({ item }: { item: PaymentRequest }) {
  const chips: { label: string; cls: string; title: string }[] = [];
  if (item.needs_w9) chips.push({ label: 'W9 needed', cls: 'chip-danger', title: 'Technician crossed $599 this year without a W9 on file' });
  if (item.payee.is_blacklisted) chips.push({ label: 'Blacklisted', cls: 'chip-danger', title: 'Vendor is blacklisted' });
  if (item.payee.insurance_expires_on && new Date(item.payee.insurance_expires_on) < new Date()) {
    chips.push({ label: 'COI expired', cls: 'chip-outline', title: `Insurance expired ${item.payee.insurance_expires_on}` });
  }
  if (chips.length === 0) return null;
  return (
    <>
      {chips.map((c) => (
        <span key={c.label} className={`chip chip-sm ${c.cls}`} title={c.title} style={{ marginLeft: 6 }}>
          <Icon name="alert" size={12} />
          {c.label}
        </span>
      ))}
    </>
  );
}

export function PaymentsTable({ items, loading, error, woNumber, totalPaid, teams, actions = true }: PaymentsTableProps) {
  const [sort, setSort] = useState<SortKey>('date');
  const [desc, setDesc] = useState(true);

  // A request Yoda paid is the payment's own line; the rest are lines of their own.
  const askedInTeams = useMemo(
    () => new Map((teams?.items ?? []).filter((r) => r.payment_request_id).map((r) => [r.payment_request_id!, r])),
    [teams],
  );
  const openInTeams = useMemo(() => (teams?.items ?? []).filter((r) => !r.payment_request_id), [teams]);
  const count = items.length + openInTeams.length;

  const rows = useMemo(() => {
    const teamsValue = (r: TeamsPaymentRequest): string | number => {
      switch (sort) {
        case 'who': return r.recipient.toLowerCase();
        case 'method': return r.method;
        case 'purpose': return r.purpose.toLowerCase();
        case 'status': return r.status;
        case 'amount': return r.amount;
        default: return r.requested_at;
      }
    };
    const value = (p: PaymentRequest): string | number => {
      switch (sort) {
        case 'who': return payeeLabel(p).toLowerCase();
        case 'method': return (p.method ?? '').toLowerCase();
        case 'purpose': return (p.purpose ?? '').toLowerCase();
        case 'status': return p.status;
        case 'amount': return p.amount;
        default: return p.created_at ?? '';
      }
    };
    const all = [
      ...items.map((p) => ({ p, t: null, v: value(p) })),
      ...openInTeams.map((t) => ({ p: null, t, v: teamsValue(t) })),
    ];
    return all.sort((a, b) => {
      const av = a.v;
      const bv = b.v;
      const cmp = av < bv ? -1 : av > bv ? 1 : 0;
      return desc ? -cmp : cmp;
    });
  }, [items, openInTeams, sort, desc]);

  const toggle = (key: SortKey) => {
    if (key === sort) setDesc((d) => !d);
    else {
      setSort(key);
      setDesc(key === 'date' || key === 'amount');
    }
  };

  const th = (key: SortKey, label: string, width: string, right = false) => (
    <th
      scope="col"
      className={right ? 'th-r' : undefined}
      style={{ width }}
      aria-sort={sort === key ? (desc ? 'descending' : 'ascending') : undefined}
    >
      <button type="button" className="sortbtn" onClick={() => toggle(key)}>
        {label}
        <Icon name={sort === key && !desc ? 'sort' : 'sort-down'} size={12} />
      </button>
    </th>
  );

  const cols = actions ? 7 : 6;

  return (
    <section className="card">
      <div className="card-head">
        <h2 className="card-title">Payments on this work order</h2>
        <span className="card-meta">
          {loading
            ? 'Loading…'
            : `${count} payment${count === 1 ? '' : 's'} · ${desc && sort === 'date' ? 'newest first' : 'sorted'}`}
        </span>
      </div>
      <div className="tbl-wrap">
        <table className="tbl">
          <caption className="sr">Payments requested and made on {woNumber}</caption>
          <thead>
            <tr>
              {th('date', 'Date', '12%')}
              {th('who', 'Recipient', '24%')}
              {th('method', 'Method', '11%')}
              {th('purpose', 'Purpose', '21%')}
              {th('status', 'Status', '12%')}
              {th('amount', 'Amount', '10%', true)}
              {actions && <th scope="col" style={{ width: '10%' }}><span className="sr">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan={cols}>Loading payments…</td></tr>}
            {error && !loading && (
              <tr><td colSpan={cols}>Could not load the payments on this work order.</td></tr>
            )}
            {!loading && !error && rows.length === 0 && (
              <tr><td colSpan={cols}>No payments have been requested on this work order yet.</td></tr>
            )}
            {!loading &&
              !error &&
              rows.map(({ p, t }) => t ? (
                <TeamsRow key={t.id} r={t} woNumber={woNumber} actions={actions} />
              ) : (
                <tr key={p.id} className={p.pending_delete ? 'is-pending-delete' : p.status === 'rejected' ? 'is-rejected' : undefined}>
                  <td className="td-date">{shortDate(p.created_at) ?? '—'}</td>
                  <td className="td-who">
                    {payeeLabel(p)}
                    {p.recipient_name && (
                      <span className="ctx-sub"> · paid to {p.recipient_name}{p.recipient_is_store ? ' (store)' : ''}</span>
                    )}
                    <ComplianceChips item={p} />
                  </td>
                  <td>
                    <span className="chip chip-sm">
                      <Icon name="card" size={12} />
                      {methodLabel(p.method)}
                    </span>
                  </td>
                  <td>
                    {p.purpose || '—'}
                    {p.rejection_note && <span className="ctx-sub"> · {p.rejection_note}</span>}
                    {p.overage_reason && (
                      <span className="ctx-sub" title={p.overage_reason}> · over NTE / quote: “{p.overage_reason}”</span>
                    )}
                    {p.hold && (
                      <span className="ctx-sub" title={p.hold.note ?? undefined}>
                        {' '}· On hold{p.hold.by ? ` by ${p.hold.by.display_name}` : ''}{p.hold.note ? `: “${p.hold.note}”` : ''}
                      </span>
                    )}
                  </td>
                  <td>
                    <PaymentStatusPill status={p.status} pendingDelete={p.pending_delete} />
                    {p.source === 'clickup' ? (
                      // 0169 · paid in Yoda, read from the ClickUp task.
                      <span className="ctx-sub" title="Paid in Yoda; filed from the payment comment on the ClickUp task">
                        {' '}· from ClickUp (Yoda)
                        {askedInTeams.get(p.id)?.requested_by && <> · asked by {askedInTeams.get(p.id)!.requested_by}</>}
                      </span>
                    ) : (
                      p.paid_by && p.status === 'paid' && <span className="ctx-sub"> · {p.paid_by.display_name}</span>
                    )}
                  </td>
                  <td className="td-amt">{usd(p.amount)}</td>
                  {actions && (
                    <td className="td-actions">
                      <PaymentActions item={p} compact />
                    </td>
                  )}
                </tr>
              ))}
          </tbody>
          <tfoot>
            <tr>
              <td className="tbl-foot-k" colSpan={cols - (actions ? 2 : 1)}>Total paid on this WO</td>
              <td className="td-amt">{usd(totalPaid)}</td>
              {actions && <td />}
            </tr>
            {(teams?.not_in_cost ?? 0) > 0 && (
              <tr>
                <td className="tbl-foot-k" colSpan={cols - (actions ? 2 : 1)} title="Requests and parts from Teams that the Cost field does not count yet. Refused ones are left out.">
                  Not in the cost yet
                </td>
                <td className="td-amt">{usd(teams!.not_in_cost)}</td>
                {actions && <td />}
              </tr>
            )}
          </tfoot>
        </table>
      </div>
    </section>
  );
}
