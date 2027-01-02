import { PAGE_LOCK_BODY_MAX_CHARS } from "@tn/core/contracts";
import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { requireActor } from "../../../http/request-ctx.ts";
import type { WorkspaceAccess } from "../../workspaces/index.ts";
import { pageLockRouteSchemas as schemas } from "./route-schemas.ts";
import type { PageLockService } from "./service.ts";

export type PageLocksRoutesOptions = { locks: PageLockService; access: WorkspaceAccess };

const BASE = "/api/v1/workspaces/:workspaceId/pages/:pageId/lock";
/** The largest body as base64, with room for the JSON around it */
const bodyLimit = PAGE_LOCK_BODY_MAX_CHARS + 16 * 1024;

export const pageLocksRoutes: FastifyPluginAsync<PageLocksRoutesOptions> = async (app, { locks, access }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const scope = (req: Parameters<typeof requireActor>[0], workspaceId: Parameters<typeof access.scopeCtx>[1]) =>
    access.scopeCtx(requireActor(req), workspaceId);

  typed.get(BASE, { schema: schemas.getPageLock }, async (req) =>
    locks.get(await scope(req, req.params.workspaceId), { pageId: req.params.pageId }),
  );

  typed.get(`${BASE}/source`, { schema: schemas.getPageLockSource }, async (req) =>
    locks.source(await scope(req, req.params.workspaceId), { pageId: req.params.pageId }),
  );

  typed.post(BASE, { schema: schemas.lockPage, bodyLimit }, async (req) =>
    locks.lock(await scope(req, req.params.workspaceId), { ...req.body, pageId: req.params.pageId }),
  );

  typed.put(`${BASE}/body`, { schema: schemas.saveLockedBody, bodyLimit }, async (req) =>
    locks.saveBody(await scope(req, req.params.workspaceId), { ...req.body, pageId: req.params.pageId }),
  );

  typed.put(`${BASE}/key`, { schema: schemas.changePageLockKey }, async (req) =>
    locks.changeKey(await scope(req, req.params.workspaceId), { ...req.body, pageId: req.params.pageId }),
  );

  typed.post(`${BASE}/remove`, { schema: schemas.removePageLock, bodyLimit }, async (req) =>
    locks.remove(await scope(req, req.params.workspaceId), { ...req.body, pageId: req.params.pageId }),
  );
};
