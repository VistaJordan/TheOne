// Settings (Elise, 2026-12-20): opened from the account menu (the initials in
// the top bar). One section for now, **Pop-up notifications**: Windows shows
// OBI's notifications at the bottom of the screen, like Teams, even with the
// OBI tab closed. Each person picks which kinds pop up, the sound and Do not
// disturb. The bell is untouched: every notice still arrives in
// Notifications; these settings only decide which ALSO pop up.
//
// Settings are the REAL signed-in person's (a pref), never the person viewed
// as. Turning pop-ups on is per browser (the browser asks "Allow
// notifications?" once).

import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  NOTICE_GROUPS,
  OBI_TIME_ZONE,
  NOTICE_TYPES,
  POPUP_DEFAULT_KINDS,
  POPUP_GROUPS,
  POPUP_PAUSED_FOREVER,
  POPUP_SOUNDS,
  pauseUntil,
  popupsPaused,
  type PopupSettings,
  type PopupSound,
  type PopupStatus,
} from '@theone/shared';
import { getPopupStatus, savePopupSettings, sendTestPopup } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { AppShell } from '../components/AppShell';
import { Icon } from '../components/Icon';
import { errText } from '../components/ui/Sheet';
import {
  playPopupSound,
  popupPermission,
  popupsOnHere,
  popupsSupported,
  turnPopupsOff,
  turnPopupsOn,
  type PopupPermission,
} from '../lib/popups';

const browserZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || OBI_TIME_ZONE;
  } catch {
    return OBI_TIME_ZONE;
  }
};

function pausedText(s: PopupSettings): string | null {
  if (!popupsPaused(s, new Date())) return null;
  if (s.paused_until === POPUP_PAUSED_FOREVER) return 'Paused until you turn pop-ups back on';
  const at = new Date(s.paused_until as string);
  const label = at.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: browserZone() });
  return `Paused until ${label}`;
}

export function SettingsPage() {
  return (
    <AppShell>
      <div className="canvas-inner ntf">
        <div className="page-head" style={{ margin: 0 }}>
          <h1 className="page-title">Settings</h1>
          <p className="ntf-sub">Your own settings. They follow you to any computer you sign in on.</p>
        </div>
        <div className="ntf-layout">
          <nav className="card ntf-rail" aria-label="Settings sections">
            <button type="button" className="ntf-rail-item is-top is-on">
              <Icon name="bell" size={14} />
              <span className="ntf-rail-label">Pop-up notifications</span>
            </button>
          </nav>
          <section className="ntf-main psets-main">
            <PopupSettingsSection />
          </section>
        </div>
      </div>
    </AppShell>
  );
}

