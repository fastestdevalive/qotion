import { DOC_SCHEMA_VERSION, UserId } from "@tn/core/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { closeUserResources } from "../../common/offline/db.ts";
import { getPending } from "../../common/offline/pending.ts";
import { lockUser } from "../../common/offline/sessionLock.ts";
import { accountStore } from "../account/index.ts";
import { lockPage } from "./lockPage.ts";
import { createLockedSession } from "./session.ts";
import type { LockedSession } from "./sessionTypes.ts";
import { createLockStore, IDLE_LOCK_MS } from "./store.ts";
import { createTestCopy, createTestServer, docWith, ref, textOf } from "./testServer.ts";

// The key derivation is slow on purpose, and slower still on a busy machine
vi.setConfig({ testTimeout: 60_000 });
const soon = { timeout: 15_000 };

const PASSWORD = "correct horse";
const NEXT = "staple the battery";
const open: LockedSession[] = [];

afterEach(() => {
  for (const session of open.splice(0)) session.destroy();
});

function tab(api: ReturnType<typeof createTestServer>["api"], copy = createTestCopy()): LockedSession {
  const session = createLockedSession(ref, { api, copies: copy.copies, saveDelayMs: 5, retryDelayMs: 5 });
  open.push(session);
  return session;
}

function docOf(session: LockedSession): Y.Doc {
  const view = session.get();
  if (view.status !== "open") throw new Error(`the page is ${view.status}`);
  return view.doc;
}

const type = (session: LockedSession, text: string): void => {
  const target = docOf(session).getText("t");
  target.insert(target.length, text);
};

/** What the server holds, read with the password */
async function stored(api: ReturnType<typeof createTestServer>["api"], password = PASSWORD): Promise<string> {
  const reader = tab(api);
  await reader.unlock(password);
  return textOf(docOf(reader));
}

async function lockedPage(text = "one") {
  const { server, api } = createTestServer();
  const lock = await server.lock(PASSWORD, docWith(text));
  return { server, api, lock };
}

describe("a locked page in one tab", () => {
  it("stays locked for a wrong password and opens for the right one", async () => {
    const { api } = await lockedPage();
    const session = tab(api);
    await expect(session.unlock("wrong")).rejects.toMatchObject({ kind: "wrong-password" });
    expect(session.get()).toEqual({ status: "locked", unsaved: false, removed: false });
    await session.unlock(PASSWORD);
    expect(textOf(docOf(session))).toBe("one");
  });

  it("saves what is typed after a moment, and forgets the text when locked", async () => {
    const { api, server } = await lockedPage();
    const session = tab(api);
    await session.unlock(PASSWORD);
    type(session, " two");
    expect(session.get()).toMatchObject({ save: "saving" });
    expect(getPending().docs).toBe(1);
    await vi.waitFor(() => expect(session.get()).toMatchObject({ save: "saved" }), soon);
    expect(server.saves).toBe(1);
    expect(getPending().docs).toBe(0);

    type(session, " three");
    expect(await session.lockNow()).toBe(true);
    expect(session.get()).toEqual({ status: "locked", unsaved: false, removed: false });
    expect(await stored(api)).toBe("one two three");
  });

  it("does not lock over an edit it cannot save", async () => {
    const { api, server } = await lockedPage();
    const session = tab(api);
    await session.unlock(PASSWORD);
    server.offline = true;
    type(session, " two");
    expect(await session.lockNow()).toBe(false);
    expect(session.get()).toMatchObject({ status: "open", save: "failed" });
    server.offline = false;
    await vi.waitFor(async () => expect(await session.lockNow()).toBe(true), soon);
    expect(await stored(api)).toBe("one two");
  });

  it("keeps unsaved edits, encrypted, when it has to lock without a connection", async () => {
    const { api, server } = await lockedPage();
    const session = tab(api);
    await session.unlock(PASSWORD);
    server.offline = true;
    type(session, " two");
    await session.lockAway();
    expect(session.get()).toEqual({ status: "locked", unsaved: true, removed: false });
    expect(session.hasUnsaved()).toBe(true);
    server.offline = false;
    await session.unlock(PASSWORD);
    expect(textOf(docOf(session))).toBe("one two");
    await session.flush();
    expect(await stored(api)).toBe("one two");
    expect(session.hasUnsaved()).toBe(false);
  });

  it("adds the edits this browser made before the lock, and only then drops its copy", async () => {
    const { server, api } = createTestServer();
    const doc = docWith("one");
    const offline = new Y.Doc();
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(doc));
    offline.getText("t").insert(3, " offline");
    await server.lock(PASSWORD, doc);
    const copy = createTestCopy(offline);
    const session = tab(api, copy);
    await vi.waitFor(() => expect(session.get()).toEqual({ status: "locked", unsaved: true, removed: false }), soon);
    server.offline = false;
    await session.unlock(PASSWORD);
    expect(session.get()).toMatchObject({ save: "saving" });
    expect(copy.kept.dropped).toBe(false);
    await session.flush();
    expect(copy.kept.dropped).toBe(true);
    expect(await stored(api)).toBe("one offline");
  });

  it("adds unsent edits of this browser when the page was locked right here", async () => {
    const { server, api } = createTestServer();
    const doc = docWith("one");
    const offline = new Y.Doc();
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(doc));
    offline.getText("t").insert(3, " from an old tab");
    const copy = createTestCopy(offline);
    const session = tab(api, copy);
    session.start(await server.lock(PASSWORD, doc));
    type(session, "!");
    await vi.waitFor(() => expect(copy.kept.dropped).toBe(true), soon);
    expect(await stored(api)).toContain(" from an old tab");
  });

  it("stays locked, and keeps the copy, when its unsent edits cannot be read", async () => {
    const { api } = await lockedPage();
    const copy = createTestCopy(docWith("unsent"));
    copy.copies.mergeInto = async () => {
      throw new Error("could not be read");
    };
    const session = tab(api, copy);
    await expect(session.unlock(PASSWORD)).rejects.toThrow("could not be read");
    expect(session.get()).toEqual({ status: "locked", unsaved: true, removed: false });
    expect(copy.kept.dropped).toBe(false);
  });

  it("drops a copy without unsent edits at once", async () => {
    const { api } = await lockedPage();
    const copy = createTestCopy();
    tab(api, copy);
    await vi.waitFor(() => expect(copy.kept.dropped).toBe(true), soon);
  });
});

