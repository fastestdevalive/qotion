import { useRef, useState, useSyncExternalStore, type ReactElement } from "react";
import type { PageId } from "@tn/core/contracts";
import { downloadExport } from "../../../common/files/downloadExport.ts";
import { navigate, pagePath } from "../../../common/routing/index.ts";
import {
  IconArrowRight,
  IconCopy,
  IconImport,
  IconLink,
  IconMore,
  IconStar,
  IconTrash,
  Menu,
  MenuSeparator,
  Popover,
  useAnchor,
} from "../../../common/ui/index.ts";
import { useAccount } from "../../account/index.ts";
import { WatchMenuItems } from "../../notifications/index.ts";
import { sidebarActions, sidebarStore } from "../../sidebar/index.ts";
import { ActivityPanel } from "../activity/ActivityPanel.tsx";
import { pageActions, pageStore } from "../store.ts";
import { copyPageLink, movePage, trashPage, type Ws } from "./pageCommands.ts";
import { usePageShortcuts } from "../usePageShortcuts.ts";
import { usePage } from "../useStore.ts";
import { AppearanceSubmenu } from "./AppearanceSubmenu.tsx";
import { MovePageDialog } from "./MovePageDialog.tsx";
import { moveMenuFocus } from "../menuKeys.ts";
import { SHORTCUTS } from "../shortcuts.ts";
import { LastEditedFooter } from "./LastEditedFooter.tsx";
import { LockDialogs, LockMenuItems, type LockDialogName } from "./LockMenuItems.tsx";
import { MenuGlyph } from "./MenuGlyph.tsx";
import { CommentsItem } from "./mobileComments.tsx";
import { ActionItem } from "./PageMenuItems.tsx";
import { DeleteForeverDialog, restoreWithToast } from "./trashActions.tsx";
import "./PageMenu.css";

export interface PageMenuProps {
  pageId: PageId;
  disabled: boolean;
  /** In Trash: only Copy link, Restore and Delete permanently stay usable. */
  trashed?: boolean;
  /** A database template: the server refuses Duplicate, Move and Trash (the New menu has its own). */
  template?: boolean;
  fullWidth?: boolean;
  smallText?: boolean;
  onToggleFullWidth?: () => void;
  onToggleSmallText?: () => void;
}

type Dialog = "activity" | "move" | "delete" | LockDialogName | null;

function useMenuCommands(pageId: PageId) {
  const account = useAccount();
  const ws: Ws = { n: String(account.accountIndex), slug: account.workspace.slug };
  const isFavorite = useSyncExternalStore(sidebarStore.subscribe, () =>
    sidebarStore.getState().favorites.some((item) => item.pageId === pageId),
  );
  return {
    ws,
    isFavorite,
    toggleFavorite: () => void (isFavorite ? sidebarActions.removeFavorite(pageId) : sidebarActions.addFavorite(pageId)),
    copyLink: () => void copyPageLink(`${window.location.origin}${pagePath(ws, pageId)}`),
    duplicate: () =>
      void pageActions.duplicate(pageId).then((copyId) => {
        if (copyId !== null) navigate(pagePath(ws, copyId));
      }),
    exportMarkdown: () =>
      void downloadExport(`/api/v1/workspaces/${account.workspace.id}/pages/${pageId}/export`, {
        account: account.accountIndex,
        userId: account.userId,
      }),
  };
}

interface MenuBodyProps {
  props: PageMenuProps;
  commands: ReturnType<typeof useMenuCommands>;
  open: (dialog: Dialog) => void;
  close: () => void;
  /** A database row stays in its database, so it has no "Move to…". */
  isRow: boolean;
  /** The menu opens for a reader, with its writes off. */
  readOnly: boolean;
  /** Trashed or read-only. */
  locked: boolean;
  encrypted: boolean;
}

