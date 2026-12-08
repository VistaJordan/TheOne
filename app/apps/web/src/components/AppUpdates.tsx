// 0209 · OBI updates (Elise, 2026-12-04). The popup every person closes with
// OK (mounted by AppShell on every page), and the same updates as a section of
// Notifications, where they can be read again. Escape and a click outside do
// not close the popup. It waits while the guided tour runs.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { OBI_TIME_ZONE, easternDate, type AppUpdate } from '@theone/shared';
import { getAppUpdates, markAppUpdatesSeen } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { QUIET_MUTATION } from '../lib/queryClient';
import { useTourRun } from '../lib/tourStore';
import { Icon } from './Icon';
import { MessageLines } from './MessageLines';

const day = (iso: string) =>
  easternDate(iso).toLocaleDateString('en-US', { timeZone: OBI_TIME_ZONE, month: 'long', day: 'numeric', year: 'numeric' });

/** Closed in this browser tab: a re-read already on its way must not bring the
    popup back, and every page draws its own AppShell. */
const closed = new Set<string>();

function useAppUpdates() {
  const { user, actingAs } = useAuth();
  return useQuery({
    queryKey: ['app-updates', user?.id ?? null, actingAs?.id ?? null],
    queryFn: getAppUpdates,
    enabled: !!user,
    staleTime: 60_000,
    retry: 0,
  });
}

function UpdateArticle({ u }: { u: AppUpdate }) {
  return (
    <article className="upd">
      <h3 className="upd-title">{u.title}</h3>
      <time className="upd-day" dateTime={u.created_at}>{day(u.created_at)}</time>
      {/* The line break: MessageLines draws a one-line text as it stands, bullet or not. */}
      <div className="upd-body"><MessageLines text={`${u.body}
`} /></div>
    </article>
  );
}

export function AppUpdatesPopup() {
  const q = useAppUpdates();
  const tour = useTourRun();
  const [, redraw] = useState(0);
  const ok = useRef<HTMLButtonElement>(null);
  const seen = useMutation({ mutationFn: markAppUpdatesSeen, meta: QUIET_MUTATION });
  const items = (q.data?.items ?? []).filter((u) => u.pending && !closed.has(u.id));
  const open = items.length > 0 && !tour.active;

  // Never take the cursor from somebody typing.
  useEffect(() => {
    if (open && document.activeElement === document.body) ok.current?.focus();
  }, [open]);

  if (!open) return null;
  // Posted after this page was opened: the page itself may still be the old one.
  const refresh = items.some((u) => Date.parse(u.created_at) > performance.timeOrigin);
  const close = () => {
    const ids = items.map((u) => u.id);
    ids.forEach((id) => closed.add(id));
    redraw((n) => n + 1);
    seen.mutate(ids);
  };
  return createPortal(
    <div className="scrim upd-scrim" role="dialog" aria-modal="true" aria-labelledby="upd-head">
      <div className="sheet upd-sheet">
        <h2 className="sheet-t" id="upd-head"><Icon name="bell" size={16} />What’s new in OBI</h2>
        <div className="upd-scroll" tabIndex={0}>
          {items.map((u) => <UpdateArticle key={u.id} u={u} />)}
        </div>
        <p className="upd-note">
          {refresh && <>Refresh the page to start using {items.length === 1 ? 'it' : 'them'}. </>}
          You can read this again in Notifications, under OBI updates.
        </p>
        <div className="sheet-f">
          <button ref={ok} type="button" className="btn btn-primary" onClick={close}>OK</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Notifications › OBI updates. */
export function AppUpdatesList() {
  const q = useAppUpdates();
  const items = q.data?.items ?? [];
  return (
    <section className="card upd-list">
      {q.isLoading ? (
        <div className="empty-flat">Loading…</div>
      ) : q.isError ? (
        <div className="empty-flat">Could not load the updates.</div>
      ) : items.length === 0 ? (
        <div className="empty-flat">No updates yet.</div>
      ) : (
        items.map((u) => <UpdateArticle key={u.id} u={u} />)
      )}
    </section>
  );
}
