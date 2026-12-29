import { useEffect, useState, type ReactElement } from "react";
import { useLocation } from "../../common/routing/index.ts";
import { landingAfterSignIn, navigateAfterSignIn, oauthResumePath } from "./next.ts";
import { SignInCard } from "./SignInCard.tsx";
import { SignInNotices } from "./SignInNotices.tsx";
import { accountActions } from "./store.ts";
import { SignInOptions } from "./SignInOptions.tsx";
import { useSignIn, LIMIT_MESSAGE, type SignInActions } from "./useSignIn.ts";
import { useAccountStore } from "./useStore.ts";
import "./SignIn.css";

const GOOGLE_MESSAGE = "Google sign-in didn't work. Please try again.";
const EMAIL_TAKEN_MESSAGE =
  "There is already an account with this email, and it isn't connected to Google. Sign in to it with your password or passkey instead.";

function queryErrorMessage(code: string | null): string | null {
  if (code === null) return null;
  if (code === "account_limit") return LIMIT_MESSAGE;
  if (code === "google") return GOOGLE_MESSAGE;
  if (code === "google_email_taken") return EMAIL_TAKEN_MESSAGE;
  return "Something went wrong signing you in. Please try again.";
}

function readQuery(search: string): { nextParam: string | null; signedOut: boolean; queryError: string | null } {
  const query = new URLSearchParams(search);
  return {
    nextParam: query.get("next") ?? oauthResumePath(search),
    signedOut: query.get("signed_out") === "1",
    queryError: queryErrorMessage(query.get("error")),
  };
}

function useSignInActions(nextParam: string | null): SignInActions {
  const base = useSignIn(nextParam);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  if (nextParam === null || !nextParam.startsWith("/api/")) {
    return base;
  }

  return {
    ...base,
    submitting: base.submitting || submitting,
    submitError: submitError ?? base.submitError,
    test: async (email, name) => {
      setSubmitError(null);
      setSubmitting(true);
      try {
        const result = await accountActions.signInTest(email, name);
        navigateAfterSignIn(landingAfterSignIn({ next: nextParam, ...result }));
      } catch (err) {
        setSubmitError(err instanceof Error ? err.message : "Sign-in failed. Please try again.");
        setSubmitting(false);
      }
    },
  };
}

/** Sign-in page: Google, passkeys or both, as the server offers; the test form is dev-only. */
export function SignInView(): ReactElement {
  const location = useLocation();
  const meta = useAccountStore((s) => s.meta);
  const status = useAccountStore((s) => s.status);
  const bootError = useAccountStore((s) => s.error);
  const { nextParam, signedOut, queryError } = readQuery(location.search);
  const signIn = useSignInActions(nextParam);
  const displayError = signIn.submitError ?? queryError;

  useEffect(() => {
    if (meta === null && status !== "loading" && status !== "error") void accountActions.boot();
  }, [meta, status]);

  const loading = meta === null && status !== "error";
  const unreachable = meta === null && status === "error" ? (bootError ?? "Could not reach the server.") : null;

  return (
    <SignInCard title="Sign in to your workspace" subtitle="Notes and databases for your team.">
      <SignInNotices
        signedOut={signedOut}
        error={displayError}
        loading={loading}
        bootError={unreachable}
      />
      <SignInOptions meta={meta} signIn={signIn} />
    </SignInCard>
  );
}
