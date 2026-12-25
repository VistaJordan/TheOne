-- 0265 · First time fix on the client dashboards (Elise, 2026-12-25).
--
-- bfi: ClickUp's Bill For Incurred box; NULL = the account reading ClickUp
-- cannot see it (the last answer is kept). statuses: every ClickUp status the
-- task has been in, lower case, and when it last entered it. statuses_at NULL =
-- the history has not been read yet; the ClickUp monitor reads it.
ALTER TABLE client_report_clickup
  ADD COLUMN bfi         boolean,
  ADD COLUMN statuses    jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN statuses_at timestamptz;

-- The boxes ticked on 2026-12-25, read with an account that sees the field.
UPDATE client_report_clickup SET bfi = true WHERE cu_task_id IN (
   '17tvd0t1ptp', '17tvd0t203e', '17tvd0t203h', '17tvd0t3p3h', '17tvd0t3qrn', '17tvd0t5crk',
   '17tvd0t6k61', '17tvd0t6r7x', '17tvd0t7fyv', '17tvd0t7mun', '17tvd0t93t4', '17tvd0t97m6',
   '17tvd0tbrff', '17tvd0tdkmm', '17tvd0tdnwz', '17tvd0tdv61', '17tvd0te5nd', '17tvd0tfjke',
   '17tvd0tgn4w', '17tvd0tkkmj', '86ajw5vun', '86ajxrknc', '86ak02jd5', '86ak352h2',
   '86ak64vj3', '86ak8mfxe', '86akbeck5', '86akc9z7e', '86akeur45', '86akgc5tp',
   '86akht6gp', '86akj9yhp', '86akm9j9j', '86akn3894', '86akncpkc', '86aknjapz',
   '86aknwrv8', '86akp7ba0', '86akpczut', '86akqqakh', '86akqrjr7', '86akra92f',
   '86akrb453', '86akrxj05', '86akt1n4a', '86akt8xz3'
);
