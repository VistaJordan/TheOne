// Messages on a work order (migration 0052) — the Messages tab's own thread.
//
// A message is a `comment` row: internal (the team) or client-visible. A
// client-visible one on a work order linked to a client CMMS (`Client Portal
// Type`) gets one pending `comment_delivery` row for that system — the outbox
// the integration adapters flip to sent. Nothing sends today (no adapter is
// registered, see modules/integrations/clientMessages.ts), so every delivery
// sits at pending and the tab says so honestly.
//
// Rules: a message may be edited by its author only while no client system
// has accepted it (any `sent` delivery locks it, for good); a client-sourced
// message (source = 'client', written on their side) is never editable here.
//
// Every write lands in activity_log: comment_added (the post, as before),
// message_edited (before/after body and visibility), client_message_sent /
// client_message_failed (a delivery flipping), client_message_received (an
// inbound note). The actor is resolved BEFORE any transaction opens: a read
// that needs no lock runs on the pool first (the rule is written out at
// withTransaction in packages/db/src/client.ts).

import { query, withTransaction } from '../db.js';
import { ApiError } from '../errors.js';
import {
  CLIENT_MESSAGE_TARGET_LABELS,
  CLIENT_PORTAL_TYPE_KEY,
  ECOTRAK_ID_KEY,
  MENTION_NOTICE_KIND,
  MESSAGE_PERM_KEY,
  clientMessageTarget,
  MESSAGE_DELETED_TEXT,
  describeMessageFiles,
  mentionsInBody,
  messageDeletableBy,
  messageEditableBy,
  messageWatcherNames,
  messageIsSent,
  mayViewClientMessages,
  tabPermKey,
} from '@theone/shared';
import type {
  ClientMessageTarget,
  ClientSystem,
  FeedActor,
  MentionCandidate,
  MessageDelivery,
  MessageFile,
  MessageMention,
  MessageReaction,
  WoMessage,
  WoMessagesResponse,
} from '@theone/shared';
import { actingFromPrincipal, type ActingPrincipal } from './activity.js';
import { PRINCIPAL_COLUMNS, PRINCIPAL_FROM, toPrincipal, type PrincipalRow } from './auth.js';
import { allowFor, type Allow } from './permissions.js';
import { getMessages as getQuoMessages } from './messages.js';
import { claimMessageFile, storageReady, streamStoredFile } from './attachments.js';
import { notify } from './notices.js';
import { Params } from './woFields.js';
import { woScopeSql } from './woScope.js';
import { clientMessageAdapter, clientWriteEnabled } from '../modules/integrations/clientMessages.js';
import { serviceActorId } from './serviceActors.js';

