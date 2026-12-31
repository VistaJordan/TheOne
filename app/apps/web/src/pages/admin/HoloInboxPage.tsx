// Innovation Inbox (0261), a tab of the top bar for the team: what people sent with Komobi. The Innovation
// Team replies, sets the status, the owner and the type, and merges two that
// ask for the same thing; a super admin without the tick only reads.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  HOLO_KINDS,
  HOLO_KIND_LABEL,
  HOLO_NOTIFY_EVENTS,
  HOLO_SAID,
  HOLO_STATUSES,
  HOLO_STATUS_LABEL,
  HOLO_SURE_LABEL,
  HOLO_TABS,
  easternDay,
  holoAnswerLines,
  holoClock,
  holoDueText,
  holoFinished,
  holoInTab,
  holoShownToText,
  holoStatusNeedsReason,
} from '@theone/shared';
import type { HoloEvent, HoloInbox, HoloKind, HoloNotifyEvent, HoloSettings, HoloShownTo, HoloStatus, HoloTab, HoloTicket, HoloTicketDetail, HoloTicketPatch } from '@theone/shared';
import {
  HOLO_EXPORT_URL,
  getHoloInbox,
  getHoloSettings,
  getHoloShownTo,
  getHoloTicket,
  holoPictureUrl,
  mergeHolo,
  patchHolo,
  replyHolo,
  saveHoloSettings,
  setHoloShownTo,
  testHoloTeams,
} from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { AppShell } from '../../components/AppShell';
import { Icon } from '../../components/Icon';
import { HoloFace } from '../../components/holo/HoloFace';
import { HoloStatusChip } from '../../components/holo/HoloHost';
import { SearchSelect } from '../../components/ui/SearchSelect';
import { F, Sheet, errText, stampText } from '../../components/ui/Sheet';

const KindChip = ({ kind }: { kind: HoloKind }) => <span className={`holo-chip is-${kind}`}>{HOLO_KIND_LABEL[kind]}</span>;
const moodOf = (k: HoloKind) => (k === 'bug' ? 'bug' : k === 'talk' ? 'listen' : k === 'unsure' ? 'think' : 'hi');

