// The person's own order of the groups on a grouped Work Orders list (Elise,
// 2026-12-14). Dragging a group's heading moves it; the order is kept per
// grouping field in user_pref `wo.group_order` (shared groupOrder.ts), so it
// follows the person to any machine and changes nobody else's list.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { cleanGroupOrders, GROUP_ORDER_PREF_KEY } from '@theone/shared';
import { getUserPref, setUserPref } from '../api/client';

const QUERY_KEY = ['pref', GROUP_ORDER_PREF_KEY] as const;

export function useGroupOrders() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => cleanGroupOrders((await getUserPref<unknown>(GROUP_ORDER_PREF_KEY)).value),
    staleTime: 60_000,
  });

  const save = useMutation({
    mutationFn: (next: Record<string, string[]>) => setUserPref(GROUP_ORDER_PREF_KEY, next),
    // Drawn at once; a failed save puts the order back as the server has it.
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey: QUERY_KEY });
      const prev = qc.getQueryData<Record<string, string[]>>(QUERY_KEY);
      qc.setQueryData(QUERY_KEY, next);
      return { prev };
    },
    onError: (_e, _next, ctx) => {
      if (ctx?.prev) qc.setQueryData(QUERY_KEY, ctx.prev);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: QUERY_KEY }),
  });

  const current = () => qc.getQueryData<Record<string, string[]>>(QUERY_KEY) ?? q.data ?? {};
  return {
    /** Read before the list is asked for, so the first page is in the order. */
    ready: q.isSuccess || q.isError,
    orders: q.data ?? {},
    /** A new order for one grouping field; an empty list puts it back to the usual order. */
    setOrder: (field: string, order: string[]) => {
      const next = { ...current() };
      if (order.length) next[field] = order;
      else delete next[field];
      save.mutate(next);
    },
  };
}
