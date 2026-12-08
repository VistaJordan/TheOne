// 0220 (Elise, 2026-12-08): "Date received" is the day of Date-Time Received,
// kept by the database, so the two cannot part. Source pins — no database.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const migration = read('../packages/db/migrations/0220_received_day_follows_field.sql');

describe('0220 · Date received follows Date-Time Received', () => {
  it('a trigger on task sets the column from the field, in Eastern time', () => {
    expect(migration).toMatch(/CREATE TRIGGER task_received_day\s+BEFORE INSERT OR UPDATE OF fields, date_received ON task/);
    expect(migration).toContain("NEW.fields->>'Date-Time Received'");
    expect(migration).toContain("AT TIME ZONE 'America/New_York'");
    // A cleared field clears its day; a field never filled leaves Ecotrak's.
    expect(migration).toContain('NEW.date_received := NULL');
    expect(migration).toMatch(/EXCEPTION WHEN others THEN\s+RETURN NULL/);
  });

  it('fills only the live work orders received on 30 November 2026', () => {
    const fill = migration.slice(migration.lastIndexOf('UPDATE task'));
    expect(fill).toContain('deleted_at IS NULL');
    expect(fill).toContain("= DATE '2026-11-30'");
  });

  it('a bulk edit of the day writes the field, and is gated as the field', () => {
    const route = read('../apps/api/src/routes/workOrders.ts');
    expect(route).toContain('const patch = receivedDayAsField(asSent);');
    const at = route.indexOf("app.post('/work-orders/bulk'");
    const body = route.slice(at, route.indexOf('bulkUpdate(', at));
    expect(body.indexOf('receivedDayAsField')).toBeLessThan(body.indexOf('patchKeys(patch)'));
  });

  it("the Ecotrak refresh logs its day only while the field is empty", () => {
    const ingest = read('../apps/api/src/modules/integrations/ecotrak/ingest.ts');
    expect(ingest).toMatch(/if \(bagBlank\(\{ \.\.\.\(before\.fields \?\? \{\}\), \.\.\.patch \}\['Date-Time Received'\]\)\) \{\s+col\('date_received'/);
  });
});
