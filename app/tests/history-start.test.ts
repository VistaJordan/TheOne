// 0173 · the fresh start: history and notifications from before it stay on
// file and off the screens. Source-text pins (the suite opens no database).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAuditWhere } from '../apps/api/src/services/auditLog';
import { HISTORY_START_SQL } from '../apps/api/src/lib/historyStart';

const api = (p: string) => readFileSync(join(__dirname, '../apps/api/src', p), 'utf8');

describe('fresh start (0173)', () => {
  it('reads the cut-off from app_meta and shows everything without one', () => {
    expect(HISTORY_START_SQL).toContain("key = 'history_start'");
    expect(HISTORY_START_SQL).toContain("'-infinity'");
  });

  it('the migration deletes nothing', () => {
    const sql = readFileSync(join(__dirname, '../packages/db/migrations/0173_history_start.sql'), 'utf8')
      .replace(/--.*$/gm, '');
    expect(sql).not.toMatch(/\b(DELETE|TRUNCATE|DROP)\b/i);
    expect(sql).toMatch(/'history_start'/);
  });

  it('Admin › Audit is cut unless a super admin asks for everything', () => {
    expect(buildAuditWhere({}, []).sql).toContain(HISTORY_START_SQL);
    expect(buildAuditWhere({ all_history: true }, []).sql).not.toContain('history_start');
    expect(api('routes/admin.ts')).toMatch(/all_history: Boolean\(all_history\) && permissionSubject\(req\)\.isSuperAdmin/);
  });

  it('every screen that shows history or notices asks the cut-off', () => {
    for (const f of [
      'services/activity.ts',
      'services/feed.ts',
      'services/woFieldValues.ts',
      'services/portfolio.ts',
      'services/portfolioExtras.ts',
      'services/vendors.ts',
      'services/notices.ts',
      'services/obligations.ts',
    ]) {
      expect(api(f), f).toContain('created_at >= ${HISTORY_START_SQL}');
    }
    // both halves of the inbox
    expect(api('services/notices.ts').match(/n\.created_at >= \$\{HISTORY_START_SQL\}/g)?.length).toBeGreaterThanOrEqual(3);
  });
});
