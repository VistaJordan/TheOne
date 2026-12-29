/* /client-alerts — clients who stopped sending work orders, or send far fewer
   than they usually do (0276, Elise 2026-12-29).

   Every figure is counted by the API on each read (services/clientAlerts.ts,
   rules in shared clientAlerts.ts); the page only draws it. Red = no work
   orders for longer than their "Turn red after", amber = under half of usual,
   and a handled client leaves the badge until its check-again day.

   A client's row opens to its AI summary and the handle form; Show the numbers
   holds the pattern, the AFMs and locations and the possible reasons. A click
   on the weekly chart opens the daily averages. */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CLIENT_ALERTS_MAX_DAYS,
  addDays,
  averageText,
  changedSentence,
  handleProblem,
  isWeekendDay,
  monthName,
  plural,
  shortDay,
  suggestedCheckAgain,
  suggestedWhy,
  usualText,
  weekdayOf,
} from '@theone/shared';
import type { ClientAlertHistoryItem, ClientAlertOutcome, ClientAlertRow, ClientAlertsResponse } from '@theone/shared';
import {
  addClientAlertDayOff,
  decideStoppedClient,
  getClientAlertDetail,
  getClientAlertSummary,
  getClientAlerts,
  handleClientAlert,
  removeClientAlertDayOff,
  reopenClientAlert,
  setClientAlertDays,
} from '../api/client';
import { AppShell } from '../components/AppShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PeopleMulti } from '../components/ui/PeopleMulti';
import { errText } from '../components/ui/Sheet';
import { useTabState } from '../hooks/useTabFilters';

const KEY = ['client-alerts'] as const;
type Tab = 'all' | 'none' | 'slow' | 'handled';
type Group = 'none' | 'slow' | 'handled' | 'ok';
type Seat = 'am' | 'tl' | 'atl';

const groupOf = (r: ClientAlertRow): Group =>
  r.alert?.status === 'handled' ? 'handled' : r.alert && r.kind !== 'ok' ? r.kind : 'ok';
const GROUPS: { id: Group; label: string }[] = [
  { id: 'none', label: 'No work orders' },
  { id: 'slow', label: 'Slow' },
  { id: 'handled', label: 'Handled' },
  { id: 'ok', label: 'No alert' },
];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SEATS: { id: Seat; label: string }[] = [
  { id: 'am', label: 'AM' },
  { id: 'tl', label: 'TL' },
  { id: 'atl', label: 'ATL' },
];
const outcomeText = (o: ClientAlertOutcome | null) => (o === 'negative' ? 'expect fewer' : 'expect more');

/** Every change answers with the whole page, counted again. */
function useSave<T>(fn: (v: T) => Promise<ClientAlertsResponse>, onDone?: (v: T) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (d, v) => {
      qc.setQueryData(KEY, d);
      void qc.invalidateQueries({ queryKey: ['client-alerts-count'] });
      void qc.invalidateQueries({ queryKey: ['client-alert'] });
      onDone?.(v);
    },
  });
}

