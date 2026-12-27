import { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { OBI_TIME_ZONE, SITE_HISTORY_TAB, viewOnlySentence, type SiteHistoryItem, type WoViewOnly } from '@theone/shared';
import { getWoSiteHistory } from '../../api/client';
import { DASH, money, parseDay } from '../../lib/fields';
import { Icon } from '../Icon';
import { StatusPill } from '../StatusPill';
import { SearchSelect } from '../ui/SearchSelect';

/** What a job opened from the list remembers, for the way back. */
interface FromSite { wo: string; name: string }
interface SiteState { fromSite?: FromSite }

export function useSiteHistory(woId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['wo-site-history', woId],
    queryFn: () => getWoSiteHistory(woId as string),
    enabled: Boolean(woId) && enabled,
  });
}

const day = (iso: string | null) =>
  iso ? parseDay(iso).toLocaleDateString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', year: 'numeric' }) : DASH;
const amount = (n: number | null) => (n === null ? DASH : money(n));
const name = (i: { ext_name: string | null; wo_number: string }) => i.ext_name || i.wo_number;
const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/** Elise, 2026-12-27 · every other OBI job at this address, newest first. A
    job that is not theirs opens too, view only. */
export function SiteHistoryTab({ wo }: { wo: { id: string; wo_number: string; ext_name: string | null; trade: string | null } }) {
  const q = useSiteHistory(wo.id, true);
  const [text, setText] = useState('');
  const [trade, setTrade] = useState('');
  const [sameTrade, setSameTrade] = useState(false);
  const [openOnly, setOpenOnly] = useState(false);
  const items = q.data?.items ?? [];
  const shows = q.data?.shows;
  const trades = useMemo(() => [...new Set(items.map((i) => i.trade).filter((t): t is string => Boolean(t)))].sort(), [items]);
  const isSameTrade = (i: SiteHistoryItem) => Boolean(wo.trade) && same(i.trade, wo.trade);
  const words = text.trim().toLowerCase();
  const rows = items.filter(
    (i) =>
      (!words || [i.ext_name, i.wo_number, i.trade, i.problem, i.status.name, i.technician, i.dispatcher].some((v) => (v ?? '').toLowerCase().includes(words))) &&
      (!trade || i.trade === trade) &&
      (!sameTrade || isSameTrade(i)) &&
      (!openOnly || i.open),
  );
  const state: SiteState = { fromSite: { wo: wo.wo_number, name: name(wo) } };

  if (q.isLoading) return <section className="card"><div className="empty-flat">Loading…</div></section>;
  if (q.isError || !q.data) return <section className="card"><div className="empty-flat" role="alert">Could not load the jobs at this site.</div></section>;
  if (!q.data.site) {
    return (
      <section className="card site-hist">
        <div className="empty-flat">The address needs a street and a ZIP code, and the work order a client, to find the other jobs at this site.</div>
      </section>
    );
  }
  return (
    <section className="card site-hist">
      <div className="sh-head">
        <div>
          <h2 className="card-title">Every job at this site</h2>
          <span className="sh-place">{q.data.site.client} · {q.data.site.address}</span>
        </div>
        <dl className="sh-figs">
          <div><dd>{items.length}</dd><dt>{items.length === 1 ? 'other job' : 'other jobs'}</dt></div>
          <div><dd>{items.filter((i) => i.open).length}</dd><dt>still open</dt></div>
          {wo.trade && <div><dd>{items.filter(isSameTrade).length}</dd><dt>same trade</dt></div>}
        </dl>
      </div>
      {items.length === 0 ? (
        <div className="empty-flat">No other job at this site in OBI.</div>
      ) : (
        <>
          <div className="sh-bar">
            <input className="fld" type="search" aria-label="Search these jobs" placeholder="Search these jobs" value={text} onChange={(e) => setText(e.target.value)} />
            <SearchSelect className="fld" aria-label="Trade" value={trade} onChange={(e) => setTrade(e.target.value)}>
              <option value="">Every trade</option>
              {trades.map((t) => <option key={t} value={t}>{t}</option>)}
            </SearchSelect>
            {wo.trade && (
              <button type="button" className="btn sh-toggle" aria-pressed={sameTrade} onClick={() => setSameTrade((v) => !v)}>Same trade as this job</button>
            )}
            <button type="button" className="btn sh-toggle" aria-pressed={openOnly} onClick={() => setOpenOnly((v) => !v)}>Still open</button>
          </div>
          {rows.length === 0 ? (
            <div className="empty-flat">No job at this site matches these filters.</div>
          ) : (
            <div className="sh-scroll">
              <table className="sh-table">
                <thead>
                  <tr>
                    <th>Client WO #</th><th>Received</th><th>Trade</th><th>Problem</th><th>Status</th><th>Technician</th><th>Dispatcher</th>
                    {shows?.nte && <th className="r">NTE</th>}
                    {shows?.quote && <th className="r">Quote</th>}
                    {shows?.cost && <th className="r">Cost</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((i) => (
                    <tr key={i.id}>
                      <td><Link className="sh-link" to={`/work-orders/${encodeURIComponent(i.wo_number)}`} state={state}>{name(i)}</Link></td>
                      <td className="nw">{day(i.received)}</td>
                      <td>{i.trade ?? DASH}</td>
                      <td><span className="sh-problem" title={i.problem ?? undefined}>{i.problem ?? DASH}</span></td>
                      <td><StatusPill status={i.status} /></td>
                      <td>{i.technician || DASH}</td>
                      <td>{i.dispatcher || DASH}</td>
                      {shows?.nte && <td className="r">{amount(i.nte)}</td>}
                      {shows?.quote && <td className="r">{amount(i.quote)}</td>}
                      {shows?.cost && <td className="r">{amount(i.cost)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Above the header: the way back to the list it was opened from, and why the
    page has no buttons when the job is someone else's. */
export function SiteHistoryNotes({ woNumber, viewOnly }: { woNumber: string; viewOnly: WoViewOnly | null | undefined }) {
  const from = (useLocation().state as SiteState | null)?.fromSite;
  const back = from && from.wo !== woNumber ? from : null;
  if (!back && !viewOnly) return null;
  return (
    <div className="sh-notes">
      {back && (
        <div className="sh-back">
          <Link className="btn btn-sm" to={`/work-orders/${encodeURIComponent(back.wo)}?tab=${SITE_HISTORY_TAB}`}>
            <span aria-hidden="true">←</span> Back to site history
          </Link>
          <span>Opened from {back.name}</span>
        </div>
      )}
      {viewOnly && (
        <p className="sh-viewonly" role="note">
          <Icon name="lock" size={14} />
          {viewOnlySentence(viewOnly)}
        </p>
      )}
    </div>
  );
}
