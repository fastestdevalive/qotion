import { useRef, useState, type ReactElement } from "react";
import { toastStore } from "../../common/ui/index.ts";
import { LockDialog } from "./LockDialog.tsx";
import { newPasswordProblem } from "./newPassword.ts";
import { PasswordField } from "./PasswordField.tsx";
import type { LockedSession } from "./sessionTypes.ts";

export function ChangePasswordDialog({ session, onClose }: { session: LockedSession; onClose: () => void }): ReactElement {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState({ value: "", repeated: "" });
  const first = useRef<HTMLInputElement>(null);
  const submit = async (): Promise<void> => {
    await session.changePassword(current, password.value);
    toastStore.show({ message: "Password changed" });
  };
  return (
    <LockDialog
      title="Change password"
      confirmLabel="Change password"
      busyLabel="Changing…"
      invalid={current === "" ? "Enter the current password." : newPasswordProblem(password)}
      initialFocus={first}
      onSubmit={submit}
      onClose={onClose}
    >
      <PasswordField label="Current password" value={current} onChange={setCurrent} autoComplete="current-password" inputRef={first} />
      <PasswordField label="New password" value={password.value} onChange={(value) => setPassword({ ...password, value })} autoComplete="new-password" />
      <PasswordField label="Repeat the new password" value={password.repeated} onChange={(repeated) => setPassword({ ...password, repeated })} autoComplete="new-password" />
      <p className="lock-dialog__text">Backups made before now still open with the old password.</p>
    </LockDialog>
  );
}
