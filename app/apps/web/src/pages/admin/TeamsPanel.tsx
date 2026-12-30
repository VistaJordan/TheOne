/* 0210 · Under the Microsoft Teams row in Admin › Integrations: the group chats
 * OBI posts to, each with its own switch, company and hours, and what was
 * posted lately. */

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TEAMS_EVENTS, TEAMS_EVENT_LABEL, TEAMS_TIMING_KINDS, TEAMS_TIMING_LABEL, type TeamsTiming, type TeamsTimingKind, hourLabel, type IntegrationStatus, type TeamsGroup, type TeamsOverview } from '@theone/shared';
import { addTeamsGroup, getTeamsOverview, removeTeamsGroup, setTeamsTiming, updateTeamsGroup } from '../../api/client';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Icon } from '../../components/Icon';
import { SearchSelect } from '../../components/ui/SearchSelect';
import { errText, stampText } from '../../components/ui/Sheet';

const KEY = ['admin', 'integrations', 'teams'];

/** Posted messages shown before View more. */
const RECENT_SHOWN = 3;

interface Hours {
  from_hour: number | null;
  to_hour: number | null;
}

function EntityPick({ value, entities, disabled, onChange }: { value: string | null; entities: string[]; disabled: boolean; onChange: (v: string | null) => void }) {
  const options = value && !entities.includes(value) ? [...entities, value] : entities;
  return (
    <select className="fld teams-pick" aria-label="Company" value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">All companies</option>
      {options.map((c) => <option key={c} value={c}>{c}</option>)}
    </select>
  );
}

/** A group may ask for one TL and / or one ATL on the work order (Elise,
    2026-12-20). Such a group takes those work orders alone in its hours. */
function SeatPick({ label, value, names, disabled, onChange }: { label: string; value: string | null; names: string[]; disabled: boolean; onChange: (v: string | null) => void }) {
  const options = value && !names.includes(value) ? [...names, value] : names;
  return (
    <select className="fld teams-pick" aria-label={label} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">Any {label}</option>
      {options.map((n) => <option key={n} value={n}>{n}</option>)}
    </select>
  );
}

