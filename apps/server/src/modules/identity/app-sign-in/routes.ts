import {
  APP_SIGN_IN_REDIRECT,
  AppSignInCodeRequest,
  AppSignInCodeResponse,
  AppSignInRequest,
  AppSignInResponse,
  MAX_DEVICE_ACCOUNTS,
} from "@tn/core/contracts";
import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { AppError } from "../../../errors.ts";
import { routeSchema } from "../../../http/route-doc.ts";
import type { Auth } from "../../../infra/auth/port.ts";
import { copySetCookie, toWebHeaders } from "../http-adapters.ts";
import { pinnedAccount } from "../pinned.ts";

export interface AppSignInRoutesOptions {
  auth: Auth;
  /** Also accept Expo Go links, for running a development copy of the phone app. */
  expoGo: boolean;
}

const AUTH_RATE_LIMIT = { bucket: "auth", max: 20, windowMs: 60_000, keyBy: "ip" } as const;

const CODE_SCHEMA = routeSchema({
  operationId: "createAppSignInCode",
  summary: "Create a code that signs the phone app in",
  description:
    "Called by the browser page the phone app opened, after the user confirms. Returns the link that reopens the " +
    "app with a code. The code works once, within a minute, and only with the verifier of the given challenge.",
  tags: ["me"],
  auth: "session",
  body: AppSignInCodeRequest,
  response: {
    status: 200,
    schema: AppSignInCodeResponse,
    description: "Where to send the browser",
    example: { url: `${APP_SIGN_IN_REDIRECT}?code=example` },
  },
  errors: ["FORBIDDEN"],
});

const REDEEM_SCHEMA = routeSchema({
  operationId: "redeemAppSignInCode",
  summary: "Sign the phone app in with a code",
  description:
    "Called by the phone app. Trades the code and its PKCE verifier for a new session on this device, " +
    "separate from the browser's session.",
  tags: ["accounts"],
  auth: "device",
  body: AppSignInRequest,
  response: { status: 200, schema: AppSignInResponse, description: "Signed in", example: { accountIndex: 0 } },
  errors: ["INVALID_TOKEN", "ACCOUNT_LIMIT"],
});

/** Browser-to-app sign-in: the browser asks for a code, the app redeems it. */
export function appSignInRoutes({ auth, expoGo }: AppSignInRoutesOptions): FastifyPluginAsync {
  return async (app) => {
    const typed = app.withTypeProvider<ZodTypeProvider>();
    typed.post("/api/v1/me/app-sign-in", { config: { rateLimit: AUTH_RATE_LIMIT }, schema: CODE_SCHEMA }, async (req) => {
      const { codeChallenge, redirectUri } = req.body;
      if (redirectUri !== APP_SIGN_IN_REDIRECT && !expoGo) throw new AppError("FORBIDDEN", "Expo Go sign-in is off");
      const { index, userId } = pinnedAccount(req);
      const { user } = await auth.resolveSession(toWebHeaders(req.headers), index, userId);
      const code = await auth.createAppCode(user.id, codeChallenge);
      return { url: `${redirectUri}?code=${code}` };
    });

    typed.post(
      "/api/v1/accounts/app",
      { config: { rateLimit: AUTH_RATE_LIMIT }, schema: REDEEM_SCHEMA },
      async (req, reply) => {
        const headers = toWebHeaders(req.headers);
        const { length } = await auth.listAccounts(headers);
        if (length >= MAX_DEVICE_ACCOUNTS) throw new AppError("ACCOUNT_LIMIT");
        copySetCookie(await auth.redeemAppCode(headers, req.body), reply);
        // Accounts are ordered oldest session first, so the new one is last.
        return { accountIndex: length };
      },
    );
  };
}
