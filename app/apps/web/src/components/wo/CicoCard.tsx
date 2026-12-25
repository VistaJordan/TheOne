// Check-in / check-out as a VISIT LOG (0021).
//
// One card, used in two places so they cannot drift: the CICO tab renders it
// on its own, and the All-fields tab renders it (`embedded`) in place of the
// CICO section's rows. It has three parts:
//
//   1. The log — one row per visit (type, tech, method, both stamps to the
//      second, time on site), a summary strip above it, and a status select
//      on every row: moving it to "Checked in" / "Checked out" stamps the
//      time on the API. A chevron in the head folds the earlier visits away.
//   2. "New visit" — type first (Assessment, Job, Return trip), then the tech
//      and the method, which arrives pre-filled from the FM's entry in the
//      check-in method table (Admin › Custom fields).
//   3. Site access — the CICO fields that do not change between visits (IVR
//      link, pin, sign-off link), as plain rows with the per-field history.
//
// The old status / stamp / method fields mirror the latest visit and are not
// edited here or anywhere else by hand.

import { easternDate, easternInput } from '@theone/shared';
import { MessageLines } from '../MessageLines';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  CHECK_OUT_OUTCOMES,
  CHECK_OUT_OUTCOME_LABEL,
  CHECK_OUT_OUTCOME_SHORT,
  VISIT_NOTE_MAX,
  CHECK_OUT_STATUS_NAME,
  CICO_SECTION_SLUG,
  DEFAULT_VISIT_TYPES,
  STATUS_PERM_KEY,
  QUOTE_DUE_KEY,
  SIGNOFF_FIELD_KEY,
  VISIT_HIDDEN_KEYS,
  VISIT_MIRROR_KEYS,
  cicoMethodLabel,
  fieldSectionPermKey,
  usPhoneInputValue,
  usPhoneProblem,
  VISIT_EXTRA_TECHS_MAX,
  checkOutBlockedText,
  checkOutAfter,
  scheduledCheckOutEditable,
  scheduledCheckOutProblem,
  checkInLockedText,
  jobCompletedText,
  visitLockedText,
  visitTechMissingText,
  visitTechs,
  visitTypeLockedText,
  ivrReminder,
  PORTAL_TYPE_KEY,
  type IvrAction,
  type VisitPerson,
  type ActivityEntry,
  type CheckOutOutcome,
  type ScheduledCheckOutInput,
  type VisitInput,
  type WoVisitResponse,
  type VisitStatus,
  type VisitTech,
  type WoVisit,
} from '@theone/shared';
import {
  ApiRequestError,
  cancelVisitCheckOutSchedule,
  createVisit,
  scheduleVisitCheckOut,
  deleteVisit,
  getVisitHistory,
  listVisits,
  updateVisit,
  type WorkOrderDetailV2,
} from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { DASH, feedTime, initials, str } from '../../lib/fields';
import { describeVisitChange } from '../../lib/auditFormat';
import { QUOTE_DUE_HINT, quoteDueBreached } from '../../lib/quoteDue';
import { FIELD_SECTIONS } from '../../lib/woFieldSections';
import { ConfirmDialog } from '../ConfirmDialog';
import { Icon } from '../Icon';
import { VisitLocation } from './record/RecordParts';
import { InlineField, useWoCatalogue } from './fieldEdit';
import { FieldHistory, HistoryToggle, useCanViewHistory } from './FieldHistory';
import { TechPicker } from './tech/TechPicker';
import { SignoffPanel } from './SignoffPanel';

const CICO_PERM_KEY = fieldSectionPermKey(CICO_SECTION_SLUG);
const HIDDEN = new Set(VISIT_HIDDEN_KEYS.map((k) => `fields.${k}`));
const VISIT_TYPE_KEY = `fields.${VISIT_MIRROR_KEYS.visitType}`;
const FOLD_PREF = 'wo.cico.collapsed';

/** The status select's vocabulary (2026-11-18, Elise): not checked in,
    checked in, and four ways to check out — each moves the work order to its
    own status (CHECK_OUT_STATUS_NAME). A visit checked out before 0157 with no
    outcome reads plain "Checked out", offered only while it is the value. */
const STATUS_OPTIONS: { value: string; label: string; title?: string }[] = [
  { value: 'planned', label: 'Not checked in' },
  { value: 'checked_in', label: 'Checked in' },
  ...CHECK_OUT_OUTCOMES.map((o) => ({
    value: `checked_out:${o}`,
    label: CHECK_OUT_OUTCOME_LABEL[o],
    title: `Moves the work order to ${CHECK_OUT_STATUS_NAME[o]}`,
  })),
];
const LEGACY_CHECKED_OUT: { value: string; label: string; title?: string } = { value: 'checked_out', label: 'Checked out' };

function statusValueOf(v: WoVisit): string {
  if (v.status !== 'checked_out') return v.status;
  if (v.checkout_outcome) return `checked_out:${v.checkout_outcome}`;
  return v.return_trip_needed ? 'checked_out:return' : 'checked_out';
}

function patchForStatus(value: string): VisitInput {
  if (value.startsWith('checked_out:')) {
    return { status: 'checked_out', checkout_outcome: value.slice('checked_out:'.length) as CheckOutOutcome };
  }
  return { status: value as VisitStatus };
}

/** What an option reads for someone who requests check-ins / check-outs. */
function optionLabel(o: { value: string; label: string }, v: WoVisit, requestMode: boolean): string {
  if (!requestMode) return o.label;
  if (v.status === 'planned' && o.value === 'checked_in') return 'Request check-in';
  if (v.status !== 'checked_out' && o.value.startsWith('checked_out:')) return `Request ${o.label}`;
  return o.label;
}

/** '15 Jul 09:02' of a stamp, for the request chip. */
function shortTime(iso: string | null): string {
  const p = stampParts(iso);
  return p ? `${p.day} ${p.hm}` : '';
}

// ── Time helpers ─────────────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');

interface StampParts { day: string; hm: string; sec: string }

/** '15 Jul' · '07:04' · ':12' on an Eastern clock. */
function stampParts(iso: string | null): StampParts | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const et = easternInput(d);
  return {
    day: `${et.slice(8, 10)} ${MONTHS[Number(et.slice(5, 7)) - 1]}`,
    hm: et.slice(11, 16),
    sec: `:${two(d.getSeconds())}`,
  };
}

