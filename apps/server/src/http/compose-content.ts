import fastifyWebsocket from "@fastify/websocket";
import {
  DeriveBlocksPayload,
  FileGcPayload,
  FileThumbnailPayload,
  PurgeTrashPayload,
  RelationPairV1,
  RelationSyncV1,
} from "@tn/core/contracts";
import type { FastifyInstance } from "fastify";
import type { Db } from "../db/client.ts";
import type { WriteDeps } from "../db/withWrite.ts";
import type { Env } from "../env.ts";
import { newId, systemClock } from "../ids.ts";
import { createBlobStore } from "../infra/blob/index.ts";
import type { Auth } from "../infra/auth/port.ts";
import type { Bus } from "../infra/bus/port.ts";
import { forgetJobErrors } from "../infra/jobs/pgboss.ts";
import type { Jobs } from "../infra/jobs/port.ts";
import {
  type BodyDerivedHandler,
  type LockCommentsPort,
  collectionsPlugin,
  createBlockMoveService,
  createCollab,
  createCollectionService,
  createDeriveBlocksHandler,
  createDeriveHooks,
  createDocWriter,
  createFlushedDocReader,
  createExportService,
  createFavoritesService,
  createPagesHooks,
  createPageMarkdown,
  createPageOpSupport,
  createPagesPort,
  createPageService,
  createPageLockService,
  createPageTemplateService,
  createPropertyService,
  createPurgeTrashHandler,
  createRelationPairHandler,
  createTeamDeleteHandler,
  showInTableViews,
  type ReverseCreated,
  createRelationSyncHandler,
  createRowService,
  createViewService,
  deriveEmbedsJob,
  deriveRowSearchJob,
  embedsOnBodyDerived,
  embedsOnPageRestored,
  embedsOnPagesAccessChanged,
  exportRoutes,
  favoritesRoutes,
  MAX_PAYLOAD_BYTES,
  pageLocksRoutes,
  pagesRoutes,
  pageTemplatesRoutes,
  propertiesPlugin,
  rowsPlugin,
  searchPages,
  sweepOrphanInlineJob,
  viewsPlugin,
} from "../modules/content/index.ts";
import {
  createFileGcHandler,
  createFilesService,
  createFileThumbnailHandler,
  filesRoutes,
} from "../modules/files/index.ts";
import { createSearchService, searchRoutes } from "../modules/search/index.ts";
import type { WorkspaceAccess, WorkspaceHooks } from "../modules/workspaces/index.ts";
import { createWsHub } from "./ws.ts";

export type ContentInput = {
  app: FastifyInstance;
  env: Env;
  db: Db;
  auth: Auth;
  jobs: Jobs;
  bus: Bus;
  write: WriteDeps;
  access: WorkspaceAccess;
  workspaceHooks: Pick<WorkspaceHooks, "onAccessChanged" | "onTeamDeleting" | "onTeamDeleted">;
  /** Runs inside the derive transaction after each body derive (comment mentions in the body). */
  onBodyDerived?: BodyDerivedHandler;
  lockComments: LockCommentsPort;
};

const now = (): Date => systemClock.now();

