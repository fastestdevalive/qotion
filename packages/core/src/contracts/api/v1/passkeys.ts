import { z } from "zod";
import { PasskeyId } from "../../ids.ts";
import { DISPLAY_NAME_MAX } from "./me.ts";

const base64Url = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/);
const CredentialId = base64Url(2048);
const ClientData = base64Url(8192);
const PublicKeyType = z.literal("public-key");
const CredentialRef = z.object({ id: CredentialId, type: PublicKeyType });
const EXAMPLE_CHALLENGE = "c2FtcGxlLWNoYWxsZW5nZS1ub3QtcmVhbA";

/** What `navigator.credentials.create()` needs, in its JSON form */
export const PasskeyCreationOptions = z
  .object({
    rp: z.object({ id: z.string().optional(), name: z.string() }),
    user: z.object({ id: z.string(), name: z.string(), displayName: z.string() }),
    challenge: z.string(),
    pubKeyCredParams: z.array(z.object({ type: PublicKeyType, alg: z.number().int() })),
    timeout: z.number().optional(),
    excludeCredentials: z.array(CredentialRef).optional(),
    authenticatorSelection: z
      .object({
        residentKey: z.enum(["discouraged", "preferred", "required"]).optional(),
        requireResidentKey: z.boolean().optional(),
        userVerification: z.enum(["discouraged", "preferred", "required"]).optional(),
      })
      .optional(),
    attestation: z.enum(["direct", "enterprise", "indirect", "none"]).optional(),
  })
  .meta({
    id: "PasskeyCreationOptions",
    description: "WebAuthn creation options in JSON form (byte fields are base64url)",
    examples: [
      {
        rp: { id: "notes.example.com", name: "Qotion" },
        user: { id: "c2FtcGxlLXVzZXI", name: "ada@example.com", displayName: "Ada Lovelace" },
        challenge: EXAMPLE_CHALLENGE,
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      },
    ],
  });
export type PasskeyCreationOptions = z.infer<typeof PasskeyCreationOptions>;

/** What `navigator.credentials.get()` needs, in its JSON form */
export const PasskeyRequestOptions = z
  .object({
    rpId: z.string().optional(),
    challenge: z.string(),
    timeout: z.number().optional(),
    allowCredentials: z.array(CredentialRef).optional(),
    userVerification: z.enum(["discouraged", "preferred", "required"]).optional(),
  })
  .meta({
    id: "PasskeyRequestOptions",
    description: "WebAuthn request options in JSON form (byte fields are base64url)",
    examples: [{ rpId: "notes.example.com", challenge: EXAMPLE_CHALLENGE, userVerification: "required" }],
  });
export type PasskeyRequestOptions = z.infer<typeof PasskeyRequestOptions>;

export const PasskeyAttestation = z
  .object({
    id: CredentialId,
    rawId: CredentialId,
    type: PublicKeyType,
    response: z.object({
      clientDataJSON: ClientData,
      attestationObject: base64Url(65_536),
      transports: z.array(z.string().max(32)).max(16).optional(),
    }),
  })
  .meta({ id: "PasskeyAttestation", description: "WebAuthn registration response in JSON form" });
export type PasskeyAttestation = z.infer<typeof PasskeyAttestation>;

export const PasskeyAssertion = z
  .object({
    id: CredentialId,
    rawId: CredentialId,
    type: PublicKeyType,
    response: z.object({
      clientDataJSON: ClientData,
      authenticatorData: base64Url(8192),
      signature: base64Url(4096),
      userHandle: z.string().max(256).optional(),
    }),
  })
  .meta({ id: "PasskeyAssertion", description: "WebAuthn authentication response in JSON form" });
export type PasskeyAssertion = z.infer<typeof PasskeyAssertion>;

export const FinishPasskeySignInRequest = z
  .strictObject({ response: PasskeyAssertion })
  .meta({ id: "FinishPasskeySignInRequest", description: "The signed sign-in challenge" });

export const AddPasskeyRequest = z
  .strictObject({ response: PasskeyAttestation })
  .meta({ id: "AddPasskeyRequest", description: "The passkey the browser created for this account" });

