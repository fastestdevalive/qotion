import { useId, type ReactElement, type RefObject } from "react";

export interface PasswordFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Lets a password manager tell a new password from the one in use */
  autoComplete: "current-password" | "new-password";
  inputRef?: RefObject<HTMLInputElement | null>;
  disabled?: boolean;
}

export function PasswordField({ label, value, onChange, autoComplete, inputRef, disabled }: PasswordFieldProps): ReactElement {
  const id = useId();
  return (
    <div className="lock-field">
      <label className="lock-field__label" htmlFor={id}>
        {label}
      </label>
      <input
        ref={inputRef}
        id={id}
        className="lock-field__input"
        type="password"
        autoComplete={autoComplete}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
