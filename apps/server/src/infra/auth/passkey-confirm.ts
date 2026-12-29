import { generateAuthenticationOptions, verifyAuthenticationResponse } from "@simplewebauthn/server";
import { PasskeyRequestOptions, type PasskeyAssertion, type UserId } from "@tn/core/contracts";
import { AppError } from "../../errors.ts";
import type { AuthPasskeys, PasskeyConfirmScope } from "./port.ts";

const CONFIRM_TTL_MS = 5 * 60 * 1000;

type Where = { field: string; value: string }[];

/** The parts of Better Auth's storage this needs */
interface AuthStore {
  adapter: {
    findMany<T>(query: { model: string; where: Where }): Promise<T[]>;
    findOne<T>(query: { model: string; where: Where }): Promise<T | null>;
    update(query: { model: string; where: Where; update: Record<string, unknown> }): Promise<unknown>;
  };
  internalAdapter: {
    createVerificationValue(data: { identifier: string; value: string; expiresAt: Date }): Promise<unknown>;
    consumeVerificationValue(identifier: string): Promise<{ value: string } | null>;
  };
}

export interface PasskeyConfirmDeps {
  context: Promise<AuthStore>;
  origin: string;
  rpId: string;
}

interface StoredPasskey {
  id: string;
  credentialID: string;
  publicKey: string;
  counter: number;
}

/** A passkey check that signs nobody in. Better Auth's own always opens a session, so this one is separate */
export function createPasskeyConfirm(deps: PasskeyConfirmDeps): Pick<AuthPasskeys, "startConfirm" | "finishConfirm"> {
  const ownPasskeys = (userId: UserId): Where => [
    { field: "userId", value: userId },
    { field: "rpId", value: deps.rpId },
  ];

  return {
    async startConfirm(scope) {
      const { adapter, internalAdapter } = await deps.context;
      const own = await adapter.findMany<StoredPasskey>({ model: "passkey", where: ownPasskeys(scope.userId) });
      const options = await generateAuthenticationOptions({
        rpID: deps.rpId,
        userVerification: "required",
        allowCredentials: own.map((passkey) => ({ id: passkey.credentialID })),
      });
      const expiresAt = new Date(Date.now() + CONFIRM_TTL_MS);
      await internalAdapter.createVerificationValue({ identifier: identifierOf(scope), value: options.challenge, expiresAt });
      return PasskeyRequestOptions.parse(options);
    },

    async finishConfirm(scope, response) {
      const { adapter, internalAdapter } = await deps.context;
      // Used up before any check, so a wrong answer cannot be followed by another guess
      const challenge = await internalAdapter.consumeVerificationValue(identifierOf(scope));
      const where = [...ownPasskeys(scope.userId), { field: "credentialID", value: response.id }];
      const passkey = await adapter.findOne<StoredPasskey>({ model: "passkey", where });
      if (challenge === null || passkey === null) throw new AppError("PASSKEY_REJECTED");
      const counter = await verifiedCounter(deps, { response, challenge: challenge.value, passkey });
      await adapter.update({ model: "passkey", where: [{ field: "id", value: passkey.id }], update: { counter } });
    },
  };
}

/** The session and the change are part of the key, so another user's or another change's challenge is never found */
const identifierOf = ({ sessionId, purpose }: PasskeyConfirmScope): string => `passkey-confirm:${sessionId}:${purpose}`;

async function verifiedCounter(
  { origin, rpId }: PasskeyConfirmDeps,
  answer: { response: PasskeyAssertion; challenge: string; passkey: StoredPasskey },
): Promise<number> {
  const { response, challenge, passkey } = answer;
  const result = await verifyAuthenticationResponse({
    response: { ...response, clientExtensionResults: {} },
    expectedChallenge: challenge,
    expectedOrigin: origin,
    expectedRPID: rpId,
    credential: { id: passkey.credentialID, publicKey: new Uint8Array(Buffer.from(passkey.publicKey, "base64")), counter: passkey.counter },
    requireUserVerification: true,
  }).catch((err: unknown) => {
    throw new AppError("PASSKEY_REJECTED", err instanceof Error ? err.message : undefined);
  });
  if (!result.verified) throw new AppError("PASSKEY_REJECTED");
  return result.authenticationInfo.newCounter;
}
