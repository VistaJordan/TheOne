import { Fragment, useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  createOriginText,
  describeEcotrakRefusal,
  ecotrakTransitionRefused,
  type ActivityEntry,
  type EcotrakTransitionVerdict,
  type WoFieldDescriptor,
  TEAMS_PAYMENT_STATUS_LABEL,
  type TeamsPaymentStatus,
} from '@theone/shared';
import { getWoFields, messageFileUrl } from '../../api/client';
import { DASH, feedTime, initials } from '../../lib/fields';
import {
  approvalAskText,
  approvalDecisionVerb,
  approvalRef,
  automationRef,
  describeVisitChange,
  formatValue,
  clientSystemLabel,
  labelOf,
  leftOutOf,
  nameOf,
  quoteChanges,
  unwrap,
  viaLabel,
  statusRequesterName,
} from '../../lib/auditFormat';
import { Icon } from '../Icon';
import { useAuth } from '../../auth/AuthProvider';

interface AuditTrailProps {
  entries: ActivityEntry[];
  loading?: boolean;
  error?: boolean;
}

/**
 * "Audit trail" tab — every write to this work order, as sentences:
 * who did what, from which value to which, and when. Field names come from
 * the same catalogue the Columns and Filter menus use, so renaming a field in
 * Admin renames it here too, on old entries as well as new. Admin › Audit log
 * is the same data across every work order.
 */
export function AuditTrail({ entries, loading, error }: AuditTrailProps) {
  const { actingAs } = useAuth();
  const isAdmin = Boolean(actingAs?.is_super_admin);
  const catalogue = useQuery({
    queryKey: ['wo-fields'],
    queryFn: getWoFields,
    staleTime: 5 * 60 * 1000,
  });
  const byKey = useMemo(
    () => new Map((catalogue.data?.fields ?? []).map((f) => [f.key, f])),
    [catalogue.data],
  );

  if (loading) return <div className="tab-empty"><span>Loading audit trail…</span></div>;

  if (error) {
    return (
      <div className="tab-empty">
        <Icon name="alert" size={22} />
        <b>Audit trail unavailable</b>
        <span>GET /api/activity did not respond.</span>
      </div>
    );
  }

  if (entries.length === 0) {
    return (
      <div className="tab-empty">
        <Icon name="list" size={22} />
        <b>Nothing logged yet</b>
        <span>Every change to this work order is recorded here.</span>
      </div>
    );
  }

  return (
    <ol className="audit">
      {entries.map((e) => {
        const who = e.actor?.display_name ?? 'System';
        // An automation signs its writes as the "Automations" service
        // principal, but the useful subject is the rule's own name — that is
        // what a reader wants to open. The avatar still carries the actor, so
        // the row is legibly machine-made either way.
        const auto = automationRef(e.after);
        // A field OBI filled in as the work order was added: OBI is the subject.
        const byObi = createOriginText(e.after)?.byObi === true;
        const subject = auto?.name ?? (byObi ? 'OBI' : who);
        return (
          <li className="audit-row" key={e.id}>
            <span
              className={`audit-av${byObi || e.actor?.kind === 'service' ? ' is-service' : ''}`}
              title={byObi ? `Added by ${who}` : who}
              aria-hidden="true"
            >
              {initials(byObi ? 'OBI' : who)}
            </span>
            <div className="audit-text">
              {auto?.name && isAdmin && auto.id
                ? (
                  <Link
                    className="audit-actor-link"
                    to={`/admin/automations?rule=${encodeURIComponent(auto.id)}`}
                    title={`${who} — open this rule`}
                  >
                    {subject}
                  </Link>
                )
                : <b>{subject}</b>}
              {' '}
              {describe(e, byKey)}
            </div>
            <time className="audit-time" dateTime={e.created_at}>{feedTime(e.created_at)}</time>
          </li>
        );
      })}
    </ol>
  );
}

// ── Sentences ────────────────────────────────────────────────────────────────

