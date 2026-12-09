-- 0229 · "No incurred charges" on a quote (Elise, 2026-12-09).
--
-- A tick beside the sales tax on the quote builder. Ticked, the Incurred
-- section is not required (no tech report, no scope line, no lines) and is
-- saved with no lines; the client text and the printed quote keep the
-- INCURRED title and print "No Incurred Charges" under it.
--
-- seed.ts names its columns, so its quotes take the default (false).

ALTER TABLE quote ADD COLUMN IF NOT EXISTS no_incurred_charges boolean NOT NULL DEFAULT false;
