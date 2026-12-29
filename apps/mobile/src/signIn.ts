import * as Crypto from "expo-crypto";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { fetchServerInfo, ServerError } from "./server.ts";

export interface SignInCode {
  code: string;
  codeVerifier: string;
}

const toBase64Url = (base64: string): string => base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** 32 random bytes as hex: 64 characters, all allowed in a PKCE verifier. */
function createVerifier(): string {
  return [...Crypto.getRandomBytes(32)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Signs in in the system browser. The returned code is useless without the verifier, which never leaves this
 * app, so another app that catches the link cannot use it. Null when the user closed the browser.
 */
export async function signInWithBrowser(origin: string): Promise<SignInCode | null> {
  const info = await fetchServerInfo(origin);
  if (!info.appSignIn) {
    throw new ServerError("This Qotion server is too old for sign-in from the app. Update the server, then try again.");
  }
  const codeVerifier = createVerifier();
  const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, codeVerifier, {
    encoding: Crypto.CryptoEncoding.BASE64,
  });
  // `qotion://auth`, or an `exp://` link while running in Expo Go.
  const redirectUri = Linking.createURL("auth");
  const query = new URLSearchParams({ code_challenge: toBase64Url(digest), redirect_uri: redirectUri });
  const result = await WebBrowser.openAuthSessionAsync(`${origin}/app-sign-in?${query.toString()}`, redirectUri);
  if (result.type !== "success") return null;
  const code = /[?&]code=([A-Za-z0-9_-]{43})(?:[&#]|$)/.exec(result.url)?.[1];
  if (code === undefined) throw new ServerError("Sign-in didn't finish. Please try again.");
  return { code, codeVerifier };
}
