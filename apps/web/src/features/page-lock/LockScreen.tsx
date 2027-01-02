import { useEffect, useRef, useState, type FormEvent, type ReactElement } from "react";
import { ConfirmDialog, IconKey } from "../../common/ui/index.ts";
import { canEncrypt, LockError } from "./crypto.ts";
import { lockMessage, NEEDS_HTTPS } from "./messages.ts";
import { PasswordField } from "./PasswordField.tsx";
import type { LockedSession, LockedView } from "./sessionTypes.ts";

interface LockScreenProps {
  session: LockedSession;
  view: Extract<LockedView, { status: "locked" }>;
}

export function LockScreen({ session, view }: LockScreenProps): ReactElement {
  const { password, setPassword, busy, error, unlock } = useUnlock(session);
  const input = useRef<HTMLInputElement>(null);

  // After the disabled field is usable again, so the next try can be typed at once
  useEffect(() => {
    if (error !== null) input.current?.select();
  }, [error]);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!busy && password !== "") unlock();
  };
  const needsEarlier = error instanceof LockError && error.kind === "earlier-password";

  return (
    <div className="lock-screen">
      <IconKey size={28} className="lock-screen__icon" />
      <p className="lock-screen__title">{view.removed ? "This tab has unsaved edits" : "This page is locked"}</p>
      {canEncrypt() ? (
        <form className="lock-screen__form" onSubmit={submit}>
          <PasswordField label="Password" value={password} onChange={setPassword} autoComplete="current-password" inputRef={input} disabled={busy} />
          {error !== null && (
            <p className="lock-dialog__error" role="alert">
              {lockMessage(error)}
            </p>
          )}
          <button type="submit" className="lock-dialog__confirm" disabled={busy || password === ""}>
            {busy ? "Unlocking…" : "Unlock"}
          </button>
        </form>
      ) : (
        <p className="lock-screen__hint">{NEEDS_HTTPS}</p>
      )}
      {needsEarlier && !busy && <Discard label="Discard the edits and unlock" onDiscard={() => session.discardParked().then(unlock)} />}
      {view.unsaved && !needsEarlier && (
        <div className="lock-screen__hint" role="status">
          {view.removed ? REMOVED : WAITING} <Discard label="Discard them" onDiscard={() => session.discardUnsaved()} />
        </div>
      )}
    </div>
  );
}

const WAITING = "This browser has edits to this page that are not on the server yet. Unlock the page to save them.";
const REMOVED = "The lock of this page was removed before they could be saved. Enter the password the page had then to add them.";

function useUnlock(session: LockedSession) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const unlock = (): void => {
    setBusy(true);
    setError(null);
    session.unlock(password).then(
      () => setPassword(""),
      (err: unknown) => {
        setBusy(false);
        setError(err);
      },
    );
  };
  return { password, setPassword, busy, error, unlock };
}

function Discard({ label, onDiscard }: { label: string; onDiscard: () => Promise<void> }): ReactElement {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" className="lock-screen__discard" onClick={() => setAsking(true)}>
        {label}
      </button>
      {asking && (
        <ConfirmDialog
          title="Discard unsaved edits?"
          description="These edits were never saved on the server, so they can't be brought back. The saved text of the page stays as it is."
          confirmLabel="Discard edits"
          danger
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            void onDiscard();
          }}
        />
      )}
    </>
  );
}
