// Komobi on every page (0261, Elise 2026-12-25): the button in the corner and
// the panel it opens. The first choice is what they need: Chat with Komobi (the
// assistant's own panel), Troubleshoot with Komobi or Request a feature; then a
// note, a person to talk to, and My requests with the team's replies. A person cannot
// write back to a reply: they click Contact the Innovation Team, or Still
// happening after a fix. A bug or a feature request is checked first (0262):
// the panel follows the check and shows the answer, and Need help with this?
// beside a refusal opens the form with it. Drawn by AppShell; nothing at all
// until Komobi is on for the person.

import { useEffect, useRef, useState } from 'react';
import type { FormEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ASSISTANT_PERM_KEY,
  HOLO_BLOCKING,
  HOLO_OFTEN,
  HOLO_QUESTIONS,
  HOLO_SAID,
  HOLO_STATUS_LABEL,
  HOLO_TEXT_MAX,
  HOLO_TOPICS,
  holoAnswerLines,
  holoCheckSteps,
  holoClock,
  holoDueText,
  holoFinished,
  holoFormProblem,
  holoPage,
  holoPageWo,
  holoTopicFor,
} from '@theone/shared';
import type { HoloEvent, HoloMine, HoloMineDetail, HoloSendKind } from '@theone/shared';
import { contactInnovationTeam, getMyHolo, holoFollowUp, holoPictureUrl, holoSolvedIt, holoStillHappening, listMyHolo, sendHolo } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { useHoloHidden } from '../../hooks/useHoloHidden';
import { useHoloState } from '../../hooks/useHoloState';
import { holoBesidePages, holoInCorner, holoMet, holoNow, meetHolo, readHoloSpot, setHolo, useHolo, writeHoloSpot } from '../../lib/holoStore';
import type { HoloSpot } from '../../lib/holoStore';
import { setReasonHelp } from '../../lib/copyReason';
import { lastMessageShown } from '../../lib/lastMessage';
import { pictureFromFile, pictureOfScreen } from '../../lib/screenPicture';
import { errText, stampText } from '../ui/Sheet';
import { Icon } from '../Icon';
import { AssistantPanel, closeAssistant, openAssistant, openAssistantWith, useAssistant } from '../assistant/AssistantPanel';
import { HoloFace } from './HoloFace';
import type { HoloMood } from './HoloFace';