export function ClientAlertsPage() {
  const q = useQuery({ queryKey: KEY, queryFn: getClientAlerts, retry: 0 });
  const [sp, setSp] = useSearchParams();
  const [tab, setTab] = useTabState<Tab>('client-alerts.tab', 'all');
  const [search, setSearch] = useTabState('client-alerts.search', '');
  const [people, setPeople] = useTabState<Record<Seat, string[]>>('client-alerts.people', { am: [], tl: [], atl: [] });
  const [open, setOpen] = useState<string | null>(null);
  const [chart, setChart] = useState<string | null>(null);
  const [panel, setPanel] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [said, setSaid] = useState<{ text: string; undo: { client_id: string; days: number | null }[] } | null>(null);
  const days = useSave(setClientAlertDays);
  const d = q.data;

  // A notification opens its own client.
  const wanted = sp.get('client');
  useEffect(() => {
    if (!wanted || !d) return;
    setTab('all');
    setSearch('');
    setPeople({ am: [], tl: [], atl: [] });
    setOpen(wanted);
    setSp((p) => { p.delete('client'); return p; }, { replace: true });
    setTimeout(() => document.getElementById(`ca-${wanted}`)?.scrollIntoView({ block: 'start' }), 50);
  }, [wanted, d, setSp, setTab, setSearch, setPeople]);

  const names = useMemo(() => {
    const of = (s: Seat) => [...new Set((d?.clients ?? []).map((c) => c[s]).filter((n): n is string => !!n))].sort((a, b) => a.localeCompare(b));
    return { am: of('am'), tl: of('tl'), atl: of('atl') };
  }, [d]);

  if (!d) {
    return (
      <AppShell active="Client Alerts">
        <div className="canvas-inner">
          <section className="card"><div className="empty-flat">{q.isError ? errText(q.error, 'Could not load the client alerts.') : 'Loading…'}</div></section>
        </div>
      </AppShell>
    );
  }

  const needle = search.trim().toLowerCase();
  const mine = d.clients.filter((c) => SEATS.every(({ id }) => people[id].length === 0 || people[id].includes(c[id] ?? '')) && c.client.toLowerCase().includes(needle));
  const count = (g: Group) => mine.filter((c) => groupOf(c) === g).length;
  const shown = mine.filter((c) => tab === 'all' || groupOf(c) === tab);
  const shownIds = shown.map((c) => c.client_id);
  const ticked = shownIds.filter((id) => selected.includes(id)).length;
  const filtered = needle !== '' || SEATS.some(({ id }) => people[id].length > 0);

  const saveDays = (items: { client_id: string; days: number | null }[], text: string) => {
    const undo = items.map((i) => ({ client_id: i.client_id, days: d.clients.find((c) => c.client_id === i.client_id)?.set_days ?? null }));
    days.mutate(items, { onSuccess: () => { setSaid({ text, undo }); setSelected([]); } });
  };

  return (
    <AppShell active="Client Alerts">
      <div className="canvas-inner ca">
        <p className="ca-sub">
          Seamless clients who stopped sending work orders, or are sending far fewer than usual. Counted through {shortDay(d.through)}; weekends and days off never count.
        </p>
        <div className="ca-bar">
          <div className="seg" role="group" aria-label="Show">
            {([['all', 'All', mine.length], ['none', 'No work orders', count('none')], ['slow', 'Slow', count('slow')], ['handled', 'Handled', count('handled')]] as [Tab, string, number][]).map(([id, label, n]) => (
              <button key={id} type="button" className={`seg-btn${tab === id ? ' is-on' : ''}`} aria-pressed={tab === id} onClick={() => setTab(id)}>
                {label} <b>{n}</b>
              </button>
            ))}
          </div>
          <input className="fld ca-search" type="search" placeholder="Search client" aria-label="Search client" value={search} onChange={(e) => setSearch(e.target.value)} />
          {SEATS.map(({ id, label }) => (
            <PeopleMulti key={id} className="fld ca-who" label={label} value={people[id]} options={names[id]} emptyText={`All ${label}s`} onChange={(v) => setPeople({ ...people, [id]: v })} />
          ))}
          {filtered && <button type="button" className="ca-link" onClick={() => { setSearch(''); setPeople({ am: [], tl: [], atl: [] }); }}>Clear filters</button>}
          <button type="button" className="btn ca-right" aria-expanded={panel} onClick={() => setPanel(!panel)}>
            Days off and stopped clients{d.stopped.length > 0 ? ` (${d.stopped.length} to decide)` : ''}
          </button>
        </div>
        {panel && <DaysOffAndStopped d={d} />}

        <section className="card ca-list">
          <div className="ca-row ca-head">
            <span className="ca-name">
              {d.can.days && (
                <input type="checkbox" aria-label="Select all clients shown" checked={ticked > 0 && ticked === shownIds.length}
                  ref={(el) => { if (el) el.indeterminate = ticked > 0 && ticked < shownIds.length; }}
                  onChange={(e) => setSelected(e.target.checked ? [...new Set([...selected, ...shownIds])] : selected.filter((id) => !shownIds.includes(id)))} />
              )}
              Client
            </span>
            <span>What changed</span>
            <span>Work orders per week <small>Click a chart for daily averages</small></span>
            <span>Lately, and usual</span>
            <span>Turn red after</span>
            <span />
          </div>
          {shown.length === 0 && (
            <div className="empty-flat">
              {filtered ? 'No clients here with these filters.' : tab === 'handled' ? 'Nothing handled yet.' : tab === 'all' ? 'No client you can see has sent a work order lately.' : 'No clients here. All good.'}
            </div>
          )}
          {GROUPS.map(({ id, label }) => {
            const rows = shown.filter((c) => groupOf(c) === id);
            return rows.length === 0 ? null : (
              <div key={id}>
                <div className={`ca-group is-${id}`}>{label} <span>{rows.length}</span></div>
                {rows.map((r) => (
                  <Row key={r.client_id} r={r} d={d} group={id} open={open === r.client_id} chart={chart === r.client_id}
                    ticked={selected.includes(r.client_id)} saving={days.isPending}
                    onTick={(on) => setSelected(on ? [...selected, r.client_id] : selected.filter((x) => x !== r.client_id))}
                    onOpen={() => setOpen(open === r.client_id ? null : r.client_id)}
                    onChart={() => setChart(chart === r.client_id ? null : r.client_id)}
                    onDays={(n) => saveDays([{ client_id: r.client_id, days: n }], n === null ? `${r.client} is back to the suggested days.` : `${r.client} now turns red after ${plural(n, 'day')}.`)} />
                ))}
              </div>
            );
          })}
        </section>

        {(selected.length > 0 || said || days.isError) && (
          <BulkBar
            n={selected.length}
            hidden={selected.filter((id) => !shownIds.includes(id)).length}
            said={said?.text ?? null}
            error={days.isError ? errText(days.error, 'The days could not be saved.') : null}
            busy={days.isPending}
            onApply={(n) => saveDays(selected.map((client_id) => ({ client_id, days: n })), n === null
              ? `${plural(selected.length, 'client')} back to the suggested days.`
              : `${plural(selected.length, 'client')} now ${selected.length === 1 ? 'turns' : 'turn'} red after ${plural(n, 'day')}.`)}
            onUndo={() => days.mutate(said!.undo, { onSuccess: () => setSaid(null) })}
            onClear={() => { setSelected([]); setSaid(null); days.reset(); }}
          />
        )}
      </div>
    </AppShell>
  );
}

