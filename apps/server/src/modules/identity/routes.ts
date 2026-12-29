import {
  AccountsResponse,
  GoogleCallbackQuery,
  GoogleSignInRequest,
  GoogleSignInResponse,
  MAX_DEVICE_ACCOUNTS,
  MeResponse,
  type DeviceAccount,
} from "@tn/core/contracts";
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { AppError } from "../../errors.ts";
import { routeSchema } from "../../http/route-doc.ts";
import type { Auth } from "../../infra/auth/port.ts";
import { appSignInRoutes } from "./app-sign-in/routes.ts";
import { copySetCookie, landingPath, publicImage, publicUser, toRequest, toWebHeaders } from "./http-adapters.ts";
import { pinnedAccount } from "./pinned.ts";
import { profileRoutes } from "./profile/routes.ts";
import type { ProfileService } from "./service.ts";

export interface IdentityRoutesOptions {
  auth: Auth;
  profile: ProfileService;
  /** Accept Expo Go links in the phone app's sign-in (`EXPO_GO=1`). */
  expoGo?: boolean;
}

const EXAMPLE_USER_ID = "01950000-0000-7000-8000-000000000001";
const EXAMPLE_USER = { id: EXAMPLE_USER_ID, email: "ada@example.com", name: "Ada Lovelace", image: null };

/** Fixed app path the callback sends the browser to on failure (the success path is `SIGN_IN_DONE_PATH`). */
const SIGN_IN_ERROR_PATH = "/sign-in?error=google";
const SIGN_IN_LIMIT_PATH = "/sign-in?error=account_limit";

/** Same `auth` bucket as `bucketFor("/api/auth/*")`, stated per route so the limit is explicit. */
const AUTH_RATE_LIMIT = { bucket: "auth", max: 20, windowMs: 60_000, keyBy: "ip" } as const;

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

/** A device holds `MAX_DEVICE_ACCOUNTS`; one more sign-in would leave a live session no cookie points at (S2). */
async function deviceIsFull(auth: Auth, req: FastifyRequest): Promise<boolean> {
  return (await auth.listAccounts(toWebHeaders(req.headers))).length >= MAX_DEVICE_ACCOUNTS;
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
      if (await deviceIsFull(auth, req)) throw new AppError("ACCOUNT_LIMIT");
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
          "(new users add new=1). A device already holding 5 accounts redirects to /sign-in?error=account_limit and any other " +
          "failure to /sign-in?error=google; no detail reaches the URL.",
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
      const target = res !== null && res.status >= 300 && res.status < 400 ? landingPath(res.headers.get("location")) : null;
      if (res === null || target === null) return reply.code(302).header("location", SIGN_IN_ERROR_PATH).send();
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
    await app.register(appSignInRoutes({ auth: opts.auth, expoGo: opts.expoGo === true }));
    await app.register(profileRoutes({ auth: opts.auth, profile: opts.profile }));
  };
}
