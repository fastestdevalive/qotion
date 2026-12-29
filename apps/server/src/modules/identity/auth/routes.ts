import {
  AuthSignInResponse,
  EmailSignInRequest,
  EmailSignUpRequest,
  MAX_DEVICE_ACCOUNTS,
  TwoFactorVerifyRequest,
  VerifyEmailRequest,
} from "@tn/core/contracts";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { routeSchema } from "../../../http/route-doc.ts";
import { applySetCookiesToHeader } from "../../../infra/auth/auth-helpers.ts";
import type { Auth, AuthUser } from "../../../infra/auth/port.ts";
import type { EmailVerificationService } from "../email-verification.ts";
import { copySetCookie, publicUser, toWebHeaders } from "../http-adapters.ts";
import { AUTH_RATE_LIMIT, assertDeviceHasRoom } from "../sign-in-guard.ts";

const EXAMPLE_AUTH = {
  twoFactorRequired: false as const,
  accountIndex: 0,
  user: { id: "01950000-0000-7000-8000-000000000001", email: "ada@example.com", name: "Ada Lovelace", image: null },
};

async function resolveAccountIndex(auth: Auth, input: { requestHeaders: Headers; setCookie: Headers; userId: string }): Promise<number> {
  const merged = new Headers(input.requestHeaders);
  merged.set("cookie", applySetCookiesToHeader(input.requestHeaders.get("cookie"), input.setCookie));
  const accounts = await auth.listAccounts(merged);
  const found = accounts.find((a) => a.user.id === input.userId);
  if (found) return found.index;
  return Math.max(0, Math.min(MAX_DEVICE_ACCOUNTS - 1, accounts.length - 1));
}

function registerSignUp(app: FastifyInstance, auth: Auth, emailVerify?: EmailVerificationService): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/accounts/sign-up",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "emailSignUp",
        summary: "Create an account with email and password",
        description: "Registers a new user account when sign-up is permitted by SIGNUP_MODE.",
        tags: ["accounts"],
        auth: "device",
        body: EmailSignUpRequest,
        response: { status: 201, schema: AuthSignInResponse, description: "Account created and signed in", example: EXAMPLE_AUTH },
        errors: ["SIGNUP_CLOSED", "CONFLICT", "ACCOUNT_LIMIT", "VALIDATION_FAILED"],
      }),
    },
    async (req, reply) => {
      await assertDeviceHasRoom(auth, req);
      const webHeaders = toWebHeaders(req.headers);
      const res = await auth.signUpEmail(webHeaders, req.body);
      if (emailVerify?.enabled) {
        await emailVerify.sendVerification({ email: res.user.email, name: res.user.name }).catch(() => false);
      }
      copySetCookie(res.setCookie, reply);
      const accountIndex = await resolveAccountIndex(auth, { requestHeaders: webHeaders, setCookie: res.setCookie, userId: res.user.id });
      return reply.code(201).send({ twoFactorRequired: false as const, accountIndex, user: publicUser(res.user) });
    },
  );
}

function registerSignIn(app: FastifyInstance, auth: Auth): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/accounts/sign-in",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "emailSignIn",
        summary: "Sign in with email and password",
        description: "Authenticates with email and password. Returns twoFactorRequired=true when 2FA is enabled.",
        tags: ["accounts"],
        auth: "device",
        body: EmailSignInRequest,
        response: { status: 200, schema: AuthSignInResponse, description: "Signed in or 2FA challenge issued", example: EXAMPLE_AUTH },
        errors: ["UNAUTHENTICATED", "ACCOUNT_LIMIT"],
      }),
    },
    async (req, reply) => {
      await assertDeviceHasRoom(auth, req);
      const webHeaders = toWebHeaders(req.headers);
      const res = await auth.signInEmail(webHeaders, req.body);
      copySetCookie(res.setCookie, reply);
      if (res.twoFactorRequired) return { twoFactorRequired: true as const };
      const user: AuthUser | undefined = res.user;
      if (!user) return { twoFactorRequired: true as const };
      const accountIndex = await resolveAccountIndex(auth, { requestHeaders: webHeaders, setCookie: res.setCookie, userId: user.id });
      return { twoFactorRequired: false as const, accountIndex, user: publicUser(user) };
    },
  );
}

function registerTwoFactorVerify(app: FastifyInstance, auth: Auth): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/accounts/two-factor/verify",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "verifyTwoFactorLogin",
        summary: "Verify TOTP or backup code during sign-in",
        description: "Completes a pending two-factor authentication challenge.",
        tags: ["accounts"],
        auth: "device",
        body: TwoFactorVerifyRequest,
        response: { status: 200, schema: AuthSignInResponse, description: "Signed in", example: EXAMPLE_AUTH },
        errors: ["UNAUTHENTICATED", "ACCOUNT_LIMIT"],
      }),
    },
    async (req, reply) => {
      await assertDeviceHasRoom(auth, req);
      const webHeaders = toWebHeaders(req.headers);
      const res = await auth.verifyTwoFactorLogin(webHeaders, req.body);
      copySetCookie(res.setCookie, reply);
      const accountIndex = await resolveAccountIndex(auth, { requestHeaders: webHeaders, setCookie: res.setCookie, userId: res.user.id });
      return { twoFactorRequired: false as const, accountIndex, user: publicUser(res.user) };
    },
  );
}

export function emailAuthRoutes(auth: Auth, emailVerify?: EmailVerificationService): FastifyPluginAsync {
  return async (app) => {
    registerSignUp(app, auth, emailVerify);
    registerSignIn(app, auth);
    registerTwoFactorVerify(app, auth);
    app.withTypeProvider<ZodTypeProvider>().post(
      "/api/v1/accounts/verify-email",
      {
        config: { rateLimit: AUTH_RATE_LIMIT },
        schema: routeSchema({
          operationId: "verifyEmail",
          summary: "Verify an email address",
          description: "Consumes a one-time email verification token and marks the account email as verified.",
          tags: ["accounts"],
          auth: "device",
          body: VerifyEmailRequest,
          response: { status: 204, description: "Email verified" },
          errors: ["NOT_FOUND", "VALIDATION_FAILED"],
        }),
      },
      async (req, reply) => {
        if (!emailVerify?.enabled) return reply.code(404).send();
        await emailVerify.verifyToken(req.body.token);
        return reply.code(204).send();
      },
    );
  };
}
