/* Admin › Users and Admin › Roles — two sections, one module.
     Users  · who exists, what role they hold, whether they can sign in — and,
              for super admins, an "Adjust" per person that layers exceptions
              on top of their role (0015)
     Roles  · what roles exist and exactly what each may see and do, as one
              tree: sections, tabs, field sections, fields

   They used to share one page behind a Users/Roles toggle. Each is now its own
   route so the Admin rail lists them side by side (Users first) and each one
   is seen alone. */

import { OBI_TIME_ZONE, numericInputValue } from '@theone/shared';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ROLE_EDIT_MESSAGE,
  SELF_EDIT_MESSAGE,
  buildPermissionTree,
  grantsExceeding,
  isTestAccountEmail,
  mayAdjustUsers,
  mayAssignAnyRole,
  mayEditRole,
  mayOpenRoles,
  roleQuoteSendLimit,
  type PermissionSet,
  type PermMap,
  type PermNode,
} from '@theone/shared';
import { AdminShell } from './AdminShell';
import { Icon } from '../../components/Icon';
import { PermissionMatrix } from '../../components/admin/PermissionMatrix';
import { useAuth } from '../../auth/AuthProvider';
import { AiAccessDialog } from '../../components/AiAccessDialog';
import { SetPasswordDialog } from '../../components/PasswordDialogs';
import {
  createRole,
  deleteRole,
  getUserPermissions,
  inviteUser,
  listAdminUsers,
  listClients,
  listPermissionFields,
  listRoles,
  setUserClients,
  setUserQuoteSendLimit,
  setUserPermissions,
  updateRole,
  updateUser,
  listAiAccess,
  listInnovationTeam,
  setInnovationTeam,
  type AdminUserItem,
  type RoleRecord,
  type UserStatus,
} from '../../api/client';
import { initialsOf } from '../../lib/actor';

const STATUS_COPY: Record<UserStatus, { label: string; tone: string; hint: string }> = {
  active: { label: 'Active', tone: 'ok', hint: 'Has signed in at least once' },
  invited: { label: 'Invited', tone: 'warn', hint: 'Can sign in, but never has' },
  disabled: { label: 'Disabled', tone: 'off', hint: 'Blocked from signing in' },
};

/** One error strip + cache invalidation, shared by both sections. */
function useAdminFeedback() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const fail = (e: Error) => setError(e.message || 'Something went wrong.');
  const done = (keys: string[]) => {
    setError(null);
    keys.forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
  };
  const strip = error ? (
    <div className="callout callout-lock" role="alert" style={{ marginBottom: 16 }}>
      <Icon name="alert" size={14} />
      <span>{error}</span>
    </div>
  ) : null;
  return { fail, done, strip };
}

/** The whole permission tree, built from the unfiltered field catalogue. */
function usePermissionTree(enabled: boolean): PermNode[] {
  const q = useQuery({
    queryKey: ['permission-fields'],
    queryFn: listPermissionFields,
    enabled,
    staleTime: 5 * 60 * 1000,
    retry: 0,
  });
  return useMemo(
    () =>
      buildPermissionTree(q.data?.items ?? [], {
        entities: q.data?.entities ?? [],
        dashboards: q.data?.dashboards ?? [],
        roles: q.data?.roles ?? [],
      }),
    [q.data],
  );
}

const same = (a: PermMap, b: PermMap) => JSON.stringify(a) === JSON.stringify(b);

// ── Admin › Users ────────────────────────────────────────────────────────────

