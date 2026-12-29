// Routes: Admin Studio. Every route here is gated on the permission tree
// (0015): `admin/<section>` view for reads, edit for writes. Super admins hold
// every permission; any role can be granted a section from the Roles screen.
//
//   Users        GET/POST  /admin/users · PATCH /admin/users/:id · POST /admin/users/:id/disable
//                          (`is_super_admin` in the body, and any change to a
//                          super admin's row, need a super admin — W4-1)
//                GET/PUT   /admin/users/:id/permissions   (super admins, or Users › Adjust permissions)
//   Roles        GET/POST  /admin/roles · PATCH/DELETE /admin/roles/:id
//   Permissions  GET       /admin/permission-fields  (the whole catalogue, for the editor)
//   Fields       GET       /admin/fields
//   Workflow     GET       /admin/workflow · POST/PATCH/DELETE /admin/workflow/statuses[/:id]
//                          POST/PATCH/DELETE /admin/workflow/groups[/:code]
//   Trash        GET       /admin/trash · POST /admin/trash/:id/restore
//                POST      /admin/trash/restore {ids} · /admin/trash/delete {ids} (super admins)
//   Settings     GET       /admin/settings
//
// The gate is applied per-route rather than at registration so each 403 can say
// which permission was missing.

import { round2 } from '../validation.js';
import { easternDay } from '@theone/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ROLE_EDIT_MESSAGE,
  ROLE_EDIT_RESTRICTED_CODE,
  USERS_ADJUST_PERM_KEY,
  WO_CREATE_MODES,
  adminPermKey,
  grantsExceeding,
  mayAdjustUsers,
  mayAssignAnyRole,
  mayEditRole,
  mayOpenRoles,
  maySeeRole,
  permAllows,
  type PermAction,
  type PermissionSet,
} from '@theone/shared';
import { ApiError, parse } from '../errors.js';
import { unauthorized } from '../services/auth.js';
import {
  assertMaySetSuperAdmin,
  disableUser,
  getUserClients,
  getUserPermissions,
  inviteUser,
  listUsers,
  setUserClients,
  setUserQuoteSendLimit,
  setUserPermissions,
  updateUser,
} from '../services/users.js';
import { createRole, deleteRole, getRole, listRoles, updateRole } from '../services/roles.js';
import { allowFor, requirePerm } from '../services/permissions.js';
import { getFieldCatalogue } from '../services/woFields.js';
import { listDashboardPermInfo } from '../services/dashboards.js';
import { listFieldDefs, listWorkflow, listTrash, restoreTask, restoreTasks, purgeTasks, getSettings } from '../services/adminMeta.js';
import { createFieldDef, updateFieldDef, reorderFieldDefs, FIELD_DEF_TYPES } from '../services/fieldDefs.js';
import {
  createStatus,
  createStatusGroup,
  deleteStatus,
  deleteStatusGroup,
  listStatusGroups,
  renameStatusGroup,
  updateStatus,
} from '../services/statusAdmin.js';
import { assertIdsInScope, entityOnlyScope } from '../services/woScope.js';
import { clientNameFilter, fieldsForActor } from '../services/woFieldScope.js';
import { listAuditLog, exportAuditCsv } from '../services/auditLog.js';
import { deleteCicoMethod, listCicoMethods, setCicoMethod } from '../services/visits.js';
import { deleteHoliday, listHolidays, setHoliday } from '../services/holidays.js';
import { actingPrincipalFromRequest, permissionSubject } from '../services/activity.js';
import { retrySharePoint, saveSharePointSettings, sharePointOverview, testSharePoint } from '../services/sharepoint.js';
import {
  createApprovalTier,
  deleteApprovalTier,
  listApprovalTiers,
  updateApprovalTier,
} from '../services/approvalTiers.js';
import { APPROVAL_TIER_KINDS, MONEY_MAX, isClosedEntity, TRASH_RESTORE_REFUSED, mayRestoreFromTrash } from '@theone/shared';
import { logAdminEvent, logExport } from '../services/adminAudit.js';
import {
  createAutomation,
  deleteAutomation,
  listAutomations,
  listRuns,
  updateAutomation,
} from '../services/automations.js';
import { filterSetSchema } from './views.js';
import { assertRealSuperAdmin, setUserPassword } from '../services/passwordAccounts.js';

type AdminSection =
  | 'users'
  | 'roles'
  | 'settings'
  | 'automations'
  | 'fields'
  | 'themes'
  | 'audit'
  | 'trash';

