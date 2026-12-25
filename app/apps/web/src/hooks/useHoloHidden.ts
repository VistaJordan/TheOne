// Hide Komobi (Elise, 2026-12-25): Komobi leaves the page and waits as a small
// button in the top bar. The person's own choice (user_pref `holo.hidden`), so
// it follows them to any computer.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getUserPref, setUserPref } from '../api/client';

export const HOLO_HIDDEN_PREF_KEY = 'holo.hidden';
const QUERY_KEY = ['pref', HOLO_HIDDEN_PREF_KEY] as const;

/** `hidden` is undefined until known, so Komobi does not appear and then leave.
    A choice that cannot be read shows Komobi. */
export function useHoloHidden(enabled: boolean): { hidden: boolean | undefined; setHidden: (next: boolean) => void } {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => (await getUserPref<unknown>(HOLO_HIDDEN_PREF_KEY)).value === true,
    enabled,
    staleTime: 60_000,
    retry: 0,
  });
  const save = useMutation({
    mutationFn: (next: boolean) => setUserPref(HOLO_HIDDEN_PREF_KEY, next),
    // Moves at once; a failed save puts Komobi back where the server has her.
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey: QUERY_KEY });
      qc.setQueryData(QUERY_KEY, next);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return { hidden: q.data ?? (q.isError ? false : undefined), setHidden: (next) => save.mutate(next) };
}
