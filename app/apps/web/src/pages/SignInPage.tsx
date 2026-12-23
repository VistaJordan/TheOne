/* /sign-in — the only route reachable without a session.
   Always the production layout — the wordmark and one "Sign in with
   Microsoft" button — so what is seen in development is what ships:
     entra   → the button starts the real Microsoft round trip
     bypass  → the button signs in as DEV_DEFAULT_EMAIL with no password; a
               footnote says so and can reveal the full account picker for
               testing other roles
   UAT T1: in either mode, when the server has test accounts switched on
   (/auth/me `test_accounts`), a small "Sign in with a username" form under
   the button signs in as a role's test account (username = role code); since
   0167 the same form signs in a person with their own password (their name
   or email as the username).
   0088: "Keep me signed in" under the button applies to every way in: the
   session then lasts REMEMBER_ME_DAYS and renews as it is used; unticked, it
   ends when the browser closes (or after SESSION_TTL_HOURS). The last choice
   is remembered on this device. */

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { clientReport } from '@theone/shared';
import { ObiLogo } from '../components/ObiLogo';
import { useAuth } from '../auth/AuthProvider';
import { Icon, IconSprite, type IconName } from '../components/Icon';
import { devSignIn, listDevCandidates, passwordSignIn, startGoogleSignIn, startMicrosoftSignIn } from '../api/client';
import { initialsOf, roleLabel } from '../lib/actor';

/** Who the Microsoft button signs in as under the dev bypass. Falls back to the
    first super admin, then the first account, if this address is not seeded. */
const DEV_DEFAULT_EMAIL = 'eliseam@byblosvista.com';

/** Where a sign-in lands when nothing more specific was asked for: the home
    route, which opens Work Orders for anyone who can see them and the
    Dashboard only for a role without them (Elise, 2026-11-10). */
const HOME = '/';

/** This device's last "Keep me signed in" choice — a per-browser convenience,
    so it lives in localStorage and a blocked store simply means unticked. */
const REMEMBER_KEY = 'theone.signin.remember';
function readRemember(): boolean {
  try {
    return window.localStorage.getItem(REMEMBER_KEY) === '1';
  } catch {
    return false;
  }
}
function writeRemember(on: boolean): void {
  try {
    window.localStorage.setItem(REMEMBER_KEY, on ? '1' : '0');
  } catch {
    /* storage blocked: the choice still applies to this sign-in */
  }
}

/** The page a sign-in lands on: always HOME (Elise, 2026-11-15), for every
    account, test ones included. It used to return to the page the person was
    on when their session ended (?redirect_to), which opened Vendors or
    whatever was last on screen as "the first page". The parameter is no
    longer read. The one exception is a client dashboard (0256): its link is
    sent to people who come for it alone, so signing in opens it. */
function landingFrom(params: URLSearchParams): string {
  // 0258 · an AI app is waiting for an answer: always our own page.
  const connect = params.get('connect');
  if (connect?.startsWith('?')) return `/connect-ai${connect}`;
  const report = clientReport(params.get('report') ?? '');
  return report ? `/${report.code}` : HOME;
}

