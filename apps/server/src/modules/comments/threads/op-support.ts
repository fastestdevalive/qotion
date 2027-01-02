import {
  CommentId,
  MentionId,
  TeamId,
  type Comment,
  type CommentBody,
  type PageId,
  type Thread,
  type ThreadId,
  type UserId,
} from "@tn/core/contracts";
import { can, type AccessFacts, type Action, type Actor } from "@tn/core/domain";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { ServiceCtx } from "../../../db/ctx.ts";
import { scoped, scopedRead, type Scoped, type ScopedRead } from "../../../db/scoped.ts";
import type { WriteTx } from "../../../db/tx.ts";
import { withWrite, type ActivityInput, type ActivityRow, type WriteDeps, type WriteIntent } from "../../../db/withWrite.ts";
import { AppError } from "../../../errors.ts";
import { createPagesPort, holdUnlocked, pageLocked, type FlushedDocReader, type PagesPort } from "../../content/index.ts";
import type { WorkspaceAccess } from "../../workspaces/index.ts";
import { mentionUserIds } from "../mentions/extract.ts";
import type { MentionHooks } from "../mentions/hooks.ts";
import { insertMentions } from "../mentions/repo.ts";
import { getCommentScoped, getThreadScoped } from "./repo.ts";

export type CommentsServiceDeps = {
  write: WriteDeps;
  db: { orm: NodePgDatabase };
  pages: PagesPort;
  workspaces: WorkspaceAccess;
  /** The page body as it is on screen, for anchor verification. */
  docs: Pick<FlushedDocReader, "readYDocFlushed">;
  getUsersByIds: (db: { orm: NodePgDatabase }, ids: readonly UserId[]) => Promise<ReadonlyArray<{ id: UserId; name: string }>>;
  mentionHooks: Pick<MentionHooks, "emit">;
  now: () => Date;
  newId: () => string;
};

export function userActor(ctx: ServiceCtx): Actor {
  if (ctx.actor.kind === "system") throw new AppError("FORBIDDEN");
  return ctx.actor;
}

export function teamIdFromFacts(facts: AccessFacts): TeamId {
  if (facts.team === undefined) throw new AppError("NOT_FOUND");
  return TeamId.parse(facts.team.id);
}

/** Author/admin clause for comment edits and deletes (mirrors `@tn/core/domain` `canMutateComment`). */
export function canMutateCommentLocal(
  actor: Actor,
  action: Extract<Action, "comment.update" | "comment.delete">,
  target: { facts: AccessFacts; authorId: UserId },
): boolean {
  if (!can(actor, action, target.facts)) return false;
  if (actor.userId === target.authorId) return true;
  if (action === "comment.update") return false;
  const role = target.facts.membership?.role;
  return role === "admin" || role === "owner";
}

async function sanitizeMentions(
  deps: CommentsServiceDeps,
  ctx: ServiceCtx,
  opts: { teamId: TeamId; body: CommentBody },
): Promise<{ body: CommentBody; readerIds: UserId[] }> {
  const ids = mentionUserIds(opts.body);
  if (ids.length === 0) return { body: opts.body, readerIds: [] };
  const readerIds: UserId[] = [];
  for (const userId of ids) {
    const f = await deps.workspaces.accessFacts({ userId, workspaceId: ctx.workspaceId }, opts.teamId);
    if (f.membership !== null && f.team !== undefined && can({ kind: "user", userId }, "page.read", f)) {
      readerIds.push(userId);
    }
  }
  const allowed = new Set(readerIds);
  const spans = opts.body.spans.map((span) =>
    span.type === "mention" && !allowed.has(span.userId) ? ({ type: "text", text: "@unknown" } as const) : span,
  );
  return { body: { v: 1, spans }, readerIds };
}

async function insertAndEmitMentions(
  deps: CommentsServiceDeps,
  tx: WriteTx,
  opts: { ctx: ServiceCtx; pageId: PageId; commentId: CommentId; userIds: readonly UserId[] },
): Promise<void> {
  if (opts.userIds.length === 0) return;
  const actor = userActor(opts.ctx);
  const sourceKey = `comment:${opts.commentId}`;
  const mentionIds = await insertMentions(
    tx,
    opts.userIds.map((userId) => ({
      id: MentionId.parse(deps.newId()),
      workspaceId: opts.ctx.workspaceId,
      pageId: opts.pageId,
      userId,
      createdBy: actor.userId,
      sourceKey,
      commentId: opts.commentId,
      createdAt: opts.ctx.now,
    })),
  );
  await deps.mentionHooks.emit(tx, { workspaceId: opts.ctx.workspaceId, mentionIds });
}

async function resolveAuthorNames(
  deps: CommentsServiceDeps,
  dbConn: { orm: NodePgDatabase },
  authorIds: readonly UserId[],
): Promise<Map<UserId, string>> {
  const unique = [...new Set(authorIds)];
  if (unique.length === 0) return new Map();
  const users = await deps.getUsersByIds(dbConn, unique);
  return new Map(users.map((u) => [u.id, u.name]));
}

async function hydrateThreadsWith(
  deps: CommentsServiceDeps,
  dbConn: { orm: NodePgDatabase },
  threads: readonly Thread[],
): Promise<Thread[]> {
  const names = await resolveAuthorNames(
    deps,
    dbConn,
    threads.flatMap((t) => t.comments.map((c) => c.author.id)),
  );
  return threads.map((t) => ({
    ...t,
    comments: t.comments.map((c) => ({ ...c, author: { ...c.author, name: names.get(c.author.id) ?? null } })),
  }));
}

