// 0171 · The client's email, kept on the work order it created, as a plain
// one-column pdf: who sent it, when, the subject, then the text. A pdf because
// html is not a file type OBI stores (a page someone opens must not run
// anything), and the team reads it the way n8n's screenshot was read.

import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { safeText } from './signoffPdf.js';

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 54;
const SIZE = 10;
const LEAD = 13.5;

/** One line of the body, folded to what the standard font can draw. Keeps
    the line's own spacing out of it: safeText collapses runs of spaces. */
function lineText(s: string): string {
  return safeText(s.replace(/\t/g, '    '));
}

export async function emailToPdf(input: { subject: string; from: string; receivedAt: Date; mailbox: string; text: string }): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const width = PAGE_W - MARGIN * 2;

  let page = doc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN;
  const newPage = () => {
    page = doc.addPage([PAGE_W, PAGE_H]);
    y = PAGE_H - MARGIN;
  };
  const wrap = (s: string, f = font, size = SIZE): string[] => {
    const words = s.split(' ');
    const out: string[] = [];
    let cur = '';
    for (const w of words) {
      const next = cur ? cur + ' ' + w : w;
      if (f.widthOfTextAtSize(next, size) <= width) {
        cur = next;
        continue;
      }
      if (cur) out.push(cur);
      // A word wider than the line (a long link) is cut.
      let rest = w;
      while (f.widthOfTextAtSize(rest, size) > width && rest.length > 1) {
        let n = rest.length;
        while (n > 1 && f.widthOfTextAtSize(rest.slice(0, n), size) > width) n--;
        out.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      cur = rest;
    }
    out.push(cur);
    return out;
  };
  const draw = (s: string, f = font, size = SIZE, color = rgb(0.1, 0.1, 0.1)) => {
    for (const l of wrap(s, f, size)) {
      if (y < MARGIN + LEAD) newPage();
      page.drawText(l, { x: MARGIN, y, size, font: f, color });
      y -= size + 3.5;
    }
  };

  const when = input.receivedAt.toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }) + ' ET';
  draw(lineText(input.subject) || '(no subject)', bold, 13);
  y -= 4;
  draw(`From: ${lineText(input.from)}`, font, 9, rgb(0.35, 0.35, 0.35));
  draw(`To: ${lineText(input.mailbox)}`, font, 9, rgb(0.35, 0.35, 0.35));
  draw(`Received: ${when}`, font, 9, rgb(0.35, 0.35, 0.35));
  y -= 6;
  page.drawLine({ start: { x: MARGIN, y: y + 4 }, end: { x: PAGE_W - MARGIN, y: y + 4 }, thickness: 0.5, color: rgb(0.75, 0.75, 0.75) });
  y -= 8;
  for (const raw of input.text.replace(/\r/g, '').split('\n')) {
    const l = lineText(raw);
    if (!l) {
      y -= LEAD / 2;
      continue;
    }
    draw(l);
  }
  return Buffer.from(await doc.save());
}
