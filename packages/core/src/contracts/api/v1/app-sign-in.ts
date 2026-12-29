import { z } from "zod";
import { MAX_DEVICE_ACCOUNTS } from "./accounts.ts";

/** Where the phone app is reopened after a browser sign-in. */
export const APP_SIGN_IN_REDIRECT = "qotion://auth";

/** A SHA-256 digest in unpadded base64url is always 43 characters (RFC 7636 `S256`). */
export const AppCodeChallenge = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/**
 * The phone app's own scheme, or Expo Go's link to a development copy of the app. The server refuses the
 * second form unless `EXPO_GO=1`.
 */
export const AppRedirectUri = z
  .string()
  .max(300)
  .regex(/^(?:qotion:\/\/auth|exps?:\/\/[A-Za-z0-9.:_[\]-]+\/--\/auth)$/);

export const AppSignInCodeRequest = z.object({ codeChallenge: AppCodeChallenge, redirectUri: AppRedirectUri }).meta({
  id: "AppSignInCodeRequest",
  description: "PKCE S256 challenge made by the phone app, and the link that reopens it",
  examples: [{ codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", redirectUri: APP_SIGN_IN_REDIRECT }],
});
export type AppSignInCodeRequest = z.infer<typeof AppSignInCodeRequest>;

export const AppSignInCodeResponse = z.object({ url: z.string() }).meta({
  id: "AppSignInCodeResponse",
  description: "Link that reopens the phone app with a single-use code",
  examples: [{ url: `${APP_SIGN_IN_REDIRECT}?code=example` }],
});
export type AppSignInCodeResponse = z.infer<typeof AppSignInCodeResponse>;

export const AppSignInRequest = z
  .object({
    code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  })
  .meta({
    id: "AppSignInRequest",
    description: "The single-use code, and the PKCE verifier only the app that started the sign-in holds",
    examples: [
      {
        code: "Y29kZS1leGFtcGxlLWNvZGUtZXhhbXBsZS1jb2RlLWU",
        codeVerifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
      },
    ],
  });
export type AppSignInRequest = z.infer<typeof AppSignInRequest>;

export const AppSignInResponse = z
  .object({ accountIndex: z.number().int().min(0).max(MAX_DEVICE_ACCOUNTS - 1) })
  .meta({ id: "AppSignInResponse", description: "The new account's index on this device", examples: [{ accountIndex: 0 }] });
export type AppSignInResponse = z.infer<typeof AppSignInResponse>;