function describe(e: ActivityEntry, byKey: Map<string, WoFieldDescriptor>): ReactNode {
  const via = viaOf(e.after);

  switch (e.action) {
    case 'status_changed':
      return (
        <>
          changed <b>Status</b> from <Val>{nameOf(e.before, 'status_name')}</Val> to{' '}
          <Val>{nameOf(e.after, 'status_name')}</Val>
          {via}
          {requestNote(e)}
          {reasonNote(e.after)}
          {ecotrakNote(e.after)}
        </>
      );

    case 'routed':
      return (
        <>
          moved this work order to the <Val>{nameOf(e.after, 'list_name')}</Val> list
          {nameOf(e.before, 'list_name') !== DASH && (
            <> (from <Val>{nameOf(e.before, 'list_name')}</Val>)</>
          )}
          {via}
        </>
      );

    case 'field_updated': {
      // Pre-diff imports logged one row per file with the column names only.
      if (e.field === 'import') {
        const cols = (e.after?.columns as string[] | undefined) ?? [];
        return (
          <>
            updated {cols.length} field{cols.length === 1 ? '' : 's'} via import
            {cols.length > 0 && <>: {cols.map((c) => labelOf(c, byKey)).join(', ')}</>}
          </>
        );
      }
      const f = e.field ? byKey.get(e.field) : undefined;
      const label = e.field ? labelOf(e.field, byKey) : 'a field';
      const before = formatValue(unwrap(e.before), f);
      const after = formatValue(unwrap(e.after), f);
      if (before === DASH && after !== DASH) {
        return (<>set <b>{label}</b> to <Val>{after}</Val>{via}</>);
      }
      if (after === DASH && before !== DASH) {
        return (<>cleared <b>{label}</b> (was <Val>{before}</Val>){via}</>);
      }
      return (
        <>
          changed <b>{label}</b> from <Val>{before}</Val> to <Val>{after}</Val>
          {via}
        </>
      );
    }

    case 'created':
      return (
        <>
          created this work order
          {e.after?.source === 'import' && <span className="audit-via">via import</span>}
          {e.after?.source === 'intake' && <span className="audit-via">via the intake</span>}
          {e.after?.source === 'clickup' && (
            <span className="audit-via">{e.actor?.kind === 'service' ? 'from ClickUp' : 'with Import from ClickUp'}</span>
          )}
          {e.after?.source === 'email' && <span className="audit-via">from an email{typeof e.after?.email_source === 'string' ? ` (${e.after.email_source})` : ''}</span>}
          <LeftOut after={e.after} />
        </>
      );
    // 2026-12-23 · what ClickUp held and OBI did not take.
    case 'clickup_values_left_out':
      return (
        <>
          {e.after?.from === 'sync' ? 'synced this work order from ClickUp' : 'imported this work order from ClickUp'}
          <LeftOut after={e.after} />
        </>
      );
    case 'deleted':
      return <>moved this work order to Trash</>;
    case 'restored':
      return <>restored this work order from Trash</>;
    case 'comment_added': {
      // A decision's comment (0020 / 0025) says what it decided, so the row
      // reads "posted an internal update: approved the status change request
      // from A to B — note" rather than a bare "posted an internal update".
      const ref = approvalRef(e.after);
      return (
        <>
          posted {e.after?.client_visible ? 'a client-visible' : 'an internal'} message
          {ref && (
            <>
              : {approvalDecisionVerb(ref)} {approvalAskText(ref)}
              {ref.note ? <> — {ref.note}</> : null}
            </>
          )}
        </>
      );
    }
    // 0205 · what a deleted message said is readable here, and only here.
    case 'message_deleted': {
      const files = Array.isArray(e.before?.files) ? (e.before.files as { id: string; file_name: string }[]) : [];
      return (
        <>
          deleted an internal message{e.before?.body ? <>: “{String(e.before.body)}”</> : null}
          {files.map((f) => (
            <Fragment key={f.id}>
              {' '}
              <a href={messageFileUrl(String(e.before?.task_id), String(e.before?.comment_id), f.id)} target="_blank" rel="noreferrer">
                {f.file_name}
              </a>
            </Fragment>
          ))}
        </>
      );
    }
    case 'message_reaction':
      return e.after?.emoji ? (
        <>reacted {String(e.after.emoji)} to an internal message</>
      ) : (
        <>took back a reaction {String(e.before?.emoji ?? '')} on an internal message</>
      );
    // 0052 · the work order's own thread and its outbox.
    case 'message_edited':
      return (
        <>
          edited {e.after?.client_visible ? 'a client-visible' : 'an internal'} message
          {e.before?.client_visible !== e.after?.client_visible && (
            <> (was {e.before?.client_visible ? 'client-visible' : 'internal'})</>
          )}
        </>
      );
    case 'client_message_sent':
      return <>sent a message to the client on {clientSystemLabel(e.after?.target)}</>;
    case 'client_message_failed':
      return (
        <>
          could not send a message to the client on {clientSystemLabel(e.after?.target)}
          {e.after?.error ? <>: {String(e.after.error)}</> : null}
        </>
      );
    case 'client_message_received':
      return (
        <>
          received a message from the client
          {e.after?.external_author ? <> ({String(e.after.external_author)})</> : null} on{' '}
          {clientSystemLabel(e.after?.target)}
        </>
      );
    case 'tech_message_sent':
      return <>sent a text to the technician</>;
    case 'quote_created':
      return <>created the quote</>;
    case 'quote_updated': {
      // The snapshot says which parts moved; a money change also says where to.
      const changes = quoteChanges(e.before, e.after);
      const money = changes.find((c) => c.key === 'grand_total');
      return (
        <>
          revised the quote
          {changes.length > 0 && <>: {changes.map((c) => c.label.toLowerCase()).join(', ')}</>}
          {money && (
            <> (total from <Val>{money.from}</Val> to <Val>{money.to}</Val>)</>
          )}
        </>
      );
    }
    case 'quote_submitted':
      return <>submitted the quote for approval<QuoteKept after={e.after} /></>;
    case 'quote_submitted_for_correction':
      return <>submitted the quote for a manager's correction<QuoteKept after={e.after} /></>;
    case 'quote_sent':
      return <>sent the quote to the client<QuoteKept after={e.after} /></>;
    case 'quote_approved':
      return <>approved the quote<QuoteKept after={e.after} /></>;
    case 'quote_rejected':
      return <>rejected the quote</>;
    case 'work_order_shared':
      return <>shared the work order with <Val>{String(e.after?.with ?? 'someone')}</Val> as {e.after?.access === 'editor' ? 'an editor' : 'a viewer'}</>;
    case 'work_order_share_changed':
      return <>made <Val>{String(e.after?.with ?? 'someone')}</Val> {e.after?.access === 'editor' ? 'an editor' : 'a viewer'} of the work order</>;
    case 'work_order_unshared':
      return <>stopped sharing the work order with <Val>{String(e.before?.with ?? 'someone')}</Val></>;
    case 'quote_unlocked':
      return <>unlocked the quote and put it back to draft</>;
    case 'quote_bfi_proposed_removed':
      return <>marked the work order bill for incurred, which removed the proposed part of the quote<QuoteKept after={e.before} /></>;
    case 'quote_rate_changed': {
      // 2026-11-19 · a dispatcher's Request rate change, approved.
      const a = (e.after ?? {}) as { lines?: Array<{ description?: string; from?: number; to?: number }>; requested_by?: string | null; via?: string; trade_from?: string | null; trade_to?: string | null };
      const ls = Array.isArray(a.lines) ? a.lines : [];
      const usdOf = (n: unknown) => (typeof n === 'number' ? n.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : '—');
      return (
        <>
          changed the quote&rsquo;s rate{ls.length === 1 ? '' : 's'}
          {ls.map((l, i) => (
            <span key={i}>
              {i === 0 ? ': ' : '; '}
              {l.description || 'a line'} <Val>{usdOf(l.from)}</Val> → <Val>{usdOf(l.to)}</Val>
            </span>
          ))}
          {a.requested_by ? <> · requested by {a.requested_by}</> : null}
          {a.via === 'trade' ? <> · the trade changed from {a.trade_from || 'empty'} to {a.trade_to || 'empty'}</> : null}
        </>
      );
    }
    case 'payment_requested':
      return e.after?.auto_approved === true ? (
        <>requested a technician payment — approved as requested (the requester may approve this amount)</>
      ) : (
        <>requested a technician payment</>
      );
    case 'payment_approved':
      return <>approved a technician payment</>;
    case 'payment_rejected':
      return <>rejected a technician payment</>;
    case 'payment_held':
      return <>put a technician payment on hold</>;
    case 'payment_released':
      return <>released a technician payment from hold</>;
    case 'payment_sent_to_yoda':
      return <>sent a technician payment to Yoda</>;
    case 'payment_paid':
      return <>marked a technician payment paid</>;
    case 'payment_from_clickup':
      return <>filed a technician payment Yoda posted on ClickUp</>;
    // 0275 · a request read from the Teams group.
    case 'teams_payment': {
      const a = (e.after ?? {}) as { status?: TeamsPaymentStatus; payee?: string; amount?: number };
      const from = (e.before as { status?: TeamsPaymentStatus } | null)?.status;
      const amount = typeof a.amount === 'number' ? a.amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : '';
      const line = <><Val>{a.payee ?? 'a technician'}</Val> <Val>{amount}</Val></>;
      if (!from) return <>read a payment request from Teams: {line}{a.status && a.status !== 'requested' ? <> · {TEAMS_PAYMENT_STATUS_LABEL[a.status]}</> : null}</>;
      if (a.status && from !== a.status) return <>moved the payment request from Teams, {line}, from {TEAMS_PAYMENT_STATUS_LABEL[from]} to <Val>{TEAMS_PAYMENT_STATUS_LABEL[a.status]}</Val></>;
      return <>updated the payment request edited in Teams: {line}</>;
    }
    case 'teams_payment_in_cost':
      return e.after?.in_cost === true ? <>marked a payment from Teams as already in the cost</> : <>marked a payment from Teams as not in the cost</>;
    // Approval tasks (0026): the title says what was asked, the note why it
    // was decided that way.
    // A status change request (0025) reads as the ask itself — "requested a
    // status change from A to B" — so nobody has to open the task to know
    // what was asked; the other kinds keep their title.
    case 'approval_task_created': {
      const ref = approvalRef(e.after);
      if (ref?.type === 'status_change') {
        return (
          <>
            requested a status change
            {ref.from && ref.to ? <> from <Val>{ref.from}</Val> to <Val>{ref.to}</Val></> : null}
          </>
        );
      }
      // 0036, rule 7.1.1: the system put the new work order up for acceptance.
      if (ref?.type === 'wo_acceptance') {
        return <>put the work order in the Pending Acceptance queue</>;
      }
      return (
        <>
          raised an approval task
          {e.after?.title ? <>: <Val>{String(e.after.title)}</Val></> : null}
          {e.after?.rule ? <> (rule <Val>{String(e.after.rule)}</Val>)</> : null}
        </>
      );
    }
    case 'approval_task_updated': {
      const was = approvalRef(e.before);
      const ref = approvalRef(e.after);
      return (
        <>
          changed a status change request
          {was?.to ? <> from asking for <Val>{was.to}</Val></> : null}
          {ref?.to ? <> to asking for <Val>{ref.to}</Val></> : null}
        </>
      );
    }
    case 'visit_request_note_edited': {
      const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : 'empty');
      return (
        <>
          edited the {e.after?.action === 'check_in' ? 'check-in' : 'check-out'} note of a request: <Val>{text(e.before?.note)}</Val> → <Val>{text(e.after?.note)}</Val>
        </>
      );
    }
    case 'approval_task_claimed':
    case 'approval_task_held':
    case 'approval_task_released':
    case 'approval_task_approved':
    case 'approval_task_rejected':
    case 'approval_task_cancelled':
    case 'approval_task_acknowledged': {
      const ref = approvalRef(e.after);
      const acceptance = ref?.type === 'wo_acceptance';
      const verb =
        e.action === 'approval_task_claimed'
          ? 'claimed'
          : e.action === 'approval_task_held'
            ? 'put on hold'
            : e.action === 'approval_task_released'
              ? 'released the hold on'
          : e.action === 'approval_task_approved'
            ? acceptance ? 'accepted' : 'approved'
            : e.action === 'approval_task_rejected'
              ? 'rejected'
              : e.action === 'approval_task_cancelled'
                ? 'cancelled'
                : 'acknowledged the decision on';
      return (
        <>
          {verb}{' '}
          {ref ? (
            ref.type === 'status_change' ? (
              <>
                the status change request
                {ref.from && ref.to ? <> from <Val>{ref.from}</Val> to <Val>{ref.to}</Val></> : null}
              </>
            ) : acceptance ? (
              <>{e.action === 'approval_task_cancelled' ? 'the pending acceptance of the work order' : 'the work order'}</>
            ) : (
              <>an approval task{ref.title ? <>: <Val>{ref.title}</Val></> : null}</>
            )
          ) : (
            'an approval task'
          )}
          {ref?.note ? <> — {ref.note}</> : null}
        </>
      );
    }
    // Visits (0021): the snapshots say which visit and what moved.
    case 'visit_created':
    case 'visit_updated':
    case 'visit_deleted':
      return <>{describeVisitChange(e.before, e.after)}</>;
    default:
      return <>{e.action.replace(/_/g, ' ')}</>;
  }
}

