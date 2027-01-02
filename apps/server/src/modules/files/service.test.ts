import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FileId, PageId, type CreateFileInput, type TeamId } from "@tn/core/contracts";
import { closeTestDb, getTestDb } from "../../../test/harness/db.ts";
import { seedPage } from "../../../test/harness/content.ts";
import { runQueuedJobs } from "../../../test/harness/jobs.ts";
import { systemCtx, type ServiceCtx } from "../../db/ctx.ts";
import { runInTx } from "../../db/tx.ts";
import { newId } from "../../ids.ts";
import { isOp } from "../workspaces/index.ts";
import { seedTeam, seedTeamMember, seedWorkspace, userCtx } from "../workspaces/test-helpers.ts";
import { uploadKeyFor } from "./keys.ts";
import { getFile } from "./repo.ts";
import {
  MAX_BYTES,
  SVG_BYTES,
  TEST_SECRET,
  bodyOf,
  collect,
  createTestFiles,
  jpegWithGpsBytes,
  pngBytes,
  seedFilesScenario,
  tokenOf,
  type FilesScenario,
  type TestFiles,
} from "./test-helpers.ts";
import { files, fileRefs } from "./tables.ts";
import { verifyUploadToken } from "./signing.ts";

const db = getTestDb();
let t: TestFiles;
let s: FilesScenario;

beforeAll(async () => {
  t = await createTestFiles(db);
  s = await seedFilesScenario(db);
});

afterAll(async () => {
  await t.close();
  await closeTestDb();
});

const input = (over: Partial<CreateFileInput> = {}): CreateFileInput => ({
  pageId: s.pageId,
  name: "diagram.png",
  mime: "image/png",
  size: 10,
  ...over,
});

/** Declares a file and puts its bytes straight into the blob store (what a finished PUT leaves behind). */
async function declared(bytes: Buffer, over: Partial<CreateFileInput> = {}, ctx: ServiceCtx = s.ownerCtx) {
  const { file } = await t.service.create(ctx, input({ size: bytes.length, ...over }));
  const id = FileId.parse(file.id);
  await t.blob.put(uploadKeyFor(ctx.workspaceId, id), bytes, { contentType: "application/octet-stream", contentLength: bytes.length });
  return id;
}

const rowOf = async (id: FileId) => {
  const row = await getFile(db.orm, id);
  if (row === null) throw new Error("file row missing");
  return row;
};

