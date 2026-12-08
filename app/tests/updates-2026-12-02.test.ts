// Elise, 2026-12-02: a check-out needs a note (migration 0191), Copy vague
// drops the building number, Last Update keeps its lines, videos upload.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ATTACHMENT_ALLOWED_TYPES, VIDEO_TYPE_BY_EXTENSION, isPlayableVideoType, isVideoType } from '../packages/shared/src/attachments';
import { VISIT_NOTE_REQUIRED_CODE } from '../packages/shared/src/visitStatus';
import { vagueStreet, woVagueAddress } from '../packages/shared/src/woCopy';

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const fn = (text: string, head: string) => {
  const i = text.indexOf(head);
  expect(i, head).toBeGreaterThan(-1);
  const j = text.indexOf('\nexport async function ', i + head.length);
  return text.slice(i, j < 0 ? undefined : j);
};

describe('check-out note', () => {
  const visits = src('apps/api/src/services/visits.ts');
  it('is a column, and Last Update is a long text, in 0191 and the seed', () => {
    const mig = src('packages/db/migrations/0191_checkout_note_last_update.sql');
    expect(mig).toContain('ADD COLUMN IF NOT EXISTS checkout_note text');
    expect(mig).toContain("SET type = 'long_text' WHERE key = '20. Last Update'");
    expect(src('packages/db/src/seed.ts')).toMatch(/key: '20\. Last Update',\s+label: 'Last Update',\s+type: 'long_text'/);
  });
  it('is required with every new check-out, direct or requested', () => {
    expect(VISIT_NOTE_REQUIRED_CODE).toBe('VISIT_NOTE_REQUIRED');
    expect(fn(visits, 'export async function createVisit(')).toContain('requireNote(c.checkout_note)');
    const upd = fn(visits, 'export async function updateVisit(');
    expect(upd).toContain('? requireNote(c.checkout_note)');
    expect(upd.match(/outcome,\n\s+note: said,\n/g)?.length).toBe(1);
    expect(fn(visits, 'export async function applyVisitRequest(')).toContain('next.checkout_note = d.note?.trim() || cur.checkout_note;');
  });
  it('is asked by the CICO card before a check-out is sent', () => {
    const card = src('apps/web/src/components/wo/CicoCard.tsx');
    expect(card).toContain("if (patch.status === 'checked_out' && v.status !== 'checked_out')");
    expect(card).toContain('onPatch({ ...checkingOut, checkout_note: outNote.trim() })');
    expect(card).toContain('if (noteMissing) return;');
  });
});

describe('Copy vague', () => {
  it('drops the building number and any unit', () => {
    expect(vagueStreet('7898 Bradley Long Dr')).toBe('Bradley Long Dr');
    expect(vagueStreet('7898 Bradley Long Dr, Ste 4')).toBe('Bradley Long Dr');
    expect(vagueStreet('123-B Main St Suite 200')).toBe('Main St');
    expect(vagueStreet('1200 5th Ave #12')).toBe('5th Ave');
    expect(vagueStreet('Unit 4, 22 King Rd')).toBe('King Rd');
    expect(vagueStreet('101-105 W Main St')).toBe('W Main St');
  });
  it('keeps a street that is itself numbered, and gives nothing for a bare number', () => {
    expect(vagueStreet('5th Ave')).toBe('5th Ave');
    expect(vagueStreet('Highway 6 South')).toBe('Highway 6 South');
    expect(vagueStreet('4500')).toBeNull();
  });
  it('reads the street off the address when there is no Street Address', () => {
    expect(woVagueAddress({ wo_number: 'x', fields: { '17. Address': '7898 Bradley Long Dr, Sherrills Ford, NC 28673, USA' } })).toBe(
      'Bradley Long Dr, Sherrills Ford 28673',
    );
  });
});

describe('videos', () => {
  it('are on the upload list, each ending mapped to a listed type', () => {
    for (const t of Object.values(VIDEO_TYPE_BY_EXTENSION)) expect(ATTACHMENT_ALLOWED_TYPES).toContain(t);
    expect(VIDEO_TYPE_BY_EXTENSION.mp4).toBe('video/mp4');
    expect(VIDEO_TYPE_BY_EXTENSION.mov).toBe('video/quicktime');
    expect(isVideoType('video/x-msvideo')).toBe(true);
    expect(isPlayableVideoType('video/mp4')).toBe(true);
    expect(isPlayableVideoType('video/x-dav')).toBe(false);
  });
  it('are typed by their ending in the browser and play in the review viewer', () => {
    expect(src('apps/web/src/lib/upload.ts')).toContain('VIDEO_TYPE_BY_EXTENSION[ext]');
    expect(src('apps/web/src/components/wo/PhotoReviewViewer.tsx')).toContain('<video key={item.id}');
  });
});

describe('Last Update', () => {
  it('keeps its line breaks in the list, the tracker and the email', () => {
    expect(src('apps/web/src/styles/wo-list.css')).toMatch(/\.cell-text\.is-lines \{[^}]*white-space: pre-line;/);
    expect(src('apps/web/src/styles/client-updates.css')).toContain('white-space: pre-line;');
    expect(src('apps/api/src/lib/clientUpdateEmail.ts')).toMatch(/escapeHtml\(c\)\.replace\(.{1,12}'<br>'\)/);
  });
});
