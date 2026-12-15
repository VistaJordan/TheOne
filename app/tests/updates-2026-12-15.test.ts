/* Elise, 2026-12-15 — zoom on the Drive pictures, On Site (Assessment) →
 * On Site (Job) free for everyone, No cost said on ClickUp, and a parts
 * request named by the client's WO #. */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NO_COST_CLICKUP_COMMENT,
  allowedNextStatusNames,
  checkStatusOrder,
  DONE_OR_LATER_STATUS_NAMES,
  mayMoveToReturnTripDirectly,
  onSiteMoveProblem,
  statusMoveNeedsNoApproval,
  statusOrderRefused,
} from '@theone/shared';
import { ZOOM_FIT, ZOOM_MAX, clampView, zoomAt } from '../apps/web/src/lib/photoZoom';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const A = 'On Site (Assessment)';
const J = 'On Site (Job)';

describe('assessment ongoing → job ongoing is free', () => {
  it('needs no approval; the way back still does', () => {
    expect(statusMoveNeedsNoApproval(J, A)).toBe(true);
    expect(statusMoveNeedsNoApproval(A, J)).toBe(false);
  });

  it('needs no Job check-in, whatever visit is open', () => {
    expect(onSiteMoveProblem(J, [], A)).toBeNull();
    expect(onSiteMoveProblem(J, ['Assessment'], A)).toBeNull();
    // Every other way in still needs one, and the way out a check-out.
    expect(onSiteMoveProblem(J, ['Assessment'], 'Job Sched')).toBe('check_in');
    expect(onSiteMoveProblem(A, ['Job'], J)).toBe('check_in');
    expect(onSiteMoveProblem('Waiting for Quote', ['Assessment'], A)).toBe('check_out');
  });

  it('is open on every portal, one way only', () => {
    for (const p of ['Ecotrak', 'Corrigo', 'ServiceChannel']) {
      expect(statusOrderRefused(checkStatusOrder(p, A, J)), p).toBe(false);
      expect(allowedNextStatusNames(p, A), p).toContain(J);
      expect(statusOrderRefused(checkStatusOrder(p, J, A)), p).toBe(true);
    }
  });

  it('the server, bulk edit and the menu all read the status it leaves', () => {
    expect(read('apps/api/src/services/statusGates.ts')).toContain('await openVisitTypes(q, taskId), cur.rows[0]?.name)');
    expect(read('apps/api/src/services/woBulk.ts')).toContain('?? [], r.status_name)');
    expect(read('apps/web/src/components/StatusChangeMenu.tsx')).toMatch(/onSiteMoveProblem\(s\.name, .*current\.name\)/);
  });
});

describe('a finished or billed job can go back for a return trip', () => {
  const R = 'Return Trip Needed';

  it('is offered from Done and every status after it, on every portal', () => {
    for (const p of ['Ecotrak', 'Corrigo', 'ServiceChannel']) {
      for (const from of DONE_OR_LATER_STATUS_NAMES) {
        expect(statusOrderRefused(checkStatusOrder(p, from, R)), `${p} ${from}`).toBe(false);
      }
      expect(allowedNextStatusNames(p, 'Ready to Invoice'), p).toContain(R);
      expect(statusOrderRefused(checkStatusOrder(p, 'Quote Ready', R)), p).toBe(true);
    }
  });

  it('OP Admin moves it directly, a dispatcher requests it', () => {
    for (const from of DONE_OR_LATER_STATUS_NAMES) {
      expect(mayMoveToReturnTripDirectly('oa', from, R), from).toBe(true);
      for (const r of ['om', 'senior_om', 'om_probation', null]) expect(mayMoveToReturnTripDirectly(r, from, R)).toBe(false);
      expect(statusMoveNeedsNoApproval(R, from), from).toBe(false);
    }
    expect(mayMoveToReturnTripDirectly('oa', 'On Site (Job)', R)).toBe(false);
    expect(mayMoveToReturnTripDirectly('oa', 'Invoiced', 'Open')).toBe(false);
    expect(read('apps/api/src/routes/workOrders.ts')).toContain('mayMoveToReturnTripDirectly(p.role, from, name)');
    expect(read('apps/web/src/components/StatusChangeMenu.tsx')).toContain('mayMoveToReturnTripDirectly(role, current.name, name)');
  });
});

describe('ClickUp comments', () => {
  const svc = read('apps/api/src/services/clickupComments.ts');

  it('No cost ticked says so, once per tick, after every write', () => {
    expect(NO_COST_CLICKUP_COMMENT).toBe('There is no cost on this work order');
    expect(svc).toContain('if (!c || !flagTicked(c.after) || flagTicked(c.before)) return;');
    expect(read('apps/api/src/services/automations.ts')).toContain('await queueNoCostComment(event);');
    expect(read('packages/db/migrations/0242_clickup_no_cost_comment.sql')).toContain("'no_cost'");
  });

  it("a parts request is named by the client's WO #", () => {
    expect(svc).toContain("COALESCE(NULLIF(btrim(t.ext_name), ''), t.wo_number) AS wo_number");
  });
});

describe('zoom', () => {
  const box = { w: 1000, h: 700 };
  const img = { w: 800, h: 600 };

  it('keeps the spot under the pointer', () => {
    const v = zoomAt(ZOOM_FIT, 4, 100, 50, box, img);
    // The picture point that was at (100, 50) is still there.
    expect(v.x + 100 * v.scale).toBeCloseTo(100);
    expect(v.y + 50 * v.scale).toBeCloseTo(50);
  });

  it('stays between the whole picture and the limit, and in its box', () => {
    expect(zoomAt(ZOOM_FIT, 0.5, 300, 300, box, img)).toEqual(ZOOM_FIT);
    expect(zoomAt(ZOOM_FIT, 100, 0, 0, box, img).scale).toBe(ZOOM_MAX);
    expect(clampView({ scale: 2, x: 9999, y: -9999 }, box, img)).toEqual({ scale: 2, x: 300, y: -250 });
  });

  it('both viewers draw pictures with it', () => {
    expect(read('apps/web/src/components/wo/PhotoReviewViewer.tsx').match(/<ZoomImage key=\{item\.id\}/g)).toHaveLength(2);
  });
});
