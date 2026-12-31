/* /work-orders/:woNumber/quote/print — the quote as a DOCUMENT (0048).
 *
 * What the client is sent: the entity's name and what the document is called
 * at the top ("Proposal 1", "Onsite Increase 1": shared quoteDocument.ts), the date, bill-to and ship-to, the incurred work and the
 * included options as line tables with UOM / unit price (marked up — the
 * Markup column is not printed for the client, M27) / tax, the
 * totals and the note to customer (the summary text is not printed —
 * Elise, 2026-11-19; it stays the builder's Text view). Internal
 * things — specs, cost, profit, the NTE meter — are deliberately absent.
 *
 * (Since 2026-11-19 Download PDF saves a file directly — QuotePdfButton,
 * lib/pdfDownload.ts; Print below stays.) "PDF output" was the browser's print dialog: this page carries its own
 * print stylesheet (quote.css, @media print) and the button calls
 * window.print(), which every browser offers to save as PDF. No server-side
 * renderer, no template engine, nothing to keep in step with the builder —
 * the document is the same React tree the builder's numbers come from.
 *
 * 2026-10-28 (Elise) · the document itself is `QuoteDocument`, so the quote
 * builder (and the work order's Quotes tab) draws the same page at its top,
 * live, as the client would see it.
 *
 * 2026-11-17 (Elise approved the design canvas) · an SFM or BKR quote wears
 * its company's design, the same two the sign-off sheet is drawn in: Seamless
 * "the seam" (black band, the cyan-to-blue line, a black Total bar) and BKR's
 * field service ticket (slate strip, numbered sections, a red-ruled totals
 * box). Any other Comp prints as before.
 *
 * 2026-12-27 (Elise) · no signature block and no revision; every option's total
 * reads the same ("Total with Option A"); the work order's approved before
 * pictures follow the document on pages of their own (QuotePictures.tsx). */