export function AdminUsersPage() {
  // The ACTING principal throughout (D6, UAT round 1 Wave B): viewing as
  // someone shows the page exactly as they would see it ("You" on their row,
  // the super-admin ring and Adjust only if they are a super admin) — the API
  // answers from the same person now, writes included (0088): what they could
  // not change, the switches below lock for the same reasons.
  const { actingAs, can } = useAuth();
  const { fail, done, strip } = useAdminFeedback();
  const [inviteOpen, setInviteOpen] = useState(false);
  // The user whose adjustments are open, if any (super admins, or Users › Adjust permissions).
  const [adjusting, setAdjusting] = useState<string | null>(null);
  // 0072 · the user whose client list is open, if any. One panel at a time.
  const [clientsFor, setClientsFor] = useState<string | null>(null);

  const allowed = can('admin/users', 'view');
  const canEdit = can('admin/users', 'edit');
  const editorIsSuperAdmin = Boolean(actingAs?.is_super_admin);
  const editorPerms: PermissionSet = actingAs?.perms ?? { role: {}, overrides: {} };
  const canAdjust = mayAdjustUsers(editorPerms, editorIsSuperAdmin);
  const canGrantSuper = editorIsSuperAdmin;
  // The AM gives anyone any role (2026-11-30): no role is drawn locked for them.
  const editorAssignsAnyRole = mayAssignAnyRole({ isSuperAdmin: editorIsSuperAdmin, role: actingAs?.role });

  const usersQuery = useQuery({ queryKey: ['admin-users'], queryFn: listAdminUsers, enabled: allowed, retry: 0 });
  // Roles feed the role <select> on every row and in the invite form.
  const rolesQuery = useQuery({ queryKey: ['admin-roles'], queryFn: listRoles, enabled: allowed, retry: 0 });
  const tree = usePermissionTree(canAdjust);

  const users = usersQuery.data?.items ?? [];
  const roles = rolesQuery.data?.items ?? [];

  const patchUser = useMutation({
    mutationFn: (v: { id: string; input: Parameters<typeof updateUser>[1] }) => updateUser(v.id, v.input),
    onSuccess: () => done(['admin-users', 'admin-roles']),
    onError: fail,
  });
  const invite = useMutation({
    mutationFn: inviteUser,
    onSuccess: () => { setInviteOpen(false); done(['admin-users', 'admin-roles']); },
    onError: fail,
  });

  const superAdmins = users.filter((u) => u.is_super_admin && u.status !== 'disabled').length;

  return (
    <AdminShell
      title="Users"
      subtitle={`${users.length} user${users.length === 1 ? '' : 's'} · ${superAdmins} super admin${superAdmins === 1 ? '' : 's'}`}
    >
      {strip}

      {canEdit && (
        <div className="toolbar">
          <button type="button" className="btn btn-primary" onClick={() => setInviteOpen((v) => !v)}>
            <Icon name="user-plus" size={14} />
            Invite a user
          </button>
        </div>
      )}

      {inviteOpen && (
        <InviteForm
          roles={roles}
          busy={invite.isPending}
          canGrantSuper={canGrantSuper}
          onCancel={() => setInviteOpen(false)}
          onSubmit={(v) => invite.mutate(v)}
        />
      )}

      <UsersTable
        items={users}
        roles={roles}
        selfId={actingAs?.id}
        editorIsSuperAdmin={editorIsSuperAdmin}
        editorPerms={editorPerms}
        editorAssignsAnyRole={editorAssignsAnyRole}
        loading={usersQuery.isLoading}
        error={usersQuery.isError}
        busy={patchUser.isPending || !canEdit}
        canAdjust={canAdjust}
        adjusting={adjusting}
        onAdjust={(id) => {
          setClientsFor(null);
          setAdjusting((cur) => (cur === id ? null : id));
        }}
        canAssignClients={canEdit}
        clientsFor={clientsFor}
        onClients={(id) => {
          setAdjusting(null);
          setClientsFor((cur) => (cur === id ? null : id));
        }}
        tree={tree}
        onChange={(id, input) => patchUser.mutate({ id, input })}
      />
    </AdminShell>
  );
}

// ── Admin › Roles ────────────────────────────────────────────────────────────

export function AdminRolesPage() {
  const { actingAs } = useAuth();
  const { fail, done, strip } = useAdminFeedback();
  const [newRoleOpen, setNewRoleOpen] = useState(false);

  // The ticks decide: Roles › Edit for all of them (and New role, Delete), or
  // the rows of the roles this person may change.
  const editor = { isSuperAdmin: Boolean(actingAs?.is_super_admin), perms: actingAs?.perms };
  const canEditAll = mayEditRole(editor, null);
  const allowed = mayOpenRoles(editor);
  const rolesQuery = useQuery({ queryKey: ['admin-roles'], queryFn: listRoles, enabled: allowed, retry: 0 });
  const roles = (rolesQuery.data?.items ?? []).filter((r) => !r.hidden);
  const tree = usePermissionTree(allowed);

  const addRole = useMutation({
    mutationFn: createRole,
    onSuccess: () => { setNewRoleOpen(false); done(['admin-roles']); },
    onError: fail,
  });
  const patchRole = useMutation({
    mutationFn: (v: { id: string; input: Parameters<typeof updateRole>[1] }) => updateRole(v.id, v.input),
    onSuccess: () => done(['admin-roles', 'admin-users']),
    onError: fail,
  });
  const removeRole = useMutation({
    mutationFn: deleteRole,
    onSuccess: () => done(['admin-roles']),
    onError: fail,
  });

  return (
    <AdminShell
      title="Roles"
      subtitle={`${roles.length} role${roles.length === 1 ? '' : 's'} · open a role to set what it may see and do — a whole section at once, or field by field`}
    >
      {strip}

      {canEditAll && (
        <div className="toolbar">
          <button type="button" className="btn btn-primary" onClick={() => setNewRoleOpen((v) => !v)}>
            <Icon name="plus" size={14} />
            New role
          </button>
        </div>
      )}

      {newRoleOpen && (
        <RoleForm
          roles={roles}
          tree={tree}
          busy={addRole.isPending}
          onCancel={() => setNewRoleOpen(false)}
          onSubmit={(v) => addRole.mutate(v)}
        />
      )}

      {rolesQuery.isLoading && <div className="adm-empty"><b>Loading roles…</b></div>}
      {rolesQuery.isError && <div className="adm-empty"><b>Could not load roles.</b></div>}

      <div className="role-list">
        {roles.map((r) => (
          <RoleCard
            key={r.id}
            role={r}
            tree={tree}
            busy={patchRole.isPending || removeRole.isPending}
            readOnly={!mayEditRole(editor, r.code)}
            canDelete={canEditAll}
            onSave={(permissions) => patchRole.mutate({ id: r.id, input: { permissions } })}
            onDelete={() => removeRole.mutate(r.id)}
          />
        ))}
      </div>
    </AdminShell>
  );
}

// ── Users table ──────────────────────────────────────────────────────────────