function requireAdmin(req: FastifyRequest, section: AdminSection, action: PermAction = 'view'): string {
  if (!req.auth) throw unauthorized();
  // D6 (UAT round 1, Wave B): viewing as someone shows their rights here too —
  // the gate reads the person being viewed (`permissionSubject`), so a super
  // admin viewing as an OM sees the console the OM sees, and since 0088 makes
  // the changes the OM could make, no more. The id returned is the person
  // being acted as (D6); whatever the request logs is re-signed to the human
  // at the keyboard, with viewing_as_id, by migration 0088's trigger.
  requirePerm(
    permissionSubject(req),
    adminPermKey(section),
    action,
    action === 'view'
      ? `Admin › ${section} is not available to you`
      : `You cannot make changes in Admin › ${section}`,
  );
  return permissionSubject(req).id;
}

/** The per-user override editor: super admins, or whoever has Users › Adjust
    permissions ticked (2026-12-29) — a plain Users grant does not unlock it.
    D6: while viewing as someone it is THEIR answer that counts. */
function requireAdjuster(req: FastifyRequest): ReturnType<typeof writer> {
  const w = writer(req);
  if (!mayAdjustUsers(w.perms, w.isSuperAdmin)) {
    throw new ApiError('FORBIDDEN', 'You cannot adjust one person’s permissions', { required: USERS_ADJUST_PERM_KEY });
  }
  return w;
}

/** What only a super admin may do. D6: the viewed person's flag. */
function requireSuperAdmin(req: FastifyRequest): string {
  if (!req.auth) throw unauthorized();
  if (!permissionSubject(req).isSuperAdmin) {
    throw new ApiError('FORBIDDEN', 'Only a super admin can adjust one person’s permissions', {
      required: 'is_super_admin',
    });
  }
  return permissionSubject(req).id;
}

/** W4-1 · whether the person acting is a super admin. Granting or removing
    `is_super_admin` on POST/PATCH /admin/users needs it
    (`assertMaySetSuperAdmin` refuses otherwise), and so does any change to a
    super admin's row — PATCH and the disable route hand the flag to the
    service, which checks the target. While viewing as someone it is THEIR
    flag (D6, 0088): viewing as an HR person grants what HR may grant, never
    the super admin's own ring. Only a super admin can view as anyone, so this
    is never wider than the person signed in. */
function isActingSuperAdmin(req: FastifyRequest): boolean {
  if (!req.auth) throw unauthorized();
  return permissionSubject(req).isSuperAdmin;
}

/** #18 · the person acting as the rights checks of a write read them: their
    own tree, flag and role — the viewed person's while viewing as (D6), so
    "nobody raises their own rights" holds for them too. */
function writer(req: FastifyRequest): { id: string; isSuperAdmin: boolean; role: string | null; perms: PermissionSet } {
  if (!req.auth) throw unauthorized();
  const u = permissionSubject(req);
  return { id: u.id, isSuperAdmin: u.isSuperAdmin, role: u.role, perms: u.perms };
}

/** Admin › Roles writes: the ticks decide (`mayEditRole`, 2026-12-29) — Roles ›
    Edit, or that one role's row; `code` null = create or delete. The service
    refuses a grant the editor does not hold. */
function requireRoleEditor(req: FastifyRequest, code: string | null): string {
  const w = writer(req);
  if (!mayEditRole(w, code)) {
    throw new ApiError('FORBIDDEN', ROLE_EDIT_MESSAGE, { code: ROLE_EDIT_RESTRICTED_CODE });
  }
  return w.id;
}

const idParams = z.object({ id: z.string().uuid() });

// ── Users ────────────────────────────────────────────────────────────────────

const inviteSchema = z
  .object({
    email: z.string().trim().email().max(254),
    name: z.string().trim().min(1).max(120),
    role: z.string().trim().min(1),
    is_super_admin: z.boolean().optional(),
  })
  .strict();

const updateUserSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    role: z.string().trim().min(1).optional(),
    is_super_admin: z.boolean().optional(),
    status: z.enum(['invited', 'active', 'disabled']).optional(),
  })
  .strict();

// path → {view?, create?, edit?, delete?, approve?}. Shaped here; the service
// normalises (drops empties, ignores non-booleans) before it stores anything.
const permMapSchema = z.record(
  z.string().min(1).max(400),
  z
    .object({
      view: z.boolean().optional(),
      create: z.boolean().optional(),
      edit: z.boolean().optional(),
      delete: z.boolean().optional(),
      approve: z.boolean().optional(),
    })
    .strict(),
);

const userPermissionsSchema = z.object({ overrides: permMapSchema }).strict();

// ── Roles ────────────────────────────────────────────────────────────────────

const createRoleSchema = z
  .object({
    code: z.string().trim().max(40).optional(),
    label: z.string().trim().min(2).max(60),
    description: z.string().trim().max(500).nullable().optional(),
    permissions: permMapSchema.optional(),
    // Legacy spellings, still accepted and folded into the tree.
    can_edit_quote: z.boolean().optional(),
    can_approve_quote: z.boolean().optional(),
    can_manage_users: z.boolean().optional(),
    can_edit_wo_fields: z.boolean().optional(),
    can_view_field_history: z.boolean().optional(),
  })
  .strict();