function PopupSettingsSection() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['popups'], queryFn: getPopupStatus });
  const [here, setHere] = useState<boolean | null>(null);
  const [permission, setPermission] = useState<PopupPermission>(popupPermission());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    void popupsOnHere(user.id).then(setHere);
  }, [user]);

  const save = useMutation({
    mutationFn: savePopupSettings,
    onMutate: (next) => {
      qc.setQueryData<PopupStatus>(['popups'], (old) => (old ? { ...old, settings: next } : old));
    },
    onSuccess: (settings) => qc.setQueryData<PopupStatus>(['popups'], (old) => (old ? { ...old, settings } : old)),
    onError: (err) => {
      setError(errText(err, 'Could not save your settings.'));
      void qc.invalidateQueries({ queryKey: ['popups'] });
    },
  });

  if (status.isLoading) return <section className="card"><div className="empty-flat">Loading…</div></section>;
  if (status.isError || !status.data) {
    return <section className="card"><div className="empty-flat">{errText(status.error, 'Could not load your settings.')}</div></section>;
  }
  const st = status.data;
  const s = st.settings;
  const update = (patch: Partial<PopupSettings>) => {
    setError(null);
    save.mutate({ ...s, ...patch });
  };

  const turnOn = async () => {
    if (!user || !st.public_key) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const p = await turnPopupsOn(user.id, st.public_key);
      setPermission(p);
      setHere(p === 'granted');
      if (p === 'granted') setNote('Pop-ups are on in this browser. Send a test to see one.');
      void qc.invalidateQueries({ queryKey: ['popups'] });
    } catch (err) {
      setError(errText(err, 'Could not turn pop-ups on in this browser.'));
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    setNote(null);
    await turnPopupsOff();
    setHere(false);
    setBusy(false);
    void qc.invalidateQueries({ queryKey: ['popups'] });
  };

  const test = async () => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const r = await sendTestPopup();
      setNote(r.sent > 0 ? 'Test sent. It shows at the bottom right of the screen.' : 'The test could not be delivered. Turn pop-ups off and on again in this browser.');
    } catch (err) {
      setError(errText(err, 'Could not send a test.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="card psets-card">
        <h2 className="psets-h">Pop-ups on this browser</h2>
        <p className="psets-p">
          OBI shows a notification at the bottom of your screen, like Teams, even when the OBI tab is closed, as long as
          Chrome or Edge is running. Everything still arrives in <strong>Notifications</strong> as before.
        </p>
        <BrowserState
          supported={popupsSupported()}
          available={st.available}
          permission={permission}
          here={here}
          busy={busy}
          onOn={() => void turnOn()}
          onOff={() => void turnOff()}
          onTest={() => void test()}
        />
        {st.browsers > 0 && (
          <p className="psets-hint">
            On in {st.browsers === 1 ? '1 browser' : `${st.browsers} browsers`} for you.
          </p>
        )}
        {note && <p className="psets-ok" role="status">{note}</p>}
        {error && <p className="psets-err" role="alert">{error}</p>}
      </section>

      <KindsCard settings={s} onChange={(kinds) => update({ kinds })} />
      <SoundCard sound={s.sound} onChange={(sound) => update({ sound })} />
      <DoNotDisturbCard settings={s} onChange={update} />
    </>
  );
}

function BrowserState(p: {
  supported: boolean;
  available: boolean;
  permission: PopupPermission;
  here: boolean | null;
  busy: boolean;
  onOn: () => void;
  onOff: () => void;
  onTest: () => void;
}) {
  if (!p.supported) {
    return <p className="psets-warn">This browser cannot show pop-ups. Use Chrome or Edge on your computer.</p>;
  }
  if (!p.available) return <p className="psets-warn">Pop-up notifications are not available on this server.</p>;
  if (p.permission === 'denied') {
    return (
      <p className="psets-warn">
        This browser is set to block OBI's notifications. Click the lock icon at the left of the address bar, set
        Notifications to <strong>Allow</strong>, then reload the page.
      </p>
    );
  }
  if (p.here === null) return <p className="psets-hint">Checking this browser…</p>;
  if (p.here) {
    return (
      <div className="psets-row">
        <span className="psets-state is-on"><Icon name="check-circle" size={14} /> On in this browser</span>
        <button type="button" className="btn" disabled={p.busy} onClick={p.onTest}>Send a test</button>
        <button type="button" className="btn" disabled={p.busy} onClick={p.onOff}>Turn off in this browser</button>
      </div>
    );
  }
  return (
    <div className="psets-row">
      <span className="psets-state">Off in this browser</span>
      <button type="button" className="btn btn-primary" disabled={p.busy} onClick={p.onOn}>Turn on pop-ups</button>
      <span className="psets-hint">Your browser will ask to allow notifications: choose <strong>Allow</strong>.</span>
    </div>
  );
}

function KindsCard({ settings, onChange }: { settings: PopupSettings; onChange: (kinds: string[]) => void }) {
  const groups = useMemo(
    () =>
      POPUP_GROUPS.map((g) => ({
        id: g,
        label: NOTICE_GROUPS.find((x) => x.id === g)?.label ?? g,
        kinds: Object.entries(NOTICE_TYPES)
          .filter(([, t]) => t.group === g)
          .map(([kind, t]) => ({ kind, label: t.label }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      })),
    [],
  );
  const on = new Set(settings.kinds);
  const toggle = (kinds: string[], value: boolean) => {
    const next = new Set(on);
    for (const k of kinds) {
      if (value) next.add(k);
      else next.delete(k);
    }
    onChange([...next]);
  };
  const isDefault = on.size === POPUP_DEFAULT_KINDS.length && POPUP_DEFAULT_KINDS.every((k) => on.has(k));
  return (
    <section className="card psets-card">
      <div className="psets-head">
        <h2 className="psets-h">Which notifications pop up</h2>
        {!isDefault && (
          <button type="button" className="btn btn-sm" onClick={() => onChange([...POPUP_DEFAULT_KINDS])}>
            Use the defaults
          </button>
        )}
      </div>
      <p className="psets-p">Ticked types pop up. The rest still arrive in Notifications, without a pop-up.</p>
      <div className="psets-groups">
        {groups.map((g) => {
          const all = g.kinds.every((k) => on.has(k.kind));
          const some = !all && g.kinds.some((k) => on.has(k.kind));
          return (
            <fieldset key={g.id} className="psets-group">
              <legend>
                <label className="psets-check is-group">
                  <input
                    type="checkbox"
                    checked={all}
                    ref={(el) => {
                      if (el) el.indeterminate = some;
                    }}
                    onChange={(e) => toggle(g.kinds.map((k) => k.kind), e.target.checked)}
                  />
                  {g.label}
                </label>
              </legend>
              {g.kinds.map((k) => (
                <label key={k.kind} className="psets-check">
                  <input type="checkbox" checked={on.has(k.kind)} onChange={(e) => toggle([k.kind], e.target.checked)} />
                  {k.label}
                </label>
              ))}
            </fieldset>
          );
        })}
      </div>
    </section>
  );
}

function SoundCard({ sound, onChange }: { sound: PopupSound; onChange: (s: PopupSound) => void }) {
  return (
    <section className="card psets-card">
      <h2 className="psets-h">Sound</h2>
      <div className="psets-row">
        <select className="fld psets-select" aria-label="Pop-up sound" value={sound} onChange={(e) => onChange(e.target.value as PopupSound)}>
          {POPUP_SOUNDS.map((s) => (
            <option key={s.id} value={s.id}>{s.label}</option>
          ))}
        </select>
        {sound !== 'windows' && sound !== 'none' && (
          <button type="button" className="btn" onClick={() => playPopupSound(sound)}>
            Play
          </button>
        )}
      </div>
      <p className="psets-hint">
        OBI plays the sound you pick while an OBI tab is open, even in the background. With every OBI tab closed,
        Windows plays its own notification sound instead (a website cannot choose it). <strong>No sound</strong> is
        always silent.
      </p>
    </section>
  );
}

function DoNotDisturbCard({ settings, onChange }: { settings: PopupSettings; onChange: (p: Partial<PopupSettings>) => void }) {
  const paused = pausedText(settings);
  const tz = browserZone();
  const q = settings.quiet;
  const setQuiet = (patch: Partial<PopupSettings['quiet']>) => onChange({ quiet: { ...q, ...patch, tz } });
  return (
    <section className="card psets-card">
      <h2 className="psets-h">Do not disturb</h2>
      <p className="psets-p">No pop-ups while this is on. Notifications still arrive in Notifications.</p>
      {paused ? (
        <div className="psets-row">
          <span className="psets-state is-paused"><Icon name="moon" size={14} /> {paused}</span>
          <button type="button" className="btn" onClick={() => onChange({ paused_until: null })}>Resume pop-ups</button>
        </div>
      ) : (
        <div className="psets-row">
          <span className="psets-label">Pause</span>
          <button type="button" className="btn" onClick={() => onChange({ paused_until: pauseUntil('1h', new Date(), tz) })}>For 1 hour</button>
          <button type="button" className="btn" onClick={() => onChange({ paused_until: pauseUntil('tomorrow', new Date(), tz) })}>Until tomorrow morning</button>
          <button type="button" className="btn" onClick={() => onChange({ paused_until: pauseUntil('forever', new Date(), tz) })}>Until I turn it back on</button>
        </div>
      )}
      <div className="psets-row psets-quiet">
        <label className="psets-check">
          <input type="checkbox" checked={q.on} onChange={(e) => setQuiet({ on: e.target.checked })} />
          Quiet hours every day
        </label>
        <label className="psets-time">
          from
          <input className="fld" type="time" value={q.from} disabled={!q.on} onChange={(e) => e.target.value && setQuiet({ from: e.target.value })} />
        </label>
        <label className="psets-time">
          to
          <input className="fld" type="time" value={q.to} disabled={!q.on} onChange={(e) => e.target.value && setQuiet({ to: e.target.value })} />
        </label>
      </div>
      {q.on && q.tz !== tz && <p className="psets-hint">Times are in {q.tz}. Change one to use this computer's time zone ({tz}).</p>}
    </section>
  );
}
