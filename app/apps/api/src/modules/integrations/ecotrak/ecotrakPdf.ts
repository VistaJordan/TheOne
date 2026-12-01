/* The work-order sheet the old Ecotrak → ClickUp automation attached to every
 * task (C:\Ecotrak-Automation, lib/pdf.js), ported: Ecotrak's work-order page
 * as a PDF — header and status, the detail rows, the problem description, then
 * the photos. pdf-lib only (no browser), standard fonts.
 *
 * Pure but for pdf-lib: no database, no network.
 */

import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import type { EcotrakWorkOrder } from './client.js';

const PAGE_W = 612; // US Letter
const PAGE_H = 792;
const MARGIN = 40;
const CONTENT_W = PAGE_W - MARGIN * 2;
const COL_W = CONTENT_W / 2 - 10;

const INK = rgb(0.13, 0.15, 0.17);
const GRAY = rgb(0.42, 0.45, 0.48);
const LIGHT = rgb(0.85, 0.87, 0.89);
const PILL_BG = rgb(0.93, 0.95, 0.96);

// Helvetica is WinAnsi-only and pdf-lib THROWS on a character it cannot
// encode (emoji, odd unicode): fancy punctuation becomes ASCII, printable
// ASCII and Latin-1 stay, the rest is dropped.
const CHAR_MAP: Record<string, string> = {
  '\u2018': "'", '\u2019': "'", '\u201a': "'", '\u201b': "'",
  '\u201c': '"', '\u201d': '"', '\u201e': '"',
  '\u2013': '-', '\u2014': '-', '\u2212': '-',
  '\u2026': '...', '\u2022': '*', '\u00a0': ' ', '\u2122': '(TM)',
};

export function sanitizeWinAnsi(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value).replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
  let out = '';
  for (const raw of s) {
    const ch = CHAR_MAP[raw] ?? raw;
    for (const c of ch) {
      const code = c.codePointAt(0) ?? 0;
      if (c === '\n' || (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) out += c;
    }
  }
  return out;
}

/** pdf-lib has no word wrap: measure with the font and break by hand. */
export function wrapText(text: unknown, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of sanitizeWinAnsi(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      let rest = word; // a word longer than the column is cut
      while (font.widthOfTextAtSize(rest, size) > maxWidth) {
        let i = 1;
        while (i < rest.length && font.widthOfTextAtSize(rest.slice(0, i + 1), size) <= maxWidth) i++;
        lines.push(rest.slice(0, i));
        rest = rest.slice(i);
      }
      line = rest;
    }
    lines.push(line);
  }
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** What a file really is, by its first bytes — never by its name or header. */
export function sniffFileType(bytes: Uint8Array | null | undefined): 'jpg' | 'png' | 'pdf' | null {
  if (!bytes || bytes.length < 8) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return 'pdf';
  return null;
}

function fmtMoney(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? `$${n.toFixed(2)}` : String(v);
}

function fmtDate(s: string | null | undefined): string | null {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? String(s) : `${d.toISOString().replace('T', ' ').slice(0, 16)} UTC`;
}

export interface WoPdfImage {
  bytes: Uint8Array;
  caption?: string;
}

/**
 * Build the sheet. Never throws on a picture it cannot embed: that one is
 * skipped and counted in the "more documents in Ecotrak" line.
 */
