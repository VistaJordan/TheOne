/* 0171 · Email intake — the panel under each email source's row in Admin ›
 * Integrations (7-Eleven, ServiceChannel, OpenWrench, Trulieve, Corrigo, SeamGo).
 *
 * Which mailbox it reads (and Connect mailbox: Google sign-in as that
 * mailbox, which is how OBI is allowed to read and label it), when it last
 * looked, Check now, and the last emails it read with what became of each —
 * a work order (linked), already in OBI, or not filed with the reason and a
 * Retry. Nothing here sends mail.
 */

import { OBI_TIME_ZONE, easternDate } from '@theone/shared';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EMAIL_INTAKE_OUTCOME_LABEL, type EmailIntakeOverview, type EmailIntakeSource } from '@theone/shared';
import { checkEmailIntakeNow, disconnectGmailMailbox, getEmailIntake, retryEmailIntake, setEmailIntakeMailbox, startGmailConnect } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Icon } from '../../components/Icon';
import { errText } from '../../components/ui/Sheet';

const when = (iso: string | null | undefined) =>
  iso ? easternDate(iso).toLocaleString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';

export function EmailIntakePanel({ source, canEdit, enabled }: { source: EmailIntakeSource; canEdit: boolean; enabled: boolean }) {
  const qc = useQueryClient();
  const key = ['admin', 'integrations', 'email-intake', source, enabled];
  const q = useQuery({ queryKey: key, queryFn: () => getEmailIntake(source), retry: false });
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [disconnect, setDisconnect] = useState<string | null>(null);
  const { isImpersonating } = useAuth();

  const m = useMutation({
    mutationFn: (fn: () => Promise<EmailIntakeOverview>) => fn(),
    onMutate: () => setError(null),
    onSuccess: (res) => {
      qc.setQueryData(key, res);
      void qc.invalidateQueries({ queryKey: ['admin', 'integrations'], exact: true });
    },
    onError: (e) => setError(errText(e, 'That did not work.')),
  });

  const connect = useMutation({
    mutationFn: (mailbox: string | null) => startGmailConnect(mailbox),
    onMutate: () => setError(null),
    onSuccess: ({ url }) => {
      window.location.assign(url);
    },
    onError: (e) => setError(errText(e, 'Could not start the Google sign-in.')),
  });

  const drop = useMutation({
    mutationFn: (email: string) => disconnectGmailMailbox(email),
    onSuccess: () => {
      setDisconnect(null);
      void qc.invalidateQueries({ queryKey: ['admin', 'integrations'] });
    },
    onError: (e) => {
      setDisconnect(null);
      setError(errText(e, 'Could not disconnect the mailbox.'));
    },
  });

  if (q.isError && !q.data) return <p className="intg-note is-warn cu-panel">{errText(q.error, 'Could not load this email source.')}</p>;
  const d = q.data;
  if (!d) return <p className="intg-note cu-panel">Loading…</p>;
  const s = d.source;
  const busy = m.isPending || connect.isPending;
  const mayConnect = canEdit && d.oauth_set && !isImpersonating;
  const box = d.mailboxes.find((b) => b.email === s.mailbox) ?? null;

  return (
    <div className="cu-panel">
      {error && (
        <div className="callout intg-err" role="alert">
          <Icon name="alert-circle" size={14} /> {error}
        </div>
      )}
      {!d.oauth_set && (
        <p className="intg-note is-warn">
          <code>GMAIL_OAUTH_CLIENT_ID</code> and <code>GMAIL_OAUTH_CLIENT_SECRET</code> are not on this server, so no mailbox can be connected.
        </p>
      )}
      <p className="intg-note">{s.rule}</p>

      <div className="cu-stats">
        <span>
          <b>Mailbox</b> {s.mailbox}{' '}
          {s.mailbox_connected ? (
            <span className={box?.last_error ? 'is-warn' : undefined}>
              · {box?.last_error ? `connected, but ${box.last_error}` : `connected${box?.connected_by ? ` by ${box.connected_by}` : ''} ${when(box?.connected_at)}`}
            </span>
          ) : (
            <span className="is-warn">· not connected</span>
          )}
        </span>
        {mayConnect && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => connect.mutate(s.mailbox)}>
            <Icon name="plug" size={14} /> {s.mailbox_connected ? 'Connect again' : 'Connect mailbox'}
          </button>
        )}
        {canEdit && !picking && (
          <button type="button" className="btn btn-sm is-ghost" disabled={busy} onClick={() => setPicking(true)}>
            Read another mailbox
          </button>
        )}
        {canEdit && s.mailbox_connected && !isImpersonating && (
          <button type="button" className="btn btn-sm is-ghost" disabled={busy || drop.isPending} onClick={() => setDisconnect(s.mailbox)}>
            Disconnect
          </button>
        )}
      </div>
      {picking && (
        <MailboxPicker
          current={s.mailbox}
          connected={d.mailboxes.map((b) => b.email)}
          busy={busy}
          onCancel={() => setPicking(false)}
          onSave={(mailbox) => {
            setPicking(false);
            m.mutate(() => setEmailIntakeMailbox(source, mailbox));
          }}
        />
      )}
      {mayConnect && !s.mailbox_connected && (
        <p className="intg-note">
          Connect mailbox opens Google: sign in as <b>{s.mailbox}</b> and allow OBI to read and label its email. Nothing is ever sent from it.
        </p>
      )}

      <div className="cu-stats">
        <span>
          Last 30 days: <b>{s.counts.created}</b> created · <b>{s.counts.duplicate}</b> already in OBI ·{' '}
          <span className={s.counts.error > 0 ? 'is-warn' : undefined}>
            <b>{s.counts.error}</b> not filed
          </span>
          {s.counts.skipped > 0 && (
            <>
              {' '}
              · <b>{s.counts.skipped}</b> not new
            </>
          )}
        </span>
        <span className="cu-run">Last look {when(s.last_run_at)}</span>
        {canEdit && enabled && s.mailbox_connected && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => m.mutate(() => checkEmailIntakeNow(source))}>
            <Icon name="refresh" size={14} /> {m.isPending ? 'Reading…' : 'Check now'}
          </button>
        )}
      </div>
      {!enabled && <p className="intg-note">Off: the mailbox is not read. Emails wait there and are picked up once it is on.</p>}
      {s.last_run_note && <p className={`intg-note${s.last_run_ok === false ? ' is-warn' : ''}`}>{s.last_run_note}</p>}

      {s.recent.length > 0 && (
        <div className="cu-scroll">
          <table className="ct cu-problems">
            <thead>
              <tr>
                <th>Received</th>
                <th>Email</th>
                <th>What happened</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {s.recent.map((r) => (
                <tr key={r.id}>
                  <td className="col-date">{when(r.received_at ?? r.processed_at)}</td>
                  <td>{r.subject || '(no subject)'}</td>
                  <td className={r.outcome === 'error' ? 'cu-err' : undefined}>
                    {r.task_wo ? (
                      <>
                        {EMAIL_INTAKE_OUTCOME_LABEL[r.outcome]}: <Link to={`/work-orders/${encodeURIComponent(r.task_wo)}`}>{r.task_wo}</Link>
                      </>
                    ) : (
                      <>
                        {EMAIL_INTAKE_OUTCOME_LABEL[r.outcome]}
                        {r.wo_number ? ` (${r.wo_number})` : ''}
                      </>
                    )}
                    {r.note && <div className="cu-note">{r.note}</div>}
                  </td>
                  <td>
                    {canEdit && (r.outcome === 'error' || r.outcome === 'skipped') && (
                      <button type="button" className="btn btn-sm is-ghost" disabled={busy} onClick={() => m.mutate(() => retryEmailIntake(source, r.id))}>
                        Retry
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {s.counts.created > 0 && (
        <p className="intg-note">
          New work orders wait in <Link to="/incoming">Incoming Work Orders</Link> to be accepted and assigned.
        </p>
      )}
      {disconnect && (
        <ConfirmDialog
          title={`Disconnect ${disconnect}?`}
          message="OBI forgets its access to this mailbox. Every email source that reads it stops until it is connected again."
          confirmLabel="Disconnect"
          danger
          busy={drop.isPending}
          onConfirm={() => drop.mutate(disconnect)}
          onCancel={() => setDisconnect(null)}
        />
      )}
    </div>
  );
}

function MailboxPicker({
  current,
  connected,
  busy,
  onSave,
  onCancel,
}: {
  current: string;
  connected: string[];
  busy: boolean;
  onSave: (mailbox: string | null) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(current);
  return (
    <div className="cu-line">
      <input className="fld cu-input" type="email" value={value} list="email-intake-mailboxes" onChange={(e) => setValue(e.target.value)} aria-label="Mailbox to read" />
      <datalist id="email-intake-mailboxes">
        {connected.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <button type="button" className="btn btn-sm" disabled={busy || !value.trim()} onClick={() => onSave(value.trim())}>
        Save
      </button>
      <button type="button" className="btn btn-sm is-ghost" disabled={busy} onClick={() => onSave(null)}>
        Back to the usual one
      </button>
      <button type="button" className="btn btn-sm is-ghost" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}
