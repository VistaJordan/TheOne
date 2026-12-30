/* 0169 · ClickUp → OBI's panel, under its row in Admin › Integrations.
 *
 * Whether ClickUp can reach OBI (the webhook), what came through it lately,
 * and the Register webhook button (super admins, the real person). The
 * webhook is the only thing this ever writes to ClickUp: no task, field,
 * status or comment there is changed.
 */

import { OBI_TIME_ZONE, easternDate } from '@theone/shared';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getClickUpInbound, makeClickUpAutomationLink, registerClickUpWebhook, removeClickUpWebhook, saveClickUpReopenFilter } from '../../api/client';
import { CLICKUP_REOPEN_FILTERS, type ClickUpReopenChoice, type ClickUpReopenFilter } from '@theone/shared';
import { useAuth } from '../../auth/AuthProvider';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Icon } from '../../components/Icon';
import { errText } from '../../components/ui/Sheet';

const KEY = ['admin', 'integrations', 'clickup-inbound'];

const when = (iso: string | null | undefined) =>
  iso ? easternDate(iso).toLocaleString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';

const OUTCOME: Record<string, string> = {
  cost_updated: 'Cost taken from ClickUp',
  cost_same: 'Cost already the same',
  sharepoint_updated: 'SharePoint Link taken from ClickUp',
  payments_filed: 'Payment filed',
  no_new_payment: 'No new payment',
  status_updated: 'Status taken from ClickUp',
  status_same: 'Status already the same',
  work_order_created: 'Reopened in ClickUp: work order created',
  reopen_skipped: 'Status: nothing done',
  flag_removed: 'Flag removed in ClickUp: work order put on hold',
  not_ours: 'Not one of our work orders',
  switched_off: 'Switch off, not read',
  ignored: 'Nothing to take',
  other_webhook: 'From another webhook',
  failed: 'Failed',
};