function durationText(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${two(m % 60)}m` : `${m}m`;
}

/** Milliseconds on site: to the check-out, or to now while checked in. */
function onSiteMs(v: WoVisit, now: number): number {
  if (!v.checked_in_at) return 0;
  const a = Date.parse(v.checked_in_at);
  const b = v.checked_out_at ? Date.parse(v.checked_out_at) : v.status === 'checked_in' ? now : NaN;
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.max(0, b - a);
}

/** ISO (UTC) → the value a datetime-local input holds, Eastern. */
function toLocalInput(iso: string | null): string {
  return easternInput(iso);
}

/** datetime-local (Eastern, no zone) → ISO the API stores. */
function fromLocalInput(s: string): string | null {
  if (!s.trim()) return null;
  const d = easternDate(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function readFold(): boolean {
  try {
    return localStorage.getItem(FOLD_PREF) === '1';
  } catch {
    return false;
  }
}

function writeFold(v: boolean): void {
  try {
    localStorage.setItem(FOLD_PREF, v ? '1' : '0');
  } catch {
    /* a private window only loses the preference */
  }
}

// ── The card ─────────────────────────────────────────────────────────────────

interface CicoCardProps {
  wo: WorkOrderDetailV2;
  /** Rendered inside the All-fields sections grid (spans the full width). */
  embedded?: boolean;
}

export function CicoCard({ wo, embedded }: CicoCardProps) {
  const { can } = useAuth();
  const canSeeLog = can(CICO_PERM_KEY, 'view');
  const canEditLog = canSeeLog && can('work_orders', 'edit') && can(CICO_PERM_KEY, 'edit');
  const byKey = useWoCatalogue();

  // The CICO section minus the five keys the log owns: IVR link, pin, sign-off.
  const keys = FIELD_SECTIONS.find((s) => s.slug === CICO_SECTION_SLUG)?.keys ?? [];
  const accessFields = keys
    .filter((k) => !HIDDEN.has(k))
    .map((k) => byKey.get(k))
    .filter((f): f is NonNullable<typeof f> => Boolean(f));
  const visitTypes = useMemo(() => {
    const opts = byKey.get(VISIT_TYPE_KEY)?.options?.map((o) => o.value).filter(Boolean) ?? [];
    return opts.length ? opts : DEFAULT_VISIT_TYPES;
  }, [byKey]);

  const visitsQuery = useQuery({
    queryKey: ['wo-visits', wo.id],
    queryFn: () => listVisits(wo.id),
    enabled: canSeeLog,
    retry: 0,
  });
  const visits = visitsQuery.data?.items ?? [];

  const [collapsed, setCollapsed] = useState(readFold);
  const toggleFold = () => {
    setCollapsed((c) => {
      writeFold(!c);
      return !c;
    });
  };

  // One history drawer open at a time among the site-access rows.
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const toggleHistory = (key: string) => setHistoryFor((cur) => (cur === key ? null : key));

  return (
    <section className={`card card-cico${embedded ? ' afp-sect is-wide' : ''}`}>
      {/* Embedded, the head is the same section title every All-fields card
          wears (no card-head band); on the tab it is the ordinary card head. */}
      {embedded ? (
        <h3 className="afp-sect-title">
          <Icon name="check-circle" size={14} />
          CICO
          {canSeeLog && <HeadRight visits={visits} collapsed={collapsed} onFold={toggleFold} />}
        </h3>
      ) : (
        <div className="card-head">
          <h2 className="card-title">Check-in / check-out</h2>
          {canSeeLog && <HeadRight visits={visits} collapsed={collapsed} onFold={toggleFold} />}
        </div>
      )}

      {canSeeLog && (
        <VisitLog
          wo={wo}
          visits={visits}
          loading={visitsQuery.isLoading}
          failed={visitsQuery.isError}
          fm={visitsQuery.data?.fm ?? null}
          client={visitsQuery.data?.client ?? null}
          defaultFrom={visitsQuery.data?.default_method_from ?? null}
          defaultMethod={visitsQuery.data?.default_method ?? null}
          defaultDetail={visitsQuery.data?.default_method_detail ?? null}
          defaultPortal={visitsQuery.data?.default_method_portal ?? null}
          collapsed={collapsed}
          onExpand={() => { setCollapsed(false); writeFold(false); }}
          canEdit={canEditLog}
          visitTypes={visitTypes}
        />
      )}

      {accessFields.length > 0 && (
        <>
          <dl className="fieldlist cv-access">
            {accessFields.map((f) => (
              <div key={f.key}>
                <div className="fieldrow has-hist">
                  <dt>{f.label}</dt>
                  <dd>
                    {f.key === SIGNOFF_FIELD_KEY ? (
                      // 0070: the sheet itself — PDF tile, Download, Send to
                      // tech — in place of the bare URL; the URL stays the
                      // fallback when the API says the viewer may not see it.
                      <SignoffPanel wo={wo} fallback={<InlineField wo={wo} fieldKey={f.key} label={f.label} />} />
                    ) : (
                      <InlineField wo={wo} fieldKey={f.key} label={f.label} />
                    )}
                    <HistoryToggle
                      field={f}
                      open={historyFor === f.key}
                      onToggle={() => toggleHistory(f.key)}
                    />
                  </dd>
                </div>
                {historyFor === f.key && <FieldHistory woId={wo.id} field={f} />}
              </div>
            ))}
          </dl>
        </>
      )}

      {!canSeeLog && accessFields.length === 0 && (
        <div className="empty-flat">Check-in / check-out is not available to your role.</div>
      )}
    </section>
  );
}

// ── Head: the live state chip and the fold ───────────────────────────────────

function HeadRight({ visits, collapsed, onFold }: { visits: WoVisit[]; collapsed: boolean; onFold: () => void }) {
  return (
    <span className="cv-headright">
      <StateChip visits={visits} />
      {visits.length > 1 && (
        <button
          type="button"
          className="afp-act cv-fold"
          title={collapsed ? `Show all ${visits.length} visits` : 'Hide the earlier visits'}
          aria-label={collapsed ? `Show all ${visits.length} visits` : 'Hide the earlier visits'}
          aria-expanded={!collapsed}
          onClick={onFold}
        >
          <Icon name={collapsed ? 'chev-d' : 'chev-u'} size={14} />
        </button>
      )}
    </span>
  );
}

function StateChip({ visits }: { visits: WoVisit[] }) {
  const open = [...visits].reverse().find((v) => v.status === 'checked_in');
  if (open) {
    return (
      <span className="chip chip-warn">
        <span className="pill-dot" aria-hidden="true" />
        On site · {open.visit_type}
      </span>
    );
  }
  const last = visits[visits.length - 1];
  if (!last) return null;
  if (last.status === 'checked_out') {
    return last.return_trip_needed
      ? <span className="chip chip-danger">Return trip needed</span>
      : <span className="chip chip-ok">Checked out</span>;
  }
  return <span className="chip chip-outline">Visit {last.seq} not checked in</span>;
}

// ── The log ──────────────────────────────────────────────────────────────────

interface VisitLogProps {
  wo: WorkOrderDetailV2;
  visits: WoVisit[];
  loading: boolean;
  failed: boolean;
  fm: string | null;
  client: string | null;
  defaultFrom: string | null;
  defaultMethod: string | null;
  defaultDetail: string | null;
  defaultPortal: string | null;
  collapsed: boolean;
  onExpand: () => void;
  canEdit: boolean;
  visitTypes: string[];
}

function VisitLog({
  wo, visits, loading, failed, fm, client, defaultFrom, defaultMethod, defaultDetail, defaultPortal, collapsed, onExpand, canEdit, visitTypes,
}: VisitLogProps) {
  const qc = useQueryClient();
  const { can, actingAs } = useAuth();
  const person: VisitPerson = { role: actingAs?.role, isSuperAdmin: actingAs?.is_super_admin };
  const canAdmin = can('admin/fields', 'view');
  // 2026-11-18 (Elise) · whoever requests status changes requests the
  // check-in and the check-out too; a manager approves them under Approvals.
  // 2026-11-19 · an OP Admin on the job checks in / out directly while
  // OBI → Ecotrak is off.
  const requestMode = can(STATUS_PERM_KEY, 'create') && !can(STATUS_PERM_KEY, 'edit') && wo.oa_interim !== true;
  const pendingVisit = visits.find((v) => v.pending_request) ?? null;

  // A running "on site" figure ticks while somebody is checked in.
  const [now, setNow] = useState(() => Date.now());
  const hasOpen = visits.some((v) => v.status === 'checked_in');
  // 2026-11-10 (Elise) · no check-in after a check-in: the open visit is
  // checked out before another one checks in (the API refuses it too, 409).
  const openVisit = visits.find((v) => v.status === 'checked_in') ?? null;
  const checkInBlockedText = openVisit
    ? `Visit ${openVisit.seq}${openVisit.tech_name ? ` (${openVisit.tech_name})` : ''} is still checked in — check it out first`
    : (checkInLockedText(wo.status?.name) ?? jobCompletedText(person, wo.status?.name, visits));
  useEffect(() => {
    if (!hasOpen) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [hasOpen, visits]);

  // 2026-12-25 (Elise) · a Service Channel check-in / check-out goes through
  // the client's IVR: whoever requests one is told to call before it is sent.
  const [ivr, setIvr] = useState<{ action: IvrAction; send: () => void } | null>(null);
  const portalType = str((wo.fields ?? {})[PORTAL_TYPE_KEY]);
  const remind = (action: IvrAction, send: () => void) => {
    if (requestMode && ivrReminder(action, portalType, defaultDetail, defaultPortal)) setIvr({ action, send });
    else send();
  };
  const ivrText = ivr && ivrReminder(ivr.action, portalType, defaultDetail, defaultPortal);

  const [composing, setComposing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Rule 2.2.2: the check-in stood but the On Site move was refused (a gate,
  // Ecotrak in block mode) — the reply says why; shown until the next write.
  const [moveNote, setMoveNote] = useState<string | null>(null);
  const [teamsNote, setTeamsNote] = useState<string | null>(null);
  const noteMove = (res: WoVisitResponse) => {
    const m = res.status_move;
    setTeamsNote(res.teams_note ?? null);
    // 2026-11-18: a check-in / check-out request was sent; the visit changes
    // once a manager approves it.
    if (m?.requested) {
      const what = res.item.pending_request?.action === 'check_out' ? 'Check-out' : 'Check-in';
      setMoveNote(
        `${what} request sent to a manager.${m.status ? ` Once approved, the work order moves to ${m.status}.` : ''}`,
      );
      void qc.invalidateQueries({ queryKey: ['approval-counts'] });
      void qc.invalidateQueries({ queryKey: ['approvals'] });
      return;
    }
    const verb = res.item.status === 'checked_out' ? 'Checked out' : 'Checked in';
    setMoveNote(m && !m.moved && m.reason ? `${verb}, but the status stayed put: ${m.reason}` : null);
  };

  const invalidate = (opts?: { deleted?: boolean }) => {
    void qc.invalidateQueries({ queryKey: ['wo-visits', wo.id] });
    // The mirrored fields moved: the detail, the list, the trail, the histories.
    void qc.invalidateQueries({ queryKey: ['work-orders'] });
    void qc.invalidateQueries({ queryKey: ['wo-activity'] });
    void qc.invalidateQueries({ queryKey: ['wo-feed'] });
    void qc.invalidateQueries({ queryKey: ['wo-field-history', wo.id] });
    // Not after a delete: the removed visit's drawer is unmounting and a
    // refetch of its history would only 404.
    if (!opts?.deleted) void qc.invalidateQueries({ queryKey: ['wo-visit-history'] });
  };
  const fail = (err: unknown) =>
    setError(err instanceof ApiRequestError ? err.message : 'Could not save the visit');

  const create = useMutation({
    mutationFn: (input: VisitInput) => createVisit(wo.id, input),
    onSuccess: (res) => { invalidate(); setComposing(false); setError(null); noteMove(res); },
    onError: fail,
  });
  const update = useMutation({
    mutationFn: (v: { id: string; input: VisitInput }) => updateVisit(v.id, v.input),
    onSuccess: (res) => { invalidate(); setError(null); noteMove(res); },
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteVisit(id),
    onSuccess: () => { invalidate({ deleted: true }); setError(null); setMoveNote(null); },
    onError: fail,
  });
  // 0253 · a check-out scheduled ahead: set, changed or cancelled until its time.
  const schedule = useMutation({
    mutationFn: (v: { id: string; input: ScheduledCheckOutInput }) => scheduleVisitCheckOut(v.id, v.input),
    onSuccess: () => { invalidate(); setError(null); },
    onError: fail,
  });
  const unschedule = useMutation({
    mutationFn: (id: string) => cancelVisitCheckOutSchedule(id),
    onSuccess: () => { invalidate(); setError(null); },
    onError: fail,
  });
  const busy = create.isPending || update.isPending || remove.isPending || schedule.isPending || unschedule.isPending;

  // Once a schedule's time has come, read the visits again until the minute
  // cron has sent it (the clock above ticks every 30 s while a visit is in).
  const sendingDue = visits.some(
    (v) => v.scheduled_checkout && !v.scheduled_checkout.error && Date.parse(v.scheduled_checkout.at) < now - 20_000,
  );
  useEffect(() => {
    if (!sendingDue) return;
    invalidate();
    void qc.invalidateQueries({ queryKey: ['approval-counts'] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendingDue, now]);

  const summary = useMemo(() => {
    const techs = new Set(visits.flatMap((v) => visitTechs(v).map((t) => t.name.toLowerCase())));
    const ms = visits.reduce((n, v) => n + onSiteMs(v, now), 0);
    const lastOut = visits
      .map((v) => v.checked_out_at)
      .filter((s): s is string => Boolean(s))
      .sort()
      .pop() ?? null;
    return { count: visits.length, techs: techs.size, ms, lastOut: stampParts(lastOut) };
  }, [visits, now]);
  // The quote clock (0024): the API stamps Quote Due Date from the latest
  // Assessment check-out; the strip shows it, red once it has run out while
  // the quote is still owed.
  const quoteDueRaw = str((wo.fields ?? {})[QUOTE_DUE_KEY]);
  const quoteDue = stampParts(quoteDueRaw);
  const quoteLate = quoteDueBreached(quoteDueRaw, wo.status?.name, now);

  const shown = collapsed && visits.length > 1 ? visits.slice(-1) : visits;
  const hidden = visits.length - shown.length;

  return (
    <>
      {visits.length > 0 && (
        <div className="cv-sum">
          <div><span className="cv-sum-k">Visits</span><span className="cv-sum-v">{summary.count}</span></div>
          <div><span className="cv-sum-k">Time on site</span><span className="cv-sum-v">{summary.ms ? durationText(summary.ms) : DASH}</span></div>
          <div><span className="cv-sum-k">Techs</span><span className="cv-sum-v">{summary.techs || DASH}</span></div>
          <div>
            <span className="cv-sum-k">Last check-out</span>
            <span className="cv-sum-v">
              {summary.lastOut ? <>{summary.lastOut.day}<small>{summary.lastOut.hm}</small></> : DASH}
            </span>
          </div>
          <div title={QUOTE_DUE_HINT}>
            <span className="cv-sum-k">Quote due</span>
            <span className={`cv-sum-v${quoteLate ? ' is-warn' : ''}`}>
              {quoteLate && <Icon name="alert" size={12} />}
              {quoteDue ? <>{quoteDue.day}<small>{quoteDue.hm}</small></> : DASH}
            </span>
          </div>
        </div>
      )}

      {loading ? (
        <div className="empty-flat">Loading visits…</div>
      ) : failed ? (
        <div className="empty-flat">Could not load the visits — GET /api/work-orders/:id/visits did not respond.</div>
      ) : visits.length === 0 ? (
        <div className="empty-flat cv-empty">No visit logged yet.</div>
      ) : (
        <ol className="cv-list">
          {hidden > 0 && (
            <li className="cv-more">
              <button type="button" className="linkbtn" onClick={onExpand}>
                <Icon name="chev-d" size={12} />
                {hidden} earlier visit{hidden === 1 ? '' : 's'} hidden · show all {visits.length}
              </button>
            </li>
          )}
          {shown.map((v) => (
            <VisitRow
              key={v.id}
              v={v}
              now={now}
              canEdit={canEdit}
              busy={busy}
              visitTypes={visitTypes}
              checkInBlocked={openVisit?.id !== v.id && checkInBlockedText !== null}
              person={person}
              requestMode={requestMode}
              otherPending={pendingVisit !== null && pendingVisit.id !== v.id}
              remind={remind}
              onPatch={(input) => update.mutate({ id: v.id, input })}
              onDelete={() => remove.mutate(v.id)}
              onSchedule={(input, done) => schedule.mutate({ id: v.id, input }, { onSuccess: done })}
              onUnschedule={() => unschedule.mutate(v.id)}
            />
          ))}
        </ol>
      )}

      {error && <p className="afp-error cv-error" role="alert"><MessageLines text={error} /></p>}
      {moveNote && <p className="afp-error cv-error" role="status"><MessageLines text={moveNote} /></p>}
      {teamsNote && <p className="afp-error cv-error" role="status"><MessageLines text={teamsNote} /></p>}

      {ivr && ivrText && (
        <ConfirmDialog
          title={ivrText.title}
          icon="phone"
          message={
            <>
              {ivrText.lines.map((l, i) => <span key={l}>{i > 0 && <br />}{l}</span>)}
              {ivrText.number && <> <a href={`tel:${ivrText.number}`}><b>{ivrText.number}</b></a></>}
              {ivrText.after && <><br />{ivrText.after}</>}
            </>
          }
          confirmLabel="Send request"
          onConfirm={() => { setIvr(null); ivr.send(); }}
          onCancel={() => setIvr(null)}
        />
      )}

      {canEdit && (
        composing ? (
          <VisitComposer
            woId={wo.id}
            visitTypes={visitTypes}
            defaultFrom={defaultFrom}
            defaultMethod={defaultMethod}
            defaultDetail={defaultDetail}
            defaultPortal={defaultPortal}
            busy={create.isPending}
            requestMode={requestMode}
            onCancel={() => { setComposing(false); setError(null); }}
            onSubmit={(input) => remind('check_in', () => create.mutate(input))}
          />
        ) : (
          <div className="cv-foot">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setComposing(true)}
              disabled={busy || checkInBlockedText !== null || (requestMode && pendingVisit !== null)}
              title={checkInBlockedText ?? (requestMode && pendingVisit ? PENDING_HINT : undefined)}
            >
              <Icon name="plus" size={14} />
              New visit
            </button>
            {checkInBlockedText && <span className="cv-hint">{checkInBlockedText}.</span>}
            {!checkInBlockedText && requestMode && pendingVisit && <span className="cv-hint">{PENDING_HINT}.</span>}
            {(client || fm) && !defaultMethod && (
              <span className="cv-hint">
                No check-in method on file for{' '}
                {client ? <><b>{client.trim()}</b> under this Comp</> : null}
                {client && fm ? ' or ' : null}
                {fm ? <>FM <b>{fm.trim()}</b></> : null}
                {canAdmin ? <> — add it on the client’s page or in <Link to="/admin/fields">Admin › Custom fields</Link></> : null}.
              </span>
            )}
          </div>
        )
      )}
    </>
  );
}

const PENDING_HINT = 'A check-in / check-out request is waiting for a manager';

// ── One visit ────────────────────────────────────────────────────────────────

interface VisitRowProps {
  v: WoVisit;
  now: number;
  canEdit: boolean;
  busy: boolean;
  visitTypes: string[];
  /** Another visit is still checked in (or the job is completed): this one
      cannot check in yet. */
  checkInBlocked?: boolean;
  /** 2026-12-03 · what a dispatcher may no longer change reads this. */
  person: VisitPerson;
  /** 2026-11-18 · this person requests check-ins / check-outs. */
  requestMode?: boolean;
  /** Another visit's request is waiting: a new one would replace it. */
  otherPending?: boolean;
  /** 2026-12-25 · the Service Channel IVR popup, then the send. */
  remind: (action: IvrAction, send: () => void) => void;
  onPatch: (input: VisitInput) => void;
  onDelete: () => void;
  /** 0253 · schedule / change the check-out; `done` runs once it is saved. */
  onSchedule: (input: ScheduledCheckOutInput, done: () => void) => void;
  onUnschedule: () => void;
}

function VisitRow({
  v, now, canEdit, busy, visitTypes, checkInBlocked = false, person, requestMode = false, otherPending = false, remind, onPatch, onDelete,
  onSchedule, onUnschedule,
}: VisitRowProps) {
  const locked = visitLockedText(person, v);
  const typeLocked = visitTypeLockedText(person, v);
  const outBlocked = checkOutBlockedText(person, v.status);
  const pending = v.pending_request;
  // A pending request holds the status select: the visit moves when a
  // manager decides (Withdraw is on the header chip).
  const statusLocked = locked !== null || Boolean(pending) || (requestMode && otherPending);
  // 0064 · where the check-in happened, against the site's boundary — drawn
  // once the visit has a check-in to place.
  const locatable = v.status !== 'planned';
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // 2026-12-02 · a check-out picked in the select waits here for its note
  // (2026-12-04: a check-in too).
  const [checkingOut, setCheckingOut] = useState<VisitInput | null>(null);
  const [outNote, setOutNote] = useState('');
  // 2026-12-22 (Elise) · only a check-out needs its note; a check-in's is optional.
  const outNoteMissing = checkingOut?.status !== 'checked_in' && !outNote.trim();
  // 0253 · the schedule form (new or a change).
  const [scheduling, setScheduling] = useState(false);
  const canHistory = useCanViewHistory();

  const open = v.status === 'checked_in';
  const done = v.status === 'checked_out';
  const cin = stampParts(v.checked_in_at);
  const cout = stampParts(v.checked_out_at);
  const ms = onSiteMs(v, now);
  const sched = v.scheduled_checkout;
  const schedEditable = scheduledCheckOutEditable(sched, now);
  const mayScheduleOut =
    canEdit && open && !pending && locked === null && !(requestMode && otherPending) && !checkingOut;

  return (
    <li className={`cv-visit${open ? ' is-open' : ''}${done ? ' is-done' : ''}`}>
      <div className="cv-rail" aria-hidden="true">
        <span className="cv-node" />
        <span className="cv-line" />
      </div>

      <div className="cv-body">
        <div className="cv-vhead">
          <span className="cv-n">Visit {v.seq}</span>
          <span className="cv-type">{v.visit_type}</span>
          {visitTechs(v).map((t, i) => (
            <span className="cv-tech" key={i}>
              · <b>{t.name}</b>
              {t.phone && <a className="cv-phone" href={`tel:${t.phone}`}>{t.phone}</a>}
            </span>
          ))}
          {open && (
            <span className="chip chip-warn">
              <span className="pill-dot" aria-hidden="true" />
              On site · {durationText(ms)}
            </span>
          )}
        </div>

        {editing && !locked ? (
          <VisitEditForm
            v={v}
            visitTypes={visitTypes}
            typeLocked={typeLocked}
            outBlocked={outBlocked}
            busy={busy}
            onCancel={() => setEditing(false)}
            onSave={(input) => {
              const send = () => { onPatch(input); setEditing(false); };
              // Typing a time that was not there IS the check-in / check-out.
              if (input.checked_out_at && !v.checked_out_at) remind('check_out', send);
              else if (input.checked_in_at && !v.checked_in_at) remind('check_in', send);
              else send();
            }}
          />
        ) : (
          <>
            <div className="cv-stamps">
              <span className="cv-k">Checked in</span>
              <span className="cv-k">Checked out</span>
              <span className="cv-k">On site</span>
              <StampCell parts={cin} />
              <StampCell parts={cout} sameDayAs={cin} live={open} />
              <span className="cv-v">
                {done && cin && cout ? durationText(ms) : open ? <span className="cv-sub">running</span> : DASH}
              </span>
              <span className="cv-sub">{v.checked_in_by ? `by ${v.checked_in_by.display_name}` : ''}</span>
              <span className="cv-sub">{v.checked_out_by ? `by ${v.checked_out_by.display_name}` : ''}</span>
              <span />
            </div>
            <div className="cv-meta">
              {v.method && <span className="chip" title="Check-in method">{cicoMethodLabel(v.method, v.method_portal)}</span>}
              {v.method_detail && <span className="cv-detail">{v.method_detail}</span>}
              {done && (v.return_trip_needed
                ? <span className="chip chip-danger">Return trip needed</span>
                : <span className="chip chip-ok">{v.checkout_outcome ? CHECK_OUT_OUTCOME_SHORT[v.checkout_outcome] : 'Completed'}</span>)}
              {v.status === 'planned' && !pending && <span className="chip chip-outline">Not checked in</span>}
              {v.checkin_note && <span className="cv-note" title="Check-in note"><b>In:</b> {v.checkin_note}</span>}
              {done && v.checkout_note && <span className="cv-note" title="Check-out note"><b>Out:</b> {v.checkout_note}</span>}
              {pending?.note && (
                <span className="cv-note" title={pending.action === 'check_in' ? 'Check-in note' : 'Check-out note'}>
                  <b>{pending.action === 'check_in' ? 'In:' : 'Out:'}</b> {pending.note}
                </span>
              )}
              {pending && (
                <span className="chip chip-warn" title={pending.requested_by ? `Asked by ${pending.requested_by}` : undefined}>
                  <Icon name="clock" size={12} />
                  {pending.action === 'check_in'
                    ? 'Check-in requested'
                    : `${pending.outcome ? CHECK_OUT_OUTCOME_LABEL[pending.outcome] : 'Check-out'} requested`}
                  {pending.at ? ` · ${shortTime(pending.at)}` : ''}
                  {pending.to_status_name ? ` → ${pending.to_status_name}` : ''}
                  {' · waiting for a manager'}
                </span>
              )}
              {sched && (
                <span
                  className={`chip ${sched.error ? 'chip-danger' : 'chip-accent'}`}
                  title={sched.note ? `Check-out note: ${sched.note}` : undefined}
                >
                  <Icon name="clock" size={12} />
                  {sched.error
                    ? `Scheduled check-out at ${shortTime(sched.at)} not sent`
                    : Date.parse(sched.at) <= now
                      ? `Sending the scheduled ${requestMode ? 'check-out request' : 'check-out'}…`
                      : `${CHECK_OUT_OUTCOME_LABEL[sched.outcome]} scheduled · ${shortTime(sched.at)} (in ${durationText(Date.parse(sched.at) - now)})`}
                  {sched.by_name ? ` · by ${sched.by_name}` : ''}
                </span>
              )}
              {sched?.error && <span className="cv-note cv-sched-err" role="alert">{sched.error}</span>}
              {sched && schedEditable && mayScheduleOut && !scheduling && (
                <span className="cv-sched-acts">
                  <button type="button" className="linkbtn" disabled={busy} onClick={() => setScheduling(true)}>Change</button>
                  <button type="button" className="linkbtn" disabled={busy} onClick={onUnschedule}>Cancel schedule</button>
                </span>
              )}
              {!sched && mayScheduleOut && !scheduling && (
                <button
                  type="button"
                  className="linkbtn cv-sched-btn"
                  disabled={busy}
                  title="Pick when this visit checks out; the check-out is sent at that time"
                  onClick={() => setScheduling(true)}
                >
                  <Icon name="clock" size={12} />
                  {requestMode ? 'Schedule check-out request' : 'Schedule check-out'}
                </button>
              )}
            </div>
          </>
        )}
      </div>

      <div className="cv-act">
        {/* The type can change mid-visit: an assessment that ends up doing
            the work is a Job. Same PATCH as the pencil's form. */}
        {canEdit && !editing && (
          <select
            className="fld cv-status"
            value={v.visit_type}
            disabled={busy || typeLocked !== null}
            aria-label={`Type of visit ${v.seq}`}
            title={typeLocked ?? 'Visit type'}
            onChange={(e) => onPatch({ visit_type: e.target.value })}
          >
            {(visitTypes.includes(v.visit_type) ? visitTypes : [v.visit_type, ...visitTypes]).map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        )}
        {canEdit && (
          <select
            className="fld cv-status"
            value={statusValueOf(v)}
            disabled={busy || statusLocked}
            title={locked ?? (pending ? 'Waiting for a manager to decide the request' : statusLocked ? PENDING_HINT : outBlocked ?? undefined)}
            aria-label={`Status of visit ${v.seq}`}
            onChange={(e) => {
              const patch = patchForStatus(e.target.value);
              // A new check-out asks what was done first (required note).
              if (patch.status === 'checked_out' && v.status !== 'checked_out') {
                setOutNote('');
                setCheckingOut(patch);
              } else if (patch.status === 'checked_in' && v.status === 'planned') {
                setOutNote('');
                setCheckingOut(patch);
              } else onPatch(patch);
            }}
          >
            {(statusValueOf(v) === LEGACY_CHECKED_OUT.value ? [...STATUS_OPTIONS, LEGACY_CHECKED_OUT] : STATUS_OPTIONS).map((o) => (
              <option
                key={o.value}
                value={o.value}
                title={o.title}
                disabled={
                  (checkInBlocked && o.value === 'checked_in' && statusValueOf(v) !== 'checked_in') ||
                  (outBlocked !== null && o.value.startsWith('checked_out')) ||
                  (o.value === LEGACY_CHECKED_OUT.value && statusValueOf(v) !== o.value)
                }
              >
                {optionLabel(o, v, requestMode)}
              </option>
            ))}
          </select>
        )}
        <span className="cv-icons">
          {canHistory && (
            <button
              type="button"
              className={`afp-act${history ? ' is-on' : ''}`}
              title="History of this visit"
              aria-label={`History of visit ${v.seq}`}
              aria-expanded={history}
              onClick={() => setHistory((h) => !h)}
            >
              <Icon name="history" size={12} />
            </button>
          )}
          {canEdit && !editing && (
            <button
              type="button"
              className="afp-act"
              title={locked ?? 'Edit this visit'}
              aria-label={`Edit visit ${v.seq}`}
              disabled={locked !== null}
              onClick={() => setEditing(true)}
            >
              <Icon name="pencil" size={12} />
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              className="afp-act cv-del"
              title={locked ?? 'Delete this visit'}
              aria-label={`Delete visit ${v.seq}`}
              disabled={busy || locked !== null}
              onClick={() => setConfirming(true)}
            >
              <Icon name="trash" size={12} />
            </button>
          )}
        </span>
      </div>

      {checkingOut && (
        <form
          className="cv-outnote"
          onSubmit={(e) => {
            e.preventDefault();
            if (outNoteMissing) return;
            const checkIn = checkingOut.status === 'checked_in';
            const input = checkIn
              ? { ...checkingOut, checkin_note: outNote.trim() || null }
              : { ...checkingOut, checkout_note: outNote.trim() };
            remind(checkIn ? 'check_in' : 'check_out', () => { onPatch(input); setCheckingOut(null); });
          }}
          onKeyDown={(e) => { if (e.key === 'Escape') setCheckingOut(null); }}
        >
          <label className="field">
            <span className={`lbl${outNoteMissing ? ' is-missing' : ''}`}>
              {checkingOut.status === 'checked_in'
                ? 'Check-in note (optional)'
                : `Check-out note · ${checkingOut.checkout_outcome ? CHECK_OUT_OUTCOME_LABEL[checkingOut.checkout_outcome] : 'Check out'}`}
            </span>
            <textarea
              className="fld"
              rows={3}
              maxLength={VISIT_NOTE_MAX}
              value={outNote}
              onChange={(e) => setOutNote(e.target.value)}
              placeholder={checkingOut.status === 'checked_in' ? undefined : 'What was done on this visit?'}
              autoFocus
              disabled={busy}
            />
          </label>
          <div className="cv-form-foot">
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || outNoteMissing} title={outNoteMissing ? 'A note is required' : undefined}>
              <Icon name="check" size={14} />
              {checkingOut.status === 'checked_in'
                ? requestMode ? 'Request check-in' : 'Check in'
                : requestMode ? 'Request check-out' : 'Check out'}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setCheckingOut(null)} disabled={busy}>Cancel</button>
            {checkingOut.status !== 'checked_in' && <span className="cv-hint">A note is required to check out.</span>}
          </div>
        </form>
      )}

      {scheduling && mayScheduleOut && (
        <ScheduleCheckOutForm
          v={v}
          busy={busy}
          requestMode={requestMode}
          onCancel={() => setScheduling(false)}
          onSave={(input) => {
            const send = () => onSchedule(input, () => setScheduling(false));
            // Changing a schedule already set: they were told when they made it.
            if (sched) send();
            else remind('check_out', send);
          }}
        />
      )}

      {history && <VisitHistory visitId={v.id} />}

      {confirming && (
        <ConfirmDialog
          title={`Delete visit ${v.seq}?`}
          message={<>Visit {v.seq} · {v.visit_type}{v.tech_name ? ` (${v.tech_name})` : ''} will be removed from this work order.</>}
          note="The audit trail keeps a record of the visit and of this deletion. The old check-in/out fields will read the visit before it."
          confirmLabel="Delete visit"
          danger
          busy={busy}
          onConfirm={() => { setConfirming(false); onDelete(); }}
          onCancel={() => setConfirming(false)}
        />
      )}
      {locatable && <VisitLocation woId={v.task_id} visitId={v.id} canEdit={canEdit && !locked} />}
    </li>
  );
}

// ── A check-out scheduled ahead (0253) ───────────────────────────────────────

function ScheduleCheckOutForm({ v, busy, requestMode, onCancel, onSave }: {
  v: WoVisit;
  busy: boolean;
  requestMode: boolean;
  onCancel: () => void;
  onSave: (input: ScheduledCheckOutInput) => void;
}) {
  const s = v.scheduled_checkout;
  const [mode, setMode] = useState<'after' | 'at'>(s ? 'at' : 'after');
  const [hours, setHours] = useState('2');
  const [minutes, setMinutes] = useState('0');
  const [at, setAt] = useState(() => toLocalInput(s?.at ?? new Date(Date.now() + 2 * 3600_000).toISOString()));
  const [outcome, setOutcome] = useState<CheckOutOutcome | ''>(s?.outcome ?? '');
  const [note, setNote] = useState(s?.note ?? '');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  const when: string | null =
    mode === 'after'
      ? checkOutAfter(now, Number(hours || 0), Number(minutes || 0))?.toISOString() ?? null
      : fromLocalInput(at);
  const problem = !when
    ? mode === 'after' ? 'Enter how long from now' : 'Pick the date and time of the check-out'
    : scheduledCheckOutProblem(v, when, now) ??
      (!outcome ? 'Pick how the visit ends' : !note.trim() ? 'A note is required to check out' : null);

  return (
    <form
      className="cv-outnote cv-sched"
      onSubmit={(e) => {
        e.preventDefault();
        if (problem || !when || !outcome) return;
        // "After" is counted from the moment it is saved.
        const sendAt =
          mode === 'after' ? checkOutAfter(Date.now(), Number(hours || 0), Number(minutes || 0))?.toISOString() ?? when : when;
        onSave({ at: sendAt, outcome, note: note.trim() });
      }}
      onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}
    >
      <div className="cv-sched-when">
        <span className="lbl">{requestMode ? 'Send the check-out request' : 'Check out'}</span>
        <label className="cv-sched-opt">
          <input type="radio" name={`sched-${v.id}`} checked={mode === 'after'} onChange={() => setMode('after')} />
          after
        </label>
        <input
          className="fld cv-sched-num"
          type="number"
          min={0}
          max={168}
          value={hours}
          aria-label="Hours from now"
          disabled={mode !== 'after'}
          onChange={(e) => setHours(e.target.value)}
        />
        <span className="cv-hint">h</span>
        <input
          className="fld cv-sched-num"
          type="number"
          min={0}
          max={59}
          step={5}
          value={minutes}
          aria-label="Minutes from now"
          disabled={mode !== 'after'}
          onChange={(e) => setMinutes(e.target.value)}
        />
        <span className="cv-hint">min</span>
        <label className="cv-sched-opt">
          <input type="radio" name={`sched-${v.id}`} checked={mode === 'at'} onChange={() => setMode('at')} />
          at
        </label>
        <input
          className="fld"
          type="datetime-local"
          value={at}
          aria-label="Check-out date and time (Eastern)"
          disabled={mode !== 'at'}
          onChange={(e) => setAt(e.target.value)}
        />
      </div>
      <label className="field">
        <span className={`lbl${!outcome ? ' is-missing' : ''}`}>How the visit ends</span>
        <select className="fld" value={outcome} onChange={(e) => setOutcome(e.target.value as CheckOutOutcome | '')}>
          <option value="">Pick…</option>
          {CHECK_OUT_OUTCOMES.map((o) => (
            <option key={o} value={o}>{CHECK_OUT_OUTCOME_LABEL[o]}</option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className={`lbl${!note.trim() ? ' is-missing' : ''}`}>Check-out note</span>
        <textarea
          className="fld"
          rows={3}
          maxLength={VISIT_NOTE_MAX}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What was done on this visit?"
        />
      </label>
      <div className="cv-form-foot">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || problem !== null} title={problem ?? undefined}>
          <Icon name="clock" size={14} />
          {s ? 'Save schedule' : 'Schedule'}
        </button>
        <button type="button" className="btn btn-sm" onClick={onCancel} disabled={busy}>Cancel</button>
        <span className="cv-hint">
          {problem
            ? problem
            : `Sent at ${shortTime(when)} (Eastern)${requestMode ? ' as a request to a manager' : ''}. You can change it until then.`}
        </span>
      </div>
    </form>
  );
}

function StampCell({ parts, sameDayAs, live }: { parts: StampParts | null; sameDayAs?: StampParts | null; live?: boolean }) {
  if (!parts) return <span className={`cv-v${live ? ' is-live' : ''}`}>{DASH}</span>;
  const hideDay = Boolean(sameDayAs && sameDayAs.day === parts.day);
  return (
    <span className="cv-v">
      {!hideDay && <span className="cv-day">{parts.day}</span>}
      {parts.hm}
      <span className="cv-sec">{parts.sec}</span>
    </span>
  );
}

// ── Editing a visit ──────────────────────────────────────────────────────────

function VisitEditForm({ v, visitTypes, typeLocked, outBlocked, busy, onCancel, onSave }: {
  v: WoVisit;
  visitTypes: string[];
  typeLocked: string | null;
  outBlocked: string | null;
  busy: boolean;
  onCancel: () => void;
  onSave: (input: VisitInput) => void;
}) {
  const [type, setType] = useState(v.visit_type);
  const [tech, setTech] = useState(v.tech_name ?? '');
  const [phone, setPhone] = useState(v.tech_phone ?? '');
  // 0057 · undefined = the technician box was not touched; a uuid = picked
  // from the records; null = typed by hand.
  const [vendorId, setVendorId] = useState<string | null | undefined>(undefined);
  const [extras, setExtras] = useState<TechDraft[]>(() => v.extra_techs.map((t) => ({ name: t.name, phone: t.phone ?? '', vendor_id: t.vendor_id ?? null })));
  const [inAt, setInAt] = useState(toLocalInput(v.checked_in_at));
  const [outAt, setOutAt] = useState(toLocalInput(v.checked_out_at));
  // 2026-11-18 · typing a check-out time on a visit not yet out IS a
  // check-out, so it says how the visit ended.
  const [outcome, setOutcome] = useState<CheckOutOutcome | ''>('');
  const checkingOut = v.status !== 'checked_out' && outAt.trim() !== '';
  // 2026-12-02 · the check-out note: required with a new check-out, and
  // correctable (not emptied) on a visit already out.
  const [note, setNote] = useState(v.checkout_note ?? '');
  const showNote = checkingOut || v.status === 'checked_out';
  const noteMissing = showNote && !note.trim() && (checkingOut || Boolean(v.checkout_note));
  // 2026-12-22 · the check-in's note is optional.
  const checkingIn = v.status === 'planned' && inAt.trim() !== '' && !checkingOut;
  const [inNote, setInNote] = useState(v.checkin_note ?? '');

  const types = visitTypes.includes(v.visit_type) ? visitTypes : [v.visit_type, ...visitTypes];

  const submit = () => {
    // Only what changed goes over the wire, so an untouched stamp is never
    // rewritten (and never re-stamped by the status logic).
    const input: VisitInput = {};
    if (phone.trim() !== (v.tech_phone ?? '') && phone.trim() !== '' && usPhoneProblem(phone)) return;
    if (type !== v.visit_type) input.visit_type = type;
    if (tech.trim() !== (v.tech_name ?? '')) input.tech_name = tech.trim() || null;
    if (phone.trim() !== (v.tech_phone ?? '')) input.tech_phone = phone.trim() || null;
    if (vendorId !== undefined) input.vendor_id = vendorId;
    if (extrasProblem(extras)) return;
    const list = extrasInput(extras);
    if (JSON.stringify(list) !== JSON.stringify(extrasInput(v.extra_techs.map((t) => ({ name: t.name, phone: t.phone ?? '', vendor_id: t.vendor_id ?? null }))))) {
      input.extra_techs = list;
    }
    if (inAt !== toLocalInput(v.checked_in_at)) input.checked_in_at = fromLocalInput(inAt);
    if (outAt !== toLocalInput(v.checked_out_at)) input.checked_out_at = fromLocalInput(outAt);
    if (checkingOut) {
      if (!outcome) return;
      input.checkout_outcome = outcome;
    }
    if (noteMissing) return;
    if (inNote.trim() !== (v.checkin_note ?? '')) input.checkin_note = inNote.trim() || null;
    if (showNote && note.trim() !== (v.checkout_note ?? '')) input.checkout_note = note.trim();
    if (Object.keys(input).length === 0) { onCancel(); return; }
    onSave(input);
  };

  return (
    <form
      className="cv-form"
      onSubmit={(e) => { e.preventDefault(); submit(); }}
      onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}
    >
      <div className="cv-form-row">
        <label className="field">
          <span className="lbl">Visit type</span>
          <select className="fld" value={type} onChange={(e) => setType(e.target.value)} disabled={busy || typeLocked !== null} title={typeLocked ?? undefined}>
            {types.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label className="field">
          <span className="lbl">Technician</span>
          <TechPicker
            woId={v.task_id}
            value={tech}
            disabled={busy}
            onChange={(name) => { setTech(name); setVendorId(null); }}
            onPick={(h) => { setTech(h.name); if (h.phone) setPhone(usPhoneInputValue(h.phone)); setVendorId(h.id); }}
          />
        </label>
        <label className="field">
          <span className="lbl">Phone</span>
          <PhoneInput value={phone} onChange={setPhone} disabled={busy} />
        </label>
        <MethodReadOnly method={v.method} portal={v.method_portal} detail={v.method_detail} />
      </div>
      <ExtraTechs woId={v.task_id} value={extras} onChange={setExtras} busy={busy} />
      <div className="cv-form-row">
        <label className="field">
          <span className="lbl">Checked in</span>
          <input className="fld" type="datetime-local" step={1} value={inAt} onChange={(e) => setInAt(e.target.value)} disabled={busy} />
        </label>
        <label className="field">
          <span className="lbl">Checked out</span>
          <input className="fld" type="datetime-local" step={1} value={outAt} onChange={(e) => setOutAt(e.target.value)} disabled={busy || outBlocked !== null} title={outBlocked ?? undefined} />
        </label>
        {checkingOut && (
          <label className="field">
            <span className={`lbl${!outcome ? ' is-missing' : ''}`}>How did the visit end?</span>
            <select
              className="fld"
              value={outcome}
              onChange={(e) => setOutcome(e.target.value as CheckOutOutcome | '')}
              disabled={busy}
            >
              <option value="">Pick one…</option>
              {CHECK_OUT_OUTCOMES.map((o) => (
                <option key={o} value={o}>{CHECK_OUT_OUTCOME_LABEL[o]} → {CHECK_OUT_STATUS_NAME[o]}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      {(checkingIn || v.checkin_note) && (
        <div className="cv-form-row">
          <label className="field cv-notefield">
            <span className="lbl">Check-in note (optional)</span>
            <textarea className="fld" rows={3} maxLength={VISIT_NOTE_MAX} value={inNote} onChange={(e) => setInNote(e.target.value)} disabled={busy} />
          </label>
        </div>
      )}
      {showNote && (
        <div className="cv-form-row">
          <label className="field cv-notefield">
            <span className={`lbl${noteMissing ? ' is-missing' : ''}`}>Check-out note{checkingOut ? ' (required)' : ''}</span>
            <textarea
              className="fld"
              rows={3}
              maxLength={VISIT_NOTE_MAX}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="What was done on this visit?"
              disabled={busy}
            />
          </label>
        </div>
      )}
      <div className="cv-form-foot">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
          <Icon name="check" size={14} />
          Save visit
        </button>
        <button type="button" className="btn btn-sm" onClick={onCancel} disabled={busy}>Cancel</button>
        <span className="cv-hint">A corrected time keeps its history — the clock on the row shows who changed what.</span>
      </div>
    </form>
  );
}

// ── Logging a new visit ──────────────────────────────────────────────────────

function VisitComposer({ woId, visitTypes, defaultFrom, defaultMethod, defaultDetail, defaultPortal, busy, requestMode = false, onCancel, onSubmit }: {
  woId: string;
  visitTypes: string[];
  defaultFrom: string | null;
  defaultMethod: string | null;
  defaultDetail: string | null;
  defaultPortal: string | null;
  busy: boolean;
  requestMode?: boolean;
  onCancel: () => void;
  onSubmit: (input: VisitInput) => void;
}) {
  const [type, setType] = useState<string>('');
  const [tech, setTech] = useState('');
  const [phone, setPhone] = useState('');
  /** 0057 · the record the technician was picked from; null = typed by hand. */
  const [vendorId, setVendorId] = useState<string | null>(null);
  const [extras, setExtras] = useState<TechDraft[]>([]);
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  // 2026-12-03 · a check-in names the technician and their phone.
  const techMissing = visitTechMissingText(tech, phone) ?? extrasProblem(extras);

  const submit = () => {
    setTouched(true);
    if (!type || techMissing) return;
    if (phone.trim() !== '' && usPhoneProblem(phone)) return;
    // A new visit is the technician arriving: it is logged checked in (the
    // API stamps now and runs rule 2.2.2's On Site move or request).
    onSubmit({
      visit_type: type,
      status: 'checked_in',
      tech_name: tech.trim() || null,
      tech_phone: phone.trim() || null,
      ...(vendorId && tech.trim() ? { vendor_id: vendorId } : {}),
      extra_techs: extrasInput(extras),
      checkin_note: note.trim() || null,
      // 2026-11-10 (Elise) · the method is the client's / FM's, filled by the API.
    });
  };

  return (
    <form
      className="cv-composer"
      onSubmit={(e) => { e.preventDefault(); submit(); }}
      onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}
    >
      <div className="cv-form-row">
        <div className="field cv-typefield">
          <span className={`lbl${touched && !type ? ' is-missing' : ''}`}>Visit type</span>
          <div className="seg cv-types" role="group" aria-label="Visit type">
            {visitTypes.map((t) => (
              <button
                key={t}
                type="button"
                className={`seg-btn${type === t ? ' is-on' : ''}`}
                aria-pressed={type === t}
                onClick={() => setType(t)}
                disabled={busy}
              >
                {t}
              </button>
            ))}
          </div>
        </div>
        <label className="field">
          <span className={`lbl${touched && !tech.trim() ? ' is-missing' : ''}`}>Technician</span>
          <TechPicker
            woId={woId}
            value={tech}
            disabled={busy}
            autoFocus
            onChange={(name) => { setTech(name); setVendorId(null); }}
            onPick={(h) => { setTech(h.name); if (h.phone) setPhone(usPhoneInputValue(h.phone)); setVendorId(h.id); }}
          />
        </label>
        <label className="field">
          <span className={`lbl${touched && !phone.trim() ? ' is-missing' : ''}`}>Phone</span>
          <PhoneInput value={phone} onChange={setPhone} disabled={busy} />
        </label>
        <MethodReadOnly method={defaultMethod} portal={defaultPortal} detail={defaultDetail} />
      </div>
      <ExtraTechs woId={woId} value={extras} onChange={setExtras} busy={busy} />
      <div className="cv-form-row" style={{ marginTop: 10 }}>
        <label className="field cv-notefield">
          <span className="lbl">Check-in note (optional)</span>
          <textarea className="fld" rows={3} maxLength={VISIT_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} disabled={busy} />
        </label>
      </div>
      <div className="cv-form-foot">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
          <Icon name="plus" size={14} />
          {requestMode ? 'Request check-in' : 'Check in'}
        </button>
        <button type="button" className="btn btn-sm" onClick={onCancel} disabled={busy}>Cancel</button>
        {touched && !type && <span className="cv-hint">Pick the visit type first.</span>}
        {touched && type && techMissing && <span className="cv-hint">{techMissing}.</span>}
        {/* 0100 · where the method came from: the client's row for this Comp, or the FM table. */}
        {defaultFrom && defaultMethod && (
          <span className="cv-hint">Method from {defaultFrom}</span>
        )}
      </div>
    </form>
  );
}

// ── The other technicians (0200) ─────────────────────────────────────────────

interface TechDraft { name: string; phone: string; vendor_id: string | null }

const extrasInput = (list: TechDraft[]): VisitTech[] =>
  list.filter((t) => t.name.trim() || t.phone.trim()).map((t) => ({ name: t.name.trim(), phone: t.phone.trim() || null, vendor_id: t.vendor_id }));

/** Why the list cannot be saved yet, or null: every one is named, with a US phone. */
function extrasProblem(list: TechDraft[]): string | null {
  for (const t of extrasInput(list)) {
    const why = visitTechMissingText(t.name, t.phone) ?? usPhoneProblem(t.phone ?? '');
    if (why) return why;
  }
  return null;
}

function ExtraTechs({ woId, value, onChange, busy }: { woId: string; value: TechDraft[]; onChange: (v: TechDraft[]) => void; busy: boolean }) {
  const patch = (i: number, p: Partial<TechDraft>) => onChange(value.map((t, n) => (n === i ? { ...t, ...p } : t)));
  const problem = extrasProblem(value);
  return (
    <>
      {value.map((t, i) => (
        <div className="cv-form-row" key={i}>
          <label className="field">
            <span className="lbl">Technician {i + 2}</span>
            <TechPicker
              woId={woId}
              value={t.name}
              disabled={busy}
              onChange={(name) => patch(i, { name, vendor_id: null })}
              onPick={(h) => patch(i, { name: h.name, vendor_id: h.id, ...(h.phone ? { phone: usPhoneInputValue(h.phone) } : {}) })}
            />
          </label>
          <label className="field">
            <span className="lbl">Phone</span>
            <PhoneInput value={t.phone} onChange={(phone) => patch(i, { phone })} disabled={busy} />
          </label>
          <button
            type="button"
            className="afp-act cv-extra-del"
            title="Remove this technician"
            aria-label={`Remove technician ${i + 2}`}
            disabled={busy}
            onClick={() => onChange(value.filter((_, n) => n !== i))}
          >
            <Icon name="trash" size={12} />
          </button>
        </div>
      ))}
      {value.length < VISIT_EXTRA_TECHS_MAX && (
        <div className="cv-form-foot">
          <button type="button" className="linkbtn" disabled={busy} onClick={() => onChange([...value, { name: '', phone: '', vendor_id: null }])}>
            <Icon name="plus" size={12} />
            Add technician
          </button>
          {problem && <span className="cv-hint">{problem}.</span>}
        </div>
      )}
    </>
  );
}

/** 2026-11-16 (Elise) · a visit's phone is a US number: digits only, shaped
    (409) 555-0143 as they are typed; a number that cannot be a US one says
    why under the box (the API refuses it too). */
function PhoneInput({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled: boolean }) {
  const problem = value.trim() !== '' ? usPhoneProblem(value) : null;
  return (
    <>
      <input
        className={`fld${problem ? ' is-err' : ''}`}
        type="tel"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(usPhoneInputValue(e.target.value))}
        aria-invalid={problem ? true : undefined}
        disabled={disabled}
      />
      {problem && <span className="err"><Icon name="alert" size={12} />{problem}</span>}
    </>
  );
}

/** 2026-11-10 (Elise) · the check-in method is not editable on a visit: it is
    the client's check-in row for the Comp (else the FM's entry), changed in
    Clients › Check-in method. Shown here as plain text. */
function MethodReadOnly({ method, portal, detail }: { method: string | null; portal: string | null; detail: string | null }) {
  return (
    <div className="field cv-detailfield">
      <span className="lbl">Check-in method</span>
      <span className="cv-method-ro" title="Set on the client's page (Check-in method) — not editable on a visit">
        {method ? cicoMethodLabel(method, portal) : DASH}
        {detail ? ` · ${detail}` : ''}
      </span>
    </div>
  );
}

// ── Per-visit history ────────────────────────────────────────────────────────

function VisitHistory({ visitId }: { visitId: string }) {
  const q = useQuery({
    queryKey: ['wo-visit-history', visitId],
    queryFn: () => getVisitHistory(visitId),
    retry: 0,
  });

  let body: ReactNode;
  if (q.isLoading) {
    body = <span className="afp-none">Loading history…</span>;
  } else if (q.isError) {
    const forbidden = q.error instanceof ApiRequestError && q.error.status === 403;
    body = <span className="afp-none">{forbidden ? 'Your role cannot view history.' : 'History unavailable.'}</span>;
  } else {
    const items = q.data?.items ?? [];
    body = items.length === 0
      ? <span className="afp-none">No recorded changes.</span>
      : (
        <ol className="afp-history cv-history">
          {items.map((e: ActivityEntry) => {
            const who = e.actor?.display_name ?? 'System';
            return (
              <li key={e.id} className="afp-hrow">
                <span className={`audit-av${e.actor?.kind === 'service' ? ' is-service' : ''}`} aria-hidden="true">
                  {initials(who)}
                </span>
                <p className="afp-htext"><b>{who}</b> {describeVisitChange(e.before, e.after)}</p>
                <time className="audit-time" dateTime={e.created_at}>{feedTime(e.created_at)}</time>
              </li>
            );
          })}
        </ol>
      );
  }
  return <div className="cv-hist-wrap">{body}</div>;
}