// ── A row ────────────────────────────────────────────────────────────────────

function Row({ r, d, group, open, chart, ticked, saving, onTick, onOpen, onChart, onDays }: {
  r: ClientAlertRow; d: ClientAlertsResponse; group: Group; open: boolean; chart: boolean; ticked: boolean; saving: boolean;
  onTick: (on: boolean) => void; onOpen: () => void; onChart: () => void; onDays: (n: number | null) => void;
}) {
  const s = changedSentence(r);
  const most = Math.max(1, ...r.weeks.map((w) => w.total));
  const limit = r.limit;
  return (
    <div className={`ca-item is-${group}`} id={`ca-${r.client_id}`}>
      <div className="ca-row">
        <div className="ca-name">
          {d.can.days && <input type="checkbox" aria-label={`Select ${r.client}`} checked={ticked} onChange={(e) => onTick(e.target.checked)} />}
          <button type="button" className="ca-open" aria-expanded={open} onClick={onOpen}>{r.client}</button>
        </div>
        <div className="ca-what">
          <div>{s.strong && <b>{s.strong}</b>} {s.rest}</div>
          <small>
            {group === 'handled' && r.alert ? `Handled, ${outcomeText(r.alert.outcome)}. Check again ${shortDay(r.alert.check_again_on!)}` : r.rhythm ? `Usually sends ${r.rhythm.charAt(0).toLowerCase()}${r.rhythm.slice(1)}` : null}
            {r.is_new && 'New client, still learning their pattern'}
          </small>
          {r.busier && <span className="ca-tag">Busier than usual</span>}
        </div>
        <button type="button" className="ca-chart" aria-expanded={chart} onClick={onChart}
          aria-label={`${r.client}, work orders per week, oldest first: ${r.weeks.map((w) => w.total).join(', ')}. Show daily averages`}>
          {r.weeks.map((w, i) => (
            <span key={w.from} title={`${shortDay(w.from)} to ${shortDay(w.days[6].day)}: ${plural(w.total, 'work order')}`}>
              <em className={w.total ? '' : 'is-zero'}>{w.total}<i className={i === r.weeks.length - 1 ? 'is-now' : ''} style={{ height: `${(w.total / most) * 34}px` }} /></em>
              {Number(w.from.slice(5, 7))}/{Number(w.from.slice(8))}
            </span>
          ))}
        </button>
        <div className="ca-lately">
          {r.is_new ? <small>Too new to know their usual</small> : r.rare ? <><b>{r.lately.got}</b><small>in the last {r.lately.days} working days. They rarely send</small></> : (
            <><div><b>{r.lately.got}</b>, usually {usualText(r.lately.usual)}</div><small>last {r.lately.days} working days</small></>
          )}
        </div>
        <div>
          <div className="ca-step">
            {d.can.days && <button type="button" aria-label={`Fewer days for ${r.client}`} disabled={saving || limit === null || limit <= 1} onClick={() => onDays(limit! - 1)}>−</button>}
            <b>{limit ?? '–'}</b>
            {d.can.days && <button type="button" aria-label={`More days for ${r.client}`} disabled={saving || (limit ?? 0) >= CLIENT_ALERTS_MAX_DAYS} onClick={() => onDays(limit === null ? 5 : limit + 1)}>+</button>}
            <small>days</small>
          </div>
          {r.set_days !== null && r.set_days !== r.suggested?.days && d.can.days
            ? <button type="button" className="ca-link is-small" disabled={saving} onClick={() => onDays(null)}>{r.suggested ? `Suggested ${r.suggested.days}` : 'Clear'}</button>
            : <small className="ca-dim">{limit === null ? 'Not set' : r.set_days === null || r.set_days === r.suggested?.days ? 'Suggested' : 'Set by hand'}</small>}
        </div>
        <div className="ca-act">
          {(group === 'none' || group === 'slow') && d.can.handle && !open && <button type="button" className="btn btn-primary" onClick={onOpen}>Handle</button>}
        </div>
      </div>
      {chart && <Averages r={r} />}
      {open && <Opened key={`${r.alert?.id}-${r.alert?.status}`} r={r} d={d} />}
    </div>
  );
}

