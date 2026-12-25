/* Ecotrak Service-Provider API client.
 *
 * READ ONLY by construction: this module exposes no method that mutates
 * anything on Ecotrak's side. The only POST is the OAuth2 token exchange, which
 * is authentication rather than a data write. Writing (PUT /status, /eta, notes)
 * comes later, behind its own switch (Admin › Integrations › OBI → Ecotrak,
 * locked off until go-live), and is tested on Ecotrak's test system first.
 *
 * 0079 · every call checks the Ecotrak → OBI switch first: off means this
 * client does not contact Ecotrak at all, not even for a token. The sync
 * checks the table itself before it starts; this is the second lock.
 *
 * Verified against production 2026-08-19: 232 work orders over 3 weeks.
 */

/** The port. An adapter may implement this over REST, a CSV drop, or email —
 *  Corrigo access is unproven, so the interface stays in domain terms. */
export interface WorkOrderSource {
  fetchUpdatedSince(since: Date): Promise<EcotrakWorkOrder[]>;
  fetchWorkOrder(externalId: string): Promise<EcotrakWorkOrder | null>;
}

export interface EcotrakLocation {
  id?: number | string | null;
  name?: string | null;
  store_number?: string | null;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}

export interface EcotrakProposal {
  total_amount?: number | string | null;
  labor?: number | string | null;
  material?: number | string | null;
  incurred_cost?: number | string | null;
  proposal_status?: string | null;
  approved_date?: string | null;
}

export interface EcotrakWorkOrder {
  id: number | string;
  /** Ours to set. Null on 100% of production records — never use as a key. */
  work_order_id?: number | string | null;
  status: string;
  priority_type?: string | null;
  category_type?: string | null;
  trade?: string | null;
  problem_type?: string | null;
  asset_type_name?: string | null;
  asset?: {
    id?: number | string | null;
    name?: string | null;
    model_number?: string | null;
    description?: string | null;
    alt_description?: string | null;
  } | null;
  description?: string | null;
  requested_by?: string | null;
  not_to_exceed?: number | string | null;
  raised_not_to_exceed?: number | string | null;
  purchase_order?: string | null;
  current_eta?: string | null;
  date_created?: string | null;
  date_updated?: string | null;
  customer?: { customer_name?: string | null; customer_id?: number | string | null } | null;
  location?: EcotrakLocation | null;
  proposal?: EcotrakProposal | null;
  invoice?: { id?: number | string | null; status?: string | null } | null;
  notes?: Array<{ description?: string | null; created_date?: string | null }> | null;
}

/** One note (comment) on a work order, GET /v1/workorders/:id/note. The
 *  author's first name really is spelled `user_fist_name` in their API. */
export interface EcotrakNote {
  id: number | string;
  work_order_id?: number | string | null;
  description?: string | null;
  created_date?: string | null;
  updated_date?: string | null;
  customer_name?: string | null;
  user_fist_name?: string | null;
  user_first_name?: string | null;
  user_last_name?: string | null;
}

/** A webhook on our Ecotrak account, GET /api/webhook. */
export interface EcotrakWebhookRow {
  id?: number | string;
  name?: string | null;
  url?: string | null;
  status?: number | null;
  method?: string | null;
  permission?: { action?: string | null } | null;
}

/** One document on a work order or an asset. `fileName` is the link to its
 *  bytes; `documentType` "photo" marks a picture. */
/** 0257 · an invoice as its work order names it, with its history. */
export interface EcotrakInvoice {
  /** amount = the invoice's total, tax included. */
  invoice: NonNullable<EcotrakWorkOrder['invoice']> & { amount: string | number | null };
  history: EcotrakHistoryEntry[];
}

export interface EcotrakDocument {
  id?: number | string | null;
  fileName?: string | null;
  thumbnailPath?: string | null;
  description?: string | null;
  typeDescription?: string | null;
  documentType?: string | null;
}

export interface EcotrakConfig {
  tokenUrl: string;
  baseUrl: string;
  clientId: string;
  clientSecret: string;
}

/**
 * Read config from the environment. `ref` is cmms_connection.credentials_ref,
 * so a second Ecotrak tenant is a second env prefix rather than a code change.
 * Credentials never live in the database.
 */
export function configFromEnv(ref = 'ECOTRAK'): EcotrakConfig {
  const get = (k: string): string => {
    // A value pasted from a file can carry a byte-order mark or stray spaces
    // ("Failed to parse URL from ﻿https://…"): drop them.
    const v = process.env[`${ref}_${k}`]?.replace(/^﻿+/, '').trim();
    if (!v) throw new Error(`missing env ${ref}_${k}`);
    return v;
  };
  return {
    tokenUrl: get('TOKEN_URL'),
    baseUrl: get('BASE_URL').replace(/\/+$/, ''),
    clientId: get('CLIENT_ID'),
    clientSecret: get('CLIENT_SECRET'),
  };
}

