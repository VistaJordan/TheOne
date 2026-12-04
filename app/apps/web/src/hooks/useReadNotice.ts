import { useQueryClient } from '@tanstack/react-query';
import type { WoNotification } from '@theone/shared';
import { markNotices } from '../api/client';
import { useAuth } from '../auth/AuthProvider';

/** Elise, 2026-12-04 · clicking a notification marks it read, wherever it is
    listed on a work order. Only the person's own: somebody else's stays as it is. */
export function useReadNotice(woId: string): (n: WoNotification) => void {
  const qc = useQueryClient();
  const { actingAs } = useAuth();
  return (n) => {
    if (n.read || n.recipient.id !== actingAs?.id) return;
    markNotices({ read: true, items: [{ source: n.source, id: n.id }] })
      .then(() => {
        void qc.invalidateQueries({ queryKey: ['notices'] });
        void qc.invalidateQueries({ queryKey: ['wo-notifications', woId] });
      })
      .catch(() => undefined);
  };
}
