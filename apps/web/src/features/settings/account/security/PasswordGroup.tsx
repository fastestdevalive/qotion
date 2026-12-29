import { MIN_PASSWORD_LENGTH } from "@tn/core/contracts";
import { useState, type FormEvent, type ReactElement } from "react";
import { toastStore } from "../../../../common/ui/index.ts";
import { SettingsGroup } from "../../SettingRow.tsx";
import { securityApi, type Pin } from "./api.ts";

export function PasswordGroup({ pin }: { pin: Pin }): ReactElement {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`New password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await securityApi.changePassword(pin, { currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      toastStore.show({ message: "Password updated" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update password.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsGroup title="Password">
      <form className="security__form" onSubmit={(e) => void onSubmit(e)}>
        <div className="security__inline">
          <input className="settings-input" type="password" aria-label="Current password" placeholder="Current password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
          <input className="settings-input" type="password" aria-label="New password" placeholder={`New password (${MIN_PASSWORD_LENGTH}+ chars)`} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          <button type="submit" className="settings-btn settings-btn--primary" disabled={busy || !currentPassword}>
            {busy ? "Saving…" : "Change password"}
          </button>
        </div>
        {error !== null ? <p className="security__error" role="alert">{error}</p> : null}
      </form>
    </SettingsGroup>
  );
}
