// The person's own order of the rows on the Work Orders list (Elise,
// 2026-12-20). Dragging a row moves it; the order is kept in user_pref
// `wo.row_order` (shared rowOrder.ts), which the API reads when the list asks
// for `manual_order`, so it follows the person to any machine and changes
// nobody else's list. **Reset order** empties it: back to Due Date.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { cleanRowOrder, ROW_ORDER_PREF_KEY } from '@theone/shared';
import { getUserPref, setUserPref } from '../api/client';

const QUERY_KEY = ['pref', ROW_ORDER_PREF_KEY] as const;

export function useRowOrder() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => cleanRowOrder((await getUserPref<unknown>(ROW_ORDER_PREF_KEY)).value),
    staleTime: 60_000,
  });

  const save = useMutation({
    mutationFn: (next: string[]) => setUserPref(ROW_ORDER_PREF_KEY, next.length ? next : null),
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey: QUERY_KEY });
      const prev = qc.getQueryData<string[]>(QUERY_KEY);
      qc.setQueryData(QUERY_KEY, next);
      return { prev };
    },
    onError: (_e, _next, ctx) => {
      if (ctx?.prev) qc.setQueryData(QUERY_KEY, ctx.prev);
    },
    // The API reads the saved order, so the list is asked again once it is in.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: QUERY_KEY });
      void qc.invalidateQueries({ queryKey: ['work-orders'] });
    },
  });

  return {
    order: q.data ?? [],
    current: () => qc.getQueryData<string[]>(QUERY_KEY) ?? q.data ?? [],
    /** A new order; an empty list puts the rows back by Due Date. */
    setOrder: (next: string[]) => save.mutate(next),
  };
}
