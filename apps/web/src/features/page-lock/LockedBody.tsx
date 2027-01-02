import { Suspense, useEffect, useMemo, type ReactElement } from "react";
import { NeedsConnection } from "../../common/ui/NeedsConnection.tsx";
import { Skeleton } from "../../common/ui/Skeleton.tsx";
import { toastStore } from "../../common/ui/index.ts";
import { LockedEditor } from "../editor/index.ts";
import type { LockRef } from "./api.ts";
import { LockScreen } from "./LockScreen.tsx";
import type { LockedSession, LockedView } from "./sessionTypes.ts";
import { lockStore } from "./store.ts";
import { useLockedView } from "./useLock.ts";
import { useOnline } from "./useOnline.ts";

export interface LockedBodyProps {
  page: LockRef;
  /** False once the page has no lock any more: this tab then hands its edits to the normal editor */
  locked: boolean;
  editable: boolean;
}

export function LockedBody({ page, locked, editable }: LockedBodyProps): ReactElement {
  const session = useMemo(() => lockStore.session(page), [page]);
  const view = useLockedView(session);
  const online = useOnline();
  const removed = view.status === "locked" && view.removed;
  useEffect(() => {
    if (!locked || removed) void session.leave();
  }, [locked, removed, session]);

  if (view.status === "gone") return <Skeleton className="editor-skeleton" label="Loading page" />;
  if (view.status === "open") return <OpenBody session={session} view={view} userId={page.userId} editable={editable} />;
  if (!online) return <NeedsConnection title="A locked page needs a connection" hint="Its text is not kept on this device." />;
  return <LockScreen session={session} view={view} />;
}

type OpenView = Extract<LockedView, { status: "open" }>;

function OpenBody({ session, view, userId, editable }: { session: LockedSession; view: OpenView; userId: LockRef["userId"]; editable: boolean }): ReactElement {
  return (
    <>
      <div className={`lock-status${view.save === "failed" ? " lock-status--failed" : ""}`} role="status">
        <span className="lock-status__text">{statusText(view)}</span>
        <button type="button" className="btn-ghost" onClick={() => void lockNow(session)}>
          Lock now
        </button>
      </div>
      <Suspense fallback={<Skeleton className="editor-skeleton" label="Loading editor" />}>
        <LockedEditor doc={view.doc} userId={userId} editable={editable && !view.frozen} />
      </Suspense>
    </>
  );
}

function statusText({ save, problem }: OpenView): string {
  if (problem !== null) return problem;
  return save === "saving" ? "Unlocked in this tab. Saving…" : "Unlocked in this tab. Saved";
}

/** Keeps the page open when its last edits cannot be saved */
export async function lockNow(session: LockedSession): Promise<void> {
  if (await session.lockNow()) return;
  toastStore.show({ message: "Your last edits are not saved yet, so the page stays unlocked. Try again once it says they are." });
}
