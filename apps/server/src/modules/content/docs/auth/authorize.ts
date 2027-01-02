import type { onAuthenticatePayload } from "@hocuspocus/server";
import { DOC_SCHEMA_VERSION, PageId } from "@tn/core/contracts";
import { scopedRead } from "../../../../db/scoped.ts";
import { CollabDenied } from "../collab/denied.ts";
import { MAX_DOC_BYTES } from "../collab/limits.ts";
import type { LockWatch } from "../collab/lock-gate.ts";
import type { Registry } from "../collab/registry.ts";
import type { CollabContext, CollabDeps, SocketContext } from "../collab/types.ts";
import { readDocMeta } from "../store/repo.ts";
import { pageRights, readOnlyReason } from "./evaluate.ts";

export type AuthorizeDeps = Pick<CollabDeps, "db" | "access" | "pagesPort"> & { registry: Registry; locks: LockWatch };

/**
 * `onAuthenticate`: rights come from the page row and the user's live memberships, never from the
 * client. An unknown page, a page the user cannot read, or a page without a `page_docs` row is refused here, so
 * nothing is created or loaded for it. Also sets the connection read-only and records the (socket, page) pair.
 */
export function createAuthorize(deps: AuthorizeDeps) {
  async function admit(payload: onAuthenticatePayload<CollabContext>, ctx: SocketContext, pageId: PageId): Promise<void> {
    await deps.locks.settled(pageId);
    const locks = deps.locks.count();
    const page = await deps.pagesPort.getFacts(pageId);
    if (page === null) throw new CollabDenied();
    const rights = await pageRights(deps, ctx.userId, page);
    if (!rights.canRead) throw new CollabDenied();
    if (page.locked) throw new CollabDenied("page-locked");
    const meta = await readDocMeta(scopedRead(deps.db.orm, page.workspaceId), pageId);
    // A lock that started meanwhile did not see this connection
    if (deps.locks.count() !== locks) return admit(payload, ctx, pageId);
    if (meta === null) throw new CollabDenied();
    // A row below the current version is stamped only when the doc loads, after this check.
    const required = Math.max(meta.schemaVersion, DOC_SCHEMA_VERSION);
    const fixed = { editorOutdated: ctx.editorSchemaVersion < required, tooLarge: meta.bytes > MAX_DOC_BYTES };
    const reason = readOnlyReason(page, rights, fixed);
    payload.connectionConfig.readOnly = reason !== null;
    deps.registry.addEntry({
      socketId: payload.socketId,
      info: ctx.info,
      pageId,
      workspaceId: page.workspaceId,
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      fixed,
      readOnlyReason: reason,
      connection: undefined,
      closing: false,
      frozen: false,
      ownedAwareness: new Set(),
    });
  }

  return async function onAuthenticate(payload: onAuthenticatePayload<CollabContext>): Promise<void> {
    const ctx = payload.context;
    if (ctx.kind !== "socket") throw new CollabDenied();
    const parsed = PageId.safeParse(payload.documentName);
    if (!parsed.success) throw new CollabDenied();
    const pageId = parsed.data;
    const alreadyOpen = ctx.info.claims.has(pageId);
    if (!deps.registry.claim(ctx.info, pageId)) throw new CollabDenied("too-many-documents");
    try {
      await admit(payload, ctx, pageId);
    } catch (err) {
      if (!alreadyOpen) deps.registry.release(ctx.info, pageId);
      throw err;
    }
  };
}
