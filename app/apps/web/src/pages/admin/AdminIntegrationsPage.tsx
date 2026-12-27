/* Admin › Integrations (0074).
 *
 * Everything OBI connects to, one row each: the tool's mark, what it
 * does for the team, whether it is set up on the server, and ONE switch.
 * Off = every button that uses the connector stops, with the reason shown
 * where the button was; the keys and secrets stay on the server untouched,
 * so turning it back on needs nothing else.
 *
 * The list itself is code (packages/shared/src/integrations.ts): a connector
 * is code, so a new one appears here when it is built.
 */

import { OBI_TIME_ZONE, easternDate } from '@theone/shared';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EMAIL_INTAKE_BY_INTEGRATION, INTEGRATION_GROUPS, INTEGRATION_GROUP_LABELS, adminPermKey, integrationState } from '@theone/shared';
import type { IntegrationStatus, IntegrationsResponse } from '@theone/shared';
import { getIntegrations, setIntegrationEnabled } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { Icon } from '../../components/Icon';
import { errText } from '../../components/ui/Sheet';
import { AdminShell } from './AdminShell';
import { ClickUpPanel } from './ClickUpPanel';
import { ClickUpInboundPanel } from './ClickUpInboundPanel';
import { AiConnectorPanel } from './AiConnectorPanel';
import { GoogleMapsPanel } from './GoogleMapsPanel';
import { EcotrakPanel } from './EcotrakPanel';
import { EmailIntakePanel } from './EmailIntakePanel';
import { TeamsPanel } from './TeamsPanel';
import { TeamsPaymentsPanel } from './TeamsPaymentsPanel';

const KEY = ['admin', 'integrations'];

export function AdminIntegrationsPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: getIntegrations, retry: false });
  const [error, setError] = useState<string | null>(null);
  // 0171 · back from Google's sign-in (Connect mailbox): say how it went.
  const [params, setParams] = useSearchParams();
  const connected = params.get('mailbox');
  const connectError = params.get('mailbox_error');
  const clearConnect = () => {
    const next = new URLSearchParams(params);
    next.delete('mailbox');
    next.delete('mailbox_error');
    setParams(next, { replace: true });
  };
  const canEdit = can(adminPermKey('integrations'), 'edit') && q.data?.can.edit !== false;

  const flip = useMutation({
    mutationFn: ({ key, enabled }: { key: string; enabled: boolean }) => setIntegrationEnabled(key, enabled),
    onMutate: ({ key, enabled }) => {
      setError(null);
      // Draw the switch where it is going before the server answers.
      qc.setQueryData<IntegrationsResponse>(KEY, (cur) =>
        cur ? { ...cur, items: cur.items.map((i) => (i.key === key ? { ...i, enabled } : i)) } : cur,
      );
    },
    onSuccess: (res) => qc.setQueryData(KEY, res),
    onError: (e) => {
      setError(errText(e, 'Could not change the switch.'));
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });

  // A switch that belongs to another connector is drawn in that one's panel.
  const all = q.data?.items ?? [];
  const items = all.filter((i) => !i.part_of);
  const on = items.filter((i) => i.enabled).length;

  return (
    <AdminShell
      title="Integrations"
      subtitle={
        <>
          Everything OBI connects to. Turn one off and every button that uses it stops, with the reason shown where the
          button was; the keys and secrets stay on the server, so turning it back on needs nothing else.
          {items.length > 0 && <> {on} of {items.length} on.</>}
        </>
      }
    >
      {error && (
        <div className="callout intg-err" role="alert">
          <Icon name="alert-circle" size={14} /> {error}
        </div>
      )}
      {(connected || connectError) && (
        <div className={`callout${connectError ? ' intg-err' : ''}`} role={connectError ? 'alert' : 'status'}>
          <Icon name={connectError ? 'alert-circle' : 'check-circle'} size={14} />{' '}
          {connectError ? `The mailbox was not connected: ${connectError}` : `${connected} is connected. OBI can now read and label its email.`}{' '}
          <button type="button" className="btn btn-sm is-ghost" onClick={clearConnect}>
            Dismiss
          </button>
        </div>
      )}
      {q.isError && !q.data && (
        <div className="wo-state">
          <Icon name="lock" size={22} />
          <b>Could not load the integrations</b>
          <span>{errText(q.error, 'Try again in a moment.')}</span>
        </div>
      )}
      {INTEGRATION_GROUPS.map((g) => {
        const rows = items.filter((i) => i.group === g);
        if (rows.length === 0) return null;
        return (
          <section key={g} className="card intg-group">
            <div className="card-head">
              <h3 className="card-title">{INTEGRATION_GROUP_LABELS[g]}</h3>
              <span className="card-meta">{rows.filter((r) => r.enabled).length} of {rows.length} on</span>
            </div>
            <ul className="intg-list">
              {rows.map((it) => (
                <IntegrationRow key={it.key} it={it} canEdit={canEdit} busy={flip.isPending && flip.variables?.key === it.key} onFlip={(enabled) => flip.mutate({ key: it.key, enabled })}
                  parts={all.filter((i) => i.part_of === it.key)} onFlipPart={(key, enabled) => flip.mutate({ key, enabled })} />
              ))}
            </ul>
          </section>
        );
      })}
    </AdminShell>
  );
}