const updateRoleSchema = createRoleSchema.partial().strict();

export default async function adminRoutes(app: FastifyInstance): Promise<void> {
  // ── Users ──────────────────────────────────────────────────────────────────
  app.get('/admin/users', async (req) => {
    requireAdmin(req, 'users');
    // By entity: a person's clients from another entity are not named.
    const sees = await clientNameFilter(permissionSubject(req));
    return { items: (await listUsers()).map((u) => ({ ...u, clients: u.clients.filter((c) => sees(c.name)) })) };
  });

  // W4-1 · `is_super_admin` is accepted from a super admin only — the person
  // acting (the viewed person while viewing as), consistent with requireAdmin.
  app.post('/admin/users', async (req, reply) => {
    const actorId = requireAdmin(req, 'users', 'edit');
    const body = parse(inviteSchema, req.body);
    const realSuper = isActingSuperAdmin(req);
    assertMaySetSuperAdmin(body, realSuper);
    const anyRole = mayAssignAnyRole(writer(req));
    const user = await inviteUser(body, actorId, realSuper, writer(req).perms, anyRole);
    return reply.status(201).send({ user });
  });

  app.patch('/admin/users/:id', async (req) => {
    const actorId = requireAdmin(req, 'users', 'edit');
    const { id } = parse(idParams, req.params);
    const body = parse(updateUserSchema, req.body);
    const realSuper = isActingSuperAdmin(req);
    assertMaySetSuperAdmin(body, realSuper);
    const anyRole = mayAssignAnyRole(writer(req));
    return { user: await updateUser(id, body, actorId, realSuper, writer(req).perms, anyRole) };
  });

  app.post('/admin/users/:id/disable', async (req) => {
    const actorId = requireAdmin(req, 'users', 'edit');
    const { id } = parse(idParams, req.params);
    return { user: await disableUser(id, actorId, isActingSuperAdmin(req), writer(req).perms) };
  });

  // Per-user overrides (0015) — super admins only, both ways.
  app.get('/admin/users/:id/permissions', async (req) => {
    requireAdjuster(req);
    const { id } = parse(idParams, req.params);
    return getUserPermissions(id);
  });

  app.put('/admin/users/:id/permissions', async (req) => {
    const w = requireAdjuster(req);
    const { id } = parse(idParams, req.params);
    const { overrides } = parse(userPermissionsSchema, req.body);
    return setUserPermissions(id, overrides, w.id, w.isSuperAdmin, w.perms);
  });

  // 0072 · the clients assigned to a person — what "their clients" means on
  // the Sales dashboard and under "Which work orders = Only theirs". An
  // assignment, not an override, so Admin › Users edit is enough — except on
  // a super admin's row, which the W4-1 ring keeps to super admins: the
  // service checks the REAL user's flag, as PATCH and disable do.
  app.get('/admin/users/:id/clients', async (req) => {
    requireAdmin(req, 'users');
    const { id } = parse(idParams, req.params);
    const sees = await clientNameFilter(permissionSubject(req));
    const r = await getUserClients(id);
    const clients = r.clients.filter((c) => sees(c.name));
    return { user: { ...r.user, clients }, clients };
  });

  app.put('/admin/users/:id/clients', async (req) => {
    const actorId = requireAdmin(req, 'users', 'edit');
    const { id } = parse(idParams, req.params);
    const { client_ids } = parse(
      z.object({ client_ids: z.array(z.string().uuid()).max(2000) }).strict(),
      req.body,
    );
    // By entity: the clients this editor cannot see stay on the person's list.
    const sees = await clientNameFilter(permissionSubject(req));
    const hidden = (await getUserClients(id)).clients.filter((c) => !sees(c.name)).map((c) => c.id);
    const r = await setUserClients(id, [...client_ids, ...hidden], actorId, isActingSuperAdmin(req));
    const clients = r.clients.filter((c) => sees(c.name));
    return { user: { ...r.user, clients }, clients };
  });

  // 0167 · a password for a person with no Byblos Vista account. The REAL
  // user must be a super admin and not viewing as anyone; the service refuses
  // super admins, test accounts and service rows. null removes the password.
  app.put('/admin/users/:id/password', async (req) => {
    if (!req.auth) throw unauthorized();
    const actorId = assertRealSuperAdmin(req.auth);
    const { id } = parse(idParams, req.params);
    const { password, email } = parse(
      z.object({ password: z.string().max(256).nullable(), email: z.string().max(254).nullable().optional() }).strict(),
      req.body,
    );
    return setUserPassword(id, password, actorId, email);
  });

  // 0143 · how much a person may send to a client on their own (an ATL
  // $5,000 by default). null = back to the role's default.
  app.put('/admin/users/:id/quote-send-limit', async (req) => {
    const actorId = requireAdmin(req, 'users', 'edit');
    const { id } = parse(idParams, req.params);
    const { limit } = parse(
      z.object({ limit: z.number().min(0).max(MONEY_MAX).transform(round2).nullable() }).strict(),
      req.body,
    );
    return { user: await setUserQuoteSendLimit(id, limit, actorId, isActingSuperAdmin(req)) };
  });

  // ── Roles ──────────────────────────────────────────────────────────────────
  app.get('/admin/roles', async (req) => {
    // Users needs the role list for its <select>s, so either grant will do.
    if (!req.auth) throw unauthorized();
    const u = permissionSubject(req); // D6
    const forUsers = permAllows(u.perms, adminPermKey('users'), 'view', u.isSuperAdmin);
    if (!mayOpenRoles(u) && !forUsers) throw new ApiError('FORBIDDEN', 'Admin › roles is not available to you');
    // A role they may not see is left out — or, for the Users page's select,
    // sent as a name alone, saying whether they could hand it out.
    const items = (await listRoles()).flatMap((r) => {
      if (maySeeRole(u, r.code)) return [r];
      if (!forUsers) return [];
      return [{
        ...r,
        description: null,
        can_edit_quote: false,
        can_approve_quote: false,
        can_manage_users: false,
        can_edit_wo_fields: false,
        can_view_field_history: false,
        permissions: {},
        hidden: true,
        grants_more: grantsExceeding(u.perms, u.isSuperAdmin, r.permissions).length > 0,
      }];
    });
    return { items };
  });

  app.post('/admin/roles', async (req, reply) => {
    const actorId = requireRoleEditor(req, null);
    const role = await createRole(parse(createRoleSchema, req.body), actorId, writer(req));
    return reply.status(201).send({ role });
  });

  app.patch('/admin/roles/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const actorId = requireRoleEditor(req, (await getRole(id)).code);
    return { role: await updateRole(id, parse(updateRoleSchema, req.body), actorId, writer(req)) };
  });

  app.delete('/admin/roles/:id', async (req) => {
    const actorId = requireRoleEditor(req, null);
    const { id } = parse(idParams, req.params);
    await deleteRole(id, actorId);
    return { ok: true };
  });

  // The permission editor needs EVERY field, including the ones the caller's
  // own role hides from /wo-fields — you cannot grant what you cannot list.
  app.get('/admin/permission-fields', async (req) => {
    if (!req.auth) throw unauthorized();
    const w = writer(req); // D6
    if (!mayAdjustUsers(w.perms, w.isSuperAdmin) && !mayOpenRoles(w)) requireAdmin(req, 'roles');
    const cat = await getFieldCatalogue();
    // 0026: the billing entities (Comp) the "Which work orders" row can grant —
    // the dropdown's defined options plus whatever the data already holds.
    const entities = new Set<string>();
    for (const key of ['billing_entity', 'fields.21. Comp']) {
      for (const o of cat.fields.find((f) => f.key === key)?.options ?? []) {
        const v = String(o.value ?? '').trim();
        if (v && !isClosedEntity(v)) entities.add(v);
      }
    }
    return {
      items: cat.fields.map((f) => ({ key: f.key, label: f.label, custom: Boolean(f.custom) })),
      entities: [...entities].sort((a, b) => a.localeCompare(b)),
      // 0050: every dashboard record, for Dashboard › Which dashboards.
      dashboards: await listDashboardPermInfo(),
      // Admin console › Roles › which of them may be seen and changed.
      roles: (await listRoles()).filter((r) => maySeeRole(w, r.code)).map((r) => ({ code: r.code, label: r.label })),
    };
  });

  // ── Custom fields (S7: read + the field engine's writes) ───────────────────
  const fieldTypeSchema = z.enum(FIELD_DEF_TYPES);
  const createFieldSchema = z
    .object({
      label: z.string().trim().min(1).max(120),
      type: fieldTypeSchema,
      options: z.array(z.string().trim().min(1).max(120)).max(500).optional(),
    })
    .strict();
  // 0041 · the create-form setting rides the same PATCH as a rename.
  const updateFieldSchema = createFieldSchema
    .partial()
    .extend({ create_mode: z.enum(WO_CREATE_MODES).optional(), client_safe: z.boolean().optional() })
    .strict();
  const reorderFieldsSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) });

  app.get('/admin/fields', async (req) => {
    requireAdmin(req, 'fields');
    return { items: await listFieldDefs() };
  });

  app.post('/admin/fields', async (req, reply) => {
    const actorId = requireAdmin(req, 'fields', 'edit');
    const body = parse(createFieldSchema, req.body);
    return reply.status(201).send({ field: await createFieldDef(body, actorId) });
  });

  app.patch('/admin/fields/:id', async (req) => {
    const actorId = requireAdmin(req, 'fields', 'edit');
    const { id } = parse(idParams, req.params);
    return { field: await updateFieldDef(id, parse(updateFieldSchema, req.body), actorId) };
  });

  app.put('/admin/fields/order', async (req) => {
    const actorId = requireAdmin(req, 'fields', 'edit');
    const { ids } = parse(reorderFieldsSchema, req.body);
    return { items: await reorderFieldDefs(ids, actorId) };
  });

  // ── Statuses & workflow (the status engine's writes) ───────────────────────
  const colorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'a #rrggbb hex color');
  const createStatusSchema = z
    .object({
      name: z.string().trim().min(1).max(80),
      group: z.string().trim().min(1).max(60),
      color: colorSchema.optional(),
    })
    .strict();
  const updateStatusSchema = z
    .object({
      name: z.string().trim().min(1).max(80).optional(),
      color: colorSchema.optional(),
      // 0091: "Managers only" — a request-mode person is never offered it.
      request_hidden: z.boolean().optional(),
    })
    .strict();
  const groupLabelSchema = z.object({ label: z.string().trim().min(1).max(60) }).strict();
  const groupParams = z.object({ code: z.string().trim().min(1).max(60) });

  app.get('/admin/workflow', async (req) => {
    requireAdmin(req, 'fields');
    return { items: await listWorkflow(), groups: await listStatusGroups() };
  });

  app.post('/admin/workflow/statuses', async (req, reply) => {
    const actorId = requireAdmin(req, 'fields', 'edit');
    const item = await createStatus(parse(createStatusSchema, req.body), actorId);
    return reply.status(201).send({ item });
  });

  app.patch('/admin/workflow/statuses/:id', async (req) => {
    const actorId = requireAdmin(req, 'fields', 'edit');
    const { id } = parse(idParams, req.params);
    return { item: await updateStatus(id, parse(updateStatusSchema, req.body), actorId) };
  });

  app.delete('/admin/workflow/statuses/:id', async (req) => {
    const actorId = requireAdmin(req, 'fields', 'edit');
    const { id } = parse(idParams, req.params);
    await deleteStatus(id, actorId);
    return { ok: true };
  });

  app.post('/admin/workflow/groups', async (req, reply) => {
    const actorId = requireAdmin(req, 'fields', 'edit');
    const { label } = parse(groupLabelSchema, req.body);
    return reply.status(201).send({ item: await createStatusGroup(label, actorId) });
  });

  app.patch('/admin/workflow/groups/:code', async (req) => {
    const actorId = requireAdmin(req, 'fields', 'edit');
    const { code } = parse(groupParams, req.params);
    const { label } = parse(groupLabelSchema, req.body);
    return { item: await renameStatusGroup(code, label, actorId) };
  });

  app.delete('/admin/workflow/groups/:code', async (req) => {
    const actorId = requireAdmin(req, 'fields', 'edit');
    const { code } = parse(groupParams, req.params);
    await deleteStatusGroup(code, actorId);
    return { ok: true };
  });

  // ── Automations (the rules engine) ─────────────────────────────────────────
  // GET/POST /admin/automations · PATCH/DELETE /admin/automations/:id
  // GET      /admin/automations/:id/runs
  // Field keys, operators and action targets are validated in the service
  // against the live field catalogue — the schemas here only shape the JSON.

  const triggerSchema = z
    .object({
      // 'manual' = enrolled from the work-orders list only, never event-fired.
      kind: z.enum(['created', 'changed', 'manual']),
      field: z.string().trim().min(1).max(200).nullish(),
      to: z.string().trim().min(1).max(400).nullish(),
      // How the new value is tested against `to` — the comparisons are for
      // money/number fields ("changed to more than 500"); eq/absent = exact.
      to_op: z.enum(['eq', 'gt', 'gte', 'lt', 'lte']).nullish(),
      // Compare against another field's current value instead of `to`
      // ("Cost changed to more than NTE").
      to_field: z.string().trim().min(1).max(200).nullish(),
      // Wait N minutes after the trigger; conditions run when the wait ends.
      delay_minutes: z.number().int().min(0).max(43200).nullish(),
    })
    .strict();

  const actionSchema = z
    .object({
      // Absent = set a field; 'approval_task' raises a task in the inbox (0026).
      kind: z.enum(['set_field', 'approval_task']).optional(),
      field: z.string().trim().min(1).max(200),
      value: z.string().max(4000).nullable(),
      assign_role: z.string().trim().max(60).nullish(),
    })
    .strict();

  const createAutomationSchema = z
    .object({
      name: z.string().trim().min(1).max(120),
      enabled: z.boolean().optional(),
      // All four are schema-valid; the service rejects the not-yet-live ones
      // with a message the builder shows verbatim.
      entity: z.enum(['work_order', 'vendor', 'quote', 'invoice']).optional(),
      trigger: triggerSchema,
      conditions: filterSetSchema.optional(),
      actions: z.array(actionSchema).min(1).max(10),
    })
    .strict();

  const updateAutomationSchema = createAutomationSchema.partial().strict();

  const runsQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
  });

  app.get('/admin/automations', async (req) => {
    requireAdmin(req, 'automations');
    return { items: await listAutomations() };
  });

  app.post('/admin/automations', async (req, reply) => {
    const actorId = requireAdmin(req, 'automations', 'edit');
    const body = parse(createAutomationSchema, req.body);
    return reply.status(201).send({ item: await createAutomation(body, actorId) });
  });

  app.patch('/admin/automations/:id', async (req) => {
    const actorId = requireAdmin(req, 'automations', 'edit');
    const { id } = parse(idParams, req.params);
    return { item: await updateAutomation(id, parse(updateAutomationSchema, req.body), actorId) };
  });

  app.delete('/admin/automations/:id', async (req) => {
    const actorId = requireAdmin(req, 'automations', 'edit');
    const { id } = parse(idParams, req.params);
    await deleteAutomation(id, actorId);
    return { ok: true };
  });

  app.get('/admin/automations/:id/runs', async (req) => {
    requireAdmin(req, 'automations');
    const { id } = parse(idParams, req.params);
    const { limit } = parse(runsQuerySchema, req.query);
    return { items: await listRuns(id, limit) };
  });

  // ── Trash ──────────────────────────────────────────────────────────────────
  app.get('/admin/trash', async (req) => {
    requireAdmin(req, 'trash');
    return { items: await listTrash(permissionSubject(req)) };
  });

  app.post('/admin/trash/:id/restore', async (req) => {
    // M17 (UAT Wave D): restoring undoes a delete, so it needs the right to
    // delete work orders — or Admin › Trash edit; anyone else gets a 403.
    if (!req.auth) throw unauthorized();
    const subject = permissionSubject(req);
    if (!mayRestoreFromTrash(subject.perms, subject.isSuperAdmin)) {
      throw new ApiError('FORBIDDEN', TRASH_RESTORE_REFUSED, { code: 'TRASH_RESTORE_FORBIDDEN', required_permission: 'work_orders:delete' });
    }
    const actorId = subject.id;
    const { id } = parse(idParams, req.params);
    if (entityOnlyScope(subject)) await assertIdsInScope(subject, [id]);
    return { item: await restoreTask(id, actorId) };
  });

  // 2026-11-30 (Elise) · Trash: tick several (or all) and Restore, or Delete
  // permanently. Restore asks the same as one Restore; deleting cannot be
  // undone, so it is super admins only (as the viewed person while viewing
  // as, like every admin gate).
  const trashIdsSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(5000) });

  app.post('/admin/trash/restore', async (req) => {
    if (!req.auth) throw unauthorized();
    const subject = permissionSubject(req);
    if (!mayRestoreFromTrash(subject.perms, subject.isSuperAdmin)) {
      throw new ApiError('FORBIDDEN', TRASH_RESTORE_REFUSED, { code: 'TRASH_RESTORE_FORBIDDEN', required_permission: 'work_orders:delete' });
    }
    const { ids } = parse(trashIdsSchema, req.body);
    if (entityOnlyScope(subject)) await assertIdsInScope(subject, ids);
    return restoreTasks([...new Set(ids)], subject.id);
  });

  app.post('/admin/trash/delete', async (req) => {
    if (!req.auth) throw unauthorized();
    const subject = permissionSubject(req);
    if (!subject.isSuperAdmin) {
      throw new ApiError('FORBIDDEN', 'Only a super admin can delete work orders permanently', { code: 'TRASH_PURGE_FORBIDDEN' });
    }
    const { ids } = parse(trashIdsSchema, req.body);
    return purgeTasks([...new Set(ids)], subject.id);
  });

  // ── Audit log ──────────────────────────────────────────────────────────────
  // GET /admin/audit          the whole activity_log, filtered and paged —
  //                           work-order edits, sign-ins AND the admin changes
  //                           (fields, statuses, roles, users, automations)
  // GET /admin/audit/export   the same rows as CSV

  const auditQuerySchema = z.object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    actor_id: z.string().uuid().optional(),
    action: z.string().trim().min(1).max(60).optional(),
    field: z.string().trim().min(1).max(200).optional(),
    q: z.string().trim().min(1).max(200).optional(),
    all_history: z.enum(['1', 'true']).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
    offset: z.coerce.number().int().min(0).default(0),
  });

  // 0173 · history before the fresh start is a super admin's to open.
  const auditFilters = (req: FastifyRequest) => {
    const { all_history, ...f } = parse(auditQuerySchema, req.query);
    return { ...f, all_history: Boolean(all_history) && permissionSubject(req).isSuperAdmin, viewer: permissionSubject(req) };
  };

  app.get('/admin/audit', async (req) => {
    requireAdmin(req, 'audit');
    // M28 · a field the reader cannot see keeps its row but not its values.
    return listAuditLog(auditFilters(req), allowFor(permissionSubject(req)));
  });

  app.get('/admin/audit/export', async (req, reply) => {
    // D6 · gated on the person being viewed while viewing as them (an OM
    // gets the 403 they would get); the export row is re-signed to the real
    // user with viewing_as_id by migration 0088's trigger.
    const actorId = requireAdmin(req, 'audit');
    const { limit: _l, offset: _o, ...filters } = auditFilters(req);
    const { csv, rows } = await exportAuditCsv(filters, allowFor(permissionSubject(req)));
    const stamp = easternDay();
    // Rule 1.2.1: the audit log records its own export, like any other button.
    await logExport(actorId, 'audit_log_exported', {
      name: `audit-log-${stamp}.csv`,
      rows,
      filters: { ...filters, viewer: undefined } as Record<string, unknown>,
    });
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="audit-log-${stamp}.csv"`)
      .send(csv);
  });

  // ── Check-in method by FM (0021) ───────────────────────────────────────────
  // The "database of the method for each client": a new visit takes its
  // method from here by the work order's FM. Vocabulary, like the fields, so
  // it rides on the Custom fields grant.
  app.get('/admin/cico-methods', async (req) => {
    requireAdmin(req, 'fields');
    const items = await listCicoMethods();
    const subject = permissionSubject(req);
    if (!entityOnlyScope(subject)) return { items };
    const fm = (await fieldsForActor(subject, (await getFieldCatalogue()).fields)).find((f) => f.key === 'fields.22. FM');
    const mine = new Set((fm?.options ?? []).map((o) => String(o.value ?? '').trim().toLowerCase()));
    return { items: items.filter((m) => mine.has(m.fm.trim().toLowerCase())) };
  });

  app.put('/admin/cico-methods/:fm', async (req) => {
    const actorId = requireAdmin(req, 'fields', 'edit');
    const { fm } = parse(z.object({ fm: z.string().trim().min(1).max(120) }), req.params);
    const { method, detail, portal } = parse(
      z.object({
        method: z.string().trim().min(1).max(60),
        detail: z.string().trim().max(300).nullable().optional(),
        // 0098 · which portal, kept only when the method is Portal.
        portal: z.string().trim().max(80).nullable().optional(),
      }),
      req.body,
    );
    const before = (await listCicoMethods()).find((m) => m.fm === fm) ?? null;
    // An older screen sends no portal: keep the one on file.
    const item = await setCicoMethod(fm, method, detail ?? null, portal === undefined ? (before?.portal ?? null) : portal, actorId);
    await logAdminEvent({
      actorId,
      entity: 'fm_cico_method',
      entityId: item.fm,
      action: before ? 'cico_method_changed' : 'cico_method_created',
      before: before ? { name: before.fm, method: before.method, detail: before.detail, portal: before.portal } : null,
      after: { name: item.fm, method: item.method, detail: item.detail, portal: item.portal },
    });
    return { item };
  });

  app.delete('/admin/cico-methods/:fm', async (req) => {
    const actorId = requireAdmin(req, 'fields', 'edit');
    const { fm } = parse(z.object({ fm: z.string().trim().min(1).max(120) }), req.params);
    const gone = await deleteCicoMethod(fm);
    if (!gone) throw new ApiError('NOT_FOUND', 'No method is on file for that FM');
    await logAdminEvent({
      actorId,
      entity: 'fm_cico_method',
      entityId: gone.fm,
      action: 'cico_method_deleted',
      before: { name: gone.fm, method: gone.method, detail: gone.detail, portal: gone.portal },
      after: null,
    });
    return { ok: true };
  });

  // ── Settings ───────────────────────────────────────────────────────────────
  app.get('/admin/settings', async (req) => {
    requireAdmin(req, 'settings');
    return getSettings();
  });

  // ── SharePoint folders (0071) ──────────────────────────────────────────────
  // The site, the three switches, what has been filed, and the buttons:
  // Test connection, Run now (retries what failed, files what is waiting).
  app.get('/admin/sharepoint', async (req) => {
    requireAdmin(req, 'settings');
    return sharePointOverview(actingPrincipalFromRequest(req));
  });

  app.put('/admin/sharepoint', async (req) => {
    requireAdmin(req, 'settings', 'edit');
    return { settings: await saveSharePointSettings(req.body, actingPrincipalFromRequest(req)) };
  });

  app.post('/admin/sharepoint/test', async (req) => {
    requireAdmin(req, 'settings');
    return testSharePoint(actingPrincipalFromRequest(req));
  });

  app.post('/admin/sharepoint/run', async (req) => {
    requireAdmin(req, 'settings', 'edit');
    return retrySharePoint(actingPrincipalFromRequest(req));
  });

  // ── Holidays (0024) ────────────────────────────────────────────────────────
  // The System_Holiday_Table of rule 2.3.2: days the quote clock skips. The
  // only editable thing under Settings, hence its own edit grant.
  app.get('/admin/holidays', async (req) => {
    requireAdmin(req, 'settings');
    return { items: await listHolidays() };
  });

  app.put('/admin/holidays/:day', async (req) => {
    const actorId = requireAdmin(req, 'settings', 'edit');
    const { day } = parse(z.object({ day: z.string().trim().min(8).max(10) }), req.params);
    const { name } = parse(z.object({ name: z.string().trim().min(1).max(120) }), req.body);
    const before = (await listHolidays()).find((h) => h.day === day) ?? null;
    const item = await setHoliday(day, name);
    await logAdminEvent({
      actorId,
      entity: 'holiday',
      entityId: item.day,
      action: before ? 'holiday_changed' : 'holiday_created',
      before: before ? { name: before.name, day: before.day } : null,
      after: { name: item.name, day: item.day },
    });
    return { item };
  });

  app.delete('/admin/holidays/:day', async (req) => {
    const actorId = requireAdmin(req, 'settings', 'edit');
    const { day } = parse(z.object({ day: z.string().trim().min(8).max(10) }), req.params);
    const gone = await deleteHoliday(day);
    if (!gone) throw new ApiError('NOT_FOUND', 'No holiday is on file for that day');
    await logAdminEvent({
      actorId,
      entity: 'holiday',
      entityId: gone.day,
      action: 'holiday_deleted',
      before: { name: gone.name, day: gone.day },
      after: null,
    });
    return { ok: true };
  });

  // ── Approval tiers (0047, rule 6.2.3) ──────────────────────────────────────
  // Bands of money and the roles that may say yes inside them. Configuration
  // under Settings, so the same edit grant as the holiday table.
  const tierSchema = z
    .object({
      kind: z.enum(APPROVAL_TIER_KINDS),
      label: z.string().trim().max(80).optional().default(''),
      min_amount: z.number().min(0).max(1_000_000_000).transform(round2),
      max_amount: z.number().min(0).max(1_000_000_000).transform(round2).nullable().optional(),
      roles: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
      position: z.number().int().min(0).max(999).optional(),
    })
    .strict();
  const tierName = (t: { kind: string; label: string }) => `${t.kind} · ${t.label}`;

  app.get('/admin/approval-tiers', async (req) => {
    requireAdmin(req, 'settings');
    return { items: await listApprovalTiers() };
  });

  app.post('/admin/approval-tiers', async (req, reply) => {
    const actorId = requireAdmin(req, 'settings', 'edit');
    const body = parse(tierSchema, req.body);
    const item = await createApprovalTier(body);
    await logAdminEvent({
      actorId,
      entity: 'approval_tier',
      entityId: item.id,
      action: 'approval_tier_created',
      after: { name: tierName(item), ...item },
    });
    return reply.status(201).send({ item });
  });

  app.put('/admin/approval-tiers/:id', async (req) => {
    const actorId = requireAdmin(req, 'settings', 'edit');
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const body = parse(tierSchema.partial(), req.body);
    const before = (await listApprovalTiers()).find((t) => t.id === id) ?? null;
    const item = await updateApprovalTier(id, body);
    await logAdminEvent({
      actorId,
      entity: 'approval_tier',
      entityId: id,
      action: 'approval_tier_changed',
      before: before ? { name: tierName(before), ...before } : null,
      after: { name: tierName(item), ...item },
    });
    return { item };
  });

  app.delete('/admin/approval-tiers/:id', async (req) => {
    const actorId = requireAdmin(req, 'settings', 'edit');
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const gone = await deleteApprovalTier(id);
    if (!gone) throw new ApiError('NOT_FOUND', 'No such tier');
    await logAdminEvent({
      actorId,
      entity: 'approval_tier',
      entityId: id,
      action: 'approval_tier_deleted',
      before: { name: tierName(gone), ...gone },
      after: null,
    });
    return { ok: true };
  });
}