function UsersTable({
  items, roles, selfId, editorIsSuperAdmin, editorPerms, editorAssignsAnyRole, loading, error, busy, canAdjust, adjusting, onAdjust,
  canAssignClients, clientsFor, onClients, tree, onChange,
}: {
  items: AdminUserItem[];
  roles: RoleRecord[];
  selfId?: string;
  /** W4-1 · whether the REAL signed-in user is a super admin: the API lets
      only them flip the Super admin switch or change a super admin's row at
      all (role, status), so both key on `user`, never `actingAs`. */
  editorIsSuperAdmin: boolean;
  /** #18 · the editor's own tree: a role granting more than it is drawn locked. */
  editorPerms: PermissionSet;
  /** `mayAssignAnyRole`: every role may be handed out, whatever it grants. */
  editorAssignsAnyRole: boolean;
  loading: boolean;
  error: boolean;
  busy: boolean;
  canAdjust: boolean;
  adjusting: string | null;
  onAdjust: (id: string) => void;
  /** 0072 · may change a person's client list (Admin › Users edit). */
  canAssignClients: boolean;
  clientsFor: string | null;
  onClients: (id: string) => void;
  tree: PermNode[];
  onChange: (id: string, input: { name?: string; role?: string; is_super_admin?: boolean; status?: UserStatus }) => void;
}) {
  // Why the Super admin switch is off on every row of this page, if it is.
  const superLock = !editorIsSuperAdmin ? 'Only a super admin can change this' : null;
  // A test account's name is written once, from the role label of the day
  // (T1), and no sign-in refreshes it; a Microsoft account's comes from the
  // directory. So only test accounts get a Rename here.
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  // 0167 · a password for someone without a Byblos Vista account: the REAL
  // user a super admin (the API also refuses while viewing as someone).
  const qc = useQueryClient();
  const mayPassword = editorIsSuperAdmin;
  const [passwordFor, setPasswordFor] = useState<AdminUserItem | null>(null);
  // 0258 · who may connect Claude or ChatGPT to OBI, and what it reads: super
  // admins only (the API also refuses a change made as someone else).
  const aiAccess = editorIsSuperAdmin;
  const aiQ = useQuery({ queryKey: ['admin-ai-access'], queryFn: listAiAccess, enabled: aiAccess });
  const aiBy = useMemo(() => new Map((aiQ.data?.items ?? []).map((a) => [a.principal_id, a])), [aiQ.data]);
  const [aiFor, setAiFor] = useState<AdminUserItem | null>(null);
  // 0261 · who works the requests people send with Komobi: super admins only.
  const teamQ = useQuery({ queryKey: ['innovation-team'], queryFn: listInnovationTeam, enabled: editorIsSuperAdmin });
  const teamSave = useMutation({
    mutationFn: (v: { id: string; on: boolean }) => setInnovationTeam(v.id, v.on),
    onSuccess: (r) => {
      qc.setQueryData(['innovation-team'], r);
      void qc.invalidateQueries({ queryKey: ['holo'] });
    },
  });
  const cols = (canAdjust ? 9 : 8) + (aiAccess ? 2 : 0);
  return (
    <div className="table-wrap">
      {teamSave.isError && <p className="snooze-err" role="alert"><Icon name="alert-circle" size={12} />{teamSave.error.message}</p>}
      <table className="ct">
        <thead>
          <tr>
            <th>User</th><th>Role</th><th>Status</th><th>Super admin</th>
            {editorIsSuperAdmin && <th title="Reads and answers what people send with Komobi. It changes nothing else the person can do.">Innovation Team</th>}
            <th>Last sign-in</th>
            <th title="The clients this person looks after. Their work orders count as theirs on the Sales dashboard and wherever the role says Only theirs.">Clients</th>
            <th title="The most this person may send to a client on their own. Above it they submit the quote for approval and a Team Lead sends it.">Quote limit</th>
            {canAdjust && <th>Permissions</th>}
            {aiAccess && <th title="Whether this person may connect their own Claude or ChatGPT to OBI, and what it can read. It never changes anything.">AI access</th>}
            <th />
          </tr>
        </thead>
        <tbody>
          {loading && <tr className="ct-empty"><td colSpan={cols}>Loading users…</td></tr>}
          {error && !loading && (
            <tr className="ct-empty"><td colSpan={cols}>Could not load users. Is the API running on :5174?</td></tr>
          )}
          {items.map((u) => {
            const isSelf = u.id === selfId;
            const status = STATUS_COPY[u.status];
            const off = u.status === 'disabled';
            const open = adjusting === u.id;
            const clientsOpen = clientsFor === u.id;
            // A super admin's row is changed by super admins only (W4-1): the
            // API refuses a role or status change from anyone else.
            const ringLock = u.is_super_admin && !editorIsSuperAdmin
              ? "Only a super admin can change a super admin's account"
              : null;
            // #18 · nobody changes their own role, status, clients or
            // permissions (the API answers 403 SELF_EDIT).
            const selfLock = isSelf ? SELF_EDIT_MESSAGE : null;
            const rowLock = selfLock ?? ringLock;
            return (
              <UserRows key={u.id} open={open || clientsOpen}>
                <tr className={off ? 'is-dim' : undefined}>
                  <td>
                    <div className="site">
                      <strong>
                        <span className="side-avatar sm" aria-hidden="true">{initialsOf(u.name)}</span>
                        {u.name}
                        {isSelf && <span className="chip chip-sm">You</span>}
                      </strong>
                      <small>{u.email ?? '—'}</small>
                      {isTestAccountEmail(u.email) && canAssignClients && (
                        renaming?.id === u.id ? (
                          <form
                            className="confirm-row"
                            onSubmit={(e) => {
                              e.preventDefault();
                              const next = renaming.name.trim();
                              if (next && next !== u.name) onChange(u.id, { name: next });
                              setRenaming(null);
                            }}
                          >
                            <input className="fld sm" autoFocus maxLength={120} aria-label={`New name for ${u.name}`}
                              value={renaming.name} onChange={(e) => setRenaming({ id: u.id, name: e.target.value })}
                              onKeyDown={(e) => { if (e.key === 'Escape') setRenaming(null); }} />
                            <button type="submit" className="linkbtn" disabled={busy || !renaming.name.trim()}>Save</button>
                            <button type="button" className="linkbtn" onClick={() => setRenaming(null)}>Cancel</button>
                          </form>
                        ) : (
                          <button type="button" className="linkbtn" disabled={busy || off}
                            title="Change this test account's name"
                            onClick={() => setRenaming({ id: u.id, name: u.name })}>
                            <Icon name="pencil" size={12} />
                            Rename
                          </button>
                        )
                      )}
                    </div>
                  </td>
                  <td>
                    <select className="fld sm" value={u.role ?? ''} disabled={busy || off || rowLock !== null}
                      title={rowLock ?? undefined}
                      aria-label={`Role for ${u.name}`} onChange={(e) => onChange(u.id, { role: e.target.value })}>
                      {roles.map((r) => {
                        // #18 · a role that grants more than the editor holds
                        // cannot be handed out (403 GRANT_EXCEEDS_OWN).
                        const over = r.code !== u.role && !editorAssignsAnyRole
                          && (r.hidden ? Boolean(r.grants_more) : grantsExceeding(editorPerms, editorIsSuperAdmin, r.permissions).length > 0);
                        return (
                          <option key={r.code} value={r.code} disabled={over}>
                            {r.label}{over ? ' — grants more than you hold' : ''}
                          </option>
                        );
                      })}
                    </select>
                  </td>
                  <td><span className={`pill pill-${status.tone}`} title={status.hint}>{status.label}</span></td>
                  <td>
                    {/* Off for yourself and for anyone who is not a super
                        admin themselves (W4-1): the server refuses both, so a
                        live checkbox here would only produce an error. */}
                    <label
                      className="sw sm"
                      title={isSelf ? SELF_EDIT_MESSAGE : superLock ?? undefined}
                    >
                      <input type="checkbox" checked={u.is_super_admin} disabled={busy || isSelf || off || superLock !== null}
                        onChange={(e) => onChange(u.id, { is_super_admin: e.target.checked })} />
                      <span className="sw-track" aria-hidden="true" />
                      <span className="sr">Super admin</span>
                    </label>
                  </td>
                  {editorIsSuperAdmin && (
                    <td>
                      {isTestAccountEmail(u.email) ? (
                        <span className="faint" title="A test account cannot be on the team">—</span>
                      ) : (
                        <label className="sw sm" title={off ? 'This account is disabled' : undefined}>
                          <input type="checkbox" checked={teamQ.data?.ids.includes(u.id) ?? false}
                            disabled={!teamQ.data || teamSave.isPending || (off && !teamQ.data.ids.includes(u.id))}
                            onChange={(e) => teamSave.mutate({ id: u.id, on: e.target.checked })} />
                          <span className="sw-track" aria-hidden="true" />
                          <span className="sr">Innovation Team: {u.name}</span>
                        </label>
                      )}
                    </td>
                  )}
                  <td>{u.last_login_at ? new Date(u.last_login_at).toLocaleDateString('en-US', { timeZone: OBI_TIME_ZONE }) : 'Never'}</td>
                  <td>
                    {/* 0072 · the person's book. A super admin sees every
                        client already, so there is nothing to assign. */}
                    {u.is_super_admin ? (
                      <span className="faint" title="A super admin sees every client's work orders">All clients</span>
                    ) : (
                      <span className="user-clients-cell">
                        {u.clients.slice(0, 3).map((c) => (
                          <span key={c.id} className="chip chip-sm" title={c.name}>{c.name}</span>
                        ))}
                        {u.clients.length > 3 && (
                          <span className="chip chip-sm chip-outline" title={u.clients.slice(3).map((c) => c.name).join(', ')}>
                            +{u.clients.length - 3} more
                          </span>
                        )}
                        {u.clients.length === 0 && !canAssignClients && <span className="faint">None</span>}
                        {canAssignClients && (
                          <button
                            type="button"
                            className="linkbtn"
                            disabled={off || selfLock !== null}
                            aria-expanded={clientsOpen}
                            title={selfLock ?? "Pick the clients whose work orders count as this person's"}
                            onClick={() => onClients(u.id)}
                          >
                            <Icon name="briefcase" size={12} />
                            {clientsOpen ? 'Close' : u.clients.length === 0 ? 'Assign' : 'Edit'}
                          </button>
                        )}
                      </span>
                    )}
                  </td>
                  <td>
                    <QuoteLimitCell user={u} canEdit={canAssignClients} lock={off ? 'This account is disabled' : rowLock} />
                  </td>
                  {canAdjust && (
                    <td>
                      {u.is_super_admin ? (
                        <span className="confirm-row">
                          <span className="faint" title="A super admin already has every permission">Everything</span>
                          {mayPassword && (
                            <button type="button" className="linkbtn" title="Sign in without a Byblos Vista account: a password set here"
                              onClick={() => setPasswordFor(u)}>
                              <Icon name="lock" size={12} />
                              {u.has_password ? 'Password' : 'Set password'}
                            </button>
                          )}
                        </span>
                      ) : (
                        <span className="confirm-row">
                          <button
                            type="button"
                            className="linkbtn"
                            disabled={off || selfLock !== null}
                            aria-expanded={open}
                            title={selfLock ?? 'Allow or deny things for this person specifically, on top of their role'}
                            onClick={() => onAdjust(u.id)}
                          >
                            <Icon name="user-cog" size={12} />
                            {open ? 'Close' : 'Adjust'}
                          </button>
                          {u.has_overrides && (
                            <span className="pill chip-adjusted" title="Has permissions set beyond the role">
                              Adjusted
                            </span>
                          )}
                          {mayPassword && !isTestAccountEmail(u.email) && (
                            <button
                              type="button"
                              className="linkbtn"
                              title="Sign in without a Byblos Vista account: a password set here"
                              onClick={() => setPasswordFor(u)}
                            >
                              <Icon name="lock" size={12} />
                              {u.has_password ? 'Password' : 'Set password'}
                            </button>
                          )}
                          {u.has_password && <span className="pill" title="Signs in with a password">Password</span>}
                        </span>
                      )}
                    </td>
                  )}
                  {aiAccess && (
                    <td>
                      {isTestAccountEmail(u.email) ? (
                        <span className="faint" title="A test account cannot connect an AI app">—</span>
                      ) : (
                        <button type="button" className="linkbtn" disabled={off} onClick={() => setAiFor(u)}
                          title="Choose whether this person may connect Claude or ChatGPT to OBI, and what it can read">
                          <Icon name="sparkle" size={12} />
                          {aiBy.get(u.id)?.enabled ? `On · ${aiBy.get(u.id)?.connections ? `${aiBy.get(u.id)?.connections} connected` : 'not connected yet'}` : 'Off'}
                        </button>
                      )}
                    </td>
                  )}
                  <td className="num">
                    {off ? (
                      <button type="button" className="linkbtn" disabled={busy || rowLock !== null}
                        title={rowLock ?? undefined}
                        onClick={() => onChange(u.id, { status: 'invited' })}>Re-enable</button>
                    ) : (
                      <button type="button" className="linkbtn is-danger" disabled={busy || rowLock !== null}
                        title={rowLock ?? 'Blocks sign-in and ends every live session'}
                        onClick={() => onChange(u.id, { status: 'disabled' })}>Disable</button>
                    )}
                  </td>
                </tr>
                {open && (
                  <tr className="user-adjust-row">
                    <td colSpan={cols}>
                      <UserAdjustPanel user={u} tree={tree} limited={!editorIsSuperAdmin} onClose={() => onAdjust(u.id)} />
                    </td>
                  </tr>
                )}
                {clientsOpen && (
                  <tr className="user-adjust-row">
                    <td colSpan={cols}>
                      <UserClientsPanel user={u} onClose={() => onClients(u.id)} />
                    </td>
                  </tr>
                )}
              </UserRows>
            );
          })}
        </tbody>
      </table>
      {aiFor && <AiAccessDialog user={aiFor} onClose={() => setAiFor(null)} />}
      {passwordFor && (
        <SetPasswordDialog
          user={passwordFor}
          onClose={() => setPasswordFor(null)}
          onSaved={() => void qc.invalidateQueries({ queryKey: ['admin-users'] })}
        />
      )}
    </div>
  );
}

