import { WorkspacePageParams, WorkspaceParams } from "@tn/core/contracts";
import { routeSchema } from "../../../http/route-doc.ts";

const ZIP = { contentType: "application/zip", description: "The ZIP archive" };

const LAYOUT =
  "Pages are `Title.md` with their subpages in `Title/`, databases are `Title.csv` with the rows that have a body in `Title/`, " +
  "and uploaded files are in `files/`; links between them are relative. A page locked with a password is a file that says so. " +
  "At most 20,000 pages, 20,000 files and 2 GiB of files (409 `LIMIT_EXCEEDED`).";

export const exportRouteSchemas = {
  exportWorkspace: routeSchema({
    operationId: "exportWorkspace",
    summary: "Export a workspace as Markdown",
    description: `Streams a ZIP of every page the caller may read, one folder per teamspace; nothing from Trash. ${LAYOUT}`,
    tags: ["workspaces"],
    auth: "session",
    params: WorkspaceParams,
    response: { status: 200, binary: ZIP },
    errors: ["NOT_FOUND", "LIMIT_EXCEEDED"],
  }),
  exportPage: routeSchema({
    operationId: "exportPage",
    summary: "Export a page as Markdown",
    description: `Streams a ZIP of a page and everything under it; nothing from Trash. Needs page.read. ${LAYOUT}`,
    tags: ["pages"],
    auth: "session",
    params: WorkspacePageParams,
    response: { status: 200, binary: ZIP },
    errors: ["NOT_FOUND", "PAGE_TRASHED", "LIMIT_EXCEEDED"],
  }),
};
