import { MessageLines } from './MessageLines';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  STATUS_PERM_KEY,
  checkEcotrakTransition,
  isOnSiteStatusName,
  describeOnSiteMoveProblem,
  onSiteMoveProblem,
  describeEcotrakRefusal,
  describeStatusGate,
  quoteGateMissing,
  quoteSubmitted,
  ecotrakTransitionRefused,
  partsGateMet,
  REOPEN_REQUIRED_MESSAGE,
  handMoveProblem,
  isCompletedLockStatus,
  mayMoveCompleted,
  isCancelStatusName,
  requestableStatuses,
  statusGateFor,
  statusGateTag,
  statusMoveNeedsNoApproval,
  statusApprovalNeedsNote,
  statusMoveNeedsReason,
  statusMoveNeedsScheduledDate,
  mayMoveToApprovedDirectly,
  STATUS_ORDER_PORTAL_LABEL,
  checkStatusOrder,
  statusOrderPortal,
  statusOrderRefused,
  type GateCheck,
  type OpsPending,
  type StatusGate,
  type StatusRef,
} from '@theone/shared';
import { ApiRequestError, getStatuses, patchStatus, requestStatusChange } from '../api/client';
import { useActingRole, useAuth } from '../auth/AuthProvider';
import { ApprovedMoveDialog } from './ApprovedMoveDialog';
import { StatusReasonDialog } from './StatusReasonDialog';
import { ScheduledDateDialog } from './ScheduledDateDialog';
import { useInvalidateObligations } from '../hooks/useObligations';
import { bucketStatuses, useStatusGroups } from '../lib/statusGroups';
import { StatusCircle } from './StatusCircle';
import { StatusPill } from './StatusPill';

/** 2026-12-01 (Elise): the panel floats above the page (a portal on the body,
    fixed to the trigger) so a list's scroll box no longer cuts it off; it
    opens upward when there is more room above, and reaches to EDGE_GAP_PX
    from the edge of the window. */
const EDGE_GAP_PX = 12;
const MIN_HEIGHT_PX = 240;

/**
 * What the viewer may do with the status (0025, rule 2.4.1):
 *   direct   work_orders/status:edit    — the pick moves it
 *   request  work_orders/status:create  — the pick asks a manager
 *   none     neither                    — no menu at all
 */
export type StatusMenuMode = 'direct' | 'request' | 'none';

export function useStatusMenuMode(): StatusMenuMode {
  const { can } = useAuth();
  if (can(STATUS_PERM_KEY, 'edit')) return 'direct';
  if (can(STATUS_PERM_KEY, 'create')) return 'request';
  return 'none';
}

interface StatusChangeMenuProps {
  woId: string;
  current: StatusRef;
  /** Replace the default pill trigger (the detail header uses a button). The
      mode is handed over so the trigger can read "Request status change". */
  renderTrigger?: (api: { open: boolean; toggle: () => void; mode: StatusMenuMode }) => ReactNode;
  /** 2026-11-19 · move directly whatever the role says (an OP Admin's interim rights). */
  forceDirect?: boolean;
  /** Anchor the popover to the right edge — for triggers near the viewport edge. */
  align?: 'left' | 'right';
  /** The work order's current Ecotrak status (the `Ecotrak Status` bag key),
      when the caller has it. Rules 2.6.3 / 2.7: a pick Ecotrak would refuse
      is marked before the click; the API decides whether it goes through. */
  ecotrakStatus?: unknown;
  /** Rules 11.2.1 / 11.2.2 / 11.3.x, when the caller knows: `quoteFilled`
      false = the quote is missing or empty (null = unknown, no tag);
      `partsValue` = the Parts Required bag value; `visitComplete` = a visit
      has both stamps; `opsPending` = what Ops Completed still needs. A pick the gate
      would refuse is tagged before the click; the API is still the judge
      and answers 409 with the sentence. */
  gateHints?: GateHints;
  /** BRD 2.7: the work order's `Client Portal Type`, when the caller has it.
      Only the statuses its portal's steps allow are offered; no portal (or
      not passed) = every status, and the API is still the judge. */
  portalType?: unknown;
  /** The Scheduled Date on file, when the caller has it. */
  scheduledDate?: unknown;
}