describe("files service", () => {
  it("every member but setPageRefs and dropUnshownFiles is a guarded op", () => {
    const { setPageRefs, dropUnshownFiles, ...ops } = t.service;
    expect(typeof setPageRefs).toBe("function");
    expect(typeof dropUnshownFiles).toBe("function");
    for (const [name, member] of Object.entries(ops)) expect(isOp(member), name).toBe(true);
  });

  describe("create", () => {
    it("size over the maximum → FILE_TOO_LARGE", async () => {
      await expect(t.service.create(s.ownerCtx, input({ size: MAX_BYTES + 1 }))).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });
    });

    it("a trashed page → PAGE_TRASHED", async () => {
      const trashed = await seedPage(db.orm, {
        workspaceId: s.workspaceId,
        teamId: s.teamId,
        createdBy: s.ownerId,
        trashedAt: new Date("2026-12-01T00:00:00Z"),
      });
      await expect(t.service.create(s.ownerCtx, input({ pageId: trashed }))).rejects.toMatchObject({ code: "PAGE_TRASHED" });
    });

    it("a member without access to the page's private team → FORBIDDEN; an unknown page → NOT_FOUND", async () => {
      const privateTeam: TeamId = await seedTeam(db, { workspaceId: s.workspaceId, name: "Secret", visibility: "private" });
      await seedTeamMember(db, { workspaceId: s.workspaceId, teamId: privateTeam, userId: s.ownerId });
      const secret = await seedPage(db.orm, { workspaceId: s.workspaceId, teamId: privateTeam, createdBy: s.ownerId });
      await expect(t.service.create(s.memberCtx, input({ pageId: secret }))).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(t.service.create(s.memberCtx, input({ pageId: PageId.parse(newId()) }))).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    });

    it("a page of another workspace → NOT_FOUND", async () => {
      const other = await seedWorkspace(db);
      const foreign = await seedPage(db.orm, { workspaceId: other.workspaceId, teamId: other.teamId, createdBy: other.userId });
      await expect(t.service.create(s.ownerCtx, input({ pageId: foreign }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("storage keys come from ids, never from the name", async () => {
      const name = "../../etc/pass wd secret.png";
      const { file } = await t.service.create(s.ownerCtx, input({ name }));
      const row = await rowOf(FileId.parse(file.id));
      expect(row.uploadKey).toBe(`${s.workspaceId}/${file.id}/upload`);
      expect(row.uploadKey).not.toContain("secret");
      expect(row.uploadKey).not.toContain("..");
      expect(row.name).toBe(name);
    });

    it("the upload instruction carries a token bound to this file and size", async () => {
      const { file, upload } = await t.service.create(s.ownerCtx, input({ size: 77 }));
      expect(upload.url).toBe(`/api/v1/files/${file.id}/content?token=${tokenOf(upload.url)}`);
      expect(upload.headers["Content-Type"]).toBe("application/octet-stream");
      const check = (size: number) =>
        verifyUploadToken(TEST_SECRET, { token: tokenOf(upload.url), fileId: FileId.parse(file.id), size, now: s.ownerCtx.now });
      expect(check(77)).toBe("ok");
      expect(check(78)).toBe("invalid");
    });
  });

  describe("complete", () => {
    it("PNG declared with JPEG bytes → processing with the sniffed jpeg type", async () => {
      const id = await declared(await jpegWithGpsBytes(), { mime: "image/png" });
      const { file } = await t.service.complete(s.ownerCtx, { fileId: id });
      expect(file.status).toBe("processing");
      const row = await rowOf(id);
      expect(row.sniffedMime).toBe("image/jpeg");
      expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(t.blob.has(row.uploadKey)).toBe(false);
    });

    it("declared image with text bytes → FILE_TYPE_MISMATCH, every blob gone, file deleted", async () => {
      const id = await declared(Buffer.from("<html><script>alert(1)</script></html>"), { mime: "image/png" });
      await expect(t.service.complete(s.ownerCtx, { fileId: id })).rejects.toMatchObject({ code: "FILE_TYPE_MISMATCH" });
      const row = await rowOf(id);
      expect(row.status).toBe("deleted");
      for (const key of [`upload`, `final`, `clean`, `thumb`]) expect(t.blob.has(`${s.workspaceId}/${id}/${key}`)).toBe(false);
    });

    it("another user's file → NOT_FOUND and the file stays pending", async () => {
      const id = await declared(Buffer.from("hello"), { mime: "text/plain" });
      await expect(t.service.complete(s.memberCtx, { fileId: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect((await rowOf(id)).status).toBe("pending");
    });

    it("no upload object, or a short one → VALIDATION_FAILED and the file stays pending", async () => {
      const { file } = await t.service.create(s.ownerCtx, input({ size: 10 }));
      const id = FileId.parse(file.id);
      await expect(t.service.complete(s.ownerCtx, { fileId: id })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
      await t.blob.put(uploadKeyFor(s.workspaceId, id), Buffer.from("short"), { contentType: "application/octet-stream", contentLength: 5 });
      await expect(t.service.complete(s.ownerCtx, { fileId: id })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
      expect((await rowOf(id)).status).toBe("pending");
    });

    it("a second complete → NOT_FOUND (no longer pending)", async () => {
      const id = await declared(Buffer.from("plain"), { mime: "text/plain" });
      await t.service.complete(s.ownerCtx, { fileId: id });
      await expect(t.service.complete(s.ownerCtx, { fileId: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("SVG and other non-raster files are ready at once, served from the final key, and enqueue no job", async () => {
      await runQueuedJobs(t.jobs, ["file-thumbnail"]); // jobs of earlier tests
      const id = await declared(SVG_BYTES, { name: "logo.svg", mime: "image/svg+xml" });
      const { file } = await t.service.complete(s.ownerCtx, { fileId: id });
      expect(file.status).toBe("ready");
      const row = await rowOf(id);
      expect(row.storageKey).toBe(`${s.workspaceId}/${id}/final`);
      expect(await runQueuedJobs(t.jobs, ["file-thumbnail"])).toBe(0);
    });

    it("a raster image completes through the thumbnail job and is then served stripped", async () => {
      const id = await declared(await pngBytes(), { mime: "image/png" });
      expect((await t.service.complete(s.ownerCtx, { fileId: id })).file.status).toBe("processing");
      expect(await runQueuedJobs(t.jobs, ["file-thumbnail"])).toBe(1);
      expect((await t.service.getMeta(s.memberCtx, { fileId: id })).file.status).toBe("ready");
      const served = await t.service.read({ users: [{ userId: s.memberId, sessionId: "sess" }], requestId: "r", now: s.ownerCtx.now }, { fileId: id });
      expect(served.kind).toBe("stream");
      if (served.kind === "stream") expect((await collect(served.stream)).length).toBe(served.size);
    });
  });

  describe("getMeta and read", () => {
    it("getMeta in another workspace → NOT_FOUND; a pending file reads as 404 for downloads", async () => {
      const id = await declared(Buffer.from("x"), { mime: "text/plain" });
      const other = await seedWorkspace(db);
      const foreignCtx = userCtx({ userId: other.userId, workspaceId: other.workspaceId });
      await expect(t.service.getMeta(foreignCtx, { fileId: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
      const anySession = { users: [{ userId: s.ownerId, sessionId: "sess" }], requestId: "r", now: s.ownerCtx.now };
      await expect(t.service.read(anySession, { fileId: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("a device whose users cannot read the page → NOT_FOUND; any one user that can is enough", async () => {
      const privateTeam = await seedTeam(db, { workspaceId: s.workspaceId, name: "Hidden", visibility: "private" });
      await seedTeamMember(db, { workspaceId: s.workspaceId, teamId: privateTeam, userId: s.ownerId });
      const secret = await seedPage(db.orm, { workspaceId: s.workspaceId, teamId: privateTeam, createdBy: s.ownerId });
      const id = await declared(Buffer.from("secret"), { pageId: secret, mime: "text/plain" });
      await t.service.complete(s.ownerCtx, { fileId: id });
      const at = (...users: string[]) => ({
        users: users.map((u, i) => ({ userId: u === "owner" ? s.ownerId : s.memberId, sessionId: `s${i}` })),
        requestId: "r",
        now: s.ownerCtx.now,
      });
      await expect(t.service.read(at("member"), { fileId: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(t.service.read(at("member", "owner"), { fileId: id })).resolves.toMatchObject({ kind: "stream" });
      await expect(t.service.read({ users: [], requestId: "r", now: s.ownerCtx.now }, { fileId: id })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    });
  });

  describe("setPageRefs", () => {
    it("ignores ids of another workspace's files and starts the unreferenced clock for dropped ones", async () => {
      const mine = await declared(Buffer.from("m"), { mime: "text/plain" });
      const other = await seedWorkspace(db);
      const otherPage = await seedPage(db.orm, { workspaceId: other.workspaceId, teamId: other.teamId, createdBy: other.userId });
      const foreign = await declared(Buffer.from("f"), { pageId: otherPage, mime: "text/plain" }, userCtx({ userId: other.userId, workspaceId: other.workspaceId }));
      await runInTx(db.pool, (tx) => t.service.setPageRefs(tx, { workspaceId: s.workspaceId, pageId: s.pageId, fileIds: [mine, foreign] }));
      const refs = await db.orm.select().from(fileRefs).where(eq(fileRefs.pageId, s.pageId));
      expect(refs.map((r) => r.fileId)).toEqual([mine]);
      await t.service.complete(s.ownerCtx, { fileId: mine });
      await runInTx(db.pool, (tx) => t.service.setPageRefs(tx, { workspaceId: s.workspaceId, pageId: s.pageId, fileIds: [] }));
      const [row] = await db.orm.select().from(files).where(eq(files.id, mine));
      expect(row?.unreferencedSince).not.toBeNull();
    });
  });

  describe("a system context", () => {
    const sys = () => systemCtx({ workspaceId: s.workspaceId, requestId: "r", now: s.ownerCtx.now, newId });

    it("is rejected by create, complete and getMeta", async () => {
      await expect(t.service.create(sys(), input())).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(t.service.complete(sys(), { fileId: FileId.parse(newId()) })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(t.service.getMeta(sys(), { fileId: FileId.parse(newId()) })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("is rejected by read and readThumb (it is not a device-session context)", async () => {
      const id = FileId.parse(newId());
      await expect(t.service.read(sys() as never, { fileId: id })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(t.service.readThumb(sys() as never, { fileId: id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  });

  it("putContent streams a body to the upload key for the uploader's session", async () => {
    const bytes = Buffer.from("0123456789");
    const { file, upload } = await t.service.create(s.ownerCtx, input({ size: bytes.length, mime: "text/plain" }));
    const anySession = { users: [{ userId: s.ownerId, sessionId: "sess" }], requestId: "r", now: s.ownerCtx.now };
    await t.service.putContent(anySession, { fileId: FileId.parse(file.id), token: tokenOf(upload.url), contentLength: bytes.length, body: bodyOf(bytes) });
    const stored = await t.blob.get(uploadKeyFor(s.workspaceId, FileId.parse(file.id)));
    expect(stored?.size).toBe(bytes.length);
  });
});
