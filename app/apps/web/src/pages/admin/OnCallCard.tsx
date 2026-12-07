// 0155 · Admin › Settings › On call (Elise, 2026-11-17). The Google Sheet that
// says who is on call on which day (the Vista calendar since 2026-11-23: Night
// Manager = TL / ATL, Night Dispatcher 1–4 = OM / Senior OM, Night Admin = OP
// Admin, dates across the top; or one row per date), the hours of a
// shift, what OBI read from it, and who switched After hours when. The person
// on call gets the After hours button in the header during their shift
// (components/AfterHoursToggle.tsx; services/afterHours.ts on the API).

import { OBI_TIME_ZONE, easternDate, unmatchedByName } from '@theone/shared';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminPermKey, hourLabel, timeLabel } from '@theone/shared';
import { Icon } from '../../components/Icon';
import { AfterHoursLog } from '../../components/AfterHoursToggle';
import { useAuth } from '../../auth/AuthProvider';
import { ApiRequestError, connectOnCallGoogle, disconnectOnCallGoogle, getOnCall, saveOnCall, syncOnCallNow } from '../../api/client';

const ROLE_LABEL: Record<string, string> = { am: 'AM', tl: 'TL', atl: 'ATL', admin: 'Admin', oa: 'OP Admin' };

function dayLabel(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

const when = (iso: string) => easternDate(iso).toLocaleString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const HOURS = Array.from({ length: 25 }, (_, h) => h);

export function OnCallCard() {
  const qc = useQueryClient();
  const { can } = useAuth();
  const canEdit = can(adminPermKey('settings'), 'edit');
  const mayReadLog = can(adminPermKey('audit'), 'view');
  const q = useQuery({ queryKey: ['admin-on-call'], queryFn: getOnCall, retry: 0 });
  const o = q.data;
  const s = o?.settings;

  const [sheet, setSheet] = useState('');
  const [tab, setTab] = useState('');
  const [start, setStart] = useState(23);
  const [startMinute, setStartMinute] = useState(55);
  const [end, setEnd] = useState(15);
  const [error, setError] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [showMissing, setShowMissing] = useState(false);
  useEffect(() => {
    if (!s) return;
    setSheet(s.sheet_id ? `https://docs.google.com/spreadsheets/d/${s.sheet_id}/edit${s.gid ? `#gid=${s.gid}` : ''}` : '');
    setTab(s.tab ?? '');
    setStart(s.start_hour);
    setStartMinute(s.start_minute ?? 0);
    setEnd(s.end_hour);
  }, [s]);

  const done = (next: Awaited<ReturnType<typeof getOnCall>>) => {
    setError(null);
    qc.setQueryData(['admin-on-call'], next);
    void qc.invalidateQueries({ queryKey: ['after-hours'] });
  };
  const fail = (err: unknown) => setError(err instanceof ApiRequestError ? err.message : 'The change did not save');
  const save = useMutation({
    mutationFn: () => saveOnCall({ sheet: sheet.trim() || null, tab: tab.trim() || null, start_hour: start, start_minute: startMinute, end_hour: end }),
    onSuccess: done,
    onError: fail,
  });
  const sync = useMutation({ mutationFn: syncOnCallNow, onSuccess: done, onError: fail });
  const connect = useMutation({ mutationFn: connectOnCallGoogle, onSuccess: ({ url }) => window.location.assign(url), onError: fail });
  const disconnect = useMutation({ mutationFn: disconnectOnCallGoogle, onSuccess: done, onError: fail });
  // Google sends the person back here with what went wrong, if anything did.
  const [params] = useSearchParams();
  const connectError = params.get('on_call_error');
  const shownError = error ?? (o?.google_account ? null : connectError);
  const busy = save.isPending || sync.isPending || connect.isPending || disconnect.isPending;
  const last = o?.last_sync;
  const missing = unmatchedByName(last?.unmatched ?? []);
  // Google names the page that turns the Sheets API on for the right project.
  const fixLink = /https:\/\/console\.\S+/.exec(last?.error ?? '')?.[0] ?? null;

  return (
    <section id="on-call" className="card adm-cico sp-card">
      <div className="card-head">
        <Icon name="moon" size={14} />
        <h3 className="card-title">On call</h3>
        <span className="card-meta">{!s?.sheet_id ? 'no sheet yet' : last?.ok ? `read ${when(last.at)}` : last ? 'last read failed' : 'not read yet'}</span>
      </div>
      <p className="adm-cico-note">
        The Google Sheet that says who is on call each night. On the Vista calendar the dates run across the top and OBI
        reads three duty rows: Night Manager, Night Dispatcher 1 to 4 and Night Admin. Only managers (TL, ATL, AM, Admin) are on call,
        whichever of these rows they are on; dispatchers are not. During their shift, the person on call
        gets an <b>After hours</b> button in the header. It starts on all work orders, approvals and notifications, and
        one click goes back to their own jobs. Their role still decides what they can approve. Each click is logged.
        OBI reads the sheet every 15 minutes. A sheet with one row per day works too: a date (or a start and end date)
        and the names of the TL, ATL, AM or Admin on call. Names as they appear in OBI; a first name
        is enough when only one person has it.
      </p>

      {q.isLoading && <div className="empty-flat">Loading…</div>}
      {q.isError && <div className="empty-flat">Could not load the on-call settings.</div>}
      {shownError && (
        <div className="callout adm-cico-err" role="alert">
          <Icon name="alert" size={14} />
          <span>{shownError}</span>
        </div>
      )}

      {o && s && (
        <>
          <dl className="set-list sp-conn">
            <div className="set-row">
              <dt>Google account</dt>
              <dd className={o.google_account || o.service_account ? 'is-ok' : 'is-warn'}>
                {o.google_account ? (
                  <>Reads the sheet as {o.google_account} </>
                ) : o.service_account ? (
                  <>
                    Share the sheet with <code>{o.service_account}</code> as a Viewer{' '}
                  </>
                ) : (
                  'Not connected yet '
                )}
                {canEdit && (
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => connect.mutate()}>
                    {connect.isPending ? 'Opening Google…' : o.google_account ? 'Change account' : 'Connect Google account'}
                  </button>
                )}{' '}
                {canEdit && o.google_account && (
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => disconnect.mutate()}>
                    Disconnect
                  </button>
                )}
              </dd>
            </div>
            {last && (
              <div className="set-row">
                <dt>Last read</dt>
                <dd className={last.ok ? 'is-ok' : 'is-warn'}>
                  {last.ok ? `${when(last.at)} · ${last.shifts} shift${last.shifts === 1 ? '' : 's'} from yesterday on` : `${when(last.at)} · ${last.error?.replace(/https:\/\/\S+/, '')}`}
                  {!last.ok && fixLink && (
                    <a href={fixLink} target="_blank" rel="noreferrer">
                      Open it in Google Cloud
                    </a>
                  )}
                </dd>
              </div>
            )}
          </dl>

          <form
            className="sp-form"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <label className="field">
              <span className="lbl">Sheet link</span>
              <input className="fld mono" value={sheet} disabled={busy || !canEdit} placeholder="Link to the Google Sheet" onChange={(e) => setSheet(e.target.value)} />
              <span className="hint">Paste the link from the browser. The tab open in the link is the one read.</span>
            </label>
            <label className="field">
              <span className="lbl">Tab name</span>
              <input className="fld" value={tab} disabled={busy || !canEdit} placeholder="Leave blank to use the tab in the link" onChange={(e) => setTab(e.target.value)} />
              <span className="hint">Only needed when the roster is not the tab in the link.</span>
            </label>
            <label className="field">
              <span className="lbl">Shift starts</span>
              <span className="oncall-time">
                <select className="fld" aria-label="Hour" value={start} disabled={busy || !canEdit} onChange={(e) => setStart(Number(e.target.value))}>
                  {HOURS.filter((h) => h < 24).map((h) => (
                    <option key={h} value={h}>{hourLabel(h)}</option>
                  ))}
                </select>
                <select className="fld" aria-label="Minute" value={startMinute} disabled={busy || !canEdit} onChange={(e) => setStartMinute(Number(e.target.value))}>
                  {Array.from({ length: 12 }, (_, i) => i * 5).map((m) => (
                    <option key={m} value={m}>:{String(m).padStart(2, '0')}</option>
                  ))}
                </select>
              </span>
              <span className="hint">Lebanon time, the night of the date in the sheet: 11:55 PM for Dec 7 starts on Dec 7 and runs into Dec 8. A Saturday or Sunday shift runs from Friday night to Monday.</span>
            </label>
            <label className="field">
              <span className="lbl">Shift ends</span>
              <select className="fld" value={end} disabled={busy || !canEdit} onChange={(e) => setEnd(Number(e.target.value))}>
                {HOURS.filter((h) => h > 0).map((h) => (
                  <option key={h} value={h}>{h === 24 ? '12 AM (midnight)' : hourLabel(h)}</option>
                ))}
              </select>
              <span className="hint">An end at or before the start runs into the next morning.</span>
            </label>
            <div className="sp-form-actions">
              <button type="submit" className="btn btn-primary" disabled={busy || !canEdit}>
                <Icon name="check" size={14} />
                {save.isPending ? 'Saving…' : 'Save'}
              </button>
              <button type="button" className="btn" disabled={busy || !canEdit || !s.sheet_id} onClick={() => sync.mutate()}>
                <Icon name="refresh" size={14} />
                {sync.isPending ? 'Reading…' : 'Sync now'}
              </button>
              {mayReadLog && (
                <button type="button" className="btn" onClick={() => setShowLog((v) => !v)} aria-expanded={showLog}>
                  {showLog ? 'Hide who switched' : 'Who switched After hours'}
                </button>
              )}
            </div>
          </form>

          {last?.ok && last.unmatched.length > 0 && (
            <div className="callout adm-cico-err" role="status">
              <Icon name="alert" size={14} />
              <span>
                Names OBI could not match to one active person:{' '}
                {missing.map((g) => `${g.name} (${g.places.length})`).join(', ')}.{' '}
                <button type="button" className="btn btn-sm" aria-expanded={showMissing} onClick={() => setShowMissing((v) => !v)}>
                  {showMissing ? 'View less' : 'View more'}
                </button>
                {showMissing && (
                  <dl className="oncall-days oncall-missing">
                    {missing.map((g) => (
                      <div key={g.name} style={{ display: 'contents' }}>
                        <dt>{g.name}</dt>
                        <dd>{g.places.join(', ')}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </span>
            </div>
          )}

          <h4 className="oncall-sub">Next two weeks · {timeLabel(s.start_hour, s.start_minute ?? 0)} to {s.end_hour === 24 ? '12 AM' : hourLabel(s.end_hour)} Lebanon time</h4>
          {o.upcoming.length === 0 ? (
            <p className="hint">Nobody on call in the next two weeks.</p>
          ) : (
            <dl className="oncall-days">
              {o.upcoming.map((d) => (
                <div key={d.day} style={{ display: 'contents' }}>
                  <dt>{dayLabel(d.day)}</dt>
                  <dd>{d.people.map((p) => `${p.name}${p.role && ROLE_LABEL[p.role] ? ` (${ROLE_LABEL[p.role]})` : ''}`).join(', ')}</dd>
                </div>
              ))}
            </dl>
          )}

          {showLog && mayReadLog && <AfterHoursLog />}
        </>
      )}
    </section>
  );
}
