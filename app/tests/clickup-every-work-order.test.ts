/* 0165 · ClickUp: every work order, not only those created after the switch
 * went on (Elise, 2026-11-30). At switch-on every work order gets a baseline
 * (nothing changed while off is sent); an older work order's first change
 * finds its task (Task Custom ID = WO #, then Task Name = Client WO #, then
 * Ecotrak ID) or creates it, and sends only what changed. Ecotrak work orders
 * wait 1 minute after acceptance, not 10. The sync monitor checks only the
 * fields changed since the baseline. */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const sync = read('apps/api/src/services/clickup.ts');
const monitor = read('apps/api/src/services/clickupMonitor.ts');

describe('switching ClickUp on', () => {
  it('gives every work order a baseline instead of skipping the ones made while it was off', () => {
    const on = sync.slice(sync.indexOf('export async function clickUpSwitchedOn'), sync.indexOf('const BASELINE_CHUNK'));
    expect(on).toContain("await baselineWorkOrders('all')");
    expect(on).not.toMatch(/skipped, dirty\)|SELECT t\.id, true, false/);
    const base = sync.slice(sync.indexOf('export async function baselineWorkOrders'), sync.indexOf('async function markDirty'));
    // Only work orders already here when the switch went on: later ones are new.
    expect(base).toContain('t.created_at < $2');
    // Their values count as sent; nothing is marked dirty; the task is looked up later.
    expect(base).toMatch(/SELECT x\.task_id, true, x\.pushed, x\.pushed, false, false/);
    expect(base).toContain('legacy = clickup_link.legacy OR clickup_link.clickup_task_id IS NULL');
  });

  it('a database where ClickUp was already on catches up once (migration 0165)', () => {
    expect(read('packages/db/migrations/0165_clickup_every_work_order.sql')).toMatch(/legacy_pending\s+boolean NOT NULL DEFAULT true/);
    expect(sync).toContain("if (start.legacy_pending && start.sync_from) await baselineWorkOrders('unlinked')");
  });
});

describe('an older work order changes', () => {
  it('is found by WO # = Task Custom ID first, then Client WO # / Ecotrak ID, at any age', () => {
    const find = sync.slice(sync.indexOf('async function findExisting'), sync.indexOf('/** ClickUp\'s reply to a value'));
    expect(find).toContain('r.custom_key = $1 OR r.name_key = ANY($2::text[]) OR r.ecotrak_key = ANY($2::text[])');
    expect(find).toContain('ORDER BY (r.custom_key IS NOT DISTINCT FROM $1) DESC');
    expect(find).not.toContain('created_ms >=');
    expect(find).toContain('throw new DedupeNotReady');
  });
});

describe('a work order already in ClickUp is never created again (2026-11-30)', () => {
  it('new and older work orders use the same any-age lookup, with our WO # among the keys', () => {
    const find = sync.slice(sync.indexOf('async function findExisting'), sync.indexOf('/** ClickUp\'s reply to a value'));
    expect(find).toContain('[idKey(t.ext_name), wo, idKey(t.fields?.[\'Ecotrak ID\'])]');
    // No 30-day window and no off switch on the lookup itself.
    expect(find).not.toContain('dedupe_days');
    // 2026-12-01: ClickUp itself is asked first (findLive), then the copy of the space.
    expect(sync).toContain('const existing = !id ? ((await findLive(t, cfg)) ?? (await findExisting(t))) : null;');
    expect(sync).not.toContain('findLegacyTask');
  });

  it('sends only what changed: a field with no baseline (mapped since) counts as already there', () => {
    // 2026-12-01: any link with a baseline, legacy or not.
    // 2026-12-07: unless OBI itself changed the field since the baseline.
    expect(sync).toContain('if (link.baseline && !createdNow) {');
    expect(sync).toContain('for (const w of live) if (!(w.key in pushed) && !(w.source && fresh.has(w.source)) && !(linkedNow && sentOnLink(w))) pushed[w.key] = wantSig(w);');
    // A newly mapped field is not swept onto every older work order.
    expect(sync).toContain('WHERE clickup_task_id IS NOT NULL AND NOT dirty AND NOT legacy');
  });

  it('the copy of ClickUp tasks is kept whole and a deleted task is forgotten', () => {
    expect(sync).not.toMatch(/DELETE FROM clickup_recent_task WHERE created_ms/);
    expect(sync).toContain('DELETE FROM clickup_recent_task WHERE cu_task_id = $1');
  });
});

it('Ecotrak work orders wait 1 minute after acceptance', () => {
  expect(sync).toContain("const ACCEPT_GRACE = '1 minute';");
});

it('the monitor watches every work order and checks an older one only on what changed', () => {
  expect(monitor).toContain("const SCOPE_FROM = '-infinity';");
  expect(monitor).toContain('if (baseline && (w.key in baseline ? baseline[w.key] === wantSig(w) : Boolean(t.legacy))) continue;');
  expect(monitor).toContain("Here before ClickUp was switched on and not changed since: nothing to send yet");
});