export function HoloInboxPage() {
  const { actingAs } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = (HOLO_TABS.find((t) => t.id === params.get('tab'))?.id ?? 'all') as HoloTab;
  const picked = params.get('t');
  const [find, setFind] = useState('');
  const [settings, setSettings] = useState(false);
  const [shown, setShown] = useState(false);
  const q = useQuery({ queryKey: ['holo', 'inbox', actingAs?.id], queryFn: getHoloInbox, retry: 0 });
  const go = (patch: Record<string, string | null>) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v);
      else next.delete(k);
      return next;
    }, { replace: true });

  // The open request pins under the band above it, whose height changes when its buttons wrap.
  const topRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = topRef.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    const ro = new ResizeObserver(() => host.style.setProperty('--hin-top-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, [q.isError]);

  if (q.isError) {
    return (
      <AppShell active="Innovation Inbox">
        <div className="wo-state">
          <Icon name="lock" size={22} />
          <b>The Innovation Inbox did not open</b>
          <span>{errText(q.error, 'Please try again.')}</span>
        </div>
      </AppShell>
    );
  }
  const box = q.data;
  const all = box?.tickets ?? [];
  const text = find.trim().toLowerCase();
  const rows = all.filter(
    (t) => holoInTab(tab, t) && (!text || [t.ref, t.title, t.reporter.name, t.wo_number, t.owner?.name].some((x) => x?.toLowerCase().includes(text))),
  );
  return (
    <AppShell active="Innovation Inbox">
      <div className="hin-top" ref={topRef}>
        <div className="hin-head">
          <h1>Innovation Inbox</h1>
          {box && actingAs?.is_super_admin && (
            <button type="button" className="btn" onClick={() => setShown(true)}><Icon name="user-plus" size={14} />Who sees Komobi<span className="faint">{holoShownToText(box)}</span></button>
          )}
          <a className="btn" href={HOLO_EXPORT_URL}><Icon name="export" size={14} />Export CSV</a>
          {box?.access === 'work' && (
            <button type="button" className="btn" onClick={() => setSettings(true)}><Icon name="bell" size={14} />Notifications</button>
          )}
        </div>
        <div className="hin-tabs">
          <div className="seg" role="tablist" aria-label="Requests">
            {HOLO_TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`seg-btn${tab === t.id ? ' is-on' : ''}`} onClick={() => go({ tab: t.id === 'all' ? null : t.id })}>
                {t.label}
                <span className="mt-count">{all.filter((x) => holoInTab(t.id, x)).length}</span>
              </button>
            ))}
          </div>
          <input className="fld" type="search" placeholder="Search requests" aria-label="Search requests" value={find} onChange={(e) => setFind(e.target.value)} />
        </div>
      </div>
      {box?.access === 'read' && (
        <p className="callout" role="note"><Icon name="info" size={14} /><span>You can read these requests. Only the Innovation Team replies to them or changes them; a super admin adds people to it in <Link to="/admin/users">Users</Link>.</span></p>
      )}
      {box?.teams_error && (
        <p className="callout callout-lock" role="alert"><Icon name="alert" size={14} /><span>The last message to the Teams group did not go through ({box.teams_error}). OBI notifications were still sent.</span></p>
      )}
      <div className={`hin-grid${picked ? '' : ' is-list'}`}>
        <div className="table-wrap">
          <table className="ct hin-table">
            <thead><tr><th>Request</th><th>From</th><th>Type</th><th>What Komobi said</th><th>Status</th><th>Clock</th><th>Owner</th></tr></thead>
            <tbody>
              {q.isLoading && <tr className="ct-empty"><td colSpan={7}>Loading requests…</td></tr>}
              {rows.map((t) => (
                <tr key={t.id} className={t.id === picked ? 'is-on' : undefined} onClick={() => go({ t: t.id })}>
                  <td>
                    <button type="button" className="hin-open" aria-current={t.id === picked || undefined}>{t.title}</button>
                    <small>{t.ref}{t.asked > 1 ? ` · ${t.asked} people` : ''}</small>
                  </td>
                  <td>{t.reporter.name}{t.wo_number && <small>{t.wo_number}</small>}</td>
                  <td><KindChip kind={t.kind} />{t.blocking && !holoFinished(t.status) && <small>Stops their work</small>}</td>
                  <td>{t.said ? HOLO_SAID[t.said].label : <span className="faint">{t.kind === 'bug' || t.kind === 'feature' ? 'Not checked' : 'No check needed'}</span>}</td>
                  <td><HoloStatusChip r={t} />{t.talk_at && <small>Wants to talk</small>}</td>
                  <td><Clock t={t} /></td>
                  <td>{t.owner?.name ?? <span className="faint">No owner</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {box && rows.length === 0 && (
            <div className="hin-empty">
              <HoloFace mood="happy" size={84} />
              {text ? 'No request matches your search.' : all.length === 0 ? 'Nobody has sent anything yet.' : 'Nothing here.'}
            </div>
          )}
        </div>
        {box && picked && <TicketPanel key={picked} id={picked} box={box} onClose={() => go({ t: null })} onOpen={(id) => go({ t: id })} />}
      </div>
      {settings && <SettingsSheet onClose={() => setSettings(false)} />}
      {shown && <ShownToSheet onClose={() => setShown(false)} />}
    </AppShell>
  );
}

function Clock({ t }: { t: HoloTicket }) {
  const c = holoClock(t);
  if (c === 'none' || !t.due_at) return <span className="faint">{stampText(t.finished_at ?? t.created_at)}</span>;
  if (c === 'ok') return <>By {holoDueText(t.due_at)}</>;
  return <><span className={`holo-chip is-${c === 'late' ? 'late' : 'new'}`}>{c === 'late' ? 'Late' : 'Less than 12 hours'}</span><small>By {holoDueText(t.due_at)}</small></>;
}

/** Super admins: Komobi for the team, for a few people trying it, or for all. */
function ShownToSheet({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: ['holo', 'shown-to'], queryFn: getHoloShownTo, retry: 0, gcTime: 0 });
  if (!q.data) {
    return (
      <Sheet title="Who sees Komobi" icon="user-plus" onClose={onClose} problem={q.isError ? errText(q.error, 'The list could not be loaded.') : null} footer={<button type="button" className="btn" onClick={onClose}>Close</button>}>
        {q.isLoading && <p>Loading…</p>}
      </Sheet>
    );
  }
  return <ShownToForm s={q.data} onClose={onClose} />;
}

function ShownToForm({ s, onClose }: { s: HoloShownTo; onClose: () => void }) {
  const qc = useQueryClient();
  const [everyone, setEveryone] = useState(s.everyone);
  const [on, setOn] = useState(() => new Set(s.trial));
  const [find, setFind] = useState('');
  const save = useMutation({
    mutationFn: () => setHoloShownTo({ everyone, trial: [...on] }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['holo'] });
      onClose();
    },
  });
  const text = find.trim().toLowerCase();
  // The ones picked when it opened come first; ticking never moves a row.
  const rows = [...s.people].sort((a, b) => Number(s.trial.includes(b.id)) - Number(s.trial.includes(a.id)))
    .filter((p) => !text || p.name.toLowerCase().includes(text) || p.role?.toLowerCase().includes(text));
  const picked = s.people.filter((p) => on.has(p.id));
  const toggle = (id: string) => setOn((was) => {
    const next = new Set(was);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return (
    <Sheet
      title="Who sees Komobi"
      icon="user-plus"
      onClose={onClose}
      problem={save.isError ? errText(save.error, 'It could not be saved.') : null}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>Save</button>
        </>
      }
    >
      <p className="hint">The Innovation Team always sees it: {s.team.join(', ') || 'nobody yet'}.</p>
      <label className="sw sm">
        <input type="checkbox" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} />
        <span className="sw-track" aria-hidden="true" />
        <span>Show Komobi to everyone</span>
      </label>
      {!everyone && (
        <>
          <F label="People trying it" wide hint="They see Komobi on every page and can send requests. They do not see this inbox.">
            <input className="fld" type="search" placeholder="Search a name or a role" value={find} onChange={(e) => setFind(e.target.value)} />
          </F>
          <div className="dash-share-list hin-people">
            {rows.map((p) => (
              <label key={p.id}>
                <input type="checkbox" checked={on.has(p.id)} onChange={() => toggle(p.id)} />
                <span title={p.name}>{p.name}</span>
                {p.role && <small>{p.role}</small>}
              </label>
            ))}
            {rows.length === 0 && <p className="hint">Nobody matches your search.</p>}
          </div>
          <p className="hint" aria-live="polite">{picked.length === 0 ? 'Nobody picked: only the team sees Komobi.' : `Picked: ${picked.map((p) => p.name).join(', ')}.`}</p>
        </>
      )}
    </Sheet>
  );
}

