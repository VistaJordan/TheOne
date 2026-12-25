import { useQuery } from '@tanstack/react-query';
import type { HoloState } from '@theone/shared';
import { getHoloState } from '../api/client';
import { useAuth } from '../auth/AuthProvider';

/** Whether this person sees Holo, and what the Innovation inbox is to them. */
export function useHoloState(): HoloState | undefined {
  const { user, actingAs } = useAuth();
  return useQuery({
    queryKey: ['holo', 'state', user?.id ?? null, actingAs?.id ?? null],
    queryFn: getHoloState,
    enabled: !!user,
    staleTime: 60_000,
    retry: 0,
  }).data;
}
