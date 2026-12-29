import { z } from "zod";
import { UserId } from "../../ids.ts";
import { HttpsUrl } from "./accounts.ts";
import { MIN_PASSWORD_LENGTH } from "./auth.ts";
import { DISPLAY_NAME_MAX } from "./me.ts";

export const UserRole = z
  .enum(["admin", "user"])
  .meta({ id: "UserRole", description: "Instance-level user role", examples: ["admin"] });
export type UserRole = z.infer<typeof UserRole>;

const EXAMPLE_ADMIN_USER = {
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

export const AdminUserSummary = z
  .object({
    id: UserId,
    name: z.string(),
    email: z.string(),
    image: HttpsUrl.nullable(),
    role: UserRole,
    twoFactorEnabled: z.boolean(),
    banned: z.boolean(),
    banReason: z.string().nullable(),
    banExpires: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({
    id: "AdminUserSummary",
    description: "User record visible in admin user management",
    examples: [EXAMPLE_ADMIN_USER],
  });
export type AdminUserSummary = z.infer<typeof AdminUserSummary>;

export const AdminUsersListResponse = z
  .object({ users: z.array(AdminUserSummary) })
  .meta({
    id: "AdminUsersListResponse",
    description: "All users on this instance",
    examples: [{ users: [EXAMPLE_ADMIN_USER] }],
  });
export type AdminUsersListResponse = z.infer<typeof AdminUsersListResponse>;

export const AdminCreateUserRequest = z
  .strictObject({
    name: z.string().trim().min(1).max(DISPLAY_NAME_MAX),
    email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
    password: z.string().min(MIN_PASSWORD_LENGTH).max(256),
    role: UserRole,
  })
  .meta({
    id: "AdminCreateUserRequest",
    description: "Create a new user account as an admin",
    examples: [{ name: "Grace Hopper", email: "grace@example.com", password: "correct-horse-battery-staple", role: "user" }],
  });
export type AdminCreateUserRequest = z.infer<typeof AdminCreateUserRequest>;

export const AdminSetRoleRequest = z
  .strictObject({ role: UserRole })
  .meta({
    id: "AdminSetRoleRequest",
    description: "Assign a new instance role to a user",
    examples: [{ role: "admin" }],
  });
export type AdminSetRoleRequest = z.infer<typeof AdminSetRoleRequest>;

export const AdminBanUserRequest = z
  .strictObject({ reason: z.string().trim().max(240).optional() })
  .meta({
    id: "AdminBanUserRequest",
    description: "Ban a user and optionally record a reason",
    examples: [{ reason: "Account compromised" }],
  });
export type AdminBanUserRequest = z.infer<typeof AdminBanUserRequest>;

// Do not add .meta({ id }) on params schemas (fastify-swagger crashes in resolveLocalRef).
export const AdminUserIdParam = z.object({ userId: UserId });
export type AdminUserIdParam = z.infer<typeof AdminUserIdParam>;

export const RegistrationSettingsResponse = z
  .object({ allowPublicSignup: z.boolean() })
  .meta({
    id: "RegistrationSettingsResponse",
    description: "Whether public self-registration is currently enabled on this instance",
    examples: [{ allowPublicSignup: false }],
  });
export type RegistrationSettingsResponse = z.infer<typeof RegistrationSettingsResponse>;

export const UpdateRegistrationSettingsRequest = z
  .strictObject({ allowPublicSignup: z.boolean() })
  .meta({
    id: "UpdateRegistrationSettingsRequest",
    description: "Enable or disable public self-registration live",
    examples: [{ allowPublicSignup: true }],
  });
export type UpdateRegistrationSettingsRequest = z.infer<typeof UpdateRegistrationSettingsRequest>;
