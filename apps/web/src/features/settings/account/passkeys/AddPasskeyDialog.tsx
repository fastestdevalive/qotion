import type { ReactElement } from "react";
import { ConfirmDialog, toastStore } from "../../../../common/ui/index.ts";
import { passkeysStore } from "./store.ts";
import { usePasskeysStore } from "./useStore.ts";

/** Adding a passkey for a user who has one: use that one first, then create the new one */
export function AddPasskeyDialog({ onClose }: { onClose: () => void }): ReactElement {
  const confirmed = usePasskeysStore((s) => s.creation !== null);
  const busy = usePasskeysStore((s) => s.busy !== null);
  const error = usePasskeysStore((s) => s.error);
  const { actions } = passkeysStore;

  function close(): void {
    // The browser's prompt is still open and has its own Cancel
    if (busy) return;
    actions.clearAdd();
    onClose();
  }

  async function next(): Promise<void> {
    if (!confirmed) {
      await actions.confirmAdd();
      return;
    }
    if (!(await actions.add())) return;
    onClose();
    toastStore.show({ message: "Passkey added" });
  }

  const text = confirmed
    ? "Confirmed. Now choose where to keep the new passkey: this device, your phone or a security key."
    : "First use a passkey you already have. This way nobody can add their own passkey in a browser you left open.";
  return (
    <ConfirmDialog
      title={confirmed ? "Create the new passkey" : "Confirm it's you"}
      description={
        <>
          {text}
          {error === null ? null : (
            <span className="passkeys__dialog-error" role="alert">
              {error}
            </span>
          )}
        </>
      }
      confirmLabel={busy ? "Waiting for your passkey…" : confirmed ? "Create passkey" : "Continue"}
      onCancel={close}
      onConfirm={() => void next()}
    />
  );
}
