/* 0164 · Admin › Integrations › ClickUp sync monitor.
 *
 * Is every value OBI holds for a field mapped to ClickUp actually in the
 * ClickUp task? Work orders created in the last month plus every one still
 * open. The server reads the ClickUp tasks back every few minutes and keeps
 * one row per work order and field (`clickup_field_check` in the database);
 * this page draws the counts, the rows that are wrong, the Teams link the
 * alerts go to, and the alerts already sent.
 */

import { OBI_TIME_ZONE, easternDate } from '@theone/shared';
import { useEffect, useState } from 'react';
import { useTabState } from '../../hooks/useTabFilters';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CLICKUP_CHECK_STATE_HINT,
  CLICKUP_CHECK_STATE_LABEL,
  CLICKUP_CHECK_STATES,
  adminPermKey,
  type ClickUpCheckState,
  type ClickUpMonitorOverview,
} from '@theone/shared';
import {
  checkClickUpMonitorNow,
  getClickUpMonitor,
  resendClickUpTask,
  saveClickUpMonitorSettings,
  sendClickUpMonitorTest,
  type ClickUpMonitorFilter,
} from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { Icon } from '../../components/Icon';
import { errText } from '../../components/ui/Sheet';
import { AdminShell } from './AdminShell';

const when = (iso: string | null) =>
  iso ? easternDate(iso).toLocaleString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';

