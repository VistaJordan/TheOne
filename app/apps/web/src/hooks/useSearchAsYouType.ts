import { useEffect, useRef } from 'react';
import { useDebounced } from './useDebounced';

/** A list's search box filters as it is typed (Elise, 2026-12-01): a short
    pause after the last key applies the text, with no Enter and no click
    away. `current` is the search the list is showing now; `apply` sets it
    (null = cleared). Enter and blur may still apply at once. */
export function useSearchAsYouType(text: string, current: string, apply: (search: string | null) => void, delayMs = 300): void {
  const debounced = useDebounced(text, delayMs);
  const latest = useRef({ current, apply });
  latest.current = { current, apply };
  useEffect(() => {
    const next = debounced.trim();
    if (next !== latest.current.current) latest.current.apply(next || null);
  }, [debounced]);
}
