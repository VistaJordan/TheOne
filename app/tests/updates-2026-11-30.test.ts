// Elise, 2026-11-30: pinned work orders, copy the reason, SharePoint folders
// on import, Created by, the quote's totals, the parts-request ClickUp comment.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CLIENT_UNSAFE_CORE_KEYS,
  COMPUTED_WO_COLUMNS,
  changedPopRequests,
  createdByText,
  createdSourceLabel,
  emptyPopRequest,
  formatPopRequests,
  popRequestCommentText,
  popScreenshotFileNames,
  type PopRequest,
} from '@theone/shared';
import { cleanPins, withPin, withoutPin, WO_PINS_MAX } from '../apps/web/src/lib/woPins';

const src = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

function pop(pop: string, shot = ''): PopRequest {
  const r = emptyPopRequest();
  r.values.pop = pop;
  r.values.qty = '2';
  r.values.screenshot = shot;
  return r;
}

describe('pinned work orders', () => {
  it('reads any stored value as a clean list', () => {
    expect(cleanPins(null)).toEqual([]);
    expect(cleanPins([{ wo: 'WO-1', label: 'PH' }, { wo: 'WO-1' }, { nope: 1 }, { wo: ' WO-2 ', label: '' }])).toEqual([
      { wo: 'WO-1', label: 'PH' },
      { wo: 'WO-2', label: null },
    ]);
  });

  it('pinning again keeps the place, a new pin goes last, the cap drops the oldest', () => {
    const a = withPin([], { wo: 'WO-1', label: 'A' });
    const b = withPin(a, { wo: 'WO-2', label: 'B' });
    expect(withPin(b, { wo: 'WO-1', label: 'A2' })).toEqual([{ wo: 'WO-1', label: 'A2' }, { wo: 'WO-2', label: 'B' }]);
    expect(withoutPin(b, 'WO-1')).toEqual([{ wo: 'WO-2', label: 'B' }]);
    let many: ReturnType<typeof cleanPins> = [];
    for (let i = 0; i <= WO_PINS_MAX; i++) many = withPin(many, { wo: `WO-${i}`, label: null });
    expect(many).toHaveLength(WO_PINS_MAX);
    expect(many[0].wo).toBe('WO-1');
  });

  it('the bar is part of the shell and the header has the button', () => {
    expect(src('apps/web/src/components/AppShell.tsx')).toMatch(/<PinnedWoBar \/>/);
    expect(src('apps/web/src/components/wo/WoHeader.tsx')).toMatch(/<PinWoButton woNumber=\{wo\.wo_number\}/);
    // No "Pinned" heading: the bar is the tabs alone.
    expect(src('apps/web/src/components/PinnedWoBar.tsx')).not.toMatch(/wopins-head/);
  });

  it('the list pins a selection from the bulk bar, beside Edit', () => {
    const bar = src('apps/web/src/components/wo/list/BulkBar.tsx');
    expect(bar).toMatch(/<BulkEditMenu[^\n]*\r?\n\s*<BulkPinButton targets=\{pinTargets\} \/>/);
    expect(src('apps/web/src/pages/WorkOrdersPage.tsx')).toMatch(/pinTargets=\{items/);
  });
});

describe('copy the reason', () => {
  it('starts with the app and covers alerts, refusals and the error classes', () => {
    expect(src('apps/web/src/main.tsx')).toMatch(/initCopyReason\(\);/);
    const lib = src('apps/web/src/lib/copyReason.ts');
    for (const sel of ['[role="alert"]', '.msg-lines', '[data-copy-reason]', '[class$="-err"]', '[class$="-error"]']) {
      expect(lib).toContain(`'${sel}'`);
    }
    // Texts and errors only, never a button or a field (Elise, 2026-12-21).
    expect(lib).not.toMatch(/aria-disabled/);
    expect(lib).toMatch(/if \(start\.closest\(CONTROL_SELECTOR\)\) return null;/);
  });
});

describe('Created by', () => {
  it('names a person, or a system actor as automation', () => {
    expect(createdByText({ name: 'Jordan Brown', kind: 'human' })).toBe('Jordan Brown');
    expect(createdByText({ name: 'Ecotrak sync', kind: 'service' })).toBe('Ecotrak sync (automation)');
    expect(createdByText(null)).toBe('Not recorded');
    expect(createdSourceLabel('import')).toBe('CSV import');
    expect(createdSourceLabel('something_new')).toBe('something new');
  });

  it('is a computed list column that never goes to a client', () => {
    expect(COMPUTED_WO_COLUMNS).toContain('created_by');
    expect(CLIENT_UNSAFE_CORE_KEYS).toContain('created_by');
    expect(src('apps/api/src/services/woFields.ts')).toMatch(/key: 'created_by',[^\n]*sql: CREATED_BY_SQL,[^\n]*computed: true/);
    expect(src('apps/api/src/services/workOrders.ts')).toMatch(/created_by: await createdByFor\(r\.id\)/);
  });
});

describe('the quote summary', () => {
  it('says Total additional and nothing about the NTE', () => {
    const q = src('apps/api/src/services/quotes.ts');
    expect(q).toMatch(/'Total additional'/);
    expect(q).not.toMatch(/Within the client NTE/);
    expect(q).not.toMatch(/Over the client NTE by/);
  });
});

describe('SharePoint folders', () => {
  it('the import can say no, and the sweep then leaves those rows alone', () => {
    const bulk = src('apps/api/src/services/woBulk.ts');
    expect(bulk).toMatch(/if \(opts\.sharepoint_folders === false\) await skipWorkOrderFolders\(createdIds/);
    const sp = src('apps/api/src/services/sharepoint.ts');
    expect(sp).toMatch(/'work_order', t\.id::text, t\.wo_number, '', 'skipped'/);
  });

  it('a file is copied for a work order from after the switch, or when added since 0196 (2026-12-03)', () => {
    const sp = src('apps/api/src/services/sharepoint.ts');
    expect(sp).toMatch(/if \(!start \|\| !\(await fileIsCovered\(a\.id, start\)\)\) return;/);
    expect(sp).toMatch(/AND \(t\.created_at >= \$1::timestamptz OR a\.created_at >= \$3::timestamptz\)/);
  });
});

describe('the parts request on ClickUp', () => {
  it('a new request and a changed one are announced; one already there is not', () => {
    const one = formatPopRequests([pop('Home Depot')]);
    expect(changedPopRequests(null, one)).toEqual([expect.objectContaining({ index: 0, isNew: true })]);
    expect(changedPopRequests(one, one)).toEqual([]);
    const two = formatPopRequests([pop('Home Depot'), pop('Lowes')]);
    expect(changedPopRequests(one, two)).toEqual([expect.objectContaining({ index: 1, isNew: true })]);
    const edited = formatPopRequests([pop('Home Depot #2'), pop('Lowes')]);
    expect(changedPopRequests(two, edited)).toEqual([expect.objectContaining({ index: 0, isNew: false })]);
    // Removing one says nothing.
    expect(changedPopRequests(two, one)).toEqual([]);
  });

  it('reads the screenshot names the upload wrote', () => {
    expect(popScreenshotFileNames('fbhnftr · image__41_-removebg-preview.png (on the Drive tab)')).toEqual([
      'image__41_-removebg-preview.png',
    ]);
    expect(popScreenshotFileNames('a.png (on the Drive tab) · b.jpg (on the Drive tab)')).toEqual(['a.png', 'b.jpg']);
    expect(popScreenshotFileNames('typed only')).toEqual([]);
  });

  it('the comment carries the ten lines', () => {
    const text = popRequestCommentText({ woNumber: 'WO-9', index: 0, total: 1, isNew: true, request: pop('Home Depot'), by: 'Elise' });
    expect(text.split('\n')[0]).toBe('Parts requested on WO-9 · POP request (by Elise)');
    expect(text).toMatch(/^1- Part Name: Home Depot$/m);
    expect(text).toMatch(/^3- QTY: 2$/m);
    expect(text).toMatch(/^10- Screenshot reference: —$/m);
  });

  it('is queued after every write and sent by the sync', () => {
    expect(src('apps/api/src/services/automations.ts')).toMatch(/await queuePopRequestComments\(event\);/);
    expect(src('apps/api/src/services/clickup.ts')).toMatch(/sendQueuedComments\(/);
    expect(src('packages/db/migrations/0166_clickup_comment.sql')).toMatch(/CREATE TABLE clickup_comment/);
  });
});
