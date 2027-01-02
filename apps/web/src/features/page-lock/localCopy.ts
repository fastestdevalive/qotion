import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { readUpdates } from "../../common/offline/docCopies.ts";
import { DocRow, getUserDb } from "../../common/offline/db.ts";
import { docName, docNames, docNameVersion } from "../../common/offline/keys.ts";
import { dropCopy, hasUnsentEdits } from "../../common/offline/lockedDocs.ts";
import { setDocPending } from "../../common/offline/pending.ts";
import type { LockRef } from "./api.ts";
import { assertBodyVersion } from "./bodyVersion.ts";

type Of = Pick<LockRef, "userId" | "pageId">;

export interface LocalCopy {
  /** Whether it holds edits that never reached the server */
  hasUnsent(of: Of): Promise<boolean>;
  /** With the copies older editors left. Rejects unless all of them were read, as they are dropped afterwards */
  mergeInto(of: Of, doc: Y.Doc): Promise<void>;
  drop(of: Of): Promise<void>;
  /** Leaves the document for the normal editor, which sends it */
  keepAsUnsent(ref: LockRef, doc: Y.Doc): Promise<void>;
}

const UNREADABLE = "Edits kept in this browser could not be read. Reload and try again.";

export const localCopy: LocalCopy = {
  hasUnsent: ({ userId, pageId }) => hasUnsentEdits(userId, pageId),
  async mergeInto({ userId, pageId }, doc) {
    const row = DocRow.safeParse(await (await getUserDb(userId)).get("docs", pageId));
    // This editor would delete the blocks it does not know
    if (row.success && row.data.pending) assertBodyVersion(docNameVersion(row.data.docName));
    const updates: Uint8Array[] = [];
    try {
      // Oldest first, one by one: the replay may be moving them to the newest right now
      for (const name of docNames(userId, pageId)) updates.push(...(await readUpdates(name)));
    } catch (cause) {
      throw new Error(UNREADABLE, { cause });
    }
    if (updates.length > 0) Y.applyUpdate(doc, Y.mergeUpdates(updates));
  },
  drop: ({ userId, pageId }) => dropCopy(userId, pageId),
  async keepAsUnsent({ userId, pageId, workspaceId }, doc) {
    const row: DocRow = { v: 1, docName: docName(userId, pageId), workspaceId, pending: true, updatedAt: new Date().toISOString() };
    // Marked first: a tab that closes in between then sends too much, never too little
    await (await getUserDb(userId)).put("docs", row, pageId);
    const persistence = new IndexeddbPersistence(docName(userId, pageId), doc);
    await persistence.whenSynced;
    await persistence.destroy();
    setDocPending(userId, pageId, true);
  },
};
