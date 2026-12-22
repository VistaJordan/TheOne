-- 0254 · A client who is not charged sales tax (Elise, 2026-12-21).
--
-- Clients › Edit has a second box under "Sales tax on quotes", "Don't charge
-- sales tax". Ticked, that client's quotes carry no tax at all: the Sales tax
-- bar at the top of the builder is not drawn (as for a non-SFM work order),
-- the sections, the client text, the printed quote and the invoice prefill add
-- none. Not ticked, the tax shows as it does now (on everything, or on Material
-- only per 0245's box).
--
-- 1. client.no_sales_tax, ticked for nobody.
-- 2. quote.tax_basis may now read 'none': Send to client stamps it like the
--    other two, so a quote the client has seen keeps the tax it was sent with,
--    and the box moves only quotes not yet shared on jobs before Ops Completed.
-- The seed truncates neither client nor needs a twin: the column defaults.

ALTER TABLE client ADD COLUMN no_sales_tax boolean NOT NULL DEFAULT false;

ALTER TABLE quote DROP CONSTRAINT quote_tax_basis_check;
ALTER TABLE quote ADD CONSTRAINT quote_tax_basis_check CHECK (tax_basis IN ('all', 'material', 'none'));