export function HoloHost() {
  const st = useHoloState();
  const { open } = useHolo();
  const { search, pathname } = useLocation();
  const navigate = useNavigate();
  const visible = st?.visible ?? false;
  const { can } = useAuth();
  const chat = useAssistant();
  const chatting = visible && chat.open && can(ASSISTANT_PERM_KEY, 'view');

  // A notice about a request opens it here (?holo=<id>), also for somebody
  // who has left the trial since they sent it.
  const wanted = new URLSearchParams(search).get('holo');
  useEffect(() => {
    if (!wanted || !st) return;
    if (visible) closeAssistant();
    setHolo({ open: true, view: 'request', requestId: wanted });
    const rest = new URLSearchParams(search);
    rest.delete('holo');
    navigate({ pathname, search: rest.toString() }, { replace: true });
  }, [wanted, Boolean(st)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Need help with this?, beside a refusal.
  useEffect(() => {
    if (!visible) return;
    setReasonHelp((message) => {
      closeAssistant();
      const now = holoNow();
      const page = window.location.pathname;
      const written = now.drafts.bug?.what?.trim();
      setHolo({
        open: true,
        view: 'form',
        kind: 'bug',
        page,
        lastMessage: message,
        // A report they had started is theirs: only the message changes.
        drafts: written ? now.drafts : {
          ...now.drafts,
          bug: {
            ...now.drafts.bug,
            topic: holoTopicFor(message, page, new URLSearchParams(window.location.search).get('tab')),
            what: `OBI showed me this message: “${message}”`,
            expected: 'It goes through without this message',
          },
        },
      });
    });
    return () => setReasonHelp(null);
  }, [visible]);

  const [spot, setSpot] = useState(readHoloSpot);
  const place = (s: HoloSpot) => {
    setSpot(s);
    writeHoloSpot(s);
  };
  const { hidden } = useHoloHidden(visible);
  const corner = visible && hidden === false && holoInCorner(spot);
  useEffect(() => {
    document.body.classList.toggle('holo-corner', corner);
    return () => document.body.classList.remove('holo-corner');
  }, [corner]);
  // A list's page numbers step aside for her, and back once she is elsewhere.
  const room = visible && hidden === false ? holoBesidePages(spot, holoMet()) : null;
  useEffect(() => {
    const { body } = document;
    if (room !== null) body.style.setProperty('--holo-room', `${room}px`);
    body.classList.toggle('holo-beside', room !== null);
    return () => {
      body.classList.remove('holo-beside');
      body.style.removeProperty('--holo-room');
    };
  }, [room]);
  // The team works its inbox without the button on top of the reply box.
  if (chatting) return <AssistantPanel holo />;
  if (!st) return null;
  if (open) return <Panel openCount={st.open} unread={st.unread} hidden={visible && hidden === true} />;
  if (!visible || hidden !== false || pathname === '/admin/innovation') return null;
  return <HoloButton spot={spot} place={place} busy={chat.pending !== null} unread={st.unread} />;
}

/** Komobi in the top bar, for whoever chose Hide Komobi. */
export function HoloTopButton() {
  const { hidden } = useHoloHidden(true);
  const st = useHoloState();
  const { open } = useHolo();
  const chat = useAssistant();
  if (!hidden) return null;
  const on = open || chat.open;
  const unread = st?.unread ?? 0;
  return (
    <button
      type="button"
      className={`topbar-bell holo-top${on ? ' is-on' : ''}`}
      aria-label={unread > 0 ? `${ASK}, new answer` : ASK}
      aria-expanded={on}
      title={ASK}
      onClick={() => {
        if (chat.open) closeAssistant();
        else setHolo({ open: !open });
      }}
    >
      <HoloFace mood="hi" size={42} />
      {!on && (chat.pending !== null || unread > 0) && <span className="holo-btn-dot" aria-hidden="true" />}
    </button>
  );
}

// ── The button ───────────────────────────────────────────────────────────────

const DRAG_FROM = 5;

const ASK = 'Need help? Ask Komobi';

function HoloButton({ spot, place, busy, unread }: { spot: HoloSpot | null; place: (s: HoloSpot) => void; /** The chat is still answering. */ busy: boolean; unread: number }) {
  const ref = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ x: number; y: number; right: number; bottom: number; moved: boolean } | null>(null);
  const [live, setLive] = useState<HoloSpot | null>(null);
  const s = live ?? spot;
  const [met] = useState(holoMet);

  const at = (e: ReactPointerEvent): HoloSpot => {
    const d = drag.current!;
    const box = ref.current!;
    const right = d.right - (e.clientX - d.x);
    const bottom = d.bottom - (e.clientY - d.y);
    return {
      right: Math.max(0, Math.min(window.innerWidth - box.offsetWidth, right)),
      bottom: Math.max(0, Math.min(window.innerHeight - box.offsetHeight, bottom)),
    };
  };
  return (
    <button
      ref={ref}
      type="button"
      className={`holo holo-btn${met ? ' is-met' : ''}${live ? ' is-dragged' : ''}${s ? ' is-placed' : ''}${s && s.right > window.innerWidth / 2 ? ' is-left' : ''}`}
      // Kept on the screen when the window is smaller than where it was put (97 × 76, her size).
      style={s ? { right: `min(${s.right}px, calc(100vw - 97px))`, bottom: `min(${s.bottom}px, calc(100vh - 76px))` } : undefined}
      aria-label={unread > 0 ? `${ASK}, new answer` : ASK}
      title="Drag to move"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const box = e.currentTarget;
        drag.current = {
          x: e.clientX,
          y: e.clientY,
          right: window.innerWidth - box.offsetLeft - box.offsetWidth,
          bottom: window.innerHeight - box.offsetTop - box.offsetHeight,
          moved: false,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_FROM) return;
        d.moved = true;
        setLive(at(e));
      }}
      onPointerUp={(e) => {
        if (drag.current?.moved) place(at(e));
        else drag.current = null;
        setLive(null);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setLive(null);
      }}
      onClick={() => {
        // The click that ends a drag is not a click on Komobi.
        const moved = drag.current?.moved;
        drag.current = null;
        if (moved) return;
        meetHolo();
        setHolo({ open: true });
      }}
    >
      <span className="holo-btn-label">
        Need help?
        <br />
        Ask Komobi
      </span>
      <HoloFace mood="hi" size={76} />
      {(busy || unread > 0) && <span className="holo-btn-dot" aria-hidden="true" />}
    </button>
  );
}

