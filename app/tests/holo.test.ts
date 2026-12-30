// Komobi and the Innovation inbox (0261): the rules both sides share, and the
// pins that keep people who are not on the team out of the inbox.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  HOLO_BLOCKING,
  HOLO_KINDS,
  HOLO_SAID,
  HOLO_QUESTIONS,
  HOLO_STATUSES,
  HOLO_TOPICS,
  holoAnswerLines,
  holoClock,
  holoDueText,
  holoFinished,
  holoFormProblem,
  holoInTab,
  holoIsChecked,
  holoLeak,
  holoMayReopen,
  holoNeedsUs,
  holoPage,
  holoPageWo,
  holoShownToText,
  holoStatusNeedsReason,
  holoTopicFor,
  holoWants,
} from '../packages/shared/src/holo';
import { APP_GUIDE } from '../apps/api/src/lib/assistantGuide';
import { evenRefusal, readVerdict } from '../apps/api/src/services/holoCheck';
import { CODE_DIRS, isCodeFile, isObiPage, readCode, searchCode } from '../apps/api/src/lib/obiCode';
import { holoBesidePages, holoNow, reportFromChat, setHolo } from '../apps/web/src/lib/holoStore';
import { svgSafe } from '../apps/web/src/lib/screenPicture';
import { outOfScope } from '../apps/api/src/services/woScope';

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
    const solved = { ...t, status: 'solved' as const };
    expect(['all', 'needs', 'features', 'solved'].map((x) => holoInTab(x as 'all', solved, now))).toEqual([true, false, false, true]);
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
  it('the trial shows Komobi and opens nothing else', () => {
    expect(holoShownToText({ everyone: false, trial: 0 })).toBe('Only the team');
    expect(holoShownToText({ everyone: false, trial: 1 })).toBe('The team and 1 person');
    expect(holoShownToText({ everyone: true, trial: 3 })).toBe('Everyone');
    const s = read('apps/api/src/services/holo.ts');
    const access = s.slice(s.indexOf('async function inboxAccess('), s.indexOf('export async function holoState('));
    expect(access).not.toContain('holo_trial');
    for (const f of ['holoShownTo', 'setHoloShownTo']) expect(s, f).toMatch(new RegExp(`function ${f}\\([^{]*(\\{[^}]*\\}[^{]*)?\\{\\n  assertShows\\(p\\);`));
  });
  it('the webhook link never reaches the audit row or the reply', () => {
    const s = read('apps/api/src/services/holo.ts');
    expect(s).not.toMatch(/after: \{[^}]*teams_webhook_url/);
    expect(s).not.toMatch(/teams_link: s\.teams_webhook_url/);
  });
  it('Komobi is drawn by AppShell only, so never on a shared or printed page', () => {
    expect(read('apps/web/src/components/AppShell.tsx')).toContain('<HoloHost />');
    for (const p of ['QuotePrintPage', 'ClientSharePage', 'SignoffFormPage']) expect(read(`apps/web/src/pages/${p}.tsx`), p).not.toMatch(/HoloHost/);
  });
});