/** Builds every content-side service once (pages, files, search, collab, `/ws`, databases) and wires the hooks between them. */
export function composeContent(input: ContentInput) {
  const { app, env, db, auth, jobs, bus, write, access } = input;
  const pagesPort = createPagesPort(db);
  const pagesHooks = createPagesHooks({ reportError: (err) => app.log.error({ err }, "pages hook failed") });
  const deriveHooks = createDeriveHooks();

  const collab = createCollab({ db, auth, access, pagesPort, jobs, env, now });
  const pages = createPageService({ write, db, access, pagesPort, now, newId, hooks: pagesHooks, flushDocs: collab.flushDocs });
  const pageTemplates = createPageTemplateService({ write, db, access, pagesPort, now, newId, hooks: pagesHooks });
  const favorites = createFavoritesService({ db, access, pagesPort, bus });
  const blob = createBlobStore(env);
  const files = createFilesService({ db, blob, jobs, pages: pagesPort, access, env, now, newId });
  const search = createSearchService({ db, access, searchPages });
  const docWriter = createDocWriter({ write, hocuspocus: collab.hocuspocus, access, pagesPort, now });
  const ws = createWsHub({ db, auth, bus, access, env, now });
  const collections = createCollectionService({
    write, db, access, pagesPort, now, newId,
    inlineDbUnclaimedSeconds: env.inlineDbUnclaimedSeconds, flushDocs: collab.flushDocs, hooks: pagesHooks,
  });
  const properties = createPropertyService({ write, db, access, pagesPort, now, newId });
  const rows = createRowService({ write, db, access, now, newId, flushDocs: collab.flushDocs });
  const views = createViewService({ write, db, access, pagesPort, now, newId });

  deriveHooks.onBodyDerived(embedsOnBodyDerived({ jobs }));
  if (input.onBodyDerived !== undefined) deriveHooks.onBodyDerived(input.onBodyDerived);
  pagesHooks.onPagesAccessChanged(embedsOnPagesAccessChanged({ pool: db.pool }));
  pagesHooks.onPagesAccessChanged((pageIds) => collab.recheckPageConnections(pageIds));
  pagesHooks.onPageRestored(embedsOnPageRestored({ pool: db.pool, docs: docWriter }));
  input.workspaceHooks.onAccessChanged(async ({ userId, workspaceId }) => {
    await ws.closeUserConnections(userId, workspaceId);
    await collab.closeUserConnections(userId, workspaceId);
  });
  input.workspaceHooks.onTeamDeleting(createTeamDeleteHandler());
  input.workspaceHooks.onTeamDeleted((pageIds) => pagesHooks.emitPagesAccessChanged(pageIds));
  auth.onSessionRevoked(async ({ sessionId }) => {
    ws.closeSessionConnections(sessionId);
    await collab.closeSessionConnections(sessionId);
  });
  // Also closes the timers when startup fails before the routes that own the same hooks are registered.
  app.addHook("onClose", async () => {
    await collab.stop();
    ws.stop();
  });

  const pageOps = createPageOpSupport({ write, db, access, pagesPort, now, newId, hooks: pagesHooks });
  const exports = createExportService({ db, access, pages, rows, files, pageFacts: pageOps.pageFacts, flushDocs: collab.flushDocs, appUrl: env.appUrl });
  return {
    /** The same instances the routes use, for the MCP composition (`compose-mcp.ts`). */
    services: {
      pages,
      search,
      collections,
      properties,
      rows,
      views,
      favorites,
      docWriter,
      pageMarkdown: createPageMarkdown({ db, pages }),
      pageFacts: pageOps.pageFacts,
    },
    registerRoutes: mountContent({ app, access, pages, pageLocks: createPageLockService({ write, db, access, pagesPort, now, newId, hooks: pagesHooks, collab, deriveHooks, files, comments: input.lockComments, forgetJobErrors }), pageTemplates, blocks: createBlockMoveService({ write, db, hocuspocus: collab.hocuspocus, access, pagesPort }), favorites, files, exports, search, collab, ws, collections, properties, rows, views }, env),
    registerJobs: contentJobs({ app, env, db, jobs, bus, write, files, pages, deriveHooks, blob, pagesHooks, collections, views }),
    /** Held for the MCP and importer turns; no HTTP route uses it. `flushedDocs` verifies comment anchors. */
    docWriter, flushedDocs: createFlushedDocReader({ db, hocuspocus: collab.hocuspocus }),
  };
}

type Mount = {
  app: FastifyInstance;
  access: WorkspaceAccess;
  pages: ReturnType<typeof createPageService>;
  pageLocks: ReturnType<typeof createPageLockService>;
  pageTemplates: ReturnType<typeof createPageTemplateService>;
  blocks: ReturnType<typeof createBlockMoveService>;
  favorites: ReturnType<typeof createFavoritesService>;
  files: ReturnType<typeof createFilesService>;
  exports: ReturnType<typeof createExportService>;
  search: ReturnType<typeof createSearchService>;
  collab: ReturnType<typeof createCollab>;
  ws: ReturnType<typeof createWsHub>;
  collections: ReturnType<typeof createCollectionService>;
  properties: ReturnType<typeof createPropertyService>;
  rows: ReturnType<typeof createRowService>;
  views: ReturnType<typeof createViewService>;
};