/** 0143 · how much this person may send to a client on their own: their
    own figure, else their role's default (an ATL $5,000), else no limit.
    Admin › Users edit sets a figure or goes back to the role's default. */
function QuoteLimitCell({ user, canEdit, lock }: { user: AdminUserItem; canEdit: boolean; lock: string | null }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (limit: number | null) => setUserQuoteSendLimit(user.id, limit),
    onSuccess: () => {
      setDraft(null);
      setErr(null);
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (e: unknown) => setErr(e instanceof Error ? e.message : 'Could not save the limit'),
  });
  if (user.is_super_admin) {
    return <span className="faint" title="A super admin sends any quote">No limit</span>;
  }
  const roleDefault = roleQuoteSendLimit(user.role);
  const own = user.quote_send_limit;
  const effective = own ?? roleDefault;
  const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (draft !== null) {
    const n = Number(draft);
    const valid = draft.trim() !== '' && Number.isFinite(n) && n >= 0;
    return (
      <form className="confirm-row" onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate(n); }}>
        <input
          className="fld sm"
          type="number"
          min={0}
          step={100}
          autoFocus
          style={{ width: 110 }}
          aria-label={`Quote limit for ${user.name}`}
          value={draft}
          onChange={(e) => setDraft(numericInputValue(e.target.value, { money: true }))}
          onKeyDown={(e) => { if (e.key === 'Escape') setDraft(null); }}
        />
        <button type="submit" className="linkbtn" disabled={!valid || save.isPending}>Save</button>
        {own !== null && (
          <button
            type="button"
            className="linkbtn"
            disabled={save.isPending}
            title={roleDefault === null ? 'Back to no limit, as the role has none' : `Back to the role's ${money(roleDefault)}`}
            onClick={() => save.mutate(null)}
          >
            Use role default
          </button>
        )}
        <button type="button" className="linkbtn" onClick={() => setDraft(null)}>Cancel</button>
        {err && <span className="composer-err" role="alert">{err}</span>}
      </form>
    );
  }
  return (
    <span className="confirm-row">
      <span title={own !== null ? 'Set for this person' : effective !== null ? "The role's default" : undefined}>
        {effective === null ? <span className="faint">No limit</span> : money(effective)}
        {own === null && effective !== null && <small className="faint"> (role)</small>}
      </span>
      {canEdit && (
        <button
          type="button"
          className="linkbtn"
          disabled={lock !== null}
          title={lock ?? 'Set how much this person may send to a client on their own'}
          onClick={() => setDraft(String(effective ?? ''))}
        >
          <Icon name="pencil" size={12} />
          {own === null ? 'Set' : 'Edit'}
        </button>
      )}
    </span>
  );
}