function Averages({ r }: { r: ClientAlertRow }) {
  const order = [1, 2, 3, 4, 5, 6, 0];
  const busiest = Math.max(1, ...r.weeks.flatMap((w) => w.days.map((x) => x.n)));
  return (
    <div className="ca-av">
      <div className="ca-scroll">
        <table>
          <thead><tr><th>Week</th>{order.map((w) => <th key={w} className={w % 6 === 0 ? 'is-we' : ''}>{WEEKDAYS[w]}</th>)}<th>Total</th></tr></thead>
          <tbody>
            {r.weeks.map((w) => (
              <tr key={w.from}>
                <th>{shortDay(w.from)} to {shortDay(w.days[6].day)}</th>
                {order.map((dow) => {
                  const x = w.days.find((y) => weekdayOf(y.day) === dow)!;
                  const look = x.n > 0 ? 'is-got' : x.off ? 'is-off' : 'is-zero';
                  // Received = blue, darker the closer to this client's busiest day.
                  const shade = x.n > 0 ? { '--shade': `${Math.round(16 + (x.n / busiest) * 30)}%` } as CSSProperties : undefined;
                  return <td key={dow} className={`${look}${dow % 6 === 0 ? ' is-we' : ''}`} style={shade} title={`${shortDay(x.day)}: ${plural(x.n, 'work order')}${x.off ? ', day off' : ''}`}>{x.off && x.n === 0 ? <small>off</small> : x.n}</td>;
                })}
                <td className={w.total ? '' : 'is-zero'}><b>{w.total}</b></td>
              </tr>
            ))}
            {!r.is_new && (
              <tr className="is-usual"><th>Usual</th>{order.map((dow, i) => <td key={dow} className={dow % 6 === 0 ? 'is-we' : ''}>{averageText(r.avg_by_day[i])}</td>)}<td>{averageText(r.avg_week)}</td></tr>
            )}
          </tbody>
        </table>
        <p className="ca-key"><i className="is-got" /> Work orders received, darker means more <i className="is-off" /> Day off</p>
      </div>
      <div>
        <h3>On average</h3>
        {r.is_new ? <p>Too new to know their usual.</p> : (
          <>
            <ul className="ca-facts">
              <li><span>A week</span><b>{averageText(r.avg_week)}</b></li>
              <li><span>A weekday</span><b>{averageText(r.avg_weekday)}</b></li>
              <li><span>A weekend day</span><b>{averageText(r.avg_weekend_day)}</b></li>
            </ul>
            <p className="ca-hint">Usual leaves out days off and the last 5 working days, so a quiet week does not lower it.</p>
          </>
        )}
      </div>
    </div>
  );
}