// M15 (UAT Wave D): the chip says the CONNECTION state — On · set up,
// On · not set up, Off — from integrationState in shared, not the switch alone.
function stateOf(it: IntegrationStatus): { label: string; tone: 'ok' | 'warn' | 'off' | 'muted' } {
  return integrationState(it);
}

const changedText = (iso: string) =>
  easternDate(iso).toLocaleString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

function IntegrationRow({ it, canEdit, busy, onFlip, parts, onFlipPart }: {
  it: IntegrationStatus;
  canEdit: boolean;
  busy: boolean;
  onFlip: (enabled: boolean) => void;
  parts: IntegrationStatus[];
  onFlipPart: (key: string, enabled: boolean) => void;
}) {
  const [imgOk, setImgOk] = useState(true);
  // Folded to one line until See more: the texts and the connector's own panel.
  const [open, setOpen] = useState(false);
  const s = stateOf(it);
  const locked = Boolean(it.locked);
  // 0079 · a connector whose sending side does not exist yet (OBI →
  // Ecotrak): the switch is drawn off and cannot be turned on.
  const lockedOff = it.locked_off ?? null;
  return (
    <li className={`intg-row${it.enabled ? ' is-on' : ' is-off'}${open ? ' is-open' : ''}`}>
      <div className="intg-logo" aria-hidden="true">
        {imgOk ? (
          <img src={`/brand/integrations/${it.logo}`} alt="" width={44} height={44} onError={() => setImgOk(false)} />
        ) : (
          <span className="intg-mono">{it.name.slice(0, 1)}</span>
        )}
      </div>
      <div className="intg-text">
        <div className="intg-name">
          <b>{it.name}</b>
          <small>{it.vendor}</small>
          <span className={`chip chip-sm intg-state is-${s.tone}`}>{s.label}</span>
          <button
            type="button"
            className="intg-more"
            aria-expanded={open}
            aria-label={`${open ? 'See less' : 'See more'}: ${it.name}`}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? 'See less' : 'See more'}
          </button>
        </div>
        {open && (
          <>
            <p className="intg-summary">{it.summary}</p>
            {it.configured_note && <p className={`intg-note${it.configured || !it.built ? '' : ' is-warn'}`}>{it.configured_note}</p>}
            <p className="intg-off">
              <b>When off:</b> {it.off_means}
            </p>
            {it.changed_by && it.changed_at && (
              <p className="intg-changed">
                Changed by {it.changed_by.name} · {changedText(it.changed_at)}
              </p>
            )}
          </>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={it.enabled}
        aria-label={`${it.name}: ${it.enabled ? 'on' : 'off'}`}
        className={`intg-switch${it.enabled ? ' is-on' : ''}`}
        disabled={!canEdit || locked || Boolean(lockedOff) || busy}
        title={lockedOff ?? (locked ? 'Always on' : canEdit ? (it.enabled ? 'Turn off' : 'Turn on') : 'Only Admin › Integrations editors can change this')}
        onClick={() => onFlip(!it.enabled)}
      >
        <span className="intg-track"><span className="intg-knob" /></span>
        <span className="intg-switch-label">{locked ? 'Always on' : it.enabled ? 'On' : 'Off'}</span>
      </button>
      {open && (
        <>
          {it.key === 'ecotrak' && (
            <div className="intg-extra">
              <EcotrakPanel canEdit={canEdit} enabled={it.enabled} />
            </div>
          )}
          {it.key === 'clickup' && (
            <div className="intg-extra">
              <ClickUpPanel canEdit={canEdit} />
            </div>
          )}
          {EMAIL_INTAKE_BY_INTEGRATION[it.key] && (
            <div className="intg-extra">
              <EmailIntakePanel source={EMAIL_INTAKE_BY_INTEGRATION[it.key]!} canEdit={canEdit} enabled={it.enabled} />
            </div>
          )}
          {it.key === 'clickup_inbound' && (
            <div className="intg-extra">
              <ClickUpInboundPanel enabled={it.enabled} canEdit={canEdit} />
            </div>
          )}
          {it.key === 'teams' && (
            <div className="intg-extra">
              <TeamsPanel canEdit={canEdit} enabled={it.enabled} answers={parts} onFlipAnswer={onFlipPart} />
            </div>
          )}
          {it.key === 'teams_payments' && (
            <div className="intg-extra">
              <TeamsPaymentsPanel enabled={it.enabled} />
            </div>
          )}
          {it.key === 'mcp' && (
            <div className="intg-extra">
              <AiConnectorPanel />
            </div>
          )}
          {it.key === 'google_maps' && it.configured && (
            <div className="intg-extra">
              <GoogleMapsPanel enabled={it.enabled} />
            </div>
          )}
        </>
      )}
    </li>
  );
}
