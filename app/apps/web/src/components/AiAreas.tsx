/* 0258 · What a connected AI app may read, as a list of ticks (a super admin
   choosing) or of names (the person looking). */

import { AI_AREAS, AI_AREA_LABELS, type AiArea, type AiConnectionInfo } from '@theone/shared';
import { Icon } from './Icon';
import { stampText } from './ui/Sheet';

export function AiAreaTicks({ value, disabled, onChange }: { value: AiArea[]; disabled: boolean; onChange: (next: AiArea[]) => void }) {
  return (
    <div className="ai-areas" role="group" aria-label="What it can read">
      {AI_AREAS.map((a) => (
        <label key={a} className={`ai-area${disabled ? ' is-off' : ''}`}>
          <input
            type="checkbox"
            checked={value.includes(a)}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked ? AI_AREAS.filter((x) => x === a || value.includes(x)) : value.filter((x) => x !== a))}
          />
          <span><b>{AI_AREA_LABELS[a].label}</b><small>{AI_AREA_LABELS[a].about}</small></span>
        </label>
      ))}
    </div>
  );
}

export function AiAreaList({ areas }: { areas: AiArea[] }) {
  return (
    <ul className="ai-list">
      {areas.map((a) => (
        <li key={a}><Icon name="check" size={14} /><span><b>{AI_AREA_LABELS[a].label}</b><small>{AI_AREA_LABELS[a].about}</small></span></li>
      ))}
    </ul>
  );
}

export function AiApps({ items, busy, onDisconnect }: { items: AiConnectionInfo[]; busy: boolean; onDisconnect: (id: string) => void }) {
  return (
    <ul className="ai-apps">
      {items.map((c) => (
        <li key={c.id}>
          <span>
            <b>{c.platform_name}</b>
            <small>Connected {stampText(c.connected_at)} · {c.last_used_at ? `last used ${stampText(c.last_used_at)}` : 'not used yet'}</small>
          </span>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onDisconnect(c.id)}>Disconnect</button>
        </li>
      ))}
    </ul>
  );
}
