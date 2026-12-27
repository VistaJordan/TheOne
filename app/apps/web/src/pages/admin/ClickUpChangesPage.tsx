/* 0211 · Admin › Integrations › Changes made in ClickUp.
 *
 * Who still works in ClickUp instead of OBI: every change a person made there
 * (time, name, type of change), and each person beside what they changed in
 * OBI over the same days. Ion and Jordan Brown, and what automations and
 * integrations write, are left out when the change is filed.
 */

import {
  CLICKUP_CHANGE_KINDS,
  CLICKUP_CHANGE_KIND_LABEL,
  CLICKUP_PERSON_USE_LABEL,
  OBI_TIME_ZONE,
  easternDay,
  type ClickUpPersonUse,
} from '@theone/shared';
import { useTabState } from '../../hooks/useTabFilters';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { clickUpChangesExportUrl, getClickUpChanges } from '../../api/client';
import { Icon } from '../../components/Icon';
import { errText } from '../../components/ui/Sheet';
import { useDebounced } from '../../hooks/useDebounced';
import { AdminShell } from './AdminShell';

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const PERIODS = [
  { key: 'today', label: 'Today', from: 0, to: 0 },
  { key: 'yesterday', label: 'Yesterday', from: 1, to: 1 },
  { key: '7', label: 'Last 7 days', from: 6, to: 0 },
  { key: '30', label: 'Last 30 days', from: 29, to: 0 },
];

/** The Eastern day `back` days ago (noon UTC, so no clock change moves it). */
const dayBack = (back: number) => new Date(Date.parse(`${easternDay()}T12:00:00Z`) - back * 86_400_000).toISOString().slice(0, 10);

const USE_TONE: Record<ClickUpPersonUse, string> = { no_account: 'bad', clickup_only: 'bad', both: 'warn' };

