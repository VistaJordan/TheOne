/* 0164 · ClickUp sync monitor (Elise, 2026-11-30): what OBI sends and what
 * ClickUp answers are compared in one form; a wrong value waits the alert
 * delay, then reads Not sent / ClickUp refused it / Different in ClickUp; the
 * Teams link must be a Microsoft webhook and is never logged whole. */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ClickUpFieldDef } from '../packages/shared/src/integrations';
import {
  actualOf,
  alertLineText,
  decideState,
  expectedNorm,
  maskWebhook,
  teamsCard,
  teamsWebhookProblem,
  type CheckWant,
  type CuReadTask,
} from '../apps/api/src/lib/clickupCheck';
import { toCuDate, toCuFieldValue } from '../apps/api/src/lib/clickupValues';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

const dd: ClickUpFieldDef = { id: 'f-dd', name: '22. FM', type: 'drop_down', options: [{ id: 'opt-pw', name: 'Powerhouse' }, { id: 'opt-sh', name: 'SunHoldings' }] };
const want = (w: Partial<CheckWant>): CheckWant => ({ key: 'k', target: 'custom', value: null, ...w });
const taskWith = (field: Partial<NonNullable<CuReadTask['custom_fields']>[number]>): CuReadTask => ({
  id: 't1',
  custom_fields: [{ id: 'f-dd', name: '22. FM', type: 'drop_down', ...field }],
});

