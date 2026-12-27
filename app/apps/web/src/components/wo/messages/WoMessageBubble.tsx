import { Fragment, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  MESSAGE_DELETED_TEXT,
  MESSAGE_REACTIONS,
  WO_MESSAGE_MAX,
  isConvertedVideoType,
  isPlayableVideoType,
  mayMessageClient,
  mentionsInBody,
  splitMentions,
} from '@theone/shared';
import type { ClientSystem, MentionCandidate, MessageDelivery, WoMessage, WoMessagesResponse } from '../../../api/client';
import {
  deleteWorkOrderMessage,
  messageFileUrl,
  patchWorkOrderMessage,
  reactToWorkOrderMessage,
  type WoMessageResponse,
} from '../../../api/client';
import { ConfirmDialog } from '../../ConfirmDialog';
import { useAuth } from '../../../auth/AuthProvider';
import { ConvertedVideo } from '../ConvertedVideo';
import { Icon } from '../../Icon';
import { feedTime, initials } from '../../../lib/fields';
import { MentionTextarea, useMentionCandidates } from './MentionTextarea';

interface WoMessageBubbleProps {
  message: WoMessage;
  woId: string;
  queryKey: readonly unknown[];
  clientSystem: ClientSystem | null;
  /** 0089 · opened from a mention notice (?msg=<id>): drawn highlighted. */
  highlighted?: boolean;
}

/** The picture types a browser draws itself; a HEIC is a link. */
const INLINE_IMAGE = /^image\/(jpeg|png|webp|gif)$/;

type IconName = Parameters<typeof Icon>[0]['name'];

interface Foot {
  icon: IconName;
  label: string;
  tone: 'internal' | 'pending' | 'sent' | 'failed' | 'unlinked' | 'skipped';
}

const LABELS: Record<MessageDelivery['target'], string> = {
  ecotrak: 'Ecotrak',
  corrigo: 'Corrigo',
  servicechannel: 'ServiceChannel',
};

/** What a message's delivery line says. One line per client system it was
    queued for; an internal message says so; a client-visible one on a work
    order with no client system says that too, honestly. */
function footFor(m: WoMessage, clientSystem: ClientSystem | null): Foot[] {
  if (m.source === 'client') return [];
  if (!m.client_visible) return [{ icon: 'lock', label: 'Internal · the team only', tone: 'internal' }];
  if (m.deliveries.length === 0) {
    return [{
      icon: 'ext',
      label: clientSystem
        ? `Visible to the client · not queued for ${clientSystem.label} (linked after this was posted)`
        : 'Visible to the client · no client system linked to this work order',
      tone: 'unlinked',
    }];
  }
  return m.deliveries.map((d) => {
    const sys = LABELS[d.target] ?? d.target;
    if (d.status === 'sent') {
      return { icon: 'check-check', label: `Sent to ${sys}${d.sent_at ? ` · ${feedTime(d.sent_at)}` : ''}`, tone: 'sent' };
    }
    if (d.status === 'failed') {
      return { icon: 'alert-circle', label: `Could not send to ${sys}${d.error ? `: ${d.error}` : ''}`, tone: 'failed' };
    }
    // 0131 · posted while the system was not live: kept here, never sent.
    if (d.status === 'skipped') {
      return { icon: 'ext', label: `Not sent to ${sys} · it was not live when this was posted`, tone: 'skipped' };
    }
    return { icon: 'clock', label: `Queued for ${sys}`, tone: 'pending' };
  });
}

/** 0052 · one message in the work order's thread. Ours sit on the right:
    client-visible ones accent-tinted, internal ones dashed and neutral. A
    message that came in from the client's CMMS sits on the left. The author
    may edit their own message until a client system has accepted it. */
