import {
  CommentsPurgeOrphansV1,
  NotificationsPurgeOrphansV1,
  PageId,
  UserId,
  type TeamId,
  type WorkspaceId,
} from "@tn/core/contracts";
import { can } from "@tn/core/domain";
import { and, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Db } from "../db/client.ts";
import type { WriteDeps } from "../db/withWrite.ts";
import type { Env } from "../env.ts";
import { newId, systemClock } from "../ids.ts";
import type { Auth } from "../infra/auth/port.ts";
import type { Bus } from "../infra/bus/port.ts";
import type { Jobs } from "../infra/jobs/port.ts";
import type { Mailer } from "../infra/mail/port.ts";
import type { Push } from "../infra/push/port.ts";
import {
  commentsBlocksMovedJob,
  commentsPlugin,
  commentsPurgeOrphansJob,
  createBodyMentionsHandler,
  createCommentsService,
  createMentionHooks,
  eraseThreads,
  hasComments,
  getCommentForNotification,
  getMentionsForNotification,
  listPageParticipants,
  listThreadParticipants,
  mentionablePlugin,
} from "../modules/comments/index.ts";
import {
  createPagesPort,
  getBlockExcerpts,
  getPropertySchemas,
  recentEditors,
  type FlushedDocReader,
} from "../modules/content/index.ts";
import { pages } from "../modules/content/tables.ts";
import { getUsersByIds } from "../modules/identity/index.ts";
import {
  createAfterActivityHandler,
  createEffectiveWatchers,
  createInboxService,
  createMentionsCreatedHandler,
  createNotificationPrefsService,
  createPushSubscriptionsService,
  createRecipientAccess,
  createSessionRevokedHandler,
  createWatchesService,
  deleteTeamNotices,
  inboxPlugin,
  notificationsPurgeOrphansJob,
  prefsPlugin,
  pushSubscriptionsPlugin,
  registerDeliveryJobs,
  registerFanoutJobs,
  watchesPlugin,
  type DeliveryDeps,
  type FanoutDeps,
} from "../modules/notifications/index.ts";
import {
  getInvitationInviter,
  getJoinRequestSince,
  getTeamMemberSince,
  getTeamName,
  getWorkspaceRow,
  listMemberIds,
  listPendingJoinRequests,
  listTeamApproverIds,
  type WorkspaceAccess,
  type WorkspaceHooks,
  createWorkspaceAccess,
} from "../modules/workspaces/index.ts";

export type NotificationsInput = {
  app: FastifyInstance;
  env: Env;
  db: Db;
  auth: Auth;
  jobs: Jobs;
  bus: Bus;
  mailer: Mailer;
  push: Push;
  write: WriteDeps;
  access: WorkspaceAccess;
  /** Teamspace deletion cleanup (the team's notices). */
  workspaceHooks: Pick<WorkspaceHooks, "onTeamDeleting">;
  /** Lazy in `app.ts`: the collaboration server is composed after this. */
  docs: Pick<FlushedDocReader, "readYDocFlushed">;
};

const now = (): Date => systemClock.now();

type Orm = Pick<Db, "orm">;

async function pageCreator(db: Orm, opts: { workspaceId: WorkspaceId; pageId: PageId }): Promise<UserId | null> {
  const [row] = await db.orm
    .select({ createdBy: pages.createdBy })
    .from(pages)
    .where(and(eq(pages.workspaceId, opts.workspaceId), eq(pages.id, opts.pageId)))
    .limit(1);
  return row === undefined ? null : UserId.parse(row.createdBy);
}

async function pagesMeta(db: Orm, opts: { workspaceId: WorkspaceId; pageIds: readonly PageId[] }) {
  if (opts.pageIds.length === 0) return new Map<PageId, { title: string; collectionId: string | null }>();
  const rows = await db.orm
    .select({ id: pages.id, title: pages.title, collectionId: pages.collectionId })
    .from(pages)
    .where(and(eq(pages.workspaceId, opts.workspaceId), inArray(pages.id, [...opts.pageIds])));
  return new Map(rows.map((r) => [PageId.parse(r.id), { title: r.title, collectionId: r.collectionId }]));
}

function teamForNotification(access: WorkspaceAccess) {
  return async (db: Orm, opts: { workspaceId: WorkspaceId; teamId: TeamId; userId: UserId }) => {
    const name = await getTeamName(db, opts);
    if (name === null) return null;
    const facts = await access.accessFacts({ userId: opts.userId, workspaceId: opts.workspaceId }, opts.teamId);
    if (facts.membership === null) return null;
    const canManage = can({ kind: "user", userId: opts.userId }, "team.manage", facts);
    return {
      name,
      canManage,
      memberSince: await getTeamMemberSince(db, opts),
      pendingRequests: canManage ? await listPendingJoinRequests(db, opts) : [],
    };
  };
}

type Services = ReturnType<typeof buildServices>;

/** What the inbox and delivery need to resolve a stored notification into text. */
function renderDeps(
  access: WorkspaceAccess,
  recipientAccess: ReturnType<typeof createRecipientAccess>,
  users: (db: Orm, ids: readonly UserId[]) => ReturnType<typeof getUsersByIds>,
) {
  return {
    recipientAccess,
    getWorkspaceRow,
    listMemberIds,
    getUsersByIds: users,
    getPagesMeta: pagesMeta,
    getCommentForNotification,
    getPropertySchemas,
    getBlockExcerpts,
    getTeamForNotification: teamForNotification(access),
  };
}

