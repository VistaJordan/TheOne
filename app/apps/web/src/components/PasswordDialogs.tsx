/* 0167 · password sign-in for a person without a Byblos Vista account.
   ChangePasswordDialog — the person's own change, from the account menu
   (current password + new one twice). SetPasswordDialog — Admin › Users, a
   super admin sets or removes someone's password. The API checks the same
   rules (shared passwordProblem); the dialogs only say them first. */

import { useState } from 'react';
import { PASSWORD_MIN_LENGTH, passwordProblem } from '@theone/shared';
import { changeOwnPassword, setUserPassword } from '../api/client';
import { F, Sheet, errText } from './ui/Sheet';

export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [show, setShow] = useState(false);
  const kind = show ? 'text' : 'password';
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const save = async () => {
    const p = !current ? 'Type your current password.' : passwordProblem(next) ?? (next !== again ? 'The two new passwords do not match.' : null);
    if (p) return setProblem(p);
    setBusy(true);
    setProblem(null);
    try {
      await changeOwnPassword(current, next);
      setDone(true);
    } catch (e) {
      setProblem(errText(e, 'Could not change the password.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title="Change password"
      icon="lock"
      wide={false}
      onClose={onClose}
      problem={problem}
      footer={
        done ? (
          <button type="button" className="btn btn-primary" onClick={onClose}>Done</button>
        ) : (
          <>
            <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy}>
              {busy ? 'Saving…' : 'Change password'}
            </button>
          </>
        )
      }
    >
      {done ? (
        <p>Your password is changed. You stay signed in here; any other device you were signed in on is signed out.</p>
      ) : (
        <form className="pf-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <F label="Current password" wide>
            <input type={kind} autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus />
          </F>
          <F label="New password" wide hint={`At least ${PASSWORD_MIN_LENGTH} characters, with letters and a number or symbol.`}>
            <input type={kind} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
          </F>
          <F label="New password again" wide>
            <input type={kind} autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
          </F>
          <label className="pf-field tmap-check" style={{ alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
            <span>Show passwords</span>
          </label>
          <button type="submit" hidden />
        </form>
      )}
    </Sheet>
  );
}

export function SetPasswordDialog({
  user,
  onClose,
  onSaved,
}: {
  user: { id: string; name: string; email: string | null; has_password: boolean };
  onClose: () => void;
  onSaved: () => void;
}) {
  const [pw, setPw] = useState('');
  const [email, setEmail] = useState(user.email ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async (value: string | null) => {
    if (value !== null) {
      const p = passwordProblem(value);
      if (p) return setProblem(p);
    }
    setBusy(true);
    setProblem(null);
    try {
      await setUserPassword(user.id, value, value === null ? undefined : email.trim() || null);
      onSaved();
      onClose();
    } catch (e) {
      setProblem(errText(e, 'Could not save the password.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title={user.has_password ? `Password for ${user.name}` : `Set a password for ${user.name}`}
      icon="lock"
      wide={false}
      onClose={onClose}
      problem={problem}
      footer={
        <>
          {user.has_password && (
            <button type="button" className="btn btn-danger" onClick={() => void run(null)} disabled={busy}
              title="They will sign in with Microsoft only">
              Remove password
            </button>
          )}
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={() => void run(pw)} disabled={busy || !pw}>
            {busy ? 'Saving…' : user.has_password ? 'Replace password' : 'Set password'}
          </button>
        </>
      }
    >
      <p className="faint">
        For someone without a Byblos Vista account. They sign in on the sign-in page under{' '}
        <strong>Sign in with a username</strong> with their name ({user.name}) or the email below and this
        password, and can change it from their account menu. Saving signs them out everywhere.
      </p>
      <form className="pf-form" onSubmit={(e) => { e.preventDefault(); void run(pw); }}>
        <F label="Sign-in email" wide hint="Their own address, not a Byblos Vista one.">
          <input type="email" autoComplete="off" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} />
        </F>
        <F label={user.has_password ? 'New password' : 'Password'} wide hint={`At least ${PASSWORD_MIN_LENGTH} characters, with letters and a number or symbol.`}>
          <input type="text" autoComplete="new-password" spellCheck={false} value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
        </F>
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}
