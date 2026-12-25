import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DOC_FRAGMENT, DOC_LIMITS, type UserId, type WorkspaceId } from "@tn/core/contracts";
import { FIXED_NOW } from "../../../../../test/harness/clock.ts";
import { seedPageDoc } from "../../../../../test/harness/content.ts";
import { closeTestDb, getTestDb } from "../../../../../test/harness/db.ts";
import { systemCtx, type ServiceCtx } from "../../../../db/ctx.ts";
import { activity } from "../../../../db/tables.ts";
import type { WriteDeps } from "../../../../db/withWrite.ts";
import { AppError } from "../../../../errors.ts";
import { newId } from "../../../../ids.ts";
import type { Bus } from "../../../../infra/bus/port.ts";
import { seedUser } from "../../../identity/test-helpers.ts";
import { createWorkspaceAccess } from "../../../workspaces/index.ts";
import { createPagesPort, type PagesPort } from "../../pages/access.ts";
import { yDocToBlocks } from "../blocks/convert.ts";
import { seedDocState } from "../seed.ts";
import { pageDocs } from "../tables.ts";
import { connectClient, seedWorld, startHarness, type Harness, type World } from "../collab/test-helpers.ts";
import { createDocWriter, type DocWriter, type DocWriterDeps } from "./writer.ts";

let h: Harness;
let world: World;
let writer: DocWriter;
let baseDeps: DocWriterDeps;
let outsiderId: UserId;

function userCtx(userId: UserId, workspaceId: WorkspaceId): ServiceCtx {
  return {
    actor: { kind: "user", userId },
    accountIndex: 0,
    sessionId: "sess-1",
    requestId: newId(),
    clientMutationId: newId(),
    now: FIXED_NOW,
    workspaceId,
  };
}

const noopBus: Bus = {
  publish: () => undefined,
  subscribe: () => () => undefined,
  close: async () => undefined,
};

function waitForDocText(doc: Y.Doc, expected: string): Promise<void> {
  const hasText = () => JSON.stringify(yDocToBlocks(doc)).includes(expected);
  if (hasText()) return Promise.resolve();
  return new Promise((resolve) => {
    const onUpdate = () => {
      if (hasText()) {
        doc.off("update", onUpdate);
        resolve();
      }
    };
    doc.on("update", onUpdate);
  });
}

beforeAll(async () => {
  h = await startHarness();
  world = await seedWorld();
  const db = getTestDb();
  const outsider = await seedUser(db, { email: `outsider-${newId()}@example.test`, name: "Eve Outsider" });
  outsiderId = outsider.id;

  const write: WriteDeps = {
    pool: db.pool,
    jobs: h.jobs,
    bus: noopBus,
    newId,
    afterActivity: [],
  };
  baseDeps = {
    write,
    hocuspocus: h.collab.hocuspocus,
    access: createWorkspaceAccess({ orm: db.orm }),
    pagesPort: createPagesPort(db),
    now: () => FIXED_NOW,
  };
  writer = createDocWriter(baseDeps);
});

afterAll(async () => {
  await h.close();
  await closeTestDb();
});