// ── The open row ─────────────────────────────────────────────────────────────

function Opened({ r, d }: { r: ClientAlertRow; d: ClientAlertsResponse }) {
  const [numbers, setNumbers] = useState(false);
  const [ending, setEnding] = useState(false);
  const detail = useQuery({ queryKey: ['client-alert', r.client_id], queryFn: () => getClientAlertDetail(r.client_id), retry: 0 });
  const summary = useQuery({ queryKey: ['client-alert', r.client_id, 'summary'], queryFn: () => getClientAlertSummary(r.client_id), retry: 0 });
  const reopen = useSave(() => reopenClientAlert(r.client_id));
  const end = useSave(() => decideStoppedClient(r.client_id, false));
  const history = (detail.data?.history ?? []).filter((h) => h.id !== r.alert?.id || h.status !== 'open');
  const now = r.alert?.status === 'handled' ? history.find((h) => h.id === r.alert!.id) : undefined;
  return (
    <>
      <div className="ca-two">
        <div>
          <p>AM <b>{r.am ?? 'not set'}</b>, TL <b>{r.tl ?? 'not set'}</b>, ATL <b>{r.atl ?? 'not set'}</b></p>
          <h3>{summary.data?.source === 'facts' ? 'Summary' : 'AI summary'}</h3>
          <p aria-live="polite">{summary.data?.text ?? (summary.isError ? errText(summary.error, 'The summary could not be loaded.') : 'Writing the summary…')}</p>
          <h3>{r.suggested ? `Why we suggest ${plural(r.suggested.days, 'day')}` : 'No suggested days yet'}</h3>
          <p>{suggestedWhy(r.suggested)}</p>
        </div>
        <div>
          {r.alert?.status === 'handled' ? (
            <>
              <h3>Handled</h3>
              {now && <p>{now.note}</p>}
              <p>
                {r.alert.outcome === 'positive' ? 'Positive, expect more.' : 'Negative, expect fewer.'} Check again {shortDay(r.alert.check_again_on!)}: if they are still quiet or slow that day, the alert comes back.
              </p>
              {d.can.handle && <button type="button" className="btn" disabled={reopen.isPending} onClick={() => reopen.mutate(undefined)}>Reopen</button>}
              {reopen.isError && <p className="ca-err" role="alert">{errText(reopen.error, 'It could not be reopened.')}</p>}
            </>
          ) : r.alert && r.kind !== 'ok' ? (
            d.can.handle ? <HandleForm r={r} d={d} /> : <p>You can read this alert. Someone who can edit Client Alerts marks it handled.</p>
          ) : (
            <><h3>Nothing to handle</h3><p>{r.is_new ? 'This client is new, so there is no usual to compare with yet.' : 'This client is sending as expected.'}</p></>
          )}
          {history.length > 0 && (
            <>
              <h3>History</h3>
              <ul className="ca-log">{history.map((h) => <HistoryLine key={h.id} h={h} />)}</ul>
            </>
          )}
          {d.can.stopped && r.kind === 'none' && r.alert && (
            <button type="button" className="ca-link is-small" onClick={() => setEnding(true)}>No longer a client</button>
          )}
          {ending && (
            <ConfirmDialog
              title={`${r.client} is no longer a client?`}
              confirmLabel="No longer a client"
              onConfirm={() => end.mutate(undefined)}
              onCancel={() => setEnding(false)}
              busy={end.isPending}
              message="They leave this page."
              note={end.isError ? errText(end.error, 'It could not be saved.') : 'If they send a work order again, they come back by themselves.'}
              noteTone={end.isError ? 'danger' : 'info'}
            />
          )}
        </div>
      </div>
      <div className="ca-more">
        <button type="button" className="ca-link" aria-expanded={numbers} onClick={() => setNumbers(!numbers)}>
          {numbers ? 'Hide the numbers' : 'Show the numbers: pattern, AFMs and locations, possible reasons'}
        </button>
      </div>
      {numbers && <Numbers r={r} d={d} detail={detail} />}
    </>
  );
}

