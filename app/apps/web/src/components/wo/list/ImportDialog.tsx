import { useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ImportResult, WoFieldDescriptor } from '../../../api/client';
import { ApiRequestError, importWorkOrders } from '../../../api/client';
import { parseCsv, readFileText } from '../../../lib/csv';
import { autoMapImportHeaders } from '@theone/shared';
import { Icon } from '../../Icon';

interface ImportDialogProps {
  fields: WoFieldDescriptor[];
  onClose: () => void;
}

/** Field keys the import understands that are not in the catalogue as such —
    the two that are matched BY NAME rather than written as a value. */
const EXTRA_TARGETS: WoFieldDescriptor[] = [
  { key: 'wo_number', label: 'WO # (match key)', type: 'text', group: 'Work order', sortable: false },
  { key: 'status', label: 'Status (by name)', type: 'text', group: 'Status', sortable: false },
  { key: 'home_list', label: 'Home list (by name)', type: 'text', group: 'Routing', sortable: false },
];

/** Columns an import can actually write. Everything else in the catalogue is
    derived (`age_days`) or maintained by the app (`created_at`). */
const WRITABLE = new Set([
  'ext_name',
  'title',
  'description',
  'client',
  'city',
  'state',
  'trade',
  'billing_entity',
  'nte',
  'priority',
  'date_received',
]);

/** The most the import route accepts (its bodyLimit in routes/workOrders.ts). */
const IMPORT_MAX_BYTES = Math.floor(4.4 * 1024 * 1024);

/** The rows an import refusal names (W4-4): the API refuses the WHOLE file
    with 403 IMPORT_SCOPE (work orders outside the actor's scope) or
    IMPORT_STATUS_PERMISSION (status / home-list cells the actor may not set)
    and lists them in `details.wo_numbers` — a WO number, or `row N` for a row
    that would be created. Any other failure names no rows. Pure; never
    throws on a payload it does not recognise. */
export function importRefusalRows(e: unknown): string[] {
  if (!(e instanceof ApiRequestError)) return [];
  const d = e.details as { code?: unknown; wo_numbers?: unknown } | null;
  if (!d || typeof d !== 'object') return [];
  if (d.code !== 'IMPORT_SCOPE' && d.code !== 'IMPORT_STATUS_PERMISSION') return [];
  return Array.isArray(d.wo_numbers) ? d.wo_numbers.filter((x): x is string => typeof x === 'string') : [];
}

/**
 * Import work orders from a CSV.
 *
 * Three steps, in the order the questions actually arise: pick the file, say
 * what its columns mean, then look at what the import WOULD do before it does
 * it. The dry run is not optional — a spreadsheet from a client is exactly the
 * kind of input whose damage you want to read before it lands.
 */
/** How many lines an error list shows before "Show all". */
const ERRORS_SHOWN = 20;

/** An import's error lines: the first 20, then **Show all** (Elise,
    2026-11-30: "so I can see what else is wrong"), and **Copy all** to paste
    the whole list into a sheet or a message. */
function ImportErrorList({
  lines,
  label,
}: {
  lines: { key: string; lead: string; text: string }[];
  label?: string;
}) {
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const shown = all ? lines : lines.slice(0, ERRORS_SHOWN);
  const copy = () => {
    const text = lines.map((l) => `${l.lead}${l.text}`).join('\n');
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <>
      <ul className="import-errors" aria-label={label}>
        {shown.map((l) => (
          <li key={l.key}>
            {l.lead && <strong>{l.lead}</strong>}
            {l.text}
          </li>
        ))}
        {!all && lines.length > ERRORS_SHOWN && <li>…and {lines.length - ERRORS_SHOWN} more.</li>}
      </ul>
      <div className="import-errors-tools">
        {lines.length > ERRORS_SHOWN && (
          <button type="button" className="btn-sm is-ghost" onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer' : `Show all ${lines.length.toLocaleString()}`}
          </button>
        )}
        <button type="button" className="btn-sm is-ghost" onClick={copy}>
          {copied ? 'Copied' : 'Copy all'}
        </button>
      </div>
    </>
  );
}

