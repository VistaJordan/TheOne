/* The quote's sales tax, at the top of the builder (Elise, 2026-11-16, UAT
   #27). One percentage for the whole quote; every section then shows its tax
   as a dollar amount at its foot (`sectionTax`), and the Money rail keeps the
   totals. Before, the % sat in the Money rail and each line had its own Tax %
   column — the column now shows only on a section whose lines already carry
   one. Only SFM quotes carry tax: the bar is not drawn otherwise. */

import type { ReactNode } from 'react';
import type { QuoteTaxBasis } from '@theone/shared';
import type { SalesTaxLookup } from '../../api/client';
import { TaxRatePicker } from '../../pages/admin/FinanceSetupCards';
import { parsePct } from '../../lib/quoteTotals';
import { Icon } from '../Icon';

interface QuoteTaxBarProps {
  salesTaxPct: string;
  editable: boolean;
  /** The derived rate for this work order, when the lookup has answered. */
  derived?: SalesTaxLookup | null;
  onChange: (v: string) => void;
  /** 0255 · a Submit was tried with the box empty. */
  missing?: boolean;
  /** 2026-12-16 · 'material' = the client's quotes are taxed on Material lines only. */
  basis?: QuoteTaxBasis;
  /** Drawn at the end of the row: the "No incurred charges" tick (0229). */
  extra?: ReactNode;
}

/** A section's sales tax in dollars: its taxed lines' total × the quote's %. */
export function sectionTax(linesTotal: number, pct: number): number {
  if (!Number.isFinite(pct) || pct <= 0 || !Number.isFinite(linesTotal)) return 0;
  return Math.round(linesTotal * pct) / 100;
}

export function QuoteTaxBar({ salesTaxPct, editable, derived, onChange, missing = false, basis = 'all', extra }: QuoteTaxBarProps) {
  const pct = parsePct(salesTaxPct);
  const err = Number.isNaN(pct);
  const unset = salesTaxPct.trim() === '';
  const differs = derived && derived.required && !err && Math.abs(derived.pct - (pct || 0)) > 0.0005;
  return (
    <section className="card qtax-bar" aria-label="Sales tax">
      <div className="qtax-row">
        <label className="qtax-lbl" htmlFor="sales-tax">
          <Icon name="dollar" size={14} />
          Sales tax
          {editable && <><span className="req" aria-hidden="true">*</span><span className="sr">required</span></>}
        </label>
        {editable ? (
          <span className="money-in tax-in">
            <input
              className={`fld${err || missing ? ' is-err' : ''}`}
              id="sales-tax"
              inputMode="decimal"
              aria-label="Sales tax percent"
              aria-invalid={err || missing ? true : undefined}
              value={salesTaxPct}
              onChange={(e) => onChange(e.target.value)}
            />
            <span className="cur" aria-hidden="true">%</span>
          </span>
        ) : (
          <b className="num">{err || unset ? '—' : `${pct || 0}%`}</b>
        )}
        <span className="qtax-note">
          {derived
            ? derived.required
              ? `Derived ${derived.pct}%${derived.zip ? ` · ZIP ${derived.zip}` : ''}`
              : 'No sales tax required for this Comp × FM × Trade'
            : 'Added in dollars under Incurred and each option'}
          {basis === 'material' && ' · On Material lines only (enter equipment as Material)'}
        </span>
        {editable && differs && (
          <button type="button" className="linkbtn" onClick={() => onChange(String(derived.pct))}>
            Use {derived.pct}%
          </button>
        )}
        {editable && (
          <span className="qtax-pick">
            <TaxRatePicker base={100} onPick={(rate) => onChange(String(rate))} />
          </span>
        )}
        {extra}
      </div>
      {missing && (
        <span className="err" role="alert">
          <Icon name="alert" size={12} />
          Set the sales tax before submitting; 0 is accepted
        </span>
      )}
      {err && (
        <span className="err" role="alert">
          <Icon name="alert" size={12} />
          Type the tax as a percentage, e.g. 8.25
        </span>
      )}
    </section>
  );
}

/** 0229 (Elise, 2026-12-09) · "No incurred charges", beside the sales tax.
    Ticked, the Incurred part is not required and charges nothing; the client
    text and the printed quote read "No Incurred Charges" under INCURRED. */
export function NoIncurredChargesToggle({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    // No title: a locked control with a title draws the Copy chip (copyReason.ts).
    <label className="qtax-noinc">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      No incurred charges
    </label>
  );
}
