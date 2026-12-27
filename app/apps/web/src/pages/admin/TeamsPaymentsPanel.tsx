/* 0275 · Under Payment requests from Teams in Admin › Integrations: when the
 * group was last read, where the requests stand, and the messages that are on
 * no work order. */

import { useQuery } from '@tanstack/react-query';
import { TEAMS_PAYMENT_STATUSES, TEAMS_PAYMENT_STATUS_LABEL } from '@theone/shared';
import { getTeamsPaymentsOverview } from '../../api/client';
import { errText, stampText } from '../../components/ui/Sheet';
import { usd } from '../../lib/quoteTotals';

export function TeamsPaymentsPanel({ enabled }: { enabled: boolean }) {
  const q = useQuery({
    queryKey: ['admin', 'integrations', 'teams-payments', enabled],
    queryFn: getTeamsPaymentsOverview,
    retry: false,
    refetchInterval: enabled ? 60_000 : false,
  });
  const d = q.data;
  if (q.isError && !d) return <p className="intg-note is-warn cu-panel">{errText(q.error, 'Could not load the payment requests from Teams.')}</p>;
  if (!d) return <p className="intg-note cu-panel">Loading…</p>;

  return (
    <div className="cu-panel">
      <p className="intg-note">
        Group: {d.group_name}.{' '}
        {!d.started_at
          ? 'Not read yet: it starts with the requests posted after this is turned on.'
          : <>Reads the requests posted since {stampText(d.started_at)}.{d.last_run_at && <> Last read {stampText(d.last_run_at)}.</>}</>}
      </p>
      {enabled && d.last_run_ok === false && (
        <div className="callout intg-err" role="alert">The last read did not work: {d.last_run_note}. OBI tries again every minute and carries on from where it stopped.</div>
      )}
      {d.started_at && (
        <p className="intg-note">
          {TEAMS_PAYMENT_STATUSES.map((s) => `${TEAMS_PAYMENT_STATUS_LABEL[s]} ${d.counts[s]}`).join(' · ')} · Paid {d.counts.paid}
        </p>
      )}
      {d.problems.length > 0 && (
        <div className="cu-scroll">
          <table className="ct cu-problems">
            <thead>
              <tr>
                <th>Not on a work order</th>
                <th>Asked by</th>
                <th>Reference</th>
                <th>Amount</th>
                <th>Why</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {d.problems.map((p) => (
                <tr key={p.id}>
                  <td className="col-date">{stampText(p.at)}</td>
                  <td>{p.who ?? '—'}</td>
                  <td>{p.reference ?? '—'}</td>
                  <td>{p.amount === null ? '—' : usd(p.amount)}</td>
                  <td>{p.problem}</td>
                  <td><a className="link" href={p.link} target="_blank" rel="noopener noreferrer">Open in Teams</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