/** A row and its optional adjustment row, as one keyed unit. */
function UserRows({ children }: { open: boolean; children: React.ReactNode }) {
  return <>{children}</>;
}

/** 0072 · the clients assigned to one person: every client record as a
    tickable list, saved as a whole. For the sales team this IS their view —
    the Sales dashboard counts the work orders of exactly these clients; for
    anyone on "Only theirs" it widens the book the way an entity tick does. */
function UserClientsPanel({ user, onClose }: { user: AdminUserItem; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['clients', { show: 'all', for: 'assign' }],
    queryFn: () => listClients({ show: 'all' }),
    staleTime: 60 * 1000,
    retry: 0,
  });
  const [picked, setPicked] = useState<Set<string>>(() => new Set(user.clients.map((c) => c.id)));
  const [find, setFind] = useState('');
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (ids: string[]) => setUserClients(user.id, ids),
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (e: Error) => setError(e.message || 'Could not save.'),
  });

  const all = q.data?.items ?? [];
  const needle = find.trim().toLowerCase();
  const shown = needle ? all.filter((c) => c.name.toLowerCase().includes(needle) || (c.code ?? '').toLowerCase().includes(needle)) : all;
  const saved = new Set(user.clients.map((c) => c.id));
  const dirty = picked.size !== saved.size || [...picked].some((id) => !saved.has(id));
  const first = user.name.split(' ')[0];

  const toggle = (id: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="user-adjust">
      <div className="user-adjust-head">
        <Icon name="briefcase" size={14} />
        <span>
          Clients for <b>{user.name}</b>. Work orders for the ticked clients count as {first}’s — on the Sales
          dashboard, and anywhere their role shows only their own work orders.
        </span>
      </div>
      {error && (
        <div className="callout callout-lock" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}
      <div className="user-clients-tools">
        <input
          className="fld sm"
          type="search"
          placeholder="Find a client…"
          value={find}
          onChange={(e) => setFind(e.target.value)}
          aria-label="Find a client"
        />
        <span className="faint">{picked.size} of {all.length} ticked</span>
        {picked.size > 0 && (
          <button type="button" className="linkbtn" disabled={save.isPending} onClick={() => setPicked(new Set())}>
            Untick all
          </button>
        )}
      </div>
      {q.isLoading ? (
        <div className="adm-empty"><b>Loading clients…</b></div>
      ) : q.isError ? (
        <div className="adm-empty"><b>Could not load the client list.</b></div>
      ) : all.length === 0 ? (
        <div className="adm-empty"><b>No client records yet.</b> Clients appear here once a work order or a site names one.</div>
      ) : (
        <div className="user-clients-list" role="group" aria-label={`Clients for ${user.name}`}>
          {shown.map((c) => (
            <label key={c.id} className={c.is_active ? undefined : 'is-faint'} title={c.is_active ? c.name : `${c.name} · inactive`}>
              <input type="checkbox" checked={picked.has(c.id)} disabled={save.isPending} onChange={() => toggle(c.id)} />
              <span>{c.name}{c.code ? ` · ${c.code}` : ''}{c.is_active ? '' : ' (inactive)'}</span>
            </label>
          ))}
          {shown.length === 0 && <span className="faint">Nothing matches “{find}”.</span>}
        </div>
      )}
      <div className="role-save">
        <span className="faint">{dirty ? 'Unsaved changes' : 'Saved'}</span>
        <button type="button" className="btn" onClick={onClose}>Close</button>
        <button type="button" className="btn" disabled={!dirty || save.isPending} onClick={() => setPicked(new Set(saved))}>
          Discard
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!dirty || save.isPending}
          onClick={() => save.mutate([...picked])}
        >
          <Icon name="check" size={14} />
          {save.isPending ? 'Saving…' : 'Save clients'}
        </button>
      </div>
    </div>
  );
}

