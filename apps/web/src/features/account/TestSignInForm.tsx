import { useRef, useState, type FormEvent, type ReactElement } from "react";
import { SignInField } from "./SignInField.tsx";

export interface TestSignInFormProps {
  disabled: boolean;
  onSubmit: (email: string, name: string) => void;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME_MAX = 80;

function emailError(email: string): string | null {
  if (!EMAIL_PATTERN.test(email)) return "Enter a valid email address.";
  return email.toLowerCase().endsWith("@test.local") ? null : "Use an @test.local address for test sign-in.";
}

/** Dev-only sign-in (shown only when the server reports `capabilities.testAuth`); never a product login. */
export function TestSignInForm({ disabled, onSubmit }: TestSignInFormProps): ReactElement {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const address = email.trim();
    const invalid = emailError(address);
    setError(invalid);
    if (invalid !== null) return emailRef.current?.focus();
    // The server requires a name; a blank one defaults to the email's local part.
    const display = name.trim() || address.slice(0, address.lastIndexOf("@"));
    setSent(true);
    onSubmit(address, display.slice(0, NAME_MAX));
  }

  const busy = disabled && sent;

  return (
    <form className="sign-in__form" aria-label="Developer sign-in" noValidate onSubmit={handleSubmit}>
      <p className="sign-in__dev">Dev only: test sign-in</p>
      <SignInField
        label="Email"
        type="email"
        name="email"
        placeholder="name@test.local"
        autoComplete="email"
        required
        value={email}
        error={error}
        inputRef={emailRef}
        onChange={(value) => {
          setEmail(value);
          setError(null);
        }}
      />
      <SignInField
        label="Name (optional)"
        type="text"
        name="name"
        placeholder="Your name"
        autoComplete="name"
        maxLength={NAME_MAX}
        value={name}
        error={null}
        onChange={setName}
      />
      <button type="submit" className="sign-in__submit" disabled={disabled} aria-busy={busy}>
        {busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