function eventText(e: HoloEvent): string {
  const d = e.detail;
  switch (e.kind) {
    case 'sent': return `${e.author} sent it`;
    case 'reply': return d.due_at ? `${e.author} replied, new date ${holoDueText(d.due_at)}` : `${e.author} replied`;
    case 'status': return `${e.author} marked it ${d.status ? HOLO_STATUS_LABEL[d.status].toLowerCase() : 'changed'}`;
    case 'owner': return d.owner ? `${e.author} made ${d.owner} the owner` : `${e.author} removed the owner`;
    case 'type': return `${e.author} changed the type to ${d.to ? HOLO_KIND_LABEL[d.to] : 'another'}`;
    case 'merged': return `${e.author} merged it with ${d.ref ?? 'another request'}`;
    case 'contact': return `${e.author} asked to talk to the team`;
    case 'followed_up': return `${e.author} followed up`;
    case 'reopened': return `${e.author} said it is still happening`;
    case 'answered': return `Komobi checked it: ${d.said ? HOLO_SAID[d.said].label.toLowerCase() : 'answered'}`;
    case 'solved': return `${e.author} said the answer solved it`;
  }
}

function Answers({ refNo, answers }: { refNo: string; answers: HoloTicketDetail['answers'] }) {
  return (
    <dl>
      {holoAnswerLines(refNo, answers).map((l) => (
        <div key={l.label}><dt>{l.label}</dt><dd>{l.text}</dd></div>
      ))}
    </dl>
  );
}
const Picture = ({ id }: { id: string }) => (
  <a className="hin-pic" href={holoPictureUrl(id)} target="_blank" rel="noreferrer" title="Open the picture"><img src={holoPictureUrl(id)} alt="Their screen" loading="lazy" /></a>
);

