import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { PageId, TeamId, WorkspaceId } from "@tn/core/contracts";
import { seedPage, pagesPortForTests } from "../../../../test/harness/content.ts";
import { closeTestDb, getTestDb } from "../../../../test/harness/db.ts";
import { DEFAULT_MIGRATIONS_FOLDER } from "../../../db/migrate.ts";
import { seedWorkspace } from "../../workspaces/test-helpers.ts";
import { pageAccessFacts } from "./access.ts";

const unknownId = (): PageId => PageId.parse(randomUUID());

describe("pages port", () => {
  afterAll(async () => {
    await closeTestDb();
  });

  it("getFacts is null for an unknown id and returns the page's facts otherwise", async () => {
    const db = getTestDb();
    const ws = await seedWorkspace(db);
    const pageId = await seedPage(db.orm, { workspaceId: ws.workspaceId, teamId: ws.teamId, createdBy: ws.userId });
    const port = pagesPortForTests(db);
    expect(await port.getFacts(unknownId())).toBeNull();
    expect(await port.getFacts(pageId)).toEqual({
      pageId,
      workspaceId: ws.workspaceId,
      teamId: ws.teamId,
      parentType: "team",
      parentPageId: null,
      trashedAt: null,
      locked: false,
      version: 1,
    });
  });

  it("getFactsMany omits unknown ids", async () => {
    const db = getTestDb();
    const ws = await seedWorkspace(db);
    const a = await seedPage(db.orm, { workspaceId: ws.workspaceId, teamId: ws.teamId, createdBy: ws.userId });
    const b = await seedPage(db.orm, { workspaceId: ws.workspaceId, teamId: ws.teamId, createdBy: ws.userId, parentPageId: a });
    const found = await pagesPortForTests(db).getFactsMany([a, b, unknownId()]);
    expect([...found.keys()].sort()).toEqual([a, b].sort());
    expect(found.get(b)?.parentType).toBe("page");
    expect(found.get(b)?.parentPageId).toBe(a);
  });

  it("existing returns only ids present in that workspace", async () => {
    const db = getTestDb();
    const one = await seedWorkspace(db);
    const two = await seedWorkspace(db);
    const a = await seedPage(db.orm, { workspaceId: one.workspaceId, teamId: one.teamId, createdBy: one.userId });
    const other = await seedPage(db.orm, { workspaceId: two.workspaceId, teamId: two.teamId, createdBy: two.userId });
    const port = pagesPortForTests(db);
    expect(await port.existing(one.workspaceId, [a, other, unknownId()])).toEqual(new Set([a]));
    expect(await port.existing(one.workspaceId, [])).toEqual(new Set());
  });

  it("a parent_page_id from another workspace violates the FK", async () => {
    const db = getTestDb();
    const one = await seedWorkspace(db);
    const two = await seedWorkspace(db);
    const foreign = await seedPage(db.orm, { workspaceId: two.workspaceId, teamId: two.teamId, createdBy: two.userId });
    await expect(
      seedPage(db.orm, { workspaceId: one.workspaceId, teamId: one.teamId, createdBy: one.userId, parentPageId: foreign }),
    ).rejects.toThrow();
  });

  it("one DELETE of a parent and its child succeeds (NO ACTION is checked at statement end)", async () => {
    const db = getTestDb();
    const ws = await seedWorkspace(db);
    const parent = await seedPage(db.orm, { workspaceId: ws.workspaceId, teamId: ws.teamId, createdBy: ws.userId });
    const child = await seedPage(db.orm, { workspaceId: ws.workspaceId, teamId: ws.teamId, createdBy: ws.userId, parentPageId: parent });
    await db.pool.query(`DELETE FROM pages WHERE id = ANY($1::text[])`, [[parent, child]]);
    expect(await pagesPortForTests(db).existing(ws.workspaceId, [parent, child])).toEqual(new Set());
    // Deleting the parent alone while the child remains is rejected.
    const p2 = await seedPage(db.orm, { workspaceId: ws.workspaceId, teamId: ws.teamId, createdBy: ws.userId });
    await seedPage(db.orm, { workspaceId: ws.workspaceId, teamId: ws.teamId, createdBy: ws.userId, parentPageId: p2 });
    await expect(db.pool.query(`DELETE FROM pages WHERE id = $1`, [p2])).rejects.toThrow();
  });
});

describe("pageAccessFacts", () => {
  it("always sets team from the page row and the viewer's team membership", () => {
    const page = {
      pageId: unknownId(),
      workspaceId: WorkspaceId.parse(randomUUID()),
      teamId: TeamId.parse(randomUUID()),
      parentType: "team" as const,
      parentPageId: null,
      trashedAt: null,
      locked: false,
      version: 1,
    };
    const facts = pageAccessFacts(page, { role: "member" }, { visibility: "private", membership: null });
    expect(facts).toEqual({
      workspaceId: page.workspaceId,
      membership: { role: "member" },
      team: { id: page.teamId, visibility: "private", membership: null },
    });
  });
});

describe("pages migration", () => {
  it("creates every page table through the barrel, with activity.from_team_id", () => {
    const journal = JSON.parse(
      fs.readFileSync(path.join(DEFAULT_MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8"),
    ) as { entries: Array<{ tag: string }> };
    const sqlText = journal.entries
      .map((e) => fs.readFileSync(path.join(DEFAULT_MIGRATIONS_FOLDER, `${e.tag}.sql`), "utf8"))
      .join("\n");
    for (const table of ["pages", "page_docs", "blocks", "files", "file_refs"]) {
      expect(sqlText).toContain(`CREATE TABLE "${table}"`);
    }
    expect(sqlText).toMatch(/CREATE TABLE "activity" \([^;]*"from_team_id" text/);
  });
});