describe("createDocWriter", () => {
  it("two racing database block restores write the body, and its activity row, once", async () => {
    const at = { pageId: world.pageId, databaseId: newId(), viewId: newId(), afterBlockId: undefined, parentBlockId: null };
    const rows = () =>
      getTestDb().orm.select().from(activity).where(and(eq(activity.targetId, world.pageId), eq(activity.verb, "page.body_written")));
    const before = (await rows()).length;
    const restore = () => writer.placeDatabaseBlock(userCtx(world.owner.id, world.workspaceId), at);

    await Promise.all([restore(), restore()]);

    expect((await rows()).length).toBe(before + 1);
  });

  it("applyMarkdown(append) delivers the paragraph to a connected client without reload", async () => {
    const cookie = h.signIn(world.owner);
    const client = connectClient(h, { cookie, user: world.owner, pageId: world.pageId });
    await client.synced;

    const firstReady = waitForDocText(client.doc, "Initial line");
    await writer.applyMarkdown(userCtx(world.owner.id, world.workspaceId), {
      pageId: world.pageId,
      markdown: "Initial line",
      mode: "replace",
    });
    await firstReady;

    const appendedReady = waitForDocText(client.doc, "Appended paragraph");
    await writer.applyMarkdown(userCtx(world.owner.id, world.workspaceId), {
      pageId: world.pageId,
      markdown: "Appended paragraph",
      mode: "append",
    });
    await appendedReady;

    const serialized = JSON.stringify(yDocToBlocks(client.doc));
    expect(serialized).toContain("Initial line");
    expect(serialized).toContain("Appended paragraph");

    const rows = await getTestDb()
      .orm.select({ verb: activity.verb, event: activity.event })
      .from(activity)
      .where(eq(activity.targetId, world.pageId));
    expect(rows.some((r) => r.verb === "page.body_written" && r.event === null)).toBe(true);
  });

  it("applyMarkdown(append) on an untouched seeded page gives only the appended blocks", async () => {
    const fresh = await seedWorld();
    await getTestDb()
      .orm.update(pageDocs)
      .set({ ydoc: seedDocState() })
      .where(eq(pageDocs.pageId, fresh.pageId));
    const client = connectClient(h, { cookie: h.signIn(fresh.owner), user: fresh.owner, pageId: fresh.pageId });
    await client.synced;

    const ready = waitForDocText(client.doc, "Only line");
    await writer.applyMarkdown(userCtx(fresh.owner.id, fresh.workspaceId), {
      pageId: fresh.pageId,
      markdown: "Only line",
      mode: "append",
    });
    await ready;

    const blocks = yDocToBlocks(client.doc);
    expect(blocks).toHaveLength(1);
    expect(JSON.stringify(blocks)).toContain("Only line");
    client.destroy();
  });

  it("applyMarkdown(replace) strips hostile javascript: links", async () => {
    const cookie = h.signIn(world.owner);
    const client = connectClient(h, { cookie, user: world.owner, pageId: world.pageId });
    await client.synced;

    const ready = waitForDocText(client.doc, "SafeLabel");
    await writer.applyMarkdown(userCtx(world.owner.id, world.workspaceId), {
      pageId: world.pageId,
      markdown: "[SafeLabel](javascript:alert(1))",
      mode: "replace",
    });
    await ready;

    const serialized = JSON.stringify(yDocToBlocks(client.doc));
    expect(serialized).toContain("SafeLabel");
    expect(serialized).not.toContain("javascript:");
  });

  it("rejects markdown over 1 MiB with DOC_TOO_LARGE", async () => {
    const oversized = "a".repeat(DOC_LIMITS.maxMarkdownBytes + 1);
    await expect(
      writer.applyMarkdown(userCtx(world.owner.id, world.workspaceId), {
        pageId: world.pageId,
        markdown: oversized,
        mode: "replace",
      }),
    ).rejects.toMatchObject({ code: "DOC_TOO_LARGE" } satisfies Partial<AppError>);
  });

  it("rejects a non-member ctx with NOT_FOUND (404)", async () => {
    await expect(
      writer.applyMarkdown(userCtx(outsiderId, world.workspaceId), {
        pageId: world.pageId,
        markdown: "hello",
        mode: "replace",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<AppError>);
  });

  it("rejects a systemCtx with FORBIDDEN", async () => {
    const ctx = systemCtx({
      workspaceId: world.workspaceId,
      requestId: newId(),
      now: FIXED_NOW,
      newId,
    });
    await expect(
      writer.applyMarkdown(ctx, { pageId: world.pageId, markdown: "hello", mode: "replace" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" } satisfies Partial<AppError>);
    await expect(
      writer.createFromBlocks(ctx, { pageId: world.pageId, blocks: [] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" } satisfies Partial<AppError>);
  });

  it("createFromBlocks writes structured blocks and sanitizes hostile content", async () => {
    const cookie = h.signIn(world.owner);
    const client = connectClient(h, { cookie, user: world.owner, pageId: world.pageId });
    await client.synced;

    const ready = waitForDocText(client.doc, "Structured block");
    await writer.createFromBlocks(userCtx(world.owner.id, world.workspaceId), {
      pageId: world.pageId,
      blocks: [
        {
          id: "b-struct-1",
          type: "paragraph",
          content: [{ type: "text", text: "Structured block", styles: {} }],
          children: [],
        },
        {
          id: "b-bad-img",
          type: "image",
          props: { url: "javascript:alert(1)", caption: "bad" },
          children: [],
        },
      ],
    });
    await ready;

    const serialized = JSON.stringify(yDocToBlocks(client.doc));
    expect(serialized).toContain("Structured block");
    expect(serialized).not.toContain("javascript:");
  });

  it("createFromBlocks(onlyIfBlank: after) keeps what someone is typing into the blank page", async () => {
    const { pageId, owner, workspaceId } = await seedWorld();
    await seedPageDoc(getTestDb().orm, { pageId, ydoc: seedDocState() });
    // An open editor whose keystrokes have not reached the server yet.
    const open = new Y.Doc();
    Y.applyUpdate(open, seedDocState());
    const [paragraph] = open.getXmlFragment(DOC_FRAGMENT).createTreeWalker((node) => node instanceof Y.XmlElement && node.nodeName === "paragraph");
    if (!(paragraph instanceof Y.XmlElement)) throw new Error("the seed has a paragraph");
    paragraph.insert(0, [new Y.XmlText("Typing")]);

    const blocks = [{ id: "b-late", type: "paragraph", content: [{ type: "text", text: "Imported", styles: {} }], children: [] }];
    expect(await writer.createFromBlocks(userCtx(owner.id, workspaceId), { pageId, blocks, onlyIfBlank: "after" })).toEqual({ written: true });

    const [stored] = await getTestDb().orm.select().from(pageDocs).where(eq(pageDocs.pageId, pageId));
    Y.applyUpdate(open, stored!.ydoc);
    const text = yDocToBlocks(open).map((block) => JSON.stringify(block.content));
    expect(text).toEqual([expect.stringContaining("Typing"), expect.stringContaining("Imported")]);
  });

  describe("a body write that does not happen", () => {
    const bodyRows = async (pageId: string, mutationId: string) =>
      getTestDb()
        .orm.select({ id: activity.id })
        .from(activity)
        .where(and(eq(activity.targetId, pageId), eq(activity.clientMutationId, mutationId)));

    it("leaves no activity row, so a retry with the same clientMutationId performs the write", async () => {
      const real = h.collab.hocuspocus;
      let failures = 1;
      const flaky = new Proxy(real, {
        get(target, prop) {
          if (prop === "openDirectConnection") {
            return async (...args: Parameters<typeof real.openDirectConnection>) => {
              if (failures-- > 0) throw new Error("load failed");
              return target.openDirectConnection(...args);
            };
          }
          const value: unknown = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const flakyWriter = createDocWriter({ ...baseDeps, hocuspocus: flaky });
      const ctx = userCtx(world.owner.id, world.workspaceId);
      const input = { pageId: world.pageId, markdown: "Retried line", mode: "replace" as const };

      await expect(flakyWriter.applyMarkdown(ctx, input)).rejects.toThrow("load failed");
      expect(await bodyRows(world.pageId, ctx.clientMutationId)).toHaveLength(0);

      const client = connectClient(h, { cookie: h.signIn(world.owner), user: world.owner, pageId: world.pageId });
      await client.synced;
      const ready = waitForDocText(client.doc, "Retried line");
      await flakyWriter.applyMarkdown(ctx, input);
      await ready;
      expect(await bodyRows(world.pageId, ctx.clientMutationId)).toHaveLength(1);
      client.destroy();
    });

    it("is rejected, and not recorded, when the page is trashed between the check and the write", async () => {
      const ctx = userCtx(world.owner.id, world.workspaceId);
      const real = baseDeps.pagesPort;
      let calls = 0;
      const pagesPort: PagesPort = {
        ...real,
        getFacts: async (id) => {
          const page = await real.getFacts(id);
          calls += 1;
          // Call 1 is the access check, call 2 the pre-check; the trash lands before the write-time re-check.
          return page !== null && calls >= 3 ? { ...page, trashedAt: FIXED_NOW } : page;
        },
      };
      const racing = createDocWriter({ ...baseDeps, pagesPort });
      await expect(
        racing.applyMarkdown(ctx, { pageId: world.pageId, markdown: "Too late", mode: "replace" }),
      ).rejects.toMatchObject({ code: "PAGE_TRASHED" } satisfies Partial<AppError>);
      expect(await bodyRows(world.pageId, ctx.clientMutationId)).toHaveLength(0);
    });
  });
});