describe('the same value reads the same on both sides', () => {
  it('a drop-down: we send the option id, ClickUp answers its orderindex', () => {
    const w = want({ key: 'cf:f-dd', field: dd, value: 'opt-sh' });
    const task = taskWith({ value: 1, type_config: { options: [{ id: 'opt-pw', name: 'Powerhouse', orderindex: 0 }, { id: 'opt-sh', name: 'SunHoldings', orderindex: 1 }] } });
    expect(actualOf(w, task).norm).toBe(expectedNorm(w));
    expect(actualOf(w, task).display).toBe('SunHoldings');
    const other = taskWith({ value: 0, type_config: { options: [{ id: 'opt-pw', name: 'Powerhouse', orderindex: 0 }, { id: 'opt-sh', name: 'SunHoldings', orderindex: 1 }] } });
    expect(actualOf(w, other).norm).not.toBe(expectedNorm(w));
  });

  it('a drop-down answered by option id (older answers) still matches', () => {
    const w = want({ key: 'cf:f-dd', field: dd, value: 'opt-pw' });
    expect(actualOf(w, taskWith({ value: 'opt-pw' })).norm).toBe(expectedNorm(w));
  });

  it('people: ids, order not counting, objects or numbers', () => {
    const w = want({ key: 'assignees', target: 'assignees', value: [7, 3] });
    const task: CuReadTask = { id: 't', assignees: [{ id: 3, username: 'Jo' }, { id: 7, username: 'Al' }] };
    expect(actualOf(w, task).norm).toBe(expectedNorm(w));
    expect(actualOf(w, task).display).toBe('Jo, Al');
    expect(expectedNorm(want({ target: 'assignees', value: [] }))).toBe(actualOf(want({ target: 'assignees', value: [] }), { id: 't', assignees: [] }).norm);
  });

  it('a date with no time compares by the Eastern day, whatever hour ClickUp keeps', () => {
    const d = toCuDate('2026-11-20')!;
    const w = want({ key: 'due_date', target: 'due_date', value: d.ms, time: d.time });
    const fourAm = d.ms + 4 * 3_600_000;
    expect(actualOf(w, { id: 't', due_date: String(fourAm) }).norm).toBe(expectedNorm(w));
    expect(actualOf(w, { id: 't', due_date: String(d.ms + 30 * 3_600_000) }).norm).not.toBe(expectedNorm(w));
  });

  it('a stamp with a time compares to the minute', () => {
    const d = toCuDate('2026-11-20T14:30')!;
    const w = want({ key: 'cf:dt', field: { id: 'dt', name: 'Received', type: 'date' }, value: d.ms, time: true });
    const t = (ms: number): CuReadTask => ({ id: 't', custom_fields: [{ id: 'dt', type: 'date', value: String(ms) }] });
    expect(actualOf(w, t(d.ms + 20_000)).norm).toBe(expectedNorm(w));
    expect(actualOf(w, t(d.ms + 60 * 60_000)).norm).not.toBe(expectedNorm(w));
  });

  it('numbers, checkboxes, text, phones and the location', () => {
    const money: ClickUpFieldDef = { id: 'm', name: 'Cost', type: 'currency' };
    const w = want({ field: money, value: toCuFieldValue(money, '1,500.00', new Map()).kind === 'set' ? 1500 : null });
    expect(actualOf(w, { id: 't', custom_fields: [{ id: 'm', type: 'currency', value: '1500' }] }).norm).toBe(expectedNorm(w));

    const box: ClickUpFieldDef = { id: 'b', name: 'Emergency', type: 'checkbox' };
    expect(actualOf(want({ field: box, value: null }), { id: 't', custom_fields: [{ id: 'b', type: 'checkbox' }] }).norm).toBe(expectedNorm(want({ field: box, value: null })));
    expect(actualOf(want({ field: box, value: true }), { id: 't', custom_fields: [{ id: 'b', type: 'checkbox', value: 'true' }] }).norm).toBe('true');

    const txt: ClickUpFieldDef = { id: 'x', name: 'Store', type: 'short_text' };
    expect(actualOf(want({ field: txt, value: 'Store  12 ' }), { id: 't', custom_fields: [{ id: 'x', type: 'short_text', value: 'Store 12' }] }).norm).toBe(expectedNorm(want({ field: txt, value: 'Store  12 ' })));
    expect(expectedNorm(want({ field: txt, value: null }))).toBe(actualOf(want({ field: txt, value: null }), { id: 't', custom_fields: [{ id: 'x', type: 'short_text', value: '' }] }).norm);

    const phone: ClickUpFieldDef = { id: 'p', name: 'Tech Phone', type: 'phone' };
    expect(actualOf(want({ field: phone, value: '(555) 123-4567' }), { id: 't', custom_fields: [{ id: 'p', type: 'phone', value: '+1 555 123 4567' }] }).norm).toBe(expectedNorm(want({ field: phone, value: '(555) 123-4567' })));

    const loc: ClickUpFieldDef = { id: 'l', name: '17. Address', type: 'location' };
    const lw = want({ field: loc, value: { location: { lat: 0, lng: 0 }, formatted_address: '1 Main St, Austin, TX 78701' } });
    expect(actualOf(lw, { id: 't', custom_fields: [{ id: 'l', type: 'location', value: { location: { lat: 30.2, lng: -97.7 }, formatted_address: '1 main st, austin, tx 78701' } }] }).norm).toBe(expectedNorm(lw));
  });

  it('status by name whatever the case; a field missing from the task never matches', () => {
    const w = want({ key: 'status', target: 'status', value: 'Quote Ready' });
    expect(actualOf(w, { id: 't', status: { status: 'quote ready' } }).norm).toBe(expectedNorm(w));
    expect(actualOf(want({ field: dd, value: null }), { id: 't', custom_fields: [] }).norm).toBe('absent');
  });
});

describe('the state of a row', () => {
  const now = new Date('2026-11-30T12:00:00Z');
  const base = { expected: 'a', refusal: null, sentCurrent: false, problemSince: null, now, graceMs: 15 * 60_000 };
  it('equal is ok; not read yet is not_read', () => {
    expect(decideState({ ...base, actual: 'a' }).state).toBe('ok');
    expect(decideState({ ...base, actual: null }).state).toBe('not_read');
  });
  it('wrong waits the delay, then says whether OBI ever sent it', () => {
    expect(decideState({ ...base, actual: 'b' })).toEqual({ state: 'waiting', problemSince: now });
    const old = new Date(now.getTime() - 20 * 60_000);
    expect(decideState({ ...base, actual: 'b', problemSince: old }).state).toBe('not_sent');
    expect(decideState({ ...base, actual: 'b', problemSince: old, sentCurrent: true }).state).toBe('differs');
    expect(decideState({ ...base, actual: null, refusal: 'not an option', problemSince: old }).state).toBe('refused');
    // People ClickUp has no account for: the empty list matches, the people did not go.
    expect(decideState({ ...base, actual: 'a', refusal: 'No ClickUp member for Jo', problemSince: old }).state).toBe('refused');
  });
});

