import { AppSignInCodeRequest, type DeviceAccount } from "@tn/core/contracts";
import { useEffect, useState, type ReactElement } from "react";
import { navigate, useLocation } from "../../common/routing/index.ts";
import { SignInNotices } from "./SignInNotices.tsx";
import { accountActions } from "./store.ts";
import { useAccountStore } from "./useStore.ts";
import "./SignIn.css";

function readRequest(search: string): AppSignInCodeRequest | null {
  const query = new URLSearchParams(search);
  const parsed = AppSignInCodeRequest.safeParse({
    codeChallenge: query.get("code_challenge"),
    redirectUri: query.get("redirect_uri"),
  });
  return parsed.success ? parsed.data : null;
}

interface AccountChoicesProps {
  accounts: readonly DeviceAccount[];
  request: AppSignInCodeRequest;
  signInHref: string;
}

function AccountChoices({ accounts, request, signInHref }: AccountChoicesProps): ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function choose(account: DeviceAccount): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      window.location.assign(await accountActions.createAppCode(account, request));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SignInNotices signedOut={false} error={error} loading={false} bootError={null} />
      <div className="sign-in__accounts">
        {accounts.map((account) => (
          <button
            key={account.userId}
            type="button"
            className="sign-in__submit"
            disabled={busy}
            onClick={() => void choose(account)}
          >
            <span className="sign-in__account-label">Continue as {account.email}</span>
          </button>
        ))}
        <button type="button" className="sign-in__google" disabled={busy} onClick={() => navigate(signInHref)}>
          Use another account
        </button>
      </div>
    </>
  );
}

/**
 * The browser half of the phone app's sign-in. The app opens this page; the user picks an account here, because
 * a link alone must never hand a session to an app.
 */
export function AppSignIn(): ReactElement {
  const location = useLocation();
  const status = useAccountStore((s) => s.status);
  const accounts = useAccountStore((s) => s.accounts);
  const bootError = useAccountStore((s) => s.error);
  const request = readRequest(location.search);
  const signInHref = `/sign-in?next=${encodeURIComponent(`${location.pathname}${location.search}`)}`;
  const mustSignIn = request !== null && status === "signed-out";

  useEffect(() => {
    if (status === "idle") void accountActions.boot();
  }, [status]);

  useEffect(() => {
    if (mustSignIn) navigate(signInHref, { replace: true });
  }, [mustSignIn, signInHref]);

  return (
    <main className="sign-in">
      <section className="sign-in__card" aria-labelledby="app-sign-in-title">
        <h1 className="sign-in__title" id="app-sign-in-title">
          Sign in to the Qotion app
        </h1>
        <p className="sign-in__subtitle">Continue only if you just opened this from the Qotion app on this phone.</p>
        {request === null ? (
          <p className="sign-in__error" role="alert">
            This sign-in link is not valid. Go back to the app and try again.
          </p>
        ) : status === "ready" ? (
          <AccountChoices accounts={accounts} request={request} signInHref={signInHref} />
        ) : (
          <SignInNotices
            signedOut={false}
            error={null}
            loading={status !== "error"}
            bootError={status === "error" ? (bootError ?? "Could not reach the server.") : null}
          />
        )}
      </section>
    </main>
  );
}
