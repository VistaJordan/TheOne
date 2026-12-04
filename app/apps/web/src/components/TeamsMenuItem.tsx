/* 0212 · In the account menu: turn one's own Teams messages off, or on again.
   Drawn only for someone whose messages a group is taking. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getTeamsMe, pauseTeams } from '../api/client';
import { Icon } from './Icon';

export function TeamsMenuItem() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['teams-me'], queryFn: getTeamsMe, staleTime: 60_000, retry: 0 });
  const m = useMutation({ mutationFn: pauseTeams, onSuccess: (me) => qc.setQueryData(['teams-me'], me) });
  if (!q.data?.available) return null;
  const { paused } = q.data;
  return (
    <button
      type="button"
      role="menuitem"
      className="tnav-menu-item"
      title={paused ? 'Your check-ins and check-outs are not posted to Teams' : 'Your check-ins and check-outs are posted to Teams from your account'}
      disabled={m.isPending}
      onClick={() => m.mutate(!paused)}
    >
      <Icon name="msg" size={14} />
      {paused ? 'Turn on Teams messages' : 'Turn off Teams messages'}
    </button>
  );
}