const ISO = (col: string) =>
  `to_char((${col} AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

// ── The client system a work order is linked to ─────────────────────────────

interface LinkRow {
  wo_number: string;
  portal: string | null;
  ecotrak_id: string | null;
}

async function loadLink(taskId: string): Promise<{ target: ClientMessageTarget | null; row: LinkRow } | null> {
  const res = await query<LinkRow>(
    `SELECT t.wo_number            AS wo_number,
            t.fields ->> $2        AS portal,
            t.fields ->> $3        AS ecotrak_id
       FROM task t
      WHERE t.id = $1`,
    [taskId, CLIENT_PORTAL_TYPE_KEY, ECOTRAK_ID_KEY],
  );
  const row = res.rows[0];
  if (!row) return null;
  return { target: clientMessageTarget(row.portal), row };
}

function describeSystem(target: ClientMessageTarget | null): ClientSystem | null {
  if (!target) return null;
  return { target, label: CLIENT_MESSAGE_TARGET_LABELS[target], write_enabled: clientWriteEnabled(target) };
}

/** 0131 · why a client-visible message was not queued. */
function notLiveError(target: ClientMessageTarget): string {
  return `Not sent: ${CLIENT_MESSAGE_TARGET_LABELS[target]} was not live when this was posted`;
}

/** 0131 · an integration was just turned on: whatever still waits for it was
 *  queued before that moment and is skipped, never sent. */
export async function skipQueuedDeliveries(target: ClientMessageTarget): Promise<number> {
  const r = await query(
    `UPDATE comment_delivery SET status = 'skipped', error = $2
      WHERE target = $1 AND status = 'pending'`,
    [target, `Not sent: posted before ${CLIENT_MESSAGE_TARGET_LABELS[target]} was turned on`],
  );
  return (r as { rowCount?: number | null }).rowCount ?? 0;
}

// ── Reading the thread ───────────────────────────────────────────────────────

interface MessageRow {
  id: string;
  source: 'staff' | 'client';
  body: string;
  client_visible: boolean;
  external_author: string | null;
  author_id: string | null;
  author_name: string | null;
  author_kind: 'human' | 'service' | null;
  edited_at: string | null;
  created_at: string;
  deliveries: MessageDelivery[] | string | null;
  mentions: MessageMention[] | string | null;
  deleted_at: string | null;
  reactions: MessageReaction[] | null;
  files: MessageFile[] | null;
}

const MESSAGE_SELECT = `
  SELECT c.id::text                AS id,
         c.source                  AS source,
         c.body                    AS body,
         c.client_visible          AS client_visible,
         c.external_author         AS external_author,
         p.id::text                AS author_id,
         p.display_name            AS author_name,
         p.kind::text              AS author_kind,
         ${ISO('c.edited_at')}     AS edited_at,
         ${ISO('c.created_at')}    AS created_at,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
                    'target',      d.target,
                    'status',      d.status,
                    'external_id', d.external_id,
                    'error',       d.error,
                    'attempts',    d.attempts,
                    'sent_at',     ${ISO('d.sent_at')},
                    'updated_at',  ${ISO('d.updated_at')}
                  ) ORDER BY d.created_at)
             FROM comment_delivery d
            WHERE d.comment_id = c.id
         ), '[]'::jsonb)           AS deliveries,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object('id', mp.id::text, 'name', mp.display_name)
                            ORDER BY m.created_at, mp.display_name)
             FROM comment_mention m
             JOIN principal mp ON mp.id = m.principal_id
            WHERE m.comment_id = c.id
         ), '[]'::jsonb)           AS mentions,
         ${ISO('c.deleted_at')}    AS deleted_at,
         (SELECT jsonb_agg(jsonb_build_object('emoji', g.emoji, 'people', g.people) ORDER BY g.first_at)
            FROM (SELECT r.emoji, min(r.created_at) AS first_at,
                         jsonb_agg(jsonb_build_object('id', rp.id::text, 'name', rp.display_name) ORDER BY r.created_at) AS people
                    FROM comment_reaction r JOIN principal rp ON rp.id = r.principal_id
                   WHERE r.comment_id = c.id GROUP BY r.emoji) g) AS reactions,
         (SELECT jsonb_agg(jsonb_build_object('id', f.id::text, 'file_name', f.file_name,
                                              'content_type', f.content_type, 'byte_size', f.byte_size) ORDER BY f.position)
            FROM comment_file f
           WHERE f.comment_id = c.id AND c.deleted_at IS NULL) AS files
    FROM comment c
    LEFT JOIN principal p ON p.id = c.author_principal_id
