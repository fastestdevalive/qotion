import { Suspense, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import { PageId, RowId, type PageDetail, type WorkspaceId } from "@tn/core/contracts";
import { useIsMobile } from "../../common/layout/useIsMobile.ts";
import { useLocation } from "../../common/routing/index.ts";
import { Skeleton } from "../../common/ui/Skeleton.tsx";
import { PageDiscussion, useInlineThreads, useThreadsSettled } from "../comments/index.ts";
import { RowHeader, databaseActions, databaseSelectors, useDatabase } from "../database/index.ts";
import { CollabEditor } from "../editor/index.ts";
import { LockedBody, usePageLock } from "../page-lock/index.ts";
import type { PageContext } from "./api.ts";
import { BlankPageStart, canStartFromTemplate } from "./components/BlankPageStart.tsx";
import { useBlockMove } from "./components/MoveBlocksDialog.tsx";
import { rowCollectionOf } from "./rowCollection.ts";
import { RowDiscussion } from "./RowDiscussion.tsx";
import type { CommentsPanelState } from "./useCommentsPanel.ts";

export interface PageAccount {
  accountIndex: number;
  userId: PageContext["userId"];
  workspaceId: WorkspaceId;
  workspaceSlug: string;
}

function readBlockHash(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const hash = window.location.hash;
  if (!hash.startsWith("#block-")) return undefined;
  const raw = hash.slice("#block-".length);
  if (raw === "") return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function subscribeToHash(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

/** The `#block-<id>` target; re-read on each render (the router re-renders on navigation) and on hashchange. */
function useHashBlockId(): string | undefined {
  return useSyncExternalStore(subscribeToHash, readBlockHash, () => undefined);
}

/** The block to scroll to; none while the body is held out of sight, where it could not be focused. */
function useBlockTarget(comments: CommentsPanelState, query: URLSearchParams, holding: boolean): string | undefined {
  const hashBlockId = useHashBlockId();
  if (holding) return undefined;
  // A comment link places the reader itself, so its `#block-` is not followed as well.
  return comments.selectedBlockId ?? (query.has("thread") ? undefined : hashBlockId);
}

/** How long a row page waits for its database before showing the body without the property list. */
const PROPS_WAIT_MS = 4000;

/** True while a row page's property list is still on its way: a body drawn first would be pushed down by it. */
function useAwaitingProps(detail: PageDetail, isRow: boolean): boolean {
  const collectionId = isRow ? rowCollectionOf(detail.page) : null;
  const loading = useDatabase((s) => {
    if (collectionId === null) return false;
    const status = databaseSelectors.status(s, collectionId);
    return status === undefined || status === "loading";
  });
  const [gaveUp, setGaveUp] = useState<string | null>(null);
  const pageId = detail.page.id;
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setGaveUp(pageId), PROPS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [loading, pageId]);
  return loading && gaveUp !== pageId;
}

export interface PageBodyProps {
  detail: PageDetail;
  /** The title as typed, which may be ahead of the saved one. */
  draftTitle: string;
  isRow: boolean;
  account: PageAccount;
  comments: CommentsPanelState;
}

const canMoveBlocks = (detail: PageDetail): boolean => detail.page.trashedAt == null && detail.canEdit !== false;

/** The editor page body, with the property list above it on a row page. */
export function PageBody(props: PageBodyProps): ReactElement {
  const awaitingProps = useAwaitingProps(props.detail, props.isRow);
  // A peek takes the comments store over; the page under it does not wait for threads it will not load.
  const peeking = new URLSearchParams(useLocation().search).has("peek");
  const threadsSettled = useThreadsSettled(PageId.parse(props.detail.page.id), !peeking);
  const mobile = useIsMobile();
  const lock = usePageLock(props.account.userId, PageId.parse(props.detail.page.id));
  // A lock removed elsewhere: the locked body stays until it has handed over what is not saved yet
  const encrypted = props.detail.page.locked === true || (lock !== null && lock.status !== "gone");
  if (encrypted) return <EncryptedBody {...props} />;
  if (awaitingProps) return <Skeleton className="editor-skeleton" label="Loading properties" />;
  // Phone only: discussions arriving above a visible body push it down. The body is mounted out of sight meanwhile,
  // so the editor loads and syncs alongside the threads instead of after them.
  const holding = mobile && !threadsSettled;
  return (
    <>
      {holding && <Skeleton className="editor-skeleton" label="Loading comments" />}
      <div className={holding ? "page-body-hold page-body-hold--waiting" : "page-body-hold"}>
        <LoadedBody {...props} holding={holding} />
      </div>
    </>
  );
}

function EncryptedBody({ detail, account }: PageBodyProps): ReactElement {
  const { accountIndex, userId, workspaceId } = account;
  const pageId = detail.page.id;
  const page = useMemo(() => ({ account: accountIndex, userId, workspaceId, pageId }), [accountIndex, userId, workspaceId, pageId]);
  return <LockedBody key={pageId} page={page} locked={detail.page.locked === true} editable={canMoveBlocks(detail)} />;
}

function LoadedBody({ detail, draftTitle, isRow, account, comments, holding }: PageBodyProps & { holding: boolean }): ReactElement {
  // Re-render on navigation so the `#block-` target is read again.
  const location = useLocation();
  // The comments store holds one page, and a peeked row takes it over.
  const query = new URLSearchParams(location.search);
  const peeking = query.has("peek");
  const blockTarget = useBlockTarget(comments, query, holding);
  const inlineThreads = useInlineThreads(detail.page.id);
  // A trashed row is in no database listing: read it, so its properties still show.
  const bound = useDatabase((s) => s.scope !== null);
  const rowId = detail.page.id;
  const trashedIn = isRow && detail.page.trashedAt != null ? (rowCollectionOf(detail.page) ?? undefined) : undefined;
  useEffect(() => {
    if (bound && trashedIn !== undefined) void databaseActions.showTrashedRow(RowId.parse(rowId), trashedIn);
  }, [bound, rowId, trashedIn]);
  const blockMove = useBlockMove(
    detail.page.id,
    { account: account.accountIndex, userId: account.userId, workspaceId: account.workspaceId },
    { n: String(account.accountIndex), slug: account.workspaceSlug },
  );
  return (
    <>
      {isRow && <RowHeader rowId={RowId.parse(detail.page.id)} />}
      {!peeking &&
        (isRow && detail.page.trashedAt == null ? (
          <RowDiscussion key={detail.page.id} pageId={PageId.parse(detail.page.id)} linked={comments.linked} />
        ) : (
          <PageDiscussion key={detail.page.id} pageId={detail.page.id} always={isRow} readOnly={detail.page.trashedAt != null} linked={comments.linked} />
        ))}
      {isRow && <div className="page-divider" />}
      <div className="page-body">
        <Suspense fallback={<Skeleton className="editor-skeleton" label="Loading editor" />}>
          <CollabEditor
            pageId={detail.page.id}
            workspaceId={account.workspaceId}
            workspaceSlug={account.workspaceSlug}
            account={account.accountIndex}
            userId={account.userId}
            userName=""
            inlineThreads={inlineThreads}
            activeThreadId={comments.activeThreadId}
            draftAnchor={comments.draft}
            onOpenThreads={comments.openThreads}
            onCommentRange={comments.commentRange}
            focusBlockId={blockTarget}
            onCommentBlock={comments.commentBlock}
            onMoveBlocks={canMoveBlocks(detail) ? blockMove.onMoveBlocks : undefined}
            whileBlank={canStartFromTemplate(detail, draftTitle) ? (bodyIsBlank) => <BlankPageStart detail={detail} bodyIsBlank={bodyIsBlank} /> : undefined}
          />
        </Suspense>
      </div>
      {blockMove.ui}
    </>
  );
}
