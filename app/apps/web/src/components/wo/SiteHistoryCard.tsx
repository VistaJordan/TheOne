import { useEffect, useMemo, useRef, useState } from 'react';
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

/** How many jobs show before Show all. */
const FIRST_JOBS = 5;

const day = (iso: string | null) =>
  iso ? parseDay(iso).toLocaleDateString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', year: 'numeric' }) : DASH;
const amount = (n: number | null) => (n === null ? DASH : money(n));
const name = (i: { ext_name: string | null; wo_number: string }) => i.ext_name || i.wo_number;
const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/** Elise, 2026-12-27 · every other OBI job at this address, newest first. A
    job that is not theirs opens too, view only. */
export function SiteHistoryCard({ wo, focus }: {
  wo: { id: string; wo_number: string; ext_name: string | null; trade: string | null };
  /** Bring the card into view (Back to site history). */
  focus: boolean;
}) {
  const q = useQuery({ queryKey: ['wo-site-history', wo.id], queryFn: () => getWoSiteHistory(wo.id) });
  const [all, setAll] = useState(false);
  const card = useRef<HTMLElement>(null);
  const shown = useRef(false);
  const settled = !q.isLoading;
  useEffect(() => {
    if (!focus || !settled || shown.current) return;
    shown.current = true;
    card.current?.scrollIntoView({ block: 'start' });
  }, [focus, settled]);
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
  const filtered = Boolean(words || trade || sameTrade || openOnly);
  const listed = all || filtered ? rows : rows.slice(0, FIRST_JOBS);
  const state: SiteState = { fromSite: { wo: wo.wo_number, name: name(wo) } };

  if (!q.data?.site) {
    return (
      <section className="card site-hist" ref={card}>
        <div className="card-head"><h2 className="card-title">Site history</h2></div>
        {q.isLoading ? <div className="empty-flat">Loading…</div>
          : !q.data ? <div className="empty-flat" role="alert">Could not load the jobs at this site.</div>
          : <div className="empty-flat">The address needs a street and a ZIP code, and the work order a client, to find the other jobs at this site.</div>}
      </section>
    );
  }
  return (
    <section className="card site-hist" ref={card}>
      <div className="sh-head">
        <div>
          <h2 className="card-title">Site history</h2>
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
                  {listed.map((i) => (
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
          {!filtered && rows.length > FIRST_JOBS && (
            <div className="sh-foot">
              <button type="button" className="btn btn-sm" onClick={() => setAll((v) => !v)}>{all ? 'Show less' : `Show all ${rows.length}`}</button>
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
