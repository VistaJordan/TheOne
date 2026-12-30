/* /incoming/drafts and /incoming/drafts/:draftId — the Incoming Work Order
   Intake (section 14, 0040): the OP Admin's staging area, the Drafts tab
   of Incoming Work Orders (IncomingTabs draws the strip; /intake redirects
   here).

   /incoming/drafts      the staging list (14.3.1): every draft started or
                         saved that has not been submitted — what still has
                         to be typed, who it is meant for, who touched it
                         last. "New draft" starts an empty draft on the API
                         and opens it; Add work order › Save as draft
                         (2026-10-27) files what was typed there as one.
   /incoming/drafts/:id  the manual entry form (14.2.x): WO#, the thirteen
                         11.1.1 fields, Client, and the Assignee dropdown.
                         Save keeps a draft; Submit needs every required
                         field AND an assignee (14.3.2) and turns the draft
                         into a real work order, then opens it (14.3.3).

   The fields are drawn from the same catalogue the work-order editor uses
   (types and dropdown options), keyed `fields.<bag key>`, so a value typed
   here is exactly what the work order will carry. The API is the judge:
   Submit answers 409 with the list of what is still empty, and the form
   marks those fields. A draft saved from Add work order may carry fields this
   form does not draw (AM, TL, Problem Type…): they are listed read-only under
   the form and go onto the work order with the rest at Submit. */

import { OBI_TIME_ZONE, easternInput } from '@theone/shared';
import { tell } from '../lib/appDialogs';
import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useLinkNav } from '../lib/linkNav';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ADDRESS_KEY,
  INTAKE_FORM_FIELDS,
  intakeFieldAsked,
  addressPartValues,
  parseAddressParts,
  ADDRESS_ZIP_KEY,
  zipInputValue,
  numericInputValue,
  clientOptionsForComp,
  intakeDraftMissing,
  dropStaleMarks,
  intakeValueFilled,
  originsOf,
  type CreateOrigins,
  type IntakeDraft,
  type IntakeDraftInput,
  type IntakeFormField,
  type WoFieldDescriptor,
  isDispatcherRole,
} from '@theone/shared';
import {
  ApiRequestError,
  createIntakeDraft,
  discardIntakeDraft,
  discardIntakeDrafts,
  getIntakeDraft,
  getPrincipals,
  listIntakeDrafts,
  submitIntakeDraft,
  updateIntakeDraft,
} from '../api/client';
import { DraftFiles } from '../components/DraftFiles';
import { AppShell } from '../components/AppShell';
import { Icon } from '../components/Icon';
import { SearchSelect } from '../components/ui/SearchSelect';
import { IncomingTabs } from '../components/IncomingTabs';
import { AddWorkOrderButton } from '../components/wo/list/AddWorkOrderButton';
import { ImportFromClickUpButton } from '../components/wo/list/ImportFromClickUpButton';
import { useAddressFill } from '../lib/addressFill';
import { DateCreatedField } from '../components/DateCreatedField';
import { AddressInput } from '../components/AddressInput';
import { AssigneeSelect } from '../components/wo/AssigneeAvailability';
import { useWoCatalogue } from '../components/wo/fieldEdit';
import { useAuth } from '../auth/AuthProvider';

const DASH = '—';

