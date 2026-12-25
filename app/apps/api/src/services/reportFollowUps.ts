// The follow-ups on the client dashboards (migration 0267): every time a client
// had to come back to us, as the escalation bot decided it. READ ONLY towards
// the bot: one GET with OBI's own secret, never its database, never a write.
// A changed row comes again with a newer updated_at, so each run asks for what
// changed since the newest one held.

import { CLIENT_REPORTS } from '@theone/shared';
import { config } from '../config.js';
import { query } from '../db.js';

const EXPORT_URL = 'https://escalations-orpin.vercel.app/api/export/follow-ups';
const MAX_PAGES = 10;

interface BotFollowUp {
  id: string;
  asked_at: string;
  channel: string;
  wo_number: string | null;
  asks_us: boolean;
  ask_kind: string | null;
  summary: string | null;
  author: string | null;
  updated_at: string;
}

async function readPage(report: string, secret: string, since: string | null, cursor: string | null): Promise<{ items: BotFollowUp[]; next_cursor: string | null }> {
  const q = new URLSearchParams({ client: report, limit: '500', ...(cursor ? { cursor } : since ? { since } : {}) });
  const res = await fetch(`${EXPORT_URL}?${q}`, { headers: { authorization: `Bearer ${secret}` }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`the escalation bot answered ${res.status}`);
  const body = (await res.json()) as { items?: BotFollowUp[]; next_cursor?: string | null };
  if (!Array.isArray(body.items)) throw new Error('the escalation bot answered without items');
  return { items: body.items, next_cursor: body.next_cursor ?? null };
}

/** Never throws: the cron that calls it has its own work to finish. */
export async function readReportFollowUps(): Promise<number> {
  const secret = config.followUpsExportSecret;
  if (!secret || config.demoMode) return 0;
  let n = 0;
  for (const { code } of CLIENT_REPORTS) {
    try {
      const held = await query<{ at: Date | null }>(`SELECT max(updated_at) AS at FROM client_report_follow_up WHERE report = $1`, [code]);
      const since = held.rows[0]?.at?.toISOString() ?? null;
      let cursor: string | null = null;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const got = await readPage(code, secret, since, cursor);
        // Pages come oldest change first, so a run cut short goes on from there.
        if (got.items.length) {
          await query(
            `INSERT INTO client_report_follow_up (report, id, asked_at, channel, wo_number, asks_us, ask_kind, summary, author, updated_at)
             SELECT $1, x.id, x.asked_at, x.channel, NULLIF(btrim(x.wo_number), ''), x.asks_us, x.ask_kind, left(x.summary, 500), left(x.author, 200), x.updated_at
               FROM jsonb_to_recordset($2::jsonb) AS x(id text, asked_at timestamptz, channel text, wo_number text, asks_us boolean, ask_kind text, summary text, author text, updated_at timestamptz)
             ON CONFLICT (report, id) DO UPDATE SET asked_at = EXCLUDED.asked_at, channel = EXCLUDED.channel, wo_number = EXCLUDED.wo_number, asks_us = EXCLUDED.asks_us,
                    ask_kind = EXCLUDED.ask_kind, summary = EXCLUDED.summary, author = EXCLUDED.author, updated_at = EXCLUDED.updated_at`,
            [code, JSON.stringify(got.items)],
          );
          n += got.items.length;
        }
        cursor = got.next_cursor;
        if (!cursor) break;
      }
    } catch (e) {
      console.error(`client report: follow-ups ${code}: ${(e as Error).message}`);
    }
  }
  return n;
}
