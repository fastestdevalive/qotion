import type { PasskeyAssertion, PasskeyAttestation, PasskeyCreationOptions, PasskeyRequestOptions } from "@tn/core/contracts";
import { browserSupportsWebAuthn, startAuthentication, startRegistration, WebAuthnError } from "@simplewebauthn/browser";
import { ApiError } from "../api/errors.ts";

/** A passkey step that failed; `message` is written for the user */
export class PasskeyError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "PasskeyError";
  }
}

export async function createPasskey(getOptions: () => Promise<PasskeyCreationOptions>): Promise<PasskeyAttestation> {
  assertSupported();
  const optionsJSON = await getOptions();
  try {
    return await startRegistration({ optionsJSON });
  } catch (err) {
    throw new PasskeyError(createFailure(err, (optionsJSON.excludeCredentials ?? []).length > 0), err);
  }
}

export async function askForPasskey(getOptions: () => Promise<PasskeyRequestOptions>): Promise<PasskeyAssertion> {
  assertSupported();
  const optionsJSON = await getOptions();
  try {
    return await startAuthentication({ optionsJSON });
  } catch (err) {
    if (isNotAllowed(err)) {
      throw new PasskeyError("No passkey was used. Either it was cancelled, or this device has none for Qotion.", err);
    }
    throw new PasskeyError("Your device couldn't use the passkey. Please try again.", err);
  }
}

/** Text for a failed passkey request, or null when the error is not about passkeys */
export function passkeyErrorText(err: unknown): string | null {
  if (err instanceof PasskeyError) return err.message;
  return err instanceof ApiError ? (SERVER_TEXT[err.code] ?? null) : null;
}

const SERVER_TEXT: Readonly<Record<string, string>> = {
  PASSKEY_UNKNOWN: "This server doesn't have that passkey. It may have been removed. Try another one.",
  PASSKEY_REJECTED: "The passkey check failed or took too long. Please try again.",
  ORIGIN_REJECTED: "Passkeys only work at this server's own address, the one set as APP_URL. Open Qotion there.",
  PASSKEY_CONFIRM_REQUIRED: "Your passkeys changed in another window. Please try again.",
  LAST_SIGN_IN_METHOD: "Nothing else would let you sign in here. Add another passkey before you remove this one.",
};

function assertSupported(): void {
  if (!browserSupportsWebAuthn()) throw new PasskeyError("This browser can't use passkeys. Update it, or open Qotion in another one.");
}

function createFailure(err: unknown, hasPasskey: boolean): string {
  if (isNotAllowed(err)) return "No passkey was created. It was cancelled or took too long. Please try again.";
  switch (err instanceof WebAuthnError ? err.code : null) {
    case "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED":
      return "This device already has a passkey for this account.";
    case "ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT":
    case "ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT":
      return "This device can't keep a passkey protected by a fingerprint, face or PIN. Try another device.";
    default:
      // An iPhone that has it through iCloud Keychain gives no reason
      return hasPasskey
        ? "The passkey couldn't be created. A phone that shares its passwords with this device may already have your passkey."
        : "Your device couldn't create the passkey. Please try again.";
  }
}

const isNotAllowed = (err: unknown): boolean => err instanceof Error && err.name === "NotAllowedError";
