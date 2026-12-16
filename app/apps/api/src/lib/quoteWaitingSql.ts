import { bfiJobSql } from './bfiJobSql.js';

/** The quotes the Approvals page lists as waiting (its `quoteRow` open test),
    over quote `q` and task `t`: waiting for correction or approval, corrected
    and ready to send, or sent before the job became a BFI job. */
export const QUOTE_WAITING_SQL = `(q.status IN ('pending_approval', 'pending_correction')
               OR (q.status = 'approved' AND q.correction_path IN ('ios', 'off_site') AND NOT ${bfiJobSql('t')})
               OR (q.status = 'sent' AND ${bfiJobSql('t')}))`;
