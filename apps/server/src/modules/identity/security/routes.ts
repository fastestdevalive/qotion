import {
  BackupCodesResponse,
  ChangePasswordRequest,
  EmptyBody,
  SessionIdParam,
  SessionsListResponse,
  TwoFactorEnableResponse,
  TwoFactorPasswordRequest,
  TwoFactorVerifySetupRequest,
} from "@tn/core/contracts";
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { requireActor } from "../../../http/request-ctx.ts";
import { routeSchema } from "../../../http/route-doc.ts";
import type { Auth } from "../../../infra/auth/port.ts";
import type { EmailVerificationService } from "../email-verification.ts";
import { copySetCookie, toWebHeaders } from "../http-adapters.ts";
import { pinnedAccount } from "../pinned.ts";

function actorUserId(req: FastifyRequest) {
  const actor = requireActor(req);
  return actor.actor.kind === "user" ? actor.actor.userId : pinnedAccount(req).userId;
}

async function pinnedSessionHeaders(auth: Auth, req: FastifyRequest): Promise<Headers> {
  const headers = toWebHeaders(req.headers);
  const { index, userId } = pinnedAccount(req);
  const resolved = await auth.resolveSession(headers, index, userId);
  return auth.headersForSession(headers, resolved.sessionId);
}

const SECURITY_RATE_LIMIT = { bucket: "auth", max: 20, windowMs: 60_000, keyBy: "user" } as const;
const VERIFY_RESEND_RATE_LIMIT = { bucket: "auth", max: 5, windowMs: 15 * 60_000, keyBy: "user" } as const;

function registerPasswordRoute(app: FastifyInstance, auth: Auth): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/me/security/password",
    {
      config: { rateLimit: SECURITY_RATE_LIMIT },
      schema: routeSchema({
        operationId: "changePassword",
        summary: "Change password",
        description: "Changes the signed-in user's password.",
        tags: ["security"],
        auth: "session",
        body: ChangePasswordRequest,
        response: { status: 204, description: "Password changed" },
        errors: ["UNAUTHENTICATED", "VALIDATION_FAILED"],
      }),
    },
    async (req, reply) => {
      const res = await auth.changePassword(await pinnedSessionHeaders(auth, req), req.body);
      copySetCookie(res.setCookie, reply);
      return reply.code(204).send();
    },
  );
}

function registerSessionRoutes(app: FastifyInstance, auth: Auth): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get(
    "/api/v1/me/security/sessions",
    {
      schema: routeSchema({
        operationId: "listMySessions",
        summary: "List active sessions",
        description: "Returns all active sessions.",
        tags: ["security"],
        auth: "session",
        response: { status: 200, schema: SessionsListResponse, description: "Active sessions", example: { sessions: [] } },
        errors: ["UNAUTHENTICATED"],
      }),
    },
    async (req) => {
      const actor = requireActor(req);
      const userId = actor.actor.kind === "user" ? actor.actor.userId : pinnedAccount(req).userId;
      return { sessions: await auth.listUserSessions(userId, actor.sessionId ?? "") };
    },
  );

  typed.delete(
    "/api/v1/me/security/sessions/:sessionId",
    {
      schema: routeSchema({
        operationId: "revokeMySession",
        summary: "Revoke an active session",
        description: "Revokes one of the signed-in user's active sessions.",
        tags: ["security"],
        auth: "session",
        params: SessionIdParam,
        body: EmptyBody,
        response: { status: 204, description: "Session revoked" },
        errors: ["NOT_FOUND"],
      }),
    },
    async (req, reply) => {
      await auth.revokeUserSession(actorUserId(req), req.params.sessionId);
      return reply.code(204).send();
    },
  );
}

