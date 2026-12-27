-- 0270 · "Rate changed with the trade" pops up (Elise, 2026-12-27).
--
-- A pop-up kind is on by default, but someone who saved their pop-up settings
-- has a fixed list that cannot name a kind added later. Added here to the lists
-- on file, so every dispatcher gets this one; each can untick it in Settings.
-- Someone who turned pop-ups off altogether keeps them off.

UPDATE user_pref
   SET value = jsonb_set(value, '{kinds}', (value -> 'kinds') || '["quote_rate_by_trade"]'::jsonb),
       updated_at = now()
 WHERE key = 'notify.popup'
   AND jsonb_typeof(value -> 'kinds') = 'array'
   AND NOT (value -> 'kinds') ? 'quote_rate_by_trade';
