/* /work-orders/:woNumber/quote — the quote builder (Sprint 4).
   Ported from the approved comp, scratchpad/quote-comp.tpl.html.

   Three things the comp encodes that are easy to lose in a port:

   1. ROLE GATES ARE VISIBLE, NEVER HIDDEN (§3.5). A control the actor may not
      use renders locked, focusable and tooltipped — hiding it means nobody ever
      learns the action exists or who to ask.
   2. THE BLOCKED CTA EXPLAINS ITSELF (§3.3). The reason sits adjacent to the
      button, is what the button is aria-describedby, and clicking it jumps to
      the offending field.
   3. INVALID LINES ARE EXCLUDED, NOT ZEROED (§4). A half-typed line drops out of
      its subtotal and the footer says which — silently pricing it at $0 is how a
      quote goes out under-priced.
*/

import { MessageLines } from '../components/MessageLines';
import { askConfirm } from '../lib/appDialogs';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FocusEvent, ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiRequestError,
  approveQuote,
  cancelQuoteSubmission,
  retractQuote,
  unlockQuote,
  clientApproveQuote,
  clientDeclineQuote,
  createWorkOrderQuote,
  getQuoteSalesTax,
  getWorkOrder,
  getWorkOrderQuote,
  listAttachments,
  putWorkOrderQuote,
  rejectQuote,
  restoreQuoteOptions,
  sendQuote,
  startQuoteRound,
  submitQuote,
} from '../api/client';
import type { Quote, QuotePermissions, WoActionMap } from '../api/client';
import {
  QUOTE_CORRECTION_PENDING_TEXT,
  QUOTE_DECLINE_KIND_LABEL,
  QUOTE_DECLINE_KINDS,
  QUOTE_NOT_CORRECTED_TEXT,
  QUOTE_INCREASE_NOTE_HINT,
  QUOTE_INCREASE_NOTE_LABEL,
  QUOTE_UNDER_NTE_TEXT,
  QUOTE_UNLOCK_LABEL,
  quoteUnlockConfirmText,
  QUOTE_SEND_ONLY_OA_TEXT,
  effectiveQuotePath,
  quotePathFor,
  quoteSubmitLabelFor,
  QUOTE_SUBMITTED_STATUSES,
  quoteEditableBy,
  quoteOverNte,
  quoteOverNteWarning,
  quoteOverSendLimit,
  quoteSendLimitSentence,
  quoteTemplateHasContent,
  quoteTotalForNte,
  type QuoteDeclineKind,
  ADD_PROPOSED_WORK_LABEL,
  mergePickedOptions,
  PROPOSED_MOVED_TO_INCURRED_TEXT,
  optionHasContent,
  shownWoNumber,
} from '@theone/shared';
import { AppShell } from '../components/AppShell';
import { QuoteHistoryButton } from '../components/quote/QuoteHistoryButton';
import { RateChangeButton } from '../components/quote/RateChangeButton';
import { useAuth } from '../auth/AuthProvider';
import { CopyButton } from '../components/CopyButton';
import { ImportTranscriptButton } from '../components/quote/ImportTranscriptButton';
import { QuoteTemplatesButton } from '../components/quote/QuoteTemplatesButton';
import { Icon } from '../components/Icon';
import { createPortal } from 'react-dom';
import { WO_TABS_ASIDE_ID } from '../lib/woTabsAside';
import { useWoTabActive } from '../lib/woTabActive';
import { LineItemsTable, AddLineButton, linesCarryTax, linesSpanDays } from '../components/quote/LineItemsTable';
import { MoneyRail } from '../components/quote/MoneyRail';
import { cardChargesNoTrip, salesTaxLabel } from '@theone/shared';
import { NoIncurredChargesToggle, QuoteTaxBar, sectionTax } from '../components/quote/QuoteTaxBar';
import { OptionCard } from '../components/quote/OptionCard';
import { QuotePipeline } from '../components/quote/QuoteStatusPill';
import { ScopeList } from '../components/quote/ScopeList';
import { SectionNotes } from '../components/quote/SectionNotes';
import { SectionFoldButton } from '../components/quote/SectionFold';
import { SectionResetButton } from '../components/quote/SectionResetButton';
import { QuoteCopyButtons, SummaryCard } from '../components/quote/SummaryCard';
import type { DraftLine, DraftQuote, DraftSection } from '../lib/quoteDraft';
import {
  blankOption,
  clearLocalDraft,
  draftTotalCost,
  totalCostMissing,
  TOTAL_COST_FIELD_ID,
  fromQuote,
  carryUnsavedLines,
  readLocalDraft,
  removeAt,
  replaceAt,
  resetDraft,
  resetSectionItems,
  salesTaxMissing,
  applyTemplate,
  lockedTemplateContentFrom,
  templateContentFrom,
  toUpdateInput,
  writeLocalDraft,
} from '../lib/quoteDraft';
import {
  computeQuoteTotals,
  excludedNote,
  parsePct,
  problemChipText,
  quoteProblems,
  sumLines,
  usd,
} from '../lib/quoteTotals';
import { FIELD, field, str } from '../lib/fields';
import { deriveSite } from '../lib/woDerive';
import { useInvalidateObligations } from '../hooks/useObligations';
import { QuoteDocument, QuotePdfButton } from './QuotePrintPage';
import { QuotePictures } from '../components/quote/QuotePictures';
import { usePrintTemplate } from './DocPrintPages';
import { QUIET_MUTATION } from '../lib/queryClient';

/** How long the form sits still before the draft is flushed (§3.9 autosave). */
const AUTOSAVE_MS = 900;
const PREVIEW_PREF_KEY = 'theone.quote.preview';

type DecisionSheet =
  | { kind: 'approve'; sectionKey: string | null }
  | { kind: 'decline'; sectionKey: string | null }
  | null;


// L6 (UAT Wave D): one label set for the three quote acts — Approve (the
// internal yes), Send to client, Record client decision (approved / declined).
const CLIENT_DECISION_LABEL = 'Record client decision';
// 2026-12-27 (Elise) · on the bar: "Client’s answer", then the two answers.
const CLIENT_ANSWER_LABEL = 'Client’s answer';
const CLIENT_DECISION_APPROVED = 'Approved';
const CLIENT_DECISION_DECLINED = 'Declined';
// 0109: brings back the options a bill-for-incurred decline took off.
const RESTORE_OPTIONS_LABEL = 'Restore removed options';

export function QuoteBuilderPage() {
  const { woNumber = '' } = useParams<{ woNumber: string }>();
  return <QuoteBuilder woNumber={woNumber} />;
}

/** The quote builder. Its own page (/work-orders/:wo/quote), and since
    2026-10-27 also the body of the work order's Quotes tab (`embedded`): the
    quote opens right there, no "Open quote" click. Embedded, it draws no
    AppShell or breadcrumb, and leaving the tab sends anything typed since the
    last autosave instead of asking. */
