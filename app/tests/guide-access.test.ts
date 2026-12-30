// Elise, 2026-12-30 · Komobi's guide holds only what the person can open.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { PermissionMap } from '@theone/shared';
import { APP_GUIDE } from '../apps/api/src/lib/assistantGuide';
import { STATIC_INSTRUCTIONS, instructionsFor } from '../apps/api/src/lib/assistantPrompt';
import { GUIDE_GATES, NO_ACCESS_SENTENCE, guideParts, hiddenLabel, mayOpenPage, type GuideReader } from '../apps/api/src/lib/guideAccess';
import { holoInstructions } from '../apps/api/src/lib/holoPrompt';

const read = (f: string) => readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const who = (role: PermissionMap, more: Partial<GuideReader> = {}): GuideReader => ({ isSuperAdmin: false, perms: { role, overrides: {} }, ...more });

const boss: GuideReader = { isSuperAdmin: true, perms: { role: {}, overrides: {} } };
const nobody = who({});
const dispatcher = who({
  work_orders: { view: true, edit: true },
  'work_orders/fields/finances/fields.34. Cost': { view: false },
  quotes: { view: true, edit: true },
  payments: { view: true, create: true },
  'payments/page': { view: false },
  approvals: { view: true },
  'approvals/intake': { view: false },
});
const text = (p: GuideReader) => guideParts(APP_GUIDE, p).text;

describe('every part of the guide has an owner', () => {
  const lines = APP_GUIDE.split('\n');
  it('each gate finds exactly one part', () => {
    for (const g of GUIDE_GATES) expect(lines.filter((l) => l.startsWith(g.start)).length, g.start).toBe(1);
  });
  it('each section, and each Admin screen, has a gate', () => {
    const gated = (l: string) => GUIDE_GATES.some((g) => l.startsWith(g.start));
    // The Admin heading goes when its last screen does.
    for (const l of lines.filter((x) => x.startsWith('### ') && !x.startsWith('### Admin console'))) expect(gated(l), l).toBe(true);
    for (const l of lines.filter((x) => /^\*\*[^*]+\*\* \(Admin › /.test(x))) expect(gated(l), l).toBe(true);
  });
});

describe('what each person is told about', () => {
  it('a super admin: everything', () => {
    expect(instructionsFor(boss)).toBe(STATIC_INSTRUCTIONS);
  });
  it('someone who can open nothing: no page at all, still how to sign in and get help', () => {
    const t = text(nobody);
    expect(t).not.toMatch(/^### /m);
    expect(t).not.toContain('Admin › Automations');
    expect(t).toContain('Keep me signed in');
    expect(t).toContain('Chat with Komobi');
  });
  it('a dispatcher: the work order, quotes and their payment requests, nothing of the pages closed to them', () => {
    const t = text(dispatcher);
    for (const s of ['### Work Orders list', '**Add filter**', '### Quotes', '**Request payment**', '### Approvals', 'Visits (the **CICO** tab']) expect(t, s).toContain(s);
    for (const s of ['### Contracts', '### Purchasing', '### Vendors', '### Incoming Work Orders', '### Admin console', 'New automation', '- Pay it', '**Cost** fills itself in', '**Viewing as** (super admins only)', '**Innovation inbox**, a tab']) expect(t, s).not.toContain(s);
  });
  it('one Admin screen opens that screen only', () => {
    const t = text(who({ 'admin/trash': { view: true } }));
    expect(t).toContain('### Admin console');
    expect(t).toContain('**Trash** (Admin');
    expect(t).not.toContain('Sections: Users');
    expect(t).not.toContain('**Users** (Admin');
  });
  it('a person’s own permission wins over the role', () => {
    const p: GuideReader = { isSuperAdmin: false, perms: { role: { contracts: { view: false } }, overrides: { contracts: { view: true } } } };
    expect(text(p)).toContain('### Contracts');
  });
  it('a tab closed to them leaves the list of tabs, the others stay', () => {
    const t = text(who({ work_orders: { view: true }, 'work_orders/tabs/money': { view: false }, 'work_orders/tabs/technicians': { view: false } }));
    const tabs = t.split('\n').find((l) => l.startsWith('Tabs, each shown only'))!;
    expect(tabs).not.toContain('**Finances**');
    expect(tabs).not.toContain('**Tech Hub**');
    for (const s of ['**CICO**', '**Drive**', '**Parts**', '**Messages**', 'There is no Flags tab']) expect(tabs).toContain(s);
  });
  it('the Innovation inbox is its team’s', () => {
    expect(text(who({}, { innovation: true }))).toContain('**Innovation inbox**, a tab');
  });
});

describe('what is said about a closed page', () => {
  it('names it and gives the one sentence, in the chat and in the checks', () => {
    for (const s of [instructionsFor(dispatcher), holoInstructions(dispatcher)]) {
      expect(s).toContain('## What this person cannot open');
      expect(s).toContain('- Contracts\n');
      expect(s).toContain('- Admin › Automations\n');
      expect(s).toContain(NO_ACCESS_SENTENCE);
    }
    expect(holoInstructions(boss)).not.toContain('## What this person cannot open');
  });
  it('a button only a closed page has is caught; one of their own pages is not', () => {
    expect(hiddenLabel('Click **New automation**.', APP_GUIDE, dispatcher, '')).toBe('New automation');
    expect(hiddenLabel('Click **New automation**.', APP_GUIDE, boss, '')).toBeNull();
    expect(hiddenLabel('Click **New automation**.', APP_GUIDE, dispatcher, 'I see a New automation button')).toBeNull();
    expect(hiddenLabel('Click **Filter**, then **Add filter**, pick **City**.', APP_GUIDE, dispatcher, '')).toBeNull();
    expect(hiddenLabel('Click **Save**.', APP_GUIDE, dispatcher, '')).toBeNull();
  });
  it('a page they cannot open is not offered', () => {
    for (const p of ['/', '/work-orders/WO-1?tab=drive', '/approvals', '/notifications', '/settings', '/work-orders/WO-1/request-payment']) expect(mayOpenPage(p, dispatcher), p).toBe(true);
    for (const p of ['/payments', '/contracts', '/admin/users', '/admin/integrations', '/admin/something-new', '/vendors/1', '/prices']) expect(mayOpenPage(p, dispatcher), p).toBe(false);
    expect(mayOpenPage('/admin/users', boss)).toBe(true);
  });
  it('both ways of asking use it, for the person whose view it is', () => {
    for (const f of ['assistant', 'holoCheck']) {
      const s = read(`apps/api/src/services/${f}.ts`);
      expect(s, f).toMatch(/guideReader\((a|asker)\.actingAs\)/);
      expect(s, f).not.toMatch(/STATIC_INSTRUCTIONS|HOLO_INSTRUCTIONS/);
    }
  });
});