export function ClickUpInboundPanel({ enabled, canEdit }: { enabled: boolean; canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: getClickUpInbound, retry: false });
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { user, isImpersonating } = useAuth();
  const mayRegister = Boolean(user?.is_super_admin) && !isImpersonating;

  const reg = useMutation({
    mutationFn: registerClickUpWebhook,
    onMutate: () => setError(null),
    onSuccess: () => {
      setConfirm(false);
      void qc.invalidateQueries({ queryKey: KEY });
      void qc.invalidateQueries({ queryKey: ['admin', 'integrations'], exact: true });
    },
    onError: (e) => {
      setConfirm(false);
      setError(errText(e, 'The webhook was not registered.'));
    },
  });

  const done = () => {
    void qc.invalidateQueries({ queryKey: KEY });
    void qc.invalidateQueries({ queryKey: ['admin', 'integrations'], exact: true });
  };
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmLink, setConfirmLink] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const mk = useMutation({
    mutationFn: makeClickUpAutomationLink,
    onMutate: () => setError(null),
    onSuccess: (r) => {
      setConfirmLink(false);
      setLink(r.url);
      setCopied(false);
      done();
    },
    onError: (e) => {
      setConfirmLink(false);
      setError(errText(e, 'The link was not made.'));
    },
  });
  const rm = useMutation({
    mutationFn: removeClickUpWebhook,
    onMutate: () => setError(null),
    onSuccess: () => {
      setConfirmRemove(false);
      done();
    },
    onError: (e) => {
      setConfirmRemove(false);
      setError(errText(e, 'The webhook was not removed.'));
    },
  });

  if (q.isError && !q.data) return <p className="intg-note is-warn cu-panel">{errText(q.error, 'Could not load ClickUp → OBI.')}</p>;
  const d = q.data;
  if (!d) return <p className="intg-note cu-panel">Loading…</p>;

  return (
    <div className="cu-panel">
      {error && (
        <div className="callout intg-err" role="alert">
          <Icon name="alert-circle" size={14} /> {error}
        </div>
      )}
      <p className="intg-note">
        {!enabled
          ? 'Off: nothing is read back from ClickUp.'
          : d.automation_link_at || d.registered_at
            ? 'On: when 34. Cost changes on a task, OBI’s Cost takes ClickUp’s figure, and each payment Yoda posts (PPR from Ion) is filed as a paid payment. When someone removes the flag of a task whose work order is Ops Completed, the work order goes back to Done, on hold. OBI only reads the task; nothing in ClickUp is changed.'
            : 'On, but ClickUp cannot reach OBI yet: make the automation link below and add it to a ClickUp automation.'}
      </p>
      <div className="cu-stats">
        <span>
          <b>ClickUp automation</b>{' '}
          {d.automation_link_at
            ? `link made ${when(d.automation_link_at)} · ${d.deliveries_24h} call${d.deliveries_24h === 1 ? '' : 's'} in 24 h · last ${when(d.last_delivery_at)}`
            : 'no link yet'}
        </span>
        <span>
          <b>{d.payments_filed_30d}</b> payment{d.payments_filed_30d === 1 ? '' : 's'} from Yoda in 30 days
          {d.watching > 0 ? ` · watching ${d.watching} task${d.watching === 1 ? '' : 's'} for Yoda’s comment` : ''}
        </span>
        {mayRegister && (
          <button type="button" className="btn btn-sm" disabled={mk.isPending} onClick={() => (d.automation_link_at ? setConfirmLink(true) : mk.mutate())}>
            <Icon name="plug" size={14} /> {d.automation_link_at ? 'Make a new link' : 'Make automation link'}
          </button>
        )}
      </div>
      {link && (
        <div className="callout" role="status">
          <p className="intg-note">
            Copy this now: it is shown only once. In ClickUp, add an automation to the Space: <b>When</b> Custom field
            changes → <b>34. Cost</b>, <b>Then</b> Call webhook → paste this address.
          </p>
          <p className="intg-note">
            <code style={{ wordBreak: 'break-all' }}>{link}</code>{' '}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true))}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </p>
        </div>
      )}
      {d.registered_at && (
        <div className="cu-stats">
          <span className="intg-note">
            <b>Space webhook</b> registered {when(d.registered_at)}. It sends OBI every change to every task. Keep it:{' '}
            <Link to="/admin/integrations/clickup-changes">Changes made in ClickUp</Link> is filled from it.
          </span>
          {mayRegister && (
            <button type="button" className="btn btn-sm" disabled={rm.isPending} onClick={() => setConfirmRemove(true)}>
              Remove webhook
            </button>
          )}
        </div>
      )}
      {!d.registered_at && !d.automation_link_at && mayRegister && d.url && (
        <p className="intg-note">
          Or, instead of an automation:{' '}
          <button type="button" className="btn btn-sm" disabled={reg.isPending} onClick={() => setConfirm(true)}>
            Register a Space webhook
          </button>{' '}
          (ClickUp then sends every change to every task).
        </p>
      )}
      <ReopenFilter filter="fm" choices={d.reopen.fm} canEdit={canEdit} />
      <ReopenFilter filter="comp" choices={d.reopen.comp} canEdit={canEdit} />
      {d.recent.length > 0 && (
        <ul className="intg-note">
          {d.recent.map((r, i) => (
            <li key={i}>
              {when(r.at)} · {r.wo_number ?? '—'} · {OUTCOME[r.outcome] ?? r.outcome}
              {r.detail ? ` (${r.detail})` : ''}
            </li>
          ))}
        </ul>
      )}
      {confirm && (
        <ConfirmDialog
          title="Register the ClickUp webhook?"
          message={
            <>
              ClickUp will call <code>{d.url}</code> when a task in the Space changes or gets a comment, and OBI will read
              that task back.
            </>
          }
          note="This adds one webhook to the ClickUp workspace. It does not change any task, field, status or comment in ClickUp."
          noteTone="info"
          confirmLabel="Register webhook"
          busyLabel="Registering…"
          busy={reg.isPending}
          onCancel={() => setConfirm(false)}
          onConfirm={() => reg.mutate()}
        />
      )}
      {confirmLink && (
        <ConfirmDialog
          title="Make a new automation link?"
          message="The link already in the ClickUp automation stops working at once; paste the new one there."
          confirmLabel="Make a new link"
          busyLabel="Making…"
          busy={mk.isPending}
          onCancel={() => setConfirmLink(false)}
          onConfirm={() => mk.mutate()}
        />
      )}
      {confirmRemove && (
        <ConfirmDialog
          title="Remove the Space webhook?"
          message="ClickUp stops sending OBI every task change. Cost changes and Yoda payments come back only through the ClickUp automation, and Changes made in ClickUp stops filling."
          note="This removes OBI’s own webhook from the ClickUp workspace. No task, field or comment is changed."
          noteTone="info"
          confirmLabel="Remove webhook"
          busyLabel="Removing…"
          busy={rm.isPending}
          onCancel={() => setConfirmRemove(false)}
          onConfirm={() => rm.mutate()}
        />
      )}
    </div>
  );
}

