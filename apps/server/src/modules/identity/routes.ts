import {
  AccountsResponse,
  GoogleCallbackQuery,
  GoogleSignInRequest,
  GoogleSignInResponse,
  MeResponse,
  type DeviceAccount,
  type UserId,
} from "@tn/core/contracts";
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { routeSchema } from "../../http/route-doc.ts";
import { GOOGLE_EMAIL_TAKEN, type Auth } from "../../infra/auth/port.ts";
import { copySetCookie, landingPath, publicImage, publicUser, toRequest, toWebHeaders } from "./http-adapters.ts";
import { adminUsersRoutes } from "./admin/routes.ts";
import { emailAuthRoutes } from "./auth/routes.ts";
import type { EmailVerificationService } from "./email-verification.ts";
import { passkeyRoutes } from "./passkeys/routes.ts";
import type { PasskeyService } from "./passkeys/service.ts";
import { pinnedAccount } from "./pinned.ts";
import { profileRoutes } from "./profile/routes.ts";
import { securityRoutes } from "./security/routes.ts";
import type { ProfileService } from "./service.ts";
import { setupRoutes } from "./setup/routes.ts";
import type { SetupService } from "./setup/service.ts";
import { AUTH_RATE_LIMIT, assertDeviceHasRoom, deviceIsFull } from "./sign-in-guard.ts";

export interface IdentityRoutesOptions {
  auth: Auth;
  profile: ProfileService;
  passkeys: PasskeyService;
  setup: SetupService;
  emailVerification?: EmailVerificationService;
  beforeDeleteUser?: (userId: UserId) => Promise<void>;
  onUserBanned?: (userId: UserId) => Promise<void>;
}

const EXAMPLE_USER_ID = "01950000-0000-7000-8000-000000000001";
const EXAMPLE_USER = { id: EXAMPLE_USER_ID, email: "ada@example.com", name: "Ada Lovelace", image: null };

/** Fixed app path the callback sends the browser to on failure (the success path is `SIGN_IN_DONE_PATH`). */
const SIGN_IN_ERROR_PATH = "/sign-in?error=google";
const SIGN_IN_LIMIT_PATH = "/sign-in?error=account_limit";
const SIGN_IN_EMAIL_TAKEN_PATH = `/sign-in?error=${GOOGLE_EMAIL_TAKEN}`;

const SignOutBody = z.object({}).meta({
  id: "SignOutBody",
  description: "Empty JSON object; the account to sign out comes from the pin headers",
  examples: [{}],
});

async function callGoogle(auth: Auth, req: FastifyRequest): Promise<Response | null> {
  try {
    return await auth.handle(toRequest(req));
  } catch (error) {
    req.log.warn({ err: error }, "google callback failed");
    return null;
  }
}

function listAccountsRoute(app: FastifyInstance, auth: Auth): void {
  app.withTypeProvider<ZodTypeProvider>().get(
    "/api/v1/accounts",
    {
      schema: routeSchema({
        operationId: "listAccounts",
        summary: "List the accounts signed in on this device",
        description:
          "Returns every account whose session cookie is on this device, oldest sign-in first. " +
          "The index is the value of X-TN-Account; it shifts when an earlier account signs out.",
        tags: ["accounts"],
        auth: "device",
        response: {
          status: 200,
          schema: AccountsResponse,
          description: "Signed-in accounts (empty when none)",
          example: { accounts: [{ index: 0, userId: EXAMPLE_USER_ID, email: "ada@example.com", name: "Ada Lovelace", image: null }] },
        },
        errors: [],
      }),
    },
    async (req) => {
      const accounts = await auth.listAccounts(toWebHeaders(req.headers));
      return {
        accounts: accounts.map(
          (a): DeviceAccount => ({
            index: a.index,
            userId: a.user.id,
            email: a.user.email,
            name: a.user.name,
            image: publicImage(a.user.image),
            ...(a.user.role !== undefined ? { role: a.user.role } : {}),
            ...(a.user.twoFactorEnabled !== undefined ? { twoFactorEnabled: a.user.twoFactorEnabled } : {}),
            ...(a.user.emailVerified !== undefined ? { emailVerified: a.user.emailVerified } : {}),
          }),
        ),
      };
    },
  );
}

function startGoogleRoute(app: FastifyInstance, auth: Auth): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/accounts/google",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "startGoogleSignIn",
        summary: "Start Google sign-in",
        description:
          "Returns the Google authorization URL and sets the OAuth state cookie. No account pin: the caller " +
          "has no account yet. After Google, the browser lands on /sign-in/done with the given next path.",
        tags: ["accounts"],
        auth: "device",
        body: GoogleSignInRequest,
        response: {
          status: 200,
          schema: GoogleSignInResponse,
          description: "Where to send the browser",
          example: { url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=example" },
        },
        errors: ["NOT_FOUND", "ACCOUNT_LIMIT"],
      }),
    },
    async (req, reply) => {
      await assertDeviceHasRoom(auth, req);
      const { url, setCookie } = await auth.googleSignIn(toWebHeaders(req.headers), req.body.next);
      copySetCookie(setCookie, reply);
      return { url };
    },
  );
}

