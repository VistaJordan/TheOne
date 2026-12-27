import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useLocation, useSearchParams, type URLSearchParamsInit } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { ONE_TIME_PARAMS, queryToKeep, readTab, rememberedQuery, tabKey, writeTab } from '../lib/tabStore';

/** useState for a filter, remembered for this browser tab (lib/tabStore.ts).
    `linked`: a link already said what to show, so nothing is read back and
    nothing is written over what the person had. */
export function useTabState<T>(name: string, initial: T | (() => T), linked = false): [T, Dispatch<SetStateAction<T>>] {
  const { actingAs } = useAuth();
  const key = tabKey(actingAs?.id, name);
  const [value, setValue] = useState<T>(() => {
    const kept = linked ? undefined : readTab<T>(key);
    return kept !== undefined ? kept : initial instanceof Function ? initial() : initial;
  });
  // Written when it changes, never on opening: a default (today's dates) is
  // worked out afresh each time.
  const last = useRef(value);
  useEffect(() => {
    if (Object.is(last.current, value)) return;
    last.current = value;
    if (!linked) writeTab(key, value);
  }, [key, linked, value]);
  return [value, setValue];
}

/** useSearchParams for a page whose filters ride in the address. Opened with
    a bare address (the top bar, a "Back to …" link) it puts back the filters
    this browser tab last had; an address with filters of its own wins. */
export function useTabSearchParams(
  name: string,
  oneTime: readonly string[] = ONE_TIME_PARAMS,
): [URLSearchParams, (next: URLSearchParamsInit, opts?: { replace?: boolean }) => void] {
  const { actingAs } = useAuth();
  const key = tabKey(actingAs?.id, name);
  const [sp, setSp] = useSearchParams();
  // Set by this page's own changes, so "Clear filters" is not undone.
  const own = (useLocation().state as { ownFilters?: boolean } | null)?.ownFilters === true;
  const current = sp.toString();
  const restored = rememberedQuery(current, own, current === '' && !own ? readTab<string>(key) : undefined);
  const effective = useMemo(() => new URLSearchParams(restored || current), [restored, current]);
  const set = (next: URLSearchParamsInit, opts?: { replace?: boolean }) =>
    setSp(next, { ...opts, state: { ownFilters: true } });
  useEffect(() => {
    if (restored) {
      setSp(new URLSearchParams(restored), { replace: true, state: { ownFilters: true } });
      return;
    }
    const keep = queryToKeep(current, oneTime);
    if (keep !== null) writeTab(key, keep);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the address
  }, [key, restored, current]);
  return [effective, set];
}
