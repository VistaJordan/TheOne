// A new ClickUp task is created with no assignee; the assignee follows on a
// later run, as a change (Elise, 2026-12-02). A task born assigned does not
// fire ClickUp's "assignee added" automations: it stayed in Incoming WOs, no
// Previous Assignees, no follower step. Tested by hand on 2026-12-02: created
// bare, assigned a minute later, ClickUp moved it to the dispatcher's List in
// under 5 s. Source-text pins; no database, no network.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ASSIGN_AFTER_CREATE_SECONDS } from '../apps/api/src/services/clickup.js';

const svc = readFileSync(join(__dirname, '..', 'apps/api/src/services/clickup.ts'), 'utf8').replace(/\r\n/g, '\n');
const create = svc.slice(svc.indexOf('const refusal = await createRefusal(t, link);'), svc.indexOf('// Persist the id before anything else can fail.'));

describe('the assignee is sent after the create', () => {
  it('waits a minute by default', () => {
    expect(ASSIGN_AFTER_CREATE_SECONDS).toBe(60);
  });

  it('the create body never carries assignees', () => {
    expect(create).not.toMatch(/body\.assignees\s*=/);
    expect(create).toMatch(/w\.target === 'assignees'\) continue;/);
  });

  it('the assignee is not recorded as pushed by the create, so the update pass sends it', () => {
    expect(create).toMatch(/if \(w\.target === 'assignees'\) continue; \/\/ not sent with the create/);
  });

  it('the update pass right after the create holds it back', () => {
    expect(svc).toMatch(/!\(createdNow && w\.target === 'assignees'\)/);
  });

  it('the runner requeues the link for the minute after', () => {
    expect(svc).toMatch(/if \(r\.assignLater\) \{\s*await query\(\s*`UPDATE clickup_link SET dirty = true, next_try_at = now\(\) \+ make_interval\(secs => \$2::int\)/);
  });
});