/** The per-person override editor (0015). Everything unset comes from the
    role; a cell set here wins over the role wherever it is set. */
function UserAdjustPanel({
  user, tree, limited, onClose,
}: {
  user: AdminUserItem;
  tree: PermNode[];
  /** Not a super admin: they can give only what they have themselves. */
  limited: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['user-permissions', user.id],
    queryFn: () => getUserPermissions(user.id),
    retry: 0,
  });
  const [draft, setDraft] = useState<PermMap | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (q.data) setDraft(q.data.overrides);
  }, [q.data]);

  const save = useMutation({
    mutationFn: (overrides: PermMap) => setUserPermissions(user.id, overrides),
    onSuccess: (res) => {
      setError(null);
      qc.setQueryData(['user-permissions', user.id], res);
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (e: Error) => setError(e.message || 'Could not save.'),
  });

  const saved = q.data?.overrides ?? {};
  const dirty = draft !== null && !same(draft, saved);

  return (
    <div className="user-adjust">
      <div className="user-adjust-head">
        <Icon name="user-cog" size={14} />
        <span>
          Adjusting <b>{user.name}</b> · role <b>{user.role_label ?? user.role ?? '—'}</b>. Faded cells
          are what the role gives; click one to set it for {user.name.split(' ')[0]} alone.
          {limited && ' You can only give what you have yourself.'}
        </span>
      </div>
      {error && (
        <div className="callout callout-lock" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}
      {q.isLoading || draft === null ? (
        <div className="adm-empty"><b>Loading permissions…</b></div>
      ) : q.isError ? (
        <div className="adm-empty"><b>Could not load this person’s permissions.</b></div>
      ) : (
        <PermissionMatrix
          tree={tree}
          value={draft}
          onChange={setDraft}
          base={q.data?.role_permissions ?? {}}
          baseLabel={`from the ${user.role_label ?? user.role ?? 'role'} role`}
          disabled={save.isPending}
        />
      )}
      <div className="role-save">
        <span className="faint">{dirty ? 'Unsaved adjustments' : 'Saved'}</span>
        <button type="button" className="btn" onClick={onClose}>Close</button>
        <button type="button" className="btn" disabled={!dirty || save.isPending} onClick={() => setDraft(saved)}>
          Discard
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!dirty || save.isPending || draft === null}
          onClick={() => draft && save.mutate(draft)}
        >
          <Icon name="check" size={14} />
          {save.isPending ? 'Saving…' : 'Save adjustments'}
        </button>
      </div>
    </div>
  );
}

