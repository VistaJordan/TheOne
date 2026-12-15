// The POP Request (Elise, 2026-11-16, UAT #44): how the team asks for parts.
// The work order's `Parts Required` field (rule 11.2.2's list, which Waiting
// for Parts and Please Order Parts need filled) is written in this shape:
//
//   1- Part Name: Home Depot #4512
//   2- Link: https://…
//   3- QTY: 2
//   …
//   10- Screenshot reference: B3.png
//
// It stays ONE long-text field, so the parts gate, ClickUp and every reader
// of the bag see text as before; the Parts tab draws a form over it. Text
// that is not one of the ten lines (a list typed before the form existed) is
// kept as notes after them, never dropped. Pure: no I/O.

import { usPhoneProblem } from './vendors';

export type PopRequestKey =
  | 'pop'
  | 'link'
  | 'qty'
  | 'estimated_total_cost'
  | 'specs'
  | 'delivery_address'
  | 'store_or_tech'
  | 'phone'
  | 'full_address'
  | 'screenshot';

export interface PopRequestLine {
  key: PopRequestKey;
  /** As the team writes it on the numbered line. */
  label: string;
  /** Elise, 2026-11-17: every line but "Specs if Applicable" is required. */
  required: boolean;
}

export const POP_REQUEST_LINES: readonly PopRequestLine[] = [
  // Elise, 2026-12-01: the first line reads Part Name (was POP); text saved
  // as "1- POP: …" still reads back into it (parsePopRequest).
  { key: 'pop', label: 'Part Name', required: true },
  { key: 'link', label: 'Link', required: true },
  { key: 'qty', label: 'QTY', required: true },
  { key: 'estimated_total_cost', label: 'Estimated Total Cost', required: true },
  { key: 'specs', label: 'Specs if Applicable', required: false },
  { key: 'delivery_address', label: 'Delivery Address', required: true },
  { key: 'store_or_tech', label: "Store or Tech's name", required: true },
  { key: 'phone', label: 'Phone Number', required: true },
  { key: 'full_address', label: 'Full Address', required: true },
  { key: 'screenshot', label: 'Screenshot reference', required: true },
];

/** The required lines left blank, in order (labels). Empty = complete. */
export function popRequestMissing(r: PopRequest): string[] {
  return POP_REQUEST_LINES.filter((l) => l.required && r.values[l.key].trim() === '').map((l) => l.label);
}

/** Does this stored text use the POP form (at least one of its numbered
    lines)? A free-text list typed before the form existed does not, and is
    not held to the required lines. */
export function isPopRequestText(text: unknown): boolean {
  if (text === null || text === undefined) return false;
  return parsePopRequests(text).some((r) => POP_REQUEST_LINES.some((l) => r.values[l.key].trim() !== '')) ||
    /^\s*\d{1,2}\s*-\s*(?:POP|Part Name)\s*:/im.test(String(text));
}

/** Elise, 2026-12-04: a request asks for 9 of a part at most. */
export const POP_QTY_MAX = 9;

/** Elise, 2026-11-17: QTY is a whole number, the phone a US number. */
export function popQtyProblem(raw: string): string | null {
  const t = raw.trim();
  if (t === '') return null;
  return /^\d{1,6}$/.test(t) && Number(t) > 0 && Number(t) <= POP_QTY_MAX ? null : `QTY takes a whole number from 1 to ${POP_QTY_MAX}`;
}

/** What the QTY box keeps of a keystroke: one digit, 1 to 9. Null = refuse the
    keystroke (a second digit), so "12" never quietly becomes 1. */
export function popQtyInputValue(raw: string): string | null {
  const t = raw.replace(/\D/g, '').replace(/^0+/, '');
  return t.length <= 1 ? t : null;
}

/** Elise, 2026-11-19: Estimated Total Cost is a number — dollars, up to two
    cents. What the box keeps of a keystroke: digits and one dot, at most seven
    whole digits and two decimals ("$1,250.5" typed → "1250.5"). */
export function popCostInputValue(raw: string): string {
  const clean = raw.replace(/[^\d.]/g, '');
  const dot = clean.indexOf('.');
  const whole = (dot === -1 ? clean : clean.slice(0, dot)).slice(0, 7);
  if (dot === -1) return whole;
  return `${whole}.${clean.slice(dot + 1).replace(/\./g, '').slice(0, 2)}`;
}

