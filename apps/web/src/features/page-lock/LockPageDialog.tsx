import type { PageSummary } from "@tn/core/contracts";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { useIsMobile } from "../../common/layout/useIsMobile.ts";
import { pageLockApi, type LockRef } from "./api.ts";
import { canEncrypt } from "./crypto.ts";
import { LockDialog } from "./LockDialog.tsx";
import { lockPage } from "./lockPage.ts";
import { blockedText, lockMessage, NEEDS_HTTPS } from "./messages.ts";
import { newPasswordProblem } from "./newPassword.ts";
import { PasswordField } from "./PasswordField.tsx";
import { lockStore } from "./store.ts";

export interface LockPageDialogProps {
  page: LockRef;
  onLocked: (page: PageSummary) => void;
  onClose: () => void;
}

export function LockPageDialog({ page, onLocked, onClose }: LockPageDialogProps): ReactElement {
  const [password, setPassword] = useState({ value: "", repeated: "" });
  const [blocked, setBlocked] = useState<string | null>(canEncrypt() ? null : NEEDS_HTTPS);
  const [waiting, setWaiting] = useState(true);
  const first = useRef<HTMLInputElement>(null);
  const mobile = useIsMobile();

  // The fields come once the page is known to be lockable; on mobile that must not bring up the keyboard
  useEffect(() => {
    if (!waiting && !mobile) first.current?.focus();
  }, [waiting, mobile]);

  useEffect(() => {
    if (!canEncrypt()) return undefined;
    let closed = false;
    pageLockApi.source(page).then(
      ({ blockers }) => {
        if (closed) return;
        if (blockers.length > 0) setBlocked(blockedText(blockers));
        setWaiting(false);
      },
      (err: unknown) => {
        if (!closed) setBlocked(lockMessage(err));
      },
    );
    return () => {
      closed = true;
    };
  }, [page]);

  const submit = async (): Promise<void> => {
    const { page: locked, lock } = await lockPage(page, password.value);
    // The page stays open here: whoever locks it is still reading it
    lockStore.session(page).start(lock);
    onLocked(locked);
  };

  return (
    <LockDialog
      title="Lock with a password"
      confirmLabel="Lock page"
      busyLabel="Locking…"
      invalid={newPasswordProblem(password)}
      blocked={blocked}
      waiting={waiting}
      onSubmit={submit}
      onClose={onClose}
    >
      <p className="lock-dialog__text">
        The text of this page is encrypted in your browser. The server, its database and new backups only get the encrypted text.
      </p>
      <p className="lock-dialog__warning">A forgotten password can&apos;t be recovered. Without it, nobody can open the page again.</p>
      {waiting ? (
        <p className="lock-dialog__text">Checking whether this page can be locked…</p>
      ) : (
        <>
          <PasswordField label="Password" value={password.value} onChange={(value) => setPassword({ ...password, value })} autoComplete="new-password" inputRef={first} />
          <PasswordField label="Repeat the password" value={password.repeated} onChange={(repeated) => setPassword({ ...password, repeated })} autoComplete="new-password" />
        </>
      )}
      <ul className="lock-dialog__limits">
        <li>The title, icon and cover stay readable, and subpages are not locked with it.</li>
        <li>The text can&apos;t be searched, opened offline, commented on or read by AI apps.</li>
        <li>Backups made before now still hold the readable text.</li>
      </ul>
    </LockDialog>
  );
}
