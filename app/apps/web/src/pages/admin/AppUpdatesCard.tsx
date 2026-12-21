// 0209 · Admin › Settings › OBI updates (Elise, 2026-12-04), super admins only:
// post an update to everyone or to some roles, correct one, remove one.

import { useState } from 'react';
import { askConfirm } from '../../lib/appDialogs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { APP_UPDATE_BODY_MAX, APP_UPDATE_TITLE_MAX, appUpdateProblem, type AdminAppUpdate, type AppUpdateInput } from '@theone/shared';
import { Icon } from '../../components/Icon';
import { F, Sheet, errText, stampText } from '../../components/ui/Sheet';
import { useAuth } from '../../auth/AuthProvider';
import { getAdminUpdates, listRoles, removeAdminUpdate, saveAdminUpdate } from '../../api/client';

const KEY = ['admin-app-updates'];

/** How many of the newest updates the card lists before See all. */
const UPDATES_SHOWN = 3;

export function AppUpdatesCard() {
  const { actingAs } = useAuth();
  return actingAs?.is_super_admin ? <Card /> : null;
}

function Card() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: getAdminUpdates, retry: 0 });
  const rolesQ = useQuery({ queryKey: ['roles'], queryFn: listRoles, retry: 0 });
  const roles = (rolesQ.data?.items ?? []).filter((r) => r.code !== 'service');
  const roleName = (code: string) => roles.find((r) => r.code === code)?.label ?? code;
  const [editing, setEditing] = useState<AdminAppUpdate | 'new' | null>(null);
  const remove = useMutation({ mutationFn: removeAdminUpdate, onSuccess: (r) => qc.setQueryData(KEY, r) });
  const items = q.data?.items ?? [];
  // The newest few only; the rest behind See all, so the card is not a long scroll.
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? items : items.slice(0, UPDATES_SHOWN);

  return (
    <section className="card adm-cico sp-card">
      <div className="card-head">
        <Icon name="bell" size={14} />
        <h3 className="card-title">OBI updates</h3>
        <button type="button" className="btn btn-sm upd-post" onClick={() => setEditing('new')}>Post an update</button>
      </div>
      <p className="adm-cico-note is-full">
        An update pops up for the people it is for until they click <b>OK</b>, and stays in Notifications under OBI
        updates. Correcting one does not show it again to anyone who already clicked OK.
      </p>
      {remove.isError && <p className="snooze-err" role="alert">{errText(remove.error, 'The update was not removed.')}</p>}
      {q.isLoading ? (
        <div className="empty-flat">Loading…</div>
      ) : q.isError ? (
        <div className="empty-flat">{errText(q.error, 'Could not load the updates.')}</div>
      ) : items.length === 0 ? (
        <div className="empty-flat">Nothing posted yet.</div>
      ) : (
        <table className="ct adm-cico-ct">
          <thead>
            <tr><th>Update</th><th>For</th><th>Posted</th><th>Clicked OK</th><th /></tr>
          </thead>
          <tbody>
            {shown.map((u) => (
              <tr key={u.id}>
                <td>{u.title}</td>
                <td>{u.roles.length ? u.roles.map(roleName).join(', ') : 'Everyone'}</td>
                <td>{stampText(u.created_at)}{u.created_by_name ? ` · ${u.created_by_name}` : ''}</td>
                <td>{u.seen}</td>
                <td className="upd-acts">
                  <button type="button" className="linkbtn" onClick={() => setEditing(u)}>Edit</button>
                  <button
                    type="button"
                    className="linkbtn"
                    disabled={remove.isPending}
                    onClick={async () => {
                      if (await askConfirm({ title: 'Remove this update?', message: `Nobody will see "${u.title}" any more.`, confirmLabel: 'Remove', danger: true })) remove.mutate(u.id);
                    }}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
            {items.length > UPDATES_SHOWN && (
              <tr>
                <td colSpan={5}>
                  <button type="button" className="linkbtn" onClick={() => setShowAll((v) => !v)}>
                    <Icon name={showAll ? 'chev-u' : 'chev-d'} size={12} />
                    {showAll ? 'Show fewer' : `See all ${items.length} updates`}
                  </button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      {editing && (
        <Editor
          update={editing === 'new' ? null : editing}
          roles={roles}
          onClose={() => setEditing(null)}
          onSaved={(r) => {
            qc.setQueryData(KEY, r);
            setEditing(null);
          }}
        />
      )}
    </section>
  );
}

function Editor({ update, roles, onClose, onSaved }: {
  update: AdminAppUpdate | null;
  roles: { code: string; label: string }[];
  onClose: () => void;
  onSaved: (r: { items: AdminAppUpdate[] }) => void;
}) {
  const [v, setV] = useState<AppUpdateInput>({ title: update?.title ?? '', body: update?.body ?? '', roles: update?.roles ?? [] });
  const [some, setSome] = useState(v.roles.length > 0);
  const problem = appUpdateProblem(v) ?? (some && v.roles.length === 0 ? 'Pick at least one role.' : null);
  const save = useMutation({
    mutationFn: () => saveAdminUpdate(update?.id ?? null, { ...v, roles: some ? v.roles : [] }),
    onSuccess: onSaved,
  });
  return (
    <Sheet
      title={update ? 'Edit update' : 'Post an update'}
      icon="bell"
      onClose={onClose}
      problem={save.isError ? errText(save.error, 'The update did not save.') : null}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!!problem || save.isPending} title={problem ?? undefined} onClick={() => save.mutate()}>
            {update ? 'Save' : 'Post'}
          </button>
        </>
      }
    >
      <div className="pf-form">
        <F label="Title" wide>
          <input className="fld" maxLength={APP_UPDATE_TITLE_MAX} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
        </F>
        <F label="What changed" wide hint="Start a line with “- ” to make it a bullet.">
          <textarea className="fld" rows={8} maxLength={APP_UPDATE_BODY_MAX} value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} />
        </F>
        <F label="Who sees it" wide>
          <select className="fld" value={some ? 'some' : 'all'} onChange={(e) => setSome(e.target.value === 'some')}>
            <option value="all">Everyone</option>
            <option value="some">Some roles (and super admins)</option>
          </select>
        </F>
        {some && (
          <div className="pf-field is-wide upd-roles">
            {roles.map((r) => (
              <label key={r.code}>
                <input
                  type="checkbox"
                  checked={v.roles.includes(r.code)}
                  onChange={(e) => setV({ ...v, roles: e.target.checked ? [...v.roles, r.code] : v.roles.filter((c) => c !== r.code) })}
                />
                {r.label}
              </label>
            ))}
          </div>
        )}
      </div>
    </Sheet>
  );
}
