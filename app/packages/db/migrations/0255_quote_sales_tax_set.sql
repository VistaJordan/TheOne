-- 0255 · The sales tax has to be set before a quote is submitted (Elise, 2026-12-22).
--
-- A quote that carries tax (an SFM work order, a client not ticked "Don't
-- charge sales tax") is submitted for correction only once somebody set its
-- sales tax %. Zero is an answer, so the number alone cannot say it:
-- quote.sales_tax_set does. A new quote opens with the box empty (false).
--
-- On file: every quote past draft, and a draft with a tax above zero, counts as
-- set. A draft still at 0 is asked. quote_touch is off for the back-fill, so no
-- quote's "last changed" moves. seed.ts sets the flag on its demo quote.

ALTER TABLE quote ADD COLUMN sales_tax_set boolean NOT NULL DEFAULT false;

ALTER TABLE quote DISABLE TRIGGER quote_touch;
UPDATE quote SET sales_tax_set = true WHERE status <> 'draft' OR sales_tax_pct > 0;
ALTER TABLE quote ENABLE TRIGGER quote_touch;
