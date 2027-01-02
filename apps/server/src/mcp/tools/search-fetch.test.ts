import { FetchOutput, OptionId, SearchOutput, UNTRUSTED_NOTICE } from "@tn/core/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { seedPageDoc } from "../../../test/harness/content.ts";
import { closeTestDb } from "../../../test/harness/db.ts";
import { createMcpTestEnv } from "../../../test/harness/mcp.ts";
import { AppError } from "../../errors.ts";
import { newId } from "../../ids.ts";
import { toStoredProps } from "../refs.ts";
import { fetch } from "./fetch.ts";
import { search } from "./search.ts";
import { updatePageTool } from "./update-page.ts";

afterAll(async () => {
  await closeTestDb();
});

describe("mcp tools: search & fetch", () => {
  it("search finds a seeded page by body word and parses with SearchOutput", async () => {
    const t = await createMcpTestEnv();
    try {
      const ctx = await t.env.ctxFor(t.workspace.id);
      const { id: pageId } = await t.env.services.createPage(ctx, {
        parent: { type: "team", teamId: t.teamId },
        title: "Architecture Notes",
      });
      await seedPageDoc(t.db.orm, { pageId, bodyText: "Contains zephyr-token-42 inside body text." });

      const raw = await search.run(t.env, { query: "zephyr", limit: 10 });
      const parsed = SearchOutput.parse(raw);

      expect(parsed.notice).toBe(UNTRUSTED_NOTICE);
      const hit = parsed.results.find((r) => r.id === pageId);
      expect(hit).toEqual({
        id: pageId,
        type: "page",
        title: "Architecture Notes",
        snippet: expect.stringContaining("zephyr"),
        url: `${t.env.appUrl}/u/0/w/${t.workspace.slug}/p/${pageId}`,
      });
    } finally {
      await t.close();
    }
  });

  it("fetch returns page, row with named properties, database schema, and view", async () => {
    const t = await createMcpTestEnv();
    try {
      const ctx = await t.env.ctxFor(t.workspace.id);

      const { id: plainPageId } = await t.env.services.createPage(ctx, {
        parent: { type: "team", teamId: t.teamId },
        title: "Plain Page",
      });
      await t.env.services.writeMarkdown(ctx, plainPageId, "Hello **world**", { mode: "replace" });

      const pageOut = FetchOutput.parse(await fetch.run(t.env, { id: plainPageId }));
      expect(pageOut).toEqual({
        id: plainPageId,
        type: "page",
        title: "Plain Page",
        url: `${t.env.appUrl}/u/0/w/${t.workspace.slug}/p/${plainPageId}`,
        workspace_id: t.workspace.id,
        team: { id: t.teamId, name: "General", kind: "team" },
        markdown: expect.stringContaining("Hello"),
        notice: UNTRUSTED_NOTICE,
      });

      const doneId = OptionId.parse(newId());
      const { collectionId, pageId: dbPageId } = await t.env.services.createDatabase(ctx, {
        parent: { type: "team", teamId: t.teamId },
        title: "Tasks",
        inline: false,
        properties: [{ name: "Status", type: "select", config: { options: [{ id: doneId, name: "Done", color: "green" }] } }],
      });
      await t.env.services.writeMarkdown(ctx, dbPageId, "Database intro", { mode: "replace" });

      const col = await t.env.services.collection(ctx, collectionId);
      const defs = col.properties.map((p) => p.def);
      const storedProps = toStoredProps(defs, { Status: "Done" });
      const { id: rowId } = await t.env.services.createPage(ctx, {
        parent: { type: "collection", collectionId },
        title: "Ship the release",
        properties: storedProps,
      });
      await t.env.services.writeMarkdown(ctx, rowId, "Row body details", { mode: "replace" });

      const rowOut = FetchOutput.parse(await fetch.run(t.env, { id: rowId }));
      expect(rowOut).toMatchObject({
        id: rowId,
        type: "row",
        title: "Ship the release",
        url: `${t.env.appUrl}/u/0/w/${t.workspace.slug}/p/${rowId}`,
        workspace_id: t.workspace.id,
        properties: { Status: "Done" },
        notice: UNTRUSTED_NOTICE,
      });
      expect(rowOut.markdown).toContain("Row body details");

      const dbOut = FetchOutput.parse(await fetch.run(t.env, { id: collectionId }));
      expect(dbOut).toMatchObject({
        id: collectionId,
        type: "database",
        title: "Tasks",
        url: `${t.env.appUrl}/u/0/w/${t.workspace.slug}/p/${dbPageId}`,
        workspace_id: t.workspace.id,
        notice: UNTRUSTED_NOTICE,
      });
      expect(dbOut.markdown).toContain("Database intro");
      expect(dbOut.schema?.find((s) => s.name === "Status")).toEqual({
        id: expect.any(String),
        name: "Status",
        type: "select",
        options: [{ id: doneId, name: "Done", color: "green" }],
      });
      expect(dbOut.views?.length).toBeGreaterThanOrEqual(1);

      const firstView = col.views[0];
      if (firstView === undefined) throw new Error("expected default view");
      const viewOut = FetchOutput.parse(await fetch.run(t.env, { id: firstView.id }));
      expect(viewOut).toMatchObject({
        id: firstView.id,
        type: "view",
        title: firstView.name,
        url: `${t.env.appUrl}/u/0/w/${t.workspace.slug}/p/${dbPageId}`,
        workspace_id: t.workspace.id,
        notice: UNTRUSTED_NOTICE,
      });
      expect(viewOut.schema?.some((s) => s.name === "Status")).toBe(true);
      expect(viewOut.views?.some((v) => v.id === firstView.id)).toBe(true);
    } finally {
      await t.close();
    }
  });

  it("fetch marks a trashed page, row, database and view as in Trash", async () => {
    const t = await createMcpTestEnv();
    try {
      const ctx = await t.env.ctxFor(t.workspace.id);
      const parent = { type: "team", teamId: t.teamId } as const;
      const { id: pageId } = await t.env.services.createPage(ctx, { parent, title: "Old Page" });
      const { collectionId, pageId: dbPageId } = await t.env.services.createDatabase(ctx, {
        parent,
        title: "Old Tasks",
        inline: false,
        properties: [],
      });
      const { id: rowId } = await t.env.services.createPage(ctx, {
        parent: { type: "collection", collectionId },
        title: "Old Row",
      });
      const viewId = (await t.env.services.collection(ctx, collectionId)).views[0]?.id;
      if (viewId === undefined) throw new Error("expected default view");
      const trashed = { in_trash: true, trash_notice: "This page is in Trash.", notice: UNTRUSTED_NOTICE };
      const read = async (id: string) => FetchOutput.parse(await fetch.run(t.env, { id }));

      await t.env.services.trashPage(ctx, rowId);
      expect(await read(rowId)).toMatchObject({ ...trashed, type: "row", title: "Old Row" });
      expect(await read(collectionId)).not.toHaveProperty("in_trash");

      await t.env.services.trashPage(ctx, pageId);
      expect(await read(pageId)).toMatchObject({ ...trashed, type: "page", title: "Old Page" });

      await t.env.services.trashPage(ctx, dbPageId);
      expect(await read(collectionId)).toMatchObject({ ...trashed, type: "database", title: "Old Tasks" });
      expect(await read(viewId)).toMatchObject({ ...trashed, type: "view", title: "Old Tasks" });
      expect(await read(rowId)).toMatchObject({ ...trashed, type: "row" });
    } finally {
      await t.close();
    }
  });

  it("fetch says that a page is locked, and update_page refuses new content before it touches the title", async () => {
    const t = await createMcpTestEnv();
    try {
      const ctx = await t.env.ctxFor(t.workspace.id);
      const { id } = await t.env.services.createPage(ctx, { parent: { type: "team", teamId: t.teamId }, title: "Diary" });
      await t.db.pool.query("DELETE FROM page_docs WHERE page_id = $1", [id]);
      await t.db.pool.query("UPDATE pages SET locked = true WHERE id = $1", [id]);

      const out = FetchOutput.parse(await fetch.run(t.env, { id }));
      expect(out).toMatchObject({ title: "Diary", locked: true, lock_notice: expect.stringContaining("password") });
      expect(out.markdown).toBeUndefined();

      const update = updatePageTool.run(t.env, { page_id: id, title: "Renamed", content: { markdown: "text", mode: "append" } });
      await expect(update).rejects.toMatchObject({ code: "PAGE_LOCKED" });
      expect((await t.env.services.page(ctx, id)).title).toBe("Diary");
      await expect(t.env.services.writeMarkdown(ctx, id, "text", { mode: "append" })).rejects.toMatchObject({ code: "PAGE_LOCKED" });
    } finally {
      await t.close();
    }
  });

  it("fetch rejects an unknown id with NOT_FOUND", async () => {
    const t = await createMcpTestEnv();
    try {
      await expect(fetch.run(t.env, { id: newId() })).rejects.toMatchObject({
        code: "NOT_FOUND",
      } satisfies Partial<AppError>);
    } finally {
      await t.close();
    }
  });
});