export function WoMessageBubble({ message: m, woId, queryKey, clientSystem, highlighted = false }: WoMessageBubbleProps) {
  const fromClient = m.source === 'client';
  const who = fromClient ? (m.external_author ?? 'Client') : (m.author?.name ?? 'Unknown');
  const cls = [
    'msg',
    fromClient ? 'msg-from-client' : 'msg-out',
    !fromClient && !m.client_visible ? 'msg-internal' : '',
    highlighted ? 'is-highlighted' : '',
  ].filter(Boolean).join(' ');

  const { can, actingAs } = useAuth();
  const canMessageClient = mayMessageClient(can); // 0142 · view and create
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.body);
  const [draftClient, setDraftClient] = useState(m.client_visible);

  // 0089 · the edit box offers the same @ list; the people already mentioned
  // start out picked.
  const candidates = useMentionCandidates(woId, editing);
  const [picked, setPicked] = useState<MentionCandidate[]>([]);
  const draftMentions = mentionsInBody(draft.trim(), picked);
  const mentionIds = (list: readonly { id: string }[]) => list.map((x) => x.id).sort().join(',');
  const mentionsChanged = mentionIds(draftMentions) !== mentionIds(m.mentions);

  const written = (res: WoMessageResponse) => {
    qc.setQueryData<WoMessagesResponse>(queryKey, (curr) =>
      curr ? { ...curr, items: curr.items.map((i) => (i.id === res.item.id ? res.item : i)) } : curr,
    );
    qc.invalidateQueries({ queryKey });
    qc.invalidateQueries({ queryKey: ['wo-feed', woId] });
    qc.invalidateQueries({ queryKey: ['wo-activity', woId] });
  };

  const save = useMutation({
    mutationFn: () =>
      patchWorkOrderMessage(woId, m.id, {
        ...(draft.trim() !== m.body ? { body: draft.trim() } : {}),
        ...(draftClient !== m.client_visible ? { client_visible: draftClient } : {}),
        ...(mentionsChanged ? { mentions: draftMentions.map((x) => x.id) } : {}),
      }),
    onSuccess: (res) => {
      written(res);
      setEditing(false);
    },
  });

  // 0205 · react to an internal message, delete one's own.
  const mayReact = !m.client_visible && !m.deleted_at && can('work_orders/comments', 'create');
  const [picking, setPicking] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const react = useMutation({
    mutationFn: (emoji: string) => reactToWorkOrderMessage(woId, m.id, emoji),
    onMutate: () => setPicking(false),
    onSuccess: written,
  });
  const remove = useMutation({
    mutationFn: () => deleteWorkOrderMessage(woId, m.id),
    onSuccess: written,
    onSettled: () => setConfirmDelete(false),
  });
  const actError = (react.error ?? remove.error) as Error | null;

  const startEdit = () => {
    setDraft(m.body);
    setDraftClient(m.client_visible);
    setPicked(m.mentions.map((x) => ({ id: x.id, name: x.name, role_label: null })));
    save.reset();
    setEditing(true);
  };

  const trimmed = draft.trim();
  const changed = trimmed !== m.body || draftClient !== m.client_visible || mentionsChanged;
  const canSave = trimmed.length > 0 && trimmed.length <= WO_MESSAGE_MAX && changed && !save.isPending;

  return (
    <li className={cls} id={`msg-${m.id}`}>
      <span className="msg-av" aria-hidden="true">{initials(who)}</span>
      <div className="bubble">
        <div className="msg-head">
          <span className="msg-who">{who}</span>
          {fromClient ? (
            <span className="tag tag-client">
              <Icon name="ext" size={12} />
              From client
            </span>
          ) : m.client_visible ? (
            <span className="tag tag-client">
              <Icon name="globe" size={12} />
              Client
            </span>
          ) : (
            <span className="tag">
              <Icon name="lock" size={12} />
              Internal
            </span>
          )}
          {m.edited_at && !editing && !m.deleted_at && (
            <span className="msg-edited" title={`Edited ${feedTime(m.edited_at)}`}>edited</span>
          )}
          <time className="msg-time" dateTime={m.created_at}>{feedTime(m.created_at)}</time>
        </div>

        {editing ? (
          <div className="msg-editing">
            <MentionTextarea
              className="composer-input"
              aria-label="Edit message"
              maxLength={WO_MESSAGE_MAX}
              value={draft}
              onChange={setDraft}
              candidates={candidates}
              onMention={(person) => setPicked((curr) => (curr.some((c) => c.id === person.id) ? curr : [...curr, person]))}
              autoFocus
            />
            <div className="msg-edit-actions">
              <div className="seg" role="group" aria-label="Message visibility">
                <button
                  type="button"
                  className={`seg-btn${draftClient ? '' : ' is-on'}`}
                  aria-pressed={!draftClient}
                  onClick={() => setDraftClient(false)}
                >
                  <Icon name="lock" size={12} />
                  Internal
                </button>
                <button
                  type="button"
                  className={`seg-btn${draftClient ? ' is-on' : ''}`}
                  aria-pressed={draftClient}
                  disabled={!canMessageClient || m.files.length > 0}
                  title={
                    !canMessageClient
                      ? 'Your role cannot message the client'
                      : m.files.length > 0
                        ? 'A message with photos or files stays internal'
                        : undefined
                  }
                  onClick={() => setDraftClient(true)}
                >
                  <Icon name="globe" size={12} />
                  Client-visible
                </button>
              </div>
              {save.isError && (
                <span className="composer-err" role="alert">
                  {(save.error as Error).message || 'Could not save the change.'}
                </span>
              )}
              <button type="button" className="btn btn-sm" onClick={() => setEditing(false)} disabled={save.isPending}>
                Cancel
              </button>
              <button type="button" className="btn btn-sm btn-primary" disabled={!canSave} onClick={() => save.mutate()}>
                <Icon name="check" size={12} />
                {save.isPending ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        ) : m.deleted_at ? (
          <p className="msg-txt is-deleted">
            <Icon name="trash" size={12} /> {MESSAGE_DELETED_TEXT}
          </p>
        ) : m.body === '' ? null : (
          <p className="msg-txt">
            {splitMentions(m.body, m.mentions).map((seg, i) =>
              seg.kind === 'mention' ? (
                <span key={i} className={`mention${seg.id === actingAs?.id ? ' is-me' : ''}`}>{seg.text}</span>
              ) : (
                <Fragment key={i}>{seg.text}</Fragment>
              ),
            )}
          </p>
        )}

        {m.files.length > 0 && (
          <div className="msg-files">
            {m.files.map((f) => {
              const url = messageFileUrl(woId, m.id, f.id);
              if (INLINE_IMAGE.test(f.content_type)) {
                return (
                  <a key={f.id} href={url} target="_blank" rel="noreferrer" title={`Open ${f.file_name}`}>
                    <img className="msg-media" src={url} alt={f.file_name} loading="lazy" />
                  </a>
                );
              }
              if (isPlayableVideoType(f.content_type)) {
                return <video key={f.id} className="msg-media" src={url} controls preload="metadata" aria-label={f.file_name} />;
              }
              if (isConvertedVideoType(f.content_type)) {
                return <ConvertedVideo key={f.id} className="msg-media" url={url} name={f.file_name} onDemand />;
              }
              return (
                <a key={f.id} className="msg-file" href={url} target="_blank" rel="noreferrer">
                  <Icon name="clip" size={12} />
                  {f.file_name}
                </a>
              );
            })}
          </div>
        )}

        {m.reactions.length > 0 && !m.deleted_at && (
          <div className="msg-reactions">
            {m.reactions.map((r) => (
              <button
                key={r.emoji}
                type="button"
                className={`msg-reaction${r.people.some((p) => p.id === actingAs?.id) ? ' is-mine' : ''}`}
                title={r.people.map((p) => p.name).join(', ')}
                aria-label={`${r.emoji} ${r.people.map((p) => p.name).join(', ')}`}
                disabled={!mayReact || react.isPending}
                onClick={() => react.mutate(r.emoji)}
              >
                {r.emoji} <span>{r.people.length}</span>
              </button>
            ))}
          </div>
        )}

        {picking && (
          <div className="msg-picker" role="group" aria-label="Pick a reaction">
            {MESSAGE_REACTIONS.map((e) => (
              <button key={e} type="button" aria-label={`React ${e}`} disabled={react.isPending} onClick={() => react.mutate(e)}>
                {e}
              </button>
            ))}
          </div>
        )}

        {actError && <p className="composer-err" role="alert">{actError.message}</p>}

        {confirmDelete && (
          <ConfirmDialog
            title="Delete this message?"
            message="Everyone will see that a message was deleted. What it said stays in the Logs."
            confirmLabel="Delete message"
            danger
            busy={remove.isPending}
            busyLabel="Deleting…"
            onConfirm={() => remove.mutate()}
            onCancel={() => setConfirmDelete(false)}
          />
        )}

        {!editing && !m.deleted_at && footFor(m, clientSystem).map((f, i) => (
          <div key={i} className={`msg-foot is-${f.tone}`}>
            <Icon name={f.icon} size={12} />
            {f.label}
            {i === 0 && mayReact && (
              <button type="button" className="msg-edit-btn" aria-expanded={picking} onClick={() => setPicking((v) => !v)}>
                <Icon name="thumb-up" size={12} />
                React
              </button>
            )}
            {i === 0 && m.deletable && (
              <button type="button" className="msg-edit-btn" onClick={() => setConfirmDelete(true)}>
                <Icon name="trash" size={12} />
                Delete
              </button>
            )}
            {i === 0 && m.editable && (
              <button type="button" className="msg-edit-btn" onClick={startEdit} title="Edit this message">
                <Icon name="pencil" size={12} />
                Edit
              </button>
            )}
            {i === 0 && !m.editable && m.sent && m.author && (
              <span className="msg-locked" title="Sent to the client — it can no longer be edited">
                <Icon name="lock" size={12} />
              </span>
            )}
          </div>
        ))}
      </div>
    </li>
  );
}