// ── Role card ────────────────────────────────────────────────────────────────

function RoleCard({
  role, tree, busy, readOnly, canDelete, onSave, onDelete,
}: {
  role: RoleRecord;
  tree: PermNode[];
  busy: boolean;
  readOnly: boolean;
  canDelete: boolean;
  onSave: (permissions: PermMap) => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<PermMap>(role.permissions);
  const [confirming, setConfirming] = useState(false);

  // A save (or somebody else's) refreshes the role; follow it unless the
  // operator is mid-edit, in which case their draft is the newer truth.
  useEffect(() => {
    setDraft((d) => (same(d, role.permissions) || !open ? role.permissions : d));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role.permissions]);

  const dirty = !same(draft, role.permissions);
  const granted = Object.values(role.permissions).reduce((n, g) => n + Object.keys(g).length, 0);

  return (
    <section className={`card role-card${open ? ' is-open' : ''}`}>
      <div
        className="card-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
      >
        <div className="role-head-main">
          <Icon name={open ? 'chev-d' : 'chev-r'} size={14} />
          {role.is_system && <Icon name="lock" size={12} />}
          <h3 className="card-title">{role.label}</h3>
          <code className="rolecode">{role.code}</code>
          {role.description && <span className="role-sub">{role.description}</span>}
        </div>
        <div className="role-actions" onClick={(e) => e.stopPropagation()}>
          <span className="faint">
            {role.user_count === 0 ? 'No users' : `${role.user_count} user${role.user_count === 1 ? '' : 's'}`}
            {' · '}
            {granted === 0 ? 'nothing granted' : `${granted} setting${granted === 1 ? '' : 's'}`}
          </span>
          {readOnly && <span className="faint" title={ROLE_EDIT_MESSAGE}>View only</span>}
          {canDelete && (role.is_system ? (
            <span className="faint" title="Built-in roles are referenced by the seed and by migrations">
              Built-in
            </span>
          ) : confirming ? (
            <span className="confirm-row">
              <button type="button" className="linkbtn" onClick={() => setConfirming(false)}>Cancel</button>
              <button type="button" className="linkbtn is-danger" disabled={busy}
                onClick={() => { onDelete(); setConfirming(false); }}>Confirm</button>
            </span>
          ) : (
            <button type="button" className="linkbtn is-danger" disabled={busy}
              title={role.user_count > 0 ? 'Move its users to another role first' : 'Delete this role'}
              onClick={() => setConfirming(true)}>Delete</button>
          ))}
        </div>
      </div>

      {open && (
        <div className="role-body">
          <PermissionMatrix tree={tree} value={draft} onChange={setDraft} disabled={busy || readOnly} />
          {!readOnly && (
            <div className="role-save">
              <span className="faint">{dirty ? 'Unsaved changes' : 'Saved'}</span>
              <button type="button" className="btn" disabled={!dirty || busy} onClick={() => setDraft(role.permissions)}>
                Discard
              </button>
              <button type="button" className="btn btn-primary" disabled={!dirty || busy} onClick={() => onSave(draft)}>
                <Icon name="check" size={14} />
                {busy ? 'Saving…' : 'Save role'}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

// ── Forms ────────────────────────────────────────────────────────────────────

function InviteForm({ roles, busy, canGrantSuper, onCancel, onSubmit }: {
  roles: RoleRecord[];
  busy: boolean;
  /** W4-1 · only a super admin (the REAL signed-in user) may invite one; for
      anyone else the field is not drawn and the body never carries the key. */
  canGrantSuper: boolean;
  onCancel: () => void;
  onSubmit: (v: { email: string; name: string; role: string; is_super_admin?: boolean }) => void;
}) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [superAdmin, setSuperAdmin] = useState(false);

  const effectiveRole = role || roles[0]?.code || '';
  const emailOk = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());
  const valid = emailOk && name.trim().length > 0 && effectiveRole !== '';

  return (
    <section className="card adm-form">
      <div className="card-head">
        <h3 className="card-title">Invite a user</h3>
        <span className="card-meta"><span className="req" aria-hidden="true">*</span> required</span>
      </div>
      <div className="card-pad">
        <div className="frow">
          <div className="field">
            <label className="lbl" htmlFor="inv-email">Work email <span className="req">*</span></label>
            <input className="fld" id="inv-email" type="email"
              value={email} onChange={(e) => setEmail(e.target.value)} />
            <span className="hint">Must match their Microsoft account exactly — this is what sign-in checks. A byblosvista.com account needs no invitation: it enrols itself as OM Under Probation on first sign-in, and you change the role here.</span>
          </div>
          <div className="field">
            <label className="lbl" htmlFor="inv-name">Full name <span className="req">*</span></label>
            <input className="fld" id="inv-name" type="text"
              value={name} onChange={(e) => setName(e.target.value)} />
            <span className="hint">Microsoft replaces this with their directory name on first sign-in.</span>
          </div>
        </div>
        <div className="frow">
          <div className="field">
            <label className="lbl" htmlFor="inv-role">Role</label>
            <select className="fld" id="inv-role" value={effectiveRole} onChange={(e) => setRole(e.target.value)}>
              {roles.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            </select>
          </div>
          {/* W4-1 · drawn for a super admin only; anyone else's invitation
              never mentions the flag, so the API has nothing to refuse. */}
          {canGrantSuper && (
            <div className="field">
              <span className="lbl">Super admin</span>
              <label className="sw">
                <input type="checkbox" checked={superAdmin} onChange={(e) => setSuperAdmin(e.target.checked)} />
                <span className="sw-track" aria-hidden="true" />
                <span>Every permission, the admin console, and view as anyone</span>
              </label>
            </div>
          )}
        </div>
        <div className="sheet-f">
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!valid || busy}
            onClick={() => onSubmit({
              email: email.trim(),
              name: name.trim(),
              role: effectiveRole,
              ...(canGrantSuper ? { is_super_admin: superAdmin } : {}),
            })}>
            <Icon name="user-plus" size={14} />
            {busy ? 'Inviting…' : 'Send invitation'}
          </button>
        </div>
      </div>
    </section>
  );
}

function RoleForm({ roles, tree, busy, onCancel, onSubmit }: {
  roles: RoleRecord[];
  tree: PermNode[];
  busy: boolean;
  onCancel: () => void;
  onSubmit: (v: { label: string; description: string | null; permissions: PermMap }) => void;
}) {
  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const [permissions, setPermissions] = useState<PermMap>({});
  const [copyFrom, setCopyFrom] = useState('');

  const valid = label.trim().length >= 2;
  // Mirrors the server's normalizeCode so the operator sees the identifier they
  // will actually get before they commit to it.
  const code = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

  return (
    <section className="card adm-form">
      <div className="card-head">
        <h3 className="card-title">New role</h3>
        <span className="card-meta">Assignable immediately after saving</span>
      </div>
      <div className="card-pad">
        <div className="frow">
          <div className="field">
            <label className="lbl" htmlFor="role-label">Name <span className="req">*</span></label>
            <input className="fld" id="role-label" type="text"
              value={label} onChange={(e) => setLabel(e.target.value)} />
            <span className="hint">
              Code: <code className="rolecode">{code || '—'}</code> — generated from the name, stored on each user.
            </span>
          </div>
          <div className="field">
            <label className="lbl" htmlFor="role-desc">Description <span className="opt">optional</span></label>
            <input className="fld" id="role-desc" type="text" placeholder="What this role is responsible for"
              value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
        </div>

        <div className="frow">
          <div className="field">
            <label className="lbl" htmlFor="role-copy">Start from</label>
            <select
              className="fld"
              id="role-copy"
              value={copyFrom}
              onChange={(e) => {
                setCopyFrom(e.target.value);
                const src = roles.find((r) => r.code === e.target.value);
                setPermissions(src ? { ...src.permissions } : {});
              }}
            >
              <option value="">Nothing — grant from scratch</option>
              {roles.map((r) => <option key={r.code} value={r.code}>Copy of {r.label}</option>)}
            </select>
            <span className="hint">Copies that role’s settings as a starting point; the two stay independent afterwards.</span>
          </div>
        </div>

        <div className="field">
          <span className="lbl">Permissions</span>
          <PermissionMatrix tree={tree} value={permissions} onChange={setPermissions} disabled={busy} />
        </div>

        <div className="sheet-f">
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!valid || busy}
            onClick={() => onSubmit({ label: label.trim(), description: description.trim() || null, permissions })}>
            <Icon name="plus" size={14} />
            {busy ? 'Creating…' : 'Create role'}
          </button>
        </div>
      </div>
    </section>
  );
}
