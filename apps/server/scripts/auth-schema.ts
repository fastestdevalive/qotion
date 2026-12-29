import { randomUUID } from "node:crypto";
import { mcp } from "@better-auth/mcp";
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { jwt, multiSession } from "better-auth/plugins";

// Schema-generation config only (never loaded at runtime). Mirrors runtime id options so
// `@better-auth/cli generate` emits `text` PK/FK columns and all core and OAuth tables.
export const auth = betterAuth({
  baseURL: "https://example.invalid",
  database: drizzleAdapter({}, { provider: "pg" }),
  emailAndPassword: { enabled: false },
  plugins: [
    multiSession(),
    jwt(),
    passkey(),
    { id: "passkey-host", schema: { passkey: { fields: { rpId: { type: "string", required: true } } } } },
    // @ts-expect-error -- upstream @better-auth/mcp 1.7.29 init() return type mismatch with BetterAuthPlugin
    mcp({
      loginPage: "/sign-in",
      consentPage: "/oauth/consent",
      resource: "https://example.invalid/mcp",
    }),
  ],
  advanced: {
    database: {
      generateId: () => randomUUID(),
    },
  },
});
