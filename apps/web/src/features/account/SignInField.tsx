import { useId, type ReactElement, type Ref } from "react";

export interface SignInFieldProps {
  label: string;
  type: "email" | "text" | "password";
  name: string;
  placeholder: string;
  autoComplete: string;
  value: string;
  error: string | null;
  hint?: string;
  required?: boolean;
  maxLength?: number;
  inputRef?: Ref<HTMLInputElement>;
  onChange: (value: string) => void;
}

export function SignInField({ label, error, hint, inputRef, onChange, ...input }: SignInFieldProps): ReactElement {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  return (
    <div className="sign-in__field">
      <label className="sign-in__label" htmlFor={id}>
        {label}
      </label>
      <input
        {...input}
        id={id}
        ref={inputRef}
        className="sign-in__input"
        aria-invalid={error !== null}
        aria-describedby={error !== null ? errorId : hint === undefined ? undefined : hintId}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint === undefined ? null : (
        <p className="sign-in__field-hint" id={hintId}>
          {hint}
        </p>
      )}
      {error === null ? null : (
        <p className="sign-in__field-error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