async function hydrateThreadWith(
  deps: CommentsServiceDeps,
  dbConn: { orm: NodePgDatabase },
  thread: Thread,
): Promise<Thread> {
  const [hydrated] = await hydrateThreadsWith(deps, dbConn, [thread]);
  if (hydrated === undefined) throw new Error("hydrateThread: missing thread");
  return hydrated;
}

async function hydrateCommentWith(
  deps: CommentsServiceDeps,
  dbConn: { orm: NodePgDatabase },
  comment: Comment,
): Promise<Comment> {
  const names = await resolveAuthorNames(deps, dbConn, [comment.author.id]);
  return { ...comment, author: { ...comment.author, name: names.get(comment.author.id) ?? null } };
}

async function loadPageAccess(
  deps: CommentsServiceDeps,
  ctx: ServiceCtx,
  pageId: PageId,
): Promise<{ facts: AccessFacts; trashed: boolean; locked: boolean }> {
  const actor = userActor(ctx);
  const page = await deps.pages.getFacts(pageId);
  if (page === null || page.workspaceId !== ctx.workspaceId) throw new AppError("NOT_FOUND");
  const facts = await deps.workspaces.accessFacts({ userId: actor.userId, workspaceId: ctx.workspaceId }, page.teamId);
  if (facts.membership === null || facts.team === undefined) throw new AppError("NOT_FOUND");
  if (!can({ kind: "user", userId: actor.userId }, "page.read", facts)) throw new AppError("NOT_FOUND");
  return { facts, trashed: page.trashedAt !== null, locked: page.locked };
}

export function createCommentSupport(deps: CommentsServiceDeps) {
  const read = (ctx: ServiceCtx): ScopedRead => scopedRead(deps.db.orm, ctx.workspaceId);

  // Any trashed state is readable: the trashed view shows its discussions read-only.
  const readPageFacts = async (ctx: ServiceCtx, pageId: PageId): Promise<AccessFacts> =>
    (await loadPageAccess(deps, ctx, pageId)).facts;

  /** For writes: readable first (else NOT_FOUND), then live (else PAGE_TRASHED) and not locked */
  const pageFacts = async (ctx: ServiceCtx, pageId: PageId): Promise<AccessFacts> => {
    const { facts, trashed, locked } = await loadPageAccess(deps, ctx, pageId);
    if (trashed) throw new AppError("PAGE_TRASHED");
    if (locked) throw pageLocked();
    return facts;
  };

  /** The in-transaction re-check, on the transaction's connection. */
  const assertPageLive = async (tx: WriteTx, ctx: ServiceCtx, pageId: PageId): Promise<void> => {
    const page = await createPagesPort({ orm: tx.orm }).getFacts(pageId);
    if (page === null || page.workspaceId !== ctx.workspaceId) throw new AppError("NOT_FOUND");
    if (page.trashedAt !== null) throw new AppError("PAGE_TRASHED");
    // A comment quotes the text it is on
    await holdUnlocked(scoped(tx, ctx.workspaceId), [pageId]);
  };

  const threadFacts = async (ctx: ServiceCtx, threadId: ThreadId, expectedPageId?: PageId): Promise<AccessFacts> => {
    const thread = await getThreadScoped(deps.db, ctx.workspaceId, threadId);
    if (thread === null) throw new AppError("NOT_FOUND");
    if (expectedPageId !== undefined && thread.pageId !== expectedPageId) throw new AppError("NOT_FOUND");
    return pageFacts(ctx, thread.pageId);
  };

  const commentFacts = async (ctx: ServiceCtx, commentId: CommentId): Promise<AccessFacts> => {
    const loaded = await getCommentScoped(deps.db, ctx.workspaceId, commentId);
    if (loaded === null) throw new AppError("NOT_FOUND");
    return pageFacts(ctx, loaded.pageId);
  };

  return {
    deps,
    read,
    readPageFacts,
    pageFacts,
    assertPageLive,
    threadFacts,
    commentFacts,
    hydrateThreads: (dbConn: { orm: NodePgDatabase }, threads: readonly Thread[]) => hydrateThreadsWith(deps, dbConn, threads),
    hydrateThread: (dbConn: { orm: NodePgDatabase }, thread: Thread) => hydrateThreadWith(deps, dbConn, thread),
    hydrateComment: (dbConn: { orm: NodePgDatabase }, comment: Comment) => hydrateCommentWith(deps, dbConn, comment),
    sanitizeMentions: (ctx: ServiceCtx, teamId: TeamId, body: CommentBody) => sanitizeMentions(deps, ctx, { teamId, body }),
    insertAndEmitMentions: (tx: WriteTx, ctx: ServiceCtx, opts: { pageId: PageId; commentId: CommentId; userIds: readonly UserId[] }) =>
      insertAndEmitMentions(deps, tx, { ctx, ...opts }),
    writeComment: <R>(
      ctx: ServiceCtx,
      facts: { teamId: TeamId },
      spec: {
        intent: WriteIntent;
        run: (tx: WriteTx, s: Scoped, teamId: TeamId) => Promise<{ result: R; activity: ActivityInput }>;
        replay: (tx: WriteTx, s: Scoped, prior: ActivityRow) => Promise<R>;
      },
    ): Promise<R> =>
      withWrite(deps.write, ctx, {
        intent: spec.intent,
        run: (tx, s) => spec.run(tx, s, facts.teamId),
        replay: spec.replay,
      }),
  };
}

export type CommentSupport = ReturnType<typeof createCommentSupport>;