`;

function toDeliveries(v: MessageRow['deliveries']): MessageDelivery[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    try { return JSON.parse(v) as MessageDelivery[]; } catch { return []; }
  }
  return [];
}

function toMentions(v: MessageRow['mentions']): MessageMention[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    try { return JSON.parse(v) as MessageMention[]; } catch { return []; }
  }
  return [];
}

function mapRow(r: MessageRow, actor: ActingPrincipal, allow: Allow): WoMessage {
  const author: FeedActor | null =
    r.author_id && r.author_name
      ? { id: r.author_id, name: r.author_name, kind: r.author_kind ?? 'human' }
      : null;
  const deliveries = toDeliveries(r.deliveries);
  const base = {
    id: r.id,
    source: r.source,
    author,
    external_author: r.external_author,
    client_visible: r.client_visible === true,
    body: r.body ?? '',
    created_at: r.created_at,
    edited_at: r.edited_at,
    deliveries,
    deleted_at: r.deleted_at,
  };
  return {
    ...base,
    sent: messageIsSent(deliveries),
    editable: messageEditableBy(base, actor.id, allow(MESSAGE_PERM_KEY, 'edit')),
    deletable: messageDeletableBy(base, actor.id, allow(MESSAGE_PERM_KEY, 'create')),
    mentions: toMentions(r.mentions),
    reactions: r.reactions ?? [],
    files: r.files ?? [],
  };
}

/** GET /work-orders/:id/messages — oldest-first thread, the client system,
 *  and the Quo technician thread the tab also draws. */
export async function listMessages(
  taskId: string,
  actor: ActingPrincipal,
  allow: Allow,
): Promise<WoMessagesResponse> {
  // 0142 · without the client path's view the client conversation is not
  // there at all: its messages never leave the API.
  const internalOnly = mayViewClientMessages(allow) ? '' : ' AND NOT c.client_visible';
  const res = await query<MessageRow>(
    `${MESSAGE_SELECT} WHERE c.task_id = $1${internalOnly} ORDER BY c.created_at ASC, c.id ASC`,
    [taskId],
  );
  const link = await loadLink(taskId);
  const quo = await getQuoMessages(taskId);
  return {
    items: res.rows.map((r) => mapRow(r, actor, allow)),
    client_system: describeSystem(link?.target ?? null),
    quo,
    storage_ready: storageReady(),
  };
}

async function loadMessage(
  taskId: string,
  messageId: string,
  actor: ActingPrincipal,
  allow: Allow,
): Promise<WoMessage | null> {
  const res = await query<MessageRow>(
    `${MESSAGE_SELECT} WHERE c.task_id = $1 AND c.id = $2`,
    [taskId, messageId],
  );
  const r = res.rows[0];
  if (r && r.client_visible === true && !mayViewClientMessages(allow)) return null; // 0142
  return r ? mapRow(r, actor, allow) : null;
}

// ── Who can be @mentioned (0089) ─────────────────────────────────────────────
//
// Mentioning someone sends them to the work order, so it may only name a
// person who can open it: an active human with `work_orders` view and the
// Messages tab, and the work order inside THEIR rule-8.5 scope and site list.
// Each person's scope is their own predicate (woScopeSql as them); all of
// them are asked in one statement against the one task row.

const SCOPE_CHUNK = 200;

export async function mentionCandidates(
  taskId: string,
  names?: readonly string[],
  /** 0142 · a client-visible message: only people who read the client conversation. */
  clientVisible = false,
): Promise<MentionCandidate[]> {
  if (names && names.length === 0) return [];
  const res = names
    ? await query<PrincipalRow>(
        `SELECT ${PRINCIPAL_COLUMNS} ${PRINCIPAL_FROM}
          WHERE p.kind = 'human' AND p.status <> 'disabled'
            AND lower(btrim(p.display_name)) = ANY($1::text[])
          ORDER BY lower(p.display_name), p.id`,
        [names.map((n) => n.trim().toLowerCase())],
      )
    : await query<PrincipalRow>(
        `SELECT ${PRINCIPAL_COLUMNS} ${PRINCIPAL_FROM}
          WHERE p.kind = 'human' AND p.status <> 'disabled'
          ORDER BY lower(p.display_name), p.id`,
      );
  const people = res.rows
    .map((r) => ({ row: r, actor: actingFromPrincipal(toPrincipal(r)) }))
    .filter(({ actor }) => {
      const allow = allowFor(actor);
      return (
        allow('work_orders', 'view') &&
        allow(tabPermKey('messages'), 'view') &&
        (!clientVisible || mayViewClientMessages(allow))
      );
    });

  const inScope = new Set<string>();
  for (let i = 0; i < people.length; i += SCOPE_CHUNK) {
    const chunk = people.slice(i, i + SCOPE_CHUNK);
    const p = new Params();
    const cols = chunk.map(({ actor }, j) => `(${woScopeSql(actor, p) ?? 'TRUE'}) AS c${j}`);
    const hole = p.add(taskId);
    const scoped = await query<Record<string, boolean>>(
      `SELECT ${cols.join(', ')} FROM task t WHERE t.id = ${hole}`,
      p.values,
    );
    const row = scoped.rows[0];
    if (!row) return [];
    chunk.forEach(({ actor }, j) => {
      if (row[`c${j}`] === true) inScope.add(actor.id);
    });
  }

  return people
    .filter(({ actor }) => inScope.has(actor.id))
    .map(({ row }) => ({ id: row.id, name: row.display_name, role_label: row.role_label }));
}

/** The people a message may mention: every id asked for must be a candidate
 *  (400 `MENTION_NOT_ALLOWED` otherwise, naming nobody the asker cannot see),
 *  and only those whose "@Name" is in the body are kept. */
async function resolveMentions(
  taskId: string,
  body: string,
  ids: readonly string[] | undefined,
  clientVisible = false,
): Promise<MentionCandidate[]> {
  if (!ids || ids.length === 0) return [];
  const candidates = await mentionCandidates(taskId, undefined, clientVisible);
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const unknown = ids.filter((id) => !byId.has(id));
  if (unknown.length > 0) {
    throw new ApiError(
      'BAD_REQUEST',
      unknown.length === 1
        ? clientVisible
          ? 'One of the people mentioned cannot see the client messages, so they cannot be mentioned on one'
          : 'One of the people mentioned cannot open this work order, so they cannot be mentioned on it'
        : clientVisible
          ? `${unknown.length} of the people mentioned cannot see the client messages, so they cannot be mentioned on one`
          : `${unknown.length} of the people mentioned cannot open this work order, so they cannot be mentioned on it`,
      { code: 'MENTION_NOT_ALLOWED', principal_ids: unknown },
    );
  }
  return mentionsInBody(body, ids.map((id) => byId.get(id)!));
}

/** Tell the newly mentioned people, after the commit. Never throws (notify). */
async function notifyMentioned(
  taskId: string,
  commentId: string,
  body: string,
  people: readonly { id: string }[],
  actor: ActingPrincipal,
): Promise<void> {
  if (people.length === 0) return;
  const wo = await query<{ wo_number: string }>(`SELECT wo_number FROM task WHERE id = $1`, [taskId]);
  const woNumber = wo.rows[0]?.wo_number ?? 'a work order';
  const snippet = body.length > 280 ? `${body.slice(0, 279)}…` : body;
  await notify(people.map((p) => p.id), {
    kind: MENTION_NOTICE_KIND,
    title: `${actor.name} mentioned you on ${woNumber}`,
    body: snippet,
    link: `/work-orders/${encodeURIComponent(woNumber)}?tab=messages&msg=${commentId}`,
    actorId: actor.id,
  });
}

/** Elise, 2026-11-12 · tell the work order's dispatcher (Assignee), TL and ATL
 *  about a message someone else posted, internal or client-visible, mentioned
 *  or not — minus the people the mention notice already told. Only a person
 *  who can open the work order and its Messages tab is told (the mention
 *  candidates' test). After the commit; never throws (notify). */
async function notifyWatchers(
  taskId: string,
  commentId: string,
  body: string,
  clientVisible: boolean,
  alreadyTold: readonly { id: string }[],
  actor: ActingPrincipal,
): Promise<void> {
  try {
    const wo = await query<{ wo_number: string; fields: Record<string, unknown> | null }>(
      `SELECT wo_number, fields FROM task WHERE id = $1`,
      [taskId],
    );
    const row = wo.rows[0];
    if (!row) return;
    const told = new Set([actor.id, ...alreadyTold.map((p) => p.id)]);
    const people = (await mentionCandidates(taskId, messageWatcherNames(row.fields), clientVisible)).filter((p) => !told.has(p.id));
    if (people.length === 0) return;
    const snippet = body.length > 280 ? `${body.slice(0, 279)}…` : body;
    await notify(people.map((p) => p.id), {
      kind: 'wo_message',
      title: `${actor.name} posted ${clientVisible ? 'a client-visible' : 'an internal'} message on ${row.wo_number}`,
      body: snippet,
      link: `/work-orders/${encodeURIComponent(row.wo_number)}?tab=messages&msg=${commentId}`,
      actorId: actor.id,
    });
  } catch (err) {
    console.error('[messages] watcher notice failed', { task_id: taskId, comment_id: commentId, err });
  }
}

// ── Posting ──────────────────────────────────────────────────────────────────

export interface PostMessageInput {
  body: string;
  client_visible: boolean;
  /** 0089 · the people picked from the @ list; see resolveMentions. */
  mentions?: string[];
  /** 0205 · photos, videos and files already in the store (internal only). */
  files?: { file_name: string; storage_key: string; ticket: string }[];
}

/** Post a message. One transaction: the comment row, its pending delivery
 *  when it is client-visible and the work order names a client system, and
 *  the `comment_added` audit row. Then the outbox is tried (a no-op until an
 *  adapter exists). */
export async function postMessage(
  taskId: string,
  input: PostMessageInput,
  actor: ActingPrincipal,
  allow: Allow,
): Promise<WoMessage> {
  const link = await loadLink(taskId);
  const target = input.client_visible ? (link?.target ?? null) : null;
  const mentioned = await resolveMentions(taskId, input.body, input.mentions, input.client_visible);
  const files: Awaited<ReturnType<typeof claimMessageFile>>[] = [];
  for (const f of input.files ?? []) files.push(await claimMessageFile(taskId, actor.id, f));
  // What the notices say when the message is only photos or videos.
  const said = input.body || describeMessageFiles(files);
  let commentId: string | null = null;

  await withTransaction(async (tx) => {
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO comment (task_id, author_principal_id, body, client_visible, source)
       VALUES ($1, $2, $3, $4, 'staff')
       RETURNING id::text AS id`,
      [taskId, actor.id, input.body, input.client_visible],
    );
    commentId = ins.rows[0].id;

    if (mentioned.length > 0) {
      await tx.query(
        `INSERT INTO comment_mention (comment_id, principal_id)
         SELECT $1, unnest($2::uuid[])
         ON CONFLICT DO NOTHING`,
        [commentId, mentioned.map((m) => m.id)],
      );
    }

    for (const [i, f] of files.entries()) {
      await tx.query(
        `INSERT INTO comment_file (comment_id, file_name, content_type, byte_size, storage_key, position)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [commentId, f.file_name, f.content_type, f.byte_size, f.storage_key, i],
      );
    }

    if (target) {
      // 0131 · queued only when the system can send now; otherwise kept here
      // as skipped, so turning the integration on later never sends it.
      const skipped = !clientWriteEnabled(target);
      await tx.query(
        `INSERT INTO comment_delivery (comment_id, target, status, error) VALUES ($1, $2, $3, $4)`,
        [commentId, target, skipped ? 'skipped' : 'pending', skipped ? notLiveError(target) : null],
      );
    }

    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'comment_added', NULL, NULL, $3::jsonb)`,
      [
        actor.id,
        taskId,
        JSON.stringify({
          comment_id: commentId,
          client_visible: input.client_visible,
          source: 'staff',
          ...(target ? { delivery: target } : {}),
          ...(files.length > 0 ? { files: files.map((f) => f.file_name) } : {}),
          ...(mentioned.length > 0 ? { mentions: mentioned.map((m) => ({ id: m.id, name: m.name })) } : {}),
        }),
      ],
    );
  });

  if (!commentId) throw new ApiError('INTERNAL', 'Message insert produced no row');
  await deliverPendingMessage(commentId);
  await notifyMentioned(taskId, commentId, said, mentioned, actor);
  await notifyWatchers(taskId, commentId, said, input.client_visible, mentioned, actor);

  const item = await loadMessage(taskId, commentId, actor, allow);
  if (!item) throw new ApiError('INTERNAL', 'Message vanished after insert');
  return item;
}

