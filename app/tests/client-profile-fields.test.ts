// The client's page shows every field its Edit form has (Elise, 2026-12-16).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const page = readFileSync(join(__dirname, '..', 'apps/web/src/pages/ClientsPage.tsx'), 'utf8').replace(/\r\n/g, '\n');

describe('the client profile', () => {
  it('draws a row for every field of the Edit form', () => {
    const draft = /type Draft = (.+);\n/.exec(page)?.[1] ?? '';
    const keys = [...draft.matchAll(/'(\w+)'/g), ...draft.matchAll(/(\w+): boolean/g)].map((m) => m[1]!);
    expect(keys.length).toBeGreaterThanOrEqual(16);
    const rows = /const rows: \[string, ReactNode\]\[\] = \[\n([\s\S]*?)\n {2}\];/.exec(page)?.[1] ?? '';
    expect(keys.filter((k) => !new RegExp(`c\\.${k}\\b`).test(rows))).toEqual([]);
  });
});
