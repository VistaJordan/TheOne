// Messages on a work order (migration 0052).
//
// A message is internal (the team) or client-visible (goes to the client's
// CMMS). The client systems are the three a work order can name in its
// `Client Portal Type` field; a client-visible message gets ONE delivery row
// per system the work order is linked to, and that row is what an adapter
// (Corrigo, ServiceChannel, Ecotrak after go-live) flips from pending to sent.
// Pure vocabulary and rules live here so the API and the browser agree; the
// SQL and the adapters live under apps/api.

import type { FeedActor } from './index';
import type { MessageMention } from './mentions';

export type ClientMessageTarget = 'ecotrak' | 'corrigo' | 'servicechannel';

export const CLIENT_MESSAGE_TARGETS: readonly ClientMessageTarget[] = ['ecotrak', 'corrigo', 'servicechannel'];

export const CLIENT_MESSAGE_TARGET_LABELS: Record<ClientMessageTarget, string> = {
  ecotrak: 'Ecotrak',
  corrigo: 'Corrigo',
  servicechannel: 'ServiceChannel',
};

/** The bag key that says which client CMMS a work order came from (0033). */
export const CLIENT_PORTAL_TYPE_KEY = 'Client Portal Type';

/** Fields OBI fills in from the client and nobody types, on Add work order, a
    draft, the field editor and bulk edit alike, super admins included (Elise,
    2026-12-30). The client's portal is changed on the client. */
export const CLIENT_FILLED_FIELD_KEYS: readonly string[] = [CLIENT_PORTAL_TYPE_KEY];

export function clientFilledFieldMessage(label: string): string {
  return `"${label}" is filled in from the client. Change the client's Portal under Clients`;
}

/** Which client system a `Client Portal Type` value names, or null when the
 *  field is empty or names something we do not know. Tolerant of case and of
 *  "Service Channel" written as two words. */
export function clientMessageTarget(portalType: string | null | undefined): ClientMessageTarget | null {
  if (!portalType) return null;
  const v = portalType.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (v === 'ecotrak' || v === 'ecotrack') return 'ecotrak';
  if (v === 'corrigo') return 'corrigo';
  if (v === 'servicechannel') return 'servicechannel';
  return null;
}

/** 0098 · the portal a client system is, as the check-in method names it
    ("Portal: Service Channel"). */
export const CLIENT_SYSTEM_PORTAL_NAME: Record<ClientMessageTarget, string> = {
  ecotrak: 'Ecotrak',
  corrigo: 'Corrigo',
  servicechannel: 'Service Channel',
};

/** The portal a work order's `Client Portal Type` names, or null — the
    fallback when the FM's check-in entry names no portal. */
export function portalFromClientPortalType(portalType: string | null | undefined): string | null {
  const target = clientMessageTarget(portalType);
  return target ? CLIENT_SYSTEM_PORTAL_NAME[target] : null;
}

/** 0131 · `skipped` = posted while that client system could not send (switched
    off in Admin › Integrations, or no connector yet). Never sent later: an
    integration starts from the moment it is turned on. */
export type MessageDeliveryStatus = 'pending' | 'sent' | 'failed' | 'skipped';

/** 0131 · the Admin › Integrations switch that lets a client-visible message
    leave for each client system. */
export const CLIENT_MESSAGE_INTEGRATION: Record<ClientMessageTarget, 'ecotrak_outbound' | 'corrigo' | 'servicechannel'> = {
  ecotrak: 'ecotrak_outbound',
  corrigo: 'corrigo',
  servicechannel: 'servicechannel',
};

export interface MessageDelivery {
  target: ClientMessageTarget;
  status: MessageDeliveryStatus;
  /** The client system's own id for the note, once it accepted it. */
  external_id: string | null;
  error: string | null;
  attempts: number;
  sent_at: string | null;
  updated_at: string;
}

export type MessageSource = 'staff' | 'client';

/** 0205 · what a reaction can be. One per person per message; the same one
    again takes it back. */
export const MESSAGE_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '✅'] as const;

export interface MessageReaction {
  emoji: string;
  people: { id: string; name: string }[];
}

/** 0205 · a photo, a video or a file sent in an internal message. Not a Drive
    file: nobody reviews it, and whoever reads the message sees it. */
export interface MessageFile {
  id: string;
  file_name: string;
  content_type: string;
  byte_size: number;
}

/** Most files one message takes. */
export const MESSAGE_FILES_MAX = 10;

/** What a deleted message reads as, everywhere but the Logs. */
export const MESSAGE_DELETED_TEXT = 'This message was deleted';