export function IntakePage() {
  const { draftId } = useParams<{ draftId: string }>();
  return draftId ? <DraftForm id={draftId} /> : <DraftsList />;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function when(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** A stored stamp → what a datetime-local input takes, on an Eastern clock. */
function toLocalInput(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return '';
  const s = String(raw);
  return easternInput(s) || (s.length >= 16 ? s.slice(0, 16) : s);
}

/** What a datetime-local input holds → the Eastern stamp the work-order
    editor writes ('YYYY-MM-DDTHH:MM'); blank → null. */
function fromLocalInput(s: string): string | null {
  return easternInput(s) || null;
}

function str(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'object') return JSON.stringify(raw);
  return String(raw);
}

type Values = Record<string, string>;

/** The form's text values from a draft's bag, by the catalogue's types. */
function valuesOf(draft: IntakeDraft, catalogue: Map<string, WoFieldDescriptor>): Values {
  const out: Values = { wo_number: draft.wo_number ?? '', assignee: draft.assignee ?? '' };
  for (const f of INTAKE_FORM_FIELDS) {
    const d = catalogue.get(`fields.${f.key}`);
    const raw = draft.fields[f.key];
    out[f.key] = d?.type === 'datetime' ? toLocalInput(raw) : d?.type === 'date' ? str(raw).slice(0, 10) : str(raw);
  }
  return out;
}

/** The bag patch to send: blanks clear, dates go back to ISO, money to a number. */
function fieldsPatch(values: Values, catalogue: Map<string, WoFieldDescriptor>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of INTAKE_FORM_FIELDS) {
    const d = catalogue.get(`fields.${f.key}`);
    const v = (values[f.key] ?? '').trim();
    if (v === '') {
      out[f.key] = null;
    } else if (d?.type === 'datetime') {
      out[f.key] = fromLocalInput(v);
    } else if (d?.type === 'money' || d?.type === 'number') {
      const n = Number(v.replace(/[$,\s]/g, ''));
      out[f.key] = Number.isFinite(n) ? n : v;
    } else {
      out[f.key] = v;
    }
  }
  return out;
}

// ── The staging list (14.3.1) ────────────────────────────────────────────────

