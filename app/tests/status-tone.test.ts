/**
 * Status colours by stage (Elise, 2026-11-30): every status pill takes its
 * stage's colour from the mockup (lib/statusTone.ts + the --tone-* tokens),
 * not the status's own hex. Pins the map, the fallback and that every tone has
 * its tokens in both themes.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PHASE_BY_STATUS_NAME } from '@theone/shared';
import { TONE_SOLID, statusTone } from '../apps/web/src/lib/statusTone';

const read = (...p: string[]) => readFileSync(resolve(__dirname, '..', ...p), 'utf8');

describe('status tones', () => {
  it('gives every seeded status a tone of its own, case-insensitively', () => {
    expect(statusTone('Waiting for Quote')).toBe('quote');
    expect(statusTone('waiting for quote')).toBe('quote');
    expect(statusTone('On Site (Job)')).toBe('site');
    expect(statusTone('Job Sched')).toBe('sched');
    expect(statusTone('Waiting for Approval')).toBe('approval');
    expect(statusTone('Waiting for Parts')).toBe('parts');
    expect(statusTone('Open')).toBe('open');
    for (const name of Object.keys(PHASE_BY_STATUS_NAME)) {
      expect(TONE_SOLID[statusTone(name)], name).toBeTruthy();
    }
  });

  it('falls back on the group for a status added later', () => {
    expect(statusTone('Something new', 'pending')).toBe('approval');
    expect(statusTone('Something new', 'done')).toBe('done');
    expect(statusTone('Something new')).toBe('open');
  });

  it('has background and ink tokens for every tone, day and night', () => {
    const tokens = read('apps', 'web', 'src', 'theme', 'tokens.css');
    const css = read('apps', 'web', 'src', 'styles', 'app.css');
    for (const tone of Object.keys(TONE_SOLID)) {
      expect(tokens.match(new RegExp(`--tone-${tone}-bg:`, 'g'))?.length, tone).toBe(2);
      expect(tokens.match(new RegExp(`--tone-${tone}-ink:`, 'g'))?.length, tone).toBe(2);
      expect(css).toContain(`.pill.tone-${tone} {`);
    }
  });

  it('StatusPill draws the tone, not the status hex', () => {
    const pill = read('apps', 'web', 'src', 'components', 'StatusPill.tsx');
    expect(pill).toContain('tone-${statusTone(status.name, status.group)}');
    expect(pill).not.toMatch(/style=\{pillStyle\(status\.color\)\}/);
  });
});