import type { EcotrakHistoryEntry } from '@theone/shared';
import { integrationOn } from '../../../services/integrations.js';

const ymd = (d: Date): string => d.toISOString().slice(0, 10);

/** Spring Data page envelope — what /v1/workorders/search actually returns. */
interface Page<T> {
  content?: T[];
  totalPages?: number;
  numberOfElements?: number;
  last?: boolean;
  number?: number;
}

export class EcotrakClient implements WorkOrderSource {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly cfg: EcotrakConfig) {}

  /** Cached bearer token. Ecotrak issues 1-hour tokens; refresh 60s early. */
  /** The bearer token, for services/ecotrakWebhooks.ts — the one module
   *  allowed a single write (registering our webhooks). */
  async bearer(): Promise<string> {
    return this.accessToken();
  }

  get baseUrl(): string {
    return this.cfg.baseUrl;
  }

  private async accessToken(): Promise<string> {
    if (!integrationOn('ecotrak')) throw new Error('Ecotrak → OBI is switched off in Admin › Integrations');
    if (this.token && Date.now() < this.token.expiresAt - 60_000) return this.token.value;

    const res = await fetch(this.cfg.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: this.cfg.clientId,
        client_secret: this.cfg.clientSecret,
      }),
    });
    if (!res.ok) {
      // Never echo the body — an auth error can reflect the request back.
      throw new Error(`ecotrak auth failed: HTTP ${res.status}`);
    }
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) throw new Error('ecotrak auth returned no access_token');
    this.token = {
      value: json.access_token,
      expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
    };
    return this.token.value;
  }

  private async get<T>(path: string): Promise<T> {
    if (!integrationOn('ecotrak')) throw new Error('Ecotrak → OBI is switched off in Admin › Integrations');
    const res = await fetch(`${this.cfg.baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${await this.accessToken()}`, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`ecotrak GET ${path} -> HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  /**
   * Work orders whose `date_updated` falls on or after `since`.
   *
   * The API filters by a single `updated_date` DAY, not a range, so this walks
   * one request per day and dedupes by id. Days are capped at 90 so a bad
   * `since` cannot spawn thousands of calls.
   *
   * 0079 · each day is read page by page (100 a page) until the envelope says
   * `last`, so a busy day is no longer cut at 100. Stops early on a page that
   * adds nothing new (an API that ignored `page` would otherwise loop), and at
   * 30 pages a day.
   */
  async fetchUpdatedSince(since: Date): Promise<EcotrakWorkOrder[]> {
    const out = new Map<string, EcotrakWorkOrder>();
    const today = new Date();
    const days = Math.min(
      90,
      Math.max(0, Math.floor((today.getTime() - since.getTime()) / 86_400_000)),
    );

    for (let back = 0; back <= days; back++) {
      const d = new Date(today);
      d.setUTCDate(d.getUTCDate() - back);
      for (let p = 0; p < 30; p++) {
        const page = await this.get<{ work_orders?: Page<EcotrakWorkOrder> }>(
          `/v1/workorders/search?updated_date=${ymd(d)}&size=100&page=${p}`,
        );
        const content = page.work_orders?.content ?? [];
        let added = 0;
        for (const wo of content) {
          if (wo && wo.id != null && !out.has(String(wo.id))) {
            out.set(String(wo.id), wo);
            added++;
          }
        }
        if (content.length === 0 || added === 0 || page.work_orders?.last !== false) break;
      }
    }
    return [...out.values()];
  }

  async fetchWorkOrder(externalId: string): Promise<EcotrakWorkOrder | null> {
    try {
      // The single read answers { work_order: {...} } (their docs); older
      // payloads came bare. Either is accepted.
      const r = await this.get<EcotrakWorkOrder | { work_order?: EcotrakWorkOrder }>(
        `/v1/workorders/${encodeURIComponent(externalId)}`,
      );
      const wo = (r as { work_order?: EcotrakWorkOrder }).work_order ?? (r as EcotrakWorkOrder);
      return wo && wo.id != null ? wo : null;
    } catch (e) {
      if ((e as Error).message.includes('404')) return null;
      throw e;
    }
  }

  /** 0114 · every note on a work order. A work order with none (or one
   *  Ecotrak no longer shows us) answers []. */
  async fetchNotes(externalId: string): Promise<EcotrakNote[]> {
    try {
      const r = await this.get<{ notes?: EcotrakNote[]; note?: EcotrakNote }>(
        `/v1/workorders/${encodeURIComponent(externalId)}/note`,
      );
      const list = Array.isArray(r?.notes) ? r.notes : r?.note ? [r.note] : [];
      return list.filter((n) => n && n.id != null);
    } catch (e) {
      if ((e as Error).message.includes('404')) return [];
      throw e;
    }
  }

  /** 0256 · every change Ecotrak recorded on a work order: statuses, who had
   *  it, ETA, NTE. Not in their public docs, so callers must cope with it
   *  failing. Read only; null when Ecotrak no longer shows it to us. */
  async fetchHistory(externalId: string): Promise<EcotrakHistoryEntry[] | null> {
    try {
      const r = await this.get<{ history?: EcotrakHistoryEntry[] }>(`/api/workorders/${encodeURIComponent(externalId)}/history`);
      if (!Array.isArray(r?.history)) throw new Error('ecotrak history: unexpected answer');
      return r.history;
    } catch (e) {
      if ((e as Error).message.includes('404')) return null;
      throw e;
    }
  }

  /** 0257 · the invoice of a work order with its history (submitted, rejected,
   *  approved), null when there is none. The work order itself names it: the
   *  search leaves it out, and /api/invoices?workOrderId= misses some that
   *  exist. It gives only the id and the status, so the amount is asked of the
   *  invoice itself. The history is undocumented, like fetchHistory. Read only. */
  async fetchInvoice(externalId: string): Promise<EcotrakInvoice | null> {
    const invoice = (await this.fetchWorkOrder(externalId))?.invoice;
    if (!invoice?.id) return null;
    const h = await this.get<{ history?: EcotrakHistoryEntry[] }>(`/api/invoices/${invoice.id}/history`);
    if (!Array.isArray(h?.history)) throw new Error('ecotrak invoice history: unexpected answer');
    const own = (await this.get<{ invoice?: { total_amount?: string | number | null } }>(`/v1/invoices/${invoice.id}`))?.invoice;
    if (!own) throw new Error('ecotrak invoice: unexpected answer');
    return { invoice: { ...invoice, amount: own.total_amount ?? null }, history: h.history };
  }

  /** 2026-12-01 · the documents (photos, files) on a work order. Note the
   *  /api/ prefix. Read only; [] when there are none or Ecotrak says 404. */
  async fetchDocuments(externalId: string): Promise<EcotrakDocument[]> {
    try {
      const r = await this.get<{ documents?: EcotrakDocument[]; document?: EcotrakDocument[] } | EcotrakDocument[]>(
        `/api/workorders/${encodeURIComponent(externalId)}/document`,
      );
      const list = Array.isArray(r) ? r : r?.documents ?? r?.document ?? [];
      return Array.isArray(list) ? list : [];
    } catch (e) {
      if ((e as Error).message.includes('404')) return [];
      throw e;
    }
  }

  /** 2026-12-01 · the attachments of an asset (its photo shows on Ecotrak's
   *  work-order page). Read only. */
  async fetchAssetAttachments(assetId: string): Promise<EcotrakDocument[]> {
    try {
      const r = await this.get<EcotrakDocument[] | { attachments?: EcotrakDocument[] }>(
        `/api/assets/${encodeURIComponent(assetId)}/attachments`,
      );
      const list = Array.isArray(r) ? r : r?.attachments ?? [];
      return Array.isArray(list) ? list : [];
    } catch (e) {
      if ((e as Error).message.includes('404')) return [];
      throw e;
    }
  }

  /**
   * 2026-12-01 · one document's bytes, through its `fileName` link (a
   * presigned storage link: it must NOT carry our bearer token as well, so
   * the token goes only to a link on Ecotrak's own host). A GET, bounded in
   * time and size; null on any failure — a missing photo never fails a sync.
   */
  async downloadDocument(doc: EcotrakDocument, maxBytes: number, timeoutMs = 8000): Promise<Uint8Array | null> {
    if (!integrationOn('ecotrak')) return null;
    const url = doc?.fileName ?? '';
    if (!/^https:\/\//i.test(url)) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const ours = url.startsWith(`${this.cfg.baseUrl}/`);
      const res = await fetch(url, {
        headers: ours ? { Authorization: `Bearer ${await this.accessToken()}` } : {},
        signal: controller.signal,
      });
      if (!res.ok) return null;
      if (Number(res.headers.get('content-length') ?? 0) > maxBytes) return null;
      const buf = new Uint8Array(await res.arrayBuffer());
      return buf.byteLength > 0 && buf.byteLength <= maxBytes ? buf : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 0114 · the webhooks on our Ecotrak account (read). */
  async listWebhooks(): Promise<EcotrakWebhookRow[]> {
    const r = await this.get<EcotrakWebhookRow[] | { data?: EcotrakWebhookRow[]; webhooks?: EcotrakWebhookRow[] }>('/api/webhook');
    if (Array.isArray(r)) return r;
    return r?.data ?? r?.webhooks ?? [];
  }
}