describe('Teams', () => {
  it('only a Microsoft webhook link is taken', () => {
    expect(teamsWebhookProblem('https://prod-12.westus.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?sig=x')).toBeNull();
    expect(teamsWebhookProblem('https://seamless.webhook.office.com/webhookb2/abc')).toBeNull();
    expect(teamsWebhookProblem('https://default123.environment.api.powerplatform.com/powerautomate/automations/direct/x')).toBeNull();
    expect(teamsWebhookProblem('http://prod-12.westus.logic.azure.com/x')).not.toBeNull();
    expect(teamsWebhookProblem('https://logic.azure.com.evil.example/x')).not.toBeNull();
    expect(teamsWebhookProblem('not a link')).not.toBeNull();
  });

  it('the page and the audit row never show the whole link', () => {
    const url = 'https://prod-12.westus.logic.azure.com/workflows/abc/triggers/manual/paths/invoke?sig=SECRETSIG123';
    expect(maskWebhook(url)).not.toContain('SECRETSIG');
    const svc = read('apps/api/src/services/clickupMonitor.ts');
    expect(svc).toMatch(/teams_link: maskWebhook\(/);
    expect(svc).not.toMatch(/teams_webhook_url: (?:url|s\.teams_webhook_url|before\.teams_webhook_url)\b[^?]/);
  });

  it('one message, at most 25 lines then "…and N more", with a link to the monitor', () => {
    const lines = Array.from({ length: 30 }, (_, i) => ({ wo_number: `WO-${i}`, label: 'Status', state: 'not_sent' as const, obi_value: 'Waiting for Correction', clickup_value: 'waiting for quote', detail: null }));
    const card = JSON.stringify(teamsCard(lines, 'https://obi.example/admin/integrations/clickup-monitor'));
    expect(card).toContain('30 values on 30 work orders');
    expect(card).toContain('…and 5 more.');
    expect(card).toContain('clickup-monitor');
    expect(alertLineText(lines[0])).toBe('WO-0 · Status: OBI "Waiting for Correction", ClickUp "waiting for quote" — Not sent to ClickUp');
  });
});

describe('wiring', () => {
  it('the minute cron and the dev timer run the monitor after the sync', () => {
    expect(read('apps/api/src/routes/webhooks.ts')).toMatch(/runClickUpSync\('cron'\)[\s\S]{0,300}runClickUpMonitor\('cron'\)/);
    expect(read('apps/api/src/index.ts')).toMatch(/runClickUpMonitor\('timer'\)/);
  });

  it('the scope is the last month plus every open work order', () => {
    const svc = read('apps/api/src/services/clickupMonitor.ts');
    expect(svc).toContain("t.created_at >= now() - interval '1 month' OR t.status_group::text NOT IN ('done','closed')");
    expect(svc).toContain('t.deleted_at IS NULL AND t.created_at >= $1');
    expect(svc).toContain("const SCOPE_FROM = '-infinity';");
  });

  it('the rows live in clickup_field_check (migration 0164) and the monitor never writes to ClickUp', () => {
    expect(read('packages/db/migrations/0164_clickup_monitor.sql')).toContain('CREATE TABLE clickup_field_check');
    const svc = read('apps/api/src/services/clickupMonitor.ts');
    expect(svc).not.toMatch(/\b(createTask|updateTask|setField|clearField)\b/);
  });
});