function buildServices(input: NotificationsInput, mentionHooks: ReturnType<typeof createMentionHooks>) {
  const { app, env, db, auth, jobs, bus, mailer, push, write, access } = input;
  const log = {
    info: (obj: Record<string, unknown>, msg?: string) => app.log.info(obj, msg),
    warn: (obj: Record<string, unknown>, msg?: string) => app.log.warn(obj, msg),
  };
  const pagesPort = createPagesPort(db);
  const users = (d: Orm, ids: readonly UserId[]) => getUsersByIds({ ...db, orm: d.orm }, [...ids]);
  const comments = createCommentsService({
    write,
    db,
    pages: pagesPort,
    docs: input.docs,
    workspaces: access,
    getUsersByIds: users,
    mentionHooks,
    now,
    newId,
  });
  const recipientAccess = createRecipientAccess({
    pages: pagesPort,
    workspaces: access,
    on: (on) => ({ pages: createPagesPort(on), workspaces: createWorkspaceAccess(on) }),
  });
  const effectiveWatchers = createEffectiveWatchers({ getPageCreator: pageCreator, recentEditors, recipientAccess });
  const render = renderDeps(access, recipientAccess, users);
  const fanout: FanoutDeps = {
    db,
    jobs,
    bus,
    recipientAccess,
    effectiveWatchers,
    getCommentForNotification,
    listThreadParticipants,
    listPageParticipants,
    getPropertySchemas,
    inboxRender: render,
    getMentionsForNotification,
    listTeamApprovers: listTeamApproverIds,
    getJoinRequestSince,
    getInvitationInviter,
    newId,
    now,
    log,
  };
  const delivery: DeliveryDeps = { ...render, db, push, auth, mailer, appUrl: env.appUrl, now, log };
  return {
    pagesPort,
    users,
    comments,
    fanout,
    delivery,
    prefs: createNotificationPrefsService({ pool: db.pool, orm: db.orm }),
    watches: createWatchesService({ pool: db.pool, orm: db.orm, pages: pagesPort, workspaces: access, effectiveWatchers }),
    inbox: createInboxService({ ...render, pool: db.pool, orm: db.orm, bus }),
    pushSubscriptions: createPushSubscriptionsService({ pool: db.pool, orm: db.orm, push, newId }),
  };
}

function mountRoutes(input: NotificationsInput, s: Services): () => Promise<void> {
  const { app, db, access } = input;
  return async () => {
    await app.register(commentsPlugin, { service: s.comments, access, pages: s.pagesPort, db });
    await app.register(mentionablePlugin, { db, pages: s.pagesPort, workspaces: access, listMemberIds, getUsersByIds: s.users });
    await app.register(inboxPlugin, { service: s.inbox, access, db });
    await app.register(prefsPlugin, { service: s.prefs, access });
    await app.register(watchesPlugin, { service: s.watches, access, pages: s.pagesPort });
    await app.register(pushSubscriptionsPlugin, { service: s.pushSubscriptions });
  };
}

/** Registers the fan-out, delivery and purge jobs, then their schedules (the queue must exist before it is scheduled). */
function registerJobs(input: NotificationsInput, s: Services): () => Promise<void> {
  const { db, jobs } = input;
  return async () => {
    await registerFanoutJobs(jobs, s.fanout);
    await registerDeliveryJobs(jobs, s.delivery);
    const comment = commentsPurgeOrphansJob({ pool: db.pool, orm: db.orm, pages: s.pagesPort, now });
    await jobs.register({ name: "comments-purge-orphans", schema: CommentsPurgeOrphansV1, handler: comment });
    await jobs.register(commentsBlocksMovedJob({ pool: db.pool, pages: s.pagesPort, docs: input.docs, now, newId }));
    const inboxPurge = notificationsPurgeOrphansJob({ db, pages: s.pagesPort });
    await jobs.register({ name: "notifications-purge-orphans", schema: NotificationsPurgeOrphansV1, handler: inboxPurge });
    await jobs.schedule("comments-purge-orphans", "0 4 * * *", { v: 1 });
    await jobs.schedule("notifications-purge-orphans", "15 4 * * *", { v: 1 });
  };
}

/** Comments, mentions, inbox, prefs, watches, push subscriptions and their jobs: built once, hooks wired here. */
export function composeNotifications(input: NotificationsInput) {
  const { db, auth, jobs, write } = input;
  const mentionHooks = createMentionHooks();
  const s = buildServices(input, mentionHooks);
  write.afterActivity.push(createAfterActivityHandler({ jobs }));
  mentionHooks.onMentionsCreated(createMentionsCreatedHandler({ jobs }));
  auth.onSessionRevoked(createSessionRevokedHandler({ orm: db.orm }));
  input.workspaceHooks.onTeamDeleting(deleteTeamNotices());
  return {
    /** The same instance the routes use, for the MCP comment tools. */
    comments: s.comments,
    /** Runs inside the derive transaction; the content composition subscribes it to `onBodyDerived`. */
    lockComments: { hasComments, eraseThreads },
    bodyMentions: createBodyMentionsHandler({ recentEditors, mentionHooks, now, newId }),
    registerRoutes: mountRoutes(input, s),
    registerJobs: registerJobs(input, s),
  };
}
