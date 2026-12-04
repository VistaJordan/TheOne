// 0209 · OBI updates (Elise, 2026-12-04): a popup closed with OK, then kept in
// Notifications › OBI updates.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_UPDATE_BODY_MAX, APP_UPDATE_TITLE_MAX, appUpdateProblem } from '@theone/shared';
import { isLiveWrite } from '../apps/api/src/plugins/liveChange';

const read = (...p: string[]) => readFileSync(resolve(__dirname, '..', ...p), 'utf8');

describe('OBI updates', () => {
  it('needs a title and a text, within their lengths', () => {
    expect(appUpdateProblem({ title: ' ', body: 'x' })).toMatch(/title/);
    expect(appUpdateProblem({ title: 'x', body: '\n' })).toMatch(/what changed/);
    expect(appUpdateProblem({ title: 'x'.repeat(APP_UPDATE_TITLE_MAX + 1), body: 'x' })).toMatch(/at most/);
    expect(appUpdateProblem({ title: 'x', body: 'x'.repeat(APP_UPDATE_BODY_MAX + 1) })).toMatch(/at most/);
    expect(appUpdateProblem({ title: 'x', body: '- y' })).toBeNull();
  });

  it('a new update reaches open screens; an OK does not make them re-read', () => {
    expect(isLiveWrite('POST', '/api/admin/updates', 200)).toBe(true);
    expect(isLiveWrite('POST', '/api/updates/seen', 200)).toBe(false);
  });

  it('only a super admin posts, and viewing as records no OK', () => {
    const routes = read('apps', 'api', 'src', 'routes', 'appUpdates.ts');
    expect(routes.match(/'\/admin\/updates/g)).toHaveLength(4);
    expect(routes.match(/requireSuperAdmin\(req\);/g)).toHaveLength(4);
    expect(routes).toMatch(/if \(!req\.auth\.isImpersonating\) await markAppUpdatesSeen/);
  });

  it('is on every page, and only OK closes it', () => {
    expect(read('apps', 'web', 'src', 'components', 'AppShell.tsx')).toMatch(/<AppUpdatesPopup \/>/);
    expect(read('apps', 'web', 'src', 'components', 'AppUpdates.tsx')).not.toMatch(/useEscape|onKeyDown/);
  });
});