export async function buildEcotrakWoPdf(
  wo: EcotrakWorkOrder,
  images: WoPdfImage[] = [],
  opts: { otherDocCount?: number; now?: Date } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  let page = doc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN;
  const ensure = (needed: number) => {
    if (y - needed < MARGIN + 20) {
      page = doc.addPage([PAGE_W, PAGE_H]);
      y = PAGE_H - MARGIN;
    }
  };
  const draw = (str: unknown, x: number, size: number, font: PDFFont, color = INK) =>
    page.drawText(sanitizeWinAnsi(str), { x, y, size, font, color });
  const rule = () => {
    ensure(14);
    page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 0.7, color: LIGHT });
    y -= 14;
  };

  // Header: "WO ID #<id>" and the status, as on Ecotrak's page.
  const loc = wo.location ?? {};
  const asset = wo.asset ?? {};
  y -= 18;
  draw(`WO ID #${wo.id ?? '?'}`, MARGIN, 18, bold);
  const status = sanitizeWinAnsi(wo.status ?? '');
  if (status) {
    const sw = bold.widthOfTextAtSize(status, 10);
    const pillX = PAGE_W - MARGIN - sw - 16;
    page.drawRectangle({ x: pillX, y: y - 5, width: sw + 16, height: 20, color: PILL_BG, borderColor: LIGHT, borderWidth: 0.7 });
    page.drawText(status, { x: pillX + 8, y: y + 1, size: 10, font: bold, color: INK });
  }
  y -= 14;
  rule();

  // The detail rows, two columns, label over value.
  const assetLabel = [asset.name, asset.model_number ? `(${asset.model_number})` : null].filter(Boolean).join(' ');
  const rows: Array<[string, unknown]> = [
    ['Work Order ID', wo.id],
    ['WO Status', wo.status],
    ['Customer', wo.customer?.customer_name],
    ['Location', loc.name],
    ['Store Number', loc.store_number],
    ['Asset', assetLabel],
    ['Service Provider WO ID', wo.work_order_id],
    ['Category', wo.category_type],
    ['Priority', wo.priority_type],
    ['Trade', wo.trade],
    ['NTE', fmtMoney(wo.raised_not_to_exceed ?? wo.not_to_exceed)],
    ['PO #', wo.purchase_order],
    ['Requested By', wo.requested_by],
    ['Current ETA', fmtDate(wo.current_eta)],
    ['Created', fmtDate(wo.date_created)],
    ['Invoice', wo.invoice?.id ? `#${wo.invoice.id} (${wo.invoice.status ?? '?'})` : null],
  ];
  const drawCell = (label: string, value: unknown, x: number): number => {
    draw(label.toUpperCase(), x, 8, bold, GRAY);
    const lines = wrapText(value === null || value === undefined || value === '' ? '-' : String(value), helv, 10.5, COL_W);
    lines.forEach((ln, i) => page.drawText(ln, { x, y: y - 13 - i * 13, size: 10.5, font: helv, color: INK }));
    return 13 + lines.length * 13;
  };
  for (let i = 0; i < rows.length; i += 2) {
    ensure(44);
    const hLeft = drawCell(rows[i][0], rows[i][1], MARGIN);
    const hRight = rows[i + 1] ? drawCell(rows[i + 1][0], rows[i + 1][1], MARGIN + CONTENT_W / 2 + 10) : 0;
    y -= Math.max(hLeft, hRight) + 8;
  }

  const cityStateZip = [loc.city, [loc.state, loc.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const fullAddress = [loc.address1, loc.address2, cityStateZip].filter(Boolean).join(', ');
  if (fullAddress) {
    ensure(44);
    y -= drawCell('Address', fullAddress, MARGIN) + 8;
  }

  // The problem.
  rule();
  ensure(40);
  draw('Problem Description', MARGIN, 11.5, bold);
  y -= 15;
  const meta = [wo.problem_type ? `Type: ${wo.problem_type}` : null, wo.asset_type_name ? `Asset Type: ${wo.asset_type_name}` : null]
    .filter(Boolean)
    .join('   -   ');
  if (meta) {
    draw(meta, MARGIN, 9.5, helv, GRAY);
    y -= 14;
  }
  for (const ln of wrapText(wo.description || '-', helv, 10.5, CONTENT_W)) {
    ensure(14);
    draw(ln, MARGIN, 10.5, helv);
    y -= 13;
  }
  y -= 4;

  // The photos.
  let failedEmbeds = 0;
  if (images.length > 0) {
    rule();
    ensure(24);
    draw(`Photos (${images.length})`, MARGIN, 11.5, bold);
    y -= 8;
    for (let i = 0; i < images.length; i++) {
      const img = images[i];
      let embedded;
      try {
        const type = sniffFileType(img.bytes);
        if (type !== 'jpg' && type !== 'png') throw new Error('unsupported format');
        // A fresh copy: pdf-lib's JPEG embedder reads the underlying buffer.
        const copy = new Uint8Array(img.bytes);
        embedded = type === 'jpg' ? await doc.embedJpg(copy) : await doc.embedPng(copy);
      } catch {
        failedEmbeds++;
        continue;
      }
      const scale = Math.min(1, CONTENT_W / embedded.width, 300 / embedded.height);
      const w = embedded.width * scale;
      const h = embedded.height * scale;
      ensure(h + 30);
      y -= h + 8;
      page.drawImage(embedded, { x: MARGIN, y, width: w, height: h });
      page.drawText(sanitizeWinAnsi(img.caption || `Photo ${i + 1}`), { x: MARGIN, y: y - 12, size: 9, font: helv, color: GRAY });
      y -= 22;
    }
  }
  const notEmbedded = (opts.otherDocCount ?? 0) + failedEmbeds;
  if (notEmbedded > 0) {
    ensure(16);
    draw(`+ ${notEmbedded} more document(s) in Ecotrak (not shown here)`, MARGIN, 9.5, helv, GRAY);
    y -= 14;
  }

  const pages = doc.getPages();
  const stamp = `From Ecotrak, filed by OBI  -  ${(opts.now ?? new Date()).toISOString().replace('T', ' ').slice(0, 16)} UTC`;
  pages.forEach((p, i) => {
    p.drawText(stamp, { x: MARGIN, y: 24, size: 8, font: helv, color: GRAY });
    const pn = `Page ${i + 1} of ${pages.length}`;
    p.drawText(pn, { x: PAGE_W - MARGIN - helv.widthOfTextAtSize(pn, 8), y: 24, size: 8, font: helv, color: GRAY });
  });

  return doc.save();
}