// ── The panel ────────────────────────────────────────────────────────────────

const close = () => setHolo({ open: false });
const toMenu = () => setHolo({ view: 'menu', sent: null, pictureProblem: null });

function Panel({ openCount, unread, hidden }: { openCount: number; unread: number; hidden: boolean }) {
  const s = useHolo();
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    box.current?.focus();
  }, [s.view]);
  return (
    <section
      ref={box}
      tabIndex={-1}
      className={`holo holo-panel${hidden ? ' is-top' : ''}`}
      role="dialog"
      aria-labelledby="holo-title"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          close();
        }
      }}
    >
      {s.view === 'menu' && <Menu openCount={openCount} unread={unread} />}
      {s.view === 'form' && <Form kind={s.kind} />}
      {s.view === 'sent' && s.sent && <Sent r={s.sent} pictureProblem={s.pictureProblem} />}
      {s.view === 'mine' && <Mine />}
      {s.view === 'request' && s.requestId && <Request key={s.requestId} id={s.requestId} />}
    </section>
  );
}

function Head({ mood, title, sub, back }: { mood: HoloMood; title: string; sub?: ReactNode; back?: () => void }) {
  return (
    <header className="holo-head">
      {back && (
        <button type="button" className="holo-x" aria-label="Back" title="Back" onClick={back}>
          <Icon name="arrow-l" size={16} />
        </button>
      )}
      <HoloFace mood={mood} size={58} />
      <div className="holo-head-t">
        <h2 id="holo-title">{title}</h2>
        {sub && <p>{sub}</p>}
      </div>
      <button type="button" className="holo-x" aria-label="Close" title="Close" onClick={close}>
        <Icon name="x" size={16} />
      </button>
    </header>
  );
}

const Problem = ({ text }: { text: string | null }) =>
  text ? (
    <p className="holo-err" role="alert">
      <Icon name="alert-circle" size={14} />
      <span>{text}</span>
    </p>
  ) : null;

const PICKS: { kind: HoloSendKind; title: string; sub: string; path: string }[] = [
  { kind: 'bug', title: 'Troubleshoot with Komobi', sub: 'Something is not working', path: 'M8 9a4 4 0 0 1 8 0M7 10h10v5a5 5 0 0 1-10 0zM12 10v10M3 8l4 3M21 8l-4 3M2.5 14.5H7M21.5 14.5H17M4 21l3.5-3M20 21l-3.5-3M9 5L7.5 3M15 5l1.5-2' },
  { kind: 'feature', title: 'Request a feature', sub: 'Something you wish OBI could do', path: 'M9 18h6M10 21h4M12 3a6.5 6.5 0 0 0-4 11.5c.7.7 1 1.3 1 2.5h6c0-1.2.3-1.8 1-2.5A6.5 6.5 0 0 0 12 3z' },
];
const CHAT_PATH = 'M4 5h16v11h-9l-5 4v-4H4zM8 9h8M8 12h5';

function Pick({ title, sub, path, onClick }: { title: string; sub: string; path: string; onClick: () => void }) {
  return (
    <button type="button" className="holo-pick" onClick={onClick}>
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={path} />
      </svg>
      <span>
        <b>{title}</b>
        <small>{sub}</small>
      </span>
    </button>
  );
}

