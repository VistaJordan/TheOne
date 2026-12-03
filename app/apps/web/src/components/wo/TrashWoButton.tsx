// Move to Trash from inside the work order (Elise, 2026-12-01). The same soft
// delete as the Work Orders list's bulk bar (POST /work-orders/bulk/delete with
// one id), so the permission, the scope check and the audit row are the list's,
// and Admin › Trash restores it. Drawn only with `work_orders` delete.

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { mayTrashIncoming } from '@theone/shared';
import { bulkDeleteWorkOrders } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { useWoPins } from '../../lib/woPins';
import { ConfirmDialog } from '../ConfirmDialog';
import { MessageLines } from '../MessageLines';
import { Icon } from '../Icon';

interface TrashWoButtonProps {
  woId: string;
  woNumber: string;
  /** On a row of Incoming Work Orders (2026-12-03): OP Admin and up, and the
      page stays where it is. */
  incoming?: boolean;
}

export function TrashWoButton({ woId, woNumber, incoming = false }: TrashWoButtonProps) {
  const { can, actingAs } = useAuth();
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
      if (!incoming) navigate('/work-orders');
    },
    onError: (e: Error) => setError(e.message || 'The work order could not be moved to Trash.'),
  });

  const may = can('work_orders', 'delete') || (incoming && mayTrashIncoming(actingAs?.role, actingAs?.is_super_admin === true));
  if (!may) return null;

  return (
    // A row is a link: the button's and the dialog's clicks stay here.
    <span className={incoming ? 'wo-trash is-row' : 'wo-trash'} onClick={(e) => e.stopPropagation()}>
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
    </span>
  );
}
