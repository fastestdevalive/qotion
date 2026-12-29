import {
  AdminBanUserRequest,
  AdminCreateUserRequest,
  AdminSetRoleRequest,
  AdminUserIdParam,
  AdminUsersListResponse,
  AdminUserSummary,
  EmptyBody,
  RegistrationSettingsResponse,
  UpdateRegistrationSettingsRequest,
  type UserId,
} from "@tn/core/contracts";
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { AppError } from "../../../errors.ts";
import { routeSchema } from "../../../http/route-doc.ts";
import type { AdminUserRecord, Auth } from "../../../infra/auth/port.ts";
import { publicImage, toWebHeaders } from "../http-adapters.ts";
import { pinnedAccount } from "../pinned.ts";

export interface AdminUsersRoutesOptions {
  auth: Auth;
  beforeDeleteUser?: (userId: UserId) => Promise<void>;
  onUserBanned?: (userId: UserId) => Promise<void>;
}

const EXAMPLE_USER = {
  id: "01950000-0000-7000-8000-000000000001",
  name: "Ada Lovelace",
  email: "ada@example.com",
  image: null,
  role: "admin" as const,
  twoFactorEnabled: false,
  banned: false,
  banReason: null,
  banExpires: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const toSummary = (u: AdminUserRecord) => ({ ...u, image: publicImage(u.image) });

async function requireAdmin(auth: Auth, req: FastifyRequest): Promise<UserId> {
  const { index, userId } = pinnedAccount(req);
  const resolved = await auth.resolveSession(toWebHeaders(req.headers), index, userId);
  if (resolved.user.role !== "admin") throw new AppError("FORBIDDEN", "Admin access required");
  return resolved.user.id;
}

function registerListAndCreate(app: FastifyInstance, auth: Auth): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get("/api/v1/admin/users", {
    schema: routeSchema({
      operationId: "adminListUsers", summary: "List all users (admin)", description: "Returns all registered users.",
      tags: ["admin"], auth: "session",
      response: { status: 200, schema: AdminUsersListResponse, description: "Users list", example: { users: [EXAMPLE_USER] } },
      errors: ["FORBIDDEN"],
    }),
  }, async (req) => {
    await requireAdmin(auth, req);
    return { users: (await auth.adminListUsers()).map(toSummary) };
  });

  typed.post("/api/v1/admin/users", {
    schema: routeSchema({
      operationId: "adminCreateUser", summary: "Create a user (admin)", description: "Creates a new user account.",
      tags: ["admin"], auth: "session", body: AdminCreateUserRequest,
      response: { status: 201, schema: AdminUserSummary, description: "Created user", example: EXAMPLE_USER },
      errors: ["FORBIDDEN", "CONFLICT", "VALIDATION_FAILED"],
    }),
  }, async (req, reply) => {
    await requireAdmin(auth, req);
    return reply.code(201).send(toSummary(await auth.adminCreateUser(req.body)));
  });
}

function registerRoleAndBan(app: FastifyInstance, opts: AdminUsersRoutesOptions): void {
  const { auth } = opts;
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.patch("/api/v1/admin/users/:userId/role", {
    schema: routeSchema({
      operationId: "adminSetUserRole", summary: "Change a user's role (admin)", description: "Updates a user's instance role. Prevents demoting the last admin.",
      tags: ["admin"], auth: "session", params: AdminUserIdParam, body: AdminSetRoleRequest,
      response: { status: 200, schema: AdminUserSummary, description: "Updated user", example: EXAMPLE_USER },
      errors: ["FORBIDDEN", "NOT_FOUND", "LAST_ADMIN"],
    }),
  }, async (req) => {
    await requireAdmin(auth, req);
    return toSummary(await auth.adminSetRole(req.params.userId, req.body.role));
  });

  typed.post("/api/v1/admin/users/:userId/ban", {
    schema: routeSchema({
      operationId: "adminBanUser", summary: "Ban a user (admin)", description: "Bans a user and revokes sessions and MCP access.",
      tags: ["admin"], auth: "session", params: AdminUserIdParam, body: AdminBanUserRequest,
      response: { status: 200, schema: AdminUserSummary, description: "Banned user", example: EXAMPLE_USER },
      errors: ["FORBIDDEN", "NOT_FOUND", "LAST_ADMIN"],
    }),
  }, async (req) => {
    await requireAdmin(auth, req);
    const banned = await auth.adminBanUser(req.params.userId, req.body.reason);
    if (opts.onUserBanned) await opts.onUserBanned(req.params.userId);
    return toSummary(banned);
  });

  typed.post("/api/v1/admin/users/:userId/unban", {
    schema: routeSchema({
      operationId: "adminUnbanUser", summary: "Unban a user (admin)", description: "Lifts a ban on a user account.",
      tags: ["admin"], auth: "session", params: AdminUserIdParam, body: EmptyBody,
      response: { status: 200, schema: AdminUserSummary, description: "Unbanned user", example: EXAMPLE_USER },
      errors: ["FORBIDDEN", "NOT_FOUND"],
    }),
  }, async (req) => {
    await requireAdmin(auth, req);
    return toSummary(await auth.adminUnbanUser(req.params.userId));
  });
}

