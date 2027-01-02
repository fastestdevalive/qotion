// An in-memory stand-in for the page lock routes, for tests with several tabs
import { PageId, PageSummary, UserId, WorkspaceId, type PageLockState } from "@tn/core/contracts";
import * as Y from "yjs";
import { ApiError } from "../../common/api/index.ts";
import type { LockRef, PageLockApi } from "./api.ts";
import { fromBase64 } from "./base64.ts";
import { createLock, writeSecretOf } from "./crypto.ts";
import type { LocalCopy } from "./localCopy.ts";
import type { NewLock } from "./sessionTypes.ts";

export const ref: LockRef = {
  account: 0,
  userId: UserId.parse("01950000-0000-7000-8000-000000000001"),
  workspaceId: WorkspaceId.parse("01950000-0000-7000-8000-000000000010"),
  pageId: PageId.parse("01950000-0000-7000-8000-000000000030"),
};

const noDoc: Y.Doc | null = null;

const page = PageSummary.parse({
  id: ref.pageId,
  workspaceId: ref.workspaceId,
  teamId: "01950000-0000-7000-8000-000000000020",
  parentType: "team",
  parentPageId: null,
  collectionId: null,
  title: "Diary",
  icon: null,
  position: "a0",
  version: 2,
  createdBy: ref.userId,
  updatedAt: "2026-12-09T11:00:00.000Z",
  trashedAt: null,
});

const refuse = (code: string): never => {
  throw new ApiError(code, code, { status: 409 });
};

export function createTestServer() {
  let state: PageLockState | null = null;
  let secret = "";
  const server = {
    offline: false,
    saves: 0,
    /** The body after the lock was removed */
    plain: noDoc,
    state: () => state,
    /** What is stored now was written by another version of the app */
    writtenBy(schemaVersion: number): void {
      if (state !== null) state = { ...state, envelope: { ...state.envelope, body: { ...state.envelope.body, schemaVersion } } };
    },
    async lock(password: string, doc: Y.Doc): Promise<NewLock> {
      const body = { state: Y.encodeStateAsUpdate(doc), schemaVersion: 5 };
      const { envelope, pageKey } = await createLock({ pageId: ref.pageId, password, body });
      state = { envelope, revision: 1 };
      secret = await writeSecretOf(pageKey);
      return { pageKey, key: envelope.key, revision: 1, state: body.state };
    },
  };
  const current = (by?: { keyId: string; baseRevision: number; writeSecret: string }): PageLockState => {
    if (server.offline) throw new ApiError("NETWORK", "offline", { status: 0 });
    if (state === null) return refuse("PAGE_NOT_LOCKED");
    const { envelope, revision } = state;
    if (by === undefined) return state;
    if (by.keyId !== envelope.key.keyId) return refuse("STALE_VERSION");
    if (by.writeSecret !== secret) return refuse("WRONG_LOCK_KEY");
    if (by.baseRevision !== revision) return refuse("STALE_VERSION");
    return state;
  };
  const bump = (next: Partial<PageLockState["envelope"]>, from: PageLockState): { revision: number } => {
    state = { envelope: { ...from.envelope, ...next }, revision: from.revision + 1 };
    return { revision: from.revision + 1 };
  };
  const api: PageLockApi = {
    get: async () => current(),
    source: async () => refuse("PAGE_LOCKED"),
    lock: async () => refuse("PAGE_LOCKED"),
    async saveBody(_ref, { body, ...by }) {
      const from = current(by);
      server.saves += 1;
      return bump({ body }, from);
    },
    changeKey: async (_ref, { key, ...by }) => bump({ key }, current({ ...by, keyId: key.keyId })),
    async remove(_ref, { ydoc, ...by }) {
      current(by);
      state = null;
      server.plain = new Y.Doc();
      Y.applyUpdate(server.plain, fromBase64(ydoc));
      return { page };
    },
  };
  return { server, api };
}

/** This browser's copy of the page, without IndexedDB */
export function createTestCopy(unsent: Y.Doc | null = null) {
  const kept: { doc: Y.Doc | null; dropped: boolean } = { doc: unsent, dropped: false };
  const copies: LocalCopy = {
    hasUnsent: async () => kept.doc !== null,
    async mergeInto(_of, doc) {
      if (kept.doc !== null) Y.applyUpdate(doc, Y.encodeStateAsUpdate(kept.doc));
    },
    async drop() {
      kept.doc = null;
      kept.dropped = true;
    },
    async keepAsUnsent(_ref, doc) {
      kept.doc = new Y.Doc();
      Y.applyUpdate(kept.doc, Y.encodeStateAsUpdate(doc));
    },
  };
  return { kept, copies };
}

export const textOf = (doc: Y.Doc | null | undefined): string => doc?.getText("t").toString() ?? "";

export function docWith(text: string): Y.Doc {
  const doc = new Y.Doc();
  doc.getText("t").insert(0, text);
  return doc;
}
