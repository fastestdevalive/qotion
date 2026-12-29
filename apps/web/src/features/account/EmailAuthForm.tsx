import { MIN_PASSWORD_LENGTH } from "@tn/core/contracts";
import { useState, type FormEvent, type ReactElement } from "react";

export interface EmailAuthFormProps {
  mode: "sign-in" | "sign-up";
  disabled: boolean;
  onSignIn(email: string, password: string): void;
  onSignUp(name: string, email: string, password: string): void;
}

export function EmailAuthForm({ mode, disabled, onSignIn, onSignUp }: EmailAuthFormProps): ReactElement {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const isCreate = mode === "sign-up";

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError("Enter your email address.");
      return;
    }
    if (isCreate && !name.trim()) {
      setError("Enter your name.");
      return;
    }
    if (isCreate && password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (!isCreate && !password) {
      setError("Enter your password.");
      return;
    }
    setError(null);
    if (isCreate) onSignUp(name.trim(), trimmedEmail, password);
    else onSignIn(trimmedEmail, password);
  }

  return (
    <form className="sign-in__form" onSubmit={handleSubmit} noValidate>
      {isCreate ? (
        <div className="sign-in__field">
          <label className="sign-in__label" htmlFor="auth-name">Name</label>
          <input
            id="auth-name"
            className="sign-in__input"
            type="text"
            autoComplete="name"
            value={name}
            disabled={disabled}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ada Lovelace"
          />
        </div>
      ) : null}
      <div className="sign-in__field">
        <label className="sign-in__label" htmlFor="auth-email">Email</label>
        <input
          id="auth-email"
          className="sign-in__input"
          type="email"
          autoComplete={isCreate ? "email" : "username"}
          value={email}
          disabled={disabled}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
        />
      </div>
      <div className="sign-in__field">
        <label className="sign-in__label" htmlFor="auth-password">Password</label>
        <input
          id="auth-password"
          className="sign-in__input"
          type="password"
          autoComplete={isCreate ? "new-password" : "current-password"}
          value={password}
          disabled={disabled}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={isCreate ? `At least ${MIN_PASSWORD_LENGTH} characters` : "Enter your password"}
        />
      </div>
      {error !== null ? <p className="sign-in__error" role="alert">{error}</p> : null}
      <button type="submit" className="sign-in__submit" disabled={disabled} aria-busy={disabled}>
        {disabled ? "Please wait…" : isCreate ? "Create account" : "Sign in"}
      </button>
    </form>
  );
}
