/* Incoming Work Orders › Unassigned (Elise, 2026-10-22): every live work
   order nobody carries — whether it arrived from Ecotrak, the CSV import,
   the form, or was unassigned from the header — in one list with an Assign
   button per row. The rows come from the ordinary /work-orders list with
   `unassignedWorkFilter()` (shared), so the rule-8.5 scope applies; the
   write is an Assignee field save (audited, mirrored, gated like any other).
   Since 2026-10-27 (Elise) it is a section of the main Incoming page, under
   the To accept queue, not a tab of its own; ApprovalsPage draws it in
   intake mode, which needs `approvals/intake` view. */

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { INCOMING_COLUMNS } from '@theone/shared';
import type { WorkOrderListItemV2 } from '../api/client';
import { ApiRequestError, patchWorkOrderFields } from '../api/client';
import { Icon } from './Icon';
import { IncomingCell, incomingColumnClass } from './IncomingCell';
import { TrashWoButton } from './wo/TrashWoButton';
import { AssignDialog } from './wo/AssignDialog';
import { useCanEditField, useWoCatalogue } from './wo/fieldEdit';
import { FIELD } from '../lib/fields';
import { useLinkNav } from '../lib/linkNav';
import { UNASSIGNED_QUERY_KEY, fetchUnassigned } from '../lib/unassigned';

const ASSIGNEE_KEY = `fields.${FIELD.assignee}`;

/** The columns' values; a work order whose field is only on its promoted
    column (older imports) reads it from there. */
function valuesOf(r: WorkOrderListItemV2): Record<string, unknown> {
  const c = r.custom ?? {};
  return {
    ...c,
    [`fields.${FIELD.nte}`]: c[`fields.${FIELD.nte}`] ?? r.nte,
    'fields.Trade': c['fields.Trade'] ?? r.trade,
    'fields.Client': c['fields.Client'] ?? r.client,
    [`fields.${FIELD.comp}`]: c[`fields.${FIELD.comp}`] ?? r.billing_entity,
  };
}

export function UnassignedSection() {
  const catalogue = useWoCatalogue();
  const { linkTo } = useLinkNav();
  const qc = useQueryClient();
  const canAssign = useCanEditField(ASSIGNEE_KEY);
  const [target, setTarget] = useState<WorkOrderListItemV2 | null>(null);
  const [error, setError] = useState<string | null>(null);

  const rows = useQuery({ queryKey: UNASSIGNED_QUERY_KEY, queryFn: fetchUnassigned, retry: 0, staleTime: 30 * 1000 });

  const assign = useMutation({
    mutationFn: (v: { id: string; name: string }) => patchWorkOrderFields(v.id, { [ASSIGNEE_KEY]: v.name }),
    onSuccess: () => {
      setTarget(null);
      setError(null);
      void qc.invalidateQueries({ queryKey: ['work-orders'] });
      void qc.invalidateQueries({ queryKey: ['approval-counts'] });
    },
    onError: (err) => setError(err instanceof ApiRequestError ? err.message : 'Could not assign this work order'),
  });

  const items = rows.data?.items ?? [];
  const total = rows.data?.total ?? items.length;

  return (
    <section className="incoming-unassigned" aria-labelledby="incoming-unassigned-title">
      <div className="incoming-section-head">
        <h2 id="incoming-unassigned-title" className="card-title">
          <Icon name="user" size={14} />
          Unassigned
          {!rows.isLoading && <span className={`payq-count${total > 0 ? ' is-hot' : ''}`}>{total}</span>}
        </h2>
        <p className="page-sub">
          {rows.isLoading ? 'Loading…' : 'Live work nobody carries yet — assign each to a dispatcher'}
          {total > items.length && ` · showing the first ${items.length}`}
        </p>
      </div>
      {rows.isError && (
        <p className="payq-err" role="alert">
          {rows.error instanceof ApiRequestError && rows.error.status === 403
            ? 'You do not have access to the work-order list.'
            : 'Could not load the unassigned work orders.'}
        </p>
      )}
      {!rows.isError && (
        <div className="card intake-list">
          <div className="intake-tbl">
            <table className="ct in-table">
              <thead>
                <tr>
                  <th className="col-wo">WO #</th>
                  {INCOMING_COLUMNS.map((c) => <th key={c.id} className={incomingColumnClass(c.id)}>{c.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.isLoading && (
                  <tr className="ct-empty"><td colSpan={INCOMING_COLUMNS.length + 1}>Loading the unassigned work orders…</td></tr>
                )}
                {!rows.isLoading && items.length === 0 && (
                  <tr className="ct-empty"><td colSpan={INCOMING_COLUMNS.length + 1}>Every live work order has a dispatcher.</td></tr>
                )}
                {items.map((r) => {
                  return (
                    <tr key={r.id} className={`is-link${r.emergency ? ' is-emergency' : ''}${r.escalated ? ' is-escalated' : ''}`} {...linkTo(`/work-orders/${encodeURIComponent(r.wo_number)}`)}>
                      {/* The client's own number, as in the queue above; ours when the client gave none. */}
                      <td className="col-wo mono">{(r.ext_name ?? '').trim() || r.wo_number}</td>
                      {INCOMING_COLUMNS.map((c) => (
                        <IncomingCell key={c.id} column={c} woId={r.id} values={valuesOf(r)} catalogue={catalogue}>
                          {c.id !== 'in_assignee' ? undefined : (
                            <>
                              {canAssign ? (
                            <button
                              type="button"
                              className="btn-sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                setError(null);
                                setTarget(r);
                              }}
                            >
                              <Icon name="user-plus" size={12} />
                              Assign
                            </button>
                          ) : (
                            <span className="intake-dim" title="Needs edit on the Assignee field">Unassigned</span>
                              )}
                              <TrashWoButton incoming woId={r.id} woNumber={(r.ext_name ?? '').trim() || r.wo_number} />
                            </>
                          )}
                        </IncomingCell>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {target && (
        <AssignDialog
          woNumber={(target.ext_name ?? '').trim() || target.wo_number}
          client={target.client}
          current={null}
          busy={assign.isPending}
          error={error}
          onAssign={(name) => assign.mutate({ id: target.id, name })}
          onCancel={() => {
            setTarget(null);
            setError(null);
          }}
        />
      )}
    </section>
  );
}