function HistoryLine({ h }: { h: ClientAlertHistoryItem }) {
  const what = h.kind === 'none' ? 'No work orders' : 'Slow';
  return (
    <li>
      <b>{what}, {shortDay(h.opened_on)}{h.closed_on && h.closed_on !== h.opened_on ? ` to ${shortDay(h.closed_on)}` : ''}</b>
      {h.outcome ? (
        <>
          <br />{h.outcome === 'positive' ? 'Positive' : 'Negative'}{h.spoke_to ? `, spoke to ${h.spoke_to}` : ''}{h.handled_by ? `. By ${h.handled_by}` : ''}{h.handled_on ? `, ${shortDay(h.handled_on)}` : ''}
          <br />{h.note}
        </>
      ) : <><br />Cleared without being handled</>}
    </li>
  );
}

function HandleForm({ r, d }: { r: ClientAlertRow; d: ClientAlertsResponse }) {
  const [outcome, setOutcome] = useState<ClientAlertOutcome | null>(null);
  const [spoke, setSpoke] = useState('');
  const [note, setNote] = useState('');
  const [check, setCheck] = useState('');
  const own = useRef(false); // the day was picked by hand
  const [problem, setProblem] = useState<string | null>(null);
  const save = useSave(() => handleClientAlert(r.client_id, { outcome: outcome!, spoke_to: spoke, note, check_again_on: check }));
  const pick = (o: ClientAlertOutcome) => {
    setOutcome(o);
    if (!own.current) setCheck(suggestedCheckAgain(o, d.today, new Set(d.days_off.map((x) => x.day))));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const p = outcome === null ? 'Choose Positive or Negative' : handleProblem({ note, check_again_on: check }, d.today);
    setProblem(p);
    if (!p) save.mutate(undefined);
  };
  return (
    <form className="ca-form" onSubmit={submit} noValidate>
      <h3>Mark as handled</h3>
      <div className="ca-pick" role="group" aria-label="What did you hear?">
        <button type="button" aria-pressed={outcome === 'positive'} onClick={() => pick('positive')}><b>Positive</b><small>Expect more</small></button>
        <button type="button" aria-pressed={outcome === 'negative'} onClick={() => pick('negative')}><b>Negative</b><small>Expect fewer</small></button>
      </div>
      <label>Who did you speak to?<input className="fld" value={spoke} maxLength={200} onChange={(e) => setSpoke(e.target.value)} /></label>
      <label>What did they say?<textarea className="fld" rows={3} value={note} maxLength={4000} onChange={(e) => setNote(e.target.value)} /></label>
      <label>Check again on<input className="fld" type="date" value={check} min={d.today} onChange={(e) => { own.current = true; setCheck(e.target.value); }} /></label>
      {(problem || save.isError) && <p className="ca-err" role="alert">{problem ?? errText(save.error, 'It could not be saved.')}</p>}
      <button className="btn btn-primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Mark as handled'}</button>
    </form>
  );
}

// ── Show the numbers ─────────────────────────────────────────────────────────

