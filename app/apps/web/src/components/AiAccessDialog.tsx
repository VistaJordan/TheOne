/* 0258 · Admin › Users › AI access: may this person connect their own Claude or
   ChatGPT to OBI, and what can it read. Reading is all it can do, so there is
   nothing to choose about changing. */

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AI_DEFAULT_AREAS, type AiAccessDetail, type AiArea } from '@theone/shared';
import { disconnectAiApp, getAiAccess, setAiAccess } from '../api/client';
import { AiApps, AiAreaTicks } from './AiAreas';
import { Sheet, errText, stampText } from './ui/Sheet';

export function AiAccessDialog({ user, onClose }: { user: { id: string; name: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const key = ['admin-ai-access', user.id];
  const q = useQuery({ queryKey: key, queryFn: () => getAiAccess(user.id) });
  const d = q.data;
  const [draft, setDraft] = useState<{ enabled: boolean; areas: AiArea[] } | null>(null);
  const v = draft ?? { enabled: d?.enabled ?? false, areas: d?.areas ?? [] };

  const landed = (next: AiAccessDetail) => {
    qc.setQueryData(key, next);
    void qc.invalidateQueries({ queryKey: ['admin-ai-access'], exact: true });
  };
  const save = useMutation({ mutationFn: () => setAiAccess(user.id, v), onSuccess: (next) => { landed(next); onClose(); } });
  const drop = useMutation({ mutationFn: (cid: string) => disconnectAiApp(user.id, cid), onSuccess: landed });
  const busy = save.isPending || drop.isPending;
  const err = save.error ?? drop.error ?? q.error;

  return (
    <Sheet
      title={`AI access · ${user.name}`}
      icon="sparkle"
      onClose={onClose}
      problem={err ? errText(err, 'Could not save the AI access.') : v.enabled && v.areas.length === 0 ? 'Tick at least one thing to read.' : null}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={busy || !d || !draft || (v.enabled && v.areas.length === 0)} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      {!d ? (
        !q.isError && <p className="psets-hint">Loading…</p>
      ) : (
        <div className="ai-dialog">
          <label className="sw">
            <input
              type="checkbox"
              checked={v.enabled}
              disabled={busy}
              onChange={(e) => setDraft({ enabled: e.target.checked, areas: v.areas.length > 0 ? v.areas : [...AI_DEFAULT_AREAS] })}
            />
            <span className="sw-track" aria-hidden="true" />
            <span>Can connect Claude or ChatGPT to OBI</span>
          </label>
          <p className="psets-p">
            It only reads: it can never change, approve or send anything. It sees at most what {user.name} sees in OBI, less
            whatever is not ticked here.
          </p>
          <AiAreaTicks value={v.areas} disabled={!v.enabled || busy} onChange={(areas) => setDraft({ ...v, areas })} />
          {draft && !draft.enabled && d.connections.length > 0 && (
            <p className="psets-warn">Saving disconnects {d.connections.length === 1 ? d.connections[0]!.platform_name : `${d.connections.length} connected apps`} right away.</p>
          )}
          {d.connections.length > 0 && (
            <>
              <h3 className="ai-h">Connected apps</h3>
              <AiApps items={d.connections} busy={busy} onDisconnect={(id) => drop.mutate(id)} />
            </>
          )}
          {d.recent.length > 0 && (
            <>
              <h3 className="ai-h">What it read lately <small>{d.used_today} of {d.daily_limit} look-ups today</small></h3>
              <ul className="ai-recent">
                {d.recent.map((r, i) => (
                  <li key={`${r.at}-${i}`} className={r.ok ? undefined : 'is-no'}><time>{stampText(r.at)}</time><span>{r.summary}</span></li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}
