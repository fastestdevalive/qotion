import {
  AddPasskeyRequest,
  ConfirmPasskeyChangeRequest,
  FinishPasskeySignInRequest,
  Passkey,
  PasskeyChangeRequest,
  PasskeyCreationOptions,
  PasskeyIdParam,
  PasskeyList,
  PasskeyRequestOptions,
  RenamePasskeyRequest,
} from "@tn/core/contracts";
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { requireActor } from "../../../http/request-ctx.ts";
import { routeSchema } from "../../../http/route-doc.ts";
import type { Auth } from "../../../infra/auth/port.ts";
import { copySetCookie, toWebHeaders } from "../http-adapters.ts";
import { pinnedAccount } from "../pinned.ts";
import { AUTH_RATE_LIMIT, assertDeviceHasRoom, requirePasskeys } from "../sign-in-guard.ts";
import type { PasskeyActor, PasskeyService } from "./service.ts";

export interface PasskeyRoutesOptions {
  auth: Auth;
  passkeys: PasskeyService;
}

const EXAMPLE_CHALLENGE = "c2FtcGxlLWNoYWxsZW5nZS1ub3QtcmVhbA";
const EXAMPLE_REQUEST: PasskeyRequestOptions = { rpId: "notes.example.com", challenge: EXAMPLE_CHALLENGE, userVerification: "required" };
export const EXAMPLE_CREATION: PasskeyCreationOptions = {
  rp: { id: "notes.example.com", name: "Qotion" },
  user: { id: "c2FtcGxlLXVzZXI", name: "ada@example.com", displayName: "Ada Lovelace" },
  challenge: EXAMPLE_CHALLENGE,
  pubKeyCredParams: [{ type: "public-key", alg: -7 }],
};
const EXAMPLE_PASSKEY = {
  id: "01950000-0000-7000-8000-0000000000c1",
  name: "Apple Passwords",
  createdAt: "2026-01-05T09:00:00.000Z",
  host: "notes.example.com",
  usable: true,
};

const CONFIRM_ERRORS =
  "PASSKEY_CONFIRM_REQUIRED when the user has a passkey that works on this server, SIGN_IN_AGAIN when they have none and " +
  "signed in more than 5 minutes ago.";

const EmptyRequest = z.strictObject({}).meta({ id: "StartPasskeyRequest", description: "Empty JSON object", examples: [{}] });

function signInRoutes(app: FastifyInstance, auth: Auth): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.post(
    "/api/v1/accounts/passkey/options",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "startPasskeySignIn",
        summary: "Start signing in with a passkey",
        description:
          "Returns a WebAuthn challenge and sets its cookie; both last 5 minutes. No account pin: the caller has no " +
          "account yet, and the answer says nothing about which accounts exist.",
        tags: ["accounts"],
        auth: "device",
        body: EmptyRequest,
        response: { status: 200, schema: PasskeyRequestOptions, description: "Options for the browser", example: EXAMPLE_REQUEST },
        errors: ["NOT_FOUND", "ACCOUNT_LIMIT"],
      }),
    },
    async (req, reply) => {
      const passkeys = requirePasskeys(auth);
      await assertDeviceHasRoom(auth, req);
      const { options, setCookie } = await passkeys.startSignIn(toWebHeaders(req.headers));
      copySetCookie(setCookie, reply);
      return options;
    },
  );
  typed.post(
    "/api/v1/accounts/passkey",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "finishPasskeySignIn",
        summary: "Finish signing in with a passkey",
        description:
          "Verifies the signed challenge and sets the session cookies. PASSKEY_UNKNOWN: this server does not have the " +
          "passkey (it was removed, or belongs to another install). PASSKEY_REJECTED: expired challenge or failed check.",
        tags: ["accounts"],
        auth: "device",
        body: FinishPasskeySignInRequest,
        response: { status: 204, description: "Signed in" },
        errors: ["NOT_FOUND", "ACCOUNT_LIMIT", "PASSKEY_UNKNOWN", "PASSKEY_REJECTED"],
      }),
    },
    async (req, reply) => {
      const passkeys = requirePasskeys(auth);
      await assertDeviceHasRoom(auth, req);
      copySetCookie(await passkeys.finishSignIn(toWebHeaders(req.headers), req.body.response), reply);
      return reply.code(204).send();
    },
  );
}

function confirmRoute(app: FastifyInstance, { auth, passkeys }: PasskeyRoutesOptions): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/me/passkeys/confirm",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "confirmPasskeyChange",
        summary: "Ask for a passkey before adding or removing one",
        description:
          "Returns a WebAuthn challenge for the pinned account's own passkeys. The signed answer goes into the request that " +
          "makes the change; it works once, for 5 minutes, for this session and this change only. NOT_FOUND: no such passkey " +
          "to remove, or none that works on this server to confirm with.",
        tags: ["me"],
        auth: "session",
        body: ConfirmPasskeyChangeRequest,
        response: { status: 200, schema: PasskeyRequestOptions, description: "Options for the browser", example: EXAMPLE_REQUEST },
        errors: ["NOT_FOUND", "LAST_SIGN_IN_METHOD"],
      }),
    },
    async (req) => passkeys.startConfirm(await actorOf(auth, req), req.body.change),
  );
}

