/* The work order's name in the header (the Client WO #): the copy button and,
   for an OP Admin and above, a pencil that edits it in place (2026-12-15). */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { WO_NAME_MAX, mayEditWoName, woNameProblem } from '@theone/shared';
import { useAuth } from '../../auth/AuthProvider';
import { ApiRequestError, renameWorkOrder } from '../../api/client';
import type { WorkOrderDetailV2 } from '../../api/client';
import { CopyButton } from '../CopyButton';
import { Icon } from '../Icon';

export function WoName({ wo }: { wo: WorkOrderDetailV2 }) {
  const name = wo.ext_name?.trim() || wo.wo_number;
  const { actingAs } = useAuth();
  const canEdit = mayEditWoName(actingAs?.role, !!actingAs?.is_super_admin);
  const qc = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setDraft(null);
    setError(null);
  };
  const save = useMutation({
    mutationFn: (value: string) => renameWorkOrder(wo.id, value),
    onSuccess: () => {
      void qc.invalidateQueries();
      close();
    },
    onError: (err) => setError(err instanceof ApiRequestError ? err.message : 'Could not save the Client WO #'),
  });

  if (draft === null) {
    return (
      <>
        <h1 className="wo-title">{name}</h1>
        <CopyButton value={name} label="Copy Client WO #" />
        {canEdit && (
          <button
            type="button"
            className="afp-act wo-name-pencil"
            onClick={() => setDraft(name)}
            aria-label="Edit Client WO #"
            title="Edit Client WO #"
          >
            <Icon name="pencil" size={14} />
          </button>
        )}
      </>
    );
  }

  const submit = () => {
    if (save.isPending) return;
    if (draft.trim() === name) return close();
    const problem = woNameProblem(draft);
    if (problem) return setError(problem);
    save.mutate(draft);
  };
  return (
    <form
      className="wo-name-edit"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <input
        className="fld"
        value={draft}
        maxLength={WO_NAME_MAX}
        aria-label="Client WO #"
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') close();
        }}
      />
      <button type="submit" className="btn btn-primary" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </button>
      <button type="button" className="btn" onClick={close} disabled={save.isPending}>
        Cancel
      </button>
      {error && (
        <span className="ife-err" role="alert">
          {error}
        </span>
      )}
    </form>
  );
}
