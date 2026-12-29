import { useState, type FormEvent, type ReactElement } from "react";

export interface TwoFactorFormProps {
  disabled: boolean;
  onVerify(code: string, isBackupCode: boolean): void;
  onCancel(): void;
}

export function TwoFactorForm({ disabled, onVerify, onCancel }: TwoFactorFormProps): ReactElement {
  const [code, setCode] = useState("");
  const [useBackup, setUseBackup] = useState(false);

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const cleaned = code.trim();
    if (cleaned.length < 6) return;
    onVerify(cleaned, useBackup);
  }

  return (
    <form className="sign-in__form" onSubmit={handleSubmit}>
      <p className="sign-in__hint" role="status">
        {useBackup ? "Enter one of your single-use backup codes." : "Enter the 6-digit code from your authenticator app."}
      </p>
      <div className="sign-in__field">
        <label className="sign-in__label" htmlFor="auth-2fa-code">
          {useBackup ? "Backup code" : "Verification code"}
        </label>
        <input
          id="auth-2fa-code"
          className="sign-in__input"
          type="text"
          inputMode={useBackup ? "text" : "numeric"}
          autoComplete="one-time-code"
          value={code}
          disabled={disabled}
          onChange={(e) => setCode(e.target.value)}
          placeholder={useBackup ? "xxxxxxxx" : "123456"}
          autoFocus
        />
      </div>
      <button type="submit" className="sign-in__submit" disabled={disabled || code.trim().length < 6}>
        {disabled ? "Verifying…" : "Verify"}
      </button>
      <button
        type="button"
        className="sign-in__google"
        disabled={disabled}
        onClick={() => {
          setUseBackup((prev) => !prev);
          setCode("");
        }}
      >
        {useBackup ? "Use authenticator code instead" : "Use a backup code"}
      </button>
      <button type="button" className="sign-in__retry" disabled={disabled} onClick={onCancel}>
        Back to sign-in
      </button>
    </form>
  );
}