function mountContent(m: Mount, env: Env): () => Promise<void> {
  const { app, access } = m;
  return async () => {
    // One WebSocket server for the whole app; `/ws` and `/collab` both attach to it.
    await app.register(fastifyWebsocket, { options: { maxPayload: MAX_PAYLOAD_BYTES } });
    await app.register(pagesRoutes, { pages: m.pages, access, blocks: m.blocks });
    await app.register(pageLocksRoutes, { locks: m.pageLocks, access });
    await app.register(pageTemplatesRoutes, { pageTemplates: m.pageTemplates, access });
    await app.register(favoritesRoutes, { favorites: m.favorites, access });
    await app.register(filesRoutes, { files: m.files, access, filesMaxBytes: env.filesMaxBytes });
    await app.register(exportRoutes, { exports: m.exports, access });
    await app.register(searchRoutes, { search: m.search, access });
    await app.register(collectionsPlugin, { collections: m.collections, access });
    await app.register(propertiesPlugin, { service: m.properties, access, collections: m.collections, views: m.views });
    await app.register(rowsPlugin, { rows: m.rows, access });
    await app.register(viewsPlugin, { views: m.views, access });
    await app.register(m.collab.collabPlugin);
    await app.register(m.ws.wsPlugin);
  };
}

type JobInput = {
  bus: Bus;
  app: FastifyInstance;
  env: Env;
  db: Db;
  jobs: Jobs;
  write: WriteDeps;
  files: ReturnType<typeof createFilesService>;
  pages: ReturnType<typeof createPageService>;
  deriveHooks: ReturnType<typeof createDeriveHooks>;
  blob: ReturnType<typeof createBlobStore>;
  pagesHooks: ReturnType<typeof createPagesHooks>;
  collections: ReturnType<typeof createCollectionService>;
  views: ReturnType<typeof createViewService>;
};

/** The related database's table views gain the reverse column, written as the user who asked for it. */
function showReverseColumn({ app, collections, views }: JobInput): (created: ReverseCreated) => Promise<void> {
  const onShowError = (err: unknown): void => app.log.warn({ err }, "reverse property not added to views");
  return ({ nextCtx, ...shown }) => showInTableViews({ collections, views, onShowError }, nextCtx, shown);
}

/** Registers every content job, then the two daily schedules (the queue must exist before it is scheduled). */
function contentJobs(j: JobInput): () => Promise<void> {
  const { app, env, db, jobs, write } = j;
  const log = (msg: string, meta: Record<string, unknown>): void => app.log.warn(meta, msg);
  const pagesPort = createPagesPort(db);
  return async () => {
    await jobs.register({
      name: "derive-blocks",
      schema: DeriveBlocksPayload,
      handler: createDeriveBlocksHandler({ db, files: j.files, now, hooks: j.deriveHooks, log, bus: j.bus }),
      burst: true,
    });
    await jobs.register({
      name: "purge-trash",
      schema: PurgeTrashPayload,
      handler: createPurgeTrashHandler({ pool: db.pool, now, hooks: j.pagesHooks }),
    });
    await jobs.register({
      name: "file-thumbnail",
      schema: FileThumbnailPayload,
      handler: createFileThumbnailHandler({
        db,
        blob: j.blob,
        now,
        onFailure: (err, fileId) => app.log.warn({ err, fileId }, "file thumbnail failed"),
      }),
    });
    await jobs.register({
      name: "file-gc",
      schema: FileGcPayload,
      handler: createFileGcHandler({ db, blob: j.blob, pages: pagesPort, now }),
    });
    await jobs.register(deriveRowSearchJob({ db }));
    // Burst: both sides of a link should agree within a moment, and both handlers are idempotent.
    const relations = { write, db, now, newId };
    await jobs.register({ name: "relation-sync", schema: RelationSyncV1, handler: createRelationSyncHandler(relations), burst: true });
    await jobs.register({ name: "relation-pair", schema: RelationPairV1, handler: createRelationPairHandler(relations, showReverseColumn(j)), burst: true });
    await jobs.register(
      deriveEmbedsJob({ pool: db.pool, jobs, pages: j.pages, now, newId, graceSeconds: env.inlineDbGraceSeconds, trashDelaySeconds: env.inlineDbTrashDelaySeconds }),
    );
    await jobs.register(sweepOrphanInlineJob({ pool: db.pool, write, pages: j.pages, now, newId }));
    await jobs.schedule("purge-trash", "0 3 * * *", { v: 1 });
    await jobs.schedule("file-gc", "30 3 * * *", { v: 1 });
  };
}