import { easternDay } from '@theone/shared';
import { Fragment, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { lineBillsOt, optionDisplayLabel, quoteDayGroups, reportedSentence, salesTaxLabel, scopeRowsForClient, signoffLayoutFor, taxableAmount, type QuoteTaxBasis } from '@theone/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { quoteDocumentName, quoteDocumentTitle, type QuoteSection } from '@theone/shared';
import { getWorkOrder, getWorkOrderQuote, type Quote } from '../api/client';
import type { PrintTemplate } from '@theone/shared';
import { Icon } from '../components/Icon';
import { deriveSite } from '../lib/woDerive';
import { usd } from '../lib/quoteTotals';
import { DocLetterhead, DocTerms, usePrintTemplate } from './DocPrintPages';
import { downloadElementAsPdf, pdfFileName } from '../lib/pdfDownload';
import { loadBeforePictures, picturesMissingText, type BeforePictures } from '../lib/quotePictures';
import { QuotePicturePages, QuotePictures } from '../components/quote/QuotePictures';

export function QuotePrintPage() {
  const { woNumber = '' } = useParams<{ woNumber: string }>();
  const woQuery = useQuery({
    queryKey: ['work-orders', 'detail', woNumber],
    queryFn: () => getWorkOrder(woNumber),
    enabled: woNumber.length > 0,
  });
  const quoteQuery = useQuery({
    queryKey: ['wo-quote', woNumber],
    queryFn: () => getWorkOrderQuote(woNumber),
    enabled: woNumber.length > 0,
  });
  // 0067 · the quote template, when one is set: letterhead, terms, footer.
  const tpl = usePrintTemplate('quote');
  const quote = quoteQuery.data?.quote ?? null;
  const wo = woQuery.data;
  // ?pdf=1 (an older link to the builder's PDF button): download the PDF
  // once the document has drawn (2026-11-19, it opened the print dialog).
  const [params] = useSearchParams();
  const wantsPdf = params.get('pdf') === '1';

  useEffect(() => {
    if (quote) document.title = quoteDocumentName(quote.document, woQuery.data?.ext_name, quote.number);
    return () => {
      document.title = 'OBI';
    };
  }, [quote, woQuery.data]);

  if (quoteQuery.isLoading || woQuery.isLoading) {
    return <div className="qprint qprint-state">Preparing the document…</div>;
  }
  if (!quote) {
    return (
      <div className="qprint qprint-state">
        <b>No quote on {clientWo(wo) ?? woNumber}</b>
        <Link className="btn" to={`/work-orders/${encodeURIComponent(woNumber)}/quote`}>
          Open the builder
        </Link>
      </div>
    );
  }

  const backHref = `/work-orders/${encodeURIComponent(quote.wo_number)}/quote`;

  return (
    <div className="qprint">
      <div className="qprint-bar no-print">
        <Link className="btn" to={backHref}>
          <Icon name="arrow-l" size={14} /> Back to the builder
        </Link>
        <button type="button" className="btn" onClick={() => window.print()}>
          <Icon name="file" size={14} /> Print
        </button>
        <QuotePdfButton quote={quote} wo={wo} tpl={tpl} autoStart={wantsPdf} primary />
      </div>
      <QuoteDocument quote={quote} wo={wo} tpl={tpl} />
      <QuotePictures quote={quote} />
    </div>
  );
}

export type WoDetail = Awaited<ReturnType<typeof getWorkOrder>>;

/** The client's own WO # (the ClickUp task's name), the only work order number
    the document carries; null when they gave none (never our WO-… id). */
function clientWo(wo: WoDetail | undefined): string | null {
  return wo?.ext_name?.trim() || null;
}

/** Download PDF (Elise, 2026-11-19): the client's document saved straight
    to a .pdf file, no print dialog. The document is drawn off screen at
    Letter width in paper colours (`.qdoc-export`), captured, and removed. */
export function QuotePdfButton({
  quote,
  wo,
  tpl,
  autoStart = false,
  primary = false,
  small = false,
  iconOnly = false,
  fileSuffix,
  picturesUntil,
  beforeStart,
}: {
  quote: Quote;
  wo: WoDetail | undefined;
  tpl: PrintTemplate | null;
  autoStart?: boolean;
  primary?: boolean;
  small?: boolean;
  /** The quote bar (Elise, 2026-12-27): the download icon alone. */
  iconOnly?: boolean;
  /** Added to the file name (a history version's date). */
  fileSuffix?: string;
  /** A history version carries the pictures approved by then. */
  picturesUntil?: string;
  /** Runs before the document is drawn (the builder saves what was just
      typed); a thrown error stops the download and is shown. */
  beforeStart?: () => Promise<void>;
}) {
  const [preparing, setPreparing] = useState(false);
  const [busy, setBusy] = useState(autoStart);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pictures, setPictures] = useState<BeforePictures | null>(null);
  const qc = useQueryClient();
  const woId = quote.task_id;
  const docName = quoteDocumentName(quote.document, clientWo(wo), quote.number);
  const holder = useRef<HTMLDivElement>(null);
  // The pictures are read first (made small enough for a page), then drawn.
  useEffect(() => {
    if (!busy || pictures) return;
    let cancelled = false;
    loadBeforePictures(qc, woId, picturesUntil).then(
      (p) => {
        if (!cancelled) setPictures(p);
      },
      () => {
        if (cancelled) return;
        setError('The before pictures could not be read, so the PDF was not made. Try again.');
        setBusy(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [busy, pictures, qc, woId, picturesUntil]);
  useEffect(() => {
    if (!busy || !pictures) return;
    let cancelled = false;
    // Two frames: the portal is in the page and laid out before it is read.
    const raf = requestAnimationFrame(() =>
      requestAnimationFrame(async () => {
        const el = holder.current?.firstElementChild as HTMLElement | null;
        try {
          if (!el) throw new Error('The document did not draw');
          const pages = Array.from(holder.current?.querySelectorAll<HTMLElement>('.qdoc-pics') ?? []);
          await downloadElementAsPdf(el, pdfFileName(docName, fileSuffix), pages);
          if (!cancelled) setNote(picturesMissingText(pictures.failed));
        } catch (e) {
          if (!cancelled) setError(e instanceof Error ? e.message : 'The PDF could not be made');
        } finally {
          if (!cancelled) {
            setBusy(false);
            setPictures(null);
          }
        }
      }),
    );
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [busy, pictures, docName, fileSuffix]);
  const start = async () => {
    setError(null);
    setNote(null);
    if (beforeStart) {
      setPreparing(true);
      try {
        await beforeStart();
      } catch (e) {
        setError(e instanceof Error ? e.message : 'The PDF could not be made');
        return;
      } finally {
        setPreparing(false);
      }
    }
    setBusy(true);
  };
  return (
    <>
      <button
        type="button"
        className={`btn${primary ? ' btn-primary' : ''}${small ? ' btn-sm' : ''}${iconOnly ? ' btn-icon' : ''}${iconOnly && (busy || preparing) ? ' is-busy' : ''}`}
        onClick={() => void start()}
        disabled={busy || preparing}
        aria-label={iconOnly ? (busy || preparing ? 'Making the PDF…' : 'Download PDF') : undefined}
        title={error ?? (iconOnly ? 'Download PDF — the client’s document' : 'Save the client’s document as a PDF file')}
      >
        {iconOnly ? (
          <>
            <span className="spin" aria-hidden="true" />
            <Icon name="download" size={14} className="btn-ic" />
          </>
        ) : (
          <>
            <Icon name="download" size={small ? 12 : 14} />
            {busy || preparing ? 'Making the PDF…' : small ? 'PDF' : 'Download PDF'}
          </>
        )}
      </button>
      {(error ?? note) && <span className="hint" role="alert">{error ?? note}</span>}
      {busy && pictures &&
        createPortal(
          <div className="qdoc-export" ref={holder} aria-hidden="true">
            <QuoteDocument quote={quote} wo={wo} tpl={tpl} />
            <QuotePicturePages pictures={pictures.items} brand={quoteBrandFor(wo?.billing_entity)} />
          </div>,
          document.body,
        )}
    </>
  );
}

/** Which company design the document wears: by Comp, as the sign-off sheet. */
type QuoteBrand = 'sfm' | 'bkr';
function quoteBrandFor(entity: string | null | undefined): QuoteBrand | null {
  const layout = signoffLayoutFor(entity, null);
  return layout === 'sfm' ? 'sfm' : layout ? 'bkr' : null;
}

/** The quote as the client receives it: the printed page, and the preview at
    the top of the builder. Internal figures never appear here. */
export function QuoteDocument({ quote, wo, tpl }: { quote: Quote; wo: WoDetail | undefined; tpl: PrintTemplate | null }) {
  const site = wo ? deriveSite(wo) : null;
  const title = quoteDocumentTitle(quote.document);
  const entity = wo?.billing_entity ?? '';
  const issued = easternDay(quote.sent_at ?? quote.updated_at);
  const incurred = quote.sections.find((s) => s.kind === 'incurred') ?? null;
  // 0076 · rounds: an option the client approved is work already performed;
  // the document offers only the current round's undecided options.
  // 2026-11-16 (Elise, #50) · approved work prints under the work performed
  // as Day 1, Day 2… and the original incurred work as Day 0.
  const approvedWork = quote.sections
    .filter((s) => s.kind === 'option' && s.approved_at !== null)
    .sort((a, b) => a.round - b.round);
  const dayed = approvedWork.length > 0;
  const options = quote.sections.filter(
    (s) => s.kind === 'option' && s.round === quote.current_round && s.include_in_summary && s.approved_at === null,
  );
  // An option approved in an earlier round already prices as incurred; one
  // approved in this round is still priced as the option, so add it here.
  const performedTotal =
    Math.round(
      (quote.totals.incurred_subtotal +
        approvedWork.filter((s) => s.round === quote.current_round).reduce((sum, s) => sum + s.subtotal, 0)) *
        100,
    ) / 100;
  const yoda = quote.totals.total_rule !== 'options_only';
  const sectionTaxPct = yoda && quote.tax_applies !== false ? quote.totals.sales_tax_pct : 0;
  const taxBasis = quote.tax_basis ?? 'all';
  const priced = quote.totals.option_totals.find((o) => o.section_id === quote.totals.priced_section_id) ?? null;
  const offered = quote.totals.option_totals.filter((o) => o.include_in_summary && options.some((s) => s.id === o.section_id));
  // Elise, 2026-12-27 · several options on offer: one total each, all alike.
  const choosing = yoda && offered.length > 1 && offered.some((o) => o.section_id === priced?.section_id);
  const brand = quoteBrandFor(entity);
  const billTo = quote.bill_to?.trim() || wo?.client || '—';
  const shipTo = quote.ship_to?.trim() || [site?.name, ...(site?.addressLines ?? [])].filter(Boolean).join('\n') || '—';
  // BKR numbers its sections (01 Work performed, 02 Proposed work…).
  let sectionNo = 0;
  const nextNo = () => (brand === 'bkr' ? String(++sectionNo).padStart(2, '0') : undefined);

  return (
    <article className={`qdoc${brand ? ` qdoc-b qdoc-b-${brand}` : ''}`}>
      {brand ? (
        <BrandHead brand={brand} title={title} issued={issued} clientWoNumber={clientWo(wo)} billTo={billTo} shipTo={shipTo} subject={wo?.title ?? null} tpl={tpl} />
      ) : (<>
      <header className="qdoc-head">
        <div>
          <div className="qdoc-entity">{tpl?.company_name || entity || 'Seamless FM'}</div>
          <div className="qdoc-kind">{title}</div>
          <DocLetterhead template={tpl} />
        </div>
        <table className="qdoc-meta">
          <tbody>
            <tr><th>Date</th><td>{issued}</td></tr>
            {clientWo(wo) && <tr><th>Work order name</th><td className="mono">{clientWo(wo)}</td></tr>}
            <tr><th>Currency</th><td>{quote.currency}</td></tr>
          </tbody>
        </table>
      </header>

      <section className="qdoc-parties">
        <div>
          <h3>Bill to</h3>
          <p>{quote.bill_to?.trim() || wo?.client || '—'}</p>
        </div>
        <div>
          <h3>Ship to / site</h3>
          <p>
            {quote.ship_to?.trim() ||
              [site?.name, ...(site?.addressLines ?? [])].filter(Boolean).join('\n') ||
              '—'}
          </p>
        </div>
        {wo?.title && (
          <div className="qdoc-wide">
            <h3>Subject</h3>
            <p>{wo.title}</p>
          </div>
        )}
      </section>
      </>)}

      {/* 0229 · "No incurred charges": the heading stays, the line says so. */}
      {incurred && quote.no_incurred_charges && (
        <section className="qdoc-note">
          <h3>{dayed ? 'Work performed — Day 0' : 'Work performed'}</h3>
          <p>No Incurred Charges</p>
        </section>
      )}
      {incurred && !quote.no_incurred_charges && incurred.lines.length > 0 && (
        <LinesBlock num={nextNo()} section={incurred} heading={dayed ? 'Work performed — Day 0' : 'Work performed'} note="Billed with the work order" taxPct={sectionTaxPct} taxBasis={taxBasis} />
      )}
      {incurred && !quote.no_incurred_charges && incurred.lines.length === 0 && (incurred.note_to_customer?.trim() || incurred.specs?.trim()) && (
        <section className="qdoc-note">
          <h3>Work performed</h3>
          {incurred.note_to_customer?.trim() && (
            <p>
              <b className="qdoc-note-label">Note to customer:</b>{incurred.note_to_customer}
            </p>
          )}
          {incurred.specs?.trim() && (
            <p>
              <b>Specs:</b> {incurred.specs}
            </p>
          )}
        </section>
      )}

      {approvedWork.map((s, idx) => (
        <LinesBlock
          key={s.id}
          num={nextNo()}
          section={s}
          heading={`Day ${idx + 1} — ${s.name?.trim() || 'Approved work'}`}
          note="Billed with the work order"
          taxPct={sectionTaxPct} taxBasis={taxBasis}
        />
      ))}

      {/* A lone option is "Proposed work" with no letter and no name (2026-10-22). */}
      {options.map((s) => (
        <LinesBlock
          key={s.id}
          num={nextNo()}
          section={s}
          heading={options.length > 1 ? `${s.label}${s.name ? ` — ${s.name}` : ''}` : 'Proposed work'}
          byDay
          taxPct={sectionTaxPct} taxBasis={taxBasis}
        />
      ))}

      {/* The Yoda rule (0076): each option is priced as the work performed +
          that option, plus sales tax; the Total is the approved option's
          price, or the first offered one's until the client decides. */}
      <section className="qdoc-totals">
        <table>
          <tbody>
            {yoda && performedTotal !== 0 && (
              <tr><th>Work performed</th><td>{usd(performedTotal)}</td></tr>
            )}
            {offered.map((o) => (
              <tr key={o.section_id}>
                <th>{offered.length > 1 ? `${o.label}${o.name ? ` — ${o.name}` : ''}` : optionDisplayLabel(o.label, 1) + ' work'}</th>
                <td>{usd(o.total)}</td>
              </tr>
            ))}
            {!choosing && quote.totals.line_tax > 0 && (
              <tr><th>Tax</th><td>{usd(quote.totals.line_tax)}</td></tr>
            )}
            {!choosing && quote.totals.sales_tax > 0 && (
              <tr><th>{salesTaxLabel(quote.totals.sales_tax_pct, taxBasis)}</th><td>{usd(quote.totals.sales_tax)}</td></tr>
            )}
            {choosing ? (
              offered.map((o) => {
                // Each total holds its own tax, so the tax is said beside it.
                const tax = Math.round((o.grand_total - performedTotal - o.total) * 100) / 100;
                return (
                  <tr className="qdoc-grand" key={`total-${o.section_id}`}>
                    <th>
                      Total with {o.label}
                      {tax > 0 && (
                        <small>
                          includes {quote.totals.line_tax > 0 ? 'tax' : salesTaxLabel(quote.totals.sales_tax_pct, taxBasis).replace(/^S/, 's')} {usd(tax)}
                        </small>
                      )}
                    </th>
                    <td>{usd(o.grand_total)}</td>
                  </tr>
                );
              })
            ) : (
              <tr className="qdoc-grand">
                <th>Total</th>
                <td>{usd(quote.totals.grand_total)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      {/* A quote from before 0146 may still hold a quote-wide note. */}
      {quote.note_to_customer && (
        <section className="qdoc-note">
          <h3>Note to customer</h3>
          <p>{quote.note_to_customer}</p>
        </section>
      )}

      {/* Elise, 2026-11-19: no validity / currency sentence. */}
      {quote.rates.contract && <footer className="qdoc-foot">Priced under {quote.rates.contract.name}.</footer>}
      <DocTerms template={tpl} />
      {brand && <BrandFoot brand={brand} />}
    </article>
  );
}

/** The company's header: the logo and the document's name, then
    who it is for, where, and the details (BKR: in a slate strip). */
function BrandHead({ brand, title, issued, clientWoNumber, billTo, shipTo, subject, tpl }: {
  brand: QuoteBrand; title: string; issued: string; clientWoNumber: string | null;
  billTo: string; shipTo: string; subject: string | null; tpl: PrintTemplate | null;
}) {
  const details = (
    <dl className="qdoc-b-details">
      <div><dt>Date</dt><dd>{issued}</dd></div>
      {clientWoNumber && <div><dt>Work order name</dt><dd className="mono">{clientWoNumber}</dd></div>}
    </dl>
  );
  return (
    <>
      <header className="qdoc-b-band">
        {brand === 'sfm'
          ? <img className="qdoc-b-logo" src="/brand/sheets/sfm-header.png" alt="Seamless Facility Management" />
          : <img className="qdoc-b-logo" src="/brand/sheets/bkr-logo.png" alt="BKR National Facility Services" />}
        <div className="qdoc-b-title">
          <span className="qdoc-b-kind">{title}</span>
        </div>
      </header>
      <div className="qdoc-b-rule" aria-hidden="true"><span /><span /></div>
      <DocLetterhead template={tpl} />
      {brand === 'bkr' && <div className="qdoc-b-strip">{details}</div>}
      <section className="qdoc-b-parties">
        <div>
          <h3>Bill to</h3>
          <p>{billTo}</p>
        </div>
        <div>
          <h3>{brand === 'sfm' ? 'Site' : 'Service address'}</h3>
          <p>{shipTo}</p>
        </div>
        {brand === 'sfm' && details}
        {subject && (
          <div className="qdoc-wide">
            <h3>Subject</h3>
            <p>{subject}</p>
          </div>
        )}
      </section>
    </>
  );
}

function BrandFoot({ brand }: { brand: QuoteBrand }) {
  return brand === 'sfm' ? (
    <footer className="qdoc-b-foot">
      <b>Seamless Facility Management</b>
      <span>+1 (469) 501-1510 · info@seamlessfm.com · 1910 Pacific Ave, Suite 2000 #3299, Dallas, TX 75201</span>
    </footer>
  ) : (
    <footer className="qdoc-b-foot">
      <b>BKR National Facility Services</b>
      <span>www.bkrnational.com</span>
    </footer>
  );
}

/** 2026-11-16 (UAT #27) · each section prints its sales tax in dollars under
    its subtotal: the section's lines × the quote's %. */
function LinesBlock({ section, heading, note, taxPct = 0, taxBasis = 'all', num, byDay = false }: { section: QuoteSection; heading: string; note?: string; taxPct?: number; taxBasis?: QuoteTaxBasis; num?: string; byDay?: boolean }) {
  const salesTax = taxPct > 0 ? Math.round(taxableAmount(section.lines, taxBasis) * taxPct) / 100 : 0;
  const anyTax = section.lines.some((l) => l.tax > 0);
  // M27 (UAT Wave D): the markup is ours, not the client's — the printed
  // quote has no Markup column; the unit price is the marked-up price, so
  // qty × unit price still reads as the amount (before overtime).
  const clientUnit = (l: { rate: number; markup_pct: number }) =>
    Math.round(l.rate * (1 + (l.markup_pct > 0 ? l.markup_pct / 100 : 0)) * 100) / 100;
  const lineRow = (l: QuoteSection['lines'][number]) => (
    <tr key={l.id}>
      <td>
        {l.description}
        {lineBillsOt(l) && <small> (overtime)</small>}
      </td>
      <td className="num">{l.qty}</td>
      <td className="num">{usd(clientUnit(l))}</td>
      {anyTax && <td className="num">{l.tax > 0 ? usd(l.tax) : ''}</td>}
      <td className="num">{usd(l.amount)}</td>
    </tr>
  );
  // 0246 · a multi-day option prints its labor under each day, beside the
  // day's note, then the other lines — as the client text does.
  const groups = byDay ? quoteDayGroups(section.lines, section.day_notes) : null;
  return (
    <section className="qdoc-lines">
      <h3>
        {num && <span className="qdoc-b-num">{num}</span>}
        {heading}
        {note && <small> · {note}</small>}
      </h3>
      {section.narrative_reported && <p className="qdoc-narr">{reportedSentence(section.narrative_reported)}</p>}
      {scopeRowsForClient(section.scope_lines).length > 0 && (
        <div className="qdoc-narr">
          <b className="qdoc-note-label">Required is to:</b>
          <ol className="qdoc-scope">
            {scopeRowsForClient(section.scope_lines).map((s, i) =>
              s === '' ? <li key={i} className="qdoc-scope-gap" aria-hidden="true" /> : <li key={i}>{s}</li>,
            )}
          </ol>
        </div>
      )}
      {/* UAT #25 (2026-11-16) · (0146) the section's note to the customer, then its specs;
          since 2026-12-17 (Elise) between "Required is to" and the priced lines. */}
      {section.note_to_customer?.trim() && (
        <p className="qdoc-narr qdoc-section-note">
          <b className="qdoc-note-label">Note to customer:</b>{section.note_to_customer}
        </p>
      )}
      {section.specs?.trim() && (
        <p className="qdoc-narr qdoc-section-note qdoc-section-specs">
          <b>Specs:</b> {section.specs}
        </p>
      )}
      <table className="qdoc-table">
        <thead>
          <tr>
            <th>Description</th>
            <th className="num">Qty</th>
            <th className="num">Unit price</th>
            {anyTax && <th className="num">Tax</th>}
            <th className="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {groups ? (
            <>
              {groups.days.map((d) => (
                <Fragment key={`day-${d.day}`}>
                  <tr>
                    <td className="qdoc-day" colSpan={anyTax ? 5 : 4}>
                      <b>Day {d.day}</b>{d.note && ` — ${d.note}`}
                    </td>
                  </tr>
                  {d.lines.map(lineRow)}
                </Fragment>
              ))}
              {groups.others.length > 0 && (
                <tr>
                  <td className="qdoc-day" colSpan={anyTax ? 5 : 4}>
                    <b>Other items</b>
                  </td>
                </tr>
              )}
              {groups.others.map(lineRow)}
            </>
          ) : (
            section.lines.map(lineRow)
          )}
        </tbody>
        <tfoot>
          <tr>
            <th colSpan={anyTax ? 4 : 3}>Subtotal</th>
            <td className="num">{usd(section.subtotal)}</td>
          </tr>
          {salesTax > 0 && (
            <tr>
              <th colSpan={anyTax ? 4 : 3}>{salesTaxLabel(taxPct, taxBasis)}</th>
              <td className="num">{usd(salesTax)}</td>
            </tr>
          )}
        </tfoot>
      </table>
    </section>
  );
}