export function ClickUpChangesPage() {
  const [period, setPeriod] = useTabState('clickup-changes.period', 'today');
  const [kind, setKind] = useTabState('clickup-changes.kind', '');
  const [user, setUser] = useTabState('clickup-changes.user', '');
  const [search, setSearch] = useTabState('clickup-changes.search', '');
  const q = useDebounced(search, 300).trim();
  const p = PERIODS.find((x) => x.key === period) ?? PERIODS[0]!;
  const filter = { from: dayBack(p.from), to: dayBack(p.to), user, kind, q };
  const data = useQuery({
    queryKey: ['admin', 'integrations', 'clickup-changes', filter],
    queryFn: () => getClickUpChanges(filter),
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const d = data.data;
  const person = d?.people.find((x) => x.user_id === user);

  return (
    <AdminShell
      title="Changes made in ClickUp"
      subtitle={
        <>
          Who still works in ClickUp instead of OBI. Every change a person makes there, except Ion, Jordan Brown, IT
          Admin and automations. <Link to="/admin/integrations">Back to Integrations</Link>
        </>
      }
      actions={
        <a className="btn btn-sm" href={clickUpChangesExportUrl(filter)} title="Download these rows as CSV">
          <Icon name="download" size={14} /> Export CSV
        </a>
      }
    >
      {data.isError && !d && (
        <div className="wo-state">
          <Icon name="lock" size={22} />
          <b>Could not load the changes</b>
          <span>{errText(data.error, 'Try again in a moment.')}</span>
        </div>
      )}
      {!d && !data.isError && <p className="intg-note">Loading…</p>}
      {d && (
        <>
          {!d.receiving && (
            <p className="intg-note is-warn">
              ClickUp is not sending OBI its changes: “ClickUp → OBI” must be on and its Space webhook registered.
            </p>
          )}
          <div className="cum-toolbar cu-line">
            <div className="seg" role="group" aria-label="Which days">
              {PERIODS.map((x) => (
                <button key={x.key} type="button" className={`seg-btn${period === x.key ? ' is-on' : ''}`} aria-pressed={period === x.key} onClick={() => setPeriod(x.key)}>
                  {x.label}
                </button>
              ))}
            </div>
            <span className="cu-run">{d.since ? `Recorded since ${when(d.since)} ET` : 'Nothing recorded yet'}</span>
          </div>

          <section className="card">
            <div className="card-head">
              <h3 className="card-title">People</h3>
            </div>
            {d.people.length === 0 ? (
              <p className="intg-note cum-empty">Nobody changed anything in ClickUp.</p>
            ) : (
              <div className="cu-scroll">
                <table className="ct">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Changes in ClickUp</th>
                      <th>Flags</th>
                      <th>Statuses</th>
                      <th>Last change</th>
                      <th>Work orders changed in OBI</th>
                      <th>Uses OBI?</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.people.map((x) => (
                      <tr key={x.user_id}>
                        <td>
                          <button type="button" className="chip chip-sm" aria-pressed={user === x.user_id} title={`Show only ${x.user_name}’s changes`} onClick={() => setUser(user === x.user_id ? '' : x.user_id)}>
                            {x.user_name}
                          </button>
                        </td>
                        <td>{x.changes}</td>
                        <td>{x.flags}</td>
                        <td>{x.statuses}</td>
                        <td className="col-date">{when(x.last_at)}</td>
                        <td>{x.obi_work_orders}</td>
                        <td>
                          <span className={`cum-state is-${USE_TONE[x.use]}`}>{CLICKUP_PERSON_USE_LABEL[x.use]}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card">
            <div className="card-head cum-toolbar">
              <div className="seg" role="group" aria-label="Type of change">
                {['', ...CLICKUP_CHANGE_KINDS].map((k) => (
                  <button key={k} type="button" className={`seg-btn${kind === k ? ' is-on' : ''}`} aria-pressed={kind === k} onClick={() => setKind(k)}>
                    {k === '' ? 'All' : CLICKUP_CHANGE_KIND_LABEL[k as (typeof CLICKUP_CHANGE_KINDS)[number]]}
                  </button>
                ))}
              </div>
              {user && (
                <button type="button" className="chip chip-sm" title="Show everyone" onClick={() => setUser('')}>
                  {person?.user_name ?? 'One person'} ×
                </button>
              )}
              <input className="fld cum-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, WO # or change" aria-label="Search name, WO # or change" />
              {(kind || user || search) && <button type="button" className="link-btn" onClick={() => { setKind(''); setUser(''); setSearch(''); }}>Clear filters</button>}
            </div>
            {d.rows.length === 0 ? (
              <p className="intg-note cum-empty">No changes.</p>
            ) : (
              <div className="cu-scroll">
                <table className="ct cum-rows">
                  <thead>
                    <tr>
                      <th>Time (ET)</th>
                      <th>Name</th>
                      <th>Type of change</th>
                      <th>From</th>
                      <th>To</th>
                      <th>Task in ClickUp</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.rows.map((r) => (
                      <tr key={r.id}>
                        <td className="col-date">{when(r.changed_at)}</td>
                        <td>{r.user_name}</td>
                        <td>{r.field}</td>
                        <td className="cum-val">{r.from ?? '—'}</td>
                        <td className="cum-val">{r.to ?? '—'}</td>
                        <td>
                          <a href={r.task_url} target="_blank" rel="noreferrer" className="cu-ext">
                            {r.task_label} <Icon name="ext" size={12} />
                          </a>
                          {r.wo_number && (
                            <small className="cum-sub">
                              <Link to={`/work-orders/${encodeURIComponent(r.wo_number)}`}>Open in OBI</Link>
                            </small>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {d.total > d.rows.length && (
              <p className="intg-note cum-empty">
                The newest {d.rows.length} of {d.total.toLocaleString('en-US')} changes are shown. Export CSV has them all.
              </p>
            )}
          </section>
        </>
      )}
    </AdminShell>
  );
}
