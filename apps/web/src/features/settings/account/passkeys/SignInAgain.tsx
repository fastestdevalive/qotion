import type { ReactElement } from "react";
import { toastStore } from "../../../../common/ui/index.ts";
import { accountActions, signInErrorText, useAccountStore } from "../../../account/index.ts";

/** Why a user without a passkey for this address has to sign in again before changing passkeys, and how */
export function SignInAgain(): ReactElement {
  const google = useAccountStore((s) => s.meta?.capabilities.google === true);

  async function signIn(): Promise<void> {
    try {
      window.location.assign(await accountActions.signInGoogle(window.location.pathname));
    } catch (err) {
      toastStore.show({ message: signInErrorText(err) });
    }
  }

  if (!google) {
    return (
      <p className="passkeys__error" role="alert">
        Changing passkeys takes a passkey that works here, and you have none. Ask the person who runs this server for a link that adds one. Stay
        signed in until you have it.
      </p>
    );
  }
  return (
    <div className="settings-banner" role="alert">
      <div className="settings-banner__text">
        Sign in again before you change your passkeys. This way nobody can do it in a browser you left open.
      </div>
      <button type="button" className="settings-btn" onClick={() => void signIn()}>
        Sign in with Google
      </button>
    </div>
  );
}
