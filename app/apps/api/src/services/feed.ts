// Feed service (S2 contract items 1 & 2).
//
// The feed is ONE newest-first stream merged from two tables:
//   comment                          → { type:'comment' }
//   activity_log action='status_changed' → { type:'status_changed' }
//   activity_log action='created'        → { type:'created' }  (seeded per WO)
// The merge is done SQL-side with a UNION ALL so ordering and paging are the
// database's job, not JavaScript's. Other activity actions (e.g. the
// 'comment_added' audit row written alongside every comment) are deliberately
// NOT surfaced — the comment itself is the feed item; the log row is audit.
// Posting moved to services/woMessages.ts with the Messages tab (0052); the
// feed only reads.

import { query } from '../db.js';
import { ACTOR_NAME_SQL } from '../lib/actorName.js';
import { MESSAGE_DELETED_TEXT } from '@theone/shared';
import type { FeedItem, FeedResponse, FeedActor } from '@theone/shared';
import { HISTORY_START_SQL } from '../lib/historyStart.js';

// Same ISO-8601 UTC rendering the S1 activity endpoint uses, so every timestamp
// the API emits is byte-identical in shape regardless of the driver's date parsing.
const ISO = (col: string) =>
  `to_char((${col} AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

interface FeedRow {
  type: 'comment' | 'status_changed' | 'created';
  id: string;
  body: string | null;
  client_visible: boolean | null;
  source: 'staff' | 'client' | null;
  external_author: string | null;
  actor_id: string | null;
  actor_name: string | null;
  actor_kind: 'human' | 'service' | null;
  before_status: string | null;
  after_status: string | null;
  via: string | null;
  created_at: string;
}

function mapFeedRow(r: FeedRow): FeedItem {
  // A client-sourced message (0052) has no principal behind it.
  const actor: FeedActor = {
    id: r.actor_id ?? '',
    name: r.actor_name ?? r.external_author ?? 'Client',
    kind: r.actor_kind ?? 'service',
  };
  if (r.type === 'comment') {
    return {
      type: 'comment',
      id: r.id,
      author: r.actor_id ? actor : null,
      source: r.source === 'client' ? 'client' : 'staff',
      external_author: r.external_author,
      client_visible: r.client_visible === true,
      body: r.body ?? '',
      created_at: r.created_at,
    };
  }
  if (r.type === 'status_changed') {
    return {
      type: 'status_changed',
      id: r.id,
      actor,
      before: { status_name: r.before_status },
      after: { status_name: r.after_status },
      created_at: r.created_at,
    };
  }
  return { type: 'created', id: r.id, actor, via: r.via, created_at: r.created_at };
}

// `sort_key` is the tiebreaker within an identical timestamp: activity rows use
// their monotonic bigint id, comments sort after any activity row stamped at the
// same instant (a comment's own 'comment_added' audit row shares its timestamp,
// but that row is filtered out anyway).
const FEED_SQL = `
  SELECT * FROM (
    SELECT 'comment'::text                AS type,
           c.id::text                     AS id,
           CASE WHEN c.deleted_at IS NOT NULL THEN '${MESSAGE_DELETED_TEXT}'
                WHEN c.body = '' THEN 'Sent photos or files'
                ELSE c.body END           AS body,
           c.client_visible               AS client_visible,
           c.source                       AS source,
           c.external_author              AS external_author,
           p.id                           AS actor_id,
           p.display_name                 AS actor_name,
           p.kind::text                   AS actor_kind,
           NULL::text                     AS before_status,
           NULL::text                     AS after_status,
           NULL::text                     AS via,
           c.created_at                   AS created_ts,
           0::bigint                      AS sort_key,
           ${ISO('c.created_at')}         AS created_at
      FROM comment c
      LEFT JOIN principal p ON p.id = c.author_principal_id
     WHERE c.task_id = $1
       AND ($2::boolean OR NOT c.client_visible)
    UNION ALL
    SELECT a.action::text,
           a.id::text,
           NULL::text,
           NULL::boolean,
           NULL::text,
           NULL::text,
           p.id,
           ${ACTOR_NAME_SQL},
           p.kind::text,
           a.before ->> 'status_name',
           a.after  ->> 'status_name',
           COALESCE(a.after ->> 'via', a.after ->> 'source'),
           a.created_at,
           a.id,
           ${ISO('a.created_at')}
      FROM activity_log a
      JOIN principal p ON p.id = a.actor_principal_id
     WHERE a.entity_type = 'task'
       AND a.entity_id = $1::text
       AND a.action IN ('status_changed', 'created') AND a.created_at >= ${HISTORY_START_SQL}
  ) f
  ORDER BY f.created_ts DESC, f.sort_key DESC
`;

/** A work order's merged feed, newest-first. 0142 · `withClient` false
 *  leaves the client-visible messages out (the reader may not see them). */
export async function getFeed(taskId: string, withClient = true): Promise<FeedResponse> {
  const res = await query<FeedRow>(FEED_SQL, [taskId, withClient]);
  const items = res.rows.map(mapFeedRow);
  return { items, total: items.length };
}
