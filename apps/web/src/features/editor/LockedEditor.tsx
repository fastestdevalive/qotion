import type { UserId } from "@tn/core/contracts";
import { SideMenuController } from "@blocknote/react";
import { useEffect, useMemo, type ReactElement } from "react";
import { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";
import { BlockCommandMenu } from "./BlockCommandMenu.tsx";
import { blockHandleMenu, DuplicateShortcut } from "./BlockHandleMenu.tsx";
import { SlashMenu } from "./blocks/database-view/SlashMenu.tsx";
import { awarenessUser } from "./collab/user.ts";
import { blockSideMenu } from "./comments/BlockSideMenu.tsx";
import { EditorSurface } from "./EditorSurface.tsx";
import { lockedGuard } from "./lockedGuard.ts";
import { SelectionToolbar } from "./SelectionToolbar.tsx";

export interface LockedEditorProps {
  doc: Y.Doc;
  userId: UserId;
  editable: boolean;
}

export function LockedEditor({ doc, userId, editable }: LockedEditorProps): ReactElement {
  const awareness = useMemo(() => new Awareness(doc), [doc]);
  useEffect(() => () => awareness.destroy(), [awareness]);
  const user = useMemo(() => awarenessUser(userId, ""), [userId]);
  const guard = useMemo(() => lockedGuard(), []);
  const sideMenu = useMemo(() => blockSideMenu(blockHandleMenu({ onCommentBlock: undefined, pagePath: undefined })), []);
  return (
    <div className="collab-editor">
      <EditorSurface doc={doc} awareness={awareness} user={user} editable={editable} guard={guard}>
        <SlashMenu />
        <SideMenuController sideMenu={sideMenu} />
        <DuplicateShortcut />
        <BlockCommandMenu onCommentBlock={undefined} pagePath={undefined} />
        <SelectionToolbar pagePath={undefined} onCommentBlock={undefined} />
      </EditorSurface>
    </div>
  );
}
