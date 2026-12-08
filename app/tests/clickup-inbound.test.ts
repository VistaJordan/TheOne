// 0169 · ClickUp → OBI and the YODA link (Elise, 2026-11-30).
// Pure parts tested directly; the rest pinned by source text. Above all this
// file pins that the new code never writes to a ClickUp task: the only write
// it may make is creating OBI's own webhook.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CLICKUP_PAYMENT_POSTER_IDS,
  automationTaskId,
  clickUpMoney,
  commentDeliveryKind,
  isClickUpCostField,
  parsePprComment,
  pprMethod,
  pprLink,
  yodaLink,
  CLICKUP_OWNED_FIELD_KEYS,
  SHAREPOINT_LINK_FIELD_KEY,
  clickUpLinkValue,
  isClickUpSharePointField,
} from '../packages/shared/src/clickupInbound';
import { RETIRED_FIELD_LABELS } from '../packages/shared/src/woCreate';
import { INTEGRATIONS, INTEGRATION_KEYS } from '../packages/shared/src/integrations';
import { clickUpSignature, clickUpSignatureOk } from '../apps/api/src/lib/clickupSignature';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const THANKS = '- Thank you for your hard work and dedication. Your payment request has been processed successfully.';

describe('a comment delivery is judged before ClickUp is read', () => {
  const ion = CLICKUP_PAYMENT_POSTER_IDS[0];
  const item = (who: string | number, text: string) => ({ field: 'comment', user: { id: who }, comment: { comment_text: text, user: { id: who } } });
  it('a PPR comment by Ion is a payment', () => {
    expect(commentDeliveryKind([item(Number(ion), `PPR: A / ACH / 1-X-J / $5\n${THANKS}`)])).toBe('payment');
  });
  it('anyone else, or Ion without PPR, is skipped', () => {
    expect(commentDeliveryKind([item('123', 'PPR: A / ACH / 1-X-J / $5')])).toBe('other');
    expect(commentDeliveryKind([item(ion, 'Tech is on the way')])).toBe('other');
  });
  it('a delivery that does not say who wrote what is read as before', () => {
    expect(commentDeliveryKind(undefined)).toBe('unknown');
    expect(commentDeliveryKind([{ field: 'comment' }])).toBe('unknown');
  });
  it('the service uses it and the panel lists only what mattered', () => {
    const svc = strip(read('apps/api/src/services/clickupInbound.ts'));
    expect(svc).toMatch(/commentDeliveryKind\(d\.history_items\) === 'other'/);
    expect(svc).toMatch(/outcome NOT IN \('ignored', 'switched_off', 'other_webhook'\)/);
  });
});

