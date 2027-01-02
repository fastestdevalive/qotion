import type { PageSummary } from "@tn/core/contracts";
import type { ReactElement } from "react";
import { LockDialog } from "./LockDialog.tsx";
import type { LockedSession } from "./sessionTypes.ts";

export interface RemoveLockDialogProps {
  session: LockedSession;
  onRemoved: (page: PageSummary) => void;
  onClose: () => void;
}

export function RemoveLockDialog({ session, onRemoved, onClose }: RemoveLockDialogProps): ReactElement {
  const submit = async (): Promise<void> => onRemoved(await session.removeLock());
  return (
    <LockDialog title="Remove lock?" confirmLabel="Remove lock" busyLabel="Removing…" invalid={null} onSubmit={submit} onClose={onClose}>
      <p className="lock-dialog__text">
        The page is stored readable again. Everyone who can open it can read it, and it shows up in search.
      </p>
    </LockDialog>
  );
}
