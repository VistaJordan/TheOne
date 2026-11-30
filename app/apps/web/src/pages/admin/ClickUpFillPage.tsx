/* Fill from ClickUp (Elise, 2026-11-30) — Admin › Integrations › ClickUp.
 *
 * A one-time pull for the work orders already in OBI: every ClickUp task is
 * read and, for the work order it belongs to, the fields that are EMPTY in OBI
 * and that no person ever changed here are filled from ClickUp. A value in OBI
 * stays, and a field someone emptied stays empty.
 *
 * Check reads everything and writes nothing; Fill writes the ticked fields.
 * The browser drives it page by page (a few hundred tasks per request), so
 * nothing runs long and a ClickUp slow-down is just a pause.
 */

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { adminPermKey, type ClickUpFillField, type ClickUpFillStep } from '@theone/shared';
import { ApiRequestError, clickUpFillStep } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { Icon } from '../../components/Icon';
import { errText } from '../../components/ui/Sheet';
import { AdminShell } from './AdminShell';

interface Totals {
  tasks_read: number;
  matched: number;
  fields: ClickUpFillField[];
  unmapped: { cu_name: string; tasks_with_value: number }[];
  work_orders_filled: number;
  values_filled: number;
  linked: number;
}

const EMPTY: Totals = { tasks_read: 0, matched: 0, fields: [], unmapped: [], work_orders_filled: 0, values_filled: 0, linked: 0 };

