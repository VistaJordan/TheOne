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

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  NOTICE_GROUPS,
  OBI_TIME_ZONE,
  NOTICE_TYPES,
  POPUP_DEFAULT_KINDS,
  POPUP_GROUPS,
  POPUP_PAUSED_FOREVER,
  POPUP_CUSTOM_SOUND_LABEL,
  POPUP_SOUND_MAX_BYTES,
  POPUP_SOUND_MAX_SECONDS,
  POPUP_SOUNDS,
  pauseUntil,
  popupKindRelevant,
  popupSoundTypeOf,
  popupsPaused,
  type PopupCustomSound,
  type PopupSettings,
  type PopupSound,
  type PopupStatus,
} from '@theone/shared';
import {
  getMyAiAccess,
  getPopupStatus,
  removePopupSound,
  savePopupSettings,
  sendTestPopup,
  uploadPopupSound,
} from '../api/client';
import { useAuth, useCan } from '../auth/AuthProvider';
import { MyAiAccess } from '../components/MyAiAccess';
import { AppShell } from '../components/AppShell';
import { Icon } from '../components/Icon';
import { errText } from '../components/ui/Sheet';
import {
  decodeSound,
  forgetCustomSound,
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
  const [params, setParams] = useSearchParams();
  // 0258 · only for someone a super admin has let connect an AI app.
  const ai = useQuery({ queryKey: ['ai-access'], queryFn: getMyAiAccess });
  const hasAi = ai.data?.enabled === true;
  const section = hasAi && params.get('section') === 'ai' ? 'ai' : 'popups';
  return (
    <AppShell>
      <div className="canvas-inner ntf">
        <div className="page-head" style={{ margin: 0 }}>
          <h1 className="page-title">Settings</h1>
          <p className="ntf-sub">Your own settings. They follow you to any computer you sign in on.</p>
        </div>
        <div className="ntf-layout">
          <nav className="card ntf-rail" aria-label="Settings sections">
            <button type="button" className={`ntf-rail-item is-top${section === 'popups' ? ' is-on' : ''}`} onClick={() => setParams({}, { replace: true })}>
              <Icon name="bell" size={14} />
              <span className="ntf-rail-label">Pop-up notifications</span>
            </button>
            {hasAi && (
              <button type="button" className={`ntf-rail-item is-top${section === 'ai' ? ' is-on' : ''}`} onClick={() => setParams({ section: 'ai' }, { replace: true })}>
                <Icon name="sparkle" size={14} />
                <span className="ntf-rail-label">Claude and ChatGPT</span>
              </button>
            )}
          </nav>
          <section className="ntf-main psets-main">
            {section === 'ai' && ai.data ? <MyAiAccess mine={ai.data} /> : <PopupSettingsSection />}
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
      if (p === 'granted' && s.off) await save.mutateAsync({ ...s, off: false });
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
    // 2026-12-22 · turning off is the person's choice: kept with their
    // account, so no browser turns pop-ups back on by itself.
    try {
      await save.mutateAsync({ ...s, off: true });
      setNote('Pop-ups are off. They stay off until you turn them back on here.');
    } catch {
      /* the error is shown by the mutation */
    }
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
          Chrome or Edge is running. Pop-ups are on for everyone; <strong>Turn off pop-ups</strong> stops them in every
          browser you use. Everything still arrives in <strong>Notifications</strong> as before.
        </p>
        <BrowserState
          supported={popupsSupported()}
          available={st.available}
          permission={permission}
          here={here === null ? null : here && !s.off}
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
      <SoundCard
        sound={s.sound}
        custom={st.custom_sound}
        onChange={(sound) => update({ sound })}
        onStatus={(next) => qc.setQueryData<PopupStatus>(['popups'], next)}
      />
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
        <button type="button" className="btn" disabled={p.busy} onClick={p.onOff}>Turn off pop-ups</button>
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
  // Only the types this person can receive (their role's grants; the person
  // viewed as while viewing as); a group with none left is not drawn.
  const can = useCan();
  const { actingAs } = useAuth();
  const role = actingAs?.role ?? null;
  const superAdmin = actingAs?.is_super_admin ?? false;
  const groups = useMemo(
    () =>
      POPUP_GROUPS.map((g) => ({
        id: g,
        label: NOTICE_GROUPS.find((x) => x.id === g)?.label ?? g,
        kinds: Object.entries(NOTICE_TYPES)
          .filter(([kind, t]) => t.group === g && popupKindRelevant(kind, { can, role, superAdmin }))
          .map(([kind, t]) => ({ kind, label: t.label }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      })).filter((g) => g.kinds.length > 0),
    [can, role, superAdmin],
  );
  const shownKinds = groups.flatMap((g) => g.kinds.map((k) => k.kind));
  const on = new Set(settings.kinds);
  const toggle = (kinds: string[], value: boolean) => {
    const next = new Set(on);
    for (const k of kinds) {
      if (value) next.add(k);
      else next.delete(k);
    }
    onChange([...next]);
  };
  // Judged on the types shown: a hidden type never reaches this person.
  const isDefault = shownKinds.every((k) => on.has(k) === POPUP_DEFAULT_KINDS.includes(k));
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
      <p className="psets-p">
        {groups.length > 0
          ? 'Ticked types pop up. The rest still arrive in Notifications, without a pop-up.'
          : 'None of the notifications that can pop up are sent to your role.'}
      </p>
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

/** The file as base64, in chunks (a 1 MB file is too big for one
    String.fromCharCode call). */
function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function SoundCard(p: {
  sound: PopupSound;
  custom: PopupCustomSound | null;
  onChange: (s: PopupSound) => void;
  onStatus: (s: PopupStatus) => void;
}) {
  const { sound, custom } = p;
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // "My sound" picked with no file on file (removed elsewhere): show the Windows sound.
  const shown: PopupSound = sound === 'custom' && !custom ? 'windows' : sound;

  const add = async (file: File) => {
    setError(null);
    if (file.size > POPUP_SOUND_MAX_BYTES) {
      setError('The sound must be 1 MB or smaller.');
      return;
    }
    setBusy(true);
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      if (!popupSoundTypeOf(data)) throw new Error('The sound must be an MP3 or WAV file.');
      const decoded = await decodeSound(data.slice().buffer);
      if (!decoded) throw new Error('This file cannot be played here. Pick another MP3 or WAV file.');
      if (decoded.duration > POPUP_SOUND_MAX_SECONDS + 0.5) {
        throw new Error(`The sound must be ${POPUP_SOUND_MAX_SECONDS} seconds or shorter.`);
      }
      const status = await uploadPopupSound(file.name, toBase64(data));
      forgetCustomSound();
      p.onStatus(status);
      playPopupSound('custom', status.custom_sound?.updated_at ?? null);
    } catch (err) {
      setError(errText(err, 'Could not add the sound.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setError(null);
    setBusy(true);
    try {
      p.onStatus(await removePopupSound());
      forgetCustomSound();
    } catch (err) {
      setError(errText(err, 'Could not remove the sound.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card psets-card">
      <h2 className="psets-h">Sound</h2>
      <div className="psets-row">
        <select
          className="fld psets-select"
          aria-label="Pop-up sound"
          value={shown}
          onChange={(e) => p.onChange(e.target.value as PopupSound)}
        >
          {POPUP_SOUNDS.map((s) => (
            <option key={s.id} value={s.id}>{s.label}</option>
          ))}
          {custom && <option value="custom">{POPUP_CUSTOM_SOUND_LABEL}</option>}
        </select>
        {shown !== 'windows' && shown !== 'none' && (
          <button type="button" className="btn" onClick={() => playPopupSound(shown, custom?.updated_at ?? null)}>
            Play
          </button>
        )}
      </div>
      <div className="psets-row">
        <input
          ref={fileRef}
          type="file"
          accept=".mp3,.wav,audio/mpeg,audio/wav"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void add(f);
          }}
        />
        <button type="button" className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>
          <Icon name="upload" size={14} /> {custom ? 'Replace my sound' : 'Add your own sound'}
        </button>
        {custom && (
          <>
            <span className="psets-file" title={custom.file_name}>
              {POPUP_CUSTOM_SOUND_LABEL}: {custom.file_name}
            </span>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void remove()}>
              Remove my sound
            </button>
          </>
        )}
        {busy && <span className="psets-hint" style={{ margin: 0 }}>Saving…</span>}
      </div>
      {error && <p className="psets-err" role="alert">{error}</p>}
      <p className="psets-hint">
        Your own sound: an MP3 or WAV file, up to {POPUP_SOUND_MAX_SECONDS} seconds and 1 MB. It is kept with your
        account, so it plays on any computer you sign in on.
      </p>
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