export function SignInPage() {
  const { authMode, refresh, loading, testAccounts, passwordSignIn: passwordAccounts, googleSignIn } = useAuth();
  const [params] = useSearchParams();
  const [busy, setBusy] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [remember, setRemember] = useState(readRemember);

  // The route's stops follow the pointer a little (see .signin-stop). Two
  // unitless numbers in -1..1 on the page element; CSS turns them into a
  // per-stop offset. Nothing runs when the pointer is still, and nothing at
  // all for anyone who asked the OS for less motion or has no pointer.
  const pageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (!window.matchMedia('(pointer: fine)').matches) return;
    const onMove = (e: MouseEvent) => {
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', (((e.clientX - r.left) / r.width - 0.5) * 2).toFixed(3));
      el.style.setProperty('--my', (((e.clientY - r.top) / r.height - 0.5) * 2).toFixed(3));
    };
    el.addEventListener('mousemove', onMove);
    return () => el.removeEventListener('mousemove', onMove);
  }, []);

  // The callback route redirects here with ?error= when sign-in fails, so the
  // person sees why rather than a blank form that "just didn't work".
  const error = params.get('error');
  const detail = params.get('detail');


  const candidates = useQuery({
    queryKey: ['dev-candidates'],
    queryFn: listDevCandidates,
    // Not while /auth/me is still answering: the default state says 'bypass'.
    enabled: !loading && authMode === 'bypass',
    retry: 0,
  });

  // Elise, 2026-12-18 · the page asks the server which sign-ins are on every
  // time it is shown, and again when the window comes back (the installed
  // app returning from Microsoft's sign-out, a page restored by Back).
  // Before, it drew whatever the app last held — after Sign out or a lost
  // session that was the dev default: Microsoft alone, no Google, no
  // username form, until a refresh.
  useEffect(() => {
    void refresh();
    const again = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    const restored = (e: PageTransitionEvent) => {
      if (e.persisted) void refresh();
    };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    window.addEventListener('pageshow', restored);
    return () => {
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('pageshow', restored);
    };
  }, [refresh]);

  // A signed-in visitor landing on /sign-in (bookmark, back button) belongs in
  // the app, not staring at a login form.
  const { authenticated } = useAuth();
  useEffect(() => {
    if (authenticated) window.location.replace(landingFrom(params));
  }, [authenticated, params]);

  const devUsers = candidates.data?.items ?? [];
  const devDefault =
    devUsers.find((u) => u.email?.toLowerCase() === DEV_DEFAULT_EMAIL) ??
    devUsers.find((u) => u.is_super_admin) ??
    devUsers[0];

  async function pick(id: string) {
    setBusy(id);
    setLocalError(null);
    try {
      await devSignIn(id, remember);
      await refresh();
      window.location.replace(landingFrom(params));
    } catch (err) {
      setLocalError((err as Error).message || 'Could not sign in as that user.');
      setBusy(null);
    }
  }

  return (
    <div className="signin" ref={pageRef}>
      <IconSprite />
      {/* The brand's route — the line with stops from the wordmark — drawn
          across the whole page behind the card and traced in on load. The
          three stops are the product's three pillars in order (work orders →
          quotes → payments), placed outside the card's footprint so they stay
          visible: upper-left, below, upper-right. Purely atmospheric; hidden
          from AT. Each stop is two groups: the outer one carries the pointer
          offset, the inner one the entrance pop, so neither transform clobbers
          the other. */}
      <svg
        className="signin-route"
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
        focusable="false"
      >
        <path
          className="signin-route-line"
          pathLength={1}
          d="M-60 560 C140 560 230 260 420 290 C610 320 640 700 860 690 C1080 680 1100 260 1290 280 C1480 300 1500 560 1600 540"
        />
        <g className="signin-route-stops">
          {ROUTE_STOPS.map((stop) => (
            <g key={stop.icon} className="signin-stop" style={{ '--depth': stop.depth } as CSSProperties}>
              <g className="signin-stop-in">
                <circle cx={stop.x} cy={stop.y} r={20} />
                <svg
                  className="signin-stop-icon"
                  x={stop.x - 10}
                  y={stop.y - 10}
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                >
                  <use href={`#i-${stop.icon}`} />
                </svg>
              </g>
            </g>
          ))}
        </g>
      </svg>
      <div className="signin-card">
        {/* The wordmark IS the heading — it already says "the One". The h1 stays
            for assistive tech and the document outline; it is just not drawn. */}
        <ObiLogo className="signin-logo" />
        <h1 className="signin-title u-sr-only">OBI</h1>

        {(error || localError) && (
          <div className="signin-error" role="alert">
            <Icon name="alert" size={16} />
            <span>
              <b>{error ?? 'Sign-in failed'}</b>
              {(detail || localError) && <small>{detail ?? localError}</small>}
            </span>
          </div>
        )}

        {loading && <p className="signin-note">Checking your session…</p>}

        {!loading && (authMode === 'entra' || authMode === 'bypass') && (
          <>
            <button
              type="button"
              className="signin-ms"
              disabled={busy !== null || (authMode === 'bypass' && !devDefault)}
              onClick={() =>
                authMode === 'entra'
                  ? startMicrosoftSignIn(landingFrom(params), remember)
                  : devDefault && pick(devDefault.id)
              }
            >
              <MicrosoftMark />
              {busy && busy === devDefault?.id ? 'Signing in…' : 'Sign in with Microsoft'}
            </button>
          </>
        )}

        {/* 2026-11-30 · for people on a seamlessfm.com Google Workspace
            account; invite-only, matched by email (services/googleSignIn.ts). */}
        {!loading && googleSignIn && (
          <button
            type="button"
            className="signin-ms"
            disabled={busy !== null}
            onClick={() => startGoogleSignIn(landingFrom(params), remember)}
          >
            <GoogleMark />
            Sign in with Google
          </button>
        )}

        {!loading && (authMode === 'entra' || authMode === 'bypass' || testAccounts || passwordAccounts || googleSignIn) && (
          <label className="signin-remember">
            <input
              type="checkbox"
              checked={remember}
              disabled={busy !== null}
              onChange={(e) => {
                setRemember(e.target.checked);
                writeRemember(e.target.checked);
              }}
            />
            <span>Keep me signed in</span>
          </label>
        )}

        {!loading && (testAccounts || passwordAccounts) && (
          <TestAccountForm
            busy={busy !== null}
            onSignIn={async (username, password) => {
              setBusy('test');
              setLocalError(null);
              try {
                await passwordSignIn(username, password, remember);
                await refresh();
                window.location.replace(landingFrom(params));
              } catch (err) {
                setLocalError((err as Error).message || 'Could not sign in with that username and password.');
                setBusy(null);
                // A refused sign-in is a 401, and every 401 resets the session
                // state (AuthProvider) — which also dropped what /auth/me said
                // about this form, so it vanished after one wrong try.
                void refresh();
              }
            }}
          />
        )}

        {!loading && authMode === 'bypass' && (
          <>
            {/* Local bypass only: the account picker toggle. Nothing is said
                about the mode itself — a footnote that reads "development
                mode" is wrong the moment the API is merely slow to answer. */}
            {devUsers.length > 1 && (
              <div className="signin-dev">
                <span>
                  <button
                    type="button"
                    className="linkbtn"
                    onClick={() => setShowPicker((v) => !v)}
                  >
                    {showPicker ? 'Hide other accounts' : 'Sign in as someone else'}
                  </button>
                </span>
              </div>
            )}

            {showPicker && (
              <ul className="signin-users">
                {devUsers.map((u) => (
                  <li key={u.id}>
                    <button
                      type="button"
                      className="signin-user"
                      disabled={busy !== null}
                      onClick={() => pick(u.id)}
                    >
                      <span className="signin-avatar" aria-hidden="true">{initialsOf(u.name)}</span>
                      <span className="signin-user-meta">
                        <span className="signin-user-name">
                          {u.name}
                          {u.is_super_admin && <span className="signin-super">Super admin</span>}
                        </span>
                        <span className="signin-user-sub">
                          {u.email ?? '—'} · {roleLabel(u.role)}
                        </span>
                      </span>
                      {busy === u.id ? (
                        <Icon name="refresh" size={14} />
                      ) : (
                        <Icon name="arrow-r" size={14} />
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** UAT T1 · the test-account sign-in: a role code and the shared test
    password. 0167 · the same form signs in a person who has their own
    password (no Byblos Vista account), by their name or email. Drawn while
    the server says either is on. */
function TestAccountForm({
  busy,
  onSignIn,
}: {
  busy: boolean;
  onSignIn: (username: string, password: string) => void;
}) {
  // Elise, 2026-11-30: one wording for both ways in — a person's own
  // username (their name or email) or a test role code.
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  return (
    <form
      className="signin-test"
      onSubmit={(e) => {
        e.preventDefault();
        if (username.trim() && password) onSignIn(username.trim(), password);
      }}
    >
      <span className="signin-test-title">Sign in with a username</span>
      <input
        className="signin-test-input"
        aria-label="Username"
        placeholder="Username"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        value={username}
        onChange={(e) => setUsername(e.target.value)}
      />
      <input
        className="signin-test-input"
        type={showPassword ? 'text' : 'password'}
        aria-label="Password"
        placeholder="Password"
        autoComplete="current-password"
        autoCapitalize="none"
        spellCheck={false}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <label className="signin-remember">
        <input type="checkbox" checked={showPassword} onChange={(e) => setShowPassword(e.target.checked)} />
        <span>Show password</span>
      </label>
      <button type="submit" className="signin-test-go" disabled={busy || !username.trim() || !password}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}

/** Where the route's stops sit (viewBox units — each is a segment end of the
    path above) and how far each drifts with the pointer. Depth differs per stop
    so the drift reads as parallax rather than the whole group sliding. */
const ROUTE_STOPS: { x: number; y: number; icon: IconName; depth: string }[] = [
  { x: 420, y: 290, icon: 'wrench', depth: '22px' },
  { x: 860, y: 690, icon: 'file', depth: '14px' },
  { x: 1290, y: 280, icon: 'user-cog', depth: '28px' },
];

/** Google's "G". Brand-mandated colours — not themed, like the Microsoft mark. */
function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/** The four-square Microsoft mark. Brand-mandated flat colours — not themed. */
function MicrosoftMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 23 23" aria-hidden="true">
      <rect x="1" y="1" width="10" height="10" fill="#f25022" />
      <rect x="12" y="1" width="10" height="10" fill="#7fba00" />
      <rect x="1" y="12" width="10" height="10" fill="#00a4ef" />
      <rect x="12" y="12" width="10" height="10" fill="#ffb900" />
    </svg>
  );
}