/** One step added to the running totals. */
export function addStep(t: Totals, s: ClickUpFillStep): Totals {
  const fields = new Map(t.fields.map((f) => [f.source, { ...f, samples: [...f.samples], left_out_samples: [...f.left_out_samples] }]));
  for (const f of s.fields) {
    const have = fields.get(f.source);
    if (!have) fields.set(f.source, { ...f });
    else {
      have.fill += f.fill;
      have.left_out += f.left_out;
      have.samples = [...have.samples, ...f.samples].slice(0, 4);
      have.left_out_samples = [...have.left_out_samples, ...f.left_out_samples].slice(0, 4);
    }
  }
  const unmapped = new Map(t.unmapped.map((u) => [u.cu_name, u.tasks_with_value]));
  for (const u of s.unmapped) unmapped.set(u.cu_name, (unmapped.get(u.cu_name) ?? 0) + u.tasks_with_value);
  return {
    tasks_read: t.tasks_read + s.tasks_read,
    matched: t.matched + s.matched,
    fields: [...fields.values()].sort((a, b) => b.fill - a.fill || a.label.localeCompare(b.label)),
    unmapped: [...unmapped.entries()].map(([cu_name, tasks_with_value]) => ({ cu_name, tasks_with_value })).sort((a, b) => b.tasks_with_value - a.tasks_with_value),
    work_orders_filled: t.work_orders_filled + s.work_orders_filled,
    values_filled: t.values_filled + s.values_filled,
    linked: t.linked + s.linked,
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function ClickUpFillPage() {
  const { can } = useAuth();
  const canEdit = can(adminPermKey('integrations'), 'edit');
  const [phase, setPhase] = useState<'idle' | 'checking' | 'checked' | 'filling' | 'filled'>('idle');
  const [check, setCheck] = useState<Totals | null>(null);
  const [fill, setFill] = useState<Totals | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Every page, one request after another; a ClickUp slow-down waits and asks again. */
  const run = async (apply: boolean, onStep: (t: Totals) => void): Promise<Totals | null> => {
    let totals = EMPTY;
    let page: number | null = 0;
    let pauses = 0;
    while (page !== null) {
      try {
        const s = await clickUpFillStep({ page, apply, sources: apply ? [...picked] : undefined });
        totals = addStep(totals, s);
        onStep(totals);
        page = s.next_page;
        pauses = 0;
        setNote(null);
      } catch (e) {
        const limited = e instanceof ApiRequestError && (e.details as { code?: string } | null)?.code === 'CLICKUP_RATE_LIMITED';
        if (limited && pauses < 10) {
          pauses++;
          setNote('ClickUp asked us to slow down; going on in 30 seconds…');
          await wait(30_000);
          continue;
        }
        setError(errText(e, 'ClickUp did not answer.'));
        return null;
      }
    }
    return totals;
  };

  const startCheck = async () => {
    setError(null);
    setFill(null);
    setPhase('checking');
    const t = await run(false, setCheck);
    if (!t) return setPhase(check ? 'checked' : 'idle');
    setPicked(new Set(t.fields.filter((f) => f.fill > 0).map((f) => f.source)));
    setPhase('checked');
  };

  const startFill = async () => {
    if (picked.size === 0) return;
    const n = check?.fields.filter((f) => picked.has(f.source)).reduce((a, f) => a + f.fill, 0) ?? 0;
    if (!window.confirm(`Fill ${n.toLocaleString('en-US')} empty value${n === 1 ? '' : 's'} from ClickUp? Nothing already in OBI is changed.`)) return;
    setError(null);
    setPhase('filling');
    const t = await run(true, setFill);
    setPhase(t ? 'filled' : 'checked');
  };

  const busy = phase === 'checking' || phase === 'filling';
  const shown = phase === 'filling' || phase === 'filled' ? fill : check;
  const toggle = (source: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(source)) n.delete(source);
      else n.add(source);
      return n;
    });

  return (
    <AdminShell
      title="Fill from ClickUp"
      subtitle={
        <>
          For the work orders already in OBI: every ClickUp task is read and, on the work order it belongs to, a field that is{' '}
          <b>empty in OBI and that nobody changed here</b> is filled with ClickUp’s value. Anything already filled in OBI stays as it is,
          and so does a field someone emptied on purpose. ClickUp is only read, never changed. <Link to="/admin/integrations">Back to Integrations</Link>
        </>
      }
      actions={
        canEdit ? (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void startCheck()}>
            <Icon name="refresh" size={14} /> {check ? 'Check again' : 'Check ClickUp'}
          </button>
        ) : undefined
      }
    >
      {!canEdit && <p className="intg-note is-warn">Filling from ClickUp needs Admin › Integrations edit.</p>}
      {error && (
        <div className="callout intg-err" role="alert">
          <Icon name="alert-circle" size={14} /> {error}
        </div>
      )}
      {note && <p className="intg-note">{note}</p>}
      {phase === 'idle' && !error && (
        <p className="intg-note">
          <b>Check ClickUp</b> reads every task and shows, per field, how many empty values ClickUp can fill. Nothing is written until you
          press <b>Fill</b>.
        </p>
      )}

      {shown && (
        <section className="card cum-head">
          <div className="cum-tiles">
            <div className="cum-tile">
              <b>{shown.tasks_read.toLocaleString('en-US')}</b>
              <span>ClickUp tasks read{busy ? '…' : ''}</span>
            </div>
            <div className="cum-tile">
              <b>{shown.matched.toLocaleString('en-US')}</b>
              <span>matched to a work order</span>
            </div>
            {phase === 'filling' || phase === 'filled' ? (
              <>
                <div className="cum-tile">
                  <b>{shown.values_filled.toLocaleString('en-US')}</b>
                  <span>values filled</span>
                </div>
                <div className="cum-tile">
                  <b>{shown.work_orders_filled.toLocaleString('en-US')}</b>
                  <span>work orders filled</span>
                </div>
                <div className="cum-tile">
                  <b>{shown.linked.toLocaleString('en-US')}</b>
                  <span>newly linked to their task</span>
                </div>
              </>
            ) : (
              <div className="cum-tile">
                <b>{shown.fields.reduce((a, f) => a + f.fill, 0).toLocaleString('en-US')}</b>
                <span>empty values ClickUp can fill</span>
              </div>
            )}
          </div>
          {phase === 'filled' && (
            <p className="intg-note">
              Done. Each value is in the work order’s Logs as “via ClickUp”. Linked work orders show their YODA link on the Finances card.
            </p>
          )}
        </section>
      )}

      {check && check.fields.length > 0 && (
        <section className="card">
          <div className="card-head cum-toolbar">
            <b>Fields</b>
            {(phase === 'checked' || phase === 'filled') && canEdit && phase !== 'filled' && (
              <button type="button" className="btn btn-sm btn-primary" disabled={busy || picked.size === 0} onClick={() => void startFill()}>
                Fill {picked.size} field{picked.size === 1 ? '' : 's'}
              </button>
            )}
          </div>
          <div className="cu-scroll">
            <table className="ct cum-rows">
              <thead>
                <tr>
                  <th />
                  <th>OBI field</th>
                  <th>From ClickUp</th>
                  <th>Empty values to fill</th>
                  <th>Examples</th>
                  <th>Left out (do not fit)</th>
                </tr>
              </thead>
              <tbody>
                {check.fields.map((f) => (
                  <tr key={f.source}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Fill ${f.label}`}
                        checked={picked.has(f.source)}
                        disabled={busy || phase === 'filled' || f.fill === 0}
                        onChange={() => toggle(f.source)}
                      />
                    </td>
                    <td>{f.label}</td>
                    <td>{f.cu_name}</td>
                    <td>{f.fill.toLocaleString('en-US')}</td>
                    <td className="cu-err">{f.samples.map((x) => `${x.wo_number}: ${x.value}`).join(' · ') || '—'}</td>
                    <td className="cu-err">
                      {f.left_out ? `${f.left_out.toLocaleString('en-US')} — ` : '—'}
                      {f.left_out_samples.map((x) => `${x.wo_number} "${x.value}": ${x.reason}`).join(' · ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {check && check.unmapped.length > 0 && (
        <details className="card cu-details">
          <summary className="intg-note">
            {check.unmapped.length} ClickUp field{check.unmapped.length === 1 ? ' has' : 's have'} values but no OBI field reading it (map one in
            Admin › Integrations › ClickUp › Fields, or add the field, then check again)
          </summary>
          <p className="intg-note">{check.unmapped.map((u) => `${u.cu_name} (${u.tasks_with_value.toLocaleString('en-US')})`).join(' · ')}</p>
        </details>
      )}
    </AdminShell>
  );
}