/** A message in one line: its text, or what it is when it has none. */
export function messageSummary(m: { body: string; deleted_at?: string | null; files?: readonly MessageFile[] }): string {
  if (m.deleted_at) return MESSAGE_DELETED_TEXT;
  if (m.body.trim() !== '') return m.body;
  return describeMessageFiles(m.files ?? []);
}

export function describeMessageFiles(files: readonly { content_type: string }[]): string {
  const n = files.length;
  if (n === 0) return '';
  const all = (prefix: string) => files.every((f) => f.content_type.startsWith(prefix));
  const noun = all('image/') ? 'photo' : all('video/') ? 'video' : 'file';
  return n === 1 ? `Sent a ${noun}` : `Sent ${n} ${noun}s`;
}

/** 0205 · a person deletes their own internal message; nobody else's, and never
    one the client can see. */
export function messageDeletableBy(
  m: Pick<WoMessage, 'source' | 'author' | 'client_visible' | 'deleted_at'>,
  actorId: string,
  mayPost: boolean,
): boolean {
  return mayPost && m.source === 'staff' && !m.client_visible && !m.deleted_at && m.author?.id === actorId;
}

export interface WoMessage {
  id: string;
  /** 'staff' = one of us wrote it here; 'client' = it came in from their CMMS. */
  source: MessageSource;
  /** Null on a client-sourced message (no principal wrote it). */
  author: FeedActor | null;
  /** Who wrote it on the client's side, when the source is 'client'. */
  external_author: string | null;
  client_visible: boolean;
  body: string;
  created_at: string;
  edited_at: string | null;
  deliveries: MessageDelivery[];
  /** True once any client system has accepted it — edits are locked from then on. */
  sent: boolean;
  /** May the ACTING principal edit it right now (their own, unsent, permitted). */
  editable: boolean;
  /** 0089 · the people it @mentions (each "@Name" in the body is one of these). */
  mentions: MessageMention[];
  /** 0205 · set on a deleted message; its body is then empty. */
  deleted_at: string | null;
  /** May the ACTING principal delete it (their own, internal). */
  deletable: boolean;
  reactions: MessageReaction[];
  files: MessageFile[];
}

/** The client system a work order is linked to, as the Messages tab draws it. */
export interface ClientSystem {
  target: ClientMessageTarget;
  label: string;
  /** False until that system's adapter exists and its switch is on. A
   *  client-visible message posted meanwhile is kept here and never sent
   *  (0131: an integration starts from the moment it is turned on). */
  write_enabled: boolean;
}

/** A message is sent once ANY client system accepted it. */
export function messageIsSent(deliveries: readonly Pick<MessageDelivery, 'status'>[]): boolean {
  return deliveries.some((d) => d.status === 'sent');
}

/** The edit rule (0052): our own message, not yet sent anywhere, by its author. */
export function messageEditableBy(
  m: Pick<WoMessage, 'source' | 'author' | 'deliveries'> & { deleted_at?: string | null },
  actorId: string,
  mayEdit: boolean,
): boolean {
  if (!mayEdit || m.deleted_at) return false;
  if (m.source !== 'staff' || !m.author) return false;
  if (m.author.id !== actorId) return false;
  return !messageIsSent(m.deliveries);
}

/** Longest message body the API accepts (same bound the Updates composer had). */
export const WO_MESSAGE_MAX = 4000;

/** Permission paths. `create` on the first is posting at all; `edit` is
 *  changing one's own unsent message; `create` on the second is posting
 *  client-visible (unset inherits the first). */
export const MESSAGE_PERM_KEY = 'work_orders/comments';
export const CLIENT_MESSAGE_PERM_KEY = 'work_orders/comments/client';

/** Elise, 2026-11-15 (0142) · `view` on the client path is whether a person
 *  reads the client conversation at all (the Client visible tab, its messages
 *  in the Updates feed, the "Last client message" columns, the notices about
 *  them); unset inherits Messages, then Work orders. Posting to the client
 *  needs `create` AND `view` — nobody writes into a conversation they cannot
 *  read. */
export function mayViewClientMessages(allow: (key: string, action: 'view' | 'create') => boolean): boolean {
  return allow(CLIENT_MESSAGE_PERM_KEY, 'view');
}
export function mayMessageClient(allow: (key: string, action: 'view' | 'create') => boolean): boolean {
  return allow(CLIENT_MESSAGE_PERM_KEY, 'view') && allow(CLIENT_MESSAGE_PERM_KEY, 'create');
}

/** The list columns that read the client conversation; hidden with it. */
export const CLIENT_MESSAGE_COLUMN_KEYS = ['last_client_message', 'last_client_message_at'] as const;