/** Both hours or neither: picking the first sets the other, All day clears both. */
function HoursPick({ value, disabled, onChange }: { value: Hours; disabled: boolean; onChange: (v: Hours) => void }) {
  const pick = (key: keyof Hours, raw: string) => {
    if (raw === '') return onChange({ from_hour: null, to_hour: null });
    const h = Number(raw);
    const other = (h + 12) % 24;
    onChange(key === 'from_hour' ? { from_hour: h, to_hour: value.to_hour ?? other } : { from_hour: value.from_hour ?? other, to_hour: h });
  };
  const select = (key: keyof Hours, label: string) => (
    <select className="fld teams-pick" aria-label={label} value={value[key] ?? ''} disabled={disabled} onChange={(e) => pick(key, e.target.value)}>
      <option value="">All day</option>
      {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
    </select>
  );
  return (
    <span className="cu-line teams-hours">
      {select('from_hour', 'From')}
      {value.from_hour !== null && <>to {select('to_hour', 'To')}</>}
    </span>
  );
}

/** When messages go out (Elise, 2026-12-30): per role, and per person where
    somebody differs. Roles and Adjust show the same answers. */
function TimingTables({ timing, disabled, onSave }: {
  timing: TeamsOverview['timing'];
  disabled: boolean;
  onSave: (input: { role?: string; principal_id?: string; kind: TeamsTimingKind; when: TeamsTiming | null }) => void;
}) {
  const [added, setAdded] = useState<string[]>([]);
  const own = timing.people.filter((p) => p.cico || p.increase || added.includes(p.id));
  const others = timing.people.filter((p) => !own.includes(p));
  const roleLabel = (code: string | null) => timing.roles.find((r) => r.code === code)?.label;
  const pick = (label: string, value: TeamsTiming | null, same: string | null, onChange: (v: TeamsTiming | null) => void) => (
    <select className="fld teams-pick" aria-label={label} value={value ?? ''} disabled={disabled} onChange={(e) => onChange((e.target.value || null) as TeamsTiming | null)}>
      {same && <option value="">{same}</option>}
      <option value="clicked">{TEAMS_TIMING_LABEL.clicked}</option>
      <option value="approved">{TEAMS_TIMING_LABEL.approved}</option>
    </select>
  );
  const head = (first: string) => (
    <thead>
      <tr>
        <th>{first}</th>
        <th>Check-ins and check-outs</th>
        <th>NTE increases</th>
      </tr>
    </thead>
  );
  return (
    <>
      <div className="cu-scroll">
        <table className="ct cu-problems">
          {head('When messages are posted')}
          <tbody>
            {timing.roles.map((r) => (
              <tr key={r.code}>
                <td>{r.label}</td>
                {TEAMS_TIMING_KINDS.map((k) => (
                  <td key={k}>{pick(`${r.label}, ${k === 'cico' ? 'check-ins and check-outs' : 'NTE increases'}`, r[k], null, (when) => onSave({ role: r.code, kind: k, when }))}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {own.length > 0 && (
        <div className="cu-scroll">
          <table className="ct cu-problems">
            {head('People who differ from their role')}
            <tbody>
              {own.map((p) => (
                <tr key={p.id}>
                  <td>
                    {p.name}
                    {roleLabel(p.role) && <div className="intg-note">{roleLabel(p.role)}</div>}
                  </td>
                  {TEAMS_TIMING_KINDS.map((k) => (
                    <td key={k}>{pick(`${p.name}, ${k === 'cico' ? 'check-ins and check-outs' : 'NTE increases'}`, p[k], 'Same as the role', (when) => onSave({ principal_id: p.id, kind: k, when }))}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!disabled && others.length > 0 && (
        <SearchSelect className="fld teams-pick" aria-label="Add a person" value="" onChange={(e) => e.target.value && setAdded([...added, e.target.value])}>
          <option value="">Add a person…</option>
          {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </SearchSelect>
      )}
      <p className="intg-note">
        Once clicked: posted as soon as they send it. Once approved: posted when a manager approves the check-in or check-out, or marks the increase as correct. A check-in or check-out that needs no approval is posted right away, and one that is rejected is never posted.
      </p>
    </>
  );
}

export function TeamsPanel({ canEdit, enabled, answers, onFlipAnswer }: {
  canEdit: boolean;
  enabled: boolean;
  /** Managers' reaction and Managers' reply, each with its own switch. */
  answers: IntegrationStatus[];
  onFlipAnswer: (key: string, enabled: boolean) => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: getTeamsOverview, retry: false });
  const [name, setName] = useState('');
  const [chat, setChat] = useState('');
  const [entity, setEntity] = useState<string | null>(null);
  const [hours, setHours] = useState<Hours>({ from_hour: null, to_hour: null });
  const [tl, setTl] = useState<string | null>(null);
  const [atl, setAtl] = useState<string | null>(null);
  const [allRecent, setAllRecent] = useState(false);
  const [removing, setRemoving] = useState<TeamsGroup | null>(null);

  const m = useMutation({
    mutationFn: (fn: () => Promise<TeamsOverview>) => fn(),
    onSuccess: (res) => {
      qc.setQueryData(KEY, res);
    },
  });
  const add = () =>
    m.mutate(async () => {
      const res = await addTeamsGroup({ name, chat, entity, ...hours, tl, atl });
      setName('');
      setChat('');
      setEntity(null);
      setTl(null);
      setAtl(null);
      setHours({ from_hour: null, to_hour: null });
      return res;
    });

  const d = q.data;
  if (q.isError && !d) return <p className="intg-note is-warn cu-panel">{errText(q.error, 'Could not load the Teams groups.')}</p>;
  if (!d) return <p className="intg-note cu-panel">Loading…</p>;
  const error = m.error;

  return (
    <div className="cu-panel">
      {error && (
        <div className="callout intg-err" role="alert">
          <Icon name="alert-circle" size={14} /> {errText(error, 'That did not work.')}
        </div>
      )}
      <p className="intg-note">
        People are connected when they sign in to OBI with Microsoft. {d.connected} {d.connected === 1 ? 'person is' : 'people are'} connected so far.
      </p>

      {d.groups.length > 0 && (
        <div className="cu-scroll">
          <table className="ct cu-problems">
            <thead>
              <tr>
                <th>Group</th>
                <th>Company</th>
                <th>Hours (Lebanon time)</th>
                <th>TL / ATL on the work order</th>
                <th>Messages</th>
                <th>Posting</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {d.groups.map((g) => (
                <tr key={g.id}>
                  <td title={g.chat_id}>
                    {g.name}
                    {g.people.length > 0 && <div className="intg-note">Testing: only {g.people.join(' and ')}</div>}
                  </td>
                  {g.people.length > 0 ? (
                    <>
                      <td>All</td>
                      <td>All day</td>
                      <td>Any</td>
                    </>
                  ) : (
                    <>
                      <td>
                        <EntityPick value={g.entity} entities={d.entities} disabled={!canEdit || m.isPending} onChange={(v) => m.mutate(() => updateTeamsGroup(g.id, { entity: v }))} />
                      </td>
                      <td>
                        <HoursPick value={g} disabled={!canEdit || m.isPending} onChange={(v) => m.mutate(() => updateTeamsGroup(g.id, v))} />
                      </td>
                      <td>
                        <span className="cu-line">
                          <SeatPick label="TL" value={g.tl} names={d.tls} disabled={!canEdit || m.isPending} onChange={(v) => m.mutate(() => updateTeamsGroup(g.id, { tl: v }))} />
                          <SeatPick label="ATL" value={g.atl} names={d.atls} disabled={!canEdit || m.isPending} onChange={(v) => m.mutate(() => updateTeamsGroup(g.id, { atl: v }))} />
                        </span>
                      </td>
                    </>
                  )}
                  <td>
                    <span className="cu-line">
                      {TEAMS_EVENTS.map((e) => (
                        <label key={e} className="cu-line">
                          <input
                            type="checkbox"
                            checked={g.events.includes(e)}
                            disabled={!canEdit || m.isPending}
                            onChange={(ev) =>
                              m.mutate(() => updateTeamsGroup(g.id, { events: ev.target.checked ? [...g.events, e] : g.events.filter((x) => x !== e) }))
                            }
                          />
                          {TEAMS_EVENT_LABEL[e]}
                        </label>
                      ))}
                    </span>
                  </td>
                  <td>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={g.enabled}
                      aria-label={`${g.name}: ${g.enabled ? 'on' : 'off'}`}
                      className={`intg-switch${g.enabled ? ' is-on' : ''}`}
                      disabled={!canEdit || m.isPending}
                      onClick={() => m.mutate(() => updateTeamsGroup(g.id, { enabled: !g.enabled }))}
                    >
                      <span className="intg-track"><span className="intg-knob" /></span>
                      <span className="intg-switch-label">{g.enabled ? 'On' : 'Off'}</span>
                    </button>
                  </td>
                  <td>
                    {canEdit && (
                      <button type="button" className="btn btn-sm is-ghost" disabled={m.isPending} onClick={() => setRemoving(g)}>
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!enabled && <p className="intg-note">Microsoft Teams is off: nothing is posted to any group.</p>}

      {canEdit && (
        <form
          className="cu-line"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && chat.trim()) add();
          }}
        >
          <input className="fld cu-input" value={name} maxLength={120} placeholder="Group name" aria-label="Group name" onChange={(e) => setName(e.target.value)} />
          <input className="fld cu-input" value={chat} placeholder="Group ID, or the link of a message in it" aria-label="Group ID or message link" onChange={(e) => setChat(e.target.value)} />
          <EntityPick value={entity} entities={d.entities} disabled={m.isPending} onChange={setEntity} />
          <HoursPick value={hours} disabled={m.isPending} onChange={setHours} />
          <SeatPick label="TL" value={tl} names={d.tls} disabled={m.isPending} onChange={setTl} />
          <SeatPick label="ATL" value={atl} names={d.atls} disabled={m.isPending} onChange={setAtl} />
          <button type="submit" className="btn btn-sm" disabled={m.isPending || !name.trim() || !chat.trim()}>
            <Icon name="plus" size={14} /> Add group
          </button>
        </form>
      )}
      {canEdit && <p className="intg-note">For the link: in the Teams group, click … on any message, then Copy link. Hours are Lebanon time. A group that names a TL or ATL takes those work orders alone: the groups that name nobody do not get them in the same hours. A new group starts off.</p>}

      <TimingTables timing={d.timing} disabled={!canEdit || m.isPending} onSave={(input) => m.mutate(() => setTeamsTiming(input))} />

      {answers.length > 0 && (
        <div className="cu-scroll">
          <table className="ct cu-problems">
            <thead>
              <tr>
                <th>Answers to NTE increase requests</th>
                <th>What it does</th>
                <th>Posting</th>
              </tr>
            </thead>
            <tbody>
              {answers.map((a) => (
                <tr key={a.key}>
                  <td>{a.name}</td>
                  <td>{a.summary}</td>
                  <td>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={a.enabled}
                      aria-label={`${a.name}: ${a.enabled ? 'on' : 'off'}`}
                      className={`intg-switch${a.enabled ? ' is-on' : ''}`}
                      disabled={!canEdit}
                      onClick={() => onFlipAnswer(a.key, !a.enabled)}
                    >
                      <span className="intg-track"><span className="intg-knob" /></span>
                      <span className="intg-switch-label">{a.enabled ? 'On' : 'Off'}</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {d.recent.length > 0 && (
        <div className="cu-scroll">
          <table className="ct cu-problems">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>Work order</th>
                <th>Group</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {(allRecent ? d.recent : d.recent.slice(0, RECENT_SHOWN)).map((r) => (
                <tr key={r.id}>
                  <td className="col-date">{stampText(r.at)}</td>
                  <td>{r.who ?? '—'}</td>
                  <td>{r.wo_number ? <Link to={`/work-orders/${encodeURIComponent(r.wo_number)}?tab=cico`}>{r.wo_number}</Link> : '—'}</td>
                  <td>{r.group_name}</td>
                  <td className={r.error ? 'cu-err' : undefined}>{r.error ? `Not posted: ${r.error}` : 'Posted'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {d.recent.length > RECENT_SHOWN && (
        <div className="cu-line">
          <button type="button" className="btn btn-sm is-ghost" aria-expanded={allRecent} onClick={() => setAllRecent(!allRecent)}>
            {allRecent ? 'View less' : 'View more'}
          </button>
        </div>
      )}

      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          message="OBI stops posting to this group. Nothing changes in Teams."
          confirmLabel="Remove"
          danger
          busy={m.isPending}
          onConfirm={() => {
            const id = removing.id;
            setRemoving(null);
            m.mutate(() => removeTeamsGroup(id));
          }}
          onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  );
}
