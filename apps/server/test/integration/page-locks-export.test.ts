import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeTestDb } from "../harness/db.ts";
import type { TestServer } from "../harness/server.ts";
import { readZip } from "../harness/zip.ts";
import { authHeaders, createPage, type UserSession } from "./databases.helpers.ts";
import { lockApi, openTab, startLockServer, type } from "./page-locks.helpers.ts";

let server: TestServer;
let owner: UserSession;

beforeAll(async () => {
  ({ server, owner } = await startLockServer());
});

afterAll(async () => {
  await server.close();
  await closeTestDb();
});

const LOCKED = "# Diary\n\nThis page is locked with a password. Its content is encrypted and was left out of the export.\n";

/** A page with text, and a locked page in it that has a subpage of its own */
async function tree() {
  const { openTeamId: teamId } = owner;
  const root = await createPage(server, owner, { teamId, title: "Trip" });
  const tab = await openTab(server, owner, { pageId: root });
  type(tab, [{ type: "paragraph", content: "Pack light" }]);
  tab.close();
  const locked = await createPage(server, owner, { teamId, title: "Diary", parentPageId: root });
  await createPage(server, owner, { teamId, title: "Photos", parentPageId: locked });
  const { envelope } = await lockApi(server, owner, locked).lock();
  return { root, locked, envelope };
}

async function download(path: string): Promise<Record<string, string>> {
  const res = await fetch(`${server.url}/api/v1/workspaces/${owner.workspaceId}${path}/export`, { headers: authHeaders(owner, server.origin) });
  expect(res.status).toBe(200);
  const files = readZip(Buffer.from(await res.arrayBuffer()));
  return Object.fromEntries([...files].map(([name, data]) => [name, data.toString("latin1")]));
}

describe("a locked page in an export", () => {
  it("is marked as locked in the export of a page, and its subpages are there", async () => {
    const { root, locked, envelope } = await tree();
    const files = await download(`/pages/${root}`);
    expect(files).toEqual({ "Trip.md": "# Trip\n\nPack light\n", "Trip/Diary.md": LOCKED, "Trip/Diary/Photos.md": "# Photos\n" });
    expect(await download(`/pages/${locked}`)).toEqual({ "Diary.md": LOCKED, "Diary/Photos.md": "# Photos\n" });
    expect(JSON.stringify(files)).not.toContain(envelope.body.ciphertext.slice(0, 40));
  });

  it("is marked as locked in the export of the workspace", async () => {
    const files = await download("");
    expect(files["General/Trip/Diary.md"]).toBe(LOCKED);
    expect(files["General/Trip/Diary/Photos.md"]).toBe("# Photos\n");
    expect(files["General/Trip.md"]).toContain("Pack light");
  });
});
