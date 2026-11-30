/* /work-orders/:woNumber/request-payment — the technician payment request,
   at Yoda parity (PaymentEngine / payment-form).

   Hardened rules:

   · AMOUNT IS VALIDATED AS A RAW STRING. Sanitising before parseFloat approved
     "-500" as $500, "5e3" as $53 and "12.34.56" as $12.34. parseMoney() strips
     only currency chrome and then demands a full-string plain decimal — this is
     a money-releasing form, so anything else is an error, not a coercion.
   · THE WO STATUS GATES THE REQUEST (G-W01). A finished / canceled work order
     renders the submit control locked with the reason, never hidden.
   · W9 THRESHOLD (Yoda): a non-credit payment that takes the technician past
     $599 this year flags the W9 requirement live, before submit.
*/

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useLinkNav } from '../lib/linkNav';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiRequestError,
  PAYMENT_METHODS,
  getPaymentRequests,
  getVendorYtd,
  getWorkOrder,
  getWorkOrderMessages,
  paymentApprovalPreview,
  postPaymentRequest,
  searchVendors,
} from '../api/client';
import type { PaymentMethod, PaymentRequest, Vendor } from '../api/client';
import {
  PAYMENT_OVERAGE_REASON_CODE,
  PAYMENT_PURPOSE_CODES,
  PAYMENT_PURPOSE_LABEL,
  nextPurpose,
  purposeDisplayCode,
  usPhoneInputValue,
  usPhoneProblem,
  type PaymentPurposeCode,
} from '@theone/shared';
import { MONEY_MAX, PAYMENTS_PAGE_PERM_KEY } from '@theone/shared';
import { useCan } from '../auth/AuthProvider';
import { AppShell } from '../components/AppShell';
import { CopyButton } from '../components/CopyButton';
import { Icon } from '../components/Icon';
import { PaymentsTable } from '../components/payments/PaymentsTable';
import {
  PaymentAddressFields,
  addressErrors,
  blankAddress,
  toPaymentAddress,
} from '../components/payments/PaymentAddressFields';
import type { AddressDraft } from '../components/payments/PaymentAddressFields';
import { VendorPicker } from '../components/payments/VendorPicker';
import { OverageReasonDialog } from '../components/payments/OverageReasonDialog';
import { parseMoney, usd } from '../lib/quoteTotals';
import { deriveSite } from '../lib/woDerive';
import { useInvalidateObligations } from '../hooks/useObligations';
import { statusToneSolid } from '../lib/statusTone';

interface Payee {
  vendor_id: string | null;
  name: string;
  phone: string | null;
  is_w9_present: boolean | null;
  is_blacklisted: boolean | null;
  source: 'quo' | 'prior' | 'picked';
}

/** Yoda: a running total above $599 per technician + company + year needs a W9. */
const W9_THRESHOLD = 599;

export function RequestPaymentPage() {
  const { woNumber = '' } = useParams<{ woNumber: string }>();
  return <RequestPayment woNumber={woNumber} />;
}

/** The payment request form. Its own page (/work-orders/:wo/request-payment),
    and since 2026-11-05 (Elise) also the body of the work order's Finances tab
    (`embedded`), like the quote builder on the Quote tab: no AppShell, no
    breadcrumb, no page header; `railTop` (the Finances card) heads the rail. */
