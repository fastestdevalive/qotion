import { getAuthenticatorName, passkey } from "@better-auth/passkey";
import { MAX_DEVICE_ACCOUNTS, PasskeyCreationOptions, PasskeyRequestOptions, type SetupAccount } from "@tn/core/contracts";
import { betterAuth, type BetterAuthOptions, type BetterAuthPlugin } from "better-auth";
import { APIError, isAPIError } from "better-auth/api";
import { multiSession } from "better-auth/plugins";
import type { Db } from "../../db/client.ts";
import { eq } from "drizzle-orm";
import * as identityTables from "../../modules/identity/tables.ts";
import { AppError } from "../../errors.ts";
import { PASSKEY_CHALLENGE_COOKIE, passkeyCookieHeader } from "./cookies.ts";
import { createPasskeyConfirm } from "./passkey-confirm.ts";
import type { AuthPasskeys, AuthUser, SetupOwner } from "./port.ts";
import { toAuthUser } from "./session.ts";

export interface PasskeyDeps {
  db: Pick<Db, "orm">;
  appUrl: string;
  isProduction: boolean;
  baseConfig(orm: Db["orm"]): BetterAuthOptions;
  onUserCreated(user: AuthUser): Promise<void>;
}

/** Who a new passkey is for. `purpose` ties the challenge to one user or one setup link */
interface Registration {
  userId: string;
  email: string;
  name: string;
  purpose: string;
}

interface Ceremony {
  registration?: Registration;
  /** Runs once the passkey's answer has passed every check */
  onVerified?: () => void;
}

const forUser = (user: AuthUser): Registration => ({ userId: user.id, email: user.email, name: user.name, purpose: `user:${user.id}` });

const forSetup = (linkId: string, owner: SetupOwner): Registration => ({
  userId: "id" in owner ? owner.id : "first",
  email: owner.email,
  name: owner.name,
  purpose: `setup:${linkId}`,
});

export function createPasskeys(deps: PasskeyDeps): AuthPasskeys {
  const { orm } = deps.db;
  const { origin, hostname: rpId } = new URL(deps.appUrl);
  const shared = passkeyAuth(deps, deps.baseConfig(orm));
  const ceremonyHeaders = (headers: Headers): Headers => {
    const scoped = new Headers(headers);
    scoped.set("cookie", passkeyCookieHeader(headers.get("cookie"), deps.isProduction));
    return scoped;
  };

  async function startRegistration(headers: Headers, registration: Registration) {
    const auth = passkeyAuth(deps, deps.baseConfig(orm), { registration });
    const query = { context: registration.purpose };
    const res = await auth.api.generatePasskeyRegistrationOptions({ headers: ceremonyHeaders(headers), query, returnHeaders: true });
    return { options: PasskeyCreationOptions.parse(res.response), setCookie: res.headers };
  }

  return {
    rpId,
    ...createPasskeyConfirm({ context: shared.$context, origin, rpId }),

    async startSignIn(headers) {
      const res = await shared.api.generatePasskeyAuthenticationOptions({ headers: ceremonyHeaders(headers), returnHeaders: true });
      return { options: PasskeyRequestOptions.parse(res.response), setCookie: res.headers };
    },

    async finishSignIn(headers, response) {
      let verified = false;
      const auth = passkeyAuth(deps, deps.baseConfig(orm), { onVerified: () => (verified = true) });
      const body = { response: { ...response, clientExtensionResults: {} } };
      const call = auth.api.verifyPasskeyAuthentication({ headers: ceremonyHeaders(headers), body, returnHeaders: true });
      const res = await call.catch((err: unknown) => {
        if (isAPIError(err) && (err.body?.code === "BANNED_USER" || err.statusCode === 403)) {
          throw new AppError("FORBIDDEN", "Account is banned");
        }
        // Better Auth reports whatever breaks after this point as the same 400 as a bad signature
        if (verified) throw new Error("Passkey sign-in failed after the passkey was accepted", { cause: err });
        return rejectPasskey(err);
      });
      return res.headers;
    },

    startAdd: (headers, user) => startRegistration(headers, forUser(user)),

    async finishAdd(headers, user, response) {
      const auth = passkeyAuth(deps, deps.baseConfig(orm), { registration: forUser(user) });
      await auth.api.verifyPasskeyRegistration({ headers: ceremonyHeaders(headers), body: { response } }).catch(rejectPasskey);
    },

    startSetup: (headers, { linkId, owner }) => startRegistration(headers, forSetup(linkId, owner)),

    async finishSetup(headers, { linkId, claim, response }) {
      const { setCookie, user, created } = await orm.transaction(async (tx) => {
        const owner = await claim({ orm: tx });
        const config = deps.baseConfig(tx);
        const user = "id" in owner ? owner : await createFirstUser(config, tx, owner);
        const auth = passkeyAuth(deps, config, { registration: forSetup(linkId, user) });
        const body = { response, createSession: true };
        const res = await auth.api.verifyPasskeyRegistration({ headers: ceremonyHeaders(headers), body, returnHeaders: true }).catch(rejectPasskey);
        return { setCookie: res.headers, user, created: !("id" in owner) };
      });
      if (created) await deps.onUserCreated(user);
      return setCookie;
    },
  };
}

