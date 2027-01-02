import { useEffect, useMemo } from "react";
import type { ReactElement } from "react";
import { CollectionId, PageId, type PageCover as Cover, type PageDetail, type RowId, type ViewId } from "@tn/core/contracts";
import { useLocation } from "../../common/routing/index.ts";
import { useAccount } from "../account/index.ts";
import { DatabaseView, databaseActions } from "../database/index.ts";
import { pickRandomCover } from "../../common/ui/index.ts";
import type { PageContext } from "./api.ts";
import { BackToPeek } from "./components/BackToPeek.tsx";
import { InlineComments } from "./components/InlineComments.tsx";
import { PageCover } from "./components/PageCover.tsx";
import { PageCommentsDrawer } from "./components/PageCommentsDrawer.tsx";
import { PageHeader } from "./components/PageHeader.tsx";
import { PageHeaderActions } from "./components/PageHeaderActions.tsx";
import { rowCollectionOf } from "./rowCollection.ts";
import { PageMenu } from "./components/PageMenu.tsx";
import { PageBody, type PageAccount } from "./PageBody.tsx";
import { TemplateBanner } from "./components/TemplateBanner.tsx";
import { TrashedBanner } from "./components/TrashedBanner.tsx";
import { NotFoundPage } from "./NotFoundPage.tsx";
import { pageClassesFor } from "./pageClasses.ts";
import { PageUnready } from "./PageUnready.tsx";
import { setPagePref, usePagePrefs } from "./prefs.ts";
import { pageActions } from "./store.ts";
import type { LinkScope } from "./threadLink.ts";
import { type CommentsPanelState, useCommentsPanel } from "./useCommentsPanel.ts";
import { usePage } from "./useStore.ts";
import "./PageView.css";

/** Set when the page is a database: the body is the database view instead of the editor. */
export interface DatabaseBody {
  viewId: ViewId | undefined;
  onSelectView: (id: ViewId) => void;
  onOpenRow: (id: RowId) => void;
}

interface PageLoadedProps {
  detail: PageDetail;
  draftTitle: string;
  database: DatabaseBody | null;
  rowCollection: CollectionId | null;
  account: PageAccount;
}

/** Who follows the URL's `?thread=` here; a database page and a page in Trash show it in the panel. */
function linkScope(peeking: boolean, inPanel: boolean): LinkScope | null {
  if (peeking) return null;
  return inPanel ? "panel" : "page";
}

function LoadedCover({ detail, onChange }: { detail: PageDetail; onChange: (cover: Cover | null) => void }): ReactElement | null {
  const { id, cover, trashedAt } = detail.page;
  if (cover == null) return null;
  return <PageCover key={id} pageId={id} cover={cover} canEdit={detail.canEdit && trashedAt == null} onChange={onChange} />;
}

/** "Add cover" for a database header: an editor's, while there is no cover. */
function addCoverFor({ page, canEdit }: PageDetail, onChange: (cover: Cover) => void): (() => void) | undefined {
  if (!canEdit || page.trashedAt != null || page.cover != null) return undefined;
  return () => onChange(pickRandomCover());
}