export function popCostProblem(raw: string): string | null {
  const t = raw.trim();
  if (t === '') return null;
  return /^\d{1,7}(\.\d{1,2})?$/.test(t) ? null : 'Estimated Total Cost takes a number';
}

/** Each filled line that is not in its shape, as {key, message}. Blanks are
    `popRequestMissing`'s; the screenshot's picture is asked by the caller
    (it needs the work order's files). */
export function popRequestProblems(r: PopRequest): { key: PopRequestKey; message: string }[] {
  const out: { key: PopRequestKey; message: string }[] = [];
  const qty = popQtyProblem(r.values.qty);
  if (qty) out.push({ key: 'qty', message: qty });
  const cost = popCostProblem(r.values.estimated_total_cost);
  if (cost) out.push({ key: 'estimated_total_cost', message: cost });
  if (r.values.phone.trim() !== '') {
    const phone = usPhoneProblem(r.values.phone);
    if (phone) out.push({ key: 'phone', message: phone });
  }
  return out;
}

/** The sentence for a screenshot line with no picture behind it. */
export const POP_SCREENSHOT_NEEDS_PICTURE = 'Attach the screenshot: paste it, drop it, or use Upload screenshot';

/** The sentence for a POP request saved with required lines blank. */
export function popRequestMissingSentence(missing: readonly string[]): string {
  return `The POP request needs: ${missing.join(', ')}`;
}

export type PopRequestValues = Record<PopRequestKey, string>;

export interface PopRequest {
  values: PopRequestValues;
  /** Whatever the text held that is not one of the ten lines. */
  notes: string;
}

export function emptyPopRequest(): PopRequest {
  const values = {} as PopRequestValues;
  for (const l of POP_REQUEST_LINES) values[l.key] = '';
  return { values, notes: '' };
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** "3- QTY: 2", "3) QTY - 2", "QTY: 2" → the line it fills. A label match
    decides; the number alone never does (lines may be renumbered). */
const LINE_RE = /^\s*(?:\d{1,2}\s*[-.)]\s*)?([^:]{1,40}?)\s*:\s?(.*)$/;

/** Reads `Parts Required` text back into the ten lines + notes. */
export function parsePopRequest(text: unknown): PopRequest {
  const out = emptyPopRequest();
  if (text === null || text === undefined) return out;
  const byLabel = new Map(POP_REQUEST_LINES.map((l) => [norm(l.label), l.key]));
  // A few spellings the team uses for the same line.
  byLabel.set('pop', 'pop'); // the line's name until 2026-12-01
  byLabel.set('specs', 'specs');
  byLabel.set('quantity', 'qty');
  byLabel.set('estimatedcost', 'estimated_total_cost');
  byLabel.set('phone', 'phone');
  byLabel.set('screenshot', 'screenshot');
  const notes: string[] = [];
  for (const raw of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    const m = LINE_RE.exec(raw);
    const key = m ? byLabel.get(norm(m[1])) : undefined;
    if (m && key && out.values[key] === '') {
      out.values[key] = m[2].trim();
    } else {
      notes.push(raw);
    }
  }
  out.notes = notes.join('\n').trim();
  return out;
}

/** Elise, 2026-11-19: a work order may need more than one POP request. They
    all live in the same `Parts Required` text, the second and later ones each
    under a line "--- POP request N ---", so the parts gate and ClickUp still
    read one field. Text with no such line is one request, as before. */
const POP_SEPARATOR_RE = /^\s*-{2,}\s*POP request\s*\d+\s*-{2,}\s*$/im;

export function popRequestSeparator(n: number): string {
  return `--- POP request ${n} ---`;
}

/** Every request the text holds, in order; always at least one. */
export function parsePopRequests(text: unknown): PopRequest[] {
  if (text === null || text === undefined) return [emptyPopRequest()];
  const chunks = String(text).replace(/\r\n?/g, '\n').split(new RegExp(POP_SEPARATOR_RE.source, 'gim'));
  const out = chunks.map((c, i) => ({ c, i })).filter(({ c, i }) => i === 0 || c.trim() !== '').map(({ c }) => parsePopRequest(c));
  // A blank first chunk before a separator is not a request of its own.
  if (out.length > 1 && popRequestEmpty(out[0])) out.shift();
  return out.length > 0 ? out : [emptyPopRequest()];
}