describe('what Komobi may show the person', () => {
  const names = ['PH', 'Target', 'Sun Holdings', 'Lids'];
  it('no code, and no field key they were not shown', () => {
    for (const t of ['See woCreate.ts', 'Look in apps/api', 'Call `move`', 'The client_portal key', 'Runs changeStatus()']) expect(holoLeak(t, '', []), t).toBeTruthy();
    expect(holoLeak('Open the CICO tab, then click Check out - Completed.', '', names)).toBeNull();
    expect(holoLeak('Your file IMG_2041 is on Drive', 'I added IMG_2041', [])).toBeNull();
  });
  it('no client or company name they have not seen, a short one included', () => {
    expect(holoLeak('This also happens for Sun Holdings', 'my work order', names)).toBe('Sun Holdings');
    expect(holoLeak('Only PH needs it', 'the phone number', names)).toBe('PH');
    expect(holoLeak('Only PH needs it', 'a PH work order', names)).toBeNull();
    expect(holoLeak('Set a target date', '', names)).toBeNull();
  });
  it('a client named like a word of the guide does not block an ordinary answer', () => {
    const steps = 'Click **Filter**, then **Add filter**, pick **City**, a test and a value.';
    expect(holoLeak(steps, 'filter by city', ['test'])).toBe('test');
    expect(holoLeak(steps, 'filter by city', ['test'], APP_GUIDE)).toBeNull();
    // The guide excuses that word only: real names, code and field keys stay out.
    for (const n of names) expect(holoLeak(`This is for ${n}`, '', names, APP_GUIDE), n).toBe(n);
    expect(holoLeak('The work_orders key', '', [], APP_GUIDE)).toBe('work_orders');
    expect(read('apps/api/src/services/holoCheck.ts')).toContain('await hooks.names(), APP_GUIDE)');
  });
  it('a work order outside their access reads like one that does not exist', () => {
    const said = evenRefusal(`403: ${outOfScope().message}`);
    expect(said).not.toContain(outOfScope().message);
    expect(evenRefusal('Two photos')).toBe('Two photos');
  });
});

describe('what Komobi answered', () => {
  const v = (o: object) => readVerdict(JSON.stringify({ answer: 'can_do', message: 'Yes', steps: ['Open Drive'], page: '/work-orders', found: 'It exists', where: ['apps/web/src/App.tsx:12', 'made/up.ts'], sure: 'high', ...o }));
  it('keeps real files and real pages only', () => {
    expect(v({})).toMatchObject({ said: 'can_do', page: '/work-orders', where: ['apps/web/src/App.tsx:12'] });
    expect(v({ page: 'https://elsewhere.example' })?.page).toBeNull();
    expect(v({ page: '/no-such-page' })?.page).toBeNull();
  });
  it('a guess goes to the team as Not sure, with nothing said to the person', () => {
    expect(v({ sure: 'low' })).toMatchObject({ said: 'unsure', message: '', steps: [], page: null });
    expect(v({ sure: 'maybe' })?.said).toBe('unsure');
  });
  it('a refusal carries no words of its own', () => {
    expect(v({ answer: 'no_access', message: 'WO-9 belongs to someone else' })).toMatchObject({ said: 'no_access', message: '', steps: [], page: null });
  });
  it('is not an answer when it is empty, unreadable, or says known by itself', () => {
    expect(readVerdict('sorry')).toBeNull();
    expect(v({ answer: 'known' })).toBeNull();
    expect(v({ message: '', steps: [] })).toBeNull();
  });
  it('the table takes every answer', () => {
    const mig = read('packages/db/migrations/0262_holo_checks.sql');
    for (const s of Object.keys(HOLO_SAID)) expect(mig, s).toContain(`'${s}'`);
    expect(HOLO_KINDS.filter(holoIsChecked)).toEqual(['bug', 'feature']);
  });
});