/** What Komobi checked, and the answer the person was given. */
function WhatHoloFound({ t }: { t: HoloTicketDetail }) {
  const h = t.holo!;
  const words = [h.message, ...h.steps.map((s, i) => `${i + 1}. ${s}`)].filter(Boolean).join('\n').replace(/\*\*/g, '');
  return (
    <div className="hin-box">
      <h3>What Komobi found{h.sure && <span className="holo-chip">{HOLO_SURE_LABEL[h.sure]}</span>}</h3>
      {h.problem && <p>{t.said ? h.problem : `Komobi did not check this one. ${h.problem}`}.</p>}
      {h.found && <p className="hin-found">{h.found}</p>}
      {h.where.length > 0 && (
        <div><h3>Where to look</h3><ul className="hin-where">{h.where.map((w) => <li key={w}>{w}</li>)}</ul></div>
      )}
      {t.said && (
        <details className="holo-wrote">
          <summary>What {t.reporter.name.split(' ')[0]} was told: {HOLO_SAID[t.said].title}</summary>
          {words && <p className="hin-found">{words}</p>}
        </details>
      )}
      {h.confirmed && <p>{t.reporter.name.split(' ')[0]} said it solved it.</p>}
    </div>
  );
}

function TicketPanel({ id, box, onClose, onOpen }: { id: string; box: HoloInbox; onClose: () => void; onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['holo', 'ticket', id], queryFn: () => getHoloTicket(id), retry: 0 });
  const t = q.data;
  const [reply, setReply] = useState('');
  const [date, setDate] = useState('');
  /** A status waiting for its explanation. */
  const [reason, setReason] = useState<{ status: HoloStatus; note: string } | null>(null);
  const done = (r: HoloTicketDetail) => {
    qc.setQueryData(['holo', 'ticket', r.id], r);
    void qc.invalidateQueries({ queryKey: ['holo'] });
  };
  const patch = useMutation({ mutationFn: (p: HoloTicketPatch) => patchHolo(id, p), onSuccess: (r) => { setReason(null); done(r); } });
  const answer = useMutation({ mutationFn: () => replyHolo(id, reply, date || null), onSuccess: (r) => { setReply(''); setDate(''); done(r); } });
  const merge = useMutation({ mutationFn: (into: string) => mergeHolo(id, into), onSuccess: (r) => { done(r); onOpen(r.id); } });
  const others = useMemo(() => box.tickets.filter((x) => x.id !== id && !holoFinished(x.status)), [box.tickets, id]);
  const problem = [patch, answer, merge].find((m) => m.isError)?.error;
  const busy = patch.isPending || answer.isPending || merge.isPending;

  if (!t) {
    return (
      <aside className="hin">
        <div className="hin-row"><p>{q.isError ? errText(q.error, 'That request could not be opened.') : 'Loading…'}</p><button type="button" className="linkbtn" onClick={onClose}>Close</button></div>
      </aside>
    );
  }
  const work = box.access === 'work';
  const open = !holoFinished(t.status);
  const first = t.reporter.name.split(' ')[0];
  const move = (status: HoloStatus) => {
    patch.reset();
    if (status === t.status) setReason(null);
    else if (holoFinished(status) && status !== 'read') setReason({ status, note: '' });
    else patch.mutate({ status });
  };
  const send = (e: FormEvent) => {
    e.preventDefault();
    answer.mutate();
  };
  return (
    <aside className="hin" aria-label={t.ref}>
      <div className="hin-t">
        <HoloFace mood={moodOf(t.kind)} size={48} />
        <div>
          <h2>{t.title}</h2>
          <p className="hin-meta">
            {t.ref}, from {t.reporter.name}
            {t.wo_number && <> on <Link to={`/work-orders/${encodeURIComponent(t.wo_number)}`}>{t.wo_number}</Link></>}
            {t.viewing_as && <>, sent while viewing as {t.viewing_as}</>}
          </p>
        </div>
        <button type="button" className="holo-x" aria-label="Close" title="Close" onClick={onClose}><Icon name="x" size={16} /></button>
      </div>
      <div className="hin-row"><KindChip kind={t.kind} /><HoloStatusChip r={t} />{t.asked > 1 && <span className="holo-chip">{t.asked} people asked</span>}</div>
      {t.talk_at && (
        <div className="hin-talk">
          Wants to talk to us
          {work && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => patch.mutate({ followed_up: true })}>We followed up</button>}
        </div>
      )}
      {t.due_at && open && (
        <div className={`holo-due${holoClock(t) === 'late' ? ' is-late' : ''}`}><span>{holoClock(t) === 'late' ? 'Was promised by' : 'Promised by'}</span><b>{holoDueText(t.due_at)}</b></div>
      )}
      <Answers refNo={t.ref} answers={t.answers} />
      {t.has_picture && <Picture id={t.id} />}
      {(t.page || t.last_message || t.browser) && (
        <div className="hin-facts">
          {t.page && <><span>Page</span><span>{t.page === '/' ? 'Work Orders list' : t.page}</span></>}
          {t.last_message && <><span>Last message</span><span>{t.last_message}</span></>}
          {t.browser && <><span>Browser</span><span>{t.browser}</span></>}
        </div>
      )}
      {t.holo && <WhatHoloFound t={t} />}
      {t.merged.map((m) => (
        <details key={m.id} className="holo-wrote">
          <summary>{m.ref}, from {m.reporter}</summary>
          <Answers refNo={m.ref} answers={m.answers} />
          {m.has_picture && <Picture id={m.id} />}
        </details>
      ))}
      <div className="hin-box">
        <h3>What happened so far</h3>
        <ol className="holo-news">
          {t.events.map((e) => (
            <li key={e.id} className={e.kind === 'reply' ? 'is-reply' : e.body ? 'is-note' : undefined}>
              <small>{eventText(e)} · {stampText(e.created_at)}</small>
              {e.body && <p>{e.body}</p>}
            </li>
          ))}
        </ol>
      </div>
      {work && (
        <>
          <form className="hin-box" onSubmit={send}>
            <F label={`Reply to ${first}${t.asked > 1 ? ' and everyone who asked' : ''}`}>
              <textarea className="fld" rows={3} maxLength={4000} value={reply} onChange={(e) => setReply(e.target.value)} />
            </F>
            {t.kind === 'bug' && open && (
              <F label="New date (optional)" hint="If the fix needs longer. It becomes the promised date, until 5 PM Eastern.">
                <input className="fld" type="date" min={easternDay(new Date(Date.now() + 86_400_000))} value={date} onChange={(e) => setDate(e.target.value)} />
              </F>
            )}
            <div className="hin-row"><button type="submit" className="btn btn-primary" disabled={busy || !reply.trim()}>Send reply</button></div>
          </form>
          <div className="hin-box">
            <div className="hin-pair">
              <F label="Status">
                <select className="fld" value={reason?.status ?? t.status} disabled={busy} onChange={(e) => move(e.target.value as HoloStatus)}>
                  {!HOLO_STATUSES[t.kind].includes(t.status) && <option value={t.status}>{HOLO_STATUS_LABEL[t.status]}</option>}
                  {HOLO_STATUSES[t.kind].map((s) => <option key={s} value={s}>{HOLO_STATUS_LABEL[s]}</option>)}
                </select>
              </F>
              <F label="Owner">
                <select className="fld" value={t.owner?.id ?? ''} disabled={busy} onChange={(e) => patch.mutate({ owner_id: e.target.value || null })}>
                  <option value="">No owner</option>
                  {t.owner && !box.team.some((m) => m.id === t.owner!.id) && <option value={t.owner.id}>{t.owner.name}</option>}
                  {box.team.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              </F>
            </div>
            {reason && (
              <form className="holo-ask" onSubmit={(e) => { e.preventDefault(); patch.mutate({ status: reason.status, note: reason.note }); }}>
                <F label={holoStatusNeedsReason(reason.status) ? `Tell ${first} why` : `Anything to tell ${first}? (optional)`}>
                  <textarea className="fld" rows={3} maxLength={2000} autoFocus value={reason.note} onChange={(e) => setReason({ ...reason, note: e.target.value })} />
                </F>
                <div className="hin-row">
                  <button type="submit" className="btn btn-primary" disabled={busy || (holoStatusNeedsReason(reason.status) && !reason.note.trim())}>
                    Mark as {HOLO_STATUS_LABEL[reason.status].toLowerCase()}
                  </button>
                  <button type="button" className="btn" onClick={() => setReason(null)}>Cancel</button>
                </div>
              </form>
            )}
            <div className="hin-pair">
              <F label="Type">
                <select className="fld" value={t.kind} disabled={busy} onChange={(e) => patch.mutate({ kind: e.target.value as HoloKind })}>
                  {HOLO_KINDS.map((k) => <option key={k} value={k}>{HOLO_KIND_LABEL[k]}</option>)}
                </select>
              </F>
              <F label="Same as another?">
                <SearchSelect className="fld" value="" disabled={busy || others.length === 0} onChange={(e) => { if (e.target.value) merge.mutate(e.target.value); }}>
                  <option value="">{others.length === 0 ? 'No other open request' : 'Merge into…'}</option>
                  {others.map((x) => <option key={x.id} value={x.id}>{x.ref} · {x.title}</option>)}
                </SearchSelect>
              </F>
            </div>
            {problem && <p className="holo-err" role="alert"><Icon name="alert-circle" size={14} /><span>{errText(problem, 'It could not be saved. Please try again.')}</span></p>}
          </div>
        </>
      )}
    </aside>
  );
}

