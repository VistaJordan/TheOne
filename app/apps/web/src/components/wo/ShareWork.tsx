/* Share a work order (0284, Elise 2026-12-30): from its header, or for the rows
   ticked on the Work Orders list, with one or several people, as a viewer or an
   editor. The header's dialog also lists who has it already, to change or
   remove; the list's only adds. */

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  WO_SHARE_ACCESS,
  WO_SHARE_ACCESS_HINT,
  WO_SHARE_ACCESS_LABEL,
  WO_SHARE_MAX_ORDERS,
  WO_SHARE_MAX_PEOPLE,
  WO_SHARE_PERM_KEY,
  type WoShareAccess,
} from '@theone/shared';
import { getWoSharePeople, getWoShares, shareWorkOrders, unshareWorkOrder } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { Icon } from '../Icon';
import { Sheet, errText } from '../ui/Sheet';

const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function ShareDialog({ ids, name, onClose, onShared }: {
  ids: string[];
  /** The one work order's number, from its header; undefined = the ticked rows. */
  name?: string;
  onClose: () => void;
  onShared?: (text: string) => void;
}) {
  const qc = useQueryClient();
  const [picked, setPicked] = useState<string[]>([]);
  const [access, setAccess] = useState<WoShareAccess>('viewer');
  const [find, setFind] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const people = useQuery({ queryKey: ['wo-share-people'], queryFn: getWoSharePeople, retry: 0 });
  const one = name !== undefined;
  const sharesKey = ['wo-shares', ids[0]];
  const shares = useQuery({ queryKey: sharesKey, queryFn: () => getWoShares(ids[0]), enabled: one, retry: 0 });
  const current = shares.data?.items ?? [];

  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    const has = new Set((shares.data?.items ?? []).map((s) => s.principal_id));
    return (people.data?.items ?? []).filter((p) => !has.has(p.id)).filter((p) => !q || `${p.name} ${p.role_label ?? ''}`.toLowerCase().includes(q));
  }, [people.data, shares.data, find]);

  const share = useMutation({
    mutationFn: (b: { people: string[]; access: WoShareAccess }) => shareWorkOrders({ ids, ...b }),
    onSuccess: (r, b) => {
      setProblem(null);
      setPicked([]);
      void qc.invalidateQueries({ queryKey: ['wo-shares'] });
      const text = r.changed === 0
        ? `Already shared that way with ${count(b.people.length, 'person', 'people')}`
        : `Shared with ${count(b.people.length, 'person', 'people')}`;
      if (one) setDone(text);
      else {
        onShared?.(text);
        onClose();
      }
    },
    onError: (e) => { setDone(null); setProblem(errText(e, 'Could not share it')); },
  });
  const remove = useMutation({
    mutationFn: (person: string) => unshareWorkOrder(ids[0], person),
    onSuccess: () => { setProblem(null); setDone(null); void qc.invalidateQueries({ queryKey: ['wo-shares'] }); },
    onError: (e) => { setDone(null); setProblem(errText(e, 'Could not remove that person')); },
  });
  const busy = share.isPending || remove.isPending;
  const tooMany = ids.length > WO_SHARE_MAX_ORDERS;
  const tooManyPeople = picked.length > WO_SHARE_MAX_PEOPLE;
  const toggle = (id: string) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));

  return (
    <Sheet
      title={one ? `Share ${name}` : `Share ${count(ids.length, 'work order', 'work orders')}`}
      icon="user-plus"
      onClose={onClose}
      wide={false}
      problem={
        problem ??
        (tooMany ? `Up to ${WO_SHARE_MAX_ORDERS} work orders at once: tick fewer rows.` : tooManyPeople ? `Up to ${WO_SHARE_MAX_PEOPLE} people at once.` : null)
      }
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>{one ? 'Close' : 'Cancel'}</button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || picked.length === 0 || tooMany || tooManyPeople}
            onClick={() => share.mutate({ people: picked, access })}
          >
            {share.isPending ? 'Sharing…' : picked.length > 0 ? `Share with ${count(picked.length, 'person', 'people')}` : 'Share'}
          </button>
        </>
      }
    >
      {one && current.length > 0 && (
        <div className="wshare-now">
          <span className="lbl">Shared with</span>
          <ul>
            {current.map((s) => (
              <li key={s.principal_id}>
                <span className="wshare-who" title={s.shared_by ? `Shared by ${s.shared_by}` : undefined}>
                  <b>{s.name}</b>
                  {s.role_label && <small>{s.role_label}</small>}
                </span>
                <select
                  className="fld"
                  aria-label={`What ${s.name} can do`}
                  value={s.access}
                  disabled={busy}
                  onChange={(e) => { setDone(null); share.mutate({ people: [s.principal_id], access: e.target.value as WoShareAccess }); }}
                >
                  {WO_SHARE_ACCESS.map((a) => <option key={a} value={a}>{WO_SHARE_ACCESS_LABEL[a]}</option>)}
                </select>
                <button type="button" className="icon-btn" disabled={busy} onClick={() => remove.mutate(s.principal_id)} title={`Stop sharing with ${s.name}`} aria-label={`Stop sharing with ${s.name}`}>
                  <Icon name="x" size={14} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="wshare-pick">
        <label className="lbl" htmlFor="wshare-find">{one && current.length > 0 ? 'Add people' : 'People'}</label>
        <input id="wshare-find" className="fld" autoFocus placeholder="Search a name" value={find} onChange={(e) => setFind(e.target.value)} />
        <div className="wshare-list" role="group" aria-label="People">
          {people.isLoading && <p>Loading people…</p>}
          {people.isError && <p role="alert">{errText(people.error, 'The people list could not be loaded')}</p>}
          {people.isSuccess && shown.length === 0 && <p>Nobody by that name</p>}
          {shown.map((p) => (
            <label key={p.id}>
              <input type="checkbox" checked={picked.includes(p.id)} disabled={busy} onChange={() => toggle(p.id)} />
              <span>{p.name}</span>
              {p.role_label && <small>{p.role_label}</small>}
            </label>
          ))}
        </div>
      </div>
      <fieldset className="wshare-access">
        <legend className="lbl">They are</legend>
        {WO_SHARE_ACCESS.map((a) => (
          <label key={a} className={access === a ? 'is-on' : ''}>
            <input type="radio" name="wshare-access" checked={access === a} disabled={busy} onChange={() => setAccess(a)} />
            <span><b>{WO_SHARE_ACCESS_LABEL[a]}</b><small>{WO_SHARE_ACCESS_HINT[a]}</small></span>
          </label>
        ))}
      </fieldset>
      <p className="hint">Someone who already has the work order keeps what they can do on it.</p>
      {done && <p className="wshare-done" role="status"><Icon name="check" size={12} />{done}</p>}
    </Sheet>
  );
}

/** The header's button. */
export function ShareWoButton({ woId, name }: { woId: string; name: string }) {
  const { can } = useAuth();
  const [open, setOpen] = useState(false);
  if (!can(WO_SHARE_PERM_KEY, 'edit')) return null;
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)} title="Give other people this work order, to read or to work on">
        <Icon name="user-plus" size={14} />
        Share
      </button>
      {open && <ShareDialog ids={[woId]} name={name} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The bulk bar's button. */
export function BulkShareButton({ ids, disabled, onShared }: { ids: string[]; disabled?: boolean; onShared: (text: string) => void }) {
  const { can } = useAuth();
  const [open, setOpen] = useState(false);
  if (!can(WO_SHARE_PERM_KEY, 'edit')) return null;
  return (
    <>
      <button type="button" className="bulk-btn" disabled={disabled} onClick={() => setOpen(true)} title="Give other people the selected work orders, to read or to work on">
        <Icon name="user-plus" size={14} />
        Share
      </button>
      {open && <ShareDialog ids={ids} onClose={() => setOpen(false)} onShared={onShared} />}
    </>
  );
}