/** A confirmation is good for the one change it was asked for */
export const PasskeyChange = z
  .discriminatedUnion("action", [
    z.strictObject({ action: z.literal("add") }),
    z.strictObject({ action: z.literal("remove"), passkeyId: PasskeyId }),
  ])
  .meta({ id: "PasskeyChange", description: "A change to the user's passkeys", examples: [{ action: "add" }] });
export type PasskeyChange = z.infer<typeof PasskeyChange>;

export const ConfirmPasskeyChangeRequest = z
  .strictObject({ change: PasskeyChange })
  .meta({ id: "ConfirmPasskeyChangeRequest", description: "The change to confirm", examples: [{ change: { action: "add" } }] });

export const PasskeyChangeRequest = z.strictObject({ confirmation: PasskeyAssertion.optional() }).meta({
  id: "PasskeyChangeRequest",
  description: "`confirmation` is the signed challenge from /me/passkeys/confirm; without a usable passkey, leave it out",
  examples: [{}],
});

export const PASSKEY_NAME_MAX = 80;

const EXAMPLE_PASSKEY = {
  id: "01950000-0000-7000-8000-0000000000c1",
  name: "Apple Passwords",
  createdAt: "2026-01-05T09:00:00.000Z",
  host: "notes.example.com",
  usable: true,
};

export const Passkey = z
  .object({
    id: PasskeyId,
    name: z.string(),
    createdAt: z.iso.datetime(),
    host: z.string().describe("The host name the passkey was created for, the only one it works on"),
    usable: z.boolean().describe("Whether that is this server's host name now"),
  })
  .meta({ id: "Passkey", description: "One passkey of the signed-in user", examples: [EXAMPLE_PASSKEY] });
export type Passkey = z.infer<typeof Passkey>;

export const PasskeyList = z
  .object({ items: z.array(Passkey) })
  .meta({ id: "PasskeyList", description: "The signed-in user's passkeys, oldest first", examples: [{ items: [EXAMPLE_PASSKEY] }] });
export type PasskeyList = z.infer<typeof PasskeyList>;

export const PasskeyIdParam = z.object({ passkeyId: PasskeyId });

export const RenamePasskeyRequest = z
  .strictObject({ name: z.string().trim().min(1).max(PASSKEY_NAME_MAX) })
  .meta({ id: "RenamePasskeyRequest", description: "New name of a passkey", examples: [{ name: "Work laptop" }] });
export type RenamePasskeyRequest = z.infer<typeof RenamePasskeyRequest>;

/** 32 random bytes in base64url */
const SetupToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const EXAMPLE_TOKEN = "EXAMPLE-setup-token-not-a-real-one-00000000";

export const SetupAccount = z
  .strictObject({
    name: z.string().trim().min(1).max(DISPLAY_NAME_MAX),
    email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  })
  .meta({ id: "SetupAccount", description: "Name and email of the first account" });
export type SetupAccount = z.infer<typeof SetupAccount>;

export const ReadSetupLinkRequest = z
  .strictObject({ token: SetupToken })
  .meta({ id: "ReadSetupLinkRequest", description: "The token after # in a setup link", examples: [{ token: EXAMPLE_TOKEN }] });

export const SetupLinkInfo = z
  .object({ user: z.object({ name: z.string(), email: z.string() }).nullable() })
  .meta({
    id: "SetupLinkInfo",
    description: "Whose account a setup link opens; a null user means it creates the first account",
    examples: [{ user: null }],
  });
export type SetupLinkInfo = z.infer<typeof SetupLinkInfo>;

export const StartSetupRequest = z
  .strictObject({ token: SetupToken, account: SetupAccount.optional() })
  .meta({ id: "StartSetupRequest", description: "Setup token, with `account` when the link creates the first account" });
export type StartSetupRequest = z.infer<typeof StartSetupRequest>;

export const FinishSetupRequest = StartSetupRequest.extend({ response: PasskeyAttestation }).meta({
  id: "FinishSetupRequest",
  description: "Same fields as the start request, with the passkey the browser created",
});
export type FinishSetupRequest = z.infer<typeof FinishSetupRequest>;
