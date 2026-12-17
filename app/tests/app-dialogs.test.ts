import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { askConfirm, askText, closeDialog, currentDialog } from '../apps/web/src/lib/appDialogs';

const SRC = join(__dirname, '../apps/web/src');

describe('pop-ups are OBI’s own', () => {
  it('no screen opens a browser confirm, prompt or alert', () => {
    const bad = (readdirSync(SRC, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f))
      .filter((f) => /(?<![\w.])(?:(?:window|globalThis)\.)?(?:confirm|prompt|alert)\(/.test(readFileSync(join(SRC, f), 'utf8')));
    expect(bad).toEqual([]);
  });

  it('the host is mounted for every route', () => {
    expect(readFileSync(join(SRC, 'App.tsx'), 'utf8')).toContain('<AppDialogs />');
  });

  it('shows one at a time, in the order asked', async () => {
    const first = askConfirm({ title: 'One?', confirmLabel: 'Yes' });
    const second = askText({ title: 'Two?', label: 'Why', confirmLabel: 'Save' });
    const a = currentDialog();
    if (a?.kind !== 'confirm') throw new Error('expected the confirm first');
    closeDialog(a.id);
    a.resolve(true);
    const b = currentDialog();
    if (b?.kind !== 'text') throw new Error('expected the text second');
    closeDialog(b.id);
    b.resolve(null);
    expect(await first).toBe(true);
    expect(await second).toBeNull();
    expect(currentDialog()).toBeNull();
  });
});
