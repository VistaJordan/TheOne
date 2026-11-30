// 0172 · the guided tour (Elise, 2026-11-30). When Admin › Settings › Guided
// tour is on, a dispatcher, ATL, TL or AM who has not taken it since it was
// switched on is walked through the pages and work-order tabs their role can
// see: each step opens its page, lights up one thing and explains it; Next
// moves on. Finishing or skipping is recorded (POST /tour/done) so it shows
// once. "Take a tour" beside the search box runs it again.
//
// Mounted by AppShell on every page; where the tour is lives in
// lib/tourStore.ts so it survives the page change each step makes.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { finishTour, getTourState, listWorkOrders } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { buildTourSteps } from '../lib/tourSteps';
import { endTour, goToStep, startTour, useTourRun } from '../lib/tourStore';

/** Skipped or finished in this browser tab: never auto-start it again here,
    even if the save did not reach the server. */
const CLOSED_KEY = 'theone.tour.closed';
const CARD_W = 360;
const GAP = 12;
const PAD = 6;
/** How long a step waits for its thing to appear before it is drawn centred. */
const FIND_MS = 1500;

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

function findTarget(selectors: string[] | undefined): HTMLElement | null {
  for (const sel of selectors ?? []) {
    const els = Array.from(document.querySelectorAll<HTMLElement>(sel));
    const el = els.find((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    if (el) return el;
  }
  return null;
}

export function GuidedTour() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const { user, actingAs, isImpersonating, can } = useAuth();
  const run = useTourRun();

  // Is it due for the person signed in (the API answers false while viewing as).
  const stateQuery = useQuery({
    queryKey: ['tour-state', user?.id ?? null],
    queryFn: getTourState,
    enabled: !!user && !isImpersonating,
    staleTime: Infinity,
    retry: 0,
  });
  useEffect(() => {
    if (!stateQuery.data?.show || run.active) return;
    try {
      if (sessionStorage.getItem(CLOSED_KEY)) return;
    } catch {
      /* ignore */
    }
    startTour(false);
  }, [stateQuery.data?.show, run.active]);

  // One work order the person can open, to show its tabs on.
  const seesWorkOrders = can('work_orders', 'view');
  const woQuery = useQuery({
    queryKey: ['tour-wo', actingAs?.id ?? null],
    queryFn: () => listWorkOrders({ limit: 1 }),
    enabled: run.active && seesWorkOrders,
    staleTime: 5 * 60 * 1000,
    retry: 0,
  });
  const woReady = !seesWorkOrders || woQuery.isSuccess || woQuery.isError;
  const woNumber = woQuery.data?.items[0]?.wo_number ?? null;

  const steps = useMemo(
    () => (run.active && woReady ? buildTourSteps({ can, role: actingAs?.role ?? null, woNumber }) : []),
    // `can` changes identity with every auth render; the role and the number decide the steps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run.active, woReady, woNumber, actingAs?.id, actingAs?.role],
  );
  const index = Math.min(run.index, Math.max(0, steps.length - 1));
  const step = steps[index] as (typeof steps)[number] | undefined;
  const last = index === steps.length - 1;

  // Open the step's page.
  useEffect(() => {
    if (!step?.route) return;
    const here = step.route.includes('?') ? `${pathname}${search}` : pathname;
    if (here !== step.route) navigate(step.route);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step?.id]);

  // Find the thing to point at, follow it as the page settles, scroll to it.
  const [box, setBox] = useState<Box | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!step) return;
    setBox(null);
    setReady(!step.target?.length);
    const started = Date.now();
    let scrolled = false;
    const tick = () => {
      const el = findTarget(step.target);
      if (el) {
        if (!scrolled) {
          el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          scrolled = true;
        }
        const r = el.getBoundingClientRect();
        setBox((b) =>
          b && b.top === r.top && b.left === r.left && b.width === r.width && b.height === r.height
            ? b
            : { top: r.top, left: r.left, width: r.width, height: r.height },
        );
        setReady(true);
      } else {
        setBox(null);
        if (Date.now() - started > FIND_MS) setReady(true);
      }
    };
    tick();
    const t = window.setInterval(tick, 200);
    window.addEventListener('resize', tick);
    window.addEventListener('scroll', tick, true);
    return () => {
      window.clearInterval(t);
      window.removeEventListener('resize', tick);
      window.removeEventListener('scroll', tick, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step?.id]);

  const close = (outcome: 'finished' | 'skipped') => {
    try {
      sessionStorage.setItem(CLOSED_KEY, '1');
    } catch {
      /* ignore */
    }
    endTour();
    qc.setQueryData(['tour-state', user?.id ?? null], (s: { show: boolean; eligible: boolean } | undefined) =>
      s ? { ...s, show: false } : s,
    );
    finishTour(outcome, index).catch(() => {
      /* remembered in this tab anyway; it will be asked again next sign-in */
    });
  };
  const next = () => (last ? close('finished') : goToStep(index + 1));
  const back = () => index > 0 && goToStep(index - 1);

  // Keys: → / Enter next, ← back.
  const nextRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!run.active || !ready) return;
    nextRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        next();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        back();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  // Where the card goes: under the thing, else above it, else in the middle.
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardH, setCardH] = useState(200);
  useLayoutEffect(() => {
    const h = cardRef.current?.offsetHeight;
    if (h && h !== cardH) setCardH(h);
  });

  if (!run.active || !step || !ready) return null;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(CARD_W, vw - 2 * GAP);
  let cardStyle: React.CSSProperties;
  if (box) {
    const below = box.top + box.height + PAD + GAP;
    const above = box.top - PAD - GAP - cardH;
    const top = below + cardH <= vh - GAP ? below : above >= GAP ? above : Math.max(GAP, vh - cardH - GAP);
    const left = Math.min(Math.max(GAP, box.left), vw - width - GAP);
    cardStyle = { top, left, width };
  } else {
    cardStyle = { top: Math.max(GAP, (vh - cardH) / 2), left: (vw - width) / 2, width };
  }

  return createPortal(
    <div className="tour-layer" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body">
      {box ? (
        <div
          className="tour-spot"
          style={{ top: box.top - PAD, left: box.left - PAD, width: box.width + 2 * PAD, height: box.height + 2 * PAD }}
        />
      ) : (
        <div className="tour-dim" />
      )}
      <div className="tour-card" ref={cardRef} style={cardStyle}>
        <div className="tour-count">
          Step {index + 1} of {steps.length}
        </div>
        <h3 className="tour-title" id="tour-title">
          {step.title}
        </h3>
        <p className="tour-body" id="tour-body">
          {step.body}
        </p>
        <div className="tour-progress" aria-hidden="true">
          <span style={{ width: `${((index + 1) / steps.length) * 100}%` }} />
        </div>
        <div className="tour-actions">
          {!last && (
            <button type="button" className="linkbtn tour-skip" onClick={() => close('skipped')}>
              Skip tour
            </button>
          )}
          <span className="tour-gap" />
          {index > 0 && (
            <button type="button" className="btn btn-sm" onClick={back}>
              Back
            </button>
          )}
          <button type="button" className="btn btn-sm btn-primary" ref={nextRef} onClick={next}>
            {last ? 'Finish' : 'Next'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