const ago = (iso: string | null) => {
  if (!iso) return '—';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} days`;
};

const TONE: Record<ClickUpCheckState, 'bad' | 'warn' | 'ok' | 'muted'> = {
  not_sent: 'bad',
  refused: 'bad',
  no_task: 'bad',
  differs: 'warn',
  waiting: 'muted',
  not_read: 'muted',
  held: 'muted',
  ok: 'ok',
};

/** The filter strip: the problems (default), each state, everything. */
const FILTERS: { value: string; label: string }[] = [
  { value: '', label: 'Problems' },
  ...CLICKUP_CHECK_STATES.map((s) => ({ value: s, label: CLICKUP_CHECK_STATE_LABEL[s] })),
  { value: 'all', label: 'Everything' },
];

export function ClickUpMonitorPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [state, setState] = useTabState('clickup-monitor.state', '');
  const [search, setSearch] = useTabState('clickup-monitor.search', '');
  const [q, setQ] = useState(search);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setQ(search), 300);
    return () => clearTimeout(t);
  }, [search]);
  const filter: ClickUpMonitorFilter = { state: state || undefined, q };
  const key = ['admin', 'integrations', 'clickup-monitor', filter.state ?? '', q];
  const data = useQuery({
    queryKey: key,
    queryFn: () => getClickUpMonitor(filter),
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const m = useMutation({
    mutationFn: (fn: () => Promise<ClickUpMonitorOverview>) => fn(),
    onMutate: () => setError(null),
    onSuccess: (res) => {
      qc.setQueryData(key, res);
      void qc.invalidateQueries({ queryKey: ['admin', 'integrations', 'clickup-monitor'] });
    },
    onError: (e) => setError(errText(e, 'That did not go through.')),
  });
  const d = data.data;
  const canEdit = can(adminPermKey('integrations'), 'edit') && d?.can.edit !== false;
  const busy = m.isPending;

  return (
    <AdminShell
      title="ClickUp sync monitor"
      subtitle={
        <>
          Is every value OBI holds for a field mapped to ClickUp actually in the ClickUp task? Work orders created in the
          last month, plus every one still open. Checked every few minutes; every row is also in the database table{' '}
          <code>clickup_field_check</code>. <Link to="/admin/integrations">Back to Integrations</Link>
        </>
      }
      actions={
        canEdit && d?.ready ? (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => m.mutate(() => checkClickUpMonitorNow(filter))}>
            <Icon name="refresh" size={14} /> Check now
          </button>
        ) : undefined
      }
    >
      {error && (
        <div className="callout intg-err" role="alert">
          <Icon name="alert-circle" size={14} /> {error}
        </div>
      )}
      {data.isError && !d && (
        <div className="wo-state">
          <Icon name="lock" size={22} />
          <b>Could not load the monitor</b>
          <span>{errText(data.error, 'Try again in a moment.')}</span>
        </div>
      )}
      {!d && !data.isError && <p className="intg-note">Loading…</p>}
      {d && (
        <>
          {!d.ready && (
            <p className="intg-note is-warn">
              Nothing to check yet: ClickUp needs its API token, a List and the switch on (Admin › Integrations).
            </p>
          )}
          {d.ready && !d.enabled && <p className="intg-note is-warn">ClickUp is switched off: nothing is sent and nothing is checked.</p>}

          <section className="card cum-head">
            <div className="cum-tiles">
              <Tile label="Work orders watched" value={d.work_orders} />
              {(['not_sent', 'refused', 'no_task', 'differs', 'waiting', 'not_read', 'ok'] as ClickUpCheckState[]).map((s) => (
                <Tile
                  key={s}
                  label={CLICKUP_CHECK_STATE_LABEL[s]}
                  value={d.counts[s]}
                  tone={d.counts[s] ? TONE[s] : 'muted'}
                  hint={CLICKUP_CHECK_STATE_HINT[s]}
                  active={state === s}
                  onClick={() => setState(state === s ? '' : s)}
                />
              ))}
            </div>
            <p className="cu-run">
              Last check {when(d.last_check_at)}
              {d.last_check_note ? ` · ${d.last_check_note}` : ''}
              {' · Work orders that were here before ClickUp was switched on are checked on the fields changed since.'}
            </p>
            {d.by_field.length > 0 && (
              <p className="cum-fields">
                <span className="lbl">Fields with problems</span>
                {d.by_field.map((f) => (
                  <button key={f.label} type="button" className="chip chip-sm" onClick={() => setSearch(f.label)} title={`Show the ${f.label} rows`}>
                    {f.label} · {f.problems}
                  </button>
                ))}
              </p>
            )}
          </section>

          <TeamsCard d={d} canEdit={canEdit} busy={busy} run={(fn) => m.mutate(fn)} />

          <section className="card">
            <div className="card-head cum-toolbar">
              <div className="seg" role="group" aria-label="Which rows">
                {FILTERS.map((f) => (
                  <button key={f.value} type="button" className={`seg-btn${state === f.value ? ' is-on' : ''}`} aria-pressed={state === f.value} onClick={() => setState(f.value)}>
                    {f.label}
                  </button>
                ))}
              </div>
              <input className="fld cum-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search WO # or field" aria-label="Search WO # or field" />
              {(state || search) && <button type="button" className="link-btn" onClick={() => { setState(''); setSearch(''); }}>Clear filters</button>}
            </div>
            {d.rows.length === 0 ? (
              <p className="intg-note cum-empty">{state === '' ? 'Nothing wrong: every mapped value checked is in ClickUp.' : 'No rows.'}</p>
            ) : (
              <div className="cu-scroll">
                <table className="ct cum-rows">
                  <thead>
                    <tr>
                      <th>Work order</th>
                      <th>Field</th>
                      <th>In OBI</th>
                      <th>In ClickUp</th>
                      <th>State</th>
                      <th>Since</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {d.rows.map((r) => (
                      <tr key={`${r.task_id}:${r.target_key}`}>
                        <td>
                          <Link to={`/work-orders/${encodeURIComponent(r.wo_number)}`}>{r.wo_number}</Link>
                        </td>
                        <td>
                          {r.label}
                          {r.cu_field_name && r.cu_field_name !== r.label && <small className="cum-sub">→ {r.cu_field_name}</small>}
                        </td>
                        <td className="cum-val">{r.obi_value ?? <span className="cum-blank">blank</span>}</td>
                        <td className="cum-val">
                          {r.clickup_read_at ? (r.clickup_value ?? <span className="cum-blank">blank</span>) : <span className="cum-blank">not read yet</span>}
                        </td>
                        <td>
                          <span className={`cum-state is-${TONE[r.state]}`} title={CLICKUP_CHECK_STATE_HINT[r.state]}>
                            {CLICKUP_CHECK_STATE_LABEL[r.state]}
                          </span>
                          {r.detail && <small className="cum-sub cum-detail">{r.detail}</small>}
                          {r.alerted_at && <small className="cum-sub">Alerted on Teams {when(r.alerted_at)}</small>}
                        </td>
                        <td className="col-date" title={when(r.problem_since)}>
                          {ago(r.problem_since)}
                        </td>
                        <td className="cum-acts">
                          {r.clickup_url && (
                            <a href={r.clickup_url} target="_blank" rel="noreferrer" className="cu-ext">
                              ClickUp <Icon name="ext" size={12} />
                            </a>
                          )}
                          {canEdit && r.state !== 'ok' && r.state !== 'held' && (
                            <button
                              type="button"
                              className="btn btn-sm is-ghost"
                              disabled={busy}
                              title="The sync sends every mapped value of this work order again on its next run"
                              onClick={() => m.mutate(() => resendClickUpTask(r.task_id, filter))}
                            >
                              Send again
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {d.truncated && <p className="intg-note cum-empty">The first 500 rows are shown: narrow the search to see the rest.</p>}
          </section>

          {d.alerts.length > 0 && (
            <section className="card">
              <div className="card-head">
                <h3 className="card-title">Teams messages</h3>
              </div>
              <div className="cu-scroll">
                <table className="ct">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>What</th>
                      <th>Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.alerts.map((a) => (
                      <tr key={a.id}>
                        <td className="col-date">{when(a.sent_at)}</td>
                        <td>{a.kind === 'test' ? 'Test message' : `${a.row_count} value${a.row_count === 1 ? '' : 's'} on ${a.wo_count} work order${a.wo_count === 1 ? '' : 's'}`}</td>
                        <td className={a.status === 'failed' ? 'cum-err' : ''}>{a.status === 'sent' ? 'Sent' : `Failed: ${a.error ?? ''}`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </AdminShell>
  );
}

function Tile({
  label,
  value,
  tone = 'muted',
  hint,
  active,
  onClick,
}: {
  label: string;
  value: number;
  tone?: 'bad' | 'warn' | 'ok' | 'muted';
  hint?: string;
  active?: boolean;
  onClick?: () => void;
}) {
  const body = (
    <>
      <b>{value.toLocaleString('en-US')}</b>
      <span>{label}</span>
    </>
  );
  return onClick ? (
    <button type="button" className={`cum-tile is-${tone}${active ? ' is-active' : ''}`} title={hint} aria-pressed={active} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className={`cum-tile is-${tone}`}>{body}</div>
  );
}

function TeamsCard({
  d,
  canEdit,
  busy,
  run,
}: {
  d: ClickUpMonitorOverview;
  canEdit: boolean;
  busy: boolean;
  run: (fn: () => Promise<ClickUpMonitorOverview>) => void;
}) {
  const [link, setLink] = useState('');
  const [minutes, setMinutes] = useState(String(d.setting.alert_after_minutes));
  useEffect(() => setMinutes(String(d.setting.alert_after_minutes)), [d.setting.alert_after_minutes]);
  const n = Number(minutes);
  const minutesOk = Number.isInteger(n) && n >= 5 && n <= 1440;
  return (
    <section className="card cum-teams">
      <div className="card-head">
        <h3 className="card-title">Alerts on Teams</h3>
        <span className="card-meta">{d.setting.webhook_set ? `Going to ${d.setting.webhook_masked}` : 'No Teams link yet'}</span>
      </div>
      <p className="intg-note">
        When a mapped value has not reached ClickUp after the delay below, one message goes to the Teams channel, once per
        value. In Teams: the channel’s ⋯ › Workflows › “Post to a channel when a webhook request is received”, then paste the
        link it gives here.
        {!d.setting.webhook_set && ' Until a link is pasted, problems are only shown on this page.'}
      </p>
      {canEdit && (
        <>
          <form
            className="cu-line"
            onSubmit={(e) => {
              e.preventDefault();
              if (link.trim()) run(() => saveClickUpMonitorSettings({ teams_webhook_url: link.trim() }).then((r) => (setLink(''), r)));
            }}
          >
            <input
              className="fld cu-input"
              value={link}
              onChange={(e) => setLink(e.target.value)}
              placeholder="Paste the Teams webhook link (https://…)"
              aria-label="Teams webhook link"
            />
            <button type="submit" className="btn btn-sm" disabled={busy || !link.trim()}>
              {d.setting.webhook_set ? 'Change link' : 'Save link'}
            </button>
            {d.setting.webhook_set && (
              <>
                <button type="button" className="btn btn-sm is-ghost" disabled={busy} onClick={() => run(sendClickUpMonitorTest)}>
                  <Icon name="send" size={14} /> Send a test
                </button>
                <button type="button" className="btn btn-sm is-ghost" disabled={busy} onClick={() => run(() => saveClickUpMonitorSettings({ teams_webhook_url: null }))}>
                  Remove link
                </button>
              </>
            )}
          </form>
          <div className="cu-line">
            <label className="cu-line">
              <span className="lbl">Alert when still wrong after</span>
              <input className="fld cum-min" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ''))} aria-label="Minutes before an alert" />
              <span className="lbl">minutes</span>
            </label>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || !minutesOk || n === d.setting.alert_after_minutes}
              onClick={() => run(() => saveClickUpMonitorSettings({ alert_after_minutes: n }))}
            >
              Save
            </button>
          </div>
          <label className="cu-line cu-check">
            <input
              type="checkbox"
              checked={d.setting.alert_differs}
              disabled={busy}
              onChange={(e) => run(() => saveClickUpMonitorSettings({ alert_differs: e.target.checked }))}
            />
            <span>
              Also alert when OBI sent the value but ClickUp shows something else (someone changed it in ClickUp, or a ClickUp
              automation did).
            </span>
          </label>
        </>
      )}
    </section>
  );
}
