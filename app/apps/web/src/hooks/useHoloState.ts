import { useQuery } from '@tanstack/react-query';
import type { HoloState } from '@theone/shared';
import { getHoloState } from '../api/client';
import { useAuth } from '../auth/AuthProvider';

const OFF: HoloState = { visible: false, inbox: 'none', needs: 0, open: 0, unread: 0, pictures: false };

/** Whether this person sees Komobi, and what the Innovation inbox is to them.
    Undefined until known; when it cannot be known, no Komobi (the assistant's
    own button shows instead). */
export function useHoloState(): HoloState | undefined {
  const { user, actingAs } = useAuth();
  const q = useQuery({
    queryKey: ['holo', 'state', user?.id ?? null, actingAs?.id ?? null],
    queryFn: getHoloState,
    enabled: !!user,
    staleTime: 60_000,
    retry: 0,
  });
  return q.data ?? (q.isError ? OFF : undefined);
}
