import { useState } from "react";
import { ApiError } from "../../common/api/index.ts";
import { navigate, useLocation } from "../../common/routing/index.ts";
import { passkeyErrorText } from "../../common/webauthn/passkey.ts";
import { signInEmail, signUpEmail, verifyTwoFactorLogin } from "./api.ts";
import { landingAfterSignIn, navigateAfterSignIn, safeNext } from "./next.ts";
import { signInWithPasskey } from "./passkeyApi.ts";
import { accountActions } from "./store.ts";

export const LIMIT_MESSAGE = "This device already has 5 accounts signed in. Log one out, then try again.";

export function signInErrorText(err: unknown): string {
  if (err instanceof ApiError && err.code === "ACCOUNT_LIMIT") return LIMIT_MESSAGE;
  if (err instanceof ApiError && err.code === "SIGNUP_CLOSED") return "Public sign-up is disabled on this server.";
  const passkey = passkeyErrorText(err);
  if (passkey !== null) return passkey;
  if (err instanceof Error) return err.message;
  return "Sign-in failed. Please try again.";
}

/** Loads the account whose session cookie was just set and opens it */
export async function openNewSession(next: string | null, isNew: boolean): Promise<void> {
  const target = await accountActions.finishSignIn({ next, isNew });
  if (target === null) throw new Error("You are signed in, but your account didn't load. Reload the page.");
  navigateAfterSignIn(target);
}

export interface SignInActions {
  submitting: boolean;
  submitError: string | null;
  twoFactorPending: boolean;
  google(): Promise<void>;
  passkey(): Promise<void>;
  emailSignIn(email: string, password: string): Promise<void>;
  emailSignUp(name: string, email: string, password: string): Promise<void>;
  verifyTwoFactor(code: string, isBackupCode: boolean): Promise<void>;
  cancelTwoFactor(): void;
  test(email: string, name: string): Promise<void>;
}

function clearTwoFactorParam(search: string): void {
  const params = new URLSearchParams(search);
  if (!params.has("two_factor")) return;
  params.delete("two_factor");
  const query = params.toString();
  navigate(query ? `/sign-in?${query}` : "/sign-in", { replace: true });
}

/** Sign-in submit state and handlers; `nextParam` is the raw (unsafe) `?next=` value. */
export function useSignIn(nextParam: string | null): SignInActions {
  const location = useLocation();
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [twoFactorPending, setTwoFactorPending] = useState(() => new URLSearchParams(location.search).get("two_factor") === "1");

  async function run(go: () => Promise<void>): Promise<void> {
    setSubmitError(null);
    setSubmitting(true);
    try {
      await go();
    } catch (err) {
      setSubmitError(signInErrorText(err));
      setSubmitting(false);
    }
  }

  return {
    submitting,
    submitError,
    twoFactorPending,
    google: () => run(async () => window.location.assign(await accountActions.signInGoogle(safeNext(nextParam)))),
    passkey: () => run(async () => { await signInWithPasskey(); await openNewSession(nextParam, false); }),
    emailSignIn: (email, password) => run(async () => {
      const res = await signInEmail(email, password);
      if (res.twoFactorRequired) { setTwoFactorPending(true); setSubmitting(false); return; }
      await openNewSession(nextParam, false);
    }),
    emailSignUp: (name, email, password) => run(async () => { await signUpEmail(name, email, password); await openNewSession(nextParam, true); }),
    verifyTwoFactor: (code, isBackupCode) => run(async () => { await verifyTwoFactorLogin(code, isBackupCode); await openNewSession(nextParam, false); }),
    cancelTwoFactor: () => { setTwoFactorPending(false); setSubmitError(null); clearTwoFactorParam(location.search); },
    test: (email, name) => run(async () => {
      const result = await accountActions.signInTest(email, name);
      navigate(landingAfterSignIn({ next: nextParam, ...result }), { replace: true });
    }),
  };
}