function Menu({ openCount, unread }: { openCount: number; unread: number }) {
  const { pathname } = useLocation();
  const { can } = useAuth();
  const chat = useAssistant();
  const { hidden, setHidden } = useHoloHidden(true);
  const form = (kind: HoloSendKind) => setHolo({ view: 'form', kind, page: pathname, lastMessage: lastMessageShown() });
  return (
    <>
      <Head mood="hi" title="Hi, I’m Komobi" sub="What do you need?" />
      <div className="holo-body">
        {can(ASSISTANT_PERM_KEY, 'view') && (
          <Pick
            title="Chat with Komobi"
            sub={chat.pending ? 'I am looking up your last question' : chat.messages.length > 0 ? 'Carry on where we left off' : 'Ask about your work orders, or how to do something in OBI'}
            path={CHAT_PATH}
            onClick={() => { close(); openAssistant(); }}
          />
        )}
        {PICKS.map((p) => <Pick key={p.kind} title={p.title} sub={p.sub} path={p.path} onClick={() => form(p.kind)} />)}
        <div className="holo-foot">
          <button type="button" className="linkbtn" onClick={() => form('talk')}>Talk to someone</button>
          <button type="button" className="linkbtn" onClick={() => form('note')}>Add a note</button>
          <button type="button" className="linkbtn" onClick={() => setHolo({ view: 'mine' })}>
            My requests{unread > 0 ? ` (${unread} new)` : openCount > 0 ? ` (${openCount} open)` : ''}
          </button>
          <button
            type="button"
            className="linkbtn"
            title={hidden ? 'Back to the bottom right of every page' : 'Komobi moves to a small button in the top bar'}
            onClick={() => {
              setHidden(!hidden);
              close();
            }}
          >
            {hidden ? 'Show Komobi on the page' : 'Hide Komobi'}
          </button>
        </div>
      </div>
    </>
  );
}

const FORM: Record<HoloSendKind, { title: string; sub: string; send: string }> = {
  bug: { title: 'Troubleshoot with Komobi', sub: 'Four quick questions, and I check it right away', send: 'Send' },
  feature: { title: 'Request a feature', sub: 'Three quick questions, and I check it right away', send: 'Send' },
  note: { title: 'Add a note', sub: 'It goes straight to the team', send: 'Send' },
  talk: { title: 'Talk to someone', sub: 'They will follow up with you', send: 'Send to the team' },
};
const LISTS: Record<string, readonly string[]> = { topic: HOLO_TOPICS, blocking: HOLO_BLOCKING, often: HOLO_OFTEN };