function DraftsList() {
  const navigate = useNavigate();
  const { linkTo } = useLinkNav();
  const qc = useQueryClient();
  const drafts = useQuery({ queryKey: ['intake-drafts'], queryFn: listIntakeDrafts });
  const [error, setError] = useState<string | null>(null);
  // 2026-10-30 (Elise): a draft is discarded from the list without opening
  // it — the same POST …/discard as the draft's own button (intake edit),
  // asked once in the row.
  const { can } = useAuth();
  const mayDiscard = can('intake', 'edit');
  const [confirming, setConfirming] = useState<string | null>(null);
  const discard = useMutation({
    mutationFn: (id: string) => discardIntakeDraft(id),
    onSuccess: () => {
      setConfirming(null);
      void qc.invalidateQueries({ queryKey: ['intake-drafts'] });
    },
    onError: (err) => setError(err instanceof ApiRequestError ? err.message : 'Could not discard the draft'),
  });
  // 2026-11-30 (Elise): tick several rows and discard them in one go —
  // POST …/drafts/discard, each draft still logged on its own.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirmBulk, setConfirmBulk] = useState(false);
  const bulkDiscard = useMutation({
    mutationFn: (ids: string[]) => discardIntakeDrafts(ids),
    onSuccess: (res) => {
      setPicked(new Set());
      setConfirmBulk(false);
      setError(
        res.skipped.length
          ? `${res.discarded.length} discarded · ${res.skipped.length} not discarded: ${[...new Set(res.skipped.map((x) => x.reason))].join('; ')}`
          : null,
      );
      void qc.invalidateQueries({ queryKey: ['intake-drafts'] });
    },
    onError: (err) => setError(err instanceof ApiRequestError ? err.message : 'Could not discard the drafts'),
  });
  const cols = mayDiscard ? 9 : 7;

  const start = useMutation({
    mutationFn: () => createIntakeDraft({}),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['intake-drafts'] });
      navigate(`/incoming/drafts/${encodeURIComponent(res.item.id)}`);
    },
    onError: (err) => setError(err instanceof ApiRequestError ? err.message : 'Could not start a work order'),
  });

  const items = drafts.data?.items ?? [];
  // Only rows still on the list count as ticked (a draft discarded or
  // submitted elsewhere drops out on the next read).
  const pickedIds = items.filter((d) => picked.has(d.id)).map((d) => d.id);
  const allPicked = items.length > 0 && pickedIds.length === items.length;
  const togglePick = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const stop = {
    onClick: (e: MouseEvent) => e.stopPropagation(),
    onAuxClick: (e: MouseEvent) => e.stopPropagation(),
    onMouseDown: (e: MouseEvent) => e.stopPropagation(),
  };

  return (
    <AppShell active="Incoming Work Orders">
      {/* 2026-12-15 (Elise) · only the list scrolls, under its pinned headers. */}
      <div className="apq-page">
      <div className="page-head intake-page-head">
        <IncomingTabs tab="drafts" />
        <p className="page-sub">
          {drafts.isLoading
            ? 'Loading…'
            : `${items.length} draft${items.length === 1 ? '' : 's'} waiting · a work order leaves the intake once every field is filled and it is assigned`}
        </p>
        <div className="intake-head-actions">
          {/* "Add work order" (the form, no draft) lives on Incoming since 2026-10-22. */}
          <AddWorkOrderButton />
          <ImportFromClickUpButton />
          <button type="button" className="btn" onClick={() => start.mutate()} disabled={start.isPending}>
            <Icon name="pencil" size={14} />
            New draft
          </button>
        </div>
      </div>
      {error && <p className="payq-err" role="alert">{error}</p>}
      {drafts.isError && (
        <p className="payq-err" role="alert">
          {drafts.error instanceof ApiRequestError && drafts.error.status === 403
            ? 'You do not have access to the work order intake.'
            : 'Could not load the intake drafts.'}
        </p>
      )}
      {!drafts.isError && mayDiscard && pickedIds.length > 0 && (
        <div className="intake-bulkbar" role="region" aria-label="Selected drafts">
          <span>
            <strong>{pickedIds.length}</strong> draft{pickedIds.length === 1 ? '' : 's'} selected
          </span>
          {confirmBulk ? (
            <span className="intake-row-confirm">
              <span className="intake-dim">
                Discard {pickedIds.length} draft{pickedIds.length === 1 ? '' : 's'}?
              </span>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => bulkDiscard.mutate(pickedIds)}
                disabled={bulkDiscard.isPending}
              >
                Yes, discard
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setConfirmBulk(false)} disabled={bulkDiscard.isPending}>
                Keep
              </button>
            </span>
          ) : (
            <button type="button" className="btn btn-sm btn-danger" onClick={() => setConfirmBulk(true)}>
              <Icon name="trash" size={14} />
              Discard selected
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => {
              setPicked(new Set());
              setConfirmBulk(false);
            }}
            disabled={bulkDiscard.isPending}
          >
            Clear selection
          </button>
        </div>
      )}
      {!drafts.isError && (
        <div className="apq-list">
        <div className="card intake-list">
          <div className="intake-tbl">
            <table className="ct">
              <thead>
                <tr>
                  {mayDiscard && (
                    <th className="intake-pick">
                      <input
                        type="checkbox"
                        aria-label="Select every draft"
                        checked={allPicked}
                        ref={(el) => {
                          if (el) el.indeterminate = pickedIds.length > 0 && !allPicked;
                        }}
                        disabled={items.length === 0}
                        onChange={() => {
                          setConfirmBulk(false);
                          setPicked(allPicked ? new Set() : new Set(items.map((d) => d.id)));
                        }}
                      />
                    </th>
                  )}
                  <th>WO#</th>
                  <th>Client · Store</th>
                  <th>Trade</th>
                  <th>FM</th>
                  <th>Still to fill</th>
                  <th>Assignee</th>
                  <th>Last touched</th>
                  {mayDiscard && <th aria-label="Discard" />}
                </tr>
              </thead>
              <tbody>
                {drafts.isLoading && (
                  <tr className="ct-empty"><td colSpan={cols}>Loading the intake…</td></tr>
                )}
                {!drafts.isLoading && items.length === 0 && (
                  <tr className="ct-empty"><td colSpan={cols}>No drafts are waiting. Start one with New draft, or Save as draft on Add work order.</td></tr>
                )}
                {items.map((d) => {
                  const need = d.missing.length + (intakeValueFilled(d.assignee) ? 0 : 1);
                  return (
                    <tr
                      key={d.id}
                      className={picked.has(d.id) ? 'is-link is-picked' : 'is-link'}
                      {...linkTo(`/incoming/drafts/${encodeURIComponent(d.id)}`)}
                    >
                      {mayDiscard && (
                        <td className="intake-pick" {...stop}>
                          <input
                            type="checkbox"
                            aria-label={`Select draft ${d.wo_number?.trim() || ''}`.trim()}
                            checked={picked.has(d.id)}
                            onChange={() => {
                              setConfirmBulk(false);
                              togglePick(d.id);
                            }}
                          />
                        </td>
                      )}
                      <td className="mono">{d.wo_number?.trim() || <span className="intake-dim">No WO# yet</span>}</td>
                      <td>
                        {str(d.fields['Client']) || DASH}
                        {str(d.fields['Store']) && <span className="intake-dim"> · {str(d.fields['Store'])}</span>}
                      </td>
                      <td>{str(d.fields['Trade']) || DASH}</td>
                      <td>{str(d.fields['22. FM']) || DASH}</td>
                      <td>
                        {need === 0 ? (
                          <span className="chip chip-sm chip-accent"><Icon name="check" size={12} />Ready to submit</span>
                        ) : (
                          <span className="chip chip-sm chip-outline intake-need" title={[...d.missing, ...(intakeValueFilled(d.assignee) ? [] : ['Assignee'])].join(', ')}>
                            {need} field{need === 1 ? '' : 's'}
                          </span>
                        )}
                      </td>
                      <td>{d.assignee?.trim() || <span className="intake-dim">Not assigned</span>}</td>
                      <td>
                        {when(d.updated_at)}
                        {d.updated_by && <span className="intake-dim"> · {d.updated_by.display_name}</span>}
                      </td>
                      {mayDiscard && (
                        <td
                          className="intake-row-actions"
                          onClick={(e) => e.stopPropagation()}
                          onAuxClick={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                        >
                          {confirming === d.id ? (
                            <span className="intake-row-confirm">
                              <span className="intake-dim">Discard?</span>
                              <button
                                type="button"
                                className="btn btn-sm btn-danger"
                                onClick={() => discard.mutate(d.id)}
                                disabled={discard.isPending}
                              >
                                Yes, discard
                              </button>
                              <button type="button" className="btn btn-sm" onClick={() => setConfirming(null)} disabled={discard.isPending}>
                                Keep
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              title="Discard this draft"
                              aria-label={`Discard draft ${d.wo_number?.trim() || ''}`.trim()}
                              onClick={() => setConfirming(d.id)}
                            >
                              <Icon name="trash" size={14} />
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        </div>
      )}
      </div>
    </AppShell>
  );
}

// ── The manual entry form (14.2.x) ───────────────────────────────────────────

function DraftForm({ id }: { id: string }) {
  const navigate = useNavigate();
  const { linkTo } = useLinkNav();
  const qc = useQueryClient();
  const catalogue = useWoCatalogue();
  const draftQuery = useQuery({ queryKey: ['intake-draft', id], queryFn: () => getIntakeDraft(id) });
  const people = useQuery({ queryKey: ['principals'], queryFn: getPrincipals, staleTime: 5 * 60 * 1000 });

  const draft = draftQuery.data?.item ?? null;
  const [values, setValues] = useState<Values | null>(null);
  // 0282 · what a person last put in each box since the draft was opened, for
  // the Logs; a box nobody touched keeps what the draft says about it.
  const [touched, setTouched] = useState<Values>({});
  useEffect(() => {
    if (values) setTouched((m) => (m === touched ? dropStaleMarks(m, values) : m));
  }, [values, touched]);
  const [error, setError] = useState<string | null>(null);
  const [flagged, setFlagged] = useState<Set<string>>(new Set());
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // Seed the form once the draft and the catalogue are in; a later refetch
  // never overwrites what is being typed.
  useEffect(() => {
    if (draft && values === null && catalogue.size > 0) setValues(valuesOf(draft, catalogue));
  }, [draft, values, catalogue]);

  const set = (key: string, v: string) => {
    // The address fills City, State and Zip Code as it is typed or pasted
    // (the same reading the API runs on Submit, shared/addressParts.ts).
    const parts = key === ADDRESS_KEY ? addressPartValues(parseAddressParts(v)) : {};
    setTouched((cur) => {
      const next = { ...cur, [key]: v };
      for (const k of Object.keys(parts)) delete next[k];
      return next;
    });
    setValues((cur) => ({ ...(cur ?? {}), ...parts, [key]: v }));
    setFlagged((f) => {
      if (!f.has(key)) return f;
      const next = new Set(f);
      next.delete(key);
      return next;
    });
  };
  // A ZIP the text carries with no readable city or state is completed from
  // the ZIP table, into the two fields while they are empty.
  useAddressFill(values?.[ADDRESS_KEY], (fill) => setValues((cur) => (cur ? fill(cur) : cur)));

  const originsNow = (now: Values): CreateOrigins => {
    const base: Values = draft ? valuesOf(draft, catalogue) : {};
    const out = originsOf(now, touched);
    for (const k of Object.keys(out)) {
      if (out[k] === 'chosen' || base[k] !== now[k]) continue;
      const kept = draft?.origins?.[k]?.how;
      if (kept) out[k] = kept;
      else delete out[k];
    }
    delete out.wo_number;
    delete out.assignee;
    return out;
  };
  const input = (): IntakeDraftInput => ({
    wo_number: (values?.wo_number ?? '').trim() || null,
    assignee: (values?.assignee ?? '').trim() || null,
    fields: values ? fieldsPatch(values, catalogue) : {},
    origins: values ? originsNow(values) : {},
  });

  /** What the form, as typed, still lacks — the same check the API runs. */
  const missingNow = useMemo(() => {
    if (!values) return { labels: [] as string[], keys: new Set<string>(), assignee: false };
    const fields = fieldsPatch(values, catalogue);
    const labels = intakeDraftMissing({ wo_number: values.wo_number.trim() || null, fields });
    const keys = new Set<string>();
    if (labels.includes('WO#')) keys.add('wo_number');
    for (const f of INTAKE_FORM_FIELDS) if (labels.includes(f.label)) keys.add(f.key);
    return { labels, keys, assignee: values.assignee.trim() === '' };
  }, [values, catalogue]);

  const dirty = useMemo(() => {
    if (!draft || !values) return false;
    const base = valuesOf(draft, catalogue);
    return Object.keys(values).some((k) => (values[k] ?? '') !== (base[k] ?? ''));
  }, [draft, values, catalogue]);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['intake-drafts'] });
    void qc.invalidateQueries({ queryKey: ['intake-draft', id] });
  };
  const fail = (fallback: string) => (err: unknown) => {
    if (err instanceof ApiRequestError) {
      setError(err.message);
      const details = (err as { details?: { missing?: unknown; assignee_missing?: unknown } }).details;
      const missing = Array.isArray(details?.missing) ? (details?.missing as string[]) : [];
      const keys = new Set<string>();
      if (missing.includes('WO#')) keys.add('wo_number');
      for (const f of INTAKE_FORM_FIELDS) if (missing.includes(f.label)) keys.add(f.key);
      if (details?.assignee_missing) keys.add('assignee');
      setFlagged(keys);
    } else {
      setError(fallback);
    }
  };

  const save = useMutation({
    mutationFn: () => updateIntakeDraft(id, input()),
    onSuccess: (res) => {
      setError(null);
      setValues(valuesOf(res.item, catalogue));
      invalidate();
    },
    onError: fail('Could not save the draft'),
  });

  const submit = useMutation({
    mutationFn: async () => {
      if (dirty) await updateIntakeDraft(id, input());
      return submitIntakeDraft(id);
    },
    onSuccess: (res) => {
      setError(null);
      invalidate();
      void qc.invalidateQueries({ queryKey: ['work-orders'] });
      if (res.files_failed?.length) {
        void tell({
          title: `${res.wo_number} was created`,
          message: `${res.files_failed.length === 1 ? 'One file' : `${res.files_failed.length} files`} could not be filed: ${res.files_failed.join(', ')}. Add ${res.files_failed.length === 1 ? 'it' : 'them'} from the Drive tab.`,
        });
        navigate(`/work-orders/${encodeURIComponent(res.wo_number)}?tab=drive`);
        return;
      }
      navigate(`/work-orders/${encodeURIComponent(res.wo_number)}`);
    },
    onError: fail('Could not submit the work order'),
  });

  const discard = useMutation({
    mutationFn: () => discardIntakeDraft(id),
    onSuccess: () => {
      invalidate();
      navigate('/incoming/drafts');
    },
    onError: fail('Could not discard the draft'),
  });

  const busy = save.isPending || submit.isPending || discard.isPending;
  const ready = missingNow.labels.length === 0 && !missingNow.assignee;

  const crumbs = (
    <nav className="crumbs" aria-label="Breadcrumb">
      <button type="button" className="crumb-back" aria-label="Back to the drafts" {...linkTo('/incoming/drafts')}>
        <Icon name="arrow-l" size={14} />
      </button>
      <Link className="crumb" to="/incoming">Incoming Work Orders</Link>
      <span className="crumb-sep" aria-hidden="true">/</span>
      <Link className="crumb" to="/incoming/drafts">Drafts</Link>
      <span className="crumb-sep" aria-hidden="true">/</span>
      <span className="crumb-cur" aria-current="page">
        {draft?.wo_number?.trim() ? draft.wo_number : 'New work order'}
      </span>
    </nav>
  );

  if (draftQuery.isLoading || (draft && values === null && catalogue.size === 0)) {
    return (
      <AppShell active="Incoming Work Orders" breadcrumb={crumbs}>
        <div className="wo-state"><b>Loading the draft…</b></div>
      </AppShell>
    );
  }
  if (draftQuery.isError || !draft) {
    return (
      <AppShell active="Incoming Work Orders" breadcrumb={crumbs}>
        <div className="wo-state">
          <b>This draft could not be loaded.</b>
          <Link className="btn" to="/incoming/drafts">Back to the drafts</Link>
        </div>
      </AppShell>
    );
  }
  if (draft.submitted_at) {
    const wo = draft.submitted_wo_number ?? draft.wo_number ?? '';
    return (
      <AppShell active="Incoming Work Orders" breadcrumb={crumbs}>
        <section className="card intake-done">
          <h1 className="pg-title">Submitted</h1>
          <p>
            This draft became work order <b className="mono">{wo}</b> on {when(draft.submitted_at)}
            {draft.assignee ? `, assigned to ${draft.assignee}` : ''}.
          </p>
          <div className="intake-actions">
            <Link className="btn btn-primary" to={`/work-orders/${encodeURIComponent(wo)}`}>Open the work order</Link>
            <Link className="btn" to="/incoming/drafts">Back to the drafts</Link>
          </div>
        </section>
      </AppShell>
    );
  }
  if (draft.discarded_at) {
    return (
      <AppShell active="Incoming Work Orders" breadcrumb={crumbs}>
        <section className="card intake-done">
          <h1 className="pg-title">Discarded</h1>
          <p>This draft was discarded on {when(draft.discarded_at)}. It is kept for the audit trail only.</p>
          <div className="intake-actions">
            <Link className="btn" to="/incoming/drafts">Back to the drafts</Link>
          </div>
        </section>
      </AppShell>
    );
  }

  const v = values ?? valuesOf(draft, catalogue);
  // #22 (Wave D, D3): the draft goes to a dispatcher — nobody else is offered.
  const humans = (people.data?.items ?? []).filter((p) => p.kind === 'human' && isDispatcherRole(p.role));
  const assigneeOptions =
    v.assignee && !humans.some((p) => p.name === v.assignee) ? [{ id: 'current', name: v.assignee }, ...humans] : humans;

  // Fields typed on Add work order that this form does not draw: kept on the
  // draft and carried to the work order at Submit.
  const formKeys = new Set(INTAKE_FORM_FIELDS.map((f) => f.key));
  const extras = Object.entries(draft.fields).filter(
    ([k, val]) => !formKeys.has(k) && val !== null && val !== undefined && val !== '',
  );

  const isMissing = (key: string) => flagged.has(key) || (submit.isError && missingNow.keys.has(key));

  const control = (f: IntakeFormField) => {
    const d = catalogue.get(`fields.${f.key}`);
    const domId = `intake-${f.key.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
    const val = v[f.key] ?? '';
    const cls = 'fld';
    if (d?.type === 'select' && (d.options?.length ?? 0) > 0) {
      // 2026-10-30 (Elise): once a Comp is picked, Client offers only the
      // clients filed under it — Add work order's rule (clientOptionsForComp);
      // no Comp, or a Comp nobody is filed under, offers every client.
      const all = d.options ?? [];
      const opts = f.key === 'Client' ? clientOptionsForComp(all, v['21. Comp'], val) : all;
      const extra = val && !opts.some((o) => o.value === val) ? [{ value: val, label: val }] : [];
      // 2026-12-30 (Elise): the client list is long, so it is searched by typing.
      const Pick = f.key === 'Client' ? SearchSelect : 'select';
      return (
        <Pick id={domId} className={cls} value={val} onChange={(e) => set(f.key, e.target.value)} disabled={busy}>
          <option value="">{DASH}</option>
          {[...extra, ...opts].map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </Pick>
      );
    }
    if (d?.subtype === 'long_text') {
      return <textarea id={domId} className={cls} rows={4} value={val} onChange={(e) => set(f.key, e.target.value)} disabled={busy} />;
    }
    const type =
      d?.type === 'datetime' ? 'datetime-local'
      : d?.type === 'date' ? 'date'
      : d?.subtype === 'phone' ? 'tel'
      : 'text';
    // Zip Code takes digits only; money and numbers digits and one point.
    const zip = f.key === ADDRESS_ZIP_KEY;
    const numeric = d?.type === 'money' || d?.type === 'number';
    // 0140 · Google Maps' addresses as the address is typed.
    if (f.key === ADDRESS_KEY) {
      return <AddressInput id={domId} className={cls} value={val} onChange={(t) => set(f.key, t)} disabled={busy} hint />;
    }
    return (
      <input
        id={domId}
        className={cls}
        type={type}
        value={val}
        onChange={(e) =>
          set(
            f.key,
            zip ? zipInputValue(e.target.value)
            : numeric ? numericInputValue(e.target.value, { money: d?.type === 'money', allowNegative: d?.type === 'number' })
            : e.target.value,
          )
        }
        inputMode={zip ? 'numeric' : numeric ? 'decimal' : undefined}
        maxLength={zip ? 10 : undefined}
        disabled={busy}
      />
    );
  };

  return (
    <AppShell active="Incoming Work Orders" breadcrumb={crumbs}>
      <div className="canvas-inner intake">
        <section className="card">
          <div className="card-head">
            <h1 className="card-title">
              {draft.wo_number?.trim() ? `Work order ${draft.wo_number}` : 'New work order'}
              <span className="chip chip-sm chip-outline">Draft</span>
            </h1>
            <span className="card-meta">
              <span className="req" aria-hidden="true">*</span> required before submitting
            </span>
          </div>

          <div className="intake-grid">
            <div className={`field${isMissing('wo_number') ? ' is-missing' : ''}`}>
              <label className="lbl" htmlFor="intake-wo-number">
                WO# <span className="req" aria-hidden="true">*</span>
              </label>
              <input
                id="intake-wo-number"
                className="fld mono"
                type="text"
                placeholder="The client's work order number"
                value={v.wo_number}
                onChange={(e) => set('wo_number', e.target.value)}
                disabled={busy}
              />
            </div>
            <DateCreatedField id="intake-created" />
            {INTAKE_FORM_FIELDS.map((f) => (
              <div
                key={f.key}
                className={`field${isMissing(f.key) ? ' is-missing' : ''}${catalogue.get(`fields.${f.key}`)?.subtype === 'long_text' ? ' intake-wide' : ''}`}
              >
                <label className="lbl" htmlFor={`intake-${f.key.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`}>
                  {f.label}
                  {f.required && intakeFieldAsked(f, draft.fields) && <span className="req" aria-hidden="true">*</span>}
                </label>
                {control(f)}
              </div>
            ))}
            <div className={`field${isMissing('assignee') ? ' is-missing' : ''}`}>
              <label className="lbl" htmlFor="intake-assignee">
                Assignee <span className="req" aria-hidden="true">*</span>
              </label>
              {/* "Who's available?" opens the load view beside the list: the
                  people on this draft's client, or every dispatcher, each with
                  all their active work orders. */}
              <AssigneeSelect
                id="intake-assignee"
                value={v.assignee}
                onChange={(name) => set('assignee', name)}
                disabled={busy}
                client={v['Client'] || null}
              >
                <option value="">Pick the dispatcher it goes to</option>
                {assigneeOptions.map((p) => (
                  <option key={p.id} value={p.name}>{p.name}</option>
                ))}
              </AssigneeSelect>
            </div>
          </div>

          {extras.length > 0 && (
            <div className="intake-extras">
              <span className="lbl">Also on this draft</span>
              <dl>
                {extras.map(([k, val]) => (
                  <div key={k}>
                    <dt>{catalogue.get(`fields.${k}`)?.label ?? k}</dt>
                    <dd>{val === true ? 'Yes' : str(val)}</dd>
                  </div>
                ))}
              </dl>
              <span className="intake-dim">Typed on Add work order; they go onto the work order when it is submitted.</span>
            </div>
          )}

          {/* 0232 · the client's pictures and files, filed as From client on Submit. */}
          <DraftFiles draftId={id} disabled={busy} />

          {error && <p className="payq-err" role="alert">{error}</p>}

          <div className="intake-foot">
            <div className="intake-status">
              {ready ? (
                <span className="chip chip-sm chip-accent"><Icon name="check" size={12} />Ready to submit</span>
              ) : (
                <span className="intake-dim">
                  <Icon name="alert-circle" size={12} />{' '}
                  Still to fill: {[...missingNow.labels, ...(missingNow.assignee ? ['Assignee'] : [])].join(', ')}
                </span>
              )}
            </div>
            <div className="intake-actions">
              {confirmDiscard ? (
                <>
                  <span className="intake-dim">Discard this draft?</span>
                  <button type="button" className="btn btn-danger" onClick={() => discard.mutate()} disabled={busy}>
                    Yes, discard
                  </button>
                  <button type="button" className="btn" onClick={() => setConfirmDiscard(false)} disabled={busy}>
                    Keep it
                  </button>
                </>
              ) : (
                <button type="button" className="btn" onClick={() => setConfirmDiscard(true)} disabled={busy}>
                  <Icon name="trash" size={14} />
                  Discard
                </button>
              )}
              <button type="button" className="btn" onClick={() => save.mutate()} disabled={busy || !dirty}>
                <Icon name="check" size={14} />
                Save draft
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => submit.mutate()}
                disabled={busy || !ready}
                title={ready ? 'Creates the work order and assigns it' : 'Fill every required field and pick an assignee first'}
              >
                <Icon name="send" size={14} />
                Submit &amp; assign
              </button>
            </div>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