// ── Deleting and reacting (0205) ─────────────────────────────────────────────

/** A person deletes their own internal message. The row stays, its body empty,
 *  so the thread still shows that a message was there; what it said is in the
 *  activity log. Notifications that quoted it say it was deleted. */
export async function deleteMessage(taskId: string, messageId: string, actor: ActingPrincipal, allow: Allow): Promise<WoMessage> {
  const current = await loadMessage(taskId, messageId, actor, allow);
  if (!current) throw new ApiError('NOT_FOUND', 'Message not found');
  if (current.deleted_at) return current;
  if (current.client_visible) throw new ApiError('FORBIDDEN', 'A message the client can see cannot be deleted');
  if (!messageDeletableBy(current, actor.id, allow(MESSAGE_PERM_KEY, 'create'))) {
    throw new ApiError('FORBIDDEN', 'Only the person who wrote a message can delete it');
  }
  await withTransaction(async (tx) => {
    // The text logged is the one this statement removed, not the one read before.
    const gone = await tx.query<{ body: string }>(
      `UPDATE comment c SET body = '', deleted_at = now(), deleted_by = $2
         FROM (SELECT id, body FROM comment WHERE id = $1 AND deleted_at IS NULL AND NOT client_visible FOR UPDATE) old
        WHERE c.id = old.id RETURNING old.body`,
      [messageId, actor.id],
    );
    if (!gone.rows[0]) throw new ApiError('CONFLICT', 'The message changed while it was being deleted — try again');
    await tx.query(
      `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'message_deleted', NULL, $3::jsonb, NULL)`,
      [actor.id, taskId, JSON.stringify({
        task_id: taskId,
        comment_id: messageId,
        body: gone.rows[0].body,
        client_visible: false,
        ...(current.files.length > 0 ? { files: current.files.map((f) => ({ id: f.id, file_name: f.file_name })) } : {}),
      })],
    );
    await tx.query(
      `UPDATE app_notice SET body = $2, read_at = COALESCE(read_at, now())
        WHERE task_id = $1 AND right(COALESCE(link, ''), length($3)) = $3`,
      [taskId, MESSAGE_DELETED_TEXT, `&msg=${messageId}`],
    );
  });
  return (await loadMessage(taskId, messageId, actor, allow))!;
}

