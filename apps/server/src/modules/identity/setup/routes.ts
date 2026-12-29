import { FinishPasswordSetupRequest, FinishPasswordSetupResponse, FinishSetupRequest, PasskeyCreationOptions, ReadSetupLinkRequest, SetupLinkInfo, StartSetupRequest } from "@tn/core/contracts";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { routeSchema } from "../../../http/route-doc.ts";
import type { Auth } from "../../../infra/auth/port.ts";
import { copySetCookie, toWebHeaders } from "../http-adapters.ts";
import { EXAMPLE_CREATION } from "../passkeys/routes.ts";
import { AUTH_RATE_LIMIT, assertDeviceHasRoom } from "../sign-in-guard.ts";
import type { SetupService } from "./service.ts";

export interface SetupRoutesOptions {
  auth: Auth;
  setup: SetupService;
}

function readLinkRoute(app: FastifyInstance, setup: SetupService): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/setup/link",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "readSetupLink",
        summary: "Read a setup link",
        description:
          "Says whether the link creates the first account or adds a passkey to an existing one. Does not use the link up. " +
          "SETUP_LINK_INVALID: unknown, used, older than one hour, or a first-account link after an account exists.",
        tags: ["accounts"],
        auth: "device",
        body: ReadSetupLinkRequest,
        response: { status: 200, schema: SetupLinkInfo, description: "What the link is for", example: { user: null } },
        errors: ["NOT_FOUND", "SETUP_LINK_INVALID"],
      }),
    },
    async (req) => {
      const user = await setup.read(req.body.token);
      return { user: user === null ? null : { name: user.name, email: user.email } };
    },
  );
}

function startSetupRoute(app: FastifyInstance, { auth, setup }: SetupRoutesOptions): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/setup/options",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "startSetup",
        summary: "Start creating the passkey of a setup link",
        description: "Returns WebAuthn creation options and sets the challenge cookie. Nothing is stored for the account yet.",
        tags: ["accounts"],
        auth: "device",
        body: StartSetupRequest,
        response: { status: 200, schema: PasskeyCreationOptions, description: "Options for the browser", example: EXAMPLE_CREATION },
        errors: ["NOT_FOUND", "ACCOUNT_LIMIT", "SETUP_LINK_INVALID"],
      }),
    },
    async (req, reply) => {
      await assertDeviceHasRoom(auth, req);
      const { options, setCookie } = await setup.start(toWebHeaders(req.headers), req.body);
      copySetCookie(setCookie, reply);
      return options;
    },
  );
}

function finishSetupRoute(app: FastifyInstance, { auth, setup }: SetupRoutesOptions): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/setup",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "finishSetup",
        summary: "Use a setup link",
        description:
          "Creates the first account, or finds the account of a recovery link, stores the passkey, signs in and uses the link up. " +
          "If any step fails nothing is stored and the link still works.",
        tags: ["accounts"],
        auth: "device",
        body: FinishSetupRequest,
        response: { status: 204, description: "Signed in" },
        errors: ["NOT_FOUND", "ACCOUNT_LIMIT", "SETUP_LINK_INVALID", "PASSKEY_REJECTED"],
      }),
    },
    async (req, reply) => {
      await assertDeviceHasRoom(auth, req);
      copySetCookie(await setup.finish(toWebHeaders(req.headers), req.body), reply);
      return reply.code(204).send();
    },
  );
}

function finishPasswordSetupRoute(app: FastifyInstance, { auth, setup }: SetupRoutesOptions): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/setup/password",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "finishPasswordSetup",
        summary: "Use a setup link to set a password",
        description:
          "Creates the first account with a password, or resets the password of a recovery link's account, signs in and uses the link up. " +
          "Returns twoFactorRequired=true if the recovered account has 2FA enabled.",
        tags: ["accounts"],
        auth: "device",
        body: FinishPasswordSetupRequest,
        response: {
          status: 200,
          schema: FinishPasswordSetupResponse,
          description: "Password set; signed in unless 2FA challenge is required",
          example: { twoFactorRequired: false },
        },
        errors: ["ACCOUNT_LIMIT", "SETUP_LINK_INVALID", "VALIDATION_FAILED"],
      }),
    },
    async (req, reply) => {
      await assertDeviceHasRoom(auth, req);
      const res = await setup.finishPassword(toWebHeaders(req.headers), req.body);
      copySetCookie(res.setCookie, reply);
      return { twoFactorRequired: res.twoFactorRequired };
    },
  );
}

export function setupRoutes(opts: SetupRoutesOptions): FastifyPluginAsync {
  return async (app) => {
    readLinkRoute(app, opts.setup);
    startSetupRoute(app, opts);
    finishSetupRoute(app, opts);
    finishPasswordSetupRoute(app, opts);
  };
}