function Numbers({ r, d, detail }: { r: ClientAlertRow; d: ClientAlertsResponse; detail: { data?: Awaited<ReturnType<typeof getClientAlertDetail>>; isError: boolean; error: unknown } }) {
  const start = Math.max(0, r.months.findIndex((m) => m.n > 0));
  const months = r.months.slice(start);
  const most = Math.max(1, ...months.map((m) => m.n));
  const week = r.weeks[r.weeks.length - 1].days;
  const usual = (day: string) => r.avg_by_day[(weekdayOf(day) + 6) % 7];
  const top = Math.max(1, ...week.map((x) => Math.max(x.n, usual(x.day))));
  const x = detail.data;
  const pct = x && x.recent_total > 0 ? Math.round((x.recent_with_afm / x.recent_total) * 100) : 0;
  return (
    <>
      <div className="ca-nums">
        <div>
          <h3>Work orders per month</h3>
          <div className="ca-bars">
            {months.map((m, i) => (
              <div key={m.month}><b>{m.n}</b><i className={i === months.length - 1 ? 'is-now' : ''} style={{ height: `${(m.n / most) * 76}px` }} /><span>{monthName(m.month).slice(0, 3)}</span></div>
            ))}
          </div>
          <p className="ca-hint">{monthName(d.today)} is not over yet, so its bar is still growing.</p>
        </div>
        <div>
          <h3>Last 7 days against usual</h3>
          {r.is_new ? <p>Too new to know their usual week.</p> : (
            <>
              <div className="ca-bars">
                {week.map((w) => (
                  <div key={w.day}>
                    <em><i style={{ height: `${(usual(w.day) / top) * 76}px` }} /><i className="is-now" style={{ height: `${(w.n / top) * 76}px` }} /></em>
                    <b>{w.n}</b><span>{averageText(usual(w.day))}</span><span>{WEEKDAYS[weekdayOf(w.day)]}{w.off && !isWeekendDay(w.day) ? ' off' : ''}</span>
                  </div>
                ))}
              </div>
              <p className="ca-hint">Blue bar and first number: what they sent. Light bar and second number: usual for that day of the week.</p>
            </>
          )}
        </div>
        <div>
          <h3>How often they send</h3>
          <ul className="ca-facts">
            {r.rhythm && <li><span>Rhythm</span><b>{r.rhythm}</b></li>}
            <li><span>Last work order</span><b>{r.last_day ? shortDay(r.last_day) : 'None'}</b></li>
            <li><span>Without a work order now</span><b className={r.quiet > r.longest_gap ? 'is-bad' : ''}>{plural(r.quiet, 'working day')}</b></li>
            <li><span>Longest gap before this</span><b>{plural(r.longest_gap, 'working day')}</b></li>
          </ul>
          <p className="ca-hint">Slow means under half of usual, on fewer days than usual, over the last 5 working days (10 or 20 for clients who send less).</p>
        </div>
      </div>
      <div className="ca-nums is-two">
        <div>
          <h3>AFMs and locations</h3>
          {!x ? <p>{detail.isError ? errText(detail.error, 'This could not be loaded.') : 'Loading…'}</p> : x.afms.length === 0 ? <p>No work orders in the last 30 days.</p> : (
            <>
              <div className="ca-lf is-head"><span>AFM, then location</span><b>Last 30 days</b><b>Last 5 working days</b></div>
              {x.afms.map((a) => (
                <details key={a.afm ?? ''}>
                  <summary className="ca-lf"><span>{a.afm ?? 'AFM not filled in'}</span><b>{a.recent}</b><b className={a.last5 === 0 ? 'is-bad' : ''}>{a.last5}</b></summary>
                  {a.locations.map((l) => <div key={l.name} className="ca-lf is-place"><span>{l.name}</span><b>{l.recent}</b><b>{l.last5}</b></div>)}
                </details>
              ))}
              <p className="ca-hint">The AFM is filled in on {x.recent_with_afm} of {x.recent_total} work orders ({pct}%).</p>
            </>
          )}
        </div>
        <div>
          <h3>Possible reasons</h3>
          {!x ? <p>{detail.isError ? '' : 'Loading…'}</p> : (
            <>
              <ul className="ca-facts">
                <li><span>Late quotes</span><b>{x.reasons.late_quotes}</b></li>
                <li><span>Escalated work orders</span><b>{x.reasons.escalations}</b></li>
                <li><span>Sign-offs rated 3 stars or less</span><b>{x.reasons.ratings === 0 ? 'No ratings yet' : `${x.reasons.low_ratings} of ${x.reasons.ratings}`}</b></li>
                {x.reasons.arrives_by && (
                  <li><span>How their work orders arrive</span><b>{x.reasons.arrives_by}{x.reasons.arrives_by_last ? `, last one from any client ${shortDay(x.reasons.arrives_by_last)}` : ''}</b></li>
                )}
              </ul>
              <p className="ca-hint">Counted over the last 30 days. These are things to check, not proof of why they stopped.</p>
            </>
          )}
        </div>
      </div>
    </>
  );
}

// ── Days off, stopped clients, bulk edit ─────────────────────────────────────