function addRoutes(app: FastifyInstance, { auth, passkeys }: PasskeyRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.post(
    "/api/v1/me/passkeys/options",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "startAddPasskey",
        summary: "Start adding a passkey",
        description:
          "Returns WebAuthn creation options for the pinned account and sets the challenge cookie; both last 5 minutes. " +
          `Without a confirmation: ${CONFIRM_ERRORS}`,
        tags: ["me"],
        auth: "session",
        body: PasskeyChangeRequest,
        response: { status: 200, schema: PasskeyCreationOptions, description: "Options for the browser", example: EXAMPLE_CREATION },
        errors: ["NOT_FOUND", "PASSKEY_CONFIRM_REQUIRED", "PASSKEY_REJECTED", "SIGN_IN_AGAIN"],
      }),
    },
    async (req, reply) => {
      const actor = await actorOf(auth, req);
      const { options, setCookie } = await passkeys.startAdd(actor, toWebHeaders(req.headers), req.body.confirmation);
      copySetCookie(setCookie, reply);
      return options;
    },
  );
  typed.post(
    "/api/v1/me/passkeys",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "addPasskey",
        summary: "Add a passkey to the signed-in user",
        description: "Stores the passkey the browser created. The challenge must come from startAddPasskey for the same account.",
        tags: ["me"],
        auth: "session",
        body: AddPasskeyRequest,
        response: { status: 204, description: "Added" },
        errors: ["NOT_FOUND", "PASSKEY_REJECTED"],
      }),
    },
    async (req, reply) => {
      await passkeys.finishAdd(await actorOf(auth, req), toWebHeaders(req.headers), req.body.response);
      return reply.code(204).send();
    },
  );
}

function manageRoutes(app: FastifyInstance, { auth, passkeys }: PasskeyRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get(
    "/api/v1/me/passkeys",
    {
      schema: routeSchema({
        operationId: "listPasskeys",
        summary: "List the signed-in user's passkeys",
        description: "Returns the pinned account's passkeys, oldest first, also those made for another host name. Keys and credential ids are not included.",
        tags: ["me"],
        auth: "session",
        response: { status: 200, schema: PasskeyList, description: "Passkeys (may be empty)", example: { items: [EXAMPLE_PASSKEY] } },
        errors: [],
      }),
    },
    async (req) => ({ items: await passkeys.list(pinnedAccount(req).userId) }),
  );
  typed.patch(
    "/api/v1/me/passkeys/:passkeyId",
    {
      schema: routeSchema({
        operationId: "renamePasskey",
        summary: "Rename a passkey",
        description: "Changes the label shown in Settings. Another user's passkey answers NOT_FOUND.",
        tags: ["me"],
        auth: "session",
        method: "PATCH",
        params: PasskeyIdParam,
        body: RenamePasskeyRequest,
        response: { status: 200, schema: Passkey, description: "The renamed passkey", example: EXAMPLE_PASSKEY },
        errors: ["NOT_FOUND"],
      }),
    },
    async (req) => passkeys.rename(pinnedAccount(req).userId, { id: req.params.passkeyId, name: req.body.name }),
  );
  typed.delete(
    "/api/v1/me/passkeys/:passkeyId",
    {
      schema: routeSchema({
        operationId: "removePasskey",
        summary: "Remove a passkey",
        description:
          "Deletes the passkey, so it no longer signs in; sessions already open stay open. LAST_SIGN_IN_METHOD when the " +
          `user would have no passkey that works on this server and no Google sign-in. Without a confirmation: ${CONFIRM_ERRORS}`,
        tags: ["me"],
        auth: "session",
        method: "DELETE",
        params: PasskeyIdParam,
        body: PasskeyChangeRequest,
        response: { status: 204, description: "Removed" },
        errors: ["NOT_FOUND", "LAST_SIGN_IN_METHOD", "PASSKEY_CONFIRM_REQUIRED", "PASSKEY_REJECTED", "SIGN_IN_AGAIN"],
      }),
    },
    async (req, reply) => {
      await passkeys.remove(await actorOf(auth, req), req.params.passkeyId, req.body.confirmation);
      return reply.code(204).send();
    },
  );
}

async function actorOf(auth: Auth, req: FastifyRequest): Promise<PasskeyActor> {
  const { index, userId } = pinnedAccount(req);
  return { session: await auth.resolveSession(toWebHeaders(req.headers), index, userId), now: requireActor(req).now };
}

export function passkeyRoutes(opts: PasskeyRoutesOptions): FastifyPluginAsync {
  return async (app) => {
    signInRoutes(app, opts.auth);
    confirmRoute(app, opts);
    addRoutes(app, opts);
    manageRoutes(app, opts);
  };
}