function MenuBody({ props, commands, open, close, isRow, readOnly, locked, encrypted }: MenuBodyProps): ReactElement {
  const { pageId, trashed = false, template = false } = props;
  const then = (run: () => void) => (): void => {
    close();
    run();
  };
  return (
    <div onKeyDownCapture={moveMenuFocus}>
      <Menu>
        <CommentsItem pageId={pageId} close={close} />
        <FavoriteItem hidden={template} isFavorite={commands.isFavorite} disabled={trashed} onSelect={then(commands.toggleFavorite)} />
        <ActionItem icon={<IconLink size={16} />} label="Copy link" shortcut={SHORTCUTS.copyLink} onSelect={then(commands.copyLink)} />
        {!template && (
          <ActionItem icon={<IconCopy size={16} />} label="Duplicate" shortcut={SHORTCUTS.duplicate} disabled={locked || encrypted} onSelect={then(commands.duplicate)} />
        )}
        {!isRow && !template && (
          <ActionItem icon={<IconArrowRight size={16} />} label="Move to…" shortcut={SHORTCUTS.moveTo} disabled={locked} onSelect={then(() => open("move"))} />
        )}
        {!template && (
          <ActionItem icon={<IconImport size={16} />} label="Export as Markdown" disabled={trashed} onSelect={then(commands.exportMarkdown)} />
        )}
        <AppearanceSubmenu {...props} locked={locked} />
        {!trashed && <LockMenuItems pageId={pageId} disabled={readOnly} then={then} open={open} />}
        <MenuSeparator />
        <HistoryItems props={props} close={close} onActivity={then(() => open("activity"))} />
        <MenuSeparator />
        {trashed ? (
          <>
            <ActionItem icon={<MenuGlyph name="restore" />} label="Restore" onSelect={then(() => void restoreWithToast(pageId))} />
            <ActionItem icon={<IconTrash size={16} />} label="Delete permanently" danger onSelect={then(() => open("delete"))} />
          </>
        ) : (
          !template && <ActionItem icon={<IconTrash size={16} />} label="Move to Trash" danger disabled={readOnly} onSelect={then(() => void trashPage(pageId, commands.ws))} />
        )}
        {!template && <LastEditedFooter pageId={pageId} />}
      </Menu>
    </div>
  );
}

function FavoriteItem(props: { hidden: boolean; isFavorite: boolean; disabled: boolean; onSelect: () => void }): ReactElement | null {
  if (props.hidden) return null;
  const label = props.isFavorite ? "Remove from Favorites" : "Add to Favorites";
  return <ActionItem icon={<IconStar size={16} />} label={label} disabled={props.disabled} onSelect={props.onSelect} />;
}

/** Activity and watching: a database template has neither. */
function HistoryItems({ props, close, onActivity }: { props: PageMenuProps; close: () => void; onActivity: () => void }): ReactElement | null {
  const { pageId, trashed = false, template = false } = props;
  if (template) return null;
  return (
    <>
      <ActionItem icon={<MenuGlyph name="activity" />} label="Activity" disabled={trashed} onSelect={onActivity} />
      {!trashed && <WatchMenuItems pageId={pageId} onSelected={close} />}
    </>
  );
}

type ShortcutOptions = Pick<PageMenuProps, "disabled" | "trashed" | "template"> & { isRow: boolean; encrypted: boolean; move: () => void };

/** The menu's keyboard shortcuts, limited to what the menu itself offers. */
function useMenuShortcuts(commands: ReturnType<typeof useMenuCommands>, { disabled, trashed = false, template = false, isRow, encrypted, move }: ShortcutOptions): void {
  const copyable = !disabled && !trashed && !template;
  usePageShortcuts({
    copyLink: commands.copyLink,
    duplicate: copyable && !encrypted ? commands.duplicate : undefined,
    moveTo: copyable && !isRow ? move : undefined,
  });
}

/** Page actions menu: favorites, copy link, duplicate, move, export, appearance, activity, watch, and trash with Undo. */
export function PageMenu(props: PageMenuProps): ReactElement {
  const { pageId, disabled, trashed = false } = props;
  const menu = useAnchor();
  const [dialog, setDialog] = useState<Dialog>(null);
  const commands = useMenuCommands(pageId);
  const trigger = useRef<HTMLButtonElement>(null);
  const isRow = usePage((state) => state.detail?.page.parentType === "collection");
  const encrypted = usePage((state) => state.detail?.page.id === pageId && state.detail.page.locked === true);
  useMenuShortcuts(commands, { ...props, isRow, encrypted, move: () => setDialog("move") });
  const closeDialog = (): void => setDialog(null);

  return (
    <div className="page-menu">
      <button ref={trigger} type="button" className="icon-btn" title="Page actions" aria-label="Page actions" onClick={menu.toggle}>
        <IconMore />
      </button>
      {menu.isOpen && (
        <Popover anchor={menu.anchor} onClose={menu.close} width={250} align="end">
          <MenuBody props={props} readOnly={disabled} locked={trashed || disabled} commands={commands} open={setDialog} close={menu.close} isRow={isRow} encrypted={encrypted} />
        </Popover>
      )}
      <LockDialogs pageId={pageId} dialog={dialog} onClose={closeDialog} />
      {dialog === "activity" && <ActivityPanel pageId={pageId} onClose={closeDialog} />}
      {dialog === "move" && (
        <MovePageDialog
          pageId={pageId}
          fallbackFocus={trigger}
          onSelect={(target) => {
            closeDialog();
            void movePage(pageId, target);
          }}
          onClose={closeDialog}
        />
      )}
      {dialog === "delete" && (
        <DeleteForeverDialog pageId={pageId} title={pageStore.getState().draftTitle ?? ""} onClose={closeDialog} />
      )}
    </div>
  );
}
