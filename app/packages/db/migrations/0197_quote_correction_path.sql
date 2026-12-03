-- 0197 · how a quote is being corrected (Elise, 2026-12-03): under the NTE
-- ('unte'), an increase asked while the technician is on site ('ios'), or above
-- the NTE with nobody on site ('off_site'). Set when the quote is submitted or
-- marked correct; NULL for a draft and for quotes from before this. The rules
-- are in packages/shared/src/quotePath.ts.
ALTER TABLE quote
  ADD COLUMN IF NOT EXISTS correction_path text
  CONSTRAINT quote_correction_path_check CHECK (correction_path IN ('unte', 'ios', 'off_site'));