export interface GateHints {
  quoteFilled?: boolean | null;
  /** 11.2.1 (2026-10-22): the quote's status (null = no quote; omitted =
      unknown, no tag) and how many approved Before pictures the work order holds
      (null = not loaded yet, no tag). */
  quoteStatus?: string | null;
  /** Approved files filed as Before (2026-12-20: Quote Ready needs one). */
  approvedBeforePhotos?: number | null;
  partsValue?: unknown;
  /** 2026-12-02 · the "Technician buys the materials" tick. */
  techBuys?: unknown;
  visitComplete?: boolean | null;
  /** In Done: what Ops Completed still needs (undefined = not loaded yet, no
      tag). Null = the work order is not in Done. */
  opsPending?: OpsPending | null;
  /** 2026-11-30: the types of visits checked in and not yet checked out
      (omitted = unknown, no tag). A hint; the API reads every visit. */
  openVisitTypes?: readonly unknown[];
}

/** What the hints say the gate would find missing, or null when the pick
    may go ahead as far as the caller knows. An unknown hint never tags. */
function hintedBlock(gate: StatusGate, h: GateHints, target: string): { missing: GateCheck[] } | null {
  if (gate === 'quote') {
    const missing = quoteGateMissing({
      quoteFilled: h.quoteFilled !== false,
      quoteSubmitted: h.quoteStatus === undefined ? true : quoteSubmitted(h.quoteStatus),
      approvedBeforePhotos: h.approvedBeforePhotos ?? 1,
    });
    return missing.length > 0 ? { missing } : null;
  }
  if (gate === 'parts') return 'partsValue' in h && !partsGateMet(target, h.partsValue, h.techBuys) ? { missing: [] } : null;
  if (gate === 'done') return h.visitComplete === false ? { missing: ['visit'] } : null;
  if (gate === 'ops') return h.opsPending && h.opsPending.missing.length > 0 ? { missing: h.opsPending.missing } : null;
  return h.opsPending === undefined || h.opsPending?.done_before_ops ? null : { missing: ['ops_completed'] };
}

/** Click the trigger → dropdown of all statuses (grouped) → PATCH (or, for a
    dispatcher, POST a request) → invalidate. */