describe("a locked page in two tabs", () => {
  it("loses no edit when both save from the same revision", async () => {
    const { api } = await lockedPage();
    const [a, b] = [tab(api), tab(api)];
    await Promise.all([a.unlock(PASSWORD), b.unlock(PASSWORD)]);
    type(a, " A");
    type(b, " B");
    expect(await Promise.all([a.flush(), b.flush()])).toEqual([true, true]);
    await Promise.all([a.refresh(), b.refresh()]);
    expect(textOf(docOf(a))).toBe(textOf(docOf(b)));
    const text = await stored(api);
    expect(text).toContain(" A");
    expect(text).toContain(" B");
  });

  it("goes on saving after the other tab changed the password", async () => {
    const { api } = await lockedPage();
    const [a, b] = [tab(api), tab(api)];
    await Promise.all([a.unlock(PASSWORD), b.unlock(PASSWORD)]);
    await expect(a.changePassword("wrong", "next")).rejects.toMatchObject({ kind: "wrong-password" });
    await a.changePassword(PASSWORD, "next password");
    type(b, " B");
    expect(await b.flush()).toBe(true);
    expect(await stored(api, "next password")).toBe("one B");
    await expect(tab(api).unlock(PASSWORD)).rejects.toMatchObject({ kind: "wrong-password" });
  });

  it("removes the lock with the edits of both, and hands later ones to the normal editor", async () => {
    const { api, server } = await lockedPage();
    const copy = createTestCopy();
    const [a, b] = [tab(api), tab(api, copy)];
    await Promise.all([a.unlock(PASSWORD), b.unlock(PASSWORD)]);
    type(b, " B");
    await b.flush();
    type(a, " A");
    await a.removeLock();
    expect(a.get()).toEqual({ status: "gone" });
    expect(textOf(server.plain)).toContain(" A");
    expect(textOf(server.plain)).toContain(" B");

    type(b, " late");
    await vi.waitFor(() => expect(b.get()).toEqual({ status: "gone" }), soon);
    expect(textOf(copy.kept.doc)).toContain(" late");
  });

  it("never saves under a lock it did not open, and adds its edits once that one is open", async () => {
    const { api, server } = await lockedPage();
    const session = tab(api);
    await session.unlock(PASSWORD);
    const before = docOf(session);
    await server.lock("another password", before);
    type(session, " late");
    await vi.waitFor(() => expect(session.get()).toEqual({ status: "locked", unsaved: true, removed: false }), soon);
    expect(await stored(api, "another password")).toBe("one");
    await session.unlock("another password");
    await session.flush();
    expect(await stored(api, "another password")).toBe("one late");
  });

  it("keeps edits it locked away when the lock is removed meanwhile", async () => {
    const { api, server } = await lockedPage();
    const copy = createTestCopy();
    const [a, b] = [tab(api), tab(api, copy)];
    await Promise.all([a.unlock(PASSWORD), b.unlock(PASSWORD)]);
    server.offline = true;
    type(b, " B");
    await b.lockAway();
    server.offline = false;
    await a.removeLock();
    await b.leave();
    expect(b.get()).toEqual({ status: "locked", unsaved: true, removed: true });
    await expect(b.unlock("wrong")).rejects.toMatchObject({ kind: "wrong-password" });
    await b.unlock(PASSWORD);
    await vi.waitFor(() => expect(b.get()).toEqual({ status: "gone" }), soon);
    expect(textOf(copy.kept.doc)).toBe("one B");
  });
});

