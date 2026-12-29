# 0017 — Admin Roles, Users Management, and Safe User Deletion

- **Status:** Accepted
- **Date:** 2026-12-29
- **Builds on:** ADR 0015 (passkeys & setup links), ADR 0016 (email/password & TOTP 2FA)

## Context

Self-hosted Qotion instances need instance-level administration (`admin` vs `user`) so an administrator can:

- Create accounts when public sign-up is closed.
- Toggle public registration live without restarting the server.
- Ban/unban users (immediately revoking sessions and MCP access) and manage roles safely.
- Delete users safely without exposing their private notes or breaking foreign-key invariants.

## Decision

1. **First-account admin via PR #12's setup link:**
   - The first user created through the one-time setup link (`createFirstUser` or `finishPasswordSetupFlow` inside `lockSignUps`) receives `role: "admin"`.
   - All subsequent sign-ups default to `role: "user"`. This eliminates any multi-process first-admin race condition.
2. **Better Auth `admin` plugin & live registration setting:**
   - Migration `0006_admin_users.sql` adds Better Auth's `admin` columns (`user.role`, `user.banned`, `user.ban_reason`, `user.ban_expires`, `session.impersonated_by`) plus the singleton `auth_settings` table.
   - `resolveEffectiveSignupMode` checks `auth_settings` before falling back to `SIGNUP_MODE`, and `GET /api/v1/meta` returns the live `allowSignup` boolean.
   - Last-active-admin guards (`LAST_ADMIN`, HTTP `409`) serialize mutations under `pg_advisory_xact_lock(71001)` and exclude banned admins from the active count.
3. **Immediate MCP ban enforcement:**
   - Banning a user deletes OAuth access/refresh tokens, revokes `api_tokens` and `mcp_grants`, deletes active sessions, and notifies WebSockets.
   - `compose-mcp.ts` additionally checks `auth.isUserBanned` on both OAuth JWT and PAT Bearer tokens so banned users always receive `401`.
4. **Module-owned user deletion & private note protection:**
   - `user-delete-cleanup.ts` is a thin orchestrator containing no raw SQL against other modules' tables; it delegates to module-owned purge helpers:
     - `notifications`: `purgeUserNotifications`, `purgeWorkspaceNotifications`
     - `comments`: `purgePagesComments`, `purgeWorkspaceComments`
     - `content`: `listTeamPageIds`, `purgeTeamContent`, `purgeWorkspaceContent`
     - `files`: `purgeWorkspaceFiles`
     - `workspaces`: `assertNotLastSharedOwner`, `listUserPersonalWorkspaces`, `listUserPrivateTeams`, `deleteWorkspaceRowForce`, `deleteTeamRow`, `purgeUserWorkspaceMemberships`, `revokeUserMcpCredentials`
     - `identity`: `assertCanDeleteAdminUser`, `findFallbackUserId`, `deleteUserIdentityRows`
   - A deleted user's Private team and private pages in shared workspaces are **permanently deleted** (never converted into a regular team that workspace owners/admins could inspect).
   - Deleting the sole owner of an active shared workspace fails with `409 LAST_OWNER`.

## Consequences

- Private notes belonging to a deleted user are permanently purged rather than reassigned or exposed.
- Every module owns and maintains its own deletion SQL through Drizzle ORM.