/** React to an internal message: one reaction per person, the same one again
 *  takes it back. */
export async function reactToMessage(
  taskId: string,
  messageId: string,
  emoji: string,
  actor: ActingPrincipal,
  allow: Allow,
): Promise<WoMessage> {
  const current = await loadMessage(taskId, messageId, actor, allow);
  if (!current) throw new ApiError('NOT_FOUND', 'Message not found');
  if (current.deleted_at) throw new ApiError('CONFLICT', 'This message was deleted', { code: 'MESSAGE_DELETED' });
  if (current.client_visible) throw new ApiError('BAD_REQUEST', 'Reactions are for internal messages');
  const had = current.reactions.find((r) => r.people.some((p) => p.id === actor.id))?.emoji ?? null;
  const now = had === emoji ? null : emoji;
  await withTransaction(async (tx) => {
    if (now === null) {
      await tx.query(`DELETE FROM comment_reaction WHERE comment_id = $1 AND principal_id = $2`, [messageId, actor.id]);
    } else {
      await tx.query(
        `INSERT INTO comment_reaction (comment_id, principal_id, emoji) VALUES ($1, $2, $3)
         ON CONFLICT (comment_id, principal_id) DO UPDATE SET emoji = EXCLUDED.emoji, created_at = now()`,
        [messageId, actor.id, now],
      );
    }
    await tx.query(
      `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'message_reaction', NULL, $3::jsonb, $4::jsonb)`,
      [actor.id, taskId, JSON.stringify({ comment_id: messageId, emoji: had }), JSON.stringify({ comment_id: messageId, emoji: now })],
    );
  });
  return (await loadMessage(taskId, messageId, actor, allow))!;
}