function Form({ kind }: { kind: HoloSendKind }) {
  const s = useHolo();
  const st = useHoloState();
  const qc = useQueryClient();
  const a = s.drafts[kind] ?? {};
  const [problem, setProblem] = useState<string | null>(null);
  const put = (key: string, value: string) => {
    setProblem(null);
    setHolo({ drafts: { ...holoNow().drafts, [kind]: { ...holoNow().drafts[kind], [key]: value } } });
  };
  const withPicture = kind === 'bug' || kind === 'feature';
  const send = useMutation({
    mutationFn: () => {
      const now = holoNow();
      return sendHolo({
        kind,
        answers: now.drafts[kind] ?? {},
        page: now.page,
        last_message: kind === 'bug' ? now.lastMessage : null,
        browser: withPicture ? `${browserName()}${now.pictureFailed ? ` · no picture: ${now.pictureFailed}` : ''}` : null,
        picture: withPicture && now.picture ? now.picture.slice(now.picture.indexOf(',') + 1) : null,
      });
    },
    onSuccess: (r) => {
      const next = r.request.checking ? { view: 'request' as const, requestId: r.request.id, sent: null } : { view: 'sent' as const, sent: r.request };
      if (r.request.checking) qc.setQueryData(['holo', 'mine', r.request.id], r.request);
      setHolo({ ...next, pictureProblem: r.picture_problem, picture: null, pictureFailed: null, drafts: { ...holoNow().drafts, [kind]: undefined } });
      void qc.invalidateQueries({ queryKey: ['holo'] });
    },
    onError: (e) => setProblem(errText(e, 'It could not be sent. Please try again.')),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const p = holoFormProblem(kind, a);
    if (p) setProblem(p);
    else send.mutate();
  };
  const page = holoPage(s.page);
  const wo = holoPageWo(s.page);
  return (
    <>
      <Head mood="listen" title={FORM[kind].title} sub={FORM[kind].sub} back={toMenu} />
      <form className="holo-body" onSubmit={submit} noValidate>
        {HOLO_QUESTIONS[kind].map((q) => (
          <label key={q.key} className="holo-q">
            <span>{q.label} <span className="req" aria-hidden="true">*</span></span>
            {LISTS[q.key] ? (
              <select className="fld" aria-required="true" value={a[q.key] ?? ''} onChange={(e) => put(q.key, e.target.value)}>
                <option value="">Pick one</option>
                {LISTS[q.key].map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            ) : (
              <textarea className="fld" aria-required="true" rows={kind === 'note' || kind === 'talk' ? 5 : 3} maxLength={HOLO_TEXT_MAX} value={a[q.key] ?? ''} onChange={(e) => put(q.key, e.target.value)} />
            )}
          </label>
        ))}
        {withPicture && st?.pictures && <PicturePicker picture={s.picture} />}
        {(page || (kind === 'bug' && s.lastMessage)) && (
          <p className="holo-along">
            Sent with it: {wo ? <>work order <b>{wo}</b></> : page ? <>the page you are on</> : null}
            {kind === 'bug' && s.lastMessage && <>{page ? ', and ' : ''}the last message OBI showed: “{s.lastMessage.length > 140 ? `${s.lastMessage.slice(0, 139)}…` : s.lastMessage}”</>}
          </p>
        )}
        <Problem text={problem} />
        <div className="holo-acts">
          <button type="submit" className="btn btn-primary" disabled={send.isPending}>{send.isPending ? 'Sending…' : FORM[kind].send}</button>
          <button type="button" className="btn" onClick={toMenu}>Back</button>
        </div>
      </form>
    </>
  );
}

function PicturePicker({ picture }: { picture: string | null }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const take = async (from: () => Promise<string>, failed: string) => {
    setBusy(true);
    setProblem(null);
    try {
      setHolo({ picture: await from(), pictureFailed: null });
    } catch (e) {
      console.warn('[komobi] no picture:', e);
      if (from === pictureOfScreen) setHolo({ pictureFailed: e instanceof Error ? e.message.slice(0, 100) : 'unknown error' });
      setProblem(failed);
    } finally {
      setBusy(false);
    }
  };
  if (picture) {
    return (
      <figure className="holo-pic">
        <img src={picture} alt="The picture that goes with your request" />
        <figcaption>
          <span>The Innovation Team will see this picture.</span>
          <button type="button" className="linkbtn is-danger" onClick={() => setHolo({ picture: null })}>Remove</button>
        </figcaption>
      </figure>
    );
  }
  return (
    <div className="holo-picadd">
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void take(pictureOfScreen, 'The picture could not be taken. You can choose one instead.')}>
        <Icon name="camera" size={14} />
        {busy ? 'Taking the picture…' : 'Add a picture of this screen'}
      </button>
      <button type="button" className="linkbtn" disabled={busy} onClick={() => file.current?.click()}>Choose a picture</button>
      <input
        ref={file}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void take(() => pictureFromFile(f), 'That file could not be opened as a picture.');
        }}
      />
      <Problem text={problem} />
    </div>
  );
}

function browserName(): string {
  const ua = navigator.userAgent;
  const m = /(Edg|OPR|Firefox)\/(\d+)/.exec(ua) ?? /(Chrome)\/(\d+)/.exec(ua) ?? /(Version)\/(\d+)/.exec(ua);
  const name = ({ Edg: 'Edge', OPR: 'Opera', Version: 'Safari' } as Record<string, string>)[m?.[1] ?? ''] ?? m?.[1] ?? 'Unknown browser';
  return `${name} ${m?.[2] ?? ''} · ${window.innerWidth} × ${window.innerHeight}`.replace(/\s+·/, ' ·');
}

function DueBox({ iso, late }: { iso: string; late?: boolean }) {
  return (
    <div className={`holo-due${late ? ' is-late' : ''}`}>
      <span>A fix or an update by</span>
      <b>{holoDueText(iso)}</b>
    </div>
  );
}