export function QuoteBuilder({ woNumber, embedded = false }: { woNumber: string; embedded?: boolean }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const invalidateObligations = useInvalidateObligations();
  const { can } = useAuth();

  const woQuery = useQuery({
    queryKey: ['work-orders', 'detail', woNumber],
    queryFn: () => getWorkOrder(woNumber),
    enabled: woNumber.length > 0,
  });
  // Elise, 2026-12-15: the quote names the client's WO #, never our own id.
  const shownWo = shownWoNumber(woQuery.data?.ext_name, woNumber);

  const quoteKey = ['wo-quote', woNumber] as const;
  const quoteQuery = useQuery({
    queryKey: quoteKey,
    queryFn: () => getWorkOrderQuote(woNumber),
    enabled: woNumber.length > 0,
  });

  const taxQuery = useQuery({
    queryKey: ['wo-quote-tax', woNumber],
    queryFn: () => getQuoteSalesTax(woNumber),
    enabled: woNumber.length > 0,
    staleTime: 5 * 60_000,
  });

  // 2026-10-28 (Elise) · the quote at the top of the builder, drawn from the
  // SAVED quote so it follows each autosave: plain text by default (the
  // summary that goes to the client), or the client's document. Which one is
  // remembered per browser.
  const printTpl = usePrintTemplate('quote');
  const [previewMode, setPreviewMode] = useState<'text' | 'client'>(() => {
    try {
      return window.localStorage.getItem(PREVIEW_PREF_KEY) === 'client' ? 'client' : 'text';
    } catch {
      return 'text';
    }
  });
  const pickPreview = (mode: 'text' | 'client') =>
    setPreviewMode(() => {
      try {
        window.localStorage.setItem(PREVIEW_PREF_KEY, mode);
      } catch {
        /* the choice just is not remembered */
      }
      return mode;
    });

  const quote = quoteQuery.data?.quote ?? null;
  const permissions: QuotePermissions | null =
    quote?.permissions ?? quoteQuery.data?.permissions ?? null;
  /** The WO-status gate (G-W01): the quote carries it; before a quote exists the WO detail does. */
  const woActions: WoActionMap | null = quote?.wo_actions ?? woQuery.data?.actions ?? null;
  const allows = (a: keyof WoActionMap) => woActions?.[a]?.allowed ?? true;
  const blockedReason = (a: keyof WoActionMap) => woActions?.[a]?.reason ?? null;

  // ── Draft state ────────────────────────────────────────────────────────────
  const [draft, setDraft] = useState<DraftQuote | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  // The Day column is hidden until a section's "Multi-day job" link is
  // pressed (or a line already sits past Day 1); keyed by section key.
  // Keyed by the SAVED section id when there is one: the form is re-seeded
  // from the server (fresh keys) after saves and live updates, which used to
  // drop the column a moment after it was pressed (2026-11-10).
  const [dayShown, setDayShown] = useState<Record<string, boolean>>({});
  const dayKey = (s: DraftSection) => s.id ?? s.key;
  const setDayFor = (s: DraftSection, on: boolean) => setDayShown((m) => ({ ...m, [dayKey(s)]: on }));
  // "Tech reported that…" is one line that grows with its text (2026-10-22).
  const reportRef = useRef<HTMLTextAreaElement | null>(null);
  const reportText = draft?.sections[0]?.narrative ?? '';
  useEffect(() => {
    const el = reportRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [reportText]);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // UAT Wave C (M5): Send and the client's decision move the work order's
  // status too; the reply says where it went, or why it stayed.
  const [statusNote, setStatusNote] = useState<string | null>(null);
  // M6: the file that records the client's approval, when there is no note.
  const [decisionFile, setDecisionFile] = useState('');
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectNote, setRejectNote] = useState('');
  const [decision, setDecision] = useState<DecisionSheet>(null);
  // Elise, 2026-12-09 · Mark as correct under the NTE with several options:
  // the manager picks the one being done (its place in the round).
  // Elise, 2026-12-27 · an NTE increase is marked as correct with an optional note.
  const [correctOpen, setCorrectOpen] = useState(false);
  const [correctNote, setCorrectNote] = useState('');
  const [pickOpen, setPickOpen] = useState(false);
  const [pickIndex, setPickIndex] = useState<number | null>(null);
  // Elise, 2026-12-16 · the options the client approved (one or several).
  const [approveKeys, setApproveKeys] = useState<string[]>([]);
  const [decisionNote, setDecisionNote] = useState('');
  const [decisionOnSite, setDecisionOnSite] = useState(false);
  // 0109 · a decline is Challenged (re-quote) or Bill for incurred only.
  const [declineKind, setDeclineKind] = useState<QuoteDeclineKind | null>(null);
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  // 2026-10-27 · "Reset quote" asks first; the autosave saves the reset.
  const [resetOpen, setResetOpen] = useState(false);

  // Re-seed the form from the server when the quote's IDENTITY changes — its
  // id, its status or its revision — or, since live updates (2026-11-02), when
  // somebody else saved it (`updated_at` moved) while this person has nothing
  // unsaved. This person's own autosave sets the signature from its response
  // (onSuccess below), so a round-trip never re-seeds; and while they are
  // typing, or a save is in flight, another person's save waits.
  const identity = quote ? `${quote.id}:${quote.status}:${quote.rev}` : null;
  const signature = quote ? `${identity}:${quote.updated_at}` : null;
  const loadedSignature = useRef<string | null>(null);
  // The server's updated_at the form was last in step with (the local copy's base).
  const baseRef = useRef<string>('');
  const draftRef = useRef<DraftQuote | null>(null);
  draftRef.current = draft;
  const [saving, setSaving] = useState(false);
  // 2026-11-16 · lines vanished: a save that came back marked the form clean
  // even when more had been typed while it was in flight, so those edits were
  // never sent and the next re-seed dropped them. Every edit bumps
  // `editVersion`; a save records the version it carried in `savedVersion`,
  // and the form is clean only when the two agree. Saves also run one at a
  // time (`inflight`), so an older body can never land after a newer one.
  const editVersion = useRef(0);
  const savedVersion = useRef(0);
  const inflight = useRef<Promise<unknown> | null>(null);
  const [saveFailedAt, setSaveFailedAt] = useState<number | null>(null);
  useEffect(() => {
    if (!quote || signature === loadedSignature.current) return;
    const sameQuote = loadedSignature.current?.startsWith(`${identity}:`) ?? false;
    if (sameQuote && (dirty || saving)) return;
    loadedSignature.current = signature;
    baseRef.current = quote.updated_at;
    // 2026-11-06 · a reload brings back what was typed, unfinished lines
    // included, while nobody else has saved the quote since.
    const local = identity ? readLocalDraft(woNumber, identity, quote.updated_at) : null;
    const fresh = local ?? fromQuote(quote);
    // Somebody else saved the same quote: take their version, but keep the
    // rows this person has not finished (no Type or no description yet),
    // which were never sent and would otherwise vanish.
    setDraft(sameQuote && !local ? carryUnsavedLines(draftRef.current, fresh) : fresh);
    // A restored copy may hold complete lines typed just before the reload:
    // let the autosave send them.
    editVersion.current += 1;
    if (local === null) savedVersion.current = editVersion.current;
    setSaveFailedAt(null);
    setDirty(local !== null);
    // Seed the chip from the quote's own updated_at, so a saved quote does not
    // greet its author with "not saved yet".
    const t = Date.parse(quote.updated_at);
    setSavedAt(Number.isNaN(t) ? null : t);
  }, [quote, signature, identity, dirty, saving]);

  const status = quote?.status ?? 'draft';
  const canEdit = permissions?.can_edit ?? false;
  const canApprove = permissions?.can_approve ?? false;
  const canClientDecide = permissions?.can_client_decide ?? false;
  // 2026-11-14 (Elise): a quote above the NTE is sent with a warning
  // (overNte below); the client's approval then sets the NTE.
  // 2026-11-16 (Elise): an open NTE override (cost over NTE) no longer holds
  // the quote — it holds payments only. The quote is how the NTE is raised.
  /** Edits stop once a quote is approved (§1) and whenever the WO status closes quoting. */
  // 2026-10-29 (Elise): once submitted, only a manager (approve grant) edits
  // it — the shared rule the API's updateQuote enforces.
  const editable = quoteEditableBy(status, canEdit, canApprove) && allows('quote.edit');

  const totalCost = quote?.totals.total_cost ?? null;
  const nte = quote?.totals.nte ?? woQuery.data?.money?.nte ?? woQuery.data?.nte ?? null;

  // 0046 · the OT multiplier the quote was priced with (its contract's, or
  // the house ×1.5). Every live figure on the screen uses the same one.
  const otMult = quote?.rates?.ot_multiplier ?? 1.5;
  // 2026-11-04 · only an SFM work order's quote carries tax (quoteTaxApplies).
  const taxApplies = quote?.tax_applies !== false;
  const taxBasis = quote?.tax_basis ?? 'all';
  const totals = useMemo(
    () => {
      if (!draft) return null;
      const typed = draftTotalCost(draft);
      const cost = draft.is_cost_tbd ? null : typed === undefined ? totalCost : typed;
      return computeQuoteTotals(draft, cost, otMult, taxApplies, taxBasis);
    },
    [draft, totalCost, otMult, taxApplies, taxBasis],
  );
  // 2026-12-03 (Elise) · the Total Cost is required too, while it can be typed.
  const costMissing = !!draft && editable && totalCostMissing(draft);
  // 0255 (Elise, 2026-12-22) · so is the sales tax, on a quote that carries it.
  const taxMissing = !!draft && editable && taxApplies && salesTaxMissing(draft);
  const problems = useMemo(
    () => [
      ...(taxMissing ? [{ fieldId: 'sales-tax', message: 'Sales tax is required: type the % (0 is accepted)' }] : []),
      ...(draft ? quoteProblems(draft) : []),
      ...(costMissing ? [{ fieldId: TOTAL_COST_FIELD_ID, message: 'Total Cost is required: type it or tick TBD' }] : []),
    ],
    [draft, costMissing, taxMissing],
  );
  // Above the NTE (the dearest option, from the live figures, as the API
  // compares) the quote is sent with a warning since 2026-11-14.
  const nteTotal = totals
    ? quoteTotalForNte({ grand_total: totals.grandTotal, option_totals: totals.options.map((o) => ({ grand_total: o.grandTotal })) })
    : null;
  const overNte = nte !== null && nteTotal !== null ? quoteOverNte(nteTotal, nte) : (quote?.permissions?.over_nte ?? false);
  // 2026-12-03 (Elise) · under the NTE, an increase on site, or above it off
  // site: read off the live figures while it is a draft, as the API will.
  // Elise, 2026-12-14 · a BFI job is corrected by a manager and never goes to
  // the client, whatever its amount.
  const bfiJob = quote?.bfi_job === true;
  const path = bfiJob ? 'unte' : effectiveQuotePath(status, quote?.correction_path, quotePathFor(nteTotal ?? 0, nte, quote?.on_site === true));
  const submitLabel = quoteSubmitLabelFor(path);
  // 2026-11-16 (Elise) · an ATL sends up to their limit ($5,000 unless Admin ›
  // Users says otherwise); above it Send is theirs to watch and Submit for
  // approval hands the quote to a Team Lead. Live figures, as the API compares.
  const sendLimit = permissions?.send_limit ?? null;
  const overSendLimit = nteTotal !== null ? quoteOverSendLimit(nteTotal, sendLimit) : (permissions?.over_send_limit ?? false);
  // 2026-12-10 (Elise) · OA, TL, ATL and above send (`can_send`, 2026-12-11).
  const canSend = (permissions?.can_send ?? false) && !overSendLimit;
  const sendLockTip = overSendLimit && sendLimit !== null && nteTotal !== null
    ? quoteSendLimitSentence(nteTotal, sendLimit)
    : QUOTE_SEND_ONLY_OA_TEXT;

  // ── Autosave ───────────────────────────────────────────────────────────────
  const saveMutation = useMutation({
    mutationFn: (vars: { next: DraftQuote; version: number }) => putWorkOrderQuote(woNumber, toUpdateInput(vars.next)),
    meta: QUIET_MUTATION,
    onMutate: () => setSaving(true),
    onSettled: () => setSaving(false),
    onSuccess: (res, vars) => {
      // Keep the server's canonical numbers/summary, but do NOT let the response
      // re-seed the form (see loadedSignature above).
      loadedSignature.current = `${res.quote.id}:${res.quote.status}:${res.quote.rev}:${res.quote.updated_at}`;
      baseRef.current = res.quote.updated_at;
      if (draftRef.current) {
        writeLocalDraft(woNumber, {
          identity: `${res.quote.id}:${res.quote.status}:${res.quote.rev}`,
          base: res.quote.updated_at,
          draft: draftRef.current,
        });
      }
      queryClient.setQueryData(quoteKey, { quote: res.quote, permissions });
      setSavedAt(Date.now());
      savedVersion.current = Math.max(savedVersion.current, vars.version);
      setSaveFailedAt(null);
      // Typed while this save was in flight: still dirty, the autosave below
      // sends the rest as soon as `saving` drops.
      if (savedVersion.current === editVersion.current) setDirty(false);
    },
    onError: (err, vars) => {
      setSaveFailedAt(vars.version);
      setActionError(errorText(err, 'Could not save the draft.'));
    },
  });

  const saveAsyncRef = useRef(saveMutation.mutateAsync);
  saveAsyncRef.current = saveMutation.mutateAsync;
  /** One save at a time; the promise is kept so a flush can wait for it. */
  const startSave = useCallback(() => {
    const next = draftRef.current;
    if (!next || inflight.current) return;
    const p = saveAsyncRef.current({ next, version: editVersion.current }).catch(() => undefined);
    inflight.current = p;
    void p.finally(() => {
      if (inflight.current === p) inflight.current = null;
    });
  }, []);

  useEffect(() => {
    if (!draft || !editable || !dirty || saving) return;
    // A refused save is not retried until something changes.
    if (saveFailedAt === editVersion.current) return;
    const t = setTimeout(startSave, AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [draft, editable, dirty, saving, saveFailedAt, startSave]);

  // 2026-11-06 · every change is also kept in this browser at once, so a
  // reload (or leaving by mistake) never loses an unfinished line. A quote
  // nobody may edit any more keeps no copy.
  useEffect(() => {
    if (!quote || !identity || !draft) return;
    if (!editable) {
      clearLocalDraft(woNumber);
      return;
    }
    if (dirty) writeLocalDraft(woNumber, { identity, base: baseRef.current, draft });
  }, [quote, identity, draft, editable, dirty, woNumber]);

  // Embedded in the Quotes tab, switching tabs unmounts the builder before the
  // autosave fires: send what is pending on the way out.
  // 2026-11-19 (Elise): on the work order's Quote tab the autosave chip sits
  // beside the tab strip (after All fields). A hook, so it sits here, above
  // the loading / error returns: below them it crashed the page.
  const [autosaveSlot, setAutosaveSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setAutosaveSlot(embedded ? document.getElementById(WO_TABS_ASIDE_ID) : null);
  }, [embedded]);
  const pendingRef = useRef<DraftQuote | null>(null);
  pendingRef.current = draft && editable && dirty ? draft : null;
  useEffect(() => {
    if (!embedded) return;
    return () => {
      const pending = pendingRef.current;
      if (!pending) return;
      const pendingVersion = editVersion.current;
      // Wait for a save already in flight (never race it), then send only
      // what it did not already carry.
      void (inflight.current ?? Promise.resolve())
        .then(() => (savedVersion.current >= pendingVersion ? null : putWorkOrderQuote(woNumber, toUpdateInput(pending))))
        .then((res) => {
          if (!res) return;
          savedVersion.current = pendingVersion;
          // Keep the local copy in step with this save, or coming back to
          // the tab would find it out of date and drop the unfinished lines.
          writeLocalDraft(woNumber, {
            identity: `${res.quote.id}:${res.quote.status}:${res.quote.rev}`,
            base: res.quote.updated_at,
            draft: pending,
          });
          queryClient.setQueryData(['wo-quote', woNumber], (old: { permissions?: QuotePermissions | null } | undefined) => ({
            quote: res.quote,
            permissions: old?.permissions ?? null,
          }));
        })
        .catch(() => undefined);
    };
  }, [embedded, woNumber, queryClient]);

  const update = useCallback((next: DraftQuote) => {
    editVersion.current += 1;
    setDraft(next);
    setDirty(true);
  }, []);

  const setSection = useCallback(
    (index: number, next: DraftSection) => {
      editVersion.current += 1;
      setDraft((cur) => (cur ? { ...cur, sections: replaceAt(cur.sections, index, next) } : cur));
      setDirty(true);
    },
    [],
  );

  // ── Lifecycle actions ──────────────────────────────────────────────────────
  const runAction = (fn: () => Promise<{ quote: Quote }>) => {
    setActionError(null);
    return fn()
      .then((res) => {
        const m = res.quote.status_move;
        const moved = m ? (m.moved ? `The work order moved to ${m.status}.` : m.reason ? `The work order stayed where it was (not moved to ${m.status}): ${m.reason}` : null) : null;
        setStatusNote([moved, res.quote.teams_note].filter(Boolean).join(' ') || null);
        queryClient.setQueryData(quoteKey, { quote: res.quote, permissions });
        // A transition changes status (and reject bumps rev) → the effect above
        // re-seeds the form from the returned quote.
        void queryClient.invalidateQueries({ queryKey: ['work-orders', 'detail', woNumber] });
        void queryClient.invalidateQueries({ queryKey: ['quotes'] });
        // S5: submit starts quote_review_owed; approve/reject silences it; send
        // silences quote_owed. One re-read covers every transition.
        invalidateObligations();
      })
      .catch((err) => setActionError(errorText(err, 'The action failed.')));
  };

  const flushThen = async (fn: () => Promise<{ quote: Quote }>) => {
    // Let an autosave in flight land first, then send what it did not carry.
    if (inflight.current) await inflight.current;
    const current = draftRef.current;
    const version = editVersion.current;
    if (current && savedVersion.current < version) {
      try {
        await putWorkOrderQuote(woNumber, toUpdateInput(current));
        savedVersion.current = version;
        if (editVersion.current === version) setDirty(false);
        setSavedAt(Date.now());
      } catch (err) {
        setActionError(errorText(err, 'Could not save the draft before submitting.'));
        return;
      }
    }
    await runAction(fn);
  };

  // 2026-12-03 · the PDF is drawn from the saved quote, so what was just typed
  // is saved first.
  const saveBeforePdf = async () => {
    if (!editable) return;
    if (inflight.current) await inflight.current;
    if (savedVersion.current < editVersion.current) {
      startSave();
      if (inflight.current) await inflight.current;
    }
    if (savedVersion.current < editVersion.current) {
      throw new Error('Your last changes are not saved yet, so the PDF was not made. Try again once they are saved.');
    }
  };

  const submitMutation = useMutation({ mutationFn: () => flushThen(() => submitQuote(woNumber)) });
  const approveMutation = useMutation({
    // Mark as correct: the manager's internal yes and nothing more. Sending is
    // its own click, Send to client (2026-12-03).
    // Under the NTE the option being done then moves into Incurred
    // (Elise, 2026-12-09); with several, `optionIndex` names it.
    mutationFn: (optionIndex: number | null) => flushThen(() => approveQuote(woNumber, optionIndex, path === 'ios' ? correctNote.trim() || null : null)),
    onSuccess: () => {
      setCorrectOpen(false);
      setCorrectNote('');
      setPickOpen(false);
      setPickIndex(null);
    },
  });
  const sendMutation = useMutation({ mutationFn: () => flushThen(() => sendQuote(woNumber)) });
  const cancelMutation = useMutation({ mutationFn: () => runAction(() => cancelQuoteSubmission(woNumber)) });
  // 2026-11-10 (Elise) · the submitter takes the quote back to draft to edit.
  const retractMutation = useMutation({ mutationFn: () => runAction(() => retractQuote(woNumber)) });
  const unlockMutation = useMutation({ mutationFn: () => flushThen(() => unlockQuote(woNumber)) });
  const newRoundMutation = useMutation({ mutationFn: () => runAction(() => startQuoteRound(woNumber)) });
  const rejectMutation = useMutation({
    // 2026-11-15 · a manager's corrections are saved before it goes back.
    mutationFn: () => flushThen(() => rejectQuote(woNumber, rejectNote.trim())),
    onSuccess: () => {
      setRejectOpen(false);
      setRejectNote('');
    },
  });
  const decisionMutation = useMutation({
    mutationFn: async () => {
      if (!decision || !draft) return;
      const section = draft.sections.find((s) => s.key === decision.sectionKey);
      if (decision.kind === 'approve') {
        const ids = draft.sections.filter((s) => approveKeys.includes(s.key) && s.id).map((s) => s.id as string);
        if (ids.length === 0) throw new Error('Pick the option the client approved');
        await runAction(() =>
          clientApproveQuote(woNumber, {
            section_ids: ids,
            note: decisionNote.trim() || null,
            on_site: decisionOnSite,
            attachment_id: decisionFile || null,
          }),
        );
      } else {
        if (!declineKind) throw new Error('Pick Challenged or Bill for incurred only');
        await runAction(() =>
          clientDeclineQuote(woNumber, {
            note: decisionNote.trim(),
            // Bill for incurred only is always the whole quote.
            section_id: declineKind === 'bfi' ? null : section?.id ?? null,
            kind: declineKind,
          }),
        );
      }
    },
    onSuccess: () => {
      setDecision(null);
      setDecisionNote('');
      setDecisionOnSite(false);
      setDecisionFile('');
      setDeclineKind(null);
    },
  });
  const restoreMutation = useMutation({ mutationFn: () => runAction(() => restoreQuoteOptions(woNumber)) });
  // M6: the work order's files, offered as the client's approval on record.
  const filesQuery = useQuery({
    queryKey: ['wo-attachments', woQuery.data?.id ?? ''],
    queryFn: () => listAttachments(woQuery.data!.id),
    enabled: Boolean(decision?.kind === 'approve' && woQuery.data?.id),
    retry: 0,
  });
  const decisionFiles = (filesQuery.data?.items ?? []).filter((f) => f.review_status !== 'declined');
  const createMutation = useMutation({
    mutationFn: () => createWorkOrderQuote(woNumber),
    onSuccess: (res) => queryClient.setQueryData(quoteKey, { quote: res.quote, permissions }),
    onError: (err) => setActionError(errorText(err, 'Could not create the quote.')),
  });

  // ── Chrome ─────────────────────────────────────────────────────────────────
  const guard = (to: string) => (e: { preventDefault: () => void }) => {
    // §3.9 — anything typed since the last flush is not on the quote yet.
    if (dirty) {
      e.preventDefault();
      setLeaveTo(to);
    }
  };

  const woHref = `/work-orders/${encodeURIComponent(woNumber)}`;
  const breadcrumb = (
    <nav className="crumbs" aria-label="Breadcrumb">
      <button
        type="button"
        className="crumb-back"
        aria-label={`Back to ${shownWo}`}
        onClick={(e) => {
          if (dirty) guard(woHref)(e);
          else navigate(woHref);
        }}
      >
        <Icon name="arrow-l" size={14} />
      </button>
      <Link className="crumb" to="/" onClick={guard('/')}>Work Orders</Link>
      <span className="crumb-sep" aria-hidden="true">/</span>
      <Link className="crumb is-id" to={woHref} onClick={guard(woHref)}>{shownWo}</Link>
      <span className="crumb-sep" aria-hidden="true">/</span>
      <span className="crumb-cur" aria-current="page">Quote</span>
    </nav>
  );

  const sheets = (
    <>
      {leaveTo && (
        <DismissSheet
          onStay={() => setLeaveTo(null)}
          onLeave={() => {
            setLeaveTo(null);
            navigate(leaveTo);
          }}
        />
      )}
      {resetOpen && (
        <ResetSheet
          round={draft?.current_round ?? 1}
          onCancel={() => setResetOpen(false)}
          onReset={() => {
            setResetOpen(false);
            if (!draft) return;
            setShowErrors(false);
            setDayShown({});
            update(resetDraft(draft, quote?.labor_rate?.trip_rate));
          }}
        />
      )}
    </>
  );
  // UAT #25 (2026-11-16): leaving a text box (a note to the customer, specs,
  // a scope line) saves at once instead of waiting for the autosave pause, so
  // the Quote card at the top shows it as soon as the person moves on.
  const saveOnLeave = (e: FocusEvent<HTMLElement>) => {
    const el = e.target;
    if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) return;
    if (!editable || !dirty || saveFailedAt === editVersion.current) return;
    startSave();
  };
  const shell = (children: ReactNode) =>
    embedded ? (
      <div className="qb qb-embedded" onBlurCapture={saveOnLeave}>
        {children}
        {sheets}
      </div>
    ) : (
      <AppShell active="Work Orders" breadcrumb={breadcrumb}>
        <div className="canvas-inner qb" onBlurCapture={saveOnLeave}>{children}</div>
        {sheets}
      </AppShell>
    );

  // Hooks before the early returns below (2026-11-19): the autosave chip's
  // slot beside the tab strip, and whether the tab is the one showing.
  // 2026-11-19 · the tab stays mounted while hidden: no chip beside another tab.
  const tabActive = useWoTabActive();

  if (quoteQuery.isLoading || woQuery.isLoading) {
    return shell(<div className="wo-state"><b>Loading the quote…</b></div>);
  }

  if (quoteQuery.isError) {
    return shell(
      <div className="wo-state">
        <Icon name="alert" size={22} />
        <b>Could not load this quote</b>
        <span>{errorText(quoteQuery.error, 'Is the API running on :5174?')}</span>
        <Link className="btn" to={woHref}>Back to {shownWo}</Link>
      </div>,
    );
  }

  // ── No quote yet ───────────────────────────────────────────────────────────
  if (!quote || !draft || !totals) {
    const createBlocked = !allows('quote.create');
    return shell(
      <div className="wo-state">
        <Icon name="file" size={22} />
        <b>No quote on {shownWo} yet</b>
        <span>
          A quote opens with the INCURRED section — the work already performed — and one proposed
          option.
        </span>
        {actionError && <span className="err"><Icon name="alert" size={12} />{actionError}</span>}
        {createBlocked ? (
          <span className="tipwrap">
            <button type="button" className="btn btn-lg btn-locked" tabIndex={0} aria-disabled="true" aria-describedby="lockTipCreate">
              <Icon name="lock" size={14} />
              Create quote
            </button>
            <span className="tip tip-below" id="lockTipCreate" role="tooltip">
              <Icon name="lock" size={12} />
              {blockedReason('quote.create')}
            </span>
          </span>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-lg"
            disabled={createMutation.isPending}
            onClick={() => createMutation.mutate()}
          >
            <Icon name="plus" size={14} />
            {createMutation.isPending ? 'Creating…' : 'Create quote'}
          </button>
        )}
        {/* 0077 · or let the AI draft it from a meeting / call transcript. */}
        <ImportTranscriptButton
          woNumber={woNumber}
          shownWo={shownWo}
          size="lg"
          disabledReason={createBlocked ? blockedReason('quote.create') : null}
        />
      </div>,
    );
  }

  const wo = woQuery.data;
  const site = wo ? deriveSite(wo) : null;
  const fields = wo?.fields ?? {};
  const incurred = draft.sections[0];
  const currentRound = draft.current_round;
  const allOptions = draft.sections.map((s, i) => ({ s, i })).filter((x) => x.s.kind === 'option');
  // 2026-11-16 (Elise, #50) · an option the client approved is work we now
  // owe: it is drawn inside Incurred as Day 1, Day 2… (one per approval, in
  // round order) and the original incurred lines read Day 0. Display only —
  // the sections and the totals are as they were.
  const approvedWork = allOptions.filter((x) => x.s.approved).sort((a, b) => a.s.round - b.s.round);
  const options = allOptions.filter((x) => x.s.round === currentRound && !x.s.approved);
  // Elise, 2026-12-09 · the options holding work (with their place in the
  // round), and whether the decided quote may take more proposed work.
  const filledOptions = options.map((x, idx) => ({ ...x, idx })).filter((x) => optionHasContent(x.s));
  const canAddProposed = status === 'client_approved' || (status === 'approved' && path === 'unte');
  const priorRounds = Array.from(
    allOptions.filter((x) => x.s.round < currentRound && !x.s.approved).reduce((m, x) => {
      const list = m.get(x.s.round) ?? [];
      list.push(x);
      m.set(x.s.round, list);
      return m;
    }, new Map<number, typeof allOptions>()),
  ).sort((a, b) => a[0] - b[0]);
  const incurredTotals = sumLines(incurred.lines, otMult, taxApplies, taxBasis);
  const approvedTotals = approvedWork.map((x) => sumLines(x.s.lines, otMult, taxApplies).total);
  const incurredCardTotal = approvedTotals.reduce((sum, t) => sum + t, incurredTotals.total);
  const daysShown = approvedWork.length > 0;
  const taxPct = Number.isNaN(parsePct(draft.sales_tax_pct)) ? 0 : parsePct(draft.sales_tax_pct) || 0;
  const incurredNote = excludedNote(incurredTotals.excluded);
  // 2026-12-27 (Elise) · the incurred lines and their tax in one figure.
  const incurredTax = taxApplies ? sectionTax(incurredTotals.taxable, taxPct) + incurredTotals.tax : 0;
  const includedCount = options.filter((o) => o.s.include_in_summary).length;
  const incurredEditable = editable && !incurred.locked;
  // 0229 (Elise, 2026-12-09) · "No incurred charges" beside the sales tax:
  // ticked, the Incurred part is not required and its lines are cleared (the
  // API saves it with none); the summary reads "No Incurred Charges".
  const noIncurred = draft.no_incurred_charges === true;
  const noIncurredToggle = (
    <NoIncurredChargesToggle
      checked={noIncurred}
      disabled={!incurredEditable}
      onChange={async (on) => {
        if (
          on &&
          incurred.lines.length > 0 &&
          !(await askConfirm({
            title: 'Remove the incurred lines?',
            message: 'The Incurred part will read "No Incurred Charges".',
            confirmLabel: 'Remove lines',
            danger: true,
          }))
        )
          return;
        // Read after the answer: a save may have refreshed the draft meanwhile.
        const now = draftRef.current ?? draft;
        update({
          ...now,
          no_incurred_charges: on,
          sections: on ? now.sections.map((s, i) => (i === 0 ? { ...s, lines: [] } : s)) : now.sections,
        });
      }}
    />
  );

  const blocked = problems.length > 0;
  const busy =
    submitMutation.isPending ||
    approveMutation.isPending ||
    sendMutation.isPending ||
    rejectMutation.isPending ||
    cancelMutation.isPending ||
    retractMutation.isPending ||
    unlockMutation.isPending ||
    newRoundMutation.isPending ||
    decisionMutation.isPending;

  // 2026-11-10 (Elise) · the person who submitted the quote may take it back
  // to edit until a manager approves or sends it.
  const retractButton = () =>
    permissions?.can_retract && allows('quote.edit') ? (
      <button
        type="button"
        className="btn btn-lg"
        disabled={busy}
        onClick={() => retractMutation.mutate()}
        title="Take the quote back to draft to edit it. A work order in Quote Ready goes back to Waiting for Quote; submit again when it is ready"
      >
        <Icon name="pencil" size={14} />
        Take back to edit
      </button>
    ) : null;

  // 2026-12-10 (Elise) · a TL, ATL or above unlocks a locked quote: back to
  // draft to edit (a sent one is withdrawn from the client first). 2026-12-16:
  // on every quote but a draft, whatever the work order's status.
  const unlockButton = () =>
    permissions?.can_unlock && allows('quote.edit') ? (
      <button
        type="button"
        className="btn btn-lg btn-icon"
        disabled={busy}
        aria-label={QUOTE_UNLOCK_LABEL}
        onClick={async () => {
          const message = quoteUnlockConfirmText(status, bfiJob).replace(/^Unlock this quote\? /, '');
          if (await askConfirm({ title: 'Unlock this quote?', message, confirmLabel: QUOTE_UNLOCK_LABEL })) unlockMutation.mutate();
        }}
        title={`${QUOTE_UNLOCK_LABEL} — take it back to draft so it can be edited`}
      >
        {/* 2026-12-27 (Elise): icon only. There is no lock button: a quote
            locks by itself when it is submitted or marked as correct. */}
        <Icon name="unlock" size={14} />
      </button>
    ) : null;

  const focusFirstProblem = () => {
    setShowErrors(true);
    const first = problems[0];
    if (!first) return;
    window.requestAnimationFrame(() => {
      const el = document.getElementById(first.fieldId);
      if (!el) return;
      // The pinned header band must not cover the field it sends you to.
      const head = document.querySelector<HTMLElement>('.qb .qhead');
      const headStyle = head && getComputedStyle(head);
      if (head && headStyle?.position === 'sticky') {
        el.style.scrollMarginTop = `${parseFloat(headStyle.top) + head.offsetHeight + 40}px`;
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      el.focus({ preventScroll: true });
    });
  };

  /** Every primary CTA is blocked-until-valid the same way (§3.3): aria-disabled,
      never `disabled`, so the button stays reachable and announces its reason. */
  const primary = (label: string, icon: 'send' | 'check' | 'plus' | 'history', run: () => void, needsValid = true) => (
    <button
      type="button"
      className={`btn btn-lg btn-primary${busy ? ' is-busy' : ''}`}
      aria-disabled={(needsValid && blocked) || busy ? true : undefined}
      aria-describedby={needsValid && blocked ? 'errChip' : undefined}
      onClick={() => (needsValid && blocked ? focusFirstProblem() : run())}
    >
      <Icon name={icon} size={14} className="btn-ic" />
      <span className="spin" aria-hidden="true" />
      <span className="btn-txt">{label}</span>
    </button>
  );

  const lockedButton = (label: string, tip: string, tipId: string, size: 'lg' | 'sm' = 'lg') => (
    <span className="tipwrap">
      <button
        type="button"
        className={`btn btn-${size} btn-locked`}
        tabIndex={0}
        aria-disabled="true"
        aria-describedby={tipId}
      >
        <Icon name="lock" size={14} />
        {label}
      </button>
      <span className="tip tip-below" id={tipId} role="tooltip">
        <Icon name="lock" size={12} />
        {tip}
      </span>
    </span>
  );

  /** A permission-or-status-gated CTA: live when every gate passes, else locked
      with the most specific reason (WO status first — it explains itself
      better — then the missing grant). */
  const gated = (
    label: string,
    icon: 'send' | 'check' | 'plus' | 'history',
    roleOk: boolean,
    roleTip: string,
    action: keyof WoActionMap,
    run: () => void,
    tipId: string,
    needsValid = true,
  ) =>
    !allows(action)
      ? lockedButton(label, blockedReason(action) ?? 'Not allowed in this work-order status', tipId)
      : roleOk
          ? primary(label, icon, run, needsValid)
          : lockedButton(label, roleTip, tipId);

  /** A quote marked as correct, above the NTE → sent. */
  const sendToClient = () =>
    gated('Send to client', 'send', canSend, sendLockTip, 'quote.send', () => sendMutation.mutate(), 'lockTipSend', false);

  const markCorrect = () =>
    gated('Mark as correct', 'check', canApprove, QUOTE_CORRECTION_PENDING_TEXT, 'quote.approve', () => {
      // A BFI correction bills the incurred work only: no option is picked.
      if (path === 'unte' && !bfiJob && filledOptions.length > 1) {
        setPickIndex(null);
        setPickOpen(true);
      } else if (path === 'ios') {
        setRejectOpen(false);
        setCorrectOpen(true);
      } else {
        approveMutation.mutate(null);
      }
    }, 'lockTipCorrect');

  /** Elise, 2026-12-09 · opens the next proposed part (back to draft). */
  const addProposed = (tipId: string) =>
    gated(ADD_PROPOSED_WORK_LABEL, 'plus', canEdit, 'Needs the quote-edit permission', 'quote.new_round', () => newRoundMutation.mutate(), tipId, false);

  const sendBack = () =>
    canApprove && allows('quote.approve') ? (
      <button type="button" className="btn btn-lg btn-danger" disabled={busy} onClick={() => { setCorrectOpen(false); setRejectOpen(true); }}>
        <Icon name="refresh" size={14} />
        Send back to dispatcher
      </button>
    ) : null;

  /** The client's yes sets the new NTE (or Ecotrak does, when it is synced). */
  const aboveNteChip = () =>
    path !== 'unte' && overNte && nte !== null && nteTotal !== null ? (
      <span className="chip chip-warn chip-sm" role="note" title={quoteOverNteWarning(nteTotal, nte)}>
        Above NTE
      </span>
    ) : null;

  /** The preview card's "Mark as sent to client": the Send to client act with
      the same gates, each refusal in the most specific words. */
  const shareState: { ok: boolean; sent: boolean; reason: string } =
    status === 'sent' || status === 'client_approved' || status === 'client_declined'
    ? { ok: false, sent: true, reason: 'This quote is already marked as sent to the client' }
    : path === 'unte'
      ? { ok: false, sent: false, reason: QUOTE_UNDER_NTE_TEXT }
    : status !== 'approved'
      ? { ok: false, sent: false, reason: QUOTE_NOT_CORRECTED_TEXT }
    : !canSend
      ? { ok: false, sent: false, reason: sendLockTip }
      : !allows('quote.send')
        ? { ok: false, sent: false, reason: blockedReason('quote.send') ?? 'Not allowed in this work-order status' }
        : { ok: true, sent: false, reason: '' };

  // What the options ticked as approved come to together (the API's own sum).
  const approvedTogether = (() => {
    if (approveKeys.length < 2) return 0;
    const sections = mergePickedOptions(draft.sections, (s) => approveKeys.includes(s.key));
    const sum = computeQuoteTotals({ ...draft, sections }, null, otMult, taxApplies, taxBasis);
    return sum.options.find((o) => approveKeys.includes(o.key))?.grandTotal ?? 0;
  })();

  const decisionButton = (sectionKey: string | null, compact: boolean) =>
    !allows('quote.client_decide')
      ? lockedButton(CLIENT_DECISION_APPROVED, blockedReason('quote.client_decide') ?? '', `lockDecide-${sectionKey}`, 'sm')
      : canClientDecide
        ? (
          <button
            type="button"
            className={`btn ${compact ? 'btn-sm' : 'btn-lg'} btn-primary`}
            onClick={() => {
              setDecision({ kind: 'approve', sectionKey });
              setApproveKeys(sectionKey ? [sectionKey] : []);
              setDecisionNote('');
              setDecisionOnSite(false);
            }}
          >
            <Icon name="check" size={14} />
            {CLIENT_DECISION_APPROVED}
          </button>
        )
        : lockedButton(CLIENT_DECISION_APPROVED, 'Needs the quote-approve permission (or a dispatcher while the WO is awaiting approval)', `lockDecide-${sectionKey}`, 'sm');

  // Import transcript, Templates, Reset quote and the autosave chip.
  // 2026-11-19 (Elise): on the work order's Quote tab the autosave chip sits
  // beside the tab strip (after All fields), so the header row has room.
  const autosaveChip = (
    <AutosaveChip
      editable={editable}
      saving={saveMutation.isPending}
      dirty={dirty}
      savedAt={savedAt}
      failed={saveMutation.isError}
    />
  );
  // 2026-11-19 (Elise) · Request rate change sits at the foot of each section
  // whose lines the price list prices (only for someone the card locks), and
  // asks about that section's lines only.
  const rateChangeFor = (section: { kind: 'incurred' } | { kind: 'option'; index: number }) =>
    editable && quote.permissions.card_rates_locked === true ? (
      <RateChangeButton
        quote={quote}
        at={section}
        beforeOpen={() =>
          flushThen(async () => {
            const res = await getWorkOrderQuote(woNumber);
            if (!res.quote) throw new Error('The quote could not be read');
            return { quote: res.quote };
          })
        }
      />
    ) : null;

  const headTools = (
    <>
      {/* 0077 · redraft from a transcript; Submit on the draft asks before replacing. */}
      {editable && <ImportTranscriptButton woNumber={quote.wo_number} shownWo={shownWo} />}
      {/* 0145 · start from a saved template, or save this quote as one. */}
      {editable && draft && (
        <QuoteTemplatesButton
          content={templateContentFrom(draft)}
          trade={woQuery.data?.trade ?? null}
          hasContent={quoteTemplateHasContent(templateContentFrom(draft))}
          onApply={(body) => {
            setShowErrors(false);
            setDayShown({});
            update(applyTemplate(draft, body, quote?.labor_rate?.trip_rate));
          }}
        />
      )}
      {/* 2026-12-15 (Elise) · a quote that can no longer be edited can still be
          kept as a template (the API asks quotes edit). */}
      {!editable && canEdit && draft && (
        <QuoteTemplatesButton
          saveOnly
          content={lockedTemplateContentFrom(draft)}
          trade={woQuery.data?.trade ?? null}
          hasContent
        />
      )}
      {/* 2026-12-03 (Elise) · the client's document as a PDF for everyone who
          sees the quote, whatever its status. The builder's own page has the
          same button on its Quote card. */}
      {embedded && <QuotePdfButton quote={quote} wo={woQuery.data} tpl={printTpl} small iconOnly beforeStart={saveBeforePdf} />}
      {/* 2026-11-19 · every saved version of the quote, with its date. */}
      <QuoteHistoryButton quote={quote} wo={woQuery.data} tpl={printTpl} />

      {editable && (
        <button
          type="button"
          className="btn btn-ghost btn-sm btn-icon"
          onClick={() => setResetOpen(true)}
          // 2026-11-19 (Elise): icon only, the header row was too long.
          aria-label="Reset quote"
          title="Reset quote — clear the lines, options and notes and start the quote again"
        >
          <Icon name="refresh" size={14} />
        </button>
      )}
      {autosaveSlot ? (
        tabActive ? createPortal(autosaveChip, autosaveSlot) : null
      ) : (
        autosaveChip
      )}
    </>
  );

  return shell(
    <>
      {/* ══ The quote as it stands: plain text, or the client's document ═══
          Not on the work order's Quotes tab (Elise, 2026-11-03). */}
      {!embedded && (
      <section className="card qpreview">
        <div className="card-head">
          <h2 className="card-title">Quote</h2>
          <span className="card-meta">
            {dirty || saveMutation.isPending ? 'Updating after the save…' : 'As saved now'}
          </span>
          <div className="qpreview-acts">
            <div className="seg" role="group" aria-label="How to show the quote">
              <button
                type="button"
                className={`seg-btn${previewMode === 'text' ? ' is-on' : ''}`}
                aria-pressed={previewMode === 'text'}
                onClick={() => pickPreview('text')}
              >
                Text
              </button>
              <button
                type="button"
                className={`seg-btn${previewMode === 'client' ? ' is-on' : ''}`}
                aria-pressed={previewMode === 'client'}
                onClick={() => pickPreview('client')}
              >
                Client view
              </button>
            </div>
            {previewMode === 'text' && (
              <QuoteCopyButtons text={quote.summary.pinned ?? quote.summary.auto} />
            )}
            <QuotePdfButton quote={quote} wo={wo} tpl={printTpl} small beforeStart={saveBeforePdf} />
            {/* How a quote reaches the client is still to be decided, so for
                now (Elise, 2026-11-13) this records the send and delivers
                nothing: the same act as Send to client below (status Sent, the "sent to the client" note, the work order
                to Waiting for Approval), so the rules after it can be tested
                and quotes already sent outside OBI can be marked. */}
            {shareState.ok ? (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                onClick={() => sendMutation.mutate()}
                title="Marks the quote as sent to the client. Nothing is delivered yet: send it to the client yourself (or mark one you already sent)."
              >
                <Icon name="send" size={12} />
                {sendMutation.isPending ? 'Marking…' : 'Mark as sent to client'}
              </button>
            ) : (
              <span className="tipwrap">
                <button
                  type="button"
                  className="btn btn-sm btn-locked"
                  aria-disabled="true"
                  aria-describedby="qShareTip"
                >
                  <Icon name={shareState.sent ? 'check' : 'send'} size={12} />
                  {shareState.sent ? 'Sent to client' : 'Mark as sent to client'}
                </button>
                <span className="tip tip-below" id="qShareTip" role="tooltip">
                  {shareState.reason}
                </span>
              </span>
            )}
          </div>
        </div>
        <div className="qpreview-body">
          {previewMode === 'text' ? (
            <pre className="qpreview-text">{quote.summary.pinned ?? quote.summary.auto}</pre>
          ) : (
            <>
              <QuoteDocument quote={quote} wo={wo} tpl={printTpl} />
              <QuotePictures quote={quote} />
            </>
          )}
        </div>
      </section>
      )}

      {/* ══ Header band ══════════════════════════════════════════════════ */}
      {/* Pinned while the quote scrolls (Elise, 2026-11-09), except while a
          reject or decision form is open in it: those can outgrow the screen. */}
      <section className={`card qhead${embedded ? ' is-embedded' : ''}${rejectOpen || correctOpen || decision ? ' is-unpinned' : ''}`}>
        {!embedded && (
        <div className="qhead-top">
          {/* The work order's own header already names it (Elise, 2026-11-03). */}
          {!embedded && (
          <div className="qhead-idline">
            <h1 className="q-title">Quote</h1>
            <span className="q-wo">
              <span className="q-wo-v">{shownWo}</span>
              <CopyButton value={shownWo} label="Copy work order number" size={12} />
            </span>
            <span className="chip chip-sm">Rev {quote.rev}</span>
            {/* 0048 · the document number, and the printable document. */}
            {quote.number && (
              <span className="q-wo" title="Quote number — issued per billing entity per year, never reused">
                <span className="q-wo-v">{quote.number}</span>
                <CopyButton value={quote.number} label="Copy quote number" size={12} />
              </span>
            )}
            <Link
              className="chip chip-sm"
              to={`/work-orders/${encodeURIComponent(quote.wo_number)}/quote/print`}
              onClick={guard(`/work-orders/${encodeURIComponent(quote.wo_number)}/quote/print`)}
              style={{ textDecoration: 'none' }}
              title="Open the printable document (save as PDF from the print dialog)"
            >
              <Icon name="file" size={12} />
              Print / PDF
            </Link>
            {currentRound > 1 && <span className="chip chip-sm chip-outline">Round {currentRound}</span>}
            {wo && (
              <span className="chip chip-sm chip-outline" title="Work-order status">
                <span className="pill-dot" aria-hidden="true" style={{ background: wo.status.color }} />
                {wo.status.name}
              </span>
            )}
          </div>
          )}
          <div className="qhead-right">{headTools}</div>
        </div>
        )}

        {/* The pipeline and the buttons that move the quote along it share
            one row (Elise, 2026-11-03); on the work order the tools join it,
            so the whole band is one centred line. */}
        <div className={`qpipe-row${status === 'pending_correction' ? ' is-correcting' : ''}`}>
          <QuotePipeline status={status} path={path} round={currentRound} bfi={bfiJob} />

          <div className="ctas">
            {embedded && headTools}
            {blocked && editable && (
              <button type="button" className="chip chip-danger" id="errChip" onClick={focusFirstProblem}>
                <Icon name="alert" size={12} />
                {problemChipText(problems.length)}
              </button>
            )}

            {aboveNteChip()}

            {/* 2026-12-03 (Elise) · a manager marks the quote as correct; sending
                it to the client is the next click, and only above the NTE. */}
            {status === 'draft' && unlockButton()}
            {status === 'draft' &&
              (canApprove
                ? markCorrect()
                : gated(submitLabel, 'send', canEdit, 'Needs the quote-edit permission', 'quote.submit', () => submitMutation.mutate(), 'lockTipSubmit'))}

            {(status === 'pending_correction' || status === 'pending_approval') && (
              <>
                {retractButton()}
                {unlockButton()}
                {sendBack()}
                {markCorrect()}
              </>
            )}

            {status === 'approved' && (
              <>
                {bfiJob && retractButton()}
                {unlockButton()}
                {sendBack()}
                {path !== 'unte' && sendToClient()}
                {path === 'unte' && !bfiJob && addProposed('lockTipRound')}
              </>
            )}

            {/* Elise, 2026-12-14 · a BFI job's quote that went to the client before
                the job became BFI: the client is not asked any more — the
                dispatcher may take it back, the manager corrects it as BFI. */}
            {status === 'sent' && bfiJob && (
              <>
                {retractButton()}
                {unlockButton()}
                {sendBack()}
                {markCorrect()}
              </>
            )}

            {status === 'sent' && !bfiJob && (
              <>
                {unlockButton()}
                {canApprove && allows('quote.send') && (
                  <button type="button" className="btn btn-lg" onClick={() => cancelMutation.mutate()} title="Yoda: cancel submission — the quote returns to Approved">
                    <Icon name="refresh" size={14} />
                    Withdraw
                  </button>
                )}
                <span className="qanswer" role="group" aria-label={CLIENT_ANSWER_LABEL}>
                <span className="qanswer-label">{CLIENT_ANSWER_LABEL}</span>
                {allows('quote.client_decide') && canClientDecide ? (
                  <button
                    type="button"
                    className="btn btn-lg btn-danger"
                    onClick={() => {
                      setDecision({ kind: 'decline', sectionKey: null });
                      setDecisionNote('');
                    }}
                  >
                    <Icon name="x" size={14} />
                    {CLIENT_DECISION_DECLINED}
                  </button>
                ) : (
                  lockedButton(CLIENT_DECISION_DECLINED, blockedReason('quote.client_decide') ?? 'Needs the quote-approve permission (or a dispatcher while the WO is awaiting approval)', 'lockTipDecline')
                )}
                {options.length === 1 && decisionButton(options[0].s.key, false)}
                {options.length > 1 && (
                  <span className="chip chip-accent">
                    <Icon name="info" size={12} />
                    Approve on its card
                  </span>
                )}
                </span>
              </>
            )}

            {/* 0213: a declined quote comes back to the dispatcher as a draft. */}
            {status === 'draft' && quote.client_decline_kind && (
              <>
                <span className="chip chip-danger">
                  <Icon name="x" size={12} />
                  {`Client declined · ${QUOTE_DECLINE_KIND_LABEL[quote.client_decline_kind]} · back to you to edit and submit`}
                </span>
                {quote.bfi_removed_options > 0 && gated(
                  RESTORE_OPTIONS_LABEL,
                  'history',
                  canEdit,
                  'Needs the quote-edit permission',
                  'quote.edit',
                  () => restoreMutation.mutate(),
                  'lockTipRestore',
                  false,
                )}
              </>
            )}
            {(status === 'client_approved' || status === 'client_declined') && (
              <>
                {unlockButton()}
                <span className={`chip ${status === 'client_approved' ? 'chip-accent' : 'chip-danger'}`}>
                  <Icon name={status === 'client_approved' ? 'check-circle' : 'x'} size={12} />
                  {status === 'client_approved'
                    ? 'Client approved'
                    : `Client declined${quote.client_decline_kind ? ` · ${QUOTE_DECLINE_KIND_LABEL[quote.client_decline_kind]}` : ''}`}
                  {quote.client_decided_by ? ` · recorded by ${quote.client_decided_by.display_name}` : ''}
                </span>
                {status === 'client_declined' && quote.bfi_removed_options > 0 && gated(
                  RESTORE_OPTIONS_LABEL,
                  'history',
                  canEdit,
                  'Needs the quote-edit permission',
                  'quote.new_round',
                  () => restoreMutation.mutate(),
                  'lockTipRestore',
                  false,
                )}
                {!(status === 'client_declined' && quote.client_decline_kind === 'bfi') && gated(
                  status === 'client_approved' ? ADD_PROPOSED_WORK_LABEL : 'Re-quote',
                  'plus',
                  canEdit,
                  'Needs the quote-edit permission',
                  'quote.new_round',
                  () => newRoundMutation.mutate(),
                  'lockTipRound',
                  false,
                )}
              </>
            )}
          </div>
        </div>

        {actionError && (
          <div className="callout" style={{ marginTop: 12 }}>
            <Icon name="alert" size={14} />
            <span>{actionError}</span>
          </div>
        )}
        {statusNote && !actionError && (
          <div className="callout" style={{ marginTop: 12 }} role="status">
            <Icon name="info" size={14} />
            <span><MessageLines text={statusNote} /></span>
          </div>
        )}

        {pickOpen && (
          <div className="callout" style={{ marginTop: 12, flexDirection: 'column', alignItems: 'stretch' }}>
            <div className="field">
              <span className="lbl">
                Which option is being done? <span className="req" aria-hidden="true">*</span>
              </span>
              {filledOptions.map(({ s, idx }) => (
                <label key={s.key} className="check-row">
                  <input
                    type="radio"
                    name="correct-option"
                    checked={pickIndex === idx}
                    onChange={() => setPickIndex(idx)}
                  />
                  {`Option ${String.fromCharCode(65 + idx)}${s.name.trim() ? ` — ${s.name.trim()}` : ''}`}
                </label>
              ))}
              <span className="hint">
                Its work moves into Incurred; the other options are removed. More work can be added afterwards
                with {ADD_PROPOSED_WORK_LABEL}.
              </span>
            </div>
            <div className="sheet-f">
              <button type="button" className="btn" onClick={() => setPickOpen(false)}>Cancel</button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                aria-disabled={pickIndex === null ? true : undefined}
                onClick={() => pickIndex !== null && approveMutation.mutate(pickIndex)}
              >
                Mark as correct
              </button>
            </div>
          </div>
        )}

        {correctOpen && (
          <div className="callout" style={{ marginTop: 12, flexDirection: 'column', alignItems: 'stretch' }}>
            <div className="field">
              <label className="lbl" htmlFor="correct-note">{QUOTE_INCREASE_NOTE_LABEL}</label>
              <textarea
                className="fld"
                id="correct-note"
                rows={3}
                maxLength={2000}
                value={correctNote}
                onChange={(e) => setCorrectNote(e.target.value)}
              />
              <span className="hint">{QUOTE_INCREASE_NOTE_HINT}</span>
            </div>
            <div className="sheet-f">
              <button type="button" className="btn" onClick={() => setCorrectOpen(false)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => approveMutation.mutate(null)}>
                Mark as correct
              </button>
            </div>
          </div>
        )}

        {rejectOpen && (
          <div className="callout" style={{ marginTop: 12, flexDirection: 'column', alignItems: 'stretch' }}>
            <div className="field">
              <label className="lbl" htmlFor="reject-note">
                {status === 'pending_correction'
                  ? 'What should the dispatcher know about it?'
                  : 'Why is this going back to draft?'}{' '}
                <span className="req" aria-hidden="true">*</span>
              </label>
              <textarea
                className="fld"
                id="reject-note"
                rows={3}
                value={rejectNote}
                onChange={(e) => setRejectNote(e.target.value)}
              />
              <span className="hint">
                Posted as an internal comment on {shownWo} — feedback for the dispatcher,
                never for the client.
              </span>
            </div>
            <div className="sheet-f">
              <button type="button" className="btn" onClick={() => setRejectOpen(false)}>Cancel</button>
              <button
                type="button"
                className="btn btn-danger"
                aria-disabled={rejectNote.trim() === '' ? true : undefined}
                onClick={() => rejectNote.trim() !== '' && rejectMutation.mutate()}
              >
                Send back to dispatcher
              </button>
            </div>
          </div>
        )}

        {decision && (
          <div className="callout" style={{ marginTop: 12, flexDirection: 'column', alignItems: 'stretch' }}>
            <div className="field">
              <span className="lbl">
                {`${CLIENT_ANSWER_LABEL}: ${decision.kind === 'approve' ? CLIENT_DECISION_APPROVED : CLIENT_DECISION_DECLINED}`}
              </span>
              {decision.kind === 'decline' && (
                <div className="radio-list" role="radiogroup" aria-label="Kind of decline">
                  {QUOTE_DECLINE_KINDS.map((k) => (
                    <label className="ck" key={k}>
                      <input
                        type="radio"
                        name="decline-kind"
                        checked={declineKind === k}
                        onChange={() => {
                          setDeclineKind(k);
                          if (k === 'bfi') setDecision({ ...decision, sectionKey: null });
                        }}
                      />
                      <span>
                        <strong>{QUOTE_DECLINE_KIND_LABEL[k]}</strong>
                        {' — '}
                        {k === 'bfi'
                          ? 'bill for the incurred work only: the proposed options come off (kept in the history, restorable), Bill For Incurred is ticked and the work order moves to BFI.'
                          : k === 'sent_as_quote'
                            ? 'usually the answer to an increase asked on site: the work order goes back to Waiting for Quote.'
                            : 'the client pushes back on the quote: the work order goes back to Waiting for Quote.'}
                      </span>
                    </label>
                  ))}
                </div>
              )}
              {options.length > 1 && !(decision.kind === 'decline' && declineKind === 'bfi') && (
                <div className="radio-list" role={decision.kind === 'approve' ? 'group' : 'radiogroup'} aria-label="Which option">
                  {decision.kind === 'decline' && (
                    <label className="ck">
                      <input
                        type="radio"
                        name="decision-opt"
                        checked={decision.sectionKey === null}
                        onChange={() => setDecision({ ...decision, sectionKey: null })}
                      />
                      <span>The whole quote</span>
                    </label>
                  )}
                  {options.map(({ s }, i) => (
                    <label className="ck" key={s.key}>
                      <input
                        type={decision.kind === 'approve' ? 'checkbox' : 'radio'}
                        name="decision-opt"
                        checked={decision.kind === 'approve' ? approveKeys.includes(s.key) : decision.sectionKey === s.key}
                        onChange={(e) =>
                          decision.kind === 'approve'
                            ? setApproveKeys((keys) => (e.target.checked ? [...keys, s.key] : keys.filter((k) => k !== s.key)))
                            : setDecision({ ...decision, sectionKey: s.key })
                        }
                      />
                      <span>
                        Option {String.fromCharCode(65 + i)}{s.name ? ` — ${s.name}` : ''}
                        {' '}· {usd(totals.options.find((o) => o.key === s.key)?.grandTotal ?? 0)}
                      </span>
                    </label>
                  ))}
                  {decision.kind === 'approve' && (
                    <span className="hint">
                      {approveKeys.length > 1
                        ? `Approved together: ${usd(approvedTogether)}, the incurred work and tax counted once. This becomes the NTE.`
                        : 'Tick every option the client approved. The ones left unticked are removed.'}
                    </span>
                  )}
                </div>
              )}
            </div>
            <div className="field">
              <label className="lbl" htmlFor="decision-note">
                {decision.kind === 'approve' ? 'How the client approved' : 'Client’s reason'}{' '}
                {decision.kind === 'approve' ? <span className="opt">a note or a file</span> : <span className="req" aria-hidden="true">*</span>}
              </label>
              <textarea
                className="fld"
                id="decision-note"
                rows={2}
                placeholder={decision.kind === 'approve' ? 'PO number, who approved, how…' : 'What the client said'}
                value={decisionNote}
                onChange={(e) => setDecisionNote(e.target.value)}
              />
              <span className="hint">
                {decision.kind === 'approve'
                  ? 'Posted as a client-visible update on the work order; the Teams ✅ and ClickUp comment are queued.'
                  : declineKind === 'bfi'
                    ? 'Kept internal. Only the incurred work stays on the quote, back in draft for the dispatcher to check and submit for correction; the options can be brought back with Restore removed options.'
                    : 'Kept internal. The quote goes back to the dispatcher as a draft to edit and submit for correction again.'}
              </span>
            </div>
            {decision.kind === 'approve' && (
              <div className="field">
                <label className="lbl" htmlFor="decision-file">Client’s approval on file</label>
                <select id="decision-file" className="fld" value={decisionFile} onChange={(e) => setDecisionFile(e.target.value)}>
                  <option value="">{decisionFiles.length === 0 ? 'No files on this work order' : 'None — the note says how'}</option>
                  {decisionFiles.map((f) => (
                    <option key={f.id} value={f.id}>{f.file_name}</option>
                  ))}
                </select>
                <span className="hint">The client’s email or signed quote, uploaded on the work order’s Photos card. A note or a file is required.</span>
              </div>
            )}
            {decision.kind === 'approve' && (
              <label className="ck">
                <input type="checkbox" checked={decisionOnSite} onChange={(e) => setDecisionOnSite(e.target.checked)} />
                <span>Approved on site (not through the client&rsquo;s CMMS)</span>
              </label>
            )}
            <div className="sheet-f">
              <button type="button" className="btn" onClick={() => setDecision(null)}>Cancel</button>
              <button
                type="button"
                className={`btn ${decision.kind === 'approve' ? 'btn-primary' : 'btn-danger'}${decisionMutation.isPending ? ' is-busy' : ''}`}
                aria-disabled={
                  (decision.kind === 'approve' && approveKeys.length === 0) ||
                  (decision.kind === 'approve' && decisionNote.trim() === '' && !decisionFile) ||
                  (decision.kind === 'decline' && (decisionNote.trim() === '' || !declineKind)) ||
                  decisionMutation.isPending
                    ? true
                    : undefined
                }
                onClick={() => {
                  if (decision.kind === 'approve' && approveKeys.length === 0) return;
                  if (decision.kind === 'approve' && decisionNote.trim() === '' && !decisionFile) return;
                  if (decision.kind === 'decline' && (decisionNote.trim() === '' || !declineKind)) return;
                  decisionMutation.mutate();
                }}
              >
                <Icon name={decision.kind === 'approve' ? 'check' : 'x'} size={14} />
                {CLIENT_DECISION_LABEL}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* ══ Work order context (read-only; not on the work order itself) ══ */}
      {!embedded && (
      <section className="card" style={{ marginTop: 14 }}>
        <div className="card-head">
          <h2 className="card-title grow">Work order context</h2>
          <span className="chip chip-outline chip-sm">
            <Icon name="lock" size={12} />
            Read-only
          </span>
          <Link className="chip chip-sm" to={woHref} onClick={guard(woHref)} style={{ textDecoration: 'none' }}>
            <Icon name="ext" size={12} />
            Open {shownWo}
          </Link>
        </div>
        <div className="ctx">
          <CtxCell k="Work order" v={shownWo} sub={wo?.title ?? null} mono />
          <CtxCell k="Comp · billing entity" v={wo?.billing_entity ?? str(field(fields, FIELD.comp))} />
          <CtxCell
            k="FM company"
            v={wo?.client ?? site?.fm ?? null}
            sub={site?.fm && site.fm !== wo?.client ? site.fm : null}
          />
          <CtxCell k="Location" v={site?.name ?? null} sub={site?.addressLines.join(', ') ?? null} />
          <CtxCell k="Trade" v={wo?.trade ?? null} />
          <CtxCell k="Task ID" v={quote.wo_number} sub="OBI’s own number" mono />
        </div>
      </section>
      )}

      <div className="q-grid">
        {/* ══ Main column ═══════════════════════════════════════════════ */}
        {/* Required fields paint red only after a Submit was tried while they
            were empty (Elise, 2026-10-22) — never on blur, so a form being
            filled in for the first time stays quiet. */}
        <div className="col-main">
          {/* ── SALES TAX (2026-11-16, UAT #27): one % for the quote, shown in
              dollars under each section. ── */}
          {taxApplies ? (
            <QuoteTaxBar
              salesTaxPct={draft.sales_tax_pct}
              editable={editable}
              derived={taxQuery.data ?? null}
              basis={taxBasis}
              missing={showErrors && taxMissing}
              onChange={(sales_tax_pct) => update({ ...draft, sales_tax_pct })}
              extra={noIncurredToggle}
            />
          ) : (
            // Not SFM, or a client not charged sales tax (0254): no sales tax,
            // the tick still has its bar.
            <section className="card qtax-bar" aria-label="Incurred charges">
              <div className="qtax-row">{noIncurredToggle}</div>
            </section>
          )}

          {/* ── INCURRED ── */}
          <section className="card q-incurred" data-fold="">
            <div className="card-head">
              <span className="sec-badge is-incurred">Incurred</span>
              <h2 className="card-title">{currentRound > 1 || daysShown ? 'Work already performed & approved' : 'Work already performed'}</h2>
              <span className="sec-sub">
                {incurred.lines.length} line{incurred.lines.length === 1 ? '' : 's'}
              </span>
              {incurred.locked && (
                <span className="chip chip-sm chip-outline" title="Locked after the first round">
                  <Icon name="lock" size={12} />
                  Locked
                </span>
              )}
              <span className="subtotal-chip push">
                Subtotal <b className="num">{usd(daysShown ? incurredCardTotal : totals.incurredSubtotal)}</b>
              </span>
              {/* UAT #9 · fold the Incurred card to this head. */}
              <SectionFoldButton foldKey={incurred.key} label="Incurred" forceOpen={showErrors} />
            </div>

            {daysShown && (
              <div className="inc-day-head">
                <span className="inc-day-badge">Day 0</span>
                <span className="inc-day-title">Initial incurred work</span>
              </div>
            )}

            {noIncurred && <p className="q-noinc">No Incurred Charges</p>}

            {!noIncurred && (<>
            <div className="narr">
              <div className="field">
                <label className="lbl" htmlFor="inc-report">
                  Tech reported that… <span className="req" aria-hidden="true">*</span>
                  <span className="sr">required</span>
                </label>
                <textarea
                  className={`fld fld-grow${showErrors && incurredEditable && incurred.narrative.trim() === '' ? ' is-err' : ''}`}
                  id="inc-report"
                  rows={1}
                  ref={reportRef}
                  value={incurred.narrative}
                  disabled={!incurredEditable}
                  onChange={(e) => setSection(0, { ...incurred, narrative: e.target.value })}
                />
                {showErrors && incurredEditable && incurred.narrative.trim() === '' && (
                  <span className="err"><Icon name="alert" size={12} />Tech report is required</span>
                )}
              </div>

              <ScopeList
                sectionKey={incurred.key}
                lines={incurred.scope_lines}
                editable={incurredEditable}
                showError={showErrors && incurredEditable}
                onChange={(scope_lines) => setSection(0, { ...incurred, scope_lines })}
              />
            </div>

            {/* 2026-11-19 · the section's specs and note sit to the right of its lines. */}
            <div className="lt-notes-row">
            <LineItemsTable
              label="Incurred"
              lines={incurred.lines}
              editable={incurredEditable}
              showErrors={showErrors && incurredEditable}
              otMultiplier={otMult}
              showDay={false}
              showTax={taxApplies && linesCarryTax(incurred.lines)}
              rate={quote.labor_rate}
                lockCardRates={quote.permissions.card_rates_locked === true}
              onChange={(lines: DraftLine[]) => setSection(0, { ...incurred, lines })}
            />
              <SectionNotes section={incurred} editable={incurredEditable} onChange={(next) => setSection(0, next)} />
            </div>

            <div className="lt-foot">
              {incurredEditable && (
                <AddLineButton
                  lines={incurred.lines}
                  onChange={(lines) => setSection(0, { ...incurred, lines })}
                  // 2026-11-10 (Elise) · incurred work is not split into days:
                  // no Multi-day toggle here, only "One-day job" to put back an
                  // older quote whose incurred lines sit past Day 1.
                  dayOn={false}
                  onToggleDay={linesSpanDays(incurred.lines) ? (on) => setDayFor(incurred, on) : undefined}
                />
              )}
              {incurredEditable && (
                <SectionResetButton part="items" onReset={() => { setDayFor(incurred, false); setSection(0, resetSectionItems(incurred, quote.labor_rate?.trip_rate)); }} />
              )}
              {incurredEditable && rateChangeFor({ kind: 'incurred' })}
              <span className="lt-note">
                <Icon name={incurredNote ? 'alert' : 'info'} size={12} />
                {incurredNote ??
                  `Amount is computed (qty × unit price, ×${otMult} when OT; discounts subtract) and read-only.`}
              </span>
              <span className="subtotal-chip" style={{ marginLeft: 'auto' }}>
                {daysShown ? 'Day 0 lines' : 'Incurred lines'} <b className="num">{usd(incurredTotals.total)}</b>
              </span>
              {taxApplies && taxPct > 0 && (
                <span className="subtotal-chip" title={taxBasis === 'material' ? 'The incurred Material lines × the sales tax at the top' : 'The incurred lines × the sales tax at the top'}>
                  {salesTaxLabel(taxPct, taxBasis)} <b className="num">{usd(sectionTax(incurredTotals.taxable, taxPct))}</b>
                </span>
              )}
              {incurredTax > 0 && (
                <span className="subtotal-chip is-grand" title="The incurred lines plus their sales tax">
                  {daysShown ? 'Day 0 total with tax' : 'Total incurred with tax'} <b className="num">{usd(incurredTotals.total + incurredTax)}</b>
                </span>
              )}
            </div>
            </>)}

            {approvedWork.map(({ s }, idx) => (
              <div className="inc-day" key={s.key}>
                <div className="inc-day-head">
                  <span className="inc-day-badge">Day {idx + 1}</span>
                  <span className="inc-day-title">{s.name.trim() || 'Approved work'}</span>
                  <span className="sec-sub">Approved by the client{s.round > 1 ? ` · round ${s.round}` : ''}</span>
                  <span className="subtotal-chip push">
                    Day {idx + 1} lines <b className="num">{usd(approvedTotals[idx] ?? 0)}</b>
                  </span>
                </div>
                {(s.narrative.trim() !== '' || s.scope_lines.some((l) => l.trim() !== '')) && (
                  <div className="narr">
                    {s.narrative.trim() !== '' && <p className="inc-day-report">{s.narrative}</p>}
                    <ScopeList sectionKey={s.key} lines={s.scope_lines} editable={false} showError={false} onChange={() => undefined} />
                  </div>
                )}
                <div className="lt-notes-row">
                <LineItemsTable
                  label={`Day ${idx + 1}`}
                  lines={s.lines}
                  editable={false}
                  showErrors={false}
                  otMultiplier={otMult}
                  showDay={false}
                  showTax={taxApplies && linesCarryTax(s.lines)}
                  rate={quote.labor_rate}
                  onChange={() => undefined}
                />
                {(s.note_to_customer.trim() !== '' || s.specs.trim() !== '') && (
                  <SectionNotes section={s} editable={false} onChange={() => undefined} />
                )}
                </div>
              </div>
            ))}
          </section>

          {/* ── EARLIER ROUNDS (decided, read-only) ── */}
          {priorRounds.map(([round, items]) => (
            <section className="card is-history" key={`round-${round}`}>
              <div className="card-head">
                <span className="sec-badge is-proposed">Round {round}</span>
                <h2 className="card-title">Decided — {items.some((x) => x.s.approved) ? 'client approved' : 'client declined'}</h2>
                <span className="sec-sub">
                  {items.length} option{items.length === 1 ? '' : 's'} · approved work prices as incurred
                </span>
                <span className="chip chip-sm chip-outline push">
                  <Icon name="lock" size={12} />
                  Locked
                </span>
              </div>
              {items.map(({ s, i }, idx) => (
                <OptionCard
                  key={s.key}
                  section={s}
                  index={idx}
                  editable={false}
                  showErrors={false}
                  otMultiplier={otMult}
                  taxApplies={taxApplies}
                  onChange={(next) => setSection(i, next)}
                  onRemove={() => undefined}
                />
              ))}
            </section>
          ))}

          {/* ── PROPOSED (current round) ── */}
          <section className="card">
            <div className="card-head">
              <span className="sec-badge is-proposed">Proposed</span>
              <h2 className="card-title">{currentRound > 1 ? `Round ${currentRound} — options for the client` : 'Options for the client'}</h2>
              <span className="sec-sub">
                {options.length} option{options.length === 1 ? '' : 's'} · {includedCount} included in
                summary
              </span>
              <span className="chip chip-sm chip-outline push" title={totals.totalRule === 'incurred_plus_option' ? 'Yoda rule: each option is priced as incurred + option + tax' : 'RULE B: options only'}>
                <Icon name="info" size={12} />
                {totals.totalRule === 'incurred_plus_option' ? 'Each option priced separately' : 'Options-only total'}
              </span>
            </div>

            {options.length === 0 && (
              <div className="empty-flat">
                {approvedWork.some((x) => x.s.round === currentRound)
                  ? `The client approved this round — the approved work is in Incurred as Day ${approvedWork.length}.`
                  : canAddProposed
                    ? `${PROPOSED_MOVED_TO_INCURRED_TEXT}. To quote more work, click ${ADD_PROPOSED_WORK_LABEL} — the quote goes back to draft and is submitted for correction again.`
                    : 'No proposed options yet — the client sees nothing to approve until one is added.'}
                {canAddProposed && <div style={{ marginTop: 10 }}>{addProposed('lockTipRoundEmpty')}</div>}
              </div>
            )}

            {options.map(({ s, i }, idx) => (
              <OptionCard
                key={s.key}
                section={s}
                index={idx}
                sole={options.length === 1}
                editable={editable}
                showErrors={showErrors}
                grandTotal={totals.totalRule === 'incurred_plus_option' ? (totals.options.find((o) => o.key === s.key)?.grandTotal ?? null) : null}
                rate={quote.labor_rate}
                lockCardRates={quote.permissions.card_rates_locked === true}
                decisionActions={
                  status === 'sent' && options.length > 1 ? (
                    <span className="qanswer is-card" role="group" aria-label={CLIENT_ANSWER_LABEL}>
                      <span className="qanswer-label">{CLIENT_ANSWER_LABEL}</span>
                      {decisionButton(s.key, true)}
                    </span>
                  ) : undefined
                }
                rateChange={rateChangeFor({ kind: 'option', index: idx })}
                otMultiplier={otMult}
                taxApplies={taxApplies}
                salesTaxPct={taxPct}
                taxBasis={taxBasis}
                showDay={dayShown[dayKey(s)] === true}
                onToggleDay={(on) => setDayFor(s, on)}
                onChange={(next) => setSection(i, next)}
                onRemove={() => update({ ...draft, sections: removeAt(draft.sections, i) })}
              />
            ))}

            {editable && (
              <button
                type="button"
                className="addopt"
                onClick={() =>
                  update({ ...draft, sections: [...draft.sections, blankOption(currentRound)] })
                }
              >
                <Icon name="plus" size={14} />
                {options.length === 0 ? 'Add option' : 'Add another option'}
                <span className="hint" style={{ marginLeft: 'auto', fontWeight: 400 }}>
                  {options.length === 0
                    ? 'The work proposed to the client, with its scope and lines'
                    : 'Option A, B… each gets a name, its own scope, lines and include-in-summary toggle'}
                </span>
              </button>
            )}
          </section>
        </div>

        {/* ══ Right rail ════════════════════════════════════════════════ */}
        <aside className="rail">
          {/* Elise, 2026-11-23: the Summary heads the rail (it sat at the foot). */}
          <SummaryCard
            auto={quote.summary.auto}
            pinned={draft.summary_pinned}
            grandTotal={totals.grandTotal}
            editable={editable}
            onPinnedChange={(summary_pinned) => update({ ...draft, summary_pinned })}
          />

          <MoneyRail
            totals={totals}
            nte={nte}
            editable={editable}
            comp={wo?.billing_entity ?? null}
            isCostTbd={draft.is_cost_tbd}
            costMissing={showErrors && costMissing}
            onCostTbdChange={(is_cost_tbd) => update({ ...draft, is_cost_tbd })}
            costText={draft.total_cost ?? ''}
            onCostTextChange={(total_cost) => update({ ...draft, total_cost })}
            rates={quote.rates}
            taxApplies={taxApplies}
          />

          {/* UAT #29 (Elise, 2026-11-16): the rail reads Money · Labor rates ·
              Document; each section carries its own specs and note (0146). */}
          {quote.labor_rate && (
            <section className="card">
              <div className="card-head">
                <h2 className="card-title grow">Labor rate card</h2>
                <span className="card-meta">{[quote.labor_rate.billing_entity, quote.labor_rate.trade].filter(Boolean).join(' · ')}</span>
              </div>
              <dl className="kvlist">
                <div className="kvrow"><dt>Tech / hr</dt><dd>{usd(quote.labor_rate.tech_rate)}</dd></div>
                <div className="kvrow"><dt>Helper / hr</dt><dd>{usd(quote.labor_rate.helper_rate)}</dd></div>
                <div className="kvrow"><dt>Trip</dt><dd>{cardChargesNoTrip(quote.labor_rate) ? 'Never charged' : usd(quote.labor_rate.trip_rate)}</dd></div>
                <div className="kvrow"><dt>After-hours / hr</dt><dd>{usd(quote.labor_rate.afterhours_rate)}</dd></div>
                <div className="kvrow"><dt>Holiday / hr</dt><dd>{usd(quote.labor_rate.holiday_rate)}</dd></div>
                <div className="kvrow is-muted"><dt>Sales tax</dt><dd>{!taxApplies ? (taxBasis === 'none' ? 'Not charged (client’s choice)' : 'Not charged (SFM only)') : quote.labor_rate.is_sales_tax_required ? 'Required' : 'Not required'}</dd></div>
              </dl>
            </section>
          )}

          {/* 0048 · the document fields: who it is billed to, where the work
              ships. Its name is worked out (quoteDocument.ts, 2026-12-27). */}
          <section className="card">
            <div className="card-head">
              <h2 className="card-title grow">Document</h2>
              {quote.number && <span className="card-meta mono">{quote.number}</span>}
            </div>
            <div className="card-pad">
              <div className="field">
                <label className="lbl" htmlFor="bill-to">Bill to</label>
                <textarea
                  className="fld"
                  id="bill-to"
                  rows={2}
                  value={draft.bill_to}
                  disabled={!editable}
                  placeholder={wo?.client ?? 'Client name and billing address'}
                  onChange={(e) => update({ ...draft, bill_to: e.target.value })}
                />
              </div>
              <div className="field">
                <label className="lbl" htmlFor="doc-ship-to">Ship to / site</label>
                <textarea
                  className="fld"
                  id="doc-ship-to"
                  rows={2}
                  value={draft.ship_to}
                  disabled={!editable}
                  placeholder={site?.name ?? 'Defaults to the work order site'}
                  onChange={(e) => update({ ...draft, ship_to: e.target.value })}
                />
                <span className="hint">Blank = the work order's site on the printed document.</span>
              </div>
            </div>
          </section>
        </aside>
      </div>
    </>,
  );
}

// ── Small local pieces ───────────────────────────────────────────────────────

function CtxCell({ k, v, sub, mono }: { k: string; v: string | null; sub?: string | null; mono?: boolean }) {
  return (
    <div className="ctx-cell">
      <span className="ctx-k">{k}</span>
      <span className={`ctx-v${mono ? ' mono' : ''}`}>{v ?? '—'}</span>
      {sub && <span className="ctx-v sub">{sub}</span>}
    </div>
  );
}

function AutosaveChip({
  editable,
  saving,
  dirty,
  savedAt,
  failed,
}: {
  editable: boolean;
  saving: boolean;
  dirty: boolean;
  savedAt: number | null;
  failed: boolean;
}) {
  // Re-render on a slow tick so "just now" ages into "2m ago" on its own.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  if (!editable) return null;
  if (failed) {
    return (
      <span className="autosave" style={{ color: 'var(--danger)' }}>
        <Icon name="alert" size={12} />
        Draft not saved
      </span>
    );
  }
  if (saving) {
    return (
      <span className="autosave">
        <Icon name="refresh" size={12} />
        Saving…
      </span>
    );
  }
  if (dirty || savedAt == null) {
    return (
      <span className="autosave">
        <Icon name="clock" size={12} />
        {savedAt == null ? 'Not saved yet' : 'Unsaved edits'}
      </span>
    );
  }
  return (
    <span className="autosave">
      <Icon name="check-circle" size={12} />
      Draft saved · {ago(savedAt)}
    </span>
  );
}

function ago(at: number): string {
  const mins = Math.floor((Date.now() - at) / 60_000);
  if (mins < 1) return 'just now';
  if (mins === 1) return '1 minute ago';
  if (mins < 60) return `${mins} minutes ago`;
  const hrs = Math.floor(mins / 60);
  return hrs === 1 ? '1 hour ago' : `${hrs} hours ago`;
}

function ResetSheet({ round, onCancel, onReset }: { round: number; onCancel: () => void; onReset: () => void }) {
  return (
    <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="resetT" aria-describedby="resetB">
      <div className="sheet">
        <h2 className="sheet-t" id="resetT">
          <Icon name="alert" size={18} />
          Reset this quote?
        </h2>
        <p className="sheet-b" id="resetB">
          Every line, option and scope line, and each section's specs and note to the customer are cleared, and
          the quote opens again as a new one: Incurred with its Trip line, and one option.
          {round > 1 ? ' Earlier rounds and the approved incurred work stay as they are.' : ''} The
          quote number, sales tax and bill-to / ship-to are kept. This cannot be undone.
        </p>
        <div className="sheet-f">
          <button type="button" className="btn btn-danger" onClick={onReset}>Reset quote</button>
          <button type="button" className="btn btn-primary" onClick={onCancel} autoFocus>Keep my quote</button>
        </div>
      </div>
    </div>
  );
}

function DismissSheet({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  return (
    <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="dismissT" aria-describedby="dismissB">
      <div className="sheet">
        <h2 className="sheet-t" id="dismissT">
          <Icon name="alert" size={18} />
          You have unsaved edits to this quote
        </h2>
        <p className="sheet-b" id="dismissB">
          The draft autosaves a moment after you stop typing, but anything typed since then is not on
          the quote yet. Leaving now discards it.
        </p>
        <div className="sheet-f">
          <button type="button" className="btn btn-danger" onClick={onLeave}>Discard &amp; leave</button>
          <button type="button" className="btn btn-primary" onClick={onStay} autoFocus>Keep editing</button>
        </div>
      </div>
    </div>
  );
}

function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiRequestError) {
    const details = err.details as { code?: string } | null;
    if (details?.code === 'WO_STATUS_BLOCKED') return err.message;
    if (err.code === 'FORBIDDEN') {
      return `${err.message} — your role does not allow this action.`;
    }
    return err.message;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}