/** One file of a message. A deleted message's files open from the Logs tab
 *  only, for whoever may read it. */
export async function readMessageFile(taskId: string, messageId: string, fileId: string, allow: Allow) {
  const res = await query<{ file_name: string; content_type: string; storage_key: string; client_visible: boolean; deleted: boolean }>(
    `SELECT f.file_name, f.content_type, f.storage_key, c.client_visible, c.deleted_at IS NOT NULL AS deleted
       FROM comment_file f JOIN comment c ON c.id = f.comment_id
      WHERE f.id = $1 AND c.id = $2 AND c.task_id = $3`,
    [fileId, messageId, taskId],
  );
  const f = res.rows[0];
  if (!f || (f.client_visible && !mayViewClientMessages(allow)) || (f.deleted && !allow(tabPermKey('audit'), 'view'))) {
    throw new ApiError('NOT_FOUND', 'No such file');
  }
  return { fileName: f.file_name, contentType: f.content_type, stream: await streamStoredFile(f.storage_key) };
}

// ── Editing ──────────────────────────────────────────────────────────────────

export interface EditMessageInput {
  body?: string;
  client_visible?: boolean;
  /** 0089 · the whole list after the edit. Omitted = keep the people already
   *  mentioned whose "@Name" is still in the body. */
  mentions?: string[];
}

/** Change one's own unsent message. 403 unless the actor wrote it, 409
 *  `MESSAGE_SENT` once any client system accepted it. Turning it
 *  client-visible queues the delivery; turning it internal drops the pending
 *  row (nothing was sent, by the rule above). */