export function StatusChangeMenu({
  woId,
  current,
  renderTrigger,
  align = 'left',
  ecotrakStatus,
  gateHints,
  portalType,
  scheduledDate,
  forceDirect = false,
}: StatusChangeMenuProps) {
  // 2026-11-19 · an OP Admin on the job moves the status directly while
  // OBI → Ecotrak is off (the API's oaInterimFor; WorkOrderDetail.oa_interim).
  const roleMode = useStatusMenuMode();
  // 2026-12-24 (Elise): from Dispatcher Completed on the status is locked but
  // for whoever may move completed work orders: no menu, no request.
  const { actingAs } = useAuth();
  const mayMove = mayMoveCompleted(actingAs?.perms, actingAs?.is_super_admin === true);
  const completedLock = isCompletedLockStatus(current.name) && !mayMove;
  const mode: StatusMenuMode = completedLock ? 'none' : forceDirect ? 'direct' : roleMode;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();
  const invalidateObligations = useInvalidateObligations();
  const role = useActingRole();
  // 2026-11-04 (Elise): the move to Approved records the client's approval
  // on the quote, so it opens a dialog first (how, which option).
  const [approving, setApproving] = useState<{ id: string; name: string } | null>(null);
  // 2026-12-10 (Elise): a move into Invoiced Not Paid asks why first.
  const [reasoning, setReasoning] = useState<{ id: string; name: string } | null>(null);
  // 2026-12-17 (Elise): Assessment Sched / Job Sched ask when, request or not.
  const [scheduling, setScheduling] = useState<{ id: string; name: string } | null>(null);
  /** A move that goes straight through, no request: Quote Ready (and
      Assessment Sched or On Site (Assessment) → On Site (Job)) for anyone in request mode, Approved
      for OA (managers move everything directly). */
  const movesDirectly = (name: string) =>
    mode === 'direct' || statusMoveNeedsNoApproval(name, current.name) || (statusApprovalNeedsNote(name) && mayMoveToApprovedDirectly(role));

  useEffect(() => {
    if (!open) setSearch('');
  }, [open]);

  const statusesQuery = useQuery({
    queryKey: ['statuses'],
    queryFn: getStatuses,
    staleTime: 5 * 60 * 1000,
    enabled: open,
  });
  const { groups } = useStatusGroups(open);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['work-orders'] });
    qc.invalidateQueries({ queryKey: ['kpis'] });
    // A status change writes an activity row → the detail feed + audit tab
    // must re-read (S2 contract item 1).
    qc.invalidateQueries({ queryKey: ['wo-feed'] });
    qc.invalidateQueries({ queryKey: ['wo-activity'] });
    qc.invalidateQueries({ queryKey: ['approvals'] });
    qc.invalidateQueries({ queryKey: ['approval-counts'] });
    qc.invalidateQueries({ queryKey: ['wo-approvals'] });
    // S5: a status change is the single biggest silencer in the rule set
    // (schedule_owed, approval_followup, sla_blown all watch it). Re-read the
    // engine so the clocks agree with the board within the same click.
    invalidateObligations();
  };

  const mutation = useMutation({
    mutationFn: async (s: { id: string; name: string; approval?: { note: string; section_ids: string[] }; scheduled_date?: string }) => {
      // A status that needs no approval (Quote Ready — internal, nothing
      // changes for the client) moves directly even in request mode; the
      // API lets a create-only actor through for exactly those.
      if (!movesDirectly(s.name)) {
        await requestStatusChange(woId, s.id, s.scheduled_date);
        return s.name;
      }
      await patchStatus(woId, s.id, s.approval, s.scheduled_date);
      return null;
    },
    onSuccess: (askedFor) => {
      invalidate();
      setApproving(null);
      setReasoning(null);
      setScheduling(null);
      // A move to Approved may have decided the quote and set the NTE.
      qc.invalidateQueries({ queryKey: ['wo-quote'] });
      if (askedFor) {
        // Say so before closing — the header chip carries it from here.
        setSent(askedFor);
        window.setTimeout(() => {
          setSent(null);
          setOpen(false);
        }, 900);
        return;
      }
      setOpen(false);
    },
  });

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (rootRef.current && !rootRef.current.contains(t) && !popRef.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Place the panel against the trigger, measured, because the trigger
  // scrolls with the page and with the list it sits in.
  useLayoutEffect(() => {
    if (!open) return;
    const el = popRef.current;
    const root = rootRef.current;
    if (!el || !root) return;
    const fit = () => {
      const r = root.getBoundingClientRect();
      const below = window.innerHeight - r.bottom - EDGE_GAP_PX - 6;
      const above = r.top - EDGE_GAP_PX - 6;
      const up = below < MIN_HEIGHT_PX + 120 && above > below;
      el.style.top = up ? 'auto' : `${r.bottom + 6}px`;
      el.style.bottom = up ? `${window.innerHeight - r.top + 6}px` : 'auto';
      el.style.maxHeight = `${Math.max(160, up ? above : below)}px`;
      const w = el.offsetWidth;
      const left = align === 'right' ? r.right - w : r.left;
      el.style.left = `${Math.max(EDGE_GAP_PX, Math.min(left, window.innerWidth - w - EDGE_GAP_PX))}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    window.addEventListener('scroll', fit, true);
    return () => {
      window.removeEventListener('resize', fit);
      window.removeEventListener('scroll', fit, true);
    };
  }, [open, align]);

  // No grant at all: the pill is read-only. A verb the viewer cannot use is
  // not drawn here because the pill IS the value — there is nothing to lock.
  if (mode === 'none') {
    return renderTrigger ? null : <StatusPill status={current} />;
  }

  // Fractions are computed on the FULL group first, so a filtered list keeps
  // each status's own circle rather than re-spreading the wedges.
  const q = search.trim().toLowerCase();
  // 0091: a request-mode person is never offered a "Managers only" status
  // (the one the work order sits at stays, drawn as current).
  // 2026-11-04: OA is offered Approved all the same — it moves there directly.
  const requestableIds = new Set(requestableStatuses(statusesQuery.data ?? [], current.id).map((s) => s.id));
  const requestable =
    mode === 'request'
      ? (statusesQuery.data ?? []).filter(
          (s) => requestableIds.has(s.id) || (statusApprovalNeedsNote(s.name) && mayMoveToApprovedDirectly(role)),
        )
      : statusesQuery.data ?? [];
  // BRD 2.7 (2026-11-04): only the next steps the client's portal allows (the
  // current status stays, drawn as current). The Cancel… status stays out of
  // a cancelled work order's list as before — Reopen is the way back.
  const portal = statusOrderPortal(portalType);
  // 2026-12-24 (Elise): Dispatcher Completed and Ops Completed are automatic
  // only, but for the way back of one taken out of Ops Completed by hand.
  const pickable = requestable.filter(
    (s) =>
      s.id === current.id ||
      handMoveProblem({ from: current.name, to: s.name, mayMove, takenOutOfOps: gateHints?.opsPending?.taken_out }) === null,
  );
  const offered = portal
    ? pickable.filter((s) => s.id === current.id || !statusOrderRefused(checkStatusOrder(portalType, current.name, s.name)))
    : pickable;
  // 2026-10-29 (Elise): a direct mover cannot pick their way out of a
  // cancelled status — Reopen (More menu) asks why and goes to Open. A
  // request still goes to a manager, who decides it.
  const lockedCancelled = mode !== 'request' && isCancelStatusName(current.name);
  const buckets = bucketStatuses(offered, groups)
    .map((b) => ({ ...b, statuses: b.statuses.filter((s) => !q || s.name.toLowerCase().includes(q)) }))
    .filter((b) => b.statuses.length > 0);
  const noMatch = q.length > 0 && buckets.length === 0 && !statusesQuery.isLoading;
  const failText =
    mutation.error instanceof ApiRequestError
      ? mutation.error.message
      : mode === 'request'
        ? 'The request could not be sent'
        : 'Update failed';

  return (
    <div className="status-menu" ref={rootRef}>
      {renderTrigger ? (
        renderTrigger({ open, toggle: () => setOpen((v) => !v), mode })
      ) : (
        <StatusPill
          status={current}
          onClick={() => setOpen((v) => !v)}
          trailing={<span className="pill-caret" aria-hidden="true">▾</span>}
        />
      )}
      {open && createPortal(
        <div
          className={`status-menu-pop${align === 'right' ? ' is-right' : ''}`}
          role="menu"
          ref={popRef}
        >
          <input
            className="status-menu-search"
            type="search"
            placeholder={mode === 'request' ? 'Request a status…' : 'Search statuses…'}
            aria-label="Search statuses"
            value={search}
            autoFocus
            onChange={(e) => setSearch(e.target.value)}
          />
          {statusesQuery.isLoading && <div className="status-menu-note">Loading…</div>}
          {statusesQuery.isError && <div className="status-menu-note">Failed to load statuses</div>}
          {mutation.isError && <div className="status-menu-note err"><MessageLines text={failText} /></div>}
          {sent && <div className="status-menu-note ok">Request for {sent} sent for approval</div>}
          {noMatch && <div className="status-menu-note">No status matches “{search.trim()}”</div>}
          {lockedCancelled && <div className="status-menu-note">{REOPEN_REQUIRED_MESSAGE}</div>}
          {portal && !lockedCancelled && (
            <div className="status-menu-note">
              {offered.length > 1
                ? `${STATUS_ORDER_PORTAL_LABEL[portal]} work order — the next steps from ${current.name}`
                : `${STATUS_ORDER_PORTAL_LABEL[portal]} work order — ${current.name} has no next step`}
            </div>
          )}
          {/* data-oknob-own: keep the app-wide O-knob manager (lib/oknob.ts)
              from mounting a rail here — this menu scrolls bare, no bar. */}
          <div className="status-menu-scroll" data-oknob-own="">
            {buckets.map((b) => (
              <div className="status-menu-group" key={b.code}>
                <div className="status-menu-group-label">{b.label}</div>
                {b.statuses.map((s) => {
                  const active = s.id === current.id;
                  const verdict = active ? null : checkEcotrakTransition(ecotrakStatus, s.name);
                  const refusal = verdict && ecotrakTransitionRefused(verdict) ? describeEcotrakRefusal(verdict) : null;
                  // Rules 11.2.1 / 11.2.2: tag the pick when the caller's
                  // hints say the gate would refuse it.
                  const gate = active ? null : statusGateFor(s.name, current.name);
                  const gateHit = gate && gateHints ? hintedBlock(gate, gateHints, s.name) : null;
                  const gateNote = gate && gateHit ? describeStatusGate(gate, s.name, gateHit.missing) : null;
                  const direct = !active && mode === 'request' && movesDirectly(s.name);
                  // 2026-10-29: out of a Cancel… status only through Reopen.
                  const needsReopen = !active && lockedCancelled && !isCancelStatusName(s.name);
                  // 2026-11-30: On Site only while checked in — in needs a
                  // check-in, out a check-out. Everyone is asked.
                  const checkInNote =
                    !active && gateHints?.openVisitTypes
                      ? describeOnSiteMoveProblem(
                          onSiteMoveProblem(s.name, gateHints.openVisitTypes.map((t) => (t == null ? null : String(t))), current.name),
                          s.name,
                        )
                      : null;
                  return (
                    <button
                      type="button"
                      role="menuitem"
                      key={s.id}
                      className={`status-menu-item${active ? ' is-current' : ''}${refusal || gateNote || checkInNote ? ' is-ecotrak-refused' : ''}`}
                      disabled={mutation.isPending || sent !== null || needsReopen}
                      title={needsReopen ? REOPEN_REQUIRED_MESSAGE : (checkInNote ?? gateNote ?? refusal ?? undefined)}
                      onClick={() => {
                        if (active) {
                          setOpen(false);
                          return;
                        }
                        if (statusMoveNeedsScheduledDate(s.name)) {
                          mutation.reset();
                          setScheduling({ id: s.id, name: s.name });
                          setOpen(false);
                          return;
                        }
                        if (statusMoveNeedsReason(s.name) && movesDirectly(s.name)) {
                          mutation.reset();
                          setReasoning({ id: s.id, name: s.name });
                          setOpen(false);
                          return;
                        }
                        if (statusApprovalNeedsNote(s.name) && movesDirectly(s.name)) {
                          mutation.reset();
                          setApproving({ id: s.id, name: s.name });
                          setOpen(false);
                          return;
                        }
                        mutation.mutate({ id: s.id, name: s.name });
                      }}
                    >
                      <StatusCircle group={b.code} color={s.color} fraction={s.fraction} size={16} />
                      <span className="status-menu-name">{s.name}</span>
                      {gate && gateHit && gateNote && (
                        <span className="status-menu-ecotrak status-menu-gate" aria-label={gateNote}>
                          {statusGateTag(gate, gateHit.missing)}
                        </span>
                      )}
                      {checkInNote && (
                        <span className="status-menu-ecotrak status-menu-gate" aria-label={checkInNote}>
                          {isOnSiteStatusName(s.name) ? 'Needs check-in' : 'Needs check-out'}
                        </span>
                      )}
                      {refusal && (
                        <span className="status-menu-ecotrak" aria-label={refusal}>
                          Ecotrak
                        </span>
                      )}
                      {direct && (
                        <span className="status-menu-ecotrak status-menu-direct" aria-label="Moves at once — no approval needed">
                          No approval
                        </span>
                      )}
                      {active && <span className="status-menu-check" aria-hidden="true">✓</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>,
        document.body,
      )}
      {approving && (
        <ApprovedMoveDialog
          woId={woId}
          statusName={approving.name}
          busy={mutation.isPending}
          error={mutation.isError ? failText : null}
          onConfirm={(approval) => mutation.mutate({ ...approving, approval })}
          onCancel={() => setApproving(null)}
        />
      )}
      {scheduling && (
        <ScheduledDateDialog
          statusName={scheduling.name}
          request={!movesDirectly(scheduling.name)}
          current={scheduledDate}
          busy={mutation.isPending}
          error={mutation.isError ? failText : null}
          onConfirm={(scheduled_date) => mutation.mutate({ ...scheduling, scheduled_date })}
          onCancel={() => setScheduling(null)}
        />
      )}
      {reasoning && (
        <StatusReasonDialog
          statusName={reasoning.name}
          busy={mutation.isPending}
          error={mutation.isError ? failText : null}
          onConfirm={(reason) => mutation.mutate({ ...reasoning, approval: { note: reason, section_ids: [] } })}
          onCancel={() => setReasoning(null)}
        />
      )}
    </div>
  );
}
