// Move to Trash from inside the work order (Elise, 2026-12-01). The same soft
// delete as the Work Orders list's bulk bar (POST /work-orders/bulk/delete with
// one id), so the permission, the scope check and the audit row are the list's,
// and Admin › Trash restores it. Drawn only with `work_orders` delete.

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { bulkDeleteWorkOrders } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { useWoPins } from '../../lib/woPins';
import { ConfirmDialog } from '../ConfirmDialog';
import { MessageLines } from '../MessageLines';
import { Icon } from '../Icon';

export function TrashWoButton({ woId, woNumber }: { woId: string; woNumber: string }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { isPinned, unpin } = useWoPins();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = useMutation({
    mutationFn: () => bulkDeleteWorkOrders([woId]),
    onSuccess: (res) => {
      if (res.updated < 1) {
        setError(res.skipped[0]?.reason ?? 'The work order could not be moved to Trash.');
        return;
      }
      if (isPinned(woNumber)) unpin(woNumber);
      setOpen(false);
      void qc.invalidateQueries();
      navigate('/work-orders');
    },
    onError: (e: Error) => setError(e.message || 'The work order could not be moved to Trash.'),
  });

  if (!can('work_orders', 'delete')) return null;

  return (
    <>
      <button
        type="button"
        className="icon-btn"
        aria-label="Move to Trash"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        title="Move to Trash — an administrator can restore it from Admin › Trash"
      >
        <Icon name="trash" size={14} />
      </button>
      {open && (
        <ConfirmDialog
          title={`Move ${woNumber} to Trash?`}
          message="It disappears from everyone's list."
          note={
            error ? (
              <MessageLines text={error} />
            ) : (
              <>
                An administrator can restore it from <b>Admin → Trash</b>.
              </>
            )
          }
          noteTone={error ? 'danger' : 'info'}
          confirmLabel="Move to Trash"
          busyLabel="Moving…"
          danger
          busy={remove.isPending}
          onCancel={() => setOpen(false)}
          onConfirm={() => remove.mutate()}
        />
      )}
    </>
  );
}