describe('0174 · the ClickUp automation', () => {
  it('finds the task in ClickUp’s Call webhook body', () => {
    expect(automationTaskId({ auto_id: 'a1', trigger_id: 't1', payload: { id: '86b3xyz', name: 'X' } })).toBe('86b3xyz');
    expect(automationTaskId({ task_id: 'abc123' })).toBe('abc123');
    expect(automationTaskId({ auto_id: 'a1' })).toBeNull();
    expect(automationTaskId({ payload: { id: '../task' } })).toBeNull();
    expect(automationTaskId(null)).toBeNull();
  });
  it('is public only for its route, which asks the key', () => {
    expect(read('apps/api/src/plugins/authGuard.ts')).toMatch(/'\/api\/webhooks\/clickup-automation',/);
    const route = read('apps/api/src/routes/webhooks.ts');
    expect(route).toMatch(/app\.post\('\/webhooks\/clickup-automation'[\s\S]*?clickUpAutomationKeyOk[\s\S]*?'UNAUTHORIZED'/);
  });
  it('keeps only the key’s hash, compared in constant time, and never logs the key', () => {
    const svc = strip(read('apps/api/src/services\/clickupInbound.ts'));
    expect(svc).toMatch(/VALUES \(1, \$1, \$2\)[\s\S]*?\[sha256\(key\), actor\.id\]/);
    expect(svc).toMatch(/timingSafeEqual/);
    const made = svc.slice(svc.indexOf('export async function makeClickUpAutomationLink'), svc.indexOf('export async function clickUpAutomationKeyOk'));
    expect(made).toMatch(/if \(!actor\.isSuperAdmin\)/);
    expect(made).not.toMatch(/after: \{[^}]*\bkey\b/);
  });
  it('the minute cron re-reads named tasks for Yoda’s comment', () => {
    expect(read('apps/api/src/routes/webhooks.ts')).toMatch(/recheckClickUpPayments\(\)/);
    expect(read('apps/api/src/index.ts')).toMatch(/recheckClickUpPayments\(\)/);
  });
});

describe('the YODA link', () => {
  it('is Yoda’s quote page for the task’s custom id', () => {
    expect(yodaLink('WO-48863')).toBe('https://alphafixers.azurewebsites.net/quote?customTaskId=WO-48863');
    expect(yodaLink(' WO-1 ')).toBe('https://alphafixers.azurewebsites.net/quote?customTaskId=WO-1');
    expect(yodaLink(null)).toBeNull();
    expect(yodaLink('')).toBeNull();
  });

  it('the PPR link is Yoda’s payment page for the task’s custom id', () => {
    expect(pprLink('WO-48863')).toBe('https://alphafixers.azurewebsites.net/payment?customTaskId=WO-48863');
    expect(pprLink(null)).toBeNull();
  });

  it('the PPR link is on the work-order detail and drawn read only on the Finances card, before the Client NTE', () => {
    expect(read('apps/api/src/services/workOrders.ts')).toMatch(/ppr_link: await pprLinkFor\(r\.id\)/);
    const card = read('apps/web/src/components/wo/MoneyCard.tsx');
    const ppr = card.indexOf('PPR link');
    const nte = card.indexOf('<span className="nte-k">Client NTE</span>');
    expect(ppr).toBeGreaterThan(0);
    expect(ppr).toBeLessThan(nte);
    expect(card).toMatch(/href=\{wo\.ppr_link\}/);
    expect(card).not.toMatch(/yoda_link/);
  });
});

describe('reading a PPR comment', () => {
  // The shape of Ion's comments on WO-48863 / 48857 / 48824 (numbers made up).
  it('reads the recipient, method, purpose and amount', () => {
    const p = parsePprComment(`PPR: Juan Moreno / (408) 555-0100 / ACH / ( Rout: 111000025, Acct: 000123 ) / 371974764-DoorDash-J / $500\n${THANKS}`);
    expect(p).toEqual({ recipient: 'Juan Moreno', phone: '(408) 555-0100', method: 'ach', purpose: 'J', amount: 500, reference: '371974764-DoorDash-J' });
  });

  it('keeps a name as written, and a client WO # with a dash of its own', () => {
    expect(parsePprComment('PPR: Wel-Done Services, LL / (555) 555-0101 / ACH / ( Rout: 1, Acct: 2) / 8105922-Swig Stores-J / $650')).toMatchObject({
      recipient: 'Wel-Done Services, LL',
      purpose: 'J',
      amount: 650,
    });
    expect(parsePprComment('PPR: 1 Man Can LLC / (555) 555-0102 / ACH / ( Rout: 1, Acct: 2) / 1107104-00000011-EMCOR-J / $225')).toMatchObject({
      recipient: '1 Man Can LLC',
      reference: '1107104-00000011-EMCOR-J',
      amount: 225,
    });
  });

  it('reads a numbered purpose (J1, A1, J0.5) as its letter', () => {
    for (const [ref, purpose] of [['J1', 'J'], ['A1', 'A'], ['J0.5', 'J']]) {
      expect(parsePprComment(`PPR: A B / (555) 555-0104 / ACH / 1-EMCOR-${ref} / $500`)).toMatchObject({ purpose, amount: 500 });
    }
  });

  it('reads the other methods, purposes and cents', () => {
    expect(parsePprComment('PPR: A B / (555) 555-0103 / Zelle / a@b.com / 1-X-M / $1,250.50')).toMatchObject({ method: 'zelle', purpose: 'M', amount: 1250.5 });
    expect(pprMethod('Cash App')).toBe('cashapp');
    expect(pprMethod('Check')).toBe('check');
    expect(pprMethod('Credit Card')).toBe('credit');
    expect(pprMethod('Wire')).toBeNull();
  });

  it('never returns the bank numbers (the phone is read for the technician record only, 0179)', () => {
    const p = parsePprComment('PPR: Juan / (408) 555-0100 / ACH / ( Rout: 111000025, Acct: 999888777 ) / 1-X-J / $5');
    expect(JSON.stringify(p)).not.toMatch(/111000025|999888777/);
  });

  it('files nothing it cannot read whole', () => {
    expect(parsePprComment('Thanks for the update')).toBeNull();
    expect(parsePprComment('PPR: Juan / (408) 555-0100 / ACH / 1-X-J')).toBeNull(); // no amount
    expect(parsePprComment('PPR: Juan / (408) 555-0100 / Wire / 1-X-J / $5')).toBeNull(); // unknown method
    expect(parsePprComment('PPR: Juan / (408) 555-0100 / ACH / 1-X / $5')).toBeNull(); // no purpose letter
    expect(parsePprComment('PPR: Juan / (408) 555-0100 / ACH / 1-X-J / $0')).toBeNull();
  });

  it('takes payments from Yoda’s bot only', () => {
    expect(CLICKUP_PAYMENT_POSTER_IDS).toEqual(['81917863']);
    expect(read('apps/api/src/services/clickupInbound.ts')).toMatch(/CLICKUP_PAYMENT_POSTER_IDS\.includes\(String\(c\.user\?\.id/);
  });
});

describe('the cost', () => {
  it('reads ClickUp’s 34. Cost', () => {
    expect(isClickUpCostField('34. Cost')).toBe(true);
    expect(isClickUpCostField('34.Cost')).toBe(true);
    expect(isClickUpCostField('Cost')).toBe(false);
    expect(clickUpMoney(500)).toBe(500);
    expect(clickUpMoney('650')).toBe(650);
    expect(clickUpMoney(null)).toBeNull();
  });

  it('is written as the system, via clickup, and a ClickUp payment never moves Cost', () => {
    const money = read('apps/api/src/services/moneySync.ts');
    expect(money).toMatch(/export async function setCostFromClickUp[\s\S]*?writeField\(tx, taskId, actorId, COST_FIELD_KEY, v, 'clickup'\)/);
    const pay = read('apps/api/src/services/payments.ts');
    const filer = pay.slice(pay.indexOf('export async function fileClickUpPayment'));
    expect(filer).not.toMatch(/rollCost|addToCost/);
    expect(pay).toMatch(/row\.status === 'paid' && row\.source !== 'clickup' \? await rollCost/);
  });
});

describe('the webhook', () => {
  it('checks ClickUp’s signature', () => {
    const body = '{"event":"taskCommentPosted","task_id":"abc"}';
    const s = clickUpSignature(body, 'sekret');
    expect(clickUpSignatureOk(body, s, 'sekret')).toBe(true);
    expect(clickUpSignatureOk(body, s.toUpperCase(), 'sekret')).toBe(true);
    expect(clickUpSignatureOk(body + ' ', s, 'sekret')).toBe(false);
    expect(clickUpSignatureOk(body, s, 'other')).toBe(false);
    expect(clickUpSignatureOk(body, null, 'sekret')).toBe(false);
  });

  it('is public only for that route, which refuses an unsigned call', () => {
    expect(read('apps/api/src/plugins/authGuard.ts')).toMatch(/'\/api\/webhooks\/clickup',/);
    const route = read('apps/api/src/routes/webhooks.ts');
    expect(route).toMatch(/app\.post\('\/webhooks\/clickup'[\s\S]*?verifyClickUpDelivery\(req\.rawBody[\s\S]*?'UNAUTHORIZED'/);
  });

  it('is registered by a super admin, the real person', () => {
    const svc = read('apps/api/src/services/clickupInbound.ts');
    expect(svc).toMatch(/if \(!actor\.isSuperAdmin\) throw new ApiError\('FORBIDDEN'/);
    expect(read('apps/api/src/routes/adminIntegrations.ts')).toMatch(/clickup\/webhook'[\s\S]*?isImpersonating[\s\S]*?registerClickUpWebhook\(req\.auth\.user\)/);
  });
});

describe('nothing in ClickUp is changed', () => {
  it('the inbound service calls no ClickUp write but creating its webhook', () => {
    const svc = strip(read('apps/api/src/services/clickupInbound.ts'));
    for (const w of ['createTask', 'updateTask', 'setField', 'clearField', 'postTaskComment', 'uploadTaskAttachment']) {
      expect(svc).not.toMatch(new RegExp(`\\b${w}\\b`));
    }
    const imported = /import \{([^}]*)\} from '\.\.\/lib\/clickupApi\.js'/.exec(svc)?.[1] ?? '';
    const names = imported.split(',').map((x) => x.trim()).filter(Boolean).sort();
    expect(names).toEqual(['ClickUpError', 'clickUpToken', 'createWebhook', 'deleteWebhook', 'getMembers', 'getTask', 'getTaskComments', 'listWebhooks']);
  });

  it('the calls 0169 added are GETs, plus the one POST that creates the webhook', () => {
    const api = read('apps/api/src/lib/clickupApi.ts');
    const added = api.slice(api.indexOf('// ── 0169'));
    const calls = [...added.matchAll(/call<[^>]*>\('([A-Z]+)', `([^`]*)`/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(calls).toEqual([
      'GET /task/${encodeURIComponent(taskId)}/comment',
      'GET /team/${encodeURIComponent(teamId)}/webhook',
      'POST /team/${encodeURIComponent(teamId)}/webhook',
      'DELETE /webhook/${encodeURIComponent(webhookId)}',
    ]);
  });

  it('the outbound sync only gained reads (the custom id for the YODA link)', () => {
    const sync = read('apps/api/src/services/clickup.ts');
    const fill = sync.slice(sync.indexOf('async function fillCustomIds'), sync.indexOf('/** After a write request'));
    expect(fill).toMatch(/getTask</);
    expect(fill).not.toMatch(/updateTask|setField|clearField|createTask|postTaskComment/);
  });
});

describe('the SharePoint Link (0176)', () => {
  it('matches ClickUp’s field whatever its number or case, and takes only links', () => {
    expect(isClickUpSharePointField('28. Sharepoint Link')).toBe(true);
    expect(isClickUpSharePointField('SharePoint link')).toBe(true);
    expect(isClickUpSharePointField('29. PDF Link')).toBe(false);
    expect(clickUpLinkValue(' https://byblosvista.sharepoint.com/x ')).toBe('https://byblosvista.sharepoint.com/x');
    expect(clickUpLinkValue('')).toBeNull();
    expect(clickUpLinkValue('not a link')).toBeNull();
    expect(clickUpLinkValue(null)).toBeNull();
  });

  it('is no longer retired, is ClickUp’s alone and only OBI’s own folder is pushed back', () => {
    expect(RETIRED_FIELD_LABELS).not.toContain('Sharepoint Link');
    expect(CLICKUP_OWNED_FIELD_KEYS).toContain(SHAREPOINT_LINK_FIELD_KEY);
    expect(read('apps/api/src/services/dataRules.ts')).toMatch(/CLICKUP_OWNED_FIELD_KEYS\.includes\(k\)/);
    // 2026-12-01 · sent to ClickUp again (the folder OBI made); a link from
    // ClickUp is a background write and a blank never clears ClickUp's.
    expect(read('apps/api/src/services/clickup.ts')).not.toMatch(/NOT_SENT_AUTO = new Set\(\[[^\]]*'fields\.28\. Sharepoint Link'/);
    expect(read('apps/api/src/lib/clickupValues.ts')).toMatch(/CLICKUP_NEVER_CLEARED_SOURCES[^;]*'fields\.28\. Sharepoint Link'/);
    expect(read('apps/api/src/services/sharepoint.ts')).toMatch(/NOT EXISTS \(SELECT 1 FROM cmms_wo_link e WHERE e\.task_id = t\.id\)/);
    expect(read('packages/db/src/seed.ts')).toContain("key: '28. Sharepoint Link'");
    expect(read('packages/db/migrations/0176_sharepoint_link_from_clickup.sql')).toContain('retired_at = NULL');
  });

  it('is not taken by "ClickUp → OBI" (2026-12-03): only the SharePoint switch reads it, for Ecotrak work orders', () => {
    const svc = read('apps/api/src/services/clickupInbound.ts');
    const at = svc.indexOf('// ── The SharePoint Link (0176)');
    expect(at).toBeGreaterThan(0);
    expect(svc.slice(0, at)).not.toMatch(/takeSharePoint\(/);
    const fill = svc.slice(at);
    expect(fill).toMatch(/getTask</);
    expect(fill).not.toMatch(/updateTask|setField|clearField|createTask|postTaskComment/);
    expect(fill).toMatch(/integrationOnNow\('sharepoint'\)/);
    expect(fill).not.toMatch(/integrationOnNow\('clickup_inbound'\)/);
    for (const f of ['apps/api/src/routes/webhooks.ts', 'apps/api/src/index.ts']) expect(read(f)).not.toMatch(/fillSharePointLinks/);
  });

  it('is drawn at the head of the Drive tab', () => {
    const page = read('apps/web/src/pages/WorkOrderDetailPage.tsx');
    expect(page.indexOf('<SharePointLinkCard wo={wo} />')).toBeGreaterThan(0);
    expect(page.indexOf('<SharePointLinkCard wo={wo} />')).toBeLessThan(page.indexOf('<PhotosCard wo={wo} />'));
  });
});

describe('the switch', () => {
  it('is its own key, off until turned on', () => {
    expect(INTEGRATION_KEYS).toContain('clickup_inbound');
    const def = INTEGRATIONS.find((d) => d.key === 'clickup_inbound');
    expect(def?.default_on).toBe(false);
    expect(read('packages/db/migrations/0169_clickup_inbound.sql')).toMatch(/INSERT INTO integration_setting \(key, enabled\) VALUES \('clickup_inbound', false\)/);
    expect(read('apps/api/src/services/clickupInbound.ts')).toMatch(/integrationOnNow\('clickup_inbound'\)/);
  });

  it('reads only what was posted since it went on', () => {
    expect(read('apps/api/src/services/clickupInbound.ts')).toMatch(/integrationOnSince\('clickup_inbound'\)[\s\S]*?postedAt\.getTime\(\) < since\) continue/);
  });

  it('files each comment once', () => {
    expect(read('packages/db/migrations/0169_clickup_inbound.sql')).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS payment_request_clickup_comment_uniq/);
    expect(read('apps/api/src/services/payments.ts')).toMatch(/WHERE clickup_comment_id = \$1/);
  });
});