/** One instance per ceremony: the options carry who it is for, and `config` which transaction it writes in */
function passkeyAuth(deps: PasskeyDeps, config: BetterAuthOptions, { registration, onVerified }: Ceremony = {}) {
  const { origin, hostname } = new URL(deps.appUrl);
  return betterAuth({
    ...config,
    plugins: [
      multiSession({ maximumSessions: MAX_DEVICE_ACCOUNTS }),
      passkey({
        rpID: hostname,
        rpName: "Qotion",
        origin,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        advanced: { webAuthnChallengeCookie: PASSKEY_CHALLENGE_COOKIE },
        ...(registration === undefined ? {} : { registration: registrationOptions(registration) }),
        ...(onVerified === undefined ? {} : { authentication: { afterVerification: onVerified } }),
      }),
      passkeyHost(hostname),
    ],
  });
}

/** Stores the host name next to every new passkey, which Better Auth doesn't */
function passkeyHost(rpId: string): BetterAuthPlugin {
  const field = { type: "string", required: true, input: false, defaultValue: () => rpId } as const;
  return { id: "passkey-host", schema: { passkey: { fields: { rpId: field } } } };
}

interface VerifiedRegistration {
  ctx: { context: { adapter: { findOne(query: { model: string; where: { field: string; value: string }[] }): Promise<unknown> } } };
  context?: string | null;
  verification: { registrationInfo?: { aaguid: string; credential: { id: string } } };
}

function registrationOptions({ userId, email, name, purpose }: Registration) {
  return {
    // The caller has checked the session or the setup link; Better Auth sees neither
    requireSession: false,
    resolveUser: () => ({ id: userId, name: email, displayName: name }),
    afterVerification: async ({ ctx, context, verification: { registrationInfo } }: VerifiedRegistration) => {
      if (context !== purpose) throw new APIError("BAD_REQUEST", { code: "WRONG_PURPOSE" });
      // The unique index would refuse it too, but as a server error
      const where = [{ field: "credentialID", value: registrationInfo?.credential.id ?? "" }];
      const taken = await ctx.context.adapter.findOne({ model: "passkey", where });
      if (taken !== null) throw new APIError("BAD_REQUEST", { code: "CREDENTIAL_TAKEN" });
      return { userId, name: getAuthenticatorName(registrationInfo?.aaguid) ?? "Passkey" };
    },
  };
}

/** Skips SIGNUP_MODE on purpose: only someone who can read the server's log or run its CLI has the link */
async function createFirstUser(config: BetterAuthOptions, orm: Db["orm"], account: SetupAccount): Promise<AuthUser> {
  const { internalAdapter } = await betterAuth({ ...config, databaseHooks: {} }).$context;
  const created = await internalAdapter.createUser({ ...account, emailVerified: false }, { method: "passkey" });
  await orm.update(identityTables.user).set({ role: "admin" }).where(eq(identityTables.user.id, created.id));
  return toAuthUser({ ...created, role: "admin" });
}

/** Only for a refused passkey; what broke on our side stays a server error */
function rejectPasskey(err: unknown): never {
  if (!isAPIError(err) || err.statusCode >= 500) throw err;
  if (err.body?.code === "BANNED_USER" || err.statusCode === 403) {
    throw new AppError("FORBIDDEN", "Account is banned");
  }
  throw new AppError(err.body?.code === "PASSKEY_NOT_FOUND" ? "PASSKEY_UNKNOWN" : "PASSKEY_REJECTED");
}
