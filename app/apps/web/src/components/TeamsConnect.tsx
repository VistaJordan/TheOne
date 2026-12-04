/* 0210 · Connect Teams — a person lets OBI post to Teams from their own account.
   TeamsMenuItem sits in the account menu (drawn while a Teams group is on);
   TeamsConnectResult says how it went once Microsoft sends them back (?teams=). */

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { disconnectTeams, getTeamsMe, startTeamsConnect } from '../api/client';
import { ConfirmDialog } from './ConfirmDialog';
import { Icon } from './Icon';
import { Sheet, errText } from './ui/Sheet';

/** Off to Microsoft's sign-in; the browser leaves the page. */
export function useTeamsConnect() {
  return useMutation({
    mutationFn: startTeamsConnect,
    onSuccess: ({ url }) => window.location.assign(url),
  });
}

export function TeamsMenuItem() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['teams-me'], queryFn: getTeamsMe, staleTime: 60_000, retry: 0 });
  const connect = useTeamsConnect();
  const [asking, setAsking] = useState(false);
  const drop = useMutation({
    mutationFn: disconnectTeams,
    onSuccess: (me) => {
      qc.setQueryData(['teams-me'], me);
      setAsking(false);
    },
  });
  const me = q.data;
  if (!me || (!me.available && !me.account)) return null;
  const error = connect.error ?? drop.error;
  return (
    <>
      <button
        type="button"
        role="menuitem"
        className="tnav-menu-item"
        title={me.account ? `Connected as ${me.account}` : 'Your check-ins and check-outs are posted to Teams from your account'}
        disabled={connect.isPending}
        onClick={() => (me.account ? setAsking(true) : connect.mutate())}
      >
        <Icon name="msg" size={14} />
        {me.account ? 'Disconnect Teams' : 'Connect Teams'}
      </button>
      {error && <p className="afp-error" role="alert">{errText(error, 'That did not work.')}</p>}
      {/* data-tnav-menu: a click in it is not a click outside the menu. */}
      {asking && createPortal(
        <div data-tnav-menu="">
        <ConfirmDialog
          title="Disconnect Teams?"
          message="OBI stops posting your check-ins and check-outs to Teams. You can connect again at any time."
          confirmLabel="Disconnect"
          busy={drop.isPending}
          onConfirm={() => drop.mutate()}
          onCancel={() => setAsking(false)}
        />
        </div>,
        document.body,
      )}
    </>
  );
}

export function TeamsConnectResult() {
  const [params, setParams] = useSearchParams();
  const result = params.get('teams');
  if (!result) return null;
  const ok = result === 'connected';
  const close = () => {
    const next = new URLSearchParams(params);
    next.delete('teams');
    setParams(next, { replace: true });
  };
  return (
    <Sheet
      title={ok ? 'Teams is connected' : 'Teams was not connected'}
      icon={ok ? 'check-circle' : 'alert-circle'}
      wide={false}
      onClose={close}
      footer={<button type="button" className="btn btn-primary" onClick={close}>OK</button>}
    >
      <p>{ok ? 'Your check-ins and check-outs are now posted to Teams from your account.' : `${result}.`}</p>
    </Sheet>
  );
}
