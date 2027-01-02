import { useMemo, type ReactElement } from "react";
import type { PageId } from "@tn/core/contracts";
import { IconKey } from "../../../common/ui/index.ts";
import { useAccount } from "../../account/index.ts";
import { ChangePasswordDialog, LockPageDialog, lockNow, lockStore, RemoveLockDialog, usePageLock, type LockRef } from "../../page-lock/index.ts";
import { pageActions } from "../store.ts";
import { usePage } from "../useStore.ts";
import { ActionItem } from "./PageMenuItems.tsx";

export type LockDialogName = "lock" | "lock-password" | "lock-remove";

function useLockRef(pageId: PageId): LockRef {
  const { accountIndex, userId, workspace } = useAccount();
  return useMemo(() => ({ account: accountIndex, userId, workspaceId: workspace.id, pageId }), [accountIndex, userId, workspace.id, pageId]);
}

interface LockMenuItemsProps {
  pageId: PageId;
  disabled: boolean;
  then: (run: () => void) => () => void;
  open: (dialog: LockDialogName) => void;
}

/** Only for normal pages: a database, a row or a row template cannot be locked */
export function LockMenuItems({ pageId, disabled, then, open }: LockMenuItemsProps): ReactElement | null {
  const { userId } = useAccount();
  const view = usePageLock(userId, pageId);
  const detail = usePage((state) => state.detail);
  if (detail === null || detail.page.id !== pageId) return null;
  if (detail.isDatabase === true || detail.page.collectionId !== null) return null;
  const icon = <IconKey size={16} />;
  if (detail.page.locked !== true) {
    if (detail.canLock !== true) return null;
    return <ActionItem icon={icon} label="Lock with a password…" disabled={disabled} onSelect={then(() => open("lock"))} />;
  }
  if (view?.status !== "open") return null;
  const session = lockStore.find(userId, pageId);
  return (
    <>
      <ActionItem icon={icon} label="Lock now" onSelect={then(() => void (session && lockNow(session)))} />
      <ActionItem icon={icon} label="Change password…" disabled={disabled} onSelect={then(() => open("lock-password"))} />
      <ActionItem icon={icon} label="Remove lock…" disabled={disabled} onSelect={then(() => open("lock-remove"))} />
    </>
  );
}

export function LockDialogs({ pageId, dialog, onClose }: { pageId: PageId; dialog: string | null; onClose: () => void }): ReactElement | null {
  const page = useLockRef(pageId);
  const session = lockStore.find(page.userId, pageId);
  if (dialog === "lock") return <LockPageDialog page={page} onLocked={pageActions.adoptPage} onClose={onClose} />;
  if (session === undefined) return null;
  if (dialog === "lock-password") return <ChangePasswordDialog session={session} onClose={onClose} />;
  if (dialog === "lock-remove") return <RemoveLockDialog session={session} onRemoved={pageActions.adoptPage} onClose={onClose} />;
  return null;
}
