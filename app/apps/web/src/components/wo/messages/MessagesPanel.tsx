import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { markMessageNoticesSeen, type WoMessagesResponse } from '../../../api/client';
import { mayMessageClient, mayViewClientMessages } from '@theone/shared';
import { useAuth, useViewOnly } from '../../../auth/AuthProvider';
import { Icon } from '../../Icon';
import { feedTime } from '../../../lib/fields';
import { WoThread } from './WoThread';
import { MessageComposer } from './MessageComposer';

interface MessagesPanelProps {
  woId: string;
  woNumber: string;
  data: WoMessagesResponse | undefined;
  loading: boolean;
  error: boolean;
  queryKey: readonly unknown[];
}

type Lane = 'internal' | 'client';

/** 0052 · the Messages tab: the work order's own thread (internal and
    client-visible, on every work order) with its composer. The Quo technician
    thread moved to Tech Hub (0095, `TechTextsCard`).
    0114 · two tabs: **Internal** (the team's notes, one under the other) and
    **Client visible** (what the client wrote — on their portal, e.g. Ecotrak
    comments — with our replies in between). The tab also decides how the
    composer posts. A ?msg= link opens the tab that holds the message. */
export function MessagesPanel({ woId, woNumber, data, loading, error, queryKey }: MessagesPanelProps) {
  const viewOnly = useViewOnly();
  const [params] = useSearchParams();
  const { can } = useAuth();
  // 0142 · OM / OM Under Probation do not read the client conversation (the
  // API sends none of it); Senior OM reads it but does not post to it.
  const canSeeClient = mayViewClientMessages(can);
  const canMessageClient = mayMessageClient(can);
  const [picked, setPicked] = useState<Lane | null>(null);
  if (loading) {
    return (
      <div className="card" role="tabpanel" aria-label="Messages">
        <div className="tab-empty"><b>Loading messages…</b></div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="card" role="tabpanel" aria-label="Messages">
        <div className="tab-empty">
          <Icon name="alert" size={22} />
          <b>Could not load the messages</b>
          <span>Is the API running on :5174?</span>
        </div>
      </div>
    );
  }

  const { items: all, client_system: clientSystem } = data;
  const linked = params.get('msg') ? all.find((m) => m.id === params.get('msg')) : undefined;
  const lane: Lane = canSeeClient ? (picked ?? (linked?.client_visible ? 'client' : 'internal')) : 'internal';
  const clientItems = all.filter((m) => m.client_visible);
  const internalItems = all.filter((m) => !m.client_visible);
  const items = lane === 'client' ? clientItems : internalItems;
  const last = items.length > 0 ? items[items.length - 1].created_at : null;

  return (
    <div role="tabpanel" aria-label="Messages">
      <section className="card">
        <div className="card-head">
          <h2 className="card-title">Messages</h2>
          {clientSystem ? (
            <span
              className="chip chip-sm"
              title={
                clientSystem.write_enabled
                  ? `Client-visible messages go to ${clientSystem.label}`
                  : `${clientSystem.label} is not live: client-visible messages stay here and are not sent later`
              }
            >
              <Icon name="ext" size={12} />
              Client on {clientSystem.label}
              {!clientSystem.write_enabled && ' · sending off'}
            </span>
          ) : (
            <span className="chip chip-sm" title="Set Client Portal Type on the work order to link one">
              <Icon name="lock" size={12} />
              No client system linked
            </span>
          )}
          {canSeeClient && (
          <div className="seg msg-lanes" role="tablist" aria-label="Which messages">
            <button
              type="button"
              role="tab"
              className={`seg-btn${lane === 'internal' ? ' is-on' : ''}`}
              aria-selected={lane === 'internal'}
              onClick={() => setPicked('internal')}
            >
              <Icon name="lock" size={12} />
              Internal <span className="msg-lane-count">{internalItems.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              className={`seg-btn${lane === 'client' ? ' is-on' : ''}`}
              aria-selected={lane === 'client'}
              onClick={() => setPicked('client')}
            >
              <Icon name="globe" size={12} />
              Client visible <span className="msg-lane-count">{clientItems.length}</span>
            </button>
          </div>
          )}
          <span className="card-meta">
            {items.length} message{items.length === 1 ? '' : 's'}
            {last ? ` · last ${feedTime(last)}` : ' · oldest first'}
          </span>
        </div>

        <MarkNoticesSeen woNumber={woNumber} ids={items.map((m) => m.id)} />
        <WoThread items={items} woId={woId} queryKey={queryKey} clientSystem={clientSystem} lane={lane} />

        {viewOnly ? null : lane === 'client' && !canMessageClient ? (
          <p className="composer-locked">
            <Icon name="lock" size={12} /> Your role cannot message the client. Post on the Internal tab instead.
          </p>
        ) : (
          <MessageComposer
            woId={woId}
            woNumber={woNumber}
            queryKey={queryKey}
            clientSystem={clientSystem}
            clientVisible={lane === 'client'}
            storageReady={data.storage_ready}
          />
        )}
      </section>
    </div>
  );
}

/** Elise 2026-11-14: a message on screen is a notice read — the person's
    notices about the messages this tab shows are marked read, and the
    Notifications badge and list re-read. Asked again only when the shown
    set changes. */
function MarkNoticesSeen({ woNumber, ids }: { woNumber: string; ids: string[] }) {
  const qc = useQueryClient();
  const key = ids.join(',');
  useEffect(() => {
    if (!key) return;
    let live = true;
    markMessageNoticesSeen(woNumber, key.split(','))
      .then((r) => {
        if (live && r.changed > 0) void qc.invalidateQueries({ queryKey: ['notices'] });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [woNumber, key, qc]);
  return null;
}