export async function editMessage(
  taskId: string,
  messageId: string,
  input: EditMessageInput,
  actor: ActingPrincipal,
  allow: Allow,
): Promise<WoMessage> {
  const current = await loadMessage(taskId, messageId, actor, allow);
  if (!current) throw new ApiError('NOT_FOUND', 'Message not found');
  if (current.source !== 'staff' || !current.author || current.author.id !== actor.id) {
    throw new ApiError('FORBIDDEN', 'Only the person who wrote a message can edit it');
  }
  if (current.deleted_at) throw new ApiError('CONFLICT', 'This message was deleted', { code: 'MESSAGE_DELETED' });
  if (current.sent) {
    throw new ApiError('CONFLICT', 'This message has been sent to the client and can no longer be edited', {
      code: 'MESSAGE_SENT',
    });
  }
  if (!allow(MESSAGE_PERM_KEY, 'edit')) {
    throw new ApiError('FORBIDDEN', 'You cannot edit messages', {
      required_permission: `${MESSAGE_PERM_KEY}:edit`,
    });
  }

  const body = input.body ?? current.body;
  const clientVisible = input.client_visible ?? current.client_visible;
  // 0205 · photos and videos sent in a message stay with the team.
  if (clientVisible && !current.client_visible && current.files.length > 0) {
    throw new ApiError('CONFLICT', 'A message with photos or files stays internal. Post the text as a client message instead.', {
      code: 'MESSAGE_HAS_FILES',
    });
  }

  // 0089 · who it mentions after the edit, and the difference from before.
  const mentioned: MessageMention[] =
    input.mentions !== undefined
      ? await resolveMentions(taskId, body, input.mentions, clientVisible)
      : mentionsInBody(body, current.mentions);
  const before = new Set(current.mentions.map((m) => m.id));
  const after = new Set(mentioned.map((m) => m.id));
  const added = mentioned.filter((m) => !before.has(m.id));
  const removed = current.mentions.filter((m) => !after.has(m.id));
  const mentionsChanged = added.length > 0 || removed.length > 0;

  if (body === current.body && clientVisible === current.client_visible && !mentionsChanged) return current;

  const link = clientVisible && !current.client_visible ? await loadLink(taskId) : null;
  const newTarget = link?.target ?? null;

  await withTransaction(async (tx) => {
    await tx.query(
      `UPDATE comment SET body = $2, client_visible = $3, edited_at = now() WHERE id = $1`,
      [messageId, body, clientVisible],
    );
    if (removed.length > 0) {
      await tx.query(
        `DELETE FROM comment_mention WHERE comment_id = $1 AND principal_id = ANY($2::uuid[])`,
        [messageId, removed.map((m) => m.id)],
      );
    }
    if (added.length > 0) {
      await tx.query(
        `INSERT INTO comment_mention (comment_id, principal_id)
         SELECT $1, unnest($2::uuid[])
         ON CONFLICT DO NOTHING`,
        [messageId, added.map((m) => m.id)],
      );
    }
    if (clientVisible && !current.client_visible && newTarget) {
      const skipped = !clientWriteEnabled(newTarget);
      await tx.query(
        `INSERT INTO comment_delivery (comment_id, target, status, error) VALUES ($1, $2, $3, $4)
         ON CONFLICT (comment_id, target) DO UPDATE
           SET status = EXCLUDED.status, error = EXCLUDED.error
           WHERE comment_delivery.status = 'skipped'`,
        [messageId, newTarget, skipped ? 'skipped' : 'pending', skipped ? notLiveError(newTarget) : null],
      );
    }
    if (!clientVisible && current.client_visible) {
      await tx.query(`DELETE FROM comment_delivery WHERE comment_id = $1 AND status <> 'sent'`, [messageId]);
    }
    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'message_edited', NULL, $3::jsonb, $4::jsonb)`,
      [
        actor.id,
        taskId,
        JSON.stringify({
          comment_id: messageId,
          body: current.body,
          client_visible: current.client_visible,
          ...(mentionsChanged ? { mentions: current.mentions } : {}),
        }),
        JSON.stringify({
          comment_id: messageId,
          body,
          client_visible: clientVisible,
          ...(mentionsChanged ? { mentions: mentioned.map((m) => ({ id: m.id, name: m.name })) } : {}),
        }),
      ],
    );
  });

  await deliverPendingMessage(messageId);
  // Only the people the edit ADDED hear about it; nobody is told twice.
  await notifyMentioned(taskId, messageId, body, added, actor);

  const item = await loadMessage(taskId, messageId, actor, allow);
  if (!item) throw new ApiError('INTERNAL', 'Message vanished after edit');
  return item;
}

// ── The outbox ───────────────────────────────────────────────────────────────

interface PendingRow {
  id: string;
  target: ClientMessageTarget;
  task_id: string;
  wo_number: string;
  body: string;
  author_name: string | null;
  posted_at: string;
  ecotrak_id: string | null;
}

function messagingActorId(): Promise<string> {
  return serviceActorId('Client messaging', 'CM');
}

/** Try every pending delivery of one message against its adapter. With no
 *  adapter registered for the target the row is left pending — the honest
 *  state until the integration exists. */
export async function deliverPendingMessage(commentId: string): Promise<void> {
  const res = await query<PendingRow>(
    `SELECT d.id::text            AS id,
            d.target              AS target,
            c.task_id::text       AS task_id,
            t.wo_number           AS wo_number,
            c.body                AS body,
            p.display_name        AS author_name,
            ${ISO('c.created_at')} AS posted_at,
            t.fields ->> $2       AS ecotrak_id
       FROM comment_delivery d
       JOIN comment c ON c.id = d.comment_id
       JOIN task t ON t.id = c.task_id
       LEFT JOIN principal p ON p.id = c.author_principal_id
      WHERE d.comment_id = $1 AND d.status = 'pending'`,
    [commentId, ECOTRAK_ID_KEY],
  );
  // 0131 · a system switched off since the message was queued sends nothing;
  // the row is skipped for good rather than left to go out later.
  for (const r of res.rows) {
    if (clientMessageAdapter(r.target) !== null && !clientWriteEnabled(r.target)) {
      await query(
        `UPDATE comment_delivery SET status = 'skipped', error = $2 WHERE id = $1 AND status = 'pending'`,
        [r.id, notLiveError(r.target)],
      );
    }
  }
  const pending = res.rows.filter((r) => clientWriteEnabled(r.target));
  if (pending.length === 0) return;

  const actorId = await messagingActorId();
  for (const row of pending) {
    const adapter = clientMessageAdapter(row.target);
    if (!adapter) continue;
    let externalId: string | null = null;
    let error: string | null = null;
    try {
      const out = await adapter.send({
        message_id: commentId,
        task_id: row.task_id,
        wo_number: row.wo_number,
        client_ref: row.target === 'ecotrak' ? row.ecotrak_id : null,
        body: row.body,
        author_name: row.author_name ?? 'OBI',
        posted_at: row.posted_at,
      });
      externalId = out.external_id;
    } catch (e) {
      error = (e as Error).message || 'The client system refused the message';
    }
    await recordDelivery(row.id, commentId, row.task_id, row.target, externalId, error, actorId);
  }
}

async function recordDelivery(
  deliveryId: string,
  commentId: string,
  taskId: string,
  target: ClientMessageTarget,
  externalId: string | null,
  error: string | null,
  actorId: string,
): Promise<void> {
  await withTransaction(async (tx) => {
    if (error === null) {
      await tx.query(
        `UPDATE comment_delivery
            SET status = 'sent', external_id = $2, error = NULL, attempts = attempts + 1, sent_at = now()
          WHERE id = $1`,
        [deliveryId, externalId],
      );
    } else {
      await tx.query(
        `UPDATE comment_delivery
            SET status = 'failed', error = $2, attempts = attempts + 1
          WHERE id = $1`,
        [deliveryId, error],
      );
    }
    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, $3, NULL, NULL, $4::jsonb)`,
      [
        actorId,
        taskId,
        error === null ? 'client_message_sent' : 'client_message_failed',
        JSON.stringify({ comment_id: commentId, target, external_id: externalId, error }),
      ],
    );
  });
}

