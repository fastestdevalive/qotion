import { FetchError, type Fetch } from "../../../infra/fetch/port.ts";
import type { TeamId, UserId, WorkspaceId } from "@tn/core/contracts";
import type { Db } from "../../../db/client.ts";
import type { ServiceCtx } from "../../../db/ctx.ts";
import type { WriteDeps } from "../../../db/withWrite.ts";
import { newId } from "../../../ids.ts";
import type { Bus } from "../../../infra/bus/port.ts";
import type { Jobs } from "../../../infra/jobs/port.ts";
import {
  createCollab,
  createCollectionService,
  createDocWriter,
  createExternalRefsPort,
  createPageService,
  createPagesHooks,
  createPagesPort,
  createPropertyService,
  createRowService,
  createViewService,
  type CollectionService,
  type DocWriter,
  type ExternalRefsPort,
  type PageService,
  type PagesPort,
  type PropertyService,
  type RowService,
  type ViewService,
} from "../../content/index.ts";
import { createFileIngest } from "../../files/index.ts";
import { createWorkspaceAccess } from "../../workspaces/index.ts";
import { seedMember, seedWorkspace, userCtx } from "../../workspaces/test-helpers.ts";
import { createFakeAuth } from "../../../../test/harness/fake-auth.ts";
import { createMemoryBlobStore, type MemoryBlobStore } from "../../../../test/harness/blob.ts";
import { FIXED_NOW } from "../../../../test/harness/clock.ts";
import { getTestDb } from "../../../../test/harness/db.ts";
import { createImportService } from "../service.ts";
import type { ImportService } from "../types.ts";
import type { ImportServiceDeps } from "../upsert/types.ts";

const noopBus: Bus = {
  publish: () => undefined,
  subscribe: () => () => undefined,
  close: async () => undefined,
};

function memoryJobs(): Jobs {
  return {
    enqueue: async () => undefined,
    register: async () => undefined,
    schedule: async () => undefined,
    start: async () => undefined,
    stop: async () => undefined,
  };
}

const failingFetch: Fetch = {
  request: async () => {
    throw new FetchError("FETCH_FAILED", "no network in importer tests");
  },
};

export type ImportHarness = {
  db: Db;
  workspaceId: WorkspaceId;
  teamId: TeamId;
  ownerId: UserId;
  memberId: UserId;
  ctx: ServiceCtx;
  importer: ImportService;
  collections: CollectionService;
  properties: PropertyService;
  views: ViewService;
  rows: RowService;
  docs: DocWriter;
  pages: PageService;
  pagesPort: PagesPort;
  externalRefs: ExternalRefsPort;
  blob: MemoryBlobStore;
  fetch: Fetch;
  makeImporter(overrides?: Partial<ImportServiceDeps>): ImportService;
  close(): Promise<void>;
};

/** Real content services, external refs, file ingest and a headless collab writer over the test database. */
export async function startImportHarness(opts: { fetch?: Fetch } = {}): Promise<ImportHarness> {
  const db = getTestDb();
  const ws = await seedWorkspace(db);
  const member = await seedMember(db, { workspaceId: ws.workspaceId });
  const jobs = memoryJobs();
  const write: WriteDeps = { pool: db.pool, jobs, bus: noopBus, newId, afterActivity: [] };
  const access = createWorkspaceAccess({ orm: db.orm });
  const pagesPort = createPagesPort(db);
  const pagesHooks = createPagesHooks({ reportError: () => undefined });
  const now = (): Date => FIXED_NOW;
  const collab = createCollab(
    { db, auth: createFakeAuth(), access, pagesPort, jobs, env: { realtimeMaxSocketsPerUser: 20 }, now },
    { schedule: () => () => undefined },
  );
  const pages = createPageService({ write, db, access, pagesPort, now, newId, hooks: pagesHooks });
  const collections = createCollectionService({ write, db, access, pagesPort, now, newId, inlineDbUnclaimedSeconds: 60 });
  const properties = createPropertyService({ write, db, access, pagesPort, now, newId });
  const rows = createRowService({ write, db, access, now, newId });
  const views = createViewService({ write, db, access, pagesPort, now, newId });
  const docs = createDocWriter({ write, hocuspocus: collab.hocuspocus, access, pagesPort, now });
  const blob = createMemoryBlobStore();
  const externalRefs = createExternalRefsPort(db);
  const fileIngest = createFileIngest({ db, write, blob, pages: pagesPort, env: { filesMaxBytes: 1_000_000 }, now, newId });
  const fetch = opts.fetch ?? failingFetch;
  const deps: ImportServiceDeps = {
    content: { collections, properties, views, rows, docs, pages },
    pages: pagesPort,
    externalRefs,
    files: { ingest: fileIngest.ingest },
    fetch,
    access,
    now,
    newId,
  };
  const importer = createImportService(deps);
  return {
    db,
    workspaceId: ws.workspaceId,
    teamId: ws.teamId,
    ownerId: ws.userId,
    memberId: member.userId,
    ctx: userCtx({ userId: ws.userId, workspaceId: ws.workspaceId }),
    importer,
    collections,
    properties,
    views,
    rows,
    docs,
    pages,
    pagesPort,
    externalRefs,
    blob,
    fetch,
    makeImporter(overrides = {}) {
      return createImportService({ ...deps, ...overrides });
    },
    close: () => collab.stop(),
  };
}