function Sent({ r, pictureProblem }: { r: HoloMineDetail; pictureProblem: string | null }) {
  const copy: Record<string, [HoloMood, string, string]> = {
    bug: ['bug', 'The team has your report', 'You will get a notification when they reply or fix it.'],
    feature: ['happy', 'The team has your request', 'You will get a notification when they decide on it.'],
    note: ['happy', 'Your note was sent', 'Thank you. The Innovation Team reads every note.'],
    talk: ['happy', 'The team has been told', 'Someone will follow up with you, and you will get a notification when they reply.'],
  };
  const [mood, title, text] = copy[r.kind] ?? copy.note;
  return (
    <>
      <Head mood={mood} title={title} sub={r.ref} />
      <div className="holo-body">
        {r.due_at && <DueBox iso={r.due_at} />}
        <p>{text}</p>
        {pictureProblem && <p className="holo-along">{pictureProblem}</p>}
        <div className="holo-acts">
          <button type="button" className="btn btn-primary" onClick={() => { toMenu(); close(); }}>Done</button>
          <button type="button" className="btn" onClick={() => setHolo({ view: 'mine', sent: null })}>See my requests</button>
        </div>
      </div>
    </>
  );
}

const statusTone = (r: Pick<HoloMine, 'status'>) =>
  r.status === 'fixed' || r.status === 'done' || r.status === 'solved' ? 'ok' : holoFinished(r.status) ? 'off' : r.status === 'new' ? 'new' : 'on';
export const HoloStatusChip = ({ r }: { r: Pick<HoloMine, 'status'> }) => <span className={`holo-chip is-${statusTone(r)}`}>{HOLO_STATUS_LABEL[r.status]}</span>;