export function ImportDialog({ fields, onClose }: ImportDialogProps) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);

  const [fileName, setFileName] = useState<string | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Record<number, string>>({});
  const [mode, setMode] = useState<'upsert' | 'create'>('upsert');
  // 2026-11-30 · make a SharePoint folder for each new work order (offered
  // only while SharePoint files new work orders; the preview says so).
  const [spFolders, setSpFolders] = useState(true);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  /** The failure on screen: the sentence and, for a refusal that names rows
      (IMPORT_SCOPE / IMPORT_STATUS_PERMISSION), the WO numbers it named. */
  const [error, setError] = useState<{ message: string; rows: string[] } | null>(null);

  const targets = useMemo(() => {
    const writable = fields.filter((f) => WRITABLE.has(f.key) || f.custom);
    return [...EXTRA_TARGETS, ...writable];
  }, [fields]);

  /** Guess the mapping from the header text. Most exports name their columns
      recognisably, so the common case is a mapping the user only checks.
      2026-11-30: a ClickUp export maps itself — "21. Comp (drop down)" is
      Comp, Task Custom ID the WO #, Task Name the Client WO # (shared
      woImport.ts). */
  const autoMap = (hdrs: string[]): Record<number, string> => autoMapImportHeaders(hdrs, targets);

  const onFile = async (file: File) => {
    setError(null);
    setPreview(null);
    try {
      const parsed = parseCsv(await readFileText(file));
      if (parsed.headers.length === 0) {
        setError({ message: 'That file has no header row.', rows: [] });
        return;
      }
      setFileName(file.name);
      setHeaders(parsed.headers);
      setRows(parsed.rows);
      setMapping(autoMap(parsed.headers));
    } catch (e) {
      setError({ message: e instanceof Error ? e.message : 'Could not read that file.', rows: [] });
    }
  };

  const buildRows = (): Record<string, string | null>[] =>
    rows.map((r) => {
      const obj: Record<string, string | null> = {};
      for (const [idx, key] of Object.entries(mapping)) {
        if (!key) continue;
        obj[key] = r[Number(idx)] ?? '';
      }
      return obj;
    });

  const run = useMutation({
    mutationFn: (dry: boolean) => {
      const body = { rows: buildRows(), mode, dry_run: dry, sharepoint_folders: spFolders };
      // The server takes 4.4 MB at most (Vercel's own cap is 4.5 MB): say so
      // in plain words instead of sending it and getting "Request body is too large".
      const bytes = new Blob([JSON.stringify(body)]).size;
      if (bytes > IMPORT_MAX_BYTES) {
        const mb = (bytes / 1024 / 1024).toFixed(1);
        return Promise.reject(new Error(
          `This file is too large to import in one go (${mb} MB of mapped data, the limit is 4.4 MB). ` +
          'Set columns you do not need to "Ignore this column", or split the file into smaller files.',
        ));
      }
      return importWorkOrders(body);
    },
    onError: (e: Error) => setError({ message: e.message || 'The import failed', rows: importRefusalRows(e) }),
  });

  const runDry = () => {
    setError(null);
    run.mutate(true, { onSuccess: (res) => setPreview(res) });
  };

  const commit = () => {
    setError(null);
    run.mutate(false, {
      onSuccess: (res) => {
        setPreview(res);
        qc.invalidateQueries({ queryKey: ['work-orders'] });
        qc.invalidateQueries({ queryKey: ['kpis'] });
      },
    });
  };

  const mapped = Object.values(mapping).filter(Boolean).length;
  const committed = preview !== null && !preview.dry_run;

  return (
    <div className="modal-scrim" onClick={onClose} role="presentation">
      <div
        className="modal is-wide"
        role="dialog"
        aria-modal="true"
        aria-label="Import work orders"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>Import work orders</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="modal-body">
          {/* 1 · the file */}
          <section className="import-step">
            <h3>
              <span className="step-n">1</span> Choose a CSV
            </h3>
            <div className="import-file">
              <button type="button" className="btn-sm" onClick={() => fileRef.current?.click()}>
                <Icon name="upload" size={14} />
                {fileName ? 'Choose a different file' : 'Choose file'}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".csv,text/csv"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void onFile(f);
                  e.target.value = '';
                }}
              />
              {fileName && (
                <span className="import-filename">
                  {fileName} — {rows.length.toLocaleString()} row{rows.length === 1 ? '' : 's'},{' '}
                  {headers.length} column{headers.length === 1 ? '' : 's'}
                </span>
              )}
            </div>
          </section>

          {/* 2 · the mapping */}
          {headers.length > 0 && (
            <section className="import-step">
              <h3>
                <span className="step-n">2</span> Match the columns
              </h3>
              <p className="import-hint">
                A row with a WO&nbsp;# that already exists updates that work order; anything else
                creates a new one. Unmatched columns are ignored. A ClickUp export is read
                as it is: its statuses, dates, people lists and dropdown spellings are
                translated, and &quot;-&quot; counts as empty.
              </p>
              <div className="map-grid">
                {headers.map((h, i) => (
                  <div className="map-row" key={`${h}-${i}`}>
                    <span className="map-src ellipsis" title={h}>
                      {h || <em>(unnamed)</em>}
                    </span>
                    <span className="map-arrow" aria-hidden="true">
                      <Icon name="arrow-r" size={12} />
                    </span>
                    <select
                      value={mapping[i] ?? ''}
                      onChange={(e) => setMapping({ ...mapping, [i]: e.target.value })}
                      aria-label={`Map column ${h}`}
                    >
                      <option value="">Ignore this column</option>
                      {targets.map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                    <span className="map-sample ellipsis" title={rows[0]?.[i] ?? ''}>
                      {rows[0]?.[i] ?? ''}
                    </span>
                  </div>
                ))}
              </div>

              <div className="import-mode">
                <label className="check-row">
                  <input
                    type="radio"
                    name="import-mode"
                    checked={mode === 'upsert'}
                    onChange={() => setMode('upsert')}
                  />
                  <span>
                    Create and update
                    <small>Existing WO&nbsp;#s are updated in place.</small>
                  </span>
                </label>
                <label className="check-row">
                  <input
                    type="radio"
                    name="import-mode"
                    checked={mode === 'create'}
                    onChange={() => setMode('create')}
                  />
                  <span>
                    Only create
                    <small>Rows matching an existing WO&nbsp;# are skipped.</small>
                  </span>
                </label>
              </div>
            </section>
          )}

          {/* 3 · the dry run */}
          {preview && (
            <section className="import-step">
              <h3>
                <span className="step-n">3</span>{' '}
                {committed ? 'Imported' : 'What this import will do'}
              </h3>
              <div className="import-tally">
                <span className="tally is-ok">{preview.created} to create</span>
                <span className="tally is-ok">{preview.updated} to update</span>
                {preview.skipped > 0 && <span className="tally">{preview.skipped} skipped</span>}
                {preview.errored > 0 && (
                  <span className="tally is-err">{preview.errored} with errors</span>
                )}
              </div>
              {preview.errored > 0 && (
                <ImportErrorList
                  lines={preview.rows
                    .filter((r) => r.action === 'error')
                    .map((r) => ({
                      key: String(r.row),
                      lead: `Row ${r.row}`,
                      text: `${r.wo_number ? ` (${r.wo_number})` : ''} — ${r.message}`,
                    }))}
                />
              )}
              {!committed && preview.errored > 0 && (
                <p className="import-hint">
                  Rows with errors are left out; the rest still import.
                </p>
              )}
              {preview.sharepoint_folders_offered && preview.created > 0 && (
                <label className="check-row import-sp">
                  <input
                    type="checkbox"
                    checked={spFolders}
                    disabled={committed || run.isPending}
                    onChange={(e) => setSpFolders(e.target.checked)}
                  />
                  <span>
                    Create SharePoint folders
                    <small>
                      {spFolders
                        ? `Each of the ${preview.created.toLocaleString()} new work order(s) gets its folder in SharePoint.`
                        : 'No folder is made for these work orders. “Create folder now” on a work order still makes one.'}
                    </small>
                  </span>
                </label>
              )}
            </section>
          )}

          {error && <p className="modal-error">{error.message}</p>}
          {/* A refusal that names rows (outside your scope, or a status you
              may not set) lists them, so the file can be fixed rather than
              guessed at. Same cap and tail as the row errors above. */}
          {error && error.rows.length > 0 && (
            <ImportErrorList
              label="The rows the import refused"
              lines={error.rows.map((n, i) => ({ key: `${i}:${n}`, lead: '', text: n }))}
            />
          )}
        </div>

        <div className="modal-foot">
          <button type="button" className="btn-sm is-ghost" onClick={onClose}>
            {committed ? 'Done' : 'Cancel'}
          </button>
          {!committed && (
            <>
              <button
                type="button"
                className="btn-sm is-ghost"
                onClick={runDry}
                disabled={mapped === 0 || rows.length === 0 || run.isPending}
              >
                {run.isPending ? 'Checking…' : 'Preview'}
              </button>
              <button
                type="button"
                className="btn-sm"
                onClick={commit}
                // Nothing is written until a dry run has been read: the button
                // stays off until the preview is on screen.
                disabled={!preview || run.isPending}
                title={preview ? undefined : 'Run a preview first'}
              >
                {run.isPending
                  ? 'Importing…'
                  : `Import ${(preview ? preview.created + preview.updated : 0).toLocaleString()} row(s)`}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