function PageLoaded({ detail, draftTitle, database, rowCollection, account }: PageLoadedProps): ReactElement {
  // A peeked row takes over the comments store, and the link in the URL is its own.
  const peeking = new URLSearchParams(useLocation().search).has("peek");
  const isTrashed = detail.page.trashedAt != null;
  const encrypted = detail.page.locked === true;
  const frozen = !detail.canEdit || isTrashed;
  const comments = useCommentsPanel(detail.page.id, linkScope(peeking, database !== null || isTrashed));
  const prefs = usePagePrefs(account.userId);
  const pageClasses = pageClassesFor({ ...prefs, hasCover: detail.page.cover != null });
  const onIconChange = (icon: string | null): void => void pageActions.setIcon(icon);
  const onCoverChange = (next: Cover | null): void => void pageActions.setPageCover(detail.page.id, next);
  const pageMenu = (
    <PageMenu
      pageId={detail.page.id}
      disabled={!detail.canEdit && !isTrashed}
      trashed={isTrashed}
      template={detail.page.isTemplate === true}
      fullWidth={prefs.fullWidth}
      smallText={prefs.smallText}
      // A database page is laid out the same either way, so it has no switches (as in Notion).
      {...(database === null && {
        onToggleFullWidth: () => setPagePref(account.userId, { fullWidth: !prefs.fullWidth }),
        onToggleSmallText: () => setPagePref(account.userId, { smallText: !prefs.smallText }),
      })}
    />
  );

  return (
    <div className={pageClasses}>
      {isTrashed && <TrashedBanner pageId={detail.page.id} title={draftTitle} />}
      {detail.page.isTemplate === true && <TemplateBanner pageId={detail.page.id} collectionId={rowCollection} />}
      <BackToPeek page={detail.page} />
      <LoadedCover detail={detail} onChange={onCoverChange} />
      {database !== null ? (
        <DatabaseView
          collectionId={CollectionId.parse(detail.page.id)}
          viewId={database.viewId}
          onSelectView={database.onSelectView}
          onOpen={database.onOpenRow}
          readOnly={frozen}
          trashed={isTrashed}
          title={draftTitle}
          titleDisabled={frozen}
          onTitleChange={(title) => pageActions.setTitle(title)}
          chrome={{
            icon: detail.page.icon,
            onIconChange: detail.canEdit && !isTrashed ? onIconChange : undefined,
            onAddCover: addCoverFor(detail, onCoverChange),
            actions: (
              <PageHeaderActions
                pageId={detail.page.id}
                updatedAt={detail.page.updatedAt}
                commentsOpen={comments.open}
                onToggleComments={comments.toggle}
                actionsSlot={pageMenu}
              />
            ),
          }}
        />
      ) : (
        <div className="page-inner">
          <PageHeader
            detail={detail}
            draftTitle={draftTitle}
            disabled={frozen}
            onTitleChange={(title) => pageActions.setTitle(title)}
            onIconChange={onIconChange}
            onAddCover={() => onCoverChange(pickRandomCover())}
            commentsOpen={comments.open}
            onToggleComments={encrypted ? undefined : comments.toggle}
            actionsSlot={pageMenu}
          />
          <PageBody
            detail={detail}
            draftTitle={draftTitle}
            isRow={rowCollection !== null}
            account={account}
            comments={comments}
          />
        </div>
      )}
      {!encrypted && <LoadedComments detail={detail} comments={comments} inline={database === null} />}
    </div>
  );
}

function LoadedComments({ detail, comments, inline }: { detail: PageDetail; comments: CommentsPanelState; inline: boolean }): ReactElement {
  return (
    <>
      {inline && <InlineComments pageId={detail.page.id} comments={comments} readOnly={detail.page.trashedAt != null} />}
      {comments.open && (
        <PageCommentsDrawer
          pageId={detail.page.id}
          onSelectBlock={comments.selectBlock}
          onSelectThread={comments.selectThread}
          onClose={comments.close}
        />
      )}
    </>
  );
}

function targetCollection(detail: PageDetail | null): CollectionId | null {
  if (detail === null) return null;
  return detail.isDatabase === true ? CollectionId.parse(detail.page.id) : rowCollectionOf(detail.page);
}

/**
 * `/p/:pageId` served from `/api/v1`: PageDetail header, page menu, and the body. A row page shows its property
 * list above the editor; a database page (`database` set) shows the database view instead of the editor.
 */
export function PageView({ pageId, database }: { pageId: string; database: DatabaseBody | null }): ReactElement {
  const account = useAccount();
  const parsed = PageId.safeParse(pageId);
  const ctx = useMemo<PageContext>(
    () => ({
      account: account.accountIndex,
      userId: account.userId,
      workspaceId: account.workspace.id,
    }),
    [account.accountIndex, account.userId, account.workspace.id],
  );
  const state = usePage((current) => current);
  const detail = parsed.success && state.detail?.page.id === parsed.data ? state.detail : null;
  const isDatabase = detail?.isDatabase === true;
  const rowCollection = detail === null ? null : rowCollectionOf(detail.page);
  const collectionToLoad = targetCollection(detail);

  // Reloaded when the page leaves Trash: a trashed database reads as "not found" until then.
  const trashed = detail?.page.trashedAt != null;
  useEffect(() => {
    if (collectionToLoad !== null) void databaseActions.loadCollection(collectionToLoad);
  }, [collectionToLoad, trashed]);

  useEffect(() => {
    if (parsed.success) void pageActions.load(parsed.data, ctx);
  }, [parsed.success, parsed.data, ctx]);

  if (!parsed.success || state.missing) return <NotFoundPage />;
  if (detail === null) return <PageUnready state={state} pageId={parsed.data} userId={account.userId} />;

  return (
    <PageLoaded
      detail={detail}
      draftTitle={state.draftTitle ?? detail.page.title}
      database={isDatabase ? database : null}
      rowCollection={rowCollection}
      account={{ accountIndex: account.accountIndex, userId: account.userId, workspaceId: account.workspace.id, workspaceSlug: account.workspace.slug }}
    />
  );
}