describe("a locked page of another version of the app", () => {
  it("is not opened, and not saved over, when only the server could have upgraded it", async () => {
    const { api, server } = await lockedPage();
    const session = tab(api);
    await session.unlock(PASSWORD);
    server.writtenBy(2);
    await expect(tab(api).unlock(PASSWORD)).rejects.toThrow("older version of the app");
    // Another tab saved meanwhile, so this one has to read the body before it can save
    const before = server.state();
    if (before !== null) before.revision += 1;
    type(session, " two");
    expect(await session.flush()).toBe(false);
    expect(session.get()).toMatchObject({ problem: expect.stringContaining("older version of the app") });
    expect(server.saves).toBe(0);
  });

  it("opens a body that the newer versions did not have to change", async () => {
    const { api } = await lockedPage();
    const session = tab(api);
    await session.unlock(PASSWORD);
    type(session, " two");
    expect(await session.flush()).toBe(true);
  });

  it("is not locked by a tab older than the server", async () => {
    const { api } = createTestServer();
    const source = async () => ({ ydoc: "AAA=", schemaVersion: DOC_SCHEMA_VERSION + 1, base: "0".repeat(64), blockers: [] });
    const lock = vi.fn();
    await expect(lockPage(ref, PASSWORD, { ...api, source, lock })).rejects.toThrow("newer version of the app");
    expect(lock).not.toHaveBeenCalled();
  });
});

describe("edits a tab locked away, and a new password since", () => {
  /** The tab typed " late" without a connection and had to lock; `change` is what happened to the page since */
  async function parked(change: (on: Awaited<ReturnType<typeof lockedPage>> & { other: LockedSession }) => Promise<unknown>) {
    const page = await lockedPage();
    const copy = createTestCopy();
    const [session, other] = [tab(page.api, copy), tab(page.api)];
    await Promise.all([session.unlock(PASSWORD), other.unlock(PASSWORD)]);
    page.server.offline = true;
    type(session, " late");
    await session.lockAway();
    page.server.offline = false;
    await change({ ...page, other });
    return { ...page, session, copy };
  }
  const changed = () => parked(({ other }) => other.changePassword(PASSWORD, NEXT));
  const lockedAnew = () => parked(({ server }) => server.lock(NEXT, docWith("anew")));
  const waiting = { status: "locked", unsaved: true, removed: false };

  it("opens them with the new password when it was only changed", async () => {
    const { api, session } = await changed();
    await expect(session.unlock("wrong")).rejects.toMatchObject({ kind: "wrong-password" });
    await session.unlock(NEXT);
    expect(textOf(docOf(session))).toBe("one late");
    await session.flush();
    expect(await stored(api, NEXT)).toBe("one late");
  });

  it("says that they need the earlier password after a new lock, and takes one after the other", async () => {
    const { api, session } = await lockedAnew();
    await expect(session.unlock("wrong")).rejects.toMatchObject({ kind: "wrong-password" });
    await expect(session.unlock(NEXT)).rejects.toMatchObject({ kind: "earlier-password" });
    expect(session.get()).toEqual(waiting);
    await expect(session.unlock(PASSWORD)).rejects.toMatchObject({ kind: "current-password" });
    expect(session.get()).toEqual(waiting);
    await session.unlock(NEXT);
    await session.flush();
    const text = await stored(api, NEXT);
    expect(text).toContain("anew");
    expect(text).toContain("late");
  });

  it("opens the page with the new password once they are discarded", async () => {
    const { api, server, session } = await lockedAnew();
    await expect(session.unlock(NEXT)).rejects.toMatchObject({ kind: "earlier-password" });
    await session.discardParked();
    expect(session.hasUnsaved()).toBe(false);
    await session.unlock(NEXT);
    expect(textOf(docOf(session))).toBe("anew");
    await session.flush();
    expect(server.saves).toBe(0);
    expect(await stored(api, NEXT)).toBe("anew");
  });

  it("waits at the lock screen again when a page that lost its lock got a new one", async () => {
    const { server, session } = await parked(({ other }) => other.removeLock());
    await session.leave();
    await server.lock(NEXT, docWith("anew"));
    await session.discardParked();
    expect(session.get()).toEqual({ status: "locked", unsaved: false, removed: false });
    await session.unlock(NEXT);
    expect(textOf(docOf(session))).toBe("anew");
  });

  it("leaves the page to the normal editor once they are discarded and the lock is gone", async () => {
    const { session, copy } = await parked(({ other }) => other.removeLock());
    await session.leave();
    expect(session.get()).toEqual({ status: "locked", unsaved: true, removed: true });
    await session.discardUnsaved();
    expect(session.get()).toEqual({ status: "gone" });
    expect(copy.kept.doc).toBeNull();
  });
});