/** 0203 · which FMs' (or Comps') reopened tasks come back to OBI. All start ticked. */
function ReopenFilter({ filter, choices, canEdit }: { filter: ClickUpReopenFilter; choices: ClickUpReopenChoice[]; canEdit: boolean }) {
  const { label } = CLICKUP_REOPEN_FILTERS[filter];
  const qc = useQueryClient();
  // The ids unticked on screen; null = nothing changed since the last save.
  const [draft, setDraft] = useState<string[] | null>(null);
  const saved = choices.filter((c) => !c.on).map((c) => c.id);
  const off = draft ?? saved;
  const changed = draft !== null && (draft.length !== saved.length || draft.some((id) => !saved.includes(id)));
  const save = useMutation({
    mutationFn: () => saveClickUpReopenFilter(filter, off),
    onSuccess: (state) => {
      qc.setQueryData(KEY, state);
      setDraft(null);
    },
  });
  const locked = !canEdit || save.isPending;
  const ticked = choices.length - choices.filter((c) => off.includes(c.id)).length;

  return (
    <details className="cu-details">
      <summary className="intg-note">
        <b>{label}s to sync when a task is reopened or invoiced not paid</b>
        {choices.length > 0 && ` · ${ticked === choices.length ? 'all' : `${ticked} of ${choices.length}`}`}
      </summary>
      {choices.length === 0 ? (
        <p className="intg-note">ClickUp’s {label} list has not been read yet. Press Re-read ClickUp on the ClickUp row.</p>
      ) : (
        <>
          <p className="intg-note">
            When a finished task is reopened in ClickUp, OBI takes its new status, or creates the work order if it is
            missing, only when both its FM and its Comp are ticked. A task moved to Invoiced Not Paid that OBI does not
            have is created under the same ticks. One added to ClickUp later starts ticked.
          </p>
          <div className="cu-line">
            <button type="button" className="btn btn-sm" disabled={locked} onClick={() => setDraft([])}>
              Tick all
            </button>
            <button type="button" className="btn btn-sm" disabled={locked} onClick={() => setDraft(choices.map((c) => c.id))}>
              Untick all
            </button>
            <button type="button" className="btn btn-sm btn-primary" disabled={locked || !changed} onClick={() => save.mutate()}>
              {save.isPending ? 'Saving…' : 'Save'}
            </button>
          </div>
          {save.isError && (
            <p className="cu-err" role="alert">
              {errText(save.error, `The ${label}s were not saved.`)}
            </p>
          )}
          <div className="cu-fms">
            {choices.map((c) => (
              <label key={c.id} className="cu-line cu-check">
                <input
                  type="checkbox"
                  checked={!off.includes(c.id)}
                  disabled={locked}
                  onChange={(e) => setDraft(e.target.checked ? off.filter((id) => id !== c.id) : [...off, c.id])}
                />
                <span>{c.name}</span>
              </label>
            ))}
          </div>
        </>
      )}
    </details>
  );
}