function googleCallbackRoute(app: FastifyInstance, auth: Auth): void {
  app.withTypeProvider<ZodTypeProvider>().get(
    "/api/auth/callback/google",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "googleCallback",
        summary: "Google sign-in callback",
        description:
          "Where Google sends the browser back. Creates the session cookie and redirects to /sign-in/done " +
          "(new users add new=1). A device already holding 5 accounts redirects to /sign-in?error=account_limit, a verified Google " +
          "email whose account here is not connected to Google to /sign-in?error=google_email_taken, and any other failure to " +
          "/sign-in?error=google; no detail reaches the URL.",
        tags: ["accounts"],
        auth: "public",
        querystring: GoogleCallbackQuery,
        response: { status: 302, description: "Redirect to the sign-in landing page" },
        errors: [],
      }),
    },
    async (req, reply) => {
      // Before Better Auth creates anything: a full device never gets a session it cannot hold.
      if (await deviceIsFull(auth, req)) return reply.code(302).header("location", SIGN_IN_LIMIT_PATH).send();
      const res = await callGoogle(auth, req);
      const location = res !== null && res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (res !== null && location !== null && location.startsWith("/sign-in?two_factor=1")) {
        copySetCookie(res.headers, reply);
        return reply.code(302).header("location", location).send();
      }
      const target = landingPath(location);
      if (res === null || target === null) {
        const failed = location === SIGN_IN_EMAIL_TAKEN_PATH ? SIGN_IN_EMAIL_TAKEN_PATH : SIGN_IN_ERROR_PATH;
        return reply.code(302).header("location", failed).send();
      }
      copySetCookie(res.headers, reply);
      return reply.code(302).header("location", target).send();
    },
  );
}

function getMeRoute(app: FastifyInstance, auth: Auth): void {
  app.withTypeProvider<ZodTypeProvider>().get(
    "/api/v1/me",
    {
      schema: routeSchema({
        operationId: "getMe",
        summary: "Get the signed-in user",
        description: "Returns the profile of the pinned account and its current index on this device.",
        tags: ["me"],
        auth: "session",
        response: {
          status: 200,
          schema: MeResponse,
          description: "The pinned user",
          example: { user: EXAMPLE_USER, accountIndex: 0 },
        },
        errors: [],
      }),
    },
    async (req) => {
      const { index, userId } = pinnedAccount(req);
      const resolved = await auth.resolveSession(toWebHeaders(req.headers), index, userId);
      return { user: publicUser(resolved.user), accountIndex: resolved.accountIndex };
    },
  );
}

function signOutMeRoute(app: FastifyInstance, auth: Auth): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/me/sign-out",
    {
      schema: routeSchema({
        operationId: "signOutMe",
        summary: "Sign the pinned account out of this device",
        description:
          "Revokes the pinned account's device session and clears its cookie. Other accounts stay signed in; " +
          "their indexes shift down by one.",
        tags: ["me"],
        auth: "session",
        body: SignOutBody,
        response: { status: 204, description: "Signed out" },
        errors: [],
      }),
    },
    async (req, reply) => {
      const { index, userId } = pinnedAccount(req);
      copySetCookie(await auth.signOut(toWebHeaders(req.headers), index, userId), reply);
      return reply.code(204).send();
    },
  );
}

/** The identity module's HTTP surface: exactly the routes below, no Better Auth wildcard. */
export function identityRoutes(opts: IdentityRoutesOptions): FastifyPluginAsync {
  return async (app) => {
    googleCallbackRoute(app, opts.auth);
    listAccountsRoute(app, opts.auth);
    startGoogleRoute(app, opts.auth);
    getMeRoute(app, opts.auth);
    signOutMeRoute(app, opts.auth);
    await app.register(profileRoutes({ auth: opts.auth, profile: opts.profile }));
    await app.register(passkeyRoutes({ auth: opts.auth, passkeys: opts.passkeys }));
    await app.register(setupRoutes({ auth: opts.auth, setup: opts.setup }));
    await app.register(emailAuthRoutes(opts.auth, opts.emailVerification));
    await app.register(securityRoutes(opts.auth, opts.emailVerification));
    await app.register(adminUsersRoutes({
      auth: opts.auth,
      ...(opts.beforeDeleteUser ? { beforeDeleteUser: opts.beforeDeleteUser } : {}),
      ...(opts.onUserBanned ? { onUserBanned: opts.onUserBanned } : {}),
    }));
  };
}