describe("the lock store", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** An unlocked page in a tab whose window only reports what the test tells it */
  async function openStore() {
    const { api, lock } = await lockedPage();
    const clock = { now: 0 };
    const listeners = new Map<string, () => void>();
    let tick: () => void = () => undefined;
    const events = { addEventListener: (name: string, fn: () => void) => void listeners.set(name, fn) };
    const target = { ...events, document: { ...events, visibilityState: "visible" }, setInterval: (fn: () => void) => void (tick = fn) };
    const { copies } = createTestCopy();
    const store = createLockStore({ api, copies, saveDelayMs: 5, retryDelayMs: 5, now: () => clock.now, target: target as unknown as Window });
    const session = store.session(ref);
    open.push(session);
    session.start(lock);
    return { store, session, clock, listeners, tick: () => tick() };
  }

  it("locks every page after a while without activity, and not before", async () => {
    const { store, session, clock, listeners, tick } = await openStore();
    clock.now = IDLE_LOCK_MS - 1;
    listeners.get("keydown")?.();
    clock.now = 2 * IDLE_LOCK_MS - 2;
    tick();
    expect(session.get().status).toBe("open");
    clock.now += 1;
    tick();
    await vi.waitFor(() => expect(session.get().status).toBe("locked"), soon);
    expect(store.find(ref.userId, ref.pageId)).toBe(session);
  });

  it("forgets the key and the text when the user signs out", async () => {
    const { store, session } = await openStore();
    await closeUserResources(ref.userId);
    expect(session.get().status).toBe("locked");
    expect(store.find(ref.userId, ref.pageId)).toBeUndefined();
  });

  it("locks the pages of a user whose session ended", async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) });
    const { session } = await openStore();
    lockUser(ref.userId, "ada@example.com");
    await vi.waitFor(() => expect(session.get().status).toBe("locked"), soon);
  });

  it("locks the pages of the account that was left for another one", async () => {
    const changed: Array<() => void> = [];
    vi.spyOn(accountStore, "subscribe").mockImplementation((fn) => {
      changed.push(fn);
      return () => undefined;
    });
    const { session } = await openStore();
    const current = (userId: string) => ({ index: 0, user: { index: 0, userId: UserId.parse(userId), name: "", email: "", image: null } });
    const show = (state: ReturnType<typeof current> | null): void => {
      vi.spyOn(accountStore, "getState").mockReturnValue({ ...accountStore.getState(), current: state });
      for (const fn of changed) fn();
    };
    show(current(ref.userId));
    // While the app loads the account again
    show(null);
    expect(session.get().status).toBe("open");
    show(current("01950000-0000-7000-8000-000000000002"));
    await vi.waitFor(() => expect(session.get().status).toBe("locked"), soon);
  });
});