/** The text for several requests: empty ones dropped, numbered from 2 on;
    null when none says anything. */
export function formatPopRequests(rs: readonly PopRequest[]): string | null {
  const texts = rs.map(formatPopRequest).filter((t): t is string => t !== null);
  if (texts.length === 0) return null;
  return texts.map((t, i) => (i === 0 ? t : `${popRequestSeparator(i + 1)}\n${t}`)).join('\n\n');
}

/** True when the request says nothing at all. */
export function popRequestEmpty(r: PopRequest): boolean {
  return r.notes.trim() === '' && POP_REQUEST_LINES.every((l) => r.values[l.key].trim() === '');
}

/** The text stored in `Parts Required`: all ten numbered lines (a blank one
    stays, so the list always reads the same), then the notes; null when the
    request is empty, so the parts gate still sees "no parts listed". */
export function formatPopRequest(r: PopRequest): string | null {
  if (popRequestEmpty(r)) return null;
  const lines = POP_REQUEST_LINES.map(
    (l, i) => `${i + 1}- ${l.label}: ${r.values[l.key].replace(/\s*\n\s*/g, ' ').trim()}`.trimEnd(),
  );
  const notes = r.notes.trim();
  return notes ? `${lines.join('\n')}\n\n${notes}` : lines.join('\n');
}

// ── The ClickUp comment (Elise, 2026-11-30) ──────────────────────────────────
// Asking for parts is announced on the work order's ClickUp task: one comment
// per POP request that a save added or changed, with its ten lines and the
// screenshot. These say WHICH requests and WHAT the comment reads; the API
// queues and sends it (services/clickupComments.ts).

export interface ChangedPopRequest {
  /** 0-based place in the field. */
  index: number;
  request: PopRequest;
  /** No request with this text was in the field before (a new one). */
  isNew: boolean;
}

/** The requests a save added or changed. A request whose text was already in
    the field (anywhere) is neither; removing one sends nothing. Pure. */
export function changedPopRequests(before: unknown, after: unknown): ChangedPopRequest[] {
  const textOf = (r: PopRequest) => formatPopRequest(r);
  const prior = parsePopRequests(before).filter((r) => !popRequestEmpty(r));
  const priorTexts = new Set(prior.map(textOf));
  const out: ChangedPopRequest[] = [];
  parsePopRequests(after).forEach((r, index) => {
    if (popRequestEmpty(r)) return;
    if (priorTexts.has(textOf(r))) return;
    // Changed, not new, when a request sat at the same place before.
    out.push({ index, request: r, isNew: index >= prior.length });
  });
  return out;
}

/** The file names the screenshot line names: the upload writes
    "<name> (on the Drive tab)", several joined by " · ". */
export function popScreenshotFileNames(line: string): string[] {
  const out: string[] = [];
  for (const part of line.split(' · ')) {
    const m = /^(.*\S)\s+\(on the Drive tab\)\s*$/.exec(part.trim());
    if (m) out.push(m[1]);
  }
  return out;
}

/** The comment's text: who asked, then the ten lines as on the Parts tab. */
export function popRequestCommentText(opts: {
  /** The client's WO #, which names the ClickUp task (2026-12-15); ours when
      the client gave none. */
  woNumber: string;
  index: number;
  total: number;
  isNew: boolean;
  request: PopRequest;
  by: string | null;
}): string {
  const which = opts.total > 1 ? `POP request ${opts.index + 1}` : 'POP request';
  const head = opts.isNew ? `Parts requested on ${opts.woNumber} · ${which}` : `Parts request updated on ${opts.woNumber} · ${which}`;
  const lines = POP_REQUEST_LINES.map((l, i) => {
    const v = opts.request.values[l.key].replace(/\s*\n\s*/g, ' ').trim();
    return `${i + 1}- ${l.label}: ${v === '' ? '—' : v}`;
  });
  const notes = opts.request.notes.trim();
  return [
    opts.by ? `${head} (by ${opts.by})` : head,
    '',
    ...lines,
    ...(notes ? ['', `Also on this list: ${notes}`] : []),
  ].join('\n');
}
