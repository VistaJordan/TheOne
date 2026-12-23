// Routes: the client dashboards (migration 0256, services/clientReport.ts).
//
//   GET /client-reports/:code                    → ClientReportResponse
//   GET /client-reports/:code/work-orders/:wo    → ClientReportWoDetail
//
// Both ask the list of named people first (403 for anyone else, super admins
// included). Read only.

import type { FastifyInstance } from 'fastify';
import { unauthorized } from '../services/auth.js';
import { assertReportAccess, getClientReport, getClientReportWorkOrder } from '../services/clientReport.js';

export default async function clientReportRoutes(app: FastifyInstance): Promise<void> {
  app.get('/client-reports/:code', async (req) => {
    if (!req.auth) throw unauthorized();
    const { code } = req.params as { code: string };
    await assertReportAccess(req.auth, code);
    return getClientReport(code);
  });

  app.get('/client-reports/:code/work-orders/:wo', async (req) => {
    if (!req.auth) throw unauthorized();
    const { code, wo } = req.params as { code: string; wo: string };
    await assertReportAccess(req.auth, code);
    return getClientReportWorkOrder(code, wo);
  });
}