export function RequestPayment({
  woNumber,
  embedded = false,
  railTop,
}: {
  woNumber: string;
  embedded?: boolean;
  railTop?: ReactNode;
}) {
  const { linkTo } = useLinkNav();
  const queryClient = useQueryClient();
  const invalidateObligations = useInvalidateObligations();
  const canOpenPaymentsPage = useCan()(PAYMENTS_PAGE_PERM_KEY, 'view');

  const woQuery = useQuery({
    queryKey: ['work-orders', 'detail', woNumber],
    queryFn: () => getWorkOrder(woNumber),
    enabled: woNumber.length > 0,
  });

  const paymentsKey = ['wo-payments', woNumber] as const;
  const paymentsQuery = useQuery({
    queryKey: paymentsKey,
    queryFn: () => getPaymentRequests(woNumber),
    enabled: woNumber.length > 0,
  });

  // The WO's linked technician: the vendor on its Quo conversation, falling back
  // to whoever an earlier payable on this WO was paid to.
  const messagesQuery = useQuery({
    queryKey: ['wo-messages', woNumber],
    queryFn: () => getWorkOrderMessages(woNumber),
    enabled: woNumber.length > 0,
  });

  const items = useMemo(() => paymentsQuery.data?.items ?? [], [paymentsQuery.data]);

  const linkedPayee: Payee | null = useMemo(() => {
    const vendor = messagesQuery.data?.quo.conversation?.vendor;
    if (vendor) {
      return { vendor_id: vendor.id, name: vendor.name, phone: vendor.phone, is_w9_present: null, is_blacklisted: null, source: 'quo' };
    }
    const prior = items.find((p) => p.payee.vendor_id || p.payee.name);
    if (prior) {
      return {
        vendor_id: prior.payee.vendor_id,
        name: prior.payee.name ?? 'Vendor on this work order',
        phone: prior.payee.phone,
        is_w9_present: prior.payee.is_w9_present,
        is_blacklisted: prior.payee.is_blacklisted,
        source: 'prior',
      };
    }
    return null;
  }, [messagesQuery.data, items]);

  // ── Form state ─────────────────────────────────────────────────────────────
  const [mode, setMode] = useState<'linked' | 'search' | 'manual'>('linked');
  const [picked, setPicked] = useState<Vendor | null>(null);
  const [manualName, setManualName] = useState('');
  const [manualPhone, setManualPhone] = useState('');
  const [phoneTouched, setPhoneTouched] = useState(false);
  // 0083 (#24): J (Job), M (Materials) or A (Assessment); the server numbers
  // repeats on the work order (J, J1, J2…).
  const [purpose, setPurpose] = useState<PaymentPurposeCode | ''>('');
  const [amount, setAmount] = useState('');
  const [amountTouched, setAmountTouched] = useState(false);
  // Elise, 2026-11-03: the method this technician was last paid by, else credit.
  const [method, setMethod] = useState<PaymentMethod>('credit');
  // The technician the method was picked by hand for — a pick sticks until
  // the technician changes.
  const [methodPickedFor, setMethodPickedFor] = useState<string | null>(null);
  const [address, setAddress] = useState<AddressDraft>(blankAddress);
  const [addressTouched, setAddressTouched] = useState(false);
  const [note, setNote] = useState('');
  const [recipientOpen, setRecipientOpen] = useState(false);
  const [recipientName, setRecipientName] = useState('');
  const [recipientPhone, setRecipientPhone] = useState('');
  const [recipientIsStore, setRecipientIsStore] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<PaymentRequest | null>(null);
  // Elise, 2026-10-28: the API's sentence when this payment takes Cost past
  // the NTE or the approved quote — the popup that asks for the reason.
  const [overage, setOverage] = useState<string | null>(null);

  // No linked technician → open straight on the search.
  useEffect(() => {
    if (!messagesQuery.isLoading && !paymentsQuery.isLoading && linkedPayee === null && mode === 'linked') setMode('search');
  }, [messagesQuery.isLoading, paymentsQuery.isLoading, linkedPayee, mode]);

  const payee: Payee | null =
    mode === 'manual'
      ? null
      : mode === 'search'
        ? picked
          ? { vendor_id: picked.id, name: picked.name, phone: picked.phone, is_w9_present: picked.is_w9_present, is_blacklisted: picked.is_blacklisted, source: 'picked' }
          : null
        : linkedPayee;

  const wo = woQuery.data;
  const actionState = wo?.actions?.['payment.request'] ?? null;
  const woBlocked = actionState ? !actionState.allowed : false;

  // Yoda GetReciepientTotal — this year's non-credit payments to the technician.
  const ytdQuery = useQuery({
    queryKey: ['vendor-ytd', payee?.vendor_id, wo?.billing_entity],
    queryFn: () => getVendorYtd(payee?.vendor_id as string, wo?.billing_entity ?? null),
    enabled: !!payee?.vendor_id,
    staleTime: 30_000,
  });

  // Default the method per technician: their last one, else credit (a manual
  // payee, or one never paid). A method picked by hand for them is kept.
  const payeeKey = mode === 'manual' ? 'manual' : (payee?.vendor_id ?? payee?.name ?? null);
  const defaultMethod: PaymentMethod | null = !payee?.vendor_id
    ? 'credit'
    : ytdQuery.data
      ? (ytdQuery.data.last_method ?? 'credit')
      : null;
  useEffect(() => {
    if (defaultMethod === null || methodPickedFor === payeeKey) return;
    setMethod(defaultMethod);
    setAddressTouched(false);
  }, [defaultMethod, payeeKey, methodPickedFor]);
  const methodHint = PAYMENT_METHODS.find((m) => m.value === method)?.hint ?? '';

  const parsedAmount = parseMoney(amount);
  // The API takes at most MONEY_MAX ($9,999,999.99); say so here rather than
  // let the submit come back with a refusal about the format.
  const amountTooLarge = !Number.isNaN(parsedAmount) && parsedAmount > MONEY_MAX;
  const amountValid = !Number.isNaN(parsedAmount) && !amountTooLarge;
  const amountError = (amountTouched || amountTooLarge) && !amountValid;
  const purposeValid = purpose !== '';
  // What the server will store for it — shown so a repeat is no surprise.
  const nextCode = purpose === '' ? null : nextPurpose(purpose, items.map((p) => p.purpose));
  // Elise, 2026-11-03: a new vendor's phone must be a real US number.
  const phoneProblem = mode === 'manual' ? usPhoneProblem(manualPhone) : null;
  const phoneError = phoneTouched && manualPhone.trim().length > 0 ? phoneProblem : null;
  const payeeValid =
    mode === 'manual'
      ? manualName.trim().length > 0 && phoneProblem === null
      : payee !== null;
  const addrErrs = addressErrors(method, address);
  const addressValid = Object.keys(addrErrs).length === 0;
  const blacklisted = payee?.is_blacklisted === true;
  const valid = amountValid && purposeValid && payeeValid && addressValid && !blacklisted && !woBlocked;

  const ytdTotal = ytdQuery.data?.total ?? 0;
  const projected = ytdTotal + (amountValid && method !== 'credit' ? parsedAmount : 0);
  const needsW9 = payee !== null && payee.is_w9_present !== true && method !== 'credit' && projected > W9_THRESHOLD;

  const helpText = woBlocked
    ? (actionState?.reason ?? 'Not allowed in this work-order status')
    : blacklisted
      ? 'This technician is blacklisted — AP cannot pay them'
      : !payeeValid
        ? mode === 'manual' && manualName.trim().length > 0
          ? manualPhone.trim().length > 0
            ? 'Enter a valid US phone number to submit'
            : 'Add the technician’s phone to submit'
          : 'Name the technician to submit'
        : !purposeValid
          ? 'Pick the purpose to submit'
          : !amountValid
            ? amountTooLarge
              ? `The amount can be at most $${MONEY_MAX.toLocaleString('en-US', { minimumFractionDigits: 2 })}`
              : 'Enter an amount to submit'
            : 'Complete the payout details to submit';

  // 0122: one key per request being filled in, renewed by Request another, so
  // a second click or a retry is answered with the request already filed.
  // Elise, 2026-11-19 · a manager raising a payment within their own limit
  // approves it as they raise it, so the button says "Approve payment". The
  // API answers with the same tests it applies on submit (band, Zelle / Cash
  // App, nothing past the NTE or the quote), a moment after typing stops.
  const [previewAmount, setPreviewAmount] = useState<number | null>(null);
  useEffect(() => {
    const t = window.setTimeout(() => setPreviewAmount(amountValid && parsedAmount > 0 ? parsedAmount : null), 350);
    return () => window.clearTimeout(t);
  }, [amountValid, parsedAmount]);
  const preview = useQuery({
    queryKey: ['payment-approval-preview', woNumber, previewAmount, method],
    queryFn: () => paymentApprovalPreview(woNumber, previewAmount as number, method),
    enabled: previewAmount !== null,
    staleTime: 30_000,
  });
  const selfApproves = previewAmount !== null && preview.data?.self_approves === true;
  const submitKey = useRef<string>(crypto.randomUUID());
  // Set on the click itself: isPending only lands on the next render, which a
  // fast double click beats.
  const sending = useRef(false);

  const submitMutation = useMutation({
    mutationFn: (overageReason: string | null = null) =>
      postPaymentRequest(woNumber, {
        submit_key: submitKey.current,
        ...(mode === 'manual'
          ? { vendor_id: null, payee_name: manualName.trim(), payee_phone: manualPhone.trim() }
          : {
              vendor_id: payee?.vendor_id ?? null,
              // Falls back to the manual pair when the linked technician came
              // from a prior payable that had no vendor record behind it.
              payee_name: payee?.vendor_id ? null : (payee?.name ?? null),
              payee_phone: payee?.vendor_id ? null : (payee?.phone ?? null),
            }),
        purpose,
        amount: parsedAmount,
        method,
        payment_address: toPaymentAddress(method, address),
        note: note.trim() === '' ? null : note.trim(),
        recipient_name: recipientOpen && recipientName.trim() !== '' ? recipientName.trim() : null,
        recipient_phone: recipientOpen && recipientPhone.trim() !== '' ? recipientPhone.trim() : null,
        recipient_is_store: recipientOpen && recipientIsStore,
        ...(overageReason ? { overage_reason: overageReason } : {}),
      }),
    onSettled: () => {
      sending.current = false;
    },
    onSuccess: (res) => {
      setSubmitted(res.item);
      setSubmitError(null);
      setOverage(null);
      void queryClient.invalidateQueries({ queryKey: paymentsKey });
      void queryClient.invalidateQueries({ queryKey: ['work-orders', 'detail', woNumber] });
      void queryClient.invalidateQueries({ queryKey: ['vendor-ytd'] });
      // S5: a new request starts the payment_processing clock.
      invalidateObligations();
    },
    onError: (err) => {
      if (
        err instanceof ApiRequestError &&
        (err.details as { code?: string } | null)?.code === PAYMENT_OVERAGE_REASON_CODE
      ) {
        setOverage(err.message);
        setSubmitError(null);
        return;
      }
      setSubmitError(
        err instanceof ApiRequestError ? err.message : 'The payment request could not be submitted.',
      );
    },
  });

  const send = (overageReason: string | null) => {
    if (sending.current) return;
    sending.current = true;
    submitMutation.mutate(overageReason);
  };

  const resetForAnother = () => {
    submitKey.current = crypto.randomUUID();
    setSubmitted(null);
    setPurpose('');
    setAmount('');
    setAmountTouched(false);
    setAddressTouched(false);
    setNote('');
  };

  // ── Chrome ─────────────────────────────────────────────────────────────────
  const woHref = `/work-orders/${encodeURIComponent(woNumber)}`;
  const breadcrumb = (
    <nav className="crumbs" aria-label="Breadcrumb">
      <button type="button" className="crumb-back" aria-label={`Back to ${woNumber}`} {...linkTo(woHref)}>
        <Icon name="arrow-l" size={14} />
      </button>
      <Link className="crumb" to="/">Work Orders</Link>
      <span className="crumb-sep" aria-hidden="true">/</span>
      <Link className="crumb is-id" to={woHref}>{woNumber}</Link>
      <span className="crumb-sep" aria-hidden="true">/</span>
      <span className="crumb-cur" aria-current="page">Request payment</span>
    </nav>
  );

  const shell = (children: ReactNode) =>
    embedded ? (
      <div className="pay pay-embedded">{children}</div>
    ) : (
    <AppShell active="Work Orders" breadcrumb={breadcrumb}>
      <div className="canvas-inner pay">{children}</div>
    </AppShell>
    );

  if (woQuery.isLoading && !embedded) {
    return shell(<div className="wo-state"><b>Loading {woNumber}…</b></div>);
  }

  const site = wo ? deriveSite(wo) : null;
  const totalPaid = paymentsQuery.data?.total_paid ?? 0;
  const totalRequested = paymentsQuery.data?.total_requested ?? 0;
  const thisAmount = amountValid ? parsedAmount : null;

  return shell(
    <>
      {/* ══ Context header (read-only, from the WO) ══════════════════════ */}
      {embedded ? (
        woBlocked && (
          <div className="callout callout-lock">
            <Icon name="lock" size={14} />
            <span>
              <b>Payment requests are closed on this work order.</b> {actionState?.reason}. Existing
              requests can still be processed by AP below.
            </span>
          </div>
        )
      ) : (
      <section className="card pghead">
        <div className="pghead-top">
          <div className="pghead-idline">
            <h1 className="pg-title">Request payment</h1>
            {/* Elise, 2026-11-03: the work order's number and client, the
                status and trade beside them — no context strip under it. */}
            <span className="extref">
              <span className="extref-v">{woNumber}</span>
              <CopyButton value={woNumber} label="Copy work order number" size={12} />
            </span>
            {wo?.client && <span className="pghead-client">{wo.client}</span>}
            <span className="chip chip-accent">
              <Icon name="dollar" size={12} />
              Technician payment
            </span>
            {wo && (
              <span className="chip chip-sm chip-outline" title="Work-order status">
                <span className="pill-dot" aria-hidden="true" style={{ background: statusToneSolid(wo.status.name, wo.status.group) }} />
                {wo.status.name}
              </span>
            )}
            {wo?.trade && (
              <span className="chip chip-sm chip-outline" title="Trade">
                <Icon name="user" size={12} />
                {wo.trade}
              </span>
            )}
          </div>
          <div className="pghead-actions">
            <Link className="btn" to={woHref}>
              <Icon name="arrow-l" size={14} />
              Back to work order
            </Link>
          </div>
        </div>

        {woBlocked && (
          <div className="callout callout-lock" style={{ marginTop: 12 }}>
            <Icon name="lock" size={14} />
            <span>
              <b>Payment requests are closed on this work order.</b> {actionState?.reason}. Existing
              requests can still be processed by AP below.
            </span>
          </div>
        )}
      </section>
      )}

      <div className="pay-grid">
        {/* ══ Main column — the request form ═══════════════════════════ */}
        <div className="col-main">
          <section className="card">
            <div className="card-head">
              <h2 className="card-title">Payment request</h2>
              <span className="card-meta"><span className="req" aria-hidden="true">*</span> required</span>
            </div>

            {/* (1) Technician */}
            <section className="fsec">
              <div className="fsec-head">
                <span className="fsec-n" aria-hidden="true">1</span>
                <h3 className="fsec-title">Technician</h3>
                <span className="fsec-note">Who performed the work</span>
              </div>
              <div className="fsec-body">
                <div className="field">
                  <span className="flabel" id="lbl-vendor">
                    Vendor record <span className="req" aria-hidden="true">*</span>
                    <span className="sr">(required)</span>
                  </span>

                  {mode === 'manual' ? (
                    <div className="frow">
                      <div className="field">
                        <label className="flabel" htmlFor="payee-name">
                          Technician name <span className="req" aria-hidden="true">*</span>
                        </label>
                        <input
                          className="finput"
                          id="payee-name"
                          type="text"
                          value={manualName}
                          onChange={(e) => setManualName(e.target.value)}
                        />
                      </div>
                      <div className={`field${phoneError ? ' is-error' : ''}`}>
                        <label className="flabel" htmlFor="payee-phone">
                          Phone <span className="req" aria-hidden="true">*</span>
                          <span className="sr">(required)</span>
                        </label>
                        <input
                          className="finput"
                          id="payee-phone"
                          type="tel"
                          inputMode="tel"
                          value={manualPhone}
                          aria-invalid={phoneError ? true : undefined}
                          aria-describedby={phoneError ? 'payee-phone-err' : undefined}
                          onChange={(e) => setManualPhone(usPhoneInputValue(e.target.value))}
                          onBlur={() => setPhoneTouched(true)}
                        />
                        {phoneError && (
                          <p className="ferr" id="payee-phone-err">
                            <Icon name="alert-circle" size={12} />
                            {phoneError}
                          </p>
                        )}
                      </div>
                    </div>
                  ) : null}
                  {mode === 'manual' && (
                    <ManualPayeeHint
                      phone={phoneProblem === null ? manualPhone : ''}
                      onUse={(v) => {
                        setPicked(v);
                        setMode('search');
                      }}
                    />
                  )}
                  {mode === 'manual' ? null : payee ? (
                    <div className={`vpick${blacklisted ? ' is-blocked' : ''}`} role="group" aria-labelledby="lbl-vendor">
                      <div className="vpick-top">
                        <span className="chip chip-outline">
                          <Icon name="truck" size={12} />
                          External vendor
                        </span>
                        <span className="chip chip-accent chip-sm">
                          <Icon name="check" size={12} />
                          Selected
                        </span>
                        {payee.is_w9_present === false && (
                          <span className="chip chip-sm chip-outline" title="No W9 on file for this vendor">No W9 on file</span>
                        )}
                        {blacklisted && (
                          <span className="chip chip-sm chip-danger"><Icon name="alert" size={12} />Blacklisted</span>
                        )}
                      </div>
                      <div className="vpick-name">{payee.name}</div>
                      <div className="vpick-sub">
                        {[wo?.trade, site?.addressLines[site.addressLines.length - 1]]
                          .filter(Boolean)
                          .join(' · ') || 'Linked to this work order'}
                      </div>
                      <div className="vpick-foot">
                        <span className="vpick-phone">
                          <Icon name="phone" size={14} />
                          <span className="mono">{payee.phone ?? 'No number on file'}</span>
                        </span>
                        <span className="ro-chip">
                          <Icon name="lock" size={12} />
                          {payee.source === 'quo'
                            ? 'Auto-filled from the work order’s technician'
                            : payee.source === 'prior'
                              ? 'From an earlier payment on this WO'
                              : 'Picked from the vendor list'}
                        </span>
                        {ytdQuery.data && (
                          <span className="ro-chip" title="Non-credit payments to this technician this calendar year">
                            <Icon name="history" size={12} />
                            YTD {usd(ytdQuery.data.total)}{wo?.billing_entity ? ` · ${wo.billing_entity}` : ''}
                          </span>
                        )}
                      </div>
                    </div>
                  ) : (
                    <VendorPicker
                      trade={wo?.trade ?? null}
                      onPick={(v) => {
                        setPicked(v);
                        setMode('search');
                      }}
                      onManual={(prefill) => {
                        // UAT #7: what was searched for carries over.
                        if (prefill.name) setManualName(prefill.name);
                        if (prefill.phone) setManualPhone(usPhoneInputValue(prefill.phone));
                        setMode('manual');
                      }}
                    />
                  )}

                  {(payee || mode === 'manual') && (
                    <div className="fallback">
                      <Icon name="user-plus" size={14} />
                      {mode !== 'manual' && (
                        <button type="button" className="linkbtn" onClick={() => { setPicked(null); setMode('search'); }}>
                          Pay a different technician
                        </button>
                      )}
                      {mode !== 'manual' && <span aria-hidden="true"> · </span>}
                      <button type="button" className="linkbtn" onClick={() => setMode(mode === 'manual' ? (linkedPayee ? 'linked' : 'search') : 'manual')}>
                        {mode === 'manual'
                          ? linkedPayee ? `Pay ${linkedPayee.name} — the technician linked to this work order` : 'Search the vendor list instead'
                          : 'Technician not in the vendor list? Enter a name and phone manually'}
                      </button>
                    </div>
                  )}
                </div>

                <div className="frow">
                  <div className="field">
                    <label className="flabel" htmlFor="purpose">
                      Purpose <span className="req" aria-hidden="true">*</span>
                      <span className="sr">(required)</span>
                    </label>
                    <div className="selwrap">
                      <select
                        className="fselect"
                        id="purpose"
                        value={purpose}
                        onChange={(e) => setPurpose(e.target.value as PaymentPurposeCode | '')}
                      >
                        <option value="">Pick one…</option>
                        {PAYMENT_PURPOSE_CODES.map((c) => (
                          <option key={c} value={c}>
                            {purposeDisplayCode(c)} — {PAYMENT_PURPOSE_LABEL[c]}
                          </option>
                        ))}
                      </select>
                      <span className="sel-chev" aria-hidden="true"><Icon name="chev-d" size={14} /></span>
                    </div>
                    <p className="fhelp">
                      <Icon name="info" size={12} />
                      {purpose === 'D'
                        ? 'A deposit paid ahead of the job is filed as J0.5, so the job payments after it stay J, J1, J2…'
                        : nextCode && nextCode !== purpose
                        ? `${woNumber} already has a ${PAYMENT_PURPOSE_LABEL[purpose as PaymentPurposeCode].toLowerCase()} payment — this one is filed as ${nextCode}.`
                        : 'Shown to AP and on this work order’s payment ledger. Repeats are numbered J1, J2…; describe the work in the note.'}
                    </p>
                  </div>
                  <div className={`field${amountError ? ' is-error' : ''}`}>
                    <label className="flabel" htmlFor="amount">
                      Amount <span className="req" aria-hidden="true">*</span>
                      <span className="sr">(required)</span>
                    </label>
                    <div className="amtwrap">
                      <span className="amt-cur" aria-hidden="true">$</span>
                      <input
                        className="amt-in"
                        id="amount"
                        type="text"
                        inputMode="decimal"
                        value={amount}
                        aria-invalid={amountError ? true : undefined}
                        aria-describedby={amountError ? 'amount-err' : undefined}
                        onChange={(e) => setAmount(e.target.value)}
                        onBlur={() => setAmountTouched(true)}
                      />
                    </div>
                    {amountError && (
                      <p className="ferr" id="amount-err">
                        <Icon name="alert-circle" size={12} />
                        {amountTooLarge
                          ? `The amount can be at most $${MONEY_MAX.toLocaleString('en-US', { minimumFractionDigits: 2 })}`
                          : 'Enter an amount greater than $0'}
                      </p>
                    )}
                  </div>
                </div>

                {needsW9 && (
                  <div className="callout w9-alert" role="status">
                    <Icon name="alert" size={14} />
                    <span>
                      <b>W9 needed.</b>{' '}
                      {amountValid
                        ? `This payment takes ${payee?.name ?? 'the technician'} to ${usd(projected)} this year`
                        : `${payee?.name ?? 'The technician'} is already at ${usd(ytdTotal)} this year`}
                      {wo?.billing_entity ? ` with ${wo.billing_entity}` : ''} — past the ${W9_THRESHOLD} threshold
                      with no W9 on file. AP will hold it until the W9 lands; credit-card payments don&rsquo;t count.
                    </span>
                  </div>
                )}
              </div>
            </section>

            {/* (2) Payment method */}
            <section className="fsec">
              <div className="fsec-head">
                <span className="fsec-n" aria-hidden="true">2</span>
                <h3 className="fsec-title">Payment method</h3>
                <span className="fsec-note">How AP sends the money</span>
              </div>
              <div className="fsec-body">
                <div className="frow">
                  <div className="field">
                    <label className="flabel" htmlFor="method">
                      Method <span className="req" aria-hidden="true">*</span>
                      <span className="sr">(required)</span>
                    </label>
                    <div className="selwrap">
                      <select
                        className="fselect"
                        id="method"
                        aria-describedby={methodHint ? 'method-help' : undefined}
                        value={method}
                        onChange={(e) => {
                          setMethod(e.target.value as PaymentMethod);
                          setMethodPickedFor(payeeKey);
                          setAddressTouched(false);
                        }}
                      >
                        {PAYMENT_METHODS.map((m) => (
                          <option key={m.value} value={m.value}>{m.label}</option>
                        ))}
                      </select>
                      <span className="sel-chev" aria-hidden="true">
                        <Icon name="chev-d" size={14} />
                      </span>
                    </div>
                    {methodHint && (
                      <p className="fhelp" id="method-help">
                        <Icon name="info" size={12} />
                        {methodHint}
                      </p>
                    )}
                  </div>
                  <div className="field">
                    <span className="flabel" id="lbl-sendsto">
                      Sends to <span className="opt">(read-only)</span>
                    </span>
                    <div className="ro" role="group" aria-labelledby="lbl-sendsto">
                      <Icon name="card" size={14} />
                      <span className="ro-v">
                        {payeeValid
                          ? `${PAYMENT_METHODS.find((m) => m.value === method)?.label} · ${recipientOpen && recipientName.trim() ? recipientName.trim() : (mode === 'manual' ? manualName.trim() : payee?.name)}`
                          : 'Name the technician first'}
                      </span>
                    </div>
                    <p className="fhelp">
                      <Icon name="lock" size={12} />
                      {recipientOpen && recipientName.trim() ? 'The alternate recipient below.' : 'The technician on this request.'}
                    </p>
                  </div>
                </div>

                <div onBlur={() => setAddressTouched(true)}>
                  <PaymentAddressFields method={method} value={address} showErrors={addressTouched} onChange={setAddress} />
                </div>
              </div>
            </section>

            {/* (3) Attachments & notes */}
            <section className="fsec">
              <div className="fsec-head">
                <span className="fsec-n" aria-hidden="true">3</span>
                <h3 className="fsec-title">Attachments &amp; notes</h3>
                <span className="fsec-note">Receipt or invoice image</span>
              </div>
              <div className="fsec-body">
                <div className="field">
                  <span className="flabel" id="lbl-drop">
                    Attachments <span className="opt">(optional, but AP approves faster with a receipt)</span>
                  </span>
                  {/* File storage lands in a later sprint — the dropzone ships
                      visibly disabled rather than accepting a file it would drop
                      on the floor. */}
                  <button
                    type="button"
                    className="drop"
                    disabled
                    aria-labelledby="lbl-drop"
                    title="Coming in a later sprint"
                  >
                    <Icon name="upload" size={22} />
                    <span className="drop-t">Drop a receipt or invoice here, or browse files</span>
                    <span className="drop-s">JPG, PNG or PDF · up to 10 MB each — coming in a later sprint</span>
                  </button>
                </div>
                <div className="field">
                  <label className="flabel" htmlFor="ap-note">
                    Note for AP <span className="opt">(optional)</span>
                  </label>
                  <textarea
                    className="ftext"
                    id="ap-note"
                    placeholder="Anything AP needs to know before releasing this payment…"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </div>
              </div>
            </section>

            {/* (4) Recipient (optional) */}
            <section className="fsec">
              <div className="fsec-head">
                <span className="fsec-n" aria-hidden="true">4</span>
                <h3 className="fsec-title">Recipient</h3>
                <span className="chip chip-outline chip-sm" style={{ marginLeft: 6 }}>Optional</span>
                <span className="fsec-note">Defaults to the technician above</span>
              </div>
              <div className="fsec-body">
                {recipientOpen ? (
                  <>
                    <div className="frow">
                      <div className="field">
                        <label className="flabel" htmlFor="recipient">
                          Send payment to <span className="opt">(instead of the technician)</span>
                        </label>
                        <input
                          className="finput"
                          id="recipient"
                          type="text"
                          placeholder="Name of the alternate payee"
                          value={recipientName}
                          onChange={(e) => setRecipientName(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label className="flabel" htmlFor="recipient-phone">
                          Recipient phone <span className="opt">{recipientIsStore ? '(not needed for a store)' : '(optional)'}</span>
                        </label>
                        <input
                          className="finput"
                          id="recipient-phone"
                          type="tel"
                          value={recipientPhone}
                          disabled={recipientIsStore}
                          onChange={(e) => setRecipientPhone(e.target.value)}
                        />
                      </div>
                    </div>
                    <label className="ck">
                      <input type="checkbox" checked={recipientIsStore} onChange={(e) => setRecipientIsStore(e.target.checked)} />
                      <span>This is a store / business, not a person (Yoda IsStore)</span>
                    </label>
                    <p className="fhelp">
                      <Icon name="info" size={12} />
                      Payments to an alternate recipient do not count toward the technician&rsquo;s W9 threshold.{' '}
                      <button
                        type="button"
                        className="linkbtn"
                        onClick={() => {
                          setRecipientOpen(false);
                          setRecipientName('');
                          setRecipientPhone('');
                          setRecipientIsStore(false);
                        }}
                      >
                        Pay the technician instead
                      </button>
                    </p>
                  </>
                ) : (
                  <button type="button" className="addrow" onClick={() => setRecipientOpen(true)}>
                    <Icon name="user-plus" />
                    <span>
                      Add recipient
                      <span className="addrow-sub">Send payment to someone other than the technician</span>
                    </span>
                    <span style={{ marginLeft: 'auto', display: 'inline-flex', color: 'var(--ink-3)' }}>
                      <Icon name="plus" size={14} />
                    </span>
                  </button>
                )}
              </div>
            </section>

            {/* Submit bar */}
            <div className="submitbar">
              <span className="autosave">
                {submitted && (
                  <>
                    <Icon name="check-circle" size={12} />
                    {submitted.auto_approved
                      ? submitted.approved_by?.id
                        ? 'Payment approved by you · with AP to pay'
                        : 'Submitted · approved as requested · with AP to pay'
                      : 'Submitted · in the AP queue'}
                    {submitted.needs_w9 ? ' · W9 needed' : ''}
                  </>
                )}
              </span>
              <div className="submit-right">
                {/* §3.5 — the decision lives elsewhere and says so: the
                    Payments tab is where this request gets approved and paid. */}
                {/* 0108: only for someone with the Payments page — the
                    dispatchers see payments on the work order alone. */}
                {canOpenPaymentsPage && (
                  <span className="locked">
                    <Link className="btn" to="/payments">
                      <Icon name="card" size={14} />
                      Open Payments
                    </Link>
                    <span className="locked-cap">
                      <Icon name="info" size={12} />
                      Approved and paid from the Payments tab
                    </span>
                  </span>
                )}

                {!valid && !submitted && (
                  <span className="submit-help" id="submit-help">
                    <Icon name={woBlocked || blacklisted ? 'lock' : 'alert'} size={14} />
                    {helpText}
                  </span>
                )}

                {submitted ? (
                  <button type="button" className="btn btn-lg" onClick={resetForAnother}>
                    <Icon name="plus" size={14} />
                    Request another
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`btn btn-lg ${woBlocked || blacklisted ? 'btn-locked' : 'btn-primary'}${submitMutation.isPending ? ' is-busy' : ''}`}
                    aria-disabled={!valid || submitMutation.isPending ? true : undefined}
                    aria-describedby={!valid ? 'submit-help' : undefined}
                    onClick={() => {
                      setAmountTouched(true);
                      setAddressTouched(true);
                      if (valid) send(null);
                    }}
                  >
                    <Icon name={woBlocked || blacklisted ? 'lock' : selfApproves ? 'check' : 'send'} size={14} className="btn-ic" />
                    <span className="spin" aria-hidden="true" />
                    <span className="btn-txt">{selfApproves ? 'Approve payment' : 'Submit payment request'}</span>
                  </button>
                )}
              </div>
              {submitError && !overage && (
                <p className="ferr" style={{ flexBasis: '100%' }}>
                  <Icon name="alert-circle" size={12} />
                  {submitError}
                </p>
              )}
              {overage && (
                <OverageReasonDialog
                  message={overage}
                  busy={submitMutation.isPending}
                  error={submitError}
                  onSubmit={(reason) => {
                    setSubmitError(null);
                    send(reason);
                  }}
                  onCancel={() => {
                    setOverage(null);
                    setSubmitError(null);
                  }}
                />
              )}
            </div>
          </section>

        </div>

        {/* ══ Right rail ═══════════════════════════════════════════════ */}
        <aside className="rail">
          {railTop}
          <section className="card">
            <div className="card-head">
              <h2 className="card-title">Money on this WO</h2>
              {wo?.billing_entity && <span className="card-meta">{wo.billing_entity}</span>}
            </div>
            <dl className="kvlist">
              <div className="kvrow">
                <dt>Client NTE</dt>
                <dd>{wo?.nte == null ? '—' : usd(wo.nte)}</dd>
              </div>
              <div className="kvrow">
                <dt>Paid to technician</dt>
                <dd>{usd(totalPaid)}</dd>
              </div>
              <div className="kvrow">
                <dt>This request</dt>
                <dd className={thisAmount == null ? 'is-none' : undefined}>
                  {thisAmount == null ? 'No amount entered' : usd(thisAmount)}
                </dd>
              </div>
              <div className="kvrow is-total">
                <dt>Payables total</dt>
                <dd>{usd(totalRequested + (submitted ? 0 : (thisAmount ?? 0)))}</dd>
              </div>
            </dl>
          </section>

          {/* Elise, 2026-11-05: the payments on this work order and their
              status, under the money (no Request status card, no step-by-step
              history). */}
          <PaymentsTable
            items={items}
            loading={paymentsQuery.isLoading}
            error={paymentsQuery.isError}
            woNumber={woNumber}
            totalPaid={totalPaid}
          />
        </aside>
      </div>
    </>,
  );
}

/** UAT #7 (2026-11-16): a new technician is saved to the vendor list when the
    request is submitted. While the phone is being typed, a vendor already on
    file under that number is offered instead (the API would link to it
    anyway), so nobody is entered twice. */
function ManualPayeeHint({ phone, onUse }: { phone: string; onUse: (v: Vendor) => void }) {
  const digits = phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  const lookup = useQuery({
    queryKey: ['vendors', 'search', 'phone', digits],
    queryFn: () => searchVendors(digits, null),
    enabled: digits.length === 10,
    staleTime: 30_000,
  });
  const match = (lookup.data?.items ?? []).find(
    (v) => (v.phone ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '') === digits,
  );
  if (match) {
    return (
      <div className="callout" style={{ marginTop: 8 }}>
        <Icon name="info" size={14} />
        <span>
          This number is on file as <b>{match.name}</b>.{' '}
          <button type="button" className="linkbtn" onClick={() => onUse(match)}>
            Pay {match.name}
          </button>
        </span>
      </div>
    );
  }
  return (
    <p className="fhelp" style={{ marginTop: 6 }}>
      <Icon name="user-plus" size={12} /> Saved to the vendor list as a technician when you submit — next time they come up in the search.
    </p>
  );
}