// ── Inbound ──────────────────────────────────────────────────────────────────

export interface InboundClientMessage {
  task_id: string;
  target: ClientMessageTarget;
  /** The client system's id for the note — the dedupe key across re-syncs. */
  external_id: string;
  external_author: string | null;
  body: string;
  /** When it was written on their side; now() when the system does not say. */
  occurred_at?: string | null;
}

/** A note the client wrote in their CMMS, landing in the thread as a
 *  client-sourced, client-visible message. Idempotent on (target, external_id):
 *  a second sync of the same note returns the existing id and writes nothing.
 *  0114 · a note edited on their side since (a different body) is updated in
 *  place, stamped `edited_at` and logged `client_message_updated`. */
export async function receiveClientMessage(
  input: InboundClientMessage,
): Promise<{ id: string; created: boolean; updated?: boolean }> {
  const existing = await query<{ id: string; body: string; task_id: string }>(
    `SELECT id::text AS id, body, task_id::text AS task_id FROM comment WHERE external_target = $1 AND external_id = $2`,
    [input.target, input.external_id],
  );
  const prior = existing.rows[0];
  if (prior) {
    if (prior.body === input.body) return { id: prior.id, created: false };
    const actorId = await messagingActorId();
    await withTransaction(async (tx) => {
      await tx.query(`UPDATE comment SET body = $2, edited_at = now() WHERE id = $1`, [prior.id, input.body]);
      await tx.query(
        `INSERT INTO activity_log
           (actor_principal_id, entity_type, entity_id, action, field, before, after)
         VALUES ($1, 'task', $2, 'client_message_updated', NULL, $3::jsonb, $4::jsonb)`,
        [
          actorId,
          prior.task_id,
          JSON.stringify({ comment_id: prior.id, body: prior.body }),
          JSON.stringify({ comment_id: prior.id, body: input.body, target: input.target, external_id: input.external_id }),
        ],
      );
    });
    return { id: prior.id, created: false, updated: true };
  }

  const actorId = await messagingActorId();
  let id: string | null = null;
  await withTransaction(async (tx) => {
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO comment
         (task_id, author_principal_id, body, client_visible, source, external_author, external_target, external_id, created_at)
       VALUES ($1, NULL, $2, true, 'client', $3, $4, $5, COALESCE($6::timestamptz, now()))
       RETURNING id::text AS id`,
      [input.task_id, input.body, input.external_author, input.target, input.external_id, input.occurred_at ?? null],
    );
    id = ins.rows[0].id;
    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'client_message_received', NULL, NULL, $3::jsonb)`,
      [
        actorId,
        input.task_id,
        JSON.stringify({
          comment_id: id,
          target: input.target,
          external_id: input.external_id,
          external_author: input.external_author,
        }),
      ],
    );
  });
  if (!id) throw new ApiError('INTERNAL', 'Inbound message insert produced no row');
  return { id, created: true };
}