/** The values that did not come in, each with its reason. */
function LeftOut({ after }: { after: ActivityEntry['after'] }) {
  const items = leftOutOf(after);
  if (items.length === 0) return null;
  return (
    <>
      . Left out:
      <ul>
        {items.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>
    </>
  );
}

function Val({ children }: { children: ReactNode }) {
  return <span className="audit-val">{children}</span>;
}

/** 2026-11-16 (UAT #10): a quote leaving draft is kept whole on its row
    (`after.quote`, quotes.ts snapshotQuote). The row says its total and folds
    out every line as it stood at that moment. Older rows carry none. */
function QuoteKept({ after }: { after: Record<string, unknown> | null | undefined }) {
  const snap = after?.quote as { grand_total?: unknown; lines?: unknown } | undefined;
  if (!snap || typeof snap !== 'object') return null;
  const lines = Array.isArray(snap.lines) ? (snap.lines as unknown[]).map(String) : [];
  const total = typeof snap.grand_total === 'number' ? snap.grand_total : null;
  return (
    <>
      {total != null && (
        <> (total <Val>{total.toLocaleString('en-US', { style: 'currency', currency: 'USD' })}</Val>)</>
      )}
      {lines.length > 0 && (
        <details className="audit-quote-kept">
          <summary>Quote as it stood · {lines.length} line{lines.length === 1 ? '' : 's'}</summary>
          <ul>
            {lines.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** 2026-10-30: a status change that went through a request names both
    people — "· requested by A · approved by B". */
function requestNote(e: ActivityEntry): ReactNode {
  const requester = statusRequesterName(e.after);
  if (!requester) return null;
  return (
    <span className="audit-via">
      {' '}· requested by <b>{requester}</b> · approved by <b>{e.actor?.display_name ?? 'System'}</b>
    </span>
  );
}

/** The reason a move into Invoiced Not Paid was given, on rows from 2026-12-10
    to 2026-12-27; the status no longer asks for one. */
function reasonNote(after: ActivityEntry['after']): ReactNode {
  const r = after?.reason;
  if (typeof r !== 'string' || !r.trim()) return null;
  return <span className="audit-via"> · Reason: “{r.trim()}”</span>;
}

/** Rules 2.6.3 / 2.7: the status_changed row carries `ecotrak` when Ecotrak
    would have refused the transition the move implies (warn mode let it
    through). Reads "· Ecotrak does not allow Accepted → Arrived (rule 2.6.3)". */
function ecotrakNote(after: ActivityEntry['after']): ReactNode {
  const v = after?.ecotrak as EcotrakTransitionVerdict | undefined;
  if (!v || !ecotrakTransitionRefused(v)) return null;
  return <span className="audit-ecotrak"> · {describeEcotrakRefusal(v)}</span>;
}

/**
 * "via import" / "via bulk". Automations say nothing here — the rule is the
 * sentence's subject instead (it reads "Change the status to … changed Status
 * from … to …"), so repeating it at the end would only be noise. A row written
 * before the rule was recorded has no name to promote, and keeps the actor's
 * own "Automations" as its subject.
 */
function viaOf(after: ActivityEntry['after']): ReactNode {
  if (automationRef(after)) return null;
  const origin = createOriginText(after);
  if (origin) return <span className="audit-via">{origin.text}</span>;
  const via = viaLabel(after);
  return via ? <span className="audit-via">via {via}</span> : null;
}