function Mine() {
  const q = useQuery({ queryKey: ['holo', 'mine'], queryFn: listMyHolo });
  const items = q.data?.items ?? [];
  return (
    <>
      <Head mood="hi" title="My requests" back={toMenu} />
      <div className="holo-body">
        {q.isLoading && <p>Loading your requests…</p>}
        {q.isError && <Problem text="Your requests could not be loaded. Please try again." />}
        {q.data && items.length === 0 && <p>You have not sent anything yet.</p>}
        <ul className="holo-list">
          {items.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => setHolo({ view: 'request', requestId: r.id })}>
                <span>
                  <b>{r.title}</b>
                  <small>
                    {r.checking ? '' : `${r.ref} · `}{r.due_at && !holoFinished(r.status) ? `Update by ${holoDueText(r.due_at)}` : `Sent ${stampText(r.created_at)}`}
                  </small>
                </span>
                {r.checking ? <span className="holo-chip is-on">Checking</span> : <HoloStatusChip r={r} />}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

function eventText(e: HoloEvent): string {
  switch (e.kind) {
    case 'sent': return 'You sent this';
    case 'reply': return e.detail.due_at ? `${e.author} replied, with a new date: ${holoDueText(e.detail.due_at)}` : `${e.author} replied`;
    case 'status': return e.detail.status ? `Marked ${HOLO_STATUS_LABEL[e.detail.status].toLowerCase()}` : 'Changed';
    case 'contact': return 'You asked to talk to the team';
    case 'reopened': return 'You said it is still happening';
    default: return '';
  }
}

/** Text of Komobi's, with **names** in bold. */
const Said = ({ text }: { text: string }) => <>{text.split(/\*\*(.+?)\*\*/g).map((t, i) => (i % 2 ? <b key={i}>{t}</b> : t))}</>;

function Checking({ r, pictureProblem }: { r: HoloMineDetail; pictureProblem: string | null }) {
  return (
    <>
      <Head mood="think" title="Checking your request…" sub="You can close this and keep working. A notification brings you back to the answer." />
      <div className="holo-body">
        <ol className="holo-steps" aria-live="polite">
          {holoCheckSteps(r.wo_number).map((s, i) => (
            <li key={s} className={i < r.check_step ? 'is-done' : i === r.check_step ? 'is-now' : undefined} aria-current={i === r.check_step ? 'step' : undefined}>{s}</li>
          ))}
        </ol>
        {pictureProblem && <p className="holo-along">{pictureProblem}</p>}
      </div>
    </>
  );
}

/** What Komobi answered, and what happens with the request now. */
function Answer({ r }: { r: HoloMineDetail }) {
  const a = r.answer;
  const { pathname } = useLocation();
  const inOwnWords = r.said !== 'known';
  return (
    <>
      {r.said === 'bug' && r.due_at && !holoFinished(r.status) && <DueBox iso={r.due_at} late={holoClock(r) === 'late'} />}
      {inOwnWords && a?.message && <p className="holo-said"><Said text={a.message} /></p>}
      {inOwnWords && a && a.steps.length > 0 && (
        <>
          {r.said === 'bug' && <p>Until then, this may work:</p>}
          <ol className="holo-do">{a.steps.map((s, i) => <li key={i}><Said text={s} /></li>)}</ol>
        </>
      )}
      {inOwnWords && a?.page && a.page !== pathname && (
        <p><Link to={a.page} className="holo-go">Open the page<Icon name="chev-r" size={14} /></Link></p>
      )}
      {r.said === 'bug' && <p>Reported to the Innovation Team as {r.ref}. You will get a notification when they reply or fix it.</p>}
      {r.said === 'known' && <p>I added you to the report. You will get a notification when it is fixed.</p>}
      {r.said === 'another_way' && <p>Your idea went to the Innovation Team too, as {r.ref}.</p>}
      {r.said === 'not_in_obi' && <p>I sent your request to the Innovation Team as {r.ref}. You will get a notification when they decide on it.</p>}
      {r.said === 'unsure' && (
        <>
          <p>I could not settle this one, so I passed it to the Innovation Team instead of guessing.</p>
          <p>They have everything you wrote, and will reply in <b>My requests</b>.</p>
        </>
      )}
      {r.said === 'no_access' && (
        <>
          <p>I can only answer about the pages and work orders your account can open in OBI.</p>
          <p>If you need more access, the Innovation Team can look at it.</p>
        </>
      )}
    </>
  );
}

function Request({ id }: { id: string }) {
  const qc = useQueryClient();
  const { pictureProblem } = useHolo();
  const q = useQuery({ queryKey: ['holo', 'mine', id], queryFn: () => getMyHolo(id), refetchInterval: (x) => (x.state.data?.checking ? 2000 : false) });
  const checking = q.data?.checking ?? false;
  const wasChecking = useRef(false);
  // The answer read here as it arrives needs no notice: a second read, after
  // the notice was written, marks it read.
  useEffect(() => {
    if (checking) wasChecking.current = true;
    else if (wasChecking.current) {
      wasChecking.current = false;
      const t = setTimeout(() => void qc.invalidateQueries({ queryKey: ['holo'] }).then(() => qc.invalidateQueries({ queryKey: ['notices'] })), 1500);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [checking, qc]);
  // Reading it marks its notice read.
  useEffect(() => {
    if (!q.data) return;
    void qc.invalidateQueries({ queryKey: ['notices'] });
    void qc.invalidateQueries({ queryKey: ['holo', 'state'] });
  }, [q.data?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const { can } = useAuth();
  const chat = useMutation({
    mutationFn: () => holoFollowUp(id),
    onSuccess: (c) => {
      toMenu();
      close();
      openAssistantWith(c);
    },
  });
  const [asking, setAsking] = useState<'contact' | 'still' | null>(null);
  const [note, setNote] = useState('');
  const act = useMutation({
    mutationFn: () => (asking === 'still' ? holoStillHappening(id, note) : contactInnovationTeam(id, note)),
    onSuccess: (r) => {
      qc.setQueryData(['holo', 'mine', id], r);
      setAsking(null);
      setNote('');
      void qc.invalidateQueries({ queryKey: ['holo'] });
    },
  });
  const solved = useMutation({
    mutationFn: () => holoSolvedIt(id),
    onSuccess: (r) => {
      qc.setQueryData(['holo', 'mine', id], r);
      void qc.invalidateQueries({ queryKey: ['holo'] });
    },
  });
  const r = q.data;
  const back = () => setHolo({ view: 'mine', pictureProblem: null });
  if (!r) {
    return (
      <>
        <Head mood="think" title="Your request" back={back} />
        <div className="holo-body">{q.isError ? <Problem text={errText(q.error, 'That request could not be opened.')} /> : <p>Loading…</p>}</div>
      </>
    );
  }
  if (r.checking) return <Checking r={r} pictureProblem={pictureProblem} />;
  const news = r.events.filter((e) => e.kind !== 'sent');
  const said = r.said ? HOLO_SAID[r.said] : null;
  // The answer leads until the team, or a word to them, adds to it.
  const fresh = said !== null && news.length === 0;
  const helps = r.said === 'can_do' || r.said === 'on_purpose' || r.said === 'another_way';
  if (r.confirmed && fresh && solved.isSuccess) {
    return (
      <>
        <Head mood="happy" title="Glad that helped" />
        <div className="holo-body">
          <p>{r.status === 'solved' ? 'I closed the request.' : 'The Innovation Team still has your idea.'} You can find the answer again in <b>My requests</b>.</p>
          <div className="holo-acts"><button type="button" className="btn btn-primary" onClick={() => { toMenu(); close(); }}>Done</button></div>
        </div>
      </>
    );
  }
  return (
    <>
      {fresh
        ? <Head mood={said.mood} title={said.title} sub={r.title} back={back} />
        : <Head mood={r.kind === 'bug' && !holoFinished(r.status) ? 'bug' : 'hi'} title={r.title} sub={<>{r.ref} <HoloStatusChip r={r} /></>} back={back} />}
      <div className="holo-body">
        {fresh && <Answer r={r} />}
        {fresh && pictureProblem && <p className="holo-along">{pictureProblem}</p>}
        {!fresh && r.due_at && !holoFinished(r.status) && <DueBox iso={r.due_at} late={holoClock(r) === 'late'} />}
        {news.length > 0 && (
          <ol className="holo-news">
            {news.map((e) => (
              <li key={e.id} className={e.kind === 'reply' ? 'is-reply' : undefined}>
                <small>{eventText(e)} · {stampText(e.created_at)}</small>
                {e.body && <p>{e.body}</p>}
              </li>
            ))}
          </ol>
        )}
        {!fresh && said && (
          <details className="holo-wrote"><summary>What Komobi answered: {said.title}</summary><div className="holo-was"><Answer r={{ ...r, due_at: null }} /></div></details>
        )}
        {news.length === 0 && !fresh && <p>The team has it. Their reply will show here, and you will get a notification.</p>}
        <details className="holo-wrote">
          <summary>What you sent on {stampText(r.created_at)}</summary>
          <dl>
            {holoAnswerLines(r.ref, r.answers).map((l) => (
              <div key={l.label}><dt>{l.label}</dt><dd>{l.text}</dd></div>
            ))}
          </dl>
          {r.has_picture && <a href={holoPictureUrl(r.id)} target="_blank" rel="noreferrer">Open the picture</a>}
        </details>
        {asking ? (
          <form className="holo-ask" onSubmit={(e) => { e.preventDefault(); act.mutate(); }}>
            <label className="holo-q">
              <span>{asking === 'still' ? 'What still happens? (optional)' : 'Anything to add? (optional)'}</span>
              <textarea className="fld" rows={3} maxLength={2000} autoFocus value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <Problem text={act.isError ? errText(act.error, 'It could not be sent. Please try again.') : null} />
            <div className="holo-acts">
              <button type="submit" className="btn btn-primary" disabled={act.isPending}>Send to the team</button>
              <button type="button" className="btn" onClick={() => { setAsking(null); act.reset(); }}>Back</button>
            </div>
          </form>
        ) : (
          <div className="holo-acts">
            {fresh && helps && !r.confirmed && (
              <button type="button" className="btn btn-primary" disabled={solved.isPending} onClick={() => solved.mutate()}>{r.said === 'another_way' ? 'That works' : 'This solved it'}</button>
            )}
            {said && helps && r.answer && can(ASSISTANT_PERM_KEY, 'view') && (
              <button type="button" className="btn" disabled={chat.isPending} onClick={() => chat.mutate()}>Ask a follow-up</button>
            )}
            {fresh && r.said === 'no_access' && <button type="button" className="btn btn-primary" onClick={toMenu}>Ask another question</button>}
            {fresh && !helps && r.said !== 'no_access' && <button type="button" className="btn btn-primary" onClick={() => { toMenu(); close(); }}>OK, thanks</button>}
            <Problem text={solved.isError ? errText(solved.error, 'It could not be saved. Please try again.') : chat.isError ? errText(chat.error, 'The chat could not be opened. Please try again.') : null} />
            {r.can_reopen && <button type="button" className="btn btn-primary" onClick={() => setAsking('still')}>Still happening</button>}
            {r.talk_at ? (
              <p className="holo-along">The team knows you want to talk. They will follow up with you.</p>
            ) : (
              <button type="button" className="btn" onClick={() => setAsking('contact')}>Contact the Innovation Team</button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
