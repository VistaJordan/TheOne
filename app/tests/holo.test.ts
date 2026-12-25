// Holo and the Innovation inbox (0261): the rules both sides share, and the
// pins that keep people who are not on the team out of the inbox.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  HOLO_BLOCKING,
  HOLO_KINDS,
  HOLO_QUESTIONS,
  HOLO_STATUSES,
  HOLO_TOPICS,
  holoAnswerLines,
  holoClock,
  holoDueText,
  holoFinished,
  holoFormProblem,
  holoInTab,
  holoMayReopen,
  holoNeedsUs,
  holoPage,
  holoPageWo,
  holoStatusNeedsReason,
  holoWants,
} from '../packages/shared/src/holo';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const HOUR = 3_600_000;
const now = Date.parse('2026-12-28T15:00:00Z');
const at = (h: number) => new Date(now + h * HOUR).toISOString();

describe('the forms', () => {
  it('asks for every answer, and takes only a choice that is on the list', () => {
    const a = { topic: HOLO_TOPICS[0], what: 'It stopped', expected: 'It works', blocking: HOLO_BLOCKING[0] };
    expect(holoFormProblem('bug', a)).toBeNull();
    for (const q of HOLO_QUESTIONS.bug) expect(holoFormProblem('bug', { ...a, [q.key]: ' ' }), q.key).toBeTruthy();
    expect(holoFormProblem('bug', { ...a, topic: 'Made up' })).toBeTruthy();
  });
  it('shows each answer under the question it was asked with, also after the type changed', () => {
    expect(holoAnswerLines('NOTE-003', { text: 'Hi' })).toEqual([{ label: HOLO_QUESTIONS.note[0].label, text: 'Hi' }]);
    expect(holoAnswerLines('TALK-001', { text: 'Hi' })[0].label).toBe(HOLO_QUESTIONS.talk[0].label);
  });
  it('keeps the page without its query, and reads the work order off it', () => {
    expect(holoPage('/work-orders/WO-1?tab=drive&q=x')).toBe('/work-orders/WO-1');
    expect(holoPageWo('/work-orders/WO-1')).toBe('WO-1');
    expect(holoPage('https://elsewhere.example/x')).toBeNull();
  });
});

describe('the clock', () => {
  it('is soon at 12 hours, late once passed, and stops when finished', () => {
    expect(holoClock({ status: 'new', due_at: at(13) }, now)).toBe('ok');
    expect(holoClock({ status: 'new', due_at: at(11) }, now)).toBe('soon');
    expect(holoClock({ status: 'new', due_at: at(-1) }, now)).toBe('late');
    expect(holoClock({ status: 'fixed', due_at: at(-1) }, now)).toBe('none');
    expect(holoClock({ status: 'new', due_at: null }, now)).toBe('none');
  });
  it('says a midnight as the end of the day before', () => {
    expect(holoDueText('2026-12-30T05:00:00Z')).toBe('Tue, Dec 29, 11:59 PM');
    expect(holoDueText('2026-12-30T17:00:00Z')).toBe('Wed, Dec 30, 12:00 PM');
  });
  it('lets a fixed bug be reopened for a week, and nothing else', () => {
    expect(holoMayReopen({ kind: 'bug', status: 'fixed', finished_at: at(-24) }, now)).toBe(true);
    expect(holoMayReopen({ kind: 'bug', status: 'fixed', finished_at: at(-24 * 8) }, now)).toBe(false);
    expect(holoMayReopen({ kind: 'feature', status: 'done', finished_at: at(-24) }, now)).toBe(false);
  });
});

describe('the inbox', () => {
  it('needs us: new, late, or somebody waiting to talk', () => {
    expect(holoNeedsUs({ status: 'new', due_at: null, talk_at: null }, now)).toBe(true);
    expect(holoNeedsUs({ status: 'fixed', due_at: null, talk_at: at(-1) }, now)).toBe(true);
    expect(holoNeedsUs({ status: 'fixed', due_at: at(-1), talk_at: null }, now)).toBe(false);
  });
  it('every type starts at New, can finish, and a refusal needs a reason', () => {
    for (const k of HOLO_KINDS) {
      expect(HOLO_STATUSES[k][0], k).toBe('new');
      expect(HOLO_STATUSES[k].some(holoFinished), k).toBe(true);
    }
    expect(holoStatusNeedsReason('not_a_bug') && holoStatusNeedsReason('declined')).toBe(true);
    expect(holoStatusNeedsReason('fixed')).toBe(false);
  });
  it('files a request under its tab', () => {
    const t = { kind: 'feature' as const, status: 'planned' as const, due_at: null, talk_at: null };
    expect(holoInTab('features', t, now)).toBe(true);
    expect(holoInTab('bugs', t, now)).toBe(false);
    expect(holoInTab('talk', { ...t, talk_at: at(-1) }, now)).toBe(true);
  });
  it('a choice made wins over the one it ships with', () => {
    expect(holoWants('bug', 'teams', null)).toBe(true);
    expect(holoWants('bug', 'teams', { bug: false })).toBe(false);
    expect(holoWants('note', 'obi', { note: true })).toBe(true);
  });
});

describe('who works it', () => {
  it('the seed puts the same two people on the team as the migration', () => {
    const people = (s: string) => [...s.slice(s.indexOf('INSERT INTO innovation_team')).slice(0, 600).matchAll(/'([^'@\s]+@[^']+)'/g)].map((m) => m[1]).sort();
    const a = people(read('packages/db/migrations/0261_holo.sql'));
    expect(a).toHaveLength(2);
    expect(people(read('packages/db/src/seed.ts'))).toEqual(a);
  });
  it('the webhook link never reaches the audit row or the reply', () => {
    const s = read('apps/api/src/services/holo.ts');
    expect(s).not.toMatch(/after: \{[^}]*teams_webhook_url/);
    expect(s).not.toMatch(/teams_link: s\.teams_webhook_url/);
  });
  it('Holo is drawn by AppShell only, so never on a shared or printed page', () => {
    expect(read('apps/web/src/components/AppShell.tsx')).toContain('<HoloHost />');
    for (const p of ['QuotePrintPage', 'ClientSharePage', 'SignoffFormPage']) expect(read(`apps/web/src/pages/${p}.tsx`), p).not.toMatch(/HoloHost/);
  });
});
