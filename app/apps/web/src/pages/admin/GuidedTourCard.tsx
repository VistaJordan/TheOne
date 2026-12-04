// 0172 · Admin › Settings › Guided tour (Elise, 2026-11-30). One switch: on,
// every dispatcher (OM Under Probation, OM, Senior OM), ATL, TL and AM is
// walked through the pages and work-order tabs their role can see the next
// time they open OBI. Turning it on again shows it to everyone again. Admins
// and super admins never get it. Below the switch: who has finished or
// skipped it since it was turned on.

import { OBI_TIME_ZONE, easternDate } from '@theone/shared';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminPermKey } from '@theone/shared';
import { Icon } from '../../components/Icon';
import { useAuth } from '../../auth/AuthProvider';
import { ApiRequestError, getTourOverview, setTourEnabled } from '../../api/client';

const when = (iso: string) => easternDate(iso).toLocaleString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function GuidedTourCard() {
  const qc = useQueryClient();
  const { can } = useAuth();
  const canEdit = can(adminPermKey('settings'), 'edit');
  const q = useQuery({ queryKey: ['admin-tour'], queryFn: getTourOverview, retry: 0 });
  const [error, setError] = useState<string | null>(null);
  const [showPeople, setShowPeople] = useState(false);
  const flip = useMutation({
    mutationFn: (on: boolean) => setTourEnabled(on),
    onSuccess: (next) => {
      setError(null);
      qc.setQueryData(['admin-tour'], next);
    },
    onError: (err) => setError(err instanceof ApiRequestError ? err.message : 'The change did not save'),
  });

  const o = q.data;
  const on = o?.settings.enabled === true;
  const people = o?.people ?? [];
  const seen = people.filter((p) => p.outcome).length;

  return (
    <section className="card adm-cico sp-card">
      <div className="card-head">
        <Icon name="info" size={14} />
        <h3 className="card-title">Guided tour</h3>
        <span className="card-meta">
          {!o ? '' : on ? `on since ${o.settings.since ? when(o.settings.since) : '—'} · ${seen} of ${people.length} seen` : 'off'}
        </span>
      </div>
      <p className="adm-cico-note">
        When this is on, dispatchers (OM Under Probation, OM and Senior OM), ATLs, TLs and AMs get a short walk-through
        the next time they open OBI. It shows the pages and work-order tabs their role can see, one at a time, and they
        click <b>Next</b> to move on. Each person sees it once. Turning it off and on again shows it to everyone again.
        Admins and super admins never get it. Anyone in those roles can take it again with <b>Take a tour</b> beside the
        search box.
      </p>

      {q.isLoading && <div className="empty-flat">Loading…</div>}
      {q.isError && <div className="empty-flat">Could not load the guided tour settings.</div>}
      {error && (
        <div className="callout adm-cico-err" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}

      {o && (
        <>
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={`Guided tour: ${on ? 'on' : 'off'}`}
            className={`intg-switch${on ? ' is-on' : ''}`}
            disabled={!canEdit || flip.isPending}
            title={canEdit ? (on ? 'Turn off' : 'Turn on') : 'Only Admin › Settings editors can change this'}
            onClick={() => flip.mutate(!on)}
          >
            <span className="intg-track">
              <span className="intg-knob" />
            </span>
            <span className="intg-switch-label">{on ? 'On' : 'Off'}</span>
          </button>

          {on && people.length > 0 && (
            <div className="tour-admin-people">
              <button type="button" className="linkbtn" onClick={() => setShowPeople((v) => !v)}>
                {showPeople ? 'Hide who has seen it' : 'Who has seen it'}
              </button>
              {showPeople && (
                <table className="ct adm-cico-ct tour-admin-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Role</th>
                      <th>Tour</th>
                    </tr>
                  </thead>
                  <tbody>
                    {people.map((p) => (
                      <tr key={p.id}>
                        <td>{p.name}</td>
                        <td>{p.role_label ?? p.role ?? '—'}</td>
                        <td>
                          {p.outcome === 'finished'
                            ? `Finished ${when(p.at!)}`
                            : p.outcome === 'skipped'
                              ? `Skipped ${when(p.at!)}`
                              : 'Not yet'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