function registerTwoFactorEnrollRoutes(app: FastifyInstance, auth: Auth): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.post(
    "/api/v1/me/security/two-factor/enable",
    {
      config: { rateLimit: SECURITY_RATE_LIMIT },
      schema: routeSchema({
        operationId: "enableTwoFactor",
        summary: "Start TOTP 2FA enrollment",
        description: "Returns a TOTP URI for local QR rendering and single-use backup codes.",
        tags: ["security"],
        auth: "session",
        body: TwoFactorPasswordRequest,
        response: {
          status: 200,
          schema: TwoFactorEnableResponse,
          description: "TOTP URI and backup codes",
          example: { totpURI: "otpauth://totp/Qotion:ada@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Qotion", backupCodes: ["CODE-ONE"] },
        },
        errors: ["UNAUTHENTICATED", "VALIDATION_FAILED"],
      }),
    },
    async (req, reply) => {
      const res = await auth.enableTwoFactor(await pinnedSessionHeaders(auth, req), req.body.password);
      copySetCookie(res.setCookie, reply);
      return { totpURI: res.totpURI, backupCodes: res.backupCodes };
    },
  );

  typed.post(
    "/api/v1/me/security/two-factor/verify",
    {
      config: { rateLimit: SECURITY_RATE_LIMIT },
      schema: routeSchema({
        operationId: "verifyTwoFactorSetup",
        summary: "Confirm TOTP 2FA enrollment",
        description: "Verifies a 6-digit TOTP code to finalize 2FA setup.",
        tags: ["security"],
        auth: "session",
        body: TwoFactorVerifySetupRequest,
        response: { status: 204, description: "2FA enabled" },
        errors: ["UNAUTHENTICATED", "VALIDATION_FAILED"],
      }),
    },
    async (req, reply) => {
      const res = await auth.verifyTwoFactorSetup(await pinnedSessionHeaders(auth, req), req.body.code);
      copySetCookie(res.setCookie, reply);
      return reply.code(204).send();
    },
  );
}

function registerTwoFactorManageRoutes(app: FastifyInstance, auth: Auth): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.post(
    "/api/v1/me/security/two-factor/disable",
    {
      config: { rateLimit: SECURITY_RATE_LIMIT },
      schema: routeSchema({
        operationId: "disableTwoFactor",
        summary: "Disable TOTP 2FA",
        description: "Disables two-factor authentication for the signed-in user.",
        tags: ["security"],
        auth: "session",
        body: TwoFactorPasswordRequest,
        response: { status: 204, description: "2FA disabled" },
        errors: ["UNAUTHENTICATED", "VALIDATION_FAILED"],
      }),
    },
    async (req, reply) => {
      const res = await auth.disableTwoFactor(await pinnedSessionHeaders(auth, req), req.body.password);
      copySetCookie(res.setCookie, reply);
      return reply.code(204).send();
    },
  );

  typed.post(
    "/api/v1/me/security/two-factor/backup-codes",
    {
      config: { rateLimit: SECURITY_RATE_LIMIT },
      schema: routeSchema({
        operationId: "regenerateBackupCodes",
        summary: "Regenerate 2FA backup codes",
        description: "Generates a new set of single-use backup codes.",
        tags: ["security"],
        auth: "session",
        body: TwoFactorPasswordRequest,
        response: { status: 200, schema: BackupCodesResponse, description: "New backup codes", example: { backupCodes: ["CODE-ONE"] } },
        errors: ["UNAUTHENTICATED", "VALIDATION_FAILED"],
      }),
    },
    async (req) => auth.generateBackupCodes(await pinnedSessionHeaders(auth, req), req.body.password),
  );
}

function registerTwoFactorRoutes(app: FastifyInstance, auth: Auth): void {
  registerTwoFactorEnrollRoutes(app, auth);
  registerTwoFactorManageRoutes(app, auth);
}

function registerResendVerifyRoute(app: FastifyInstance, auth: Auth, emailVerify?: EmailVerificationService): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/me/security/verify-email/resend",
    {
      config: { rateLimit: VERIFY_RESEND_RATE_LIMIT },
      schema: routeSchema({
        operationId: "resendEmailVerification",
        summary: "Resend email verification link",
        description: "Sends a fresh verification link to the signed-in user's email address when mail delivery is enabled.",
        tags: ["security"],
        auth: "session",
        body: EmptyBody,
        response: { status: 204, description: "Verification email sent" },
        errors: ["NOT_FOUND", "UNAUTHENTICATED"],
      }),
    },
    async (req, reply) => {
      if (!emailVerify?.enabled) return reply.code(404).send();
      const { index, userId } = pinnedAccount(req);
      const resolved = await auth.resolveSession(toWebHeaders(req.headers), index, userId);
      if (resolved.user.emailVerified !== true) {
        await emailVerify.sendVerification({ email: resolved.user.email, name: resolved.user.name });
      }
      return reply.code(204).send();
    },
  );
}

export function securityRoutes(auth: Auth, emailVerify?: EmailVerificationService): FastifyPluginAsync {
  return async (app) => {
    registerPasswordRoute(app, auth);
    registerSessionRoutes(app, auth);
    registerTwoFactorRoutes(app, auth);
    registerResendVerifyRoute(app, auth, emailVerify);
  };
}
