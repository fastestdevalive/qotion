import { PASSKEY_NAME_MAX, type Passkey } from "@tn/core/contracts";
import { useState, type FormEvent, type ReactElement } from "react";
import { IconKey } from "../../../../common/ui/index.ts";

export interface PasskeyRowProps {
  passkey: Passkey;
  disabled: boolean;
  /** Resolves to whether the new name was saved */
  onRename: (name: string) => Promise<boolean>;
  onRemove: () => void;
}

export function PasskeyRow({ passkey, disabled, onRename, onRemove }: PasskeyRowProps): ReactElement {
  const [draft, setDraft] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const name = (draft ?? "").trim();
    if (name === "" || disabled) return;
    if (name === passkey.name || (await onRename(name))) setDraft(null);
  }

  if (draft !== null) {
    return (
      <li>
        <form className="passkeys__edit" onSubmit={(event) => void handleSubmit(event)}>
          <input
            className="settings-input"
            aria-label="Passkey name"
            autoFocus
            value={draft}
            maxLength={PASSKEY_NAME_MAX}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              // Escape ends the edit, not the whole Settings dialog
              event.stopPropagation();
              setDraft(null);
            }}
          />
          <button type="submit" className="settings-btn settings-btn--primary" disabled={disabled || draft.trim() === ""}>
            Save
          </button>
          <button type="button" className="settings-btn" onClick={() => setDraft(null)}>
            Cancel
          </button>
        </form>
      </li>
    );
  }
  return (
    <li>
      <span className="passkeys__icon" aria-hidden="true">
        <IconKey size={18} />
      </span>
      <div className="passkeys__info">
        <span className="passkeys__name">{passkey.name}</span>
        <span className="passkeys__meta">Added {new Date(passkey.createdAt).toLocaleDateString()}</span>
        {passkey.usable ? null : <span className="passkeys__elsewhere">Works only at {passkey.host}, so it can&apos;t sign you in here</span>}
      </div>
      <button type="button" className="settings-btn" aria-label={`Rename ${passkey.name}`} disabled={disabled} onClick={() => setDraft(passkey.name)}>
        Rename
      </button>
      <button
        type="button"
        className="settings-btn settings-btn--danger"
        aria-label={`Remove ${passkey.name}`}
        disabled={disabled}
        onClick={onRemove}
      >
        Remove
      </button>
    </li>
  );
}
