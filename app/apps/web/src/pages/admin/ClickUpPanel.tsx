/* 0078 · ClickUp's own panel, under its row in Admin › Integrations.
 *
 * Three things to set and watch: the List new work orders land in (pasted
 * from ClickUp), which of our fields goes to which ClickUp field (matched by
 * name to start with — our field keys ARE the old ClickUp names), and the
 * queue (how many are linked, waiting, failing, with a retry per work order).
 * One-way: OBI is the source of truth.
 */

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CLICKUP_NATIVE_TARGETS, clickUpFits } from '@theone/shared';
import type { ClickUpMapRow, ClickUpOverview } from '@theone/shared';
import { getClickUp, refreshClickUp, retryClickUpTask, saveClickUpMap, setClickUpDedupe, setClickUpList, syncClickUpNow } from '../../api/client';
import { Icon } from '../../components/Icon';
import { errText } from '../../components/ui/Sheet';

const KEY = ['admin', 'integrations', 'clickup'];

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';

/** 'none' | native target | 'cf:<id>' — one select value per row. */
const valueOf = (r: Pick<ClickUpMapRow, 'target' | 'cu_field_id'>) => (r.target === 'custom' ? `cf:${r.cu_field_id}` : r.target);

export function ClickUpPanel({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: getClickUp, retry: false });
  const [list, setList] = useState('');
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [showMap, setShowMap] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const done = (res: ClickUpOverview) => {
    qc.setQueryData(KEY, res);
    void qc.invalidateQueries({ queryKey: ['admin', 'integrations'], exact: true });
  };
  const m = useMutation({
    mutationFn: (fn: () => Promise<ClickUpOverview>) => fn(),
    onMutate: () => setError(null),
    onSuccess: done,
    onError: (e) => setError(errText(e, 'ClickUp did not answer.')),
  });

  const d = q.data;
  const sent = useMemo(() => (d?.map ?? []).filter((r) => r.target !== 'none').length, [d]);
  const changed = useMemo(
    () => (d?.map ?? []).filter((r) => draft[r.source] !== undefined && draft[r.source] !== valueOf(r)),
    [d, draft],
  );

  if (q.isError && !d) {
    return <p className="intg-note is-warn cu-panel">{errText(q.error, 'Could not load the ClickUp settings.')}</p>;
  }
  if (!d) return <p className="intg-note cu-panel">Loading ClickUp…</p>;

  const busy = m.isPending;
  const saveMap = () =>
    m.mutate(async () => {
      const rows = changed.map((r) => {
        const v = draft[r.source];
        return v.startsWith('cf:')
          ? { source: r.source, target: 'custom', cu_field_id: v.slice(3) }
          : { source: r.source, target: v, cu_field_id: null };
      });
      const res = await saveClickUpMap(rows);
      setDraft({});
      return res;
    });

  return (
    <div className="cu-panel">
      {error && (
        <div className="callout intg-err" role="alert">
          <Icon name="alert-circle" size={14} /> {error}
        </div>
      )}

      {!d.token_set && (
        <p className="intg-note is-warn">
          Waiting for the API token: add <code>CLICKUP_API_TOKEN</code> to the server (Vercel › Settings › Environment
          Variables), redeploy, then pick the List here.
        </p>
      )}

      <div className="cu-line">
        <span className="lbl">New work orders go to</span>
        {d.list ? (
          <span className="cu-list">
            <b>{d.list.name ?? d.list.id}</b>
            {d.list.url && (
              <a href={d.list.url} target="_blank" rel="noreferrer" className="cu-ext">
                Open in ClickUp <Icon name="ext" size={12} />
              </a>
            )}
          </span>
        ) : (
          <span className="intg-note">No List chosen yet.</span>
        )}
      </div>
      {canEdit && d.token_set && (
        <form
          className="cu-line"
          onSubmit={(e) => {
            e.preventDefault();
            if (list.trim()) m.mutate(() => setClickUpList(list.trim()).then((r) => (setList(''), r)));
          }}
        >
          <input
            className="fld cu-input"
            value={list}
            onChange={(e) => setList(e.target.value)}
            placeholder="Paste the List link from ClickUp (…/v/li/901…)"
            aria-label="ClickUp List link"
          />
          <button type="submit" className="btn btn-sm" disabled={busy || !list.trim()}>
            {d.list ? 'Change List' : 'Use this List'}
          </button>
          {d.list && (
            <button type="button" className="btn btn-sm is-ghost" disabled={busy} onClick={() => m.mutate(refreshClickUp)} title="Read the List's fields, statuses and members again">
              <Icon name="refresh" size={14} /> Re-read ClickUp
            </button>
          )}
        </form>
      )}

      {d.list && (
        <>
          <div className="cu-stats">
            <span><b>{d.counts.linked}</b> in ClickUp</span>
            <span><b>{d.counts.waiting}</b> waiting</span>
            <span className={d.counts.failing ? 'is-warn' : ''}><b>{d.counts.failing}</b> with a problem</span>
            {d.counts.matched > 0 && (
              <span title="Already in ClickUp when it arrived here: linked to that task instead of creating another">
                <b>{d.counts.matched}</b> found already in ClickUp
              </span>
            )}
            {d.counts.legacy > 0 && (
              <span title="Here before ClickUp was switched on and not changed since: their ClickUp task is found (or created) on their first change">
                <b>{d.counts.legacy}</b> older, not changed since
              </span>
            )}
            {d.counts.skipped > 0 && (
              <span title="Received while ClickUp was switched off: never sent">
                <b>{d.counts.skipped}</b> skipped while off
              </span>
            )}
            <Link to="/admin/integrations/clickup-monitor" className="cu-ext">
              Sync monitor: is every value in ClickUp?
            </Link>
            {canEdit && (
              <Link to="/admin/integrations/clickup-fill" className="cu-ext" title="For work orders already in OBI: fill the empty fields from ClickUp, once">
                Fill from ClickUp
              </Link>
            )}
            <span className="cu-run">
              Last run {when(d.last_run_at)}
              {d.last_run_note ? ` · ${d.last_run_note}` : ''}
            </span>
            {canEdit && d.enabled && d.token_set && (
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => m.mutate(syncClickUpNow)}>
                <Icon name="send" size={14} /> Sync now
              </button>
            )}
          </div>
          <p className="intg-note">
            Every change made to any work order goes to ClickUp: a new work order is created there; one that was here before
            the switch went on is found in ClickUp on its first change (WO # = Task Custom ID, else Client WO # = task name,
            else Ecotrak ID), created when ClickUp has none, and only the fields that changed are sent. One-way: a change
            made in ClickUp stays until that field changes here. While the switch is off nothing is sent, and nothing done
            in that time is sent later.
            {d.counts.legacy > 0 &&
              (d.index.complete
                ? ` ${d.index.tasks.toLocaleString('en-US')} ClickUp tasks read to find the older work orders in.`
                : ` Reading ClickUp's tasks to find the older work orders in: ${d.index.tasks.toLocaleString('en-US')} so far; an older work order changed meanwhile is sent once the reading is done.`)}
          </p>

          <label className="cu-line cu-check">
            <input
              type="checkbox"
              checked={d.dedupe_days > 0}
              disabled={!canEdit || busy}
              onChange={(e) => m.mutate(() => setClickUpDedupe(e.target.checked ? 30 : 0))}
            />
            <span>
              Look for the work order in ClickUp before creating it (tasks created in the last {d.dedupe_days > 0 ? d.dedupe_days : 30} days,
              by name or Ecotrak ID). Found: it is linked to that task; not found: it is created. A new work order waits a
              minute before going to ClickUp while this is on.
            </span>
          </label>

          {d.missing_statuses.length > 0 && (
            <p className="intg-note is-warn">
              Not statuses of the ClickUp List (a move to one of these will not reach ClickUp until it is added there):{' '}
              {d.missing_statuses.join(', ')}.
            </p>
          )}
          {d.unmatched_people.length > 0 && (
            <details className="cu-details">
              <summary className="intg-note is-warn">
                {d.unmatched_people.length} of our people have no ClickUp account (matched by email, then by full name), so they cannot be
                set as assignees there
              </summary>
              <p className="intg-note">{d.unmatched_people.join(', ')}</p>
            </details>
          )}

          {d.problems.length > 0 && (
            <div className="cu-scroll">
            <table className="ct cu-problems">
              <thead>
                <tr>
                  <th>Work order</th>
                  <th>What ClickUp did not take</th>
                  <th>When</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {d.problems.map((p) => (
                  <tr key={p.task_id}>
                    <td>
                      <Link to={`/work-orders/${encodeURIComponent(p.wo_number)}`}>{p.wo_number}</Link>
                    </td>
                    <td className="cu-err">{p.error}</td>
                    <td className="col-date">{when(p.at)}</td>
                    <td>
                      {canEdit && (
                        <button type="button" className="btn btn-sm is-ghost" disabled={busy} onClick={() => m.mutate(() => retryClickUpTask(p.task_id))}>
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

          <button type="button" className="btn btn-sm is-ghost cu-toggle" onClick={() => setShowMap((v) => !v)} aria-expanded={showMap}>
            <Icon name={showMap ? 'chev-u' : 'chev-d'} size={14} /> Fields · {sent} of {d.map.length} sent to ClickUp
          </button>
          {showMap && (
            <>
              <div className="cu-scroll">
              <table className="ct cu-map">
                <thead>
                  <tr>
                    <th>Field in OBI</th>
                    <th>Goes to in ClickUp</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.map.map((r) => {
                    const v = draft[r.source] ?? valueOf(r);
                    return (
                      <tr key={r.source} className={v === 'none' ? 'is-off' : ''}>
                        <td>{r.label}</td>
                        <td>
                          <select
                            className="fld"
                            value={v}
                            disabled={!canEdit || busy}
                            aria-label={`Where "${r.label}" goes in ClickUp`}
                            onChange={(e) => setDraft((cur) => ({ ...cur, [r.source]: e.target.value }))}
                          >
                            <option value="none">Not sent</option>
                            <optgroup label="The task itself">
                              {CLICKUP_NATIVE_TARGETS.map((t) => (
                                <option key={t.value} value={t.value}>
                                  {t.label}
                                </option>
                              ))}
                            </optgroup>
                            <optgroup label="ClickUp custom fields">
                              {d.cu_fields
                                .filter((f) => clickUpFits(r.type, f.type) || valueOf(r) === `cf:${f.id}`)
                                .map((f) => (
                                  <option key={f.id} value={`cf:${f.id}`}>
                                    {f.name}
                                  </option>
                                ))}
                            </optgroup>
                          </select>
                        </td>
                        <td className="cu-note">
                          {r.warning ? <span className="is-warn">{r.warning}</span> : r.automatic && v !== 'none' && draft[r.source] === undefined ? 'matched by name' : ''}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
              {canEdit && (
                <div className="cu-line">
                  <button type="button" className="btn btn-sm btn-primary" disabled={busy || changed.length === 0} onClick={saveMap}>
                    Save {changed.length > 0 ? `${changed.length} change${changed.length === 1 ? '' : 's'}` : 'fields'}
                  </button>
                  {changed.length > 0 && (
                    <button type="button" className="btn btn-sm is-ghost" onClick={() => setDraft({})}>
                      Discard
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
