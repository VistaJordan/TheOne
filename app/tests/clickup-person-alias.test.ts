// Elise, 2026-12-02: Josh (TL in OBI) is Antonio Cavalli in ClickUp. A person
// whose ClickUp account carries another name and email is matched through
// CLICKUP_PERSON_ALIASES, asked before the email and the name.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLICKUP_PERSON_ALIASES } from '../apps/api/src/lib/clickupValues';

describe('ClickUp person aliases', () => {
  it('sends Josh as Antonio', () => {
    expect(CLICKUP_PERSON_ALIASES['josh@byblosvista.com']).toBe('antonio@byblosvista.com');
    expect(CLICKUP_PERSON_ALIASES['josh@seamlessfm.com']).toBe('antonio@byblosvista.com');
  });

  it('keys and targets are lower-case emails', () => {
    for (const [from, to] of Object.entries(CLICKUP_PERSON_ALIASES)) {
      expect(from).toBe(from.toLowerCase());
      expect(to).toBe(to.toLowerCase());
      expect(from).toMatch(/^[^@\s]+@[^@\s]+$/);
      expect(to).toMatch(/^[^@\s]+@[^@\s]+$/);
    }
  });

  it('peopleMap asks the alias before the email and the name', () => {
    const src = readFileSync(join(__dirname, '../apps/api/src/services/clickup.ts'), 'utf8');
    const body = src.slice(src.indexOf('export async function peopleMap'), src.indexOf('// ── Admin › Integrations'));
    const alias = body.indexOf('(alias ? byEmail.get(alias)');
    const email = body.indexOf('(p.email ? byEmail.get(p.email.toLowerCase())');
    const name = body.indexOf('byPerson.get(personKey(p.display_name))');
    expect(alias).toBeGreaterThan(0);
    expect(alias).toBeLessThan(email);
    expect(email).toBeLessThan(name);
  });
});
