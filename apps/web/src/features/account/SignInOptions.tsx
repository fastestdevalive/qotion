import type { Meta } from "@tn/core/contracts";
import { useState, type ReactElement, type ReactNode } from "react";
import { IconKey } from "../../common/ui/index.ts";
import { EmailAuthForm } from "./EmailAuthForm.tsx";
import { GoogleMark } from "./GoogleMark.tsx";
import { TestSignInForm } from "./TestSignInForm.tsx";
import { TwoFactorForm } from "./TwoFactorForm.tsx";
import type { SignInActions } from "./useSignIn.ts";

export interface SignInOptionsProps {
  meta: Meta | null;
  signIn: SignInActions;
}

function EmailLoginSection(props: {
  allowSignup: boolean;
  creating: boolean;
  signIn: SignInActions;
  onToggle(): void;
}): ReactElement {
  const { allowSignup, creating, signIn, onToggle } = props;
  return (
    <>
      <EmailAuthForm
        mode={creating && allowSignup ? "sign-up" : "sign-in"}
        disabled={signIn.submitting}
        onSignIn={(email, password) => void signIn.emailSignIn(email, password)}
        onSignUp={(name, email, password) => void signIn.emailSignUp(name, email, password)}
      />
      {allowSignup ? (
        <button type="button" className="sign-in__retry" disabled={signIn.submitting} onClick={onToggle}>
          {creating ? "Already have an account? Sign in" : "Create an account"}
        </button>
      ) : null}
    </>
  );
}

function signInFlags(caps: Meta["capabilities"]) {
  const { google, testAuth, passkey = false, emailPassword = false, allowSignup = false } = caps;
  const hasProduct = google || passkey || emailPassword;
  return { google, testAuth, passkey, emailPassword, allowSignup, hasProduct, hasAny: hasProduct || testAuth };
}

/** Email/password, 2FA, passkeys, Google, and dev-only test sign-in. */
export function SignInOptions({ meta, signIn }: SignInOptionsProps): ReactElement | null {
  const [creating, setCreating] = useState(false);
  if (meta === null) return null;
  if (signIn.twoFactorPending) {
    return (
      <TwoFactorForm
        disabled={signIn.submitting}
        onVerify={(code, isBackup) => void signIn.verifyTwoFactor(code, isBackup)}
        onCancel={signIn.cancelTwoFactor}
      />
    );
  }
  const f = signInFlags(meta.capabilities);
  if (!f.hasAny) return <p className="sign-in__hint" role="status">Sign-in is not configured on this server.</p>;
  return (
    <>
      {f.emailPassword ? (
        <EmailLoginSection allowSignup={f.allowSignup} creating={creating} signIn={signIn} onToggle={() => setCreating((v) => !v)} />
      ) : null}
      {f.emailPassword && (f.google || f.passkey) ? <div className="sign-in__divider" aria-hidden="true">or</div> : null}
      <ProductLogins google={f.google} passkey={f.passkey} primary={!f.testAuth && !f.emailPassword} signIn={signIn} />
      {f.hasProduct && f.testAuth ? <div className="sign-in__divider" aria-hidden="true">or</div> : null}
      {f.testAuth ? <TestSignInForm disabled={signIn.submitting} onSubmit={(email, name) => void signIn.test(email, name)} /> : null}
    </>
  );
}

interface ProductLoginsProps {
  google: boolean;
  passkey: boolean;
  primary: boolean;
  signIn: SignInActions;
}

function ProductLogins({ google, passkey, primary, signIn }: ProductLoginsProps): ReactElement {
  return (
    <div className="sign-in__buttons">
      {google ? (
        <LoginButton icon={<GoogleMark />} label="Continue with Google" busyLabel="Redirecting to Google…" primary={primary} disabled={signIn.submitting} onPress={signIn.google} />
      ) : null}
      {passkey ? (
        <LoginButton icon={<IconKey />} label="Sign in with a passkey" busyLabel="Waiting for your passkey…" primary={primary && !google} disabled={signIn.submitting} onPress={signIn.passkey} />
      ) : null}
      {passkey && !google && primary ? <p className="sign-in__foot">New here? Open the setup link from the server&apos;s log.</p> : null}
    </div>
  );
}

interface LoginButtonProps {
  icon: ReactNode;
  label: string;
  busyLabel: string;
  primary: boolean;
  disabled: boolean;
  onPress: () => Promise<void>;
}

function LoginButton({ icon, label, busyLabel, primary, disabled, onPress }: LoginButtonProps): ReactElement {
  const [pressed, setPressed] = useState(false);
  const busy = pressed && disabled;
  return (
    <button
      type="button"
      className={primary ? "sign-in__google sign-in__google--primary" : "sign-in__google"}
      disabled={disabled}
      aria-busy={busy}
      onClick={() => {
        setPressed(true);
        void onPress().finally(() => setPressed(false));
      }}
    >
      {icon}
      <span>{busy ? busyLabel : label}</span>
    </button>
  );
}