function SettingsSheet({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: ['holo', 'settings'], queryFn: getHoloSettings, retry: 0 });
  if (!q.data) {
    return (
      <Sheet title="Notifications" icon="bell" onClose={onClose} problem={q.isError ? errText(q.error, 'The settings could not be loaded.') : null} footer={<button type="button" className="btn" onClick={onClose}>Close</button>}>
        {q.isLoading && <p>Loading…</p>}
      </Sheet>
    );
  }
  return <SettingsForm s={q.data} onClose={onClose} />;
}

function SettingsForm({ s, onClose }: { s: HoloSettings; onClose: () => void }) {
  const qc = useQueryClient();
  const [teams, setTeams] = useState(s.teams);
  const [mine, setMine] = useState(s.mine);
  /** null = the link on file stays. */
  const [link, setLink] = useState<string | null>(s.teams_link ? null : '');
  const save = useMutation({
    mutationFn: () => saveHoloSettings({ teams, mine, ...(link === null || (link.trim() === '' && !s.teams_link) ? {} : { teams_link: link.trim() || null }) }),
    onSuccess: (r) => {
      qc.setQueryData(['holo', 'settings'], r);
      setLink(r.teams_link ? null : '');
      void qc.invalidateQueries({ queryKey: ['holo'] });
    },
  });
  const test = useMutation({ mutationFn: testHoloTeams, onSuccess: () => void qc.invalidateQueries({ queryKey: ['holo'] }) });
  const box = (label: string, on: Record<HoloNotifyEvent, boolean>, set: (v: Record<HoloNotifyEvent, boolean>) => void, key: HoloNotifyEvent) => (
    <td><input type="checkbox" aria-label={label} checked={on[key]} onChange={(e) => { save.reset(); set({ ...on, [key]: e.target.checked }); }} /></td>
  );
  const problem = save.isError ? errText(save.error, 'It could not be saved.') : test.isError ? errText(test.error, 'The test could not be sent.') : null;
  return (
    <Sheet
      title="What should we tell you about?"
      icon="bell"
      onClose={onClose}
      problem={problem}
      footer={
        <>
          {save.isSuccess && <span className="faint" role="status">Saved</span>}
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button type="button" className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>Save</button>
        </>
      }
    >
      <p className="hint">The Teams group is shared by the Innovation Team, so changing it changes it for everyone. The OBI column is yours alone.</p>
      <table className="hin-choices">
        <thead><tr><th>When this happens</th><th>Teams group</th><th>My OBI notifications</th></tr></thead>
        <tbody>
          {HOLO_NOTIFY_EVENTS.map((e) => (
            <tr key={e.key}>
              <th scope="row">{e.label}</th>
              {box(`${e.label}, Teams group`, teams, setTeams, e.key)}
              {box(`${e.label}, my OBI notifications`, mine, setMine, e.key)}
            </tr>
          ))}
        </tbody>
      </table>
      <F label="Teams group link" wide hint="In Teams: the group › Workflows › post to a chat when a webhook request is received. Paste the link it gives you.">
        {link === null ? (
          <span className="hin-row">
            <span>{s.teams_link}</span>
            <button type="button" className="linkbtn" onClick={() => setLink('')}>Change</button>
            <button type="button" className="btn btn-sm" disabled={test.isPending} onClick={() => test.mutate()}>{test.isPending ? 'Sending…' : 'Send a test'}</button>
            {test.isSuccess && <span className="faint" role="status">Sent. Check the group.</span>}
          </span>
        ) : (
          <input className="fld" type="url" placeholder="https://" value={link} onChange={(e) => setLink(e.target.value)} />
        )}
      </F>
      {s.teams_link && link === '' && <p className="hint">Saving with an empty link stops the messages to Teams.</p>}
    </Sheet>
  );
}
