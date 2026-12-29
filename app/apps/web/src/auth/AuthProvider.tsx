// Session state for the whole app — one source of truth for "who am I".
//
// Replaces lib/actor.ts, which pinned an arbitrary principal id in localStorage
// and sent it as a header. Identity now lives in an httpOnly cookie the browser
// cannot read, so the only way to learn it is to ask the server.
//
// Permissions (0015) ride on the session too: `can` answers for the ACTING
// principal, admin console included, so "Viewing as" shows exactly what that
// person sees. Only super admins can impersonate, so following the acting
// principal only ever narrows what is on screen; the API still checks the real
// user on every admin write, and the top-bar switcher (the way back) reads the
// real user too.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { mayOpenApprovals, permAllows, type PermAction } from '@theone/shared';
import { turnPopupsOff } from '../lib/popups';
import {
  getMe,
  setUnauthorizedHandler,
  signOut as apiSignOut,
  startImpersonating as apiStartImpersonating,
  stopImpersonating as apiStopImpersonating,
  type AuthMode,
  type MeResponse,
  type SessionUser,
} from '../api/client';

export type Can = (key: string, action: PermAction) => boolean;

interface AuthState {
  loading: boolean;
  authenticated: boolean;
  authMode: AuthMode;
  /** UAT T1 · the test-account form is switched on on this server. */
  testAccounts: boolean;
  /** 0167 · the password form has someone to sign in. */
  passwordSignIn: boolean;
  /** Sign in with Google is set up on the server. */
  googleSignIn: boolean;
  /** 0167 · the signed-in person signs in with a password. */
  hasPassword: boolean;
  /** 0256 · the client dashboards this person may open. */
  reports: string[];
  /** The human who signed in. Only the "Viewing as" switcher keys off this. */
  user: SessionUser | null;
  /** Who the app behaves as — differs from `user` only while impersonating. */
  actingAs: SessionUser | null;
  isImpersonating: boolean;
  /** May the ACTING principal do this? The same resolver the API runs. */
  can: Can;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
  impersonate: (principalId: string) => Promise<void>;
  stopImpersonating: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

const EMPTY: MeResponse = {
  authenticated: false,
  auth_mode: 'bypass',
  user: null,
  acting_as: null,
};

/** The session gone, the server's sign-in settings kept. */
function signedOut(prev: MeResponse): MeResponse {
  return { ...prev, authenticated: false, user: null, acting_as: null, is_impersonating: false, has_password: false };
}

function canFor(u: SessionUser | null): Can {
  if (!u) return () => false;
  const perms = u.perms ?? { role: {}, overrides: {} };
  const superAdmin = u.is_super_admin;
  return (key, action) =>
    permAllows(perms, key, action, superAdmin) ||
    // 2026-12-29 · the Approvals page also opens for someone who decides a kind
    // only on the work orders they are assigned to.
    (key === 'approvals' && action === 'view' && mayOpenApprovals(perms, superAdmin));
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeResponse>(EMPTY);
  const [loading, setLoading] = useState(true);
  const queryClient = useQueryClient();

  const refresh = useCallback(async () => {
    try {
      setMe(await getMe());
    } catch {
      // A network failure is not a signed-out user, but from the UI's point of
      // view there is nothing useful to render either way. Keep the sign-in
      // settings already known (auth mode, Google, password form).
      setMe(signedOut);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Any 401 from any call anywhere collapses the session immediately, so a
  // disabled account stops seeing stale data on the very next request.
  // Elise, 2026-12-18 · it used to reset to EMPTY, whose auth_mode is
  // 'bypass': the sign-in page then drew the dev picker's button, asked
  // /auth/dev-candidates (404 in production) and left "Sign in with
  // Microsoft" disabled until a refresh. Keep the server's sign-in settings
  // and re-read /auth/me (which answers a signed-out caller with a 200).
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setMe(signedOut);
      void refresh();
    });
    return () => setUnauthorizedHandler(null);
  }, [refresh]);

  const value = useMemo<AuthState>(() => {
    const actingAs = me.acting_as ?? me.user;
    return {
      loading,
      authenticated: me.authenticated,
      authMode: me.auth_mode,
      testAccounts: Boolean(me.test_accounts),
      passwordSignIn: Boolean(me.password_sign_in),
      googleSignIn: Boolean(me.google_sign_in),
      hasPassword: Boolean(me.has_password),
      reports: me.reports ?? [],
      user: me.user,
      actingAs,
      isImpersonating: Boolean(me.is_impersonating),
      can: canFor(actingAs),
      refresh,
      signOut: async () => {
        // 2026-12-20 · this browser stops showing this person's pop-ups
        // (asked while the session still exists, so the server forgets it).
        await turnPopupsOff();
        const res = await apiSignOut().catch(() => null);
        // Not EMPTY: its auth_mode is 'bypass', which drew the dev picker's
        // button with no Google or username sign-in (Elise, 2026-12-18).
        setMe(signedOut);
        // Ending our session but not Microsoft's makes "sign out, sign in" look
        // broken: it silently returns the same account.
        if (res?.microsoft_logout_url) {
          window.location.href = res.microsoft_logout_url;
        } else {
          window.location.href = '/sign-in';
        }
      },
      // Elise, 2026-12-08 · everything cached belongs to the person viewed
      // before: the field catalogue (every Client / Comp / FM filter), the
      // lists, the counts. Reset it so each screen reloads as the new person —
      // otherwise a By-entity person shows the super admin's clients for minutes.
      impersonate: async (principalId: string) => {
        await apiStartImpersonating(principalId);
        await refresh();
        await queryClient.resetQueries();
      },
      stopImpersonating: async () => {
        await apiStopImpersonating();
        await refresh();
        await queryClient.resetQueries();
      },
    };
  }, [loading, me, refresh, queryClient]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** 2026-12-27 · what is inside may be read and nothing else (a work order
    opened through Site history): every right but view is off, and so is what a
    role code alone allows. The API refuses the same writes. */
export function ViewOnly({ on, children }: { on: boolean; children: ReactNode }) {
  const auth = useAuth();
  const value = useMemo<AuthState>(() => {
    if (!on || !auth.actingAs) return auth;
    const actingAs: SessionUser = {
      ...auth.actingAs,
      role: null,
      perms: { ...(auth.actingAs.perms ?? { role: {}, overrides: {} }), view_only: true },
    };
    return { ...auth, actingAs, can: canFor(actingAs) };
  }, [on, auth]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** Convenience for the many places that only care about the effective role. */
export function useActingRole(): string | null {
  return useAuth().actingAs?.role ?? null;
}

/** True inside a work order opened to read only (`ViewOnly`). */
export function useViewOnly(): boolean {
  return useAuth().actingAs?.perms?.view_only === true;
}

/** The permission check for the ACTING principal, on its own. */
export function useCan(): Can {
  return useAuth().can;
}
