/* The per-row AP actions (Yoda payment-list buttons): approve, pay (verify),
   reject, change method, delete / confirm-delete / reject-delete, edit.
   Role-gated controls render LOCKED with a tooltip (§3.5), never hidden. The
   reason sheets (reject / delete) are inline so the row never loses context. */

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ApiRequestError,
  PAYMENT_METHODS,
  approvePaymentRequest,
  confirmDeletePaymentRequest,
  convertPaymentMethod,
  deletePaymentRequest,
  payPaymentRequest,
  rejectDeletePaymentRequest,
  rejectPaymentRequest,
} from '../../api/client';
import type { PaymentMethod, PaymentRequest } from '../../api/client';
import { OVERAGE_REASON_MIN, PAYMENT_PROCESS_PERM_KEY, mayApproveOverNtePayment, overNteApproverLabel } from '@theone/shared';
import { useAuth } from '../../auth/AuthProvider';
import { Icon } from '../Icon';

interface Props {
  item: PaymentRequest;
  /** Compact = icon buttons in a table row; full = labelled buttons in the queue. */
  compact?: boolean;
  onChanged?: () => void;
}

type Sheet = 'reject' | 'delete' | 'method' | 'nte' | null;

export function PaymentActions({ item, compact = false, onChanged }: Props) {
  // 0015 · three grants, one per half of the lifecycle (mirrors services/payments.ts):
  //   payments:approve          approve / reject
  //   payments/process:edit     pay / change method / delete
  //   payments/process:delete   confirm or keep a pending delete (admin)
  const { can, actingAs } = useAuth();
  // 2026-12-29 · or this request, because they are assigned to its work order.
  const canApprove = can('payments', 'approve') || item.can_decide === true;
  const isAp = can(PAYMENT_PROCESS_PERM_KEY, 'edit');
  const isAdmin = can(PAYMENT_PROCESS_PERM_KEY, 'delete');
  const isOwner = actingAs?.id != null && item.requested_by?.id === actingAs.id;
  const queryClient = useQueryClient();

  const [sheet, setSheet] = useState<Sheet>(null);
  const [reason, setReason] = useState('');
  const [method, setMethod] = useState<PaymentMethod>(item.method);
  const [error, setError] = useState<string | null>(null);

  const done = () => {
    setSheet(null);
    setReason('');
    setError(null);
    void queryClient.invalidateQueries({ queryKey: ['wo-payments'] });
    void queryClient.invalidateQueries({ queryKey: ['payments'] });
    void queryClient.invalidateQueries({ queryKey: ['payment-queue'] });
    void queryClient.invalidateQueries({ queryKey: ['work-orders', 'detail'] });
    // Pay adds to Cost (and deleting a paid one takes it off): the record's
    // Cost card on the right rail reads the record, not the detail.
    void queryClient.invalidateQueries({ queryKey: ['wo-record'] });
    // The ledger on the work order and its audit trail show the same row.
    void queryClient.invalidateQueries({ queryKey: ['wo-activity'] });
    void queryClient.invalidateQueries({ queryKey: ['wo-feed'] });
    void queryClient.invalidateQueries({ queryKey: ['approvals'] });
    onChanged?.();
  };
  const fail = (err: unknown) => setError(err instanceof ApiRequestError ? err.message : 'The action failed.');

  const approve = useMutation({
    mutationFn: () => approvePaymentRequest(item.id, sheet === 'nte' ? reason.trim() : null),
    onSuccess: done,
    onError: fail,
  });
  const pay = useMutation({ mutationFn: () => payPaymentRequest(item.id), onSuccess: done, onError: fail });
  const reject = useMutation({ mutationFn: () => rejectPaymentRequest(item.id, reason.trim()), onSuccess: done, onError: fail });
  const convert = useMutation({ mutationFn: () => convertPaymentMethod(item.id, method), onSuccess: done, onError: fail });
  const del = useMutation({ mutationFn: () => deletePaymentRequest(item.id, reason.trim()), onSuccess: done, onError: fail });
  const confirmDel = useMutation({ mutationFn: () => confirmDeletePaymentRequest(item.id), onSuccess: done, onError: fail });
  const rejectDel = useMutation({ mutationFn: () => rejectDeletePaymentRequest(item.id), onSuccess: done, onError: fail });

  const busy = [approve, pay, reject, convert, del, confirmDel, rejectDel].some((m) => m.isPending);
  const open = item.status === 'requested' || item.status === 'approved' || item.status === 'sent_to_yoda';
  const canDelete = item.status === 'requested' || item.status === 'rejected' ? isOwner || isAp : isAp || isOwner;
  // Rule 1.5.2: while an NTE override waits on a manager, the moves that let
  // money out are on hold — the API refuses them with a 409, this says so first.
  const hold = item.nte_override_open;
  const HOLD = 'On hold — the NTE override on this work order has to be decided first';
  // 0083 (#5 / #7): this payment would go past the NTE or the approved quote —
  // the click raises the hold for a manager and is refused (409).
  const moneyHold = item.money_hold;
  // 0083 (D2): the requester neither approves nor pays their own request; a
  // super admin may (the API logs it as self-approved).
  const ownLock =
    isOwner && actingAs?.is_super_admin !== true
      ? 'You requested this payment — someone else has to approve and pay it (maker ≠ checker)'
      : null;

  const btn = (
    label: string,
    icon: Parameters<typeof Icon>[0]['name'],
    onClick: () => void,
    opts: { danger?: boolean; primary?: boolean; locked?: string | null; title?: string } = {},
  ) => {
    if (opts.locked) {
      return (
        <span className="tipwrap" key={label}>
          <button type="button" className={`btn btn-sm btn-locked${compact ? ' btn-icon' : ''}`} tabIndex={0} aria-disabled="true" aria-label={label} title={opts.locked}>
            <Icon name="lock" size={12} />
            {!compact && label}
          </button>
          <span className="tip tip-below" role="tooltip"><Icon name="lock" size={12} />{opts.locked}</span>
        </span>
      );
    }
    return (
      <button
        key={label}
        type="button"
        className={`btn btn-sm${opts.primary ? ' btn-primary' : ''}${opts.danger ? ' btn-danger' : ''}${compact ? ' btn-icon' : ''}${busy ? ' is-busy' : ''}`}
        aria-disabled={busy ? true : undefined}
        aria-label={label}
        title={opts.title ?? label}
        onClick={() => !busy && onClick()}
      >
        <Icon name={icon} size={12} />
        {!compact && label}
      </button>
    );
  };

  const apLock = isAp ? null : 'Requires the payments/process permission (AP)';
  const approveLock = canApprove ? null : 'Requires payment approval rights';
  // 0090 (rule 6.2.3): the amount's band names the roles that may approve
  // it ($500–3,000 TL / ATL, $3,000 and over AM); the API answers 403.
  // 2026-11-09 (Elise): the same goes for Reject.
  const tierLock =
    item.tier && !item.tier.allowed
      ? `${item.tier.label}: needs a role allowed for this amount`
      : null;
  const adminLock = isAdmin ? null : 'Requires admin';
  // 2026-11-03 (Elise): above the client NTE an Account Manager approves it
  // with a reason, whatever the band — that click also decides the NTE
  // override, so the NTE hold does not lock it; the approved quote still may.
  const aboveNte = item.above_nte;
  // 2026-11-14 (Elise): under $500 a TL / ATL may approve it too.
  const nteApproverLock = mayApproveOverNtePayment(actingAs?.role, actingAs?.is_super_admin === true, Number(item.amount))
    ? null
    : `Above the client NTE — ${overNteApproverLabel(Number(item.amount))} approves it`;
  // 2026-11-17 (Elise): a manager whose band covers the amount approves or
  // pays it themselves — their own request included — without AP's grant
  // (the API's mayPayDirectly). `tier.allowed` is that band (and the
  // Zelle / Cash App rule) read for this viewer.
  const bandManager = canApprove && item.tier != null && item.tier.allowed;
  const approveLocked = aboveNte
    ? approveLock ?? nteApproverLock ?? item.approve_hold
    : approveLock ?? tierLock ?? (hold ? HOLD : null) ?? moneyHold;
  const payLocked = bandManager
    ? (item.status === 'requested' && aboveNte
        ? 'Above the client NTE — approve it with the reason first, then pay it'
        : null) ??
      (hold ? HOLD : null) ??
      moneyHold
    : apLock ??
      (item.status === 'requested' ? 'Approve the request first — paying needs an approved request' : null) ??
      ownLock ??
      (hold ? HOLD : null) ??
      moneyHold;

  return (
    <div className={`pay-actions${compact ? ' is-compact' : ''}`}>
      {item.pending_delete ? (
        <>
          <span className="chip chip-sm chip-danger" title={item.delete_reason ?? ''}>
            <Icon name="alert" size={12} />
            Pending delete
          </span>
          {btn('Confirm delete', 'trash', () => confirmDel.mutate(), { danger: true, locked: adminLock })}
          {btn('Keep', 'refresh', () => rejectDel.mutate(), { locked: adminLock })}
        </>
      ) : (
        <>
          {item.status === 'requested' &&
            btn('Approve', 'check', () => (aboveNte ? setSheet(sheet === 'nte' ? null : 'nte') : approve.mutate()), {
              locked: approveLocked,
            })}
          {/* AP pays an approved request; a manager within their band pays it
              straight away (2026-11-17), which approves it too. */}
          {open && btn('Mark paid', 'dollar', () => pay.mutate(), {
            primary: true,
            locked: payLocked,
            title:
              bandManager && item.status === 'requested'
                ? 'Approve and pay in one step — stamps you as approver and payer and rolls the amount into the WO cost'
                : 'Yoda “Verify” — stamps the payer and rolls the amount into the WO cost',
          })}
          {open && btn('Reject', 'x', () => setSheet(sheet === 'reject' ? null : 'reject'), { danger: true, locked: approveLock ?? (aboveNte ? nteApproverLock : tierLock) })}
          {item.status !== 'paid' && btn('Change method', 'swap', () => setSheet(sheet === 'method' ? null : 'method'), { locked: apLock })}
          {btn('Delete', 'trash', () => setSheet(sheet === 'delete' ? null : 'delete'), {
            danger: true,
            locked: canDelete ? null : 'Only the requester or AP can delete',
            title: item.status === 'paid' || item.status === 'approved' ? 'Processed payment — delete needs an admin to confirm' : 'Delete this request',
          })}
        </>
      )}

      {sheet === 'nte' && (
        <div className="pay-sheet">
          <label className="flabel" htmlFor={`nte-${item.id}`}>Why approve it over the NTE? <span className="req" aria-hidden="true">*</span></label>
          <input className="finput" id={`nte-${item.id}`} value={reason} onChange={(e) => setReason(e.target.value)} />
          <p className="fhelp">
            <Icon name="info" size={12} />
            {item.overage_reason
              ? `Requester’s reason: ${item.overage_reason}. `
              : ''}
            This also approves the NTE override and is posted on the work order as an internal update.
          </p>
          <div className="sheet-f">
            <button type="button" className="btn btn-sm" onClick={() => setSheet(null)}>Cancel</button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              aria-disabled={reason.trim().length < OVERAGE_REASON_MIN ? true : undefined}
              onClick={() => reason.trim().length >= OVERAGE_REASON_MIN && !busy && approve.mutate()}
            >
              Approve
            </button>
          </div>
        </div>
      )}
      {sheet === 'reject' && (
        <div className="pay-sheet">
          <label className="flabel" htmlFor={`rej-${item.id}`}>Reason for the requester <span className="req" aria-hidden="true">*</span></label>
          <input className="finput" id={`rej-${item.id}`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why AP is not paying this" />
          <div className="sheet-f">
            <button type="button" className="btn btn-sm" onClick={() => setSheet(null)}>Cancel</button>
            <button type="button" className="btn btn-sm btn-danger" aria-disabled={reason.trim() === '' ? true : undefined} onClick={() => reason.trim() && reject.mutate()}>Reject</button>
          </div>
        </div>
      )}
      {sheet === 'delete' && (
        <div className="pay-sheet">
          <label className="flabel" htmlFor={`del-${item.id}`}>Deletion reason <span className="req" aria-hidden="true">*</span></label>
          <input className="finput" id={`del-${item.id}`} value={reason} onChange={(e) => setReason(e.target.value)} />
          <p className="fhelp">
            <Icon name="info" size={12} />
            {item.status === 'paid'
              ? 'Paid rows are flagged for an admin to confirm; the cost roll-up is reversed on confirmation.'
              : item.status === 'approved'
                ? 'Approved rows are flagged for an admin to confirm.'
                : 'Deletes immediately.'}
          </p>
          <div className="sheet-f">
            <button type="button" className="btn btn-sm" onClick={() => setSheet(null)}>Cancel</button>
            <button type="button" className="btn btn-sm btn-danger" aria-disabled={reason.trim() === '' ? true : undefined} onClick={() => reason.trim() && del.mutate()}>Delete</button>
          </div>
        </div>
      )}
      {sheet === 'method' && (
        <div className="pay-sheet">
          <label className="flabel" htmlFor={`meth-${item.id}`}>New method</label>
          <div className="selwrap">
            <select className="fselect" id={`meth-${item.id}`} value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
              {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
            <span className="sel-chev" aria-hidden="true"><Icon name="chev-d" size={14} /></span>
          </div>
          <p className="fhelp"><Icon name="info" size={12} />Payout details for the old method are cleared.</p>
          <div className="sheet-f">
            <button type="button" className="btn btn-sm" onClick={() => setSheet(null)}>Cancel</button>
            <button type="button" className="btn btn-sm btn-primary" aria-disabled={method === item.method ? true : undefined} onClick={() => method !== item.method && convert.mutate()}>Change</button>
          </div>
        </div>
      )}
      {error && (
        <p className="ferr" style={{ flexBasis: '100%' }}>
          <Icon name="alert-circle" size={12} />
          {error}
        </p>
      )}
    </div>
  );
}