function registerRevokeAndDelete(app: FastifyInstance, opts: AdminUsersRoutesOptions): void {
  const { auth } = opts;
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.post("/api/v1/admin/users/:userId/revoke-sessions", {
    schema: routeSchema({
      operationId: "adminRevokeUserSessions", summary: "Revoke all sessions for a user (admin)",
      description: "Deletes every active session belonging to the target user.",
      tags: ["admin"], auth: "session", params: AdminUserIdParam, body: EmptyBody,
      response: { status: 204, description: "Sessions revoked" },
      errors: ["FORBIDDEN", "NOT_FOUND"],
    }),
  }, async (req, reply) => {
    await requireAdmin(auth, req);
    await auth.adminRevokeUserSessions(req.params.userId);
    return reply.code(204).send();
  });

  typed.delete("/api/v1/admin/users/:userId", {
    schema: routeSchema({
      operationId: "adminDeleteUser", summary: "Delete a user (admin)",
      description: "Deletes a user account, personal workspaces, and private pages in shared workspaces.",
      tags: ["admin"], auth: "session", params: AdminUserIdParam, body: EmptyBody,
      response: { status: 204, description: "User deleted" },
      errors: ["FORBIDDEN", "NOT_FOUND", "LAST_ADMIN", "LAST_OWNER"],
    }),
  }, async (req, reply) => {
    const adminId = await requireAdmin(auth, req);
    if (adminId === req.params.userId) throw new AppError("FORBIDDEN", "Cannot delete your own account");
    if (opts.beforeDeleteUser) {
      await opts.beforeDeleteUser(req.params.userId);
      return reply.code(204).send();
    }
    await auth.adminDeleteUser(req.params.userId);
    return reply.code(204).send();
  });
}

function registerRegistrationSettings(app: FastifyInstance, auth: Auth): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get("/api/v1/admin/settings/registration", {
    schema: routeSchema({
      operationId: "adminGetRegistrationSettings",
      summary: "Get public registration setting (admin)",
      description: "Returns whether new users may register publicly on this instance.",
      tags: ["admin"], auth: "session",
      response: { status: 200, schema: RegistrationSettingsResponse, description: "Current setting", example: { allowPublicSignup: false } },
      errors: ["FORBIDDEN"],
    }),
  }, async (req) => {
    await requireAdmin(auth, req);
    return { allowPublicSignup: await auth.getAllowPublicSignup() };
  });

  typed.patch("/api/v1/admin/settings/registration", {
    schema: routeSchema({
      operationId: "adminUpdateRegistrationSettings",
      summary: "Enable or disable public registrations (admin)",
      description: "Persists whether new users may self-register without an invite or admin.",
      tags: ["admin"], auth: "session", body: UpdateRegistrationSettingsRequest,
      response: { status: 200, schema: RegistrationSettingsResponse, description: "Updated setting", example: { allowPublicSignup: true } },
      errors: ["FORBIDDEN", "VALIDATION_FAILED"],
    }),
  }, async (req) => {
    const adminId = await requireAdmin(auth, req);
    return auth.setAllowPublicSignup(req.body.allowPublicSignup, adminId);
  });
}

export function adminUsersRoutes(opts: AdminUsersRoutesOptions): FastifyPluginAsync {
  return async (app) => {
    registerListAndCreate(app, opts.auth);
    registerRoleAndBan(app, opts);
    registerRevokeAndDelete(app, opts);
    registerRegistrationSettings(app, opts.auth);
  };
}