function DaysOffAndStopped({ d }: { d: ClientAlertsResponse }) {
  const [day, setDay] = useState('');
  const [name, setName] = useState('');
  const add = useSave(() => addClientAlertDayOff(day, name), () => { setDay(''); setName(''); });
  const remove = useSave(removeClientAlertDayOff);
  const decide = useSave((v: { id: string; still: boolean }) => decideStoppedClient(v.id, v.still));
  // The holidays that matter now: the 9 weeks on the page and the next 3 months.
  const from = d.clients[0]?.weeks[0].from ?? d.today;
  const until = addDays(d.today, 92);
  const listed = d.days_off.filter((x) => (x.day >= from && x.day <= until) || !x.holiday);
  const problem = add.error ?? remove.error;
  return (
    <section className="card ca-panel">
      <div>
        <h3>Days off</h3>
        <p className="ca-hint">These days never count as days without work orders. Holidays come from Admin › Settings.</p>
        <div className="ca-chips">
          {listed.map((x) => (
            <span key={x.day}>
              {shortDay(x.day)}, {x.name}
              {!x.holiday && d.can.days_off && <button type="button" aria-label={`Remove ${shortDay(x.day)}`} disabled={remove.isPending} onClick={() => remove.mutate(x.day)}>×</button>}
            </span>
          ))}
        </div>
        {d.can.days_off && (
          <form className="ca-bar" onSubmit={(e) => { e.preventDefault(); if (day) add.mutate(undefined); }}>
            <input className="fld" type="date" aria-label="Day off" value={day} onChange={(e) => setDay(e.target.value)} />
            <input className="fld" aria-label="What it is" placeholder="What it is" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
            <button className="btn" disabled={!day || add.isPending}>Add day off</button>
          </form>
        )}
        {problem && <p className="ca-err" role="alert">{errText(problem, 'It could not be saved.')}</p>}
      </div>
      <div>
        <h3>Stopped before this page existed</h3>
        <p className="ca-hint">No alert until you decide whether they are still clients.</p>
        {d.stopped.length === 0 && <p>All decided.</p>}
        {d.stopped.map((c) => (
          <div key={c.client_id} className="ca-hold">
            <span><b>{c.client}</b><small>Last one {shortDay(c.last_day)}. Busiest month: {c.peak.n} in {monthName(c.peak.month)}.</small></span>
            {d.can.stopped && (
              <span className="ca-hold-b">
                <button type="button" className="btn" disabled={decide.isPending} onClick={() => decide.mutate({ id: c.client_id, still: true })}>Still a client</button>
                <button type="button" className="btn" disabled={decide.isPending} onClick={() => decide.mutate({ id: c.client_id, still: false })}>No longer a client</button>
              </span>
            )}
          </div>
        ))}
        {d.ended.length > 0 && <h3>No longer clients</h3>}
        {d.ended.map((c) => (
          <div key={c.client_id} className="ca-hold">
            <span>{c.client}</span>
            {d.can.stopped && <button type="button" className="ca-link" disabled={decide.isPending} onClick={() => decide.mutate({ id: c.client_id, still: true })}>Bring back</button>}
          </div>
        ))}
        {decide.isError && <p className="ca-err" role="alert">{errText(decide.error, 'It could not be saved.')}</p>}
      </div>
    </section>
  );
}

function BulkBar({ n, hidden, said, error, busy, onApply, onUndo, onClear }: {
  n: number; hidden: number; said: string | null; error: string | null; busy: boolean;
  onApply: (days: number | null) => void; onUndo: () => void; onClear: () => void;
}) {
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const apply = (e: FormEvent) => {
    e.preventDefault();
    const v = Number(value);
    if (!Number.isInteger(v) || v < 1 || v > CLIENT_ALERTS_MAX_DAYS) return setProblem(`Type a whole number from 1 to ${CLIENT_ALERTS_MAX_DAYS}`);
    setProblem(null);
    onApply(v);
  };
  return (
    <div className="ca-bulk">
      {n > 0 ? (
        <>
          <b>{plural(n, 'client')} selected{hidden > 0 ? ` (${hidden} not shown)` : ''}</b>
          <form onSubmit={apply} noValidate>
            <label htmlFor="ca-bulk-days">Turn red after</label>
            <input id="ca-bulk-days" className="fld" type="number" min={1} max={CLIENT_ALERTS_MAX_DAYS} value={value} onChange={(e) => setValue(e.target.value)} />
            <span>days</span>
            <button className="btn btn-primary" disabled={busy}>Apply</button>
          </form>
          <button type="button" className="btn" disabled={busy} onClick={() => onApply(null)}>Use suggested days</button>
          <button type="button" className="btn" onClick={onClear}>Clear selection</button>
        </>
      ) : (
        <>
          {said && <span role="status">{said}</span>}
          {said && <button type="button" className="btn" disabled={busy} onClick={onUndo}>Undo</button>}
          <button type="button" className="btn" onClick={onClear}>Close</button>
        </>
      )}
      {(problem || error) && <p className="ca-err" role="alert">{problem ?? error}</p>}
    </div>
  );
}
