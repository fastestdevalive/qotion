import { MIN_PASSWORD_LENGTH, SetupAccount } from "@tn/core/contracts";
import { useState, type FormEvent, type ReactElement, type ReactNode } from "react";
import { CopyBlock } from "../../common/clipboard/CopyBlock.tsx";
import { Link } from "../../common/routing/index.ts";
import { SignInCard } from "./SignInCard.tsx";
import { SignInField } from "./SignInField.tsx";
import { useSetup, type Setup } from "./useSetup.ts";
import "./SignIn.css";

const NEW_LINK_COMMAND = "docker compose exec app node dist/setup-link.js";

/** The page behind a one-time link: creates the first account, or recovers an existing one with a passkey or password */
export function SetupView(): ReactElement {
  const setup = useSetup();
  const { link } = setup;
  switch (link.status) {
    case "loading":
      return (
        <main className="sign-in__status" role="status">
          <p>Checking your link…</p>
        </main>
      );
    case "invalid":
      return <InvalidLink />;
    case "error":
      return (
        <SignInCard title="Could not check your link" subtitle="Open it again in a moment.">
          <p className="sign-in__error" role="alert">{link.message}</p>
        </SignInCard>
      );
    case "ready":
      return link.user === null ? <FirstAccount setup={setup} /> : <RecoverAccount setup={setup} email={link.user.email} />;
  }
}

function InvalidLink(): ReactElement {
  return (
    <SignInCard title="This link doesn't work" subtitle="A setup link works once, for one hour after it is printed.">
      <p className="sign-in__text">Get a new one on the server. If you already have an account, add <code>--email</code> and its address.</p>
      <CopyBlock text={NEW_LINK_COMMAND} label="Command that prints a new setup link" />
      <p className="sign-in__foot">
        <Link to="/sign-in" className="sign-in__link">Go to sign-in</Link>
      </p>
    </SignInCard>
  );
}

function FirstAccount({ setup }: { setup: Setup }): ReactElement {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [usePassword, setUsePassword] = useState(false);
  const [checked, setChecked] = useState(false);
  const parsed = SetupAccount.safeParse({ name, email });
  const wrong = (field: string): boolean => checked && !parsed.success && parsed.error.issues.some((issue) => issue.path[0] === field);
  const badPassword = checked && usePassword && password.length < MIN_PASSWORD_LENGTH;

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setChecked(true);
    if (!parsed.success) return;
    if (usePassword) {
      if (password.length < MIN_PASSWORD_LENGTH) return;
      void setup.submitPassword(password, parsed.data);
      return;
    }
    void setup.submit(parsed.data);
  }

  return (
    <SignInCard
      title="Create your account"
      subtitle={usePassword ? "Create the first account with a password." : "You sign in with a passkey: your fingerprint, face or device PIN."}
    >
      <SetupError message={setup.submitError} />
      <form className="sign-in__form" noValidate onSubmit={handleSubmit}>
        <SignInField label="Name" type="text" name="name" placeholder="Your name" autoComplete="name" value={name} error={wrong("name") ? "Enter your name, 80 characters at most." : null} onChange={setName} />
        <SignInField label="Email" type="email" name="email" placeholder="name@example.com" autoComplete="email" value={email} error={wrong("email") ? "Enter a valid email address." : null} onChange={setEmail} />
        {usePassword ? (
          <SignInField label="Password" type="password" name="password" placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`} autoComplete="new-password" value={password} error={badPassword ? `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` : null} onChange={setPassword} />
        ) : null}
        <SetupButton submitting={setup.submitting} waitingText={usePassword ? "Creating account…" : "Waiting for your passkey…"}>
          {usePassword ? "Create account with password" : "Create account with a passkey"}
        </SetupButton>
        <button type="button" className="sign-in__retry" disabled={setup.submitting} onClick={() => { setUsePassword((v) => !v); setChecked(false); }}>
          {usePassword ? "Use a passkey instead" : "Use a password instead"}
        </button>
      </form>
    </SignInCard>
  );
}

function RecoverAccount({ setup, email }: { setup: Setup; email: string }): ReactElement {
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState("");
  const [checked, setChecked] = useState(false);
  const badPassword = checked && usePassword && password.length < MIN_PASSWORD_LENGTH;

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setChecked(true);
    if (usePassword) {
      if (password.length < MIN_PASSWORD_LENGTH) return;
      void setup.submitPassword(password);
      return;
    }
    void setup.submit();
  }

  return (
    <SignInCard title={usePassword ? "Set a new password" : "Add a new passkey"} subtitle={`It opens the account ${email}.`}>
      <SetupError message={setup.submitError} />
      <form className="sign-in__form" onSubmit={handleSubmit}>
        {usePassword ? (
          <SignInField label="New password" type="password" name="password" placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`} autoComplete="new-password" value={password} error={badPassword ? `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` : null} onChange={setPassword} />
        ) : null}
        <SetupButton submitting={setup.submitting} waitingText={usePassword ? "Saving password…" : "Waiting for your passkey…"}>
          {usePassword ? "Set password" : "Create a passkey"}
        </SetupButton>
        <button type="button" className="sign-in__retry" disabled={setup.submitting} onClick={() => { setUsePassword((v) => !v); setChecked(false); }}>
          {usePassword ? "Add a passkey instead" : "Set or reset password instead"}
        </button>
      </form>
      <p className="sign-in__foot">Lost a device? Remove its passkey afterwards in Settings, under My account.</p>
    </SignInCard>
  );
}

function SetupError({ message }: { message: string | null }): ReactElement | null {
  return message === null ? null : <p className="sign-in__error" role="alert">{message}</p>;
}

function SetupButton({ submitting, waitingText, children }: { submitting: boolean; waitingText: string; children: ReactNode }): ReactElement {
  return (
    <button type="submit" className="sign-in__submit" disabled={submitting} aria-busy={submitting}>
      {submitting ? waitingText : children}
    </button>
  );
}
