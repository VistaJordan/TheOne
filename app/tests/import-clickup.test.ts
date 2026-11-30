// The work-order import reads a ClickUp export as it is (2026-11-30):
// headers map themselves, ClickUp's statuses / dates / people lists /
// dropdown spellings are translated. Pure functions in shared woImport.ts.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  autoMapImportHeaders,
  cleanImportCell,
  importHeaderKey,
  importListCell,
  matchImportOption,
  parseImportDate,
  resolveImportStatus,
} from '../packages/shared/src/woImport';
import { importUnknownClientMessage } from '../packages/shared/src/dataQuality';

const targets = [
  { key: 'wo_number', label: 'WO # (match key)' },
  { key: 'status', label: 'Status (by name)' },
  { key: 'ext_name', label: 'Client WO #' },
  { key: 'fields.21. Comp', label: 'Comp' },
  { key: 'fields.22. FM', label: 'FM' },
  { key: 'fields.16. Client NTE 🔴', label: 'Client NTE' },
  { key: 'fields.Assignee', label: 'Assignee' },
  { key: 'fields.Date-Time Received', label: 'Date-Time Received' },
];

describe('headers', () => {
  it('drops the ClickUp number and type label', () => {
    expect(importHeaderKey('21. Comp (drop down)')).toBe('comp');
    expect(importHeaderKey('16. Client NTE 🔴 (currency)')).toBe('clientnte');
    expect(importHeaderKey('Date-Time Received (date)')).toBe('datetimereceived');
  });

  it('maps a ClickUp export without hand work', () => {
    const headers = [
      'Task ID',
      'Task Custom ID',
      'Task Name',
      '21. Comp (drop down)',
      '22. FM (drop down)',
      'Date-Time Received (date)',
      '16. Client NTE 🔴 (currency)',
      'Assignee',
      'Status',
      'Previous Assignees (users)',
    ];
    const m = autoMapImportHeaders(headers, targets);
    expect(m).toEqual({
      1: 'wo_number',
      2: 'ext_name',
      3: 'fields.21. Comp',
      4: 'fields.22. FM',
      5: 'fields.Date-Time Received',
      6: 'fields.16. Client NTE 🔴',
      7: 'fields.Assignee',
      8: 'status',
    });
  });

  it('gives each field to the first column that names it', () => {
    expect(autoMapImportHeaders(['Assignee', 'Assignee'], targets)).toEqual({ 0: 'fields.Assignee' });
  });
});

describe('cells', () => {
  it('empties ClickUp markers and unbrackets people', () => {
    expect(cleanImportCell(' - ')).toBe('');
    expect(cleanImportCell('[]')).toBe('');
    expect(importListCell('[Antonio Cavalli, Fady Curtis]')).toBe('Antonio Cavalli, Fady Curtis');
  });

  it('finds the option whatever the spacing and case', () => {
    expect(matchImportOption('CHEESECAKE FACTORY  ', ['Cheesecake Factory', 'AMC'])).toBe('Cheesecake Factory');
    expect(matchImportOption('7 eleven', ['7-Eleven'])).toBe('7-Eleven');
    expect(matchImportOption('Nobody', ['AMC'])).toBeNull();
  });
});

describe('statuses', () => {
  const ours = ['Open', 'Assessment Sched', 'On Site (Assessment)', 'On Site (Job)', 'Waiting for Approval', 'Approved', 'Done / Incurred'];
  it('reads ClickUp spellings', () => {
    expect(resolveImportStatus('assessment ongoing', ours)).toBe('On Site (Assessment)');
    expect(resolveImportStatus('job ongoing', ours)).toBe('On Site (Job)');
    expect(resolveImportStatus('assessment scheduled', ours)).toBe('Assessment Sched');
    expect(resolveImportStatus('!! waiting for approval', ours)).toBe('Waiting for Approval');
    expect(resolveImportStatus('!! approved', ours)).toBe('Approved');
    expect(resolveImportStatus('open', ours)).toBe('Open');
  });
  it('leaves a status OBI lacks unknown', () => {
    expect(resolveImportStatus('on-hold', ours)).toBeNull();
  });
});

describe('dates', () => {
  it('reads ClickUp long dates into Chicago wall time', () => {
    // 3:56 am Pacific = 5:56 am Chicago.
    expect(parseImportDate('Monday, November 30th 2026, 3:56:58 am -08:00')).toEqual({ date: '2026-11-30', time: '05:56' });
    expect(parseImportDate('Sunday, November 29th 2026, 3:30:00 pm -08:00')).toEqual({ date: '2026-11-29', time: '17:30' });
    expect(parseImportDate('Monday, November 30th 2026')).toEqual({ date: '2026-11-30', time: null });
  });
  it('reads ISO and M/D/YYYY', () => {
    expect(parseImportDate('2026-11-30')).toEqual({ date: '2026-11-30', time: null });
    expect(parseImportDate('2026-11-30T15:56')).toEqual({ date: '2026-11-30', time: '15:56' });
    expect(parseImportDate('11/30/2026 3:56 PM')).toEqual({ date: '2026-11-30', time: '15:56' });
  });
  it('refuses a day the calendar lacks and nonsense', () => {
    expect(parseImportDate('2/30/2026')).toBeNull();
    expect(parseImportDate('soon')).toBeNull();
  });
});

describe('wiring', () => {
  const bulk = readFileSync('apps/api/src/services/woBulk.ts', 'utf8');
  it('the API reads every cell through the shared rules before checking it', () => {
    expect(bulk).toMatch(/normalizeImportRow\(r, defsByKey\)/);
    expect(bulk).toMatch(/resolveImportStatus\(statusName/);
  });
  it('an unknown client fails its own row, not the whole file', () => {
    expect(bulk).toMatch(/rowProblems\[i\] \?\?= importUnknownClientMessage\(cell\)/);
    expect(bulk).not.toMatch(/code: IMPORT_UNKNOWN_CLIENT_CODE/);
    expect(importUnknownClientMessage('Green Thumb Industries')).toContain('"Green Thumb Industries" is not on file');
  });
  it('the dialog guesses its mapping with the shared matcher', () => {
    const dialog = readFileSync('apps/web/src/components/wo/list/ImportDialog.tsx', 'utf8');
    expect(dialog).toMatch(/autoMapImportHeaders\(hdrs, targets\)/);
  });
});