describe('the code Komobi reads', () => {
  it('is the same folders packed as read, without the records', () => {
    const packed = /\[([^\]]+)\]\.forEach\(walk\)/.exec(read('scripts/bundle-api.mjs'))![1];
    expect([...packed.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual(CODE_DIRS);
    expect(CODE_DIRS.some((d) => d.includes('db'))).toBe(false);
    expect(read('api/index.js')).toContain("require('./_code.cjs')");
  });
  it('finds and reads a file, and nothing outside it', () => {
    expect(searchCode(['export const HOLO_SAID'])).toContain('packages/shared/src/holo.ts');
    expect(readCode('packages/shared/src/holo.ts', 1, 2)).toContain('lines 1 to 2');
    expect(readCode('../.env')).toContain('no such file');
    expect(isCodeFile('packages/db/src/seed.ts')).toBe(false);
    expect(isObiPage('/payments')).toBe(true);
  });
  it('other people’s requests are not in front of the call that writes the answer', () => {
    const s = read('apps/api/src/services/holoCheck.ts');
    const check = s.slice(s.indexOf('async function check('), s.indexOf('async function runTool('));
    expect(check.length).toBeGreaterThan(500);
    expect(check).not.toMatch(/hooks\.open|sameAs/);
  });
});

describe('Need help with this?', () => {
  it('opens on the topic of the message, else of the tab', () => {
    expect(holoTopicFor('Missing step:\n- Must CICO', '/work-orders/WO-1', null)).toBe('Check-in or check-out');
    expect(holoTopicFor('Missing steps:\n- Must have a quote', null, null)).toBe('Moving a status');
    expect(holoTopicFor('That did not work', '/work-orders/WO-1', 'drive')).toBe('Photos or files');
    expect(holoTopicFor('That did not work', '/incoming', null)).toBe('Adding a work order');
  });
});

describe('one place for help', () => {
  const host = read('apps/web/src/components/holo/HoloHost.tsx');
  it('Komobi opens the assistant for whoever may ask it, and then the top bar has no second button', () => {
    expect(host).toContain('title="Chat with Komobi"');
    expect(host.match(/can\(ASSISTANT_PERM_KEY, 'view'\)/g)!.length).toBeGreaterThanOrEqual(3);
    expect(read('apps/web/src/components/AppShell.tsx')).toContain("holo && !holo.visible && can(ASSISTANT_PERM_KEY, 'view') && <AssistantButton />");
  });
  it('a chat question goes onto the form, under what they had already written', () => {
    setHolo({ drafts: {} });
    reportFromChat('bug', 'The photo did not upload', { page: '/work-orders/WO-1', tab: 'drive', lastMessage: null });
    expect(holoNow()).toMatchObject({ open: true, view: 'form', kind: 'bug', page: '/work-orders/WO-1', drafts: { bug: { topic: 'Photos or files', what: 'The photo did not upload' } } });
    setHolo({ drafts: { feature: { need: 'A list for tomorrow' } } });
    reportFromChat('feature', 'Can I sort by age?', { page: '/', tab: null, lastMessage: null });
    reportFromChat('feature', 'Can I sort by age?', { page: '/', tab: null, lastMessage: null });
    expect(holoNow().drafts.feature?.need).toBe('A list for tomorrow\n\nCan I sort by age?');
  });
  it('a follow-up is asked by someone who may use the chat, on their own request', () => {
    const s = read('apps/api/src/services/holo.ts');
    const f = s.slice(s.indexOf('export async function followUpHolo('), s.indexOf('async function storePicture('));
    expect(f).toMatch(/requireAsk\(asker\);\n  const \{ own \} = await ownTicket\(asker\.user\.id, id\);/);
    expect(f).not.toContain('own.found');
  });
  it('Hide Komobi is the person’s own choice, and the top bar keeps the way back', () => {
    expect(host).toContain("{hidden ? 'Show Komobi on the page' : 'Hide Komobi'}");
    expect(host).toContain("hidden !== false || pathname === '/admin/innovation'");
    expect(read('apps/web/src/hooks/useHoloHidden.ts')).toContain('setUserPref(HOLO_HIDDEN_PREF_KEY, next)');
    expect(read('apps/web/src/components/AppShell.tsx')).toContain('{holo?.visible && <HoloTopButton />}');
    expect(host).not.toMatch(/tucked/i);
  });
  it('she goes anywhere on the screen, over the top bar and the pinned work orders too', () => {
    const host = readFileSync('apps/web/src/components/holo/HoloHost.tsx', 'utf8');
    expect(host).toContain('Math.min(window.innerHeight - box.offsetHeight, bottom)');
    expect(host).toContain('Math.min(window.innerWidth - box.offsetWidth, right)');
    expect(readFileSync('apps/web/src/styles/holo.css', 'utf8')).toContain('.shell:has(.wopins) .holo:not(.is-placed) { margin-bottom: 36px; }');
  });
  it('every colour of the drawing is a token', () => {
    const face = read('apps/web/src/components/holo/HoloFace.tsx');
    const tokens = read('apps/web/src/theme/tokens.css');
    expect(face).not.toMatch(/#[0-9a-f]{3,6}\b/i);
    const used = [...face.matchAll(/(?:c\('|color=")([a-z-]+)['"]/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(20);
    for (const name of used) expect(tokens, name).toContain(`--holo-${name}:`);
  });
  it('the page numbers step aside only while she is on them', () => {
    expect(holoBesidePages(null, true)).toBe(109);
    expect(holoBesidePages(null, false)).toBe(209);
    expect(holoBesidePages({ right: 0, bottom: 0 }, true)).toBe(85);
    expect(holoBesidePages({ right: 600, bottom: 12 }, true)).toBeNull();
    expect(holoBesidePages({ right: 24, bottom: 400 }, true)).toBeNull();
  });
  it('the inbox is a tab for the team, and stays in the Admin menu for another super admin', () => {
    const shell = read('apps/web/src/components/AppShell.tsx');
    expect(shell).toContain("if (item.badge === 'innovation') return holo?.inbox === 'work';");
    expect(shell).toContain("...(holo?.inbox === 'read' ? [INNOVATION_INBOX] : []),");
    // Its number is the inbox's own Needs us, for the team alone.
    const api = read('apps/api/src/services/holo.ts');
    expect(api).toContain("needs: inbox === 'work' ? await needsUs() : 0");
    expect(api).toContain("holoInTab('needs', ");
  });
  it('she is drawn whole at every size, the top bar included', () => {
    expect(read('apps/web/src/components/holo/HoloFace.tsx')).not.toContain('arms =');
    expect(read('apps/web/src/components/holo/HoloHost.tsx')).toContain('<HoloFace mood="hi" size={42} />');
  });
  it('the robot stands alone: no disc, no beam', () => {
    expect(read('apps/web/src/components/holo/HoloFace.tsx')).not.toMatch(/beam|badge/);
    expect(read('apps/web/src/styles/holo.css')).not.toContain('holo-badge');
  });
});

describe('her name', () => {
  it('is Komobi wherever people read it', () => {
    for (const f of [
      'apps/web/src/components/holo/HoloHost.tsx',
      'apps/web/src/components/assistant/AssistantPanel.tsx',
      'apps/web/src/pages/admin/HoloInboxPage.tsx',
      'apps/web/src/lib/auditFormat.ts',
      'apps/api/src/services/holo.ts',
      'apps/api/src/lib/holoPrompt.ts',
      'apps/api/src/lib/holoTeams.ts',
      'packages/shared/src/aiUsage.ts',
    ]) {
      expect(read(f), f).not.toMatch(/\bHolo\b/);
    }
    expect(read('apps/web/src/components/holo/HoloHost.tsx')).toContain('Need help? Ask Komobi');
  });
});

describe('the picture of the screen', () => {
  it('drops the characters an SVG may not hold, and nothing else', () => {
    const text = 'a\u000bb\u0000c\u001fd\uffffe\tf\ng 100% %0B é ✓';
    expect(decodeURIComponent(svgSafe(encodeURIComponent(text)))).toBe('abcde\tf\ng 100% %0B é ✓');
  });
  it('draws only what is in view, survives a broken image, and tells the team why it failed', () => {
    const s = read('apps/web/src/lib/screenPicture.ts');
    expect(s).toContain('cut.has(n.parentNode)');
    expect(s).toContain('onImageErrorHandler');
    const host = read('apps/web/src/components/holo/HoloHost.tsx');
    expect(host).toContain('now.pictureFailed');
    expect(host).toContain('if (from === pictureOfScreen) setHolo({ pictureFailed:');
  });
});
