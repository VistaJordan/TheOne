// Pinned work orders (Elise, 2026-11-30). A person pins a work order from its
// page (Pin in the header) and it stays as a tab along the bottom of every
// screen, like the sheet tabs of a spreadsheet; a click opens it on Overview.
// The list is the person's own (user_pref `wo.pins`), so it follows them to
// any machine; it holds the WO # and a label to draw, nothing else.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getUserPref, setUserPref } from '../api/client';

export const WO_PINS_PREF_KEY = 'wo.pins';
/** More tabs than this stop being a shortcut. */
export const WO_PINS_MAX = 30;

export interface WoPin {
  /** The WO # — the page's address. */
  wo: string;
  /** What the tab says under the number (the client, else the title). */
  label: string | null;
}

const QUERY_KEY = ['pref', WO_PINS_PREF_KEY] as const;

/** A stored value of any shape read as a clean list (unknown entries and
    repeats dropped, at most WO_PINS_MAX). Pure, exported for the test. */
export function cleanPins(value: unknown): WoPin[] {
  if (!Array.isArray(value)) return [];
  const out: WoPin[] = [];
  const seen = new Set<string>();
  for (const v of value) {
    if (!v || typeof v !== 'object') continue;
    const wo = typeof (v as { wo?: unknown }).wo === 'string' ? (v as { wo: string }).wo.trim() : '';
    if (wo === '' || seen.has(wo)) continue;
    seen.add(wo);
    const label = (v as { label?: unknown }).label;
    out.push({ wo, label: typeof label === 'string' && label.trim() !== '' ? label.trim() : null });
    if (out.length >= WO_PINS_MAX) break;
  }
  return out;
}

/** Pins after pinning one: a work order already pinned keeps its place (its
    label refreshed); a new one goes at the end; the oldest falls off past the
    cap. Pure. */
export function withPin(pins: WoPin[], pin: WoPin): WoPin[] {
  const i = pins.findIndex((p) => p.wo === pin.wo);
  if (i >= 0) return pins.map((p, j) => (j === i ? { ...p, label: pin.label ?? p.label } : p));
  const next = [...pins, pin];
  return next.length > WO_PINS_MAX ? next.slice(next.length - WO_PINS_MAX) : next;
}

export function withoutPin(pins: WoPin[], wo: string): WoPin[] {
  return pins.filter((p) => p.wo !== wo);
}

export function useWoPins() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => cleanPins((await getUserPref<unknown>(WO_PINS_PREF_KEY)).value),
    staleTime: 60_000,
  });
  const pins = q.data ?? [];

  const save = useMutation({
    mutationFn: (next: WoPin[]) => setUserPref(WO_PINS_PREF_KEY, next),
    // Drawn at once; a failed save puts the list back as the server has it.
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey: QUERY_KEY });
      const prev = qc.getQueryData<WoPin[]>(QUERY_KEY);
      qc.setQueryData(QUERY_KEY, next);
      return { prev };
    },
    onError: (_e, _next, ctx) => {
      if (ctx?.prev) qc.setQueryData(QUERY_KEY, ctx.prev);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: QUERY_KEY }),
  });

  const current = () => qc.getQueryData<WoPin[]>(QUERY_KEY) ?? pins;
  return {
    pins,
    loaded: q.isSuccess,
    isPinned: (wo: string) => pins.some((p) => p.wo === wo),
    pin: (pin: WoPin) => save.mutate(withPin(current(), pin)),
    unpin: (wo: string) => save.mutate(withoutPin(current(), wo)),
    /** Several at once (the list's bulk bar), saved as one write. */
    pinMany: (list: WoPin[]) => save.mutate(list.reduce(withPin, current())),
    unpinMany: (wos: string[]) => save.mutate(current().filter((p) => !wos.includes(p.wo))),
    move: (from: number, to: number) => {
      const list = [...current()];
      if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return;
      const [item] = list.splice(from, 1);
      list.splice(to, 0, item);
      save.mutate(list);
    },
  };
}
