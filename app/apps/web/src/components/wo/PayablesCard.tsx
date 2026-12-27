/* The payment cards on the Finances tab (the Payment links card left on
   2026-11-03, Elise; both link fields are retired, 0121 and 0128):

     PaymentHistoryCard   every payment request on this WO, newest first, each
                          with its status (Requested / Approved / Paid /
                          Rejected), plus the "Request payment" entry point.

   The old rail-era mini card capped the ledger at three rows; the tab has the
   room to show all of it. */

import { Link } from 'react-router-dom';
import type { PaymentRequest, WoActionState } from '../../api/client';
import { payeeLabel, PAYMENT_STATUS_LABEL, teamsPurposeLabel } from '../payments/PaymentsTable';
import { methodLabel } from '../../api/client';
import { TEAMS_PAYMENT_STATUS_HINT, TEAMS_PAYMENT_STATUS_LABEL, type PaymentRequestStatus, type TeamsPaymentRequest, type TeamsPaymentStatus } from '@theone/shared';
import { shortDate } from '../../lib/fields';
import { usd } from '../../lib/quoteTotals';
import { Icon } from '../Icon';
import { useAuth } from '../../auth/AuthProvider';

/** Status → chip flavour. Rejected wears the danger tint; Paid the accent. */
const STATUS_CHIP: Record<PaymentRequestStatus, string> = {
  requested: 'chip-outline',
  approved: '',
  sent_to_yoda: '',
  paid: 'chip-accent',
  rejected: 'chip-danger',
};

const TEAMS_CHIP: Record<TeamsPaymentStatus, string> = {
  requested: 'chip-outline',
  pending: 'chip-warn',
  approved: '',
  refused: 'chip-danger',
  paid_outside: 'chip-accent',
};

interface PaymentHistoryCardProps {
  woNumber: string;
  items: PaymentRequest[];
  totalPaid: number | null;
  /** 0275 · the requests read from the Teams group. */
  teams?: { items: TeamsPaymentRequest[]; not_in_cost: number };
  loading: boolean;
  /** The WO-status gate for requesting a payment (G-W01). */
  requestAction?: WoActionState | null;
}

export function PaymentHistoryCard({ woNumber, items, totalPaid, teams, loading, requestAction }: PaymentHistoryCardProps) {
  // One Yoda has paid is the payment's own row below.
  const asked = (teams?.items ?? []).filter((r) => !r.payment_request_id);
  const count = items.length + asked.length;
  // 0015 · the entry point needs payments:create; the ledger needs only view.
  const canRequest = useAuth().can('payments', 'create');
  // WO-status gate (allowedWoActions): a blocked request renders LOCKED with
  // the reason rather than vanishing (§3.5).
  const blocked = requestAction ? !requestAction.allowed : false;
  const flagged = items.filter((p) => p.needs_w9 || p.pending_delete).length;

  return (
    <section className="card">
      <div className="card-head">
        <h2 className="card-title">Payment requests</h2>
        {!loading && count > 0 && (
          <span className="card-meta">
            {`${usd(totalPaid ?? 0)} paid${teams?.not_in_cost ? ` · ${usd(teams.not_in_cost)} not in the cost yet` : ''} · ${count} request${count === 1 ? '' : 's'}${flagged ? ` · ${flagged} flagged` : ''}`}
          </span>
        )}
      </div>

      {loading ? (
        <div className="empty-flat">Loading payables…</div>
      ) : count === 0 ? (
        <div className="empty-flat">No technician payments have been requested on this WO.</div>
      ) : (
        <ul className="payh">
          {asked.map((r) => (
            <li className="payh-row" key={r.id}>
              <span className="payh-when">{shortDate(r.requested_at) ?? '—'}</span>
              <span className="payh-who">
                <span className="payh-name">
                  {r.recipient}
                  {r.requested_by && <span className="payh-sub"> · asked by {r.requested_by}</span>}
                </span>
                <span className="payh-sub">{[teamsPurposeLabel(r), methodLabel(r.method), r.note, 'from Teams'].filter(Boolean).join(' · ')}</span>
              </span>
              <span className={`chip chip-sm ${TEAMS_CHIP[r.status]}`.trim()} title={TEAMS_PAYMENT_STATUS_HINT[r.status]}>
                {TEAMS_PAYMENT_STATUS_LABEL[r.status]}
              </span>
              <span className="payh-amt">{usd(r.amount)}</span>
            </li>
          ))}
          {items.map((p) => (
            <li className={`payh-row${p.pending_delete ? ' is-pending-delete' : ''}`} key={p.id}>
              <span className="payh-when">{shortDate(p.created_at) ?? '—'}</span>
              <span className="payh-who">
                <span className="payh-name">
                  {payeeLabel(p)}
                  {p.recipient_name && <span className="payh-sub"> · paid to {p.recipient_name}</span>}
                  {p.needs_w9 && (
                    <span className="chip chip-sm chip-danger" style={{ marginLeft: 6 }} title="Technician crossed $599 this year without a W9 on file">
                      W9
                    </span>
                  )}
                </span>
                {(p.purpose || p.method) && (
                  <span className="payh-sub">
                    {[p.purpose, methodLabel(p.method)].filter(Boolean).join(' · ')}
                  </span>
                )}
              </span>
              <span className={`chip chip-sm ${p.pending_delete ? 'chip-warn' : STATUS_CHIP[p.status]}`.trim()}>
                {p.pending_delete ? 'Pending delete' : PAYMENT_STATUS_LABEL[p.status]}
              </span>
              <span className="payh-amt">{usd(p.amount)}</span>
            </li>
          ))}
        </ul>
      )}

      {canRequest && (
        <div className="card-foot">
          {blocked ? (
            <>
              <span className="tipwrap">
                <button type="button" className="btn btn-sm btn-locked" tabIndex={0} aria-disabled="true" aria-describedby="lockTipPayReq">
                  <Icon name="lock" size={12} />
                  Request payment
                </button>
                <span className="tip tip-below" id="lockTipPayReq" role="tooltip">
                  <Icon name="lock" size={12} />
                  {requestAction?.reason}
                </span>
              </span>
              {items.length > 0 && (
                <Link className="btn btn-sm" to={`/work-orders/${encodeURIComponent(woNumber)}/request-payment`}>
                  <Icon name="list" size={12} />
                  View ledger
                </Link>
              )}
            </>
          ) : (
            <Link
              className="btn btn-sm"
              to={`/work-orders/${encodeURIComponent(woNumber)}/request-payment`}
            >
              <Icon name="dollar" size={12} />
              Request payment
            </Link>
          )}
        </div>
      )}
    </section>
  );
}
