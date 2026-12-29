import { useState, type ReactElement } from "react";
import { toastStore } from "../../../../common/ui/index.ts";
import { SettingRow } from "../../SettingRow.tsx";
import { securityApi, type Pin } from "./api.ts";

export function EmailVerificationRow({ pin, verified }: { pin: Pin; verified: boolean }): ReactElement {
  const [busy, setBusy] = useState(false);

  async function resend(): Promise<void> {
    setBusy(true);
    try {
      await securityApi.resendEmailVerification(pin);
      toastStore.show({ message: "Verification email sent" });
    } catch {
      toastStore.show({ message: "Could not send verification email" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingRow label="Email status" description={verified ? "Verified" : "Unverified — verify to accept strict email invitations"}>
      {!verified ? (
        <button type="button" className="settings-btn" disabled={busy} onClick={() => void resend()}>
          {busy ? "Sending…" : "Resend verification"}
        </button>
      ) : null}
    </SettingRow>
  );
}
