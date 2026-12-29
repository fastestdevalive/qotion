import { Meta } from "@tn/core/contracts";
import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { routeSchema } from "./route-doc.ts";

export interface MetaOptions {
  version: string;
  capabilities: {
    google: boolean;
    testAuth: boolean;
    mcp?: boolean;
    passkey?: boolean;
    emailPassword?: boolean;
    twoFactor?: boolean;
    allowSignup?: boolean;
    emailVerification?: boolean;
  };
  getAllowSignup?: () => Promise<boolean>;
}

/** Exposes server version, protocol version, and enabled capabilities at `GET /api/v1/meta`. */
export const metaPlugin: FastifyPluginAsync<MetaOptions> = async (app, opts) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/api/v1/meta",
    {
      schema: routeSchema({
        operationId: "getMeta",
        summary: "API metadata and capabilities",
        description: "Returns server version, protocol version, minimum supported client version, and enabled capabilities.",
        tags: ["meta"],
        auth: "public",
        response: {
          status: 200,
          schema: Meta,
          description: "Server metadata",
          example: {
            serverVersion: "0.1.0",
            protocol: 1,
            minClientVersion: "0.0.0",
            capabilities: { google: false, testAuth: false },
          },
        },
        errors: [],
      }),
    },
    async () => {
      const allowSignup = opts.getAllowSignup ? await opts.getAllowSignup() : opts.capabilities.allowSignup;
      return {
        serverVersion: opts.version,
        protocol: 1 as const,
        minClientVersion: "0.0.0",
        capabilities: {
          google: opts.capabilities.google,
          testAuth: opts.capabilities.testAuth,
          ...(opts.capabilities.mcp !== undefined ? { mcp: opts.capabilities.mcp } : {}),
          ...(opts.capabilities.passkey !== undefined ? { passkey: opts.capabilities.passkey } : {}),
          ...(opts.capabilities.emailPassword !== undefined ? { emailPassword: opts.capabilities.emailPassword } : {}),
          ...(opts.capabilities.twoFactor !== undefined ? { twoFactor: opts.capabilities.twoFactor } : {}),
          ...(allowSignup !== undefined ? { allowSignup } : {}),
          ...(opts.capabilities.emailVerification !== undefined ? { emailVerification: opts.capabilities.emailVerification } : {}),
        },
      };
    },
  );
};
